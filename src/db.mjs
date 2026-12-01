import {assertLedgerIdentity} from './ledger-identity.mjs';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {ensureMePurchases} from './me-purchases.mjs';
import {ensureInvestmentHistory} from './investment-history.mjs';
import {ensureDashboardAmendments} from './dashboard-amendments.mjs';

export function openLedger(file = path.resolve('work/ledger.sqlite')) {
  if(file!==':memory:'&&fs.existsSync(file))assertLedgerIdentity(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accounts(
      id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('asset','liability','equity','revenue','expense')),
      normal_side TEXT NOT NULL CHECK(normal_side IN ('debit','credit')), active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS source_transactions(
      id INTEGER PRIMARY KEY, source TEXT NOT NULL, source_account TEXT NOT NULL,
      external_id TEXT, occurred_on TEXT NOT NULL, description TEXT NOT NULL,
      amount_yen INTEGER NOT NULL, category TEXT, payload_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL UNIQUE, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'review' CHECK(status IN ('review','posted','ignored'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_external_id ON source_transactions(source, source_account, external_id)
      WHERE external_id IS NOT NULL AND external_id <> '';
    CREATE TABLE IF NOT EXISTS journal_entries(
      id INTEGER PRIMARY KEY, entry_no TEXT NOT NULL UNIQUE, occurred_on TEXT NOT NULL,
      description TEXT NOT NULL, source_transaction_id INTEGER UNIQUE REFERENCES source_transactions(id),
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','posted','void')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS journal_lines(
      id INTEGER PRIMARY KEY, journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id),
      debit_yen INTEGER NOT NULL DEFAULT 0 CHECK(debit_yen >= 0),
      credit_yen INTEGER NOT NULL DEFAULT 0 CHECK(credit_yen >= 0),
      tax_code TEXT NOT NULL DEFAULT 'OUT_OF_SCOPE', invoice_class TEXT NOT NULL DEFAULT 'NONE',
      memo TEXT, UNIQUE(journal_entry_id,line_no),
      CHECK((debit_yen > 0 AND credit_yen = 0) OR (credit_yen > 0 AND debit_yen = 0))
    );
    CREATE TABLE IF NOT EXISTS audit_log(
      id INTEGER PRIMARY KEY, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
      action TEXT NOT NULL, before_json TEXT, after_json TEXT, changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS mcp_snapshots(
      id INTEGER PRIMARY KEY, provider TEXT NOT NULL, scope TEXT NOT NULL,
      method TEXT NOT NULL, request_json TEXT NOT NULL, payload_json TEXT NOT NULL,
      sha256 TEXT NOT NULL, retrieved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(provider, scope, method, request_json, sha256)
    );
    CREATE TABLE IF NOT EXISTS moneytree_fetch_history(
      id INTEGER PRIMARY KEY,snapshot_id INTEGER NOT NULL REFERENCES mcp_snapshots(id),
      snapshot_hwm INTEGER NOT NULL CHECK(snapshot_hwm>=snapshot_id),observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TRIGGER IF NOT EXISTS moneytree_fetch_history_no_update BEFORE UPDATE ON moneytree_fetch_history BEGIN SELECT RAISE(ABORT,'Moneytree取得履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS moneytree_fetch_history_no_delete BEFORE DELETE ON moneytree_fetch_history BEGIN SELECT RAISE(ABORT,'Moneytree取得履歴は削除できません'); END;
    CREATE TABLE IF NOT EXISTS moneyforward_accounts(
      office_code TEXT NOT NULL, external_id TEXT NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id),
      source_group TEXT NOT NULL, source_category TEXT NOT NULL,
      PRIMARY KEY(office_code, external_id), UNIQUE(office_code, account_id)
    );
    CREATE TABLE IF NOT EXISTS moneyforward_journals(
      journal_entry_id INTEGER PRIMARY KEY REFERENCES journal_entries(id),
      office_code TEXT NOT NULL, fiscal_year INTEGER NOT NULL, external_id TEXT NOT NULL,
      original_no INTEGER NOT NULL, journal_type TEXT NOT NULL, entered_by TEXT NOT NULL,
      is_realized INTEGER NOT NULL CHECK(is_realized IN (0,1)),
      source_transaction_key TEXT, source_snapshot_id INTEGER NOT NULL REFERENCES mcp_snapshots(id),
      source_sha256 TEXT NOT NULL, memo TEXT NOT NULL,
      UNIQUE(office_code, external_id)
    );
    CREATE TABLE IF NOT EXISTS moneyforward_journal_lines(
      journal_line_id INTEGER PRIMARY KEY REFERENCES journal_lines(id),
      branch_no INTEGER NOT NULL, source_value_yen INTEGER NOT NULL, source_tax_yen INTEGER NOT NULL,
      sub_account_id TEXT, sub_account_name TEXT, tax_id TEXT, tax_name TEXT, tax_long_name TEXT
    );
    CREATE INDEX IF NOT EXISTS journal_date_id ON journal_entries(occurred_on,id);
    CREATE TABLE IF NOT EXISTS moneyforward_me_files(
      id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, contents BLOB NOT NULL,
      imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS moneyforward_me_matches(
      me_id INTEGER PRIMARY KEY REFERENCES source_transactions(id),
      csv_id INTEGER NOT NULL REFERENCES moneyforward_me_files(id),
      included INTEGER NOT NULL CHECK(included IN (0,1)), transfer INTEGER NOT NULL CHECK(transfer IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('visible','pending','auto','matched','distinct')),
      moneytree_id INTEGER UNIQUE REFERENCES source_transactions(id),
      CHECK((state IN ('auto','matched')) = (moneytree_id IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS source_date ON source_transactions(occurred_on,id);
    CREATE TABLE IF NOT EXISTS closing_import_files(
      id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, contents BLOB NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS business_allocations(
      id INTEGER PRIMARY KEY, year INTEGER NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id),
      sub_scope TEXT NOT NULL, business_bps INTEGER NOT NULL CHECK(business_bps BETWEEN 0 AND 10000),
      rounding TEXT NOT NULL, basis TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      source_file_id INTEGER REFERENCES closing_import_files(id),
      UNIQUE(year,account_id,sub_scope)
    );
    CREATE TABLE IF NOT EXISTS fixed_asset_years(
      id INTEGER PRIMARY KEY, year INTEGER NOT NULL, asset_key TEXT NOT NULL, name TEXT NOT NULL,
      account_id INTEGER NOT NULL REFERENCES accounts(id), acquired_on TEXT NOT NULL, service_on TEXT NOT NULL,
      cost_yen INTEGER NOT NULL, opening_yen INTEGER NOT NULL, method TEXT NOT NULL,
      life INTEGER NOT NULL, rate_ppm INTEGER, months INTEGER NOT NULL, residual_yen INTEGER NOT NULL,
      depreciation_yen INTEGER, business_bps INTEGER NOT NULL, rounding TEXT NOT NULL, basis TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, source_file_id INTEGER REFERENCES closing_import_files(id),
      UNIQUE(year,asset_key)
    );
    CREATE TABLE IF NOT EXISTS local_sub_accounts(
      key TEXT PRIMARY KEY,account_id INTEGER NOT NULL REFERENCES accounts(id),name TEXT NOT NULL,
      UNIQUE(account_id,name)
    );
    CREATE TABLE IF NOT EXISTS journal_line_revisions(
      id INTEGER PRIMARY KEY,journal_line_id INTEGER NOT NULL REFERENCES journal_lines(id),
      version INTEGER NOT NULL,correction_key TEXT NOT NULL UNIQUE,source_sha256 TEXT NOT NULL,
      before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT NOT NULL CHECK(json_valid(after_json)),
      reason TEXT NOT NULL,evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(journal_line_id,version)
    );
    CREATE TRIGGER IF NOT EXISTS line_revision_no_update BEFORE UPDATE ON journal_line_revisions
      BEGIN SELECT RAISE(ABORT,'修正履歴は変更できません。新しい修正を追加してください'); END;
    CREATE TRIGGER IF NOT EXISTS line_revision_no_delete BEFORE DELETE ON journal_line_revisions
      BEGIN SELECT RAISE(ABORT,'修正履歴は削除できません'); END;
    CREATE TABLE IF NOT EXISTS journal_correction_links(
      journal_entry_id INTEGER PRIMARY KEY REFERENCES journal_entries(id),correction_key TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,evidence_json TEXT NOT NULL,entry_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS reconciliation_cases(
      key TEXT PRIMARY KEY,year INTEGER NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,
      data_json TEXT NOT NULL CHECK(json_valid(data_json)),updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS journal_line_details(
      journal_line_id INTEGER PRIMARY KEY REFERENCES journal_lines(id) ON DELETE CASCADE,
      sub_account_key TEXT,sub_account_name TEXT
    );
    CREATE TABLE IF NOT EXISTS local_journals(
      journal_entry_id INTEGER PRIMARY KEY REFERENCES journal_entries(id),
      version INTEGER NOT NULL,request_key TEXT NOT NULL UNIQUE,request_sha256 TEXT NOT NULL,
      rule_id INTEGER,rule_version INTEGER
    );
    CREATE TABLE IF NOT EXISTS local_journal_history(
      id INTEGER PRIMARY KEY,journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
      version INTEGER NOT NULL,operation TEXT NOT NULL,before_json TEXT,after_json TEXT NOT NULL,
      reason TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(journal_entry_id,version)
    );
    CREATE TRIGGER IF NOT EXISTS local_history_no_update BEFORE UPDATE ON local_journal_history
      BEGIN SELECT RAISE(ABORT,'仕訳の変更履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS local_history_no_delete BEFORE DELETE ON local_journal_history
      BEGIN SELECT RAISE(ABORT,'仕訳の変更履歴は削除できません'); END;
    CREATE TABLE IF NOT EXISTS journal_rules(
      id INTEGER PRIMARY KEY,rule_key TEXT NOT NULL UNIQUE,version INTEGER NOT NULL,
      config_json TEXT NOT NULL CHECK(json_valid(config_json)),
      origin TEXT NOT NULL,source_snapshot_id INTEGER REFERENCES mcp_snapshots(id),
      source_sha256 TEXT,conversion_error TEXT,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS journal_rule_history(
      id INTEGER PRIMARY KEY,rule_id INTEGER NOT NULL REFERENCES journal_rules(id),version INTEGER NOT NULL,
      before_json TEXT,after_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rule_id,version)
    );
    CREATE TRIGGER IF NOT EXISTS rule_history_no_update BEFORE UPDATE ON journal_rule_history
      BEGIN SELECT RAISE(ABORT,'ルールの変更履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS rule_history_no_delete BEFORE DELETE ON journal_rule_history
      BEGIN SELECT RAISE(ABORT,'ルールの変更履歴は削除できません'); END;
    CREATE TABLE IF NOT EXISTS transaction_account_bindings(
      source_key TEXT PRIMARY KEY,account_id INTEGER NOT NULL REFERENCES accounts(id),
      sub_account_key TEXT,connection_key TEXT,version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS historical_rule_connections(
      key TEXT PRIMARY KEY,name TEXT NOT NULL,account_id INTEGER REFERENCES accounts(id),sub_account_key TEXT,
      evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json))
    );
    CREATE TABLE IF NOT EXISTS journal_rule_reviews(
      rule_id INTEGER PRIMARY KEY REFERENCES journal_rules(id),reviewed_version INTEGER NOT NULL,
      status TEXT NOT NULL,reason TEXT NOT NULL,evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
      reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS source_account_reviews(
      source_key TEXT PRIMARY KEY,status TEXT NOT NULL,block_auto INTEGER NOT NULL,
      reason TEXT NOT NULL,evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
      reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE VIEW IF NOT EXISTS effective_journal_lines AS
      SELECT l.id,l.journal_entry_id,l.line_no,CAST(s.key AS INTEGER)+1 segment_no,
        CASE WHEN json_array_length(COALESCE(r.after_json,'[]'))>1 THEN l.line_no||'.'||(CAST(s.key AS INTEGER)+1) ELSE CAST(l.line_no AS TEXT) END line_label,
        l.account_id,CAST(json_extract(s.value,'$.debit_yen') AS INTEGER) debit_yen,
        CAST(json_extract(s.value,'$.credit_yen') AS INTEGER) credit_yen,
        l.tax_code,l.invoice_class,l.memo,json_extract(s.value,'$.sub_account_key') sub_account_key,
        json_extract(s.value,'$.sub_account_name') sub_account_name,r.id revision_id,COALESCE(r.version,0) revision_version
      FROM journal_lines l LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
      LEFT JOIN journal_line_revisions r ON r.journal_line_id=l.id AND r.version=(SELECT MAX(v.version) FROM journal_line_revisions v WHERE v.journal_line_id=l.id)
      JOIN json_each(COALESCE(r.after_json,json_array(json_object('debit_yen',l.debit_yen,'credit_yen',l.credit_yen,
        'sub_account_key',CASE WHEN d.sub_account_id IS NULL THEN NULL ELSE 'id:'||d.sub_account_id END,'sub_account_name',d.sub_account_name)))) s;
  `);
  if(!db.prepare('PRAGMA table_info(local_journals)').all().some(column=>column.name==='metadata_json'))
    db.exec("ALTER TABLE local_journals ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{\"tags\":[]}' CHECK(json_valid(metadata_json))");
  // Existing MF rows remain intact; local line details participate in the same book view.
  const view=db.prepare("SELECT sql FROM sqlite_master WHERE name='effective_journal_lines'").get();
  if(!view.sql.includes('journal_line_details'))db.exec(`
    DROP VIEW effective_journal_lines;
    CREATE VIEW effective_journal_lines AS
      SELECT l.id,l.journal_entry_id,l.line_no,CAST(s.key AS INTEGER)+1 segment_no,
        CASE WHEN json_array_length(COALESCE(r.after_json,'[]'))>1 THEN l.line_no||'.'||(CAST(s.key AS INTEGER)+1) ELSE CAST(l.line_no AS TEXT) END line_label,
        l.account_id,CAST(json_extract(s.value,'$.debit_yen') AS INTEGER) debit_yen,
        CAST(json_extract(s.value,'$.credit_yen') AS INTEGER) credit_yen,
        l.tax_code,l.invoice_class,l.memo,json_extract(s.value,'$.sub_account_key') sub_account_key,
        json_extract(s.value,'$.sub_account_name') sub_account_name,r.id revision_id,COALESCE(r.version,0) revision_version
      FROM journal_lines l LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
      LEFT JOIN journal_line_details ld ON ld.journal_line_id=l.id
      LEFT JOIN journal_line_revisions r ON r.journal_line_id=l.id AND r.version=(SELECT MAX(v.version) FROM journal_line_revisions v WHERE v.journal_line_id=l.id)
      JOIN json_each(COALESCE(r.after_json,json_array(json_object('debit_yen',l.debit_yen,'credit_yen',l.credit_yen,
        'sub_account_key',COALESCE('id:'||d.sub_account_id,ld.sub_account_key),'sub_account_name',COALESCE(d.sub_account_name,ld.sub_account_name))))) s;
  `);
  if (!db.prepare('PRAGMA table_info(source_transactions)').all().some(column => column.name === 'source_account_label')) {
    db.exec('ALTER TABLE source_transactions ADD COLUMN source_account_label TEXT');
  }
  seedAccounts(db);
  ensureMePurchases(db);
  ensureInvestmentHistory(db);
  ensureDashboardAmendments(db);
  return db;
}

function seedAccounts(db) {
  const rows = [
    ['1000','現金','asset','debit'],['1010','普通預金','asset','debit'],['1100','売掛金','asset','debit'],
    ['2000','未払金','liability','credit'],['3000','元入金','equity','credit'],['3100','事業主借','equity','credit'],
    ['3110','事業主貸','equity','debit'],['4000','売上高','revenue','credit'],['5000','仕入高','expense','debit'],
    ['6100','旅費交通費','expense','debit'],['6200','通信費','expense','debit'],['6300','消耗品費','expense','debit'],
    ['6900','雑費','expense','debit']
  ];
  const q = db.prepare('INSERT OR IGNORE INTO accounts(code,name,kind,normal_side) VALUES(?,?,?,?)');
  for (const r of rows) q.run(...r);
}

export function fingerprint(row) {
  return crypto.createHash('sha256').update([
    row.source || 'manual', row.source_account || '', row.occurred_on,
    String(row.amount_yen), String(row.description || '').trim().replace(/\s+/g,' ').toLowerCase()
  ].join('\u001f')).digest('hex');
}

export function importRows(db, rows, { withinTransaction = false } = {}) {
  const insert = db.prepare(`INSERT OR IGNORE INTO source_transactions
    (source,source_account,external_id,occurred_on,description,amount_yen,category,payload_json,fingerprint,source_account_label)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  let inserted=0, duplicates=0, invalid=0;
  if (!withinTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    for (const raw of rows) {
      const row = normalize(raw);
      if (!row) { invalid++; continue; }
      const identity = ['moneytree-mcp', 'moneyforward-me', 'moneyforward-direct'].includes(row.source) && row.external_id
        ? crypto.createHash('sha256').update(JSON.stringify([row.source, row.source_account, row.external_id])).digest('hex')
        : fingerprint(row);
      const result = insert.run(row.source,row.source_account,row.external_id,row.occurred_on,row.description,
        row.amount_yen,row.category,JSON.stringify(raw),identity,row.source_account_label);
      result.changes ? inserted++ : duplicates++;
    }
    if (!withinTransaction) db.exec('COMMIT');
  } catch (e) {
    if (!withinTransaction) db.exec('ROLLBACK');
    throw e;
  }
  return { inserted, duplicates, invalid };
}

function normalize(r) {
  if (!r || typeof r !== 'object') return null;
  const occurred_on = String(r.occurred_on ?? r.date ?? r['日付'] ?? '').replaceAll('/','-');
  const amountText = String(r.amount_yen ?? r.amount ?? r['金額'] ?? '').replaceAll(',','').trim();
  const amount = /^[-+]?\d+$/.test(amountText) ? Number(amountText) : NaN;
  const description = String(r.description ?? r.name ?? r['摘要'] ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurred_on) || !Number.isSafeInteger(amount) || !description) return null;
  return { source:String(r.source ?? 'csv'), source_account:String(r.source_account ?? r.account ?? r['口座'] ?? 'unknown'),
    external_id:r.external_id == null ? null : String(r.external_id), occurred_on, description,
    amount_yen:amount, category:r.category == null ? null : String(r.category),
    source_account_label: r.source_account_label == null ? null : String(r.source_account_label) };
}

export function postEntry(db, entry, { withinTransaction = false, entryNo, status = 'posted', auditAction = 'create' } = {}) {
  if (!entry.lines?.length || entry.lines.length < 2) throw new Error('仕訳には2行以上必要です');
  const debit = entry.lines.reduce((s,l)=>s+Number(l.debit_yen||0),0);
  const credit = entry.lines.reduce((s,l)=>s+Number(l.credit_yen||0),0);
  if (debit !== credit || debit <= 0) throw new Error('借方と貸方の合計が一致していません');
  if (!withinTransaction) db.exec('BEGIN IMMEDIATE');
  try {
    const n = entryNo ?? db.prepare("SELECT printf('J%04d-%06d', ?, COALESCE(MAX(id),0)+1) n FROM journal_entries").get(Number(entry.occurred_on.slice(0,4))).n;
    const result = db.prepare(`INSERT INTO journal_entries(entry_no,occurred_on,description,source_transaction_id,status)
      VALUES(?,?,?,?,?)`).run(n,entry.occurred_on,entry.description,entry.source_transaction_id ?? null,status);
    const line = db.prepare(`INSERT INTO journal_lines(journal_entry_id,line_no,account_id,debit_yen,credit_yen,tax_code,invoice_class,memo)
      VALUES(?,?,?,?,?,?,?,?)`);
    entry.lines.forEach((l,i)=>line.run(result.lastInsertRowid,i+1,l.account_id,l.debit_yen||0,l.credit_yen||0,l.tax_code||'OUT_OF_SCOPE',l.invoice_class||'NONE',l.memo||null));
    if (entry.source_transaction_id && status === 'posted') {
      db.prepare("UPDATE source_transactions SET status='posted' WHERE id=?").run(entry.source_transaction_id);
    }
    db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,after_json) VALUES('journal_entry',?,?,?)")
      .run(result.lastInsertRowid,auditAction,JSON.stringify(entry));
    if (!withinTransaction) db.exec('COMMIT');
    return { id:Number(result.lastInsertRowid), entry_no:n };
  } catch(e) {
    if (!withinTransaction) db.exec('ROLLBACK');
    throw e;
  }
}
