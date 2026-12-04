import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const packageRoot=fileURLToPath(new URL('../',import.meta.url));
const forbiddenParts=new Set(['.git','work','credentials','runtime','node_modules','.codex','.agents','release']);
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function validateReleasePaths(files){
 if(!Array.isArray(files)||!files.length)throw Error('配布対象のファイルがありません');
 const seen=new Set();
 for(const file of files){
  const parts=String(file).split('/');
  if(typeof file!=='string'||!file||file.includes('\\')||file.includes(':')||parts.some(p=>!p||p==='.'||p==='..'||forbiddenParts.has(p))||parts.some(p=>/^\.env(?:\.|$)/.test(p))||/\.(?:sqlite(?:-.+)?|db|dpapi|pfx|p12|pem|key|xlsx|xls|csv|pdf|bak|log)$/i.test(file))throw Error('配布対象外のファイルです: '+file);
  if(seen.has(file.toLowerCase()))throw Error('配布ファイル名が重複しています: '+file);seen.add(file.toLowerCase());
 }
 return files;
}
export function releaseSourceFiles(root){
 const files=execFileSync('git',['-c','safe.directory='+root,'ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);validateReleasePaths(files);
 for(const file of files)if(!fs.lstatSync(path.join(root,file)).isFile())throw Error('リンクや通常ファイル以外は配布しません: '+file);
 return files;
}
export function buildWindowsRelease({root=packageRoot,runtimeDirectory=path.dirname(process.execPath),outputDirectory=path.join(root,'release')}={}){
 if(process.platform!=='win32')throw Error('Windows配布ZIPはWindowsで作成してください');
 root=path.resolve(root);outputDirectory=path.resolve(outputDirectory);
 const git=args=>execFileSync('git',['-c','safe.directory='+root,...args],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(git(['status','--porcelain']))throw Error('配布元の変更を検査・コミットしてから作成してください');
 const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')),tag='v'+pkg.version;
 if(process.env.GITHUB_REF_TYPE==='tag'&&process.env.GITHUB_REF_NAME!==tag)throw Error('タグとアプリの版が一致しません');
 const runtime=path.resolve(runtimeDirectory),node=path.join(runtime,'node.exe'),license=path.join(runtime,'LICENSE');
 for(const file of [node,license])if(!fs.lstatSync(file).isFile())throw Error('Node.js本体とLICENSEを用意してください');
 const probe=JSON.parse(execFileSync(node,['--experimental-sqlite','--input-type=module','-e',"import {DatabaseSync} from 'node:sqlite';new DatabaseSync(':memory:').close();console.log(JSON.stringify({version:process.version,platform:process.platform,arch:process.arch}))"],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
 if(probe.platform!=='win32'||probe.arch!=='x64')throw Error('Windows x64のNode.jsが必要です');
 const files=releaseSourceFiles(root),commit=git(['rev-parse','HEAD']),zip=path.join(outputDirectory,'MoneyXMate-'+pkg.version+'-win-x64.zip');
 const exe=path.join(outputDirectory,'MoneyXMate.exe');
 if(fs.existsSync(zip)||fs.existsSync(exe))throw Error('配布物が既にあります。別の出力先を指定してください');
 fs.mkdirSync(outputDirectory,{recursive:true});const stage=fs.mkdtempSync(path.join(outputDirectory,'.stage-')),app=path.join(stage,'MoneyXMate');
 try{
  for(const file of files){const target=path.join(app,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(root,file),target);}
  fs.mkdirSync(path.join(app,'runtime'));fs.copyFileSync(node,path.join(app,'runtime','node.exe'));fs.copyFileSync(license,path.join(app,'runtime','LICENSE'));
  const manifest={app:'MoneyXMate',version:pkg.version,target:'win32-x64',source_commit:commit,node_version:probe.version,node_sha256:hash(node),node_license_sha256:hash(license),files:files.map(file=>({file,sha256:hash(path.join(app,file))}))};
  fs.writeFileSync(path.join(app,'RELEASE.json'),JSON.stringify(manifest,null,2));
  fs.writeFileSync(path.join(app,'START-HERE.txt'),'\uFEFFMoneyXMate '+pkg.version+'\r\n\r\nZIP全体を任意のフォルダーへ展開し、MoneyXMate.cmd を開いてください。Node.jsの追加インストールは不要です。\r\n初回は記帳開始日を設定するか、架空データで試せます。\r\n帳簿・認証情報・旧Git履歴は同梱していません。\r\n利用中のフォルダーへ展開する場合は、先に画面から完全バックアップを確保してください。\r\n開発版のため、対応範囲・既知の制限はREADMEとdocs/limitations.mdを確認してください。\r\n');
  const ps="Add-Type -AssemblyName System.IO.Compression.FileSystem; $p=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))); [IO.Compression.ZipFile]::CreateFromDirectory($p.source,$p.zip,[IO.Compression.CompressionLevel]::Optimal,$true)";
  execFileSync(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',ps],{input:Buffer.from(JSON.stringify({source:app,zip})).toString('base64'),windowsHide:true,stdio:['pipe','pipe','pipe']});
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(app,'scripts','build-portable.ps1'),'-SourceRoot',app,'-RuntimeDir',runtime,'-OutputFile',exe],{windowsHide:true,stdio:'inherit'});
  const sha256=hash(zip),exeSha256=hash(exe),checksums=path.join(outputDirectory,'CHECKSUMS.txt');
  fs.writeFileSync(checksums,sha256+'  '+path.basename(zip)+'\n'+exeSha256+'  '+path.basename(exe)+'\n');
  const report={tag,version:pkg.version,source_commit:commit,node_version:probe.version,zip,exe,exe_sha256:exeSha256,sha256,bytes:fs.statSync(zip).size,source_files:files.length,checksums};fs.writeFileSync(path.join(outputDirectory,'build-report.json'),JSON.stringify(report,null,2));return report;
 }finally{
  const relative=path.relative(outputDirectory,stage);if(!relative.startsWith('.stage-')||relative.includes(path.sep)||fs.lstatSync(stage).isSymbolicLink())throw Error('一時フォルダーの場所を確認してください');fs.rmSync(stage,{recursive:true,force:true});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i+=2){if(!['--runtime-dir','--out'].includes(args[i])||!args[i+1])throw Error('--runtime-dir と --out を確認してください');options[args[i]==='--runtime-dir'?'runtimeDirectory':'outputDirectory']=args[i+1];}console.log(JSON.stringify(buildWindowsRelease(options),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
}
