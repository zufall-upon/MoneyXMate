import {watchData} from './data-refresh.js';
import {syncMonthNavigation} from './month-navigation.js';
import {mountCalendarEvidence} from './calendar-evidence.js';
import {createSourceReviewUi,workflowState} from './source-review.js';
function currentMonthDate(){const [y,m]=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).split('-').map(Number);return new Date(y,m-1,1);}let cursor=currentMonthDate();const requestedMonth=new URLSearchParams(location.search).get('month');if(/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth||'')){const [y,m]=requestedMonth.split('-').map(Number);cursor=new Date(y,m-1,1);} let items=[],selectedDate='',pendingReviewItems=[];
const yen=n=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(n);
const signedYen=n=>(n>0?'+':'')+yen(n);
const compactMoney=n=>Math.abs(n)>=1000000?'約'+new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY',notation:'compact',maximumFractionDigits:1}).format(n):yen(n);
const monthPicker = document.getElementById('ledgerMonth');
const journalList = document.getElementById('journalList');
const journalCount = document.getElementById('journalCount');
const journalSummary = document.getElementById('journalSummary');
const journalDetail = document.getElementById('journalDetail');
const journalDetailBody = document.getElementById('journalDetailBody');
const meReview = document.getElementById('meReview');
const meReviewList = document.getElementById('meReviewList');
const calendarMessage = document.getElementById('calendarMessage');
let loadNumber = 0,calendarSettings;
async function ledgerGet(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('帳簿データを読み込めませんでした');
  return response.json();
}
async function load(){
  const request = ++loadNumber;
  const y=cursor.getFullYear(),m=cursor.getMonth(); const from=`${y}-${String(m+1).padStart(2,'0')}-01`; const end=new Date(y,m+1,0); const to=`${y}-${String(m+1).padStart(2,'0')}-${end.getDate()}`;
  monthPicker.value = from.slice(0, 7);syncMonthNavigation(monthPicker);
  const filters = `?from=${from}&to=${to}`;
  calendarMessage.textContent='読み込み中…';
  try {
    const [transactions, journals, pending,remotePending,settings] = await Promise.all([
      ledgerGet('/api/transactions'+filters), ledgerGet('/api/journals'+filters), ledgerGet('/api/me-reconciliation'+filters),ledgerGet('/api/direct-import/review'+filters),ledgerGet('/api/app-settings')
    ]);
    if (request !== loadNumber) return;
    items = transactions;calendarSettings=settings;
    pendingReviewItems=pending;
    render(y,m,end.getDate());
    renderJournals(journals);
    renderMeReview(pending);
    renderRemoteReview(remotePending);
    calendarMessage.textContent='';calendarEvidence.refresh();
  } catch (error) {
    if (request === loadNumber) calendarMessage.textContent=error.message+'。前回の結果が残っている場合は、表示月を確認して再読み込みしてください。';
    return false;
  }
}
function render(y,m,days){
  const counts=reviewUi.render(items,pendingReviewItems);
  title.textContent=`${y}年 ${m+1}月`; review.textContent=counts.action; monthTotal.textContent=yen(items.reduce((s,x)=>s+(x.calendar_amount_yen||0),0));
  $('monthSpending').textContent=yen(items.reduce((s,x)=>s+(x.calendar_spending_yen||0),0));
  const investment=items.reduce((s,x)=>s+(x.calendar_investment_transfer_yen||0),0);$('monthInvestmentTransfer').hidden=investment===0;$('monthInvestmentTransfer').textContent='うち投資への振替 '+yen(investment);
  $('workflowPeriodNote').textContent=!calendarSettings?.bookkeeping_start?'記帳の開始日が未設定です。初期設定で指定してください。':String(y)+'-'+String(m+1).padStart(2,'0')<calendarSettings.bookkeeping_start.slice(0,7)?'記帳開始日より前は閲覧用です。元のMF仕訳は日常記帳で直接編集しません。':'口座の対応・有効な仕訳ルールを毎回読み直して判定します。下書き登録は選んだ候補だけに行い、確定は仕訳画面で行います。';
  calendar.innerHTML=['日','月','火','水','木','金','土'].map(x=>`<div class="dow">${x}</div>`).join('');
  for(let i=0;i<new Date(y,m,1).getDay();i++)calendar.insertAdjacentHTML('beforeend','<div class="day blank"></div>');
  if(!selectedDate.startsWith(`${y}-${String(m+1).padStart(2,'0')}-`))selectedDate='';
  for(let d=1;d<=days;d++){
    const date=`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`,xs=items.filter(x=>x.occurred_on===date);
    const total=xs.reduce((sum,x)=>sum+(x.calendar_amount_yen||0),0),needs=xs.filter(x=>workflowState(x).needs_action).length+pendingReviewItems.filter(x=>x.occurred_on===date&&!xs.some(r=>r.id===x.id||r.purchase_source_id===x.id)).length;
    const spending=xs.reduce((sum,x)=>sum+(x.calendar_spending_yen||0),0);
    const transfer=xs.reduce((sum,x)=>sum+(x.calendar_investment_transfer_yen||0),0);
    calendar.insertAdjacentHTML('beforeend',`<button type="button" class="day calendar-day${date===selectedDate?' is-selected':''}" data-date="${date}" aria-pressed="${date===selectedDate}" aria-label="${m+1}月${d}日、${xs.length}件、支出${yen(spending)}、銀行・現金の増減${signedYen(total)}${transfer?'、うち投資への振替'+yen(transfer):''}${needs?`、要操作${needs}件`:''}">
      <b>${d}</b>${xs.length||needs?`<span class="day-count">${xs.length}件${needs?` · 要操作${needs}`:''}</span><span class="day-spending" data-flow="${spending<0?'refund':spending>0?'expense':'zero'}" title="使った日の支出 ${yen(spending)}">支出 ${compactMoney(spending)}</span><span class="day-total day-cash" data-direction="${total>0?'in':total<0?'out':'zero'}" title="銀行・現金の増減 ${signedYen(total)}"><span class="day-cash-label">銀行・現金の増減</span><span class="day-cash-value">${total>0?'+':''}${compactMoney(total)}</span></span>${transfer?'<span class="day-investment-transfer" title="銀行・現金の増減の内訳。生活費の支出ではありません">うち投資への振替 '+compactMoney(transfer)+'</span>':''}`:'<span class="day-empty">明細なし</span>'}</button>`);
  }
  $('allItems').innerHTML=transactionTable(items,'この月の明細はありません。');
  renderDay();
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=id=>document.getElementById(id);
const reviewUi=createSourceReviewUi({onChange:load,openReconciliation:id=>{
  window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:'meReview'}));
  document.querySelectorAll('.reconciliation-card.is-target').forEach(card=>card.classList.remove('is-target'));
  const card=document.querySelector(`[data-reconciliation-source="${id}"]`);if(card){card.classList.add('is-target');card.tabIndex=-1;card.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});}
}});
const calendarEvidence=mountCalendarEvidence({items:()=>items,month:()=>monthPicker.value,openSource:id=>reviewUi.open(id)});
$('review').addEventListener('click',()=>{$('reviewFilter').value='action';$('reviewFilter').dispatchEvent(new Event('change'));window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:'reviewSection'}));});
$('journalSummary').addEventListener('click',()=>window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:'journalBook'})));
function transactionState(x){return workflowState(x).label;}
function transactionLink(x){const state=workflowState(x);return state.action_url?`<a href="${esc(state.action_url)}">${state.action==='journal'?'仕訳を開く':state.action==='books'?'帳簿を表示':state.action==='entry'?'仕訳を入力':'設定を開く'}</a>`:'';}
function transactionTable(rows,empty){
  return reviewUi.table(rows,empty);
}
function renderDay(){
  const detail=$('dayDetails');
  if(!selectedDate){detail.innerHTML='<p class="empty">日付を選んで明細を確認できます。</p>';return;}
  const rows=items.filter(x=>x.occurred_on===selectedDate);
  const cards=rows.length?`<div class="day-items">${rows.map(x=>`<article class="day-item" data-source-id="${esc(x.id)}" data-accent="${x.calendar_investment_transfer_yen?'transfer':x.calendar_spending_yen>0?'spending':x.calendar_amount_yen>0?'income':'info'}">
    <div class="day-item-main"><p class="description-cell">${esc(x.purchase_description||x.description)}</p><strong class="day-item-amount numeric-value${x.calendar_investment_transfer_yen?' investment-transfer-amount':''}">${x.calendar_investment_transfer_yen?'投資への振替 '+yen(x.calendar_investment_transfer_yen):yen(x.amount_yen)}</strong></div>
    <p class="account-cell">口座：${esc(x.source_account)}${x.reconciled?' · ME照合済み':''}${x.remote_reconciled?' · MF照合済み':''}${x.source==='moneyforward-direct'?' · MF直接取得':''} <span class="day-item-status">／ ${transactionState(x)}</span></p>
    <p class="day-item-status day-item-totals"><span>使った額 <strong>${yen(x.calendar_spending_yen||0)}</strong></span><span>銀行・現金の増減 <strong>${signedYen(x.calendar_amount_yen||0)}</strong></span></p>
    <p class="day-item-status">${!x.calendar_spending_included&&!x.calendar_included?'参考・集計外 ／ ':''}${esc(x.calendar_activity_reason||x.calendar_reason||'')}${x.purchase_review?' ／ '+esc(x.purchase_review.reason):''}</p>
    ${x.purchase_projection?'<ul class="day-purchase-lines">'+x.purchase_projection.components.map(c=>'<li>'+esc(c.description)+' <strong>'+yen(-c.amount_yen)+'</strong></li>').join('')+'</ul><p class="day-item-status">銀行摘要：'+esc(x.description)+' ／ '+esc(x.purchase_projection.reason)+'</p>':''}
    <p class="day-item-action"><button type="button" class="secondary" ${workflowState(x).state==='pending'?`data-review-resolve="${workflowState(x).reconciliation_source_id||x.id}">重複を照合`:`data-review-open="${x.id}">${workflowState(x).state==='ready'?'仕訳候補':'詳細'}`}</button> ${transactionLink(x)}</p>
  </article>`).join('')}</div>`:'<p class="empty">この日の明細はありません。</p>';
  const daySpending=rows.reduce((n,x)=>n+(x.calendar_spending_yen||0),0),dayCash=rows.reduce((n,x)=>n+(x.calendar_amount_yen||0),0),dayTransfer=rows.reduce((n,x)=>n+(x.calendar_investment_transfer_yen||0),0);
  detail.innerHTML=`<div class="section-heading"><h2>${esc(selectedDate)}の明細 <small>${rows.length}件</small></h2><span class="day-details-totals">使った額 <b>${yen(daySpending)}</b> ／ 銀行・現金の増減 <b>${signedYen(dayCash)}</b>${dayTransfer?' ／ <span class="investment-transfer-amount">うち投資への振替 '+yen(dayTransfer)+'</span>':''}</span><a href="#monthTransactions">この月の全明細を見る</a></div>${cards}`;
}
calendar.addEventListener('click',event=>{
  const button=event.target.closest('button[data-date]');if(!button)return;
  selectedDate=button.dataset.date;
  calendar.querySelectorAll('button[data-date]').forEach(day=>{const selected=day===button;day.classList.toggle('is-selected',selected);day.setAttribute('aria-pressed',String(selected));});
  renderDay();$('dayDetails').scrollIntoView({block:'nearest'});
});
function renderMeReview(entries) {
  meReview.hidden = false;
  meReviewList.innerHTML = entries.length ? entries.map(entry => `<div class="reconciliation-card" data-reconciliation-source="${entry.id}">
    <strong>${esc(entry.occurred_on)} · ${esc(entry.description)} · ${yen(entry.amount_yen)}</strong>
    <p>ME · ${esc(entry.source_account_label)}</p>
    ${entry.automatic_reason?`<p class="reconciliation-impact">自動で紐付けない理由：${esc(entry.automatic_reason)}</p>`:''}
    ${entry.candidates.map(candidate => `<div class="reconciliation-option">
      <span>Moneytree · ${esc(candidate.occurred_on)} · ${esc(candidate.description)} · ${esc(candidate.source_account_label ?? '')} · ${yen(candidate.amount_yen)}</span>
      ${candidate.linked?`<p class="reconciliation-existing">照合済みのME明細：${esc(candidate.linked.source_account_label)} · ${esc(candidate.linked.description)} · ${yen(candidate.linked.amount_yen)} <button type="button" class="secondary" data-review-open="${candidate.linked.id}">原明細</button></p>`:''}
      <p>${esc(candidate.reason||'')}</p>
      ${candidate.mode==='purchase'?`<p class="reconciliation-impact">${esc(candidate.impact)}<br><b>集計対象の入出金：${yen(candidate.total_before_yen)} → ${yen(candidate.total_after_yen)}（差 ${yen(candidate.total_delta_yen)}）</b></p>`:''}
      ${candidate.available ? `<button type="button" data-me="${entry.id}" data-mt="${candidate.id}" data-kind="${candidate.mode||'same'}" ${candidate.token?`data-token="${esc(candidate.token)}"`:''}>${candidate.mode==='purchase'?'この支払の購入内容として紐付け':'同じ明細'}</button>` : '<span class="reconciliation-unavailable">上記の理由で保留中</span>'}
    </div>`).join('')}
    ${entry.purchase_link?`<p>${esc(entry.purchase_link.reason)}</p><button type="button" class="secondary" data-review-open="${entry.id}">関連付けを見直す</button>`:`<button type="button" class="secondary" data-me="${entry.id}">別の明細として追加</button>`}
  </div>`).join('') : '<p class="empty">この月に重複の照合待ちはありません。</p>';
}
function renderRemoteReview(entries){
  $('remoteReviewList').innerHTML=entries.map(entry=>`<article class="reconciliation-card" data-reconciliation-source="${entry.source_id}"><p><b>${esc(entry.description)}</b> · ${esc(entry.occurred_on)} · ${yen(entry.amount_yen)}</p><p>MF · ${esc(entry.account_label)}${entry.memo?' · '+esc(entry.memo):''}</p>
    ${entry.state==='changed'?'<p>仕訳済みの元明細が変更されています。元仕訳を自動変更せず保留しています。</p>':entry.candidates.map(candidate=>`<div class="candidate"><a href="/bookkeeping?source_id=${candidate.id}">${esc(candidate.description)}</a> · ${esc(candidate.occurred_on)} · ${esc(candidate.source_account_label||'')}
      <button type="button" data-remote-source="${entry.source_id}" data-remote-record="${entry.record_id}" data-candidate="${candidate.id}">同じ明細</button></div>`).join('')+`<button type="button" class="secondary" data-remote-source="${entry.source_id}" data-remote-record="${entry.record_id}">別の明細として追加</button>`}</article>`).join('');
}
$('remoteReviewList').addEventListener('click',async event=>{
  const button=event.target.closest('[data-remote-source]');if(!button)return;button.disabled=true;
  try{const response=await fetch('/api/direct-import/resolve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({source_id:Number(button.dataset.remoteSource),record_id:Number(button.dataset.remoteRecord),kind:button.dataset.candidate?'same':'distinct',candidate_id:button.dataset.candidate?Number(button.dataset.candidate):null})});
    const data=await response.json();if(!response.ok)throw Error(data.error||'照合を保存できません');await load();
  }catch(error){calendarMessage.textContent=error.message;button.disabled=false;}
});
meReviewList.onclick = async event => {
  const button = event.target.closest('button[data-me]');
  if (!button) return;
  button.disabled=true;
  try {
    const decision=button.dataset.mt?{kind:button.dataset.kind||'same',moneytree_id:Number(button.dataset.mt),expected_token:button.dataset.token}:{kind:'distinct'};
    const response=await fetch('/api/me-reconciliation/'+button.dataset.me,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(decision)});
    if (!response.ok) throw new Error((await response.json()).error || '照合結果を保存できません');
    await load();
  } catch (error) {
    calendarMessage.textContent=error.message;
    button.disabled=false;
  }
};
const journalStatus = { posted: '確定', draft: '未実現・下書き', void: '取消' };
function journalKind(entry) {
  if (entry.entered_by === 'JOURNAL_TYPE_OPENING') return '期首残高';
  if (entry.journal_type === 'adjusting_entry') return '決算整理';
  return entry.original_no == null ? 'ローカル' : 'MoneyForward';
}
function renderJournals(entries) {
  journalCount.textContent = `${entries.length}件`;
  journalSummary.textContent = String(entries.length);
  if (!entries.length) {
    journalList.innerHTML = '<p class="empty">この月の仕訳はありません。</p>';
    return;
  }
  journalList.innerHTML = `<div class="table-scroll"><table class="journal-table transaction-list">
    <thead><tr><th class="date-col">日付</th><th class="entry-col">番号</th><th>摘要</th><th class="amount-col number">金額</th><th class="status-col">状態・取込元</th></tr></thead>
    <tbody>${entries.map(entry => `<tr><td class="date-cell">${esc(entry.occurred_on)}</td>
      <td><button type="button" class="journal-link" data-journal-id="${entry.id}">${esc(entry.entry_no)}</button></td>
      <td class="description-cell">${esc(entry.description)}</td><td class="number">${yen(entry.amount_yen)}</td>
      <td class="status-cell">${esc(journalStatus[entry.status] ?? entry.status)} / ${journalKind(entry)}</td></tr>`).join('')}</tbody>
    </table></div>`;
}
journalList.onclick = async event => {
  const button = event.target.closest('button[data-journal-id]');
  if (!button) return;
  journalDetailBody.textContent = '読み込み中…';
  journalDetail.showModal();
  try {
    const entry = await ledgerGet(`/api/journals/${button.dataset.journalId}`);
    journalDetailBody.innerHTML = `<h2>${esc(entry.entry_no)}</h2><p>${esc(entry.occurred_on)} · ${journalKind(entry)}</p>
      <p>${esc(entry.description)}</p>${entry.local_version?`<p><a href="/bookkeeping?journal_id=${entry.id}">この仕訳を編集・履歴を確認</a></p>`:''}${entry.memo && entry.memo !== entry.description ? `<p>${esc(entry.memo)}</p>` : ''}
      <div class="table-scroll"><table class="journal-table"><thead><tr>
        <th>科目</th><th>借方</th><th>貸方</th><th>税区分</th><th>元の税額</th>
      </tr></thead><tbody>${entry.lines.map(line=>`<tr><td>${esc(line.account)}
        ${line.sub_account_name ? `<small>${esc(line.sub_account_name)}</small>` : ''}
        ${line.revision_id ? `<small><a href="/reconciliation?year=${entry.occurred_on.slice(0,4)}">補助科目を修正済み（履歴 #${line.revision_id}）</a></small>`:''}</td>
        <td class="number">${line.debit_yen ? yen(line.debit_yen) : ''}</td>
        <td class="number">${line.credit_yen ? yen(line.credit_yen) : ''}</td>
        <td>${esc(line.tax_name || '—')}${line.invoice_class === 'INVOICE_KIND_QUALIFIED' ? '<small>適格</small>' : ''}</td>
        <td class="number">${line.source_tax_yen == null ? '—' : yen(line.source_tax_yen)}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (error) {
    journalDetailBody.textContent = error.message;
  }
};
monthPicker.onchange = () => {
  if (!monthPicker.value) return;
  const [year, month] = monthPicker.value.split('-').map(Number);
  cursor = new Date(year, month - 1, 1);
  load();
};
prev.onclick=()=>{cursor.setMonth(cursor.getMonth()-1);load()}; next.onclick=()=>{cursor.setMonth(cursor.getMonth()+1);load()}; today.onclick=()=>{cursor=currentMonthDate();load()};
window.addEventListener('moneyxmate:imported',()=>load());
let revision=null,revisionChecking=false,revisionTimer=null,calendarAlive=true;
async function checkRevision(){
  if(!calendarAlive||revisionChecking||document.visibilityState==='hidden')return;revisionChecking=true;
  try{const state=await ledgerGet('/api/data-revision');if(state.revision!==revision)await load();revision=state.revision;}catch{}finally{revisionChecking=false;}
}
window.addEventListener('focus',()=>{void checkRevision();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='hidden')void checkRevision();});
window.addEventListener('pagehide',event=>{if(event.persisted)return;calendarAlive=false;if(revisionTimer)clearInterval(revisionTimer);},{once:true});
revisionTimer=setInterval(()=>{void checkRevision();},5000);void checkRevision();
load();

watchData({reload:load,ledger:true,canReload:()=>!document.querySelector('dialog[open]')});
