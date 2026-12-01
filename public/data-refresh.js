import {formatJst} from './history-format.js';
// One policy for every data view: import completion, another tab, returning to
// the page, and a date change all invalidate the rendered calculation.
export function watchData({reload,canReload=()=>true,mode=()=>({}),protect='',ledger=false,interval=20000}={}){
 const main=document.querySelector('main');if(!main)return {saved(){}};
 const bar=document.createElement('aside');bar.className='data-freshness';bar.setAttribute('aria-live','polite');bar.innerHTML='<span>データの更新状態を確認しています…</span><button type="button" class="secondary">最新を反映</button>';main.prepend(bar);
 const label=bar.querySelector('span'),button=bar.querySelector('button');let alive=true,busy=false,revision='',day='',rendered=null,editing=false,pending=false,timer,lastStatus=null,lastError='',queued=false;
 const clean=()=>{editing=false;};
 const draw=(s,error='')=>{lastStatus=s;lastError=error;const m=mode()||{},fixed=m.fixed;bar.dataset.state=error||ledger&&s?.mf_journals?.status==='failed'?'error':pending?'pending':'current';label.textContent=error?'更新確認に失敗しました。'+(rendered?'表示は '+formatJst(rendered)+' 時点です。':'')+' '+error:(fixed?(m.label||'保存版')+'（自動では変更しません）':pending?'新しいデータがあります。編集中の内容を保護して更新を待っています。':(m.label||'最新データ')+(rendered?' ／ 画面更新 '+formatJst(rendered):''))+(s?.source_updated_at?' ／ 元データ取得 '+formatJst(s.source_updated_at):'')+(ledger?' ／ MF仕訳 '+(s?.mf_journals?.status==='complete'?formatJst(s.mf_journals.checked_at):s?.mf_journals?.status==='failed'?'取得失敗・未反映あり':'未取得'):'');button.hidden=!!fixed;button.disabled=busy;};
 async function check(force=false){if(!alive||document.hidden)return;if(busy){queued=queued||force;return;}busy=true;button.disabled=true;let s;try{const r=await fetch('/api/data-status',{cache:'no-store'});s=await r.json();if(!r.ok)throw Error(s.error||'更新状態を取得できません');const changed=force||!revision||revision!==s.revision||day!==s.today;const m=mode()||{};
  if(changed&&!m.fixed){if(editing||!canReload()){pending=true;}else{const applied=await reload();if(applied===false)throw Error('再集計できませんでした。前の表示を保持しています');revision=s.revision;day=s.today;rendered=new Date().toISOString();pending=false;}}
  else if(m.fixed){revision=s.revision;day=s.today;pending=false;}
  draw(s);
 }catch(error){draw(s,error.message);}finally{busy=false;button.disabled=false;if(queued){queued=false;void check(true);}}}
 button.onclick=()=>void check(true);
 if(protect)for(const type of ['input','change'])document.addEventListener(type,event=>{if(event.target.closest(protect))editing=true;});
 for(const type of ['moneyxmate:imported','moneyxmate:remote-imported','moneyxmate:receivables','moneyxmate:changed'])window.addEventListener(type,()=>void check(true));
 window.addEventListener('moneyxmate:view-mode',()=>draw(lastStatus,lastError));
 window.addEventListener('focus',()=>void check());document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check();});
 window.addEventListener('pagehide',event=>{if(!event.persisted){alive=false;clearInterval(timer);}},{once:true});timer=setInterval(()=>void check(),interval);void check();
 return {saved(){clean();},refresh:()=>check(true),element:bar};
}
