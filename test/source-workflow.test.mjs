import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
import {sourceKey,saveAccountBinding,saveLocalJournal,journalForEdit} from '../src/bookkeeping.mjs';
import {saveRule,applyRules} from '../src/journal-rules.mjs';
import {sourceWorkflow,decorateSourceWorkflows} from '../src/source-workflow.mjs';
import {ensureSourceReviews,saveSourceReviews,sourceReviewDetail} from '../src/source-review.mjs';
import {visibleTransactions} from '../src/me-reconciliation.mjs';
import {ensureDirectImport,collectDirectMf} from '../src/direct-import.mjs';

function ledger(t){const db=openLedger(':memory:');ensureSourceReviews(db);t.after(()=>db.close());return db;}
function source(db,key='one',extra={}){
  importRows(db,[{source:'moneytree-mcp',source_account:'bank',source_account_label:'普通口座',external_id:key,occurred_on:'2027-01-03',description:'文具購入',amount_yen:-1200,...extra}]);
  return db.prepare('SELECT * FROM source_transactions ORDER BY id DESC LIMIT 1').get();
}
function bind(db,s){return saveAccountBinding(db,{source_key:sourceKey(s),account_id:2,expected_version:0});}
function rule(db,key='one',extra={}){return saveRule(db,{request_key:key,config:{name:'文具の仕訳',enabled:true,priority:100,match_type:'exact',text:'文具購入',direction:'expense',
  lines:[{account_id:12,side:'debit',amount_type:'source',tax_code:'OUT_OF_SCOPE',invoice_class:'INVOICE_KIND_NOT_TARGET'},
    {account_id:2,side:'credit',amount_type:'source',tax_code:'OUT_OF_SCOPE',invoice_class:'INVOICE_KIND_NOT_TARGET'}],...extra}});}

