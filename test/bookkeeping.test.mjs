import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows,postEntry} from '../src/db.mjs';
import {bookkeepingOptions,saveLocalJournal,journalForEdit,sourceForEdit,sourceKey,saveAccountBinding,bookkeepingState} from '../src/bookkeeping.mjs';
import {saveRule,previewRules,applyRules,importMfRules,ruleState,originalRule} from '../src/journal-rules.mjs';
import {booksState,booksCsv} from '../src/books.mjs';

function fresh(t){const db=openLedger(':memory:');t.after(()=>db.close());return db;}
const line=(account_id,side,amount=1200,extra={})=>({account_id,debit_yen:side==='debit'?amount:0,credit_yen:side==='credit'?amount:0,tax_code:'OUT_OF_SCOPE',invoice_class:'INVOICE_KIND_NOT_TARGET',...extra});
function input(extra={}){return {request_key:'manual-fixture',occurred_on:'2027-01-03',description:'文具購入',status:'draft',lines:[line(12,'debit'),line(2,'credit')],...extra};}
function source(db,external='one',extra={}){
  importRows(db,[{source:'moneytree-mcp',source_account:'bank-a',source_account_label:'普通口座',external_id:external,occurred_on:'2027-01-03',description:'文具購入',amount_yen:-1200,...extra}]);
  const id=db.prepare('SELECT MAX(id) id FROM source_transactions').get().id;return sourceForEdit(db,id);
}
function config(extra={}){return {name:'文具',enabled:true,match_type:'exact',text:'文具購入',direction:'expense',priority:100,
  lines:[{...line(12,'debit'),side:'debit',amount_type:'remainder'},{...line(2,'credit'),side:'credit',amount_type:'remainder'}],...extra};}
function rule(db,key='rule-one',extra={}){return saveRule(db,{request_key:key,config:config(extra)});}
function snapshot(db,method,payload){return Number(db.prepare('INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES(?,?,?,?,?,?)')
  .run('moneyforward','office',method,'{}',JSON.stringify({content:[{type:'text',text:JSON.stringify(payload)}]}),method).lastInsertRowid);}

