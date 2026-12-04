import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';import {createFullBackup,verifyFullBackup,stageBackup,databaseSummary} from '../src/data-backup.mjs';import {readDataContext,dataManager,selectedLedgerFile} from '../src/data-manager.mjs';
test('フォルダーを移動しても選択した帳簿と元に戻す帳簿を移動先から開く',async t=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'moneyxmate-portable-'));
 t.after(()=>fs.rm(temp,{recursive:true,force:true}));
 const first=path.join(temp,'before'),second=path.join(temp,'after');
 const base=path.join(first,'work','ledger.sqlite'),home=path.join(first,'work','data-management');
 const selected=path.join(home,'datasets','fixture','ledger.sqlite');
 await fs.mkdir(path.dirname(selected),{recursive:true});
 await fs.writeFile(base,'base');await fs.writeFile(selected,'selected');
 await fs.writeFile(path.join(home,'active.json'),JSON.stringify({id:'selected',mode:'test',file:selected,return_to:{id:'original',mode:'normal',file:base}}));
 readDataContext(base,home);
 await fs.rename(first,second);
 const nextBase=path.join(second,'work','ledger.sqlite'),nextHome=path.join(second,'work','data-management');
 const moved=readDataContext(nextBase,nextHome);
 assert.equal(moved.file,path.join(nextHome,'datasets','fixture','ledger.sqlite'));
 assert.equal(moved.return_to.file,nextBase);
 await fs.unlink(moved.file);
 assert.throws(()=>readDataContext(nextBase,nextHome),/見つかりません/);
});

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'moneyxmate-data-manager-')),canonical=await fs.realpath(root),dataRoot=path.join(root,'work'),credentialDirectory=path.join(root,'credentials');await fs.mkdir(dataRoot);await fs.mkdir(credentialDirectory);await fs.mkdir(path.join(root,'src'));await fs.writeFile(path.join(root,'src','app.mjs'),'// fixture app');
 const file=path.join(dataRoot,'ledger.sqlite'),db=openLedger(file),expense=db.prepare("SELECT id FROM accounts WHERE name='通信費'").get().id,bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
 postEntry(db,{occurred_on:'2027-01-01',description:'元の仕訳',lines:[{account_id:expense,debit_yen:321},{account_id:bank,credit_yen:321}]});db.prepare('INSERT INTO closing_import_files(sha256,contents) VALUES(?,?)').run('original-bytes',Buffer.from([0,255,32,128]));
 for(const name of ['imports','invoice-archive/files','moneytree-sync/backups'])await fs.mkdir(path.join(dataRoot,name),{recursive:true});await fs.writeFile(path.join(dataRoot,'imports','original.csv'),'日付,摘要\n2027-01-01,元原本');await fs.writeFile(path.join(dataRoot,'invoice-archive/files','original.pdf'),'%PDF-fixture');await fs.writeFile(path.join(dataRoot,'moneytree-sync/backups','must-not-recurse.sqlite'),'old backup');
 const cipher=JSON.stringify({format:'dpapi-current-user-v1',data:Buffer.from('ciphertext fixture').toString('base64')});await fs.writeFile(path.join(credentialDirectory,'mf-accounting.dpapi'),cipher);
 let runtime={db,dataRoot,ready:Promise.resolve(),busy:()=>false},context={id:randomUUID(),file,mode:'normal',label:'通常の帳簿'},manager,activationFailure=false;const home=path.join(dataRoot,'management');
 manager=dataManager({root,home,baseFile:file,credentialDirectory,getRuntime:()=>runtime,getContext:()=>context,activate:async next=>{if(activationFailure)throw Error('fixture activation failure');runtime.db.close();runtime={...runtime,db:openLedger(next.file),dataRoot:path.dirname(next.file)};context=next;manager.persist(next);},body:async()=>Buffer.from('{}'),json:()=>{}});
 t.after(async()=>{runtime.db.close();assert.equal(await fs.realpath(root),canonical);assert.ok(path.basename(root).startsWith('moneyxmate-data-manager-'));await fs.rm(root,{recursive:true});});
 async function job(kind,input={}){manager.start(kind,input);const until=Date.now()+15000;while(manager.getJob().status==='running'){assert.ok(Date.now()<until,'job timeout');await new Promise(r=>setTimeout(r,10));}return manager.getJob();}
 return {root,dataRoot,credentialDirectory,home,file,cipher,manager,job,get runtime(){return runtime;},get context(){return context;},failActivation(){activationFailure=true;}};
}
test('完全バックアップは原本・PDF・暗号化接続情報を保管し、別の保存先への復元で全テーブルと実バイトが一致する',async t=>{
 const f=await fixture(t),saved=await createFullBackup({db:f.runtime.db,root:f.root,dataRoot:f.dataRoot,credentialDirectory:f.credentialDirectory,destinationRoot:path.join(f.root,'copies')});
 assert.equal(saved.summary.counts.journals,1);assert.ok(!saved.manifest.files.some(e=>e.file.includes('/backups/')));assert.ok(saved.manifest.files.some(e=>e.file==='app/src/app.mjs'));
 assert.equal(await fs.readFile(path.join(saved.directory,'connections/mf-accounting.dpapi'),'utf8'),f.cipher);
 const target=path.join(f.root,'restored');const summary=await stageBackup(saved,target);assert.deepEqual(summary.tables,saved.summary.tables);assert.equal(await fs.readFile(path.join(target,'imports/original.csv'),'utf8'),'日付,摘要\n2027-01-01,元原本');assert.equal(await fs.readFile(path.join(target,'invoice-archive/files/original.pdf'),'utf8'),'%PDF-fixture');
 const db=openLedger(path.join(target,'ledger.sqlite'));assert.deepEqual(Buffer.from(db.prepare('SELECT contents FROM closing_import_files').get().contents),Buffer.from([0,255,32,128]));db.close();
 await fs.writeFile(path.join(saved.directory,'originals/work/imports/original.csv'),'broken');await assert.rejects(verifyFullBackup(saved.directory),/破損|変更/);
});
test('画面用ジョブで検証→復元、空の再取り込みテスト→元の帳簿へ復帰ができ、接続情報は維持する',async t=>{
 const f=await fixture(t),created=await f.job('backup');assert.equal(created.status,'complete',created.error);const saved=created.result.backup;
 const verification=await f.job('verify',{path:saved.directory});assert.equal(verification.status,'complete',verification.error);const token=verification.result.preview.token;
 const testJob=await f.job('test',{confirm:true});assert.equal(testJob.status,'complete',testJob.error);assert.equal(f.context.mode,'test');assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);assert.equal(readDataContext(f.file,f.home).mode,'test');assert.equal(selectedLedgerFile(f.file,f.home),f.context.file);
 assert.equal(await fs.readFile(path.join(f.credentialDirectory,'mf-accounting.dpapi'),'utf8'),f.cipher);
 f.runtime.db.prepare("INSERT INTO source_transactions(source,source_account,occurred_on,description,amount_yen,payload_json,fingerprint) VALUES('fixture','bank','2027-01-01','test only',-10,'{}','test-only')").run();
 const stale=await f.job('restore',{confirm:true,token});assert.equal(stale.status,'failed');assert.match(stale.error,/もう一度検証/);
 const returned=await f.job('return',{confirm:true});assert.equal(returned.status,'complete',returned.error);assert.equal(f.context.mode,'normal');assert.equal(f.context.file,f.file);assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n,0);
 const v=await f.job('verify',{path:saved.directory}),restored=await f.job('restore',{confirm:true,token:v.result.preview.token});assert.equal(restored.status,'complete',restored.error);assert.notEqual(f.context.file,f.file);assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);assert.equal(await fs.readFile(path.join(f.runtime.dataRoot,'imports/original.csv'),'utf8'),'日付,摘要\n2027-01-01,元原本');
});
test('不完全・改変済みバックアップ、パス逸脱、処理中の取り込みは元データを変更せず拒否する',async t=>{
 const f=await fixture(t),j=await f.job('backup'),directory=j.result.backup.directory,manifest=JSON.parse(await fs.readFile(path.join(directory,'manifest.json'),'utf8'));manifest.files[0].file='../escape.sqlite';await fs.writeFile(path.join(directory,'manifest.json'),JSON.stringify(manifest));
 const bad=await f.job('verify',{path:directory});assert.equal(bad.status,'failed');assert.equal(f.context.file,f.file);assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);
 f.runtime.busy=()=>true;const busy=await f.job('test',{confirm:true});assert.equal(busy.status,'failed');assert.match(busy.error,/取り込み・接続処理中/);assert.equal(f.context.file,f.file);
});
test('復元先への切替失敗に備えて直前の完全バックアップを残し、元の帳簿を維持する',async t=>{
 const f=await fixture(t),j=await f.job('backup'),v=await f.job('verify',{path:j.result.backup.directory});f.failActivation();const result=await f.job('restore',{confirm:true,token:v.result.preview.token});assert.equal(result.status,'failed');assert.equal(f.context.file,f.file);assert.equal(f.runtime.db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);const folders=await fs.readdir(path.join(f.dataRoot,'full-backups'));assert.equal(folders.length,2);for(const folder of folders)assert.equal((await verifyFullBackup(path.join(f.dataRoot,'full-backups',folder))).summary.integrity,'ok');
});
test('従来のSQLite単体も検証して復元できる',async t=>{
 const f=await fixture(t),j=await f.job('backup'),sqlite=path.join(j.result.backup.directory,'ledger.sqlite'),v=await f.job('verify',{path:sqlite});assert.equal(v.status,'complete',v.error);assert.equal(v.result.preview.kind,'sqlite');const r=await f.job('restore',{confirm:true,token:v.result.preview.token});assert.equal(r.status,'complete',r.error);assert.equal(databaseSummary(f.context.file).counts.journals,1);
});
test('接続情報は通常維持し、指定したときだけ暗号化した保存情報を戻す。切替失敗時は現在の保存情報に戻す',async t=>{
 const f=await fixture(t),j=await f.job('backup'),directory=j.result.backup.directory,file=path.join(f.credentialDirectory,'mf-accounting.dpapi'),newer=JSON.stringify({format:'dpapi-current-user-v1',data:Buffer.from('newer cipher').toString('base64')});await fs.writeFile(file,newer);
 let v=await f.job('verify',{path:directory}),r=await f.job('restore',{confirm:true,token:v.result.preview.token});assert.equal(r.status,'complete',r.error);assert.equal(await fs.readFile(file,'utf8'),newer);
 v=await f.job('verify',{path:directory});r=await f.job('restore',{confirm:true,token:v.result.preview.token,restore_connections:true});assert.equal(r.status,'complete',r.error);assert.equal(await fs.readFile(file,'utf8'),f.cipher);
 await fs.writeFile(file,newer);v=await f.job('verify',{path:directory});f.failActivation();r=await f.job('restore',{confirm:true,token:v.result.preview.token,restore_connections:true});assert.equal(r.status,'failed');assert.equal(await fs.readFile(file,'utf8'),newer);
});