test('過年度の未読は作業に数えず、読んだ印を付けても仕訳状況を変えない',t=>{
  const db=ledger(t),s=source(db,'past',{occurred_on:'2026-11-27'}),before=sourceWorkflow(db,s.id);
  assert.equal(before.state,'archive');assert.equal(before.needs_action,false);assert.equal(before.editable,false);assert.match(before.reason,/閲覧/);
  const old=sourceReviewDetail(db,s.id);saveSourceReviews(db,{state:'checked',items:[{id:s.id,source_sha256:old.review.source_sha256}]});
  assert.deepEqual(sourceWorkflow(db,s.id),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
test('ルールを自動判定し、読むだけで会計データは変えず、選択した候補だけ下書きにする',t=>{
  const db=ledger(t),s=source(db);bind(db,s);rule(db);
  const before=db.prepare('SELECT * FROM source_transactions').all(),w=sourceWorkflow(db,s.id);
  assert.equal(w.state,'ready');assert.equal(w.needs_action,true);assert.equal(w.candidate.lines[0].account,'消耗品費');assert.equal(w.candidate.lines[0].debit_yen,1200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),before);
  const result=applyRules(db,{selected:[w.selection]}),after=sourceWorkflow(db,s.id);
  assert.equal(after.state,'draft');assert.equal(after.journal_id,result.entries[0].id);assert.equal(journalForEdit(db,after.journal_id).status,'draft');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM journal_entries WHERE status='posted'").get().n,0);
  assert.throws(()=>applyRules(db,{selected:[w.selection]}),/変わりました/);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);
});
test('口座未設定・競合・ルールなしには具体的な次の操作を出す',t=>{
  const db=ledger(t),s=source(db);rule(db);
  const missing=sourceWorkflow(db,s.id);assert.equal(missing.action,'binding');assert.match(missing.action_url,/source_id=/);assert.equal(missing.needs_action,true);
  bind(db,s);rule(db,'another');assert.equal(sourceWorkflow(db,s.id).label,'ルールが競合');assert.equal(sourceWorkflow(db,s.id).action,'rule');
  const noRule=source(db,'no-rule',{description:'初めての支払'});assert.equal(sourceWorkflow(db,noRule.id).action,'entry');assert.equal(sourceWorkflow(db,noRule.id).label,'仕訳ルールなし');
});
test('保留した税区分と曖昧な口座を自動適用しない',t=>{
  const db=ledger(t),s=source(db);bind(db,s);
  rule(db,'tax-pending',{enabled:false,lines:[{account_id:12,side:'debit',amount_type:'source',tax_code:'UNSPECIFIED',invoice_class:'NONE'},{account_id:2,side:'credit',amount_type:'source',tax_code:'OUT_OF_SCOPE',invoice_class:'NONE'}]});
  assert.equal(sourceWorkflow(db,s.id).state,'attention');assert.equal(sourceWorkflow(db,s.id).selection,undefined);
  db.prepare('INSERT INTO source_account_reviews(source_key,status,block_auto,reason,evidence_json) VALUES(?,?,1,?,?)').run(sourceKey(s),'pending','普通口座か貯蓄口座か選んでください','{}');
  const held=sourceWorkflow(db,s.id);assert.equal(held.label,'口座の判断が必要');assert.match(held.reason,/貯蓄口座/);assert.equal(held.action,'binding');
});
test('候補表示後の元明細・ルール更新では古い候補を登録せず、全件を取り消す',t=>{
  const db=ledger(t),a=source(db,'a'),b=source(db,'b');bind(db,a);rule(db);
  const selections=[sourceWorkflow(db,a.id).selection,sourceWorkflow(db,b.id).selection];
  db.prepare('UPDATE source_transactions SET amount_yen=-1300 WHERE id=?').run(b.id);
  assert.throws(()=>applyRules(db,{selected:selections}),/変わりました/);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
  const current=sourceWorkflow(db,a.id).selection;rule(db,'competing');assert.throws(()=>applyRules(db,{selected:[current]}),/変わりました/);assert.equal(db.prepare('SELECT COUNT(*) n FROM local_journal_history').get().n,0);
});
test('過年度でも実際の重複照合は必要な操作として残す',t=>{
  const db=ledger(t),s=source(db,'me',{source:'moneyforward-me',occurred_on:'2026-11-27'});
  db.prepare('INSERT INTO moneyforward_me_files(sha256,contents) VALUES(?,?)').run('fixture',Buffer.from('fixture'));
  db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state) VALUES(?,1,1,0,'pending')").run(s.id);
  const w=sourceWorkflow(db,s.id);assert.equal(w.state,'pending');assert.equal(w.needs_action,true);assert.equal(w.selection,undefined);
});
test('確定・取消を下書き候補に戻さず、既存の仕訳へ案内する',t=>{
  const db=ledger(t),s=source(db);bind(db,s);rule(db);const w=sourceWorkflow(db,s.id),{entries:[entry]}=applyRules(db,{selected:[w.selection]});
  let e=journalForEdit(db,entry.id);saveLocalJournal(db,{...e,id:e.id,source_sha256:e.source.source_sha256,expected_version:e.version,status:'posted',reason:'内容を確定'});
  const posted=sourceWorkflow(db,s.id);assert.equal(posted.state,'posted');assert.equal(posted.needs_action,false);assert.equal(posted.action,'journal');
  e=journalForEdit(db,entry.id);saveLocalJournal(db,{...e,id:e.id,source_sha256:e.source.source_sha256,expected_version:e.version,status:'void',reason:'取消'});
  assert.equal(sourceWorkflow(db,s.id).state,'void');assert.equal(sourceWorkflow(db,s.id).selection,undefined);
});
test('MF側で仕訳済みの明細と会計対象外を、ローカル記帳済みと誤表示しない',async t=>{
  const db=ledger(t);ensureDirectImport(db);
  const raw=(id,status)=>({id,date:'2027-01-03',value:1200,side:'EXPENSE',content:'文具購入',journalizing_status:status,connected_account_id:'bank',connected_sub_account_id:null,voucher_file_ids:[]});
  const client={read:async(kind,request)=>{const data=kind==='connected_accounts'?{connected_accounts:[{id:'bank',name:'銀行',connected_sub_accounts:[]}]}:{transactions:[raw('posted','registered'),raw('ignored','excluded')],metadata:{total_count:2,total_pages:1}};return {method:'fixture',request,payload:data,data};}};
  await collectDirectMf(db,client,{office:{code:'1234-5678',name:'テスト',type:'INDIVIDUAL'},start_date:'2027-01-01',end_date:'2027-01-31'});
  const rows=decorateSourceWorkflows(db,visibleTransactions(db,'2027-01-01','2027-01-31'));
  assert.equal(rows.length,2);assert.equal(rows.find(r=>r.workflow.state==='external').workflow.needs_action,true);assert.equal(rows.find(r=>r.workflow.state==='excluded').workflow.needs_action,false);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
