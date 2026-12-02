import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, rmdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const holdingsTool = 'mcp__claude_ai_Moneytree__list-investments';
const allowedMethods = new Set(['list-investments','list-transactions','list-accounts']);
const toolSearch = 'ToolSearch';
const connectionError = 'Claude Codeにサインインし、ClaudeのMoneytree接続と利用枠を確認してください。';

const needsSetup = message => Object.assign(Error(message), {code:'needs_setup'});

function invoke(args, cwd, timeout) {
  return new Promise((resolve, reject) => {
    const name=process.platform === 'win32' ? 'claude.exe' : 'claude';
    const installed=path.join(os.homedir(),'.local','bin',name);
    const child = execFile(existsSync(installed)?installed:name, args, {
      cwd, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024,
      env: {...process.env, ENABLE_TOOL_SEARCH: 'true'}
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 'ENOENT') return reject(needsSetup('Claude Codeは未設定です。詳細取り込みから手元のCSV・JSONも利用できます。'));
      if (args[0]==='auth' || /not logged in|not authenticated|requires a (?:paid|pro)|subscription required|login required|invalid api key|authentication_error|credit balance is too low/i.test((stderr||'')+stdout)) return reject(needsSetup(connectionError));
      reject(Error(error.killed ? 'Moneytreeの取得が時間内に完了しませんでした。再度更新できます。' : connectionError));
    });
    child.stdin.on('error',()=>{});
    child.stdin.end();
  });
}

const canonical = data => JSON.stringify(data, Object.keys(data).sort());
export function verifiedToolResult(stdout, name, input) {
  let callId = null, payload = null, finished = false, connectorUnavailable = false;
  const error = () => Error('Moneytreeから指定した読み取り結果を確認できませんでした。Claudeの接続を確認してください。');
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    let event;
    try { event = JSON.parse(line); } catch { throw error(); }
    if(event.type === 'system' && event.subtype === 'init' && Array.isArray(event.mcp_servers) &&
        !event.mcp_servers.some(s=>/moneytree/i.test(s.name) && String(s.status).toLowerCase()==='connected')) connectorUnavailable = true;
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
  if (!payload && connectorUnavailable) throw needsSetup(connectionError);
  if (!finished || !payload) throw error();
  return payload;
}

async function fetchMoneytree(method, params) {
  if (!allowedMethods.has(method)) throw Error('未対応の読み取り方法です。');
  const name='mcp__claude_ai_Moneytree__'+method;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'moneyxmate-investments-'));
  try {
    const auth = JSON.parse(await invoke(['auth', 'status'], dir, 15000));
    if (!auth.loggedIn || auth.authMethod !== 'claude.ai' || auth.apiProvider !== 'firstParty') throw needsSetup(connectionError);
    const input = {locale:'ja', output:['structuredContent'], ...params};
    const stdout = await invoke(['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose',
      '--max-turns','6','--permission-mode', 'dontAsk', '--tools', toolSearch, '--allowedTools', toolSearch + ',' + name,
      '--disable-slash-commands', '--no-session-persistence', '--settings', JSON.stringify({disableAllHooks:true}),
      '--system-prompt', 'Use ToolSearch to discover '+method+' if necessary. Use the named read-only Moneytree tool exactly once using the given arguments. Return only OK or unavailable.',
      '--', name + ' ' + JSON.stringify(input)], dir, 120000);
    return verifiedToolResult(stdout, name, input);
  } finally {
    await rmdir(dir).catch(() => {});
  }
}

export function fetchClaudeHoldings(institutions) {
  return fetchMoneytree('list-investments',{...(institutions.length?{financial_institution:institutions}:{}),include_transactions:false});
}
export const fetchClaudeAccounts=()=>fetchMoneytree('list-accounts',{});
export const fetchClaudeTransactions=(from,to)=>fetchMoneytree('list-transactions',{start_date:from,end_date:to});
