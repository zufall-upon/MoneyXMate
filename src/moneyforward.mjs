import { isCalendarDate, storeMcpSnapshots } from './mcp-history.mjs';
import { setTimeout as delay } from 'node:timers/promises';

export const MONEYFORWARD_MCP_URL = 'https://beta.mcp.developers.biz.moneyforward.com/mcp/ca/v3';
const version = '2025-03-26';
const readTools = {
  offices: ['mfc_ca_getAccessibleOffices'],
  accounts: ['mfc_ca_getAccounts'],
  sub_accounts: ['mfc_ca_getSubAccounts'],
  taxes: ['mfc_ca_getTaxes', 'mfc_ca_getTaxCategories', 'mfc_ca_getTaxCodes', 'mfc_ca_getTaxItems'],
  term_settings: ['mfc_ca_getTermSettings'],
  connected_accounts: ['mfc_ca_getConnectedAccounts'],
  journal_rules: ['mfc_ca_getJournalRules'],
  journals: ['mfc_ca_getJournals'],
  transactions: ['mfc_ca_getTransactions']
};

class MoneyForwardReadError extends Error {
  constructor(message, { status, retryAfter, cause, smallerRequest = false, expectedCount } = {}) {
    super(message, { cause });
    this.status = status;
    this.retryAfter = retryAfter;
    this.smallerRequest = smallerRequest;
    this.expectedCount = expectedCount;
  }
}

export function moneyForwardHttpError(label, response) {
  const retryHeader = response.headers.get('retry-after');
  const retryAfter = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) * 1000 : undefined;
  return new MoneyForwardReadError(`${label}: HTTP ${response.status}`, {
    status: response.status,
    retryAfter,
    smallerRequest: [413, 500, 502, 503, 504].includes(response.status)
  });
}

export async function retryMoneyForwardRead(label, read) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
      const retryable = timeout || [429, 500, 502, 503, 504].includes(error.status);
      const retryAfter = error.retryAfter ?? 750 * (attempt + 1);
      if (retryable && retryAfter <= 15_000 && attempt < 2) {
        await delay(retryAfter);
        continue;
      }
      if (timeout) throw new MoneyForwardReadError(`${label}が応答期限を超えました`, {
        cause: error, smallerRequest: true
      });
      throw error;
    }
  }
}

