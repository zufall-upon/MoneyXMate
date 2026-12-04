import {holdingsView} from './investment-holdings.mjs';
import {attachHoldingProfits} from './holding-profit.mjs';
import {investmentSeries} from './investment-series.mjs';
import {investmentSourceHash} from './investment-history.mjs';
export {investmentSourceHash} from './investment-history.mjs';
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'').replace(/^(振替支払|自払|出金)/,'');
export function projectInvestmentPurposes(db,rows){
  const get=db.prepare('SELECT * FROM source_transactions WHERE id=?'),rules=[];
  for(const s of db.prepare("SELECT id,payload_json FROM mcp_snapshots WHERE provider IN ('moneyxmate-user','moneyownmate-user') AND scope='cash-purpose' ORDER BY id DESC").all()){
    let p;try{p=JSON.parse(s.payload_json);}catch{continue;}const anchor=get.get(p.source_id);if(!['investment_transfer','investment_receipt'].includes(p.kind)||p.confirmed_by!=='user'||!anchor||p.source_sha256!==investmentSourceHash(anchor)||(p.kind==='investment_transfer'?anchor.amount_yen>=0:anchor.amount_yen<=0))continue;rules.push({p,anchor,snapshot_id:s.id});
  }
  if(!rules.length)return rows;
  return rows.map(row=>{const own=get.get(row.id);if(!own||!own.amount_yen)return row;const rule=rules.find(({p,anchor})=>own.id===anchor.id||Math.sign(own.amount_yen)===Math.sign(anchor.amount_yen)&&p.scope==='same_account_payee'&&own.source===anchor.source&&own.source_account===anchor.source_account&&norm(own.description)===norm(anchor.description));return rule?{...row,cash_purpose:{kind:rule.p.kind,receipt_kind:rule.p.receipt_kind||null,destination:rule.p.destination_label,institution_key:rule.p.destination_institution,confirmation_snapshot_id:rule.snapshot_id,anchor_source_id:rule.anchor.id,basis:own.id===rule.anchor.id?'本人が証券口座への入金と確認':'同じ口座・同じ振替先の本人確認済み記録から判別'}}:row;});
}
export function dashboardInvestments(db,sources,savings,{month,as_of}){
  const history=investmentSeries(db),balances=history.balances;
  const holdings=holdingsView(db,as_of,history.retirement_excluded);
  attachHoldingProfits(holdings,balances);
  const totals=[...Map.groupBy(balances,r=>r.currency)].map(([currency,rows])=>({currency,amount:Math.round(rows.reduce((n,r)=>n+r.amount,0)*100)/100}));
  const transfers=sources.filter(r=>r.occurred_on.startsWith(month)&&r.occurred_on<=as_of&&r.cash_purpose?.kind==='investment_transfer').map(r=>({source_id:r.id,date:r.occurred_on,label:r.cash_purpose.destination+'への入金',amount_yen:-r.amount_yen,original:r.description,basis:r.cash_purpose.basis,confirmation_snapshot_id:r.cash_purpose.confirmation_snapshot_id}));
  const contributions=savings.parts.filter(p=>/nisa/i.test(p.label)).flatMap(p=>p.details.map(d=>({...d,label:p.label})));
  return {...history,holdings,month,as_of,totals,transfers,transfers_yen:transfers.reduce((n,r)=>n+r.amount_yen,0),contributions,contributions_yen:contributions.reduce((n,r)=>n+r.amount_yen,0),purchases_yen:null,notes:['証券口座への入金と商品購入は別です。入金を購入額や利益へ重ねません。','残高はMoneytree取得時点の口座残高です。含み損益は別途取得した銘柄の評価日に基づきます。','USDは同じ取得日以前7日以内のECB公表レートで円換算します。日付・式・取得原本を確認できます。','投資口座の購入・売却明細は今回のMCP取得では取得できませんでした。0円とは扱いません。']};
}
