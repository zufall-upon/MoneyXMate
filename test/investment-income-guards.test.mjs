import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
import {ensurePlanner,savePlanner,plannerScenario,yearEndPlanner} from '../src/planner.mjs';
import {newPlannerInput} from './fixture-planner.mjs';
import {dashboardState} from '../src/dashboard.mjs';
import {dashboardChecks} from '../src/dashboard-checks.mjs';
import {saveDashboardAmendments} from '../src/dashboard-amendments.mjs';
import {importMoneytreePages,importMoneytreeAccounts,storeMcpSnapshots} from '../src/mcp-history.mjs';
import {importDailyFile} from '../src/daily-import.mjs';
import {runImportChecks} from '../src/import-checks.mjs';
import {latestImportCheck} from '../src/import-check-state.mjs';
import {ensureDirectImport,collectDirectMf} from '../src/direct-import.mjs';
const today='2026-11-28';
function fixture(t){const db=openLedger(':memory:');t.after(()=>db.close());ensurePlanner(db);const input=newPlannerInput(2026,today);input.items=[{key:'zero-budget',label:'支出予算なしと明示した試験条件',kind:'expense',monthly_yen:0,months:Array.from({length:12},(_,i)=>i+1),day:1,lag:0,expense_pct:0,deduction_kind:'none',fixed_settlement:'budget'}];input.monthly_sales.forEach(r=>r.amount=0);const plan=savePlanner(db,{request_key:'guard',input});return {db,input,plan,read:()=>dashboardState(db,{month:'2026-11',scenario_id:plan.id},today)};}
function row(id,description,amount=1000,category='収入',account='bank'){return {source:'moneytree-mcp',source_account:account,external_id:id,occurred_on:'2026-11-27',description,amount_yen:amount,category,raw:{currency:'JPY'}};}
function page(transactions){return {startDate:'2026-11-01',endDate:today,totalCount:transactions.length,transactions};}
function mt(id,description,amount=1000,category_name='収入',account_id=10){return {id,account_id,description,amount,category_name,date:'2026-11-27',currency:'JPY',account_name:'銀行'};}

