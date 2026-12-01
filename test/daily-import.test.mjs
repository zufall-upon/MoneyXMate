import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import {dailyImportState,importDailyFile} from '../src/daily-import.mjs';
import {visibleTransactions} from '../src/me-reconciliation.mjs';

const me=Buffer.from('計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID\r\n1,2026/11/26,テスト 商店,-880,テスト銀行,買物,雑貨,,0,me-fixture-1');
const page={startDate:'2026-11-20',endDate:'2026-11-27',totalCount:1,transactions:[{id:1,account_id:10,date:'2026-11-26T00:00:00+09:00',amount:-880,currency:'JPY',description:'テスト 商店',institution_name:'テスト銀行（普通預金）',account_name:'普通預金'}]};
const json=value=>Buffer.from(JSON.stringify(value));
const ledger=t=>{const db=openLedger(':memory:');t.after(()=>db.close());return db;};

test('daily imports retain originals, reconcile ME and Moneytree, and never create a journal',t=>{
  const db=ledger(t);
  assert.equal(dailyImportState(db).sources['moneytree-mcp'].count,0);
  assert.equal(importDailyFile(db,json({provider:'moneytree-mcp',pages:[page]}),{type:'application/json',provider:'moneytree-mcp'}).inserted,1);
  assert.equal(importDailyFile(db,me,{type:'text/csv',provider:'moneyforward-me'}).matched,1);
  assert.equal(visibleTransactions(db,'2026-11-01','2026-11-30').length,1);
  assert.equal(importDailyFile(db,me,{type:'text/csv',provider:'moneyforward-me'}).duplicates,1);
  assert.equal(importDailyFile(db,json([page]),{type:'application/json',provider:'moneytree-mcp'}).duplicates,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mcp_snapshots').get().n,1);
  assert.equal(Buffer.from(db.prepare('SELECT contents FROM moneyforward_me_files').get().contents).compare(me),0);
  const state=dailyImportState(db);
  assert.equal(state.sources['moneytree-mcp'].last_date,'2026-11-26');
  assert.ok(state.sources['moneytree-mcp'].saved_at);
  assert.equal(state.sources['moneyforward-me'].count,1);
  assert.equal(state.invoice,null);
});

test('the chosen provider rejects a different format before inserting any data',t=>{
  const db=ledger(t);
  assert.throws(()=>importDailyFile(db,me,{type:'text/csv',provider:'moneytree-mcp'}),/Moneytree/);
  assert.throws(()=>importDailyFile(db,json(page),{type:'application/json',provider:'moneyforward-me'}),/ME/);
  assert.throws(()=>importDailyFile(db,json([{date:'2026-11-26',amount:-100,description:'generic'}]),{type:'application/json',provider:'moneytree-mcp'}),/Moneytree/);
  assert.throws(()=>importDailyFile(db,Buffer.from('日付,摘要,金額\n2026-11-26,汎用,-1'),{type:'text/csv',provider:'moneyforward-me'}),/ME/);
  assert.throws(()=>importDailyFile(db,json({...page,totalCount:2}),{type:'application/json',provider:'moneytree-mcp'}),/件数/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mcp_snapshots').get().n,0);
});

test('existing generic JSON and CSV imports remain available',t=>{
  const db=ledger(t),generic={date:'2026-11-26',description:'汎用明細',amount:-100};
  assert.equal(importDailyFile(db,json([generic]),{type:'application/json'}).inserted,1);
  assert.equal(importDailyFile(db,Buffer.from('日付,摘要,金額\n2026-11-27,CSV明細,-200'),{type:'text/csv'}).inserted,1);
  assert.equal(importDailyFile(db,json(page),{type:'application/json'}).provider,'moneytree-mcp');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,3);
});
