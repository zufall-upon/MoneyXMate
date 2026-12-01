import fs from 'node:fs';import path from 'node:path';import {assertLedgerIdentity} from './ledger-identity.mjs';import {openLedger} from './db.mjs';import {ensureApplicationSettings} from './application-settings.mjs';
// Only a genuinely new installation gets a pending, empty database. A missing
// selected database or WAL is a recovery error, never a new installation.
export function prepareFirstRun(baseFile,home){
 const marker=path.join(home,'installation.json'),pointer=path.join(home,'active.json');
 if(fs.existsSync(pointer))return {fresh:false};
 if(fs.existsSync(baseFile)){assertLedgerIdentity(baseFile);fs.mkdirSync(home,{recursive:true});if(!fs.existsSync(marker))fs.writeFileSync(marker,JSON.stringify({format:1,created_at:new Date().toISOString()}),{flag:'wx'});return {fresh:false};}

 if(fs.existsSync(marker)||fs.existsSync(baseFile+'-wal')||fs.existsSync(baseFile+'-shm'))throw Error('使用していた帳簿が見つかりません。バックアップを確認してください。空の帳簿は作成しません');
 fs.mkdirSync(home,{recursive:true});fs.writeFileSync(marker,JSON.stringify({format:1,created_at:new Date().toISOString(),pending:true}),{flag:'wx'});
 let db;try{db=openLedger(baseFile);ensureApplicationSettings(db);db.exec('PRAGMA wal_checkpoint(TRUNCATE)');}finally{db?.close();}return {fresh:true};
}
