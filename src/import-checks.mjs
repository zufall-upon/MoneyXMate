import {ensureImportChecks,IMPORT_CHECK_VERSION} from './import-check-state.mjs';
import {ensurePlanner} from './planner.mjs';
import {dashboardState,japanToday} from './dashboard.mjs';
import {dataRevision} from './data-revision.mjs';
export function runImportChecks(db,{provider='file',dates=[],today=japanToday(),import_issues=[]}={}){
  // Imports have already committed. A failed check must stay visible without
  // rolling back originals or telling the user that saving itself failed.
  const report={rule_version:IMPORT_CHECK_VERSION,provider,status:'failed',issue_count:0,error_count:0,passed:0,months:[],import_issues,source_revision:null};
  try{
    ensurePlanner(db);ensureImportChecks(db);report.source_revision=dataRevision(db);
    const months=[...new Set([today.slice(0,7),...dates.map(d=>String(d||'').replaceAll('/','-').slice(0,7)).filter(m=>/^\d{4}-(?:0[1-9]|1[0-2])$/.test(m))])].sort();
    for(const month of months){
      try{const state=dashboardState(db,{month},today),a=state.audit;report.months.push({month,scenario_id:state.scenario?.id||null,raw_count:a.raw_count,expense_count:a.expense_count,income_yen:state.overview.income.total_yen,spent_yen:a.spent_yen,investment_receipts_yen:state.investment_receipts.total_yen,checks:a.verification.checks,issues:a.issues.map(({kind,severity,source_id,date,label,amount_yen,reason,workspace_url})=>({kind,severity,source_id,date,label,amount_yen,reason,workspace_url}))});}
      catch(error){report.months.push({month,checks:[],issues:[{kind:'check_failed',severity:'error',label:'この月の自動検算を完了できませんでした',reason:'取込原本は保存済みです。ホームの検査結果を確認してください',detail:error.message}]});}
    }
    const issues=[...import_issues,...report.months.flatMap(m=>m.issues)];report.issue_count=issues.length;report.error_count=issues.filter(r=>r.severity==='error').length;report.passed=report.months.reduce((n,m)=>n+m.checks.filter(c=>c.status==='passed').length,0);report.status=report.error_count?'failed':issues.length?'attention':'passed';
    const result=db.prepare('INSERT INTO import_check_runs(provider,rule_version,source_revision,status,report_json) VALUES(?,?,?,?,?)').run(provider,IMPORT_CHECK_VERSION,report.source_revision,report.status,JSON.stringify(report));report.id=Number(result.lastInsertRowid);report.checked_at=db.prepare('SELECT checked_at FROM import_check_runs WHERE id=?').get(report.id).checked_at;
  }catch(error){report.status='failed';report.error_count++;report.issue_count++;report.error='取り込みは保存済みですが、自動検算を完了できませんでした';report.detail=error.message;}
  return report;
}
