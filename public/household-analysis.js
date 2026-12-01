import {watchData} from './data-refresh.js';
import {api,esc,yen} from './entry-form.js';
import {currentJapanMonth,syncMonthNavigation} from './month-navigation.js';
const $=id=>document.getElementById(id),money=n=>n==null?'算出保留':yen(n),signed=n=>n==null?'算出保留':(n>0?'+':'')+yen(n),tone=n=>n>0?'analysis-up':n<0?'analysis-down':'';
const initial=new URLSearchParams(location.search);let state=null,sequence=0,scope=initial.get('scope')||'all',detail=null;
$('analysisMonth').value=initial.get('month')||currentJapanMonth();
$('analysisSupplement').checked=initial.get('utilities')==='journal';
for(const [id,key,otherwise]of [['analysisYear','base_year','previous'],['analysisPart','base_part','all'],['analysisTarget','target','recent12']]){
 const value=id==='analysisYear'&&initial.get('base_mode')==='previous'?'previous':initial.get(key)||otherwise;if(id==='analysisYear'&&!$('analysisYear').querySelector(`option[value="${CSS.escape(value)}"]`)){const option=document.createElement('option');option.value=value;option.textContent=value+'年';$('analysisYear').append(option);}$(id).value=value;
}
const table=(headers,rows)=>'<div class="table-scroll"><table class="analysis-table"><thead><tr>'+headers.map((h,i)=>'<th class="'+(i?'number':'analysis-group')+'">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
function render(){
 const before=state.base,after=state.target;
 $('analysisScopeNote').textContent=state.scope_note;
 for(const b of $('analysisScope').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.scope===scope));
 const same=state.options.base_mode==='previous';$('analysisMainTitle').textContent=same?'去年と比べて、何が変わった？':'以前と比べて、何が増えた？';
 $('analysisYear').replaceChildren(...['previous',...[...new Set([...state.options.years,state.options.base_year])].sort((a,b)=>a-b)].map(year=>{const option=document.createElement('option');option.value=year;option.textContent=year==='previous'?'前年の同じ期間':year+'年';return option;}));$('analysisYear').value=same?'previous':state.options.base_year;$('analysisPart').disabled=same;$('analysisPart').hidden=same;
 $('analysisSummary').innerHTML=[['比較元の月平均',before,'base'],['比較先の月平均',after,'target']].map(([title,p,key])=>'<article><h3>'+title+'</h3><p>'+esc(p.label)+'</p><strong><button type="button" class="analysis-value" data-period="'+key+'">'+esc(money(p.monthly_yen))+'</button></strong><p>支出合計 '+esc(money(p.total_yen))+' ÷ '+p.month_count+'か月</p><small>取込記録 '+p.observed_months.length+' / '+p.month_count+'か月</small></article>').join('')+'<article><h3>月平均の増減</h3><p>比較先 − 比較元</p><strong class="'+tone(state.delta_yen)+'">'+esc(signed(state.delta_yen))+'</strong><p>'+(state.delta_percent==null?'記録が不足する月は0円扱いにしません':esc((state.delta_percent>0?'+':'')+state.delta_percent.toFixed(1)+'%')+' ／ 内訳の合計と一致')+'</p><small>比べる期間で差の大きさは変わります</small></article>';
 $('analysisWarnings').innerHTML=state.warnings.map(w=>'<p>△ '+esc(w)+'</p>').join('');
 const income=after.income,actualSpent=after.home_total_yen+(state.options.utilities==='journal'?after.utility_audit.supplement_yen:0),ready=!after.missing_months.length&&!income.missing_months.length;
 $('analysisBalancePeriod').textContent=after.label+' ／ 生活・事業全体';
 const balanceCard=(title,value,key,body)=>'<article><h3>'+title+'</h3><strong><button type="button" data-balance="'+key+'">'+esc(value)+'</button></strong><p>'+body+'</p></article>';
 $('analysisBalance').innerHTML=balanceCard('入ったお金',money(income.total_yen),'income','うち保険金・臨時収入 '+esc(money(income.temporary_yen)))+balanceCard('使ったお金',money(actualSpent),'spending','返済・社会保険・事業費を含む')+balanceCard('差引収支',ready?signed(income.net_yen):'判定保留','monthly',ready?'入金より支出が多い月 '+income.deficit_months+' / '+after.month_count+'か月':'取込記録がない月を確認してください');
 $('analysisBalance').lastElementChild.dataset.negative=String(ready&&income.net_yen<0);
 $('analysisBalanceNote').textContent=(ready&&income.net_yen<0?'この期間の実入金だけでは支出を賄えていません。継続する支出の見直しを優先したい状態です。':ready?'この期間全体では、実入金が支出を上回っています。月ごとの不足や臨時入金も確認してください。':'記録が不足しているため、収入内で使えているかの判定を保留しています。')+' 投資回収・配当・口座振替・借入は収入から分離。売掛の未入金も含めません。'+(income.unknown_yen?' 内訳未確認の入金 '+money(income.unknown_yen)+'を含む参考収支です。':'')+(scope==='consumption'?' 上の家計消費の比較とは範囲が異なります。':'');
 $('analysisUtility').innerHTML=[['base',before],['target',after]].map(([side,p])=>'<article><h3>'+esc(p.label)+'</h3><p>明細にない光熱費 '+p.utility_audit.supplement_count+'件 ／ '+esc(money(p.utility_audit.supplement_yen))+'</p><p class="analysis-muted">明細と一致 '+p.utility_audit.matched_count+'件・対応保留 '+p.utility_audit.review_count+'件・会計調整 '+p.utility_audit.adjustment_count+'件</p><button type="button" data-utility="'+side+'">電気・ガス・水道の原本と照合を見る →</button></article>').join('');
 const max=Math.max(1,...state.groups.map(g=>Math.abs(g.delta_yen||0)));
 $('analysisDrivers').innerHTML=state.groups.length?table(['費目・根拠','比較元 / 月','比較先 / 月','増減 / 月'],state.groups.map(g=>{
  const n=g.delta_yen,w=Math.abs(n||0)/max*48,bar=n==null?'':'<span class="analysis-delta-track" aria-hidden="true"><span class="'+(n<0?'decrease':'')+'" style="left:'+(n<0?50-w:50)+'%;width:'+w+'%"></span></span>';
  return '<tr><td><button type="button" data-group="'+g.key+'">'+esc(g.label)+' ›</button><small>記録 '+g.base.count+'件 → '+g.target.count+'件</small></td><td class="number"><button type="button" data-group="'+g.key+'" data-side="base">'+esc(money(g.base.monthly_yen))+'</button></td><td class="number"><button type="button" data-group="'+g.key+'" data-side="target">'+esc(money(g.target.monthly_yen))+'</button></td><td class="number '+tone(n)+'"><button type="button" data-group="'+g.key+'">'+esc(signed(n))+'</button>'+bar+'</td></tr>';
 })):'<p class="empty">この期間に比較できる支出がありません。</p>';
 const adviceCard=a=>'<article data-kind="'+a.kind+'"'+(a.evidence==='earlier-half'?' data-context="period"':'')+'><h3>'+esc(a.title)+'</h3><p>'+esc(a.text)+'</p>'+(a.sample?'<p>支払例：'+esc(a.sample.date)+' '+esc(a.sample.label)+' '+esc(money(a.sample.amount_yen))+'</p>':'')+'<button type="button" data-advice="'+a.evidence+'">'+(a.evidence==='scope'?'比較範囲を確認':a.evidence==='earlier-half'?'比較元を前半に切り替える':'根拠・内訳を確認')+' →</button></article>';
 const primary=state.advice.filter(a=>!['large','scope'].includes(a.evidence)),extra=state.advice.filter(a=>['large','scope'].includes(a.evidence));
 $('analysisAdvice').innerHTML=primary.map(adviceCard).join('');
 let extraHost=$('analysisAdviceExtra');if(!extraHost){extraHost=document.createElement('details');extraHost.id='analysisAdviceExtra';extraHost.className='analysis-advice-extra';$('analysisAdvice').after(extraHost);}extraHost.innerHTML='<summary>大口支払・比較範囲の補足</summary><div class="analysis-advice">'+extra.map(adviceCard).join('')+'</div>';extraHost.hidden=!extra.length;
 $('analysisContext').innerHTML=[['base',before],['target',after]].map(([key,p])=>'<article><h3>'+esc(key==='base'?'比較元':'比較先')+'：'+esc(p.label)+'</h3><p>10万円以上の支払 '+p.large_payments.length+'件 ／ '+esc(money(p.large_total_yen))+'</p><button type="button" data-large="'+key+'">大口支払の明細</button><p>月の中央値 '+esc(money(p.median_yen))+' ／ 分類が異なる記録 '+p.classification_conflicts+'件</p><button type="button" data-period="'+key+'">月別の金額・取込範囲</button></article>').join('');
 $('analysisNotes').innerHTML=state.notes.map(n=>'<li>'+esc(n)+'</li>').join('');
}
async function load(){
 const token=++sequence;syncMonthNavigation($('analysisMonth'));$('analysisMessage').className='';$('analysisMessage').textContent='比較を計算しています…';$('analysisResults').setAttribute('aria-busy','true');
 try{const same=$('analysisYear').value==='previous',params=new URLSearchParams({month:$('analysisMonth').value,...(same?{base_mode:'previous'}:{base_mode:'year',base_year:$('analysisYear').value,base_part:$('analysisPart').value}),target:$('analysisTarget').value,scope,utilities:$('analysisSupplement').checked?'journal':'sources'}),next=await api('/api/household-analysis?'+params);if(token!==sequence)return;state=next;render();history.replaceState(history.state,'',location.pathname+'?'+params+location.hash);$('analysisMessage').textContent='取込済みの記録で比較しています。金額や費目を押すと内訳へ進めます。';if(location.hash&&!load.scrolled){load.scrolled=true;document.getElementById(location.hash.slice(1))?.scrollIntoView({block:'start'});}}
 catch(error){if(token===sequence){$('analysisMessage').className='error';$('analysisMessage').textContent=error.message+'。前の結果が残っている場合は、その比較期間をご確認ください。';}return false;}
 finally{if(token===sequence)$('analysisResults').setAttribute('aria-busy','false');}
}
function openDialog(title){$('analysisDialogTitle').textContent=title;if(!$('analysisDialog').open)$('analysisDialog').showModal();}
function showRows(rows,period,title,host=$('analysisDialogBody')){
 const shown=rows.slice(0,detail.limit);
 host.innerHTML='<p>'+esc(period.label)+' ／ '+rows.length+'件 ／ 採用額の合計 '+esc(money(rows.reduce((n,r)=>n+r.amount_yen,0)))+'</p><p class="analysis-muted">金額はこの比較で採用した額です。家計分だけを比較する場合は、決済総額とは異なります。分類は参照表示で、元明細を書き換えません。</p>'+(shown.length?'<div class="table-scroll"><table class="analysis-table"><thead><tr><th>日付</th><th>支払内容・根拠</th><th class="number">採用額</th></tr></thead><tbody>'+shown.map(r=>'<tr><td>'+esc(r.date)+'</td><td>'+(r.journal_id?'<button type="button" data-original-journal="'+r.journal_id+'">'+esc(r.label)+'</button>':'<a href="'+esc(r.source_url)+'" target="_blank" rel="noopener">'+esc(r.label)+'</a>')+'<small>'+esc(r.group_basis)+'<br>元の分類：'+esc(r.category||'分類なし')+(r.classification_conflict?' ／ 取得元で分類が異なるため要確認':'')+'</small></td><td class="number">'+esc(money(r.amount_yen))+'</td></tr>').join('')+'</tbody></table></div>':'<p class="empty">該当する支払は記録されていません。</p>')+(rows.length>shown.length?'<button type="button" class="secondary" data-analysis-more>続きの明細を表示（残り'+(rows.length-shown.length)+'件）</button>':'');
 const more=host.querySelector('[data-analysis-more]');if(more)more.onclick=()=>{detail.limit+=50;showRows(rows,period,title,host);};
}
function showGroup(key,side='target'){
 const group=state.groups.find(g=>g.key===key);if(!group)return;
 detail={group:key,side,limit:50};openDialog(group.label+'の比較');
 $('analysisDialogBody').innerHTML='<div class="analysis-detail-tabs"><button type="button" data-detail-side="base" aria-pressed="'+(side==='base')+'">比較元 '+esc(money(group.base.monthly_yen))+' / 月</button><button type="button" data-detail-side="target" aria-pressed="'+(side==='target')+'">比較先 '+esc(money(group.target.monthly_yen))+' / 月</button></div><div id="analysisDetailRows"></div>';
 const tabs=$('analysisDialogBody').firstElementChild;
 showRows(group[side].details,state[side],group.label,$('analysisDetailRows'));
 for(const button of tabs.querySelectorAll('button'))button.onclick=()=>showGroup(key,button.dataset.detailSide);
}
function showPeriod(side){const p=state[side];openDialog('月平均の根拠・取込状況');$('analysisDialogBody').innerHTML='<p>'+esc(p.label)+'：'+esc(money(p.total_yen))+' ÷ '+p.month_count+'か月 ＝ '+esc(money(p.monthly_yen))+'</p><p>取込記録のある月 '+p.observed_months.length+' / '+p.month_count+'か月。明細のない月を0円とはみなしません。</p><p>取得元：'+p.providers.map(x=>esc(({'moneyforward-me':'MF ME（CSV）','moneytree-mcp':'Moneytree','moneyforward-direct':'MF会計'}[x]||x))).join(' ／ ')+'</p>'+table(['月','採用した支出'],p.monthly.map(m=>'<tr><td>'+esc(m.month)+'</td><td class="number">'+esc(money(m.amount_yen))+'</td></tr>'))+'<p class="analysis-muted">取込記録の存在は、全口座を漏れなく取得できた保証ではありません。基準月より後の支出や現在の予算を過去へ加えていません。</p>';}
function showUtility(side){
 const p=state[side],a=p.utility_audit,names={matched:'✓ 明細で計上済み',supplemented:'＋ 仕訳から補完',review:'△ 対応保留',adjustment:'会計調整・加算しない'};openDialog('光熱費の原本と照合結果');
 $('analysisDialogBody').innerHTML='<p>'+esc(p.label)+' ／ 明細で欠けていた光熱費 '+esc(money(a.supplement_yen))+'（'+a.supplement_count+'件）</p><p>利用日支出と日付・金額・内容を照合しています。カード引落と年末の家事按分は再加算しません。仕訳補完はこの分析だけの表示です。'+(state.options.utilities==='sources'?' 現在は補完を外しています。':'')+'</p>'+table(['日付・種類','内容・原本','金額・扱い'],a.details.map(r=>'<tr><td>'+esc(r.date)+'<small>'+esc(r.utility_kind)+'</small></td><td><button type="button" data-original-journal="'+r.journal_id+'">'+esc(r.label)+'</button><small>'+esc(r.entry_no)+' ／ MF取得原本 #'+r.snapshot_id+'<br>'+esc(r.reason)+'</small>'+(r.source_id?'<a href="/?month='+r.date.slice(0,7)+'&source_id='+r.source_id+'" target="_blank" rel="noopener">計上済みの明細 →</a>':'')+'</td><td class="number">'+esc(money(r.amount_yen))+'<small>'+esc(names[r.state])+'</small></td></tr>'));
}
async function showOriginalJournal(id){
 openDialog('MF光熱費の仕訳原本');$('analysisDialogBody').textContent='原本を読み込んでいます…';
 try{const r=await api('/api/household-analysis/utility-original?journal_id='+id);$('analysisDialogBody').innerHTML='<p>'+esc(r.date)+' ／ '+esc(r.entry_no)+' ／ '+esc(r.description)+'</p><p>MF取得原本 #'+r.snapshot_id+' ／ '+esc(r.checksum_ok?'保存時の原本と検査値が一致':'原本の検査値を確認してください')+'</p>'+table(['借方','貸方','摘要'],r.original.branches.map(b=>'<tr><td>'+esc(b.debitor?.account_name||'')+' '+esc(money(b.debitor?.value||0))+'</td><td>'+esc(b.creditor?.account_name||'')+' '+esc(money(b.creditor?.value||0))+'<small>'+esc(b.creditor?.sub_account_name||'')+'</small></td><td>'+esc(b.remark||'')+'</td></tr>'))+'<details><summary>取得原本のJSON</summary><pre class="analysis-original"></pre></details><button type="button" data-utility="base">← 比較元の照合結果へ</button>';$('analysisDialogBody').querySelector('pre').textContent=JSON.stringify(r.original,null,2);}catch(error){$('analysisDialogBody').textContent=error.message;}
}
function showBalance(kind){
 const p=state.target,i=p.income;openDialog('比較先の収入・支出の根拠');detail={limit:50};
 if(kind==='income'){showRows(i.rows.map(r=>({...r,group_basis:r.kind_label+' ／ '+r.basis,source_url:'/?month='+r.date.slice(0,7)+'&source_id='+r.source_id})),p,'実入金');return;}
 if(kind==='spending'){const c=p.classification;$('analysisDialogBody').innerHTML='<p>生活・事業全体の支出。家計の消費だけに切り替えた場合も、ここは全体の収支で確認します。</p>'+table(['判別できた範囲','支出額'],[['家計の消費',c.household_yen],['事業分',c.business_yen],['返済・社会保険等（家計消費から除外）',c.excluded_yen],['用途・配分の確認が必要',c.unknown_yen]].map(([label,n])=>'<tr><td>'+label+'</td><td class="number">'+esc(money(n))+'</td></tr>'))+'<p>取込明細の支出 '+esc(money(p.home_total_yen))+' ＋ 光熱費の仕訳補完 '+esc(money(state.options.utilities==='journal'?p.utility_audit.supplement_yen:0))+'</p><button type="button" data-utility="target">光熱費の補完根拠 →</button>';return;}
 $('analysisDialogBody').innerHTML='<p>入ったお金 − 使ったお金（生活・事業全体）。積立・証券入金・投資の回収は別枠です。</p>'+table(['月','実入金','利用日支出','差引'],i.monthly.map(m=>{const spending=m.spending_yen;return '<tr><td>'+esc(m.month)+'</td><td class="number"><a href="/?month='+m.month+'&basis=income" target="_blank" rel="noopener">'+esc(money(m.amount_yen))+'</a></td><td class="number">'+(spending==null?'全体表示で確認':esc(money(spending)))+'</td><td class="number">'+(spending==null?'—':esc(signed(m.amount_yen-spending)))+'</td></tr>';}))+'<p>保険金・臨時収入を除いた収支 '+esc(signed(i.net_yen-i.temporary_yen))+'。税務上の所得や口座残高ではありません。</p>';
}
document.addEventListener('click',event=>{
 const b=event.target.closest('button');if(!b||!state)return;
 if(b.dataset.utility)showUtility(b.dataset.utility);
 else if(b.dataset.originalJournal)void showOriginalJournal(b.dataset.originalJournal);
 else if(b.dataset.balance)showBalance(b.dataset.balance);
 else if(b.dataset.scope){scope=b.dataset.scope;void load();}
 else if(b.dataset.group)showGroup(b.dataset.group,b.dataset.side);
 else if(b.dataset.period)showPeriod(b.dataset.period);
 else if(b.dataset.large){const side=b.dataset.large;detail={limit:50};openDialog('10万円以上の支払');showRows(state[side].large_payments,state[side],'大口支払');}
 else if(b.dataset.advice){const key=b.dataset.advice;if(key==='earlier-half'){$('analysisPart').value='first';void load();}else if(key==='scope'){$('analysisScope').scrollIntoView({block:'center'});$('analysisScope').querySelector('button').focus();}else if(key==='coverage')showPeriod('base');else if(key==='large'){detail={limit:50};openDialog('比較元の10万円以上の支払');showRows(state.base.large_payments,state.base,'大口支払');}else showGroup(key);}
});
$('analysisClose').onclick=()=>$('analysisDialog').close();
for(const id of ['analysisMonth','analysisYear','analysisPart','analysisTarget','analysisSupplement'])$(id).onchange=()=>void load();
void load();

watchData({reload:load,ledger:true,canReload:()=>!$('analysisDialog').open});
