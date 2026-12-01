import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

export const BACKUP_FORMAT='moneyxmate-full-backup-v1';
// Read the versioned format used before the application was renamed.
export const isBackupFormat=value=>[BACKUP_FORMAT,'moneyownmate-full-backup-v1'].includes(value);
export const credentialFiles=['mf-accounting.dpapi','mf-invoice.dpapi'];
const originals=['imports','invoice-archive/files','moneytree-sync','direct-import','exports','reports'];
const appFolders=['src','public','docs','test','scripts','.github'];
const appFiles=['package.json','README.md','LICENSE','THIRD_PARTY_NOTICES.md','.gitignore','MoneyXMate.cmd','start-moneyxmate.ps1','MoneyOwnMate.cmd','start-moneyownmate.ps1','moneyforward.ps1'];
const q=s=>'"'+s.replaceAll('"','""')+'"';
export async function shaFile(file){const hash=createHash('sha256');for await(const bytes of createReadStream(file))hash.update(bytes);return hash.digest('hex');}
export function databaseSummary(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA trusted_schema=OFF');
  if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('帳簿の整合性・参照関係の検査に失敗しました');
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({name})=>({name,count:db.prepare('SELECT COUNT(*) n FROM '+q(name)).get().n}));
  for(const name of ['accounts','source_transactions','journal_entries','journal_lines','audit_log','mcp_snapshots'])if(!tables.some(t=>t.name===name))throw Error('MoneyXMateの帳簿バックアップではありません');
  const count=name=>tables.find(t=>t.name===name)?.count||0;
  return {tables,counts:{sources:count('source_transactions'),journals:count('journal_entries'),history:count('audit_log'),plans:count('planner_scenarios'),rules:count('journal_rules'),invoices:count('invoice_archive_records'),files:count('invoice_archive_files')},integrity:'ok',foreign_keys:'ok'};
 }finally{db.close();}
}
export function safeRelative(file){
 if(typeof file!=='string'||!file||file.includes('\\')||file.includes(':')||file.includes('\0')||file.startsWith('/')||file.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('バックアップ内の保存先が不正です');
 if(file!=='ledger.sqlite'&&!file.startsWith('app/')&&!file.startsWith('originals/work/')&&!credentialFiles.some(n=>file==='connections/'+n))throw Error('バックアップ内に不明な保存先があります');return file;
}
async function regularFile(root,relative){
 const parts=safeRelative(relative).split('/');let file=root;
 for(const part of parts){file=path.join(file,part);const stat=await fs.lstat(file);if(stat.isSymbolicLink())throw Error('リンクを含むバックアップは復元できません');}
 const stat=await fs.stat(file);if(!stat.isFile())throw Error('バックアップのファイルが見つかりません');return {file,stat};
}
async function walk(source,relative,entries,{optional=true}={}){
 let stat;try{stat=await fs.lstat(source);}catch(e){if(optional&&e.code==='ENOENT')return;throw e;}
 if(stat.isSymbolicLink())throw Error('リンクを含む保存元はバックアップできません: '+relative);
 if(stat.isFile()){entries.push({source,file:relative.replaceAll('\\','/'),bytes:stat.size});return;}
 if(!stat.isDirectory())throw Error('保存元の種類を確認してください');
 for(const child of await fs.readdir(source,{withFileTypes:true})){
  // Previously created backups are independent copies, never input data.
  if(child.name==='backups'||child.name==='node_modules'||child.name.endsWith('.tmp'))continue;
  await walk(path.join(source,child.name),path.posix.join(relative,child.name),entries,{optional:false});
 }
}
async function copyVerified(source,target){
 await fs.mkdir(path.dirname(target),{recursive:true});
 const before=await shaFile(source);await fs.copyFile(source,target);
 if(await shaFile(target)!==before||await shaFile(source)!==before)throw Error('コピー中に元ファイルが変わりました。バックアップをやり直してください');
 return {sha256:before,bytes:(await fs.stat(target)).size};
}
export async function verifyFullBackup(directory,{onProgress=()=>{}}={}){
 directory=path.resolve(directory);const root=await fs.lstat(directory);if(!root.isDirectory()||root.isSymbolicLink())throw Error('バックアップフォルダーを確認してください');
 const manifestFile=path.join(directory,'manifest.json');if((await fs.lstat(manifestFile)).isSymbolicLink()||(await fs.stat(manifestFile)).size>20_000_000)throw Error('バックアップの目録が不正です');
 const manifestBytes=await fs.readFile(manifestFile),manifest=JSON.parse(manifestBytes),manifestHash=createHash('sha256').update(manifestBytes).digest('hex');
 if(!isBackupFormat(manifest.format)||manifest.database!=='ledger.sqlite'||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>100000)throw Error('完全バックアップの形式を確認してください');
 const seen=new Set();let bytes=0;
 for(const [i,entry] of manifest.files.entries()){
  safeRelative(entry.file);const key=entry.file.toLowerCase();if(seen.has(key)||!Number.isSafeInteger(entry.bytes)||entry.bytes<0||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('バックアップの目録が不正です');seen.add(key);
  const {file,stat}=await regularFile(directory,entry.file);if(stat.size!==entry.bytes||await shaFile(file)!==entry.sha256)throw Error('バックアップが破損または変更されています: '+entry.file);
  bytes+=entry.bytes;onProgress({stage:'バックアップの全ファイルを検証中',done:i+1,total:manifest.files.length,bytes});
 }
 if(!seen.has('ledger.sqlite')||bytes!==manifest.total_bytes)throw Error('バックアップの合計・帳簿ファイルが一致しません');
 const summary=databaseSummary(path.join(directory,'ledger.sqlite'));
 if(manifest.tables&&JSON.stringify(summary.tables)!==JSON.stringify(manifest.tables))throw Error('帳簿の件数がバックアップ目録と一致しません');
 return {directory,manifest,manifest_hash:manifestHash,summary,verified_at:new Date().toISOString()};
}
export async function createFullBackup({db,root,dataRoot,credentialDirectory,destinationRoot,context,includeConnections=true,onProgress=()=>{}}){
 const entries=[];for(const folder of appFolders)await walk(path.join(root,folder),'app/'+folder,entries);for(const file of appFiles)await walk(path.join(root,file),'app/'+file,entries);
 for(const folder of originals)await walk(path.join(dataRoot,folder),'originals/work/'+folder,entries);
 for(const e of await fs.readdir(dataRoot,{withFileTypes:true}))if(e.isFile()&&/\.(?:mjs|js|json|csv|xlsx|txt|sql)$/i.test(e.name))await walk(path.join(dataRoot,e.name),'originals/work/'+e.name,entries);
 if(includeConnections)for(const name of credentialFiles)await walk(path.join(credentialDirectory,name),'connections/'+name,entries);
 const dbFile=db.prepare('PRAGMA database_list').get().file,dbBytes=dbFile?(await fs.stat(dbFile)).size:0;
 await fs.mkdir(destinationRoot,{recursive:true});const available=await fs.statfs(destinationRoot,{bigint:true}),needed=BigInt(Math.ceil((dbBytes+entries.reduce((s,e)=>s+e.bytes,0))*1.2))+64n*1024n*1024n;
 if(available.bavail*available.bsize<needed)throw Error('バックアップ先の空き容量が足りません');
 const stamp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date()).replace(/\D/g,''),directory=path.join(destinationRoot,stamp+'-'+randomUUID().slice(0,8));
 await fs.mkdir(directory);onProgress({stage:'帳簿・原本・PDFの整合した複製を作成中',done:0,total:entries.length+1});
 const ledger=path.join(directory,'ledger.sqlite');db.prepare('VACUUM INTO ?').run(ledger);const summary=databaseSummary(ledger),files=[{file:'ledger.sqlite',bytes:(await fs.stat(ledger)).size,sha256:await shaFile(ledger)}];
 for(const [i,entry] of entries.entries()){
  files.push({file:entry.file,...await copyVerified(entry.source,path.join(directory,entry.file))});onProgress({stage:'原本・アプリ・暗号化した接続情報を保管中',done:i+2,total:entries.length+1});
 }
 const manifest={format:BACKUP_FORMAT,created_at:new Date().toISOString(),timezone:'Asia/Tokyo',database:'ledger.sqlite',context:context?{mode:context.mode,label:context.label}:undefined,tables:summary.tables,files,total_bytes:files.reduce((s,e)=>s+e.bytes,0),note:'接続情報は暗号化したまま保管。同じWindowsユーザー用。アプリ本体は参照用コピー。復元時は現在のアプリを使用します。'};
 await fs.writeFile(path.join(directory,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
 const verified=await verifyFullBackup(directory,{onProgress});await fs.writeFile(path.join(directory,'verification.json'),JSON.stringify({verified_at:verified.verified_at,manifest_hash:verified.manifest_hash,summary:verified.summary},null,2));return verified;
}
export async function stageBackup(verified,destination,{onProgress=()=>{}}={}){
 await fs.mkdir(destination,{recursive:false});
 for(const [i,entry]of verified.manifest.files.entries()){
  let rel;if(entry.file==='ledger.sqlite')rel='ledger.sqlite';else if(entry.file.startsWith('originals/work/'))rel=entry.file.slice('originals/work/'.length);else continue;
  const {file}=await regularFile(verified.directory,entry.file),target=path.join(destination,rel),copy=await copyVerified(file,target);if(copy.sha256!==entry.sha256||copy.bytes!==entry.bytes)throw Error('復元する複製の検証に失敗しました');
  onProgress({stage:'別の保存先へ復元・照合中',done:i+1,total:verified.manifest.files.length});
 }
 const summary=databaseSummary(path.join(destination,'ledger.sqlite'));if(JSON.stringify(summary.tables)!==JSON.stringify(verified.summary.tables))throw Error('復元した帳簿の件数が一致しません');return summary;
}
