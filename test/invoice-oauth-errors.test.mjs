import test from 'node:test';
import assert from 'node:assert/strict';
import {invoiceConnection,INVOICE_SCOPE} from '../src/invoice-api.mjs';
import {invoiceController} from '../src/invoice-controller.mjs';
import {openLedger} from './fixture-ledger.mjs';
const callback='http://127.0.0.1:4317/api/invoice-archive/oauth/callback';
const token=()=>Response.json({access_token:'private-access',refresh_token:'private-refresh',expires_in:3600,token_type:'Bearer',scope:INVOICE_SCOPE});
const authorize=c=>{const u=new URL(c.beginOAuth({client_id:'client',client_secret:'private-secret',method:'post'}).url);return new URLSearchParams({state:u.searchParams.get('state'),code:'private-code'});};
test('登録方式がBASICでもPOSTのinvalid_clientに限り一度切り替え、成功方式を保存・復元する',async()=>{
 const calls=[],saved=[];const c=invoiceConnection({callbackUrl:callback,onOAuthChanged:async v=>saved.push(v),fetchImpl:async(url,init)=>{calls.push({url,init});if(url.endsWith('/token'))return init.headers.Authorization?token():Response.json({error:'invalid_client'},{status:401});return Response.json({id:'office'});}});
 await c.finishOAuth(authorize(c));assert.equal(c.status().connected,true);assert.equal(c.status().oauth.method,'basic');assert.equal(saved[0].method,'basic');
 const requests=calls.filter(r=>r.url.endsWith('/token'));assert.equal(requests.length,2);const first=new URLSearchParams(requests[0].init.body),second=new URLSearchParams(requests[1].init.body);assert.equal(first.get('client_secret'),'private-secret');assert.equal(second.has('client_secret'),false);assert.equal(second.has('client_id'),false);assert.equal(second.get('code'),'private-code');assert.equal(second.get('redirect_uri'),callback);assert.equal(requests[1].init.headers.Authorization,'Basic '+Buffer.from('client:private-secret').toString('base64'));
 await c.restoreOAuth(saved[0]);assert.equal(calls.filter(r=>r.url.endsWith('/token')).length,3);assert.equal(saved.at(-1).method,'basic');assert.ok(!JSON.stringify(c.status()).includes('private'));
});
test('invalid_grantは別方式で再送せず、認可後の失敗を安全な文面で公開する',async()=>{
 let count=0;const c=invoiceConnection({callbackUrl:callback,fetchImpl:async()=>{count++;return Response.json({error:'invalid_grant',error_description:'private-secret private-code'},{status:400});}});await assert.rejects(c.finishOAuth(authorize(c)),e=>e.stage==='token'&&e.oauthCode==='invalid_grant');assert.equal(count,1);assert.equal(c.status().oauth.failure.stage,'token');assert.match(c.status().error,/接続リンクを作り直して/);assert.ok(!JSON.stringify(c.status()).includes('private'));
});
test('双方のclient認証が401ならコード・secretを隠しClient IDとSecretの確認を案内する',async()=>{
 let count=0;const c=invoiceConnection({callbackUrl:callback,fetchImpl:async()=>{count++;return Response.json({error:'invalid_client',error_description:'private-secret'},{status:401});}});await assert.rejects(c.finishOAuth(authorize(c)),/Client ID・Client Secret/);assert.equal(count,2);assert.equal(c.status().oauth.failure.http_status,401);assert.equal(c.status().connected,false);assert.ok(!JSON.stringify(c.status()).includes('private'));
});
test('請求書の事業者APIが401ならトークン発行と区別し、認可コードを再送しない',async()=>{
 const grants=[];const c=invoiceConnection({callbackUrl:callback,fetchImpl:async(url,init)=>{if(url.endsWith('/token')){grants.push(new URLSearchParams(init.body).get('grant_type'));return token();}return Response.json({error:'private-details'},{status:401});}});await assert.rejects(c.finishOAuth(authorize(c)),e=>e.stage==='office'&&e.status===401);assert.deepEqual(grants,['authorization_code','refresh_token']);assert.match(c.status().error,/トークン発行後/);assert.equal(c.status().office,null);
});
const route=(c,method,path,input={})=>new Promise(async(resolve,reject)=>{try{await c({method,input,headers:{'content-type':'application/json'}},{done:resolve},new URL(path,'http://127.0.0.1'));}catch(e){reject(e);}});
const finish=(c,params)=>new Promise(async(resolve,reject)=>{try{await c({method:'GET',headers:{}},{writeHead:(status,headers)=>{assert.equal(status,302);assert.match(headers.Location,/connection=failed#oauthSettings/);},end:resolve},new URL(callback+'?'+params));}catch(e){reject(e);}});
test('以前の会計キー401をOAuth開始で消し、以後の失敗を共通取得で上書きしない',async t=>{
 const db=openLedger(':memory:');t.after(()=>db.close());const records=new Map([['accounting',{key:'accounting-private'}]]);let exchanges=0;
 const store={supported:true,info:async s=>({saved:records.has(s)}),get:async s=>records.get(s),put:async(s,v)=>records.set(s,v)};
 const c=invoiceController(db,{port:4317,credentialStore:store,body:async req=>Buffer.from(JSON.stringify(req.input)),json:(res,status,data)=>res.done({status,data}),fetchImpl:async(url)=>{if(url.endsWith('/auth/exchange')){exchanges++;return token();}if(url.endsWith('/token'))return Response.json({error:'invalid_client',error_description:'private-secret'},{status:401});return Response.json({},{status:401});},backup:()=>assert.fail('認可前に取得しない')});
 assert.equal((await route(c,'POST','/api/invoice-archive/start')).status,400);assert.match(c.connection().error,/保存済みキー/);
 const start=await route(c,'POST','/api/invoice-archive/oauth/start',{client_id:'client',client_secret:'private-secret'});assert.equal(c.connection().error,'');assert.equal(c.connection().oauth.status,'awaiting_approval');
 const waiting=await route(c,'POST','/api/invoice-archive/start');assert.match(waiting.data.error,/許可待ち/);assert.equal(exchanges,1);
 await finish(c,new URLSearchParams({state:new URL(start.data.url).searchParams.get('state'),code:'private-code'}));assert.match(c.connection().error,/Client ID・Client Secret/);assert.doesNotMatch(c.connection().error,/保存済みキー/);assert.equal(c.connection().oauth.status,'failed');
 const again=await route(c,'POST','/api/invoice-archive/start');assert.match(again.data.error,/Client ID・Client Secret/);assert.equal(exchanges,1);assert.equal(records.get('accounting').key,'accounting-private');assert.equal(records.has('invoice'),false);assert.ok(!JSON.stringify(c.connection()).includes('private'));
});
test('認可後に保存できないと接続完了にせず、秘密の保存エラーを隠す',async()=>{
 const c=invoiceConnection({callbackUrl:callback,onOAuthChanged:async()=>{throw Error('private-secret path');},fetchImpl:async url=>url.endsWith('/token')?token():Response.json({id:'office'})});await assert.rejects(c.finishOAuth(authorize(c)),e=>e.stage==='save');assert.equal(c.status().connected,false);assert.equal(c.status().office,null);assert.match(c.status().error,/保存に失敗/);assert.ok(!JSON.stringify(c.status()).includes('private'));
});
