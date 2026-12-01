import {esc,yen} from './entry-form.js';

const names={income:'所得税等',resident:'住民税',business:'個人事業税',consumption:'消費税'};
const amount=n=>n==null?'入力が必要':yen(n);
const dateLabel=d=>String(d||'').replaceAll('-','/');
const sum=rows=>rows.reduce((n,v)=>n+v,0);
const number=(v,attributes='')=>`<input type="number" ${attributes.includes('min=')?'':'min="0"'} step="1" value="${esc(v??'')}" ${attributes}>`;
const options=(rows,v)=>rows.map(([key,label])=>`<option value="${esc(key)}" ${String(key)===String(v)?'selected':''}>${esc(label)}</option>`).join('');

export function taxOverview(input,result){
  if(!result)return {summary:'',rows:'',status:'条件を入力して再計算してください。',fundNote:''};
  const values=Object.values(result.taxes),partial=values.some(n=>n==null);
  const pay=values.every(n=>n==null)?null:sum(values.filter(n=>n>0)),refund=values.every(n=>n==null)?null:0-sum(values.filter(n=>n<0));
  const missingFund=Object.entries(result.taxes).some(([kind,n])=>n>0&&!result.funds.some(f=>f.kind===kind&&f.tax_year===input.year));
  const remaining=missingFund||result.funds.some(f=>f.remaining==null)?null:sum(result.funds.map(f=>f.remaining));
  const card=(label,value,note,role)=>`<div class="tax-metric" data-tax-total="${role}"><span>${label}</span><strong>${value==null?'入力が必要':esc(yen(value))}</strong><span>${note}</span></div>`;
  const summary=card(`納付の見込み${partial?'（判明分）':''}`,pay,`${input.year}年分・還付と相殺しない`,'pay')+card(`還付の見込み${partial?'（判明分）':''}`,refund,'元帳の源泉計上に基づく予測・準備額に充当しない','refund')+card('現時点で未確保の額',remaining,'登録した全年度の予定から支払済み・確保済みを控除','remaining');
  const tableRows=Object.entries(names).map(([kind,label])=>{
    const n=result.taxes[kind],fund=result.funds.find(f=>f.kind===kind&&f.tax_year===input.year);
    const status=n==null?'入力が必要':n<0?'戻る見込み':n===0?'納付なし':'払う見込み';
    const when=n==null?'金額の入力後に確認':n<0?'還付時期は未設定':n===0?'準備不要':fund?`${dateLabel(fund.due_date)}（仮）`:'支払予定を登録';
    const basis=result.tax_basis;
    const incomeTax=basis.base_tax_yen+(basis.reconstruction_yen||0)+(basis.defense_yen||0);
    let note=kind==='income'?`年税額 ${amount(incomeTax)}。元帳の源泉計上 ${amount(basis.withholding_yen)} から差額を計算（徴収実績は要照合）。`:kind==='resident'?'所得割と固定額の合計。自治体・非課税などの条件は設定を確認。':kind==='business'?`事業主控除後の利益から計算。税率${input.tax.business_rate??'未設定'}％${input.tax.business_rate==null?'（入力が必要）':'の設定'}。`:consumptionNote(input,result);
    if(n==null)note='売上・経費・計算方式など、必要な入力を確認してください。';
    return `<tr data-tax-kind="${kind}"><th scope="row">${label}</th><td class="number tax-${n<0?'refund':n===0?'zero':'pay'}"><span class="tax-direction">${status}</span><strong>${n==null?'—':esc(yen(Math.abs(n)))}</strong></td><td>${esc(when)}</td><td>${esc(note)} <button type="button" class="tax-link" data-edit-tax="${kind}">条件を確認</button></td></tr>`;
  }).join('');
  const rows=`<table><caption>${input.year}年分の税金・支払予定日は変更できる仮の設定です</caption><colgroup><col class="tax-name-col"><col class="tax-amount-col"><col class="tax-date-col"><col></colgroup><thead><tr><th>税金</th><th>金額と方向</th><th>支払の予定</th><th>計算に使った前提</th></tr></thead><tbody>${tableRows}</tbody></table>`;
  const status=`${input.year}年分の概算 · ${dateLabel(input.as_of)}までの実績・入力した予測を使用${input.tax.conditions_confirmed?'':' · 証明書は未照合'}${partial?' · 入力不足の税目があります':''}`;
  const fundNote=remaining==null?'必要額や取り置きが未入力の項目があります。下の項目から設定してください。':`これから確保する額は ${yen(remaining)}。確保済み額は口座残高の内数です。還付見込みは差し引いていません。`;
  return {summary,rows,status,fundNote};
}