test('下書き→確定→編集→取消→再開は帳簿と明細状態へ反映し、全版の変更前後を保持する',t=>{
  const db=fresh(t),s=source(db),entry=input({source_transaction_id:s.id,source_sha256:s.source_sha256});
  const draft=saveLocalJournal(db,entry);assert.equal(saveLocalJournal(db,entry).duplicate,true);
  assert.equal(booksState(db,{year:2027}).totals.entries,0);
  const posted=saveLocalJournal(db,{...entry,id:draft.id,expected_version:1,status:'posted',reason:'領収書を確認'});
  assert.equal(posted.version,2);assert.equal(booksState(db,{year:2027}).totals.debit_yen,1200);
  assert.equal(sourceForEdit(db,s.id).status,'posted');
  assert.throws(()=>saveLocalJournal(db,{...entry,id:draft.id,expected_version:1,reason:'古い画面'}),/更新/);
  saveLocalJournal(db,{...entry,id:draft.id,expected_version:2,status:'posted',description:'事務用文具',reason:'摘要を明確化'});
  const before=db.prepare('SELECT COUNT(*) n FROM local_journal_history').get().n;
  assert.throws(()=>saveLocalJournal(db,{...entry,id:draft.id,expected_version:3,status:'posted',reason:'不均衡',lines:[line(12,'debit',1201),line(2,'credit')]}),/一致/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM local_journal_history').get().n,before);
  saveLocalJournal(db,{...entry,id:draft.id,expected_version:3,status:'void',reason:'購入を取り消し'});
  assert.equal(booksState(db,{year:2027}).totals.entries,0);assert.equal(sourceForEdit(db,s.id).status,'review');
  assert.throws(()=>saveLocalJournal(db,{...entry,request_key:'another'}),/既に/);
  saveLocalJournal(db,{...entry,id:draft.id,expected_version:4,status:'draft',reason:'内容を再確認'});
  const saved=journalForEdit(db,draft.id);assert.equal(saved.history.length,5);assert.equal(JSON.parse(saved.history[2].before_json).description,'文具購入');
  assert.throws(()=>db.exec('DELETE FROM local_journal_history'),/削除/);
});

test('2026年以前・移行仕訳・端数金額・不正日付・税区分・科目違いを拒否し、原本を変えない',t=>{
  const db=fresh(t),legacy=postEntry(db,input({occurred_on:'2026-12-31'}));
  const raw=JSON.stringify(db.prepare('SELECT * FROM journal_lines').all());
  assert.throws(()=>saveLocalJournal(db,input({occurred_on:'2026-12-31'})),/2027/);
  assert.throws(()=>saveLocalJournal(db,input({occurred_on:'2027-02-30'})),/2027/);
  assert.throws(()=>saveLocalJournal(db,input({id:legacy.id,expected_version:1,reason:'変更'})),/移行/);
  assert.throws(()=>saveLocalJournal(db,input({lines:[line(12,'debit',1.5),line(2,'credit',1.5)]})),/整数/);
  assert.throws(()=>saveLocalJournal(db,input({status:'posted',lines:[line(12,'debit',1200,{tax_code:'UNSPECIFIED'}),line(2,'credit')]})),/税区分/);
  assert.throws(()=>saveLocalJournal(db,input({lines:[line(999,'debit'),line(2,'credit')]})),/科目/);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM journal_lines').all()),raw);
});

test('複数行と補助科目・税区分を編集・出力し、旧行とその補助情報は履歴に残る',t=>{
  const db=fresh(t);db.prepare("INSERT INTO local_sub_accounts VALUES('local:phone',11,'携帯電話')").run();
  const entry=input({status:'posted',lines:[line(11,'debit',800,{sub_account_key:'local:phone'}),line(7,'debit',400),line(2,'credit',1200)]});
  const saved=saveLocalJournal(db,entry);assert.match(booksCsv(db,{year:2027},'journal'),/携帯電話/);
  assert.throws(()=>saveLocalJournal(db,input({request_key:'wrong-sub',lines:[line(12,'debit',1200,{sub_account_key:'local:phone'}),line(2,'credit')]})),/補助科目/);
  saveLocalJournal(db,{...entry,id:saved.id,expected_version:1,reason:'按分を確認',lines:[line(11,'debit',600,{sub_account_key:'local:phone'}),line(7,'debit',600),line(2,'credit',1200)]});
  const state=journalForEdit(db,saved.id);assert.equal(state.lines[0].sub_account_name,'携帯電話');assert.equal(JSON.parse(state.history[1].before_json).lines[0].debit_yen,800);
  assert.equal(booksState(db,{year:2027}).totals.lines,3);assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('MoneytreeとMEの紐付いた別IDにも下書きを二重作成せず、元明細の変更を検出する',t=>{
  const db=fresh(t),mt=source(db),me=source(db,'me-one',{source:'moneyforward-me',source_account:'me'});
  db.prepare("INSERT INTO moneyforward_me_files(sha256,contents) VALUES('csv',X'01')").run();
  db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state,moneytree_id) VALUES(?,1,1,0,'matched',?)").run(me.id,mt.id);
  saveLocalJournal(db,input({source_transaction_id:mt.id,source_sha256:mt.source_sha256}));
  assert.throws(()=>saveLocalJournal(db,input({request_key:'duplicate-alias',source_transaction_id:me.id,source_sha256:me.source_sha256})),/既に/);
  assert.equal(bookkeepingState(db,{month:'2027-01'}).sources.length,1);
  const second=source(db,'second');db.prepare("UPDATE source_transactions SET description='変更あり' WHERE id=?").run(second.id);
  assert.throws(()=>saveLocalJournal(db,input({request_key:'stale-source',source_transaction_id:second.id,source_sha256:second.source_sha256})),/内容が変わり/);
});

test('ルール候補は摘要・金額・口座・符号・優先順位で照合し、適用後は下書きとして一度だけ保存する',t=>{
  const db=fresh(t),s=source(db);rule(db,'wrong-direction',{direction:'income'});rule(db,'wrong-amount',{min_yen:1300});
  const expected=rule(db,'right',{source_key:s.source_key});rule(db,'lower',{priority:200});
  let preview=previewRules(db,{from:'2027-01-01',to:'2027-01-31'});assert.equal(preview.rows[0].rule_id,expected.id);
  const selected=preview.rows.map(row=>({source_id:row.source_id,rule_id:row.rule_id,preview_sha256:row.preview_sha256}));
  const applied=applyRules(db,{selected});assert.equal(applied.created,1);
  assert.equal(booksState(db,{year:2027}).totals.entries,0);assert.equal(journalForEdit(db,applied.entries[0].id).rule_id,expected.id);
  assert.throws(()=>applyRules(db,{selected}),/再表示/);assert.equal(db.prepare('SELECT COUNT(*) n FROM local_journals').get().n,1);
  assert.equal(previewRules(db,{from:'2027-01-01',to:'2027-01-31'}).rows[0].state,'already');
});

test('同順位の複数一致は保留し、プレビュー後のルール変更・口座変更は一括適用を全件取り消す',t=>{
  const db=fresh(t),s=source(db),second=source(db,'two'),first=rule(db),collision=rule(db,'collision');
  assert.equal(previewRules(db,{from:'2027-01-01',to:'2027-01-31'}).rows[0].state,'ambiguous');
  saveRule(db,{id:collision.id,expected_version:1,config:config({enabled:false})});
  const p=previewRules(db,{from:'2027-01-01',to:'2027-01-31'}),selected=p.rows.map(row=>({source_id:row.source_id,rule_id:row.rule_id,preview_sha256:row.preview_sha256}));
  // A stale later item must roll back the first item as well.
  selected[1].preview_sha256='stale';assert.throws(()=>applyRules(db,{selected}),/再表示/);assert.equal(db.prepare('SELECT COUNT(*) n FROM local_journals').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
  selected[1].preview_sha256=p.rows[1].preview_sha256;
  saveRule(db,{id:first.id,expected_version:1,config:config({priority:90})});assert.throws(()=>applyRules(db,{selected}),/再表示/);
  const newer=previewRules(db,{from:'2027-01-01',to:'2027-01-31'});saveAccountBinding(db,{source_key:s.source_key,account_id:2,expected_version:0});
  assert.throws(()=>applyRules(db,{selected:newer.rows.map(row=>({source_id:row.source_id,rule_id:row.rule_id,preview_sha256:row.preview_sha256}))}),/再表示/);
});

test('MEの口座ラベルを別々に対応付け、口座増減と異なるルールや手入力の確定を拒否する',t=>{
  const db=fresh(t),s=source(db,'a',{source:'moneyforward-me',source_account:'me',source_account_label:'カードA'}),b=source(db,'b',{source:'moneyforward-me',source_account:'me',source_account_label:'銀行B'});
  assert.notEqual(s.source_key,b.source_key);saveAccountBinding(db,{source_key:s.source_key,account_id:4,expected_version:0});saveAccountBinding(db,{source_key:b.source_key,account_id:2,expected_version:0});
  rule(db);const preview=previewRules(db,{from:'2027-01-01',to:'2027-01-31'});assert.equal(preview.rows[0].state,'blocked');assert.equal(preview.rows[1].state,'matched');
  assert.throws(()=>saveLocalJournal(db,input({source_transaction_id:s.id,source_sha256:s.source_sha256,status:'posted'})),/口座/);
});

test('差引入金は口座の実増減を照合し、手数料を含めた複合仕訳を手入力・ルール適用できる',t=>{
  const db=fresh(t),s=source(db,'net',{amount_yen:9900,description:'差引振込'});
  saveAccountBinding(db,{source_key:s.source_key,account_id:2,expected_version:0});
  const config={name:'手数料差引',enabled:true,match_type:'exact',text:'差引振込',direction:'income',priority:100,lines:[
    {...line(2,'debit',9900),side:'debit',amount_type:'source'},
    {...line(13,'debit',100),side:'debit',amount_type:'fixed',amount_yen:100},
    {...line(3,'credit',10000),side:'credit',amount_type:'remainder'}]};
  saveRule(db,{request_key:'net-transfer',config});const row=previewRules(db,{from:'2027-01-01',to:'2027-01-31'}).rows[0];assert.equal(row.state,'matched');
  assert.deepEqual(row.entry.lines.map(line=>line.debit_yen||line.credit_yen),[9900,100,10000]);
  const saved=applyRules(db,{selected:[{source_id:s.id,rule_id:row.rule_id,preview_sha256:row.preview_sha256}]}).entries[0];
  const edit=journalForEdit(db,saved.id);saveLocalJournal(db,{...edit,expected_version:1,status:'posted',reason:'取込口座と手数料を確認',source_sha256:edit.source.source_sha256});
  assert.equal(booksState(db,{year:2027}).totals.debit_yen,10000);assert.equal(sourceForEdit(db,s.id).amount_yen,9900);
});

test('MF原本ルールを無効で移行し、再取込で増やさず、口座・旧税区分を確認してから使う',t=>{
  const db=fresh(t),s=source(db);db.prepare("INSERT INTO moneyforward_accounts VALUES('office','expense',12,'expense','expense')").run();db.prepare("INSERT INTO moneyforward_accounts VALUES('office','bank',2,'asset','asset')").run();
  snapshot(db,'mfc_ca_getTaxes',{taxes:[{id:'old',name:'課税仕入8%',available:false},{id:'current',name:'課税仕入10%',available:true}]});
  snapshot(db,'mfc_ca_getConnectedAccounts',{connected_accounts:[{id:'bank-link',name:'銀行',connected_sub_accounts:[]}]});
  const raw={id:'mf-rule',content:'文具購入',condition_content_match_type:'exact',side:'EXPENSE',connected_account_id:'bank-link',connected_sub_account_id:null,priority:100,
    journal_template:{branches:[{debitor:{account_id:'expense',value_type:'UNFIXED_AMOUNT',tax_id:'old',invoice_kind:'INVOICE_KIND_QUALIFIED'},creditor:{account_id:'bank',value_type:'ORIGINAL_AMOUNT',invoice_kind:'INVOICE_KIND_NOT_TARGET'}}],tags:['PC周辺機器']}};
  const snapshotId=snapshot(db,'mfc_ca_getJournalRules',{journal_rules:[raw]});
  const before=db.prepare('SELECT payload_json FROM mcp_snapshots WHERE id=?').get(snapshotId).payload_json;
  assert.equal(importMfRules(db).inserted,1);assert.equal(importMfRules(db).duplicates,1);
  assert.deepEqual(originalRule(db,1).raw,raw);
  let saved=ruleState(db).rules[0];assert.equal(saved.config.enabled,false);assert.ok(saved.warnings.length);
  assert.deepEqual(saved.config.tags,['PC周辺機器']);assert.equal(saved.conversion_error,null);
  assert.throws(()=>saveRule(db,{id:saved.id,expected_version:1,config:{...saved.config,enabled:true}}),/税区分/);
  const updated={...saved.config,enabled:true,lines:saved.config.lines.map(row=>({...row,tax_code:row.tax_code==='MF:old'?'MF:current':'OUT_OF_SCOPE'}))};
  saveRule(db,{id:saved.id,expected_version:1,config:updated});assert.equal(previewRules(db,{from:'2027-01-01',to:'2027-01-31'}).rows[0].state,'no_match');
  saveAccountBinding(db,{source_key:s.source_key,account_id:2,connection_key:JSON.stringify(['bank-link',null]),expected_version:0});
  const result=previewRules(db,{from:'2027-01-01',to:'2027-01-31'}).rows[0];assert.equal(result.state,'matched');
  const entry=applyRules(db,{selected:[{source_id:s.id,rule_id:result.rule_id,preview_sha256:result.preview_sha256}]}).entries[0];
  const edit=journalForEdit(db,entry.id);saveLocalJournal(db,{...edit,status:'posted',expected_version:1,reason:'税区分を確認',source_sha256:edit.source.source_sha256});
  assert.match(booksCsv(db,{year:2027},'journal'),/課税仕入10%/);
  assert.deepEqual(journalForEdit(db,entry.id).tags,['PC周辺機器']);assert.equal(booksState(db,{year:2027,q:'PC周辺機器'}).totals.entries,1);
  assert.equal(db.prepare('SELECT payload_json FROM mcp_snapshots WHERE id=?').get(snapshotId).payload_json,before);
  assert.throws(()=>db.exec('DELETE FROM journal_rule_history'),/削除/);
});

test('混在口座・通販決済の保留は有効なルールより優先し、手動の確認入力は保存できる',t=>{
  const db=fresh(t),s=source(db);rule(db);
  db.prepare('INSERT INTO source_account_reviews(source_key,status,block_auto,reason,evidence_json) VALUES(?,?,?,?,?)').run(s.source_key,'ambiguous',1,'普通・貯蓄の口座を選択してください','{}');
  const p=previewRules(db,{from:'2027-01-01',to:'2027-01-31'});assert.equal(p.rows[0].state,'blocked');assert.match(p.rows[0].reason,/普通・貯蓄/);
  const saved=saveLocalJournal(db,input({source_transaction_id:s.id,source_sha256:s.source_sha256,tags:['確認済み']}));
  const edited=saveLocalJournal(db,input({id:saved.id,expected_version:1,source_transaction_id:s.id,source_sha256:s.source_sha256,reason:'確認',status:'posted'}));
  assert.deepEqual(journalForEdit(db,edited.id).tags,['確認済み']);
  const prior=journalForEdit(db,edited.id);saveLocalJournal(db,{...prior,tags:[],expected_version:2,reason:'タグを整理',source_sha256:s.source_sha256});
  assert.deepEqual(journalForEdit(db,edited.id).tags,[]);assert.deepEqual(JSON.parse(journalForEdit(db,edited.id).history[2].before_json).tags,['確認済み']);
});

test('日付・口座・金額で裏付けた別表記は指定された取得元だけに適用する',t=>{
  const db=fresh(t);source(db,'mt',{description:'出金 JCBカ ド'});source(db,'me',{source:'moneyforward-me',description:'出金 JCBカ ド'});
  rule(db,'known-alias',{text:'JCBカ ド',description_aliases:[{source:'moneytree-mcp',text:'出金 JCBカ ド'}]});
  const p=previewRules(db,{from:'2027-01-01',to:'2027-01-31'});assert.equal(p.rows[0].state,'matched');assert.equal(p.rows[1].state,'no_match');
});

test('前方・部分一致の正規化、金額上限、通常ルールとフォールバックの順序を保つ',t=>{
  const db=fresh(t);source(db,'prefix',{description:'ＡＭＡＺＯＮ 文具'});
  rule(db,'fallback',{text:'文具',match_type:'contains',fallback:true,priority:0});
  const normal=rule(db,'normal-prefix',{text:'amazon',match_type:'starts_with',priority:200,max_yen:1200});
  const query={from:'2027-01-01',to:'2027-01-31'};
  assert.equal(previewRules(db,query).rows[0].rule_id,normal.id);
  saveRule(db,{id:normal.id,expected_version:1,config:config({text:'amazon',match_type:'starts_with',priority:200,max_yen:1199})});
  assert.equal(previewRules(db,query).rows[0].rule_name,'文具');
});
