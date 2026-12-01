import {watchData} from './data-refresh.js';
import {syncMonthNavigation} from './month-navigation.js';
import {presentHistory} from './history-format.js';
import {historyDetails} from './book-history.js';
import {api,esc,yen,EntryLines} from './entry-form.js';
const $=id=>document.getElementById(id),form=$('ruleForm'),bindingForm=$('bindingForm');
let state,editor,current=null,key=crypto.randomUUID(),page=0,preview=null,busy=false,reviewFilterSet=false;
const message=(text,error=false)=>{$('rulesMessage').textContent=text;$('rulesMessage').className=error?'error':'';};
const options=(rows,valueKey,labelKey,empty)=>`<option value="">${esc(empty)}</option>`+rows.map(row=>`<option value="${esc(row[valueKey])}">${esc(row[labelKey])}</option>`).join('');
function bindingSubs(selected=''){
  const rows=state.options.subAccounts.filter(row=>row.account_id===Number(bindingForm.elements.account_id.value));
  bindingForm.elements.sub_account_key.innerHTML=options(rows,'key','name','補助科目なし');bindingForm.elements.sub_account_key.value=selected||'';
}
function readBinding(){
  const binding=state.options.bindings.find(row=>row.source_key===bindingForm.elements.source_key.value);
  bindingForm.elements.account_id.value=binding?.account_id||'';bindingSubs(binding?.sub_account_key);bindingForm.elements.connection_key.value=binding?.connection_key||'';
}
function renderRules(){
  const q=$('ruleSearch').value.normalize('NFKC').toLowerCase(),filter=$('ruleFilter').value;
  const rows=state.rules.filter(row=>filter==='all'||filter==='enabled'&&row.config.enabled||filter==='disabled'&&!row.config.enabled||filter==='warning'&&(row.warnings.length||row.review&&!['ready','duplicate','legacy'].includes(row.review.status))||filter===row.review?.status)
    .filter(row=>JSON.stringify(row.config).normalize('NFKC').toLowerCase().includes(q)||row.config.lines.some(line=>state.options.accounts.find(account=>account.id===line.account_id)?.name.includes(q)));
  const pages=Math.max(1,Math.ceil(rows.length/40));page=Math.max(0,Math.min(page,pages-1));
  $('ruleCount').textContent=`全${state.rules.length}件 / 有効${state.rules.filter(row=>row.config.enabled).length}件`;$('rulePageCount').textContent=`${rows.length}件 · ${page+1}/${pages}ページ`;
  const reviewCounts=state.rules.reduce((counts,row)=>{const key=row.review?.status||'unreviewed';counts[key]=(counts[key]||0)+1;return counts;},{});
  $('reviewSummary').textContent=`下書きへ適用可 ${state.rules.filter(row=>row.config.enabled).length}件 / 重複・旧設定を保管 ${(reviewCounts.duplicate||0)+(reviewCounts.legacy||0)}件 / 税区分を保留 ${reviewCounts.tax_review||0}件。その他の保留理由は各ルールに表示します。`;
  $('previousRules').disabled=page===0;$('nextRules').disabled=page===pages-1;
  const accountName=id=>state.options.accounts.find(row=>row.id===id)?.name||'未設定';
  const connectionName=key=>state.options.connections.find(row=>row.key===key)?.name||'MF口座の確認が必要';
  $('ruleRows').innerHTML=rows.length?`<div class="table-scroll"><table class="journal-table"><thead><tr><th>状態</th><th>摘要・条件</th><th>科目</th><th>口座・注意事項</th><th></th></tr></thead><tbody>${rows.slice(page*40,page*40+40).map(row=>`<tr><td>${row.config.enabled?'有効':'無効'}<small>${row.origin==='moneyforward'?'MF移行':'MoneyXMate'} / 優先${row.config.priority}</small></td><td><strong>${esc(row.config.name)}</strong><small>${esc({exact:'完全一致',starts_with:'前方一致',contains:'部分一致'}[row.config.match_type])} · ${row.config.direction==='expense'?'出金':'入金'}</small><small>${(row.config.tags||[]).map(esc).join(' / ')}</small></td><td>${(row.config.lines||[]).map(line=>`${line.side==='debit'?'借':'貸'}：${esc(accountName(line.account_id))}${line.sub_account_name?` / ${esc(line.sub_account_name)}`:''}`).join('<br>')}</td><td>${esc(row.config.connection_key?connectionName(row.config.connection_key):state.options.sources.find(source=>source.key===row.config.source_key)?.label||'すべての取込口座')}<small class="error">${row.warnings.map(esc).join(' / ')}</small>${row.review?`<small>${esc(row.review.reason)}</small>`:''}</td><td><button type="button" data-rule="${row.id}">確認・編集</button></td></tr>`).join('')}</tbody></table></div>`:'<p class="empty">該当するルールはありません。</p>';
}
async function load(){
  const savedSource=form.elements.source_key.value,savedConnection=form.elements.connection_key.value;
  state=await api('/api/rules');
  if(!reviewFilterSet&&state.rules.some(rule=>rule.review)){ $('ruleFilter').value='enabled';reviewFilterSet=true; }
  bindingForm.elements.source_key.innerHTML=options(state.options.sources,'key','label','取込口座を選択');
  bindingForm.elements.account_id.innerHTML=options(state.options.accounts,'id','name','勘定科目を選択');
  bindingForm.elements.connection_key.innerHTML=options(state.options.connections,'key','name','MFルールには対応付けない');bindingSubs();
  form.elements.source_key.innerHTML=options(state.options.sources,'key','label','すべての取込口座');
  form.elements.connection_key.innerHTML=options(state.options.connections,'key','name','MF口座の条件なし');
  form.elements.source_key.value=savedSource;
  if(savedConnection&&!state.options.connections.some(row=>row.key===savedConnection))form.elements.connection_key.insertAdjacentHTML('beforeend',`<option value="${esc(savedConnection)}">以前のMF口座（対応の再設定が必要）</option>`);
  form.elements.connection_key.value=savedConnection;
  if(!editor)editor=new EntryLines($('ruleLines'),state.options,{template:true});else editor.options=state.options;
  renderRules();
  $('accountReviewRows').innerHTML=`<div class="table-scroll"><table class="journal-table"><thead><tr><th>取込口座</th><th>帳簿の対応</th><th>確認結果</th></tr></thead><tbody>${state.options.sourceReviews.map(review=>{const source=state.options.sources.find(row=>row.key===review.source_key),binding=state.options.bindings.find(row=>row.source_key===review.source_key);return `<tr><td>${esc(source?.label||review.source_key)}</td><td>${esc(state.options.accounts.find(row=>row.id===binding?.account_id)?.name||'保留')}<small>${esc(state.options.subAccounts.find(row=>row.key===binding?.sub_account_key)?.name||'')}</small></td><td>${esc(review.reason)}<details><summary>照合根拠</summary><pre>${esc(JSON.stringify(review.evidence,null,2))}</pre></details></td></tr>`;}).join('')}</tbody></table></div>`;
}
async function editRule(id){
  current=id?state.rules.find(row=>row.id===Number(id)):null;form.reset();key=crypto.randomUUID();
  const c=current?.config||{enabled:false,priority:100,lines:[]};
  for(const [name,value]of Object.entries(c))if(form.elements[name])form.elements[name].value=value==null?'':String(value);
  form.elements.tags.value=(c.tags||[]).join('、');
  if(c.connection_key&&!state.options.connections.some(row=>row.key===c.connection_key)){form.elements.connection_key.insertAdjacentHTML('beforeend',`<option value="${esc(c.connection_key)}">以前のMF口座（対応の再設定が必要）</option>`);form.elements.connection_key.value=c.connection_key;}
  editor.set(c.lines.length?c.lines:[{side:'debit',account_id:'',amount_type:'remainder',tax_code:'UNSPECIFIED',invoice_class:'INVOICE_KIND_NOT_TARGET'},{side:'credit',account_id:'',amount_type:'remainder',tax_code:'UNSPECIFIED',invoice_class:'INVOICE_KIND_NOT_TARGET'}]);
  $('ruleEditorTitle').textContent=current?`${c.name} · 第${current.version}版`:'新しいルール';
  $('ruleOrigin').textContent=(current?.origin==='moneyforward'?`MF原本を保持しています。${current.conversion_error||current.review?.reason||'古い税区分・口座を確認して有効化してください。'}`:'このルールはMoneyXMate内で管理します。')+((c.description_aliases||[]).length?' 照合済み別表記：'+c.description_aliases.map(alias=>alias.text).join(' / '):'');
  $('mfOriginal').hidden=current?.origin!=='moneyforward';
  $('mfOriginalText').textContent=current?.origin==='moneyforward'?JSON.stringify(await api('/api/rules/'+current.id+'/original'),null,2):'';
  $('ruleEditor').hidden=false;$('ruleHistory').hidden=!current;
  window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:'rule-editor'}));
  $('ruleHistoryRows').innerHTML=current?(await api('/api/rules/'+current.id+'/history')).toReversed().map(row=>{const h=presentHistory({...row,entity_type:'journal_rule',action:row.before_json?'update':'create',entity_id:current.id},{accounts:state.options.accounts,taxes:new Map(state.options.taxes?.map(t=>[t.code,t.name])||[])});return '<div class="history-card"><strong>第'+row.version+'版 · '+esc(h.operation_label)+' · '+esc(h.recorded_jst)+'（日本時間）</strong><p>'+esc(h.summary)+'</p><details><summary>変更した項目を確認</summary>'+historyDetails(h)+'</details></div>';}).join(''):'';
  $('ruleEditor').scrollIntoView({behavior:'smooth',block:'start'});
}
bindingForm.elements.source_key.onchange=readBinding;bindingForm.elements.account_id.onchange=()=>bindingSubs();
bindingForm.onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{const fields=Object.fromEntries(new FormData(bindingForm)),previous=state.options.bindings.find(row=>row.source_key===fields.source_key);await api('/api/bookkeeping/binding',{...fields,account_id:Number(fields.account_id),expected_version:previous?.version||0});dataWatch.saved();await load();message('口座の対応を保存しました。ルールの候補を再確認できます。');}catch(error){message(error.message,true);}finally{button.disabled=false;}};
form.onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{const fields=Object.fromEntries(new FormData(form));const result=await api('/api/rules/save',{id:current?.id,expected_version:current?.version,request_key:key,
  config:{...fields,enabled:fields.enabled==='true',fallback:current?.config.fallback||false,description_aliases:current?.config.description_aliases||[],tags:fields.tags.split(/[、,\n]/).map(s=>s.trim()).filter(Boolean),lines:editor.read()}});preview=null;$('applyRules').disabled=true;dataWatch.saved();await load();await editRule(result.id);message('ルールを保存しました。適用前に候補を表示して確認してください。');}catch(error){message(error.message,true);}finally{button.disabled=false;}};
