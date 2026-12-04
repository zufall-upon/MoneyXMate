import {seedDemo} from './demo-data.mjs';
import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';import {spawn} from 'node:child_process';
import {applicationSettings,saveApplicationSettings} from './application-settings.mjs';
import {openLedger} from './db.mjs';
import {BACKUP_FORMAT,isBackupFormat,createFullBackup,verifyFullBackup,stageBackup,databaseSummary,shaFile,credentialFiles} from './data-backup.mjs';
const atomic=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2));fs.renameSync(tmp,file);};
const contains=(root,file)=>{const relative=path.relative(path.resolve(root),path.resolve(file));return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
const backupId=directory=>createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex').slice(0,24);
export function selectedLedgerFile(baseFile,home=path.join(path.dirname(path.resolve(baseFile)),'data-management')){return fs.existsSync(path.join(home,'active.json'))?readDataContext(baseFile,home).file:path.resolve(baseFile);}
function portablePointer(context,baseFile){
 const anchored={...context};
 if(contains(path.dirname(baseFile),context.file))anchored.relative_file=path.relative(path.dirname(baseFile),context.file);
 else delete anchored.relative_file;
 if(context.return_to)anchored.return_to=portablePointer(context.return_to,baseFile);
 return anchored;
}
export function readDataContext(baseFile,home){
 const initial={id:randomUUID(),file:path.resolve(baseFile),mode:'normal',label:'通常の帳簿'},pointer=path.join(home,'active.json');let context;
 try{context=JSON.parse(fs.readFileSync(pointer,'utf8'));}catch(e){if(e.code!=='ENOENT')throw Error('使用する帳簿の記録を確認してください');if(!fs.existsSync(baseFile))throw Error('使用する帳簿が見つかりません。空の帳簿へ自動では切り替えません');context=initial;atomic(pointer,context);}
 const valid=c=>c&&typeof c.id==='string'&&['normal','test'].includes(c.mode)&&typeof c.file==='string'&&(path.resolve(c.file)===path.resolve(baseFile)||path.basename(c.file)==='ledger.sqlite'&&contains(path.join(home,'datasets'),c.file));
 const recorded=JSON.stringify(context);
 function locate(c){
  if(c?.relative_file!=null){
   const rel=c.relative_file;
   if(typeof rel!=='string'||path.isAbsolute(rel)||rel.includes(':')||rel.split(/[\\/]/).includes('..'))throw Error('帳簿の相対パスを確認してください');
   c.file=path.resolve(path.dirname(baseFile),rel);
  }
  if(!valid(c)||!fs.existsSync(c.file))throw Error('使用する帳簿が見つかりません。空の帳簿へ自動では切り替えません');
  if(c.return_to)locate(c.return_to);
 }
 locate(context);
 context=portablePointer(context,baseFile);
 if(JSON.stringify(context)!==recorded)atomic(pointer,context);
 return context;
}
export function dataManager({root,home,baseFile,credentialDirectory,getRuntime,getContext,activate,drain=async()=>{},json,body}){
 const backupRoot=path.join(path.dirname(baseFile),'full-backups'),catalogFile=path.join(home,'catalog.json'),jobFile=path.join(home,'last-job.json'),previews=new Map();let job=null;
 try{job=JSON.parse(fs.readFileSync(jobFile,'utf8'));if(job.result?.preview)delete job.result.preview;if(job.status==='running'){job={...job,status:'interrupted',stage:'処理が中断されました。元の帳簿は保持しています。もう一度確認してください'};atomic(jobFile,job);}}catch(e){if(e.code!=='ENOENT')throw e;}
 let catalog=[];try{catalog=JSON.parse(fs.readFileSync(catalogFile,'utf8'));if(!Array.isArray(catalog))throw Error();}catch(e){if(e.code!=='ENOENT')throw Error('バックアップ一覧の記録を確認してください');}
 const busy=()=>job?.status==='running';
 const saveJob=()=>atomic(jobFile,job);let lastProgress=0;
 const progress=p=>{Object.assign(job,p);if(Date.now()-lastProgress>400){saveJob();lastProgress=Date.now();}};
 const register=directory=>{directory=path.resolve(directory);if(!catalog.includes(directory)){catalog.push(directory);atomic(catalogFile,catalog);}};
 async function list(){
  const directories=new Set(catalog);try{for(const e of await fsp.readdir(backupRoot,{withFileTypes:true}))if(e.isDirectory())directories.add(path.join(backupRoot,e.name));}catch(e){if(e.code!=='ENOENT')throw e;}
  const rows=[];for(const directory of directories){try{const m=JSON.parse(await fsp.readFile(path.join(directory,'manifest.json'),'utf8'));if(!isBackupFormat(m.format))continue;let verification;try{verification=JSON.parse(await fsp.readFile(path.join(directory,'verification.json'),'utf8'));}catch{}rows.push({id:backupId(directory),directory,created_at:m.created_at,bytes:m.total_bytes,files:m.files.length,context:m.context||null,verified_at:verification?.verified_at||null});}catch{}}
  return rows.sort((a,b)=>b.created_at.localeCompare(a.created_at));
 }
 async function backup(destinationRoot=backupRoot,{includeConnections=!applicationSettings(getRuntime().db).demo}={}){const runtime=getRuntime(),verified=await createFullBackup({db:runtime.db,root,dataRoot:runtime.dataRoot,credentialDirectory,destinationRoot,includeConnections,context:getContext(),onProgress:progress});register(verified.directory);return verified;}
 function publicPreview(verified,kind='full'){
  const token=randomUUID();previews.set(token,{...verified,kind,context_id:getContext().id,expires:Date.now()+30*60*1000});return {token,kind,directory:verified.directory,context:verified.manifest.context||null,created_at:verified.manifest.created_at,bytes:verified.manifest.total_bytes,files:verified.manifest.files.length,summary:verified.summary,connections:verified.manifest.files.filter(f=>f.file.startsWith('connections/')).length,verified_at:verified.verified_at};
 }
 async function inspect(input){
  let directory=input.path;if(input.id){const row=(await list()).find(r=>r.id===input.id);if(!row)throw Error('バックアップを選択し直してください');directory=row.directory;}
  if(typeof directory!=='string'||directory.length>2000||!path.isAbsolute(directory))throw Error('バックアップフォルダー、または帳簿SQLiteの絶対パスを指定してください');directory=path.resolve(directory);
  if((await fsp.lstat(directory)).isSymbolicLink())throw Error('リンク先の帳簿は復元できません');
  if((await fsp.stat(directory)).isFile()){
   if(!/\.sqlite$/i.test(directory)||directory===path.resolve(getContext().file))throw Error('バックアップしたSQLiteファイルを指定してください');
   const sha256=await shaFile(directory),summary=databaseSummary(directory);if(await shaFile(directory)!==sha256)throw Error('確認中にファイルが変更されました');
   const verified={directory:path.dirname(directory),source_file:directory,manifest_hash:sha256,summary,verified_at:new Date().toISOString(),manifest:{created_at:(await fsp.stat(directory)).mtime.toISOString(),total_bytes:(await fsp.stat(directory)).size,files:[{file:'ledger.sqlite',sha256,bytes:(await fsp.stat(directory)).size}]}};return publicPreview(verified,'sqlite');
  }
  const verified=await verifyFullBackup(directory,{onProgress:progress});register(directory);return publicPreview(verified);
 }
 async function restoreConnections(verified){
  const prior=new Map();await fsp.mkdir(credentialDirectory,{recursive:true});
  const rollback=async()=>{for(const [file,bytes]of prior){if(bytes===null)await fsp.unlink(file).catch(e=>{if(e.code!=='ENOENT')throw e;});else await fsp.writeFile(file,bytes);}};
  try{for(const name of credentialFiles){if(!verified.manifest.files.some(f=>f.file==='connections/'+name))continue;const target=path.join(credentialDirectory,name);try{prior.set(target,await fsp.readFile(target));}catch(e){if(e.code!=='ENOENT')throw e;prior.set(target,null);}
    const bytes=await fsp.readFile(path.join(verified.directory,'connections',name)),value=JSON.parse(bytes);if(value.format!=='dpapi-current-user-v1'||typeof value.data!=='string'||bytes.length>131072)throw Error('暗号化した接続情報の形式を確認してください');
    const tmp=target+'.'+randomUUID()+'.tmp';await fsp.writeFile(tmp,bytes,{flag:'wx',mode:0o600});await fsp.rename(tmp,target);
   }return rollback;
  }catch(e){await rollback();throw e;}
 }
 async function work(kind,input){
  await drain();await getRuntime().ready;if(getRuntime().busy())throw Error('取り込み・接続処理中です。完了してから実行してください');
  if(kind==='backup'){
   let destination=input.destination||backupRoot;if(typeof destination!=='string'||!path.isAbsolute(destination))throw Error('保存先は絶対パスで指定してください');
   for(const folder of ['src','public','docs','test',...['imports','invoice-archive','moneytree-sync','direct-import','exports','reports'].map(f=>path.relative(root,path.join(getRuntime().dataRoot,f)))])if(contains(path.resolve(root,folder),destination))throw Error('保存元の中にはバックアップを作成できません');
   const verified=await backup(destination);return {backup:publicPreview(verified),message:'全データを保存し、全ファイルと帳簿の整合性を検証しました'};
  }
  if(kind==='verify')return {preview:await inspect(input),message:'検証OK。内容を確認して復元できます'};
  if(!input.confirm)throw Error('確認画面で内容を確認してから実行してください');
  if(kind==='return'&&getContext().mode!=='test')throw Error('現在はテスト用データではありません');
  if(['test','demo'].includes(kind)&&getContext().mode==='test')throw Error('現在はテスト用データです。先に元の帳簿へ戻ってください');
  let verified,prior=getContext();
  if(kind==='restore'){
   const preview=previews.get(input.token);if(!preview||preview.expires<Date.now()||preview.context_id!==prior.id)throw Error('バックアップをもう一度検証してください');
   if(preview.kind==='full'){verified=await verifyFullBackup(preview.directory,{onProgress:progress});if(verified.manifest_hash!==preview.manifest_hash)throw Error('確認後にバックアップが変更されました');}
   else{if(await shaFile(preview.source_file)!==preview.manifest_hash)throw Error('確認後に帳簿ファイルが変更されました');verified=preview;databaseSummary(preview.source_file);}
  }
  const guard=await backup(backupRoot,{includeConnections:kind!=='demo'&&!applicationSettings(getRuntime().db).demo});progress({stage:'現在のデータを完全バックアップで確保済み。切り替えを準備中',done:0,total:0});
  if(kind==='return'){
   if(!prior.return_to||!fs.existsSync(prior.return_to.file))throw Error('戻す帳簿が見つかりません');databaseSummary(prior.return_to.file);const next={...prior.return_to,id:randomUUID()};await activate(next);return {context:next,guard:guard.directory,message:'テスト結果を保管し、元の帳簿へ戻りました'};
  }
  const folder=path.join(home,'datasets',randomUUID());await fsp.mkdir(path.dirname(folder),{recursive:true});let summary;
  if(['test','demo'].includes(kind)){await fsp.mkdir(folder);const empty=openLedger(path.join(folder,'ledger.sqlite'));if(kind==='demo')seedDemo(empty);else{const settings=applicationSettings(getRuntime().db);if(settings.setup_complete&&!settings.demo)saveApplicationSettings(empty,{...settings,expected_version:0,reason:'再取り込みテストへ、本人が保存した開始日・用途ルール・集計範囲を引き継ぐ'});}empty.close();summary=databaseSummary(path.join(folder,'ledger.sqlite'));}
  else if(verified.source_file){await fsp.mkdir(folder);const target=path.join(folder,'ledger.sqlite');await fsp.copyFile(verified.source_file,target);if(await shaFile(target)!==verified.manifest_hash)throw Error('復元する帳簿の照合に失敗しました');summary=databaseSummary(target);}
  else summary=await stageBackup(verified,folder,{onProgress:progress});
  const next={id:randomUUID(),file:path.join(folder,'ledger.sqlite'),mode:['test','demo'].includes(kind)?'test':'normal',label:kind==='demo'?'架空データのデモ':kind==='test'?'再取り込みテスト':'復元した帳簿',...(kind==='demo'?{demo:true}:{}),...(['test','demo'].includes(kind)?{return_to:prior}:prior.mode==='test'?{mode:'test',return_to:prior.return_to}:{}),guard_backup:guard.directory};
  let undoConnections;try{if(input.restore_connections&&verified&&!verified.source_file)undoConnections=await restoreConnections(verified);await activate(next,{rollback:undoConnections});}catch(e){await undoConnections?.();throw e;}
  previews.clear();return {context:next,summary,guard:guard.directory,message:kind==='demo'?'架空データのデモを開きました。外部連携は無効です':kind==='test'?'空のテスト用データを開きました。元の帳簿は変更していません':'復元OK。元明細・仕訳・設定・履歴を照合して切り替えました'};
 }
 function start(kind,input){
  if(busy())throw Error('バックアップ・復元の処理中です');if(!['backup','verify','restore','test','demo','return'].includes(kind))throw Error('操作を確認してください');
  job={id:randomUUID(),kind,status:'running',started_at:new Date().toISOString(),stage:'準備中',done:0,total:0};saveJob();
  setImmediate(()=>{work(kind,input).then(result=>{job={...job,status:'complete',finished_at:new Date().toISOString(),stage:result.message,result};saveJob();}).catch(e=>{job={...job,status:'failed',finished_at:new Date().toISOString(),stage:e.message,error:e.message};saveJob();});});return job;
 }
 const handle=async(req,res,u)=>{
  if(!u.pathname.startsWith('/api/data-management'))return false;
  try{
   if(req.method==='GET'&&u.pathname==='/api/data-management/context'){json(res,200,getContext());return true;}
   if(req.method==='GET'&&u.pathname==='/api/data-management'){json(res,200,{context:getContext(),busy:busy(),job,backups:await list(),default_destination:backupRoot,connections_note:'接続情報は暗号化して保管します。同じWindowsユーザーで復元できます。認可の期限が切れている場合は再接続が必要です。'});return true;}
   if(req.method==='POST'){
    if(!req.headers['content-type']?.startsWith('application/json'))throw Error('バックアップ・復元画面から実行してください');const input=JSON.parse((await body(req,10000)).toString('utf8'));
    if(input.context_id!==getContext().id)throw Error('使用するデータが変わりました。画面を再読み込みしてください');
    const kind=u.pathname.split('/').pop();if(kind==='open-folder'){
     const selected=(await list()).find(b=>b.id===input.id);if(!selected)throw Error('バックアップを選択してください');if(process.platform!=='win32')throw Error('表示された保存先を開いてください');const child=spawn('explorer.exe',[selected.directory],{windowsHide:true,shell:false,stdio:'ignore'});child.on('error',()=>{});child.unref();json(res,200,{opened:true});return true;
    }
    json(res,202,{job:start(kind,input)});return true;
   }
   json(res,404,{error:'操作が見つかりません'});return true;
  }catch(e){json(res,busy()?409:400,{error:e.message});return true;}
 };
 return {handle,busy,contextFile:path.join(home,'active.json'),persist:context=>atomic(path.join(home,'active.json'),portablePointer(context,baseFile)),start,getJob:()=>job};
}
