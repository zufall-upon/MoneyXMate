import {compatibleBankDescription} from './feed-accounts.mjs';
// Independent of remote_projection_links: check the economic records actually
// counted by the dashboard, including two different original transaction IDs.
export function crossFeedDuplicates(sources,countedIds){
 const counted=new Set(countedIds),buckets=new Map(),duplicates=[];
 for(const source of sources){if(!counted.has(source.id)||!source.account_identity_key||source.remote_state==='distinct')continue;const key=JSON.stringify([source.account_identity_key,source.occurred_on,source.amount_yen]);if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(source);}
 for(const rows of buckets.values())for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){
  const a=rows[i],b=rows[j];if(a.source===b.source||!compatibleBankDescription(a.description,b.description))continue;duplicates.push({source_ids:[a.id,b.id],date:a.occurred_on,amount_yen:a.amount_yen,reason:'異なる取得元・別IDの明細を、同じ金融口座・同日・同額・対応する摘要で重ねて計上しています'});
 }return duplicates;
}
