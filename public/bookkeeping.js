import {watchData} from './data-refresh.js';
import {syncMonthNavigation} from './month-navigation.js';
import {presentHistory} from './history-format.js';
import {historyDetails} from './book-history.js';
import {api,esc,yen,EntryLines,sourceSummary} from './entry-form.js';
const $=id=>document.getElementById(id),form=$('entryForm');
let options,editor,current=null,source=null,key=crypto.randomUUID(),loading=false,workspace=null,workSequence=0,quickSaving=false;
const message=(text,error=false)=>{$('workMessage').textContent=text;$('workMessage').className=error?'error':'';};
function balance(){if(!editor)return;const lines=editor.read(),sum=side=>lines.reduce((n,row)=>n+Number(row[side]||0),0),debit=sum('debit_yen'),credit=sum('credit_yen');$('entryBalance').textContent=`借方 ${yen(debit)} / 貸方 ${yen(credit)} · 差額 ${yen(debit-credit)}`;$('entryBalance').className=debit===credit&&debit>0?'':'error';}
async function refresh(){
  syncMonthNavigation($('workMonth'));
  const sequence=++workSequence,state=await api('/api/bookkeeping?month='+encodeURIComponent($('workMonth').value));if(sequence!==workSequence)return;workspace=state;
  $('applyLink').href='/rules?month='+state.month;
  $('sourceCount').textContent=`${state.sources.length}件`;$('pendingNotice').innerHTML=state.pending_duplicates?'<a href="/calendar?month='+state.month+'#meReview">重複照合待ち '+state.pending_duplicates+'件を確認</a>。照合してから記帳できます。':'';
  $('newEntry').disabled=state.read_only;$('candidateNote').hidden=state.read_only;
  $('sourceAvailability').innerHTML=state.read_only?'この月はMF移行データの閲覧です。記帳開始日は '+esc(state.edit_from||'未設定')+' です。 <a href="/calendar?month='+state.month+'#journalBook">この月の仕訳帳を見る</a>':state.sources.length?'仕訳候補 '+state.candidate_count+'件。口座・ルール・元明細を使って自動判定しています。':state.latest_source_month?'この月の取り込み明細はまだありません。 <a href="/bookkeeping?month='+state.latest_source_month+'#sources">最新の取込月 '+state.latest_source_month+' を見る'+(state.edit_from&&state.latest_source_month<state.edit_from.slice(0,7)?'（閲覧）':'')+'</a>':'明細を取り込むと、この一覧に仕訳候補が表示されます。';
  renderSources();
  $('entryRows').innerHTML=state.entries.length?`<div class="table-scroll"><table class="journal-table transaction-list"><thead><tr><th class="date-col">日付</th><th class="entry-col">番号</th><th>摘要</th><th class="amount-col number">金額</th><th class="status-col">状態</th></tr></thead><tbody>${state.entries.map(row=>`<tr><td class="date-cell">${esc(row.occurred_on)}</td><td><button type="button" class="journal-link" data-journal="${row.id}">${esc(row.entry_no)}</button></td><td class="description-cell">${esc(row.description)}</td><td class="number">${yen(row.amount_yen)}</td><td class="status-cell">${{draft:'下書き',posted:'確定',void:'取消'}[row.status]}</td></tr>`).join('')}</tbody></table></div>`:'<p class="empty">この月の仕訳はありません。</p>';
}
function renderSources(){
  if(!workspace)return;const filter=$('sourceStatus').value,rows=workspace.sources.filter(r=>filter==='all'||r.workflow.state===filter||filter==='attention'&&r.workflow.needs_action&&r.workflow.state!=='ready'&&r.workflow.state!=='draft');$('sourceFilterSummary').textContent=rows.length+'件表示 / 仕訳候補 '+workspace.candidate_count+'件';
  const candidate=w=>w.candidate?'<div class="book-candidate"><strong>候補：'+esc(w.candidate.rule_name)+'</strong>'+w.candidate.lines.map(l=>'<span>'+esc(l.debit_yen?'借方 ':'貸方 ')+esc(l.account)+(l.sub_account?' / '+esc(l.sub_account):'')+' '+yen(l.debit_yen||l.credit_yen)+' <small>'+esc(l.tax)+'</small></span>').join('')+'</div>':'';
  const actions=row=>{const w=row.workflow;if(w.state==='ready')return '<button type="button" data-draft-source="'+row.id+'" '+(quickSaving?'disabled':'')+'>この候補を下書き登録</button><button type="button" class="secondary" data-source="'+row.id+'">編集して登録</button>';if(row.existing_journal_id&&w.editable)return '<button type="button" data-journal="'+row.existing_journal_id+'">'+(w.state==='draft'?'確認して確定':'仕訳を開く')+'</button>';if(w.action_url)return '<a href="'+esc(w.action_url)+'">'+esc(({binding:'口座を設定',rule:'ルールを設定',books:'帳簿で確認',entry:'仕訳を入力',receivable:'売掛金を確認',journal:'仕訳を開く'})[w.action]||'内容を確認')+'</a>';return '<span>'+esc(w.label)+'</span>';};
  $('sourceRows').innerHTML=rows.length?'<div class="table-scroll"><table class="journal-table transaction-list bookkeeping-sources"><thead><tr><th class="date-col">日付</th><th>摘要・仕訳候補</th><th class="account-col">口座</th><th class="amount-col number">金額</th><th class="action-col">次の操作</th></tr></thead><tbody>'+rows.map(row=>'<tr data-source-id="'+row.id+'" data-state="'+esc(row.workflow.state)+'"><td class="date-cell">'+esc(row.occurred_on)+'</td><td class="description-cell">'+esc(row.description)+'<div class="book-source-state">'+esc(row.workflow.label)+(row.workflow.reason?'：'+esc(row.workflow.reason):'')+'</div>'+candidate(row.workflow)+'</td><td class="account-cell">'+esc(row.source_account)+'</td><td class="number">'+yen(row.amount_yen)+'</td><td class="book-source-actions">'+actions(row)+'</td></tr>').join('')+'</tbody></table></div>':'<p class="empty">'+(workspace.sources.length?'この条件に該当する明細はありません。':'この月の取り込み明細はありません。右上の「日々の取り込み」で取得できます。')+'</p>';
}
async function registerCandidate(id){if(quickSaving)return;const selection=workspace?.sources.find(r=>r.id===Number(id))?.workflow.selection;if(!selection)return;quickSaving=true;renderSources();try{const result=await api('/api/rules/apply',{selected:[selection]});message('✓ 仕訳候補を下書き登録しました。「確認して確定」から科目・税区分を見直して確定できます。');await refresh();window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'local-journal',journal_id:result.entries[0]?.id}}));}catch(error){message(error.message,true);await refresh();}finally{quickSaving=false;renderSources();}}
function openEditor(){
  $('journalEditor').hidden=false;$('sourceSummary').innerHTML=sourceSummary(source);$('ruleHint').textContent='';
  $('voidEntry').hidden=!current||current.status==='void';$('makeRule').hidden=!current;
  if(current)$('makeRule').href='/rules?from_entry='+current.id;
  $('editorTitle').textContent=current?`${current.entry_no} · ${{draft:'下書き',posted:'確定',void:'取消'}[current.status]} · 第${current.version}版`:'新しい仕訳';
  form.elements.reason.value='';form.elements.reason.required=!!current;
  form.elements.tags.value=(current?.tags||[]).join('、');
  $('entryHistory').hidden=!current?.history?.length;
  $('historyRows').innerHTML=current?.history?.toReversed().map(row=>{const h=presentHistory({...row,entity_type:'journal_entry',action:row.operation,entity_id:current.id,record_label:current.entry_no},{accounts:options.accounts,taxes:new Map(options.taxes?.map(t=>[t.code,t.name])||[])});return '<div class="history-card"><strong>第'+row.version+'版 · '+esc(h.operation_label)+' · '+esc(h.recorded_jst)+'（日本時間）</strong><p>'+esc(h.summary)+'</p><details><summary>変更した項目を確認</summary>'+historyDetails(h)+'</details></div>';}).join('')||'';
  window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:'entry'}));
  $('journalEditor').scrollIntoView({behavior:'smooth',block:'start'});
}
async function openJournal(id){
  const entry=await api('/api/bookkeeping/journal/'+id);if(!entry.editable)throw new Error('移行済み・過年度の仕訳はこの画面の編集対象外です');
  current=entry;source=entry.source;key=crypto.randomUUID();form.elements.occurred_on.value=entry.occurred_on;form.elements.description.value=entry.description;editor.set(entry.lines);openEditor();
}
async function openSource(id){
  const item=await api('/api/bookkeeping/source/'+id);if(item.existing_journal_id)return openJournal(item.existing_journal_id);
  if(item.pending)throw new Error('重複照合を先に完了してください');if(item.blocked_reason)throw new Error(item.blocked_reason);if(!options.edit_from||item.occurred_on<options.edit_from)throw new Error('設定した記帳開始日以降の明細を選択してください');
  current=null;source=item;key=crypto.randomUUID();form.elements.occurred_on.value=item.occurred_on;form.elements.description.value=item.description;
  const amount=Math.abs(item.amount_yen),counter={account_id:item.binding?.account_id||'',sub_account_key:item.binding?.sub_account_key||null,tax_code:'OUT_OF_SCOPE',invoice_class:'INVOICE_KIND_NOT_TARGET'};
  editor.set([{...counter,account_id:item.amount_yen>0?counter.account_id:'',sub_account_key:item.amount_yen>0?counter.sub_account_key:null,tax_code:item.amount_yen>0&&item.binding?'OUT_OF_SCOPE':'UNSPECIFIED',debit_yen:amount,credit_yen:0},
    {...counter,account_id:item.amount_yen<0?counter.account_id:'',sub_account_key:item.amount_yen<0?counter.sub_account_key:null,tax_code:item.amount_yen<0&&item.binding?'OUT_OF_SCOPE':'UNSPECIFIED',debit_yen:0,credit_yen:amount}]);openEditor();
  const preview=await api('/api/rules/source?id='+id);
  if(source?.id!==item.id||current)return;
  if(preview.state==='matched'){
    editor.set(preview.entry.lines);form.elements.description.value=preview.entry.description;form.elements.tags.value=(preview.entry.tags||[]).join('、');
    $('ruleHint').innerHTML=`候補を入力済み：${esc(preview.rule_name)} <button type="button" id="useSuggestion" class="secondary">候補を再反映</button>（保存前）`;
    $('useSuggestion').onclick=()=>{editor.set(preview.entry.lines);form.elements.description.value=preview.entry.description;form.elements.tags.value=(preview.entry.tags||[]).join('、');$('ruleHint').textContent='ルール候補を編集欄に反映しました。科目・税区分を確認して保存してください。';};
  }else $('ruleHint').textContent=preview.reason||'';
}
function newEntry(){if(workspace?.read_only){message('設定した記帳開始日以降に登録できます。',true);return;}current=null;source=null;key=crypto.randomUUID();form.reset();form.elements.occurred_on.value=$('workMonth').value+'-01';editor.set([{account_id:'',debit_yen:'',credit_yen:0,tax_code:'UNSPECIFIED',invoice_class:'INVOICE_KIND_NOT_TARGET'},{account_id:'',debit_yen:0,credit_yen:'',side:'credit',tax_code:'UNSPECIFIED',invoice_class:'INVOICE_KIND_NOT_TARGET'}]);openEditor();}
async function save(status){
  if(loading)return;loading=true;const buttons=[...form.querySelectorAll('button')];buttons.forEach(button=>button.disabled=true);
  try{
    const result=await api('/api/bookkeeping/save',{id:current?.id,expected_version:current?.version,request_key:key,status,
      occurred_on:form.elements.occurred_on.value,description:form.elements.description.value,reason:form.elements.reason.value,
      source_transaction_id:source?.id||null,source_sha256:source?.source_sha256,tags:form.elements.tags.value.split(/[、,\n]/).map(s=>s.trim()).filter(Boolean),lines:editor.read()});
    dataWatch.saved();$('workMonth').value=form.elements.occurred_on.value.slice(0,7);await refresh();await openJournal(result.id);
    message(status==='void'?'取消を保存しました。元の仕訳は変更履歴に残っています。':status==='draft'?'下書きを保存しました。帳簿集計にはまだ含みません。':'確定して帳簿に反映しました。');
  }catch(error){message(error.message,true);}finally{loading=false;buttons.forEach(button=>button.disabled=false);}
}
form.onsubmit=event=>{event.preventDefault();save(event.submitter?.value||'draft');};$('voidEntry').onclick=()=>{if(!form.elements.reason.value.trim()){message('取消の理由を入力してください',true);form.elements.reason.focus();return;}save('void');};
$('addDebit').onclick=()=>editor.add('debit');$('addCredit').onclick=()=>editor.add('credit');$('closeEditor').onclick=()=>{$('journalEditor').hidden=true;};$('newEntry').onclick=newEntry;
$('workMonth').onchange=()=>refresh().catch(error=>message(error.message,true));
$('sourceStatus').onchange=renderSources;
for(const element of [$('sourceRows'),$('entryRows')])element.onclick=event=>{const button=event.target.closest('button');if(!button)return;if(button.dataset.draftSource){void registerCandidate(button.dataset.draftSource);return;}(button.dataset.journal?openJournal(button.dataset.journal):openSource(button.dataset.source)).catch(error=>message(error.message,true));};
async function start(){options=await api('/api/bookkeeping/options');editor=new EntryLines($('entryLines'),options,{onchange:balance});const query=new URLSearchParams(location.search);$('workMonth').value=query.get('month')||[new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit'}).format(new Date()).slice(0,7),options.edit_from?.slice(0,7)||''].sort().at(-1);
  if(query.get('journal_id')){await openJournal(query.get('journal_id'));$('workMonth').value=current.occurred_on.slice(0,7);}else if(query.get('source_id')){const item=await api('/api/bookkeeping/source/'+query.get('source_id'));$('workMonth').value=item.occurred_on.slice(0,7);if(options.edit_from&&item.occurred_on>=options.edit_from)await openSource(item.id);else message('この明細は設定した記帳開始日より前、または移行済みの明細です。一覧の「帳簿で確認」から確認できます。');}await refresh();}
window.addEventListener('moneyxmate:imported',()=>{void refresh().catch(e=>message(e.message,true));});
start().catch(error=>message(error.message,true));

const dataWatch=watchData({reload:refresh,canReload:()=>!loading&&!quickSaving,protect:'#entryForm',ledger:true});
