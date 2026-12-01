import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {downloadInvoicePdf} from './invoice-api.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>k!=='pdf_url').map(k=>[k,canonical(v[k])])):v;
const now=()=>new Date().toISOString();
export function ensureInvoiceArchive(db){
  db.exec(`CREATE TABLE IF NOT EXISTS invoice_archive_runs(id INTEGER PRIMARY KEY,office_id TEXT NOT NULL,office_name TEXT NOT NULL,started_at TEXT NOT NULL,finished_at TEXT,status TEXT NOT NULL,report_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invoice_archive_snapshots(id INTEGER PRIMARY KEY,office_id TEXT NOT NULL,kind TEXT NOT NULL,endpoint TEXT NOT NULL,sha256 TEXT NOT NULL,body BLOB NOT NULL,received_at TEXT NOT NULL,UNIQUE(office_id,kind,endpoint,sha256));
    CREATE TABLE IF NOT EXISTS invoice_archive_records(id INTEGER PRIMARY KEY,office_id TEXT NOT NULL,kind TEXT NOT NULL,external_id TEXT NOT NULL,parent_id TEXT NOT NULL DEFAULT '',snapshot_id INTEGER NOT NULL REFERENCES invoice_archive_snapshots(id),content_sha256 TEXT NOT NULL,value_json TEXT NOT NULL,collection_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,UNIQUE(office_id,kind,external_id,content_sha256));
    CREATE TABLE IF NOT EXISTS invoice_archive_files(id INTEGER PRIMARY KEY,office_id TEXT NOT NULL,record_id INTEGER REFERENCES invoice_archive_records(id),record_key TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,sha256 TEXT NOT NULL,body BLOB NOT NULL,received_at TEXT NOT NULL,UNIQUE(office_id,record_key,kind,sha256));
    CREATE TABLE IF NOT EXISTS invoice_archive_requests(id INTEGER PRIMARY KEY,run_id INTEGER NOT NULL REFERENCES invoice_archive_runs(id),snapshot_id INTEGER REFERENCES invoice_archive_snapshots(id),kind TEXT NOT NULL,endpoint TEXT NOT NULL,status TEXT NOT NULL,error TEXT,received_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invoice_archive_record_items(record_id INTEGER NOT NULL REFERENCES invoice_archive_records(id),item_record_id INTEGER NOT NULL REFERENCES invoice_archive_records(id),PRIMARY KEY(record_id,item_record_id));
    CREATE TRIGGER IF NOT EXISTS invoice_raw_no_update BEFORE UPDATE ON invoice_archive_snapshots BEGIN SELECT RAISE(ABORT,'請求書の取得原本は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS invoice_raw_no_delete BEFORE DELETE ON invoice_archive_snapshots BEGIN SELECT RAISE(ABORT,'請求書の取得原本は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS invoice_record_no_update BEFORE UPDATE ON invoice_archive_records BEGIN SELECT RAISE(ABORT,'請求書の保管版は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS invoice_record_no_delete BEFORE DELETE ON invoice_archive_records BEGIN SELECT RAISE(ABORT,'請求書の保管版は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS invoice_file_no_update BEFORE UPDATE ON invoice_archive_files BEGIN SELECT RAISE(ABORT,'保管ファイルは変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS invoice_file_no_delete BEFORE DELETE ON invoice_archive_files BEGIN SELECT RAISE(ABORT,'保管ファイルは削除できません'); END;`);
}
function raw(db,office,kind,response){
  const sha=hash(response.bytes);db.prepare('INSERT OR IGNORE INTO invoice_archive_snapshots(office_id,kind,endpoint,sha256,body,received_at) VALUES(?,?,?,?,?,?)').run(office,kind,response.endpoint,sha,response.bytes,now());
  return db.prepare('SELECT id FROM invoice_archive_snapshots WHERE office_id=? AND kind=? AND endpoint=? AND sha256=?').get(office,kind,response.endpoint,sha).id;
}
function record(db,office,kind,value,snapshot,parent='',revisionBasis=value){
  if(value?.id==null||!['string','number'].includes(typeof value.id)||typeof value.id==='number'&&!Number.isSafeInteger(value.id)||String(value.id).length>300)throw Error('MFの識別番号がないデータです');
  const external=parent?parent+':'+value.id:String(value.id),json=JSON.stringify(value),sha=hash(JSON.stringify(canonical(revisionBasis)));
  db.prepare('INSERT OR IGNORE INTO invoice_archive_records(office_id,kind,external_id,parent_id,snapshot_id,content_sha256,value_json,collection_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(office,kind,external,parent,snapshot,sha,json,JSON.stringify({items_complete:revisionBasis.items_complete??null}),now());
  return db.prepare('SELECT id FROM invoice_archive_records WHERE office_id=? AND kind=? AND external_id=? AND content_sha256=?').get(office,kind,external,sha).id;
}
export function storeInvoiceFile(db,{office_id,record_id=null,kind,name,bytes},directory){
  if(!['pdf','csv','zip'].includes(kind)||!bytes?.length||bytes.length>32_000_000)throw Error('保管ファイルの種類・サイズを確認してください');
  if(kind==='pdf'&&!bytes.subarray(0,1024).toString('latin1').includes('%PDF-'))throw Error('PDFの形式を確認できません');
  if(record_id&&!db.prepare('SELECT id FROM invoice_archive_records WHERE id=? AND office_id=?').get(record_id,office_id))throw Error('保管先の帳票が一致しません');
  const sha=hash(bytes),key=record_id?String(record_id):'manual';
  const folder=path.resolve(directory,hash(office_id).slice(0,16));fs.mkdirSync(folder,{recursive:true});
  const target=path.resolve(folder,sha+'.'+kind);if(path.dirname(target)!==folder)throw Error('保管先を確認してください');
  if(fs.existsSync(target)){if(hash(fs.readFileSync(target))!==sha)throw Error('既存の保管ファイルとハッシュが一致しません');}else fs.writeFileSync(target,bytes,{flag:'wx'});
  db.prepare('INSERT OR IGNORE INTO invoice_archive_files(office_id,record_id,record_key,kind,name,sha256,body,received_at) VALUES(?,?,?,?,?,?,?,?)').run(office_id,record_id,key,kind,String(name||sha+'.'+kind).replace(/[\r\n\0]/g,'').slice(0,300),sha,bytes,now());
  return db.prepare('SELECT id,sha256 FROM invoice_archive_files WHERE office_id=? AND record_key=? AND kind=? AND sha256=?').get(office_id,key,kind,sha);
}
export function decimalTotal(values){
  if(values.some(v=>!/^[-+]?\d+(?:\.\d{1,8})?$/.test(String(v))))return null;
  const places=Math.max(0,...values.map(v=>String(v).split('.')[1]?.length||0)),scale=10n**BigInt(places);
  const total=values.reduce((n,value)=>{const s=String(value),negative=s.startsWith('-'),[whole,fraction='']=s.replace(/^[-+]/,'').split('.');return n+(negative?-1n:1n)*(BigInt(whole)*scale+BigInt(fraction.padEnd(places,'0')||0));},0n);
  const abs=total<0n?-total:total,s=abs.toString().padStart(places+1,'0');return (total<0n?'-':'')+(places?(s.slice(0,-places)+'.'+s.slice(-places)).replace(/\.?0+$/,''):s);
}
export async function collectInvoices(db,connection,{mode='full',clock=()=>new Date(),directory='work/invoice-archive/files',onProgress=()=>{},cancelled=()=>false,pdfDownload=connection.pdf||downloadInvoicePdf}={}){
  const office=connection.status().office;if(!office)throw Error('MF請求書へ接続してください');
  if(!['full','incremental'].includes(mode))throw Error('請求書の取得方式を確認してください');
  const started=clock(),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(started);
  const priorRun=db.prepare("SELECT id,started_at FROM invoice_archive_runs WHERE office_id=? AND status='api_complete' ORDER BY id DESC LIMIT 1").get(office.id);
  if(mode==='incremental'&&!priorRun)mode='full';
  const since=priorRun?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(priorRun.started_at)):today;
  const overlap=new Date(since+'T00:00:00Z');overlap.setUTCDate(overlap.getUTCDate()-1);
  const window=mode==='incremental'?{range_key:'updated_at',from:overlap.toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}),to:today}:null;
  if(window&&window.from>window.to)throw Error('前回取得時からPCの日付が変わっています。全期間の再確認を使用してください');
  const priorDocuments=new Map(latest(db,office.id).filter(r=>['billing','quote'].includes(r.kind)).map(r=>[r.kind+':'+r.external_id,r]));
  const hasPdf=id=>!!db.prepare("SELECT 1 FROM invoice_archive_files WHERE record_id=? AND kind='pdf' AND LENGTH(body)>0 LIMIT 1").get(id);
  const complete=r=>r&&JSON.parse(r.collection_json).items_complete===true&&hasPdf(r.id);
  const sameUpdate=(a,b)=>{const x=Date.parse(a?.updated_at),y=Date.parse(b?.updated_at);return Number.isFinite(x)&&Number.isFinite(y)&&x===y;};
  const runId=Number(db.prepare('INSERT INTO invoice_archive_runs(office_id,office_name,started_at,status,report_json) VALUES(?,?,?,\'running\',\'{}\')').run(office.id,office.name,started.toISOString()).lastInsertRowid);
  const report={run_id:runId,office,mode,window,previous_successful_run:priorRun?.id??null,started_at:started.toISOString(),received:0,inserted:0,revisions:0,duplicates:0,repaired:0,resources:{},pdf_saved:0,pdf_reused:0,pdf_missing:0,errors:[],unsupported:['納品書・領収書の独立した取得APIは現行仕様で確認できません','過去の改訂版・添付ファイル・発行時点のPDFとの同一性はAPIだけでは確認できません','MF画面との件数・金額照合、CSV等の補完は未完了です']};
  let cancel=false;
  const checkCancel=()=>{if(cancelled()){cancel=true;throw Error('取得を中断しました。取得済み原本は保持しています');}};
  const checkpoint=()=>{db.prepare('UPDATE invoice_archive_runs SET report_json=? WHERE id=?').run(JSON.stringify(report),runId);onProgress(structuredClone(report));};
  async function read(kind,params={}){
    checkCancel();try{const response=await connection.read(kind,params),snapshot=raw(db,office.id,kind,response);db.prepare('INSERT INTO invoice_archive_requests(run_id,snapshot_id,kind,endpoint,status,received_at) VALUES(?,?,?,?,\'ok\',?)').run(runId,snapshot,kind,response.endpoint,now());return {...response,snapshot};}
    catch(error){db.prepare('INSERT INTO invoice_archive_requests(run_id,kind,endpoint,status,error,received_at) VALUES(?,?,?,\'failed\',?,?)').run(runId,kind,kind+(params.id?':'+params.id:''),error.message,now());throw error;}
  }
  async function pages(kind,params,consume){
    const seen=new Set();let expected=null,expectedPages=null,count=0;
    for(let page=1;page<100_000;page++){
      const response=await read(kind,{...params,page,per_page:100}),{data,pagination:p}=response.data;
      if(!Array.isArray(data)||!p||!['total_count','total_pages','per_page','current_page'].every(k=>Number.isSafeInteger(p[k])&&p[k]>=0)||p.current_page!==page||p.per_page<1||p.total_count>0&&p.total_pages<1)throw Error(kind+'のページ情報が不正です');
      if(expected==null){expected=p.total_count;expectedPages=p.total_pages;if(report.resources[kind])Object.assign(report.resources[kind],{total_count:expected,total_pages:expectedPages});}else if(expected!==p.total_count||expectedPages!==p.total_pages)throw Error(kind+'の件数が取得途中で変わりました。再取得してください');
      for(const value of data){const key=String(value?.id??'');if(!key||seen.has(key))throw Error(kind+'に識別番号の欠落・重複があります');seen.add(key);await consume(value,response.snapshot);count++;}
      if(page>=p.total_pages){if(count!==expected)throw Error(kind+'の取得件数がAPIの件数と一致しません');return {count,total_count:expected,pages:page};}
      if(!data.length)throw Error(kind+'の途中ページが空です');
    }throw Error(kind+'のページ数が多すぎます');
  }
  async function document(value,detailKind){
    const prior=priorDocuments.get(detailKind+':'+value.id),priorComplete=complete(prior);
    if(mode==='incremental'&&priorComplete&&sameUpdate(value,JSON.parse(prior.value_json))){report.duplicates++;report.pdf_reused++;report.received++;return;}
            const detail=await read(detailKind,{id:String(value.id)});
            if(String(detail.data.id)!==String(value.id)||detail.data.office_id&&detail.data.office_id!==office.id)throw Error('帳票の識別番号・事業者が一致しません');
            const itemVersions=[],itemValues=[];let itemsComplete=true;
            try{await pages(detailKind+'_items',{id:String(value.id)},(item,snap)=>{itemVersions.push(record(db,office.id,detailKind+'_item',item,snap,String(value.id)));itemValues.push(item);});}catch(e){itemsComplete=false;report.errors.push({kind:detailKind+'_items',id:String(value.id),error:e.message});}
            let id;db.exec('BEGIN IMMEDIATE');try{
              id=record(db,office.id,detailKind,detail.data,detail.snapshot,'',{value:detail.data,items:itemValues,items_complete:itemsComplete});
              for(const itemVersion of itemVersions)db.prepare('INSERT OR IGNORE INTO invoice_archive_record_items(record_id,item_record_id) VALUES(?,?)').run(id,itemVersion);db.exec('COMMIT');
            }catch(error){db.exec('ROLLBACK');throw error;}
            checkCancel();if(mode==='incremental'&&id===prior?.id&&hasPdf(id)){report.pdf_reused++;}
            else if(detail.data.pdf_url){try{const bytes=await pdfDownload(detail.data.pdf_url,{fetchImpl:connection.fetchImpl});storeInvoiceFile(db,{office_id:office.id,record_id:id,kind:'pdf',name:(detail.data.billing_number||detail.data.quote_number||value.id)+'.pdf',bytes},directory);report.pdf_saved++;}catch(e){report.pdf_missing++;report.errors.push({kind:'pdf',id:String(value.id),error:e.message});}}
            else{report.pdf_missing++;report.errors.push({kind:'pdf',id:String(value.id),error:'API応答にPDF URLがありません'});}
            if(!prior)report.inserted++;else if(id!==prior.id)report.revisions++;else report.duplicates++;
            if(prior&&!priorComplete&&itemsComplete&&hasPdf(id))report.repaired++;
            report.received++;

  }
  try{
    const first=await read('office');if(first.data.id!==office.id)throw Error('取得対象の事業者が変わっています');record(db,office.id,'office',first.data,first.snapshot);
    for(const kind of ['partners','items','billings','quotes','sent_histories']){
      checkCancel();report.resources[kind]={status:'running',received:0};checkpoint();
      try{
        const seenDocuments=new Set(),fetched=await pages(kind,['billings','quotes'].includes(kind)?window||{}:{},async(value,snapshot)=>{
          checkCancel();
          if(['billings','quotes'].includes(kind)){
            seenDocuments.add(String(value.id));await document(value,kind==='billings'?'billing':'quote');
          }else{
            record(db,office.id,kind==='partners'?'partner':kind==='items'?'item':'sent_history',value,snapshot);
            if(kind==='partners'){try{await pages('departments',{id:String(value.id)},(department,snap)=>record(db,office.id,'department',department,snap,String(value.id)));}catch(e){report.errors.push({kind:'departments',id:String(value.id),error:e.message});}}
          }
          report.resources[kind].received++;checkpoint();
        });
        let repairChecked=0;
        if(mode==='incremental'&&['billings','quotes'].includes(kind))for(const r of priorDocuments.values()){
          if(r.kind!==(kind==='billings'?'billing':'quote')||complete(r)||seenDocuments.has(r.external_id))continue;
          checkCancel();await document({id:r.external_id},r.kind);repairChecked++;checkpoint();
        }
        report.resources[kind]={...fetched,status:'complete',received:fetched.count,repair_checked:repairChecked};
      }catch(e){report.resources[kind].status='partial';report.errors.push({kind,error:e.message});if(cancel)throw e;}checkpoint();
    }
  }catch(e){report.errors.push({kind:'run',error:e.message});}
  report.status=cancel?'cancelled':report.errors.length?'partial':'api_complete';report.finished_at=now();
  db.prepare('UPDATE invoice_archive_runs SET status=?,finished_at=?,report_json=? WHERE id=?').run(report.status,report.finished_at,JSON.stringify(report),runId);checkpoint();
  try{fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,`run-${runId}-manifest.json`),JSON.stringify(invoiceArchiveManifest(db),null,2),{flag:'wx'});}catch(error){report.manifest_error='補助目録をファイルに出力できませんでした。DBの原本は保持しています';db.prepare('UPDATE invoice_archive_runs SET report_json=? WHERE id=?').run(JSON.stringify(report),runId);}return report;
}
function latest(db,office){return db.prepare(`SELECT r.* FROM invoice_archive_records r WHERE r.id IN (SELECT MAX(id) FROM invoice_archive_records ${office?'WHERE office_id=?':''} GROUP BY office_id,kind,external_id) ORDER BY id DESC`).all(...(office?[office]:[]));}
export function invoiceArchiveState(db,{office,kind,q='',year}={}){
  const rows=latest(db,office),files=db.prepare('SELECT id,office_id,record_id,kind,name,sha256,LENGTH(body) bytes,received_at FROM invoice_archive_files ORDER BY id').all();
  const records=rows.filter(r=>['billing','quote'].includes(r.kind)).map(r=>{const v=JSON.parse(r.value_json);return {id:r.id,office_id:r.office_id,kind:r.kind,external_id:r.external_id,number:v.billing_number||v.quote_number||'',date:v.billing_date||v.quote_date||'',partner:v.partner_name||'',title:v.title||v.document_name||'',total:v.total_price??'',payment_status:v.payment_status||'',sha256:r.content_sha256,created_at:r.created_at,pdf:files.filter(f=>f.record_id===r.id&&f.kind==='pdf'),version_count:db.prepare('SELECT COUNT(*) n FROM invoice_archive_records WHERE office_id=? AND kind=? AND external_id=?').get(r.office_id,r.kind,r.external_id).n};});
  const needle=q.normalize('NFKC').toLowerCase(),filtered=records.filter(r=>(!kind||r.kind===kind)&&(!year||r.date.slice(0,4)===String(year))&&(!needle||[r.number,r.partner,r.title,r.date].join(' ').normalize('NFKC').toLowerCase().includes(needle)));
  const counts=Object.fromEntries(['office','partner','department','item','billing','billing_item','quote','quote_item','sent_history'].map(k=>[k,rows.filter(r=>r.kind===k).length]));
  return {offices:db.prepare('SELECT office_id,MAX(office_name) name FROM invoice_archive_runs GROUP BY office_id').all(),counts,totals:{billing:decimalTotal(records.filter(r=>r.kind==='billing').map(r=>r.total)),quote:decimalTotal(records.filter(r=>r.kind==='quote').map(r=>r.total))},records:filtered,total_records:records.length,filtered_count:filtered.length,files:files.filter(f=>!office||f.office_id===office),runs:db.prepare('SELECT * FROM invoice_archive_runs ORDER BY id DESC LIMIT 20').all().map(r=>({...r,report:JSON.parse(r.report_json),report_json:undefined})),years:[...new Set(records.map(r=>r.date.slice(0,4)).filter(Boolean))].sort().reverse()};
}
export function invoiceArchiveDocument(db,id){
  const row=db.prepare('SELECT * FROM invoice_archive_records WHERE id=?').get(id);if(!row||!['billing','quote'].includes(row.kind))throw Error('保管した帳票が見つかりません');
  return {...row,value:JSON.parse(row.value_json),value_json:undefined,items:db.prepare('SELECT r.value_json FROM invoice_archive_record_items l JOIN invoice_archive_records r ON r.id=l.item_record_id WHERE l.record_id=? ORDER BY r.id').all(row.id).map(r=>JSON.parse(r.value_json)),versions:db.prepare('SELECT id,content_sha256,created_at FROM invoice_archive_records WHERE office_id=? AND kind=? AND external_id=? ORDER BY id DESC').all(row.office_id,row.kind,row.external_id),files:db.prepare('SELECT id,kind,name,sha256,LENGTH(body) bytes FROM invoice_archive_files WHERE record_id=?').all(id)};
}
export function invoiceArchiveManifest(db){return {app:'MoneyOwnMate',created_at:now(),schema:'mf-invoice-archive-v1',records:db.prepare('SELECT id,office_id,kind,external_id,parent_id,snapshot_id,content_sha256,value_json,collection_json,created_at FROM invoice_archive_records ORDER BY id').all().map(r=>({...r,value:JSON.parse(r.value_json),collection:JSON.parse(r.collection_json),value_json:undefined,collection_json:undefined})),item_links:db.prepare('SELECT * FROM invoice_archive_record_items ORDER BY record_id,item_record_id').all(),snapshots:db.prepare('SELECT id,office_id,kind,endpoint,sha256,received_at,CAST(body AS TEXT) original_json FROM invoice_archive_snapshots ORDER BY id').all(),files:db.prepare('SELECT id,office_id,record_id,kind,name,sha256,LENGTH(body) bytes FROM invoice_archive_files ORDER BY id').all().map(f=>({...f,relative_path:hash(f.office_id).slice(0,16)+'/'+f.sha256+'.'+f.kind})),runs:db.prepare('SELECT * FROM invoice_archive_runs ORDER BY id').all(),note:'PDF/CSV/ZIPの実バイト列を含む完全な複製は、全データのSQLiteバックアップとともに保管してください。'};}
