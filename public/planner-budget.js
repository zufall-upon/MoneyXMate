import {hasPaymentSchedule} from './payment-schedule.js';
import {esc,yen} from './entry-form.js';

const allMonths=()=>Array.from({length:12},(_,i)=>i+1);
const kinds=[['expense','支出'],['saving','積立'],['family','家族からの入金'],['transfer','口座間振替'],['tax','以前の税額']];
const money=n=>n==null?'未入力':yen(n);
const formatted=n=>n==null?'':Number(n).toLocaleString('ja-JP');
const options=(rows,value)=>rows.map(([key,label])=>`<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(label)}</option>`).join('');
const frequency=item=>item.payment_cycle||(item.months.length===12?'monthly':item.months.length===1?'once':item.months.length?'selected':'unknown');
const schedule=item=>!hasPaymentSchedule(item)?'支払月・日を設定してください':`${item.months.length===12?'毎月':item.months.join('・')+'月'} ${item.day}日${item.lag?'・'+item.lag+'か月後':''}`;
const text=(value,key,extra='')=>`<input type="text" data-k="${key}" value="${esc(value??'')}" ${extra}>`;
const cash=(value,attrs)=>`<input type="text" inputmode="numeric" class="budget-money" value="${esc(formatted(value))}" data-money ${attrs}>`;

