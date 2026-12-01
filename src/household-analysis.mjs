import {HOUSEHOLD_ANALYSIS_POLICY as POLICY} from './calculation-policy.mjs';
import {plannerActuals} from './planner.mjs';
import {newPlannerInput} from './planner-model.mjs';
import {spendingSourceEvidence} from './planner-spending-evidence.mjs';
import {dashboardBudget,japanToday} from './dashboard.mjs';
import {dashboardIndicators} from './dashboard-indicators.mjs';
import {dataRevision} from './data-revision.mjs';
import {utilityType,utilityJournalAudit} from './household-utility-audit.mjs';
import {dashboardIncome} from './dashboard-income.mjs';
import {investmentReceiptMap} from './investment-receipts.mjs';
import {dashboardInvestments} from './investments.mjs';
import {investmentCapital} from './investment-capital.mjs';
import {visibleTransactions} from './me-reconciliation.mjs';

const sum = rows => rows.reduce((n,r) => n+r,0);
const monthOK = value => /^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(value || '');
const shift = (month,n) => new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5))-1+n,1)).toISOString().slice(0,7);
const endOf = month => new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
const label = month => Number(month.slice(0,4))+'年'+Number(month.slice(5))+'月';
const median = values => {const x=[...values].sort((a,b)=>a-b),i=Math.floor(x.length/2);return x.length?Math.round(x.length%2?x[i]:(x[i-1]+x[i])/2):null;};
const monthsIn = (from,to) => {const rows=[];for(let m=from;m<=to;m=shift(m,1)){rows.push(m);if(rows.length>POLICY.maxComparisonMonths)throw Error('比較は24か月以内で指定してください');}return rows;};
const money = n => new Intl.NumberFormat('ja-JP').format(n)+'円';
const cache = new WeakMap();
export const ANALYSIS_GROUPS = {
 housing:'住まい・住居費',repayment:'その他の返済・利息',car:'自動車・交通',utilities:'水道・光熱費',food:'食費・外食',social:'年金・社会保険等',services:'AI・Webサービス',business:'その他の事業支出',communications:'通信',fees:'銀行・配送手数料',leisure:'趣味・娯楽・嗜好品',shopping:'日用品・衣服・医療等',mixed:'複数用途の購入',unknown:'用途の確認が必要'
};
function groupFor(row,source,evidence) {
 const categories=(evidence?.records||[]).map(r=>r.category).join(' '),tags=(evidence?.semantic_tags||[]).map(t=>t.tag).join(' ');
 const text=[row.original,row.label,evidence?.memo,categories,tags].join(' ').normalize('NFKC');
 if(row.classification==='mixed')return {key:'mixed',basis:row.classification_basis};
 if(row.food_kind)return {key:'food',basis:row.classification_basis};
 if(row.service_label)return {key:'services',basis:'取得原本のサービス名：'+row.service_label};
 if(/自動車|ガソリン|車検|タイヤ|駐車|交通費|電車|タクシー/.test(text))return {key:'car',basis:'取得原本の摘要・分類・保存タグ'};
 if(/住宅|住居|家賃|地代/.test(text))return {key:'housing',basis:'取得原本の住居区分・保存タグ'};
 if(/返済|借入|利息|カシツケリソク/.test(text))return {key:'repayment',basis:'取得原本の返済・利息の記載'};
 const utilityText=categories+' '+tags,utility=/水道|光熱|電気|ガス/.test(utilityText)||/電気料|ガス料|水道料金|水道料/.test(row.original||'');
 if(utility)return {key:'utilities',utility_kind:utilityType([row.original,evidence?.memo].join(' '),utilityText),basis:'取得原本の光熱費区分・保存タグ。ガス・灯油の兼用分類はガスと断定しない'};
 if(/年金|ネンキン|健康保険|社会保障|社会保険|国保|共済|税金/.test(text))return {key:'social',basis:'取得原本の社会保険等の記載。積立・納税の別枠分は支出へ再加算しない'};
 if(row.classification==='business')return {key:'business',basis:row.classification_basis};
 if(row.classification==='fee'||/手数料|テスウリヨウ|宅配便|配送料|送料|運送/.test(text))return {key:'fees',basis:'取得原本の手数料・配送の記載'};
 if(/携帯|電話|インターネット|ネット代|通信費/.test(text))return {key:'communications',basis:'取得原本の通信区分'};
 if(/趣味|娯楽|喫煙|たばこ|タバコ|宝くじ|ジャンボ|ゲーム/.test(text))return {key:'leisure',basis:'取得原本の趣味・娯楽等の区分'};
 if(/日用品|衣服|被服|医療|医薬|ビタミン|サプリ|家具/.test(text))return {key:'shopping',basis:'取得元の分類による大分類。商品用途と一致するかは元明細で確認'};
 return {key:'unknown',basis:row.classification_basis||'記録された用途だけでは分類できません'};
}
function roundedGroups(groups,months,total) {
 if(!months)return;
 const target=Math.round(total/months);let allocated=0;
 for(const group of groups){group.monthly_yen=Math.floor(group.total_yen/months);group.remainder=group.total_yen/months-group.monthly_yen;allocated+=group.monthly_yen;}
 let left=target-allocated;
 for(const g of [...groups].sort((a,b)=>b.remainder-a.remainder||a.key.localeCompare(b.key))){if(!left)break;g.monthly_yen++;left--;}
 for(const g of groups)delete g.remainder;
}
// This calculation never writes source classifications, journal entries, or a
// budget. Both periods reuse the home screen's canonical usage-date expenses.
export function compareHouseholdPeriods(base,target,{scope='all'}={}) {
 const build=period=>{
  const expected=period.months,missing=expected.filter(m=>!period.observed_months.includes(m)),rows=period.rows.filter(r=>expected.includes(r.date.slice(0,7))).map(r=>({...r,amount_yen:scope==='consumption'?r.household_yen:r.amount_yen})).filter(r=>r.amount_yen!==0);
  const groups=Object.entries(ANALYSIS_GROUPS).map(([key,label])=>({key,label,total_yen:0,monthly_yen:null,count:0,active_months:0,details:[]})),map=new Map(groups.map(g=>[g.key,g]));
  for(const row of rows){const g=map.get(row.group)||map.get('unknown');g.total_yen+=row.amount_yen;g.count++;g.details.push(row);}
  for(const g of groups){g.active_months=new Set(g.details.filter(r=>r.amount_yen>0).map(r=>r.date.slice(0,7))).size;g.utility_months=Object.fromEntries(['電気','ガス','水道'].map(type=>[type,new Set(g.details.filter(r=>r.utility_kind===type&&r.amount_yen>0).map(r=>r.date.slice(0,7))).size]));g.details.sort((a,b)=>Math.abs(b.amount_yen)-Math.abs(a.amount_yen)||a.date.localeCompare(b.date));}
  const total=sum(rows.map(r=>r.amount_yen)),count=expected.length,monthly=expected.map(month=>({month,amount_yen:missing.includes(month)?null:sum(rows.filter(r=>r.date.startsWith(month)).map(r=>r.amount_yen))}));
  if(!missing.length)roundedGroups(groups,count,total);
  return {...period,rows:undefined,total_yen:total,monthly_yen:missing.length?null:Math.round(total/count),median_yen:missing.length?null:median(monthly.map(r=>r.amount_yen)),month_count:count,missing_months:missing,monthly,groups,large_payments:rows.filter(r=>r.amount_yen>=POLICY.largePaymentYen).sort((a,b)=>b.amount_yen-a.amount_yen),large_total_yen:sum(rows.filter(r=>r.amount_yen>=POLICY.largePaymentYen).map(r=>r.amount_yen))};
 };
 const before=build(base),after=build(target),comparable=before.monthly_yen!=null&&after.monthly_yen!=null,delta=comparable?after.monthly_yen-before.monthly_yen:null;
 const groups=before.groups.map((b,i)=>{const t=after.groups[i];return {key:b.key,label:b.label,base:b,target:t,delta_yen:comparable?t.monthly_yen-b.monthly_yen:null};}).filter(g=>g.base.count||g.target.count).sort((a,b)=>(b.delta_yen??b.target.total_yen)-(a.delta_yen??a.target.total_yen));
 const advice=[];
 if(comparable&&before.monthly.length===12&&before.months[0].endsWith('-01')){
  const first=Math.round(sum(before.monthly.slice(0,6).map(r=>r.amount_yen))/6),second=Math.round(sum(before.monthly.slice(6).map(r=>r.amount_yen))/6);
  if(Math.abs(second-first)>=POLICY.halfYearChangeHintYen)advice.push({kind:'context',title:'比較元の年の中でも平均額に差があります',text:'前半は月平均'+money(first)+'、後半は'+money(second)+'です。「昔」が前半の暮らしを指す場合は、比較元を前半に切り替えて確認できます。生活水準の変化か大口支払の影響かは、内訳で確かめてください。',evidence:'earlier-half'});
 }
 if(!comparable)advice.push({kind:'attention',title:'取込記録のない月があるため、差の判定を保留',text:'空白月を支出0円として平均へ含めません。期間を変えるか、過去の原本を確認してください。',evidence:'coverage'});
 if(comparable)for(const g of groups.filter(g=>g.delta_yen>0).slice(0,POLICY.increaseHintCount)){
  const sample=g.target.details[0],big=g.target.details.some(r=>r.amount_yen>=POLICY.largePaymentYen);
  const utilityNote=g.key==='utilities'?['電気','ガス','水道'].map(type=>type+'の記録 '+g.base.utility_months[type]+'/'+before.month_count+'か月 → '+g.target.utility_months[type]+'/'+after.month_count+'か月').join('、')+'。支払方法・取得範囲の違いも確認してください。使用量と単価のどちらが増えたかは、明細だけでは判別できません。':'';
  advice.push({kind:'increase',group:g.key,title:g.label+'は記録上、月平均 '+money(g.delta_yen)+'増加',text:utilityNote||(big?'10万円以上の支払を含みます。毎月の費用か臨時の支払か、内訳を確認してください。':g.target.active_months>1?'比較先の'+after.month_count+'か月中'+g.target.active_months+'か月に支払があります。回数・金額・契約の変化を確認できます。':'支払は一部の月に集中しています。毎月この金額が増えたとは断定できません。')+(g.key==='services'?'家計用と仕事用を分け、重複する契約がないか確認する候補です。':''),sample:sample?{date:sample.date,label:sample.label,amount_yen:sample.amount_yen}:null,evidence:g.key});
 }
 if(before.large_payments.length||after.large_payments.length)advice.push({kind:'context',title:'大口支払が平均を押し上げていないか確認',text:'10万円以上の支払は、比較元'+before.large_payments.length+'件・'+money(before.large_total_yen)+'、比較先'+after.large_payments.length+'件・'+money(after.large_total_yen)+'です。大口支払を自動で「単発」と決めたり、平均から除いたりはしていません。',evidence:'large'});
 if(scope==='all')advice.push({kind:'context',title:'ホームの支出には事業費や返済も含まれます',text:'「分類できた家計の消費」へ切り替えると、事業費・ローン返済・社会保険等を除いた範囲で比較できます。家計か未判定の支出も除くため、家計全体の確定額ではありません。',evidence:'scope'});
 if(comparable&&delta<=0)advice.unshift({kind:'context',title:delta===0?'選択した期間の月平均は同じです':'選択した期間の月平均は減っています',text:'特定の月の印象と、通年・複数月の平均は異なる場合があります。比較元を前半・後半へ切り替えて確認できます。',evidence:'coverage'});
 if(comparable&&sum(groups.map(g=>g.delta_yen))!==delta)throw Error('増減の内訳と合計が一致しません');
 return {base:before,target:after,scope,comparable,delta_yen:delta,delta_percent:comparable&&before.monthly_yen>0?Math.round(delta/before.monthly_yen*1000)/10:null,groups,advice};
}
export function householdAnalysis(db,query={},today=japanToday()) {
 const current=today.slice(0,7),anchor=query.month||current;
 if(!monthOK(anchor))throw Error('比較の基準月を確認してください');
 const years=db.prepare("SELECT CAST(substr(occurred_on,1,4) AS INTEGER) year FROM source_transactions WHERE occurred_on<=? UNION SELECT CAST(substr(occurred_on,1,4) AS INTEGER) year FROM journal_entries WHERE status='posted' AND occurred_on<=? ORDER BY year").all(today,today).map(r=>r.year);
 const baseMode=query.base_mode||(query.base_year?'year':'previous'),baseYear=Number(query.base_year||(Number(current.slice(0,4))-1)),part=query.base_part||'all',targetKind=query.target||'recent12',scope=query.scope||'all',utilities=query.utilities||'sources';
 if(!['previous','year'].includes(baseMode)||!Number.isInteger(baseYear)||baseYear<1900||baseYear>2199||!['all','first','second'].includes(part)||!['recent12','recent6','year','selected'].includes(targetKind)||!['all','consumption'].includes(scope)||!['journal','sources'].includes(utilities))throw Error('比較する期間・範囲を確認してください');
 const revision=dataRevision(db),key=JSON.stringify([revision,today,anchor,baseMode,baseYear,part,targetKind,scope,utilities]);
 if(!cache.has(db))cache.set(db,new Map());const saved=cache.get(db);if(saved.has(key))return saved.get(key);
 const last=anchor<current?anchor:shift(current,-1);
 const targetMonths=targetKind==='selected'?[anchor>current?current:anchor]:targetKind==='year'?monthsIn(last.slice(0,4)+'-01',last):monthsIn(shift(last,targetKind==='recent6'?-5:-11),last);
 const baseMonths=baseMode==='previous'?targetMonths.map(m=>shift(m,-12)):monthsIn(baseYear+(part==='second'?'-07':'-01'),baseYear+(part==='first'?'-06':'-12'));
 const priorMonth=shift(current,-12),priorCutoff=baseMode==='previous'&&targetKind==='selected'&&targetMonths.includes(current)&&today<endOf(current)?priorMonth+'-'+String(Math.min(Number(today.slice(8)),Number(endOf(priorMonth).slice(8)))).padStart(2,'0'):null;
 const yearData=new Map();
 for(const year of new Set([...baseMonths,...targetMonths].map(m=>Number(m.slice(0,4))))){
  const asOf=year+'-12-31'<today?year+'-12-31':today,input=newPlannerInput(year,asOf),actuals=plannerActuals(db,year,asOf),evidence=spendingSourceEvidence(db,{input,actuals}),sourceMap=new Map(actuals.sources.map(r=>[r.id,r]));
  yearData.set(year,{input,actuals,evidence,sourceMap,investmentMap:investmentReceiptMap(db,actuals.sources,evidence)});
 }
 // Reuse the home's investment recovery exclusions when assessing cash income.
 const inv=dashboardInvestments(db,[],{parts:[]},{month:anchor,as_of:today});
 if(inv.balances.length)inv.capital=investmentCapital(db,inv,visibleTransactions(db,'1900-01-01',inv.valuation_date));
 const period=(months,cutoff=today)=>{
  const rows=[],observed=[],providers=new Set(),pendingIds=new Set(),classificationWarnings=new Set(),incomeRows=[],excludedIncome=[],incomeMonthly=[],classification={household_yen:0,business_yen:0,excluded_yen:0,unknown_yen:0};
  for(const month of months){const y=yearData.get(Number(month.slice(0,4))),date=endOf(month)<cutoff?endOf(month):cutoff;
   const origins=db.prepare('SELECT source,COUNT(*) n FROM source_transactions WHERE occurred_on BETWEEN ? AND ? GROUP BY source').all(month+'-01',date);if(origins.length)observed.push(month);for(const p of origins)providers.add(p.source);
   const budget=dashboardBudget(y.input,y.actuals.sources,y.evidence,{month,as_of:date,investment_receipts:y.investmentMap}),indicators=dashboardIndicators(budget,y.input,y.actuals.sources,y.evidence);
   const income=dashboardIncome(db,{month,as_of:date,budget,receivables:y.actuals.receivable_projection,investments:inv,investment_receipts:{all:[...y.investmentMap.values()]}},y.input,y.actuals.sources,y.evidence);
   incomeRows.push(...income.rows);excludedIncome.push(...income.excluded);incomeMonthly.push({month,amount_yen:income.total_yen});
   for(const r of indicators.rows)for(const k of Object.keys(classification))classification[k]+=r[k]||0;
   for(const r of indicators.rows){const s=y.sourceMap.get(r.source_id),e=y.evidence.get(r.source_id),g=groupFor(r,s,e);if(e?.classification_conflict)classificationWarnings.add(r.source_id);
    rows.push({source_id:r.source_id,date:r.date,label:r.label,amount_yen:r.amount_yen,household_yen:r.household_yen,group:g.key,group_basis:g.basis,utility_kind:g.utility_kind||null,classification:r.classification,classification_basis:r.classification_basis,original_amount_yen:r.amount_yen,category:s?.category||'',provider:s?.source||'',classification_conflict:!!e?.classification_conflict,source_url:'/?month='+r.date.slice(0,7)+'&source_id='+r.source_id});
   }
   for(const r of y.actuals.sources)if(r.occurred_on.startsWith(month)&&['pending','changed'].includes(r.remote_state))pendingIds.add(r.id);
  }
  const from=months[0]+'-01',to=endOf(months.at(-1))<cutoff?endOf(months.at(-1)):cutoff,allSources=[...yearData.values()].flatMap(y=>y.actuals.sources).filter(s=>s.occurred_on>=from&&s.occurred_on<=to),allEvidence=new Map([...yearData.values()].flatMap(y=>[...y.evidence]));
  const incomeMissing=months.filter(m=>!observed.includes(m)),utilityAudit=utilityJournalAudit(db,{from,to,rows,sources:allSources,evidence:allEvidence}),homeTotal=sum(rows.map(r=>r.amount_yen));
  if(utilities==='journal'){rows.push(...utilityAudit.supplements);classification.unknown_yen+=utilityAudit.supplement_yen;if(utilityAudit.supplement_count)providers.add('moneyforward-journal');for(const r of utilityAudit.supplements){const month=r.date.slice(0,7);if(!observed.includes(month))observed.push(month);}}
  const incomeTotal=sum(incomeRows.map(r=>r.amount_yen)),total=sum(rows.map(r=>r.amount_yen));
  const financialMonths=incomeMonthly.map(m=>({...m,spending_yen:sum(rows.filter(r=>r.date.startsWith(m.month)).map(r=>r.amount_yen))})).map(m=>({...m,net_yen:m.amount_yen-m.spending_yen}));
  const income={total_yen:incomeTotal,temporary_yen:sum(incomeRows.filter(r=>['insurance','temporary'].includes(r.kind)).map(r=>r.amount_yen)),unknown_yen:sum(incomeRows.filter(r=>r.kind==='other').map(r=>r.amount_yen)),rows:incomeRows,excluded:excludedIncome,monthly:financialMonths,missing_months:incomeMissing,net_yen:incomeTotal-total,home_net_yen:incomeTotal-homeTotal,monthly_yen:Math.round(incomeTotal/months.length),net_monthly_yen:Math.round((incomeTotal-total)/months.length),deficit_months:financialMonths.filter(m=>m.net_yen<0).length};
  return {from:months[0],to:months.at(-1),as_of:to,label:label(months[0])+(months.length>1?'〜'+label(months.at(-1)):''),months,observed_months:observed.sort(),partial_months:months.filter(m=>m===cutoff.slice(0,7)&&cutoff<endOf(m)),providers:[...providers],pending_count:pendingIds.size,classification_conflicts:classificationWarnings.size,rows,utility_audit:utilityAudit,home_total_yen:homeTotal,classification,income};
 };
 const result=compareHouseholdPeriods(period(baseMonths,priorCutoff||today),period(targetMonths),{scope});
 if(baseMode==='previous')result.advice=result.advice.filter(a=>a.evidence!=='earlier-half');
 const warnings=[];
 if(result.base.partial_months.length||result.target.partial_months.length)warnings.push('途中の月を含む実績比較です。月末までの金額を推計していません。');
 if(baseMonths.some(m=>targetMonths.includes(m)))warnings.push('比較元と比較先に重なる月があります。');
 if(result.base.providers.join(',')!==result.target.providers.join(','))warnings.push('期間によって取得元・連携口座が異なります。取込記録がある月でも、全口座を取得できた保証ではありません。');
 if(result.base.pending_count+result.target.pending_count)warnings.push('照合待ちの明細は、ホームと同じく支出へ加えていません。');
 if(result.base.utility_audit.supplement_count+result.target.utility_audit.supplement_count)warnings.push(utilities==='journal'?'取込明細にない光熱費を、MFの確定仕訳からこの分析だけに補完しています。ホームとの差と原本を「光熱費の原本確認」で確認できます。':'MF確定仕訳にだけある光熱費があります。補完を外しているため、支出の比較には含みません。');
 if(result.base.utility_audit.review_count+result.target.utility_audit.review_count)warnings.push('光熱費の対応を確定できない仕訳は、二重加算を避けて補完を保留しています。');
 const state={...result,revision,today,anchor_month:anchor,options:{years,base_mode:baseMode,base_year:baseMode==='previous'?Number(baseMonths[0].slice(0,4)):baseYear,base_part:part,target:targetKind,scope,utilities},warnings,scope_note:scope==='all'?'生活・事業の利用日ベースの支出です。返済・社会保険等を含み、積立・証券入金・カード引落・投資の受取は再加算しません。'+(utilities==='journal'?'明細で欠けた光熱費だけMF確定仕訳から補完します。':'ホームと同じ取込明細の範囲です。'):'判別できた家計の消費だけの参考比較です。事業・返済・社会保険等・用途未判定を除きます。仕訳補完分も家計・事業の配分が未判定のため除きます。',notes:['前年同期は比較先の各月を12か月前へ移した期間です。途中月だけを比べる場合も、前年を同じ日までにそろえます。','値上がり・使用量・購入回数のどれが原因かは、金額の履歴だけでは断定できません。','比較元・比較先とも同じ計算処理を使用し、現在の予算や事業割合を過去へ当てはめていません。','光熱費は日付・金額・内容まで明細と照合。計上済みの支払や年末の家事按分仕訳を二重に加算しません。補完は分析表示だけで、帳簿やホームの金額を書き換えません。','内訳は記録済みの摘要・分類・購入内容・保存タグによる参照用の分類です。元明細・仕訳は変更しません。','収支は生活・事業の実入金と利用日支出の比較です。税務上の所得や銀行残高ではありません。売掛の未入金、借入、投資回収、口座振替は入金収入へ加えません。','月平均の内訳は、合計と一致するよう1円単位で端数を調整しています。返金は差し引きます。']};
 saved.set(key,state);while(saved.size>6)saved.delete(saved.keys().next().value);return state;
}
export function householdSummary(db,query={},today=japanToday()){
 const a=householdAnalysis(db,{month:query.month,target:'recent12'},today),p=a.target;
 return {revision:a.revision,month:a.anchor_month,period:p.label,monthly_yen:p.monthly_yen,base_mode:a.options.base_mode,base_period:a.base.label,base_year:a.options.base_year,base_monthly_yen:a.base.monthly_yen,delta_yen:a.delta_yen,net_yen:p.missing_months.length||p.income.missing_months.length?null:p.income.net_yen,income_yen:p.income.total_yen,spent_yen:p.total_yen,deficit_months:p.income.deficit_months,month_count:p.month_count,supplement_yen:a.options.utilities==='journal'?p.utility_audit.supplement_yen:0,base_supplement_yen:a.options.utilities==='journal'?a.base.utility_audit.supplement_yen:0,unapplied_utility_candidates_yen:a.options.utilities==='sources'?p.utility_audit.supplement_yen:0,url:'/household-analysis?month='+a.anchor_month+'&base_mode=previous&target=recent12'};
}
