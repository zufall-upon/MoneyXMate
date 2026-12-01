import {runImportChecks} from './import-checks.mjs';
import {syncRemoteProjection} from './remote-projection.mjs';
import { createHash } from 'node:crypto';
import { importRows } from './db.mjs';
import { isCalendarDate } from './mcp-history.mjs';
import { reconcileMoneyForwardMe,applyAutomaticPurchases } from './me-reconciliation.mjs';
import {purchaseLink} from './me-purchases.mjs';

const headers = ['計算対象', '日付', '内容', '金額(円)', '保有金融機関', '大項目', '中項目', 'メモ', '振替', 'ID'];
const nfk = value => value.normalize('NFKC').trim();

export function isMoneyForwardMe(csv) {
  const labels = csv.headers.map(nfk);
  return labels.includes('保有金融機関') && (labels.includes('計算対象') || labels.includes('振替'));
}

function convert(row, index) {
  const source = Object.fromEntries(Object.entries(row).map(([key, value]) => [nfk(key), value]));
  const date = nfk(source['日付']).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const day = date ? `${date[1]}-${date[2].padStart(2,'0')}-${date[3].padStart(2,'0')}` : '';
  const text = nfk(source['金額(円)']).replace('−', '-');
  const amount = /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text) ? Number(text.replaceAll(',', '')) : NaN;
  const externalId = source.ID.trim();
  const included = nfk(source['計算対象']);
  const transfer = nfk(source['振替']);
  if (!isCalendarDate(day) || !Number.isSafeInteger(amount) || !externalId ||
      !['0','1'].includes(included) || !['0','1'].includes(transfer)) {
    throw new Error(`CSVの${index+2}件目相当の行で日付・金額・ID・集計区分を確認できません`);
  }
  return {
    source: 'moneyforward-me',
    source_account: 'me',
    source_account_label: source['保有金融機関'].trim() || '口座名なし',
    external_id: externalId,
    occurred_on: day,
    description: source['内容'].trim() || '摘要なし',
    amount_yen: amount,
    category: [source['大項目'], source['中項目']].filter(Boolean).join(' / '),
    included: Number(included),
    transfer: Number(transfer),
    raw: Object.fromEntries(headers.map(key => [key, source[key]]))
  };
}

export function importMoneyForwardMe(db, csv, bytes,{verify=true,reconcile=true}={}) {
  const labels = csv.headers.map(nfk);
  if (new Set(labels).size !== labels.length || headers.some(key => !labels.includes(key))) {
    throw new Error('マネーフォワード MEの明細CSVの見出しが不足しています');
  }
  const entries = csv.rows.map(convert);
  if (new Set(entries.map(row => row.external_id)).size !== entries.length) {
    throw new Error('マネーフォワード MEのCSV内に同じIDが複数あります');
  }
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO moneyforward_me_files(sha256,contents) VALUES(?,?) ON CONFLICT(sha256) DO NOTHING').run(fileHash, bytes);
    const csvId = db.prepare('SELECT id FROM moneyforward_me_files WHERE sha256=?').get(fileHash).id;
    const existingRow = db.prepare("SELECT id,payload_json FROM source_transactions WHERE source='moneyforward-me' AND source_account='me' AND external_id=? AND external_id<>''");
    const addMeta = db.prepare("INSERT INTO moneyforward_me_matches(me_id,csv_id,included,transfer,state) VALUES(?,?,?,?,'visible')");
    const readMeta = db.prepare('SELECT state FROM moneyforward_me_matches WHERE me_id=?');
    const newIds = [];
    let duplicates = 0;
    let revisions = 0;
    for (const row of entries) {
      const existing = existingRow.get(row.external_id);
      if (existing) {
        if (existing.payload_json === JSON.stringify(row)) duplicates++;
        else revisions++;
        continue;
      }
      if (importRows(db, [row], { withinTransaction: true }).inserted !== 1) {
        throw new Error('マネーフォワード MEの明細を保存できません');
      }
      const id = existingRow.get(row.external_id).id;
      addMeta.run(id, csvId, row.included, row.transfer);
      newIds.push(id);
    }
    if (reconcile) reconcileMoneyForwardMe(db);
    const automatic=reconcile?applyAutomaticPurchases(db,{trigger:'me_import',sync:false}):{created:0};
    const states = newIds.map(id => purchaseLink(db,id)?.valid?'auto_purchase':readMeta.get(id).state);
    if(reconcile)syncRemoteProjection(db);
    db.exec('COMMIT');
    return {
      provider: 'moneyforward-me', received: entries.length, inserted: states.filter(state => state === 'visible').length,
      matched: states.filter(state => state === 'auto'||state==='auto_purchase').length, pending: states.filter(state => state === 'pending').length,
      duplicates, revisions,automatic_purchases:automatic.created,verification:verify?runImportChecks(db,{provider:'moneyforward-me',dates:entries.map(r=>r.occurred_on),import_issues:revisions?[{kind:'changed_original',severity:'warning',label:'ME明細の変更版 '+revisions+'件',reason:'同じ取引IDで内容が変わった原本があります。保存済み原本は上書きせず、照合が必要な変更として記録しました'}]:[]}):undefined, firstMonth: entries.map(entry => entry.occurred_on).sort()[0]?.slice(0,7) ?? null
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
