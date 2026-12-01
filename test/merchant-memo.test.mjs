import test from 'node:test';import assert from 'node:assert/strict';
import {matchedMerchantPurpose} from '../src/merchant-memo.mjs';import {matchSpendingItems} from '../src/spending-match.mjs';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';import {newPlannerInput} from './fixture-planner.mjs';import {ensurePlanner,savePlanner,plannerActuals} from '../src/planner.mjs';import {spendingSourceEvidence} from '../src/planner-spending-evidence.mjs';import {dashboardState} from '../src/dashboard.mjs';
const item={key:'food',label:'食費',kind:'expense',monthly_yen:30000,expense_pct:0,deduction_kind:'none',months:Array.from({length:12},(_,i)=>i+1),day:28,lag:0};
const evidence=(memo='セブンイレブン',category='食費 / 食料品')=>({generic_debit:true,usage_unconfirmed:true,payment_nature:'purchase',memo,records:[{id:2,provider:'MF ME',description:'RT (ユウチョデビット)',role:'自動照合された同じ支払',memo,category}]});
const source={id:1,description:'RT (ユウチョデビット)',category:'衣服',source_account:'銀行'};
function fixture(t,{memo='セブンイレブン',category='食費 / 食料品',peerDate='2026-11-07',state='auto',included=1,transfer=0,withBudget=true}={}){
 const db=openLedger(':memory:');t.after(()=>db.close());ensurePlanner(db);const input=newPlannerInput(2026,'2026-11-28');input.items=withBudget?[item]:[];const plan=savePlanner(db,{request_key:'merchant-memo',input});
 importRows(db,[{source:'moneytree-mcp',source_account:'銀行',external_id:'bank',occurred_on:'2026-11-07',description:source.description,amount_yen:-1800,category:'衣服'},{source:'moneyforward-me',source_account:'銀行',external_id:'me',occurred_on:peerDate,description:source.description,amount_yen:-1800,category,raw:{'メモ':memo}}]);
 const bank=db.prepare("SELECT * FROM source_transactions WHERE external_id='bank'").get(),me=db.prepare("SELECT * FROM source_transactions WHERE external_id='me'").get(),file=Number(db.prepare('INSERT INTO moneyforward_me_files(sha256,contents) VALUES(?,?)').run('merchant-fixture',Buffer.from('csv')).lastInsertRowid);
 db.prepare('INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state,moneytree_id) VALUES(?,?,?,?,?,?)').run(me.id,file,included,transfer,state,['auto','matched'].includes(state)?bank.id:null);
 const read=(month='2026-11')=>dashboardState(db,{month,scenario_id:plan.id},'2026-11-28'),annotations=()=>spendingSourceEvidence(db,{actuals:{sources:plannerActuals(db,2026,'2026-11-28').sources}}).get(bank.id);
 return {db,bank,me,read,annotations};
}
test('照合済みのME食費分類と店舗メモを併用し、コンビニ・スーパーを食費予算へ対応する',()=>{
 for(const name of ['セブンイレブン','セブン','コンビニ','ローソン','ファミリーマート','ヨーク','ヨークベニマル','ヤマザワ']){const e=evidence(name),before=structuredClone(e),p=matchedMerchantPurpose(e),m=matchSpendingItems([item],source,e);assert.equal(p.type,'food:groceries',name);assert.deepEqual(m.map(r=>r.item.key),['food'],name);assert.ok(m[0].basis.includes(name));assert.ok(m[0].basis.includes('MF ME'));assert.deepEqual(e,before);}
});
test('店舗名だけ・ME分類だけでは食費と決めず、パソコン用品・たばこ・日用品を混ぜない',()=>{
 for(const e of [evidence('SayoDevice <key>'),{...evidence(),payment_nature:null},{...evidence(),memo:'別のメモ'},evidence('セブン たばこ'),evidence('コンビニ 収納代行'),evidence('ヨーク','日用品 / 日用品')]){assert.ok(!matchedMerchantPurpose(e)?.type.startsWith('food:'));assert.equal(matchSpendingItems([item],source,e).length,0,JSON.stringify(e));}
 const unrelated={...evidence(),records:[{...evidence().records[0],role:'同額だった別の取引'}]};assert.equal(matchedMerchantPurpose(unrelated),null);const duplicate={...evidence(),records:[evidence().records[0],{...evidence().records[0],id:3}]};assert.equal(matchedMerchantPurpose(duplicate),null);assert.equal(matchedMerchantPurpose({...evidence(),purchase_verified:true}),null);
});
test('MEメモ付きのセブンが銀行の衣服分類でも一度だけ食費へ反映し、原本・保存版はそのまま',t=>{
 const f=fixture(t),tables=['source_transactions','moneyforward_me_matches','planner_revisions','journal_entries'],before=Object.fromEntries(tables.map(n=>[n,f.db.prepare('SELECT * FROM '+n).all()])),s=f.read();assert.equal(s.budget.spent_yen,1800);assert.equal(s.budget.unclassified_yen,0);assert.equal(s.indicators.food.amount_yen,1800);assert.equal(s.indicators.engel.unknown_count,0);const rows=s.evidence.nodes['metric-food-groceries'].rows;assert.equal(rows.length,1);assert.equal(rows[0].source_id,f.bank.id);assert.ok(rows[0].note.includes('セブンイレブン'));assert.ok(rows[0].note.includes('食費 / 食料品'));assert.equal(f.annotations().records[0].category,'衣服');for(const n of tables)assert.deepEqual(f.db.prepare('SELECT * FROM '+n).all(),before[n]);
});
test('対応する予算項目がなくても、照合済みの店舗・食費分類は家計指標で拾う',t=>{
 const f=fixture(t,{withBudget:false}),s=f.read();assert.equal(s.indicators.food.amount_yen,1800);assert.equal(s.indicators.rows[0].item_key,null);assert.equal(s.budget.unclassified_yen,1800);assert.ok(s.evidence.nodes['metric-food-groceries'].rows[0].note.includes('MF ME'));
});
test('日付違い・未照合・集計対象外・振替のMEメモを食費の根拠として採用しない',async t=>{
 for(const extra of [{peerDate:'2026-11-08'},{state:'pending'},{included:0},{transfer:1}])await t.test(JSON.stringify(extra),st=>{const f=fixture(st,{memo:'ヨーク',...extra});assert.equal(matchedMerchantPurpose(f.annotations()),null);assert.ok(!f.read().indicators.rows.some(r=>r.source_id===f.bank.id&&r.food_kind));});
});
test('今月と前月を混ぜず、10月のヨークは10月の食料品根拠だけへ出す',t=>{
 const f=fixture(t);importRows(f.db,[{source:'moneytree-mcp',source_account:'銀行',external_id:'oct-bank',occurred_on:'2026-10-31',description:source.description,amount_yen:-11500,category:'衣服'},{source:'moneyforward-me',source_account:'銀行',external_id:'oct-me',occurred_on:'2026-10-31',description:source.description,amount_yen:-11500,category:'食費 / 食料品',raw:{'メモ':'ヨーク'}}]);const bank=f.db.prepare("SELECT id FROM source_transactions WHERE external_id='oct-bank'").get().id,me=f.db.prepare("SELECT id FROM source_transactions WHERE external_id='oct-me'").get().id,file=f.db.prepare('SELECT id FROM moneyforward_me_files LIMIT 1').get().id;f.db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state,moneytree_id) VALUES(?,?,1,0,'matched',?)").run(me,file,bank);
 const nov=f.read(),oct=f.read('2026-10');assert.equal(nov.indicators.food.amount_yen,1800);assert.equal(oct.indicators.food.amount_yen,11500);assert.equal(oct.evidence.nodes['metric-food-groceries'].rows[0].label,'ヨーク');assert.ok(nov.evidence.nodes['metric-food-groceries'].rows.every(r=>r.date.startsWith('2026-11')));assert.ok(oct.evidence.nodes['metric-food-groceries'].rows.every(r=>r.date.startsWith('2026-10')));
});
