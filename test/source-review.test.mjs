import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows,postEntry} from '../src/db.mjs';import {ensureSourceReviews,decorateSourceReviews,sourceReviewDetail,saveSourceReviews} from '../src/source-review.mjs';
import {visibleTransactions} from '../src/me-reconciliation.mjs';import {dataRevision} from '../src/data-revision.mjs';import {importMoneytreePages} from '../src/mcp-history.mjs';import {ensureDirectImport,collectDirectMf} from '../src/direct-import.mjs';
const ledger=t=>{const db=openLedger(':memory:');ensureSourceReviews(db);t.after(()=>db.close());return db;};
function source(db,id='one',date='2026-11-27'){importRows(db,[{source:'fixture',source_account:'bank-a',source_account_label:'テスト銀行',external_id:id,occurred_on:date,description:'内容を確認する明細 '+id,amount_yen:-1234}]);return db.prepare('SELECT * FROM source_transactions ORDER BY id DESC LIMIT 1').get();}
const view=db=>decorateSourceReviews(db,visibleTransactions(db,'2026-01-01','2027-12-31'));

test('content review works for past years, persists and can be undone without changing accounting data',t=>{
 const db=ledger(t),a=source(db),original=db.prepare('SELECT * FROM source_transactions').all(),revision=dataRevision(db);
 const detail=sourceReviewDetail(db,a.id);assert.equal(detail.review.state,'unchecked');assert.equal(detail.can_create_journal,false);assert.ok(detail.books_url.includes('year=2026'));
 const result=saveSourceReviews(db,{state:'checked',items:[{id:a.id,source_sha256:detail.review.source_sha256}]});assert.equal(result.changed,1);assert.equal(view(db)[0].review.state,'checked');assert.notEqual(dataRevision(db),revision);
 assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),original);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);assert.equal(view(db)[0].amount_yen,-1234);
 assert.equal(saveSourceReviews(db,{state:'checked',items:[{id:a.id,source_sha256:detail.review.source_sha256}]}).changed,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM source_review_history').get().n,1);
 saveSourceReviews(db,{state:'unchecked',items:[{id:a.id,source_sha256:detail.review.source_sha256}]});assert.equal(view(db)[0].review.state,'unchecked');assert.equal(db.prepare('SELECT COUNT(*) n FROM source_review_history').get().n,2);
 assert.throws(()=>db.exec('DELETE FROM source_review_history'),/削除できません/);
});
test('bulk confirmation validates every source version before saving anything',t=>{
 const db=ledger(t),a=source(db,'a'),b=source(db,'b'),sa=sourceReviewDetail(db,a.id),sb=sourceReviewDetail(db,b.id);
 assert.throws(()=>saveSourceReviews(db,{state:'checked',items:[{id:a.id,source_sha256:sa.review.source_sha256},{id:b.id,source_sha256:'stale'}]}),/更新/);assert.equal(db.prepare('SELECT COUNT(*) n FROM source_reviews').get().n,0);
 saveSourceReviews(db,{state:'checked',items:[{id:a.id,source_sha256:sa.review.source_sha256},{id:b.id,source_sha256:sb.review.source_sha256}]});assert.ok(view(db).every(r=>r.review.confirmed));
 db.prepare('UPDATE source_transactions SET description=? WHERE id=?').run('外部更新した明細',a.id);assert.equal(sourceReviewDetail(db,a.id).review.label,'内容が更新されました');assert.equal(sourceReviewDetail(db,b.id).review.confirmed,true);
});
test('receipt review follows an established cross-provider identity when Moneytree arrives later',async t=>{
 const db=ledger(t);ensureDirectImport(db);db.prepare('INSERT INTO transaction_account_bindings(source_key,account_id,sub_account_key,connection_key,version) VALUES(?,2,?,?,1)').run('["moneytree-mcp","10","普通口座"]','id:sub','["bank","sub"]');
 const raw={id:'mf-one',date:'2026-11-27',value:456,side:'EXPENSE',content:'同じ買物',memo:null,journalizing_status:'none',connected_account_id:'bank',connected_sub_account_id:'sub',voucher_file_ids:[]};
 const client={read:async(kind,request)=>{const data=kind==='connected_accounts'?{connected_accounts:[{id:'bank',name:'テスト銀行',connected_sub_accounts:[{id:'sub',name:'普通口座'}]}]}:{transactions:[raw],metadata:{total_count:1,total_pages:1}};return {method:'fixture',request,payload:data,data};}};
 await collectDirectMf(db,client,{office:{code:'1234-5678',name:'テスト',type:'INDIVIDUAL'},start_date:'2026-11-01',end_date:'2026-11-30'});const first=view(db)[0];saveSourceReviews(db,{state:'checked',items:[{id:first.id,source_sha256:first.review.source_sha256}]});
 importMoneytreePages(db,[{startDate:'2026-11-01',endDate:'2026-11-30',totalCount:1,transactions:[{id:1,account_id:10,date:'2026-11-27',amount:-456,currency:'JPY',description:'同じ買物',account_name:'普通口座',institution_name:'テスト銀行'}]}]);
 const rows=view(db);assert.equal(rows.length,1);assert.equal(rows[0].source,'moneytree-mcp');assert.equal(rows[0].review.confirmed,true);
 const current=sourceReviewDetail(db,rows[0].id);saveSourceReviews(db,{state:'unchecked',items:[{id:current.id,source_sha256:current.review.source_sha256}]});assert.equal(view(db)[0].review.confirmed,false);
});
test('a pending duplicate cannot be dismissed by confirming its contents',t=>{
 const db=ledger(t);importRows(db,[{source:'moneyforward-me',source_account:'me',source_account_label:'銀行',external_id:'me',occurred_on:'2026-11-27',description:'照合前',amount_yen:-100}]);const id=db.prepare('SELECT MAX(id) id FROM source_transactions').get().id;
 db.prepare('INSERT INTO moneyforward_me_files(sha256,contents) VALUES(?,?)').run('fixture',Buffer.from('fixture'));db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state) VALUES(?,1,1,0,'pending')").run(id);
 const detail=sourceReviewDetail(db,id);assert.equal(detail.review.can_check,false);assert.equal(detail.review.state,'pending');assert.throws(()=>saveSourceReviews(db,{state:'checked',items:[{id,source_sha256:detail.review.source_sha256}]}),/照合/);assert.equal(db.prepare('SELECT COUNT(*) n FROM source_reviews').get().n,0);
});
test('confirmed journals are shown separately and cannot be made unreviewed by a content toggle',t=>{
 const db=ledger(t),s=source(db,'posted','2027-01-03');postEntry(db,{source_transaction_id:s.id,occurred_on:s.occurred_on,description:s.description,lines:[{account_id:12,debit_yen:1234,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:1234}]});
 const d=sourceReviewDetail(db,s.id);assert.equal(d.review.derived_from,'posted_journal');assert.equal(d.journals.length,1);assert.throws(()=>saveSourceReviews(db,{state:'unchecked',items:[{id:s.id,source_sha256:d.review.source_sha256}]}),/確定仕訳/);
});
