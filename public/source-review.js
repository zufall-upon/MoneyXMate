const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
const names={'moneytree-mcp':'Moneytree','moneyforward-me':'MF ME','moneyforward-direct':'MF会計'};
export const workflowState=row=>row.workflow||{state:['pending','changed'].includes(row.remote_state)?'pending':'unknown',needs_action:['pending','changed'].includes(row.remote_state),label:['pending','changed'].includes(row.remote_state)?'重複・変更の照合待ち':'処理状況未取得',reason:'詳細で最新の処理状況を取得してください。'};
const shortDate=date=>/^\d{4}-\d{2}-\d{2}$/.test(date)?date.slice(5).replace('-','/'):date;
const actionNames={binding:'口座を設定',entry:'仕訳を入力',rule:'ルール設定',journal:'仕訳を開く',books:'帳簿を表示'};
export function createSourceReviewUi({onChange,openReconciliation}){
  const $=id=>document.getElementById(id),queue=$('queue'),selected=new Map();let rows=[],filtered=[],busy=false,detail=null,detailSequence=0,active=true;
  const dialog=document.createElement('dialog');dialog.id='sourceReviewDialog';dialog.className='source-review-dialog';dialog.setAttribute('aria-labelledby','sourceReviewTitle');
  dialog.innerHTML='<div class="source-review-dialog-heading"><h2 id="sourceReviewTitle">明細・仕訳の詳細</h2><button type="button" class="secondary" data-review-close>閉じる</button></div><div id="sourceReviewBody"></div><p id="sourceReviewMessage" role="status" aria-live="polite"></p><div id="sourceReviewActions" class="source-review-dialog-actions"></div>';
  document.body.append(dialog);
  function listAction(row){const state=workflowState(row);let primary='';
    if(state.state==='pending')primary=`<button type="button" data-review-resolve="${state.reconciliation_source_id||row.id}">重複を照合</button>`;
    else if(state.state==='ready')return `<button type="button" data-review-open="${row.id}">仕訳候補</button>`;
    else if(state.action_url&&state.state!=='archive')primary=`<a class="source-action-link" href="${esc(state.action_url)}">${esc(actionNames[state.action]||'設定を開く')}</a>`;
    return primary+`<button type="button" class="secondary" data-review-open="${row.id}">詳細</button>`;
  }
  function table(list,empty,{selectable=false}={}){
    if(!list.length)return `<p class="empty">${esc(empty)}</p>`;
    return `<div class="table-scroll source-list-scroll"><table class="journal-table transaction-list source-list"><colgroup>${selectable?'<col class="source-select-col">':''}<col class="source-date-col"><col><col class="source-account-col"><col class="source-amount-col"><col class="source-action-col"></colgroup>
      <thead><tr>${selectable?'<th><input type="checkbox" id="reviewSelectAll" aria-label="表示中の仕訳候補をすべて選択"></th>':''}<th>日付</th><th>摘要・仕訳の状態</th><th>口座</th><th class="number">金額</th><th>操作</th></tr></thead><tbody>${list.map(row=>{const state=workflowState(row),canSelect=state.state==='ready'&&!!state.selection;return `<tr data-source-id="${row.id}" data-workflow-state="${esc(state.state)}">
        ${selectable?`<td class="source-selection"><input type="checkbox" data-review-select="${row.id}" aria-label="${esc(row.occurred_on+' '+row.description)}の仕訳候補を選択" ${selected.has(row.id)?'checked ':''}${canSelect&&!busy?'':'disabled'}></td>`:''}
        <td class="date-cell"><time datetime="${esc(row.occurred_on)}" title="${esc(row.occurred_on)}" aria-label="${esc(row.occurred_on)}">${esc(shortDate(row.occurred_on))}</time></td>
        <td class="description-cell">${esc(row.purchase_description||row.description)}${row.display_memo?`<div class="source-memo">${esc(row.display_memo)}</div>`:''}<div class="source-workflow"><b class="source-status ${state.needs_action?'pending':'checked'}">${esc(state.label)}</b>${row.purchase_projection||row.purchase_origin==='auto'&&row.purchase_valid!==false?'<span class="source-status checked">購入内容を自動照合</span>':''}${row.calendar_investment_transfer_yen>0?'<span class="source-status investment-transfer-amount">投資への振替 '+yen(row.calendar_investment_transfer_yen)+'・'+esc(row.calendar_investment_destination||'投資先')+'</span>':''}${row.calendar_spending_included&&row.calendar_included===false?'<span class="source-status">カード利用日の支出（引落は別）</span>':row.calendar_included===false?'<span class="source-status">参考・集計外</span>':''}${['attention','ready'].includes(state.state)?`<span class="source-workflow-reason">${esc(state.reason)}</span>`:''}</div></td>
        <td class="account-cell">${esc(row.account_display||row.source_account)}<span class="source-provider">${esc(row.provider||names[row.source]||row.source)}</span></td><td class="number">${yen(row.amount_yen)}</td><td class="source-row-actions">${listAction(row)}</td></tr>`;}).join('')}</tbody></table></div>`;
  }
  function toolbar(){
    $('reviewSelected').textContent=selected.size+'件の仕訳候補を選択';$('reviewSelectedCheck').disabled=busy||!selected.size||selected.size>100;
    const all=$('reviewSelectAll'),available=filtered.filter(r=>workflowState(r).state==='ready'&&workflowState(r).selection);
    if(all){all.checked=available.length>0&&available.every(r=>selected.has(r.id));all.indeterminate=available.some(r=>selected.has(r.id))&&!all.checked;all.disabled=!available.length||busy;}
  }
  function draw(){
    const mode=$('reviewFilter').value,query=$('reviewSearch').value.normalize('NFKC').toLowerCase().trim(),account=$('reviewAccount').value,sort=$('reviewSort').value;
    document.querySelectorAll('[data-review-filter]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.reviewFilter===mode)));
    filtered=rows.filter(row=>{const state=workflowState(row);return(mode==='all'||mode==='action'&&state.needs_action||mode===state.state)&&
      (!account||(row.account_display||row.source_account)===account)&&(!query||[row.description,row.display_memo,row.account_display,row.source_account,row.category,row.provider,row.amount_yen,state.label,state.reason].join(' ').normalize('NFKC').toLowerCase().includes(query));});
    filtered.sort((a,b)=>sort==='amount'?Math.abs(b.amount_yen)-Math.abs(a.amount_yen):sort==='oldest'?a.occurred_on.localeCompare(b.occurred_on)||a.id-b.id:b.occurred_on.localeCompare(a.occurred_on)||b.id-a.id);
    $('reviewResultCount').textContent=filtered.length+'件表示';queue.innerHTML=table(filtered,mode==='action'?'この月に操作が必要な明細はありません。取込済みの明細は「すべて」で表示できます。':'該当する明細はありません。',{selectable:filtered.some(r=>workflowState(r).state==='ready')});toolbar();
  }
  function render(items,pendingMe=[]){
    rows=[...items];for(const p of pendingMe)if(!rows.some(r=>r.id===p.id||r.purchase_source_id===p.id))rows.push({id:p.id,source:'moneyforward-me',provider:'MF ME',occurred_on:p.occurred_on,description:p.description,amount_yen:p.amount_yen,source_account:p.source_account_label,included_in_total:0,
      workflow:{state:'pending',needs_action:true,label:'重複・変更の照合待ち',reason:'同じ取引かを照合してください。'}});
    const accounts=[...new Set(rows.map(r=>r.account_display||r.source_account))].sort((a,b)=>a.localeCompare(b,'ja')),previous=$('reviewAccount').value;
    $('reviewAccount').innerHTML='<option value="">すべての口座</option>'+accounts.map(a=>`<option value="${esc(a)}">${esc(a)}</option>`).join('');$('reviewAccount').value=accounts.includes(previous)?previous:'';
    const counts={action:rows.filter(r=>workflowState(r).needs_action).length,ready:rows.filter(r=>workflowState(r).state==='ready').length,draft:rows.filter(r=>workflowState(r).state==='draft').length,pending:rows.filter(r=>workflowState(r).state==='pending').length,all:rows.length};
    for(const [name,value] of Object.entries(counts))$('reviewCount-'+name).textContent=value;
    for(const [id,hash] of selected){const row=rows.find(r=>r.id===id);if(!row||workflowState(row).state!=='ready'||workflowState(row).selection?.preview_sha256!==hash)selected.delete(id);}
    $('reviewBulk').hidden=!counts.ready;draw();return counts;
  }
  async function request(url,input){const response=await fetch(url,input?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)}:undefined);const data=await response.json();if(!response.ok)throw Error(data.error||'処理できませんでした');return data;}
  function candidateTable(candidate){return candidate?`<h3>自動判定した仕訳候補：${esc(candidate.rule_name)}</h3><div class="table-scroll"><table class="source-evidence"><thead><tr><th>勘定科目・補助科目</th><th>借方</th><th>貸方</th><th>税区分</th></tr></thead><tbody>${candidate.lines.map(l=>`<tr><td>${esc(l.account)}${l.sub_account?' / '+esc(l.sub_account):''}</td><td class="number">${l.debit_yen?yen(l.debit_yen):''}</td><td class="number">${l.credit_yen?yen(l.credit_yen):''}</td><td>${esc(l.tax)}</td></tr>`).join('')}</tbody></table></div><p>下書き登録で帳簿の確認待ちになります。確定するまで決算の集計には入りません。</p>`:'';}
  async function open(id){
    const sequence=++detailSequence;detail=null;$('sourceReviewBody').textContent='読み込み中…';$('sourceReviewActions').replaceChildren();$('sourceReviewMessage').textContent='';if(!dialog.open)dialog.showModal();
    try{const data=await request('/api/source-review/'+id);if(sequence!==detailSequence||!dialog.open)return;detail=data;const state=workflowState(data);
      $('sourceReviewBody').innerHTML=`<div class="source-review-amount"><time>${esc(data.occurred_on)}</time><b>${yen(data.amount_yen)}</b></div><p class="source-review-description">${esc(data.description)}</p>
        <dl class="source-review-facts"><dt>口座</dt><dd>${esc(data.account_display)}</dd><dt>取り込み元</dt><dd>${esc(data.provider)}</dd><dt>仕訳・処理</dt><dd>${esc(state.label)}</dd></dl>
        <p class="source-review-instruction">${esc(state.reason)}</p>${candidateTable(state.candidate)}
        <h3>取り込み元の内容・補足</h3><div class="table-scroll"><table class="source-evidence"><thead><tr><th>取得元</th><th>摘要・メモ</th><th>元サービスの分類</th></tr></thead><tbody>${data.related.map(r=>`<tr><td>${esc(r.provider)}</td><td>${esc(r.description)}${r.memo?'<br>'+esc(r.memo):''}</td><td>${esc(r.category||'分類なし')}</td></tr>`).join('')}</tbody></table></div>
        <p class="source-review-note">元サービスの分類は勘定科目・税区分の確定を意味しません。</p>
        ${data.purchase_projection?`<section class="source-purchase-note"><h3>この決済へまとめた購入内訳</h3><p>${esc(data.purchase_projection.reason)}。支払を1回だけ計上し、商品行を別の支出へ加えません。</p><div class="table-scroll"><table class="source-evidence"><thead><tr><th>商品日</th><th>商品・値引き・充当</th><th>金額</th></tr></thead><tbody>${data.purchase_projection.components.map(c=>`<tr><td>${esc(c.date)}</td><td>${esc(c.description)}</td><td class="number">${yen(-c.amount_yen)}</td></tr>`).join('')}</tbody></table></div></section>`:''}
        ${data.purchase_link?`<div class="source-purchase-note"><b>${data.purchase_link.origin==='auto'?'自動で関連付けた購入内容':'関連付けた購入内容'}</b><p>${esc(data.purchase_link.description)}</p>${data.purchase_link.evidence?.reason?`<p>判定根拠：${esc(data.purchase_link.evidence.reason)}<br>${esc(data.purchase_link.evidence.date)} · ${yen(data.purchase_link.evidence.amount_yen)}</p>`:''}<p>${data.purchase_link.valid?'銀行側の照合を保ち、購入側の設定で支出を1回だけ集計しています。':esc(data.purchase_link.review_reason||'原明細に変更があるため集計を保留中です。')} 原文・分類・仕訳は変更していません。</p><button type="button" class="secondary" data-purchase-unlink>購入内容の関連付けを解除</button><p>解除すると照合待ちと元の集計に戻り、自動では再関連付けしません。</p></div>`:''}
        ${data.purchase_history?.length?`<details><summary>購入内容の関連付け履歴</summary>${data.purchase_history.map(h=>`<p>${esc(h.created_at)} UTC · ${h.action==='link'?(h.origin==='auto'?'自動関連付け':'手動関連付け'):'解除'}${h.reason?'<br>判定根拠：'+esc(h.reason):''}</p>`).join('')}</details>`:''}
        <div class="source-review-links">${data.journals.map(j=>`<a href="${data.editable?'/bookkeeping?journal_id='+j.id:data.books_url}">${esc(j.entry_no)}を開く</a>`).join('')}<a href="${esc(data.books_url)}">この日の帳簿を表示</a></div>
        <details class="source-review-originals"><summary>取得原本</summary>${data.related.map(r=>`<h3>${esc(r.provider)} · 元明細 #${r.id}</h3><pre>${esc(JSON.stringify(r.original,null,2))}</pre>`).join('')}</details>`;
      $('sourceReviewActions').innerHTML=state.state==='pending'?'<button type="button" data-detail-resolve>重複の照合へ</button>':state.state==='ready'?'<button type="button" data-detail-draft>この候補を下書き登録</button>':state.action_url?`<a class="source-action-link" href="${esc(state.action_url)}">${esc(actionNames[state.action]||'設定を開く')}</a>`:'';
    }catch(error){if(sequence===detailSequence)$('sourceReviewBody').textContent=error.message;}
  }
  async function apply(selections){
    if(busy||!selections.length)return false;busy=true;toolbar();$('reviewMessage').textContent='仕訳の下書きを登録中…';$('sourceReviewMessage').textContent='';
    try{const result=await request('/api/rules/apply',{selected:selections});if(!active)return false;selected.clear();await onChange();if(!active)return false;$('reviewMessage').textContent=result.created+'件の仕訳を下書き登録しました。仕訳画面で科目・税区分を見直して確定できます。';return true;}
    catch(error){if(!active)return false;$('reviewMessage').textContent=error.message;$('sourceReviewMessage').textContent=error.message;await onChange();return false;}finally{busy=false;if(active)toolbar();}
  }
  $('reviewSelectedCheck').addEventListener('click',()=>{void apply(rows.filter(r=>selected.has(r.id)).map(r=>workflowState(r).selection));});
  for(const id of ['reviewSearch','reviewAccount','reviewFilter','reviewSort'])$(id).addEventListener(id==='reviewSearch'?'input':'change',draw);
  document.querySelectorAll('[data-review-filter]').forEach(button=>button.addEventListener('click',()=>{$('reviewFilter').value=button.dataset.reviewFilter;draw();}));
  queue.addEventListener('change',event=>{
    if(event.target.id==='reviewSelectAll'){for(const row of filtered){const state=workflowState(row);if(state.state==='ready'&&state.selection){if(event.target.checked)selected.set(row.id,state.selection.preview_sha256);else selected.delete(row.id);}}draw();}
    else if(event.target.matches('[data-review-select]')){const id=Number(event.target.dataset.reviewSelect),row=rows.find(r=>r.id===id),state=row&&workflowState(row);if(event.target.checked&&state?.state==='ready')selected.set(id,state.selection.preview_sha256);else selected.delete(id);toolbar();}
  });
  document.addEventListener('click',event=>{const button=event.target.closest('[data-review-open],[data-review-resolve]');if(!button)return;if(button.dataset.reviewResolve)openReconciliation(Number(button.dataset.reviewResolve));else void open(Number(button.dataset.reviewOpen));});
  dialog.querySelector('[data-review-close]').addEventListener('click',()=>dialog.close());dialog.addEventListener('close',()=>{detailSequence++;detail=null;});
  $('sourceReviewBody').addEventListener('click',async event=>{
    const button=event.target.closest('[data-purchase-unlink]');if(!button||!detail?.purchase_link||busy)return;
    const id=detail.id,link=detail.purchase_link,sequence=detailSequence;busy=true;button.disabled=true;
    try{await request('/api/me-reconciliation/'+link.me_id,{kind:'unlink_purchase',expected_token:link.token});if(!active)return;await onChange();if(sequence===detailSequence&&dialog.open){await open(id);$('sourceReviewMessage').textContent='購入内容の関連付けを解除しました。原文と仕訳は変更していません。';}}
    catch(error){if(sequence===detailSequence){$('sourceReviewMessage').textContent=error.message;button.disabled=false;}}finally{busy=false;if(active)toolbar();}
  });
  window.addEventListener('pagehide',event=>{if(event.persisted)return;active=false;detailSequence++;detail=null;},{once:true});
  $('sourceReviewActions').addEventListener('click',async event=>{
    if(event.target.closest('[data-detail-resolve]')){const id=workflowState(detail).reconciliation_source_id||detail?.id;dialog.close();openReconciliation(id);return;}
    const button=event.target.closest('[data-detail-draft]');if(!button||!detail||busy)return;const selection=workflowState(detail).selection,sequence=detailSequence;if(!selection)return;button.disabled=true;
    const id=detail.id,saved=await apply([selection]);if(!dialog.open||sequence!==detailSequence)return;
    const message=$('sourceReviewMessage').textContent;await open(id);if(!saved)$('sourceReviewMessage').textContent=message;
  });
  return {render,table,open};
}
