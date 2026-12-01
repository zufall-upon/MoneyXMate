import {storeMcpSnapshots,isCalendarDate} from './mcp-history.mjs';
import {planMoneyForwardBatch,postMoneyForwardHistory} from './moneyforward-posting.mjs';
import {createHash} from 'node:crypto';
export function ensureMfJournalSync(db){db.exec(`CREATE TABLE IF NOT EXISTS mf_journal_sync_runs(id INTEGER PRIMARY KEY,office_code TEXT NOT NULL,year INTEGER NOT NULL,status TEXT NOT NULL,from_date TEXT NOT NULL,to_date TEXT NOT NULL,checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,report_json TEXT NOT NULL DEFAULT '{}');`);}
// Read MF's own journal status. No bank transaction is converted into a journal
// and no local draft is confirmed by this operation.
export async function syncMfJournals(db,client,{office,year},{onProgress=()=>{},cancelled=()=>false}={}){
 ensureMfJournalSync(db);const period=office.accounting_periods?.find(p=>p.fiscal_year===year);if(!period||!isCalendarDate(period.start_date)||!isCalendarDate(period.end_date))throw Error('MF仕訳の会計年度を確認できません');
 const run=Number(db.prepare("INSERT INTO mf_journal_sync_runs(office_code,year,status,from_date,to_date) VALUES(?,?,'running',?,?)").run(office.code,year,period.start_date,period.end_date).lastInsertRowid),records=[],seen=new Set();let count,pages;
 const finish=(status,report)=>{db.prepare('UPDATE mf_journal_sync_runs SET status=?,checked_at=CURRENT_TIMESTAMP,report_json=? WHERE id=?').run(status,JSON.stringify(report),run);return {id:run,status,...report};};
 try{for(let page=1;page<=2000;page++){
  if(cancelled())throw Error('MF仕訳の取得を中断しました');
  const response=await client.read('journals',{office_code:office.code,start_date:period.start_date,end_date:period.end_date,page,per_page:100}),data=response.data;
  storeMcpSnapshots(db,'moneyforward-live',office.code+'/'+year,[response]);
  const snapshot=db.prepare('SELECT id FROM mcp_snapshots WHERE provider=? AND scope=? AND method=? AND request_json=? AND sha256=?').get('moneyforward-live',office.code+'/'+year,response.method,JSON.stringify(response.request),createHash('sha256').update(JSON.stringify(response.payload)).digest('hex'));
  if(!Array.isArray(data?.journals)||!Number.isSafeInteger(data.metadata?.total_count)||data.metadata.total_count<0||!Number.isSafeInteger(data.metadata?.total_pages)||data.metadata.total_pages<0||data.metadata.total_pages>2000||(count!==undefined&&(count!==data.metadata.total_count||pages!==data.metadata.total_pages)))throw Error('MF仕訳のページ・件数が不整合です');
  count=data.metadata.total_count;pages=data.metadata.total_pages;
  for(const journal of data.journals){if(typeof journal.id!=='string'||!journal.id||seen.has(journal.id)||journal.term_period!==year||!isCalendarDate(journal.transaction_date)||journal.transaction_date<period.start_date||journal.transaction_date>period.end_date)throw Error('MF仕訳のID・年度・日付が不整合です');seen.add(journal.id);records.push({journal,snapshotId:snapshot.id});}
  onProgress({stage:'MFの確定済み・未確定仕訳を確認中',received:records.length,pages:page});if(page>=Math.max(1,pages))break;
 }
 if(records.length!==count)throw Error('MF仕訳の取得件数が一致しません');
 if(!records.length&&db.prepare('SELECT 1 FROM moneyforward_journals WHERE office_code=? AND fiscal_year=? LIMIT 1').get(office.code,year))throw Error('既存仕訳のある年度でMFが0件を返したため、削除への追従を保留しました');
 const plan=planMoneyForwardBatch(db,office.code,records),result=postMoneyForwardHistory(db,{plan,sync:true,scope:{from:period.start_date,to:period.end_date}});
 return finish('complete',{received:records.length,inserted:result.inserted,updated:result.updated,voided:result.voided,existing:result.existing,realized:result.realized,unrealized:result.unrealized});
 }catch(error){finish('failed',{received:records.length,error:error.message});throw error;}
}
