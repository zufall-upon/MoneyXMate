import {moneyForwardAccountingApi} from './moneyforward-accounting-api.mjs';
import {connectMoneyForward,moneyForwardOffices} from './moneyforward.mjs';
import {ensureDirectImport,collectDirectMf,directImportState,validateDirectRange} from './direct-import.mjs';
import {backupLedger} from './books.mjs';
import {syncRemoteProjection,resolveRemoteProjection,remoteProjectionReview} from './remote-projection.mjs';
import {importFeedSettings} from './mf-feed-settings.mjs';

export function directImportController(db,{body,json,fetchImpl=globalThis.fetch,directory='work/direct-import',credentialStore=null,createApi=moneyForwardAccountingApi,createMcp=connectMoneyForward,collect=collectDirectMf,backup=backupLedger}={}){
  ensureDirectImport(db);
  db.prepare("UPDATE remote_import_runs SET status='interrupted',finished_at=? WHERE status='running'").run(new Date().toISOString());
  syncRemoteProjection(db);
  let client=null,setupClient=null,offices=[],mode=null,busy=false,connecting=false,cancel=false,job=null,active=null,saved=false,restoring=!!credentialStore,restoreError='';
  const idle=()=>{if(busy||connecting)throw Error('取得・接続処理中です');};
  const connection=()=>({connected:!!client,mode,offices:offices.map(({code,name,accounting_periods})=>({code,name,accounting_periods})),running:busy,connecting,restoring,saved,save_supported:credentialStore?.supported??false,error:restoreError});
  const input=async req=>{if(!req.headers['content-type']?.startsWith('application/json'))throw Error('ローカルの取り込み画面を使用してください');return JSON.parse((await body(req)).toString('utf8'));};
  async function connectKey({key,transport='api',save=true},{restore=false}={}){
    idle();connecting=true;
    try{
      if(typeof key!=='string'||!key.trim()||key.length>8000||/[\r\n]/.test(key)||!['api','mcp'].includes(transport))throw Error('APIキーと接続方式を確認してください');
      key=key.trim();const candidate=transport==='api'?createApi(key,fetchImpl):await createMcp(key,fetchImpl),available=(await moneyForwardOffices(candidate)).filter(o=>o.type==='INDIVIDUAL');
      if(!available.length)throw Error('参照できる個人事業者がありません');if(available.some(o=>!/^[a-z\d]{4}-[a-z\d]{4}$/i.test(o.code)))throw Error('事業者番号を確認できません');
      if(credentialStore&&!restore){if(save)await credentialStore.put('accounting',{key,transport,office_code:available.length===1?available[0].code:null});else await credentialStore.remove('accounting');}
      client=candidate;setupClient=()=>transport==='mcp'?candidate:createMcp(key,fetchImpl);offices=available;mode=transport;saved=!!credentialStore&&(restore||save);restoreError='';return connection();
    }catch(error){throw Error(key?String(error.message).replaceAll(key,'[非表示]'):error.message);}finally{connecting=false;}
  }
  const ready=(async()=>{if(!credentialStore)return;try{saved=(await credentialStore.info('accounting')).saved;const prior=await credentialStore.get('accounting');if(prior)await connectKey(prior,{restore:true});}catch{restoreError='保存したMF会計の接続を復元できません。詳細取り込みでキーを保存し直すか、接続を確認してください';}finally{restoring=false;}})();
  async function start(request){
    idle();if(!client)throw Error('先にMFへ接続してください');const office=offices.find(o=>o.code===request.office_code);if(!office)throw Error('取得する事業者を選んでください');validateDirectRange(request.start_date,request.end_date);
    busy=true;cancel=false;job={status:'running',office_name:office.name,start_date:request.start_date,end_date:request.end_date,pages:0,received:0};let preparedOK,preparedFailed;
    const prepared=new Promise((resolve,reject)=>{preparedOK=resolve;preparedFailed=reject;});
    active=(async()=>{let copy;try{if(saved&&credentialStore){const prior=await credentialStore.get('accounting');if(prior&&prior.office_code!==office.code)await credentialStore.put('accounting',{...prior,office_code:office.code});}copy=backup(db,directory+'/backups');preparedOK(copy);}catch{job={...job,status:'partial',error:'保存前の準備を完了できませんでした。接続情報とバックアップを確認してください'};preparedFailed(Error(job.error));busy=false;return job;}
      try{let settings;const settingsPresent=db.prepare("SELECT 1 FROM mcp_snapshots WHERE provider='moneyforward' AND scope=? AND method='mfc_ca_getJournalRules' LIMIT 1").get(office.code);if(!settingsPresent&&credentialStore&&collect===collectDirectMf){job={...job,stage:'MFの口座・科目・保存ルールを初回取得中'};const setup=await setupClient();settings=await importFeedSettings(db,setup,office);if(setup!==client)await setup.close?.();}const report=await collect(db,client,{office,start_date:request.start_date,end_date:request.end_date,transport:mode,journal_sync:collect===collectDirectMf},{cancelled:()=>cancel,onProgress:r=>{job=r;}});return job={...report,...(settings?{initial_settings:settings}:{})};}catch(error){return job={status:'partial',error:error.message||'取得を完了できませんでした。保存済み原本と取得履歴を確認してください'};}finally{busy=false;}})();
    const copy=await prepared;return {started:true,backup:copy.file};
  }
  const handle=async(req,res,u)=>{
    if(!u.pathname.startsWith('/api/direct-import'))return false;
    try{
      if(req.method==='GET'&&u.pathname==='/api/direct-import'){await ready;json(res,200,{...directImportState(db,Object.fromEntries(u.searchParams)),connection:connection(),job});return true;}
      if(req.method==='GET'&&u.pathname==='/api/direct-import/review'){json(res,200,remoteProjectionReview(db,u.searchParams.get('from')||undefined,u.searchParams.get('to')||undefined));return true;}
      if(req.method==='POST'&&u.pathname==='/api/direct-import/resolve'){idle();json(res,200,resolveRemoteProjection(db,await input(req)));return true;}
      if(req.method==='POST'&&u.pathname==='/api/direct-import/connect'){
        await ready;json(res,200,await connectKey(await input(req)));return true;
      }
      if(req.method==='POST'&&u.pathname==='/api/direct-import/start'){
        await ready;json(res,202,await start(await input(req)));return true;
      }
      if(req.method==='POST'&&u.pathname==='/api/direct-import/cancel'){await input(req);cancel=true;json(res,200,{cancel_requested:true});return true;}
      if(req.method==='POST'&&u.pathname==='/api/direct-import/forget'){await ready;idle();await input(req);await credentialStore?.remove('accounting');client=null;offices=[];mode=null;saved=false;restoreError='';json(res,200,{forgotten:true});return true;}
      const record=u.pathname.match(/^\/api\/direct-import\/record\/(\d+)$/);
      if(req.method==='GET'&&record){const row=db.prepare('SELECT * FROM remote_import_transactions WHERE id=?').get(Number(record[1]));if(!row)throw Error('取得原明細が見つかりません');json(res,200,{...row,original:JSON.parse(row.payload_json),payload_json:undefined});return true;}
      const snapshot=u.pathname.match(/^\/api\/direct-import\/snapshot\/(\d+)$/);
      if(req.method==='GET'&&snapshot){const row=db.prepare('SELECT body,sha256 FROM remote_import_snapshots WHERE id=?').get(Number(snapshot[1]));if(!row)throw Error('取得原本が見つかりません');res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-disposition':'attachment; filename="mf-response.json"','x-source-sha256':row.sha256});res.end(row.body);return true;}
      json(res,404,{error:'取得操作が見つかりません'});return true;
    }catch(error){json(res,400,{error:error.message});return true;}
  };
  handle.progress=()=>job;handle.ready=ready;handle.connection=connection;handle.close=async()=>{await ready;if(busy||connecting)throw Error('取得・接続処理中です');await client?.close?.();client=null;};
  handle.runLatest=async()=>{await ready;if(busy&&active)return active;if(!client)throw Error('MF会計の初回接続が必要です');let preferred=credentialStore?(await credentialStore.get('accounting'))?.office_code:null;
    if(!offices.some(o=>o.code===preferred))preferred=db.prepare("SELECT office_code FROM remote_import_runs WHERE status='complete' ORDER BY id DESC LIMIT 1").get()?.office_code;
    const office=offices.find(o=>o.code===preferred)||(offices.length===1?offices[0]:null);if(!office)throw Error('詳細取り込みでMF会計の事業者を一度選択してください');
    const end=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),last=db.prepare("SELECT MAX(end_date) d FROM remote_import_runs WHERE office_code=? AND status='complete' AND end_date<=?").get(office.code,end).d,from=last?new Date(Date.parse(last+'T00:00:00Z')-7*86400000).toISOString().slice(0,10):end.slice(0,4)+'-01-01';await start({office_code:office.code,start_date:from,end_date:end});return active;};
  return handle;
}
