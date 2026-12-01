const sum=rows=>rows.reduce((n,v)=>n+v,0);
const ids=rows=>JSON.stringify([...rows].sort((a,b)=>a-b));
const groupKey=r=>JSON.stringify([Number(r.date.slice(5,7))-1,r.account_id,r.sub_account_key,r.tax_code,r.invoice_class]);

// Only distribute a saved aggregate when its current source lines match exactly.
// Remainders are display allocations; no journal or saved calculation is changed.
function distribute(rows,target,bps){
  const parts=rows.map((r,i)=>{const ideal=(r.debit_yen-r.credit_yen)*bps/10000,base=Math.floor(ideal);return {i,base,fraction:ideal-base};});
  const remainder=target-sum(parts.map(p=>p.base));
  if(!Number.isSafeInteger(remainder)||remainder<0||remainder>parts.length)return null;
  const order=[...parts].sort((a,b)=>b.fraction-a.fraction||a.i-b.i);
  for(let i=0;i<remainder;i++)order[i].base++;
  return parts.map(p=>p.base);
}

export function expenseDetails({groups,sourceRows,assets,adopted,recorded,future,monthlyEstimate,monthAmounts,year,asOf,budget=[]}){
  const current=[...Map.groupBy(sourceRows,groupKey)].map(([key,rows])=>({key,rows,raw:sum(rows.map(r=>r.debit_yen-r.credit_yen)),ids:ids(rows.map(r=>r.journal_id)),month:Number(rows[0].date.slice(5,7))-1,account:rows[0].account}));
  const used=new Set(),details=[],categories=new Map(),unresolved=[];
  const category=(key,account,sub,scope)=>{if(!categories.has(key))categories.set(key,{key,account,sub_account_name:sub,scope,raw_yen:0,adopted_yen:0,count:0,rates:[]});return categories.get(key);};
  for(const [index,g] of groups.entries()){
    const candidates=current.filter(c=>!used.has(c.key)&&c.month===g.month&&c.account===g.account&&c.raw===g.raw&&c.ids===ids(g.journal_ids)&&
      (g.account_id==null||g.account_id===c.rows[0].account_id)&&(g.sub_account_key===undefined||g.sub_account_key===c.rows[0].sub_account_key)&&
      (g.tax_code===undefined||g.tax_code===c.rows[0].tax_code)&&(g.invoice_class===undefined||g.invoice_class===c.rows[0].invoice_class));
    const found=candidates.length===1?candidates[0]:null,bps=g.rule?.business_bps??10000;
    const amounts=found?distribute(found.rows,g.business_yen,bps):null;
    const sub=found?.rows[0].sub_account_name||g.sub_account_name||'',key='ledger:'+JSON.stringify([g.account,found?.rows[0].sub_account_key??g.sub_account_key??sub]);
    const c=category(key,g.account,sub,'ledger');c.raw_yen+=g.raw;c.adopted_yen+=g.business_yen;c.count+=found?.rows.length||g.journal_ids.length;if(!c.rates.includes(bps))c.rates.push(bps);
    if(found&&amounts){
      used.add(found.key);
      found.rows.forEach((r,i)=>details.push({key:`line-${r.line_id}-${r.segment_no}`,category_key:key,scope:'ledger',date:r.date,date_label:r.date,account:r.account,sub_account_name:r.sub_account_name||'',description:r.description,memo:r.memo||'',tax_name:r.tax_long_name||r.tax_name||r.tax_code,raw_yen:r.debit_yen-r.credit_yen,business_bps:bps,adopted_yen:amounts[i],entry_no:r.entry_no,book_url:r.book_url,source_snapshot_id:r.source_snapshot_id,source_sha256:r.source_sha256,group_index:index,line_label:r.line_label||String(r.line_no),counter_accounts:r.counter_accounts||[]}));
    }else{
      unresolved.push(index);details.push({key:'unmatched-'+index,category_key:key,scope:'ledger',date:`${year}-${String(g.month+1).padStart(2,'0')}-01`,date_label:`${g.month+1}月の集計`,account:g.account,sub_account_name:sub,description:'保存版の集計：元帳との対応を一意に確認できません。元仕訳の確認が必要です。',memo:'集計額のまま保持。明細別の採用額を推定していません。',raw_yen:g.raw,business_bps:bps,adopted_yen:g.business_yen,group_index:index,unmatched:true,related_journals:g.journals||[]});
    }
  }
  for(const b of budget){const key='budget:'+b.key,c=category(key,'経費予算',b.label,'budget');c.raw_yen=b.annual_yen;c.adopted_yen=b.expense_yen;c.count=1;details.push({key,category_key:key,scope:'budget',date:`${year}-12-31`,date_label:`${year}年の予算`,account:'経費予算',sub_account_name:b.label,description:b.label,memo:b.source_sheet?`Excel「${b.source_sheet}」${b.source_cell} を元にした予算。${b.note||''}`:b.note||'この案の入力した予算',raw_yen:b.annual_yen,business_bps:Math.round((b.expense_pct||0)*100),adopted_yen:b.expense_yen});}
  for(const [i,a] of assets.entries()){
    const key='asset:'+a.key,raw=a.result.depreciation_yen??null,business=a.result.business_yen??0;
    const c=category(key,'減価償却費',a.name,'depreciation');c.raw_yen=raw;c.adopted_yen=business;c.count=1;
    details.push({key:'asset-'+i,category_key:key,scope:'depreciation',date:`${year}-12-31`,date_label:`${year}年分`,account:'減価償却費',sub_account_name:a.name,description:a.name+'の年間減価償却（台帳の事業分）',memo:a.basis||'',raw_yen:raw,business_bps:raw?Math.round(business/raw*10000):null,adopted_yen:business,book_url:'/closing#assetSection',entry_no:'固定資産台帳'});
  }
  const asOfMonth=Number(asOf.slice(5,7));
  const reference=Array.from({length:Math.min(3,asOfMonth-1)},(_,i)=>asOfMonth-i-1).reverse().map(month=>({month,adopted_yen:monthAmounts?.[month-1]??null}));
  if(future){
    const key='forecast';const c=category(key,'残り期間の経費見込み','科目別には未配分','forecast');c.raw_yen=null;c.adopted_yen=future;c.count=1;
    details.push({key,category_key:key,scope:'forecast',date:`${year}-12-31`,date_label:`${asOfMonth}月残り〜12月`,account:c.account,sub_account_name:c.sub_account_name,description:'年末までの事業経費見込み（実際の支払明細ではありません）',memo:`直近3完了月の事業経費の中央値 ${monthlyEstimate??'未確認'}円を残り期間に適用。`,raw_yen:null,business_bps:null,adopted_yen:future});
  }
  const represented=sum(details.map(r=>r.adopted_yen)),adjustment=adopted-represented;
  if(adjustment){const key='adjustment',c=category(key,'年間経費の採用額への調整','','adjustment');c.raw_yen=null;c.adopted_yen=adjustment;c.count=1;details.push({key,category_key:key,scope:'adjustment',date:`${year}-12-31`,date_label:`${year}年分`,account:c.account,sub_account_name:'',description:'年間合計の直接入力・追加の経費・端数などによる、内訳合計との差額',memo:'計算条件の年間合計・追加経費の入力を確認してください。',raw_yen:null,business_bps:null,adopted_yen:adjustment});}
  const duplicates=[...Map.groupBy(details.filter(r=>r.scope==='ledger'&&!r.unmatched&&r.raw_yen>0),r=>JSON.stringify([r.date,r.account,r.raw_yen]))].filter(([,rows])=>rows.length>1).map(([key,rows])=>{rows.forEach(r=>{r.same_amount_group=key;r.same_amount_count=rows.length;});return {key,count:rows.length,raw_yen:rows[0].raw_yen,detail_keys:rows.map(r=>r.key)};});
  return {detail_rows:details,categories:[...categories.values()].sort((a,b)=>b.adopted_yen-a.adopted_yen),unresolved_groups:unresolved,
    duplicate_groups:duplicates,
    detail_total:sum(details.map(r=>r.adopted_yen)),recorded_total:recorded,future_basis:{monthly_estimate_yen:monthlyEstimate??null,reference,as_of:asOf},
    allocation_note:'按分後の明細額は、保存された集計額と合うよう1円単位の端数を配分した内訳表示です。元帳や経費の計算は変更していません。'};
}
