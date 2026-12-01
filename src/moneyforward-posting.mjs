import { createHash } from 'node:crypto';
import { postEntry } from './db.mjs';
import { isCalendarDate } from './mcp-history.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const accountKinds = { ASSET: 'asset', LIABILITY: 'liability', CAPITAL: 'equity', REVENUE: 'revenue', EXPENSE: 'expense' };

function archivePayload(row) {
  if (digest(row.payload_json) !== row.sha256) throw new Error('MoneyForward退避データのチェックサムが一致しません');
  const payload = JSON.parse(row.payload_json);
  if (row.method.startsWith('api_') || row.method === 'selected_office') return payload;
  const data = payload.structuredContent ?? JSON.parse(payload.content.find(item => item.type === 'text').text);
  return data;
}

function listById(items) {
  if (!Array.isArray(items)) throw new Error('MoneyForwardのマスター一覧がありません');
  const map = new Map(items.map(item => [item.id, item]));
  if (map.size !== items.length || map.has(undefined)) throw new Error('MoneyForwardのマスターIDを照合できません');
  return map;
}

function dayAfter(date) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function yearJournals(rows, period) {
  const year = period.fiscal_year;
  if (!rows.length) throw new Error(`${year}年度の退避済み仕訳ページがありません`);
  const windows = new Map();
  for (const row of rows) {
    const request = JSON.parse(row.request_json);
    const { start_date: start, end_date: end, page } = request;
    if (!isCalendarDate(start) || !isCalendarDate(end) || start > end ||
        !Number.isSafeInteger(page) || page < 1) throw new Error(`${year}年度の取得条件が不正です`);
    const key = JSON.stringify([row.method, start, end, request.per_page]);
    if (!windows.has(key)) windows.set(key, { start, end, pages: new Map() });
    const window = windows.get(key);
    if (window.pages.has(page)) throw new Error(`${year}年度に複数の取得版があります。転記対象を確定してください`);
    window.pages.set(page, row);
  }
  const sorted = [...windows.values()].sort((a, b) => a.start.localeCompare(b.start));
  const records = [];
  let expectedStart = period.start_date;
  for (const { start, end, pages } of sorted) {
    if (start !== expectedStart || end > period.end_date) throw new Error(`${year}年度の取得期間に抜け・重複があります`);
    let count = 0;
    let expectedCount;
    for (let page = 1; page <= pages.size; page++) {
      const row = pages.get(page);
      if (!row) throw new Error(`${year}年度の退避データにページ抜けがあります`);
      const { journals, metadata } = archivePayload(row);
      if (!Array.isArray(journals) || !Number.isSafeInteger(metadata?.total_count) || metadata.total_count < 0 ||
          !Number.isSafeInteger(metadata.total_pages) || metadata.total_pages < 0 ||
          Math.max(1, metadata.total_pages) !== pages.size ||
          (expectedCount !== undefined && expectedCount !== metadata.total_count)) {
        throw new Error(`${year}年度の仕訳ページ数・件数を確認できません`);
      }
      expectedCount = metadata.total_count;
      count += journals.length;
      for (const journal of journals) {
        if (typeof journal.id !== 'string' || !journal.id || journal.term_period !== year ||
            !isCalendarDate(journal.transaction_date) || journal.transaction_date < start || journal.transaction_date > end ||
            !Number.isSafeInteger(journal.number) || journal.number < 0) {
          throw new Error(`${year}年度にID・日付・取引番号を照合できない仕訳があります`);
        }
        records.push({ journal, snapshotId: row.id });
      }
    }
    if (count !== expectedCount) throw new Error(`${year}年度の仕訳件数が一致しません`);
    expectedStart = dayAfter(end);
  }
  if (expectedStart !== dayAfter(period.end_date)) throw new Error(`${year}年度の末尾に取得期間の抜けがあります`);
  return records;
}

