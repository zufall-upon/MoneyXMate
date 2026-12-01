import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {createHash} from 'node:crypto';
import {openLedger} from './fixture-ledger.mjs';import {backupLedger} from '../src/books.mjs';
import {invoiceConnection,INVOICE_SCOPE,downloadInvoicePdf} from '../src/invoice-api.mjs';
import {ensureInvoiceArchive,collectInvoices,invoiceArchiveState,invoiceArchiveDocument,decimalTotal,storeInvoiceFile} from '../src/invoice-archive.mjs';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const pdf=Buffer.from('%PDF-1.4\nfixture original\n%%EOF');
const page=(data,total=data.length,pages=1,current=1)=>({data,pagination:{total_count:total,total_pages:pages,per_page:100,current_page:current}});
function local(t){const tempRoot=path.resolve(os.tmpdir()),folder=fs.mkdtempSync(path.join(tempRoot,'invoice-archive-')),db=openLedger(path.join(folder,'ledger.sqlite'));ensureInvoiceArchive(db);t.after(()=>{db.close();if(path.dirname(path.resolve(folder))!==tempRoot||!path.basename(folder).startsWith('invoice-archive-'))throw Error('Unexpected fixture cleanup path');fs.rmSync(folder,{recursive:true,force:true});});return {db,folder};}
function fixture(){
 const options={itemPrice:'100.25',failPdf:false,duplicate:false},calls=[];
 const read=async(kind,p={})=>{calls.push([kind,p]);let data;
  if(kind==='office')data={id:'office-test',name:'テスト事業者'};
  else if(kind==='partners')data=page([{id:'partner-1',name:'取引先'}]);
  else if(kind==='departments')data=page([{id:'department-1',name:'本社'}]);
  else if(kind==='items')data=page([{id:'master-1',name:'作業'}]);
  else if(kind==='billings')data=page([{id:p.page===1?'bill-1':options.duplicate?'bill-1':'bill-2'}],2,2,p.page);
  else if(kind==='billing')data={id:p.id,office_id:'office-test',billing_number:p.id,partner_name:'=取引先',title:'作業 & <原文>',billing_date:'2026/10/31',total_price:'110.25',pdf_url:'https://invoice.moneyforward.com/pdf/'+p.id,items:[]};
  else if(kind==='billing_items')data=page([{id:'line-1',name:'制作',quantity:'1.5',price:options.itemPrice,excise:'ten_percent'}]);
  else if(kind==='quotes')data=page([{id:'quote-1'}]);
  else if(kind==='quote')data={id:p.id,office_id:'office-test',quote_number:'Q1',quote_date:'2025/12/01',partner_name:'取引先',total_price:'1000',pdf_url:'https://invoice.moneyforward.com/pdf/quote-1'};
  else if(kind==='quote_items')data=page([{id:'quote-line-1',name:'見積品目',price:'1000',quantity:'1'}]);
  else if(kind==='sent_histories')data=page([{id:1,document_id:'bill-1',document_type:'請求書',sent_at:'2026-11-01',to:'test@example.invalid'}]);
  else throw Error('unexpected read '+kind);
  const bytes=Buffer.from('  '+JSON.stringify(data)+'\n');return {data,bytes,endpoint:'/api/v3/'+kind+'?'+new URLSearchParams(p)};
 };
 return {options,calls,status:()=>({office:{id:'office-test',name:'テスト事業者'}}),read,pdf:async url=>{if(options.failPdf&&url.includes('bill-2'))throw Error('PDF取得失敗');return pdf;}};
}
test('請求書接続はキーを認証先だけへ送り、データ操作をGETに限定し秘密を返さない',async()=>{
 const calls=[],connection=invoiceConnection({callbackUrl:'http://127.0.0.1:4317/api/invoice-archive/oauth/callback',fetchImpl:async(url,init)=>{calls.push({url,init});if(url.endsWith('/auth/exchange'))return json({access_token:'access-secret',token_type:'Bearer',expires_in:3600});if(url.endsWith('/office'))return json({id:'office-test',name:'事業者'});return json(page([]));}});
 await connection.connectKey('mf_api_pro_fixture-secret');await connection.read('billings',{page:1,per_page:100});await assert.rejects(connection.read('delete'),/参照専用/);
 assert.equal(calls[0].url,'https://api.biz.moneyforward.com/auth/exchange');assert.equal(calls[0].init.method,'POST');assert.equal(calls[0].init.headers.Authorization,'Bearer mf_api_pro_fixture-secret');assert.ok(calls.slice(1).every(c=>c.init.method==='GET'));assert.ok(!JSON.stringify(connection.status()).includes('secret'));
 connection.forget();assert.equal(connection.status().connected,false);
});
test('OAuthは参照スコープだけを要求し、state・issuer・再利用を検証する',async()=>{
 const calls=[],connection=invoiceConnection({callbackUrl:'http://127.0.0.1:4317/api/invoice-archive/oauth/callback',fetchImpl:async(url,init)=>{calls.push({url,init});if(url.endsWith('/token'))return json({access_token:'access-private',refresh_token:'refresh-private',token_type:'Bearer',expires_in:3600,scope:INVOICE_SCOPE});return json({id:'office-test'});}});
 const start=connection.beginOAuth({client_id:'client',client_secret:'client-private'}),u=new URL(start.url),state=u.searchParams.get('state');assert.equal(u.searchParams.get('scope'),INVOICE_SCOPE);assert.ok(!start.url.includes('client-private'));
 await assert.rejects(connection.finishOAuth(new URLSearchParams({state:'不正',code:'private-code'})),/一致/);assert.equal(calls.length,0);
 await connection.finishOAuth(new URLSearchParams({state,iss:'https://api.biz.moneyforward.com',code:'private-code'}));assert.equal(new URLSearchParams(calls[0].init.body).get('client_secret'),'client-private');assert.ok(!JSON.stringify(connection.status()).includes('private'));
 await assert.rejects(connection.finishOAuth(new URLSearchParams({state,code:'private-code'})),/一致/);
});
test('PDFは許可したHTTPS配信先に限定し、転送先へBearerを漏らさずHTMLを保存しない',async()=>{
 const calls=[];const result=await downloadInvoicePdf('https://invoice.moneyforward.com/document.pdf',{getBearer:async()=>'private-token',fetchImpl:async(url,init)=>{calls.push({url,init});return calls.length===1?new Response(null,{status:302,headers:{location:'https://fixture.s3.ap-northeast-1.amazonaws.com/doc.pdf?signature=test'}}):new Response(pdf);}});
 assert.deepEqual(result,pdf);assert.equal(calls[0].init.headers.Authorization,'Bearer private-token');assert.equal(calls[1].init.headers.Authorization,undefined);
 await assert.rejects(downloadInvoicePdf('https://invoice.moneyforward.com/doc.pdf',{fetchImpl:async()=>new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}})}),/配信先/);
 await assert.rejects(downloadInvoicePdf('https://evil.invalid/doc.pdf'),/配信先/);await assert.rejects(downloadInvoicePdf('https://invoice.moneyforward.com/doc.pdf',{fetchImpl:async()=>new Response('<html>login</html>')}),/PDFではない/);
});
test('取得途中の401ではOAuthトークンを一度更新し、新しいトークンを再利用する',async()=>{
 let tokens=0,billings=0;const tokenBodies=[],bearers=[],connection=invoiceConnection({callbackUrl:'http://127.0.0.1:4317/api/invoice-archive/oauth/callback',fetchImpl:async(url,init)=>{
   if(url.endsWith('/token')){tokenBodies.push(new URLSearchParams(init.body));tokens++;return json({access_token:'access-'+tokens,refresh_token:'refresh-'+tokens,token_type:'Bearer',expires_in:3600,scope:INVOICE_SCOPE});}
   if(url.endsWith('/office'))return json({id:'office-test'});bearers.push(init.headers.Authorization);billings++;return billings===1?json({},401):json(page([]));
 }});
 const start=connection.beginOAuth({client_id:'client',client_secret:'secret'}),state=new URL(start.url).searchParams.get('state');await connection.finishOAuth(new URLSearchParams({state,code:'code'}));await connection.read('billings');await connection.read('billings');
 assert.equal(tokens,2);assert.equal(tokenBodies[1].get('refresh_token'),'refresh-1');assert.deepEqual(bearers,['Bearer access-1','Bearer access-2','Bearer access-2']);
});
test('全ページ・品目・原JSONのバイト列・PDFを保全し、再実行で同じ帳票を増やさない',async t=>{
 const {db,folder}=local(t),client=fixture(),before=db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n;
 const first=await collectInvoices(db,client,{directory:path.join(folder,'files')});assert.equal(first.status,'api_complete');assert.equal(first.resources.billings.count,2);assert.equal(first.pdf_saved,3);assert.equal(first.pdf_missing,0);
 const state=invoiceArchiveState(db);assert.equal(state.records.length,3);assert.equal(state.counts.partner,1);assert.equal(state.counts.department,1);assert.equal(state.counts.sent_history,1);assert.equal(state.totals.billing,'220.5');
 const original=db.prepare('SELECT body,sha256 FROM invoice_archive_snapshots LIMIT 1').get();assert.ok(Buffer.from(original.body).toString().startsWith('  '));assert.equal(createHash('sha256').update(original.body).digest('hex'),original.sha256);
 const records=db.prepare('SELECT COUNT(*) n FROM invoice_archive_records').get().n,files=db.prepare('SELECT COUNT(*) n FROM invoice_archive_files').get().n;await collectInvoices(db,client,{directory:path.join(folder,'files')});assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_archive_records').get().n,records);assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_archive_files').get().n,files);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,before);
 const backup=backupLedger(db,path.join(folder,'backup')),restored=new DatabaseSync(backup.file,{readOnly:true});assert.deepEqual(Buffer.from(restored.prepare('SELECT body FROM invoice_archive_files LIMIT 1').get().body),pdf);restored.close();
 assert.throws(()=>db.prepare('UPDATE invoice_archive_snapshots SET sha256=?').run('changed'),/変更/);assert.throws(()=>db.exec('DELETE FROM invoice_archive_records'),/削除/);
});
test('明細だけが更新されても別の保管版になり、旧版の品目・単価を保つ',async t=>{
 const {db,folder}=local(t),client=fixture();await collectInvoices(db,client,{directory:folder});const old=invoiceArchiveState(db).records.find(r=>r.external_id==='bill-1');assert.equal(invoiceArchiveDocument(db,old.id).items[0].price,'100.25');
 client.options.itemPrice='200.75';await collectInvoices(db,client,{directory:folder});const current=invoiceArchiveState(db).records.find(r=>r.external_id==='bill-1');assert.notEqual(current.id,old.id);assert.equal(current.version_count,2);assert.equal(invoiceArchiveDocument(db,current.id).items[0].price,'200.75');assert.equal(invoiceArchiveDocument(db,old.id).items[0].price,'100.25');
});
test('PDF不足・重複ページを完了とせず、部分保全から再取得して補完できる',async t=>{
 const {db,folder}=local(t),client=fixture();client.options.failPdf=true;let report=await collectInvoices(db,client,{directory:folder});assert.equal(report.status,'partial');assert.equal(report.pdf_missing,1);assert.equal(invoiceArchiveState(db).records.length,3);
 client.options.failPdf=false;report=await collectInvoices(db,client,{directory:folder});assert.equal(report.status,'api_complete');assert.ok(invoiceArchiveState(db).records.every(r=>r.pdf.length===1));
 client.options.duplicate=true;report=await collectInvoices(db,client,{directory:folder});assert.equal(report.status,'partial');assert.ok(report.errors.some(e=>e.error.includes('重複')));assert.equal(invoiceArchiveState(db).records.length,3);
});
test('原本ファイルは名前をパスとして使わず保全し、金額文字列を丸めず集計する',t=>{
 const {db,folder}=local(t),file=storeInvoiceFile(db,{office_id:'../../office',kind:'pdf',name:'../../outside.pdf',bytes:pdf},folder);assert.ok(file.id);assert.ok(!fs.existsSync(path.join(folder,'..','outside.pdf')));assert.equal(decimalTotal(['100.10','0.25','-1.35']),'99');assert.equal(decimalTotal(['9007199254740993','1']),'9007199254740994');assert.equal(decimalTotal(['未設定']),null);
});
test('中断後も取得済み原本を保持し、再開で不足分を取得できる',async t=>{
 const {db,folder}=local(t),client=fixture();let cancel=false;
 const report=await collectInvoices(db,client,{directory:folder,cancelled:()=>cancel,onProgress:r=>{if(r.resources.billings?.received===1)cancel=true;}});assert.equal(report.status,'cancelled');assert.ok(invoiceArchiveState(db).records.some(r=>r.external_id==='bill-1'));const rawCount=db.prepare('SELECT COUNT(*) n FROM invoice_archive_snapshots').get().n;cancel=false;
 await collectInvoices(db,client,{directory:folder});assert.equal(invoiceArchiveState(db).records.length,3);assert.ok(db.prepare('SELECT COUNT(*) n FROM invoice_archive_snapshots').get().n>=rawCount);
});
