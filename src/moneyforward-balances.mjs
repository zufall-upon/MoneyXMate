import { moneyForwardOffices } from './moneyforward.mjs';
import { storeMcpSnapshots,isCalendarDate } from './mcp-history.mjs';
import { yearValue } from './closing.mjs';

export function inspectTrialBalance(data,type,start,end) {
  const columns=['opening_balance','debit_amount','credit_amount','closing_balance','ratio'];
  if(data?.report_type!==type||data.start_date!==start||data.end_date!==end||
    !Array.isArray(data.columns)||JSON.stringify(data.columns)!==JSON.stringify(columns)||!Array.isArray(data.rows))
    throw new Error('試算表の種類・期間・列を確認できません');
  const accounts=[];const names=new Set();
  function walk(rows,depth=0) {
    if(depth>15||!Array.isArray(rows))throw new Error('試算表の階層が不正です');
    for(const row of rows) {
      if(typeof row?.name!=='string'||!Array.isArray(row.values)||row.values.length!==5||
        row.values.slice(0,4).some(value=>!Number.isSafeInteger(value))||
        (row.values[4]!=null&&!Number.isFinite(row.values[4])))throw new Error('試算表に未対応の金額・行があります');
      if(row.type==='account') {
        if(names.has(row.name))throw new Error('試算表に同名の科目が複数あります');
        names.add(row.name);accounts.push({name:row.name,opening_yen:row.values[0],debit_yen:row.values[1],credit_yen:row.values[2],closing_yen:row.values[3]});
        // Sub-accounts are kept in the original, but are not added to their parent twice.
      }else if(row.rows!=null)walk(row.rows,depth+1);
    }
  }
  walk(data.rows);return accounts;
}

export async function fetchMoneyForwardTrialBalances(db,client,officeCode,years) {
  if(!/^[a-z\d]{4}-[a-z\d]{4}$/i.test(officeCode)||!years.length)throw new Error('事業者番号と対象年度を確認してください');
  years=years.map(yearValue);
  const office=(await moneyForwardOffices(client)).find(item=>item.code===officeCode&&item.type==='INDIVIDUAL');
  if(!office)throw new Error('指定の個人事業者を確認できません');
  const reports=[];
  for(const year of years) {
    const period=office.accounting_periods?.find(item=>item.fiscal_year===year);
    if(!period||!isCalendarDate(period.start_date)||!isCalendarDate(period.end_date))throw new Error('指定年度の会計期間を確認できません');
    const snapshots=[];const references=[];
    for(const type of ['trial_balance_bs','trial_balance_pl']) {
      const snapshot=await client.read(type,{office_code:officeCode,fiscal_year:year,start_date:period.start_date,end_date:period.end_date,with_sub_accounts:true,include_tax:true});
      references.push(...inspectTrialBalance(snapshot.data,type,period.start_date,period.end_date));
      snapshots.push(snapshot);
    }
    const local=db.prepare(`SELECT a.id,a.name,a.normal_side,COALESCE(SUM(l.debit_yen),0) debit_yen,COALESCE(SUM(l.credit_yen),0) credit_yen
      FROM accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries e ON e.id=l.journal_entry_id
      JOIN moneyforward_journals m ON m.journal_entry_id=e.id
      WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? GROUP BY a.id`).all(period.start_date,period.end_date);
    const names=new Set([...local.map(row=>row.name),...references.map(row=>row.name)]);
    const comparison=[...names].map(name=>{
      const found=local.filter(row=>row.name===name),source=references.filter(row=>row.name===name);
      const actual=found[0],ref=source[0];
      const matched=found.length<=1&&source.length<=1&&(actual?.debit_yen??0)===(ref?.debit_yen??0)&&(actual?.credit_yen??0)===(ref?.credit_yen??0);
      return {name,source:ref??null,local:actual??null,turnover_match:matched};
    });
    db.exec('BEGIN IMMEDIATE');
    let stored;
    try {stored=storeMcpSnapshots(db,'moneyforward',`${officeCode}/trial-balances/${year}`,snapshots);db.exec('COMMIT');}
    catch(error){db.exec('ROLLBACK');throw error;}
    reports.push({year,snapshots:stored,accounts:references.length,turnover_differences:comparison.filter(row=>!row.turnover_match).length,
      opening_applied:false,note:'試算表原本を保存し、転記済みのMF原本仕訳と比較しました。MoneyXMateの補正は比較対象外です。開始残高と期首仕訳の関係の照合前に残高を自動反映しません。',comparison});
  }
  return reports;
}
