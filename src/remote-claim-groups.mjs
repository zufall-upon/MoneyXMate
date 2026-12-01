// Repeated equal payments can be reconciled as a closed multiset. This proves
// the count and total, not the identity of each provider's individual ID.
export function balancedClaimGroups(work,claimKey,ctx,normalize){
  const groups=new Map(),result=new Map();
  for(const item of work){
    if(item.decision||item.priorDecision||item.changed)continue;
    const strong=item.list.filter(c=>c.strong);
    if(strong.length<2||strong.length!==item.list.length)continue;
    if(strong.some(c=>ctx.booked.has(c.id)||c.occurred_on!==item.r.occurred_on||normalize(ctx.byId.get(c.id)?.description)!==normalize(item.r.description)))continue;
    const key=JSON.stringify([item.row.source_account,item.r.occurred_on,item.r.amount_yen,normalize(item.r.description),item.r.memo||'',item.r.source_status,strong.map(c=>c.id).sort((a,b)=>a-b)]);
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);
  }
  for(const items of groups.values()){
    const targets=items[0].list.map(c=>c.id).sort((a,b)=>a-b),members=new Set(items);
    if(items.length!==targets.length)continue;
    // A different incoming record, including an uncertain or manual claim,
    // makes this component open and prevents automatic reconciliation.
    if(work.some(other=>!members.has(other)&&other.decision?.kind!=='distinct'&&other.list.some(c=>targets.includes(c.id)&&claimKey(other,c.id)===claimKey(items[0],c.id))))continue;
    const used=new Set(),ordered=[...items].sort((a,b)=>Number(!targets.includes(a.old?.canonical_source_id))-Number(!targets.includes(b.old?.canonical_source_id))||a.r.external_id.localeCompare(b.r.external_id));
    for(const item of ordered){const previous=item.old?.canonical_source_id,id=targets.includes(previous)&&!used.has(previous)?previous:targets.find(id=>!used.has(id));used.add(id);result.set(item,{canonical:id,evidence:{kind:'equal-payment-multiset',source_ids:items.map(i=>i.row.id).sort((a,b)=>a-b),canonical_ids:targets,count:items.length,unit_amount_yen:item.r.amount_yen,total_yen:item.r.amount_yen*items.length,individual_identity:false,reason:'同一口座・日付・摘要・金額・件数が取得元間で一致。集合で照合し、個々のID対応は特定していません'}});}
  }
  return result;
}
