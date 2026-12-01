// Reuse an already linked ME classification only when its saved memo identifies
// the preserved merchant memo. A food category without an identified memo/description (e.g. an incorrectly
// categorized computer accessory) is not sufficient, nor is a same-amount row.
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const nonMerchant=/^(?:(?:別の)?メモ|備考|不明|店舗不明|内容不明|[0-9/]+)$/;
const nonFood=/sayodevice|キーボード|パソコン|周辺機器|モニター|衣服|衣料|家電|ペット|ドッグフード|キャットフード|医薬|ビタミン|サプリ|たばこ|タバコ|喫煙|ニコチン|切手|印紙|収納代行|公共料金|atm|現金|プリペイド|ギフトカード|チケット/;
export function matchedMerchantPurpose(evidence){
  if(!evidence||evidence.purchase_verified||evidence.payment_nature!=='purchase')return null;
  const records=(evidence.records||[]).filter(r=>r.provider==='MF ME'&&/同じ支払|支払の原本/.test(r.role||''));
  if(records.length!==1)return null;
  const r=records[0],fromMemo=!!r.memo?.trim(),observed=evidence.moneytree_description,merchantText=fromMemo?r.memo:observed?.snapshot_id&&observed.description===evidence.current_description?evidence.current_description:'',memo=norm(merchantText),category=norm(r.category);
  if(fromMemo&&memo!==norm(evidence.memo)||!memo||nonMerchant.test(memo)||nonFood.test(memo))return null;
  let type;if(/^(?:食費|食料品|食品|食糧)(?:[/／]|$)/.test(category))type=/外食/.test(category)?'food:dining':/飲料|酒/.test(category)?'food:other':'food:groceries';
  else if(/^日用品(?:[/／]|$)/.test(category))type='household';
  if(!type)return null;
  return {type,source_id:r.id,category:r.category,memo:merchantText,basis:'照合済みMF MEの分類「'+r.category+'」と'+(fromMemo?'店舗メモ':'再取得したMoneytree摘要')+'「'+merchantText+'」'+(!fromMemo?'（取得履歴 #'+observed.snapshot_id+'）':'')};
}
