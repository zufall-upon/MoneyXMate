import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openLedger} from './fixture-ledger.mjs';
import {moneyForwardAccountingApi} from '../src/moneyforward-accounting-api.mjs';
import {connectMoneyForward} from '../src/moneyforward.mjs';
import {ensureDirectImport,collectDirectMf,directImportState,validateDirectRange} from '../src/direct-import.mjs';

const office={code:'1234-5678',name:'検証事業者',type:'INDIVIDUAL',accounting_periods:[{start_date:'2026-01-01',end_date:'2026-12-31',fiscal_year:2026}]};
const transaction=(id='mf-1',value=1000)=>({id,date:'2026-11-26',value,side:'EXPENSE',content:'テスト支払',memo:null,journalizing_status:'none',connected_account_id:'bank-1',connected_sub_account_id:'sub-1',voucher_file_ids:[]});
const accounts=[{id:'bank-1',name:'テスト銀行',connected_sub_accounts:[{id:'sub-1',name:'普通口座'}]}];
const input={office,start_date:'2026-11-20',end_date:'2026-11-27'};
const ledger=t=>{const db=openLedger(':memory:');ensureDirectImport(db);t.after(()=>db.close());return db;};
const snapshot=(kind,data,args)=>({method:'fixture_'+kind,request:args,payload:data,data,raw_body:Buffer.from(' '+JSON.stringify(data)+'\n')});
const client=(rows=[transaction()],broken=false)=>({read:async(kind,args)=>kind==='connected_accounts'?snapshot(kind,{connected_accounts:accounts},args):snapshot(kind,{transactions:args.page===1?rows:[],metadata:{total_count:rows.length+(broken?1:0),total_pages:broken?2:1}},args)});

test('MF reads every page via API, preserves exact response bytes, and leaves accounting untouched',async t=>{
  const db=ledger(t),calls=[];
  const api=moneyForwardAccountingApi('fixture-secret-key',async(url,init)=>{
    const u=new URL(url);calls.push([u.hostname,u.pathname,init.method]);
    if(u.pathname==='/auth/exchange')return Response.json({access_token:'fixture-secret-token',token_type:'Bearer',expires_in:3600});
    assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
    const data=u.pathname==='/api/v3/connected_accounts'?{connected_accounts:accounts}:{transactions:[transaction('mf-'+u.searchParams.get('page'))],metadata:{total_count:2,total_pages:2}};
    return new Response(' '+JSON.stringify(data)+'\n',{headers:{'content-type':'application/json'}});
  });
  const report=await collectDirectMf(db,api,input);assert.equal(report.status,'complete');assert.equal(report.inserted,2);assert.equal(report.pages,2);
  const stored=db.prepare('SELECT body,sha256 FROM remote_import_snapshots').all();assert.equal(stored.length,3);
  for(const s of stored){assert.equal(Buffer.from(s.body).toString()[0],' ');assert.equal(createHash('sha256').update(s.body).digest('hex'),s.sha256);}
  const state=directImportState(db);assert.equal(state.total_records,2);assert.equal(state.records[0].amount_yen,-1000);assert.equal(state.records[0].account_label,'テスト銀行 / 普通口座');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,2);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
  assert.ok(!JSON.stringify(state).includes('secret'));assert.deepEqual(calls.map(c=>c[2]),['POST','GET','GET','GET']);
});

test('repeat, changed and reverted MF transactions retain originals and show the current version',async t=>{
  const db=ledger(t);
  assert.equal((await collectDirectMf(db,client(),input)).inserted,1);
  assert.equal((await collectDirectMf(db,client(),input)).duplicates,1);
  assert.equal((await collectDirectMf(db,client([transaction('mf-1',1500)]),input)).revisions,1);
  assert.equal(directImportState(db).records[0].amount_yen,-1500);
  assert.equal((await collectDirectMf(db,client(),input)).revisions,1);
  assert.equal(directImportState(db).records[0].amount_yen,-1000);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_import_transactions').get().n,2);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_import_snapshots').get().n,8);
  assert.throws(()=>db.exec("UPDATE remote_import_transactions SET amount_yen=1"),/変更できません/);
  assert.throws(()=>db.exec('DELETE FROM remote_import_snapshots'),/削除できません/);
});

test('incomplete pagination, duplicate IDs, bad dates/accounts and cancellation never insert partial transactions',async t=>{
  const db=ledger(t);
  assert.equal((await collectDirectMf(db,client([transaction()],true),input)).status,'partial');
  assert.equal((await collectDirectMf(db,client([transaction(),transaction()]),input)).status,'partial');
  for(const override of [{date:'2026-11-31'},{date:'2026-10-01'},{connected_sub_account_id:'missing'},{side:'unknown'},{value:1.5}]){
    assert.equal((await collectDirectMf(db,client([{...transaction(),...override}]),input)).status,'partial');
  }
  assert.equal((await collectDirectMf(db,client(),input,{cancelled:()=>true})).status,'cancelled');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM remote_import_transactions').get().n,0);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM remote_import_snapshots').get().n>0);
  assert.throws(()=>validateDirectRange('2025-01-01','2026-11-27'),/366日/);
});

test('the MF MCP transport uses only discovered read tools and stores its original payload',async t=>{
  const db=ledger(t),called=[];
  const definitions=[['mfc_ca_getConnectedAccounts',{office_code:{}}],['mfc_ca_getTransactions',{office_code:{},start_date:{},end_date:{},page:{},per_page:{}}]];
  const mcp=await connectMoneyForward('fixture-key',async(url,init)=>{
    const p=JSON.parse(init.body);assert.ok(url.startsWith('https://beta.mcp.developers.biz.moneyforward.com/'));
    if(p.method==='notifications/initialized')return new Response(null,{status:202});
    let result;
    if(p.method==='initialize')result={protocolVersion:'2025-03-26'};
    else if(p.method==='tools/list')result={tools:definitions.map(([name,properties])=>({name,inputSchema:{properties}}))};
    else{called.push(p.params.name);const data=p.params.name==='mfc_ca_getConnectedAccounts'?{connected_accounts:accounts}:{transactions:[transaction()],metadata:{total_count:1,total_pages:1}};result={structuredContent:data};}
    return Response.json({jsonrpc:'2.0',id:p.id,result});
  });
  const report=await collectDirectMf(db,mcp,{...input,transport:'mcp'});assert.equal(report.status,'complete');assert.equal(report.inserted,1);
  assert.deepEqual(called,['mfc_ca_getConnectedAccounts','mfc_ca_getTransactions']);
  assert.ok(JSON.parse(Buffer.from(db.prepare('SELECT body FROM remote_import_snapshots LIMIT 1').get().body).toString()).structuredContent);
});
