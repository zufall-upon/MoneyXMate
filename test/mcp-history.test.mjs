import assert from 'node:assert/strict';
import test from 'node:test';
import {openLedger} from './fixture-ledger.mjs';
import { importMoneytreePages } from '../src/mcp-history.mjs';
import { connectMoneyForward, importMoneyForwardHistory, MONEYFORWARD_MCP_URL } from '../src/moneyforward.mjs';
import { moneyForwardAccountingApi } from '../src/moneyforward-accounting-api.mjs';

test('Moneytree keeps identical purchases with distinct IDs and safely replays a page', t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const purchase = {
    id: 1, account_id: 42, account_name: 'テスト口座', amount: -500, currency: 'JPY',
    date: '2026-10-28T00:00:00+09:00', description: '文具'
  };
  const page = {
    startDate: '2026-10-28', endDate: '2026-10-29', totalCount: 2,
    transactions: [purchase, { ...purchase, id: 2 }]
  };
  assert.throws(() => importMoneytreePages(db, [page, { ...page, totalCount: 3 }]), /返却件数/);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM source_transactions').get().count, 0);
  assert.equal(importMoneytreePages(db, [page]).inserted, 2);
  assert.equal(importMoneytreePages(db, [page]).duplicates, 2);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM mcp_snapshots').get().count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM journal_entries').get().count, 0);
});

const office = {
  code: '1234-5678', name: 'テスト事業者', type: 'INDIVIDUAL',
  accounting_periods: [{ fiscal_year: 2026, start_date: '2026-01-01', end_date: '2026-12-31' }]
};
const fixtureTools = {
  getAccessibleOffices: [[], { accessible_offices: [office] }],
  getAccounts: [['office_code'], { accounts: [{ id: 'account-1' }] }],
  getSubAccounts: [['office_code'], { sub_accounts: [] }],
  getTaxes: [['office_code'], { taxes: [] }],
  getTermSettings: [['office_code'], { term_settings: [] }],
  getConnectedAccounts: [['office_code'], { connected_accounts: [] }],
  getJournalRules: [['office_code', 'page', 'per_page'], { journal_rules: [], metadata: { total_count: 0, total_pages: 0 } }],
  getJournals: [['office_code', 'start_date', 'end_date', 'page', 'per_page'], { journals: [] }],
  getTransactions: [['office_code', 'start_date', 'end_date', 'page', 'per_page'],
    { transactions: [], metadata: { total_count: 0, total_pages: 0 } }],
  postJournals: [[], null]
};

