// Explicit, per-ledger user rules. No merchant is presumed to mean groceries.
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s/g,'');
const labels={'food:groceries':'食料品','food:dining':'外食','food:other':'その他飲食',household:'家計の消費',business:'事業費'};
export function purposeOverride(rules,text){
 const matched=rules.filter(r=>norm(text).includes(norm(r.text))),types=new Set(matched.map(r=>r.purpose));
 if(!matched.length)return null;
 if(types.size>1)return {type:'unknown',basis:'登録した用途ルールが競合するため保留'};
 return {type:matched[0].purpose,basis:'登録した用途ルール：'+matched.map(r=>r.text).join('・')+' → '+labels[matched[0].purpose]};
}
