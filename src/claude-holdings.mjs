import {execFile, spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, rmdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';

export const holdingsTool = 'mcp__claude_ai_Moneytree__list-investments';
const allowedMethods = new Set(['list-investments','list-transactions','list-accounts']);
const toolSearch = 'ToolSearch';
const needsSetup = message => Object.assign(Error(message), {code:'needs_setup'});
const transient = message => Object.assign(Error(message), {code:'transient'});
const signIn = 'Claude Codeがログアウトしています。このPCでClaude Codeにサインインしてから再取得してください。';
const connectorSetup = 'Claude側でMoneytreeに接続できていません。Claudeの「コネクタ」でMoneytreeの接続を確認してください。';
function failureFrom(text){
  if (/rate.limit|too many requests|usage.limit|hit your (?:session |weekly )?limit|out of extra usage|credit balance is too low|429\b/i.test(text))
    return Error('Claudeの利用上限に達しました。利用枠の回復後に再取得してください。');
  if (/overloaded|temporarily unavailable|service unavailable/i.test(text))
    return transient('Claudeが一時的に応答できません。');
  if (/not logged in|not authenticated|login required|invalid api key|authentication_error|oauth token has expired/i.test(text))
    return needsSetup('Claude Codeの認証が無効です。このPCのClaude Codeでサインインし直してください。');
  if (/subscription required|requires a (?:paid|pro)/i.test(text))
    return needsSetup('現在のClaudeアカウントではこの取得を利用できません。Claude側でプランを確認してください。');
  return null;
}
function decodeEvents(stdout){
  return stdout.trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
}
function reportedFailure(events){
  for(const e of events){
    if(e.type==='rate_limit_event'&&e.rate_limit_info?.status==='rejected')return failureFrom('rate_limit');
    if(e.type==='assistant'&&e.error || e.type==='result'&&e.is_error){
      const text=[e.error,e.result,...(Array.isArray(e.message?.content)?e.message.content:[]).filter(p=>p.type==='text').map(p=>p.text)].join(' ');
      const issue=failureFrom(text);if(issue)return issue;
    }
  }
  return null;
}

function claudeExecutable() {
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const installed = path.join(os.homedir(), '.local', 'bin', name);
  return existsSync(installed) ? installed : name;
}

function invoke(args, cwd, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(claudeExecutable(), args, {
      cwd, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024,
      env: {...process.env, ENABLE_TOOL_SEARCH: 'true'}
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 'ENOENT') return reject(needsSetup('Claude Codeは未設定です。詳細取り込みから手元のCSV・JSONも利用できます。'));
      if(error.killed)return reject(transient(args[0]==='auth'?'Claudeのログイン確認が時間内に完了しませんでした。':'Claudeの銘柄・口座情報の読み取りが時間内に完了しませんでした。'));
      if(args[0]==='auth'){
        try{if(JSON.parse(stdout).loggedIn===false)return reject(needsSetup(signIn));}catch{}
        return reject(Error('Claude Codeのログイン状態を読み取れません。このPCで「claude auth status」を確認してください。'));
      }
      let issue;
      try{issue=reportedFailure(decodeEvents(stdout));}catch{}
      reject(issue||failureFrom(stderr)||Error('Claude Codeの呼び出しが完了しませんでした。詳細取り込みから再取得してください。'));
    });
    child.stdin.on('error',()=>{});
    child.stdin.end();
  });
}

