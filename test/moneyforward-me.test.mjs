import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import { decodeCsv, parseCsv } from '../src/csv.mjs';
import { importMoneyForwardMe, isMoneyForwardMe } from '../src/moneyforward-me.mjs';
import { importMoneytreePages } from '../src/mcp-history.mjs';
import { decideMeMatch, pendingMeMatches, visibleTransactions } from '../src/me-reconciliation.mjs';

const header = '計算対象,日付,内容,金額（円）,保有金融機関,大項目,中項目,メモ,振替,ID';
const row = (id, flag = 1) => `${flag},2025/11/28,"テスト　商店",-880,テスト銀行,買物,雑貨,"memo, ""text""",${1-flag},${id}`;
const dates = ['2025-11-01', '2025-11-30'];
const ledger = t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  return db;
};
function moneytree(db, ids, override = {}) {
  importMoneytreePages(db, [{
    startDate: dates[0], endDate: dates[1], totalCount: ids.length,
    transactions: ids.map(id => ({
      id, account_id: 10, date: '2025-11-28T00:00:00+09:00', amount: -880,
      currency: 'JPY', description: 'テスト 商店', institution_name: 'テスト銀行（普通預金）',
      account_name: '普通預金', ...override
    }))
  }]);
}

function addMe(db, ...rows) {
  const bytes = Buffer.from('\uFEFF'+[header,...rows].join('\r\n'));
  const csv = parseCsv(decodeCsv(bytes));
  assert.equal(isMoneyForwardMe(csv), true);
  return importMoneyForwardMe(db,csv,bytes);
}

test('ME keeps both originals while a 1:1 match appears once and transfer flags are preserved', t => {
  const db = ledger(t);
  moneytree(db,[1]);
  assert.equal(addMe(db,row('me-1',0)).matched, 1);
  const [transaction] = visibleTransactions(db, ...dates);
  assert.equal(transaction.source, 'moneytree-mcp');
  assert.equal(transaction.reconciled, 1);
  assert.equal(transaction.included_in_total, 0);
  assert.equal(visibleTransactions(db,...dates).length, 1);
  assert.equal(addMe(db,row('me-1',0)).duplicates, 1);
  assert.equal(addMe(db,row('me-1',1)).revisions, 1);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM moneyforward_me_files').get().count, 2);
  const entry = JSON.parse(db.prepare("SELECT payload_json FROM source_transactions WHERE source='moneyforward-me'").get().payload_json);
  assert.equal(entry.raw['メモ'], 'memo, "text"');
});

test('Multiple candidates wait for a decision and a Moneytree ID can be linked only once', t => {
  const db = ledger(t);
  moneytree(db,[1,2]);
  assert.equal(addMe(db,row('me-1'),row('me-2')).pending, 2);
  assert.equal(visibleTransactions(db,...dates).length, 2);
  const [first,second] = pendingMeMatches(db,...dates);
  const moneytree_id = first.candidates[0].id;
  assert.throws(()=>decideMeMatch(db,first.id,{kind:'same',moneytree_id:99}), /紐付け/);
  decideMeMatch(db,first.id,{kind:'same',moneytree_id});
  assert.throws(()=>decideMeMatch(db,second.id,{kind:'same',moneytree_id}), /紐付け/);
  decideMeMatch(db,second.id,{kind:'distinct'});
  assert.equal(visibleTransactions(db,...dates).length, 3);
  assert.equal(pendingMeMatches(db,...dates).length, 0);
});

test('Moneytree arriving later still reconciles, but an ambiguous institution alias removes the auto-link', t => {
  const db = ledger(t);
  assert.equal(addMe(db,row('me-1')).inserted, 1);
  moneytree(db,[1]);
  assert.equal(visibleTransactions(db,...dates).length, 1);
  assert.equal(visibleTransactions(db,...dates)[0].reconciled, 1);
  moneytree(db,[2], { account_id: 11, amount: -500 });
  assert.equal(visibleTransactions(db,...dates).length, 2);
  assert.equal(pendingMeMatches(db,...dates).length, 1);
});

test('Malformed or internally duplicated files are rejected without partial insertion', t => {
  const db = ledger(t);
  assert.throws(()=>addMe(db,row('me-1'),row('me-2').replace('11/28','11/31')), /日付/);
  assert.throws(()=>addMe(db,row('me-1'),row('me-1')), /同じID/);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM source_transactions').get().count,0);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM moneyforward_me_files').get().count,0);
});
