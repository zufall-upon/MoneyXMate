import test from 'node:test';import assert from 'node:assert/strict';
import {dashboardBudget,dashboardState,budgetBehavior} from '../src/dashboard.mjs';
import {newPlannerInput} from './fixture-planner.mjs';import {ensurePlanner,savePlanner} from '../src/planner.mjs';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
const item=(key,label,amount,extra={})=>({key,label,kind:'expense',monthly_yen:amount,months:Array.from({length:12},(_,i)=>i+1),day:28,lag:0,match_text:'',match_account:'',expense_pct:0,deduction_kind:'none',fixed_settlement:'budget',...extra});
const source=(id,date,amount,label,extra={})=>({id,source:'moneytree-mcp',occurred_on:date,amount_yen:amount,description:label,source_account:'銀行',category:'',cash_account_type:'bank',included_in_total:1,budget_eligible:true,...extra});
const calculate=(items,sources,extra={},evidence)=>dashboardBudget({items,actual_receipts:[],...extra},sources,evidence,{month:'2027-01',as_of:'2027-01-16'});

test('月予算から利用日ベースの支出と残り固定費を引き、積立・税金を別枠にする',()=>{
 const input=[item('food','食費',31000),item('rent','家賃',50000),item('saving','積立',20000,{kind:'saving'})];
 const sources=[source(1,'2027-01-10',-8000,'食料品'),source(2,'2027-01-12',-1000,'食料品',{cash_account_type:'credit',source_account:'JCBカード'}),source(3,'2027-01-15',-6000,'JCBカ ド',{category:'カード返済',budget_eligible:false}),source(4,'2027-01-10',-20000,'定期積金'),source(5,'2027-01-10',-5000,'住民税納付')],before=structuredClone({input,sources});
 const b=calculate(input,sources);assert.equal(b.budget_yen,81000);assert.equal(b.spent_yen,9000);assert.equal(b.card_usage_yen,1000);assert.equal(b.remaining_fixed_yen,50000);assert.equal(b.available_yen,22000);assert.equal(b.daily_allowance_yen,1466);assert.equal(b.cash_events.find(e=>e.source_id===3).amount,-6000);assert.deepEqual({input,sources},before);
});
test('固定費を日割りで膨らませず、変動費だけを残り日数へ延長する',()=>{
 const b=calculate([item('food','食費',31000),item('rent','家賃',50000)],[source(1,'2027-01-03',-16000,'食料品'),source(2,'2027-01-01',-50000,'家賃')]);
 assert.equal(b.remaining_fixed_yen,0);assert.equal(b.pace.future_variable_yen,15000);assert.equal(b.pace.spending_yen,81000);assert.equal(b.within_budget.spending_yen,81000);assert.equal(b.available_yen,15000);
});
test('カード利用の返金を差し引き、通販注文・除外・振替・未来の明細を重ねない',()=>{
 const rows=[source(1,'2027-01-01',-10000,'食料品',{cash_account_type:'credit',source_account:'JCBカード'}),source(2,'2027-01-02',2000,'食料品の返金',{cash_account_type:'credit',source_account:'JCBカード'}),source(3,'2027-01-01',-10000,'商品',{cash_account_type:'marketplace',source_account:'Amazon.co.jp'}),source(4,'2027-01-01',-999,'対象外',{included_in_total:0,budget_eligible:false}),source(5,'2027-01-01',-10000,'振替',{source_transfer:true,category:'振替',budget_eligible:false}),source(6,'2027-01-20',-20000,'食料品'),source(7,'2027-01-10',-9000,'定期積金',{included_in_total:0}),source(8,'2027-01-10',-2000,'JCBカ ド',{included_in_total:0})];
 const b=calculate([item('food','食費',31000)],rows);assert.equal(b.spent_yen,8000);assert.equal(b.expenses.length,2);assert.equal(b.available_yen,23000);assert.ok(!b.cash_events.some(e=>[7,8].includes(e.source_id)));
});
test('原メモで購入と確認できるデビットを計上し、iDeCoを生活費から分ける',()=>{
 const rows=[source(1,'2027-01-01',-5000,'コクミンネンキン'),source(2,'2027-01-02',-2000,'RT (ユウチョデビット)',{category:'振替',budget_eligible:false})],e=new Map([[1,{semantic_tags:[{tag:'iDeco'}],records:[]}],[2,{payment_nature:'purchase',generic_debit:true,purpose_override:{type:'food:groceries',basis:'登録した用途ルール'},memo:'カワチ',display_label:'カワチ',records:[]}]]);
 const b=calculate([item('food','食費',31000),item('pension','国民年金',18000)],rows,{},e);assert.equal(b.spent_yen,2000);assert.equal(b.parts.find(p=>p.key==='food').actual_yen,2000);assert.equal(b.cash_events.find(e=>e.source_id===1).kind,'savings');
});
test('分類できない支出も残額から差し引き、複数候補に二重配分しない',()=>{
 const b=calculate([item('a','電気代',10000),item('b','別の電気代',10000)],[source(1,'2027-01-01',-1000,'電気代')]);assert.equal(b.spent_yen,1000);assert.equal(b.unclassified_yen,1000);assert.equal(b.available_yen,-1000);assert.equal(b.parts.filter(p=>p.details.length).length,0);assert.equal(b.within_budget.future_variable_yen,0);
});
test('四半期の固定費を支払月に配置し、月額換算を毎月の支払へ誤配置しない',()=>{
 const b=calculate([item('health','健康保険',10000,{months:[1,4,7,10]})],[source(1,'2027-01-02',-30000,'健康保険')]);assert.equal(b.budget_yen,30000);assert.equal(b.remaining_fixed_yen,0);assert.equal(b.available_yen,0);
});
test('固定費と変動費の明示設定を優先し、予算未入力を0円にしない',()=>{
 assert.equal(budgetBehavior(item('a','食費',1000,{budget_behavior:'fixed'})),'fixed');assert.equal(budgetBehavior(item('b','電気代',1000,{budget_behavior:'variable'})),'variable');const b=calculate([item('c','食費',null)],[]);assert.equal(b.budget_yen,null);assert.equal(b.available_yen,null);assert.equal(b.within_budget.spending_yen,null);
});
test('当月実績が増えれば再計算で残額が変わり、保存済みの試算・原明細は変更しない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const input=newPlannerInput(2027,'2027-01-10');input.items=[{...item('food','食費',31000),account:'',payment:'',note:'',reason:'',confirmed:true,source_sheet:'',source_cell:'',actual_months:{},actual_source_ids:[]}];const saved=savePlanner(db,{request_key:'dashboard-test',input});
 importRows(db,[{source:'moneytree-mcp',source_account:'bank',external_id:'one',occurred_on:'2027-01-10',description:'食料品',amount_yen:-1000}]);const before=db.prepare('SELECT * FROM planner_revisions').all();const a=dashboardState(db,{month:'2027-01',scenario_id:saved.id},'2027-01-16');assert.equal(a.budget.spent_yen,1000);
 importRows(db,[{source:'moneytree-mcp',source_account:'bank',external_id:'two',occurred_on:'2027-01-15',description:'食料品',amount_yen:-500}]);const b=dashboardState(db,{month:'2027-01',scenario_id:saved.id},'2027-01-16');assert.equal(b.budget.spent_yen,1500);assert.equal(b.budget.available_yen,a.budget.available_yen-500);assert.notEqual(a.revision,b.revision);assert.deepEqual(db.prepare('SELECT * FROM planner_revisions').all(),before);
 assert.equal(b.agenda.every((r,i,list)=>!i||list[i-1].date<=r.date),true);assert.throws(()=>dashboardState(db,{month:'2027-13'},'2027-01-16'),/表示する月/);assert.throws(()=>dashboardState(db,{month:'2026-01',scenario_id:saved.id},'2027-01-16'),/表示年度/);
});
test('口座残高は確認済みの基準額だけを使い、カード引落は予算ではなく残高へ反映する',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const input=newPlannerInput(2027,'2027-01-16');input.items=[];input.balances_confirmed=true;input.balance_date='2027-01-01';input.balances=[{key:'bank',label:'銀行',amount:100000,date:'2027-01-01',source:'確認済み'}];const saved=savePlanner(db,{request_key:'cash-dashboard',input});
 importRows(db,[{source:'moneytree-mcp',source_account:'bank',external_id:'settlement',occurred_on:'2027-01-10',description:'JCBカ ド',amount_yen:-5000,category:'カード返済'}]);const b=dashboardState(db,{month:'2027-01',scenario_id:saved.id},'2027-01-16');assert.equal(b.budget.spent_yen,0);assert.equal(b.cash.observed_balance_yen,95000);assert.equal(b.cash.confirmed,true);
 input.balances_confirmed=false;savePlanner(db,{id:saved.id,expected_version:1,request_key:'cash-dashboard',reason:'未確認に戻す',input});const a=dashboardState(db,{month:'2027-01',scenario_id:saved.id},'2027-01-16');assert.equal(a.cash.confirmed,false);assert.equal(a.cash.observed_balance_yen,null);assert.equal(a.cash.pace.balance_yen,null);
});

