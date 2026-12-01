import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';
import {booksState} from '../src/books.mjs';
import {sourceLineFingerprint,reviseSubaccounts,reverseSubaccountRevision,postBalanceCorrection,reconciliationState,saveReconciliationCase} from '../src/corrections.mjs';

function fixture(t){
  const db=openLedger(':memory:');t.after(()=>db.close());
  const payable=db.prepare("SELECT id FROM accounts WHERE name='未払金'").get().id,bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
  db.prepare("INSERT INTO local_sub_accounts(key,account_id,name) VALUES('local:card',?,'確認済みカード')").run(payable);
  const entry=postEntry(db,{occurred_on:'2026-01-01',description:'カード引落',lines:[{account_id:payable,debit_yen:10000},{account_id:bank,credit_yen:10000}]});
  const line=db.prepare('SELECT id FROM journal_lines WHERE journal_entry_id=? AND account_id=?').get(entry.id,payable);
  return {db,payable,bank,line,entry};
}
test('補助科目の配分修正は原仕訳を保持し、総額・相手勘定・税区分を変えず帳簿と履歴へ反映する',t=>{
  const {db,line,entry}=fixture(t);
  const original=JSON.stringify(db.prepare('SELECT * FROM journal_lines').all());
  const input={line_id:line.id,correction_key:'fixture',expected_version:0,source_sha256:sourceLineFingerprint(db,line.id),reason:'明細と本人確認に基づく配分',evidence:{confirmation:'カードを確認'},
    allocations:[{debit_yen:7000,credit_yen:0,sub_account_key:'local:card'},{debit_yen:3000,credit_yen:0,sub_account_key:null}]};
  const changed=reviseSubaccounts(db,input);assert.equal(changed.changed,true);
  assert.equal(reviseSubaccounts(db,input).changed,false);
  const state=booksState(db,{year:2026});assert.equal(state.entries[0].lines.length,3);
  assert.equal(state.totals.debit_yen,10000);assert.equal(state.totals.credit_yen,10000);
  assert.equal(state.entries[0].lines[0].sub_account_name,'確認済みカード');
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM journal_lines').all()),original);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);
  assert.ok(state.history.some(row=>row.entity_type==='journal_line_revision'&&row.record_label===entry.entry_no));
  assert.throws(()=>db.prepare('DELETE FROM journal_line_revisions WHERE id=?').run(changed.id),/削除できません/);
  reverseSubaccountRevision(db,changed.id,'対象が違ったため元に戻す');
  assert.equal(booksState(db,{year:2026}).entries[0].lines.length,2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_line_revisions').get().n,2);
  assert.throws(()=>reverseSubaccountRevision(db,changed.id,'再試行'),/後続/);
});
test('金額の食い違い、未登録科目、古い版、元データ変更を検出し部分的な修正を残さない',t=>{
  const {db,line}=fixture(t);
  const base={line_id:line.id,correction_key:'fixture',expected_version:0,source_sha256:sourceLineFingerprint(db,line.id),reason:'確認済み',evidence:{document:'source'},allocations:[{debit_yen:10000,credit_yen:0,sub_account_key:'local:card'}]};
  assert.throws(()=>reviseSubaccounts(db,{...base,allocations:[{debit_yen:10001,credit_yen:0,sub_account_key:'local:card'}]}),/一致/);
  assert.throws(()=>reviseSubaccounts(db,{...base,source_sha256:'wrong'}),/内容が変わって/);
  assert.throws(()=>reviseSubaccounts(db,{...base,expected_version:2}),/更新/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_line_revisions').get().n,0);
  db.exec('BEGIN IMMEDIATE');reviseSubaccounts(db,base);db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_line_revisions').get().n,0);
});
test('取得計上漏れは追加の資産負債仕訳として保存し、損益・税額を動かす仕訳をこの経路では拒否する',t=>{
  const {db,payable,bank}=fixture(t);
  const correction={correction_key:'opening',reason:'根拠資料と頭金を照合',evidence:{documents:['order','receipt']},entry:{occurred_on:'2026-01-01',description:'移行補正',lines:[{account_id:bank,debit_yen:770000},{account_id:payable,credit_yen:770000}]}};
  assert.equal(postBalanceCorrection(db,correction).changed,true);assert.equal(postBalanceCorrection(db,correction).changed,false);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,2);
  const state=reconciliationState(db,2026);
  assert.equal(state.additions.length,1);
  assert.equal(state.before.find(row=>row.account==='未払金').balance_yen,-10000);
  assert.equal(state.after.find(row=>row.account==='未払金').balance_yen,760000);
  assert.equal(state.next_year.ready,false);
  const expense=db.prepare("SELECT id FROM accounts WHERE name='通信費'").get().id;
  assert.throws(()=>postBalanceCorrection(db,{...correction,correction_key:'unsafe',entry:{...correction.entry,lines:[{account_id:expense,debit_yen:1},{account_id:payable,credit_yen:1}]}}),/資産・負債/);
  assert.throws(()=>postBalanceCorrection(db,{...correction,correction_key:'fraction',entry:{...correction.entry,lines:[{account_id:bank,debit_yen:1.5},{account_id:payable,credit_yen:1.5}]}}),/整数/);
  saveReconciliationCase(db,{key:'loan',year:2026,title:'元利内訳',status:'pending',data:{summary:'確認が必要'}});
  assert.ok(reconciliationState(db,2026).next_year.blocking_reasons.includes('元利内訳'));
});
