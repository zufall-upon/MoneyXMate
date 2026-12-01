import {runImportChecks} from './import-checks.mjs';
import {createHash} from 'node:crypto';
import {isCalendarDate} from './mcp-history.mjs';
import {ensureRemoteProjection,syncRemoteProjection,REMOTE_PROJECTION_VERSION} from './remote-projection.mjs';
import {reconcileMoneyForwardMe,applyAutomaticPurchases} from './me-reconciliation.mjs';
import {syncMfJournals} from './mf-journal-sync.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
export function ensureDirectImport(db){
  db.exec(`CREATE TABLE IF NOT EXISTS remote_import_runs(
    id INTEGER PRIMARY KEY,office_code TEXT NOT NULL,office_name TEXT NOT NULL,transport TEXT NOT NULL,
    start_date TEXT NOT NULL,end_date TEXT NOT NULL,status TEXT NOT NULL,report_json TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,finished_at TEXT);
    CREATE TABLE IF NOT EXISTS remote_import_snapshots(
      id INTEGER PRIMARY KEY,run_id INTEGER NOT NULL REFERENCES remote_import_runs(id),method TEXT NOT NULL,
      request_json TEXT NOT NULL,body BLOB NOT NULL,sha256 TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS remote_import_transactions(
      id INTEGER PRIMARY KEY,office_code TEXT NOT NULL,external_id TEXT NOT NULL,account_key TEXT NOT NULL,account_label TEXT NOT NULL,
      occurred_on TEXT NOT NULL,description TEXT NOT NULL,memo TEXT,amount_yen INTEGER NOT NULL,source_status TEXT NOT NULL,
      payload_json TEXT NOT NULL,sha256 TEXT NOT NULL,snapshot_id INTEGER NOT NULL REFERENCES remote_import_snapshots(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(office_code,external_id,sha256));
    CREATE INDEX IF NOT EXISTS remote_transaction_date ON remote_import_transactions(occurred_on,id);
    CREATE TABLE IF NOT EXISTS remote_import_heads(office_code TEXT NOT NULL,external_id TEXT NOT NULL,
      record_id INTEGER NOT NULL REFERENCES remote_import_transactions(id),PRIMARY KEY(office_code,external_id));
    CREATE TRIGGER IF NOT EXISTS remote_snapshot_no_update BEFORE UPDATE ON remote_import_snapshots BEGIN SELECT RAISE(ABORT,'取得原本は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_snapshot_no_delete BEFORE DELETE ON remote_import_snapshots BEGIN SELECT RAISE(ABORT,'取得原本は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_transaction_no_update BEFORE UPDATE ON remote_import_transactions BEGIN SELECT RAISE(ABORT,'取得明細は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_transaction_no_delete BEFORE DELETE ON remote_import_transactions BEGIN SELECT RAISE(ABORT,'取得明細は削除できません'); END;`);
  ensureRemoteProjection(db);
}

export function validateDirectRange(start,end){
  if(!isCalendarDate(start)||!isCalendarDate(end)||start>end||Date.parse(end)-Date.parse(start)>366*86400_000)throw Error('取得期間は実在する日付で、開始日から366日以内を指定してください');
}