function simulatedFetch({ brokenPagination = false, recoverInMonths = false, februaryMissing = false } = {}) {
  let limitedOnce = false;
  return async (url, init) => {
    assert.equal(url, MONEYFORWARD_MCP_URL);
    assert.equal(init.headers['Mf-API-Key'], 'test-key');
    const { method, id, params } = JSON.parse(init.body);
    const result = payload => Response.json({ jsonrpc: '2.0', id, result: payload });
    if (method === 'initialize') {
      return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26' } },
        { headers: { 'Mcp-Session-Id': 'test-session' } });
    }
    assert.equal(init.headers['Mcp-Session-Id'], 'test-session');
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') {
      return result({
        tools: Object.entries(fixtureTools).map(([name, [keys]]) => ({
          name: `mfc_ca_${name}`,
          inputSchema: { type: 'object', properties: Object.fromEntries(keys.map(key => [key, {}])) }
        }))
      });
    }
    assert.equal(method, 'tools/call');
    const name = params.name.replace(/^mfc_ca_/, '');
    assert.ok(name.startsWith('get'));
    if (name !== 'getAccessibleOffices') assert.equal(params.arguments.office_code, '1234-5678');
    if (name !== 'getJournals') return result({ structuredContent: fixtureTools[name][1] });
    const { page, per_page, start_date, end_date } = params.arguments;
    if (recoverInMonths) {
      const annual = start_date === '2026-01-01' && end_date === '2026-12-31';
      if (annual && page === 1 && !limitedOnce) {
        limitedOnce = true;
        return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
      }
      if (annual && page === 2 || start_date === '2026-02-01' && per_page === 20) {
        return result({ isError: true, content: [{ type: 'text', text: 'upstream error' }] });
      }
      if (!annual) {
        const date = start_date === '2026-02-01' && !februaryMissing ? '2026-02-10'
          : start_date === '2026-12-01' ? '2026-12-31' : null;
        const journals = date ? [{ id: date, transaction_date: date, branches: [] }] : [];
        return result({ structuredContent: { journals, metadata: { total_count: journals.length, total_pages: journals.length } } });
      }
    }
    const journal = { id: `journal-${brokenPagination ? 1 : page}`, transaction_date: '2026-02-10', branches: [] };
    const structuredContent = { journals: [journal], metadata: { total_count: 2, total_pages: 2 } };
    return new Response(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { structuredContent } })}\r\n\r\n`,
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
}

test('MoneyForward archives validated pages and uses only listed read tools', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const client = await connectMoneyForward('test-key', simulatedFetch());
  await assert.rejects(() => client.read('postJournals', {}), /見つかりません/);
  const report = await importMoneyForwardHistory(db, client, office.code);
  assert.equal(report.some(item => item.error), false);
  assert.deepEqual(report.find(item => item.kind === '2026 journals'), { kind: '2026 journals', count: 2, snapshots: 2 });
  assert.equal((await importMoneyForwardHistory(db, client, office.code)).every(item => item.snapshots === 0), true);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM journal_entries').get().count, 0);
});

test('MoneyForward records a pagination failure without marking partial journal data as imported', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const client = await connectMoneyForward('test-key', simulatedFetch({ brokenPagination: true }));
  const report = await importMoneyForwardHistory(db, client, office.code, [2026]);
  assert.match(report.find(item => item.kind === '2026 journals').error, /重複/);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM mcp_snapshots WHERE method='mfc_ca_getJournals'").get().count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM mcp_snapshots WHERE method='mfc_ca_getAccounts'").get().count, 1);
});

test('MoneyForward retries a rate limit and recovers annual journals by month without reimporting other data', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const client = await connectMoneyForward('test-key', simulatedFetch({ recoverInMonths: true }));
  const report = await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true });
  assert.deepEqual(report, [{ kind: '2026 journals', count: 2, snapshots: 12 }]);
  const requests = db.prepare('SELECT request_json FROM mcp_snapshots ORDER BY id').all().map(row => JSON.parse(row.request_json));
  assert.equal(requests[0].start_date, '2026-01-01');
  assert.equal(requests[1].per_page, 5);
  assert.equal(requests[1].end_date, '2026-02-28');
  assert.equal(requests.at(-1).end_date, '2026-12-31');
  const replay = await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true });
  assert.deepEqual(replay, [{ kind: '2026 journals', count: 2, snapshots: 0 }]);
});

test('MoneyForward declines to archive the fallback if month totals do not match the known annual count', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const client = await connectMoneyForward('test-key', simulatedFetch({ recoverInMonths: true, februaryMissing: true }));
  const report = await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true });
  assert.match(report[0].error, /年計が一致しません/);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM mcp_snapshots').get().count, 0);
});

test('MoneyForward Accounting API reuses a token and archives the entire selected year via read-only endpoints', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const requests = [];
  const client = moneyForwardAccountingApi('test-key', async (address, options) => {
    const url = new URL(address);
    requests.push(url.pathname);
    assert.equal(options.redirect, 'error');
    if (url.pathname === '/auth/exchange') {
      assert.equal(url.host, 'api.biz.moneyforward.com');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      return Response.json({ access_token: 'test-short-token', token_type: 'Bearer', expires_in: 3600 });
    }
    assert.equal(url.host, 'api-accounting.moneyforward.com');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer test-short-token');
    if (url.pathname === '/api/v3/accessible_offices') return Response.json({ accessible_offices: [office] });
    assert.equal(url.pathname, '/api/v3/journals');
    assert.equal(url.searchParams.get('office_code'), office.code);
    assert.equal(url.searchParams.get('start_date'), '2026-01-01');
    assert.equal(url.searchParams.get('end_date'), '2026-12-31');
    const page = url.searchParams.get('page');
    const journals = [{ id: `api-${page}`, transaction_date: '2026-01-01', branches: [] }];
    return Response.json({ journals, metadata: { total_count: 2, total_pages: 2 } });
  });
  assert.deepEqual(await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true }),
    [{ kind: '2026 journals', count: 2, snapshots: 2 }]);
  assert.deepEqual(requests, ['/auth/exchange', '/api/v3/accessible_offices', '/api/v3/journals', '/api/v3/journals']);
  assert.deepEqual(await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true }),
    [{ kind: '2026 journals', count: 2, snapshots: 0 }]);
  const pages = db.prepare('SELECT method, payload_json FROM mcp_snapshots ORDER BY id').all();
  assert.deepEqual(pages.map(({ method, payload_json }) => [method, JSON.parse(payload_json).journals[0].id]),
    [['api_getJournals', 'api-1'], ['api_getJournals', 'api-2']]);
  assert.equal(requests.filter(path => path === '/auth/exchange').length, 1);
});

test('MoneyForward Accounting API reports HTTP status without archiving unauthorized data', async t => {
  const db = openLedger(':memory:');
  t.after(() => db.close());
  const client = moneyForwardAccountingApi('test-key', async address => {
    switch (new URL(address).pathname) {
      case '/auth/exchange':
        return Response.json({ access_token: 'test-short-token', token_type: 'Bearer', expires_in: 3600 });
      case '/api/v3/accessible_offices':
        return Response.json({ accessible_offices: [office] });
      case '/api/v3/journals':
        return Response.json({ message: 'sensitive server details' }, { status: 403 });
      default: throw new Error('Unexpected request');
    }
  });
  const [result] = await importMoneyForwardHistory(db, client, office.code, [2026], { journalsOnly: true });
  assert.match(result.error, /1ページ目.*HTTP 403/);
  assert.doesNotMatch(result.error, /sensitive/);
  assert.equal(db.prepare('SELECT COUNT(*) count FROM mcp_snapshots').get().count, 0);
});
