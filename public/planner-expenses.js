import {esc,yen} from './entry-form.js';
const money=n=>n==null?'—':yen(n),sum=rows=>rows.reduce((n,r)=>n+r.adopted_yen,0);
const scopes={all:'すべて',ledger:'取込実績',depreciation:'減価償却',forecast:'残り期間の予測',budget:'経費予算',adjustment:'採用額への調整'};
const options=(rows,value)=>rows.map(([key,label])=>`<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(label)}</option>`).join('');
const number=n=>`<td class="number">${esc(money(n))}</td>`;
const views=new WeakMap();

export function renderExpenseSection(e){
  const c=e.components.expenses,categories=c.categories||[];
  const accountRows=categories.map(g=>`<tr><td><button type="button" class="expense-account-link" data-expense-account="${esc(g.key)}">${esc(g.account)}</button><span class="expense-sub">${esc(g.sub_account_name||'補助科目なし')} · ${esc(scopes[g.scope]||g.scope)}</span></td>${number(g.adopted_yen)}${number(g.raw_yen)}<td class="number">${g.count}</td><td class="number">${c.adopted?Math.round(g.adopted_yen/c.adopted*1000)/10+'％':'—'}</td></tr>`).join('');
  return `<details id="proof-expenses" class="proof-component expense-view"><summary>経費 ${esc(money(c.adopted))} の科目別内訳・明細</summary>
    <div class="expense-totals"><div><span>年間の採用額</span><strong>${esc(money(c.adopted))}</strong></div><div><span>取込実績・按分後</span><strong>${esc(money(c.recorded))}</strong></div><div><span>減価償却・事業分</span><strong>${esc(money(c.depreciation))}</strong></div><div><span>残り期間の予測</span><strong>${esc(money(c.future))}</strong></div></div>
    <h4>科目・補助科目別（採用額の多い順）</h4><p class="expense-help">科目名を押すと、その内容だけを下の明細に表示します。実績・償却・予測を分け、合計に含まれている項目を表示しています。</p>
    <div class="table-scroll"><table class="expense-account-table"><colgroup><col><col class="expense-money-col"><col class="expense-money-col"><col class="expense-count-col"><col class="expense-share-col"></colgroup><thead><tr><th>科目・補助科目</th><th>採用額</th><th>按分前</th><th>件数</th><th>年間構成比</th></tr></thead><tbody>${accountRows}</tbody><tfoot><tr><th>年間の採用額</th>${number(c.adopted)}<td></td><td></td><td></td></tr></tfoot></table></div>
    <h4 id="expense-details-heading">内容を確認する</h4>
    ${c.duplicate_groups?.length?`<p class="expense-candidate-note">同日・同科目・同額の候補が ${c.duplicate_groups.length}組あります。重複と確定せず、合計に含めたまま表示しています。</p>`:''}
    <div class="expense-filters" data-expense-filter-controls>
      <label>科目・補助科目<select data-expense-field="account">${options([['','すべての項目'],...categories.map(g=>[g.key,g.account+(g.sub_account_name?' / '+g.sub_account_name:'')])],'')}</select></label>
      <label>摘要・支払先などを検索<input type="search" data-expense-field="query" placeholder="Adobe、Amazon、税務署など"></label>
      <label>月<select data-expense-field="month">${options([['','すべて'],...Array.from({length:12},(_,i)=>[i+1,`${i+1}月`])],'')}</select></label>
      <label>内訳<select data-expense-field="scope">${options(Object.entries(scopes),'all')}</select></label>
      <label>並び順<select data-expense-field="sort">${options([['amount_desc','採用額が多い順'],['date_desc','日付が新しい順'],['date_asc','日付が古い順'],['account','科目・補助科目順']],'amount_desc')}</select></label>
      <label>表示数<select data-expense-field="limit">${options([[50,'50件'],[100,'100件'],['all','すべて']],100)}</select></label>
      <label class="expense-check"><input type="checkbox" data-expense-field="duplicates">同日同額の候補だけ</label><button type="button" class="secondary" data-expense-clear>絞り込みを解除</button>
    </div><p data-expense-result-count class="expense-result-count" role="status" aria-live="polite"></p>
    <div class="table-scroll expense-detail-scroll"><table class="expense-detail-table"><colgroup><col class="expense-date-col"><col class="expense-account-col"><col><col class="expense-money-col"><col class="expense-money-col"></colgroup><thead><tr><th>日付・元仕訳</th><th>科目・補助科目</th><th>摘要・支払先の記載</th><th>按分前</th><th>採用額</th></tr></thead><tbody data-expense-detail-rows></tbody></table></div>
    <div class="expense-paging"><button type="button" class="secondary" data-expense-page="prev">前のページ</button><span data-expense-page-label></span><button type="button" class="secondary" data-expense-page="next">次のページ</button></div>
    <details class="expense-amount-note"><summary>按分額・元データの扱い</summary><p>${esc(c.allocation_note||'明細は保存した採用額と現在の元帳を照合して表示します。')}</p><p>摘要と相手科目は元帳の記載を表示しています。略称を推測で補わず、明細の絞り込みでも年間採用額は変えません。</p>${c.unresolved_groups?.length?`<p>現在の元帳と一意に対応しない集計が ${c.unresolved_groups.length}件あります。明細別の推定をせず、保存した集計額のまま表示しています。</p>`:''}</details>
    <details id="expenseFutureBasis"><summary>残り期間の予測 ${esc(money(c.future))} の計算</summary><p>基準日 ${esc(c.future_basis?.as_of||e.meta.as_of)}。直近3完了月の中央値 ${esc(money(c.future_basis?.monthly_estimate_yen))} を、残り期間へ適用した見込みです。</p><div class="expense-month-references">${(c.future_basis?.reference||[]).map(r=>`<span>${r.month}月 ${esc(money(r.adopted_yen))}</span>`).join('')}</div><p>予測は科目別に未配分で、実際の支払明細とは区別します。年間経費を直接入力した場合は、採用額への調整を別に表示します。</p></details>
  </details>`;
}

