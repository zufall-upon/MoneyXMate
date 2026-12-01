import {yearValue} from './closing.mjs';

// These checks compare saved MF records. They do not certify the underlying
// bank/card balances and never post adjustments to either year's books.
export function mfYearBalances(db,year,{openingOnly=false}={}) {
  year=yearValue(year);
  return db.prepare(`SELECT a.id,a.name,a.kind,a.normal_side,SUM(l.debit_yen) debit_yen,SUM(l.credit_yen) credit_yen,
      SUM(CASE WHEN a.normal_side='debit' THEN l.debit_yen-l.credit_yen ELSE l.credit_yen-l.debit_yen END) balance_yen
    FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id
    JOIN journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id
    WHERE e.status='posted' AND m.fiscal_year=? AND (?=0 OR m.entered_by='JOURNAL_TYPE_OPENING')
    GROUP BY a.id ORDER BY a.id`).all(year,Number(openingOnly));
}
export function compareFilingBalanceSheet(db,year,reference) {
  const balances=mfYearBalances(db,year);
  const profit=balances.reduce((sum,row)=>sum+(row.kind==='revenue'?row.credit_yen-row.debit_yen:row.kind==='expense'?row.credit_yen-row.debit_yen:0),0);
  return Object.entries(reference).map(([name,amount])=>{
    if(!Number.isSafeInteger(amount))throw new Error('保存申告データの金額を確認してください');
    const found=balances.filter(row=>row.name===name);
    if(found.length>1)throw new Error('同名科目の対応を確認できません');
    const actual=name==='青色申告特別控除前の所得金額'?profit:found[0]?.balance_yen??0;
    return {account:name,reference_yen:amount,mf_yen:actual,difference_yen:actual-amount,match:actual===amount};
  });
}
export function compareMfOpeningCarry(db,year) {
  year=yearValue(year);
  const previous=mfYearBalances(db,year-1),opening=mfYearBalances(db,year,{openingOnly:true});
  const get=(rows,name)=>rows.filter(row=>row.name===name).reduce((sum,row)=>sum+row.balance_yen,0);
  const profit=previous.reduce((sum,row)=>sum+(row.kind==='revenue'?row.credit_yen-row.debit_yen:row.kind==='expense'?row.credit_yen-row.debit_yen:0),0);
  const capital=get(previous,'元入金')+get(previous,'事業主借')+profit-get(previous,'事業主貸');
  const names=new Set([...previous,...opening].filter(row=>['asset','liability'].includes(row.kind)||row.name==='元入金').map(row=>row.name));
  names.add('元入金');
  return [...names].map(name=>{
    const expected=name==='元入金'?capital:get(previous,name),actual=get(opening,name);
    return {account:name,previous_closing_yen:expected,imported_opening_yen:actual,difference_yen:actual-expected,match:actual===expected};
  });
}
