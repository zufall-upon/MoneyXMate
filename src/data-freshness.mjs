import {dataRevision} from './data-revision.mjs';
export function dataFreshness(db){
 const exists=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 const latest=exists('mf_journal_sync_runs')?db.prepare('SELECT id,status,year,checked_at,report_json FROM mf_journal_sync_runs ORDER BY id DESC LIMIT 1').get():null;
 const dates=[db.prepare('SELECT MAX(imported_at) d FROM source_transactions').get().d,db.prepare('SELECT MAX(retrieved_at) d FROM mcp_snapshots').get().d];
 if(exists('remote_import_snapshots'))dates.push(db.prepare('SELECT MAX(created_at) d FROM remote_import_snapshots').get().d);
 return {revision:dataRevision(db),checked_at:new Date().toISOString(),today:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}),source_updated_at:dates.filter(Boolean).map(d=>d.replace(' ','T').replace(/Z$/,'')+'Z').sort().at(-1)||null,mf_journals:latest?{id:latest.id,year:latest.year,status:latest.status,checked_at:latest.checked_at,error:JSON.parse(latest.report_json).error||null}:null};
}
