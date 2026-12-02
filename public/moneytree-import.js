const number=n=>Number(n||0).toLocaleString('ja-JP');
const time=value=>new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(new Date(value));

export function mountMoneytreeImport(dialog){
 const details=dialog.querySelector('#moneytreeUpdateDetails');
 let timer,inFlight,alive=true;
 function render({job,running}){
  details.replaceChildren();
  if(!job)return;
  const info=document.createElement('p');
  info.textContent='直近のChatGPT明細取得　'+job.from_date+' ～ '+job.to_date+' ／ '+(running?job.stage:job.status==='complete'?time(job.finished_at)+' 保存済み':job.error||job.stage);
  details.append(info);
  if(job.report.chunks?.length){
   const list=document.createElement('details'),title=document.createElement('summary');
   title.textContent='ChatGPTの取得範囲・件数・原本を確認';list.append(title);
   for(const chunk of job.report.chunks){
    const p=document.createElement('p');p.textContent=chunk.from+' ～ '+chunk.to+'：'+number(chunk.count)+'件 ';
    if(chunk.response_id){
     const a=document.createElement('a');a.href='/api/moneytree-sync/response/'+Number(chunk.response_id);a.target='_blank';a.rel='noopener';a.textContent='取得原本';p.append(a);
    }
    list.append(p);
   }
   details.append(list);
  }
  clearTimeout(timer);if(running&&dialog.open)timer=setTimeout(()=>void refresh(),1400);
 }
 function refresh(){
  if(inFlight)return inFlight;
  inFlight=(async()=>{try{
   const response=await fetch('/api/moneytree-sync'),state=await response.json();
   if(!response.ok)throw Error(state.error||'ChatGPTの取得履歴を確認できません');
   if(alive)render(state);
  }catch(error){if(alive)details.textContent=error.message;}finally{inFlight=null;}})();
  return inFlight;
 }
 window.addEventListener('pagehide',event=>{if(!event.persisted){alive=false;clearTimeout(timer);}},{once:true});
 return {refresh};
}
