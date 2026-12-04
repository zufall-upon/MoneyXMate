import {decodeCsv, parseCsvRows} from './csv.mjs';
import {jstDay} from './investment-fx.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {balanceTrend} from './investment-series.mjs';
import {closingCost,costRecords} from './mercoin-cost.mjs';

const decimal = /^\d+(?:\.\d+)?$/;
const symbolPattern = /^[A-Z][A-Z0-9]{1,14}$/;

function reportRows(bytes) {
  return parseCsvRows(decodeCsv(Buffer.from(bytes))).map(row => row.map(cell => cell.trim()));
}

function readBalances(rows, section, col, warnings) {
  const headers = rows[section+1]?.slice(col) || [];
  const balances = new Map();
  for (const [index, header] of headers.entries()) {
    const symbol = header.normalize('NFKC').toUpperCase();
    if (!symbol || symbol === 'JPY') continue;
    const quantity = rows[section+2]?.[col+index];
    if (!symbolPattern.test(symbol) || balances.has(symbol) || !decimal.test(quantity ?? '') ||
        quantity.length > 40 || !Number.isFinite(Number(quantity))) {
      const message = '月末残高の銘柄と数量を確認してください（'+header+'）。';
      if (!warnings) throw Error(message);
      warnings.push(message);
      continue;
    }
    balances.set(symbol,quantity);
  }
  if (!balances.size && !headers.includes('JPY') && !warnings) throw Error('月末残高の通貨欄が見つかりません。');
  return balances;
}

function saveBalances(db,day,balances) {
  const insert = db.prepare('INSERT INTO mercoin_balances(day,symbol,quantity) VALUES(?,?,?)');
  for (const [symbol,quantity] of balances) insert.run(day,symbol,quantity);
}

const quoteSchema = `CREATE TABLE IF NOT EXISTS mercoin_quotes (
  symbol TEXT NOT NULL, stamp INTEGER NOT NULL, day TEXT NOT NULL, price REAL NOT NULL,
  opening REAL NOT NULL, original TEXT NOT NULL, PRIMARY KEY(symbol,stamp))`;

