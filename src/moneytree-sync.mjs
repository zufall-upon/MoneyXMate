import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {connectCodexMoneytree,findCodexExecutable,MoneytreeBridgeError} from './codex-moneytree.mjs';
import {validateMoneytreePages,importMoneytreePages,importMoneytreeAccounts,isCalendarDate} from './mcp-history.mjs';
import {validInvestmentAccounts} from './investment-history.mjs';
import {dailyImportState} from './daily-import.mjs';
import {backupLedger} from './books.mjs';

const now=()=>new Date().toISOString();
const shift=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const digest=s=>createHash('sha256').update(s).digest('hex');
export function ensureMoneytreeSync(db){db.exec(`
 CREATE TABLE IF NOT EXISTS moneytree_sync_runs(
  id INTEGER PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,trigger TEXT NOT NULL,
  status TEXT NOT NULL,from_date TEXT NOT NULL,to_date TEXT NOT NULL,stage TEXT NOT NULL,
  started_at TEXT NOT NULL,finished_at TEXT,error_code TEXT,error TEXT,report_json TEXT NOT NULL DEFAULT '{}'
 );
 CREATE TABLE IF NOT EXISTS moneytree_sync_responses(
  id INTEGER PRIMARY KEY,run_id INTEGER NOT NULL REFERENCES moneytree_sync_runs(id),
  method TEXT NOT NULL,request_json TEXT NOT NULL,payload_json TEXT NOT NULL,sha256 TEXT NOT NULL,retrieved_at TEXT NOT NULL
 );
 CREATE TRIGGER IF NOT EXISTS moneytree_sync_response_no_update BEFORE UPDATE ON moneytree_sync_responses BEGIN SELECT RAISE(ABORT,'取得原本は変更できません'); END;
 CREATE TRIGGER IF NOT EXISTS moneytree_sync_response_no_delete BEFORE DELETE ON moneytree_sync_responses BEGIN SELECT RAISE(ABORT,'取得原本は削除できません'); END;
 `);}

export function moneytreeSyncRange(db,today){
 if(!isCalendarDate(today))throw Error('集計日を確認してください');
 const last=db.prepare("SELECT to_date FROM moneytree_sync_runs WHERE status='complete' ORDER BY id DESC LIMIT 1").get()?.to_date||db.prepare("SELECT MAX(occurred_on) d FROM source_transactions WHERE source='moneytree-mcp'").get().d;
 if(last&&(!isCalendarDate(last)||last>today))throw Error('前回の取込日を確認してください');const from=last?shift(last,-7):today.slice(0,4)+'-01-01';if(from<shift(today,-400))throw Error('差分取得の開始日が古いため、取得期間を確認してください');
 const chunks=[];for(let d=from;d<=today;){const end=shift(d,2)<today?shift(d,2):today;chunks.push({start_date:d,end_date:end,locale:'ja'});d=shift(end,1);}return {from,to:today,chunks};
}

function update(db,id,values){const keys=Object.keys(values);db.prepare('UPDATE moneytree_sync_runs SET '+keys.map(k=>k+'=?').join(',')+' WHERE id=?').run(...keys.map(k=>values[k]),id);}
export function moneytreeSyncRun(db,id){const r=id?db.prepare('SELECT * FROM moneytree_sync_runs WHERE id=?').get(id):db.prepare('SELECT * FROM moneytree_sync_runs ORDER BY id DESC LIMIT 1').get();if(!r)return null;return {...r,report:JSON.parse(r.report_json),report_json:undefined,request_key:undefined};}

