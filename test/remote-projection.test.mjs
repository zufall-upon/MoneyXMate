import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';import {importMoneytreePages} from '../src/mcp-history.mjs';import {importDailyFile} from '../src/daily-import.mjs';
import {ensureDirectImport,collectDirectMf} from '../src/direct-import.mjs';import {visibleTransactions} from '../src/me-reconciliation.mjs';
import {syncRemoteProjection,remoteProjectionReview,resolveRemoteProjection} from '../src/remote-projection.mjs';import {sourceForEdit} from '../src/bookkeeping.mjs';import {dataRevision} from '../src/data-revision.mjs';
const office={code:'1234-5678',name:'テスト事業者',type:'INDIVIDUAL'},range={office,start_date:'2027-04-01',end_date:'2027-04-30'};
const raw=(id='mf-1',value=731)=>({id,date:'2027-04-17',value,side:'EXPENSE',content:'テスト商店',memo:null,journalizing_status:'none',connected_account_id:'bank-1',connected_sub_account_id:'sub-1',voucher_file_ids:[]});
const client=rows=>({read:async(kind,request)=>{const data=kind==='connected_accounts'?{connected_accounts:[{id:'bank-1',name:'テスト銀行',connected_sub_accounts:[{id:'sub-1',name:'普通口座'}]}]}:{transactions:rows,metadata:{total_count:rows.length,total_pages:1}};return {method:'api_'+kind,request,payload:data,data};}});
const ledger=t=>{const db=openLedger(':memory:');ensureDirectImport(db);t.after(()=>db.close());return db;};
const bind=(db,source='moneytree-mcp',label='普通口座')=>{db.prepare('INSERT OR IGNORE INTO transaction_account_bindings(source_key,account_id,sub_account_key,connection_key,version) VALUES(?,2,?,?,1)').run(JSON.stringify([source,source==='moneytree-mcp'?'10':'me',label]),'id:sub-account','["bank-1","sub-1"]');};
const mt=(db,ids=[1],value=-731)=>importMoneytreePages(db,[{startDate:'2027-04-01',endDate:'2027-04-30',totalCount:ids.length,transactions:ids.map(id=>({id,account_id:10,date:'2027-04-17',amount:value,currency:'JPY',description:'テスト商店',account_name:'普通口座',institution_name:'テスト銀行'}))}]);
const visible=db=>visibleTransactions(db,'2027-04-01','2027-04-30'),total=db=>visible(db).reduce((n,r)=>n+(r.included_in_total?r.amount_yen:0),0);

