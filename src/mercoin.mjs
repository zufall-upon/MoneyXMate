import {decodeCsv, parseCsvRows} from './csv.mjs';
import {jstDay} from './investment-fx.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {balanceTrend} from './investment-series.mjs';

export const ETH_TICKER = 'https://public.bitbank.cc/eth_jpy/ticker';
const decimal = /^\d+(?:\.\d+)?$/;

export function ensureMercoin(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS mercoin_reports (day TEXT PRIMARY KEY, quantity TEXT NOT NULL, original BLOB NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS mercoin_quotes (stamp INTEGER PRIMARY KEY, day TEXT NOT NULL, price REAL NOT NULL, opening REAL NOT NULL, original TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS mercoin_quote_day ON mercoin_quotes(day,stamp);'
  );
}

function reportDay(text) {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (!m) return null;
  const day = [m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-');
  return isCalendarDate(day) ? day : null;
}

export function importMercoinReport(db, bytes, today=jstDay()) {
  const rows = parseCsvRows(decodeCsv(bytes)).map(row => row.map(cell => cell.trim()));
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
  const currencies = rows[i+1]?.slice(col) || [];
  const quantity = rows[i+2]?.[col+currencies.indexOf('ETH')];
  if (currencies.filter(c => c === 'ETH').length !== 1 || !decimal.test(quantity ?? '') ||
      !Number.isFinite(Number(quantity)) || quantity.length > 40) {
    throw Error('月末残高のETH数量を特定できません。');
  }
  const inserted = db.prepare('INSERT INTO mercoin_reports(day,quantity,original) VALUES(?,?,?) ON CONFLICT(day) DO NOTHING').run(day,quantity,bytes).changes;
  if (!inserted) {
    const prior = db.prepare('SELECT original FROM mercoin_reports WHERE day=?').get(day);
    if (!Buffer.from(prior.original).equals(bytes)) throw Error('同じ月に異なる原本が保存されています。元のCSVと照合してください。');
  }
  return {day,quantity,inserted,duplicates:1-inserted};
}

export async function refreshMercoinQuote(db, {fetcher=fetch,now=()=>Date.now()}={}) {
  let payload;
  try {
    const response = await fetcher(ETH_TICKER,{signal:AbortSignal.timeout(10000),redirect:'error'});
    if (!response.ok) throw Error();
    payload = await response.json();
  } catch {
    throw Error('ETH/JPYの参考価格を取得できませんでした。前回の取得日時を確認してください。');
  }
  const tick = payload?.data, stamp = tick?.timestamp;
  const prices = [tick?.last,tick?.open].map(s => decimal.test(s ?? '') ? Number(s) : NaN);
  const age = now()-stamp;
  if (payload?.success !== 1 || !prices.every(p => Number.isFinite(p) && p>0) ||
      !Number.isSafeInteger(stamp) || age < -60000 || age > 60*60*1000) {
    throw Error('ETH/JPYの価格または配信時刻を確認できません。前回の価格を保持しました。');
  }
  const inserted = db.prepare('INSERT INTO mercoin_quotes(stamp,day,price,opening,original) VALUES(?,?,?,?,?) ON CONFLICT(stamp) DO NOTHING')
    .run(stamp,jstDay(new Date(stamp)),...prices,JSON.stringify(payload)).changes;
  return {status:'complete',received:1,inserted,duplicates:1-inserted,price:prices[0],stamp};
}

export function mercoinView(db, asOf=jstDay()) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='mercoin_reports'").get()) return null;
  const report = db.prepare('SELECT day,quantity FROM mercoin_reports WHERE day<=? ORDER BY day DESC LIMIT 1').get(asOf);
  if (!report) return null;
  const history = db.prepare(`SELECT q.stamp,q.day,q.price,q.opening,r.day report_day,r.quantity
    FROM mercoin_quotes q JOIN mercoin_reports r ON r.day=(
      SELECT MAX(day) FROM mercoin_reports WHERE day<q.day OR
      (day=q.day AND q.stamp>=1000*unixepoch(day||'T23:59:59+09:00')))
    WHERE q.day<=? ORDER BY q.stamp`).all(asOf);
  const points=history.map(q=>({...q,date:q.day,observed_at:new Date(q.stamp).toISOString(),
    yen:Math.round(Number(q.quantity)*q.price),members:String(Number(q.quantity)),evidence_key:'mercoin-quote:'+q.stamp}));
  const last=points.at(-1),current=last?.report_day===report.day?last:null,trend=balanceTrend(points);
  if (trend.label==='対象口座の変更'){trend.label='保有数量が変更';trend.reason='前回と今回で月末の保有数量が異なります。';}
  return {report,current,series:{key:'mercoin-eth',label:'メルコイン ／ ETH',metric:'balance',points,trend},
    value_yen:current?.yen??null,change_24h_yen:current?current.yen-Math.round(Number(current.quantity)*current.opening):null};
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
      row=db.prepare('SELECT original FROM mercoin_quotes WHERE stamp=?').get(Number(stamp));
      mime='application/json';filename='eth-jpy-'+stamp+'.json';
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