function classifyAccount(account) {
  const owners = (account.name === '事業主貸' && account.category === 'OWNERS_DRAWINGS') ||
    (account.name === '事業主借' && account.category === 'OWNERS_CAPITAL');
  const kind = owners ? 'equity' : accountKinds[account.account_group];
  if (!kind || !account.name) throw new Error('分類できないMoneyForward勘定科目があります');
  const normalSide = account.name === '事業主貸' ||
    (['asset', 'expense'].includes(kind) && account.category !== 'ENDING_MERCHANDISE_INVENTORY') ? 'debit' : 'credit';
  return { kind, normalSide };
}

function prepareEntry(record, term, accounts, subAccounts, taxes) {
  const { journal } = record;
  const { fiscal_year: year, accounting_method: mode, tax_method: taxMethod } = term;
  const exempt = taxMethod === 'FREE' && !mode;
  if (mode !== 'TAX_INCLUDED' && !exempt) throw new Error(`${year}年度の経理方式に未対応です`);
  if (!Array.isArray(journal.branches) || typeof journal.is_realized !== 'boolean' ||
      typeof journal.journal_type !== 'string' || typeof journal.entered_by !== 'string') {
    throw new Error(`${year}年度に種別・実現状態を確認できない仕訳があります`);
  }
  const lines = [];
  for (const [index, branch] of journal.branches.entries()) {
    for (const [side, line] of [['debit', branch.debitor], ['credit', branch.creditor]]) {
      if (!line) continue;
      if (!accounts.has(line.account_id) ||
          (line.sub_account_id && subAccounts.get(line.sub_account_id)?.account_id !== line.account_id) ||
          (line.tax_id && !taxes.has(line.tax_id)) || !line.invoice_kind) {
        throw new Error(`${year}年度の仕訳番号${journal.number}の科目・税区分を照合できません`);
      }
      const amount = line.value + line.tax_value;
      if (!Number.isSafeInteger(line.value) || !Number.isSafeInteger(line.tax_value) ||
          (exempt && line.tax_value !== 0) || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error(`${year}年度の仕訳番号${journal.number}の金額を照合できません`);
      }
      lines.push({ side, amount, source: line, branchNo: index + 1, remark: branch.remark ?? '' });
    }
  }
  const sum = side => lines.filter(line => line.side === side).reduce((total, line) => total + line.amount, 0);
  const debit = sum('debit');
  if (!Number.isSafeInteger(debit) || debit <= 0 || debit !== sum('credit')) {
    throw new Error(`${year}年度の仕訳番号${journal.number}の貸借が一致しません`);
  }
  return { ...record, year, lines, debit, sha256: digest(JSON.stringify(journal)) };
}

export function planMoneyForwardPosting(db) {
  const offices = db.prepare("SELECT * FROM mcp_snapshots WHERE provider='moneyforward' AND method='selected_office' ORDER BY id DESC").all();
  if (!offices.length || new Set(offices.map(row => row.scope)).size !== 1) throw new Error('転記対象の事業者を確認できません');
  const office = archivePayload(offices[0]);
  const officeCode = office.code;
  if (officeCode !== offices[0].scope || office.type !== 'INDIVIDUAL') throw new Error('転記対象の個人事業者を確認できません');
  const master = (method, key) => {
    const row = db.prepare("SELECT * FROM mcp_snapshots WHERE provider='moneyforward' AND scope=? AND method=? ORDER BY id DESC LIMIT 1").get(officeCode, method);
    if (!row) throw new Error(`MoneyForwardの退避データが不足しています: ${key}`);
    return archivePayload(row)[key];
  };
  const accounts = listById(master('mfc_ca_getAccounts', 'accounts'));
  const subAccounts = listById(master('mfc_ca_getSubAccounts', 'sub_accounts'));
  const taxes = listById(master('mfc_ca_getTaxes', 'taxes'));
  const terms = master('mfc_ca_getTermSettings', 'term_settings');
  const select = db.prepare(`SELECT * FROM mcp_snapshots WHERE provider='moneyforward' AND scope=?
    AND method IN ('mfc_ca_getJournals','api_getJournals') ORDER BY id`);
  const entries = [];
  const years = [];
  for (const period of office.accounting_periods) {
    const year = period.fiscal_year;
    const term = terms.find(item => item.fiscal_year === year && item.start_date === period.start_date && item.end_date === period.end_date);
    if (!term) throw new Error(`${year}年度の経理方式を確認できません`);
    const records = yearJournals(select.all(`${officeCode}/${year}`), period);
    years.push({ year, count: records.length });
    for (const record of records) entries.push(prepareEntry(record, term, accounts, subAccounts, taxes));
  }
  if (new Set(entries.map(entry => entry.journal.id)).size !== entries.length ||
      new Set(entries.map(entry => `${entry.year}/${entry.journal.number}`)).size !== entries.length) {
    throw new Error('元仕訳IDまたは年度内の取引番号が重複しています');
  }
  for (const account of accounts.values()) classifyAccount(account);
  return { officeCode, accounts, entries, years };
}

