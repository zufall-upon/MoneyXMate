import {TAX_REFERENCE_REVIEW_DATE} from './calculation-policy.mjs';
import {estimateVat,reservePeriod} from './planner-vat.mjs';
import {expenseDetails} from './planner-expenses.mjs';

export const VERIFIED_TAX_SOURCES={
  basic:{name:'国税庁・基礎控除（2026年分）',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1199.htm'},
  income:{name:'国税庁・所得税率・付加税',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2260.htm'},
  refund:{name:'国税庁・還付申告',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2030.htm'},
  unpaid:{name:'国税庁・未納付の源泉税と還付',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2031.htm'},
  blue:{name:'国税庁・青色申告特別控除の要件',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2072.htm'},
  social:{name:'国税庁・社会保険料控除',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1130.htm'},
  small:{name:'国税庁・小規模企業共済等掛金控除',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1135.htm'},
  resident:{name:'参考例：大崎市・住民税の計算',url:'https://www.city.osaki.miyagi.jp/shisei/soshikikarasagasu/somubu/zeimuka/5/2/5/18770.html'},
  forest:{name:'参考例：大崎市・森林環境税と均等割の内訳',url:'https://www.city.osaki.miyagi.jp/shisei/soshikikarasagasu/somubu/zeimuka/5/2/5/17429.html'},
  exempt:{name:'参考例：大崎市・住民税が非課税となる条件',url:'https://www.city.osaki.miyagi.jp/shisei/soshikikarasagasu/somubu/zeimuka/5/2/5/2581.html'},
  business:{name:'参考例：宮城県・個人事業税、事業主控除290万円',url:'https://www.pref.miyagi.jp/soshiki/zeimu/kojinjigyou.html'},
  special:{name:'国税庁・2割特例の計算と対象期間',url:'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/0023011-048_01.pdf'},
  transition:{name:'国税庁・2割特例から3割特例への移行',url:'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/invoice-review/index.htm'},
  simple:{name:'国税庁・簡易課税の事業区分とみなし仕入率',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6509.htm'},
  rounding:{name:'国税庁・消費税の端数計算',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6371.htm'},
  vat:{name:'国税庁・課税標準額に対する消費税額',url:'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6383.htm'}
};
const sum=rows=>rows.reduce((n,v)=>n+v,0),floor=(n,unit=1)=>Math.floor(Math.max(0,n)/unit)*unit;
const clean=s=>String(s||'').normalize('NFKC').replace(/\s/g,'');
const check=(label,recorded,reconstructed)=>({label,recorded,reconstructed,difference:reconstructed-recorded,matched:Math.abs(reconstructed-recorded)<.001});

export function plannerTaxEvidence(db,scenario){
  const x=scenario.input,r=scenario.result,b=r.tax_basis,fb=x.forecast_basis;
  const lines=db.prepare(`SELECT e.id journal_id,e.entry_no,e.occurred_on date,e.description,a.name account,a.kind,l.id line_id,l.line_no,l.line_label,l.segment_no,l.account_id,l.debit_yen,l.credit_yen,l.sub_account_key,l.sub_account_name,l.tax_code,l.invoice_class,l.memo,d.tax_long_name,d.tax_name,
    m.source_snapshot_id,m.source_sha256,COALESCE(m.entered_by,'') origin FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id
    LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id LEFT JOIN moneyforward_journals m ON m.journal_entry_id=e.id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? ORDER BY e.occurred_on,e.id,l.line_no,l.segment_no`).all(`${x.year}-01-01`,x.as_of)
    .filter(l=>l.origin!=='JOURNAL_TYPE_OPENING'&&!/^(期首残高|開始残高|前期繰越|繰越残高)$/.test(l.description.trim()));
  const row=(l,amount)=>({...l,amount,book_url:'/books?'+new URLSearchParams({year:String(x.year),from:l.date,to:l.date,q:l.entry_no})+'#journal'});
  const revenue=lines.filter(l=>l.kind==='revenue').map(l=>row(l,l.credit_yen-l.debit_yen));
  const withholding=lines.filter(l=>/源泉/.test(l.sub_account_name||'')).map(l=>row(l,l.debit_yen-l.credit_yen));
  const recordedExpense=lines.filter(l=>l.kind==='expense'&&!['JOURNAL_TYPE_HOME_DEVOTE','JOURNAL_TYPE_DEPRECIATION'].includes(l.origin)&&!/減価償却/.test(l.account));
  const deduction=fb?.deduction_evidence||[],deductionIds=new Set(deduction.map(d=>d.journal_id));
  const deductionRows=deduction.map(d=>{const source=lines.find(l=>l.journal_id===d.journal_id&&l.account==='事業主貸'&&l.debit_yen-l.credit_yen===d.amount);return source?{...row(source,d.amount),candidate_kind:d.kind}:{...d,missing:true};});
  const unusedSmall=lines.filter(l=>l.account==='事業主貸'&&/シヨウキボ|小規模企業共済/.test(clean(l.description))&&!deductionIds.has(l.journal_id)).map(l=>row(l,l.debit_yen-l.credit_yen));
  const expenseRows=(fb?.expense_evidence||[]).map(g=>({...g,journals:[...new Set(g.journal_ids)].map(id=>{const l=lines.find(l=>l.journal_id===id);return l?row(l,null):{journal_id:id,missing:true};})}));
  const expenseView=expenseDetails({groups:expenseRows,sourceRows:recordedExpense.map(l=>({...row(l,l.debit_yen-l.credit_yen),counter_accounts:lines.filter(p=>p.journal_id===l.journal_id&&(l.debit_yen-l.credit_yen>=0?p.credit_yen>p.debit_yen:p.debit_yen>p.credit_yen)).map(p=>({account:p.account,sub_account_name:p.sub_account_name||''}))})),assets:fb?.assets||[],adopted:b.expenses_yen,recorded:fb?.recorded_business_expense??null,future:fb?.remaining_business_expense??null,monthlyEstimate:fb?.monthly_business_expense_estimate,monthAmounts:fb?.expense_months,year:x.year,asOf:x.as_of,
    budget:!fb&&x.tax.business_expense_override==null?r.budget_rows.filter(b=>b.expense_yen>0).map(b=>({...b,...x.items.find(i=>i.key===b.key)})):[]});
  let mfSetting=null;
  for(const s of db.prepare("SELECT id,sha256,payload_json FROM mcp_snapshots WHERE method='mfc_ca_getTermSettings' ORDER BY id DESC").all()){
    const payload=JSON.parse(s.payload_json),data=payload.content?.filter(c=>c.text).map(c=>{try{return JSON.parse(c.text);}catch{return {};}})||[payload];
    const setting=data.flatMap(d=>d.term_settings||[]).find(t=>t.fiscal_year===x.year);if(setting){mfSetting={snapshot_id:s.id,sha256:s.sha256,setting};break;}
  }
  const sales=x.monthly_sales.flatMap(m=>(m.mode==='details'?x.sales.filter(s=>s.month===m.month):[m]).filter(s=>s.amount!=null).map(s=>({month:m.month,gross:Math.round(s.tax_mode==='net'?s.amount*(100+s.tax_rate)/100:s.amount),tax_rate:s.tax_rate,withholding:s.withholding,source:s.source_cell?'Excel '+s.source_cell:fb&&m.month>Number(x.as_of.slice(5,7))?'この案で採用した売上見込み':'この案で採用した月別売上'})));
  const effectiveMethod=r.vat_calculation?.method||x.tax.consumption_method;
  const vat=r.taxes.consumption==null||['manual','unknown'].includes(effectiveMethod)?null:estimateVat(sales,effectiveMethod);
  const baseSales=sum(revenue.map(l=>l.amount)),withheld=sum(withholding.map(l=>l.amount));
  const checks=[check('表示した利益＝売上－年間経費',b.profit_yen,b.revenue_yen-b.expenses_yen)];
  if(b.taxable_yen!=null)checks.push(check('課税所得（千円未満切捨て）',b.taxable_yen,floor(b.income_yen-b.basic_yen-b.social_yen-b.small_yen-x.tax.extra_deductions-Math.max(0,Math.min(x.tax.donation,b.income_yen*.4)-2000),1000)));
  if(fb){checks.push(check('保存時点の計上済み売上と現在の元帳',fb.recorded_revenue,baseSales));checks.push(check('採用した源泉徴収と現在の元帳',b.withholding_yen,withheld));checks.push(check('按分後経費の集計',fb.recorded_business_expense,sum(expenseRows.map(g=>g.business_yen))));}
  if(vat&&r.taxes.consumption!=null)checks.push(check('表示消費税と税率別・国税地方税の端数計算',r.taxes.consumption,vat.total_yen));
  const flags=[];
  if(!x.tax.conditions_confirmed)flags.push('証明書・適用要件との照合は未完了。算式一致は申告税額の確定を意味しません。');
  if(withholding.length)flags.push('源泉徴収は元帳の計上額です。請求書・差引入金・実際の徴収状況との照合は未完了で、未収分などの申告上の扱いも要確認です。');
  if(['unknown','two','three'].includes(x.tax.consumption_method)&&!x.tax.consumption_eligible)flags.push('2割・3割特例の適用要件は未照合です。本人の予定と、制度上利用できることは別です。');
  if(mfSetting?.setting.tax_method==='SIMPLE'&&['two','three'].includes(x.tax.consumption_method))flags.push('MF保存設定は簡易課税。この案は特例を採用・仮定しています。MF設定だけでは実際の申告方式を確定できません。');
  if(revenue.some(l=>/8%|8％/.test(l.tax_long_name||l.tax_name||''))&&sales.every(s=>s.tax_rate!==8))flags.push('元帳に8％の売上税区分がありますが、この案は8％を採用していません。元帳側の区分が正しいかも含め要照合。');
  if(unusedSmall.length)flags.push(`「シヨウキボ」等の支払候補 ${sum(unusedSmall.map(l=>l.amount))}円は、この版の共済等掛金控除に自動採用していません。契約・証明書と照合してください。`);
  const funds=r.funds.map(f=>{const p=reservePeriod(x.as_of,x.balance_date,f.due_date);return {...f,computed_remaining:f.needed==null?null:Math.max(0,f.needed-f.paid-f.reserved),current_period:p,period_matches:f.months_left===p.count};});
  if(funds.some(f=>!f.period_matches&&f.remaining>0))flags.push('この保存版の取り置き月数は旧計算です。すでに過ぎた月初を除いた回数で再計算が必要です。');
  return {meta:{view_mode:scenario.view_mode||'saved',id:scenario.id||null,version:scenario.version||null,year:x.year,as_of:x.as_of,rule_version:r.rule_version,captured_at:scenario.actuals?.captured_at,actuals_sha256:scenario.actuals?.sha256,checked_on:TAX_REFERENCE_REVIEW_DATE,user_confirmations:fb?.user_confirmations||null},taxes:r.taxes,basis:b,input_tax:x.tax,checks,flags,official:VERIFIED_TAX_SOURCES,
    components:{revenue:{recorded:fb?.recorded_revenue??null,receipt_proxy:fb?.receipt_proxy??0,forecasts:fb?x.monthly_sales.filter(m=>m.month>Number(x.as_of.slice(5,7))).map(m=>({month:m.month,amount:r.monthly[m.month-1].sales})):[],rows:revenue,monthly:sales,receipt_review:fb?.receipt_review||[]},
      expenses:{adopted:b.expenses_yen,recorded:fb?.recorded_business_expense??null,depreciation:fb?.depreciation??null,future:fb?.remaining_business_expense??null,groups:expenseRows,assets:fb?.assets||[],raw_current_sum:sum(recordedExpense.map(l=>l.debit_yen-l.credit_yen)),...expenseView},
      deductions:{social:b.social_yen,small:b.small_yen,rows:deductionRows,unused_small:unusedSmall,recorded:fb?.recorded_deductions??null,future:fb?.remaining_deductions??null},withholding:{adopted:b.withholding_yen,current_sum:withheld,rows:withholding}},
    vat:{chosen_method:x.tax.consumption_method,calculation:vat,mf_setting:mfSetting,comparison:r.taxes.consumption==null?{}:{[x.year<=2026?'two':'three']:estimateVat(sales,x.year<=2026?'two':'three'),simple5:estimateVat(sales,'simple5')},note:'売上の税率・返還・中間納付・届出等の確認は別途必要。元の税区分を自動訂正しない。'},funds,
    budget_rows:x.items.map(i=>({key:i.key,label:i.label,monthly_yen:i.monthly_yen,source_sheet:i.source_sheet,source_cell:i.source_cell,confirmed:i.confirmed}))};
}
