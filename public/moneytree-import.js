const number=n=>Number(n||0).toLocaleString('ja-JP');
const time=value=>value?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(new Date(value)):'';

export function mountMoneytreeImport(dialog,{onComplete=()=>{}}={}){
 const $=id=>dialog.querySelector('#'+id),button=$('moneytreeUpdate'),status=$('moneytreeUpdateStatus'),details=$('moneytreeUpdateDetails');
 let alive=true,timer,starting=false,watched=null,notified=null,inFlight=null;
 const request=async(url,init)=>{const r=await fetch(url,init),data=await r.json();if(!r.ok&&r.status!==409)throw Error(data.error||'Moneytreeの更新状況を確認できません');return data;};
 function render(state){
  if(!alive)return;const job=state.job,running=!!state.running||job?.status==='running';button.disabled=starting||running||state.bridge?.available===false;button.textContent=starting||running?'Moneytreeを更新中…':'ChatGPT経由で更新';
  status.dataset.accent=running?'info':job?.status==='failed'||job?.status==='interrupted'?'negative':job?.status==='complete'?'positive':'info';
  status.textContent=state.bridge?.available===false?'このPCのCodexが見つかりません。CodexをインストールしてMoneytreeへ接続してください。':!job?'接続済みChatGPTのMoneytree連携で取得します。接続は更新開始時に確認します。':running?job.stage:job.status==='complete'?'✓ 更新完了 '+time(job.finished_at)+'（日本時間） ／ 追加 '+number(job.report.inserted)+'件・取込済み '+number(job.report.duplicates)+'件':job.error||job.stage;
  details.replaceChildren();if(job){const line=document.createElement('p');line.textContent='取得対象 '+job.from_date.replaceAll('-','/')+'〜'+job.to_date.replaceAll('-','/')+(job.report.transactions?' ／ 明細は保存済み':'');details.append(line);
   if(job.report.chunks?.length){const list=document.createElement('details'),summary=document.createElement('summary');summary.textContent='取得範囲・件数・原本を確認';list.append(summary);for(const chunk of job.report.chunks){const p=document.createElement('p');p.textContent=chunk.from+'〜'+chunk.to+'：'+number(chunk.count)+'件 ';if(chunk.response_id){const a=document.createElement('a');a.href='/api/moneytree-sync/response/'+Number(chunk.response_id);a.target='_blank';a.rel='noopener';a.textContent='取得原本';p.append(a);}list.append(p);}details.append(list);}
  }
  if(running){watched=job?.id||watched;clearTimeout(timer);timer=setTimeout(()=>void refresh(),1200);}
  else{clearTimeout(timer);timer=null;if(job?.status==='complete'&&watched===job.id&&notified!==job.id){notified=job.id;void onComplete(job.report);}}
 }
 async function refresh(){if(!alive)return;if(inFlight)return inFlight;inFlight=(async()=>{try{const state=await request('/api/moneytree-sync');render(state);}catch(error){if(alive){button.disabled=starting;status.dataset.accent='negative';status.textContent=error.message;clearTimeout(timer);timer=null;}}finally{inFlight=null;}})();return inFlight;}
 button.addEventListener('click',async()=>{if(starting||button.disabled)return;starting=true;button.disabled=true;button.textContent='Moneytreeを更新中…';status.dataset.accent='info';status.textContent='ChatGPTのMoneytree接続を確認しています…';
  try{const data=await request('/api/moneytree-sync/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_key:crypto.randomUUID(),trigger:'manual'})});if(!alive)return;watched=data.job?.id;starting=false;render({job:data.job,running:data.job?.status==='running',bridge:{available:true}});await refresh();}
  catch(error){if(alive){status.dataset.accent='negative';status.textContent=error.message;}}
  finally{starting=false;if(alive&&button.textContent!=='ChatGPT経由で更新'&&!timer){button.disabled=false;button.textContent='ChatGPT経由で更新';}}
 });
 window.addEventListener('pagehide',event=>{if(!event.persisted){alive=false;clearTimeout(timer);}},{once:true});return {refresh};
}