export async function collectMoneytreeSync(db,id,{connect=connectCodexMoneytree,executable,cwd=process.cwd(),directory='work/moneytree-sync',backup=backupLedger,timeoutMs=300000}={}){
 const run=moneytreeSyncRun(db,id),plan=moneytreeSyncRangeForRun(run),report={chunks:[],received:0};let client,expired=false;
 const save=stage=>update(db,id,{stage,report_json:JSON.stringify(report)});
 const timer=setTimeout(()=>{expired=true;client?.close();},timeoutMs);timer.unref?.();
 const original=(method,request,payload)=>{const raw=JSON.stringify(payload??null);return Number(db.prepare('INSERT INTO moneytree_sync_responses(run_id,method,request_json,payload_json,sha256,retrieved_at) VALUES(?,?,?,?,?,?)').run(id,method,JSON.stringify(request),raw,digest(raw),now()).lastInsertRowid);};
 try{
  save('ChatGPTのMoneytree接続を確認中');client=await connect({cwd,executable});if(expired)throw new MoneytreeBridgeError('timeout','取得が時間内に完了しませんでした。もう一度更新してください');
  const read=async(method,args)=>{for(let attempt=0;attempt<2;attempt++){try{const r=await client.read(method,args),response_id=original(method,args,r);if(r?.isError)throw new MoneytreeBridgeError('tool_error','Moneytreeからデータを取得できませんでした。ChatGPTの接続状態を確認して再実行してください');return {result:r,response_id};}catch(error){if(expired||attempt===1||!['tool_error','rpc_error','timeout'].includes(error.code))throw error;}}};
  const pages=[];
  for(let i=0;i<plan.chunks.length;i++){
   const args=plan.chunks[i];save('明細を取得中 '+(i+1)+' / '+plan.chunks.length);
   const {result,response_id}=await read('moneytree.show-transactions',args),page=result.structuredContent?.data;
   if(!page||page.startDate!==args.start_date||page.endDate!==args.end_date||page.accountNumbers!=null||page.limit!=null)throw new MoneytreeBridgeError('range_mismatch','Moneytreeの取得範囲や絞り込みが予定と異なります。結果は集計せず保留しました');
   pages.push(page);report.chunks.push({from:args.start_date,to:args.end_date,count:page.totalCount,response_id});
  }
  save('口座残高を取得中');const account=await read('moneytree.show-accounts',{locale:'ja'}),accounts=account.result.structuredContent?.data;
  report.accounts_response_id=account.response_id;
  try{validateMoneytreePages(pages);}catch(error){throw new MoneytreeBridgeError('invalid_transactions',error.message);}
  if(!validInvestmentAccounts(accounts))throw new MoneytreeBridgeError('invalid_accounts','Moneytree口座残高の件数・通貨・金額を確認できません。結果は集計せず保留しました');
  const seen=new Set();for(const page of pages)for(const r of page.transactions){const key=r.account_id+':'+r.id;if(seen.has(key))throw new MoneytreeBridgeError('duplicate_response','取得結果の複数期間に同じ取引IDがあります。結果は集計せず保留しました');seen.add(key);}report.received=seen.size;
  if(expired)throw new MoneytreeBridgeError('timeout','取得が時間内に完了しませんでした。もう一度更新してください');
  save('保存前のバックアップを作成中');const copy=backup(db,path.join(directory,'backups'));report.backup_sha256=copy.manifest.sha256;
  save('明細を保存・重複照合・検算中');report.transactions=importMoneytreePages(db,pages);save('口座残高を保存・検算中');
  if(report.transactions.verification?.error_count>0||report.transactions.verification?.status==='failed')throw new MoneytreeBridgeError('verification_failed','保存した明細の自動検算に不一致または未完了があります。検算結果を確認してください');
  report.accounts=importMoneytreeAccounts(db,accounts);
  if(report.accounts.verification?.error_count>0||report.accounts.verification?.status==='failed')throw new MoneytreeBridgeError('verification_failed','保存した口座残高の自動検算に不一致または未完了があります。検算結果を確認してください');
  report.verification=report.accounts.verification;report.inserted=report.transactions.inserted;report.duplicates=report.transactions.duplicates;report.description_updates=report.transactions.description_updates;report.automatic_purchases=report.transactions.automatic_purchases;
  update(db,id,{status:'complete',stage:'取得・保存・自動検算が完了',finished_at:now(),report_json:JSON.stringify(report)});
 }catch(error){const setup=['not_connected','not_installed','requires_confirmation','unsupported_tools'].includes(error.code);update(db,id,{status:setup?'needs_setup':'failed',stage:setup?'ChatGPTの接続は任意です':report.transactions?'保存した明細があります。結果を確認して再実行できます':'取得を完了できませんでした',finished_at:now(),error_code:error.code||'sync_failed',error:error instanceof MoneytreeBridgeError?error.message:'取得・保存を完了できませんでした。取得原本は保持しています。もう一度更新してください',report_json:JSON.stringify(report)});}
 finally{clearTimeout(timer);client?.close();}
 return moneytreeSyncRun(db,id);
}
function moneytreeSyncRangeForRun(run){const chunks=[];for(let d=run.from_date;d<=run.to_date;){const end=shift(d,2)<run.to_date?shift(d,2):run.to_date;chunks.push({start_date:d,end_date:end,locale:'ja'});d=shift(end,1);}return {chunks};}

