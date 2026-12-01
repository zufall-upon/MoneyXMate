import {cashAccountKind,isCardSettlement} from './cash-account-kind.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {visibleTransactions,pendingMeMatches} from './me-reconciliation.mjs';
import {readPlannerXlsx,defaultsFromSheet} from './planner-excel.mjs';
import {newPlannerInput,validatePlanner,calculatePlanner,PLANNER_RULE_VERSION} from './planner-model.mjs';
import {buildYearEndForecast} from './planner-forecast.mjs';
import {sourceKey} from './bookkeeping.mjs';
import {priorYearReceivables} from './planner-receivables.mjs';
import {receivableProjection} from './receivables.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
export function ensurePlanner(db){
  db.exec(`CREATE TABLE IF NOT EXISTS planner_workbooks(id INTEGER PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,name TEXT NOT NULL,contents BLOB NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS planner_sheets(id INTEGER PRIMARY KEY,workbook_id INTEGER NOT NULL REFERENCES planner_workbooks(id),position INTEGER NOT NULL,name TEXT NOT NULL,actual_year INTEGER,cells_json TEXT NOT NULL,UNIQUE(workbook_id,position));
    CREATE TABLE IF NOT EXISTS planner_scenarios(id INTEGER PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,name TEXT NOT NULL,year INTEGER NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS planner_revisions(id INTEGER PRIMARY KEY,scenario_id INTEGER NOT NULL REFERENCES planner_scenarios(id),version INTEGER NOT NULL,input_json TEXT NOT NULL,actuals_json TEXT NOT NULL,result_json TEXT NOT NULL,rule_version TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(scenario_id,version));
    CREATE TRIGGER IF NOT EXISTS planner_history_no_update BEFORE UPDATE ON planner_revisions BEGIN SELECT RAISE(ABORT,'試算履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS planner_history_no_delete BEFORE DELETE ON planner_revisions BEGIN SELECT RAISE(ABORT,'試算履歴は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS planner_excel_no_update BEFORE UPDATE ON planner_workbooks BEGIN SELECT RAISE(ABORT,'Excel原本は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS planner_excel_no_delete BEFORE DELETE ON planner_workbooks BEGIN SELECT RAISE(ABORT,'Excel原本は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS planner_sheet_no_update BEFORE UPDATE ON planner_sheets BEGIN SELECT RAISE(ABORT,'Excel履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS planner_sheet_no_delete BEFORE DELETE ON planner_sheets BEGIN SELECT RAISE(ABORT,'Excel履歴は削除できません'); END;`);
}
export function plannerSheet(db,id){
  const row=db.prepare('SELECT s.*,w.sha256,w.name workbook_name FROM planner_sheets s JOIN planner_workbooks w ON w.id=s.workbook_id WHERE s.id=?').get(Number(id));
  if(!row)throw new Error('Excel履歴が見つかりません');return {...row,cells:JSON.parse(row.cells_json),cells_json:undefined};
}
export function plannerState(db){return {scenarios:db.prepare('SELECT * FROM planner_scenarios ORDER BY updated_at DESC,id DESC').all(),workbooks:db.prepare('SELECT id,sha256,name,created_at FROM planner_workbooks ORDER BY id').all(),
  sheets:db.prepare('SELECT id,workbook_id,position,name,actual_year FROM planner_sheets ORDER BY workbook_id,position').all(),rule_version:PLANNER_RULE_VERSION};}

export function importPlannerExcel(db,bytes,name='生活費試算.xlsx'){
  const sha256=hash(bytes),existing=db.prepare('SELECT id FROM planner_workbooks WHERE sha256=?').get(sha256);
  if(existing)return {duplicate:true,id:existing.id,sheets:db.prepare('SELECT COUNT(*) n FROM planner_sheets WHERE workbook_id=?').get(existing.id).n,sha256};
  const sheets=readPlannerXlsx(bytes);if(typeof name!=='string'||name.length>200)throw new Error('ファイル名を確認してください');
  db.exec('BEGIN IMMEDIATE');try{
    const id=Number(db.prepare('INSERT INTO planner_workbooks(sha256,name,contents) VALUES(?,?,?)').run(sha256,name,bytes).lastInsertRowid);
    const insert=db.prepare('INSERT INTO planner_sheets(workbook_id,position,name,actual_year,cells_json) VALUES(?,?,?,?,?)');
    for(const s of sheets)insert.run(id,s.index,s.name,s.actual_year,JSON.stringify(s.cells));
    db.exec('COMMIT');return {id,sheets:sheets.length,sha256,duplicate:false};
  }catch(e){db.exec('ROLLBACK');throw e;}
}

