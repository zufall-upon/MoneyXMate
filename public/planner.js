import {watchData} from './data-refresh.js';
import {toggleDisclosureRow} from './disclosure-motion.js';
import {formatJst} from './history-format.js';
import {api,esc,yen} from './entry-form.js';
import {taxOverview,taxSettings,fundCards} from './planner-tax.js';
import {renderTaxEvidence} from './planner-evidence.js';
import {bindExpenseViews,refreshExpenseViews} from './planner-expenses.js';
import {renderSpendingReview} from './planner-spending.js';
import {createBudgetEditor} from './planner-budget.js';
const $=id=>document.getElementById(id),q=(s,root=document)=>[...root.querySelectorAll(s)],uid=()=>crypto.randomUUID();
let viewingSaved=false;
let state,current,baselineInput,requestKey=uid(),dirty=false,busy=false,resultStale=false,spendingGeneration=0;
const displayText=s=>String(s??'').replace(/Excel由来・/gi,'').replace(/旧Excel/gi,'以前の').replace(/Excel予算/gi,'登録予算').replace(/Excel履歴/gi,'過去の予算').replace(/Excel/gi,'登録予算');
const money=n=>n==null?'入力待ち':yen(n),nval=e=>e.value===''?null:Number(e.value),num=(v,extra='')=>`<input type="number" step="1" min="0" value="${esc(v??'')}" ${extra}>`,txt=(v,extra='')=>`<input type="text" value="${esc(v??'')}" ${extra}>`;
const opts=(rows,v)=>rows.map(([key,label])=>`<option value="${esc(key)}" ${String(key)===String(v)?'selected':''}>${esc(label)}</option>`).join('');
const check=(v,extra='')=>`<input type="checkbox" ${v?'checked':''} ${extra}>`,account=(v,extra='')=>txt(v,`list="planAccounts" ${extra}`);
const kinds=[['expense','生活費・事業支出'],['saving','積立'],['family','家族からの入金'],['transfer','自分の口座間振替'],['tax','以前の税額（予算から除外）']];
const taxKinds=[['income','所得税等'],['resident','住民税'],['business','個人事業税'],['consumption','消費税'],['manual','その他（手入力）']];
function message(text,error=false){$('plannerMessage').textContent=text;$('plannerMessage').className=error?'error':'';}
function markDirty(stale=true){dirty=true;resultStale=resultStale||stale;$('versionLabel').textContent=(current.id?`第${current.version}版 · `:'新規 · ')+'未保存の変更あり';$('versionLabel').className='dirty-label';if(stale){spendingGeneration++;$('spendingReview').classList.add('is-stale');if(!$('spendingReview').querySelector('.spending-stale-note'))$('spendingReview').insertAdjacentHTML('afterbegin','<p class="spending-stale-note">設定が変わっています。再計算すると支払実績との比較を更新します。</p>');}if(stale&&current.result){$('taxEvidence').open=false;$('monthlyFree').textContent='再計算してください';$('planUnknown').textContent='入力が変わりました。「再計算」で結果を更新してください。';$('taxViewStatus').textContent='変更前の結果を表示しています。「再計算」で金額を更新してください。';$('taxViewStatus').classList.add('is-stale');}}
async function run(fn){if(busy)return;busy=true;const buttons=q('#plannerPage button').map(b=>[b,b.disabled]);buttons.forEach(([b])=>b.disabled=true);try{await fn();}catch(e){message(e.message,true);}finally{busy=false;buttons.forEach(([b,disabled])=>{if(b.isConnected)b.disabled=disabled;});$('copyPlan').disabled=!current?.id;refreshExpenseViews($('taxEvidenceBody'));}}
const table=(heads,rows)=>`<table><thead><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
const cellmoney=n=>`<td class="number ${n<0?'negative':''}">${esc(money(n))}</td>`;
function tab(name){q('[data-panel]').forEach(e=>e.hidden=e.dataset.panel!==name);q('[data-tab]').forEach(e=>e.setAttribute('aria-selected',String(e.dataset.tab===name)));}
function setField(name,value){$(name).value=value??'';}
function fill(){
  baselineInput=structuredClone(current.input);
  const x=current.input;setField('planName',displayText(x.name));setField('planYear',x.year);setField('asOf',x.as_of);setField('balanceDate',x.balance_date);setField('reservedStart',x.reserved_start);setField('savingsStart',x.savings_start);setField('planNote',displayText(x.note));$('taxConfirmed').checked=x.tax.conditions_confirmed;$('balanceConfirmed').checked=x.balances_confirmed;
  $('planContext').textContent=`${x.year}年${x.forecast_basis?'の着地予測':'の予算'} · 基準日 ${x.as_of.replaceAll('-','/')}`;
  $('scenarioSelect').value=current.id||'';$('versionLabel').textContent=current.live?`最新試算（条件：第${current.version}版）`:current.id?`第${current.version}版（保存した結果）`:'新しい試算案';$('versionLabel').className='';$('saveReason').value='';dirty=false;resultStale=false;
  const names=[...new Set([...x.balances.map(r=>r.label),...x.items.map(r=>r.account),...(current.actuals?.balance_candidates||[]).map(r=>r.label)].filter(Boolean))];$('planAccounts').innerHTML=names.map(n=>`<option value="${esc(n)}"></option>`).join('');
  inputEditors.clear();budgetEditor.reset();renderBudget();renderSales();renderTax();renderBalances();renderEvents();renderActuals();renderResults();renderHistory();$('copyPlan').disabled=!current.id;window.dispatchEvent(new Event('moneyxmate:view-mode'));
}
function read(){
  const x=current.input;if($('planName').value!==displayText(x.name))x.name=$('planName').value;x.as_of=$('asOf').value;x.balance_date=$('balanceDate').value;x.reserved_start=Number($('reservedStart').value);x.savings_start=Number($('savingsStart').value);if($('planNote').value!==displayText(x.note))x.note=$('planNote').value;x.balances_confirmed=$('balanceConfirmed').checked;x.tax.conditions_confirmed=$('taxConfirmed').checked;
  return x;
}
async function reloadState(){state=await api('/api/planner');$('scenarioSelect').innerHTML='<option value="">新しい案</option>'+state.scenarios.map(s=>`<option value="${s.id}">${esc(displayText(s.name))} · ${s.year}年 · 第${s.version}版</option>`).join('');$('compareChoices').innerHTML=state.scenarios.map(s=>`<label><input type="checkbox" value="${s.id}" data-compare> ${esc(displayText(s.name))}</label>`).join('');}
function defaultFunds(x){if(x.tax_funds.length)return;for(const [kind,label] of taxKinds.slice(0,4))x.tax_funds.push({key:uid(),label:label+` ${x.year}年分`,kind,tax_year:x.year,amount:null,paid:0,reserved:0,monthly_reserve:0,due_date:`${x.year+1}-${kind==='consumption'?'03-31':kind==='income'?'03-15':kind==='resident'?'06-30':'08-31'}`,account:''});}
async function makeNew(sheetId){viewingSaved=false;current=await api('/api/planner/new',{year:Number($('planYear').value),sheet_id:sheetId,as_of:$('asOf').value||undefined});requestKey=uid();defaultFunds(current.input);fill();markDirty();message('新しい案を作成しました。入力を確認し、計算して保存してください。');}

function matches(item,rows){const text=item.match_text.trim().normalize('NFKC').toLowerCase();if(!text)return [];return rows.filter(r=>r.included_in_total&&r.budget_eligible!==false&&r.amount_yen<0&&(!item.match_account||r.source_account===item.match_account)&&(r.description+' '+(r.category||'')).normalize('NFKC').toLowerCase().includes(text));}
const budgetEditor=createBudgetEditor($('budgetRows'),{getCurrent:()=>current,onChange:()=>markDirty(),uid,displayText});
function renderBudget(){budgetEditor.refresh();}
function renderActuals(){const a=current.actuals;$('actualCoverage').textContent=`基準日 ${a.as_of} / 対象年の元明細 ${a.sources.length}件 / 直近約3か月 ${a.recent.length}件 / 重複照合待ち ${a.pending_duplicates}件。実績は読み取りの候補です。採用前は予算を計算します。分類・取込漏れは別途確認してください。`;
  $('journalActuals').innerHTML=table(['年月','帳簿上の売上','帳簿上の経費','売上への採用'],Array.from({length:12},(_,i)=>{const m=`${current.input.year}-${String(i+1).padStart(2,'0')}`,rev=a.journals.find(r=>r.month===m&&r.kind==='revenue'),expense=a.journals.find(r=>r.month===m&&r.kind==='expense');return `<tr><td>${m}</td>${cellmoney(rev?.amount)}${cellmoney(expense?.amount)}<td>${rev?`<button type="button" data-adopt-sales="${i}" class="secondary">この月の売上に採用</button>`:''}</td></tr>`;}));
  $('balanceCandidates').innerHTML=a.balance_candidates.length?table(['口座','金額','時点',''],a.balance_candidates.map((r,i)=>`<tr><td>${esc(r.label)}</td>${cellmoney(r.amount)}<td>${esc(r.date)}<small>${esc(r.source)}</small></td><td><button type="button" data-balance-candidate="${i}" class="secondary">候補を追加</button></td></tr>`)):'<p>元明細内に確実な残高項目がありません。開始残高を手入力してください。帳簿累計は自動採用しません。</p>';
}
const inputEditors=new Set();
const inputTable=(heads,cols,rows)=>'<table class="planner-input-table"><colgroup>'+cols.map(c=>'<col'+(c?' class="'+c+'"':'')+'>').join('')+'</colgroup><thead><tr>'+heads.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table>';
const rowToggle=(key,label)=>'<button type="button" class="secondary" data-input-toggle="'+key+'" aria-expanded="'+inputEditors.has(key)+'" aria-label="'+esc(label)+'">設定</button>';
const rowDetails=(key,attrs,content,colspan=5)=>'<tr class="planner-input-details" data-input-details="'+key+'" '+attrs+' '+(inputEditors.has(key)?'':'hidden')+'><td colspan="'+colspan+'">'+content+'</td></tr>';
const salesSettings=r=>'<div class="planner-row-fields"><label><input type="checkbox" data-k="reviewed" '+(r.reviewed?'checked':'')+'>この案で採用する売上月・税込額・源泉額を確認した</label><label>入金予定の指定<select data-k="receipt_precision">'+opts([['day','日付まで指定'],['month','月だけ指定']],r.receipt_precision||'day')+'</select></label><label>金額の入力方式<select data-k="tax_mode">'+opts([['gross','税込'],['net','税抜']],r.tax_mode)+'</select></label><label>消費税率<select data-k="tax_rate">'+opts([[10,'10％'],[8,'8％（適用確認）'],[0,'0％・対象外']],r.tax_rate)+'</select></label><label>源泉徴収（円）'+num(r.withholding,'data-k="withholding"')+'</label><label>入金口座'+account(r.account,'data-k="account"')+'</label></div>';
const receiptEditor=(r,label)=>'<input type="'+(r.receipt_precision==='month'?'month':'date')+'" data-k="receipt_date" value="'+esc(r.receipt_precision==='month'?(r.receipt_date||'').slice(0,7):r.receipt_date)+'" aria-label="'+esc(label)+'">'+(r.receipt_precision==='month'?'<small>月内・日付未定</small>':'');
function renderSales(){
  $('salesMonths').innerHTML=inputTable(['売上月','売上の入力方法','売上（円）','入金予定（別管理）','詳細'],['','input-mode-col','input-money-col','input-date-col','input-action-col'],current.input.monthly_sales.map((r,i)=>{
    const detailsTotal=current.input.sales.filter(s=>s.month===r.month).reduce((n,s)=>n+(s.amount||0),0),key='month-'+i;
    return '<tr data-sales-month="'+i+'"><td>'+r.month+'月</td><td><select data-k="mode">'+opts([['total','月合計を入力'],['details','顧客別から集計']],r.mode)+'</select></td><td>'+num(r.mode==='details'?detailsTotal:r.amount,'data-k="amount" aria-label="'+r.month+'月の売上" '+(r.mode==='details'?'disabled':''))+'</td><td>'+receiptEditor(r,r.month+'月売上の入金予定')+'</td><td>'+rowToggle(key,r.month+'月の税率・源泉・口座を設定')+'</td></tr>'+rowDetails(key,'data-sales-month="'+i+'"',salesSettings(r));
  }));
  const month=Number($('detailMonth').value||1);
  $('saleDetails').innerHTML=inputTable(['顧客名','売上（円）','入金予定日','入力方式','詳細'],['','input-money-col','input-date-col','input-mode-col','input-action-col'],current.input.sales.map((r,i)=>{
    if(r.month!==month)return '';const key='sale-'+i;return '<tr data-sale="'+i+'"><td>'+txt(r.name,'data-k="name" aria-label="顧客名"')+'</td><td>'+num(r.amount,'data-k="amount" aria-label="顧客別の売上"')+'</td><td>'+receiptEditor(r,'顧客別の入金予定')+'</td><td>'+esc(r.tax_mode==='gross'?'税込':'税抜')+'</td><td>'+rowToggle(key,'顧客別の税率・源泉・口座を設定')+'</td></tr>'+rowDetails(key,'data-sale="'+i+'"',salesSettings(r)+'<div class="inline-fields"><button type="button" class="delete-row" data-delete-sale="'+i+'">この売上を外す</button></div>');
  }).filter(Boolean));
}
function renderTax(){$('taxFields').innerHTML=taxSettings(current.input);syncTaxFields();}
function syncTaxFields(){
  const t=current.input.tax;$('consumptionManualField').hidden=t.consumption_method!=='manual';$('consumptionEligibilityField').hidden=!['two','three'].includes(t.consumption_method);
  document.querySelector('[data-tax="depreciation"]').disabled=t.business_expense_override!=null;
}
function renderFunds(){
  const openKeys=q('[data-fund-key]').filter(el=>el.matches('details[open]')||el.querySelector('details[open]')).map(el=>el.dataset.fundKey);
  $('fundRows').innerHTML=fundCards(current.input,current.result,{openKeys});
  proofLinks();
}
function proofUrl(kind){return current.id&&!dirty?'/planner?'+new URLSearchParams({id:current.id,version:current.version,proof:kind})+'#tax':'#taxEvidence';}
function proofLinks(){
  const wrap=(el,kind)=>{if(!el||el.querySelector('a')||!el.textContent.trim())return;const a=document.createElement('a');a.href=proofUrl(kind);a.dataset.taxProof=kind;a.textContent=el.textContent;a.setAttribute('aria-label',a.textContent+' の計算根拠');el.replaceChildren(a);};
  q('#taxSummary [data-tax-total]').forEach(el=>wrap(el.querySelector('strong'),el.dataset.taxTotal));
  q('#taxResult [data-tax-kind]').forEach(el=>wrap(el.querySelector('strong'),el.dataset.taxKind));
  q('#fundRows dd').forEach(el=>wrap(el,'remaining'));
}
async function showTaxEvidence(kind){
  if(!['income','resident','business','consumption','pay','refund','remaining','expenses'].includes(kind))throw new Error('確認する税金を選んでください');
  if(resultStale)throw new Error('入力が変わっています。再計算してから数字の根拠を開いてください');
  const evidence=current.id&&!dirty?await api(`/api/planner/scenario/${current.id}/evidence?version=${current.version}`):await api('/api/planner/evidence',request());
  if(JSON.stringify(evidence.taxes)!==JSON.stringify(current.result?.taxes))throw new Error('計算方式が更新されています。再計算してから根拠を確認してください');
  $('taxEvidenceBody').innerHTML=renderTaxEvidence(evidence,kind);bindExpenseViews($('taxEvidenceBody'),evidence);if(kind==='expenses')$('proof-expenses').open=true;$('taxEvidence').open=true;tab('tax');$('taxEvidence').scrollIntoView?.({block:'start'});
}
function openTaxSettings(kind){
  $('taxSettings').open=true;
  const key=kind==='consumption'?'consumption_method':kind==='business'?'business_rate':kind==='resident'?'resident_levy':'blue';
  const field=document.querySelector(`[data-tax="${key}"]`);field?.closest('fieldset')?.scrollIntoView?.({block:'nearest'});field?.focus({preventScroll:true});
}
function renderBalances(){$('balanceRows').innerHTML=table(['口座・現金','採用する残高','残高の時点','根拠',''],current.input.balances.map((r,i)=>`<tr data-balance="${i}"><td>${txt(r.label,'data-k="label"')}</td><td><input type="number" step="1" data-k="amount" value="${esc(r.amount??'')}"></td><td><input type="date" data-k="date" value="${esc(r.date)}"></td><td>${txt(r.source,'data-k="source"')}</td><td><button type="button" data-delete-balance="${i}" class="delete-row">外す</button></td></tr>`));}
function renderEvents(){
 $('cashRows').innerHTML=inputTable(['内容','日付','金額（出金は－）','種類','詳細'],['','input-date-col','input-money-col','input-mode-col','input-action-col'],current.input.cash_events.map((r,i)=>{
  const key='cash-'+i;
  return '<tr data-cash="'+i+'"><td>'+txt(r.label,'data-k="label" aria-label="入出金の内容"')+'</td><td><input type="date" data-k="date" value="'+esc(r.date)+'" aria-label="入出金の日付"></td><td><input type="number" step="1" data-k="amount" value="'+r.amount+'" aria-label="入出金の金額"></td><td><select data-k="kind">'+opts([['cash','通常の入出金'],['tax_payment','税金の支払い'],['transfer','口座間振替'],['refund','還付入金']],r.kind)+'</select></td><td>'+rowToggle(key,'入出金の口座と対象税金を設定')+'</td></tr>'+rowDetails(key,'data-cash="'+i+'"','<div class="planner-row-fields"><label>支払・入金口座'+account(r.account,'data-k="account"')+'</label><label '+(r.kind==='transfer'?'':'hidden')+'>振替先口座'+account(r.to_account,'data-k="to_account"')+'</label><label '+(r.kind==='tax_payment'?'':'hidden')+'>支払う税金<select data-k="tax_key"><option value="">税金を選ぶ</option>'+opts(current.input.tax_funds.map(f=>[f.key,f.label]),r.tax_key)+'</select></label><label class="budget-check">'+check(r.confirmed,'data-k="confirmed"')+'日付・金額を確認した</label></div><div class="inline-fields"><button type="button" data-delete-cash="'+i+'" class="delete-row">この入出金を外す</button></div>');
 }));
}
async function loadSpendingReview(){
  const generation=++spendingGeneration,container=$('spendingReview');container.classList.remove('is-stale');container.innerHTML='<p>支払実績を読み込んでいます。</p>';
  try{const data=current.id&&!dirty?await api('/api/planner/scenario/'+current.id+'/spending?version='+current.version+(viewingSaved?'&actuals=saved':'&view=live')):await api('/api/planner/spending',request());if(generation!==spendingGeneration)return;renderSpendingReview(container,data);}catch(error){if(generation===spendingGeneration)container.textContent='支払実績を表示できませんでした。'+displayText(error.message);}
}
function renderResults(){
  renderLiveNotice();
  $('taxEvidence').open=false;$('taxEvidenceBody').replaceChildren();
  const r=current.result;if(!r){spendingGeneration++;$('spendingReview').innerHTML='<h2>生活費の見直し</h2><p>予算を設定し、再計算すると実績との比較を表示します。</p>';$('monthlyFree').textContent='未計算';$('yearEnd').textContent='未計算';$('annualSavings').textContent='未計算';$('taxShortage').textContent='未計算';$('planUnknown').textContent='入力を確認して「再計算」を押してください。';for(const id of ['monthlyTable','eventTable','taxSummary','taxResult','taxBasis','fundResult','furusatoResult'])$(id).innerHTML='';$('taxViewStatus').textContent='条件を入力して再計算してください。';renderFunds();return;}
  $('monthlyFree').textContent=money(r.summary.monthly_free_yen);$('beforeTax').textContent=`実績と予定の年平均。来月の利用上限とは別です。税引前 ${money(r.summary.before_tax_monthly_yen)}／月`;
  const range=r.summary.monthly_free_range_yen;$('estimateRange').textContent=range&&range[0]!==range[1]?`消費税方式の感度：${money(range[0])}〜${money(range[1])}／月（前提は下欄）`:'';
  const absolute=r.summary.year_end_cash_yen!=null;$('yearEndLabel').textContent=absolute?'年末の口座残高合計':'年末までの資金増減';$('yearEnd').textContent=money(absolute?r.summary.year_end_cash_yen:r.summary.year_end_change_yen);$('yearEndNote').textContent=absolute?'確認した開始残高と予定から計算':'残高総額は未入力。基準日以後の入出金差額・納税準備控除前';$('annualSavings').textContent=money(r.summary.annual_savings_yen);$('taxShortage').textContent=money(r.summary.tax_shortage_yen);
  $('planUnknown').textContent=r.unknown.length?'追加入力で精度が上がる項目：'+r.unknown.join('、'):'実績と入力した前提に基づく概算です。';$('planWarnings').innerHTML=[...(r.assumptions||[]),...r.warnings].map(w=>`<li>${esc(displayText(w))}</li>`).join('');
  const missingBalance=r.summary.year_end_cash_yen==null;
  const carryChanged=current.receivable_ledger_changed||JSON.stringify(current.receivable_updates||[])!==JSON.stringify(current.actuals.opening_receivables||[]),carryNote=carryChanged?'<p class="closing-note">売掛金・回収予定の最新状態は、この保存版の月別集計に未反映です。<button type="button" class="secondary" data-carry-refresh>最新の回収予定で再計算</button></p>':'';
  $('monthlyTable').innerHTML=carryNote+(r.receivables?'<p class="closing-note">売上と入金は別集計。年末売掛見込み '+esc(money(r.receivables.year_end.total_yen))+'。帳簿の仕訳登録とは別の試算です。</p>':'')+table(['月','売上（発生）','入金','月末売掛見込み','生活・事業支出','積立','家族入金','税金納付','追加入出金',missingBalance?'基準日からの資金増減':'残高合計','税金取り置き',missingBalance?'取り置き控除後の増減':'自由資金'],r.monthly.map(m=>`<tr><td>${esc(m.label)}${current.input.forecast_basis?`<small>${m.label<current.input.as_of.slice(0,7)?'実績':m.label===current.input.as_of.slice(0,7)?'実績＋予測':'予測'}</small>`:''}</td>${[m.sales,m.receipts,m.receivables_end_yen??null,m.cost,m.savings,m.family,m.tax_payments,m.other,missingBalance?m.cash_change:m.cash_end,m.reserved_end,missingBalance&&m.cash_change!=null?m.cash_change-m.reserved_end:m.free_end].map(n=>n==null&&m.label<current.input.balance_date.slice(0,7)?'<td class="number">—</td>':cellmoney(n)).join('')}</tr><tr class="row-options"><td colspan="12"><small>${m.accounts.map(a=>`${esc(a.label)} ${esc(money(a.complete?a.balance:null))}`).join(' ／ ')} ${m.unallocated_yen?'／ 未配分の累計 '+esc(money(m.unallocated_yen)):''}</small></td></tr>`));
  const basis=r.forecast_basis;$('forecastBasis').innerHTML=basis?`<section class="forecast-evidence"><h2>${esc(current.input.year)}年の着地をどう予測したか</h2>${table(['項目','取込実績・根拠','残り期間・補完'],[
    `<tr><td>年間売上 ${esc(money(r.tax_basis.revenue_yen))}</td><td>計上済み ${esc(money(basis.recorded_revenue))}</td><td>基準月以降の売上（実績・見込み）<br>${(basis.forecast_revenue_months||[]).map(m=>esc(m.month+'月 '+money(m.amount))).join(' ／ ')}</td></tr>`,
    `<tr><td>事業経費 ${esc(money(basis.annual_business_expense))}</td><td>家事按分後 ${esc(money(basis.recorded_business_expense))}<br>償却台帳の事業分 ${esc(money(basis.depreciation))}</td><td>直近3完了月の中央値から ${esc(money(basis.remaining_business_expense))}</td></tr>`,
    `<tr><td>保険料・掛金の候補</td><td>支払済み ${esc(money(basis.recorded_deductions))}</td><td>継続支払の見込み ${esc(money(basis.remaining_deductions))}</td></tr>`])}<details><summary>売上に加えた入金・加えなかった回収</summary>${table(['日付','入金額','売上への加算','理由'],basis.receipt_review.map(p=>`<tr><td>${esc(p.date)}</td>${cellmoney(p.amount)}${cellmoney(p.add_to_forecast)}<td>${esc(p.basis)}</td></tr>`))}</details><p>${basis.assumptions.map(w=>esc(displayText(w))).join('。')}</p></section>`:'';
  loadSpendingReview();
  if(r.rule_version!==state.rule_version)$('planUnknown').textContent+=' この版は修正前の計算結果です。最新の版か、新しく作成した着地予測を確認してください。';
  $('eventTable').innerHTML=table(['日付','内容','金額','口座','扱い'],r.events.map(e=>`<tr><td>${esc(e.receipt_precision==='month'?e.date.slice(0,7)+'（月内・日未定）':e.date)}</td><td>${esc(e.label)}</td>${cellmoney(e.amount)}<td>${esc(e.account||'未配分')}</td><td>${esc(({receipts:'売上入金',cost:'支出',savings:'積立',family:'家族入金',reserve:'取り置き（口座残高は減らさない）',tax_payments:'税金の支払い',other:'追加入出金',transfer:'振替'})[e.kind]||e.kind)}</td></tr>`));
  const view=taxOverview(current.input,r);$('taxSummary').innerHTML=view.summary;$('taxResult').innerHTML=view.rows;$('taxViewStatus').textContent=view.status;$('taxViewStatus').classList.remove('is-stale');$('fundResult').textContent=view.fundNote;renderFunds();
  const labels={revenue_yen:'税込売上',expenses_yen:'経費（現金支出と別）',profit_yen:'青色控除前の利益',blue_yen:'青色申告特別控除',income_yen:'合計所得',basic_yen:'所得税の基礎控除',social_yen:'社会保険料控除',small_yen:'共済等掛金控除',taxable_yen:'所得税課税所得',rate:'限界税率',base_tax_yen:'税額控除後所得税',reconstruction_yen:'復興特別所得税',defense_yen:'防衛特別所得税',withholding_yen:'源泉徴収',resident_taxable_yen:'住民税課税所得',output_tax_yen:'売上に含まれる消費税（概算）'};
  $('taxBasis').innerHTML=table(['計算項目','仮定に基づく計算値'],Object.entries(r.tax_basis).map(([k,n])=>`<tr><td>${esc(labels[k]||k)}</td><td class="number">${k==='rate'?n*100+'％':esc(money(n))}</td></tr>`));$('taxSources').innerHTML=r.sources.map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noreferrer">${esc(s.name)}</a>`).join('');
  $('furusatoResult').textContent=r.furusato_limit_yen==null?'ふるさと納税：控除の競合等があるため、この条件では別途確認が必要です。':r.furusato_limit_yen===0?'ふるさと納税：この予測では住民税所得割が0円のため、自己負担2,000円に収まる寄付余力は見込めません。':'ふるさと納税の上限目安 '+money(r.furusato_limit_yen)+'（税率境界・控除等により変動）';
}
function renderHistory(){$('planHistory').innerHTML=current.history?.length?table(['版','保存日時（日本時間）','変更内容・メモ',''],current.history.map(h=>`<tr><td>第${h.version}版</td><td>${esc(formatJst(h.created_at))}</td><td>${esc(displayText(h.reason))}</td><td><button type="button" data-history="${h.version}" class="secondary">この版を見る</button></td></tr>`)):'<p>保存すると、前提・実績の写し・計算結果を版ごとに残します。</p>';}
function changeSummary(input){
  if(!current.id||!baselineInput)return '新しい試算案を作成';
  const notes=[],oldItems=new Map(baselineInput.items.map(item=>[item.key,item])),newItems=new Map(input.items.map(item=>[item.key,item]));
  for(const item of input.items){const previous=oldItems.get(item.key);if(!previous)notes.push('予算「'+item.label+'」を追加');else if(JSON.stringify(previous)!==JSON.stringify(item))notes.push('予算「'+item.label+'」'+(previous.monthly_yen!==item.monthly_yen?'の月額 '+money(previous.monthly_yen)+'→'+money(item.monthly_yen):'の設定変更'));}
  for(const item of baselineInput.items)if(!newItems.has(item.key))notes.push('予算「'+item.label+'」を削除');
  for(const [keys,label] of [[['monthly_sales','sales'],'売上・入金'],[['tax','tax_funds'],'税金・取り置き'],[['balances','balance_date','reserved_start','savings_start','balances_confirmed'],'開始残高'],[['cash_events'],'追加の入出金'],[['name','year','as_of','note'],'案の条件']])if(keys.some(key=>JSON.stringify(baselineInput[key])!==JSON.stringify(input[key])))notes.push(label+'の変更');
  return notes.length?notes.slice(0,5).join(' ／ ')+(notes.length>5?' ／ ほか'+(notes.length-5)+'件':'').slice(0,1000):'同じ条件で再計算して保存';
}
function request(refresh=false){validateInputs();return {id:current.id,base_version:current.version,expected_version:current.current_version||current.version,request_key:requestKey,input:read(),refresh_actuals:refresh||!!current.live,view_mode:current.live?'latest':'saved',reason:$('saveReason').value.trim()||changeSummary(current.input)};}
async function evaluate(refresh=false){const result=await api('/api/planner/preview',request(refresh));current={...current,...result};dirty=true;renderResults();resultStale=false;if(refresh){renderActuals();message('実績候補を読み直しました。予算と保存済みの案は書き換えていません。');}else message('入力した条件で計算しました。保存するとこの結果を残せます。');markDirty(false);}

