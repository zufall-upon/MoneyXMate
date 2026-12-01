// An unknown payment date stays unknown. For an explicit 29/30/31,
// a shorter month uses its last calendar day, never the following month.
export const hasPaymentSchedule=item=>Array.isArray(item.months)&&item.months.length>0&&Number.isInteger(item.day)&&item.day>=1&&item.day<=31;
export function paymentDate(year,month,lag,day){
 if(!Number.isInteger(day)||day<1||day>31)throw Error('支払日が未設定です');
 const start=new Date(Date.UTC(year,month-1+lag,1)),last=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).getUTCDate();
 return new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth(),Math.min(day,last))).toISOString().slice(0,10);
}
