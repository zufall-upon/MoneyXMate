import {appEnv} from './app-identity.mjs';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const MONEYTREE_APP='asdk_app_69c3322462288191a4b198f3ff39db2c';
const allowedTools=new Set(['moneytree.show-transactions','moneytree.show-accounts']);
export class MoneytreeBridgeError extends Error{constructor(code,message){super(message);this.code=code;}}

export async function findCodexExecutable({env=process.env,stat=fs.stat,readdir=fs.readdir}={}){
 const explicit=appEnv('CODEX_BIN',env);if(explicit){const file=path.resolve(explicit);if(path.basename(file).toLowerCase()!=='codex.exe'&&path.basename(file)!=='codex')return null;try{if((await stat(file)).isFile())return file;}catch{}return null;}
 const bin=path.join(env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'OpenAI','Codex','bin');
 try{const candidates=[];for(const entry of await readdir(bin,{withFileTypes:true})){if(!entry.isDirectory())continue;const file=path.join(bin,entry.name,'codex.exe');try{const s=await stat(file);if(s.isFile())candidates.push({file,mtime:s.mtimeMs});}catch{}}return candidates.sort((a,b)=>b.mtime-a.mtime)[0]?.file||null;}catch{return null;}
}

export function codexRpc(executable,{cwd,spawnImpl=spawn,timeoutMs=45000}={}){
 const child=spawnImpl(executable,['app-server','--stdio'],{cwd,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
 let sequence=0,buffer='',closed=false,killTimer;const pending=new Map();
 const rejectAll=error=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
 const send=message=>{if(closed||child.stdin.destroyed)throw new MoneytreeBridgeError('bridge_closed','ChatGPTとの接続が終了しました。もう一度更新してください');child.stdin.write(JSON.stringify(message)+'\n');};
 const stop=()=>{if(closed)return;closed=true;child.stdin.end();killTimer=setTimeout(()=>child.kill(),2000);killTimer.unref?.();rejectAll(new MoneytreeBridgeError('bridge_closed','ChatGPTとの接続が終了しました。もう一度更新してください'));};
 child.stdin.on('error',()=>{closed=true;rejectAll(new MoneytreeBridgeError('bridge_exit','ChatGPTとの接続が中断されました。もう一度更新してください'));});
 child.stderr.on('data',()=>{}); // Runtime diagnostics may contain private paths; never expose them in the UI.
 child.on('error',()=>{closed=true;rejectAll(new MoneytreeBridgeError('bridge_start','ChatGPTの連携機能を起動できません。このPCのCodexを確認してください'));});
 child.on('exit',()=>{closed=true;clearTimeout(killTimer);rejectAll(new MoneytreeBridgeError('bridge_exit','ChatGPTとの接続が中断されました。Codexへのログイン状態を確認してください'));});
 child.stdout.setEncoding('utf8');child.stdout.on('data',data=>{
  if(closed)return;
  buffer+=data;if(Buffer.byteLength(buffer)>16*1024*1024){rejectAll(new MoneytreeBridgeError('response_size','取得結果が大きすぎます。取得期間を確認してください'));stop();return;}
  for(let pos;(pos=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,pos);buffer=buffer.slice(pos+1);if(!line.trim())continue;let message;try{message=JSON.parse(line);}catch{rejectAll(new MoneytreeBridgeError('protocol','ChatGPTの応答形式を確認できません'));stop();return;}
   if(message.method&&message.id!=null){try{send({id:message.id,error:{code:-32601,message:'MoneyXMate supports only the authorized read-only Moneytree operations'}});}catch{}rejectAll(new MoneytreeBridgeError('requires_confirmation','ChatGPT側で接続や許可の確認が必要です。CodexでMoneytreeの接続を確認してから再実行してください'));continue;}
   const p=pending.get(message.id);if(!p)continue;pending.delete(message.id);clearTimeout(p.timer);if(message.error)p.reject(new MoneytreeBridgeError('rpc_error','ChatGPTの連携機能で取得できませんでした。接続状態を確認して再実行してください'));else p.resolve(message.result);
  }
 });
 return {notify:(method,params={})=>send({method,params}),request:(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new MoneytreeBridgeError('timeout','ChatGPTの応答が時間内に届きませんでした。もう一度更新してください'));},timeoutMs);pending.set(id,{resolve,reject,timer});try{send({id,method,params});}catch(error){clearTimeout(timer);pending.delete(id);reject(error);}}),close:stop};
}

export async function connectCodexMoneytree({cwd=process.cwd(),executable,resolveExecutable=findCodexExecutable,rpcFactory=codexRpc}={}){
 const binary=executable||await resolveExecutable();if(!binary)throw new MoneytreeBridgeError('not_installed','このPCのCodexが見つかりません。CodexをインストールしてMoneytreeへ接続してください');
 const rpc=rpcFactory(binary,{cwd});
 try{
  await rpc.request('initialize',{clientInfo:{name:'moneyxmate',title:'MoneyXMate local import',version:'0.1.0'}});rpc.notify('initialized');
  const login=await rpc.request('account/read',{refreshToken:false});
  if(!login.account || !['chatgpt','chatgptAuthTokens'].includes(login.account.type))throw new MoneytreeBridgeError('not_connected','ChatGPTによる取得は未設定です。詳細取り込みでClaude連携、またはCSV・JSONを選べます。');
  const installed=await rpc.request('app/installed',{forceRefresh:true});if(!installed.apps?.some(a=>a.id===MONEYTREE_APP&&a.enabled&&a.callable))throw new MoneytreeBridgeError('not_connected','ChatGPTのMoneytree連携が利用できません。CodexでMoneytreeへ接続してから更新してください');
  // This is a transient tool context only. No turn/start, model execution, or saved chat is created.
  const started=await rpc.request('thread/start',{ephemeral:true,cwd,sandbox:'read-only'}),threadId=started.thread?.id;if(!threadId)throw new MoneytreeBridgeError('protocol','ChatGPTの取得処理を開始できません');
  const catalog=await rpc.request('mcpServerStatus/list',{threadId,serverName:'codex_apps',detail:'toolsAndAuthOnly',limit:50}),server=catalog.data?.find(s=>s.name==='codex_apps');
  for(const name of allowedTools){const tool=server?.tools?.[name];if(!tool||tool.annotations?.readOnlyHint!==true||tool.annotations?.destructiveHint===true)throw new MoneytreeBridgeError('unsupported_tools','Moneytreeの読み取り機能を確認できません。連携機能の更新・接続状態を確認してください');}
  return {read:(tool,args)=>{if(!allowedTools.has(tool))throw new MoneytreeBridgeError('unsupported_tool','この取得機能は許可されていません');return rpc.request('mcpServer/tool/call',{threadId,server:'codex_apps',tool,arguments:args});},close:()=>rpc.close()};
 }catch(error){rpc.close();throw error;}
}