test('MF alone becomes a calendar source automatically, and repeating the same source is idempotent',async t=>{
 const db=ledger(t),before=dataRevision(db);const first=await collectDirectMf(db,client([raw()]),range);assert.equal(first.projection.added,1);assert.equal(total(db),-731);assert.equal(visible(db)[0].source,'moneyforward-direct');assert.notEqual(dataRevision(db),before);
 const revision=dataRevision(db),history=db.prepare('SELECT COUNT(*) n FROM remote_projection_history').get().n;
 await collectDirectMf(db,client([raw()]),range);assert.equal(total(db),-731);assert.equal(visible(db).length,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_projection_history').get().n,history);assert.equal(dataRevision(db),revision);
 const same=syncRemoteProjection(db);assert.equal(same.added,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_projection_history').get().n,history);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
test('provider order is symmetric: MF then Moneytree and Moneytree then MF show one transaction',async t=>{
 for(const order of ['mf-first','mt-first']){const db=ledger(t);bind(db);if(order==='mt-first')mt(db);await collectDirectMf(db,client([raw()]),range);if(order==='mf-first')mt(db);assert.equal(visible(db).length,1,order);assert.equal(total(db),-731);assert.equal(visible(db)[0].source,'moneytree-mcp');assert.equal(db.prepare('SELECT state FROM remote_projection_links').get().state,'auto');assert.equal(visible(db)[0].remote_reconciled,1);assert.equal(sourceForEdit(db,visible(db)[0].id).blocked_reason,null);}
});
test('a previously reconciled ME/Moneytree pair is one candidate group, with originals untouched',async t=>{
 const db=ledger(t);bind(db);mt(db);bind(db,'moneyforward-me','テスト銀行');
 const csv='計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID\n1,2027/04/17,テスト商店,-731,テスト銀行,食費,食料品,,0,me-1';importDailyFile(db,Buffer.from(csv),{type:'text/csv'});
 const original=db.prepare('SELECT * FROM source_transactions ORDER BY id').all();const report=await collectDirectMf(db,client([raw()]),range);assert.equal(report.projection.matched,1);assert.equal(visible(db).length,1);assert.equal(total(db),-731);
 for(const row of original)assert.deepEqual(db.prepare('SELECT * FROM source_transactions WHERE id=?').get(row.id),row);
});
test('ambiguous duplicates are visible but excluded from totals until a durable user decision',async t=>{
 const db=ledger(t);bind(db);mt(db,[1,2]);await collectDirectMf(db,client([raw()]),range);const pending=remoteProjectionReview(db)[0];assert.equal(pending.candidates.length,2);assert.equal(visible(db).length,3);assert.equal(total(db),-1462);assert.equal(visible(db).find(r=>r.source==='moneyforward-direct').included_in_total,0);
 assert.equal(sourceForEdit(db,pending.source_id).pending,true);
 assert.throws(()=>resolveRemoteProjection(db,{source_id:pending.source_id,record_id:pending.record_id,kind:'same',candidate_id:999999}),/候補/);
 resolveRemoteProjection(db,{source_id:pending.source_id,record_id:pending.record_id,kind:'distinct'});assert.equal(total(db),-2193);assert.equal(remoteProjectionReview(db).length,0);syncRemoteProjection(db);assert.equal(total(db),-2193);
});
test('identical MF purchases with distinct IDs survive, and two MF records cannot auto-claim one counterpart',async t=>{
 const db=ledger(t);await collectDirectMf(db,client([raw('mf-1'),raw('mf-2')]),range);assert.equal(visible(db).length,2);assert.equal(total(db),-1462);
 bind(db);mt(db);assert.equal(remoteProjectionReview(db).length,2);assert.equal(total(db),-731);
 const item=remoteProjectionReview(db)[0];resolveRemoteProjection(db,{source_id:item.source_id,record_id:item.record_id,kind:'distinct'});assert.equal(remoteProjectionReview(db).length,0);assert.equal(total(db),-1462);assert.equal(db.prepare("SELECT COUNT(*) n FROM remote_projection_links WHERE state='auto'").get().n,1);
});
test('a manual same-transaction decision wins over competing automatic claims and remains durable',async t=>{
 const db=ledger(t);bind(db);mt(db);await collectDirectMf(db,client([raw('mf-1'),raw('mf-2')]),range);const item=remoteProjectionReview(db)[0];
 resolveRemoteProjection(db,{source_id:item.source_id,record_id:item.record_id,kind:'same',candidate_id:item.candidates[0].id});
 assert.equal(db.prepare("SELECT COUNT(*) n FROM remote_projection_links WHERE state='matched'").get().n,1);assert.equal(remoteProjectionReview(db).length,1);assert.equal(total(db),-731);
 syncRemoteProjection(db);assert.equal(remoteProjectionReview(db).length,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_projection_decisions').get().n,1);
});
test('unbooked changes update the same source with history; booked changes hold and never rewrite a journal',async t=>{
 const db=ledger(t);await collectDirectMf(db,client([raw()]),range);const id=visible(db)[0].id;
 await collectDirectMf(db,client([raw('mf-1',977)]),range);assert.equal(visible(db)[0].id,id);assert.equal(total(db),-977);assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_import_transactions').get().n,2);
 postEntry(db,{source_transaction_id:id,occurred_on:'2027-04-17',description:'帳簿の確定値',lines:[{account_id:12,debit_yen:977,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:977}]});
 const journal=db.prepare('SELECT * FROM journal_entries').all(),lines=db.prepare('SELECT * FROM journal_lines').all(),source=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id);
 await collectDirectMf(db,client([raw('mf-1',1231)]),range);assert.equal(remoteProjectionReview(db)[0].state,'changed');assert.deepEqual(db.prepare('SELECT * FROM journal_entries').all(),journal);assert.deepEqual(db.prepare('SELECT * FROM journal_lines').all(),lines);assert.deepEqual(db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id),source);
});
test('MF excluded is an accounting status, not a reason to hide household cash; rules remain blocked',async t=>{
 const db=ledger(t);await collectDirectMf(db,client([{...raw(),journalizing_status:'excluded'}]),range);assert.equal(total(db),-731);assert.ok(sourceForEdit(db,visible(db)[0].id).blocked_reason.includes('対象外'));
});

test('同一口座・日付・摘要・金額の反復支払は件数も一致すると集合で照合し、個別IDを特定した扱いにしない',async t=>{
 const db=ledger(t);bind(db);mt(db,[1,2]);const originals=db.prepare('SELECT * FROM source_transactions ORDER BY id').all();
 await collectDirectMf(db,client([raw('mf-1'),raw('mf-2')]),range);assert.equal(visible(db).length,2);assert.equal(total(db),-1462);assert.equal(remoteProjectionReview(db).length,0);
 const links=db.prepare('SELECT * FROM remote_projection_links').all();assert.equal(new Set(links.map(r=>r.canonical_source_id)).size,2);for(const r of links){const e=JSON.parse(r.evidence_json).multiset;assert.equal(e.count,2);assert.equal(e.total_yen,-1462);assert.equal(e.individual_identity,false);}
 const before=db.prepare('SELECT COUNT(*) n FROM remote_projection_history').get().n;syncRemoteProjection(db);assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_projection_history').get().n,before);for(const row of originals)assert.deepEqual(db.prepare('SELECT * FROM source_transactions WHERE id=?').get(row.id),row);
 await collectDirectMf(db,client([raw('mf-1',977),raw('mf-2')]),range);assert.equal(remoteProjectionReview(db).length,2);assert.equal(total(db),-1462);
});
test('件数不一致や別の競合候補がある反復支払は、集合としても自動照合しない',async t=>{
 const db=ledger(t);bind(db);mt(db,[1,2]);await collectDirectMf(db,client([raw('mf-1'),raw('mf-2'),raw('mf-3')]),range);assert.equal(remoteProjectionReview(db).length,3);assert.equal(total(db),-1462);
});
test('反復支払でも手入力の照合判断を優先し、集合で上書きしない',async t=>{
 const db=ledger(t);bind(db);mt(db,[1,2]);await collectDirectMf(db,client([raw('mf-1')]),range);const item=remoteProjectionReview(db)[0];resolveRemoteProjection(db,{source_id:item.source_id,record_id:item.record_id,kind:'same',candidate_id:item.candidates[0].id});await collectDirectMf(db,client([raw('mf-1'),raw('mf-2')]),range);assert.equal(db.prepare("SELECT COUNT(*) n FROM remote_projection_links WHERE state='matched'").get().n,1);assert.equal(remoteProjectionReview(db).length,1);assert.equal(total(db),-1462);
});
