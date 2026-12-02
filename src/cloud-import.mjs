import {latestImportCheck} from './import-check-state.mjs';
const now=()=>new Date().toISOString();
export function cloudSources({direct,moneytree,invoice,holdings,bankReference,mercoin}){return [
 {id:'accounting',label:'MF会計・確定申告',available:async()=>{await direct.ready;return direct.connection().connected;},unavailable:()=>direct.connection().error||'初回の接続・APIキー保存が必要です',run:()=>direct.runLatest(),progress:()=>{const j=direct.progress?.();return j?j.stage||`${j.received||0}件・${j.pages||0}ページ`:'';}},
 {id:'moneytree',group:'moneytree',label:'Moneytreeの明細・残高（ChatGPT）',available:async()=>!!(await moneytree.state()).bridge.available,unavailable:()=> 'ChatGPT経由の明細・残高は未設定です。Claude連携またはCSV・JSONも利用できます。',run:trigger=>moneytree.runLatest(trigger),progress:async()=> (await moneytree.state()).job?.stage||''},
 {id:'invoice',label:'MF請求書',available:async()=>{await invoice.ready;return invoice.connection().connected;},unavailable:()=>invoice.connection().error||'初回の請求書接続が必要です',run:()=>invoice.runLatest(),progress:()=>{const r=invoice.progress?.()?.resources||{};return Object.entries(r).filter(([,v])=>v.status==='running').map(([k,v])=>({partners:'取引先',items:'品目',billings:'請求書',quotes:'見積書',sent_histories:'送付履歴'}[k]||'帳票')+' '+(v.received||0)+'件').join(' / ');}},
 ...(mercoin?[{id:'mercoin',label:'メルコインの銘柄別円換算',enabled:mercoin.enabled,available:()=>true,run:mercoin.run}]:[]),
 ...(holdings?[{id:'holdings',group:'moneytree',label:'Moneytreeの保有銘柄（Claude）',enabled:holdings.enabled,available:()=>true,run:(_trigger,rows)=>holdings.run({discover:rows?.find(r=>r.id==='moneytree')?.status!=='complete'})}]:[]),
 ...(bankReference?['accounts','transactions'].map(kind=>({
   id:'claude-'+kind,group:'moneytree',label:kind==='accounts'?'Claudeの口座残高（参照用）':'Claudeの直近30日の明細（参照用）',
   enabled:holdings.enabled,when:rows=>rows.find(r=>r.id==='moneytree')?.status!=='complete' && rows.find(r=>r.id==='holdings')?.status!=='needs_setup',available:()=>true,
   run:()=>bankReference.run(kind)
 })):[])];}
