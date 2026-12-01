// Read-only reconciliation of a checkout's product lines and its bank/card
// payments. A unique full partition is required, not just a matching total.
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const days=(a,b)=>Math.abs(Date.parse(a+'T00:00:00Z')-Date.parse(b+'T00:00:00Z'))/86400000;
const merchant=s=>/amazon/i.test(s)?'amazon':/楽天/.test(s)?'rakuten':/yahoo/i.test(s)?'yahoo':null;
const meaningful=s=>norm(s).replace(/^rt[（(][^）)]+[）)]/,'');
function identityMatch(payment,components){
  const text=meaningful(payment.description).replace(/[x×*]\d+(?:点|個|本|袋)?$/,'');
  if(!text)return 'generic';if(merchant(text))return 'merchant';
  const products=components.filter(c=>c.amount_yen<0).map(c=>norm(c.description));
  if(text.length>=4&&products.some(p=>p.includes(text)))return 'product';
  if(/^(monitor|モニター)$/.test(text)&&products.some(p=>/monitor|モニター/.test(p)))return 'product';
  // A broad medicine memo only corroborates a basket anchored by an explicit
  // merchant or another product. It is never sufficient on its own.
  if(/^(ビタミン剤?|医薬品|サプリ(?:メント)?)$/.test(text)&&products.some(p=>/医薬品|ビタミン|サプリメント/.test(p)))return 'category';
  return 'conflict';
}
function uniquelyAllocate(payments,components,shop){
  if(!payments.length)return {status:'no_payment'};
  if(components.length>12||payments.length>12||components.some(c=>!Number.isSafeInteger(c.amount_yen)||Math.abs(c.amount_yen)>999999999999))return {status:'limit'};
  const full=(1<<components.length)-1,sums=new Array(full+1).fill(0),positive=new Array(full+1).fill(false),choices=new Map();
  for(let mask=1;mask<=full;mask++){const bit=mask&-mask,index=31-Math.clz32(bit),prior=mask^bit;sums[mask]=sums[prior]-components[index].amount_yen;positive[mask]=positive[prior]||components[index].amount_yen<0;if(positive[mask]&&sums[mask]>0){if(!choices.has(sums[mask]))choices.set(sums[mask],[]);choices.get(sums[mask]).push(mask);}}
  const ordered=[...payments].sort((a,b)=>a.amount_yen-b.amount_yen),solutions=[];let visited=0,limited=false;
  function walk(index,remaining,allocations){
    if(++visited>50000){limited=true;return;}if(solutions.length>1)return;
    if(!remaining){const anchored=allocations.some(a=>a.identity==='merchant'&&merchant(a.payment.description)===shop)||allocations.some(a=>a.identity==='product')&&allocations.every(a=>['product','category'].includes(a.identity));if(anchored)solutions.push(allocations);return;}
    if(index===ordered.length)return;
    const p=ordered[index];for(const mask of choices.get(-p.amount_yen)||[]){if((remaining&mask)!==mask)continue;const lines=components.filter((_,i)=>mask&(1<<i)),identity=identityMatch(p,lines);if(identity!=='conflict')walk(index+1,remaining^mask,[...allocations,{payment:p,components:lines,identity}]);if(solutions.length>1||limited)return;}
    walk(index+1,remaining,allocations);
  }
  walk(0,full,[]);return {status:limited?'limit':solutions.length>1?'ambiguous':solutions.length===1?'matched':'no_match',allocation:!limited&&solutions.length===1?solutions[0]:null};
}
export function projectPurchaseBatches(db,rows){
  if(!rows.length)return rows;
  const get=db.prepare('SELECT * FROM source_transactions WHERE id=?'),originals=new Map(rows.map(r=>[r.id,get.get(r.id)])),ids=rows.map(r=>r.id),metas=new Map();for(let start=0;start<ids.length;start+=500){const chunk=ids.slice(start,start+500),marks=chunk.map(()=>'?').join(',');for(const m of db.prepare('SELECT * FROM moneyforward_me_matches WHERE me_id IN ('+marks+') OR moneytree_id IN ('+marks+')').all(...chunk,...chunk))metas.set(m.me_id,m);}const bankPairs=new Map([...metas.values()].filter(m=>m.moneytree_id!=null).map(m=>[m.moneytree_id,m]));
  const attached=new Set(db.prepare('SELECT me_id,moneytree_id,bank_me_id FROM me_purchase_links').all().flatMap(r=>[r.me_id,r.moneytree_id,r.bank_me_id])),posted=new Set(db.prepare('SELECT source_transaction_id FROM journal_entries WHERE source_transaction_id IS NOT NULL').all().map(r=>r.source_transaction_id));
  const unlinked=new Set(db.prepare("SELECT h.me_id FROM me_purchase_history h WHERE h.action='unlink' AND h.id=(SELECT MAX(h2.id) FROM me_purchase_history h2 WHERE h2.me_id=h.me_id)").all().map(r=>r.me_id));
  const blocks=db.prepare('SELECT source_key,status FROM source_account_reviews WHERE block_auto=1').all(),blocked=new Set(blocks.map(r=>r.source_key)),productBlocked=new Set(blocks.filter(r=>r.status!=='payment_reconciliation').map(r=>r.source_key));
  const groups=new Map(),payments=[],reviews=new Map();
  for(const r of rows){
    const raw=originals.get(r.id),m=metas.get(r.id),shop=merchant(r.source_account);if(!raw||r.status==='ignored'||attached.has(r.id))continue;const sourceKey=JSON.stringify([raw.source,raw.source_account,raw.source_account_label||raw.source_account]);if((shop?productBlocked:blocked).has(sourceKey))continue;
    const meProduct=r.source==='moneyforward-me'&&m&&!['distinct','matched','auto'].includes(m.state)&&!unlinked.has(r.id),directProduct=r.source==='moneyforward-direct'&&!['pending','changed','distinct'].includes(r.remote_state);
    if(shop&&(meProduct||directProduct)&&!posted.has(r.id)){
      if(r.amount_yen<0&&(meProduct?m.included===1&&m.transfer===0:r.included_in_total)||r.amount_yen>0&&/割引|ポイント|ギフト券|ショッピングカード/.test(r.description)){const key=shop+':'+r.occurred_on+':'+r.source+':'+raw.source_account;if(!groups.has(key))groups.set(key,{key,shop,date:r.occurred_on,components:[]});groups.get(key).components.push({...raw,description:r.description});}
    }
    const pair=bankPairs.get(r.id);let payload;try{payload=JSON.parse(raw.payload_json).raw;}catch{}
    const held=['pending','changed','distinct'].includes(r.remote_state),mirrored=pair&&['auto','matched'].includes(pair.state)&&pair.included===0&&pair.transfer===1,bank=r.source==='moneytree-mcp'&&payload?.currency==='JPY'&&(payload?.category_type==='expense'||r.cash_account_type==='credit')||r.source==='moneyforward-direct';
    if(!shop&&bank&&r.amount_yen<0&&!held&&(mirrored||r.included_in_total)&&!posted.has(r.id)&&!posted.has(pair?.me_id)&&(r.cash_account_type==='credit'||/^RT\s*[（(]|amazon|楽天|yahoo/i.test(r.description)))payments.push({...r,bank_me_id:pair?.me_id||null});
  }
  const proposals=[];
  for(const group of groups.values()){
    const total=-group.components.reduce((s,r)=>s+r.amount_yen,0);if(total<=0)continue;
    const candidates=payments.filter(p=>-p.amount_yen<=total&&days(p.occurred_on,group.date)<=3),result=uniquelyAllocate(candidates,group.components,group.shop);
    if(!result.allocation){for(const c of group.components)reviews.set(c.id,{key:group.key,status:result.status,candidate_ids:candidates.map(p=>p.id),reason:result.status==='ambiguous'?'商品と支払の組合せが複数あります':result.status==='limit'?'安全に比較できる件数を超えたため自動照合を保留しました':'商品・摘要・前後3日の支払に、一意に全額一致する組合せが見つかりません'});continue;}
    proposals.push({...group,total,allocation:result.allocation});
  }
  const claims=new Map();for(const g of proposals)for(const a of g.allocation)claims.set(a.payment.id,(claims.get(a.payment.id)||0)+1);
  const updates=new Map(),hidden=new Set();
  for(const g of proposals){if(g.allocation.some(a=>claims.get(a.payment.id)!==1)){for(const c of g.components)reviews.set(c.id,{key:g.key,status:'conflict',candidate_ids:g.allocation.map(a=>a.payment.id),reason:'同じ支払に複数の注文・取得元が対応するため自動照合を保留しました'});continue;}
    for(const a of g.allocation){const products=a.components.filter(c=>c.amount_yen<0),proof={version:2,key:g.key,order_date:g.date,bank_ids:g.allocation.map(a=>a.payment.id),order_ids:g.components.map(c=>c.id),group_net_yen:g.total,components:a.components.map(c=>({source_id:c.id,date:c.occurred_on,description:c.description,category:c.category,amount_yen:c.amount_yen})),identity:a.identity,reason:'通販の商品・値引き・充当と、前後3日以内の実決済が摘要・商品情報を含めて一意の組合せで全額一致',bank_me_id:a.payment.bank_me_id};
      updates.set(a.payment.id,{...a.payment,included_in_total:1,purchase_valid:true,purchase_transfer:0,purchase_projection:proof,purchase_source_ids:products.map(c=>c.id),purchase_description:products.map(c=>c.description).join(' ／ '),purchase_category:[...new Set(products.map(c=>c.category))].join(' ／ ')});for(const c of a.components)hidden.add(c.id);
    }
  }
  return rows.filter(r=>!hidden.has(r.id)).map(r=>updates.get(r.id)||(reviews.has(r.id)?{...r,purchase_review:reviews.get(r.id)}:r));
}
