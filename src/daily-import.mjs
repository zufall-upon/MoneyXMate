import {runImportChecks} from './import-checks.mjs';
import {latestImportCheck} from './import-check-state.mjs';
import {importRows} from './db.mjs';
import {decodeCsv,parseCsv} from './csv.mjs';
import {importMoneyForwardMe,isMoneyForwardMe} from './moneyforward-me.mjs';
import {importMoneytreePages,importMoneytreeAccounts} from './mcp-history.mjs';
import {reconcileMoneyForwardMe,applyAutomaticPurchases} from './me-reconciliation.mjs';
import {syncRemoteProjection} from './remote-projection.mjs';

// Reuse the established original-data storage and duplicate reconciliation paths.
function importDailyFileImpl(db,bytes,{type='',provider='',defer_checks=false}={}) {
  if(!['','moneyforward-me','moneytree-mcp'].includes(provider)) throw Error('取り込み元を選び直してください');
  if(!type.includes('json')) {
    if(provider==='moneytree-mcp') throw Error('Moneytreeから取得した明細JSONを選んでください');
    const csv=parseCsv(decodeCsv(bytes));
    if(isMoneyForwardMe(csv)) return importMoneyForwardMe(db,csv,bytes,{verify:!defer_checks,reconcile:!defer_checks});
    if(provider==='moneyforward-me') throw Error('マネーフォワード MEの収入・支出詳細CSVを選んでください');
    return importRows(db,csv.rows);
  }
  if(provider==='moneyforward-me') throw Error('マネーフォワード MEの収入・支出詳細CSVを選んでください');
  const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''));
  if(input?.accountGroups?.investments||input?.data?.accountGroups?.investments||input?.structuredContent?.data?.accountGroups?.investments)return importMoneytreeAccounts(db,input);
  let pages;
  if(input?.provider==='moneytree-mcp') return {provider:'moneytree-mcp',...importMoneytreePages(db,input.pages)};
  if(Array.isArray(input?.transactions)&&Object.hasOwn(input,'totalCount')) pages=[input];
  else if(Array.isArray(input)&&input.length&&input.every(p=>Array.isArray(p?.transactions)&&Object.hasOwn(p,'totalCount'))) pages=input;
  if(pages!==undefined) return {provider:'moneytree-mcp',...importMoneytreePages(db,pages)};
  if(provider==='moneytree-mcp') throw Error('Moneytreeの取得期間・件数・transactionsを含む明細JSONを選んでください');
  return importRows(db,Array.isArray(input)?input:input?.transactions||[]);
}

export function importDailyFile(db,bytes,options={}){
  const before=db.prepare('SELECT COALESCE(MAX(id),0) id FROM source_transactions').get().id;
  const result=importDailyFileImpl(db,bytes,options);
  if(result.verification||options.defer_checks)return result;
  const dates=db.prepare('SELECT DISTINCT occurred_on FROM source_transactions WHERE id>?').all(before).map(r=>r.occurred_on);
  return {...result,verification:runImportChecks(db,{provider:result.provider||options.provider||'file',dates,import_issues:result.invalid?[{kind:'invalid_source',severity:'error',label:'保存できなかった行 '+result.invalid+'件',reason:'日付・金額・摘要などが不正な行があります。元ファイルを確認してください'}]:[]})};
}

// A batch reuses exactly the same original-file importer and reconciler. Its
// final check replaces repeated full-period dashboard scans after every file.
export function importDailyFiles(db,files,{verification_dates}={}){
 const start=db.prepare('SELECT COALESCE(MAX(id),0) id FROM source_transactions').get().id,results=[];
 for(const file of files)results.push(importDailyFile(db,file.bytes,{type:file.type||'text/csv',provider:file.provider||'',defer_checks:true}));
 db.exec('BEGIN IMMEDIATE');try{reconcileMoneyForwardMe(db);applyAutomaticPurchases(db,{trigger:'file_batch',sync:false});syncRemoteProjection(db);db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
 const dates=verification_dates||db.prepare('SELECT DISTINCT occurred_on FROM source_transactions WHERE id>?').all(start).map(r=>r.occurred_on);
 return {files:results,verification:runImportChecks(db,{provider:'file-batch',dates})};
}

export function dailyImportState(db) {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const rows=db.prepare(`SELECT source,COUNT(*) count,MIN(occurred_on) first_date,MAX(occurred_on) last_date,MAX(imported_at) saved_at
    FROM source_transactions WHERE source IN ('moneytree-mcp','moneyforward-me') GROUP BY source`).all();
  const sources=Object.fromEntries(['moneytree-mcp','moneyforward-me'].map(provider=>[provider,rows.find(r=>r.source===provider)||{source:provider,count:0,first_date:null,last_date:null,saved_at:null}]));
  const snapshot=db.prepare("SELECT MAX(retrieved_at) saved_at FROM mcp_snapshots WHERE provider='moneytree' AND scope='transactions'").get();
  if(snapshot.saved_at) sources['moneytree-mcp'].saved_at=snapshot.saved_at;
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moneytree_fetch_history'").get()){const fetched=db.prepare('SELECT MAX(observed_at) saved_at FROM moneytree_fetch_history').get();if(fetched.saved_at&&(!sources['moneytree-mcp'].saved_at||fetched.saved_at>sources['moneytree-mcp'].saved_at))sources['moneytree-mcp'].saved_at=fetched.saved_at;}
  const hasArchive=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_archive_runs'").get();
  const invoice=hasArchive?db.prepare('SELECT office_name,started_at,finished_at,status,report_json FROM invoice_archive_runs ORDER BY id DESC LIMIT 1').get():null;
  const report=invoice?JSON.parse(invoice.report_json):null;
  return {today,sources,verification:latestImportCheck(db),invoice:invoice?{office_name:invoice.office_name,saved_at:invoice.finished_at||invoice.started_at,status:invoice.status,
    billings:report.resources?.billings?.received??0,quotes:report.resources?.quotes?.received??0,pdf_missing:report.pdf_missing??null}:null};
}
