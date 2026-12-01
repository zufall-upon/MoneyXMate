// Date-only transaction days are preserved. Offset timestamps are normalized to JST.
// A timestamp without an offset is ambiguous and is never assigned a PC timezone.
export function isCalendarDay(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value;}
export function japanTransactionDate(value){
 if(isCalendarDay(value))return value;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!isCalendarDay(value.slice(0,10)))return '';
 const d=new Date(value);return Number.isFinite(+d)?d.toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}):'';
}