// Keep the same CLI process for discovery and for the read. A second process
// would start its own connector discovery and lose the readiness we just checked.
export function readWhenConnected(child, name, input, progress, {pollMs=1000, connectMs=45000, readMs=120000}={}) {
  return new Promise((resolve, reject) => {
    const events = [];
    let bytes = 0, stderr = '', requestId = 0, reading = false, finished = false;
    let poll, deadline, lastStatus;
    const lines = createInterface({input:child.stdout});
    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(poll);
      clearTimeout(deadline);
      lines.close();
      child.stdin.end();
      if (error) {
        child.kill();
        reject(error);
      } else resolve(result);
    }
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    const control = subtype => send({type:'control_request', request_id:String(++requestId), request:{subtype}});
    const waitError = () => Object.assign(transient('ClaudeがMoneytreeの接続を時間内に確認できませんでした。'), {checkConnector:true});
    deadline = setTimeout(() => {
      if (['connected','cached'].includes(lastStatus)) {
        return finish(needsSetup('ClaudeはMoneytreeに接続しましたが、指定の読み取り機能が見つかりません。ClaudeのMoneytree連携で利用できる機能を確認してください。'));
      }
      finish(waitError());
    }, connectMs);
    child.on('error', () => finish(Error('Claude Codeを起動できませんでした。')));
    child.stdin.on('error', () => {}); // The close event reports early CLI exits.
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    child.once('close', () => {
      if (!finished) finish(failureFrom(stderr) || (reading ? transient('Moneytreeの読み取り結果が返る前にClaudeが終了しました。') : waitError()));
    });
    lines.on('line', line => {
      if (finished) return;
      let event;
      try { event = JSON.parse(line); } catch { return finish(Error('Claudeの応答形式を確認できませんでした。')); }
      if (event.type === 'control_response') {
        const reply = event.response;
        if (reading || reply?.request_id !== String(requestId)) return;
        if (reply.subtype !== 'success') return finish(Error('Claude Codeで接続状態を確認できません。このPCのClaude Codeを更新してください。'));
        if (requestId === 1) return control('mcp_status');
        const servers = reply.response?.mcpServers;
        if (!Array.isArray(servers)) return finish(Error('Claude Codeから接続状態を取得できませんでした。'));
        const connector = servers.find(s => s.name?.toLowerCase() === 'claude.ai moneytree');
        if (connector?.status === 'pending' && lastStatus !== 'pending') progress?.('ClaudeでMoneytreeの接続完了を待っています');
        lastStatus = connector?.status;
        if (['needs-auth','needs_auth','disabled'].includes(connector?.status)) return finish(needsSetup(connectorSetup));
        if (connector?.status === 'failed') return finish(failureFrom(connector.error || '') || transient('ClaudeからMoneytreeへの接続に失敗しました。'));
        const method = name.slice('mcp__claude_ai_Moneytree__'.length);
        if (['connected','cached'].includes(connector?.status) && connector.tools?.some(t => t.name === method || t.name === name)) {
          reading = true;
          clearTimeout(deadline);
          deadline = setTimeout(() => finish(transient('Moneytreeの読み取りが時間内に完了しませんでした。')), readMs);
          progress?.('Moneytreeに接続しました。データを読み取り中');
          send({type:'user', message:{role:'user', content:name + ' ' + JSON.stringify(input)}, parent_tool_use_id:null});
          return;
        }
        poll = setTimeout(() => control('mcp_status'), pollMs);
        return;
      }
      if (event.type === 'control_request') {
        send({type:'control_response', response:{subtype:'error', request_id:event.request_id, error:'Unexpected request'}});
        return;
      }
      if (!['system','assistant','user','result','rate_limit_event'].includes(event.type)) return;
      if (event.type === 'system' && event.subtype !== 'init') return;
      bytes += Buffer.byteLength(line);
      if (bytes > 16 * 1024 * 1024) return finish(Error('取得結果が大きすぎるため保存できませんでした。'));
      events.push(event);
      if (event.type === 'user' && event.tool_use_result?.structuredContent) progress?.('Moneytreeの取得結果を確認中');
      if (event.type === 'result') {
        try { finish(null, verifyEvents(events, name, input)); } catch (error) { finish(error); }
      }
    });
    control('initialize');
  });
}