export function moneytreeSyncController(db,{body,json,resolveExecutable=findCodexExecutable,connect=connectCodexMoneytree,directory='work/moneytree-sync',backup=backupLedger,today=()=>dailyImportState(db).today}={}){
 ensureMoneytreeSync(db);db.prepare("UPDATE moneytree_sync_runs SET status='interrupted',stage='前回の取得が中断されています。再実行できます',finished_at=?,error_code='interrupted',error='アプリが終了したため取得を中断しました。保存済み原本は保持しています' WHERE status='running'").run(now());let busy=false,active=null;
 const state=async id=>({running:busy,bridge:{available:!!await resolveExecutable()},job:moneytreeSyncRun(db,id),last_success:db.prepare("SELECT id,from_date,to_date,finished_at FROM moneytree_sync_runs WHERE status='complete' ORDER BY id DESC LIMIT 1").get()||null});
 async function begin(input){
  if(Object.keys(input).some(k=>!['request_key','trigger'].includes(k))||typeof input.request_key!=='string'||!/^[-a-zA-Z0-9_]{8,100}$/.test(input.request_key)||!['manual','scheduled'].includes(input.trigger||'manual'))throw Error('更新の依頼を確認してください');
  const executable=await resolveExecutable();if(!executable)return {code:200,started:false,job:{status:'needs_setup',stage:'ChatGPT経由は未設定です',error:'詳細取り込みでClaude連携またはCSV・JSONを利用できます。',report:{}}};
  const prior=db.prepare('SELECT id FROM moneytree_sync_runs WHERE request_key=?').get(input.request_key);if(prior)return {code:200,started:false,job:moneytreeSyncRun(db,prior.id),promise:busy&&moneytreeSyncRun(db)?.id===prior.id?active:null};
  if(busy)return {code:409,started:false,job:moneytreeSyncRun(db),promise:active};
  const range=moneytreeSyncRange(db,today()),id=Number(db.prepare("INSERT INTO moneytree_sync_runs(request_key,trigger,status,from_date,to_date,stage,started_at) VALUES(?,?,'running',?,?,'取得を開始しています',?)").run(input.request_key,input.trigger||'manual',range.from,range.to,now()).lastInsertRowid);
  busy=true;active=collectMoneytreeSync(db,id,{connect,executable,directory,backup}).catch(()=>{try{update(db,id,{status:'failed',stage:'取得を完了できませんでした',finished_at:now(),error_code:'unexpected_failure',error:'取得処理が中断されました。もう一度更新してください'});}catch{}return moneytreeSyncRun(db,id);}).finally(()=>{busy=false;});return {code:202,started:true,job:moneytreeSyncRun(db,id),promise:active};
 }
 const handle=async(req,res,u)=>{
  if(!u.pathname.startsWith('/api/moneytree-sync'))return false;
  try{
   if(req.method==='GET'&&u.pathname==='/api/moneytree-sync'){const value=u.searchParams.get('id');if(value!==null&&!/^[1-9]\d{0,9}$/.test(value))throw Error('取得履歴を確認してください');const result=await state(value===null?undefined:Number(value));if(value!==null&&!result.job){json(res,404,{error:'取得履歴が見つかりません'});return true;}json(res,200,result);return true;}
   if(req.method==='POST'&&u.pathname==='/api/moneytree-sync/start'){
    if(!req.headers['content-type']?.startsWith('application/json'))throw Error('日々の取り込み画面から実行してください');
    const result=await begin(JSON.parse((await body(req)).toString('utf8')));json(res,result.code,{started:result.started,job:result.job,...(result.code===409?{error:'Moneytreeを取得中です。進行中の結果を表示します'}:{})});return true;
   }
   const original=u.pathname.match(/^\/api\/moneytree-sync\/response\/(\d+)$/);
   if(req.method==='GET'&&original){const r=db.prepare('SELECT payload_json,sha256 FROM moneytree_sync_responses WHERE id=?').get(Number(original[1]));if(!r){json(res,404,{error:'取得原本が見つかりません'});return true;}res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-source-sha256':r.sha256});res.end(r.payload_json);return true;}
   json(res,404,{error:'取得操作が見つかりません'});return true;
  }catch(error){json(res,400,{error:error instanceof MoneytreeBridgeError?error.message:error.message||'更新の依頼を確認してください'});return true;}
 };
 handle.isRunning=()=>busy;handle.runLatest=async(trigger='manual')=>{const result=await begin({request_key:'cloud-'+randomUUID(),trigger});return result.promise||result.job;};handle.state=state;return handle;
}
