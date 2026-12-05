import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createInterface} from 'node:readline';
import {holdingsTool, readWhenConnected} from '../src/claude-holdings.mjs';

const input = {locale:'ja', output:['structuredContent'], include_transactions:false};
function session(statuses) {
  const child = new EventEmitter();
  for (const stream of ['stdin','stdout','stderr']) child[stream] = new PassThrough();
  child.kill = () => child.stdout.end();
  let polls = 0, reads = 0;
  const send = event => child.stdout.write(JSON.stringify(event) + '\n');
  createInterface({input:child.stdin}).on('line', line => {
    const message = JSON.parse(line);
    if (message.type === 'control_request') {
      let response = {};
      if (message.request.subtype === 'mcp_status') {
        const status = statuses[Math.min(polls++, statuses.length - 1)];
        response = {mcpServers:status ? [status] : []};
      }
      queueMicrotask(() => send({type:'control_response',response:{subtype:'success', request_id:message.request_id, response}}));
    } else if (message.type === 'user') {
      reads++;
      assert.equal(message.message.content, holdingsTool + ' ' + JSON.stringify(input));
      send({type:'assistant',message:{content:[{type:'tool_use',name:holdingsTool,id:'read',input}]}});
      send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'read'}]},tool_use_result:{structuredContent:{positions:[]}}});
      send({type:'result',subtype:'success'});
    }
  });
  return {child, counts:()=>({polls,reads})};
}
const connected = {name:'claude.ai Moneytree', status:'connected', tools:[{name:'list-investments'}]};
test('a single session waits for the Moneytree read tool before sending exactly one prompt', async () => {
  const s = session([null, {...connected,name:'other'}, {...connected,status:'pending'}, {...connected,tools:[]}, connected]);
  const result = await readWhenConnected(s.child, holdingsTool, input, undefined, {pollMs:1,connectMs:1000,readMs:1000});
  assert.deepEqual(result,{positions:[]});
  assert.deepEqual(s.counts(),{polls:5,reads:1});
});
for (const [label, state, code] of [
  ['login required', {...connected,status:'needs-auth'}, 'needs_setup'],
  ['connection failed', {...connected,status:'failed'}, 'transient'],
  ['never ready', {...connected,status:'pending'}, 'transient'],
  ['read tool missing', {...connected,tools:[{name:'list-accounts'}]}, 'needs_setup']
]) test(label+' never sends a financial-data prompt',async()=>{
  const s = session([state]);
  await assert.rejects(readWhenConnected(s.child,holdingsTool,input,undefined,{pollMs:5,connectMs:50,readMs:1000}),e=>e.code===code);
  assert.equal(s.counts().reads,0);
});