test('予算がない年に、月末の予算を0円やマイナスで捏造しない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const state=dashboardState(db,{month:'2027-01'},'2027-01-16');assert.equal(state.scenario,null);assert.equal(state.budget.available_yen,null);assert.equal(state.budget.pace.budget_remaining_yen,null);assert.equal(state.budget.within_budget.spending_yen,null);assert.equal(state.cash.within_budget.change_yen,null);
});

test('定期積金の振替は積立枠の支払として認識し、消費支出や受取側へ重ねない',()=>{
 const items=[item('saving','定期積金',30000,{kind:'saving'})],rows=[source(1,'2027-01-16',-30000,'出金 テイキツミキン',{included_in_total:0,source_transfer:true,budget_eligible:false,category:'振替'}),source(2,'2027-01-16',30000,'入金 テイキツミキン',{included_in_total:0,source_transfer:true,budget_eligible:false,category:'振替'})],before=structuredClone(rows);const b=calculate(items,rows);assert.equal(b.spent_yen,0);assert.equal(b.cash_events.filter(e=>e.kind==='savings').length,1);assert.equal(b.cash_events[0].amount,-30000);assert.deepEqual(rows,before);
});
test('振替以外の除外・未照合・複数候補を積立へ勝手に復帰しない',()=>{
 const saving=item('saving','定期積金',30000,{kind:'saving'}),row=source(1,'2027-01-16',-30000,'出金 テイキツミキン',{included_in_total:0,budget_eligible:false});assert.equal(calculate([saving],[row]).cash_events.length,0);assert.equal(calculate([saving],[{...row,source_transfer:true,remote_state:'pending'}]).cash_events.length,0);assert.equal(calculate([saving,{...saving,key:'another'}],[{...row,source_transfer:true}]).cash_events.length,0);
});
test('MFタグで確認できるローンはカード返済の分類でも一度だけ支出・支払済みにする',()=>{
 const row=source(1,'2027-01-16',-23000,'振替支払 APアプラス',{category:'カード返済',budget_eligible:false}),e=new Map([[1,{semantic_tags:[{tag:'自動車ローン',rule_id:9}],records:[]}]]),b=calculate([item('car','自動車ローン',23000)],[row],{},e);assert.equal(b.spent_yen,23000);assert.equal(b.remaining_fixed_yen,0);assert.equal(b.parts[0].payment_state,'paid');assert.equal(b.parts[0].details[0].source_id,1);assert.equal(b.cash_events.length,1);assert.equal(calculate([item('car','自動車ローン',23000)],[row]).spent_yen,0);
});
test('支払済みのガス代と予算との差額を未払いとして残さず、予算・原明細は保持する',()=>{
 const rows=[source(1,'2027-01-05',-4500,'SMBC ガス',{category:'ガス'})],items=[item('gas','ガス代',6000,{fixed_settlement:'bill'})],before=structuredClone({rows,items}),b=calculate(items,rows);assert.equal(b.parts[0].actual_yen,4500);assert.equal(b.parts[0].remaining_fixed_yen,0);assert.equal(b.parts[0].unused_budget_yen,1500);assert.equal(b.parts[0].payment_state,'paid');assert.equal(b.available_yen,1500);assert.equal(b.pace.spending_yen,4500);assert.deepEqual({rows,items},before);
});
test('固定額ローンの一部返済では残額を確保し、全額支払済みにはしない',()=>{
 const b=calculate([item('car','自動車ローン',23000)],[source(1,'2027-01-05',-10000,'自動車ローン')]);assert.equal(b.parts[0].payment_state,'partial');assert.equal(b.parts[0].remaining_fixed_yen,13000);assert.equal(b.available_yen,0);
});

test('支出予算が未登録なら予算・固定費・予算内見通しを0円で補わない',()=>{const b=calculate([],[]);assert.equal(b.budget_yen,null);assert.equal(b.remaining_fixed_yen,null);assert.equal(b.available_yen,null);assert.equal(b.pace.spending_yen,null);assert.equal(b.within_budget.spending_yen,null);});
