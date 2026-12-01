const floor=(n,unit=1)=>Math.floor(Math.max(0,n)/unit)*unit;

// A forecast using the rounding stages in NTA 6371/6383. Returns/allowances,
// intermediate payments and mixed business categories require separate input.
export function estimateVat(sales,method){
  const deduction={two:80,three:70,simple5:50,none:0}[method];
  if(deduction==null)throw new Error('消費税の概算方式を確認してください');
  const grouped=new Map();
  for(const row of sales){if(![0,8,10].includes(row.tax_rate)||!Number.isSafeInteger(row.gross)||row.gross<0)throw new Error('消費税の売上額・税率を確認してください');grouped.set(row.tax_rate,(grouped.get(row.tax_rate)||0)+row.gross);}
  const rates=[...grouped].filter(([rate])=>rate>0).map(([rate,gross])=>{
    const base=floor(gross*100/(100+rate),1000),national=floor(rate===10?base*78/1000:base*624/10000);
    return {rate,gross_yen:gross,taxable_base_yen:base,national_sales_tax_yen:national};
  });
  const nationalSales=rates.reduce((n,r)=>n+r.national_sales_tax_yen,0),credit=floor(nationalSales*deduction/100),national=floor(nationalSales-credit,100),local=floor(national*22/78,100);
  return {method,rates,deduction_percent:deduction,national_sales_tax_yen:nationalSales,deemed_credit_yen:credit,national_payable_yen:national,local_payable_yen:local,total_yen:national+local,
    note:'税率別の割戻し概算。返還・貸倒・中間納付・複数事業区分・申告欄の端数配分は別途照合'};
}

export function reservePeriod(asOf,balanceDate,dueDate){
  const from=asOf>balanceDate?asOf:balanceDate;
  let year=Number(from.slice(0,4)),month=Number(from.slice(5,7));
  let first=`${year}-${String(month).padStart(2,'0')}-01`;
  if(first<=asOf||first<balanceDate){month++;if(month===13){month=1;year++;}first=`${year}-${String(month).padStart(2,'0')}-01`;}
  const count=first>dueDate?0:(Number(dueDate.slice(0,4))-year)*12+Number(dueDate.slice(5,7))-month+1;
  return {count,first_date:count?first:null};
}
