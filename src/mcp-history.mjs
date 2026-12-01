import {japanTransactionDate} from './transaction-date.mjs';
import {runImportChecks} from './import-checks.mjs';
import { createHash } from 'node:crypto';
import { importRows } from './db.mjs';
import { reconcileMoneyForwardMe,applyAutomaticPurchases } from './me-reconciliation.mjs';
import {syncRemoteProjection} from './remote-projection.mjs';
import {projectMoneytreeDescriptions} from './moneytree-descriptions.mjs';
import {recordInvestmentObservation,validInvestmentAccounts} from './investment-history.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

export function storeMcpSnapshots(db, provider, scope, snapshots) {
  const insert = db.prepare(`
    INSERT INTO mcp_snapshots(provider, scope, method, request_json, payload_json, sha256)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, scope, method, request_json, sha256) DO NOTHING
  `);
  let stored = 0;
  for (const { method, request, payload } of snapshots) {
    const raw = JSON.stringify(payload);
    stored += Number(insert.run(provider, scope, method, JSON.stringify(request), raw, sha256(raw)).changes);
    if(provider==='moneytree'&&scope==='accounts'&&method==='show_accounts'){
      const snapshot=db.prepare('SELECT id FROM mcp_snapshots WHERE provider=? AND scope=? AND method=? AND request_json=? AND sha256=?').get(provider,scope,method,JSON.stringify(request),sha256(raw));
      recordInvestmentObservation(db,snapshot.id,payload);
    }
  }
  return stored;
}

export function importMoneytreeAccounts(db,payload){
  const data=payload?.structuredContent?.data??payload?.data??payload;
  if(!validInvestmentAccounts(data))throw Error('Moneytree口座残高の形式・件数・通貨・金額を確認してください');
  db.exec('BEGIN IMMEDIATE');
  try{const snapshots=storeMcpSnapshots(db,'moneytree','accounts',[{method:'show_accounts',request:{locale:data.locale||'ja'},payload:data}]);reconcileMoneyForwardMe(db);applyAutomaticPurchases(db,{trigger:'account_metadata',sync:false});const projection=syncRemoteProjection(db);db.exec('COMMIT');return {provider:'moneytree-mcp',account_count:[...(data.accountGroups.banks||[]),...data.accountGroups.investments].flatMap(g=>g.accounts).length,snapshots,balance_observations:1,projection,verification:runImportChecks(db,{provider:'moneytree-accounts'})};}catch(error){db.exec('ROLLBACK');throw error;}
}

export function validateMoneytreePages(pages) {
  if (!Array.isArray(pages) || !pages.length) throw new Error('Moneytreeの取得結果がありません');
  const snapshots = [];
  const rows = [];
  for (const page of pages) {
    const { startDate, endDate, totalCount, transactions } = page ?? {};
    if (!isCalendarDate(startDate) || !isCalendarDate(endDate) || startDate > endDate) {
      throw new Error('Moneytreeの取得期間が不正です');
    }
    if (!Array.isArray(transactions) || transactions.length !== totalCount) {
      throw new Error('Moneytreeの返却件数が一致しません。期間を分けて取得してください');
    }
    const seen = new Set();
    for (const record of transactions) {
      const date = japanTransactionDate(record?.date);
      if (!isCalendarDate(date) || date < startDate || date > endDate ||
          !Number.isSafeInteger(record.account_id) || !Number.isSafeInteger(record.id) ||
          !Number.isSafeInteger(record.amount) || record.currency !== 'JPY') {
        throw new Error('Moneytreeに未対応の通貨・日付・ID・金額があります');
      }
      const key = `${record.account_id}:${record.id}`;
      if (seen.has(key)) throw new Error('Moneytreeの取得結果内で取引IDが重複しています');
      seen.add(key);
      rows.push({
        source: 'moneytree-mcp',
        source_account: String(record.account_id),
        source_account_label: record.account_name,
        external_id: String(record.id),
        occurred_on: date,
        amount_yen: record.amount,
        description: record.description?.trim() || '摘要なし',
        category: record.category_name,
        raw: record
      });
    }
    snapshots.push({
      method: 'show_transactions',
      request: { start_date: startDate, end_date: endDate },
      payload: page
    });
  }
  return {rows,snapshots};
}

export function importMoneytreePages(db,pages){
  const {rows,snapshots}=validateMoneytreePages(pages);
  db.exec('BEGIN IMMEDIATE');
  try {
    const priorRows=db.prepare("SELECT * FROM source_transactions WHERE source='moneytree-mcp'").all(),priorDescriptions=new Map(projectMoneytreeDescriptions(db,priorRows).map(r=>[r.id,r.description]));
    const result = importRows(db, rows, { withinTransaction: true });
    if (result.invalid) throw new Error('Moneytree明細の検証に失敗しました');
    if (result.inserted && db.prepare('SELECT 1 FROM moneyforward_me_matches LIMIT 1').get()) reconcileMoneyForwardMe(db);
    const automatic=applyAutomaticPurchases(db,{trigger:'moneytree_import',sync:false});
    const stored = storeMcpSnapshots(db, 'moneytree', 'transactions', snapshots);
    const hwm=db.prepare('SELECT MAX(id) id FROM mcp_snapshots').get().id;
    for(const s of snapshots){const snapshot=db.prepare("SELECT id FROM mcp_snapshots WHERE provider='moneytree' AND scope='transactions' AND method=? AND request_json=? AND sha256=?").get(s.method,JSON.stringify(s.request),sha256(JSON.stringify(s.payload)));db.prepare('INSERT INTO moneytree_fetch_history(snapshot_id,snapshot_hwm) VALUES(?,?)').run(snapshot.id,hwm);}
    const descriptionUpdates=projectMoneytreeDescriptions(db,priorRows).filter(r=>r.description!==priorDescriptions.get(r.id)).length;
    syncRemoteProjection(db);
    db.exec('COMMIT');
    return { received: rows.length, ...result, snapshots: stored,automatic_purchases:automatic.created,description_updates:descriptionUpdates,verification:runImportChecks(db,{provider:'moneytree-mcp',dates:rows.map(r=>r.occurred_on)}) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
