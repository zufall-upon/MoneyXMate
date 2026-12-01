import {classifyInvestmentReceipt} from './investment-receipts.mjs';
import {crossFeedDuplicates} from './feed-duplicate-check.mjs';
const sum=rows=>rows.reduce((n,r)=>n+r,0);
export function dashboardChecks(state,sources){
  const b=state.budget,o=state.overview,checks=[],issues=[];
  const add=(key,label,ok,reason,source_id=null)=>{checks.push({key,label,status:ok?'passed':'failed',reason});if(!ok)issues.push({kind:key,severity:'error',source_id,date:state.as_of,label,amount_yen:null,reason,workspace_url:source_id?'/bookkeeping?source_id='+source_id:null});};
  const counted=[...b.expenses.map(r=>r.source_id),...o.income.rows.map(r=>r.source_id)],investment=new Set((state.investment_receipts?.rows||[]).map(r=>r.source_id));
  for(const s of sources)if(classifyInvestmentReceipt(s))investment.add(s.id);
  const mixed=counted.find(id=>investment.has(id));
  add('investment_isolation','投資の受取と生活費を分離',mixed===undefined,'配当・分配金・投資回収を生活費の収入や支出の返金へ含めません。混入した場合は元明細を確認してください',mixed);
  const allocated=o.additions.allocations.find(r=>investment.has(r.source_id)||!o.income.rows.some(s=>s.source_id===r.source_id&&s.eligible_extra));
  add('investment_budget_isolation','追加予算の入金根拠',!allocated,'追加予算は充当可能な実入金だけに対応させ、投資評価差額や投資の受取を充当しません',allocated?.source_id);
  add('future_income_isolation','予定された投資受取の分離',![...(o.future.receipts||[]),...(o.future.manual_income||[])].some(r=>r.cash_kind==='transfer'||classifyInvestmentReceipt({amount_yen:r.amount_yen,description:r.label})),'予定された配当・分配金・投資回収・口座振替も、生活費の収入見込みには加えません');
  const duplicate=counted.find((id,i)=>counted.indexOf(id)!==i);
  add('duplicate_counting','同じ明細の二重計上',duplicate===undefined,'生活費の収入・支出は同じ原明細を1回だけ計上します',duplicate);
  const pending=sources.find(s=>(!s.included_in_total||['pending','changed'].includes(s.remote_state)||s.status==='ignored')&&counted.includes(s.id));
  add('pending_counting','照合待ち・対象外の混入',!pending,'照合待ち・変更確認中・対象外の原明細は生活費の合計へ加えません',pending?.id);
  add('spending_total','支出の明細と合計',sum(b.expenses.map(r=>r.amount_yen))===b.spent_yen&&b.bank_spending_yen+b.card_usage_yen===b.spent_yen,'銀行・現金等とカード利用の明細合計が「使った額」に一致することを確認します');
  add('income_total','収入の明細と合計',sum(o.income.rows.map(r=>r.amount_yen))===o.income.total_yen&&sum(o.income.parts.map(r=>r.amount_yen))===o.income.total_yen,'生活費に採用した入金明細と内訳・収入合計が一致することを確認します');
  add('operating_net','生活費の差引収支',o.net_yen===o.income.total_yen-b.spent_yen,'差引収支 ＝ 生活・事業の入金 − 利用日で数えた支出');
  const c=o.comparison;
  add('budget_total','予算と固定費確保後の差',c.ordinary_yen==null?c.adjusted_yen==null&&c.after_fixed_yen==null:c.adjusted_yen===c.ordinary_yen+c.extra_yen&&(b.remaining_fixed_yen==null?c.after_fixed_yen==null:c.after_fixed_yen===c.adjusted_yen-b.spent_yen-b.remaining_fixed_yen),'固定費確保後の差 ＝ 通常予算 ＋ 有効な追加予算 − 使った額 − 残る固定費');
  const cash=o.cash_actual,ids=cash.rows.map(r=>r.source_id);
  const crossDuplicates=crossFeedDuplicates(sources,[...counted,...ids]);add('cross_feed_duplicate','別の取得元・別IDの二重計上',crossDuplicates.length===0,'実際に計上した明細を、金融口座・日付・金額・摘要でも独立に照合します',crossDuplicates[0]?.source_ids[0]);
  add('cash_total','口座の実入出金',new Set(ids).size===ids.length&&cash.net_yen===cash.incoming_yen-cash.outgoing_yen&&cash.net_yen===sum(cash.rows.map(r=>r.amount)),'口座の実入出金は投資・積立・カード引落を含み、明細合計と差額を照合します');
  add('forecast_total','月末の収支と予算差',Object.values(o.forecasts).every(f=>(f.net_yen==null||f.net_yen===f.income_yen-f.spending_yen)&&(f.budget_gap_yen==null||f.budget_gap_yen===c.adjusted_yen-f.spending_yen)),'それぞれの月末予測について、収支・支出・予算差が一致することを確認します');
  const represented=new Set([...counted,...cash.rows.map(r=>r.source_id)]),missing=sources.find(s=>s.occurred_on.startsWith(state.month)&&s.occurred_on<=state.as_of&&s.included_in_total&&s.amount_yen<0&&!represented.has(s.id)&&!s.source_transfer&&!/振替|通販|カード|対象外|集約/.test(b.excluded.find(r=>r.source_id===s.id)?.reason+' '+b.excluded.find(r=>r.source_id===s.id)?.role));
  add('source_coverage','集計対象の支払漏れ',!missing,'集計対象の支払に、支出・積立・投資・納税・カード引落・明示された除外理由のいずれかがあることを確認します',missing?.id);
  if(state.calendar){
    const calendar=state.calendar.rows,net=sum(calendar.map(r=>r.calendar_amount_yen||0));
    add('calendar_cash_total','カレンダーと口座実入出金の一致',net===state.calendar.net_yen&&net===o.cash_actual.net_yen,'カレンダーの月合計は、ホームの銀行・現金等の実入出金と同じ金額を使用します');
    const sourceMap=new Map(sources.map(r=>[r.id,r])),missingSettlement=b.cash_evidence.filter(r=>r.role==='カード引落支払'&&r.date.startsWith(state.month)&&r.date<=state.as_of).find(r=>{const s=sourceMap.get(r.source_id);return s&&s.status!=='ignored'&&!['pending','changed'].includes(s.remote_state)&&['moneytree-mcp','moneyforward-direct'].includes(s.source)&&(s.included_in_total||s.source_transfer===true)&&!calendar.some(c=>c.id===s.id&&c.calendar_included&&c.calendar_amount_yen===s.amount_yen);});
    add('card_settlement_cash','銀行カード引落の口座計上漏れ',!missingSettlement,'銀行原本のカード引落は、MFで振替扱いでも口座出金に反映します。利用日の支出へは重ねません',missingSettlement?.source_id);
    const spending=sum(calendar.map(r=>r.calendar_spending_yen||0)),ids=calendar.filter(r=>r.calendar_spending_included).map(r=>r.id);
    add('calendar_spending_total','カレンダーと利用日の支出の一致',spending===b.spent_yen&&spending===state.calendar.spending_yen&&new Set(ids).size===ids.length&&ids.length===b.expenses.length&&calendar.every(r=>r.calendar_spending_included===b.expenses.some(e=>e.source_id===r.id)&&(r.calendar_spending_yen||0)===(b.expenses.find(e=>e.source_id===r.id)?.amount_yen||0)),'カード利用日の支出・返金をホームの使った額と照合します。銀行引落、積立・証券入金、商品行を支出へ再加算しません');
    const transfers=new Map();for(const e of b.cash_events)if(e.kind==='investment_transfers'&&e.amount<0&&e.date.startsWith(state.month)&&e.date<=state.as_of)transfers.set(e.source_id,(transfers.get(e.source_id)||0)-e.amount);
    add('calendar_investment_transfers','投資への振替を支出と分離',sum(calendar.map(r=>r.calendar_investment_transfer_yen||0))===state.calendar.investment_transfer_yen&&state.calendar.investment_transfer_yen===sum([...transfers.values()])&&calendar.every(r=>{const value=r.calendar_investment_transfer_yen||0;return value===(transfers.get(r.id)||0)&&(!value||r.calendar_spending_yen===0&&r.calendar_amount_yen===-value&&r.amount_yen===-value);}), '確認済みの投資への入金は、銀行・現金の減少の内訳として表示します。生活費の支出・利益・配当を振替額へ重ねません');
    const marketplace=calendar.find(r=>(r.cash_account_type==='marketplace'||/Amazon\.co\.jp|楽天市場|Yahoo!ショッピング|ASKUL/i.test(r.source_account))&&(r.calendar_included||r.calendar_amount_yen!==0));
    add('calendar_purchase_isolation','商品明細をカレンダーへ二重加算しない',!marketplace,'通販の商品行は決済の内訳として扱い、銀行・現金等の入出金へ再加算しません',marketplace?.id);
    const use=new Set(),calIds=new Set(calendar.filter(r=>r.calendar_included).map(r=>r.id));let bad;
    for(const r of sources.filter(r=>r.purchase_projection)){
      const p=r.purchase_projection;
      if(-sum(p.components.map(c=>c.amount_yen))!==-r.amount_yen)bad??=r.id;
      for(const c of p.components){if(use.has(c.source_id)||counted.includes(c.source_id)||calIds.has(c.source_id))bad??=c.source_id;use.add(c.source_id);}
    }
    add('purchase_payment_partition','別IDの商品と決済の重複・内訳照合',bad===undefined,'一意に対応した商品・値引き・充当の合計が決済額に一致し、同じ商品を複数の支払やカレンダーへ重ねていないことを確認します',bad);
  }
  return {checks,issues,passed:checks.filter(c=>c.status==='passed').length,failed:issues.length};
}
