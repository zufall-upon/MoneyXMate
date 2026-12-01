import {TAX_YEAR_RULES,CALCULATION_POLICY_VERSION} from './calculation-policy.mjs';
import {hasPaymentSchedule,paymentDate} from '../public/payment-schedule.js';
import {classifyInvestmentReceipt} from './investment-receipts.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {estimateVat,reservePeriod} from './planner-vat.mjs';
import {receiptDate,receivablesAt,realizedSales,registeredReceivablePlans} from './planner-receivables.mjs';

export const PLANNER_RULE_VERSION=CALCULATION_POLICY_VERSION;
export const TAX_SOURCES=[
  {name:'基礎控除（国税庁）',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1199.htm'},
  {name:'所得税率・付加税（国税庁）',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2260.htm'},
  {name:'消費税の特例（国税庁）',url:'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/invoice-review/index.htm'},
  {name:'税込経理（国税庁）',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6375.htm'},
  {name:'個人事業税（宮城県の参考資料）',url:'https://www.pref.miyagi.jp/soshiki/zeimu/kojinjigyou.html'},
  {name:'住民税の参考資料（大崎市。適用額は本人が設定）',url:'https://www.city.osaki.miyagi.jp/material/files/group/7/tebiki.pdf'},
  {name:'ふるさと納税（国税庁）',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1155.htm'}
];
export const sum=rows=>rows.reduce((n,v)=>n+v,0);
const round=number=>Math.round(number),floor=(number,unit=1)=>Math.floor(Math.max(0,number)/unit)*unit;
const str=(value,max=300)=>{if(typeof value!=='string'||value.length>max)throw new Error('文字の長さを確認してください');return value;};
const num=(value,min=0,max=1e12,nullable=false)=>{if(nullable&&(value===null||value===''))return null;if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)throw new Error('金額・割合を確認してください');return value;};
const money=(v,nullable=false)=>{const n=num(v,0,1e12,nullable);if(n!=null&&!Number.isSafeInteger(n))throw new Error('金額は整数の円で入力してください');return n;};
const choice=(v,values)=>{if(!values.includes(v))throw new Error('選択値を確認してください');return v;};
const date=v=>{if(!isCalendarDate(v))throw new Error('日付を確認してください');return v;};
const array=(v,max)=>{if(!Array.isArray(v)||v.length>max)throw new Error('項目数を確認してください');return v;};
const months=()=>Array.from({length:12},(_,i)=>i+1);
const monthKey=(year,m)=>`${year}-${String(m).padStart(2,'0')}`;
const monthIndex=d=>Number(d.slice(5,7))-1;
const unique=rows=>{if(new Set(rows.map(r=>r.key)).size!==rows.length)throw new Error('項目の識別番号が重複しています');return rows;};
const mapAmounts=(v={})=>Object.fromEntries(Object.entries(v).map(([m,n])=>{if(!/^(?:[1-9]|1[012])$/.test(m))throw new Error('実績の月を確認してください');return [m,money(n)];}));

export function newPlannerInput(year=Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4)),asOf=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'})){
  return {year,as_of:asOf,name:`${year}年の基本案`,note:'',items:[],sales:[],monthly_sales:months().map(month=>({month,mode:'total',amount:null,tax_mode:'gross',tax_rate:10,withholding:0,account:'',receipt_date:null})),
    balances:[],balance_date:`${year}-01-01`,balances_confirmed:false,reserved_start:0,savings_start:0,
    tax:{conditions_confirmed:false,blue:null,other_income:0,other_expense:0,depreciation:0,extra_deductions:0,resident_deductions:0,housing_credit:0,resident_credit:0,resident_adjustment:0,resident_levy:null,resident_exempt:false,business_rate:null,business_months:null,
      consumption_method:'unknown',consumption_eligible:false,consumption_manual:null,consumption_expense:0,donation:0},tax_funds:[['income','所得税等','03-15'],['resident','住民税','06-30'],['business','個人事業税','08-31'],['consumption','消費税','03-31']].map(([kind,label,due])=>({key:'tax-'+kind,label:`${label} ${year}年分`,kind,tax_year:year,amount:null,paid:0,reserved:0,monthly_reserve:0,due_date:`${year+1}-${due}`,account:''})),cash_events:[]};
}

export function validatePlanner(input){
  if(!input||typeof input!=='object')throw new Error('試算案を確認してください');
  const year=num(input.year,2025,2028);if(!Number.isInteger(year))throw new Error('対象年を確認してください');
  const x={year,as_of:date(input.as_of),name:str(input.name,100),note:str(input.note||'',2000),balance_date:date(input.balance_date),balances_confirmed:input.balances_confirmed===true,reserved_start:money(input.reserved_start),savings_start:money(input.savings_start),use_actual_cash:input.use_actual_cash===true};
  x.actual_receipts=array(input.actual_receipts||[],3000).map(r=>({key:str(r.key,100),date:date(r.date),amount:money(r.amount),account:str(r.account||'',150),label:str(r.label||'',300),...(r.journal_id?{journal_id:money(r.journal_id)}:{}),...(r.source_id?{source_id:money(r.source_id)}:{})}));
  x.actual_cash_events=unique(array(input.actual_cash_events||[],20000).map(r=>({key:str(r.key,100),date:date(r.date),amount:num(r.amount,-1e12),account:str(r.account||'',150),label:str(r.label||'',1000),kind:choice(r.kind,['cost','savings','other','tax_payments','investment_receipts','investment_transfers','transfer']),source_id:money(r.source_id)})));
  if(x.actual_cash_events.some(r=>r.date>x.as_of||!Number.isSafeInteger(r.amount)||!['other','investment_receipts','transfer'].includes(r.kind)&&r.amount>0||r.kind==='investment_receipts'&&r.amount<0)||new Set(x.actual_cash_events.map(r=>r.source_id)).size!==x.actual_cash_events.length)throw new Error('実支払の期間・金額・重複を確認してください');
  if(input.forecast_basis){if(JSON.stringify(input.forecast_basis).length>1_000_000)throw new Error('予測の根拠が大きすぎます');x.forecast_basis=structuredClone(input.forecast_basis);}
  if(!x.name.trim())throw new Error('案の名前を入力してください');
  x.items=unique(array(input.items,200).map(r=>({key:str(r.key,100),label:str(r.label,150),monthly_yen:money(r.monthly_yen,true),kind:choice(r.kind,['expense','saving','family','transfer','tax']),...(r.budget_behavior==null?{}:{budget_behavior:choice(r.budget_behavior,['auto','fixed','variable'])}),expense_pct:num(r.expense_pct,0,100),deduction_kind:choice(r.deduction_kind,['none','social','small']),fixed_settlement:choice(r.fixed_settlement||'unknown',['unknown','budget','bill']),account:str(r.account||'',150),payment:str(r.payment||'',150),
    months:[...new Set(array(r.months,12).map(m=>{num(m,1,12);if(!Number.isInteger(m))throw new Error('支払月を確認してください');return m;}))].sort((a,b)=>a-b),day:r.day==null||r.day===''?null:num(r.day,1,31),payment_cycle:choice(r.payment_cycle||(r.months.length===12?'monthly':r.months.length===1?'once':r.months.length?'selected':'unknown'),['unknown','monthly','once','selected']),lag:num(r.lag,0,12),note:str(r.note||'',1000),reason:str(r.reason||'',1000),confirmed:r.confirmed===true,
    source_sheet:str(r.source_sheet||'',150),source_cell:str(r.source_cell||'',20),original_monthly_yen:r.original_monthly_yen==null?null:num(r.original_monthly_yen),actual_months:mapAmounts(r.actual_months),cash_months:mapAmounts(r.cash_months),cash_month_overrides:mapAmounts(r.cash_month_overrides),cash_month_dates:Object.fromEntries(Object.entries(r.cash_month_dates||{}).map(([m,d])=>{if(!/^(?:[1-9]|1[0-2])$/.test(m)||!isCalendarDate(d)||d.slice(0,7)!==monthKey(x.year,Number(m)))throw Error('月別の見込み支払日を確認してください');return [m,d];})),actual_source_ids:array(r.actual_source_ids||[],20000).map(id=>num(id,1)),match_text:str(r.match_text||'',100),match_account:str(r.match_account||'',150),start_date:r.start_date?date(r.start_date):null,end_date:r.end_date?date(r.end_date):null})));
  for(const item of x.items){if(item.day!=null&&!Number.isInteger(item.day)||!Number.isInteger(item.lag)||item.start_date&&item.end_date&&item.start_date>item.end_date)throw new Error('支払日・対象期間を確認してください');if(item.deduction_kind!=='none'&&item.expense_pct>0)throw new Error('社会保険・共済等を経費と所得控除の両方に計上できません');}
  const salesRow=r=>({reviewed:r.reviewed===true,amount:money(r.amount,true),tax_mode:choice(r.tax_mode,['gross','net']),tax_rate:choice(r.tax_rate,[0,8,10]),withholding:money(r.withholding),account:str(r.account||'',150),receipt_date:receiptDate(r),...(r.receipt_precision==null?{}:{receipt_precision:choice(r.receipt_precision,['day','month'])})});
  x.sales=unique(array(input.sales,1200).map(r=>({...salesRow(r),key:str(r.key,100),name:str(r.name||'',150),month:num(r.month,1,12),source_cell:str(r.source_cell||'',20)})));
  x.monthly_sales=array(input.monthly_sales,12).map(r=>({...salesRow(r),month:num(r.month,1,12),mode:choice(r.mode,['total','details'])}));
  if(x.monthly_sales.length!==12||new Set(x.monthly_sales.map(r=>r.month)).size!==12||x.monthly_sales.some(r=>!Number.isInteger(r.month))||x.sales.some(r=>!Number.isInteger(r.month)))throw new Error('売上の月を確認してください');
  x.monthly_sales.sort((a,b)=>a.month-b.month);
  x.balances=unique(array(input.balances,100).map(r=>({key:str(r.key,100),label:str(r.label,150),amount:r.amount==null||r.amount===''?null:num(r.amount,-1e12),date:date(r.date),source:str(r.source||'',300)})));
  if(new Set(x.balances.map(r=>r.label)).size!==x.balances.length||x.balances.some(r=>!r.label.trim()||r.amount!=null&&!Number.isSafeInteger(r.amount)))throw new Error('口座名の重複・残高の金額を確認してください');
  const t=input.tax||{};x.tax={conditions_confirmed:t.conditions_confirmed===true,consumption_eligible:t.consumption_eligible===true,resident_exempt:t.resident_exempt===true};
  for(const k of ['other_income','other_expense','depreciation','extra_deductions','resident_deductions','housing_credit','resident_credit','resident_adjustment','consumption_expense','donation'])x.tax[k]=money(t[k]);
  x.tax.blue=money(t.blue??null,true);x.tax.business_months=t.business_months==null?null:num(t.business_months,1,12);if(x.tax.business_months!=null&&!Number.isInteger(x.tax.business_months))throw new Error('営業月数は整数です');x.tax.business_rate=t.business_rate==null?null:choice(t.business_rate,[0,3,4,5]);
  x.tax.resident_levy=money(t.resident_levy,true);x.tax.consumption_manual=money(t.consumption_manual,true);x.tax.consumption_method=choice(t.consumption_method,['unknown','two','three','simple5','manual']);
  for(const k of ['business_expense_override','social_override','small_override'])x.tax[k]=money(t[k]??null,true);
  if(x.tax.blue>TAX_YEAR_RULES[x.year].maxBlueDeduction)throw new Error('青色控除額を確認してください');
  x.tax_funds=unique(array(input.tax_funds,100).map(r=>({key:str(r.key,100),label:str(r.label,150),kind:choice(r.kind,['income','resident','business','consumption','manual']),tax_year:num(r.tax_year,2020,2030),amount:money(r.amount,true),paid:money(r.paid),reserved:money(r.reserved),monthly_reserve:money(r.monthly_reserve),due_date:date(r.due_date),account:str(r.account||'',150)})));
  const keys=x.tax_funds.filter(r=>r.kind!=='manual').map(r=>r.kind+':'+r.tax_year);if(new Set(keys).size!==keys.length)throw new Error('同じ年度・税金の取り置きは一つにまとめてください');
  x.cash_events=unique(array(input.cash_events,2000).map(r=>({key:str(r.key,100),label:str(r.label,150),date:date(r.date),amount:num(r.amount,-1e12),kind:choice(r.kind,['cash','tax_payment','transfer','refund']),account:str(r.account||'',150),to_account:str(r.to_account||'',150),tax_key:str(r.tax_key||'',100),confirmed:r.confirmed===true})));
  for(const e of x.cash_events)if(e.kind==='tax_payment'&&(!x.tax_funds.some(r=>r.key===e.tax_key)||e.amount>0))throw new Error('税金の支払い先・金額を確認してください');
  return x;
}

export function basicDeduction(year,income){
  if(income>25000000)return 0;if(income>24500000)return 160000;if(income>24000000)return 320000;if(income>23500000)return 480000;
  if(year===2025)return income<=1320000?950000:income<=3360000?880000:income<=4890000?680000:income<=6550000?630000:580000;
  if(year===2026||year===2027)return income<=4890000?1040000:income<=6550000?670000:620000;
  return income<=1320000?990000:620000;
}
export function incomeBand(taxable){
  return [[1950000,.05,0],[3300000,.1,97500],[6950000,.2,427500],[9000000,.23,636000],[18000000,.33,1536000],[40000000,.4,2796000],[Infinity,.45,4796000]].find(b=>taxable<b[0]);
}
const grossSale=r=>r.amount==null?null:round(r.tax_mode==='net'?r.amount*(100+r.tax_rate)/100:r.amount);

export function calculatePlanner(input,actuals={}){
  const x=validatePlanner(input),warnings=[],unknown=[],assumptions=[],events=[],monthly=months().map(m=>({month:m,label:monthKey(x.year,m),sales:0,receipts:0,cost:0,savings:0,family:0,tax_payments:0,other:0,reserve:0}));
  const event=(d,amount,account,label,kind,extra={})=>events.push({date:d,amount:round(amount),account,label,kind,...extra});
  const adopted=new Set(x.use_actual_cash?x.actual_cash_events.map(r=>r.source_id):[]);for(const item of x.items)for(const id of item.actual_source_ids){
    if(x.use_actual_cash&&x.forecast_basis?.cash_basis==='bank-settlement')throw new Error('着地予測は実支払を集計済みです。予算への明細の追加採用は重複するためできません');
    if(adopted.has(id))throw new Error('同じ元明細を複数の予算へ採用できません');
    if(!(actuals.sources||[]).some(r=>r.id===id&&r.included_in_total&&r.budget_eligible!==false&&r.amount_yen<0))throw new Error('採用した元明細が保存時点の実績にありません（振替・カード引落は重ねて採用できません）');adopted.add(id);
  }
  let revenue=0,outputTax=0,withholding=0,expenses=0,social=0,small=0,costs=0,savings=0,family=0;const vatSales=[];
  const salesProjection=realizedSales(x,actuals.receivable_projection,actuals.receivable_scenario_id);
  for(const m of x.monthly_sales){
    const rows=m.mode==='details'?x.sales.filter(r=>r.month===m.month):[m];
    if(!rows.length||rows.some(r=>r.amount==null)){unknown.push(`${m.month}月の売上`);monthly[m.month-1].sales=null;}
    for(const r of salesProjection.filter(r=>r.sales_month===monthKey(x.year,m.month))){const gross=r.gross_yen;if(r.withholding_yen>gross)throw new Error('源泉徴収額が売上を超えています');
      revenue+=gross;if(monthly[m.month-1].sales!=null)monthly[m.month-1].sales+=gross;withholding+=r.withholding_yen;
      outputTax+=gross*r.tax_rate/(100+r.tax_rate);
      vatSales.push({gross,tax_rate:r.tax_rate});
      if(!r.receipt_date){unknown.push(m.month+'月売上の入金予定日');continue;}
      if(r.needs_review||r.state==='actual'&&r.amount_yen>0&&r.receipt_date<=x.as_of){unknown.push('売上見込みの実現・未回収額の照合');continue;}
      if(r.amount_yen>0&&(!x.use_actual_cash||r.receipt_date>x.as_of))event(r.receipt_date,r.amount_yen,r.account,'売掛回収見込み（'+x.year+'年'+m.month+'月売上）'+(r.state==='actual'?' '+r.label:''),'receipts',{sales_year:x.year,sales_month:m.month,receipt_precision:r.receipt_precision||'day',forecast:r.state!=='actual',document_key:r.document_key});
    }
  }
  const carryReceivables=actuals.opening_receivables||[];
  for(const r of carryReceivables){
    if(r.state==='actual'&&r.amount_yen>0&&r.receipt_date<=x.as_of){unknown.push('前年売掛金の入金予定日を更新');continue;}
    if(r.needs_review){unknown.push('前年売掛金の回収照合');warnings.push('前年売掛金と同額の入金候補があります。自動で回収済みにせず、入金予定も重ねません');continue;}
    if(r.receipt_date>x.as_of||!x.use_actual_cash)event(r.receipt_date,r.amount_yen,r.account,'前年売掛回収見込み（'+r.sales_month+'売上）','receipts',{sales_year:r.sales_year,receipt_precision:r.receipt_precision,carry:true,source_scenario_id:r.source_scenario_id,source_version:r.source_version,forecast:true});
  }
  const registered=registeredReceivablePlans(x,actuals.receivable_projection,salesProjection,carryReceivables);
  if(registered.review.length)unknown.push('実際の売掛金と見込み・回収予定の照合');
  for(const r of registered.plans)event(r.receipt_date,r.amount_yen,'','計上済み売掛金の回収 '+r.label,'receipts',{sales_year:r.sales_year,carry:r.carry,receipt_precision:r.receipt_precision,document_key:r.document_key});
  if(x.use_actual_cash)for(const r of x.actual_receipts)event(r.date,r.amount,r.account,r.label,'receipts',{actual:true});
  for(const r of actuals.receivable_projection?.receipts||[]){
    if(!r.valid||!r.occurred_on.startsWith(x.year+'-'))continue;
    const represented=x.use_actual_cash&&(x.actual_receipts.some(e=>r.source_ids.includes(e.source_id)||e.journal_id===r.journal_id&&r.journal_id)||x.actual_cash_events.some(e=>r.source_ids.includes(e.source_id)));
    if(!represented)event(r.occurred_on,r.amount_yen,'','売掛金の実入金','receipts',{actual:true,source_id:r.source_id});
  }
  if(x.use_actual_cash)for(const r of x.actual_cash_events){
    if(Array.isArray(actuals.sources)&&!actuals.sources.some(s=>s.id===r.source_id&&s.occurred_on===r.date&&s.amount_yen===r.amount))throw new Error('実支払の元明細が保存時点の実績と一致しません');
    event(r.date,r.amount,r.account,r.label,r.kind==='other'&&classifyInvestmentReceipt({amount_yen:r.amount,description:r.label})?'investment_receipts':r.kind,{actual:true,source_id:r.source_id});
  }
  const budgetRows=[];
  for(const item of x.items){
    if(item.monthly_yen==null){unknown.push(item.label+'の予算');continue;}
    if(!item.confirmed)warnings.push(item.label+'は未確認の予算。金額・支払時期を確認');
    const amounts=months().map(m=>{
      const has=Object.hasOwn(item.actual_months,m),defaultAmount=item.monthly_yen;
      const base=has?item.actual_months[m]:defaultAmount;
      const month=monthKey(x.year,m),active=(!item.start_date||month>=item.start_date.slice(0,7))&&(!item.end_date||month<=item.end_date.slice(0,7));
      return active?base:0;
    });
    const annual=sum(amounts),isCost=item.kind==='expense',isSaving=item.kind==='saving';
    if(isCost||isSaving){costs+=isCost?annual:0;savings+=isSaving?annual:0;expenses+=annual*item.expense_pct/100;
      if(item.deduction_kind==='social')social+=annual;if(item.deduction_kind==='small')small+=annual;}
    if(item.kind==='family')family+=annual;
    if(item.kind==='tax'){warnings.push(item.label+'は旧Excel税額のため予算計算から除外。税金と取り置きで登録');continue;}
    if(item.kind==='transfer')continue;
    const sign=item.kind==='family'?1:-1,kind=item.kind==='family'?'family':isSaving?'savings':'cost';
    if(!hasPaymentSchedule(item)){if(annual>0)unknown.push(item.label+'の支払月・日');budgetRows.push({key:item.key,label:item.label,annual_yen:annual,monthly_yen:round(annual/12),expense_yen:round(annual*item.expense_pct/100),confirmed:item.confirmed,schedule_missing:true});continue;}
    // Actual amounts replace this item's plan; they never get appended to it.
    let allocated=0;const scheduled=new Map();
    for(const [index,m] of item.months.entries()){
      const installment=item.months.length===12?amounts[m-1]:index===item.months.length-1?annual-allocated:round(annual/item.months.length);allocated+=installment;
      {
        const day=paymentDate(x.year,m,item.lag,item.day);
        scheduled.set(day,installment);
      }
    }
    // Cash-month overrides apply after scheduling, so remaining annual/quarterly
    // payments can never be redistributed into months already paid.
    for(const [m,value] of Object.entries({...item.cash_months,...item.cash_month_overrides})){
      const key=monthKey(x.year,Number(m));for(const day of scheduled.keys())if(day.startsWith(key))scheduled.delete(day);
      scheduled.set(item.cash_month_dates[m]||paymentDate(x.year,Number(m),0,item.day),value);
    }
    for(const [day,amount] of scheduled)if(amount)event(day,amount*sign,item.account,item.label,kind,{item_key:item.key,estimated:true});
    budgetRows.push({key:item.key,label:item.label,annual_yen:annual,monthly_yen:round(annual/12),original_monthly_yen:item.original_monthly_yen,expense_yen:round(annual*item.expense_pct/100),confirmed:item.confirmed});
  }
  expenses=(x.tax.business_expense_override??(round(expenses)+x.tax.depreciation+x.tax.consumption_expense))+x.tax.other_expense;
  social=x.tax.social_override??social;small=x.tax.small_override??small;
  // Cash paid taxes and tax expense belong to different years; no automatic tax-expense loop.
  const profit=revenue-expenses,blue=Math.min(x.tax.blue??0,Math.max(0,profit)),income=Math.max(0,profit-blue+x.tax.other_income);
  const basic=basicDeduction(x.year,income),taxable=floor(income-basic-social-small-x.tax.extra_deductions-Math.max(0,Math.min(x.tax.donation,income*.4)-2000),1000);
  const [,rate,offset]=incomeBand(taxable),baseTax=floor(Math.max(0,taxable*rate-offset-x.tax.housing_credit));
  const reconstruction=floor(baseTax*(x.year>=2027?.011:.021)),defense=x.year>=2027?floor(baseTax*.01):0;
  const national=baseTax+reconstruction+defense,nationalNet=national-withholding;
  const residentBasic=income<=24000000?430000:income<=24500000?290000:income<=25000000?150000:0;
  const residentTaxable=floor(income-residentBasic-social-small-x.tax.resident_deductions,1000);
  const residentBefore=Math.max(0,floor(residentTaxable*.1)-x.tax.resident_adjustment);
  const donationBase=Math.max(0,Math.min(x.tax.donation,income*.3)-2000)*.1,donationSpecial=Math.min(Math.max(0,x.tax.donation-2000)*(.9-rate*1.021),residentBefore*.2);
  const levy=x.tax.resident_levy,businessRate=x.tax.business_rate;
  const resident=x.tax.resident_exempt?0:floor(Math.max(0,residentBefore-x.tax.resident_credit-donationBase-donationSpecial),100)+levy;
  const business=floor(Math.max(0,profit-2900000*x.tax.business_months/12)*businessRate/100,100);
  if(x.tax.blue==null)unknown.push('青色申告特別控除の適用額（適用しない場合は0円を指定）');
  if(!x.tax.resident_exempt&&levy==null)unknown.push('住民税の自治体別固定額');
  if(x.tax.business_months==null||businessRate==null)unknown.push('個人事業税の営業月数・税率');
  let consumption=null,vatCalculation=null;
  const vat=method=>{vatCalculation=estimateVat(vatSales,method);return vatCalculation.total_yen;};
  if(x.tax.consumption_method==='manual')consumption=x.tax.consumption_manual;
  if(x.tax.consumption_method==='simple5'){consumption=vat('simple5');assumptions.push('消費税は簡易課税・第五種（みなし仕入率50％）のみとする設定。届出・事業区分・課税売上を要確認');}
  if(x.tax.consumption_eligible&&((x.tax.consumption_method==='two'&&[2025,2026].includes(x.year))||(x.tax.consumption_method==='three'&&[2027,2028].includes(x.year))))consumption=vat(x.tax.consumption_method);
  const provisionalConsumption=x.tax.consumption_method==='unknown'||!x.tax.consumption_eligible&&['two','three'].includes(x.tax.consumption_method);
  if(provisionalConsumption&&x.tax.consumption_method!=='unknown'){const method=x.tax.consumption_method;
    if(method==='two'&&[2025,2026].includes(x.year)||method==='three'&&[2027,2028].includes(x.year)){consumption=vat(method);assumptions.push(`消費税は${method==='two'?'2割':'3割'}特例に該当する仮定。適用できない場合の税額は仕入税額控除等で変わる`);}}
  const unresolvedVat=(x.forecast_basis?.vat_unresolved_months||[]).some(r=>{const m=x.monthly_sales[r.month-1];return r.mixed?m.mode!=='details':m.mode==='details'?x.sales.filter(s=>s.month===r.month).some(s=>!s.reviewed):!m.reviewed;})||x.sales.some(r=>r.amount>0&&r.source_cell&&!r.reviewed);
  if(unresolvedVat&&x.tax.consumption_method!=='manual'){consumption=null;vatCalculation=null;unknown.push('売上の税率・税率別内訳（元帳の未確認・混在税率を10％で補わない）');}
  if(consumption==null)unknown.push('消費税の方式・適用条件または手入力税額');
  if(!x.tax.conditions_confirmed)assumptions.push('青色控除・経費・保険料等は入力した候補額を採用。他の所得や控除の適用条件は概算の前提');
  if(income>160000000)unknown.push('高額所得の特例計算（対象外）');
  const taxes={income:nationalNet>=0?floor(nationalNet,100):Math.ceil(nationalNet),resident,business,consumption};
  const missingRevenue=x.monthly_sales.some(m=>m.mode==='total'?m.amount==null:!x.sales.some(r=>r.month===m.month)||x.sales.some(r=>r.month===m.month&&r.amount==null));
  const missingTaxExpense=x.items.some(r=>r.monthly_yen==null&&(r.expense_pct>0&&x.tax.business_expense_override==null||r.deduction_kind==='social'&&x.tax.social_override==null||r.deduction_kind==='small'&&x.tax.small_override==null));
  const taxValid=!missingRevenue&&!missingTaxExpense&&income<=160000000&&x.tax.blue!=null;
  if(!taxValid)for(const key of Object.keys(taxes))taxes[key]=null;
  taxes.consumption=missingRevenue?null:consumption;
  taxes.resident=taxValid&&(x.tax.resident_exempt||levy!=null)?resident:null;
  taxes.business=!missingRevenue&&!missingTaxExpense&&x.tax.business_months!=null&&(businessRate!=null||profit<=2900000*x.tax.business_months/12)?business:null;
  const estimates={income:taxValid?(nationalNet>=0?floor(nationalNet,100):Math.ceil(nationalNet)):null,resident:taxes.resident,business:taxes.business,consumption:missingRevenue?null:consumption};
  const funds=x.tax_funds.map(f=>{
    const needed=f.amount!=null?f.amount:f.tax_year===x.year?estimates[f.kind]:null;
    const remaining=needed==null?null:Math.max(0,needed-f.paid-f.reserved);
    const period=reservePeriod(x.as_of,x.balance_date,f.due_date),n=period.count;
    const shortage=remaining==null?null:Math.max(0,remaining-n*f.monthly_reserve);
    return {...f,needed,remaining,months_left:n,first_reserve_date:period.first_date,required_monthly:remaining==null?null:n?Math.ceil(remaining/n):remaining,shortage};
  });
  for(const f of funds){if(f.needed==null)unknown.push(f.label+'の必要額');for(const m of months()){
    const day=monthKey(x.year,m)+'-01';
    if(day>=x.balance_date&&day>x.as_of&&day<=f.due_date&&f.monthly_reserve)event(day,-f.monthly_reserve,'',f.label+'の取り置き','reserve',{tax_key:f.key});
  }}
  for(const e of x.cash_events){
    if(e.kind==='refund'&&!e.confirmed){warnings.push(e.label+'の未確定還付は残高に含めていません');continue;}
    if(e.kind==='transfer'){if(!e.to_account||!e.account)unknown.push(e.label+'の振替口座');event(e.date,e.amount,e.account,e.label,'transfer');event(e.date,-e.amount,e.to_account,e.label,'transfer');}
    else event(e.date,e.amount,e.account,e.label,e.kind==='tax_payment'?'tax_payments':classifyInvestmentReceipt({amount_yen:e.amount,description:e.label})?'investment_receipts':'other',{tax_key:e.tax_key});
  }
  for(const f of funds){
    if(f.needed==null||f.due_date<x.balance_date)continue;
    const scheduled=sum(x.cash_events.filter(e=>e.kind==='tax_payment'&&e.tax_key===f.key&&e.date>=x.balance_date).map(e=>-e.amount));
    const outstanding=Math.max(0,f.needed-f.paid-scheduled);
    if(outstanding)event(f.due_date,-outstanding,f.account,f.label+'の残額納付（仮予定）','tax_payments',{tax_key:f.key});
  }
  const balancesOk=x.balances_confirmed&&x.balances.length>0&&x.balance_date.startsWith(x.year+'-')&&x.balances.every(r=>r.amount!=null&&r.date===x.balance_date);
  if(!balancesOk)unknown.push('対象年内の同じ基準日の開始残高の確認');
  const accounts=new Map(x.balances.map(r=>[r.label,{label:r.label,balance:r.amount,complete:r.amount!=null&&r.date===x.balance_date}]));
  let cash=balancesOk?sum(x.balances.map(r=>r.amount)):null,cashChange=0,reserved=x.reserved_start+sum(funds.map(f=>f.reserved)),accumulated=x.savings_start;
  const fundReserve=new Map(funds.map(f=>[f.key,f.reserved])),fundPaid=new Map(funds.map(f=>[f.key,f.paid]));let unrestrictedReserve=x.reserved_start,unallocated=0;
  events.sort((a,b)=>a.date.localeCompare(b.date));
  for(const row of monthly){
    let delta=0;
    for(const e of events.filter(e=>e.date.slice(0,7)===row.label)){
      if(e.kind in row&&e.kind!=='reserve')row[e.kind]+=e.kind==='cost'||e.kind==='savings'||e.kind==='tax_payments'?-e.amount:e.amount;
      if(e.date<x.balance_date)continue;
      if(e.kind==='reserve'){
        const f=funds.find(f=>f.key===e.tax_key),current=fundReserve.get(e.tax_key)||0,cap=f?.needed==null?0:Math.max(0,f.needed-(fundPaid.get(e.tax_key)||0)-current),add=Math.min(-e.amount,cap);
        reserved+=add;fundReserve.set(e.tax_key,current+add);row.reserve+=add;continue;
      }
      delta+=e.amount;
      if(e.kind==='savings')accumulated-=e.amount;
      if(e.kind==='tax_payments'){
        fundPaid.set(e.tax_key,(fundPaid.get(e.tax_key)||0)-e.amount);
        const current=fundReserve.get(e.tax_key)||0,use=Math.min(current,-e.amount);fundReserve.set(e.tax_key,current-use);reserved-=use;
        const extra=Math.min(unrestrictedReserve,-e.amount-use);unrestrictedReserve-=extra;reserved-=extra;
      }
      if(e.account&&accounts.has(e.account)){const account=accounts.get(e.account);if(account.balance!=null)account.balance+=e.amount;}
      else {unallocated+=e.amount;row.unallocated=true;}
    }
    const active=row.label>=x.balance_date.slice(0,7);
    if(active){cashChange+=delta;if(cash!=null)cash+=delta;}
    row.receivables_end_yen=receivablesAt(x,new Date(Date.UTC(x.year,row.month,0)).toISOString().slice(0,10),salesProjection).total_yen;
    Object.assign(row,{cash_end:active?cash:null,cash_change:active?cashChange:null,reserved_end:active?reserved:null,free_end:active&&cash!=null?cash-reserved:null,savings_end:active?accumulated:null,accounts:active?[...accounts.values()].map(r=>({...r})):[],unallocated_yen:unallocated});
  }
  const unplannedCash=(x.forecast_basis?.cash_routines||[]).some(r=>r.needs_review);if(unplannedCash)unknown.push('予算に未登録の継続支払候補（今後の支払月・日を確認）');
  const missingPayment=unplannedCash||x.items.some(i=>['expense','saving','family'].includes(i.kind)&&i.monthly_yen>0&&!hasPaymentSchedule(i));
  const missingReceipt=salesProjection.some(r=>r.amount_yen>0&&!r.receipt_date);
  const missingSales=x.monthly_sales.some(m=>m.mode==='total'?m.amount==null:!x.sales.some(r=>r.month===m.month)||x.sales.some(r=>r.month===m.month&&r.amount==null));
  if(missingReceipt||missingPayment||missingSales)for(const row of monthly){row.cash_end=null;row.cash_change=null;row.free_end=null;}
  const taxesKnown=Object.values(estimates).every(n=>n!=null),annualTax=taxesKnown?sum(Object.values(estimates)):null;
  const inYear=events.filter(e=>e.date.startsWith(x.year+'-'));
  const annualReceipts=sum(inYear.filter(e=>e.kind==='receipts').map(e=>e.amount));
  const paidCosts=0-sum(inYear.filter(e=>e.kind==='cost').map(e=>e.amount)),paidSavings=0-sum(inYear.filter(e=>e.kind==='savings').map(e=>e.amount));
  if(x.use_actual_cash){costs=paidCosts;savings=paidSavings;family=sum(inYear.filter(e=>e.kind==='family').map(e=>e.amount));}
  // Withholding already reduced receipts, so only the final national balance is reserved here.
  const otherCash=sum(events.filter(e=>e.kind==='other'&&e.date.startsWith(x.year+'-')).map(e=>e.amount));
  const average=missingReceipt||missingPayment||missingSales||x.items.some(r=>r.monthly_yen==null)||annualTax==null?null:round((annualReceipts+family+otherCash-costs-savings-annualTax)/12);
  const partialAverage=missingReceipt||missingPayment||missingSales?null:round((annualReceipts+family+otherCash-costs-savings)/12);
  if(events.some(e=>!e.account&&e.kind!=='reserve'))warnings.push('口座未配分の予定があります。合計見通しと口座別残高を区別してください');
  if(actuals.unclassified_count)warnings.push(`元明細${actuals.unclassified_count}件のうち予算に採用したのは${adopted.size}件です。その他の支出・振替等も確認してください`);
  if(x.balance_date<x.as_of)warnings.push('残高基準日から実績基準日までの入出金は、採用した予算・売上・追加入出金だけを反映します。元明細を全件自動で加算していません');
  if(x.items.some(r=>r.payment&&/カード|VISA|JCB/i.test(r.payment)))warnings.push('カード支払月は予算の支払月・月ずらしで指定します。銀行の引落明細を同じ費用へ重ねて採用しないでください');
  const missingFunds=Object.keys(estimates).filter(kind=>estimates[kind]>0&&!funds.some(f=>f.kind===kind&&f.tax_year===x.year));
  if(missingFunds.length)warnings.push('当年分の税金に取り置き未登録の項目があります');
  const upperTax=annualTax==null?null:annualTax+(provisionalConsumption&&consumption!=null?estimateVat(vatSales,'none').total_yen-consumption:0);
  const forecastBasis=x.forecast_basis?{...x.forecast_basis,annual_business_expense:expenses,forecast_revenue_months:monthly.filter(m=>Number(m.label.slice(5,7))>=Number(x.as_of.slice(5,7))).map(m=>({month:Number(m.label.slice(5,7)),amount:m.sales}))}:null;
  return {rule_version:PLANNER_RULE_VERSION,receivables:{year_end:receivablesAt(x,x.year+'-12-31',salesProjection),opening:carryReceivables},monthly,events,budget_rows:budgetRows,taxes:estimates,tax_basis:{revenue_yen:missingRevenue?null:revenue,expenses_yen:missingTaxExpense?null:expenses,profit_yen:missingRevenue||missingTaxExpense?null:profit,blue_yen:x.tax.blue==null?null:blue,income_yen:taxValid?income:null,basic_yen:taxValid?basic:null,social_yen:round(social),small_yen:round(small),taxable_yen:taxValid?taxable:null,rate:taxValid?rate:null,base_tax_yen:taxValid?baseTax:null,reconstruction_yen:taxValid?reconstruction:null,defense_yen:taxValid?defense:null,withholding_yen:withholding,resident_taxable_yen:taxValid?residentTaxable:null,resident_income_tax_yen:taxValid?residentBefore:null,output_tax_yen:unresolvedVat?null:floor(outputTax)},funds,
    summary:{year_end_receivables_yen:receivablesAt(x,x.year+'-12-31',salesProjection).total_yen,annual_receipts_yen:annualReceipts,annual_cost_yen:costs,annual_other_cash_yen:otherCash,monthly_free_yen:average,before_tax_monthly_yen:partialAverage,annual_tax_yen:annualTax,annual_tax_range_yen:annualTax==null?null:[annualTax,upperTax],monthly_free_range_yen:average==null?null:[round(average-(upperTax-annualTax)/12),average],year_end_cash_yen:monthly[11].cash_end,year_end_change_yen:monthly[11].cash_change,annual_savings_yen:savings,year_end_savings_yen:monthly[11].savings_end,tax_shortage_yen:funds.length&&!missingFunds.length&&funds.every(r=>r.shortage!=null)?sum(funds.map(r=>r.shortage)):null},
    furusato_limit_yen:taxValid&&taxes.resident!=null&&income<20000000?(residentBefore===0?0:x.tax.housing_credit===0&&x.tax.resident_credit===0?floor(residentBefore*.2/(.9-(taxable>0?rate:0)*1.021)+2000):null):null,
    vat_calculation:vatCalculation,assumptions,forecast_basis:forecastBasis,unknown:[...new Set(unknown)],warnings:[...new Set(warnings)],sources:TAX_SOURCES};
}