function consumptionNote(input,result){
  const t=input.tax;
  if(t.consumption_method==='manual')return '別途計算した税額を手入力。';
  if(t.consumption_method==='simple5')return '簡易課税・第五種（みなし仕入率50％）の設定。届出・課税売上は要確認。';
  const assumed=(result.assumptions||[]).find(s=>s.startsWith('消費税は'));
  if(assumed)return (['two','three'].includes(t.consumption_method)?'本人指定の':'')+(assumed.match(/消費税は(.+?特例)/)?.[1]||'特例')+(['two','three'].includes(t.consumption_method)?'（適用要件は未照合）。':'を仮定（適用要件は未確認）。');
  return t.consumption_method==='two'?'2割特例の設定。':t.consumption_method==='three'?'3割特例の設定。':'計算方式を確認してください。';
}

export function taxSettings(input){
  const t=input.tax;
  const field=(key,label,help='')=>`<label>${label}${number(t[key],`data-tax="${key}"`)}${help?`<span class="field-help">${help}</span>`:''}</label>`;
  return `<fieldset class="tax-field-group" id="tax-income-settings"><legend>年間の利益と所得控除</legend><div class="tax-field-grid">${field('business_expense_override','事業経費の年間合計','家事按分・減価償却込み。空欄は予算から計算')}${field('social_override','社会保険料の年間合計','空欄は予算から計算。証明書と照合')}${field('small_override','共済等掛金の年間合計','空欄は予算から計算。証明書と照合')}${field('blue','青色申告特別控除','適用する金額・要件を確認')}</div></fieldset>
  <fieldset class="tax-field-group" id="tax-consumption-settings"><legend>消費税</legend><div class="tax-field-grid"><label>計算方式<select data-tax="consumption_method">${options([['unknown','未確認（算出保留）'],['two','2割特例（2025・2026）'],['three','3割特例（2027・2028）'],['simple5','簡易課税・第五種（みなし仕入率50％）'],['manual','別途計算した税額を入力']],t.consumption_method)}</select></label><label id="consumptionManualField">納付見込み額${number(t.consumption_manual,'data-tax="consumption_manual"')}<span class="field-help">本則・簡易課税など、別途計算した額</span></label><label id="consumptionEligibilityField" class="tax-check"><input type="checkbox" data-tax="consumption_eligible" ${t.consumption_eligible?'checked':''}>選んだ特例の適用要件を確認した</label></div></fieldset>
  <fieldset class="tax-field-group" id="tax-resident-settings"><legend>住民税・個人事業税</legend><div class="tax-field-grid">${field('resident_levy','住民税の固定額','均等割・森林環境税等。空欄は既定の仮定')}<label class="tax-check"><input type="checkbox" data-tax="resident_exempt" ${t.resident_exempt?'checked':''}>住民税の全額非課税に該当することを確認した</label><label>個人事業税の税率<select data-tax="business_rate">${options([['','未確認（5％で概算）'],[0,'課税対象業種外'],[3,'3％'],[4,'4％'],[5,'5％']],t.business_rate??'')}</select></label><label>事業の営業月数${number(t.business_months,'data-tax="business_months" min="1" max="12"')}</label></div></fieldset>
  <details id="taxExtraSettings" class="tax-extra-settings"><summary>その他の所得・控除などを追加する</summary><div class="tax-field-grid">${field('other_income','その他の総合課税所得（控除前）')}${field('other_expense','追加の年間経費','上の年間合計に含めていない分だけ')}${field('depreciation','事業分の減価償却費','経費を予算から計算するときに追加。年間合計を直接入力した案では使用しない')}${field('extra_deductions','所得税の追加所得控除','証明額・適用条件に応じた控除額')}${field('resident_deductions','住民税の追加所得控除','証明額・適用条件に応じた控除額')}${field('housing_credit','所得税の住宅ローン等税額控除')}${field('resident_credit','住民税の住宅ローン等税額控除')}${field('resident_adjustment','住民税の調整控除額')}${field('consumption_expense','当年の経費にする消費税納付額')}${field('donation','当年のふるさと納税支払額')}</div></details>`;
}

