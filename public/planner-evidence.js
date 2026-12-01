import {esc,yen} from './entry-form.js';
import {renderExpenseSection} from './planner-expenses.js';
const money=n=>n==null?'未入力':yen(n),sum=rows=>rows.reduce((n,v)=>n+v,0);
const methods={unknown:'未確認（算出保留）',two:'2割特例',three:'3割特例',simple5:'簡易課税・第五種',manual:'手入力'};
const table=(heads,rows)=>`<div class="table-scroll"><table class="proof-table"><thead><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const cell=n=>`<td class="number">${esc(money(n))}</td>`;
const partLink=(part,n)=>`<a href="#proof-${part}" data-proof-part="${part}">${esc(money(n))}</a>`;
const line=(label,value,part,note='')=>`<tr><th>${esc(label)}</th><td class="number">${part?partLink(part,value):esc(money(value))}</td><td>${esc(note)}</td></tr>`;
const official=(e,ids)=>`<div class="proof-official">${ids.map(id=>e.official[id]).filter(Boolean).map(s=>`<a href="${esc(s.url)}" target="_blank" rel="noreferrer noopener">${esc(s.name)}</a>`).join('')}</div>`;
function sourceRows(rows){
  if(!rows.length)return '<p>該当する元仕訳はありません。手入力の採用値や取込範囲を確認してください。</p>';
  return table(['日付','元仕訳','摘要','採用額','元の税区分'],rows.map(r=>`<tr><td>${esc(r.date)}</td><td>${r.book_url?`<a href="${esc(r.book_url)}" target="_blank" rel="noreferrer noopener">${esc(r.entry_no)}</a>`:`#${esc(r.journal_id)}（元仕訳未確認）`}${r.source_sha256?`<details><summary>原本の識別情報</summary><p>取込原本 #${esc(r.source_snapshot_id)}</p><code>${esc(r.source_sha256)}</code></details>`:''}</td><td>${esc(r.description)}${r.sub_account_name?`<small>${esc(r.sub_account_name)}</small>`:''}</td>${cell(r.amount)}<td>${esc(r.tax_long_name||r.tax_name||r.tax_code||'')}</td></tr>`));
}
function componentDetails(e,part){
  const c=e.components,b=e.basis;
  if(part==='revenue')return `<details id="proof-revenue" class="proof-component"><summary>売上 ${esc(money(b.revenue_yen))} の内訳・元仕訳</summary>${table(['内訳','金額','扱い'],[line('元帳の計上済み売上',c.revenue.recorded,null,'下の仕訳一覧と照合'),...(c.revenue.receipt_proxy?[line('旧保存版の入金による売上補完',c.revenue.receipt_proxy,null,'現行ルールは入金を売上の代理値にしません。最新試算と元帳を確認')]:[]),...(c.revenue.forecasts||[]).map(m=>line(m.month+'月の売上見込み',m.amount,null,'この案の月別入力。入金予定は別に確認'))])}<p>上の内訳と採用額が異なる場合は、この案の月別入力による変更を含みます。</p><details><summary>この案が採用した月別売上・税率</summary>${table(['月','税込売上','税率','源泉徴収','入力元'],c.revenue.monthly.map(s=>`<tr><td>${s.month}月</td>${cell(s.gross)}<td>${s.tax_rate}％</td>${cell(s.withholding)}<td>${esc(s.source)}</td></tr>`))}</details><details><summary>入金の売上・回収への照合</summary>${table(['日付','入金','売上に加算','扱い'],c.revenue.receipt_review.map(s=>`<tr><td>${esc(s.date)}</td>${cell(s.amount)}${cell(s.add_to_forecast)}<td>${esc(s.basis)}</td></tr>`))}</details>${sourceRows(c.revenue.rows)}</details>`;
  if(part==='expenses')return renderExpenseSection(e);
  if(part==='deductions')return `<details id="proof-deductions" class="proof-component"><summary>保険料・掛金の採用額と支払候補</summary>${table(['採用項目','金額','扱い'],[line('社会保険料等の採用額',b.social_yen,null,'本人負担・証明額・iDeCo等の分類は要照合'),line('小規模企業共済等の採用額',b.small_yen,null,'未採用候補がある場合、0円は支払なしを意味しない'),line('元帳の保険料等支払候補',c.deductions.recorded),line('継続支払の予測',c.deductions.future)])}${sourceRows(c.deductions.rows)}${c.deductions.unused_small.length?`<h4>この版で採用していない共済等の候補 ${esc(money(sum(c.deductions.unused_small.map(r=>r.amount))))}</h4><p>証明書で対象・支払額を確認してから計算条件へ反映します。</p>${sourceRows(c.deductions.unused_small)}`:''}${official(e,['social','small'])}</details>`;
  return `<details id="proof-withholding" class="proof-component"><summary>源泉徴収の計上 ${esc(money(b.withholding_yen))} の元仕訳 ${c.withholding.rows.length}件</summary><p>現在の元帳の合計 ${esc(money(c.withholding.current_sum))}。請求書等の源泉額・年度との照合は別途必要です。</p>${sourceRows(c.withholding.rows)}</details>`;
}

export function renderTaxEvidence(e,kind){
  const b=e.basis,t=e.input_tax,tax=e.taxes;
  const names={income:'所得税等',resident:'住民税',business:'個人事業税',consumption:'消費税',pay:'納付合計',refund:'還付合計',remaining:'未確保額',expenses:'経費内訳'};
  let rows=[],sources=[],parts=[],extra='';
  if(kind==='expenses'){
    parts=['expenses'];
  }else if(kind==='income'){
    rows=[line('税込売上',b.revenue_yen,'revenue'),line('年間経費',b.expenses_yen,'expenses'),line('青色控除前の利益',b.profit_yen,null,'売上－経費'),line('青色申告特別控除',b.blue_yen,null,'設定値。適用要件を確認'),line('合計所得',b.income_yen,null,'利益－青色控除＋その他所得'),line('所得税の基礎控除',b.basic_yen,null,'対象年・所得に応じた額'),line('社会保険料等',b.social_yen,'deductions'),line('共済等掛金控除',b.small_yen,'deductions'),line('追加所得控除',t.extra_deductions),line('課税所得',b.taxable_yen,null,'控除後を0円以上とし、千円未満切捨て'),line('所得税・付加税の年税額',b.base_tax_yen+b.reconstruction_yen+(b.defense_yen||0)),line('源泉徴収の計上額',b.withholding_yen,'withholding','実際の徴収状況は未照合'),line(tax.income<0?'還付の見込み':'納付の見込み',tax.income==null?null:Math.abs(tax.income),null,'年税額から源泉徴収を精算')];
    sources=['basic','income','blue','refund','unpaid'];parts=['withholding','revenue','expenses','deductions'];
  }else if(kind==='resident'){
    const basic=b.income_yen==null?null:b.income_yen<=24000000?430000:b.income_yen<=24500000?290000:b.income_yen<=25000000?150000:0;
    rows=[line('合計所得',b.income_yen,null,'売上－経費－青色控除＋その他所得'),line('住民税で採用した基礎控除',basic),line('社会保険料等',b.social_yen,'deductions'),line('共済等掛金控除',b.small_yen,'deductions'),line('住民税の追加所得控除',t.resident_deductions),line('課税所得',b.resident_taxable_yen),line('所得割（調整控除後）',b.resident_income_tax_yen,null,'課税所得×10％－設定した調整控除'),line('所得割の税額控除',t.resident_credit,null,'ほかに寄付金控除等の設定を使用'),line('固定額の採用値',t.resident_levy,null,t.resident_levy==null?'未設定。自治体の案内で確認':'この案の設定値'),line('納付見込み',tax.resident,null,t.resident_exempt?'全額非課税の設定':'所得割と固定額を合算')];
    extra=`<p>${e.meta.year}年の所得に対する${e.meta.year+1}年度の住民税の参考値です。固定額・非課税条件は自治体や本人の条件によって異なります。この案に入力した額だけを採用します。下記の自治体資料は参考例です。</p>`;sources=['resident','forest','exempt'];parts=['deductions','revenue','expenses'];
  }else if(kind==='business'){
    rows=[line('青色控除前の事業利益',b.profit_yen,'expenses'),line('事業主控除',t.business_months==null?null:2900000*t.business_months/12,null,`営業${t.business_months}か月の設定`),line('控除後の事業利益',t.business_months==null?null:Math.max(0,b.profit_yen-2900000*t.business_months/12)),line('納付見込み',tax.business,null,`税率${t.business_rate??'未設定'}％${t.business_rate==null?'（入力が必要）':'の設定'}、百円未満切捨て`)];sources=['business'];parts=['revenue','expenses'];
  }else if(kind==='consumption'){
    const v=e.vat.calculation;
    if(v){rows=v.rates.flatMap(g=>[line(`${g.rate}％で採用した税込売上`,g.gross_yen,'revenue'),line(`${g.rate}％の課税標準`,g.taxable_base_yen,null,'税抜換算し千円未満切捨て'),line(`${g.rate}％分の売上国税`,g.national_sales_tax_yen)]).concat([line('売上の国税合計',v.national_sales_tax_yen),line('仕入控除の採用値',v.deemed_credit_yen,null,`みなし控除割合 ${v.deduction_percent}％`),line('納付国税',v.national_payable_yen,null,'控除後、百円未満切捨て'),line('地方消費税',v.local_payable_yen,null,'納付国税×22/78、百円未満切捨て'),line('合計の再計算値',v.total_yen),line('この版の表示額',tax.consumption)]);}
    else rows=[line('別途計算した手入力税額',t.consumption_manual)];
    const mf=e.vat.mf_setting;
    extra=`<p>この案の方式：${esc(methods[e.vat.chosen_method]||e.vat.chosen_method)}。${mf?`MFの${e.meta.year}年保存設定は ${esc(mf.setting.tax_method==='SIMPLE'?'簡易課税':mf.setting.tax_method)}（取込原本 #${mf.snapshot_id}）。`:''}本人の選択と、特例の適用要件の確認は分けて管理します。</p>${table(['参考比較','同じ売上での概算'],Object.entries(e.vat.comparison).map(([k,c])=>`<tr><th>${k==='simple5'?'簡易課税・第五種（みなし仕入率50％）':k==='two'?'2割特例':'3割特例'}</th>${cell(c.total_yen)}</tr>`))}<p>${esc(e.vat.note)}</p>`;sources=['special','simple','vat','rounding','transition'];parts=['revenue'];
  }else{
    rows=kind==='remaining'?[]:Object.entries(tax).map(([k,n])=>`<tr><th>${names[k]}</th><td class="number"><a href="#taxEvidence" data-tax-proof="${k}">${esc(money(n==null?null:kind==='refund'?Math.max(0,-n):Math.max(0,n)))}</a></td><td>${n==null?'未入力':n<0?'還付':'納付'}</td></tr>`);
    const total=kind==='remaining'?(e.funds.some(f=>f.remaining==null)?null:sum(e.funds.map(f=>f.remaining))):Object.values(tax).some(n=>n==null)?null:sum(Object.values(tax).map(n=>kind==='refund'?Math.max(0,-n):Math.max(0,n)));
    rows.push(line(names[kind]+'の合計',total));
    if(kind==='remaining')extra=table(['税金・所得年','必要額','支払済み','確保済み','未確保','初回・残り回数'],e.funds.map(f=>`<tr><td>${esc(f.label)} · ${f.tax_year}</td>${cell(f.needed)}${cell(f.paid)}${cell(f.reserved)}${cell(f.remaining)}<td>${esc(f.first_reserve_date||f.current_period.first_date||'予定なし')} ／ 保存値 ${f.months_left}回${f.period_matches?'':`（現在の数え方 ${f.current_period.count}回）`}</td></tr>`));
    extra='<p>還付見込みを納付の準備へ充当せず、必要額－支払済み－確保済み（0円以上）で求めます。各月1日の取り置きは、基準日より後の回だけ数えます。</p>'+extra;
    sources=['income','resident','special'];
  }
  return `<div class="proof-heading"><h3>${esc(names[kind]||kind)}の数字を追う</h3><span>${e.meta.view_mode==='latest'?`最新試算（条件：第${e.meta.version}版）`:e.meta.id?`保存した第${e.meta.version}版`:'未保存案の再計算'} · ${e.meta.year}年 · ${esc(e.meta.as_of)}時点</span></div><p>表示額 → 計算に使った額 → 元仕訳・公式資料の順に確認できます。元仕訳リンクは現在の元帳を開きます。保存時点との差は下の照合結果で示します。</p>${kind!=='expenses'&&e.meta.user_confirmations?`<p>この版に残した本人確認：${Object.values(e.meta.user_confirmations).map(esc).join(' ／ ')}</p>`:''}${rows.length?table(['計算項目','採用額','計算・前提'],rows):''}${extra}
    ${sources.length?`<div class="proof-official-heading">公式の計算方法・適用条件（${esc(e.meta.checked_on)}確認）</div>${official(e,sources)}`:''}
    ${e.flags.length?`<details class="proof-flags" ${kind==='expenses'?'':'open'}><summary>金額が変わり得る未確認事項 ${e.flags.length}件</summary><ul>${e.flags.map(f=>`<li>${esc(f)}</li>`).join('')}</ul></details>`:''}
    ${parts.map(part=>componentDetails(e,part)).join('')}
    <details class="proof-checks"><summary>足し引き・元帳との一致を確認</summary><p>算式一致は、税務上の適用条件や元明細の分類が正しいことまで保証しません。</p>${table(['照合','保存版の値','再集計・再計算','結果'],e.checks.map(c=>`<tr><td>${esc(c.label)}</td>${cell(c.recorded)}${cell(c.reconstructed)}<td>${c.matched?'一致':'差あり '+esc(money(c.difference))}</td></tr>`))}<p>保存版ルール ${esc(e.meta.rule_version)} ／ 実績の写し ${esc(e.meta.captured_at||'')}</p><code>${esc(e.meta.actuals_sha256||'未保存')}</code></details>`;
}