function validateInputs(){
  const invalid=$('plannerForm').querySelector(':invalid');if(!invalid)return;
  const panel=invalid.closest('[data-panel]');if(panel)tab(panel.dataset.panel);
  for(let parent=invalid.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
  invalid.scrollIntoView?.({block:'nearest'});invalid.focus();invalid.reportValidity();throw new Error('入力欄のエラーを修正してください。まだ保存・再計算していません。');
}
$('plannerForm').addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();$('savePlan').click();return;}
  if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();run(()=>evaluate());return;}
  if(event.key!=='Enter'||!event.target.matches('input:not([type=checkbox]):not([type=file])'))return;
  event.preventDefault();if(!event.target.checkValidity()){event.target.reportValidity();return;}
  const scope=event.target.closest('[data-panel]')||$('plannerForm'),fields=q('input:not([type=hidden]):not([type=file]),select,textarea',scope).filter(el=>!el.disabled&&!el.closest('[hidden]')&&!el.closest('details:not([open])'));
  const next=fields[fields.indexOf(event.target)+1];event.target.blur();next?.focus();next?.select?.();
});
$('plannerForm').addEventListener('invalid',event=>{
 const el=event.target,panel=el.closest('[data-panel]');if(panel)tab(panel.dataset.panel);
 for(let parent=el.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
 el.scrollIntoView?.({block:'nearest'});
},true);
function focusNew(selector){const el=document.querySelector(selector);el?.focus({preventScroll:true});el?.select?.();el?.scrollIntoView?.({block:'nearest'});}
$('plannerForm').addEventListener('submit',e=>{e.preventDefault();run(()=>evaluate());});
function updateInput(e){
  const el=e.target,k=el.dataset.k;let r;
  for(const [attr,list] of [['budget','items'],['salesMonth','monthly_sales'],['sale','sales'],['fund','tax_funds'],['balance','balances'],['cash','cash_events']]){const row=el.closest(`[data-${attr.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())}]`);if(row){r=current.input[list][Number(row.dataset[attr])];break;}}
  if(r&&k){r[k]=el.type==='month'&&k==='receipt_date'?el.value+'-01':el.type==='checkbox'?el.checked:el.type==='number'?nval(el):k==='months'?el.value.split(',').map(v=>Number(v.trim())).filter(Boolean):['month','tax_rate','tax_year'].includes(k)?Number(el.value):el.value||(['start_date','end_date'].includes(k)?null:'');}
  if(r&&el.closest('[data-sales-month],[data-sale]')&&['amount','mode','tax_mode','tax_rate','withholding'].includes(k)){r.reviewed=true;const box=el.closest('[data-sales-month],[data-sale]').querySelector('[data-k=reviewed]');if(box)box.checked=true;}
  if(r&&el.dataset.actualMonth){const amounts=current.input.use_actual_cash?(r.cash_months??={}):r.actual_months;if(nval(el)===null)delete amounts[el.dataset.actualMonth];else amounts[el.dataset.actualMonth]=nval(el);}
  if(el.dataset.tax){const key=el.dataset.tax;current.input.tax[key]=el.type==='checkbox'?el.checked:key==='consumption_method'?el.value:nval(el);if(['consumption_method','business_expense_override'].includes(key))syncTaxFields();}
}
$('plannerForm').addEventListener('input',e=>{const target=e.target;if(target.closest('[data-expense-filter-controls],[data-spending-controls],[data-budget-controls]')||['detailMonth','saveReason'].includes(target.id))return;updateInput(e);markDirty();});
$('plannerForm').addEventListener('change',e=>{if(!e.target.closest('[data-expense-filter-controls],[data-spending-controls],[data-budget-controls]')){updateInput(e);if(e.target.closest('[data-sales-month],[data-sale]')&&['mode','receipt_precision'].includes(e.target.dataset.k))renderSales();if(e.target.closest('[data-cash]')&&e.target.dataset.k==='kind')renderEvents();}});
$('detailMonth').addEventListener('change',renderSales);
async function saveCurrent(){current=await api('/api/planner/save',request());await reloadState();fill();message('第'+current.version+'版を保存しました。帳簿・明細は変更していません。');}
async function mayLeave(){
  if(!dirty)return true;
  const dialog=document.createElement('dialog');dialog.className='unsaved-dialog';dialog.setAttribute('aria-labelledby','unsavedTitle');dialog.innerHTML='<h2 id="unsavedTitle">未保存の変更があります</h2><p>別の案へ移動する前に、いまの入力をどうするか選んでください。</p><div class="budget-editor-actions"><button type="button" data-leave="cancel" class="secondary">編集を続ける</button><button type="button" data-leave="save">保存して移動</button><button type="button" data-leave="discard" class="delete-row">変更を破棄して移動</button></div>';
  $('plannerPage').append(dialog);
  const choice=await new Promise(resolve=>{dialog.addEventListener('close',()=>resolve(dialog.returnValue||'cancel'),{once:true});dialog.addEventListener('click',event=>{const button=event.target.closest('[data-leave]');if(button){dialog.returnValue=button.dataset.leave;dialog.close();}});dialog.showModal();dialog.querySelector('[data-leave=cancel]').focus();});dialog.remove();
  if(choice==='save'){await saveCurrent();return true;}return choice==='discard';
}
$('savePlan').onclick=()=>run(saveCurrent);
$('refreshActuals').onclick=()=>run(()=>evaluate(true));
$('newPlan').onclick=()=>run(async()=>{if(await mayLeave())await makeNew();});
$('yearEndPlan').onclick=()=>run(async()=>{
  if(!await mayLeave())return;
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}),year=Number(today.slice(0,4)),asOf=$('asOf').value.startsWith(year+'-')?$('asOf').value:today;
  current=await api('/api/planner/forecast',{year,as_of:asOf});requestKey=uid();fill();markDirty(false);tab('outlook');message('実績と残り期間の予測で今年の着地を作成しました。月ごとの売上・費用の仮定は変更できます。保存するとこの案を残せます。');
});
$('nextBudget').onclick=()=>run(async()=>{
  if(!await mayLeave())return;
  const next=Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4))+1,saved=state.scenarios.find(s=>s.year===next);
  if(saved){viewingSaved=false;current=await api('/api/planner/live/'+saved.id);fill();tab('outlook');message('来年の予算案を開きました。');}
  else{$('planYear').value=next;await makeNew();tab('outlook');}
});
$('copyPlan').onclick=()=>run(async()=>{if(!await mayLeave())return;current=await api('/api/planner/duplicate',{id:current.id,version:current.version});requestKey=uid();await reloadState();fill();message('保存した版を複製しました。変更して元の案と比較できます。');});
$('scenarioSelect').onchange=()=>{const next=$('scenarioSelect').value;$('scenarioSelect').value=current.id||'';run(async()=>{if(!await mayLeave())return;if(!next)return makeNew();viewingSaved=false;current=await api('/api/planner/live/'+next);requestKey=uid();fill();message('保存した計算結果を開きました。');});};
$('planYear').onchange=()=>run(async()=>{const year=Number($('planYear').value);read();const old=current.input.year;current.input.year=year;delete current.input.forecast_basis;current.input.use_actual_cash=false;current.input.actual_receipts=[];current.input.actual_cash_events=[];current.input.tax.business_expense_override=null;current.input.tax.social_override=null;current.input.tax.small_override=null;current.input.tax.conditions_confirmed=false;current.input.tax.consumption_eligible=false;for(const r of [...current.input.sales,...current.input.monthly_sales])r.receipt_date=r.receipt_date?.replace(String(old),String(year))||null;current.input.balance_date=current.input.balance_date.replace(String(old),String(year));current.input.balances_confirmed=false;for(const r of current.input.items){r.actual_months={};r.cash_months={};r.actual_source_ids=[];}current.actuals=(await api('/api/planner/new',{year,as_of:current.input.as_of})).actuals;current.result=null;fill();markDirty();message('対象年を変更しました。残高・税金の対象年・支払日・適用条件を確認してください。');});
$('addBudget').onclick=()=>{if(!budgetEditor.valid())return;current.input.items.push({key:uid(),label:'新しい支出',monthly_yen:null,original_monthly_yen:null,kind:'expense',expense_pct:0,deduction_kind:'none',account:'',payment:'',months:Array.from({length:12},(_,i)=>i+1),day:null,lag:0,note:'',reason:'手入力',confirmed:false,source_sheet:'',source_cell:'',actual_months:{},match_text:'',match_account:''});renderBudget();budgetEditor.open(current.input.items.length-1);markDirty();};
$('addSale').onclick=()=>{const month=Number($('detailMonth').value);current.input.sales.push({key:uid(),name:'',month,amount:null,tax_mode:'gross',tax_rate:10,withholding:0,account:'',receipt_date:null});renderSales();focusNew('[data-sale="'+(current.input.sales.length-1)+'"] [data-k=name]');markDirty();};
$('repeatSale').onclick=()=>{const month=Number($('detailMonth').value),rows=current.input.sales.filter(r=>r.month===month);current.input.sales=rows.flatMap(r=>Array.from({length:12},(_,i)=>({...r,key:uid(),month:i+1,receipt_date:r.receipt_date?r.receipt_date.slice(0,4)+'-'+String(i+1).padStart(2,'0')+r.receipt_date.slice(7):null})));renderSales();markDirty();message('この月の顧客別内訳で他の月を置き換えました。入金予定日を確認してください。');};
$('addBalance').onclick=()=>{current.input.balances.push({key:uid(),label:'',amount:null,date:$('balanceDate').value,source:'手入力'});renderBalances();focusNew('[data-balance="'+(current.input.balances.length-1)+'"] [data-k=label]');markDirty();};
$('addFund').onclick=()=>{current.input.tax_funds.push({key:uid(),label:'税金',kind:'manual',tax_year:current.input.year,amount:null,paid:0,reserved:0,monthly_reserve:0,due_date:`${current.input.year+1}-03-15`,account:''});renderFunds();renderEvents();const editor=$('fundRows').querySelector(`[data-fund="${current.input.tax_funds.length-1}"] .fund-editor`);if(editor){editor.open=true;editor.scrollIntoView?.({block:'nearest'});}markDirty();};
$('addEvent').onclick=()=>{current.input.cash_events.push({key:uid(),label:'',date:$('balanceDate').value,amount:0,kind:'cash',account:'',to_account:'',tax_key:'',confirmed:false});renderEvents();focusNew('[data-cash="'+(current.input.cash_events.length-1)+'"] [data-k=label]');markDirty();};
document.addEventListener('click',e=>{
  const toggle=e.target.closest('[data-input-toggle]');if(toggle){const key=toggle.dataset.inputToggle,detail=document.querySelector('[data-input-details="'+key+'"]');if(detail){const open=toggleDisclosureRow(detail);toggle.setAttribute('aria-expanded',String(open));if(open)inputEditors.add(key);else inputEditors.delete(key);}return;}
  const budgetItem=e.target.closest('[data-spending-budget-item]');if(budgetItem){const index=current.input.items.findIndex(i=>i.key===budgetItem.dataset.spendingBudgetItem);tab('budget');budgetEditor.open(index,'monthly_yen');return;}if(e.target.closest('[data-spending-budget]')){tab('budget');return;}
  const proof=e.target.closest('[data-tax-proof]');if(proof){if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;e.preventDefault();return run(()=>showTaxEvidence(proof.dataset.taxProof));}
  const part=e.target.closest('[data-proof-part]');if(part){e.preventDefault();const details=$('proof-'+part.dataset.proofPart);if(details){details.open=true;details.scrollIntoView?.({block:'start'});}return;}
  const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-show-saved'))return run(async()=>{if(!await mayLeave())return;viewingSaved=true;current=await api('/api/planner/scenario/'+current.id+'?version='+current.version);fill();});
  if(b.dataset.editTax)return openTaxSettings(b.dataset.editTax);
  if(b.dataset.tab)return tab(b.dataset.tab);
  for(const [attr,list,render] of [['deleteBudget','items',renderBudget],['deleteSale','sales',renderSales],['deleteFund','tax_funds',renderFunds],['deleteBalance','balances',renderBalances],['deleteCash','cash_events',renderEvents]])if(b.dataset[attr]!=null){current.input[list].splice(Number(b.dataset[attr]),1);render();markDirty();return;}
  if(b.dataset.match!=null||b.dataset.adopt!=null){if(!budgetEditor.valid())return;const i=Number(b.dataset.match??b.dataset.adopt),r=current.input.items[i],recent=matches(r,current.actuals.recent),yearly=matches(r,current.actuals.sources);
    if(b.dataset.adopt!=null&&current.input.use_actual_cash)return message('この着地予測は実支払を集計済みです。今後の予算は月平均額か、支払月ごとの予定額で調整してください。',true);
    const detail=document.querySelector(`[data-match-detail="${i}"]`);detail.innerHTML=table(['日付','摘要','口座','金額'],recent.map(s=>`<tr><td>${esc(s.occurred_on)}</td><td>${esc(s.description)}</td><td>${esc(s.source_account)}</td>${cellmoney(s.amount_yen)}</tr>`));
    document.querySelector(`[data-match-summary="${i}"]`).textContent=`直近約3か月 ${recent.length}件・${money(recent.reduce((n,s)=>n-s.amount_yen,0))} / 対象年 ${yearly.length}件。`;
    if(b.dataset.adopt!=null){if(!['expense','saving'].includes(r.kind))return message('実績の採用は支出・積立の項目で行ってください。',true);if(!yearly.length)return message('対象年の候補がありません。文字・口座と取込期間を確認してください。',true);const used=new Set(current.input.items.filter((_,j)=>j!==i).flatMap(r=>r.actual_source_ids||[]));if(yearly.some(s=>used.has(s.id)))return message('別の予算項目で採用済みの明細があります。対応を見直してください。',true);
      r.actual_months={};for(const s of yearly){const m=Number(s.occurred_on.slice(5,7));r.actual_months[m]=(r.actual_months[m]||0)-s.amount_yen;}r.actual_source_ids=yearly.map(s=>s.id);r.reason='対象年の元明細を採用（対象月の予算と置換）';renderBudget();markDirty();message('該当する月を実績合計に置き換えました。当月の残り予定・カード引落との重複を確認してください。');}return;
  }
  if(b.dataset.clearActual!=null){if(current.input.use_actual_cash)return message('着地予測の過去月は実支払を集計しています。最新実績で作り直す場合は「今年の着地予測を作成」を使ってください。',true);const r=current.input.items[Number(b.dataset.clearActual)];r.actual_months={};r.actual_source_ids=[];renderBudget();markDirty();return;}
  if(b.hasAttribute('data-carry-refresh'))return run(()=>evaluate(true));
  if(b.dataset.adoptSales!=null){const index=Number(b.dataset.adoptSales),r=current.input.monthly_sales[index],month=`${current.input.year}-${String(index+1).padStart(2,'0')}`,actual=current.actuals.journals.find(j=>j.month===month&&j.kind==='revenue');if(actual){r.mode='total';r.amount=actual.amount;renderSales();markDirty();message('帳簿の税込売上を月合計へ採用しました。入金日・源泉徴収は別に確認してください。');}return;}
  if(b.dataset.balanceCandidate!=null){const r=current.actuals.balance_candidates[Number(b.dataset.balanceCandidate)];current.input.balances.push({...r,key:uid()});renderBalances();markDirty();return;}
  if(b.dataset.history)return run(async()=>{if(!await mayLeave())return;viewingSaved=true;current=await api(`/api/planner/scenario/${current.id}?version=${b.dataset.history}`);fill();message('過去の版を表示しています。保存時点の結果です。');});
});
$('comparePlans').onclick=()=>run(async()=>{const ids=q('[data-compare]:checked').map(e=>e.value);if(ids.length<2||ids.length>6)throw new Error('比較する案を2〜6個選んでください');const plans=await Promise.all(ids.map(id=>api('/api/planner/scenario/'+id)));const lines=[['対象年',p=>p.input.year],['実績基準日',p=>p.input.as_of],['毎月の自由資金',p=>money(p.result.summary.monthly_free_yen)],['税金を引く前の月余力',p=>money(p.result.summary.before_tax_monthly_yen)],['年間税額',p=>money(p.result.summary.annual_tax_yen)],['年末口座残高',p=>money(p.result.summary.year_end_cash_yen)],['年間積立額',p=>money(p.result.summary.annual_savings_yen)],['税金準備の不足',p=>money(p.result.summary.tax_shortage_yen)],['未確定項目',p=>p.result.unknown.join('、')||'なし']];$('comparison').innerHTML=table(['項目',...plans.map(p=>displayText(p.input.name))],lines.map(([label,get])=>`<tr><td>${esc(label)}</td>${plans.map(p=>`<td>${esc(get(p))}</td>`).join('')}</tr>`));message('保存した結果を比較しました。対象年・基準日が異なる案は条件の違いも確認してください。');});
$('exportPlan').onclick=()=>{const content={input:read(),actuals:current.actuals,result:resultStale?null:current.result,calculation_note:resultStale?'編集後は再計算・保存してください':'計算時点の結果'};const url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='moneyxmate-plan.json';a.click();URL.revokeObjectURL(url);};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
await run(async()=>{$('detailMonth').innerHTML=Array.from({length:12},(_,i)=>`<option value="${i+1}">${i+1}月</option>`).join('');await reloadState();
  const params=new URLSearchParams(location.search),todayYear=Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4)),preferred=params.get('id')?state.scenarios.find(s=>s.id===Number(params.get('id'))):state.scenarios.find(s=>s.year===Number(params.get('year')||todayYear));
  viewingSaved=params.has('version');if(state.scenarios.length)current=await api((viewingSaved?'/api/planner/scenario/':'/api/planner/live/')+(preferred||state.scenarios[0]).id+(viewingSaved?'?version='+encodeURIComponent(params.get('version')):''));else{current=await api('/api/planner/new',{year:todayYear});defaultFunds(current.input);}fill();if(params.get('proof'))await showTaxEvidence(params.get('proof'));});

