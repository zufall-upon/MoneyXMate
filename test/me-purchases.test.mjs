import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry,importRows} from '../src/db.mjs';import {importMoneytreePages} from '../src/mcp-history.mjs';
import {parseCsv} from '../src/csv.mjs';import {importMoneyForwardMe} from '../src/moneyforward-me.mjs';
import {pendingMeMatches,decideMeMatch,visibleTransactions,reconcileMoneyForwardMe} from '../src/me-reconciliation.mjs';
import {purchaseLink} from '../src/me-purchases.mjs';import {sourceGroup,sourceKey,saveAccountBinding,saveLocalJournal,sourceHash} from '../src/bookkeeping.mjs';
import {previewSource,saveRule,applyRules} from '../src/journal-rules.mjs';
import {plannerActuals} from '../src/planner.mjs';import {spendingSourceEvidence} from '../src/planner-spending-evidence.mjs';
import {collectDirectMf,ensureDirectImport} from '../src/direct-import.mjs';
const date='2027-01-05',from='2027-01-01',to='2027-01-31';
const header='計算対象,日付,内容,金額(円),保有金融機関,大項目,中項目,メモ,振替,ID';
const csvRows=(extra=[])=>[header,`0,${date},RT (ユウチョデビット),-1780,ゆうちょ銀行,食費,食料品,,1,bank`,
  `1,${date},鼻炎スプレー 5個セット,-1780,楽天市場,日用品,ドラッグストア,,0,purchase`,...extra].join('\n');
function mt(db,amount=-1780){return importMoneytreePages(db,[{startDate:from,endDate:to,totalCount:1,transactions:[{id:1,account_id:10,date,amount,currency:'JPY',description:'RT (ユウチョデビット)',account_name:'総合',institution_name:'ゆうちょ銀行'}]}]);}
function fixture(t,extra=[]){const db=openLedger(':memory:');t.after(()=>db.close());const csv=csvRows(extra);importMoneyForwardMe(db,parseCsv(csv),Buffer.from(csv));const raw={id:1,account_id:10,date,amount:-1780,currency:'JPY',description:'RT (ユウチョデビット)',account_name:'総合',institution_name:'ゆうちょ銀行'};importRows(db,[{source:'moneytree-mcp',source_account:'10',source_account_label:'総合',external_id:'1',occurred_on:date,amount_yen:-1780,description:raw.description,raw}]);reconcileMoneyForwardMe(db);return db;}
const view=db=>visibleTransactions(db,from,to),total=db=>view(db).reduce((n,r)=>n+(r.included_in_total?r.amount_yen:0),0);
function choice(db){const p=pendingMeMatches(db,from,to)[0],c=p.candidates[0];return {p,c,input:{kind:'purchase',moneytree_id:c.id,expected_token:c.token}};}