$('ruleDebit').onclick=()=>editor.add('debit');$('ruleCredit').onclick=()=>editor.add('credit');$('newRule').onclick=()=>editRule().catch(error=>message(error.message,true));$('closeRule').onclick=()=>{$('ruleEditor').hidden=true;};
$('ruleRows').onclick=event=>{const button=event.target.closest('[data-rule]');if(button)editRule(button.dataset.rule).catch(error=>message(error.message,true));};
for(const name of ['ruleSearch','ruleFilter'])$(name).oninput=()=>{page=0;renderRules();};$('previousRules').onclick=()=>{page--;renderRules();};$('nextRules').onclick=()=>{page++;renderRules();};
$('importMf').onclick=async()=>{const button=$('importMf');button.disabled=true;try{const result=await api('/api/rules/import-mf',{});await load();message(`MFルール：新規${result.inserted}件 / 登録済み${result.duplicates}件 / 再設定が必要${result.needs_conversion}件。新規分はすべて無効です。${result.changed_sources?'原本の変更があるため上書きを保留したルールがあります。':''}`);}catch(error){message(error.message,true);}finally{button.disabled=false;}};
function previewTable(){
  $('previewSummary').textContent=preview.rows.length?`${preview.rows.length}明細 / 適用候補${preview.rows.filter(row=>row.state==='matched').length}件。チェックした明細だけ下書きにします。`:'この月の明細はまだありません。明細を取り込むと候補を表示できます。';
  $('previewRows').innerHTML=preview.rows.length?`<div class="table-scroll"><table class="journal-table"><thead><tr><th>選択</th><th>明細</th><th>候補・保留理由</th></tr></thead><tbody>${preview.rows.map(row=>`<tr><td>${row.state==='matched'?`<input type="checkbox" data-source="${row.source_id}" aria-label="${esc(row.description)}を選択">`:'—'}</td><td>${esc(row.occurred_on)} · ${esc(row.description)}<small>${esc(row.source_account)} · ${yen(row.amount_yen)}</small></td><td>${esc(row.rule_name||row.reason||'')}<small>${(row.candidates||[]).map(candidate=>esc(candidate.name)).join(' / ')}</small>${row.entry?`<details><summary>作成する仕訳</summary>${row.entry.lines.map(line=>`<p>${line.debit_yen?'借':'貸'} ${esc(state.options.accounts.find(account=>account.id===line.account_id)?.name)} ${esc(line.sub_account_name||'')} ${yen(line.debit_yen||line.credit_yen)} · ${esc(state.options.taxes.find(tax=>tax.code===line.tax_code)?.name)}</p>`).join('')}</details>`:''}</td></tr>`).join('')}</tbody></table></div>`:'';
  $('applyRules').disabled=true;
}
$('previewRules').onclick=async()=>{try{const month=$('previewMonth').value,date=new Date(Number(month.slice(0,4)),Number(month.slice(5)),0).getDate();preview=await api('/api/rules/preview',{from:state.options.edit_from&&state.options.edit_from>month+'-01'?state.options.edit_from:month+'-01',to:month+'-'+date});previewTable();}catch(error){message(error.message,true);}};
$('previewRows').onchange=()=>{$('applyRules').disabled=!$('previewRows').querySelector('input:checked');};$('previewMonth').onchange=()=>{preview=null;$('previewRows').innerHTML='';$('previewSummary').textContent='';$('applyRules').disabled=true;};
$('applyRules').onclick=async()=>{if(busy||!preview)return;busy=true;$('applyRules').disabled=true;try{const ids=[...$('previewRows').querySelectorAll('input:checked')].map(input=>Number(input.dataset.source));const selected=preview.rows.filter(row=>ids.includes(row.source_id)).map(row=>({source_id:row.source_id,rule_id:row.rule_id,preview_sha256:row.preview_sha256}));const result=await api('/api/rules/apply',{selected});$('previewRows').innerHTML='';preview=null;message(`${result.created}件の下書きを作成しました。「日常の記帳」で確認・確定してください。`);$('previewSummary').innerHTML=`<a href="/bookkeeping?month=${esc($('previewMonth').value)}">作成した下書きを確認</a>`;}catch(error){message(error.message,true);}finally{busy=false;}};
async function start(){await load();$('previewMonth').value=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,7);if(state.options.edit_from)$('previewMonth').min=state.options.edit_from.slice(0,7);const query=new URLSearchParams(location.search);if(query.get('month'))$('previewMonth').value=query.get('month');if(query.get('source_id')){const source=await api('/api/bookkeeping/source/'+encodeURIComponent(query.get('source_id')));bindingForm.elements.source_key.value=source.source_key;readBinding();$('previewMonth').value=source.occurred_on.slice(0,7);message('明細「'+source.description+'」の取込口座を選択しています。');}if(query.get('from_entry')){const entry=await api('/api/bookkeeping/journal/'+query.get('from_entry'));if(!entry.editable)throw new Error('新しいMoneyXMateの仕訳からルールを作成してください');await editRule();form.elements.name.value=entry.description;form.elements.text.value=entry.source?.description||entry.description;form.elements.direction.value=(entry.source?.amount_yen||-1)<0?'expense':'income';form.elements.source_key.value=entry.source?.source_key||'';
    form.elements.tags.value=(entry.tags||[]).join('、');editor.set(entry.lines.map(line=>({...line,side:line.debit_yen?'debit':'credit',amount_type:'fixed',amount_yen:line.debit_yen||line.credit_yen})));for(const side of ['debit','credit']){const rows=editor.lines.filter(line=>line.side===side);if(rows.length===1){rows[0].amount_type='remainder';rows[0].amount_yen=null;}}editor.render();message('保存した仕訳からルールの編集欄を作りました。条件を確認して保存してください。');}}
start().then(()=>syncMonthNavigation($('previewMonth'))).catch(error=>message(error.message,true));

const dataWatch=watchData({reload:load,canReload:()=>!busy&&!document.querySelector('#ruleForm button:disabled,#bindingForm button:disabled'),protect:'#ruleForm,#bindingForm'});
