import {invoiceConnection} from './invoice-api.mjs';
import {ensureInvoiceArchive,collectInvoices,invoiceArchiveState,invoiceArchiveDocument,invoiceArchiveManifest,storeInvoiceFile} from './invoice-archive.mjs';
import {backupLedger} from './books.mjs';

const csvCell=v=>{const text=String(v??''),safe=!/^[+-]?\d+(?:\.\d+)?$/.test(text)&&/^\s*[=+@-]/.test(text)?"'"+text:text;return '"'+safe.replaceAll('"','""')+'"';};
export function invoiceController(db,{port,body,json,directory='work/invoice-archive',fetchImpl,credentialStore=null,createConnection=invoiceConnection,collect=collectInvoices,backup=backupLedger}={}){
  ensureInvoiceArchive(db);
  db.prepare("UPDATE invoice_archive_runs SET status='interrupted',finished_at=? WHERE status='running'").run(new Date().toISOString());
  let job=null,running=false,cancel=false,connecting=false,active=null,saved=false,restoring=!!credentialStore,restoreError='',savedConnectionTask=null,persistOAuth=true;
  const connection=createConnection({callbackUrl:`http://127.0.0.1:${port}/api/invoice-archive/oauth/callback`,fetchImpl,onOAuthChanged:async value=>{if(credentialStore){if(persistOAuth){await credentialStore.put('invoice',value);saved=true;}else{await credentialStore.remove('invoice');saved=false;}}}});
  const requireIdle=()=>{if(running||connecting)throw Error('取得・接続処理中です。完了または中断後に操作してください');};
  const requestJson=async req=>{if(!req.headers['content-type']?.startsWith('application/json'))throw Error('ローカル画面の入力を使用してください');return JSON.parse((await body(req)).toString('utf8'));};
  const sendFile=(res,file)=>{res.writeHead(200,{'content-type':file.kind==='pdf'?'application/pdf':file.kind==='csv'?'text/csv; charset=utf-8':'application/zip','content-disposition':`${file.kind==='pdf'?'inline':'attachment'}; filename="${file.sha256}.${file.kind}"`,'cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"sandbox; default-src 'none'",'referrer-policy':'no-referrer'});res.end(file.body);};
  const status=()=>({...connection.status(),saved,connecting,restoring,save_supported:credentialStore?.supported??false,error:connection.status().error||restoreError});
  async function connectKey({key,save=true},{restore=false}={}){requireIdle();connecting=true;try{await connection.connectKey(key);if(credentialStore&&!restore){if(save)await credentialStore.put('invoice',{key:key.trim()});else await credentialStore.remove('invoice');}saved=!!credentialStore&&(restore||save);restoreError='';return status();}catch(error){connection.forget();const safe=Error(key?String(error.message).replaceAll(key,'[非表示]'):error.message);safe.status=error.status;throw safe;}finally{connecting=false;}}
  const ready=(async()=>{if(!credentialStore)return;try{saved=(await credentialStore.info('invoice')).saved;const prior=await credentialStore.get('invoice');if(prior?.type==='oauth'){await connection.restoreOAuth(prior);}else if(prior)await connectKey(prior,{restore:true});}catch{restoreError='保存したMF請求書の接続を復元できません。請求書の接続設定を確認してください。会計の接続情報は保持しています';}finally{restoring=false;}})();
  async function connectSaved(){
    await ready;if(connection.status().connected)return;if(savedConnectionTask)return savedConnectionTask;
    const auth=connection.status().oauth;if(auth?.status==='awaiting_approval'||auth?.status==='failed'){
      const e=Error(auth.status==='awaiting_approval'?'MFの許可待ちです。作成した接続リンクから許可を完了してください':connection.status().error||'請求書の接続リンクを作り直してください');e.requires_invoice_setup=true;throw e;
    }
    savedConnectionTask=(async()=>{try{requireIdle();const prior=await credentialStore?.get('invoice')||await credentialStore?.get('accounting');if(prior?.type==='oauth'){connecting=true;try{await connection.restoreOAuth(prior);restoreError='';}finally{connecting=false;}}else{if(!prior?.key){const e=Error('請求書の初回接続が必要です。「請求書の接続を設定」から設定してください。会計のAPIキーの再入力は不要です');e.requires_invoice_setup=true;throw e;}await connectKey({key:prior.key,save:true});}
    }catch(error){const rejected=error.status===401||error.status===403;restoreError=rejected?`保存済みキーはMF請求書APIで認可されませんでした（HTTP ${error.status}）。「請求書の接続を設定」から請求書の読み取り専用接続を設定してください。会計の保存情報は保持しています`:error.message;const e=Error(restoreError);e.requires_invoice_setup=rejected||!!error.requires_invoice_setup;throw e;}})();
    try{return await savedConnectionTask;}finally{savedConnectionTask=null;}
  }
  function start({mode='incremental'}={}){if(!['full','incremental'].includes(mode))throw Error('請求書の取得方式を確認してください');requireIdle();if(!connection.status().connected)throw Error('先にMF請求書へ接続してください');const copy=backup(db,directory+'/backups');running=true;cancel=false;job={status:'starting',backup:copy.file};active=collect(db,connection,{mode,directory:directory+'/files',cancelled:()=>cancel,onProgress:report=>{job={...report,backup:copy.file};}}).then(report=>job={...report,backup:copy.file}).catch(()=>job={status:'partial',error:'MF請求書の取得を完了できませんでした。取得履歴を確認してください',backup:copy.file}).finally(()=>{running=false;});return {started:true,backup:copy.file};}
  const handle=async(req,res,u)=>{
    if(!u.pathname.startsWith('/api/invoice-archive'))return false;
    try{
      if(req.method==='GET'&&u.pathname==='/api/invoice-archive'){await ready;json(res,200,{...invoiceArchiveState(db,Object.fromEntries(u.searchParams)),connection:status(),job,running});return true;}
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/connect-key'){await ready;json(res,200,await connectKey(await requestJson(req)));return true;}
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/oauth/start'){await ready;requireIdle();const input=await requestJson(req),result=connection.beginOAuth(input);persistOAuth=input.save!==false;restoreError='';json(res,200,result);return true;}
      if(req.method==='GET'&&u.pathname==='/api/invoice-archive/oauth/callback'){
        let success=false;try{await ready;requireIdle();connecting=true;try{await connection.finishOAuth(u.searchParams);restoreError='';success=true;}finally{connecting=false;}}catch(error){restoreError='';connection.setError(error.safeOAuth?error.message:'MF請求書の接続を完了できませんでした。接続リンクを作り直してください',{stage:error.safeOAuth?error.stage:'callback',code:error.safeOAuth?error.oauthCode||null:null,http_status:error.safeOAuth?error.status||null:null});}
        res.writeHead(302,{Location:'/invoice-archive?connection='+(success?'ok':'failed')+(success?'':'#oauthSettings'),'cache-control':'no-store','referrer-policy':'no-referrer'});res.end();return true;
      }
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/forget'){await ready;requireIdle();await requestJson(req);await credentialStore?.remove('invoice');connection.forget();saved=false;restoreError='';json(res,200,{forgotten:true});return true;}
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/start'){
        await ready;const input=await requestJson(req);if(!input||Object.keys(input).some(k=>k!=='mode')||input.mode&&!['full','incremental'].includes(input.mode))throw Error('請求書の取得方式を確認してください');await connectSaved();json(res,202,start(input));return true;
      }
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/cancel'){await requestJson(req);cancel=true;json(res,200,{cancel_requested:true});return true;}
      const document=u.pathname.match(/^\/api\/invoice-archive\/document\/(\d+)(\/json)?$/);
      if(req.method==='GET'&&document){const detail=invoiceArchiveDocument(db,Number(document[1]));
        if(document[2]){const raw=db.prepare('SELECT body FROM invoice_archive_snapshots WHERE id=?').get(detail.snapshot_id);res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-disposition':`attachment; filename="invoice-${detail.id}.json"`,'cache-control':'no-store'});res.end(raw.body);}else json(res,200,detail);return true;
      }
      const file=u.pathname.match(/^\/api\/invoice-archive\/file\/(\d+)$/);
      if(req.method==='GET'&&file){const stored=db.prepare('SELECT * FROM invoice_archive_files WHERE id=?').get(Number(file[1]));if(!stored)throw Error('保管ファイルが見つかりません');sendFile(res,stored);return true;}
      if(req.method==='POST'&&u.pathname==='/api/invoice-archive/attachment'){
        if(!req.headers['content-type']?.startsWith('application/octet-stream'))throw Error('ファイルを選択してください');
        const name=u.searchParams.get('name')||'',kind=name.split('.').at(-1).toLowerCase(),office_id=u.searchParams.get('office')||connection.status().office?.id||'manual';
        const record_id=u.searchParams.get('record_id')?Number(u.searchParams.get('record_id')):null;
        const stored=storeInvoiceFile(db,{office_id,record_id,kind,name,bytes:await body(req,32_000_000)},directory+'/files');json(res,200,stored);return true;
      }
      if(req.method==='GET'&&u.pathname==='/api/invoice-archive/export'){
        const format=u.searchParams.get('format');if(format==='csv'){const state=invoiceArchiveState(db,Object.fromEntries(u.searchParams)),rows=[['種類','MF ID','番号','日付','取引先','件名','金額（原文）','PDF保全数','保管版の内容SHA-256（明細を含む）'],...state.records.map(r=>[r.kind,r.external_id,r.number,r.date,r.partner,r.title,r.total,r.pdf.length,r.sha256])];res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="mf-invoice-archive.csv"','cache-control':'no-store'});res.end('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'));}else{res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="mf-invoice-manifest.json"','cache-control':'no-store'});res.end(JSON.stringify(invoiceArchiveManifest(db),null,2));}return true;
      }
      json(res,404,{error:'請求書保管の操作が見つかりません'});return true;
    }catch(error){json(res,400,{error:error.message,...(error.requires_invoice_setup?{requires_invoice_setup:true,setup_url:'/invoice-archive#oauthSettings'}:{})});return true;}
  };
  handle.isRunning=()=>running;handle.progress=()=>job;handle.ready=ready;handle.connection=status;handle.runLatest=async()=>{await ready;if(running&&active)return active;await connectSaved();start();return active;};
  return handle;
}