function usefulToolError(result, kind) {
  const metadata = result.structuredContent;
  const statusValue = metadata?.status ?? metadata?.status_code;
  const text = (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join(' ');
  const fromText = text.match(/\b(?:HTTP(?: status)?|status(?:_code| code)?)[\s"':=]+([45]\d\d)\b/i)?.[1];
  const candidate = Number(statusValue ?? fromText);
  const status = candidate >= 400 && candidate <= 599 ? candidate : undefined;
  return new MoneyForwardReadError(
    `MoneyForward MCPの取得に失敗しました: ${kind}${status ? ` (HTTP ${status})` : ' (MCPツールエラー)'}`,
    { status, smallerRequest: !status || [413, 500, 502, 503, 504].includes(status) }
  );
}

export async function connectMoneyForward(apiKey, fetchImpl = globalThis.fetch) {
  if (!apiKey?.trim()) throw new Error('MoneyForwardのAPIキーを設定してください');
  let sessionId;
  let nextId = 0;
  let protocolVersion = version;

  async function rpc(method, params) {
    const isNotification = method === 'notifications/initialized';
    const id = isNotification ? undefined : ++nextId;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'Mf-API-Key': apiKey.trim()
    };
    if (method !== 'initialize') headers['MCP-Protocol-Version'] = protocolVersion;
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const response = await fetchImpl(MONEYFORWARD_MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw moneyForwardHttpError(`MoneyForward MCP ${method}`, response);
    }
    sessionId = response.headers.get('mcp-session-id') ?? sessionId;
    if (isNotification) {
      await response.body?.cancel();
      return;
    }
    const result = response.headers.get('content-type')?.includes('text/event-stream')
      ? await receiveEvent(response.body, id)
      : await response.json();
    if (result?.id !== id || result.error || !result.result) {
      throw new Error(`MoneyForward MCP ${method}: 応答エラー`);
    }
    return result.result;
  }

  const init = await rpc('initialize', {
    protocolVersion, capabilities: {}, clientInfo: { name: 'MoneyXMate', version: '0.2.0' }
  });
  if (!['2025-03-26', '2025-06-18', '2025-11-25'].includes(init.protocolVersion)) {
    throw new Error('MoneyForward MCPのプロトコルバージョンに未対応です');
  }
  protocolVersion = init.protocolVersion;
  await rpc('notifications/initialized');

  const discovered = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const listing = await rpc('tools/list', cursor ? { cursor } : {});
    if (!Array.isArray(listing.tools)) throw new Error('MoneyForward MCPの機能一覧が不正です');
    for (const tool of listing.tools) discovered.set(tool.name, tool);
    cursor = listing.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('MoneyForward MCPの機能一覧が重複しています');
    if (cursor) cursors.add(cursor);
  } while (cursor);

  return {
    supports(kind) { return readTools[kind]?.some(name => discovered.has(name)) ?? false; },
    async read(kind, args) {
      const name = readTools[kind]?.find(candidate => discovered.has(candidate));
      if (!name) throw new Error(`MoneyForward MCPで取得機能が見つかりません: ${kind}`);
      const schema = discovered.get(name).inputSchema;
      if (Object.keys(args).some(key => !Object.hasOwn(schema?.properties ?? {}, key)) ||
          schema?.required?.some(key => !Object.hasOwn(args, key))) {
        throw new Error(`MoneyForward MCPの取得条件が想定と異なります: ${kind}`);
      }
      return retryMoneyForwardRead(`MoneyForward MCP (${kind})`, async () => {
        const result = await rpc('tools/call', { name, arguments: args });
        if (result.isError) throw usefulToolError(result, kind);
        return { method: name, request: args, payload: result, data: resultObject(result) };
      });
    }
  };
}

async function receiveEvent(body, id) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('MoneyForward MCPの応答が途中で終了しました');
      buffer += value;
      if (buffer.length > 32_000_000) throw new Error('MoneyForward MCPの応答が大きすぎます');
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const message = JSON.parse(data);
        if (message.id === id) return message;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function resultObject(result) {
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const contents = result.content?.filter(item => item.type === 'text') ?? [];
  if (contents.length !== 1) throw new Error('MoneyForward MCPの取得データ形式に未対応です');
  try {
    return JSON.parse(contents[0].text);
  } catch {
    throw new Error('MoneyForward MCPの取得データをJSONとして読めません');
  }
}

export async function moneyForwardOffices(client) {
  const snapshot = await client.read('offices', {});
  const offices = snapshot.data?.accessible_offices;
  if (!Array.isArray(offices)) throw new Error('MoneyForwardの事業者一覧の形式に未対応です');
  return offices;
}

async function readPages(client, kind, args, perPage = 50) {
  const snapshots = [];
  const seenIds = new Set();
  let expectedCount;
  let expectedPages;
  for (let page = 1; ; page++) {
    let snapshot;
    try {
      snapshot = await client.read(kind, { ...args, page, per_page: perPage });
    } catch (error) {
      throw new MoneyForwardReadError(`${page}ページ目 (1ページ${perPage}件): ${error.message}`, {
        status: error.status, cause: error, smallerRequest: error.smallerRequest, expectedCount
      });
    }
    const items = snapshot.data?.[kind];
    const { total_count, total_pages } = snapshot.data?.metadata ?? {};
    if (!Array.isArray(items) || !Number.isSafeInteger(total_count) || total_count < 0 ||
        !Number.isSafeInteger(total_pages) || total_pages < 0 || total_pages > 2000 ||
        (page > 1 && (expectedCount !== total_count || expectedPages !== total_pages))) {
      throw new Error(`MoneyForwardのページ件数を確認できません: ${kind}`);
    }
    expectedCount = total_count;
    expectedPages = total_pages;
    for (const item of items) {
      if (typeof item?.id !== 'string' || !item.id || seenIds.has(item.id)) {
        throw new Error(`MoneyForwardの取得結果に不正または重複したIDがあります: ${kind}`);
      }
      if (kind === 'journals' &&
          (!isCalendarDate(item.transaction_date) || item.transaction_date < args.start_date ||
           item.transaction_date > args.end_date || !Array.isArray(item.branches))) {
        throw new Error('MoneyForwardの対象期間または仕訳明細を確認できません');
      }
      seenIds.add(item.id);
    }
    snapshots.push(snapshot);
    if (page >= total_pages) break;
  }
  if (seenIds.size !== expectedCount) throw new Error(`MoneyForwardの取得件数が一致しません: ${kind}`);
  return { snapshots, count: expectedCount, ids: seenIds };
}

function* monthsInRange(start, end) {
  for (let first = start; first <= end;) {
    const [year, month] = first.split('-').map(Number);
    const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    yield { start_date: first, end_date: last < end ? last : end };
    first = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  }
}

async function readYearJournals(client, args) {
  let annualCount;
  try {
    return await readPages(client, 'journals', args);
  } catch (error) {
    if (!error.smallerRequest) throw error;
    annualCount = error.expectedCount;
  }

  const snapshots = [];
  const ids = new Set();
  for (const month of monthsInRange(args.start_date, args.end_date)) {
    try {
      const monthlyArgs = { ...args, ...month };
      let result;
      try {
        result = await readPages(client, 'journals', monthlyArgs, 20);
      } catch (error) {
        if (!error.smallerRequest) throw error;
        result = await readPages(client, 'journals', monthlyArgs, 5);
      }
      for (const id of result.ids) {
        if (ids.has(id)) throw new Error('複数の月に同じ仕訳IDが返りました');
        ids.add(id);
      }
      snapshots.push(...result.snapshots);
    } catch (error) {
      throw new Error(`${month.start_date}〜${month.end_date}: ${error.message}`, { cause: error });
    }
  }
  if (annualCount !== undefined && ids.size !== annualCount) {
    throw new Error(`仕訳の年計が一致しません (年次 ${annualCount}件、月別合計 ${ids.size}件)`);
  }
  return { snapshots, count: ids.size };
}

export async function importMoneyForwardHistory(db, client, officeCode, years = [], { journalsOnly = false,mastersOnly=false } = {}) {
  const office = (await moneyForwardOffices(client)).find(item => item.code === officeCode);
  if (!office || office.type !== 'INDIVIDUAL') throw new Error('指定の個人事業者を確認できません');
  const periods = office.accounting_periods?.filter(period => !years.length || years.includes(period.fiscal_year));
  if (!periods?.length || years.some(year => !periods.some(period => period.fiscal_year === year))) {
    throw new Error('MoneyForwardに指定の会計期間がありません');
  }
  const report = [];
  const base = { office_code: officeCode };
  function save(kind, scope, snapshots, count) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const stored = storeMcpSnapshots(db, 'moneyforward', scope, snapshots);
      db.exec('COMMIT');
      report.push({ kind, count, snapshots: stored });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function failure(kind, error) {
    report.push({ kind, error: error.message });
  }
  if (!journalsOnly) save('office', officeCode, [{ method: 'selected_office', request: base, payload: office }], 1);
  const masters = ['accounts', 'sub_accounts', 'taxes', 'term_settings', 'connected_accounts', 'journal_rules'];
  for (const kind of journalsOnly ? [] : masters) {
    try {
      if (kind === 'journal_rules') {
        const { snapshots, count } = await readPages(client, kind, base);
        save(kind, officeCode, snapshots, count);
      } else {
        const snapshot = await client.read(kind, base);
        const collection = snapshot.data[kind];
        if (!Array.isArray(collection)) throw new Error('取得データの一覧形式に未対応です');
        save(kind, officeCode, [snapshot], collection.length);
      }
    } catch (error) { failure(kind, error); }
  }
  if(mastersOnly)return report;
  for (const period of periods) {
    const { start_date, end_date, fiscal_year } = period;
    if (!isCalendarDate(start_date) || !isCalendarDate(end_date) || start_date > end_date ||
        !Number.isSafeInteger(fiscal_year)) throw new Error('MoneyForwardの会計期間が不正です');
    const scope = `${officeCode}/${fiscal_year}`;
    const args = { ...base, start_date, end_date };
    for (const kind of journalsOnly ? ['journals'] : ['journals', 'transactions']) {
      if (kind === 'transactions' && !client.supports(kind)) {
        failure(`${fiscal_year} ${kind}`, new Error('取得機能が見つかりません'));
        continue;
      }
      try {
        const { snapshots, count } = kind === 'journals'
          ? await readYearJournals(client, args)
          : await readPages(client, kind, args);
        save(`${fiscal_year} ${kind}`, scope, snapshots, count);
      } catch (error) { failure(`${fiscal_year} ${kind}`, error); }
    }
  }
  return report;
}
