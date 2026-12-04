import {feedAccounts} from './feed-accounts.mjs';
import {classifyInvestmentReceipt} from './investment-receipts.mjs';
import {investmentSourceHash} from './investment-history.mjs';
import {balanceTrend} from './investment-series.mjs';
import {jstDay} from './investment-fx.mjs';
const normalize=s=>String(s||'').normalize('NFKC').replace(/\s/g,'').toLowerCase();
const institution=s=>normalize(s).replace(/\([^)]*\)/g,'');
const sum=rows=>rows.reduce((n,r)=>n+r,0);
function original(row){try{return JSON.parse(row.payload_json);}catch{return {};}}
export function investmentFundingMappings(db,history){
  const ids=new Set(history.balances.map(b=>String(b.id))),result=[],seen=new Set();
  for(const s of db.prepare("SELECT id,payload_json FROM mcp_snapshots WHERE provider IN ('moneyxmate-user','moneyownmate-user') AND scope='investment-funding' ORDER BY id DESC").all()){
    let p;try{p=JSON.parse(s.payload_json);}catch{continue;}
    const anchor=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(p.source_id);
    if(p.kind!=='investment_funding_mapping'||p.confirmed_by!=='user'||!anchor||anchor.amount_yen>=0||p.source_sha256!==investmentSourceHash(anchor)||!Array.isArray(p.investment_account_ids)||!p.investment_account_ids.length||!p.investment_account_ids.every(id=>ids.has(String(id)))||typeof p.portfolio_key!=='string'||seen.has(p.portfolio_key))continue;
    // A reset is effective only with a real calendar date and an explicit
    // user-confirmed opening balance. It changes the comparison, never originals.
    const reset=p.reset;if(reset&&(!/^\d{4}-\d\d-\d\d$/.test(reset.after_date)||!Number.isFinite(Date.parse(reset.after_date+'T00:00:00Z'))||new Date(reset.after_date+'T00:00:00Z').toISOString().slice(0,10)!==reset.after_date||!Number.isSafeInteger(reset.opening_balance_yen)||reset.opening_balance_yen<0||reset.confirmed_by!=='user'))continue;
    const a=original(anchor),bankInstitution=a.raw?.institution_name||a.source_account_label||a.raw?.['保有金融機関']||'';
    seen.add(p.portfolio_key);result.push({...p,anchor,snapshot_id:s.id,bank_institution:bankInstitution,bank_account_number:a.raw?.account_number||null,contribution_description:anchor.description});
  }
  return result;
}
const utcTime=value=>Date.parse(value?.includes(' ')?value.replace(' ','T')+'Z':value);

// A bank booking carries a date, but the two feeds have independent clocks.
// Use original-currency balances: a new FX quote cannot refresh a broker account.
function fundingWindows(groups, events, observations) {
  const windows=new Map();
  for(const group of groups){
    const currentFlows=events.filter(e=>e.group_key===group.key && Number.isFinite(e.first_seen) && jstDay(e.first_seen)===e.date);
    if(!currentFlows.length)continue;
    const samples=observations.map(o=>{
      const balances=o.balances.filter(b=>group.account_ids.includes(String(b.id)));
      const native=balances.length===group.account_ids.length
        ? JSON.stringify(balances.map(b=>[String(b.id),b.currency,b.amount]).sort((a,b)=>a[0].localeCompare(b[0]))) : null;
      return {time:utcTime(o.observed_at),date:o.date,native};
    });
    for(const flow of currentFlows){
      const before=samples.findLast(s=>s.time<flow.first_seen && s.native!==null);
      const next=samples.find(s=>s.time>=flow.first_seen && s.native!==null &&
        (before?s.native!==before.native:s.date>flow.date));
      windows.set(flow,{start:flow.first_seen,end:next?.time??Infinity});
    }
  }
  return windows;
}

