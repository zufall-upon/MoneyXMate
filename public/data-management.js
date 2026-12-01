import {watchData} from './data-refresh.js';
import {esc} from './entry-form.js';
const $=id=>document.getElementById(id),formatBytes=n=>n>=1073741824?(n/1073741824).toFixed(2)+' GB':(n/1048576).toFixed(1)+' MB';
const backupLabel=c=>c?.mode==='test'?'🧪 テスト結果':c?.label||'以前の完全バックアップ';
const date=value=>value?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value)):'未検証';
let state,preview,timer,lastJob=sessionStorage.getItem('moneyxmate-last-data-job'),confirmAction;
const message=(text,error=false)=>{$('dataMessage').textContent=text;$('dataMessage').className=error?'error':'positive';};
async function api(url,init){const r=await fetch(url,init),value=await r.json();if(!r.ok)throw Error(value.error||'処理を完了できませんでした');return value;}
function controls(){for(const button of document.querySelectorAll('main button:not(#dataConfirmCancel):not(#dataConfirmRun)'))button.disabled=!!state?.busy;}
function showPreview(value){preview=value;$('restorePreview').hidden=false;const c=value.summary.counts;$('restoreDetails').innerHTML='<p>'+esc(value.context?backupLabel(value.context)+' ／ ':'')+esc(value.kind==='sqlite'?'帳簿SQLite（外部の別コピー・接続情報を含みません）':'完全バックアップ')+' ／ '+esc(date(value.created_at))+' ／ '+esc(formatBytes(value.bytes))+'</p><dl>'+[['元明細',c.sources],['仕訳',c.journals],['変更履歴',c.history],['保管ファイル',c.files]].map(([k,n])=>'<div><dt>'+k+'</dt><dd>'+n.toLocaleString('ja-JP')+'件</dd></div>').join('')+'</dl><p class="data-small">帳簿の整合性・参照関係：OK ／ ファイル照合：OK</p>';$('restoreConnections').checked=false;$('restoreConnectionsLabel').hidden=!value.connections;$('restorePreview').scrollIntoView({block:'center',behavior:'smooth'});}
function draw(){
 $('startDataTest').hidden=state.context.mode==='test';$('returnDataTest').hidden=state.context.mode!=='test';$('testDescription').textContent=state.context.mode==='test'?'現在は再取り込みテスト中です。元の帳簿は保持されています。「日々の取り込み」や原本ファイルの取り込みから確認できます。':'現在のデータを自動で完全バックアップしてから、空のテスト用帳簿へ切り替えます。接続設定はそのまま使えます。';
 if(!$('backupDestination').value)$('backupDestination').value=state.default_destination;
 $('backupList').innerHTML=state.backups.length?state.backups.map(row=>'<tr><td><span class="data-backup-kind">'+esc(backupLabel(row.context))+'</span><br>'+esc(date(row.created_at))+'<small>'+esc(row.directory)+'</small></td><td>'+esc(formatBytes(row.bytes))+'<small>'+row.files+'ファイル</small></td><td>'+esc(row.verified_at?'✓ '+date(row.verified_at):'復元前に検証')+'</td><td><button type="button" class="secondary" data-verify="'+row.id+'">内容を検証</button><button type="button" class="secondary" data-folder="'+row.id+'">保存先を開く</button></td></tr>').join(''):'<tr><td colspan="4">まだバックアップがありません。上の「全データを保存・検証する」から作成できます。</td></tr>';
 const j=state.job;$('dataJob').hidden=!j;if(j){$('dataJobLabel').textContent=(j.status==='complete'?'✓ ':j.status==='failed'?'⚠ ':'')+j.stage;$('dataProgress').hidden=j.status!=='running';if(j.total){$('dataProgress').max=j.total;$('dataProgress').value=j.done||0;$('dataProgressNote').textContent=(j.done||0).toLocaleString()+' / '+j.total.toLocaleString()+'ファイル';}else{$('dataProgress').removeAttribute('value');$('dataProgressNote').textContent=j.status==='running'?'この画面を閉じても処理は続きます。':'';}}
 controls();
}
async function load(){clearTimeout(timer);try{state=await api('/api/data-management');draw();const j=state.job;if(j?.status==='complete'&&j.result?.preview&&!preview)showPreview(j.result.preview);if(j&&j.id!==lastJob&&j.status!=='running'){lastJob=j.id;sessionStorage.setItem('moneyxmate-last-data-job',lastJob);if(j.status==='complete'){message(j.stage);if(j.result?.preview)showPreview(j.result.preview);if(j.result?.context){sessionStorage.setItem('moneyxmate-data-result',j.stage);location.href='/data-management';return;}}else if(j.error)message(j.error,true);}if(state.busy)timer=setTimeout(load,800);}catch(e){message(e.message,true);timer=setTimeout(load,2000);return false;}}
async function start(kind,input={}){try{const result=await api('/api/data-management/'+kind,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...input,context_id:state.context.id})});if(kind!=='restore'){preview=null;$('restorePreview').hidden=true;}state.busy=true;state.job=result.job;draw();message('処理を開始しました');timer=setTimeout(load,200);}catch(e){message(e.message,true);await load();}}
function confirm(title,text,run){confirmAction=run;$('dataConfirmTitle').textContent=title;$('dataConfirmText').textContent=text;$('dataConfirm').showModal();}
let confirmationBusy=false;
 $('dataConfirmCancel').onclick=()=>$('dataConfirm').close();$('dataConfirmRun').onclick=async()=>{if(confirmationBusy)return;confirmationBusy=true;$('dataConfirm').close();try{await confirmAction?.();}finally{confirmationBusy=false;}};
$('createFullBackup').onclick=()=>start('backup',{destination:$('backupDestination').value.trim()});$('refreshBackups').onclick=load;
$('verifyExternalBackup').onclick=()=>start('verify',{path:$('externalBackupPath').value.trim().replace(/^"|"$/g,'')});
$('backupList').onclick=async e=>{const verify=e.target.closest('[data-verify]'),folder=e.target.closest('[data-folder]');if(verify)await start('verify',{id:verify.dataset.verify});if(folder)try{await api('/api/data-management/open-folder',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:folder.dataset.folder,context_id:state.context.id})});}catch(e){message(e.message,true);}};
$('restoreData').onclick=()=>{if(!preview)return;confirm('検証したバックアップを復元しますか？','現在のデータも完全バックアップで保管してから、検証した複製へ切り替えます。元の帳簿ファイルは削除しません。',()=>start('restore',{token:preview.token,restore_connections:$('restoreConnections').checked,confirm:true}));};
$('startDataTest').onclick=()=>confirm('空のテスト用データへ切り替えますか？','現在の全データを保存・検証してから、別の空の帳簿を開きます。元のデータとテスト結果は分けて保持します。',()=>start('test',{confirm:true}));
$('returnDataTest').onclick=()=>confirm('元の帳簿へ戻りますか？','テスト結果を完全バックアップに残してから、テスト前の帳簿へ戻ります。',()=>start('return',{confirm:true}));
const result=sessionStorage.getItem('moneyxmate-data-result');if(result){message(result);sessionStorage.removeItem('moneyxmate-data-result');}
load();

watchData({reload:load,canReload:()=>!confirmationBusy&&!document.querySelector('dialog[open]')});