export function createBudgetEditor(root,{getCurrent,onChange,uid,displayText=value=>value}){
  let selected=null,search='',kind='',deleted=null;
  const itemAt=el=>getCurrent().input.items[Number(el.closest('[data-budget]')?.dataset.budget)];
  const valid=()=>{const bad=root.querySelector(':invalid');if(!bad)return true;const details=bad.closest('details');if(details)details.open=true;bad.reportValidity();bad.focus();return false;};
  function feedback(text=''){root.querySelector('[data-budget-feedback]').textContent=text;}
  function totals(){
    const items=getCurrent().input.items,amount=type=>items.filter(i=>i.kind===type&&i.monthly_yen!=null).reduce((n,i)=>n+i.monthly_yen,0);
    root.querySelector('[data-budget-totals]').textContent=`登録月額：支出 ${money(amount('expense'))} ／ 積立 ${money(amount('saving'))}${items.some(i=>i.monthly_yen==null)?' ／ 金額未入力 '+items.filter(i=>i.monthly_yen==null).length+'件':''}`;
  }
  function editor(item,index){
    const f=frequency(item),x=getCurrent().input,overrides=x.use_actual_cash?{...item.cash_months,...item.cash_month_overrides}:item.actual_months;
    return `<tr class="budget-editor-row spending-budget-target" data-budget="${index}"><td colspan="5"><div class="budget-editor">
      <div class="budget-editor-heading"><h3>項目を編集</h3><span>変更はこの案に反映・保存は上の「案を保存」</span><button type="button" class="secondary" data-budget-close>編集欄を閉じる</button></div>
      <div class="budget-fields"><label class="budget-name-field">項目名${text(item.label,'label','maxlength="150" aria-label="予算の項目名"')}</label><label>種類<select data-k="kind">${options(kinds,item.kind)}</select></label>
      <label>月額予算（円）${cash(item.monthly_yen,'data-k="monthly_yen" aria-label="月額予算"')}<span class="budget-field-hint">年払いも月額換算で入力</span></label>
      <label>支払サイクル<select data-budget-frequency>${options([['unknown','未設定'],['monthly','毎月'],['once','年1回'],['selected','支払月を選ぶ']],f)}</select></label>
      <label>支払予定日<select data-k="day">${options([['','未設定'],...Array.from({length:31},(_,i)=>[i+1,(i+1)+'日'+(i===30?'（短い月は末日）':'')])],item.day??'')}</select></label>
      <label>支払口座${text(item.account,'account','list="planAccounts" placeholder="未指定"')}</label></div>
      <div data-budget-months>${monthPicker(item)}</div><p class="budget-schedule-preview" data-budget-preview>${esc(preview(item))}</p>
      <details class="budget-advanced"><summary>経費・控除、対象期間、補足を設定</summary><div class="budget-fields">
      <label>固定費・変動費<select data-k="budget_behavior">${options([['auto','自動で判別'],['fixed','固定費'],['variable','変動費']],item.budget_behavior||'auto')}</select></label><label>支払済みの判定<select data-k="fixed_settlement">${options([['unknown','未設定（不足分を未払と決めない）'],['budget','登録額まで支払う契約'],['bill','当月の実際の請求額で完了']],item.fixed_settlement||'unknown')}</select></label><label>事業の経費割合（％）<input type="number" min="0" max="100" step="0.01" data-k="expense_pct" value="${item.expense_pct}"></label><label>所得控除<select data-k="deduction_kind">${options([['none','なし'],['social','社会保険料'],['small','共済等掛金']],item.deduction_kind)}</select></label>
      <label>支払いの繰延<select data-k="lag">${options(Array.from({length:13},(_,i)=>[i,i?i+'か月後':'当月']),item.lag)}</select></label>
      <label>開始日<input type="date" data-k="start_date" value="${esc(item.start_date||'')}"></label><label>終了日<input type="date" data-k="end_date" value="${esc(item.end_date||'')}"></label>
      <label>支払方法${text(item.payment,'payment')}</label><label class="budget-wide-field">変更理由${text(displayText(item.reason),'reason','maxlength="1000"')}</label>
      <label class="budget-wide-field">備考<textarea data-k="note" rows="2" maxlength="1000">${esc(displayText(item.note))}</textarea></label><label class="budget-check"><input type="checkbox" data-k="confirmed" ${item.confirmed?'checked':''}>金額・支払時期を確認した</label></div></details>
      <details class="budget-actuals"><summary>明細の検索条件・月別の予定額を設定</summary><div class="budget-fields"><label>摘要・カテゴリに含む文字${text(item.match_text,'match_text','maxlength="100"')}</label><label>取込口座名${text(item.match_account,'match_account','list="planAccounts" placeholder="すべての口座"')}</label></div>
      <div class="budget-editor-actions"><button type="button" data-match="${index}" class="secondary">条件に合う明細を見る</button><button type="button" data-adopt="${index}" class="secondary" ${x.use_actual_cash?'disabled':''}>該当月を実績に置換</button><button type="button" data-clear-actual="${index}" class="secondary">実績の採用を解除</button></div>
      <p data-match-summary="${index}">${x.use_actual_cash?'取込実績は生活費の見直しに集計済みです。ここでは残り期間の予算を調整します。':'登録した条件で候補を確認してから実績を採用できます。'}</p><div data-match-detail="${index}"></div>
      <p class="budget-field-hint">月別の金額は、その月の通常予定を置き換えます。空欄は通常予定に戻します。</p><div class="budget-month-amounts">${allMonths().map(m=>`<label>${m}月${cash(overrides?.[m]??null,`data-actual-month="${m}" aria-label="${m}月の予定額"`)}</label>`).join('')}</div></details>
      <div class="budget-editor-actions"><button type="button" class="secondary" data-budget-copy="${index}">この項目を複製</button><button type="button" class="delete-row" data-budget-remove="${index}">この案から外す</button></div>
      </div></td></tr>`;
  }
  function monthPicker(item){
    const f=frequency(item);if(f==='monthly'||f==='unknown')return '';
    if(f==='once')return `<label class="budget-once-month">支払月<select data-budget-once>${options([['','未設定'],...allMonths().map(m=>[m,m+'月'])],item.months[0]??'')}</select></label>`;
    return `<fieldset class="budget-month-picker"><legend>支払う月を選択</legend>${allMonths().map(m=>`<label><input type="checkbox" data-budget-month="${m}" ${item.months.includes(m)?'checked':''}>${m}月</label>`).join('')}</fieldset>`;
  }
  function preview(item){return item.monthly_yen==null?'金額を入力すると支払予定を表示します。':!hasPaymentSchedule(item)?'年額 '+money(item.monthly_yen*12)+' ／ 支払月・日が未設定です。現金の見通しは算出保留します。':`年額 ${money(item.monthly_yen*12)} ／ ${item.months.length===12?'毎月 '+money(item.monthly_yen):'年'+item.months.length+'回・1回あたり約 '+money(Math.round(item.monthly_yen*12/item.months.length))} ／ ${schedule(item)}`;}
  function row(item,index){
    return `<tr data-budget="${index}" class="budget-list-row ${item.key===selected?'is-selected':''}"><td><button type="button" class="budget-item-name" data-budget-edit="${index}">${esc(item.label||'名称未入力')}</button>${item.account?`<span class="budget-account">${esc(item.account)}</span>`:''}</td><td>${cash(item.monthly_yen,`data-k="monthly_yen" data-budget-amount aria-label="${esc(item.label)}の月額予算"`)}</td><td data-budget-schedule>${esc(schedule(item))}</td><td data-budget-kind>${esc(kinds.find(([key])=>key===item.kind)?.[1]||item.kind)}</td><td><button type="button" class="secondary" data-budget-edit="${index}" aria-expanded="${item.key===selected}" aria-label="${esc(item.label)}を編集">編集</button></td></tr>${item.key===selected?editor(item,index):''}`;
  }
  function drawRows(){
    const items=getCurrent().input.items,shown=items.map((item,index)=>({item,index})).filter(({item})=>(!kind||item.kind===kind)&&(!search||(item.label+' '+item.account+' '+item.note).normalize('NFKC').toLowerCase().includes(search.normalize('NFKC').toLowerCase())));
    if(!shown.some(({item})=>item.key===selected))selected=null;
    root.querySelector('[data-budget-list]').innerHTML=shown.map(({item,index})=>row(item,index)).join('')||'<tr><td colspan="5">該当する項目がありません。</td></tr>';
    root.querySelector('[data-budget-count]').textContent=shown.length+' / '+items.length+'件';totals();
  }
  function refresh(){
    if(!getCurrent().input.items.some(item=>item.key===selected))selected=null;
    root.innerHTML=`<div class="budget-list-toolbar" data-budget-filter-controls><label>検索<input type="search" data-budget-search value="${esc(search)}" placeholder="項目名・口座・備考" aria-label="予算項目を検索"></label><label>種類<select data-budget-filter><option value="">すべて</option>${options(kinds,kind)}</select></label><span data-budget-count></span></div>
      <div class="budget-list-summary" data-budget-totals></div><div class="budget-feedback" role="status" aria-live="polite"><span data-budget-feedback></span><button type="button" class="secondary" data-budget-undo ${deleted?'':'hidden'}>外した項目を戻す</button></div>
      <div class="table-scroll budget-list-scroll"><table class="budget-list-table"><colgroup><col><col class="budget-amount-col"><col class="budget-schedule-col"><col class="budget-kind-col"><col class="budget-action-col"></colgroup><thead><tr><th>項目・口座</th><th>月額予算（円）</th><th>支払予定</th><th>種類</th><th>操作</th></tr></thead><tbody data-budget-list></tbody></table></div>`;
    root.setAttribute('data-budget-controls','');drawRows();
  }
  function open(index,field='label'){
    if(!valid())return false;const item=getCurrent().input.items[index];if(!item)return false;selected=item.key;search='';kind='';root.querySelector('[data-budget-search]').value='';root.querySelector('[data-budget-filter]').value='';drawRows();
    const target=root.querySelector('.budget-editor-row [data-k="'+field+'"]');target?.focus({preventScroll:true});target?.select?.();target?.closest('.budget-editor-row')?.scrollIntoView?.({block:'nearest'});return true;
  }
  function sync(item,index){
    const list=root.querySelector('.budget-list-row[data-budget="'+index+'"]');if(list){list.querySelector('.budget-item-name').textContent=item.label||'名称未入力';list.querySelector('[data-budget-schedule]').textContent=schedule(item);list.querySelector('[data-budget-kind]').textContent=kinds.find(([key])=>key===item.kind)?.[1]||item.kind;let account=list.querySelector('.budget-account');if(item.account){if(!account){account=document.createElement('span');account.className='budget-account';list.cells[0].append(account);}account.textContent=item.account;}else account?.remove();}
    root.querySelectorAll('[data-budget="'+index+'"] [data-k="monthly_yen"]').forEach(el=>{if(el!==document.activeElement)el.value=formatted(item.monthly_yen);});
    const editor=root.querySelector('.budget-editor-row[data-budget="'+index+'"]'),summary=editor?.querySelector('[data-budget-preview]');if(summary)summary.textContent=preview(item);totals();
    const end=editor?.querySelector('[data-k="end_date"]'),deduction=editor?.querySelector('[data-k="deduction_kind"]');
    if(end)end.setCustomValidity(item.start_date&&item.end_date&&item.start_date>item.end_date?'終了日は開始日以降にしてください。':'');
    if(deduction)deduction.setCustomValidity(item.deduction_kind!=='none'&&item.expense_pct>0?'所得控除にする場合は、経費割合を0％にしてください。':'');
  }
  function update(el){
    const item=itemAt(el);if(!item)return;const key=el.dataset.k,index=Number(el.closest('[data-budget]').dataset.budget);
    if(el.hasAttribute('data-money')){
      const raw=el.value.normalize('NFKC').replace(/[,\s¥￥円]/g,''),value=raw===''?null:Number(raw),good=raw===''||/^\d+$/.test(raw)&&Number.isSafeInteger(value)&&value<=1e12;
      el.setCustomValidity(good?'':'0以上の金額を、円単位で入力してください。');el.setAttribute('aria-invalid',String(!good));
      if(!good){feedback('金額を確認してください。数字と桁区切りのカンマを使えます。');onChange();return;}
      if(el.dataset.actualMonth){const amounts=getCurrent().input.use_actual_cash?(item.cash_month_overrides??={}):(item.actual_months??={});if(value==null)delete amounts[el.dataset.actualMonth];else amounts[el.dataset.actualMonth]=value;}else item[key]=value;
    }else if(key)item[key]=el.type==='checkbox'?el.checked:el.type==='number'?el.value===''?null:Number(el.value):['day','lag'].includes(key)?el.value===''?null:Number(el.value):el.value||(['start_date','end_date'].includes(key)?null:'');else return;
    feedback('変更は未保存です。「案を保存」で履歴を残します。');sync(item,index);onChange();
  }
  root.addEventListener('input',event=>{if(event.target.hasAttribute('data-budget-search')){if(!valid()){event.target.value=search;return;}search=event.target.value;drawRows();return;}if(event.target.matches('[data-k],[data-actual-month]'))update(event.target);});
  root.addEventListener('change',event=>{
    const el=event.target;if(el.hasAttribute('data-budget-filter')){if(!valid()){el.value=kind;return;}kind=el.value;drawRows();return;}
    const item=itemAt(el);if(!item)return;
    if(el.hasAttribute('data-budget-frequency')){item.payment_cycle=el.value;item.months=el.value==='monthly'?allMonths():el.value==='once'&&item.months.length===1?item.months:el.value==='selected'&&item.months.length>1&&item.months.length<12?item.months:[];root.querySelector('[data-budget-months]').innerHTML=monthPicker(item);}
    else if(el.hasAttribute('data-budget-once'))item.months=el.value?[Number(el.value)]:[];
    else if(el.hasAttribute('data-budget-month')){const month=Number(el.dataset.budgetMonth);item.months=el.checked?[...item.months,month].sort((a,b)=>a-b):item.months.filter(m=>m!==month);}
    else if(el.matches('[data-k],[data-actual-month]')){update(el);return;}else return;
    feedback('支払予定を変更しました。保存前に年額と支払月を確認できます。');sync(item,Number(el.closest('[data-budget]').dataset.budget));onChange();
  });
  root.addEventListener('focusout',event=>{const el=event.target;if(el.hasAttribute('data-money')&&el.validity.valid){const raw=el.value.normalize('NFKC').replace(/[,\s¥￥円]/g,'');el.value=raw===''?'':formatted(Number(raw));}});
  root.addEventListener('keydown',event=>{
    if(!event.target.hasAttribute('data-budget-amount')||event.ctrlKey||event.metaKey)return;
    if(['Enter','ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();event.stopPropagation();if(!valid())return;const fields=[...root.querySelectorAll('[data-budget-amount]')],i=fields.indexOf(event.target),next=fields[i+(event.key==='ArrowUp'?-1:1)];event.target.blur();next?.focus();next?.select();}
  });
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.hasAttribute('data-budget-edit')){event.stopPropagation();open(Number(button.dataset.budgetEdit));}
    if(button.hasAttribute('data-budget-close')){if(!valid())return;selected=null;drawRows();}
    if(button.hasAttribute('data-budget-remove')){if(!valid())return;const index=Number(button.dataset.budgetRemove),items=getCurrent().input.items;deleted={item:items.splice(index,1)[0],index};selected=null;refresh();feedback('この案から外しました。保存前なら元に戻せます。');onChange();}
    if(button.hasAttribute('data-budget-undo')&&deleted){getCurrent().input.items.splice(Math.min(deleted.index,getCurrent().input.items.length),0,deleted.item);const restored=deleted.item.key;deleted=null;refresh();open(getCurrent().input.items.findIndex(item=>item.key===restored));feedback('外した項目を戻しました。');onChange();}
    if(button.hasAttribute('data-budget-copy')){if(!valid())return;const item=structuredClone(getCurrent().input.items[Number(button.dataset.budgetCopy)]);item.key=uid();item.label+='のコピー';item.actual_months={};item.cash_months={};item.actual_source_ids=[];item.source_sheet='';item.source_cell='';getCurrent().input.items.push(item);refresh();open(getCurrent().input.items.length-1);feedback('項目を複製しました。元項目の実績採用は複製していません。');onChange();}
  });
  return {refresh,open,valid,reset(){selected=null;search='';kind='';deleted=null;}};
}