const canonical = data => JSON.stringify(data, Object.keys(data).sort());
export function verifiedToolResult(stdout, name, input) {
  let events;
  try { events = decodeEvents(stdout); } catch { throw Error('ClaudeからMoneytreeの読み取り結果を確認できませんでした。'); }
  return verifyEvents(events, name, input);
}
function verifyEvents(events, name, input) {
  let callId = null, payload = null, finished = false, connectorState;
  const error = () => Error('ClaudeからMoneytreeの読み取り結果を確認できませんでした。詳細取り込みから再取得してください。');
  const issue=reportedFailure(events);if(issue)throw issue;
  for (const event of events) {
    if(event.type === 'system' && event.subtype === 'init' && Array.isArray(event.mcp_servers))
      connectorState=event.mcp_servers.find(s=>/moneytree/i.test(s.name))?.status?.toLowerCase()??'missing';
    if (event.type === 'assistant') for (const part of event.message?.content || []) {
      if (part.type !== 'tool_use' || part.name === toolSearch) continue;
      const args = part.input;
      if (part.name !== name || callId || !part.id || !args || canonical(args)!==canonical(input)) throw error();
      callId = part.id;
    }
    if (event.type === 'user' && callId && Array.isArray(event.message?.content) &&
        event.message.content.some(p => p.type === 'tool_result' && p.tool_use_id === callId && !p.is_error)) {
      if (payload || !event.tool_use_result?.structuredContent || event.tool_use_result.isError) throw error();
      payload = event.tool_use_result.structuredContent;
    }
    if (event.type === 'result') finished = event.subtype === 'success' && !event.is_error;
  }
  if (!payload && !callId && ['needs-auth','needs_auth','needs authentication','disabled'].includes(connectorState)) throw needsSetup(connectorSetup);
  if (!payload && !callId && ['missing','pending','connecting'].includes(connectorState))
    throw Object.assign(transient('ClaudeがMoneytreeを利用できる状態になる前に、読み取りが終了しました。'),{checkConnector:true});
  if (!finished || !payload) throw error();
  return payload;
}

async function fetchMoneytree(method, params, progress) {
  if (!allowedMethods.has(method)) throw Error('未対応の読み取り方法です。');
  const name='mcp__claude_ai_Moneytree__'+method;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'moneyxmate-investments-'));
  try {
    progress?.('Claudeのサインインを確認中');
    const status=await invoke(['auth','status'],dir,15000);
    let auth;
    try{auth=JSON.parse(status);}catch{throw Error('Claude Codeのログイン状態を読み取れません。「claude auth status」を確認してください。');}
    if (auth.loggedIn===false) throw needsSetup(signIn);
    if (auth.loggedIn!==true) throw Error('Claude Codeのログイン状態を確認できません。「claude auth status」を確認してください。');
    if (auth.authMethod !== 'claude.ai' || auth.apiProvider !== 'firstParty') throw needsSetup('Claude Codeは別の認証方式で接続中です。MoneytreeをつないだClaudeアカウントの認証を使用してください。');
    const input = {locale:'ja', output:['structuredContent'], ...params};
    progress?.('ClaudeからMoneytreeに接続中');
    const args = ['-p', '--model', 'haiku', '--input-format','stream-json','--output-format', 'stream-json', '--verbose',
      '--max-turns','6','--permission-mode', 'dontAsk', '--tools', toolSearch, '--allowedTools', toolSearch + ',' + name,
      '--disable-slash-commands', '--no-session-persistence', '--settings', JSON.stringify({disableAllHooks:true}),
      '--system-prompt', 'Use ToolSearch with select:'+name+' to load the exact tool if needed. Call it exactly once with the given arguments. Return only OK or unavailable.'];
    const child = spawn(claudeExecutable(), args, {cwd:dir, windowsHide:true, env:{...process.env, ENABLE_TOOL_SEARCH:'true'}});
    try{return await readWhenConnected(child,name,input,progress);}
    catch(error){
      if(error.checkConnector){
        progress?.('ClaudeのMoneytree接続状態を確認中');
        const listing=await invoke(['mcp','list'],dir,20000).catch(()=>'');
        const connector=listing.split(/\r?\n/).find(line=>/^\s*claude\.ai\s+moneytree\s*:/i.test(line));
        if(connector&&/needs authentication|requires authentication|disabled/i.test(connector))throw needsSetup(connectorSetup);
        if(!connector&&(/no mcp servers configured/i.test(listing)||/^claude\.ai\s+.+?:/im.test(listing)))throw needsSetup('Claude Codeのコネクタ一覧にMoneytreeが表示されません。Claudeの「コネクタ」で接続を確認してください。');
      }
      throw error;
    }
  } finally {
    await rmdir(dir).catch(() => {});
  }
}

export function fetchClaudeHoldings(institutions,progress) {
  return fetchMoneytree('list-investments',{...(institutions.length?{financial_institution:institutions}:{}),include_transactions:false},progress);
}
export const fetchClaudeAccounts=()=>fetchMoneytree('list-accounts',{});
export const fetchClaudeTransactions=(from,to)=>fetchMoneytree('list-transactions',{start_date:from,end_date:to});