export function ensureMercoin(db) {
  db.exec('SAVEPOINT mercoin_schema');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS mercoin_reports(day TEXT PRIMARY KEY, original BLOB NOT NULL, warning TEXT);
      CREATE TABLE IF NOT EXISTS mercoin_balances(day TEXT NOT NULL REFERENCES mercoin_reports(day),
      symbol TEXT NOT NULL, quantity TEXT NOT NULL, PRIMARY KEY(day,symbol));`);
    if (db.prepare('PRAGMA table_info(mercoin_reports)').all().some(c=>c.name==='quantity')) {
      db.exec('ALTER TABLE mercoin_reports ADD COLUMN warning TEXT');
      for (const {day,quantity,original} of db.prepare('SELECT day,quantity,original FROM mercoin_reports').all()) {
        const rows=reportRows(original), section=rows.findIndex(r=>r.includes('月末残高'));
        const warnings=[], balances=readBalances(rows,section,rows[section]?.indexOf('月末残高')??0,warnings);
        balances.set('ETH',quantity); // The previous version recorded only the ETH column.
        saveBalances(db,day,balances);
        if (warnings.length) db.prepare('UPDATE mercoin_reports SET warning=? WHERE day=?').run(warnings.join(' '),day);
      }
      db.exec('ALTER TABLE mercoin_reports DROP COLUMN quantity');
    }
    const columns=db.prepare('PRAGMA table_info(mercoin_quotes)').all();
    if (columns.length && !columns.some(c=>c.name==='symbol')) {
      db.exec(`ALTER TABLE mercoin_quotes RENAME TO mercoin_legacy_quotes;
        ${quoteSchema};
        INSERT INTO mercoin_quotes(symbol,stamp,day,price,opening,original)
          SELECT 'ETH',stamp,day,price,opening,original FROM mercoin_legacy_quotes;
        DROP TABLE mercoin_legacy_quotes;`);
    } else db.exec(quoteSchema);
    db.exec(`CREATE TABLE IF NOT EXISTS mercoin_adjustments(reference TEXT PRIMARY KEY, symbol TEXT NOT NULL,
      stamp INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('purchase','balance')), quantity TEXT NOT NULL,
      amount_yen INTEGER, price REAL);
      CREATE TABLE IF NOT EXISTS mercoin_account_values(day TEXT PRIMARY KEY,total_yen INTEGER NOT NULL CHECK(total_yen>=0));`);
    db.exec('CREATE INDEX IF NOT EXISTS mercoin_quote_day ON mercoin_quotes(day,stamp); RELEASE mercoin_schema');
  } catch (error) {
    db.exec('ROLLBACK TO mercoin_schema; RELEASE mercoin_schema');
    throw error;
  }
}

function reportDay(text) {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (!m) return null;
  const day = [m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-');
  return isCalendarDate(day) ? day : null;
}

export function importMercoinReport(db, bytes, today=jstDay()) {
  const rows = reportRows(bytes);
  if (!['取引日時','取引種別','通貨ペア','増加数量'].every(h => rows[0]?.includes(h))) {
    throw Error('メルコインの月間取引報告書CSVを選択してください。');
  }
  const sections = rows.flatMap((row, i) => row.includes('月末残高') ? [{i,col:row.indexOf('月末残高')}] : []);
  if (sections.length !== 1) throw Error('月末残高欄を特定できません。');
  const {i,col} = sections[0];
  const footer = rows.slice(0,i).map(row => row[col]?.normalize('NFKC'));
  const periods = footer.filter(s => s?.startsWith('作成対象期間:'));
  const dates = footer.filter(s => s?.startsWith('作成基準日時:'));
  const period = /^作成対象期間:\s*([\d/]+)\s*[~〜]\s*([\d/]+)$/.exec(periods[0]);
  const stamp = /^作成基準日時:\s*([\d/]+)\s+23:59:59$/.exec(dates[0]);
  const day = period && reportDay(period[2]);
  if (periods.length !== 1 || dates.length !== 1 || !day || !stamp || reportDay(stamp[1]) !== day ||
      reportDay(period[1]) !== day.slice(0,7)+'-01' ||
      new Date(Date.parse(day+'T00:00:00Z')+86400000).getUTCDate() !== 1 || day > today) {
    throw Error('報告書の対象期間と月末の作成基準日時を確認してください。');
  }
  const balances = readBalances(rows,i,col);
  db.exec('SAVEPOINT mercoin_report');
  try {
    const inserted = db.prepare('INSERT INTO mercoin_reports(day,original) VALUES(?,?) ON CONFLICT(day) DO NOTHING').run(day,bytes).changes;
    if (inserted) saveBalances(db,day,balances);
    else {
      const prior = db.prepare('SELECT original FROM mercoin_reports WHERE day=?').get(day);
      if (!Buffer.from(prior.original).equals(bytes)) throw Error('同じ月に異なる原本が保存されています。元のCSVと照合してください。');
    }
    db.exec('RELEASE mercoin_report');
    return {day,balances:[...balances].map(([symbol,quantity])=>({symbol,quantity})),inserted,duplicates:1-inserted};
  } catch (error) {
    db.exec('ROLLBACK TO mercoin_report; RELEASE mercoin_report');
    throw error;
  }
}

// A month-end report replaces all earlier quantities. Dated supplemental records
// apply only after that snapshot. A balance confirmation need not imply a sale date.
function addQuantity(left,right) {
  const scale=Math.max(left.split('.')[1]?.length||0,right.split('.')[1]?.length||0);
  const units=s=>{const [whole,fraction='']=s.split('.');return BigInt(whole+fraction.padEnd(scale,'0'));};
  const digits=(units(left)+units(right)).toString().padStart(scale+1,'0');
  return scale?digits.slice(0,-scale)+'.'+digits.slice(-scale):digits;
}

function positionTimeline(db,asOf,withCost=false) {
  const reports=db.prepare('SELECT day,warning FROM mercoin_reports WHERE day<=? ORDER BY day').all(asOf);
  const latest=reports.at(-1);
  if (!latest) return null;
  const events=reports.map(report=>({...report,kind:'report',stamp:Date.parse(report.day+'T23:59:59+09:00'),balances:new Map()}));
  const byDay=new Map(events.map(e=>[e.day,e]));
  if (withCost) {
    const original=db.prepare('SELECT original FROM mercoin_reports WHERE day=?');
    for (const event of events)
      event.trades=costRecords(reportRows(original.get(event.day).original));
  }
  const symbols=new Set();
  for(const row of db.prepare('SELECT day,symbol,quantity FROM mercoin_balances WHERE day<=?').all(asOf)){
    byDay.get(row.day).balances.set(row.symbol,row.quantity);
    symbols.add(row.symbol);
  }
  for(const event of db.prepare('SELECT * FROM mercoin_adjustments WHERE stamp<=? ORDER BY stamp,reference')
      .all(Date.parse(asOf+'T23:59:59.999+09:00'))){
    events.push({...event,day:jstDay(new Date(event.stamp))});
    symbols.add(event.symbol);
  }
  events.sort((a,b)=>a.stamp-b.stamp||Number(a.kind==='report')-Number(b.kind==='report'));
  const histories=new Map(),balances=[];
  for(const symbol of [...symbols].sort()){
    const history=[];let quantity='0',reportDay=null,epoch=0,notes=[],cost=null,lastClose=null,costStamp=null;
    for(const event of events){
      const previous=quantity,previousCost=cost;
      if(event.kind==='report'){
        quantity=event.balances.get(symbol)??'0';
        if(withCost){
          const priorDay=new Date(Date.parse(event.day.slice(0,7)+'-01T00:00:00Z')-86400000).toISOString().slice(0,10);
          cost=closingCost(event.trades,symbol,event.day,quantity,priorDay===reportDay?lastClose:null);
          lastClose={quantity,cost};
        }
        reportDay=event.day;notes=[];
      }
      else if(event.symbol!==symbol||!reportDay)continue;
      else {
        quantity=event.kind==='balance'?event.quantity:addQuantity(quantity,event.quantity);
        if(event.kind==='purchase')cost=cost!==null && Number.isSafeInteger(event.amount_yen) && event.amount_yen>=0 ? cost+event.amount_yen : null;
        else if(Number(quantity)===0)cost=0;
        else if(Number(quantity)!==Number(previous))cost=null;
        notes=event.kind==='balance'?[]:[...notes];
        notes.push({kind:event.kind,day:event.day,quantity:event.quantity,amount_yen:event.amount_yen,price:event.price});
      }
      if(Number(previous)!==Number(quantity))epoch++;
      if(previousCost!==cost)costStamp=event.stamp;
      history.push({quantity,stamp:event.stamp,day:event.day,report_day:reportDay,notes,members:String(epoch),cost,costStamp});
    }
    histories.set(symbol,history);
    if(Number(quantity)>0)balances.push({symbol,quantity,day:history.at(-1).day,adjusted:notes.length>0});
  }
  const mark=db.prepare('SELECT day,total_yen FROM mercoin_account_values WHERE day=?').get(asOf)??null;
  return {report:{...latest,balances},histories,mark};
}

export function latestMercoinReport(db,asOf=jstDay()) {
  return positionTimeline(db,asOf)?.report??null;
}

async function fetchQuote(db,symbol,{fetcher,now}) {
  const url='https://public.bitbank.cc/'+symbol.toLowerCase()+'_jpy/ticker';
  const response=await fetcher(url,{signal:AbortSignal.timeout(10000),redirect:'error'});
  if (!response.ok) throw Error('円の参考価格を取得できませんでした。');
  const payload=await response.json(), tick=payload?.data, stamp=tick?.timestamp;
  const prices=[tick?.last,tick?.open].map(s=>decimal.test(s??'')?Number(s):NaN);
  const age=now()-stamp;
  if (payload?.success!==1 || !prices.every(p=>Number.isFinite(p)&&p>0) ||
      !Number.isSafeInteger(stamp) || age < -60000 || age > 60*60*1000) {
    throw Error('価格または配信時刻を確認できません。');
  }
  const inserted=db.prepare('INSERT INTO mercoin_quotes(symbol,stamp,day,price,opening,original) VALUES(?,?,?,?,?,?) ON CONFLICT(symbol,stamp) DO NOTHING')
    .run(symbol,stamp,jstDay(new Date(stamp)),...prices,JSON.stringify(payload)).changes;
  return {symbol,price:prices[0],stamp,inserted};
}

export async function refreshMercoinQuote(db,{fetcher=fetch,now=()=>Date.now()}={}) {
  const balances=latestMercoinReport(db,jstDay(new Date(now())))?.balances??[];
  const quotes=[], failures=[];
  for (const {symbol} of balances) {
    try { quotes.push(await fetchQuote(db,symbol,{fetcher,now})); }
    catch { failures.push(symbol); }
  }
  const inserted=quotes.reduce((n,q)=>n+q.inserted,0);
  return {status:failures.length?(quotes.length?'partial':'failed'):'complete',
    received:quotes.length,inserted,duplicates:quotes.length-inserted,quotes,failures,
    error:failures.length?failures.join('・')+' の円価格を更新できませんでした。前回の取得結果を保持しています。':null};
}

export function mercoinView(db,asOf=jstDay()) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='mercoin_balances'").get()) return null;
  const timeline=positionTimeline(db,asOf,true);
  if (!timeline) return null;
  const {report,histories,mark}=timeline;
  const prices=db.prepare('SELECT stamp,day,price,opening FROM mercoin_quotes WHERE symbol=? AND day<=? ORDER BY stamp');
  const assets=report.balances.map(({symbol,quantity,day,adjusted})=>{
    const history=histories.get(symbol),points=[];
    let index=-1;
    for(const q of prices.all(symbol,asOf)){
      while(index+1<history.length&&history[index+1].stamp<=q.stamp)index++;
      if(index<0)continue;
      const position=history[index];
      if(!Number(position.quantity))continue;
      points.push({...q,quantity:position.quantity,report_day:position.report_day,notes:position.notes,
        date:q.day,observed_at:new Date(q.stamp).toISOString(),yen:Math.round(Number(position.quantity)*q.price),
        members:position.members,evidence_key:'mercoin-quote:'+symbol+':'+q.stamp});
    }
    const last=points.at(-1), current=last?.members===history.at(-1).members?last:null,trend=balanceTrend(points);
    if(trend.label==='対象口座の変更'){trend.label='保有数量が変更';trend.reason='前回と今回で保有数量が異なります。';}
    const series={key:'mercoin-'+symbol.toLowerCase(),label:'メルコイン ／ '+symbol,metric:'balance',points,trend};
    const final=history.at(-1),cost_yen=final.cost===null?null:Math.round(final.cost);
    const profit=current && cost_yen!==null && current.stamp>=final.costStamp ? current.yen-cost_yen : null;
    return {symbol,quantity,day,adjusted,current,series,cost_yen,holding_profit:{value:profit,currency:'JPY',evidence_key:'mercoin-profit:'+symbol},
      change_24h_yen:current?current.yen-Math.round(Number(quantity)*current.opening):null};
  });
  return {report,assets,mark};
}

export async function mercoinRoutes(db,req,res,url,{body,json,contextId}) {
  const base = '/api/investments/mercoin';
  if (url.pathname !== base && !url.pathname.startsWith(base+'/')) return false;
  if (url.pathname === base && req.method==='GET') json(res,200,mercoinView(db));
  else if (url.pathname === base+'/report' && req.method==='POST') {
    if (req.headers['x-moneyxmate-context'] !== contextId || req.headers['content-type']?.split(';')[0] !== 'text/csv') throw Error('詳細取り込みから月間報告書を選んでください。');
    json(res,200,importMercoinReport(db,await body(req)));
  } else if (req.method==='GET' && [base+'/report',base+'/quote'].includes(url.pathname)) {
    const day = url.searchParams.get('day'), stamp = url.searchParams.get('stamp');
    let row, mime, filename;
    if (url.pathname.endsWith('/quote') && /^\d{13}$/.test(stamp ?? '')) {
      // Links saved before multi-asset support refer to ETH.
      const symbol=url.searchParams.get('symbol')??'ETH';
      if (symbolPattern.test(symbol)) row=db.prepare('SELECT original FROM mercoin_quotes WHERE symbol=? AND stamp=?').get(symbol,Number(stamp));
      mime='application/json';filename=symbol.toLowerCase()+'-jpy-'+stamp+'.json';
    } else if (url.pathname.endsWith('/report') && isCalendarDate(day || '')) {
      row=db.prepare('SELECT original FROM mercoin_reports WHERE day=?').get(day);
      mime='application/octet-stream';filename='mercoin-'+day+'.csv';
    }
    if (!row) json(res,404,{error:'保存した原本が見つかりません。'});
    else {
      res.writeHead(200,{'content-type':mime,'cache-control':'no-store','x-content-type-options':'nosniff',
        'content-disposition':(mime==='application/octet-stream'?'attachment':'inline')+'; filename="'+filename+'"'});
      res.end(row.original);
    }
  } else json(res,404,{error:'該当する操作がありません。'});
  return true;
}