export function cloudImportController(db,{body,json,sources,afterImport=()=>null}={}){
 db.exec(`CREATE TABLE IF NOT EXISTS cloud_import_runs(id INTEGER PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,trigger TEXT NOT NULL,status TEXT NOT NULL,stage TEXT NOT NULL,started_at TEXT NOT NULL,finished_at TEXT,report_json TEXT NOT NULL);`);
 db.prepare("UPDATE cloud_import_runs SET status='interrupted',stage='前回の更新が中断されています。再実行できます',finished_at=? WHERE status='running'").run(now());let active=null,busy=false;
 const get=id=>{const row=id?db.prepare('SELECT * FROM cloud_import_runs WHERE id=?').get(id):db.prepare('SELECT * FROM cloud_import_runs ORDER BY id DESC LIMIT 1').get();return row?{...row,request_key:undefined,report:JSON.parse(row.report_json),report_json:undefined}:null;};
 const save=(id,status,stage,report)=>db.prepare('UPDATE cloud_import_runs SET status=?,stage=?,report_json=?,finished_at=? WHERE id=?').run(status,stage,JSON.stringify(report),status==='running'?null:now(),id);
 async function collect(id,trigger,report,selected){
  try{for(let i=0;i<selected.length;i++){const source=selected[i],row=report.sources[i];try{if(source.when&&!source.when(report.sources)){row.status='skipped';continue;}if(!await source.available()){row.status='needs_setup';row.message=source.unavailable();save(id,'running',source.label+'は設定が必要です',report);continue;}
    row.status='running';save(id,'running',source.label+'を取得中',report);const result=await source.run(trigger,report.sources),r=result?.report||result;
    if(result?.status==='needs_setup'){row.status='needs_setup';row.message=result.message||result.error||source.unavailable?.();save(id,'running',source.label+'の接続案内',report);continue;}
    if(source.id==='mercoin'){
      row.quotes=r.quotes;row.failures=r.failures;
      if(r.status==='partial'){Object.assign(row,{status:'partial',received:r.received,inserted:r.inserted,duplicates:r.duplicates,message:r.error});continue;}
    }
    if(!['complete','api_complete'].includes(result?.status)||r?.verification?.error_count>0||r?.verification?.status==='failed')throw Error(result?.error||r?.error||'取得または自動検算を完了できませんでした');
    Object.assign(row,{status:'complete',message:'取得・保存が完了しました',received:r.received??r.resources?.billings?.received??0,inserted:r.inserted??r.transactions?.inserted??0,duplicates:r.duplicates??r.transactions?.duplicates??0,revisions:r.revisions??0,run_id:result.id??r.id??r.run_id,pending:r.projection?.pending??0,...(r.journals?{journals:r.journals}:{})});
    if(source.id==='holdings')row.accounts=r.accounts;
    if(source.id==='invoice'){row.billings=r.resources?.billings?.received||0;row.quotes=r.resources?.quotes?.received||0;row.pdf_missing=r.pdf_missing||0;row.pdf_saved=r.pdf_saved||0;row.sync_mode=r.mode||'full';row.pdf_reused=r.pdf_reused||0;row.repaired=r.repaired||0;}
   }catch(error){row.status='failed';row.message=error.message||'取得に失敗しました。詳細取り込みで接続を確認してください';}save(id,'running',source.label+'の処理が終了',report);}
   try{report.recalculation=await afterImport();}catch(error){report.recalculation={status:'failed',error:error.message};}report.completed=report.sources.filter(s=>s.status==='complete').length;report.failed=report.sources.filter(s=>s.status==='failed').length;report.needs_setup=report.sources.filter(s=>s.status==='needs_setup').length;report.verification=latestImportCheck(db);
   const status=report.sources.some(s=>s.status==='partial')||report.recalculation?.status==='failed'&&report.completed?'partial':report.failed?(report.completed?'partial':'failed'):report.completed?'complete':'needs_setup';save(id,status,status==='complete'?report.needs_setup?'接続済みサービスの取得完了（未設定 '+report.needs_setup+'件）':(report.scope==='moneytree'?'Moneytreeの更新が完了しました':'クラウド取り込みが完了しました'):status==='partial'?report.recalculation?.status==='failed'?'取り込み済みですが最新試算の再計算に失敗：'+report.recalculation.error:'一部の取得が完了しました。再確認が必要です':status==='needs_setup'?'クラウド連携は未設定です。詳細取り込みからCSV・JSONを取り込めます':'取得を完了できませんでした',report);
  }catch{save(id,'failed','更新処理が中断されました。取得結果を確認してください',report);}finally{busy=false;}return get(id);
 }
 const handle=async(req,res,u)=>{if(!u.pathname.startsWith('/api/cloud-import'))return false;try{
  if(req.method==='GET'&&u.pathname==='/api/cloud-import'){const value=u.searchParams.get('id');if(value!==null&&!/^[1-9]\d{0,9}$/.test(value))throw Error('取得履歴を確認してください');const job=get(value===null?undefined:Number(value));if(value!==null&&!job){json(res,404,{error:'取得履歴が見つかりません'});return true;}if(job?.status==='running')for(const r of job.report.sources)if(r.status==='running'){try{r.progress=await sources.find(s=>s.id===r.id)?.progress?.();}catch{}}json(res,200,{running:busy,job});return true;}
  if(req.method==='POST'&&u.pathname==='/api/cloud-import/start'){
   if(!req.headers['content-type']?.startsWith('application/json'))throw Error('日々の取り込みボタンから実行してください');const input=JSON.parse((await body(req)).toString('utf8'));if(!input||Object.keys(input).some(k=>!['request_key','trigger','scope'].includes(k))||!/^[-a-zA-Z0-9_]{8,100}$/.test(input.request_key||'')||(input.scope!==undefined&&!['all','moneytree'].includes(input.scope))||!['manual','scheduled'].includes(input.trigger||'manual'))throw Error('更新の依頼を確認してください');
   const prior=db.prepare('SELECT id FROM cloud_import_runs WHERE request_key=?').get(input.request_key);if(prior){json(res,200,{started:false,job:get(prior.id)});return true;}if(busy){json(res,409,{started:false,job:get(),error:'クラウド取り込みを実行中です'});return true;}
   const scope=input.scope||'all';
   const selected=sources.filter(s=>(scope==='all'||s.group===scope)&&(!s.enabled||s.enabled()));
   const report={scope,sources:selected.map(s=>({id:s.id,group:s.group,label:s.label,status:'pending',message:'待機中'}))},trigger=input.trigger||'manual',id=Number(db.prepare("INSERT INTO cloud_import_runs(request_key,trigger,status,stage,started_at,report_json) VALUES(?,?,'running','クラウド取り込みを開始しています',?,?)").run(input.request_key,trigger,now(),JSON.stringify(report)).lastInsertRowid);busy=true;active=collect(id,trigger,report,selected);void active.catch(()=>{busy=false;});json(res,202,{started:true,job:get(id)});return true;
  }json(res,404,{error:'更新の操作が見つかりません'});return true;
 }catch(error){json(res,400,{error:error.message||'更新の依頼を確認してください'});return true;}};
 handle.state=()=>({running:busy,job:get()});return handle;
}
