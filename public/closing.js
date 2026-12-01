import {watchData} from './data-refresh.js';
const byId = id => document.getElementById(id);
const yearInput = byId('closingYear');
const message = byId('closingMessage');
const allocationForm = byId('allocationForm');
const assetForm = byId('assetForm');
let state;
let importFile;
let previewContext;
let loadingSequence = 0;
const currency = value => value == null ? '未入力' : new Intl.NumberFormat('ja-JP', { style:'currency', currency:'JPY' }).format(value);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[char]));
const numericValue = value => `<span class="numeric-value">${escapeHtml(value)}</span>`;
const moneyValue = value => numericValue(currency(value));
const labels = {
  account:'勘定科目', sub_scope:'補助科目', business_percent:'事業利用比率（%）', rounding:'端数処理', basis:'根拠・備考',
  asset_key:'管理番号', name:'資産名', acquired_on:'取得日', service_on:'供用開始日', cost_yen:'取得価額',
  opening_yen:'今期償却前残高', method:'償却方法', life:'耐用年数', rate:'償却率', months:'償却月数',
  residual_yen:'残す帳簿価額', depreciation_yen:'今期償却額'
};
yearInput.value = new URLSearchParams(location.search).get('year') || Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4));

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '処理に失敗しました');
  return data;
}
function showError(error) {
  message.textContent = error.message;
  message.className = 'error';
}
function showMessage(text) {
  message.textContent = text;
  message.className = '';
}
function table(headers, rows) {
  if (!rows.length) return '<p class="empty">この年度の登録はありません。</p>';
  return `<div class="table-scroll"><table class="journal-table"><thead><tr>${headers.map(value=>`<th>${escapeHtml(value)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(cells=>`<tr>${cells.map(value=>`<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function scopeLabel(rule) {
  if (rule.sub_scope === 'all') return '全て';
  if (rule.sub_scope === 'none') return '補助科目なし';
  return state.subAccounts.find(sub=>sub.account_id === rule.account_id && sub.key === rule.sub_scope)?.name || rule.sub_scope;
}
function setSubOptions() {
  const accountId = Number(allocationForm.elements.account_id.value);
  const subs = state.subAccounts.filter(sub=>sub.account_id === accountId);
  allocationForm.elements.sub_scope.innerHTML = '<option value="all">全て</option><option value="none">補助科目なし</option>' +
    subs.map(sub=>`<option value="${escapeHtml(sub.key)}">${escapeHtml(sub.name)}</option>`).join('');
}
function fillForm(form, record) {
  form.closest('details').open = true;
  form.reset();
  const values = { ...record, business_percent:record.business_bps/100, rate:record.rate_ppm == null ? '' : record.rate_ppm/1_000_000 };
  if (form === allocationForm) {
    form.elements.account_id.value = record.account_id;
    setSubOptions();
  }
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements.namedItem(name);
    if (!field) continue;
    if (field.tagName === 'SELECT' && ![...field.options].some(option=>option.value === String(value))) {
      field.add(new Option(String(value),String(value)));
    }
    field.value = value ?? '';
  }
  form.scrollIntoView({ behavior:'smooth', block:'center' });
}
function drawEntries(id, entries) {
  if(!entries.length) { byId(id).innerHTML='<p class="empty">この年度の決算仕訳は取り込まれていません。</p>'; return; }
  byId(id).innerHTML=entries.map(entry=>{
    const expenses=entry.lines.filter(line=>line.kind==='expense');
    const subject=expenses.map(line=>`${line.account}${line.sub_account_name?' / '+line.sub_account_name:''}`).join('、');
    const depreciation=expenses.some(line=>line.account==='減価償却費');
    const summary=depreciation?entry.description:subject+'の家事按分';
    const meaningful=entry.description && entry.description!=='（摘要なし）' && entry.description!==summary;
    const privateYen=entry.lines.filter(line=>line.account==='事業主貸').reduce((sum,line)=>sum+line.debit_yen-line.credit_yen,0);
    const businessYen=depreciation?expenses.reduce((sum,line)=>sum+line.debit_yen-line.credit_yen,0):null;
    const breakdown=table(['勘定科目・補助科目','借方','貸方','税区分','摘要'],entry.lines.map(line=>[
      escapeHtml(line.account)+(line.sub_account_name?`<small>${escapeHtml(line.sub_account_name)}</small>`:''),
      moneyValue(line.debit_yen),moneyValue(line.credit_yen),escapeHtml(line.tax_long_name||line.tax_name||line.tax_code||'—'),escapeHtml(line.memo||'')
    ]));
    return `<article class="adjustment-card"><div class="section-heading"><strong>${escapeHtml(summary)}</strong>
      <span>${depreciation?'経費算入額 '+moneyValue(businessYen)+' ／ ':''}家事分 ${moneyValue(privateYen)}</span></div>
      <p>${escapeHtml(entry.occurred_on)}　${escapeHtml(entry.entry_no)}${meaningful?'　'+escapeHtml(entry.description):''}</p>
      <details><summary>仕訳の内訳を表示</summary>${breakdown}<p>MFに保存されていた仕訳です。設定した事業割合は、仕訳だけでは確定できません。</p></details></article>`;
  }).join('');
}
function draw() {
  const nameOf = id => state.accounts.find(account=>account.id === id)?.name ?? '';
  const selectedAllocation = allocationForm.elements.account_id.value;
  const selectedAsset = assetForm.elements.account_id.value;
  function accountOptions(kind) {
    return state.accounts.filter(account=>account.kind === kind && (kind !== 'expense' || account.name !== '減価償却費'))
      .map(account=>`<option value="${account.id}">${escapeHtml(account.name)}</option>`).join('');
  }
  allocationForm.elements.account_id.innerHTML = accountOptions('expense');
  assetForm.elements.account_id.innerHTML = accountOptions('asset');
  if (selectedAllocation) allocationForm.elements.account_id.value = selectedAllocation;
  if (selectedAsset) assetForm.elements.account_id.value = selectedAsset;
  setSubOptions();
  const stats=state.migration.journals;
  byId('migrationStatus').innerHTML=`<div class="summary"><div><b>${stats.count}件</b><span>${state.year}年のMF仕訳（確定 ${stats.posted}・下書き ${stats.draft}）</span></div>
    <div><b>${state.allocations.length}件</b><span>家事按分の設定</span></div><div><b>${state.assets.length}件</b><span>固定資産台帳</span></div></div>
    <p class="empty">以下の金額は現在取り込まれている確定仕訳を集計しています。年末決算仕訳の作成前は試算額です。 <a href="/books?year=${state.year}">帳簿の検索・出力へ</a></p>`;
  byId('allocationList').innerHTML = table(['勘定科目','補助科目','事業割合','対象経費','事業分','家事分','根拠','操作'],
    state.allocations.map(rule=>[
      escapeHtml(nameOf(rule.account_id)), escapeHtml(scopeLabel(rule)), numericValue(`${rule.business_bps/100}%`),
      moneyValue(rule.preview.total_yen), moneyValue(rule.preview.business_yen), moneyValue(rule.preview.private_yen),
      rule.basis?`<details class="source-note"><summary>根拠・移行元</summary><p>${escapeHtml(rule.basis)}</p></details>`:'未入力', `<button type="button" data-allocation="${rule.id}">編集</button>`
    ]));
  byId('assetList').innerHTML = (state.pendingReconciliations.some(item=>item.key==='vehicle-cost-components')?
    `<p class="closing-note">以下はMFから移行した台帳の値です。取得費の内訳・償却期間に未解決の確認事項があります。<a href="/reconciliation?year=${state.year}">確認内容と修正履歴を見る</a></p>`:'')+
    table(['管理番号・資産名','償却前残高','今期償却額','事業分','償却後残高','計算方法','操作'],
    state.assets.map(asset=>[
      `${escapeHtml(asset.asset_key)}<small>${escapeHtml(asset.name)}</small>`,
      moneyValue(asset.opening_yen), moneyValue(asset.result.depreciation_yen), moneyValue(asset.result.business_yen),
      moneyValue(asset.result.closing_yen), escapeHtml(asset.result.calculation)+
        `<small>取得 ${escapeHtml(asset.acquired_on)} ／ 供用 ${escapeHtml(asset.service_on||'未確認')}<br>${escapeHtml(asset.method)}・${asset.life}年・事業 ${numericValue(`${asset.business_bps/100}%`)}</small>`,
      `<button type="button" data-asset="${asset.id}">編集</button>
       <button type="button" class="secondary" data-next-year="${asset.id}" ${asset.result.closing_yen == null ? 'disabled' : ''}>翌年へ</button>`
    ]));
  drawEntries('allocationEntries', state.existingAllocationEntries);
  drawEntries('assetEntries', state.existingDepreciationEntries);
  const previous=byId('previousReference');
  previous.hidden=Boolean(state.allocations.length && state.assets.length) || state.migration.previous_year==null;
  byId('previousYearLabel').textContent=state.migration.previous_year;
  byId('previousAllocationReference').innerHTML=table(['前年の対象科目','補助科目','前年の家事振替額',`${state.year}年の経費累計`],
    state.migration.allocation_references.map(item=>[escapeHtml(item.account),escapeHtml(item.sub_account_name||'設定範囲は未確認'),moneyValue(item.private_yen),moneyValue(item.current_expenses.total_yen)]));
  drawEntries('previousAssetReference',state.migration.previousDepreciationEntries);
  for (const [id,kind] of [['exportAllocation','allocation'],['exportAsset','asset']]) {
    byId(id).href = '/api/closing/export?' + new URLSearchParams({kind,year:state.year});
  }
}
function invalidatePreview() {
  previewContext = null;
  byId('commitImport').hidden = true;
}
async function load() {
  const sequence = ++loadingSequence;
  invalidatePreview();
  const loaded = await api('/api/closing?' + new URLSearchParams({year:yearInput.value}));
  if (sequence !== loadingSequence) return;
  state = loaded;
  history.replaceState(null,'','/closing?year='+state.year);
  draw();
}
byId('reloadClosing').onclick = () => load().catch(showError);
yearInput.onchange = () => {
  allocationForm.reset();
  assetForm.reset();
  load().catch(showError);
};
allocationForm.elements.account_id.onchange = setSubOptions;
byId('newAllocation').onclick = () => { allocationForm.reset(); setSubOptions(); };
byId('newAsset').onclick = () => { assetForm.reset(); };
for (const [form,kind] of [[allocationForm,'allocation'],[assetForm,'asset']]) {
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      if (Number(yearInput.value) !== state.year) throw new Error('年度の読込が完了してから保存してください');
      const record = Object.fromEntries(new FormData(form));
      if (!record.id) { delete record.id; delete record.version; }
      record.account_id = Number(record.account_id);
      record.year = Number(yearInput.value);
      await api('/api/closing/save', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind,record})});
      form.reset();
      await load();
      dataWatch.saved();showMessage('保存しました。');
    } catch (error) { showError(error); }
    finally { submit.disabled = false; }
  };
}
byId('allocationList').onclick = event => {
  const button = event.target.closest('[data-allocation]');
  if (button) fillForm(allocationForm,state.allocations.find(rule=>rule.id === Number(button.dataset.allocation)));
};
byId('assetList').onclick = async event => {
  const edit = event.target.closest('[data-asset]');
  if (edit) return fillForm(assetForm,state.assets.find(asset=>asset.id === Number(edit.dataset.asset)));
  const next = event.target.closest('[data-next-year]');
  if (!next) return;
  const asset = state.assets.find(asset=>asset.id === Number(next.dataset.nextYear));
  const nextRecord = { ...asset, id:'', version:'', opening_yen:asset.result.closing_yen, depreciation_yen:'', months:12 };
  yearInput.value = state.year + 1;
  try {
    await load();
    fillForm(assetForm,nextRecord);
    showMessage('翌年度の入力欄に繰り越しました。内容を確認して保存してください。');
  } catch (error) { showError(error); }
};
function importQuery(mapping) {
  const params = new URLSearchParams({kind:byId('importKind').value,year:yearInput.value});
  if (mapping) params.set('mapping',JSON.stringify(mapping));
  return params;
}
function selectedMapping() {
  return Object.fromEntries([...byId('columnMapping').querySelectorAll('select')].map(select=>[select.name,select.value]));
}
async function chooseCsv() {
  importFile = byId('closingFile').files[0];
  invalidatePreview();
  byId('importPreview').textContent = '';
  if (!importFile) return;
  const result = await api('/api/closing/preview?' + importQuery(), {method:'POST',body:importFile});
  byId('columnMapping').innerHTML = Object.entries(result.mapping).map(([key,value])=>`<label>${escapeHtml(labels[key])}
    <select name="${key}"><option value="">列を指定しない</option>${result.headers.map(header=>`<option value="${escapeHtml(header)}" ${header === value ? 'selected' : ''}>${escapeHtml(header)}</option>`).join('')}</select></label>`).join('');
  byId('checkImport').hidden = false;
}
byId('closingFile').onchange = () => chooseCsv().catch(showError);
byId('importKind').onchange = () => chooseCsv().catch(showError);
byId('columnMapping').onchange = invalidatePreview;
byId('checkImport').onclick = async () => {
  try {
    invalidatePreview();
    const mapping = selectedMapping();
    const query = importQuery(mapping).toString();
    const result = await api('/api/closing/preview?' + query,{method:'POST',body:importFile});
    if (query !== importQuery(selectedMapping()).toString()) return;
    const errors = result.rows.filter(row=>row.error);
    byId('importPreview').innerHTML = `<p>${result.count}件 · 入力エラー ${errors.length}件</p>` +
      result.notices.map(notice=>`<p>${escapeHtml(notice)}</p>`).join('')+
      (errors.length ? `<ul>${errors.slice(0,10).map(row=>`<li>${escapeHtml(row.error)}</li>`).join('')}</ul>`
        : byId('importKind').value === 'asset'
          ? table(['管理番号・資産名','取得日','供用開始日','取得価額','償却前残高','今期償却額','事業割合','方式・償却率','月数・残存額'],
            result.rows.map(row=>[
              `${escapeHtml(row.asset_key)}<small>${escapeHtml(row.name)}</small>`,escapeHtml(row.acquired_on),
              escapeHtml(row.service_on),moneyValue(row.cost_yen),moneyValue(row.opening_yen),moneyValue(row.depreciation_yen),
              numericValue(`${row.business_bps/100}%`),`${escapeHtml(row.method)} / ${row.rate_ppm==null?'未入力':row.rate_ppm/1_000_000}`,
              `${row.months}か月 / ${moneyValue(row.residual_yen)}`
            ]))
          : table(['勘定科目','補助科目','事業割合','根拠'],result.rows.map(row=>[
              escapeHtml(state.accounts.find(account=>account.id === row.account_id)?.name),
              escapeHtml(scopeLabel(row)),numericValue(`${row.business_bps/100}%`),escapeHtml(row.basis)
            ])));
    if (!errors.length) {
      previewContext = {query,file:importFile};
      byId('commitImport').hidden = false;
    }
  } catch (error) { showError(error); }
};
byId('commitImport').onclick = async () => {
  if (!previewContext) return;
  const context = previewContext;
  if (context.query !== importQuery(selectedMapping()).toString() || context.file !== importFile) {
    invalidatePreview();
    return showError(new Error('年度・列の対応を変更したため、内容を確認し直してください'));
  }
  const button = byId('commitImport');
  button.disabled = true;
  try {
    const result = await api('/api/closing/import?' + context.query,{method:'POST',body:context.file});
    await load();
    showMessage(`新規 ${result.saved}件 · 登録済み ${result.duplicates}件`);
  } catch (error) { showError(error); }
  finally { button.disabled = false; }
};
load().catch(showError);

const dataWatch=watchData({reload:load,canReload:()=>!previewContext,protect:'#allocationForm,#assetForm',ledger:true});