export async function collectDirectMf(db,client,{office,start_date,end_date,transport='api',journal_sync=false},{onProgress=()=>{},cancelled=()=>false}={}){
  validateDirectRange(start_date,end_date);
  if(!office||office.type!=='INDIVIDUAL'||!/^[a-z\d]{4}-[a-z\d]{4}$/i.test(office.code))throw Error('個人事業者を確認してください');
  const runId=Number(db.prepare("INSERT INTO remote_import_runs(office_code,office_name,transport,start_date,end_date,status) VALUES(?,?,?,?,?,'running')").run(office.code,office.name||'',transport,start_date,end_date).lastInsertRowid);
  const report={id:runId,status:'running',office_code:office.code,office_name:office.name||'',start_date,end_date,transport,pages:0,received:0,inserted:0,revisions:0,duplicates:0};
  const update=()=>{db.prepare('UPDATE remote_import_runs SET status=?,report_json=?,finished_at=? WHERE id=?').run(report.status,JSON.stringify(report),report.status==='running'?null:new Date().toISOString(),runId);onProgress({...report});};
  const snapshot=s=>{
    const bytes=s.raw_body??Buffer.from(JSON.stringify(s.payload));
    return Number(db.prepare('INSERT INTO remote_import_snapshots(run_id,method,request_json,body,sha256) VALUES(?,?,?,?,?)').run(runId,s.method,JSON.stringify(s.request),bytes,sha(bytes)).lastInsertRowid);
  };
  const checkCancel=()=>{if(cancelled())throw Error('取得を中断しました。取得済み原本は保存しています');};
  try{
    checkCancel();const master=await client.read('connected_accounts',{office_code:office.code});snapshot(master);
    if(!Array.isArray(master.data?.connected_accounts))throw Error('MFの連携口座一覧を確認できません');
    const accounts=new Map();
    for(const a of master.data.connected_accounts){
      if(typeof a.id!=='string'||!a.id||accounts.has(a.id)||!Array.isArray(a.connected_sub_accounts))throw Error('MFの口座IDを照合できません');
      const subs=new Map(a.connected_sub_accounts.map(s=>[s.id,s]));if(subs.size!==a.connected_sub_accounts.length)throw Error('MFの口座IDが重複しています');
      accounts.set(a.id,{...a,subs});
    }
    const seen=new Set(),records=[];let expectedCount,expectedPages;
    for(let page=1;page<=2000;page++){
      checkCancel();const response=await client.read('transactions',{office_code:office.code,start_date,end_date,page,per_page:100});const snapshotId=snapshot(response);
      const {transactions,metadata}=response.data??{},count=metadata?.total_count,pages=metadata?.total_pages;
      if(!Array.isArray(transactions)||!Number.isSafeInteger(count)||count<0||!Number.isSafeInteger(pages)||pages<0||pages>2000||
        (expectedCount!==undefined&&(expectedCount!==count||expectedPages!==pages)))throw Error('MFのページ数・件数が取得中に変わったか、形式が一致しません');
      expectedCount=count;expectedPages=pages;
      for(const value of transactions){
        const account=accounts.get(value.connected_account_id),sub=value.connected_sub_account_id?account?.subs.get(value.connected_sub_account_id):null;
        if(typeof value.id!=='string'||!value.id||seen.has(value.id)||!account||(value.connected_sub_account_id&&!sub)||
          !isCalendarDate(value.date)||value.date<start_date||value.date>end_date||!Number.isSafeInteger(value.value)||value.value<0||
          !['INCOME','EXPENSE'].includes(value.side)||!['none','registered','excluded','modified','new_voucher_attached'].includes(value.journalizing_status)||
          (value.content!=null&&typeof value.content!=='string')||(value.memo!=null&&typeof value.memo!=='string'))throw Error('MF明細のID・口座・日付・金額・状態を照合できません');
        seen.add(value.id);records.push({value,snapshotId,label:sub?account.name+' / '+sub.name:account.name});
      }
      report.pages=page;report.received=records.length;update();if(page>=Math.max(1,pages))break;
    }
    checkCancel();if(records.length!==expectedCount)throw Error('MFの取得件数がページ合計と一致しません');
    db.exec('BEGIN IMMEDIATE');
    try{
      const existing=db.prepare('SELECT id FROM remote_import_transactions WHERE office_code=? AND external_id=? AND sha256=?');
      const prior=db.prepare('SELECT t.sha256 FROM remote_import_heads h JOIN remote_import_transactions t ON t.id=h.record_id WHERE h.office_code=? AND h.external_id=?');
      const head=db.prepare('INSERT INTO remote_import_heads(office_code,external_id,record_id) VALUES(?,?,?) ON CONFLICT(office_code,external_id) DO UPDATE SET record_id=excluded.record_id');
      const insert=db.prepare(`INSERT INTO remote_import_transactions(office_code,external_id,account_key,account_label,occurred_on,description,memo,amount_yen,source_status,payload_json,sha256,snapshot_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      for(const {value,snapshotId,label} of records){
        const raw=JSON.stringify(value),hash=sha(raw);
        const previous=prior.get(office.code,value.id),stored=existing.get(office.code,value.id,hash);
        if(previous?.sha256===hash)report.duplicates++;else if(previous)report.revisions++;else report.inserted++;
        const id=stored?.id??Number(insert.run(office.code,value.id,value.connected_sub_account_id||value.connected_account_id,label,value.date,value.content||value.memo||'摘要なし',value.memo??null,value.side==='INCOME'?value.value:-value.value,value.journalizing_status,raw,hash,snapshotId).lastInsertRowid);
        head.run(office.code,value.id,id);
      }
      report.projection=syncRemoteProjection(db);
      reconcileMoneyForwardMe(db);
      report.automatic_purchases=applyAutomaticPurchases(db,{trigger:'mf_import',sync:false}).created;
      if(report.automatic_purchases)report.projection=syncRemoteProjection(db);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    if(journal_sync){report.stage='MF仕訳を確認しています';update();try{report.journals=await syncMfJournals(db,client,{office,year:Number(end_date.slice(0,4))},{cancelled,onProgress:p=>{report.stage=p.stage+' '+p.received+'件';update();}});}catch(error){report.journals={status:'failed',error:error.message};throw error;}}
    report.verification=runImportChecks(db,{provider:'moneyforward-direct',dates:records.map(r=>r.value.date)});
    report.status='complete';report.note='共通明細・カレンダーへ反映しました。一致した明細は1件にまとめ、照合待ちは集計へ加えません。';update();return report;
  }catch(error){report.status=cancelled()?'cancelled':'partial';report.error=error.message;update();return report;}
}

export function directImportState(db,{office,from,to}={}){
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_import_runs'").get();
  if(!exists)return {runs:[],records:[],total_records:0};
  const runs=db.prepare('SELECT * FROM remote_import_runs ORDER BY id DESC LIMIT 10').all().map(r=>({...r,report:{...JSON.parse(r.report_json),status:r.status},report_json:undefined}));
  const all=db.prepare(`SELECT * FROM remote_import_transactions WHERE id IN(SELECT record_id FROM remote_import_heads)
    AND (? IS NULL OR office_code=?) AND (? IS NULL OR occurred_on>=?) AND (? IS NULL OR occurred_on<=?) ORDER BY occurred_on DESC,id DESC`).all(office||null,office||null,from||null,from||null,to||null,to||null);
  const candidates=db.prepare(`SELECT id,source,description,source_account_label,occurred_on,amount_yen FROM source_transactions WHERE occurred_on=? AND amount_yen=? ORDER BY id LIMIT 8`);
  const projection=db.prepare('SELECT state,COUNT(*) count FROM remote_projection_links GROUP BY state').all();
  return {runs,total_records:all.length,projection_version:REMOTE_PROJECTION_VERSION,projection:Object.fromEntries(projection.map(r=>[r.state,r.count])),records:all.slice(0,100).map(r=>{
    const link=db.prepare('SELECT * FROM remote_projection_links WHERE office_code=? AND external_id=?').get(r.office_code,r.external_id);
    return {...r,payload_json:undefined,projection:link?{source_id:link.source_id,state:link.state,canonical_source_id:link.canonical_source_id}:null,candidates:link?JSON.parse(link.evidence_json).candidates:candidates.all(r.occurred_on,r.amount_yen)};
  })};
}