function renderLiveNotice(){let el=$('plannerLiveNotice');if(!el){el=document.createElement('div');el.id='plannerLiveNotice';el.className='closing-note';$('plannerMessage').after(el);}const l=current?.live;if(!l){el.textContent=viewingSaved?'保存版の結果です。最新データでの試算とは分けて表示しています。':'';el.hidden=!viewingSaved;return;}el.hidden=false;el.innerHTML='最新実績で再計算 '+esc(formatJst(l.calculated_at))+'（日本時間） ／ 保存した第'+l.base_version+'版の条件を使用 <button type="button" class="secondary" data-show-saved>保存版を見る</button>'+(l.unreflected_registered.length?'<p class="error">MFで仕訳済みの支払 '+l.unreflected_registered.length+'件・'+esc(money(l.unreflected_yen))+'は、このPCに仕訳がまだ届いていません。税金計算用の仕訳が未反映です。経費にできるかは元仕訳で判定します。日々の取り込みのMF仕訳結果を確認してください。</p>':'')+(l.manual_overrides.length?'<p>年間経費・控除の手入力合計を優先しています。自動算出額とは分けて確認してください。</p>':'');}
watchData({reload:async()=>{await reloadState();if(!current){const params=new URLSearchParams(location.search),year=Number(params.get('year')||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4)),selected=state.scenarios.find(s=>s.id===Number(params.get('id')))||state.scenarios.find(s=>s.year===year)||state.scenarios[0];viewingSaved=params.has('version');current=selected?await api((viewingSaved?'/api/planner/scenario/':'/api/planner/live/')+selected.id+(viewingSaved?'?version='+encodeURIComponent(params.get('version')):'')):await api('/api/planner/new',{year});if(!selected)defaultFunds(current.input);}else{if(!current.id)return false;current=await api('/api/planner/live/'+current.id);}requestKey=uid();fill();},canReload:()=>!busy&&!dirty&&!$('saveReason').value&&!$('taxEvidence').open,ledger:true,mode:()=>({fixed:!!current&&(viewingSaved||!current.id),label:!current?'試算を取得できていません':!current.id?'未保存の試算':viewingSaved?'保存版 第'+current.version+'版 ／ 基準日 '+current.input.as_of:'最新試算 ／ 基準日 '+(current?.input.as_of||'')})});
