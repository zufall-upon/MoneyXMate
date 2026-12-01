import {visibleTransactions} from './me-reconciliation.mjs';
import {plannerActuals,plannerScenario} from './planner.mjs';
import {newPlannerInput} from './planner-model.mjs';
import {spendingSourceEvidence} from './planner-spending-evidence.mjs';
import {investmentReceiptMap} from './investment-receipts.mjs';
import {dashboardBudget,japanToday} from './dashboard.mjs';
import {projectCalendarRows} from './calendar-projection.mjs';
export function calendarTransactions(db,from,to,today=japanToday()){
  const rows=visibleTransactions(db,from,to),years=[...new Set(rows.map(r=>Number(r.occurred_on.slice(0,4))))],projected=new Map();
  for(const year of years){
    const asOf=today<year+'-12-31'?today:year+'-12-31',saved=db.prepare('SELECT id FROM planner_scenarios WHERE year=? ORDER BY updated_at DESC,id DESC LIMIT 1').get(year),plan=saved?plannerScenario(db,saved.id):{input:newPlannerInput(year,asOf)},input={...plan.input,as_of:asOf},actuals=plannerActuals(db,year,asOf),evidence=spendingSourceEvidence(db,{...plan,input,actuals}),investment_receipts=investmentReceiptMap(db,actuals.sources,evidence);
    for(const month of new Set(rows.filter(r=>Number(r.occurred_on.slice(0,4))===year).map(r=>r.occurred_on.slice(0,7)))){
      const budget=dashboardBudget(input,actuals.sources,evidence,{month,as_of:asOf,investment_receipts});
      for(const r of projectCalendarRows(actuals.sources.filter(s=>s.occurred_on.startsWith(month)),budget))projected.set(r.id,r);
    }
  }
  return rows.map(r=>({...r,...projected.get(r.id),...(!projected.has(r.id)?{calendar_included:false,calendar_amount_yen:0,calendar_spending_included:false,calendar_spending_yen:0,calendar_investment_transfer_yen:0,calendar_investment_destination:null,calendar_activity_reason:'集計日より後、または計算対象外の明細',calendar_reason:'集計日より後、または計算対象外の明細'}:{})}));
}