function collectBalanceCandidates(db,asOf){
  // Prefer explicit source balances only. Ledger running totals are not real balances.
  const candidates=[];
  for(const r of db.prepare('SELECT id,source,source_account,source_account_label,occurred_on,payload_json FROM source_transactions WHERE occurred_on<=? ORDER BY occurred_on DESC,id DESC').all(asOf)){
    let payload;try{payload=JSON.parse(r.payload_json);}catch{continue;}
    const amount=payload.balance_yen??payload.balance;
    if(typeof amount==='number'&&Number.isSafeInteger(amount)&&!candidates.some(c=>c.key===r.source+':'+r.source_account))candidates.push({key:r.source+':'+r.source_account,label:r.source_account_label||r.source_account,amount,date:r.occurred_on,source:'元明細 #'+r.id+'（残高の時点を確認）'});
  }
  return candidates;
}
export function plannerActuals(db,year,asOf){
  const from=`${year}-01-01`,to=`${year}-12-31`<asOf?`${year}-12-31`:asOf;
  const rawSources=new Map(db.prepare(`SELECT t.*,COALESCE(m.transfer,rev.transfer,0) source_transfer FROM source_transactions t
    LEFT JOIN moneyforward_me_matches m ON m.me_id=t.id LEFT JOIN moneyforward_me_matches rev ON rev.moneytree_id=t.id WHERE t.occurred_on BETWEEN ? AND ?`).all(from<asOf?from:asOf,to).map(r=>[r.id,r]));
  const binding=db.prepare('SELECT b.*,a.name FROM transaction_account_bindings b JOIN accounts a ON a.id=b.account_id WHERE source_key=?');
  const review=db.prepare('SELECT status FROM source_account_reviews WHERE source_key=?');
  const sourceGuard=row=>{
    const text=row.description.normalize('NFKC').replace(/\s/g,''),category=(row.category||'').normalize('NFKC');
    const settlement=isCardSettlement(row);
    const transfer=/振替|口座間|カード.*返済|カード.*引落|カード.*引き落とし/.test(category);
    const raw=rawSources.get(row.id),key=raw?sourceKey(raw):'',mapped=key?binding.get(key):null;
    const cashType=key&&review.get(key)?.status==='payment_reconciliation'?'marketplace':row.cash_account_type||(mapped?.name==='未払金'?'credit':cashAccountKind(row));
    return {...row,source_transfer:Boolean(row.purchase_valid?row.purchase_transfer:raw?.source_transfer),cash_account_type:cashType,cash_scope:mapped?JSON.stringify([mapped.account_id,mapped.sub_account_key||'']):null,
      budget_eligible:Boolean(row.included_in_total)&&!settlement&&!transfer,exclusion_reason:settlement?'確認済みカード引落（購入との重複防止）':transfer?'振替・カード決済分類':!row.included_in_total?'計算対象外・振替':''};
  };
  const sources=from<=to?visibleTransactions(db,from,to).map(sourceGuard):[];
  const recentFrom=new Date(Date.parse(asOf+'T00:00:00Z')-92*86400000).toISOString().slice(0,10);
  const recent=visibleTransactions(db,recentFrom,asOf).map(sourceGuard);
  const journals=from<=to?db.prepare(`SELECT substr(e.occurred_on,1,7) month,a.kind,SUM(CASE WHEN a.kind='revenue' THEN l.credit_yen-l.debit_yen ELSE l.debit_yen-l.credit_yen END) amount
    FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? AND a.kind IN ('revenue','expense') GROUP BY month,a.kind`).all(from,to):[];
  const assets=db.prepare('SELECT asset_key,name,depreciation_yen,business_bps FROM fixed_asset_years WHERE year=?').all(year);
  const allocations=db.prepare('SELECT b.*,a.name FROM business_allocations b JOIN accounts a ON a.id=b.account_id WHERE b.year=?').all(year);
  const pending=pendingMeMatches(db,from,to).length;
  const receivable_projection=receivableProjection(db);
  const result={year,as_of:asOf,captured_at:new Date().toISOString(),sources,recent,journals,assets,allocations,balance_candidates:collectBalanceCandidates(db,asOf),pending_duplicates:pending,unclassified_count:sources.filter(r=>r.included_in_total).length,receivable_projection,opening_receivables:priorYearReceivables(db,year,asOf,sources,receivable_projection)};
  result.sha256=hash(result);return result;
}
export function newPlanner(db,{year=Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4)),sheet_id,as_of}={}){
  const input=newPlannerInput(Number(year),as_of);
  if(sheet_id){const sheet=plannerSheet(db,sheet_id),defaults=defaultsFromSheet(sheet,input.year);input.items=defaults.items;input.sales=defaults.sales;if(defaults.sales.length)for(const m of input.monthly_sales)m.mode='details';input.note=`Excel履歴「${sheet.name}」から作成。金額・期間は仮設定。年間実績は参照専用。`;}
  return {input,actuals:plannerActuals(db,input.year,input.as_of)};
}
export function yearEndPlanner(db,{year,as_of,sales_forecast={}}={}){
  if(!sales_forecast||typeof sales_forecast!=='object'||Array.isArray(sales_forecast))throw new Error('売上見込みの月と金額を確認してください');
  const asOf=as_of||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}),target=Number(year||asOf.slice(0,4));
  const prior=db.prepare('SELECT id FROM planner_scenarios WHERE year<=? ORDER BY year DESC,updated_at DESC,id DESC LIMIT 1').get(target);
  const proposal=newPlanner(db,{year:target,as_of:asOf});
  const previous=prior?plannerScenario(db,prior.id).input:null;
  if(previous){proposal.input.items=structuredClone(previous.items);if(previous.forecast_basis)proposal.input.forecast_basis=structuredClone(previous.forecast_basis);if(previous.year===target)proposal.input.tax=structuredClone(previous.tax);}
  const receipt_schedule=previous?.year===target?Object.fromEntries(previous.monthly_sales.map(r=>[r.month,{receipt_date:r.receipt_date,...(r.receipt_precision?{receipt_precision:r.receipt_precision}:{})}])):{};
  const plannedSales={...(previous?.year===target?Object.fromEntries(previous.monthly_sales.filter(m=>m.month>Number(asOf.slice(5,7))).map(m=>[m.month,m.amount])):{}),...sales_forecast};
  buildYearEndForecast(db,proposal.input,proposal.actuals,{sales_forecast:plannedSales,receipt_schedule});
  // Saved forecasts are explicit user inputs, for every future month and detail.
  const currentMonth=Number(asOf.slice(5,7));
  if(previous?.year===target){
    for(const row of previous.monthly_sales){const forecast=previous.forecast_basis&&row.amount!==(previous.forecast_basis.revenue_months?.[row.month-1]??0);if(row.month>currentMonth||row.reviewed===true||forecast){const actual=proposal.input.monthly_sales[row.month-1];Object.assign(actual,structuredClone(row),...(forecast&&row.mode==='total'&&Number.isFinite(row.amount)&&Number.isFinite(actual.amount)?[{amount:Math.max(row.amount,actual.amount)}]:[]));if(forecast&&row.amount>0&&!row.reviewed&&!proposal.input.forecast_basis.vat_unresolved_months.some(m=>m.month===row.month))proposal.input.forecast_basis.vat_unresolved_months.push({month:row.month,mixed:false,basis:'保存した売上見込みの税率・源泉額は未確認'});}}
    proposal.input.sales=structuredClone(previous.sales.filter(r=>proposal.input.monthly_sales[r.month-1].mode==='details'));
  }
  for(const [month,amount] of Object.entries(sales_forecast))Object.assign(proposal.input.monthly_sales[Number(month)-1],{mode:'total',amount,reviewed:false});
  proposal.input=validatePlanner(proposal.input);
  return {...proposal,result:calculatePlanner(proposal.input,proposal.actuals)};
}
export function plannerScenario(db,id,version){
  const scenario=db.prepare('SELECT * FROM planner_scenarios WHERE id=?').get(Number(id));if(!scenario)throw new Error('試算案が見つかりません');
  const revision=db.prepare('SELECT * FROM planner_revisions WHERE scenario_id=? AND version=?').get(scenario.id,Number(version||scenario.version));
  if(!revision)throw new Error('試算の版が見つかりません');
  const history=db.prepare('SELECT version,reason,rule_version,created_at FROM planner_revisions WHERE scenario_id=? ORDER BY version DESC').all(scenario.id);
  const input=JSON.parse(revision.input_json),actuals=JSON.parse(revision.actuals_json);
  const latestReceivables=version?null:receivableProjection(db);
  return {id:scenario.id,version:revision.version,current_version:scenario.version,input,actuals,result:JSON.parse(revision.result_json),history,...(version?{}:{receivable_updates:priorYearReceivables(db,input.year,input.as_of,actuals.sources,latestReceivables),receivable_ledger_changed:hash(latestReceivables)!==hash(actuals.receivable_projection||{documents:[],receipts:[],realizations:[]})})};
}
export function previewPlanner(db,request){
  const input=validatePlanner(request.input);
  let actuals=request.id?plannerScenario(db,request.id,request.base_version).actuals:null;
  if(!actuals||request.refresh_actuals||actuals.year!==input.year||actuals.as_of!==input.as_of)actuals=plannerActuals(db,input.year,input.as_of);
  actuals={...actuals,receivable_scenario_id:request.id?Number(request.id):null};
  return {input,actuals,result:calculatePlanner(input,actuals)};
}
export function savePlanner(db,request){
  if(!request.request_key||typeof request.request_key!=='string'||request.request_key.length>150)throw new Error('保存番号を確認してください');
  if(request.id&&(!request.reason||typeof request.reason!=='string'||request.reason.length>1000))throw new Error('変更理由を入力してください');
  const evaluated=previewPlanner(db,request),input=evaluated.input;
  db.exec('BEGIN IMMEDIATE');try{
    let id=request.id?Number(request.id):null,version=1;
    if(id){const current=db.prepare('SELECT version FROM planner_scenarios WHERE id=?').get(id);if(!current||current.version!==Number(request.expected_version))throw new Error('別の保存があります。案を開き直してください');version=current.version+1;
      db.prepare('UPDATE planner_scenarios SET name=?,year=?,version=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(input.name,input.year,version,id);
    }else{
      const prior=db.prepare('SELECT id FROM planner_scenarios WHERE request_key=?').get(request.request_key);if(prior){db.exec('ROLLBACK');return {...plannerScenario(db,prior.id),duplicate:true};}
      id=Number(db.prepare('INSERT INTO planner_scenarios(request_key,name,year,version) VALUES(?,?,?,1)').run(request.request_key,input.name,input.year).lastInsertRowid);
    }
    db.prepare('INSERT INTO planner_revisions(scenario_id,version,input_json,actuals_json,result_json,rule_version,reason) VALUES(?,?,?,?,?,?,?)').run(id,version,JSON.stringify(input),JSON.stringify(evaluated.actuals),JSON.stringify(evaluated.result),PLANNER_RULE_VERSION,request.reason||'新規作成');
    db.exec('COMMIT');return plannerScenario(db,id);
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
}
export function duplicatePlanner(db,{id,version,name}){
  const source=plannerScenario(db,id,version),input={...source.input,name:String(name||source.input.name+'のコピー').slice(0,100)};
  // Duplicate frozen evidence and results exactly, then allow a new explicit revision.
  db.exec('BEGIN IMMEDIATE');try{
    const newId=Number(db.prepare('INSERT INTO planner_scenarios(request_key,name,year,version) VALUES(?,?,?,1)').run(randomUUID(),input.name,input.year).lastInsertRowid);
    db.prepare('INSERT INTO planner_revisions(scenario_id,version,input_json,actuals_json,result_json,rule_version,reason) VALUES(?,1,?,?,?,?,?)').run(newId,JSON.stringify(input),JSON.stringify(source.actuals),JSON.stringify(source.result),source.result.rule_version,`案#${id} 第${source.version}版から複製`);
    db.exec('COMMIT');return plannerScenario(db,newId);
  }catch(e){db.exec('ROLLBACK');throw e;}
}