export function investmentCapital(db,history,sources){
  const physical=feedAccounts(db),getSource=db.prepare('SELECT * FROM source_transactions WHERE id=?'),mappings=investmentFundingMappings(db,history),groups=[],assigned=new Set();
  for(const m of mappings){groups.push({key:'mapped:'+m.portfolio_key,label:m.label||'確認済みの投資口座',account_ids:m.investment_account_ids.map(String),mapping:m,reset:m.reset||null,kind:'mapped'});m.investment_account_ids.forEach(id=>assigned.add(String(id)));}
  for(const b of history.balances.filter(b=>!assigned.has(String(b.id)))){const key='institution:'+(b.institution_key||b.institution),own=groups.find(g=>g.key===key);if(own)own.account_ids.push(String(b.id));else groups.push({key,label:b.institution||b.label,account_ids:[String(b.id)],institution_key:b.institution_key,kind:'securities',reset:null});}
  const events=[],pending=[];
  function sameBank(row,m){const own=getSource.get(row.id);return !!own&&(own.source===m.anchor.source&&own.source_account===m.anchor.source_account||physical.same(own,m.anchor));}
  for(const row of sources){
    if(row.status==='ignored'||['pending','changed'].includes(row.remote_state))continue;
    const text=normalize(row.description);let group,kind,basis;
    if(row.amount_yen<0&&row.cash_purpose?.kind==='investment_transfer'){
      group=groups.find(g=>g.kind==='securities'&&g.institution_key&&g.institution_key===row.cash_purpose.institution_key);kind='deposit';basis=row.cash_purpose.basis;
    }
    if(!group&&row.amount_yen>0&&row.cash_purpose?.kind==='investment_receipt'){const targets=groups.filter(g=>g.institution_key===row.cash_purpose.institution_key||g.mapping?.institution_key===row.cash_purpose.institution_key);if(targets.length===1){group=targets[0];kind='withdrawal';basis=row.cash_purpose.basis;}}
    if(!group)for(const g of groups.filter(g=>g.mapping)){
      const m=g.mapping;if(!sameBank(row,m))continue;
      if(row.amount_yen<0&&text===normalize(m.contribution_description)){group=g;kind='deposit';basis='本人確認済みの投資口座・銀行口座・積立摘要';break;}
      if(row.amount_yen>0&&m.receipt_description&&text===normalize(m.receipt_description)){group=g;kind='withdrawal';basis='本人確認済みの銀行口座・投資口座・受取摘要';break;}
      if(row.amount_yen<0&&/保留.*投資信託/.test(text))pending.push({source_id:row.id,date:row.occurred_on,label:row.description,amount_yen:-row.amount_yen,group_key:g.key,reason:'摘要が保留のため積立入金へ自動採用しない',before_reset:!!g.reset&&row.occurred_on<=g.reset.after_date});
    }
    if(!group&&row.amount_yen>0&&classifyInvestmentReceipt(row))for(const g of groups.filter(g=>g.mapping?sameBank(row,g.mapping):g.label&&normalize(g.label).length>=3&&text.includes(normalize(g.label))))pending.push({source_id:row.id,date:row.occurred_on,label:row.description,amount_yen:row.amount_yen,group_key:g.key,reason:'投資の受取先口座が未確認。会社名や同じ銀行だけでは比較先を決めない',before_reset:!!g.reset&&row.occurred_on<=g.reset.after_date});
    if(group)events.push({source_id:row.id,date:row.occurred_on,first_seen:utcTime(row.imported_at??getSource.get(row.id)?.imported_at),label:row.description,account:row.source_account,amount_yen:Math.abs(row.amount_yen),group_key:group.key,kind,basis,confirmation_snapshot_id:group.mapping?.snapshot_id||row.cash_purpose?.confirmation_snapshot_id||null});
  }
  const windows=fundingWindows(groups,events,history.observations);
  function at(g,observation){
    const balances=observation.balances.filter(b=>g.account_ids.includes(String(b.id))),complete=balances.length===g.account_ids.length&&balances.length>0&&balances.every(b=>b.yen!=null),balance=complete?sum(balances.map(b=>b.yen)):null;
    const time=utcTime(observation.observed_at);
    const own=events.filter(e=>e.group_key===g.key&&e.date<=observation.date&&(!windows.has(e)||windows.get(e).start<=time)),excluded=g.reset?own.filter(e=>e.date<=g.reset.after_date):[],period=own.filter(e=>!g.reset||e.date>g.reset.after_date),deposits=period.filter(e=>e.kind==='deposit'),withdrawals=period.filter(e=>e.kind==='withdrawal'),deposit=sum(deposits.map(e=>e.amount_yen)),withdrawal=sum(withdrawals.map(e=>e.amount_yen));
    const awaiting_balance=period.some(e=>windows.has(e)&&time<windows.get(e).end);
    const known=!!g.reset&&observation.date>g.reset.after_date||deposits.length>0,activePending=pending.filter(p=>p.group_key===g.key&&!p.before_reset&&p.date<=observation.date),difference=balance==null||!known||activePending.length||awaiting_balance?null:balance+withdrawal-deposit-(g.reset?.opening_balance_yen||0);
    return {key:g.key,label:g.label,kind:g.kind,account_ids:g.account_ids,balance_yen:balance,deposits_yen:deposit,withdrawals_yen:withdrawal,difference_yen:difference,deposits,withdrawals,excluded_before_reset:excluded,reset:g.reset,mapping_snapshot_id:g.mapping?.snapshot_id||null,basis_known:known,opening_balance_confirmed:!!g.reset,period_from:g.reset?g.reset.after_date:deposits[0]?.date||null,pending:activePending,awaiting_balance,explanation:awaiting_balance?'銀行の入出金を取得しました。投資口座の残高更新を確認できるまで差額を保留します。':g.reset?'本人確認した開始残高 '+g.reset.opening_balance_yen+'円と、基準日の翌日以降の入出金から計算':'取込で確認できた入金以降の参考差額。開始時の保有残高は未確認'};
  }
  const observations=history.observations.map(o=>{const portfolios=groups.map(g=>at(g,o)),complete=portfolios.length>0&&portfolios.every(p=>p.difference_yen!=null);return {observation_id:o.observation_id,date:o.date,observed_at:o.observed_at,portfolios,awaiting_balance:portfolios.some(p=>p.awaiting_balance),balance_yen:o.yen,deposits_yen:sum(portfolios.map(p=>p.deposits_yen)),withdrawals_yen:sum(portfolios.map(p=>p.withdrawals_yen)),difference_yen:complete?sum(portfolios.map(p=>p.difference_yen)):null,members:o.members};});
  const latest=observations.at(-1),series=[{key:'all',label:history.scope_label||'投資口座全体',metric:'capital',points:observations.map(o=>({observation_id:o.observation_id,observed_at:o.observed_at,date:o.date,yen:o.difference_yen,awaiting_balance:o.awaiting_balance,members:o.members,evidence_key:'investment-capital-point:'+o.observation_id+':all'}))}];
  for(const g of groups)series.push({key:g.key,label:g.label,metric:'capital',points:observations.map(o=>{const p=o.portfolios.find(p=>p.key===g.key);return {observation_id:o.observation_id,observed_at:o.observed_at,date:o.date,yen:p.difference_yen,awaiting_balance:p.awaiting_balance,members:g.account_ids.join('|'),evidence_key:'investment-capital-point:'+o.observation_id+':'+g.key};})});
  for(const s of series)s.trend=balanceTrend(s.points);
  return {...latest,portfolios:latest?.portfolios||[],series,observations,pending:pending.filter(p=>!p.before_reset),scope:'取込済みの入出金と残高から計算した参考差額。売買単位の運用損益・税務上の譲渡損益ではありません。'};
}
