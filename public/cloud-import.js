const number=n=>Number(n||0).toLocaleString('ja-JP');
const time=s=>s?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(new Date(s)):'';
const mark={complete:'✓ ',failed:'! ',needs_setup:'○ ',running:'↻ ',pending:'◷ '};
function sourceDescription(s){
 if(s.id==='mercoin'&&s.quotes?.length)return s.quotes.map(q=>'1 '+q.symbol+' ＝ '+number(q.price)+'円 ／ '+time(q.stamp)).join('、')+(s.failures?.length?' ／ '+s.message:'');
 if(s.status!=='complete')return s.progress||s.message||'待機中';
 if(s.id==='invoice'){
  const message=s.sync_mode==='incremental'?'差分更新：追加 '+number(s.inserted)+'件・更新 '+number(s.revisions)+'件・変更なし '+number(s.duplicates)+'件 / PDF保存 '+number(s.pdf_saved)+'件・再利用 '+number(s.pdf_reused)+'件':'全期間確認：請求書 '+number(s.billings)+'件・見積書 '+number(s.quotes)+'件';
  return message+(s.pdf_missing?' / PDF未保全 '+number(s.pdf_missing)+'件':'');
 }
 if(s.id==='holdings')return number(s.accounts)+'口座・保有銘柄 '+number(s.received)+'件';
 if(s.id==='mercoin'&&s.price!=null)return '1 ETH ＝ '+number(s.price)+'円 ／ '+time(s.price_at)+' 配信';
 if(s.id.startsWith('claude-'))return number(s.received)+'件を参照用に保存';
 let message='追加 '+number(s.inserted)+'件・取込済み '+number(s.duplicates)+'件';
 if(s.journals?.status==='complete')message+=' ／ MF仕訳：追加 '+number(s.journals.inserted)+'件・更新 '+number(s.journals.updated)+'件・変更なし '+number(s.journals.existing)+'件';
 return message;
}
export function mountCloudImport({trigger,detailsButton,openDetails,main,moneytreeButton,moneytreeStatus}){
 const panel=document.createElement('details');
 panel.id='cloudImportStatus';panel.className='cloud-import-status';panel.hidden=true;
 panel.innerHTML='<summary id="cloudImportSummary">クラウド取り込み</summary><div id="cloudImportSources" class="cloud-import-sources"></div><div class="cloud-import-footer"><span id="cloudImportVerification"></span><button type="button" class="secondary" data-cloud-details>詳細取り込みを開く</button></div>';
 main.prepend(panel);
 const $=id=>panel.querySelector('#'+id),buttonLabel=moneytreeButton.textContent;
 let alive=true,timer,starting=false,watched=null,notified=null,inFlight=null,generation=0;
 async function request(url,init){
  const r=await fetch(url,init),data=await r.json();
  if(!r.ok&&!(r.status===409&&data.job))throw Error(data.error||'更新状況を確認できません');
  return data;
 }
 function setBusy(busy){
  trigger.disabled=moneytreeButton.disabled=busy;
  trigger.textContent=busy?'取り込み中…':'日々の取り込み';
  moneytreeButton.textContent=busy?'更新中…':buttonLabel;
 }
 function render({running,job}){
  if(!alive)return;
  running=!!running||job?.status==='running';
  setBusy(starting||running);
  if(!job){moneytreeStatus.textContent='設定済みの連携で更新できます。';return;}
  panel.hidden=false;
  panel.dataset.accent=running?'info':job.status==='complete'?(job.report.needs_setup?'info':'positive'):job.status==='needs_setup'?'info':'negative';
  $('cloudImportSummary').textContent=(running?'↻ ':job.status==='complete'?'✓ ':'△ ')+job.stage+(job.finished_at?' '+time(job.finished_at)+'（日本時間）':'');
  $('cloudImportSources').replaceChildren();
  const moneytreeLines=[];
  for(const s of job.report.sources||[]){
   if(s.status==='skipped')continue;
   const row=document.createElement('div'),label=document.createElement('strong'),description=document.createElement('span');
   row.className='cloud-import-source';row.dataset.accent=s.status==='complete'?'positive':s.status==='failed'?'negative':'info';
   label.textContent=(mark[s.status]||'')+s.label;description.textContent=sourceDescription(s);row.append(label,description);
   $('cloudImportSources').append(row);
   if(s.group==='moneytree'||s.id==='moneytree'||s.id==='holdings'||s.id.startsWith('claude-'))moneytreeLines.push(row.cloneNode(true));
  }
  moneytreeStatus.replaceChildren(...moneytreeLines);
  if(job.finished_at){const stamp=document.createElement('small');stamp.textContent='更新結果 '+time(job.finished_at)+'（日本時間）';moneytreeStatus.append(stamp);}
  if(job.status==='interrupted'||job.report.recalculation?.status==='failed')moneytreeStatus.append(document.createTextNode(job.stage));
  const v=job.report.verification;
  $('cloudImportVerification').textContent=v?'自動検算：'+(v.error_count?'不一致あり':number(v.passed)+'項目一致')+' / 確認事項 '+number(v.issue_count)+'件'+(job.report.recalculation?.status==='complete'?' ／ 最新実績で試算を再計算済み':''):'';
  clearTimeout(timer);
  if(running){watched=job.id;timer=setTimeout(()=>void refresh(),1400);}
  else if(watched===job.id&&notified!==job.id){
   notified=job.id;window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'cloud',cloud_run_id:job.id}}));
  }
 }
 function showError(error){
  panel.hidden=false;panel.dataset.accent='negative';$('cloudImportSummary').textContent=moneytreeStatus.textContent=error.message;setBusy(false);
 }
 async function refresh(){
  if(!alive||starting)return;
  if(inFlight)return inFlight;
  const current=generation;
  inFlight=(async()=>{try{
   const state=await request('/api/cloud-import');if(current===generation)render(state);
  }catch(error){if(alive&&current===generation)showError(error);}
  finally{if(current===generation)inFlight=null;}})();
  return inFlight;
 }
 async function start(scope){
  if(starting||(scope==='moneytree'?moneytreeButton:trigger).disabled)return;
  starting=true;generation++;clearTimeout(timer);inFlight=null;setBusy(true);panel.hidden=false;panel.open=true;panel.dataset.accent='info';
  $('cloudImportSummary').textContent=moneytreeStatus.textContent=scope==='moneytree'?'Moneytreeの更新を開始しています…':'クラウド取り込みを開始しています…';
  try{
   const result=await request('/api/cloud-import/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_key:crypto.randomUUID(),trigger:'manual',scope})});
   if(!alive)return;
   watched=result.job.id;starting=false;render({job:result.job,running:result.job.status==='running'});await refresh();
  }catch(error){if(alive)showError(error);}finally{starting=false;}
 }
 trigger.setAttribute('aria-controls',panel.id);trigger.setAttribute('aria-label','接続済みクラウドからまとめて取り込む');trigger.removeAttribute('aria-haspopup');
 moneytreeButton.setAttribute('aria-controls',moneytreeStatus.id);
 trigger.addEventListener('click',()=>void start('all'));moneytreeButton.addEventListener('click',()=>void start('moneytree'));
 detailsButton.addEventListener('click',openDetails);panel.querySelector('[data-cloud-details]').addEventListener('click',openDetails);
 window.addEventListener('pagehide',event=>{if(!event.persisted){alive=false;clearTimeout(timer);}},{once:true});
 void refresh();return {refresh,panel};
}
