import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {ensurePlanner,savePlanner,plannerActuals} from '../src/planner.mjs';import {newPlannerInput} from './fixture-planner.mjs';
import {importMoneytreePages} from '../src/mcp-history.mjs';import {ensureDirectImport,collectDirectMf} from '../src/direct-import.mjs';
import {dashboardState} from '../src/dashboard.mjs';import {calendarTransactions} from '../src/calendar-state.mjs';import {sourceReviewDetail} from '../src/source-review.mjs';import {dashboardChecks} from '../src/dashboard-checks.mjs';
const today='2026-11-29',payments=[['RT (ユウチョデビット)ビタミン剤',-2400],['RT (ユウチョデビット)パルスイートｘ２',-5300],['RT (ユウチョデビット)両面テープ',-650]],products=[['【第3類医薬品】キューピーコーワゴールドαプレミアム',-2400],['パルスイート 味の素 1kg袋 (2300円 * 2点)',-4600],['無印良品 シリコーン ターナー',-700],['3M 超強力両面テープ',-650]];
function fixture(t,{bankDate='2026-11-27',productDate='2026-11-28',banks=payments,goods=products}={}){
 const db=openLedger(':memory:');t.after(()=>db.close());ensurePlanner(db);ensureDirectImport(db);const input=newPlannerInput(2026,today);input.items=[];input.monthly_sales.forEach(r=>r.amount=0);const plan=savePlanner(db,{request_key:'direct-purchase',input});
 importMoneytreePages(db,[{startDate:'2026-10-01',endDate:today,totalCount:banks.length,transactions:banks.map(([description,amount],i)=>({id:10+i,account_id:1,date:bankDate,amount,currency:'JPY',category_type:'expense',category_name:'パーソナルケア',description,account_name:'銀行'}))}]);
 const records=goods.map(([content,amount],i)=>({id:'product-'+i,date:productDate,value:-amount,side:'EXPENSE',content,memo:null,journalizing_status:'none',connected_account_id:'shop',connected_sub_account_id:'amazon',voucher_file_ids:[]}));
 const client={async read(method,request){const data=method==='connected_accounts'?{connected_accounts:[{id:'shop',name:'Amazon.co.jp',connected_sub_accounts:[{id:'amazon',name:'Amazon'}]},{id:'bank',name:'銀行',connected_sub_accounts:[]}]}:{transactions:records,metadata:{total_count:records.length,total_pages:1}};return {method,request,data,payload:data};}};
 const fetch=()=>collectDirectMf(db,client,{office:{code:'1234-5678',type:'INDIVIDUAL'},start_date:'2026-10-01',end_date:today});return {db,plan,records,fetch,read:(month='2026-11')=>dashboardState(db,{month,scenario_id:plan.id},today)};
}
test('MF直接取得の4商品を前日の3支払へまとめ、5,300円の内訳も一意に照合する',async t=>{
 const f=fixture(t),before=f.read(),raw=f.db.prepare("SELECT * FROM source_transactions WHERE source='moneytree-mcp'").all(),journals=f.db.prepare('SELECT * FROM journal_entries').all(),saved=f.db.prepare('SELECT * FROM planner_revisions').all();const result=await f.fetch(),s=f.read(),calendar=calendarTransactions(f.db,'2026-11-01','2026-11-30',today);
 assert.equal(result.status,'complete');assert.equal(result.verification.error_count,0);assert.equal(s.budget.spent_yen,before.budget.spent_yen);assert.equal(s.budget.spent_yen,8350);assert.equal(calendar.length,3);assert.equal(calendar.reduce((n,r)=>n+r.calendar_amount_yen,0),-8350);assert.equal(s.calendar.net_yen,s.overview.cash_actual.net_yen);assert.equal(s.audit.verification.failed,0);
 const proof=s.audit.purchase_proofs.find(p=>p.components.some(c=>c.amount_yen===-4600));assert.equal(proof.components.length,2);assert.deepEqual(proof.components.map(c=>c.amount_yen).sort((a,b)=>a-b),[-4600,-700]);assert.equal(s.audit.purchase_proofs.flatMap(p=>p.components).length,4);
 assert.equal(s.indicators.food.amount_yen,4600);assert.equal(s.evidence.nodes['metric-food-groceries'].rows.reduce((n,r)=>n+r.value,0),4600);assert.equal(s.indicators.engel.consumption_yen,8350);
 const sugar=calendar.find(r=>r.amount_yen===-5300);assert.ok(sugar.purchase_description.includes('ターナー'));const detail=sourceReviewDetail(f.db,sugar.id);assert.equal(detail.purchase_projection.components.length,2);assert.ok(detail.related.some(r=>r.description.includes('ターナー')));
 assert.deepEqual(f.db.prepare("SELECT * FROM source_transactions WHERE source='moneytree-mcp'").all(),raw);assert.deepEqual(f.db.prepare('SELECT * FROM journal_entries').all(),journals);assert.deepEqual(f.db.prepare('SELECT * FROM planner_revisions').all(),saved);
});
test('同じAPI取得を繰り返しても支出・カレンダー・商品内訳は増えない',async t=>{
 const f=fixture(t);await f.fetch();const first=f.read(),count=f.db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n;const result=await f.fetch(),second=f.read();assert.equal(result.duplicates,4);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,count);assert.equal(second.budget.spent_yen,first.budget.spent_yen);assert.equal(second.calendar.net_yen,first.calendar.net_yen);assert.deepEqual(second.audit.purchase_proofs,first.audit.purchase_proofs);assert.equal(second.audit.verification.failed,0);
});
test('同額の組合せが複数なら確認に回し、商品側を入出金へ重ねない',async t=>{
 const f=fixture(t,{banks:[['Amazon 支払',-1000],['RT (ユウチョデビット)',-1000]],goods:[['商品A',-1000],['商品B',-1000]]});await f.fetch();const s=f.read();assert.equal(s.audit.purchase_proofs.length,0);assert.equal(s.calendar.net_yen,-2000);assert.equal(s.budget.spent_yen,2000);assert.equal(s.calendar.rows.filter(r=>r.source==='moneyforward-direct').length,2);assert.ok(s.calendar.rows.filter(r=>r.source==='moneyforward-direct').every(r=>!r.calendar_included&&r.calendar_amount_yen===0));assert.ok(s.audit.issues.some(r=>r.kind==='purchase_unmatched'));assert.equal(s.audit.verification.failed,0);
});
test('金額だけの一致・医薬品という分類だけの一致では自動で関連付けない',async t=>{
 for(const name of ['RT (ユウチョデビット)','RT (ユウチョデビット)ビタミン剤'])await t.test(name,async st=>{const f=fixture(st,{banks:[[name,-1000]],goods:[['【第3類医薬品】医薬品A',-1000]]});await f.fetch();const s=f.read();assert.equal(s.audit.purchase_proofs.length,0);assert.equal(s.budget.spent_yen,1000);assert.equal(s.calendar.net_yen,-1000);assert.ok(s.audit.issues.some(r=>r.kind==='purchase_unmatched'));});
});
test('月をまたいでも決済日に1回だけ数え、翌月の商品行を支出へ重ねない',async t=>{
 const f=fixture(t,{bankDate:'2026-10-31',productDate:'2026-11-01'});await f.fetch();assert.equal(f.read('2026-10').budget.spent_yen,8350);assert.equal(f.read('2026-11').budget.spent_yen,0);assert.equal(calendarTransactions(f.db,'2026-10-01','2026-10-31',today).reduce((n,r)=>n+r.calendar_amount_yen,0),-8350);assert.equal(calendarTransactions(f.db,'2026-11-01','2026-11-30',today).length,0);
});
test('取得元で商品金額が変わったら照合を保留し、古い商品内訳を使い続けない',async t=>{
 const f=fixture(t);await f.fetch();f.records[1].value++;const result=await f.fetch(),s=f.read();assert.equal(result.revisions,1);assert.equal(s.audit.purchase_proofs.length,0);assert.equal(s.calendar.net_yen,-8350);assert.equal(s.budget.spent_yen,8350);assert.ok(s.audit.issues.some(r=>r.kind==='purchase_unmatched'));
});
test('カレンダーへの商品行混入を注入すると、ホームとの不一致と別IDの二重計上を検出する',async t=>{
 const f=fixture(t);await f.fetch();const s=f.read(),component=s.audit.purchase_proofs[0].components[0],raw=f.db.prepare('SELECT * FROM source_transactions WHERE id=?').get(component.source_id),broken=structuredClone(s);broken.calendar.rows.push({...raw,source_account:'Amazon.co.jp',calendar_included:true,calendar_amount_yen:raw.amount_yen});const actuals=plannerActuals(f.db,2026,today),issues=dashboardChecks(broken,actuals.sources).issues;for(const kind of ['calendar_cash_total','calendar_purchase_isolation','purchase_payment_partition'])assert.ok(issues.some(r=>r.kind===kind),kind);
});
test('銀行と商品をMFだけから取得した場合も、同じ決済へ集約する',async t=>{
 const f=fixture(t,{banks:[]});f.records.push(...payments.map(([content,amount],i)=>({id:'bank-'+i,date:'2026-11-27',value:-amount,side:'EXPENSE',content,memo:null,journalizing_status:'none',connected_account_id:'bank',voucher_file_ids:[]})));await f.fetch();const s=f.read();assert.equal(s.budget.spent_yen,8350);assert.equal(s.calendar.net_yen,-8350);assert.equal(s.calendar.rows.length,3);assert.equal(s.audit.purchase_proofs.length,3);assert.equal(s.audit.verification.failed,0);
});
