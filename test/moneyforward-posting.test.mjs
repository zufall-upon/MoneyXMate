import assert from 'node:assert/strict';
import test from 'node:test';
import {openLedger} from './fixture-ledger.mjs';
import { storeMcpSnapshots } from '../src/mcp-history.mjs';
import { postMoneyForwardHistory } from '../src/moneyforward-posting.mjs';

function testArchive(t, { credit = 110, announcedCount = 1 } = {}) {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const period = { fiscal_year: 2026, start_date: '2026-01-01', end_date: '2026-12-31' };
  const office = { code: '0123-4567', type: 'INDIVIDUAL', accounting_periods: [period] };
  const accounts = [
    { id: 'expense', name: '消耗品費', category: 'EXPENSES', account_group: 'EXPENSE', available: true },
    { id: 'cash', name: '現金', category: 'CASH_AND_DEPOSITS', account_group: 'ASSET', available: true }
  ];
  const wrap = (method, data) => ({ method, request: {}, payload: { structuredContent: data } });
  storeMcpSnapshots(db, 'moneyforward', office.code, [
    { method: 'selected_office', request: {}, payload: office },
    wrap('mfc_ca_getAccounts', { accounts }),
    wrap('mfc_ca_getSubAccounts', { sub_accounts: [{ id: 'sub-1', account_id: 'expense' }] }),
    wrap('mfc_ca_getTaxes', { taxes: [{ id: 'tax-10' }] }),
    wrap('mfc_ca_getTermSettings', { term_settings: [{ ...period, accounting_method: 'TAX_INCLUDED', tax_method: 'SIMPLE' }] })
  ]);
  const journal = {
    id: 'journal-1', term_period: 2026, transaction_date: '2026-02-01', number: 4,
    journal_type: 'journal_entry', entered_by: 'JOURNAL_TYPE_NORMAL', is_realized: false,
    branches: [
      { debitor: { account_id: 'expense', sub_account_id: 'sub-1', sub_account_name: '文具', tax_id: 'tax-10', tax_name: '課税仕入',
        invoice_kind: 'INVOICE_KIND_QUALIFIED', value: 100, tax_value: 10 }, creditor: null, remark: '資料' },
      { debitor: null, creditor: { account_id: 'cash', invoice_kind: 'INVOICE_KIND_NOT_TARGET', value: credit, tax_value: 0 }, remark: '' }
    ]
  };
  storeMcpSnapshots(db, 'moneyforward', office.code+'/2026', [{
    method: 'api_getJournals',
    request: { start_date: period.start_date, end_date: period.end_date, page: 1, per_page: 50 },
    payload: { journals: [journal], metadata: { total_count: announcedCount, total_pages: 1 } }
  }]);
  return db;
}

test('MoneyForward posts gross-balanced journal lines, preserves source tax and draft state, and can be replayed', t => {
  const db = testArchive(t);
  assert.equal(postMoneyForwardHistory(db).inserted, 1);
  assert.equal(postMoneyForwardHistory(db).existing, 1);
  assert.equal(db.prepare('SELECT status FROM journal_entries').get().status, 'draft');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM accounts').get().count, 13);
  assert.deepEqual(db.prepare(`
    SELECT debit_yen, credit_yen, source_value_yen, source_tax_yen, sub_account_id, tax_id
    FROM journal_lines JOIN moneyforward_journal_lines ON journal_lines.id=journal_line_id ORDER BY line_no
  `).all().map(row=>Object.values(row)), [[110,0,100,10,'sub-1','tax-10'],[0,110,110,0,null,null]]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE action='import_moneyforward'").get().count, 1);
});

test('MoneyForward declines imbalanced or incomplete archives before creating posted entries or mappings', t => {
  for (const [input, message] of [[{ credit: 109 }, /貸借/], [{ announcedCount: 2 }, /件数/]]) {
    const db = testArchive(t, input);
    assert.throws(() => postMoneyForwardHistory(db), message);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM journal_entries').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM moneyforward_accounts').get().count, 0);
  }
});
