import {japanTransactionDate} from './transaction-date.mjs';
// Read-only description projection. The first imported source and every MCP
// snapshot remain intact. Never use a description from a changed amount/date,
// another account, an incomplete page, or a guessed same-amount transaction.
const cache=new WeakMap();
const key=r=>String(r.account_id)+':'+String(r.id);
const dateOK=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function observations(db){
  const hasHistory=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moneytree_fetch_history'").get(),stamp=db.prepare("SELECT MAX(id) id,COUNT(*) n FROM mcp_snapshots WHERE provider='moneytree' AND scope='transactions' AND method='show_transactions'").get(),history=hasHistory?db.prepare('SELECT MAX(id) id,COUNT(*) n FROM moneytree_fetch_history').get():{},token=[stamp.id,stamp.n,history.id,history.n].join(':'),prior=cache.get(db);
  if(prior?.token===token)return prior.rows;
  const rows=new Map();
  const snapshots=db.prepare("SELECT id,request_json,payload_json,retrieved_at FROM mcp_snapshots WHERE provider='moneytree' AND scope='transactions' AND method='show_transactions' ORDER BY id").all(),byId=new Map(snapshots.map(s=>[s.id,s])),latestEvents=new Map(snapshots.map(s=>[s.id,{hwm:s.id,sequence:0,snapshot:s}]));
  // Payload snapshots are content-deduplicated. A fetch occurrence records when
  // an old payload reappears (e.g. a user clears a previously added store name).
  // The snapshot high-water mark orders legacy snapshots and replay events even
  // when clocks are equal, without rewriting a historical snapshot timestamp.
  if(hasHistory)for(const h of db.prepare('SELECT * FROM moneytree_fetch_history ORDER BY id').all()){const s=byId.get(h.snapshot_id);if(s)latestEvents.set(s.id,{hwm:h.snapshot_hwm,sequence:h.id,snapshot:{...s,retrieved_at:h.observed_at},fetch_id:h.id});}
  const events=[...latestEvents.values()].sort((a,b)=>a.hwm-b.hwm||a.sequence-b.sequence);
  for(const event of events){const s=event.snapshot;
    let p,request;try{p=JSON.parse(s.payload_json);request=JSON.parse(s.request_json);}catch{continue;}
    if(!dateOK(p.startDate)||!dateOK(p.endDate)||p.startDate>p.endDate||!Array.isArray(p.transactions)||p.totalCount!==p.transactions.length)continue;
    const seen=new Set();let valid=true;for(const r of p.transactions){const day=japanTransactionDate(r.date),k=key(r);if(!dateOK(day)||day<p.startDate||day>p.endDate||!Number.isSafeInteger(r.id)||!Number.isSafeInteger(r.account_id)||!Number.isSafeInteger(r.amount)||r.currency!=='JPY'||seen.has(k)){valid=false;break;}seen.add(k);}if(!valid)continue;
    for(const r of p.transactions)rows.set(key(r),{snapshot_id:s.id,...(event.fetch_id?{fetch_id:event.fetch_id}:{}),retrieved_at:s.retrieved_at,request,raw:r,description:typeof r.description==='string'?r.description.trim()||'摘要なし':'摘要なし'});
  }
  cache.set(db,{token,rows});return rows;
}
export function projectMoneytreeDescriptions(db,rows){
  if(!rows.some(r=>r.source==='moneytree-mcp'))return rows;
  const latest=observations(db),original=db.prepare('SELECT * FROM source_transactions WHERE id=?');
  return rows.map(row=>{
    if(row.source!=='moneytree-mcp')return row;
    const own=original.get(row.id);if(!own?.external_id)return row;
    const o=latest.get(own.source_account+':'+own.external_id);
    if(!o||japanTransactionDate(o.raw.date)!==own.occurred_on||o.raw.amount!==own.amount_yen||o.description===own.description)return row;
    return {...row,description:o.description,moneytree_description:{...o,original_description:own.description,source_id:own.id}};
  });
}
export const moneytreeObservations=db=>[...observations(db).values()];
