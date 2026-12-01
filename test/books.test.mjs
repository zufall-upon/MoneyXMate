import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';
import {booksState,booksCsv,backupLedger} from '../src/books.mjs';
import {parseCsv,decodeCsv} from '../src/csv.mjs';

test('帳簿の複合検索でも仕訳全行を保持し、科目元帳は検索開始前の年内増減を引き継ぐ',t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  const accounts=db.prepare('SELECT * FROM accounts').all();
  const expense=accounts.find(a=>a.name==='通信費').id,bank=accounts.find(a=>a.name==='普通預金').id;
  const post=(date,amount,description,status='posted')=>postEntry(db,{occurred_on:date,description,lines:[
    {account_id:expense,debit_yen:amount},{account_id:bank,credit_yen:amount}
  ]},{status});
  post('2025-12-31',900,'前年');post('2026-01-01',100,'年初');post('2026-02-01',6502,'=ネット');post('2026-02-02',1000,'未実現','draft');
  const selected=booksState(db,{year:2026,from:'2026-02-01',to:'2026-02-28',account:expense,q:'ネット',min:6500,max:7000});
  assert.equal(selected.entries.length,1);assert.equal(selected.entries[0].lines.length,2);
  assert.equal(selected.totals.debit_yen,6502);assert.equal(selected.totals.credit_yen,6502);
  assert.equal(selected.generalLedger.length,1);assert.equal(selected.generalLedger[0].year_net_yen,6602);
  const exported=parseCsv(decodeCsv(Buffer.from(booksCsv(db,{year:2026,q:'ネット'},'journal'))));
  assert.equal(exported.rows.length,2);assert.equal(exported.rows[0]['摘要'],"'=ネット");
  assert.equal(selected.entries[0].description,'=ネット');
  assert.match(selected.opening_balances,/未照合/);
  assert.equal(selected.history.length,3);
  assert.throws(()=>booksState(db,{year:2026,from:'2025-12-31'}),/年度内/);
  assert.throws(()=>booksState(db,{year:2026,min:100,max:1}),/範囲/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,4);
});

test('バックアップは実際に別DBで開き直せ、原本バイト列・仕訳・監査履歴を保持する',t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'moneyxmate-backup-test-'));
  const canonical=realpathSync(folder);
  const db=openLedger(path.join(folder,'live.sqlite'));
  t.after(()=>{db.close();assert.equal(realpathSync(folder),canonical);assert.ok(path.basename(folder).startsWith('moneyxmate-backup-test-'));rmSync(folder,{recursive:true});});
  const expense=db.prepare("SELECT id FROM accounts WHERE name='通信費'").get().id;
  const bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
  postEntry(db,{occurred_on:'2026-01-01',description:'バックアップ対象',lines:[{account_id:expense,debit_yen:200},{account_id:bank,credit_yen:200}]});
  const raw=Buffer.from([0,1,255,128]);
  db.prepare("INSERT INTO closing_import_files(sha256,contents) VALUES('fixture',?)").run(raw);
  const saved=backupLedger(db,path.join(folder,'backups'));
  assert.match(saved.manifest.sha256,/^[a-f0-9]{64}$/);
  assert.ok(readFileSync(saved.file).length>0);
  const restored=new DatabaseSync(saved.file,{readOnly:true});
  try {
    assert.equal(booksState(restored,{year:2026}).totals.debit_yen,200);
    assert.equal(restored.prepare('SELECT COUNT(*) n FROM audit_log').get().n,1);
    assert.deepEqual(Buffer.from(restored.prepare('SELECT contents FROM closing_import_files').get().contents),raw);
  }finally {restored.close();}
});
