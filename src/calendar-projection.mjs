// Calendar amounts use the same bank/cash settlement events as the dashboard.
// Source inclusion is a separate concept: a card purchase may be valid evidence
// for spending while contributing zero to the bank/cash calendar.
export function projectCalendarRows(rows,budget){
  const events=new Map();for(const e of budget.cash_events)events.set(e.source_id,(events.get(e.source_id)||0)+e.amount);
  const roles=new Map(budget.cash_evidence.map(r=>[r.source_id,r.role]));
  const spending=new Map(budget.expenses.map(r=>[r.source_id,r]));
  const investments=new Map();for(const e of budget.cash_events)if(e.kind==='investment_transfers'&&e.amount<0)investments.set(e.source_id,(investments.get(e.source_id)||0)-e.amount);
  return rows.map(r=>{const expense=spending.get(r.id),cash=events.has(r.id),investment=investments.get(r.id)||0,destination=investment?r.cash_purpose?.destination||'投資先':null,reason=investment?'銀行から'+destination+'へ移した投資資金です。生活費の支出ではなく、銀行・現金の増減の内訳です':expense?expense.kind==='card'?expense.amount_yen<0?'カード返金を使った額から差し引きます。銀行・現金の増減は銀行明細で反映します':'カードを使った日の支出です。銀行・現金の増減は銀行引落日に反映します':'使った額と、銀行・現金の増減をそれぞれ計上します':cash&&r.amount_yen>0?'銀行・現金への入金です。売上・保険金などの内訳は収入の根拠から確認できます':cash&&/カード引落/.test(roles.get(r.id)||'')?'カードの銀行引落です。利用日の支出へ重ねて加算しません':cash?'積立・納税等による銀行・現金の増減です。生活・事業の使った額とは別枠です':roles.get(r.id)||'集計対象外・照合待ち、または集計日より後の明細';return {...r,calendar_included:cash,calendar_amount_yen:events.get(r.id)||0,calendar_spending_included:!!expense,calendar_spending_yen:expense?.amount_yen||0,calendar_investment_transfer_yen:investment,calendar_investment_destination:destination,calendar_activity_reason:reason,calendar_reason:cash?'銀行・現金の増減。購入内容・カード利用を重ねて加算しません':roles.get(r.id)||'集計対象外・照合待ち、または集計日より後の明細'};});
}
export const calendarTotal=rows=>rows.reduce((n,r)=>n+(r.calendar_amount_yen||0),0);
export const calendarSpendingTotal=rows=>rows.reduce((n,r)=>n+(r.calendar_spending_yen||0),0);
export const calendarInvestmentTotal=rows=>rows.reduce((n,r)=>n+(r.calendar_investment_transfer_yen||0),0);
