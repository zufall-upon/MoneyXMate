// Reconcile preserved utility journals with usage-date expenses. This is an
// analysis overlay, never a new source transaction or a change to the ledger.
import {createHash} from 'node:crypto';
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s/g,'');
const sum=rows=>rows.reduce((n,r)=>n+r,0);
export function utilityType(description,category=''){
 const d=norm(description),c=norm(category);
 if(/電気料|電力|でんき/.test(d))return '電気';
 if(/ガス局|ガス料|都市ガス|プロパン/.test(d))return 'ガス';
 if(/水道料|水道局/.test(d))return '水道';
 if(/電気代/.test(c))return '電気';
 // The ME category includes kerosene. A fuel-station payment is not proof of
 // a domestic gas bill, nor does the generic 水道・光熱費 parent prove water.
 if(/灯油|ガス・灯油/.test(c))return '灯油・ガス（未区別）';
 if(/ガス代/.test(c))return 'ガス';
 if(/水道代/.test(c))return '水道';
 return 'その他';
}
export function utilityJournalAudit(db,{from,to,rows,sources,evidence}){
 const entries=db.prepare(`SELECT DISTINCT e.id,e.entry_no,e.occurred_on,e.description,e.source_transaction_id,m.source_transaction_key,m.source_snapshot_id
  FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id
  JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id
  WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? AND a.name='水道光熱費' ORDER BY e.occurred_on,e.id`).all(from,to);
 const getLines=db.prepare(`SELECT a.name,l.debit_yen,l.credit_yen FROM effective_journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.journal_entry_id=?`);
 const keyCounts=new Map();for(const e of entries)if(e.source_transaction_key)keyCounts.set(e.source_transaction_key,(keyCounts.get(e.source_transaction_key)||0)+1);
 const details=[],claimed=new Set(),supplements=[],sourceKey=db.prepare('SELECT external_id FROM source_transactions WHERE id=?'),groups=new Map(rows.map(r=>[r.source_id,r.group]));
 const candidates=sources.map(s=>{const e=evidence.get(s.id),text=[s.description,e?.memo,...(e?.records||[]).map(r=>r.description)].join(' '),category=(e?.records||[]).map(r=>r.category).join(' ');return {...s,text,group:groups.get(s.id),utility_kind:utilityType(text,category),keys:[s.external_id,sourceKey.get(s.id)?.external_id,...(e?.records||[]).map(r=>r.external_id)].filter(Boolean)};});
 const counted=new Map();for(const r of rows)counted.set(r.source_id,(counted.get(r.source_id)||0)+r.amount_yen);
 for(const j of entries){
  const lines=getLines.all(j.id),amount=sum(lines.filter(l=>l.name==='水道光熱費').map(l=>l.debit_yen-l.credit_yen)),kind=utilityType(j.description),row={journal_id:j.id,date:j.occurred_on,label:j.description,amount_yen:amount,utility_kind:kind,snapshot_id:j.source_snapshot_id,entry_no:j.entry_no,source_url:'/bookkeeping?journal_id='+j.id};
  // Allocation / depreciation / carry-forward entries are not purchases.
  const opposite=lines.filter(l=>l.name!=='水道光熱費'&&(amount>0?l.credit_yen:l.debit_yen)>0),payment=opposite.length&&opposite.every(l=>/^(現金|普通預金|当座預金|未払金|未払費用|事業主借)$/.test(l.name))&&sum(opposite.map(l=>amount>0?l.credit_yen:l.debit_yen))===Math.abs(amount);
  if(!amount||!payment){details.push({...row,state:'adjustment',reason:'家事按分・振替等の会計調整。利用日の支出へ加算しない'});continue;}
  if(j.source_transaction_key&&keyCounts.get(j.source_transaction_key)>1){details.push({...row,state:'review',reason:'同じ取得明細キーの仕訳が複数あるため、補完を保留'});continue;}
  const linked=candidates.filter(s=>s.id===j.source_transaction_id||s.keys.includes(j.source_transaction_key));
  const nearby=candidates.filter(s=>s.amount_yen===-amount&&Math.abs(Date.parse(s.occurred_on)-Date.parse(j.occurred_on))<=3*86400000);
  const matches=nearby.filter(s=>s.id===j.source_transaction_id||s.keys.includes(j.source_transaction_key)||kind!=='その他'&&s.utility_kind===kind||norm(s.text).includes(norm(j.description)));
  const unique=[...new Map(matches.map(s=>[s.id,s])).values()];
  if(unique.length===1&&counted.get(unique[0].id)===amount&&!claimed.has(unique[0].id)){
   claimed.add(unique[0].id);details.push({...row,state:'matched',source_id:unique[0].id,reason:'日付・金額・光熱費の内容が一致する取込明細で計上済み'});continue;
  }
  if(unique.length||linked.length||nearby.some(s=>s.utility_kind==='その他'&&(!s.group||s.group==='unknown'))||kind==='その他'){
   details.push({...row,state:'review',reason:'同じ支払か／用途の対応を確定できないため、二重加算を保留'});continue;
  }
  const supplement={...row,source_id:null,group:'utilities',group_basis:'MF確定仕訳の光熱費。明細側に対応する支出がないため、この分析だけに補完',category:'水道光熱費',provider:'moneyforward-journal',classification:'unknown',classification_basis:'家計・事業の配分は未判定。家計の消費だけの比較へは加えない',household_yen:0,original_amount_yen:amount};
  details.push({...row,state:'supplemented',reason:supplement.group_basis});supplements.push(supplement);
 }
 return {details,supplements,supplement_yen:sum(supplements.map(r=>r.amount_yen)),supplement_count:supplements.length,matched_count:details.filter(r=>r.state==='matched').length,review_count:details.filter(r=>r.state==='review').length,adjustment_count:details.filter(r=>r.state==='adjustment').length};
}
export function utilityJournalOriginal(db,id){
 if(!Number.isSafeInteger(id)||id<1)throw Error('仕訳原本の番号を確認してください');
 const row=db.prepare(`SELECT e.entry_no,e.occurred_on,e.description,m.external_id,m.source_snapshot_id,s.payload_json,s.sha256 FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id JOIN mcp_snapshots s ON s.id=m.source_snapshot_id WHERE e.id=? AND EXISTS(SELECT 1 FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE l.journal_entry_id=e.id AND a.name='水道光熱費')`).get(id);
 if(!row)throw Error('保存した光熱費のMF原本が見つかりません');
 let payload=JSON.parse(row.payload_json);if(payload.content)payload=JSON.parse(payload.content.find(c=>c.type==='text').text);
 const original=payload.journals?.find(j=>j.id===row.external_id);if(!original)throw Error('取得原本と仕訳の対応を確認してください');
 return {entry_no:row.entry_no,date:row.occurred_on,description:row.description,snapshot_id:row.source_snapshot_id,checksum_ok:createHash('sha256').update(row.payload_json).digest('hex')===row.sha256,original};
}
