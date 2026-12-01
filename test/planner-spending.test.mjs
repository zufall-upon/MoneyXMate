import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduledBudget,spendingReview} from '../src/planner-spending.mjs';
import {newPlannerInput} from './fixture-planner.mjs';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
import {spendingSourceEvidence,genericDebit} from '../src/planner-spending-evidence.mjs';
import {ensurePlanner,savePlanner,plannerScenario,yearEndPlanner} from '../src/planner.mjs';

const item=(extra={})=>({key:'electric',label:'電気代',kind:'expense',monthly_yen:1000,expense_pct:0,deduction_kind:'none',months:Array.from({length:12},(_,i)=>i+1),day:10,lag:0,actual_months:{1:9999},cash_months:{1:9999},match_text:'',match_account:'',...extra});
const source=(id,date,amount,extra={})=>({id,occurred_on:date,description:'電気代',source_account:'銀行',category:'水道・光熱費 / 電気代',amount_yen:amount,included_in_total:1,budget_eligible:true,cash_account_type:'bank',...extra});
function fixture(){
  const sources=[];let id=1;for(const m of ['08','09','10']){
    const date=`2026-${m}-10`;
    sources.push(source(id++,date,-1000));
    sources.push(source(id++,date,-200,{description:'JCBカ ド',category:'カード返済'}));
    sources.push(source(id++,date,-200,{description:'OPENAI *CHATGPT SUBSCR',source_account:'JCB Bizカード',cash_account_type:'credit'}));
    sources.push(source(id++,date,-200,{source_account:'Amazon.co.jp',cash_account_type:'marketplace'}));
    sources.push(source(id++,date,-50,{description:'出金 テイキツミキン',category:'積立'}));
    sources.push(source(id++,date,-70,{description:'所得税納付',category:'税金 / 所得税'}));
    sources.push(source(id++,date,-80,{source_transfer:true}));
  }
  return {id:2,version:3,input:{year:2026,as_of:'2026-11-26',items:[item()]},actuals:{sources,pending_duplicates:0},result:{monthly:[{label:'2026-12',cost:1100,receipts:5000,savings:300}]}};
}
test('支払予算は実績置換に影響されず、年払い・期払い・翌年払いを支払月へ配置する',()=>{
  const p=scheduledBudget([item(),item({key:'annual',monthly_yen:101,months:[1]}),item({key:'quarter',monthly_yen:101,months:[1,4,7,10]}),item({key:'lag',monthly_yen:100,lag:1})],2026);
  assert.equal(p.find(p=>p.item_key==='electric').amount,1000);
  assert.equal(p.find(p=>p.item_key==='annual').amount,1212);
  assert.deepEqual(p.filter(p=>p.item_key==='quarter').map(p=>p.amount),[303,303,303,303]);
  assert.equal(p.filter(p=>p.item_key==='lag'&&p.date.startsWith('2026')).reduce((n,p)=>n+p.amount,0),1100);
  assert.ok(p.some(p=>p.item_key==='lag'&&p.date.startsWith('2027')));
});
test('直近の終了月の支払だけを比較し、カード利用・通販・積立・税金・振替を二重に足さない',()=>{
  const p=fixture(),before=structuredClone(p),r=spendingReview(p),c=r.reports.recent;
  assert.deepEqual(r.periods[0].months,['2026-08','2026-09','2026-10']);assert.equal(c.count,3);
  assert.equal(c.cost_yen,3600);assert.equal(c.monthly_cost_yen,1200);assert.equal(c.budget_yen,3000);assert.equal(c.monthly_difference_yen,200);
  assert.equal(c.services.length,1);assert.equal(c.services[0].amount_yen,600);assert.equal(c.services[0].monthly_yen,200);assert.equal(c.services[0].months_used,3);
  assert.equal(c.matched_yen+c.unmatched_yen,c.cost_yen);assert.ok(c.categories.find(c=>c.type==='settlement').protected);
  assert.equal(c.categories.find(c=>c.item_key==='electric').actual_yen,3000);assert.deepEqual(p,before);
});
test('未取込月・途中月・未入力予算・複数対応候補を0円や確認済み実績にしない',()=>{
  const p=fixture();p.actuals.sources=p.actuals.sources.filter(s=>!s.occurred_on.startsWith('2026-09'));p.actuals.sources.push(source(100,'2026-11-02',-99999));p.input.items.push(item({key:'other',label:'別の電気代',match_text:'電気代'}));
  const r=spendingReview(p),c=r.reports.recent;assert.equal(c.count,2);assert.ok(r.meta.missing_months.includes('2026-09'));assert.equal(c.cost_yen,2400);assert.equal(c.categories.find(c=>c.key==='electric').actual_yen,null);assert.equal(c.categories.find(c=>c.key==='other').actual_yen,null);
  p.input.items[0].monthly_yen=null;const missing=spendingReview(p).reports.recent;assert.equal(missing.budget_yen,null);assert.equal(missing.monthly_difference_yen,null);assert.ok(missing.budget_missing.includes('電気代'));
});
test('当月を初期表示し、実績・残り予算・日割り参考を区別。途中月は複数月平均へ混ぜない',()=>{
  const p=fixture();p.actuals.sources.push(source(100,'2026-11-02',-99999));const before=structuredClone(p),r=spendingReview(p),month=r.reports[r.meta.default_period];
  assert.equal(r.meta.default_period,'2026-11');assert.deepEqual(month.months,['2026-11']);assert.equal(month.count,1);assert.equal(month.cost_yen,99999);assert.equal(month.budget_yen,1000);assert.equal(month.current.as_of,'2026-11-26');assert.equal(month.current.days_remaining,4);assert.equal(month.current.remaining_budget_yen,-98999);assert.equal(month.current.daily_budget_yen,0);assert.equal(month.current.month_end_pace_yen,115383);
  assert.ok(month.categories.every(c=>c.details.every(d=>d.date.startsWith('2026-11'))));assert.equal(r.reports.recent.count,3);assert.deepEqual(r.reports.recent.months,['2026-08','2026-09','2026-10']);assert.match(r.periods.find(p=>p.key==='recent').label,/月平均/);assert.deepEqual(p,before);
  p.actuals.sources=p.actuals.sources.filter(s=>!s.occurred_on.startsWith('2026-11'));assert.equal(spendingReview(p).reports['2026-11'].current.source_count,0);
  p.input.year=2027;assert.equal(spendingReview(p).meta.default_period,null);assert.deepEqual(spendingReview(p).periods,[]);
});
test('当月の日割りはうるう月と月末に対応し、基準日より後の支払・カード利用を実績へ混ぜない',()=>{
 const p=fixture();p.input.year=2028;p.input.as_of='2028-02-14';p.input.items=[item({monthly_yen:2900})];p.actuals.sources=[source(1,'2028-02-10',-1400),source(2,'2028-02-15',-10000),source(3,'2028-02-15',-200,{description:'OPENAI *CHATGPT SUBSCR',source_account:'JCB Bizカード',cash_account_type:'credit'})];
 const month=spendingReview(p).reports['2028-02'];assert.equal(month.current.days_total,29);assert.equal(month.current.days_remaining,15);assert.equal(month.current.month_end_pace_yen,2900);assert.equal(month.current.remaining_budget_yen,1500);assert.equal(month.current.daily_budget_yen,100);assert.equal(month.cost_yen,1400);assert.equal(month.services.length,0);
 p.input.as_of='2028-02-29';const end=spendingReview(p).reports['2028-02'];assert.equal(end.current.days_remaining,0);assert.equal(end.current.daily_budget_yen,null);assert.equal(end.current.month_end_pace_yen,end.cost_yen);
});
test('カード利用の返金は同サービスから差し引き、除外済み明細は再採用しない',()=>{
  const p=fixture();p.actuals.sources.push(source(100,'2026-08-11',30,{description:'OPENAI *CHATGPT REFUND',source_account:'JCB Bizカード',cash_account_type:'credit'}));p.actuals.sources.push(source(101,'2026-08-11',-9999,{description:'OPENAI *CHATGPT SUBSCR',source_account:'JCB Bizカード',cash_account_type:'credit',included_in_total:0,budget_eligible:false}));
  const c=spendingReview(p).reports.recent;assert.equal(c.cost_yen,3600);assert.equal(c.services[0].amount_yen,570);assert.equal(c.services[0].monthly_yen,190);assert.equal(c.services[0].details.length,4);
});
test('着地予測の再作成は保存した登録予算を使い、元の保存版を変更しない',t=>{
  const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const input=newPlannerInput(2026,'2026-11-26');input.items=[item({label:'自分の登録予算'})];
  const saved=savePlanner(db,{request_key:'budget',input}),before=plannerScenario(db,saved.id);
  const forecast=yearEndPlanner(db,{year:2026,as_of:'2026-11-26'});assert.equal(forecast.input.items[0].label,'自分の登録予算');assert.equal(forecast.input.forecast_basis.excel,undefined);assert.deepEqual(plannerScenario(db,saved.id),before);
});
test('予算の前月差を項目・年払い回数・実支払へ分解し、四半期払いの増額を説明する',()=>{
  const p=fixture();p.input.items.push(item({key:'health',label:'健康保険',monthly_yen:31400,months:[1,4,7,10],confirmed:false}));p.actuals.sources.push(source(100,'2026-10-26',-98100,{description:'振替支払 MHF)ブンビコクホ',category:'健康保険'}));
  const r=spendingReview(p).reports.recent,oct=r.monthly.find(m=>m.month==='2026-10'),change=oct.budget_changes.find(c=>c.key==='health');
  assert.equal(change.amount_yen,94200);assert.equal(change.change_yen,94200);assert.equal(change.previous_yen,0);assert.equal(change.annual_scheduled_yen,376800);assert.deepEqual(change.payment_months,[1,4,7,10]);assert.equal(change.actual_matched_yen,98100);assert.equal(change.actual_payments[0].date,'2026-10-26');
});
function annotationFixture(t,peerDate='2026-10-20'){
  const db=openLedger(':memory:');t.after(()=>db.close());
  importRows(db,[{source:'moneytree-mcp',source_account:'bank',external_id:'bank-1',occurred_on:'2026-10-20',description:'RT (ユウチョデビット)',amount_yen:-2980,category:'衣服'},
    {source:'moneyforward-me',source_account:'bank',external_id:'me-1',occurred_on:peerDate,description:'RT (ユウチョデビット)',amount_yen:-2980,category:'食費 / 食料品',raw:{'メモ':'SayoDevice <key>'}},
    {source:'moneyforward-me',source_account:'unpaired',external_id:'me-2',occurred_on:'2026-10-20',description:'RT (ユウチョデビット)',amount_yen:-2980,category:'別分類',raw:{'メモ':'同額だけの別取引'}}]);
  const original=db.prepare("SELECT * FROM source_transactions WHERE external_id='bank-1'").get(),peer=db.prepare("SELECT * FROM source_transactions WHERE external_id='me-1'").get();
  const file=Number(db.prepare('INSERT INTO moneyforward_me_files(sha256,contents) VALUES(?,?)').run('fixture',Buffer.from('csv')).lastInsertRowid);
  db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state,moneytree_id) VALUES(?,?,1,0,'auto',?)").run(peer.id,file,original.id);
  const p={input:{year:2026,as_of:'2026-11-26',items:[]},actuals:{sources:[source(original.id,'2026-10-20',-2980,{source:'moneytree-mcp',description:original.description,category:'衣服'})]},result:{monthly:[]}};
  return {db,p};
}
test('照合済みMEメモを補足し、衣服という分類を断定せず原文と相違を保つ',t=>{
  const {db,p}=annotationFixture(t),before=db.prepare('SELECT * FROM source_transactions ORDER BY id').all(),snapshot=structuredClone(p);
  const annotations=spendingSourceEvidence(db,p),e=annotations.values().next().value;
  assert.equal(e.memo,'SayoDevice <key>');assert.equal(e.memo_provider,'MF ME');assert.equal(e.classification_conflict,true);assert.equal(e.records.length,2);assert.equal(e.records[0].category,'衣服');assert.equal(e.records[1].category,'食費 / 食料品');
  const raw=spendingReview(p),view=spendingReview(p,annotations),row=view.reports.recent.categories[0];assert.ok(!row.label.includes('衣服'));assert.equal(row.usage_unconfirmed,true);assert.equal(row.merchant_groups[0].label,'SayoDevice <key>');assert.equal(view.reports.recent.cost_yen,raw.reports.recent.cost_yen);assert.equal(row.actual_yen,2980);
  assert.deepEqual(db.prepare('SELECT * FROM source_transactions ORDER BY id').all(),before);assert.deepEqual(p,snapshot);
  assert.ok(genericDebit('RT (ユウチョデビット)'));assert.ok(!genericDebit('RT (ユウチョデビット)カワチ'));
});
test('同額だけの別取引・日付の変わった照合先からメモや使途を推測しない',t=>{
  const {db,p}=annotationFixture(t,'2026-10-21'),e=spendingSourceEvidence(db,p).values().next().value;
  assert.equal(e.records.length,1);assert.equal(e.memo,'');assert.equal(e.display_label,'店舗・商品名不明');assert.equal(e.classification_conflict,false);
});

test('帳簿科目を未設定でも取得元の同一口座を使ってMEの年金メモを別の日の同額明細へ引き継がない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());importRows(db,[{source:'moneyforward-me',source_account:'me',source_account_label:'銀行',external_id:'anchor',occurred_on:'2026-06-26',description:'コクミンネンキン',amount_yen:-5000,raw:{メモ:'iDeCo'}},{source:'moneytree-mcp',source_account:'20',source_account_label:'普通預金',external_id:'current',occurred_on:'2026-11-26',description:'振替支払 コクミンネンキン',amount_yen:-5000}]);
 const rows=db.prepare('SELECT * FROM source_transactions ORDER BY id').all(),sources=rows.map(r=>({...r,cash_scope:null,account_identity_key:'physical:one'}));
 const same=spendingSourceEvidence(db,{actuals:{sources}}).get(rows[1].id);assert.ok(!same.semantic_tags.some(r=>/ideco/i.test(r.tag)));assert.equal(same.pension_unresolved,true);
 sources[0].account_identity_key='physical:other';const different=spendingSourceEvidence(db,{actuals:{sources}}).get(rows[1].id);assert.ok(!different.semantic_tags.some(r=>/ideco/i.test(r.tag)));
});