export function postingSummary(plan) {
  const { entries, years, accounts } = plan;
  return {
    years, sourceJournals: entries.length, realized: entries.filter(entry => entry.journal.is_realized).length,
    unrealized: entries.filter(entry => !entry.journal.is_realized).length, accounts: accounts.size,
    lines: entries.reduce((sum, entry) => sum + entry.lines.length, 0)
  };
}

function mapAccounts(db, plan) {
  const findMapping = db.prepare('SELECT account_id FROM moneyforward_accounts WHERE office_code=? AND external_id=?');
  const findLocal = db.prepare(`SELECT id FROM accounts WHERE name=? AND kind=? AND normal_side=?
    AND NOT EXISTS (SELECT 1 FROM moneyforward_accounts WHERE office_code=? AND account_id=accounts.id)`);
  const insertLocal = db.prepare('INSERT INTO accounts(code,name,kind,normal_side,active) VALUES(?,?,?,?,?)');
  const insertMapping = db.prepare('INSERT INTO moneyforward_accounts VALUES(?,?,?,?,?)');
  const mapped = new Map();
  const { officeCode, accounts } = plan;
  for (const account of accounts.values()) {
    const { kind, normalSide } = classifyAccount(account);
    const mapping = findMapping.get(officeCode, account.id);
    if (mapping) {
      mapped.set(account.id, mapping.account_id);
      continue;
    }
    const existing = findLocal.all(account.name, kind, normalSide, officeCode);
    if (existing.length > 1) throw new Error('同名のローカル勘定科目が複数あり照合できません');
    const code = 'MF-' + digest(JSON.stringify([officeCode, account.id])).slice(0, 20);
    const id = existing[0]?.id ?? Number(insertLocal.run(code, account.name, kind, normalSide, Number(account.available)).lastInsertRowid);
    insertMapping.run(officeCode, account.id, id, account.account_group, account.category);
    mapped.set(account.id, id);
  }
  return mapped;
}

