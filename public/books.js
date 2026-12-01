import {watchData} from './data-refresh.js';
import {renderBookHistory,historyPrint} from './book-history.js';
const el=id=>document.getElementById(id);
const form=el('booksSearch'),historyForm=el('historySearch');
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
const moneyValue=value=>`<span class="numeric-value">${esc(yen(value))}</span>`;
let state,loadedQuery,sequence=0,renderedState;
const query=new URLSearchParams(location.search);
form.elements.year.value=query.get('year')||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4);
el('historyYear').value=form.elements.year.value;
for(const name of ['history_from','history_to','history_q','history_action'])if(query.has(name)){if(name==='history_action')historyForm.elements[name].add(new Option('指定した操作',query.get(name)));historyForm.elements[name].value=query.get(name);}
historyForm.elements.history_common.checked=query.get('history_common')==='1';
for(const name of ['from','to','account','min','max','q'])if(query.has(name)&&name!=='account')form.elements[name].value=query.get(name);
if(query.has('account')) {form.elements.account.add(new Option('指定した科目',query.get('account')));form.elements.account.value=query.get('account');}
function table(headers,rows) {
  if(!rows.length)return '<p class="empty">該当する記録はありません。</p>';
  return `<div class="table-scroll"><table class="journal-table"><thead><tr>${headers.map(value=>`<th>${esc(value)}</th>`).join('')}</tr></thead><tbody>${rows.map(cells=>'<tr>'+cells.map(cell=>`<td>${cell}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`;
}
function error(error) {el('booksMessage').textContent=error.message;}
const bookNames={journal:'仕訳帳','general-ledger':'総勘定元帳',history:'変更履歴'};
function bookNote(kind){return kind==='history'?state.history_scope+' 記録日時は日本時間（JST）。取引日とは別です。CSVは検索条件に合う個々の履歴を出力します。':kind==='general-ledger'?state.opening_balances+'。累計は検索開始前の同年の仕訳も含み、摘要・金額で絞った場合は途中行が省略されます。':'複合仕訳も全行を表示・出力します。金額検索は仕訳全体の借方合計を使用します。';}
function bookContent(kind){
  if(kind==='history')return '<div id="historyList"></div>';
  const lines=kind==='journal'?state.entries.flatMap(entry=>entry.lines):state.generalLedger;
  const headers=['日付・番号','摘要','勘定科目・補助科目','借方','貸方','税区分'];
  if(kind==='general-ledger')headers.push('年内増減累計');
  return table(headers,lines.map(line=>{
    const cells=[esc(line.occurred_on)+'<small>'+esc(line.entry_no)+' / '+esc(line.line_label)+'</small>',esc(line.description)+(line.memo&&line.memo!==line.description?'<small>'+esc(line.memo)+'</small>':''),esc(line.account)+(line.sub_account_name?'<small>'+esc(line.sub_account_name)+'</small>':'')+(line.revision_id?'<small>補助科目修正 #'+line.revision_id+'</small>':''),moneyValue(line.debit_yen),moneyValue(line.credit_yen),esc(line.tax_long_name||line.tax_name||line.tax_code)];
    if(kind==='general-ledger')cells.push(moneyValue(line.year_net_yen));return cells;
  }));
}
function draw() {
  const kind=el('bookKind').value;form.hidden=kind==='history';historyForm.hidden=kind!=='history';
  el('booksConditions').textContent=`${state.filters.year}年　${state.filters.from} ～ ${state.filters.to}　確定仕訳のみ`+
    (state.filters.account?`　科目：${state.accounts.find(account=>account.id===state.filters.account).name}`:'')+
    (state.filters.q?`　検索：${state.filters.q}`:'')+
    (state.filters.min!=null?`　金額 ${yen(state.filters.min)}以上`:'')+(state.filters.max!=null?`　${yen(state.filters.max)}以下`:'');
  if(kind==='history')el('booksConditions').textContent=state.filters.year+'年の仕訳・按分・固定資産などの登録・変更'+(state.history_filters.common?' ＋ 年度共通の設定':'')+' ／ 新しい記録から表示';
  const totals=state.totals;
  el('booksTotals').textContent=`対象仕訳全体：${totals.entries}仕訳・${totals.lines}行　借方 ${yen(totals.debit_yen)} ／ 貸方 ${yen(totals.credit_yen)}`;
  if(kind==='history')el('booksTotals').textContent='条件に合う履歴 '+state.history.length.toLocaleString('ja-JP')+'件 ／ 対象年度全体 '+state.history_total.toLocaleString('ja-JP')+'件';
  el('exportBooks').href='/api/books/export?'+loadedQuery+'&kind='+kind;
  el('exportBooks').textContent=bookNames[kind]+'をCSV保存';
  el('exportBooksJson').href='/api/books/export?'+loadedQuery+'&format=json&kind='+kind;
  el('bookLimitation').hidden=true;
  if(renderedState!==state){
    el('bookRows').innerHTML=Object.keys(bookNames).map(key=>`<section id="book-${key}" class="book-section" data-book-kind="${key}"><div class="section-heading"><h2>${bookNames[key]}</h2><a href="/api/books/export?${esc(loadedQuery)}&amp;kind=${key}">CSV保存</a></div><p class="closing-note">${esc(bookNote(key))}</p>${bookContent(key)}</section>`).join('');
    renderBookHistory(el('historyList'),state);renderedState=state;
  }
}
function formQuery() {return new URLSearchParams([...new FormData(form),...new FormData(historyForm)].filter(([name,value])=>name!=='history_year'&&value!==''));}
async function load() {
  const request=++sequence;
  const params=formQuery();
  const response=await fetch('/api/books?'+params);
  const result=await response.json();
  if(!response.ok)throw new Error(result.error);
  if(request!==sequence)return;
  state=result;loadedQuery=params.toString();el('historyYear').value=state.filters.year;const action=historyForm.elements.history_action;action.innerHTML='<option value="">すべての操作</option>'+state.history_options.map(item=>'<option value="'+esc(item.value)+'">'+esc(item.label)+'</option>').join('');action.value=params.get('history_action')||'';
  const selected=params.get('account')||'';
  form.elements.account.innerHTML='<option value="">全て</option>'+state.accounts.map(account=>`<option value="${account.id}">${esc(account.name)}</option>`).join('');
  form.elements.account.value=selected;
  history.replaceState(null,'','/books?'+loadedQuery+location.hash);
  el('booksMessage').textContent='';draw();
}
historyForm.onsubmit=event=>{event.preventDefault();if(form.elements.year.value!==el('historyYear').value){form.elements.year.value=el('historyYear').value;form.elements.from.value='';form.elements.to.value='';}load().catch(error);};
el('resetHistory').onclick=()=>{const year=el('historyYear').value;historyForm.reset();el('historyYear').value=year;load().catch(error);};
form.onsubmit=event=>{event.preventDefault();load().catch(error);};
form.elements.year.onchange=()=>{form.elements.from.value='';form.elements.to.value='';};
el('resetBooks').onclick=()=>{const year=form.elements.year.value;form.reset();form.elements.year.value=year;load().catch(error);};
el('bookKind').onchange=()=>{if(state)draw();};
el('printBooks').onclick=()=>{if(state)window.print();};
let printedDetails=[];
window.addEventListener('beforeprint',()=>{document.body.dataset.printBookKind=el('bookKind').value;if(el('bookKind').value==='history')historyPrint(el('historyList'),true);printedDetails=[...el('bookRows').querySelectorAll('details')].map(detail=>[detail,detail.open]);for(const [detail]of printedDetails)detail.open=true;});
window.addEventListener('afterprint',()=>{delete document.body.dataset.printBookKind;historyPrint(el('historyList'),false);for(const [detail,open]of printedDetails)detail.open=open;printedDetails=[];});
el('backupBooks').onclick=async()=>{
  location.href='/data-management';
};
load().catch(error);

watchData({reload:load,ledger:true});