export function fundCards(input,result,{openKeys=[]}={}){
  const fields=(r,i)=>`<div class="fund-field-grid"><label>支払済み${number(r.paid,'data-k="paid"')}</label><label>すでに確保した額${number(r.reserved,'data-k="reserved"')}</label><label>毎月取り置く予定額${number(r.monthly_reserve,'data-k="monthly_reserve"')}</label><label>支払予定日（仮）<input type="date" data-k="due_date" value="${esc(r.due_date)}"></label><label>必要額を手入力${number(r.amount,'data-k="amount"')}<span class="field-help">空欄は同じ対象年の概算を使用</span></label><label>支払口座<input type="text" list="planAccounts" data-k="account" value="${esc(r.account)}"></label><label>税金の種類<select data-k="kind">${options([...Object.entries(names),['manual','その他（手入力）']],r.kind)}</select></label><label>対象年${number(r.tax_year,'data-k="tax_year"')}</label><label>表示名<input type="text" data-k="label" value="${esc(r.label)}"></label></div><div class="fund-editor-actions"><button type="submit">再計算して反映</button><button type="button" data-delete-fund="${i}" class="delete-row">この予定を外す</button></div>`;
  return input.tax_funds.map((r,i)=>({r,i,f:result?.funds.find(f=>f.key===r.key)})).sort((a,b)=>Number(a.f?.needed<=0)-Number(b.f?.needed<=0)||a.r.due_date.localeCompare(b.r.due_date)).map(({r,i,f})=>{
    const manualDifference=r.amount!=null&&r.tax_year===input.year&&result?.taxes[r.kind]!=null&&r.amount!==result.taxes[r.kind];
    const noPayment=f?.needed!=null&&f.needed<=0&&!r.paid&&!r.reserved&&!r.monthly_reserve&&!manualDifference;
    const label=r.label.replace(new RegExp('\\s*'+r.tax_year+'年分\\s*$'),'').trim()||names[r.kind]||'税金';
    const title=`${label} · ${r.tax_year}年分`;
    const open=openKeys.includes(r.key)?'open':'';
    if(noPayment)return `<details class="fund-inactive" data-fund="${i}" data-fund-key="${esc(r.key)}" ${open}><summary><span>${esc(title)}</span><span>${f.needed<0?'還付見込み・納付の準備不要':'納付の準備不要'}</span></summary>${fields(r,i)}</details>`;
    return `<article class="fund-card" data-fund="${i}" data-fund-key="${esc(r.key)}"><div class="fund-card-heading"><h3>${esc(title)}</h3><span>支払予定 ${esc(dateLabel(r.due_date))}（仮）</span></div>${manualDifference?`<p class="fund-manual-note">準備の必要額を ${esc(yen(r.amount))} に手入力しています。上の概算税額とは異なります。</p>`:''}<dl><div><dt>まだ確保する額</dt><dd>${esc(amount(f?.remaining))}</dd></div><div><dt>確保済み</dt><dd>${esc(yen(r.reserved))}</dd></div><div><dt>月の取り置き目安</dt><dd>${esc(amount(f?.required_monthly))}</dd></div></dl><p class="fund-plan-note">毎月の設定 ${esc(yen(r.monthly_reserve))}${f?.months_left!=null?` ／ ${f.first_reserve_date?'初回 '+esc(f.first_reserve_date.replaceAll('-','/'))+'・':''}残り ${f.months_left}回`:''}${f?.shortage>0?` ／ 予定だけでは ${esc(yen(f.shortage))} 不足`:''}</p><details class="fund-editor" ${open}><summary>支払済み・確保額・予定を変更</summary>${fields(r,i)}</details></article>`;
  }).join('')||'<p>納付予定がありません。「予定を追加」から登録してください。</p>';
}
