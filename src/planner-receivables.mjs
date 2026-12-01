import {isCalendarDate} from './mcp-history.mjs';
import {arHash} from './receivable-state.mjs';

// A month-only receipt is placed at month end for cash calculations. It remains
// explicitly month precision everywhere presented to the user, not a promised day.
export function receiptDate(row){
  if(row.receipt_date==null||row.receipt_date==='')return null;
  if(!isCalendarDate(row.receipt_date))throw Error('入金予定日を確認してください');
  if(row.receipt_precision!=='month')return row.receipt_date;
  return new Date(Date.UTC(Number(row.receipt_date.slice(0,4)),Number(row.receipt_date.slice(5,7)),0)).toISOString().slice(0,10);
}
export function plannedSales(input){
  return input.monthly_sales.flatMap(m=>(m.mode==='details'?input.sales.filter(s=>s.month===m.month):[{...m,key:'month-'+m.month}]).filter(s=>s.amount>0).map(s=>{
    const gross=Math.round(s.tax_mode==='net'?s.amount*(100+s.tax_rate)/100:s.amount),salesMonth=input.year+'-'+String(m.month).padStart(2,'0');
    return {key:s.key,sales_year:input.year,sales_month:salesMonth,label:s.name||m.month+'月の売上見込み',gross_yen:gross,amount_yen:gross-s.withholding,withholding_yen:s.withholding,tax_rate:s.tax_rate,account:s.account,receipt_date:receiptDate(s),needs_review:!receiptDate(s),receipt_precision:s.receipt_precision||'day',state:'forecast'};
  }));
}
// Realization replaces an explicit portion, rather than adding an invoice on
// top of its forecast. Saved alternative scenarios remain independent.
export function realizedSales(input,projection={},scenarioId){
  const rows=[],docs=projection.documents||[],links=projection.realizations||[],receipts=projection.receipts||[];
  for(const f of plannedSales(input)){
    const key='plan:'+scenarioId+':'+f.key,matched=links.filter(r=>r.state==='active'&&r.forecast_key===key);
    if(!matched.length){rows.push(f);continue;}
    const consumed=matched.reduce((n,r)=>n+r.forecast_yen,0);
    if(consumed>f.gross_yen||matched.some(r=>r.forecast_hash!==arHash(f)||!docs.some(d=>d.key===r.document_key&&d.valid&&!d.blocked_by_receipt&&d.journal_status==='posted'&&d.journal_hash===r.document_hash))){rows.push({...f,needs_review:true,review_reason:'実現に対応した見込み・元仕訳が更新されています'});continue;}
    const remaining=f.gross_yen-consumed,withholding=Math.round(f.withholding_yen*remaining/f.gross_yen);
    if(remaining)rows.push({...f,gross_yen:remaining,amount_yen:remaining-withholding,withholding_yen:withholding});
    for(const r of matched){const d=docs.find(d=>d.key===r.document_key),allocations=receipts.filter(p=>p.valid).flatMap(p=>p.allocations.filter(a=>a.document_key===d.key).map(a=>({...a,date:p.occurred_on}))),paid=allocations.reduce((n,a)=>n+a.face_yen,0),withheld=allocations.reduce((n,a)=>n+a.withholding_yen,0),fees=allocations.reduce((n,a)=>n+a.fee_yen,0);
      rows.push({...f,key:'actual-'+d.key,document_key:d.key,label:d.party+(d.invoice_number?' 請求書'+d.invoice_number:''),state:'actual',gross_yen:r.actual_gross_yen,face_yen:d.face_yen,withholding_yen:(d.sales_withholding_yen||0)+d.withholding_yen,tax_rate:d.tax_rate??f.tax_rate,amount_yen:Math.max(0,d.face_yen-paid-Math.max(0,d.withholding_yen-withheld)-Math.max(0,d.fee_yen-fees)),receipt_date:d.due_date||f.receipt_date,receipt_precision:d.due_date?d.due_precision:f.receipt_precision,settlements:allocations,needs_review:false});
    }
  }
  const represented=new Set(rows.map(r=>r.document_key).filter(Boolean)),clean=v=>String(v||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toUpperCase();
  const unlinked=docs.filter(d=>d.journal_status==='posted'&&d.sales_gross_yen>0&&d.sales_date.startsWith(input.year+'-')&&!represented.has(d.key));
  return rows.map(r=>r.state==='forecast'&&unlinked.some(d=>d.sales_date.slice(0,7)===r.sales_month&&(r.key.startsWith('month-')||clean(d.party)===clean(r.label)))?{...r,needs_review:true,review_reason:'同じ売上月の確定した売掛金と、見込みの対応を確認してください'}:r);
}
export function registeredReceivablePlans(input,projection={},own=[],carry=[]){
  const represented=new Set([...own,...carry].map(r=>r.document_key).filter(Boolean)),plans=[],review=[],clean=v=>String(v||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toUpperCase();
  for(const d of (projection.documents||[]).filter(d=>d.sales_date.slice(0,4)<=String(input.year)&&d.journal_status==='posted'&&!represented.has(d.key))){
    const competing=[...own,...carry].some(r=>r.state==='forecast'&&r.sales_month===d.sales_date.slice(0,7)&&r.gross_yen>0&&(r.key.startsWith('month-')||r.key.includes('-month-')||clean(d.party)&&clean(d.party)===clean(r.label)));
    if(competing){review.push(d);continue;}
    if(d.remaining_yen<=0)continue;
    if(!d.valid||d.blocked_by_receipt||!d.due_date||d.due_date<=input.as_of){review.push(d);continue;}
    const allocated=(projection.receipts||[]).filter(r=>r.valid).flatMap(r=>r.allocations).filter(a=>a.document_key===d.key),withheld=allocated.reduce((n,a)=>n+a.withholding_yen,0),fees=allocated.reduce((n,a)=>n+a.fee_yen,0);
    plans.push({key:'registered-'+d.key,document_key:d.key,sales_month:d.sales_date.slice(0,7),sales_year:Number(d.sales_date.slice(0,4)),label:d.party,receipt_date:d.due_date,receipt_precision:d.due_precision,amount_yen:Math.max(0,d.remaining_yen-Math.max(0,d.withholding_yen-withheld)-Math.max(0,d.fee_yen-fees)),state:'actual',carry:Number(d.sales_date.slice(0,4))<input.year});
  }return {plans,review};
}
export function receivablesAt(input,cutoff,rows=plannedSales(input)){
  const items=rows.filter(r=>r.sales_month<=cutoff.slice(0,7)).map(r=>r.state==='actual'?{...r,gross_yen:Math.max(0,r.face_yen-(r.settlements||[]).filter(a=>a.date<=cutoff).reduce((n,a)=>n+a.face_yen,0))}:r).filter(r=>r.state==='actual'?r.gross_yen>0:(!r.receipt_date||r.receipt_date>cutoff));
  return {as_of:cutoff,total_yen:items.reduce((n,r)=>n+r.gross_yen,0),net_receipts_yen:items.reduce((n,r)=>n+r.amount_yen,0),items};
}
export function priorYearReceivables(db,year,asOf,sources=[],projection={}){
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='planner_scenarios'").get();if(!exists)return [];
  const selected=new Set(),rows=[];
  // One latest scenario per sales year. Do not sum alternative plans or revisions.
  for(const p of db.prepare('SELECT s.*,r.input_json FROM planner_scenarios s JOIN planner_revisions r ON r.scenario_id=s.id AND r.version=s.version WHERE s.year<? ORDER BY s.year DESC,s.updated_at DESC,s.id DESC').all(year)){
    if(selected.has(p.year))continue;selected.add(p.year);
    for(const r of realizedSales(JSON.parse(p.input_json),projection,p.id).filter(r=>r.receipt_date?.startsWith(year+'-')&&r.amount_yen>0)){
      const possible=sources.filter(s=>s.included_in_total&&s.amount_yen===r.amount_yen&&s.occurred_on.slice(0,7)===r.receipt_date.slice(0,7)&&!['credit','marketplace'].includes(s.cash_account_type)&&!s.source_transfer);
      rows.push({...r,key:'carry-'+p.id+'-'+r.key,source_scenario_id:p.id,source_version:p.version,source_scenario_name:p.name,carry:true,possible_source_ids:possible.map(s=>s.id),needs_review:r.needs_review||possible.length>0,overdue:r.receipt_date<=asOf});
    }
  }return rows;
}
