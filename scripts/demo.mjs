import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {openLedger} from '../src/db.mjs';import {seedDemo} from '../src/demo-data.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),demoHome=path.join(root,'work','demos');fs.mkdirSync(demoHome,{recursive:true});const directory=fs.mkdtempSync(path.join(demoHome,'demo-'));
const db=openLedger(path.join(directory,'ledger.sqlite'));seedDemo(db);db.close();
const port=process.env.DEMO_PORT||'4318';console.log('架空データのデモ：http://127.0.0.1:'+port+'（外部連携は無効）');
const child=spawn(process.execPath,['--experimental-sqlite',path.join(root,'src','server.mjs')],{cwd:root,env:{...process.env,PORT:port,LEDGER_DB:path.join(directory,'ledger.sqlite'),MONEYXMATE_DATA_HOME:path.join(directory,'data-management'),MONEYXMATE_CREDENTIAL_DIR:path.join(directory,'credentials')},stdio:'inherit',windowsHide:true});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>child.kill(signal));child.on('exit',code=>{process.exitCode=code??1;});child.on('error',e=>{console.error(e.message);process.exitCode=1;});
