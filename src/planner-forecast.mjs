import {dashboardBudget} from './dashboard-budget.mjs';
import {spendingSourceEvidence} from './planner-spending-evidence.mjs';
import {scheduledBudget,spendingAssignments} from './planner-spending.mjs';
import {FORECAST_POLICY} from './calculation-policy.mjs';
import {classifyInvestmentReceipt} from './investment-receipts.mjs';
import {assetCalculation} from './closing.mjs';
import {forecastCash} from './planner-cash.mjs';

const total=rows=>rows.reduce((n,r)=>n+r,0),norm=s=>String(s||'').normalize('NFKC').replace(/[\s・.\-ーｰ()（）]/g,'').replace(/^振込/,'').toUpperCase();
const median=values=>{const v=[...values].sort((a,b)=>a-b);return v.length%2?v[(v.length-1)/2]:(v[v.length/2-1]+v[v.length/2])/2;};
const round=(n,mode)=>mode==='ceil'?Math.ceil(n):mode==='floor'?Math.floor(n):Math.round(n);

// Builds a proposal from frozen facts. It never posts journals or changes imported rows.
export function buildYearEndForecast(db,input,actuals,{sales_forecast={},receipt_schedule={}}={}){
  const priorBasis=input.forecast_basis,year=input.year,asOf=input.as_of,month=Number(asOf.slice(5,7)),lastFull=month-1;
  if(!asOf.startsWith(year+'-'))throw new Error('今年の着地予測は対象年内の基準日で作成してください');
  if(!sales_forecast||typeof sales_forecast!=='object'||Array.isArray(sales_forecast))throw new Error('売上見込みの月と金額を確認してください');
  for(const [key,amount] of Object.entries(sales_forecast))if(!/^(?:[1-9]|1[0-2])$/.test(key)||Number(key)<month||amount!=null&&(!Number.isSafeInteger(amount)||amount<0))throw new Error('売上見込みは基準月以降の月と0円以上の整数で指定してください');
  const importedLines=db.prepare(`SELECT e.id,e.entry_no,e.occurred_on,e.description,a.name account,a.kind,l.account_id,l.sub_account_key,l.sub_account_name,l.debit_yen,l.credit_yen,l.tax_code,l.invoice_class,d.tax_name,d.tax_long_name,COALESCE(m.entered_by,'') journal_type
    FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id LEFT JOIN moneyforward_journals m ON m.journal_entry_id=e.id LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? ORDER BY e.occurred_on,e.id,l.line_no,l.segment_no`).all(`${year}-01-01`,asOf);
  const opening=r=>r.journal_type==='JOURNAL_TYPE_OPENING'||/^(期首残高|開始残高|前期繰越|繰越残高)$/.test(r.description.trim());
  const excludedOpening=[...Map.groupBy(importedLines.filter(opening),r=>r.id).values()].map(rows=>({journal_id:rows[0].id,date:rows[0].occurred_on,label:rows[0].description,positive_cash_yen:total(rows.filter(l=>/現金|普通預金|貯蓄預金|当座預金/.test(l.account)).map(l=>l.debit_yen)),reason:'開始時点の残高。売上・当年の入金ではない'}));
  const lines=importedLines.filter(r=>!opening(r));
  const entries=[...Map.groupBy(lines,r=>r.id).entries()].map(([id,rows])=>({id,date:rows[0].occurred_on,description:rows[0].description,rows}));
  const revenue=Array(12).fill(0),withholding=Array(12).fill(0),expense=Array(12).fill(0),social=Array(12).fill(0),small=Array(12).fill(0),receipts=[],claims=[],receiptReview=[],deductionEvidence=[],expenseEvidence=[];
  const allocations=db.prepare('SELECT * FROM business_allocations WHERE year=?').all(year),groups=new Map();
  for(const line of lines){const m=Number(line.occurred_on.slice(5,7))-1,n=line.debit_yen-line.credit_yen;
    if(line.kind==='revenue')revenue[m]-=n;
    if(/源泉/.test(line.sub_account_name||''))withholding[m]+=n;
    if(line.kind==='expense'&&!['JOURNAL_TYPE_HOME_DEVOTE','JOURNAL_TYPE_DEPRECIATION'].includes(line.journal_type)&&!/減価償却/.test(line.account)){
      const rule=allocations.find(a=>a.account_id===line.account_id&&(a.sub_scope==='all'||a.sub_scope===line.sub_account_key||a.sub_scope==='none'&&!line.sub_account_key));
      const key=JSON.stringify([m,line.account_id,line.sub_account_key,line.tax_code,line.invoice_class]);
      const group=groups.get(key)||{month:m,account:line.account,rule,raw:0,journal_ids:[]};group.raw+=n;group.journal_ids.push(line.id);groups.set(key,group);
    }
    if(line.account==='事業主貸'&&n>0&&(/ネンキン|年金|コクホ|国保|健康保険|小規模企業共済/.test(line.description+' '+(line.sub_account_name||'')))){
      // Ambiguous pension labels remain one deduction candidate, without fabricating an iDeCo split.
      const kind=/小規模企業共済|iDeCo|イデコ/i.test(line.description+' '+(line.sub_account_name||''))?'small':'social';
      (kind==='small'?small:social)[m]+=n;deductionEvidence.push({journal_id:line.id,date:line.occurred_on,amount:n,kind,description:line.description});
    }
  }
  for(const group of groups.values()){const business=group.rule?round(group.raw*group.rule.business_bps/10000,group.rule.rounding):group.raw;expense[group.month]+=business;expenseEvidence.push({...group,rule:group.rule?{id:group.rule.id,business_bps:group.rule.business_bps}:null,business_yen:business});}
  const revenueRates=Array.from({length:12},()=>new Set());
  for(const l of lines.filter(l=>l.kind==='revenue')){const text=[l.tax_long_name,l.tax_name,l.tax_code].join(' ').normalize('NFKC'),rates=[...text.matchAll(/(?:^|[^0-9])(10|8)(?:%|percent|pct|$|_)/gi)].map(m=>Number(m[1]));revenueRates[Number(l.occurred_on.slice(5,7))-1].add(new Set(rates).size===1?rates[0]:/非課税|不課税|輸出免税/.test(text)?0:null);}
  const vatUnresolved=revenueRates.flatMap((rates,i)=>rates.size&&(rates.size>1||rates.has(null))?[{month:i+1,mixed:rates.size>1,basis:'元帳の売上税率が未確認、または複数税率のため月合計を10％と決めない'}]:[]);
  const recordedRevenue=total(revenue),lastRevenueDate=lines.filter(l=>l.kind==='revenue').at(-1)?.occurred_on||`${year}-01-01`;
  for(const e of entries){
    const sales=total(e.rows.filter(l=>l.kind==='revenue').map(l=>l.credit_yen-l.debit_yen));
    for(const ar of e.rows.filter(l=>l.account==='売掛金'&&l.debit_yen>0&&sales>0))claims.push({journal_id:e.id,date:e.date,scope:ar.sub_account_key||ar.sub_account_name,net:ar.debit_yen,used:false});
    const bankRows=e.rows.filter(l=>/現金|普通預金|貯蓄預金|当座預金/.test(l.account));
    const bankNet=total(bankRows.map(l=>l.debit_yen-l.credit_yen));
    const arCredits=e.rows.filter(l=>l.account==='売掛金'&&l.credit_yen>0);
    if(bankNet>0&&(arCredits.length||sales>0)){
      const positiveBank=bankRows.find(l=>l.debit_yen>l.credit_yen);
      receipts.push({key:'journal-'+e.id,date:e.date,amount:bankNet,account:positiveBank.sub_account_name||positiveBank.account,label:e.description,journal_id:e.id,cash_scope:JSON.stringify([positiveBank.account_id,positiveBank.sub_account_key||'']),ar_scope:arCredits[0]?.sub_account_key||arCredits[0]?.sub_account_name,booked_sale:sales>0,receivable_collection:arCredits.length>0&&sales===0});
    }
  }
  const aliases=new Set(receipts.map(r=>norm(r.label)));
  for(const source of actuals.sources.filter(s=>s.amount_yen>0&&s.included_in_total&&!classifyInvestmentReceipt(s)&&(/事業・副業/.test(s.category||'')||aliases.has(norm(s.description))))){
    const booked=receipts.some(r=>r.date===source.occurred_on&&r.amount===source.amount_yen&&(r.cash_scope&&r.cash_scope===source.cash_scope||norm(r.label)===norm(source.description)));
    if(!booked)receipts.push({key:'source-'+source.id,date:source.occurred_on,amount:source.amount_yen,account:source.source_account,label:source.description,source_id:source.id});
  }
  for(const receipt of receipts){
    const candidates=actuals.sources.filter(s=>s.amount_yen===receipt.amount&&s.occurred_on===receipt.date&&s.cash_account_type!=='marketplace'&&s.cash_account_type!=='credit'&&(s.cash_scope===receipt.cash_scope||norm(s.description)===norm(receipt.label)));
    if(candidates.length===1)receipt.source_id=candidates[0].id;
  }
  // An unlinked receipt is cash, not proof of a new sale or its tax year.
  const unresolvedRevenueMonths=new Set();
  for(const r of receipts){
    const matches=claims.filter(c=>!c.used&&c.scope===r.ar_scope&&c.net===r.amount&&c.date<=r.date&&Date.parse(r.date)-Date.parse(c.date)<FORECAST_POLICY.receiptClaimMatchDays*86400000);
    if(matches.length===1){matches[0].used=true;receiptReview.push({...r,add_to_forecast:0,matched_sale:matches[0].journal_id,basis:'計上済み売上の回収'});}
    else if(r.booked_sale)receiptReview.push({...r,add_to_forecast:0,basis:'同じ確定仕訳に売上を計上済み'});
    else if(r.receivable_collection)receiptReview.push({...r,add_to_forecast:0,basis:'売掛金の回収仕訳。発生年度が未照合でも当年の新しい売上にはしない'});
    else if(actuals.receivable_projection?.receipts.some(p=>p.valid&&p.source_ids.includes(r.source_id)))receiptReview.push({...r,add_to_forecast:0,basis:'売掛管理で照合した回収。入金日を当年売上にしない'});
    else if(actuals.opening_receivables?.some(c=>c.possible_source_ids?.includes(r.source_id)))receiptReview.push({...r,add_to_forecast:0,basis:'前年売掛金と同額の回収候補。照合するまで新しい売上への追加を保留'});
    else if(matches.length>1)receiptReview.push({...r,add_to_forecast:0,basis:'複数請求に一致するため追加しない'});
    else {unresolvedRevenueMonths.add(Number(r.date.slice(5,7)));receiptReview.push({...r,add_to_forecast:0,needs_review:true,basis:'入金だけでは売上の発生月・年度・源泉額を確定できないため、売上への自動加算を保留'});}
  }
  const completedMonths=Array.from({length:Math.min(FORECAST_POLICY.expenseHistoryMonths,lastFull)},(_,i)=>lastFull-i-1),monthlyExpense=Math.round(completedMonths.length?median(completedMonths.map(i=>expense[i])):0);
  const remainingRatio=(new Date(Date.UTC(year,month,0)).getUTCDate()-Number(asOf.slice(8,10)))/new Date(Date.UTC(year,month,0)).getUTCDate();
  const projectedExpense=monthlyExpense*((12-month)+remainingRatio);
  const projectedDeductions=0; // Additional annual deductions require an explicit saved override.
  const assets=db.prepare('SELECT * FROM fixed_asset_years WHERE year=?').all(year).map(a=>({key:a.asset_key,name:a.name,result:assetCalculation(a),basis:a.basis})),depreciation=total(assets.map(a=>a.result.business_yen||0));
  const recordedDepreciation=total(lines.filter(l=>l.kind==='expense'&&/減価償却/.test(l.account)).map(l=>l.debit_yen-l.credit_yen));
  const annualExpense=Math.round(total(expense)+projectedExpense+Math.max(depreciation,recordedDepreciation));
  for(const m of input.monthly_sales){m.mode='total';m.reviewed=false;m.amount=m.month>month||!lines.length&&!actuals.sources.length||unresolvedRevenueMonths.has(m.month)?null:Math.round(revenue[m.month-1]);m.withholding=Math.round(withholding[m.month-1]);m.tax_mode='gross';m.tax_rate=revenueRates[m.month-1].size===1&&!revenueRates[m.month-1].has(null)?[...revenueRates[m.month-1]][0]:10;m.receipt_date=null;if(receipt_schedule[m.month])Object.assign(m,receipt_schedule[m.month]);}
  for(const [key,amount] of Object.entries(sales_forecast)){const target=Number(key);input.monthly_sales[target-1].amount=amount;if(amount>0)vatUnresolved.push({month:target,mixed:false,basis:'売上見込みの税率・源泉額は金額だけでは確定できない'});}
  input.sales=[];input.name=`${year}年の着地予測（実績＋残り月）`;input.use_actual_cash=true;input.actual_receipts=receipts;
  const originalItems=input.items,sourceEvidence=spendingSourceEvidence(db,{input,actuals}),currentBudget=dashboardBudget(input,actuals.sources,sourceEvidence,{month:asOf.slice(0,7),as_of:asOf}),scheduleReviews=[],assignments=spendingAssignments(actuals.sources,input.items,sourceEvidence);
  const purpose=new Map();for(const source of actuals.sources){const e=sourceEvidence.get(source.id);if(source.amount_yen<0&&e?.semantic_tags?.some(t=>/ideco|NISA|小規模企業共済/i.test(t.tag)))purpose.set(source.id,'savings');else if(e?.semantic_tags?.some(t=>/自動車ローン|車両ローン|住宅ローン/.test(t.tag)))purpose.set(source.id,'loan');else if(e?.payment_nature==='purchase')purpose.set(source.id,'cost');}
  for(const row of originalItems){
    row.cash_month_overrides||={};if(priorBasis?.kind==='year-end')for(const [m,value]of Object.entries(row.cash_months||{}))if(Number(m)>Number((priorBasis.as_of||asOf).slice(5,7))&&!Object.hasOwn(row.cash_month_overrides,m))row.cash_month_overrides[m]=value;
    row.cash_months={};row.cash_month_dates={};if(row.kind==='expense'&&currentBudget.parts.find(p=>p.key===row.key)?.behavior==='variable'&&remainingRatio>0)row.cash_month_dates[month]=new Date(Date.parse(asOf+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    for(let m=1;m<=month;m++)row.cash_months[m]=m===month&&row.months.length===12?Math.round((row.monthly_yen||0)*remainingRatio):0;
    if(['expense','saving','family'].includes(row.kind)){const part=currentBudget.parts.find(p=>p.key===row.key),isFixed=row.kind!=='expense'||part?.behavior==='fixed';if(isFixed){const due=scheduledBudget([{...row,kind:'expense'}],year).filter(p=>p.date?.startsWith(asOf.slice(0,7))),planned=total(due.map(p=>p.amount)),paid=row.kind==='expense'?part?.actual_yen||0:total(actuals.sources.filter(r=>r.occurred_on.startsWith(asOf.slice(0,7))&&r.occurred_on<=asOf&&assignments.get(r.id)?.length===1&&assignments.get(r.id)[0].item.key===row.key&&r.included_in_total!==0).map(r=>row.kind==='family'?Math.max(0,r.amount_yen):Math.max(0,-r.amount_yen))),remaining=row.kind==='expense'?part?.remaining_fixed_yen:Math.max(0,planned-paid);row.cash_months[month]=remaining??0;if(remaining==null||remaining>0&&due.every(p=>p.date<=asOf)){row.cash_months[month]=0;scheduleReviews.push({label:row.label,item_key:row.key,monthly_yen:remaining??null,day:null,needs_review:true,basis:'支払済み・残額・次の支払日を原本と予算条件で確認するまで、日割りや月末日で補完しない',source_ids:part?.details.map(d=>d.source_id)||[]});}}}
    row.actual_source_ids=[];
  }
  for(const source of actuals.sources)if(classifyInvestmentReceipt(source,sourceEvidence.get(source.id)))purpose.set(source.id,'investment_receipt');
  const cash=forecastCash(actuals.sources,receipts,{purposeBySourceId:purpose});input.actual_cash_events=cash.events;
  const cashRoutines=[...scheduleReviews];
  // Repeated payments are review candidates, not a continuing contract.
  // Never create future principal payments or tax expenses from repetition alone.
  if(!originalItems.some(r=>/自動車ローン|車両ローン/.test(r.label))){
    const loanKey=s=>norm(s.description).replace(/^(振替支払|自払)/,'');
    const knownLoans=new Set(actuals.sources.filter(s=>s.amount_yen<0&&/自動車ローン/.test(s.category||'')).map(loanKey));
    const loanGroups=Map.groupBy(actuals.sources.filter(s=>s.amount_yen<0&&knownLoans.has(loanKey(s))),loanKey);
    for(const [key,rows] of loanGroups){const last=rows.at(-1),consistent=rows.filter(r=>r.amount_yen===last.amount_yen);
      if(new Set(consistent.map(r=>r.occurred_on.slice(0,7))).size<FORECAST_POLICY.loanEvidenceMonths||Number(last.occurred_on.slice(5,7))<month-FORECAST_POLICY.loanMaximumGapMonths)continue;
      cashRoutines.push({label:'継続支払候補（'+last.description+'）',monthly_yen:-last.amount_yen,day:null,needs_review:true,basis:'繰り返しの実績だけでは今後の返済継続・契約日を確定できない',source_ids:consistent.map(r=>r.id)});
    }
  }
  input.tax.business_expense_override=annualExpense;input.tax.social_override=Math.round(total(social)+projectedDeductions);input.tax.small_override=Math.round(total(small));
  const nextDay=new Date(Date.parse(asOf+'T00:00:00Z')+86400000).toISOString().slice(0,10);input.balance_date=nextDay.startsWith(year+'-')?nextDay:asOf;input.balances_confirmed=false;input.balances=[];
  input.forecast_basis={kind:'year-end',as_of:asOf,vat_unresolved_months:vatUnresolved,unresolved_revenue_months:[...unresolvedRevenueMonths],recorded_revenue:recordedRevenue,receipt_proxy:total(receiptReview.map(r=>r.add_to_forecast)),forecast_revenue_months:input.monthly_sales.filter(m=>m.month>=month).map(m=>({month:m.month,amount:m.amount})), last_revenue_date:lastRevenueDate,
    recorded_business_expense:total(expense),remaining_business_expense:Math.round(projectedExpense),monthly_business_expense_estimate:monthlyExpense,depreciation,annual_business_expense:annualExpense,recorded_deductions:total(social)+total(small),remaining_deductions:projectedDeductions,withholding:total(withholding),
    revenue_months:revenue,expense_months:expense,receipt_review:receiptReview,expense_evidence:expenseEvidence,deduction_evidence:deductionEvidence,assets,cash_evidence:cash.evidence,excluded_opening:excludedOpening,cash_basis:'bank-settlement',cash_routines:cashRoutines,generated_cash_months:Object.fromEntries(originalItems.map(i=>[i.key,{...i.cash_months}])),
    assumptions:['未照合の取引先入金は現金だけへ反映。売上月・年度・源泉額は確認するまで補完しない','売上は発生月、資金は指定した入金予定月・日に計上。売掛金の回収を新しい売上へ加算しない','残り期間の事業経費は直近3完了月の中央値','過去の支出は銀行・現金・デビットの実支払。カード利用・通販商品明細は重ねず銀行引落に集約。未引落の利用分は別途確認','今後の生活費・積立はExcel予算の支払予定。固定費・積立は支払対応と残額を確認。日割りの仮置きは変動費だけ。年払いは過去月へ再配分しない','期首残高・口座間振替を売上や収入にしない。定期積金・共済等は生活費と分けて積立へ','月平均の余力は当年の税負担を年割り。支払月の税金納付とは対象年度が異なる場合がある','保険料・年金は支払候補。本人負担・証明額、青色控除等は暫定','消費税特例・住民税の固定額・個人事業税率は表示した仮定で概算']};
  input.note=year+'年実績からの年末着地予測。元帳は変更しない。未照合の入金は売上へ自動加算しない。将来支出・税条件は表示した仮定。';
  return input;
}
