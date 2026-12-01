import {hasPaymentSchedule,paymentDate} from '../public/payment-schedule.js';
import {forecastCash} from './planner-cash.mjs';
import {genericDebit} from './planner-spending-evidence.mjs';
import {matchSpendingItems,spendingNorm} from './spending-match.mjs';

const sum=rows=>rows.reduce((n,r)=>n+r,0);
const services=[[/OPENAI|CHATGPT/i,'OpenAI / ChatGPT'],[/ANTHROPIC|CLAUDE/i,'Anthropic / Claude'],[/CURSOR|ANYSPHERE/i,'Cursor'],[/GEMINI|GOOGLE.*AI/i,'Google AI'],[/GITHUB.*COPILOT/i,'GitHub Copilot'],[/AWS|AMAZON WEB SERVICES/i,'AWS'],[/ADOBE|CREATIVE CLOUD/i,'Adobe'],[/CHATWORK|KUBELL/i,'Chatwork'],[/マネーフォワード|MONEYFORWARD/i,'マネーフォワード']];
const labelFor=s=>services.find(([p])=>p.test(String(s).normalize('NFKC')))?.[1];
const protectedCost=s=>/ローン|返済|利息|年金|保険|共済|納税|税金|税・|固定資産税|自動車税/.test(s);

// The comparison budget is the registered payment schedule before actual-month
// replacements. A forecast that already contains actuals is not its own baseline.
export function scheduledBudget(items,year){
  const payments=[];
  for(const item of items.filter(i=>i.kind==='expense')){
    if(item.monthly_yen==null||item.monthly_yen>0&&!hasPaymentSchedule(item)){payments.push({item_key:item.key,missing:true,label:item.label});continue;}
    if(item.monthly_yen===0&&!hasPaymentSchedule(item))continue;
    const amounts=Array.from({length:12},(_,i)=>{const month=`${year}-${String(i+1).padStart(2,'0')}`;return (!item.start_date||month>=item.start_date.slice(0,7))&&(!item.end_date||month<=item.end_date.slice(0,7))?item.monthly_yen:0;});
    const annual=sum(amounts);let allocated=0;
    item.months.forEach((m,i)=>{const amount=item.months.length===12?amounts[m-1]:i===item.months.length-1?annual-allocated:Math.round(annual/item.months.length);allocated+=amount;const date=paymentDate(year,m,item.lag,item.day);payments.push({date,amount,item_key:item.key});});
  }return payments;
}
const matches=(item,source,evidence)=>matchSpendingItems([item],source,evidence).length>0;
export function spendingAssignments(sources,items,sourceEvidence=new Map()){
  const assignments=new Map(sources.map(s=>[s.id,matchSpendingItems(items,s,sourceEvidence.get(s.id))]));
  // Another date’s classified row is not an explicit rule for this payment.
  return assignments;
}
export function spendingReview(scenario,sourceEvidence=new Map()){
  const {input:x,actuals:a,result:r}=scenario,sources=a.sources||[],sourceMap=new Map(sources.map(s=>[s.id,s]));
  const purpose=new Map();for(const source of sources){const e=sourceEvidence.get(source.id);if(source.amount_yen<0&&e?.semantic_tags?.some(t=>/ideco|NISA|小規模企業共済/i.test(t.tag)))purpose.set(source.id,'savings');else if(e?.payment_nature==='purchase')purpose.set(source.id,'cost');}
  const cash=forecastCash(sources,x.actual_receipts||[],{purposeBySourceId:purpose}),roleMap=new Map(cash.evidence.map(s=>[s.source_id,s.role]));
  const actual=cash.events.filter(e=>e.kind==='cost'&&e.date<=x.as_of&&e.date.startsWith(x.year+'-'));
  const items=x.items.filter(i=>i.kind==='expense'),scheduled=scheduledBudget(items,x.year);
  const assignments=spendingAssignments(sources,items,sourceEvidence);
  const detail=(s,kind='cash')=>({date:s.occurred_on,label:s.description,account:s.source_account,amount_yen:-s.amount_yen,source_id:s.id,match_basis:assignments.get(s.id)?.[0]?.basis||'使途未分類',source_url:assignments.get(s.id)?.[0]?.source_url,source_evidence:sourceEvidence.get(s.id)||null,kind});
  const cardSources=sources.filter(s=>s.occurred_on<=x.as_of&&s.occurred_on.startsWith(x.year+'-')&&s.included_in_total&&s.budget_eligible!==false&&/カード利用明細/.test(roleMap.get(s.id)||''));
  const yearCash=new Map(items.map(i=>[i.key,actual.filter(e=>assignments.get(e.source_id)?.length===1&&assignments.get(e.source_id)[0].item.key===i.key).map(e=>detail(sourceMap.get(e.source_id)))]));
  const yearCards=new Map(items.map(i=>[i.key,cardSources.filter(s=>assignments.get(s.id)?.length===1&&assignments.get(s.id)[0].item.key===i.key).map(s=>detail(s,'card'))]));
  const complete=Array.from({length:12},(_,i)=>`${x.year}-${String(i+1).padStart(2,'0')}`).filter(m=>new Date(Date.parse(m+'-01T00:00:00Z')).getUTCFullYear()===x.year&&new Date(Date.UTC(x.year,Number(m.slice(5)),1)).toISOString().slice(0,10)<=x.as_of);
  const available=complete.filter(m=>sources.some(s=>s.occurred_on.startsWith(m))),missing=complete.filter(m=>!available.includes(m));
  const periods=available.length?[{key:'recent',label:`直近${Math.min(3,available.length)}か月の月平均（${available.slice(-3).map(m=>Number(m.slice(5))).join('・')}月）`,months:available.slice(-3)},{key:'year',label:'年初からの月平均（終了した月のみ）',months:available},...available.map(m=>({key:m,label:`${x.year}年${Number(m.slice(5))}月`,months:[m]}))]:[];
  const currentMonth=x.as_of.slice(0,7),currentAvailable=currentMonth.startsWith(x.year+'-');
  if(currentAvailable)periods.push({key:currentMonth,label:`${x.year}年${Number(currentMonth.slice(5))}月（${Number(x.as_of.slice(8))}日まで・当月）`,months:[currentMonth]});
  const reports={};
  for(const period of periods){
    const months=new Set(period.months),count=months.size,selected=actual.filter(e=>months.has(e.date.slice(0,7))),rows=new Map();
    const cost=sum(selected.map(e=>-e.amount)),budgetMissing=scheduled.filter(p=>p.missing).map(p=>p.label);
    for(const item of items){const payments=scheduled.filter(p=>p.item_key===item.key),amount=sum(payments.filter(p=>p.date&&months.has(p.date.slice(0,7))).map(p=>p.amount));rows.set(item.key,{key:item.key,label:item.label,budget_yen:payments.some(p=>p.missing)?null:amount,actual_yen:null,details:[],protected:protectedCost(item.label),type:'budget',item_key:item.key});}
    for(const e of selected){const source=sourceMap.get(e.source_id),evidence=sourceEvidence.get(e.source_id)||(genericDebit(e.label)?{source_id:e.source_id,usage_unconfirmed:true,display_label:'店舗・商品名不明',records:[]}:null),unconfirmed=evidence?.usage_unconfirmed,candidates=assignments.get(e.source_id)||[],matched=candidates.length===1?candidates[0].item:null;
      const settlement=/カード引落/.test(roleMap.get(e.source_id)||''),category=source?.category?.split(' / ').filter(Boolean).join(' / '),label=settlement?'カード引落（利用内訳は下の別表）':unconfirmed?evidence.memo||'デビット支払（使途の分類を確認）':candidates.length>1?'予算との対応が複数ある支払':category||e.label;
      const key=matched?.key||'unmatched:'+label;if(!rows.has(key))rows.set(key,{key,label,budget_yen:null,actual_yen:null,details:[],protected:settlement||protectedCost(label),type:settlement?'settlement':'unmatched'});
      const row=rows.get(key);row.actual_yen=(row.actual_yen||0)-e.amount;row.usage_unconfirmed||=Boolean(unconfirmed&&!matched);row.details.push({...detail(source),source_evidence:evidence||null,match_basis:matched?candidates[0].basis:'予算項目を特定できない支払'});
    }
    const categories=[...rows.values()].map(row=>{const refs=(yearCards.get(row.item_key)||[]).filter(d=>months.has(d.date.slice(0,7)));return {...row,card_usage_yen:refs.length?sum(refs.map(d=>d.amount_yen)):null,card_usage_monthly_yen:refs.length?Math.round(sum(refs.map(d=>d.amount_yen))/count):null,card_usage_details:refs,actual_monthly_yen:row.actual_yen==null?null:Math.round(row.actual_yen/count),budget_monthly_yen:row.budget_yen==null?null:Math.round(row.budget_yen/count),difference_yen:row.actual_yen==null||row.budget_yen==null?null:Math.round((row.actual_yen-row.budget_yen)/count),merchant_groups:[...Map.groupBy(row.details,d=>d.source_evidence?.display_label||d.label)].map(([label,details])=>({label,total_yen:sum(details.map(d=>d.amount_yen)),count:details.length,source_ids:details.map(d=>d.source_id),from_memo:details.some(d=>d.source_evidence?.memo)})).sort((a,b)=>b.total_yen-a.total_yen),classification_conflicts:row.details.filter(d=>d.source_evidence?.classification_conflict).length};}).sort((a,b)=>(b.actual_yen??-1)-(a.actual_yen??-1));
    const budgetKnown=sum(scheduled.filter(p=>p.date&&months.has(p.date.slice(0,7))).map(p=>p.amount));
    // Purchase references are displayed separately; they are never added to the
    // bank-settlement total and never used to rewrite the saved forecast.
    const serviceMap=new Map();
    for(const s of sources.filter(s=>months.has(s.occurred_on.slice(0,7))&&s.occurred_on<=x.as_of&&s.included_in_total&&s.budget_eligible!==false&&s.amount_yen!==0&&/カード利用明細/.test(roleMap.get(s.id)||''))){
      const label=labelFor(s.description)||s.description,key='service:'+label;if(!serviceMap.has(key))serviceMap.set(key,{key,label,amount_yen:0,details:[],known_service:Boolean(labelFor(s.description))});
      const group=serviceMap.get(key);group.amount_yen-=s.amount_yen;group.details.push({date:s.occurred_on,label:s.description,account:s.source_account,amount_yen:-s.amount_yen,source_id:s.id,source_evidence:sourceEvidence.get(s.id)||null});
    }
    const serviceRows=[...serviceMap.values()].filter(g=>g.amount_yen>0).map(g=>({...g,monthly_yen:Math.round(g.amount_yen/count),months_used:new Set(g.details.filter(d=>d.amount_yen>0).map(d=>d.date.slice(0,7))).size,budget_candidates:items.filter(i=>g.details.some(d=>matches(i,sourceMap.get(d.source_id),sourceEvidence.get(d.source_id)))).map(i=>i.label)})).sort((a,b)=>b.amount_yen-a.amount_yen);
    const daysTotal=new Date(Date.UTC(x.year,Number(currentMonth.slice(5)),0)).getUTCDate(),daysElapsed=Number(x.as_of.slice(8)),daysRemaining=daysTotal-daysElapsed;
    const current=period.key===currentMonth?{as_of:x.as_of,days_elapsed:daysElapsed,days_total:daysTotal,days_remaining:daysRemaining,source_count:sources.filter(s=>s.occurred_on.startsWith(currentMonth)&&s.occurred_on<=x.as_of&&s.included_in_total).length,remaining_budget_yen:budgetMissing.length?null:budgetKnown-cost,daily_budget_yen:budgetMissing.length||!daysRemaining?null:Math.floor(Math.max(0,budgetKnown-cost)/daysRemaining),month_end_pace_yen:Math.round(cost*daysTotal/daysElapsed)}:null;
    reports[period.key]={months:period.months,count,current,cost_yen:cost,monthly_cost_yen:Math.round(cost/count),budget_yen:budgetMissing.length?null:budgetKnown,budget_known_yen:budgetKnown,budget_missing:budgetMissing,monthly_budget_yen:budgetMissing.length?null:Math.round(budgetKnown/count),monthly_difference_yen:budgetMissing.length?null:Math.round((cost-budgetKnown)/count),categories,services:serviceRows,matched_yen:sum(categories.filter(c=>c.type==='budget').map(c=>c.actual_yen||0)),unmatched_yen:sum(categories.filter(c=>c.type!=='budget').map(c=>c.actual_yen||0)),monthly:period.months.map(month=>{
      const previous=new Date(Date.UTC(x.year,Number(month.slice(5))-2,1)).toISOString().slice(0,7);
      const parts=items.map(item=>{const scheduledItem=scheduled.filter(p=>p.item_key===item.key&&p.date),amount=sum(scheduledItem.filter(p=>p.date.startsWith(month)).map(p=>p.amount)),prior=sum(scheduledItem.filter(p=>p.date.startsWith(previous)).map(p=>p.amount)),allCash=yearCash.get(item.key)||[],allCards=yearCards.get(item.key)||[],payments=allCash.filter(d=>d.date.startsWith(month)),usage=allCards.filter(d=>d.date.startsWith(month)),annual=sum(scheduledItem.map(p=>p.amount));
        const separate=cash.events.filter(e=>e.kind==='savings'&&e.date.startsWith(month)&&/国民年金/.test(item.label)&&/国民年金|コクミンネンキン/.test(e.label)).map(e=>detail(sourceMap.get(e.source_id),'savings'));
        const ambiguous=[...actual.filter(e=>e.date.startsWith(month)).map(e=>sourceMap.get(e.source_id)),...cardSources.filter(s=>s.occurred_on.startsWith(month))].filter(s=>assignments.get(s.id)?.length>1&&assignments.get(s.id).some(a=>a.item.key===item.key)||sourceEvidence.get(s.id)?.pension_unresolved&&/国民年金/.test(item.label)).map(s=>detail(s,'candidate'));
        const yearDetails=[...allCash,...allCards].sort((a,b)=>a.date.localeCompare(b.date)),other=yearDetails.filter(d=>!d.date.startsWith(month)),yearAmount=sum(yearDetails.map(d=>d.amount_yen));
        let status=payments.length?'cash':usage.length?'card':ambiguous.length?'ambiguous':other.length?'other_month':separate.length?'savings':'not_found';
        const aligned=yearDetails.length===1&&annual>0&&Math.abs(yearAmount-annual)<=12;
        if(usage.length&&aligned)status='card_annual';else if(payments.length&&!amount&&aligned)status='schedule';
        return {key:item.key,label:item.label,amount_yen:amount,previous_yen:prior,change_yen:amount-prior,monthly_yen:item.monthly_yen,annual_scheduled_yen:annual,payment_months:item.months,confirmed:item.confirmed,day:item.day,lag:item.lag,actual_payments:payments,actual_matched_yen:payments.length?sum(payments.map(d=>d.amount_yen)):null,card_usage_yen:usage.length?sum(usage.map(d=>d.amount_yen)):null,card_payments:usage,other_payments:other,separate_payments:separate,ambiguous_payments:ambiguous,year_actual_yen:yearDetails.length?yearAmount:null,year_details:yearDetails,status,needs_attention:['not_found','savings','ambiguous'].includes(status)};});
      return {month,previous_month:previous,budget_yen:budgetMissing.length?null:sum(parts.map(p=>p.amount_yen)),actual_yen:sum(selected.filter(e=>e.date.startsWith(month)).map(e=>-e.amount)),budget_parts:parts.filter(p=>p.amount_yen||p.actual_matched_yen!=null||p.card_usage_yen!=null),budget_changes:parts.filter(p=>p.change_yen),separate_movements:cash.events.filter(e=>e.date.startsWith(month)&&['savings','tax_payments'].includes(e.kind)).map(e=>({...e,evidence:sourceEvidence.get(e.source_id)||null}))};
    })};
  }
  return {meta:{year:x.year,as_of:x.as_of,id:scenario.id||null,version:scenario.version||null,default_period:currentAvailable?currentMonth:available.at(-1)||null,actuals_mode:scenario.comparison_actuals_mode||'saved',missing_months:missing,pending_duplicates:a.pending_duplicates||0,source_count:sources.length},periods,reports,next_months:(r?.monthly||[]).filter(m=>m.label>x.as_of.slice(0,7)).map(m=>({month:m.label,receipts:m.receipts,cost:m.cost,savings:m.savings,taxes:m.tax_payments,other:m.other,family:m.family})),notes:['口座支払は銀行・現金・デビットの出金。カード利用額は別の参考内訳で、銀行のカード引落と二重に加算しません。','MFの保存タグ・口座・摘要、照合済みの商品メモなどを根拠に自動対応します。iDeCo等は生活費と分けて積立に表示します。','別月の支払、年額と同額の利用、今年該当する明細がない予算を区別します。該当なしは未払い・未使用を意味しません。','元明細・仕訳・保存済みの試算は書き換えません。最新試算では最新実績を使用し、保存版は当時の明細を保持します。']};
}