test('配当・分配・利金・売却代金は生活費と追加予算から分離し、銀行実入金だけに残す',t=>{
  const f=fixture(t),entries=[row('sale','仕事の入金',10000,'事業・副業'),row('insurance','家財保険金',5000),row('rebate','預金利息',100)];
  const investment=['国内株式 配当金','投資信託 分配金','債券利金','投資信託 売却代金','送金 投資信託受取金','CASH DIVIDEND','ETF DISTRIBUTION'];
  entries.push(...investment.map((label,i)=>row('investment-'+i,label,1000,i===0?'事業・副業':i===1?'食費':'収入')));importRows(f.db,entries);
  const before=f.db.prepare('SELECT * FROM source_transactions').all(),revisions=f.db.prepare('SELECT * FROM planner_revisions').all(),s=f.read();
  assert.equal(s.overview.income.total_yen,15100);assert.equal(s.overview.net_yen,15100);assert.equal(s.budget.spent_yen,0);assert.equal(s.overview.cash_actual.incoming_yen,22100);assert.equal(s.investment_receipts.total_yen,7000);assert.equal(s.overview.income.excluded.length,7);
  assert.equal(s.audit.verification.failed,0);assert.equal(s.evidence.nodes['investment-receipts'].value,7000);
  const dividend=s.investment_receipts.rows[0];assert.throws(()=>saveDashboardAmendments(f.db,{scenario_id:f.plan.id,month:'2026-11',expected_id:0,expected_plan_version:1,request_key:'bad-investment',allocations:[{source_id:dividend.source_id,source_sha256:'x',amount_yen:1000}]},s));
  assert.deepEqual(f.db.prepare('SELECT * FROM source_transactions').all(),before);assert.deepEqual(f.db.prepare('SELECT * FROM planner_revisions').all(),revisions);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
  assert.equal(yearEndPlanner(f.db,{year:2026,as_of:today,sales_forecast:{12:0}}).input.actual_receipts.some(r=>r.source_id===dividend.source_id),false);
});
test('カード返金・保険金・預金利息・中古品の売却を投資利益と誤認しない',t=>{
  const f=fixture(t);importRows(f.db,[row('used','中古家具の売却',8000),row('claim','保険金',5000),row('interest','預金利息',100),row('card-cost','日用品',-2000,'日用品','JCBカード'),row('card-refund','日用品の返金',500,'日用品','JCBカード')]);const s=f.read();assert.equal(s.investment_receipts.total_yen,0);assert.equal(s.budget.spent_yen,1500);assert.equal(s.overview.income.total_yen,13100);assert.equal(s.audit.verification.failed,0);assert.ok(s.audit.issues.some(r=>r.kind==='income_review'));
});
test('証券口座の用途不明入金は分離して確認対象にし、金額から利益を推測しない',t=>{
  const f=fixture(t);importMoneytreeAccounts(f.db,{accountGroups:{investments:[{institutionName:'証券会社',accounts:[{id:99,currency:'JPY',current_balance:20000}]}]}});const result=importMoneytreePages(f.db,[page([mt(1,'受取',1000,'収入',99)])]),s=f.read();assert.equal(s.overview.income.total_yen,0);assert.equal(s.investment_receipts.total_yen,1000);assert.ok(s.investment_receipts.rows[0].needs_review);assert.ok(result.verification.months.some(m=>m.issues.some(r=>r.kind==='investment_receipt_review')));assert.equal(result.verification.status,'attention');
});
test('MEで補完された配当メモからも分離し、再取込で収入や実入金を二重計上しない',t=>{
  const f=fixture(t);const p=page([mt(1,'振込 テスト証券',1000)]);importMoneytreePages(f.db,[p]);const csv=Buffer.from('計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID\n1,2026/11/27,振込 テスト証券,1000,銀行,収入,配当所得,投資信託 分配金,0,distribution-1');importDailyFile(f.db,csv,{type:'text/csv',provider:'moneyforward-me'});const a=f.read(),again=importMoneytreePages(f.db,[p]),b=f.read();assert.equal(a.overview.income.total_yen,0);assert.equal(a.investment_receipts.total_yen,1000);assert.equal(b.overview.cash_actual.incoming_yen,1000);assert.equal(again.duplicates,1);assert.ok(again.verification.id);assert.equal(b.audit.verification.failed,0);
});
test('将来の配当予定は生活費の月末収入へ加えず、口座増減に反映する',t=>{
  const f=fixture(t),input=structuredClone(f.input);input.cash_events=[{key:'dividend',label:'株式 配当金',date:'2026-11-29',amount:1000,kind:'cash',account:'銀行',confirmed:true}];const p=savePlanner(f.db,{request_key:'future',input}),s=dashboardState(f.db,{month:'2026-11',scenario_id:p.id},today);assert.equal(s.overview.future.income_yen,0);assert.equal(s.overview.forecasts.pace.income_yen,0);assert.equal(s.overview.cash.pace.change_yen,1000);assert.equal(s.audit.verification.failed,0);
});
test('混入・重複・合計の破損を注入すると、自動検算がそれぞれ検知する',t=>{
  const f=fixture(t);importRows(f.db,[row('dividend','配当金',1000),row('cost','食料品',-500,'食費')]);const clean=f.read(),sources=f.db.prepare('SELECT * FROM source_transactions').all().map(s=>({...s,included_in_total:1}));assert.equal(clean.audit.verification.failed,0);
  const mixed=structuredClone(clean);mixed.overview.income.rows.push({...mixed.investment_receipts.rows[0],eligible_extra:false,kind:'other'});assert.ok(dashboardChecks(mixed,sources).issues.some(r=>r.kind==='investment_isolation'));
  const duplicate=structuredClone(clean);duplicate.budget.expenses.push(duplicate.budget.expenses[0]);const result=dashboardChecks(duplicate,sources);assert.ok(result.issues.some(r=>r.kind==='duplicate_counting'));assert.ok(result.issues.some(r=>r.kind==='spending_total'));
  const cash=structuredClone(clean);cash.overview.cash_actual.net_yen++;assert.ok(dashboardChecks(cash,sources).issues.some(r=>r.kind==='cash_total'));
  const budget=structuredClone(clean);budget.overview.comparison.after_fixed_yen++;assert.ok(dashboardChecks(budget,sources).issues.some(r=>r.kind==='budget_total'));
});
test('取込時に保存漏れ・取得原本との金額差を自動検知し、履歴を上書きしない',t=>{
  const f=fixture(t),p=page([mt(1,'食料品',-500)]);const first=importMoneytreePages(f.db,[p]);assert.equal(first.verification.status,'attention');assert.equal(first.verification.error_count,0);
  storeMcpSnapshots(f.db,'moneytree','transactions',[{method:'show_transactions',request:{},payload:page([mt(999,'保存漏れ',-100)])}]);const failed=runImportChecks(f.db,{provider:'test',dates:['2026-11-27'],today});assert.equal(failed.status,'failed');assert.ok(failed.months.flatMap(m=>m.issues).some(r=>r.kind==='source_mismatch'&&r.source_id===null));assert.equal(latestImportCheck(f.db).id,failed.id);
  assert.throws(()=>f.db.exec('UPDATE import_check_runs SET status=\'passed\''));assert.throws(()=>f.db.exec('DELETE FROM import_check_runs'));assert.notEqual(first.verification.id,failed.id);assert.equal(latestImportCheck(f.db,first.verification.id).error_count,0);
});
test('MF直接取込と汎用ファイルも検算し、配当を売上や生活費へ流用しない',async t=>{
  const f=fixture(t);ensureDirectImport(f.db);const client={async read(method,request){return {method,request,payload:{},data:method==='connected_accounts'?{connected_accounts:[{id:'bank',name:'銀行',connected_sub_accounts:[]}]}:{transactions:[{id:'dividend',date:'2026-11-27',value:2000,side:'INCOME',content:'国内株式 配当金',memo:null,journalizing_status:'none',connected_account_id:'bank',voucher_file_ids:[]}],metadata:{total_count:1,total_pages:1}}};}};
  const result=await collectDirectMf(f.db,client,{office:{code:'1234-5678',type:'INDIVIDUAL'},start_date:'2026-11-01',end_date:today});assert.equal(result.status,'complete');assert.ok(result.verification.id);assert.equal(f.read().overview.income.total_yen,0);assert.equal(f.read().investment_receipts.total_yen,2000);
  const generic=importDailyFile(f.db,Buffer.from(JSON.stringify([row('generic','投資信託 分配金',500)])),{type:'application/json'});assert.ok(generic.verification.id);assert.equal(f.read().overview.income.total_yen,0);assert.equal(f.read().investment_receipts.total_yen,2500);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
test('不正な取得データは保存・検算成功扱いにせず、元データの変更も自動検知する',t=>{
  const f=fixture(t),p=page([mt(1,'食料品',-1000)]);assert.throws(()=>importMoneytreePages(f.db,[{...p,totalCount:2}]));assert.equal(latestImportCheck(f.db),null);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,0);
  importMoneytreePages(f.db,[p]);const revised=importMoneytreePages(f.db,[page([mt(1,'食料品',-2000)])]);assert.equal(revised.verification.status,'failed');assert.ok(revised.verification.months.flatMap(m=>m.issues).some(r=>r.kind==='source_mismatch'));assert.equal(f.db.prepare('SELECT amount_yen FROM source_transactions').get().amount_yen,-1000);
});
