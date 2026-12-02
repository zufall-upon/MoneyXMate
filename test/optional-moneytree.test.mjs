import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import {cloudSources,cloudImportController} from '../src/cloud-import.mjs';
import {holdingsController,groupHoldings,holdingsView} from '../src/investment-holdings.mjs';
import {verifiedToolResult,holdingsTool} from '../src/claude-holdings.mjs';
import {bankReferenceController} from '../src/claude-bank-reference.mjs';
import {renderHoldings} from '../public/investment-chart.js';

for (const [name,chat,claude] of [['neither',false,false],['Claude only',false,true],['ChatGPT only',true,false],['both',true,true]]) {
  for(const scope of ['all','moneytree'])test('optional connectors: '+name+' / '+scope,async t=>{
    const db=openLedger(':memory:');t.after(()=>db.close());
    const calls=[], success={status:'complete',received:2};
    const mf={connection:()=>({connected:true}),runLatest:()=>{calls.push('mf');return success;}};
    const sources=cloudSources({direct:mf,invoice:{connection:()=>({connected:true}),runLatest:()=>{calls.push('invoice');return success;}},
      moneytree:{state:()=>({bridge:{available:chat||scope==='all'}}),runLatest:()=>chat?success:{status:'needs_setup',error:'未接続'}},
      holdings:{enabled:()=>true,run:()=>claude?{...success,accounts:1}:{status:'needs_setup',message:'未接続'}},
      bankReference:{run:k=>{calls.push(k);return claude?success:{status:'needs_setup',message:'未接続'};}}});
    const c=cloudImportController(db,{sources,body:async()=>Buffer.from(JSON.stringify({request_key:'optional-test',scope})),json:()=>{}});
    await c({method:'POST',headers:{'content-type':'application/json'}},{},new URL('http://localhost/api/cloud-import/start'));
    while(c.state().running) await new Promise(resolve=>setTimeout(resolve,5));
    const {status,report}=c.state().job;
    assert.equal(status,scope==='moneytree'&&!chat&&!claude?'needs_setup':'complete');assert.equal(report.failed,0);
    assert.equal(report.scope,scope);
    assert.equal(report.sources.find(r=>r.id==='holdings').status,claude?'complete':'needs_setup');
    assert.equal(report.sources.find(r=>r.id==='moneytree').status,chat?'complete':'needs_setup');
    assert.deepEqual(calls,[...(scope==='all'?['mf','invoice']:[]),...(!chat&&claude?['accounts','transactions']:[])]);
  });
}
const account={institution_entity_key:'demo',institution_name:'デモ証券',account_nickname:'一般',institution_account_name:'一般',account_currency:'USD',account_balance:12,account_detail_type:'positions'};
const item={institution_entity_key:'demo',account_nickname:'一般',position_name:'架空投信',position_quantity:3,position_date:'2021-05-01',position_market_value:12,position_acquisition_value:null,position_ticker:null,position_profit:null,position_currency:'USD'};
const raw={investment_accounts:[account],positions:[item],transactions:null};
test('first Claude-only import, retry and failed check preserve the last verified snapshot',async t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());let payload=raw,calls=0;
  const h=holdingsController(db,{authorized:()=>true,getBalances:()=>[],fetchHoldings:async keys=>{calls++;assert.deepEqual(keys,[]);return payload;}});
  assert.equal(h.enabled(),false);assert.throws(()=>h.run());
  h.setEnabled(true);await Promise.all([h.run(),h.run()]);assert.equal(calls,1);
  const view=()=>holdingsView(db,'9999-01-01');
  assert.deepEqual(view().groups[0].positions,[item]);assert.equal(holdingsView(db,'2019-01-01'),null);
  assert.match(renderHoldings(view()),/12 USD/);assert.match(renderHoldings(view()),/未取得/);
  payload={...raw,investment_accounts:[]};await assert.rejects(h.run());assert.deepEqual(view().groups[0].positions,[item]);
  assert.equal(db.prepare('SELECT count(*) n FROM source_transactions').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM journal_entries').get().n,0);
  assert.deepEqual(groupHoldings({...raw,investment_accounts:[{...account,account_subtype:'pension'}]},[],true),[]);
});
test('only the native result of the requested tool can supply holdings',()=>{
  const input={output:['structuredContent'],include_transactions:false,locale:'ja'};
  const events=[{type:'assistant',message:{content:[{type:'tool_use',name:holdingsTool,id:'read',input}]}},
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'read'}]},tool_use_result:{structuredContent:raw}},
    {type:'result',subtype:'success',result:'irrelevant'}];
  const parse=items=>verifiedToolResult(items.map(x=>JSON.stringify(x)).join('\n'),holdingsTool,input);
  assert.deepEqual(parse(events),raw);assert.throws(()=>parse(events.slice(1)));
  assert.throws(()=>parse([events[0],{...events[1],message:{content:[{type:'tool_result',tool_use_id:'other'}]}},events[2]]));
  assert.throws(()=>parse([{type:'system',subtype:'init',mcp_servers:[]}]),e=>e.code==='needs_setup');
});
test('Claude bank references keep duplicates within the source and never post them as spending',async t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  const row={transaction_date:'2021-05-01',transaction_amount:-12,account_currency:'JPY'};
  let data={transactions:[row,row],transaction_total_count:2};
  const ref=bankReferenceController(db,{today:()=>'2021-05-01',transactions:async()=>data});
  await ref.run('transactions');await ref.run('transactions');assert.equal(ref.latest().transactions.rows.length,2);
  data={...data,transaction_total_count:3};await assert.rejects(ref.run('transactions'));assert.equal(ref.latest().transactions.rows.length,2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,0);
});