function detailRow(r){
  const memo=r.memo&&r.memo!==r.description?`<span class="expense-memo">${esc(r.scope==='budget'?'登録した予算項目の金額':r.memo)}</span>`:'';
  const counter=(r.counter_accounts||[]).map(c=>c.account+(c.sub_account_name?' / '+c.sub_account_name:'')).join(' ／ ');
  const source=r.book_url?`<a href="${esc(r.book_url)}" target="_blank" rel="noreferrer noopener" title="${esc(r.entry_no)}" aria-label="${esc(r.entry_no)}を開く">${r.scope==='depreciation'?'固定資産台帳':'元仕訳'}</a>`:'';
  const related=(r.related_journals||[]).map(j=>j.book_url?`<a href="${esc(j.book_url)}" target="_blank" rel="noreferrer noopener">${esc(j.entry_no)}</a>`:`#${esc(j.journal_id)}（元仕訳未確認）`).join(' ／ ');
  const metadata=r.entry_no||r.tax_name||r.source_sha256||related?`<details class="expense-origin"><summary>税区分・元記録</summary><p>${esc(r.entry_no||'')} ${esc(r.line_label||'')}</p><p>${esc(r.tax_name||'税区分の記載なし')}</p>${related?`<p>${related}</p>`:''}${r.source_snapshot_id?`<p>取込原本 #${r.source_snapshot_id}</p>`:''}${r.source_sha256?`<code>${esc(r.source_sha256)}</code>`:''}</details>`:'';
  return `<tr data-expense-row="${esc(r.key)}" class="${r.same_amount_group?'has-same-amount':''}"><td class="expense-date">${esc(r.date_label)}${source?`<span class="expense-source">${source}</span>`:''}</td><td><strong class="expense-account-name">${esc(r.account)}</strong><span class="expense-sub">${esc(r.sub_account_name||'補助科目なし')}</span><span class="expense-scope">${esc(scopes[r.scope]||r.scope)}</span></td><td class="expense-description">${esc(r.description)}${memo}${counter?`<span class="expense-counter">相手科目・口座：${esc(counter)}</span>`:''}${r.same_amount_group?`<span class="expense-duplicate">同日同額の候補 ${r.same_amount_count}件</span>`:''}${metadata}</td>${number(r.raw_yen)}<td class="number"><strong>${esc(money(r.adopted_yen))}</strong><span class="expense-rate">${r.business_bps==null?'':r.business_bps/100+'％'}</span></td></tr>`;
}
function draw(view){
  const {root,e,state}=view,c=e.components.expenses,needle=state.query.normalize('NFKC').toLocaleLowerCase('ja');
  const rows=(c.detail_rows||[]).filter(r=>(!state.account||r.category_key===state.account)&&(!state.month||r.scope==='ledger'&&Number(r.date.slice(5,7))===Number(state.month))&&(state.scope==='all'||r.scope===state.scope)&&(!state.duplicates||r.same_amount_group)&&(!needle||[r.account,r.sub_account_name,r.description,r.memo,r.entry_no,r.tax_name,...(r.counter_accounts||[]).map(c=>c.account+' '+c.sub_account_name)].join('\n').normalize('NFKC').toLocaleLowerCase('ja').includes(needle)));
  rows.sort((a,b)=>state.sort==='date_desc'?b.date.localeCompare(a.date)||b.adopted_yen-a.adopted_yen:state.sort==='date_asc'?a.date.localeCompare(b.date)||b.adopted_yen-a.adopted_yen:state.sort==='account'?(a.account+' '+a.sub_account_name).localeCompare(b.account+' '+b.sub_account_name,'ja')||a.date.localeCompare(b.date):b.adopted_yen-a.adopted_yen||a.date.localeCompare(b.date));
  const size=state.limit==='all'?Math.max(1,rows.length):Number(state.limit),pages=Math.max(1,Math.ceil(rows.length/size));state.page=Math.min(pages,Math.max(1,state.page));const start=(state.page-1)*size,shown=rows.slice(start,start+size);
  root.querySelector('[data-expense-result-count]').textContent=`抽出 ${rows.length}行 ／ 採用額合計 ${money(sum(rows))} ／ 年間採用額 ${money(c.adopted)}${rows.length?` · ${start+1}〜${start+shown.length}行を表示`:''}`;
  root.querySelector('[data-expense-detail-rows]').innerHTML=shown.length?shown.map(detailRow).join(''):'<tr><td colspan="5">該当する明細はありません。絞り込み条件を確認してください。</td></tr>';
  root.querySelector('[data-expense-page-label]').textContent=`${state.page} / ${pages}ページ`;
  root.querySelector('[data-expense-page="prev"]').disabled=state.page<=1;root.querySelector('[data-expense-page="next"]').disabled=state.page>=pages;
}
export function bindExpenseViews(container,e){
  const root=container.querySelector('.expense-view');if(!root)return;
  const view={root,e,state:{account:'',query:'',month:'',scope:'all',sort:'amount_desc',limit:'100',duplicates:false,page:1}};views.set(root,view);
  const changed=event=>{const field=event.target.closest('[data-expense-field]');if(!field)return;const current=views.get(root);current.state[field.dataset.expenseField]=field.type==='checkbox'?field.checked:field.value;current.state.page=1;if(field.dataset.expenseField==='account'){current.state.scope='all';root.querySelector('[data-expense-field="scope"]').value='all';}draw(current);};
  root.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.closest('[data-expense-filter-controls]'))event.preventDefault();});
  root.addEventListener('input',event=>{if(event.target.type==='search')changed(event);});root.addEventListener('change',event=>{if(event.target.type!=='search')changed(event);});
  root.addEventListener('click',event=>{const account=event.target.closest('[data-expense-account]'),clear=event.target.closest('[data-expense-clear]'),page=event.target.closest('[data-expense-page]');const v=views.get(root);
    if(account){event.preventDefault();v.state={...v.state,account:account.dataset.expenseAccount,month:'',query:'',scope:'all',duplicates:false,page:1};for(const field of root.querySelectorAll('[data-expense-field]')){const val=v.state[field.dataset.expenseField];if(field.type==='checkbox')field.checked=val;else field.value=val;}draw(v);root.querySelector('#expense-details-heading').scrollIntoView?.({block:'nearest'});}
    else if(clear){v.state={account:'',query:'',month:'',scope:'all',sort:'amount_desc',limit:'100',duplicates:false,page:1};for(const field of root.querySelectorAll('[data-expense-field]')){const val=v.state[field.dataset.expenseField];if(field.type==='checkbox')field.checked=val;else field.value=val;}draw(v);}
    else if(page){v.state.page+=page.dataset.expensePage==='next'?1:-1;draw(v);}
  });draw(view);
}
export function refreshExpenseViews(container){
  const root=container?.querySelector('.expense-view'),view=root&&views.get(root);if(view)draw(view);
}