export function planMoneyForwardBatch(db,officeCode,records){
 const master=(method,key)=>{const row=db.prepare("SELECT * FROM mcp_snapshots WHERE provider='moneyforward' AND scope=? AND method=? ORDER BY id DESC LIMIT 1").get(officeCode,method);if(!row)throw Error('MFの科目・税区分の初回取得が必要です');return archivePayload(row)[key];};
 const accounts=listById(master('mfc_ca_getAccounts','accounts')),subs=listById(master('mfc_ca_getSubAccounts','sub_accounts')),taxes=listById(master('mfc_ca_getTaxes','taxes')),terms=master('mfc_ca_getTermSettings','term_settings');
 const entries=records.map(record=>{const j=record.journal,term=terms.find(t=>t.fiscal_year===j.term_period);if(!term||!isCalendarDate(j.transaction_date)||j.transaction_date<term.start_date||j.transaction_date>term.end_date||!Number.isSafeInteger(j.number)||j.number<0)throw Error('MF仕訳の年度・日付・番号を確認できません');return prepareEntry(record,term,accounts,subs,taxes);});
 if(new Set(entries.map(e=>e.journal.id)).size!==entries.length||new Set(entries.map(e=>e.year+'/'+e.journal.number)).size!==entries.length)throw Error('MF仕訳のIDまたは年度内番号が重複しています');
 return {officeCode,accounts,entries,years:[...new Set(entries.map(e=>e.year))].map(year=>({year,count:entries.filter(e=>e.year===year).length}))};
}
function importedEntryState(db,id){return {entry:db.prepare('SELECT * FROM journal_entries WHERE id=?').get(id),mf:db.prepare('SELECT * FROM moneyforward_journals WHERE journal_entry_id=?').get(id),lines:db.prepare('SELECT * FROM journal_lines WHERE journal_entry_id=? ORDER BY line_no').all(id),line_details:db.prepare('SELECT d.* FROM moneyforward_journal_lines d JOIN journal_lines l ON l.id=d.journal_line_id WHERE l.journal_entry_id=? ORDER BY l.line_no').all(id)};}
function guardRemoteChange(db,id){
 const status=db.prepare('SELECT status FROM journal_entries WHERE id=?').get(id)?.status,last=db.prepare("SELECT action FROM audit_log WHERE entity_type='journal_entry' AND entity_id=? ORDER BY id DESC LIMIT 1").get(id)?.action;
 if(status==='void'&&last!=='sync_moneyforward_removed')throw Error('このPCで取り消したMF仕訳のため同期を保留しました。元仕訳と取消履歴を確認してください');
 if(db.prepare('SELECT 1 FROM effective_journal_lines WHERE journal_entry_id=? AND revision_id IS NOT NULL LIMIT 1').get(id)||db.prepare("SELECT 1 FROM journal_correction_links c,json_tree(c.evidence_json) j WHERE c.journal_entry_id=? OR (j.type='integer' AND (j.fullkey LIKE '%journal%' OR j.fullkey LIKE '%entry%') AND j.value=?) LIMIT 1").get(id,id))throw Error('MF仕訳に変更がありますが、このPCで補正済みのため同期を保留しました。帳簿の元仕訳と変更内容を確認してください');
}
export function postMoneyForwardHistory(db,{plan:providedPlan=null,sync=false,scope=null}={}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = providedPlan||planMoneyForwardPosting(db);
    const accountIds = mapAccounts(db, plan);
    const findEntry = db.prepare('SELECT journal_entry_id,source_sha256 FROM moneyforward_journals WHERE office_code=? AND external_id=?');
    const addEntry = db.prepare(`INSERT INTO moneyforward_journals
      (journal_entry_id,office_code,fiscal_year,external_id,original_no,journal_type,entered_by,is_realized,
       source_transaction_key,source_snapshot_id,source_sha256,memo) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    const findLines = db.prepare('SELECT id FROM journal_lines WHERE journal_entry_id=? ORDER BY line_no');
    const addLine = db.prepare(`INSERT INTO moneyforward_journal_lines
      (journal_line_id,branch_no,source_value_yen,source_tax_yen,sub_account_id,sub_account_name,tax_id,tax_name,tax_long_name)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    let inserted = 0;
    let existing = 0;
    let updated=0,voided=0;
    for (const { journal, year, lines, snapshotId, sha256 } of plan.entries) {
      const found = findEntry.get(plan.officeCode, journal.id);
      if (found) {
        if (found.source_sha256 !== sha256) {
          if(!sync)throw new Error(`${year}年度の仕訳番号${journal.number}に原本の変更があります`);
          const id=found.journal_entry_id;guardRemoteChange(db,id);const before=importedEntryState(db,id),remarks=[...new Set(lines.map(l=>l.remark).filter(Boolean))];
          db.prepare('DELETE FROM moneyforward_journal_lines WHERE journal_line_id IN (SELECT id FROM journal_lines WHERE journal_entry_id=?)').run(id);
          db.prepare('DELETE FROM journal_lines WHERE journal_entry_id=?').run(id);
          const insert=db.prepare('INSERT INTO journal_lines(journal_entry_id,line_no,account_id,debit_yen,credit_yen,tax_code,invoice_class,memo) VALUES(?,?,?,?,?,?,?,?)');
          for(const [index,line]of lines.entries()){const lid=Number(insert.run(id,index+1,accountIds.get(line.source.account_id),line.side==='debit'?line.amount:0,line.side==='credit'?line.amount:0,line.source.tax_id?'MF:'+line.source.tax_id:'UNSPECIFIED',line.source.invoice_kind,line.remark).lastInsertRowid);addLine.run(lid,line.branchNo,line.source.value,line.source.tax_value,line.source.sub_account_id??null,line.source.sub_account_name??null,line.source.tax_id??null,line.source.tax_name??null,line.source.tax_long_name??null);}
          db.prepare('UPDATE journal_entries SET occurred_on=?,description=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(journal.transaction_date,remarks.join(' / ')||journal.memo||'（摘要なし）',journal.is_realized?'posted':'draft',id);
          db.prepare('UPDATE moneyforward_journals SET original_no=?,journal_type=?,entered_by=?,is_realized=?,source_transaction_key=?,source_snapshot_id=?,source_sha256=?,memo=? WHERE journal_entry_id=?').run(journal.number,journal.journal_type,journal.entered_by,Number(journal.is_realized),journal.transaction_id??null,snapshotId,sha256,journal.memo??'',id);
          db.prepare('INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES(?,?,?,?,?)').run('journal_entry',id,'sync_moneyforward_update',JSON.stringify(before),JSON.stringify(importedEntryState(db,id)));updated++;
        }else if(sync){const own=db.prepare('SELECT status FROM journal_entries WHERE id=?').get(found.journal_entry_id);if(own.status==='void'){guardRemoteChange(db,found.journal_entry_id);const before=importedEntryState(db,found.journal_entry_id);db.prepare('UPDATE journal_entries SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(journal.is_realized?'posted':'draft',found.journal_entry_id);db.prepare('INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES(?,?,?,?,?)').run('journal_entry',found.journal_entry_id,'sync_moneyforward_restored',JSON.stringify(before),JSON.stringify(importedEntryState(db,found.journal_entry_id)));updated++;}}
        existing++;
        continue;
      }
      const remarks = [...new Set(lines.map(line => line.remark).filter(Boolean))];
      const entry = postEntry(db, {
        occurred_on: journal.transaction_date,
        description: remarks.join(' / ') || journal.memo || (journal.entered_by === 'JOURNAL_TYPE_OPENING' ? '期首残高' : '（摘要なし）'),
        lines: lines.map(({ side, source, amount, remark }) => ({
          account_id: accountIds.get(source.account_id),
          debit_yen: side === 'debit' ? amount : 0,
          credit_yen: side === 'credit' ? amount : 0,
          tax_code: source.tax_id ? `MF:${source.tax_id}` : 'UNSPECIFIED',
          invoice_class: source.invoice_kind,
          memo: remark
        }))
      }, {
        withinTransaction: true, entryNo: `MF${year}-${String(journal.number).padStart(6, '0')}`,
        status: journal.is_realized ? 'posted' : 'draft', auditAction: 'import_moneyforward'
      });
      addEntry.run(entry.id, plan.officeCode, year, journal.id, journal.number, journal.journal_type, journal.entered_by,
        Number(journal.is_realized), journal.transaction_id ?? null, snapshotId, sha256, journal.memo ?? '');
      for (const [index, { id }] of findLines.all(entry.id).entries()) {
        const { branchNo, source } = lines[index];
        addLine.run(id, branchNo, source.value, source.tax_value, source.sub_account_id ?? null,
          source.sub_account_name ?? null, source.tax_id ?? null, source.tax_name ?? null, source.tax_long_name ?? null);
      }
      inserted++;
    }
    if(sync&&scope){const seen=new Set(plan.entries.map(e=>e.journal.id));for(const old of db.prepare("SELECT e.id,m.external_id FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id WHERE m.office_code=? AND e.occurred_on BETWEEN ? AND ? AND e.status<>'void'").all(plan.officeCode,scope.from,scope.to)){if(seen.has(old.external_id))continue;guardRemoteChange(db,old.id);const before=importedEntryState(db,old.id);db.prepare("UPDATE journal_entries SET status='void',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(old.id);db.prepare('INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES(?,?,?,?,?)').run('journal_entry',old.id,'sync_moneyforward_removed',JSON.stringify(before),JSON.stringify(importedEntryState(db,old.id)));voided++;}}
    db.exec('COMMIT');
    return { ...postingSummary(plan), inserted, existing,...(sync?{updated,voided}:{}) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
