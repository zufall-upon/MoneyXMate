import {plannerScenario,plannerActuals} from './planner.mjs';
import {buildYearEndForecast} from './planner-forecast.mjs';
import {calculatePlanner,validatePlanner} from './planner-model.mjs';
import {dataRevision} from './data-revision.mjs';
const cache=new WeakMap(),todayJapan=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}),sum=rs=>rs.reduce((n,r)=>n+r,0);
export function latestPlanner(db,id,{today=todayJapan()}={}){
 const saved=plannerScenario(db,id),revision=dataRevision(db),date=saved.input.year<Number(today.slice(0,4))?saved.input.year+'-12-31':saved.input.year>Number(today.slice(0,4))?saved.input.as_of:today,key=JSON.stringify([id,saved.version,revision,date]);
 if(!cache.has(db))cache.set(db,new Map());const memo=cache.get(db);if(memo.has(key))return memo.get(key);
 const input=structuredClone(saved.input),actuals=plannerActuals(db,input.year,date),fb=input.forecast_basis,manual=[];actuals.receivable_scenario_id=Number(id);
 input.as_of=date;
 if(fb?.kind==='year-end'){
  const tax=structuredClone(input.tax),sales=structuredClone(input.monthly_sales),oldExpenses=fb.annual_business_expense,oldSmall=sum((fb.deduction_evidence||[]).filter(d=>d.kind==='small').map(d=>d.amount)),oldSocial=(fb.recorded_deductions||0)+(fb.remaining_deductions||0)-oldSmall;
  buildYearEndForecast(db,input,actuals,{sales_forecast:Object.fromEntries(sales.filter(m=>m.month>Number(date.slice(5,7))).map(m=>[m.month,m.amount])),receipt_schedule:Object.fromEntries(sales.map(m=>[m.month,{receipt_date:m.receipt_date,...(m.receipt_precision?{receipt_precision:m.receipt_precision}:{})}]))});
  for(const m of sales){const forecast=m.amount!==(fb.revenue_months?.[m.month-1]??0);if(m.month>Number(date.slice(5,7))||m.reviewed===true||forecast){const actual=input.monthly_sales[m.month-1];if(forecast&&m.amount>0&&!m.reviewed&&!input.forecast_basis.vat_unresolved_months.some(r=>r.month===m.month))input.forecast_basis.vat_unresolved_months.push({month:m.month,mixed:false,basis:'保存した売上見込みの税率・源泉額は未確認'});Object.assign(actual,m,...(forecast&&m.mode==='total'&&Number.isFinite(m.amount)&&Number.isFinite(actual.amount)?[{amount:Math.max(m.amount,actual.amount)}]:[]));}}
  for(const [field,generated] of [['business_expense_override',oldExpenses],['social_override',oldSocial],['small_override',oldSmall]])if(tax[field]!=null&&tax[field]!==generated){input.tax[field]=tax[field];manual.push(field);}
  input.sales=structuredClone(saved.input.sales.filter(s=>input.monthly_sales[s.month-1].mode==='details'));
  input.forecast_basis={...fb,...input.forecast_basis};
 }
 const checked=validatePlanner(input),result=calculatePlanner(checked,actuals),syncTable=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mf_journal_sync_runs'").get(),mf=syncTable?db.prepare('SELECT id,status,checked_at,report_json FROM mf_journal_sync_runs WHERE year=? ORDER BY id DESC LIMIT 1').get(input.year):null;
 const missing=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_import_heads'").get()?db.prepare(`SELECT DISTINCT t.id,t.occurred_on,t.description,t.amount_yen FROM remote_import_heads h JOIN remote_import_transactions r ON r.id=h.record_id JOIN remote_projection_links p ON p.record_id=r.id JOIN source_transactions t ON t.id=p.canonical_source_id WHERE r.source_status='registered' AND r.amount_yen<0 AND t.occurred_on BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM moneyforward_journals m WHERE m.office_code=h.office_code AND m.source_transaction_key=h.external_id)`).all(input.year+'-01-01',date):[];
 const live={mode:'latest',calculated_at:new Date().toISOString(),as_of:date,source_revision:revision,base_version:saved.version,base_as_of:saved.input.as_of,manual_overrides:manual,mf_journals:mf?{id:mf.id,status:mf.status,checked_at:mf.checked_at,error:JSON.parse(mf.report_json).error||null}:null,unreflected_registered:missing,unreflected_yen:sum(missing.map(r=>-r.amount_yen))};
 const state={...saved,input:checked,actuals,result,live,view_mode:'latest',comparison_actuals_mode:'latest'};memo.set(key,state);while(memo.size>8)memo.delete(memo.keys().next().value);return state;
}
export function recalculateLatestPlans(db,today=todayJapan()){
 const year=Number(today.slice(0,4)),plans=db.prepare('SELECT id FROM planner_scenarios WHERE year=? ORDER BY id').all(year).map(s=>latestPlanner(db,s.id,{today}));
 return {status:'complete',as_of:today,plans:plans.map(p=>({id:p.id,base_version:p.version,calculated_at:p.live.calculated_at,unreflected_count:p.live.unreflected_registered.length,taxes:p.result.taxes})),note:'最新実績で再計算。保存した版と登録予算は変更していません'};
}