test('銀行側の既存照合を理由に示し、購入内容の関連付けと集計差を提示する',t=>{
 const db=fixture(t),{c}=choice(db);assert.equal(c.available,true);assert.equal(c.mode,'purchase');assert.equal(c.linked.transfer,1);assert.equal(c.linked.included,0);assert.equal(c.linked.description,'RT (ユウチョデビット)');
 assert.equal(c.total_before_yen,0);assert.equal(c.total_after_yen,-1780);assert.equal(total(db),0);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);
});
test('購入内容・ME銀行・Moneytreeを1つの支払に関連付け、原本と既存照合は変更しない',t=>{
 const db=fixture(t),before=db.prepare('SELECT * FROM source_transactions').all(),pairs=db.prepare('SELECT * FROM moneyforward_me_matches').all(),{p,c,input}=choice(db);
 decideMeMatch(db,p.id,input);const link=purchaseLink(db,p.id);assert.equal(link.valid,true);assert.equal(view(db).length,1);assert.equal(total(db),-1780);assert.equal(pendingMeMatches(db,from,to).length,0);
 assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),before);assert.deepEqual(db.prepare('SELECT * FROM moneyforward_me_matches').all(),pairs);assert.equal(sourceGroup(db,c.id).ids.length,3);assert.equal(view(db)[0].purchase_description,'鼻炎スプレー 5個セット');
 assert.equal(decideMeMatch(db,p.id,input).duplicate,true);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_history').get().n,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
 reconcileMoneyForwardMe(db);mt(db);const csv=csvRows();importMoneyForwardMe(db,parseCsv(csv),Buffer.from(csv));assert.equal(total(db),-1780);assert.equal(purchaseLink(db,p.id).valid,true);
 const actuals=plannerActuals(db,2027,'2027-01-31');assert.equal(actuals.pending_duplicates,0);assert.equal(actuals.sources[0].source_transfer,false);assert.equal(actuals.sources[0].budget_eligible,true);
 const evidence=spendingSourceEvidence(db,{actuals}).get(c.id);assert.equal(evidence.records.length,3);assert.equal(evidence.usage_unconfirmed,false);assert.equal(evidence.display_label,'鼻炎スプレー 5個セット');
});
test('表示後の金額・照合状態の変更では関連付けせず、履歴も残さない',t=>{
 const db=fixture(t),{p,c,input}=choice(db);db.prepare("UPDATE source_transactions SET description='変更後の購入内容' WHERE id=?").run(p.id);
 assert.throws(()=>decideMeMatch(db,p.id,input),/変わりました/);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_history').get().n,0);
 assert.throws(()=>decideMeMatch(db,p.id,{kind:'same',moneytree_id:c.id}),/紐付け/);
});
test('同額の購入を複数重ねて1つの支払に関連付けない',t=>{
 const db=fixture(t,[`1,${date},別の商品,-1780,Amazon.co.jp,日用品,その他,,0,other`]),pending=pendingMeMatches(db,from,to),first=pending[0],candidate=first.candidates[0];
 decideMeMatch(db,first.id,{kind:'purchase',moneytree_id:candidate.id,expected_token:candidate.token});const next=pendingMeMatches(db,from,to)[0];assert.equal(next.candidates[0].available,false);assert.match(next.candidates[0].reason,/別の購入/);
 assert.throws(()=>decideMeMatch(db,next.id,{kind:'purchase',moneytree_id:candidate.id,expected_token:'wrong'}),/紐付け/);assert.equal(total(db),-1780);
});
test('同日同額を満たさない商品を無理に購入内容として関連付けない',t=>{
 const db=fixture(t),{p,input}=choice(db);db.prepare("UPDATE source_transactions SET occurred_on='2027-01-06' WHERE id=?").run(p.id);
 assert.equal(pendingMeMatches(db,from,to)[0].candidates.length,0);assert.throws(()=>decideMeMatch(db,p.id,input),/候補を選び直して/);
 db.prepare('UPDATE source_transactions SET occurred_on=?,amount_yen=-890 WHERE id=?').run(date,p.id);
 assert.equal(pendingMeMatches(db,from,to)[0].candidates.length,0);assert.throws(()=>decideMeMatch(db,p.id,input),/候補を選び直して/);assert.equal(total(db),0);
});
test('購入側や支払側に二重の仕訳があれば関連付けを拒否する',t=>{
 const db=fixture(t),{p,c,input}=choice(db),lines=[{account_id:12,debit_yen:1780,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:1780}];
 postEntry(db,{source_transaction_id:p.id,occurred_on:date,description:'購入側の仕訳',lines});postEntry(db,{source_transaction_id:c.id,occurred_on:date,description:'銀行側の仕訳',lines});
 const held=pendingMeMatches(db,from,to)[0].candidates[0];assert.equal(held.available,false);assert.match(held.reason,/二重計上/);assert.throws(()=>decideMeMatch(db,p.id,input),/二重計上/);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);
});
test('原明細が関連付け後に変わったら再照合を求め、解除で元の集計へ戻す',t=>{
 const db=fixture(t),{p,c,input}=choice(db);decideMeMatch(db,p.id,input);db.prepare("UPDATE source_transactions SET description='内容が更新された商品' WHERE id=?").run(p.id);
 assert.equal(purchaseLink(db,c.id).valid,false);assert.equal(total(db),0);assert.equal(sourceGroup(db,c.id).match.state,'pending');assert.equal(pendingMeMatches(db,from,to).length,1);
 assert.throws(()=>decideMeMatch(db,p.id,{kind:'unlink_purchase',expected_token:'old'}),/変わりました/);
 decideMeMatch(db,p.id,{kind:'unlink_purchase',expected_token:input.expected_token});assert.equal(purchaseLink(db,c.id),null);assert.equal(total(db),0);assert.equal(pendingMeMatches(db,from,to)[0].candidates[0].mode,'purchase');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_history').get().n,2);assert.throws(()=>db.exec('DELETE FROM me_purchase_history'),/削除できません/);
});
test('関連付けから下書きを1件だけ作り、購入側・銀行側への二重記帳を防ぐ',t=>{
 const db=fixture(t),{p,c,input}=choice(db);decideMeMatch(db,p.id,input);const s=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(c.id);
 saveAccountBinding(db,{source_key:sourceKey(s),account_id:2,expected_version:0});saveRule(db,{request_key:'debit',config:{name:'私用支払',enabled:true,priority:1,text:s.description,match_type:'exact',direction:'expense',source_key:sourceKey(s),lines:[{account_id:7,side:'debit',amount_type:'source',tax_code:'OUT_OF_SCOPE',invoice_class:'NONE'},{account_id:2,side:'credit',amount_type:'source',tax_code:'OUT_OF_SCOPE',invoice_class:'NONE'}]}});
 const w=previewSource(db,c.id);assert.equal(w.state,'matched');const selected={source_id:c.id,rule_id:w.rule_id,preview_sha256:w.preview_sha256};
 decideMeMatch(db,p.id,{kind:'unlink_purchase',expected_token:input.expected_token});assert.throws(()=>applyRules(db,{selected:[selected]}),/変わりました/);
 const fresh=choice(db);decideMeMatch(db,p.id,fresh.input);const ready=previewSource(db,c.id);applyRules(db,{selected:[{source_id:c.id,rule_id:ready.rule_id,preview_sha256:ready.preview_sha256}]});assert.equal(previewSource(db,p.id).state,'already');
 const child=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(p.id);assert.throws(()=>saveLocalJournal(db,{request_key:'duplicate',occurred_on:date,description:'同じ購入',source_transaction_id:p.id,source_sha256:sourceHash(child),lines:ready.entry.lines}),/Moneytree|既に/);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);
});
test('MF直接取込も同じ支払へ集約し、購入内容の追加で支払を二重に数えない',async t=>{
 const db=fixture(t),{p,c,input}=choice(db);decideMeMatch(db,p.id,input);ensureDirectImport(db);
 saveAccountBinding(db,{source_key:sourceKey(db.prepare('SELECT * FROM source_transactions WHERE id=?').get(c.id)),account_id:2,expected_version:0,connection_key:null});
 const raw={id:'direct',date,value:1780,side:'EXPENSE',content:'RT (ユウチョデビット)',journalizing_status:'none',connected_account_id:'bank',connected_sub_account_id:null,voucher_file_ids:[]};
 const client={read:async(kind,request)=>{const data=kind==='connected_accounts'?{connected_accounts:[{id:'bank',name:'ゆうちょ銀行',connected_sub_accounts:[]}]}:{transactions:[raw],metadata:{total_count:1,total_pages:1}};return {method:'fixture',request,payload:data,data};}};
 await collectDirectMf(db,client,{office:{code:'1234-5678',name:'テスト',type:'INDIVIDUAL'},start_date:from,end_date:to});
 const direct=db.prepare("SELECT id FROM source_transactions WHERE source='moneyforward-direct'").get().id;
 // The source bank alias and the purchase are one candidate, rather than two
 // independent same-amount claims. A weak account match still needs a decision.
 const projection=db.prepare('SELECT evidence_json FROM remote_projection_links WHERE source_id=?').get(direct);const evidence=JSON.parse(projection.evidence_json);assert.ok(JSON.stringify(evidence).includes(String(c.id)));assert.ok(total(db)===-1780);
});
