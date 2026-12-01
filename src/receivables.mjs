import {bookkeepingStart,canBookDate} from './application-settings.mjs';
import {randomUUID} from 'node:crypto';
import {ensureReceivables,arHash,arRows,arPut,arTransaction,arJournalHash} from './receivable-state.mjs';
import {bookkeepingOptions,sourceGroup,sourceHash,sourceKey,saveLocalJournal,journalForEdit,editableDate,natural,cleanText} from './bookkeeping.mjs';
import {visibleTransactions} from './me-reconciliation.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {plannedSales} from './planner-receivables.mjs';

const yen=(v,name='金額')=>natural(v??0,name,{zero:true});
const total=(rows,key)=>rows.reduce((n,r)=>n+Number(r[key]||0),0);
const norm=v=>String(v||'').normalize('NFKC').toUpperCase().replace(/[\s\p{P}\p{S}]/gu,'');
const date=v=>{if(!isCalendarDate(v))throw Error('日付を確認してください');return v;};
function dueDate(v,precision){if(!v)return null;const value=String(v);if(precision==='month'){const month=value.slice(0,7);date(month+'-01');return new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);}return date(value);}
const table=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const line=(account_id,debit_yen,credit_yen,memo='',tax_code='OUT_OF_SCOPE',invoice_class='NONE',sub={})=>({account_id,debit_yen,credit_yen,memo,tax_code,invoice_class,...sub});
const account=(db,name)=>{const r=db.prepare('SELECT id FROM accounts WHERE name=? AND active=1').get(name);if(!r)throw Error(name+'の勘定科目を確認してください');return r.id;};
function saleTaxRate(db,code,fallback=10){if(code==='OUT_OF_SCOPE')return 0;const name=bookkeepingOptions(db).taxes.find(t=>t.code===code)?.name||'',rate=name.match(/(10|8)\s*[%％]/);if(rate)return Number(rate[1]);if(/非課税|免税|対象外/.test(name))return 0;return Number(fallback);}
const reason=input=>cleanText(input.reason,'変更理由',1000);
const jlines=(db,id)=>db.prepare('SELECT l.*,a.name account FROM effective_journal_lines l JOIN accounts a ON a.id=l.account_id WHERE journal_entry_id=? ORDER BY line_no,segment_no').all(id);
export function invoiceAmounts(v){
  const reported=Number(v.total_price),withholding=Number(v.deduct_price||0),subtotal=v.subtotal_price??v.subtotal,tax=v.excise_price;
  const safe=n=>Number.isSafeInteger(n)&&n>=0;
  if(safe(reported)&&safe(withholding)&&subtotal!=null&&tax!=null&&safe(Number(subtotal))&&safe(Number(tax))){const gross=Number(subtotal)+Number(tax);
    if(safe(gross)&&gross-withholding===reported)return {gross_yen:gross,withholding_yen:withholding,net_yen:reported,reported_total_yen:reported,amount_review:false,amount_basis:'原本の小計＋消費税−源泉徴収＝API合計を照合'};
    if(safe(gross)&&gross===reported&&withholding<=gross)return {gross_yen:gross,withholding_yen:withholding,net_yen:gross-withholding,reported_total_yen:reported,amount_review:false,amount_basis:'原本の小計＋消費税＝API合計を照合（源泉差引前）'};
  }
  if(safe(reported)&&withholding===0&&subtotal==null)return {gross_yen:reported,withholding_yen:0,net_yen:reported,reported_total_yen:reported,amount_review:false,amount_basis:'源泉控除なしの原本合計'};
  return {gross_yen:null,withholding_yen:safe(withholding)?withholding:null,net_yen:null,reported_total_yen:safe(reported)?reported:null,amount_review:true,amount_basis:'原本の小計・税・源泉・合計の構成が一致しません。確認が必要です'};
}
function claim(db,id){
  const e=db.prepare('SELECT * FROM journal_entries WHERE id=?').get(Number(id));if(!e)return null;
  const lines=jlines(db,e.id),ar=lines.filter(l=>l.account==='売掛金'),face=total(ar,'debit_yen')-total(ar,'credit_yen');
  if(face<=0||e.status==='void')return null;
  const parties=[...new Set(ar.map(l=>l.sub_account_name).filter(Boolean))],scopes=new Set(ar.map(l=>l.sub_account_key||l.sub_account_name||''));
  return {journal_id:e.id,journal_no:e.entry_no,journal_status:e.status,journal_hash:arJournalHash(db,e.id),sales_date:e.occurred_on,label:e.description,face_yen:face,party:parties.length===1?parties[0]:'',multiple_parties:parties.length>1||scopes.size>1,
    sales_gross_yen:lines.filter(l=>l.account==='売上高').reduce((n,l)=>n+l.credit_yen-l.debit_yen,0),sales_withholding_yen:lines.filter(l=>l.account==='事業主貸'&&/源泉/.test((l.memo||'')+' '+(l.sub_account_name||''))).reduce((n,l)=>n+l.debit_yen-l.credit_yen,0),ar_sub_account_key:scopes.size===1?ar[0].sub_account_key:null};
}
export function receivableInvoices(db){
  if(!table(db,'invoice_archive_records'))return [];
  return db.prepare("SELECT r.* FROM invoice_archive_records r JOIN (SELECT office_id,kind,external_id,MAX(id) id FROM invoice_archive_records WHERE kind='billing' GROUP BY office_id,kind,external_id) x ON x.id=r.id").all().map(r=>{
    const v=JSON.parse(r.value_json),asDate=x=>String(x||'').replaceAll('/','-');
    return {key:'invoice:'+r.office_id+':'+r.external_id,archive_id:r.id,hash:r.content_sha256,party:v.partner_name||'',number:String(v.billing_number||''),label:v.title||'請求書',sales_date:asDate(v.sales_date||v.billing_date),due_date:asDate(v.due_date),...invoiceAmounts(v),payment_status:v.payment_status||'未設定'};
  }).filter(r=>isCalendarDate(r.sales_date));
}
export function receivableForecasts(db){
  if(!table(db,'planner_scenarios'))return [];
  const selected=new Set(),rows=[];
  for(const p of db.prepare('SELECT s.*,r.input_json FROM planner_scenarios s JOIN planner_revisions r ON r.scenario_id=s.id AND r.version=s.version ORDER BY s.year DESC,s.updated_at DESC,s.id DESC').all()){
    if(selected.has(p.year))continue;selected.add(p.year);
    for(const s of plannedSales(JSON.parse(p.input_json))){if(s.receipt_date&&s.receipt_date.slice(0,7)<=s.sales_month)continue;rows.push({...s,key:'plan:'+p.id+':'+s.key,scenario_id:p.id,scenario_version:p.version,forecast_hash:arHash(s)});}
  }return rows;
}
function documentState(db,d){
  const status=db.prepare('SELECT status FROM journal_entries WHERE id=?').get(d.journal_id)?.status;
  if(status==='void')return {...d,journal_status:'void',valid:true,canceled:true,review_reason:''};
  const j=claim(db,d.journal_id),latest=d.invoice_key?receivableInvoices(db).find(i=>i.key===d.invoice_key):null;
  let invoiceChanged=false;
  if(latest&&latest.hash!==d.invoice_hash){const origin=db.prepare("SELECT value_json FROM invoice_archive_records WHERE kind='billing' AND content_sha256=? LIMIT 1").get(d.invoice_hash);if(origin){const v=JSON.parse(origin.value_json),a=invoiceAmounts(v);invoiceChanged=latest.amount_review||latest.gross_yen!==a.gross_yen||latest.withholding_yen!==a.withholding_yen||latest.sales_date!==String(v.sales_date||v.billing_date||'').replaceAll('/','-')||norm(latest.party)!==norm(v.partner_name)||latest.number!==String(v.billing_number||'');}else invoiceChanged=true;}
  const valid=!!j&&j.journal_hash===d.journal_hash&&!j.multiple_parties&&!invoiceChanged;
  return {...d,current_journal_hash:j?.journal_hash,journal_status:j?.journal_status||'missing',valid,invoice_changed:invoiceChanged,review_reason:valid?'':invoiceChanged?'請求書原本の金額・取引先・売上日・請求番号が改訂されています。仕訳と再照合してください':!j?'元の売掛仕訳が取消・削除されています':j.multiple_parties?'複数の取引先を含む仕訳は分割して確認してください':'元の売掛仕訳が更新されています。金額・取引先を再確認してください'};
}
function journalReceipt(db,id){
  const e=db.prepare('SELECT * FROM journal_entries WHERE id=?').get(Number(id));if(!e||e.status==='void')return null;const ls=jlines(db,e.id),banks=ls.filter(l=>['普通預金','現金','当座預金','貯蓄預金'].includes(l.account)),face=ls.filter(l=>l.account==='売掛金').reduce((n,l)=>n+l.credit_yen-l.debit_yen,0),cash=banks.reduce((n,l)=>n+l.debit_yen-l.credit_yen,0),scopes=new Set(banks.map(l=>JSON.stringify([l.account_id,l.sub_account_key||null])));
  if(face<=0||cash<=0||scopes.size!==1)return null;const b=banks[0],hash=arJournalHash(db,e.id);
  return {key:'journal:'+e.id,journal_origin_id:e.id,source_id:null,source_ids:[],source_key:'journal:'+b.account_id+':'+(b.sub_account_key||''),source_hash:hash,occurred_on:e.occurred_on,label:e.description,amount_yen:cash,binding:{account_id:b.account_id,sub_account_key:b.sub_account_key},party_evidence:[...new Set(ls.filter(l=>l.account==='売掛金').map(l=>l.sub_account_name).filter(Boolean))],booked:{id:e.id,status:e.status,hash,face_yen:face}};
}
function receiptSource(db,id,visibleRows){
  const group=sourceGroup(db,Number(id)),s=group.row,visible=(visibleRows||visibleTransactions(db,s.occurred_on,s.occurred_on)).find(r=>group.ids.includes(r.id)&&r.included_in_total&&r.amount_yen>0),binding=group.binding;
  if(!visible||s.amount_yen<=0||group.match?.state==='pending'||group.remote?.pending||group.match?.transfer===1)throw Error('集計対象の銀行入金を選択してください。重複・振替の照合を先に完了してください');
  if(!binding||!['普通預金','現金','当座預金','貯蓄預金'].includes(db.prepare('SELECT name FROM accounts WHERE id=?').get(binding.account_id)?.name))throw Error('銀行・現金口座の対応を先に設定してください');
  const entries=group.entries.filter(e=>e.status!=='void');if(entries.length>1)throw Error('この入金には複数の仕訳があり、先に照合が必要です');
  let booked=null;if(entries.length){const e=entries[0],ls=jlines(db,e.id),face=ls.filter(l=>l.account==='売掛金').reduce((n,l)=>n+l.credit_yen-l.debit_yen,0);if(face<=0)throw Error('この入金には別の仕訳があります。売上との二重計上を避けるため、既存仕訳を先に確認してください');booked={id:e.id,status:e.status,hash:arJournalHash(db,e.id),face_yen:face};}
  const existing_journal_candidates=booked?[]:db.prepare("SELECT id FROM journal_entries WHERE status='posted' AND source_transaction_id IS NULL AND occurred_on=?").all(s.occurred_on).map(e=>journalReceipt(db,e.id)).filter(j=>j&&j.amount_yen===s.amount_yen&&j.binding.account_id===binding.account_id&&(j.binding.sub_account_key||null)===(binding.sub_account_key||null));
  if(!booked&&existing_journal_candidates.length===1){const j=existing_journal_candidates[0];if(norm(j.label)===norm(s.description)||j.party_evidence.some(p=>norm(p)&&norm(s.description).includes(norm(p))))booked=j.booked;}
  const source_ids=[...group.ids].sort((a,b)=>a-b),raws=source_ids.map(i=>{const r=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(i);return [i,sourceHash(r)];});
  return {key:'source:'+Math.min(...source_ids),source_id:s.id,source_ids,source_hash:arHash([raws,binding.account_id,binding.sub_account_key||null]),source_sha256:sourceHash(s),source_key:sourceKey(s),occurred_on:s.occurred_on,label:s.description,amount_yen:s.amount_yen,binding,booked,existing_journal_candidates,reusable_journal_id:group.entries.find(e=>e.status==='void'&&db.prepare('SELECT 1 FROM local_journals WHERE journal_entry_id=?').get(e.id))?.id||null};
}
function resolveReceipt(db,input){if(input.receipt_key?.startsWith('journal:')||input.journal_origin_id){const row=journalReceipt(db,input.journal_origin_id||input.receipt_key.slice(8));if(!row)throw Error('回収仕訳が見つかりません');return row;}const row=receiptSource(db,input.source_id);if(input.existing_journal_id){const chosen=row.existing_journal_candidates.find(j=>j.booked.id===Number(input.existing_journal_id));if(!chosen&&row.booked?.id!==Number(input.existing_journal_id))throw Error('選択した回収仕訳が更新されています');row.booked=chosen?.booked||row.booked;}return row;}
function receiptValid(db,r,docs){
  try{const s=resolveReceipt(db,r);if(s.source_hash!==r.source_hash)throw Error('元の入金明細・口座対応が更新されています');
    if(r.journal_id&&arJournalHash(db,r.journal_id)!==r.journal_hash)throw Error('回収仕訳が更新されています');
    for(const a of r.allocations){const d=docs.find(d=>d.key===a.document_key);if(!d?.valid||d.journal_status!=='posted'||d.journal_hash!==a.document_hash)throw Error('照合先の売掛仕訳が更新されています');}
    return {...r,valid:true,booked:!!r.journal_id&&db.prepare('SELECT status FROM journal_entries WHERE id=?').get(r.journal_id)?.status==='posted',review_reason:''};
  }catch(e){return {...r,valid:false,booked:false,review_reason:e.message};}
}
export function receivableProjection(db){
  const docs=arRows(db,'document').map(d=>documentState(db,d)),receipts=arRows(db,'receipt').filter(r=>r.state==='active').map(r=>receiptValid(db,r,docs));
  return {documents:docs.map(d=>{const allocated=receipts.filter(r=>r.valid).flatMap(r=>r.allocations.map(a=>({...a,booked:r.booked}))).filter(a=>a.document_key===d.key);const matched=total(allocated,'face_yen'),booked=total(allocated.filter(a=>a.booked),'face_yen'),blocked_by_receipt=receipts.some(r=>!r.valid&&r.allocations.some(a=>a.document_key===d.key));return {...d,blocked_by_receipt,review_reason:blocked_by_receipt?'関連する入金照合が失効しています。解除・再照合を先に行ってください':d.review_reason,matched_yen:matched,cleared_yen:booked,remaining_yen:d.canceled?0:d.face_yen-matched,ledger_remaining_yen:d.canceled?0:d.face_yen-booked,pending_post_yen:matched-booked};}),receipts,realizations:arRows(db,'realization')};
}
function rawReceipts(db){
  if(!bookkeepingStart(db))return [];
  const seen=new Set(),rows=[],visible=visibleTransactions(db,bookkeepingStart(db)||'2200-12-31','2200-12-31');for(const s of visible.filter(s=>s.included_in_total&&s.amount_yen>0)){
    try{const r=receiptSource(db,s.id,visible);if(!seen.has(r.key)){seen.add(r.key);rows.push(r);}}catch{}
  }
  for(const e of db.prepare("SELECT e.id FROM journal_entries e WHERE e.status='posted' AND e.source_transaction_id IS NULL AND e.occurred_on>=?").all(bookkeepingStart(db)||'2200-12-31')){const j=journalReceipt(db,e.id);if(j&&!rows.some(r=>r.booked?.id===e.id))rows.push(j);}return rows;
}
function candidatePairs(db,projection){
  const aliases=arRows(db,'alias').filter(a=>a.enabled!==false),held=projection.receipts,docs=projection.documents.filter(d=>d.valid&&!d.blocked_by_receipt&&d.journal_status==='posted'&&d.remaining_yen>0),rows=[];
  for(const s of rawReceipts(db)){
    if(held.some(r=>r.key===s.key||s.booked?.id&&r.journal_id===s.booked.id||r.source_ids.some(id=>s.source_ids.includes(id))))continue;
    const text=norm(s.label),alias=aliases.find(a=>a.source_key===s.source_key&&a.payer===text),candidates=[];
    for(const d of docs){if(s.occurred_on<d.sales_date||s.occurred_on<(d.opening_as_of||d.sales_date))continue;
      const party=norm(d.party),partyMatches=!!party&&(alias?.party===d.party||text.includes(party)||s.party_evidence?.some(p=>norm(p)===party)),number=norm(d.invoice_number),numberMatches=number.length>=3&&text.includes(number);
      const allocated=held.filter(r=>r.valid).flatMap(r=>r.allocations).filter(a=>a.document_key===d.key),deductionsLeft=Math.max(0,(d.withholding_yen||0)-total(allocated,'withholding_yen')),feeLeft=Math.max(0,(d.fee_yen||0)-total(allocated,'fee_yen')),net=d.remaining_yen-deductionsLeft-feeLeft;
      if(net===s.amount_yen||partyMatches||numberMatches)candidates.push({document_key:d.key,party:d.party,invoice_number:d.invoice_number,remaining_yen:d.remaining_yen,net_yen:net,withholding_yen:deductionsLeft,fee_yen:feeLeft,automatic:partyMatches&&net===s.amount_yen&&(!s.existing_journal_candidates?.length||s.booked)&&(!s.booked||s.booked.face_yen===d.remaining_yen),reason:partyMatches?'取引先・登録済み振込名義が一致':numberMatches?'請求番号候補（取引先の確認が必要）':'金額のみ一致（自動照合しません）'});
    }
    if(candidates.length)rows.push({...s,candidates});
  }
  // A unique pair is required in both directions, not just the first match.
  const counts=new Map();for(const r of rows)for(const c of r.candidates.filter(c=>c.automatic))counts.set(c.document_key,(counts.get(c.document_key)||0)+1);
  const released=arRows(db,'receipt').filter(r=>r.state==='released');
  return rows.map(r=>({...r,automatic:!released.some(x=>x.source_hash===r.source_hash)&&r.candidates.filter(c=>c.automatic).length===1&&counts.get(r.candidates.find(c=>c.automatic)?.document_key)===1}));
}
export function syncReceivables(db){
  if(!bookkeepingStart(db))return {adopted:0,matched:0,invoice_linked:0,realized:0,unconfigured:true};
  ensureReceivables(db);db.exec('SAVEPOINT sync_receivables');try{let adopted=0,matched=0,invoice_linked=0,realized=0;const known=new Set(arRows(db,'document').map(d=>d.journal_id));
  for(const {id} of db.prepare("SELECT DISTINCT e.id FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id WHERE e.status='posted' AND e.occurred_on>=? AND a.name='売掛金' AND l.debit_yen>0").all(bookkeepingStart(db)||'2200-12-31')){
    if(known.has(id))continue;const c=claim(db,id);if(!c||c.multiple_parties||c.sales_gross_yen<=0||/^(期首残高|開始残高|前期繰越|繰越残高)$/.test(c.label.trim()))continue;
    arPut(db,'document','journal:'+id,{...c,invoice_number:'',due_date:null,due_precision:'day',withholding_yen:0,fee_yen:0,origin:'journal',opening_as_of:null},{action:'adopt_automatic',reason:'設定した記帳開始日以降の確定売掛仕訳を管理対象へ追加'});adopted++;
  }
  const invoices=receivableInvoices(db),allDocs=arRows(db,'document');
  // This links provenance/terms only. Importing an invoice never posts a sale.
  for(const d of allDocs.filter(d=>!d.invoice_key&&d.party&&canBookDate(db,d.sales_date))){
    const matches=invoices.filter(i=>!i.amount_review&&!allDocs.some(x=>x.invoice_key===i.key)&&norm(i.party)===norm(d.party)&&i.sales_date===d.sales_date&&i.gross_yen===(d.sales_gross_yen||d.face_yen));
    if(matches.length!==1||allDocs.filter(x=>!x.invoice_key&&norm(x.party)===norm(d.party)&&x.sales_date===d.sales_date&&(x.sales_gross_yen||x.face_yen)===matches[0].gross_yen).length!==1)continue;
    const i=matches[0];arPut(db,'document',d.key,{...d,invoice_key:i.key,invoice_hash:i.hash,invoice_number:d.invoice_number||i.number,...(d.terms_confirmed?{}:{due_date:d.due_date||(isCalendarDate(i.due_date)?i.due_date:null),withholding_yen:d.withholding_yen||Math.max(0,i.withholding_yen-(d.sales_withholding_yen||0))})},{expected_version:d.version,action:'link_invoice_automatic',reason:'取引先・売上日・請求総額が両方向で一意に一致。請求原本を既存仕訳へ対応付け'});invoice_linked++;
  }
  const forecasts=receivableForecasts(db),links=arRows(db,'realization'),live=receivableProjection(db);
  const proposals=forecasts.flatMap(f=>live.documents.filter(d=>d.valid&&!d.blocked_by_receipt&&d.party&&d.journal_status==='posted'&&norm(d.party)===norm(f.label)&&d.sales_date.slice(0,7)===f.sales_month&&(d.sales_gross_yen||d.face_yen)===f.gross_yen&&!links.some(r=>r.document_key===d.key||r.forecast_key===f.key)).map(d=>({f,d})));
  for(const {f,d} of proposals){if(proposals.filter(p=>p.f.key===f.key).length!==1||proposals.filter(p=>p.d.key===d.key).length!==1)continue;realizeReceivable(db,{request_key:'auto-realize-'+arHash([f.forecast_hash,d.journal_hash]),forecast_key:f.key,forecast_hash:f.forecast_hash,document_key:d.key,expected_document_version:d.version,forecast_yen:f.gross_yen,automatic:true,reason:'顧客別の見込みと取引先・売上月・総額が一意に一致'});realized++;}
  const projection=receivableProjection(db),pairs=candidatePairs(db,projection);
  for(const r of pairs.filter(r=>r.automatic)){
    const c=r.candidates.find(c=>c.automatic);try{matchReceivable(db,{request_key:'auto-'+arHash([r.source_hash,c,projection.documents.find(d=>d.key===c.document_key)?.journal_hash]),receipt_key:r.key,source_id:r.source_id,source_hash:r.source_hash,allocations:[{document_key:c.document_key,expected_version:projection.documents.find(d=>d.key===c.document_key).version,face_yen:c.remaining_yen,withholding_yen:c.withholding_yen,fee_yen:c.fee_yen}],advance_yen:0,reason:'取引先と予定差引入金が一意に一致',automatic:true});matched++;}catch{}
  }db.exec('RELEASE sync_receivables');return {adopted,matched,invoice_linked,realized};
  }catch(e){db.exec('ROLLBACK TO sync_receivables; RELEASE sync_receivables');throw e;}
}
export function receivableState(db,{year,as_of}={}){
  ensureReceivables(db);const p=receivableProjection(db),today=as_of&&isCalendarDate(as_of)?as_of:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date()),y=Number(year||today.slice(0,4));
  if(!Number.isInteger(y)||y<2000||y>2200)throw Error('売上年を確認してください');
  const docs=p.documents.map(d=>({...d,overdue:d.valid&&!d.canceled&&d.remaining_yen>0&&d.due_date&&d.due_date<today,state:d.canceled?'canceled':!d.valid||d.blocked_by_receipt?'review':d.journal_status!=='posted'?'draft':d.remaining_yen===0?(d.pending_post_yen?'matched':'cleared'):d.matched_yen?'partial':'open'}));
  const realizations=arRows(db,'realization').filter(r=>r.state==='active'),invoices=receivableInvoices(db).map(i=>({...i,document_keys:p.documents.filter(d=>d.invoice_key===i.key).map(d=>d.key)})),forecasts=receivableForecasts(db).map(f=>({...f,realizations:realizations.filter(r=>r.forecast_key===f.key),remaining_forecast_yen:Math.max(0,f.gross_yen-total(realizations.filter(r=>r.forecast_key===f.key),'forecast_yen'))}));
  const historical=db.prepare("SELECT DISTINCT e.id FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id WHERE e.status='posted' AND a.name='売掛金' AND l.debit_yen>0 AND e.occurred_on<? ORDER BY e.occurred_on DESC,e.id DESC").all(bookkeepingStart(db)||'2200-12-31').map(r=>claim(db,r.id)).filter(c=>c&&!p.documents.some(d=>d.journal_id===c.journal_id));
  return {year:y,edit_from:bookkeepingStart(db),as_of:today,documents:docs,invoices,forecasts,receipts:p.receipts,candidates:candidatePairs(db,p),bank_receipts:rawReceipts(db).filter(s=>!p.receipts.some(r=>r.key===s.key||s.booked?.id&&r.journal_id===s.booked.id||r.source_ids.some(id=>s.source_ids.includes(id)))),historical,aliases:arRows(db,'alias'),
    summary:{open_yen:total(docs.filter(d=>d.valid&&d.journal_status==='posted'&&d.sales_date<=today),'remaining_yen'),pending_post_yen:total(docs.filter(d=>d.valid),'pending_post_yen'),overdue_yen:total(docs.filter(d=>d.overdue),'remaining_yen'),review_count:docs.filter(d=>!d.valid).length+p.receipts.filter(r=>!r.valid).length},
    options:bookkeepingOptions(db),history:db.prepare('SELECT * FROM receivable_history ORDER BY id DESC LIMIT 200').all()};
}
export function saveReceivableDocument(db,input){return arTransaction(db,input,()=>{
  const action=input.action||'create',why=reason(input),existing=arRows(db,'document').find(d=>d.key===input.key);
  if(existing&&existing.version!==Number(input.expected_version))throw Error('売掛金が更新されています。再読み込みしてください');
  if(action==='post'&&existing&&input.gross_yen!=null){
    const j=journalForEdit(db,existing.journal_id),sales=j.lines.find(l=>l.account==='売上高');
    const changed=Number(input.gross_yen)!==existing.face_yen||input.sales_date!==existing.sales_date||String(input.party).trim()!==existing.party||String(input.invoice_number||'').trim()!==existing.invoice_number||dueDate(input.due_date,input.due_precision)!==existing.due_date||Number(input.withholding_yen||0)!==existing.withholding_yen||Number(input.fee_yen||0)!==existing.fee_yen||input.tax_code&&input.tax_code!==sales?.tax_code||input.invoice_class&&input.invoice_class!==sales?.invoice_class||input.tax_rate!=null&&Number(input.tax_rate)!==(existing.tax_rate??10);
    if(changed){const edited=saveReceivableDocument(db,{...input,request_key:'prepost-'+arHash(input.request_key),action:'edit_draft'});const next={...input,request_key:'post-'+arHash(input.request_key),expected_version:edited.version,journal_version:journalForEdit(db,existing.journal_id).version};delete next.gross_yen;return saveReceivableDocument(db,next);}
  }
  if(action==='rebase'){
    if(!existing)throw Error('売掛金が見つかりません');if(arRows(db,'receipt').some(r=>r.state==='active'&&r.allocations.some(a=>a.document_key===existing.key)))throw Error('関連する入金照合を解除してから元仕訳を再照合してください');
    const c=claim(db,existing.journal_id);if(!c||c.journal_hash!==input.journal_hash)throw Error('現在の元仕訳を読み直してください');
    const invoice=existing.invoice_key?receivableInvoices(db).find(i=>i.key===existing.invoice_key):null;if(invoice&&(invoice.amount_review||invoice.gross_yen!==(c.sales_gross_yen||c.face_yen)||invoice.sales_date!==c.sales_date))throw Error('改訂された請求書と現在の仕訳が一致しません。売上仕訳を確認してください');
    const face=existing.opening_as_of?natural(input.opening_remaining_yen,'再確認した未回収額'):c.face_yen;if(face>c.face_yen)throw Error('元仕訳の売掛額を超えています');return arPut(db,'document',existing.key,{...existing,...c,party:existing.party||c.party,face_yen:face,...(invoice?{invoice_hash:invoice.hash,invoice_number:invoice.number}:{})},{expected_version:existing.version,action:'rebase',reason:why});
  }
  if(action==='post'||action==='void'||action==='reopen'){
    if(!existing)throw Error('売掛金が見つかりません');const d=documentState(db,existing);if(action==='post'&&!d.valid)throw Error(d.review_reason);if(action==='post'&&d.journal_status!=='draft'||action==='reopen'&&d.journal_status!=='void')throw Error('現在の仕訳状態ではこの操作はできません');
    if(action==='void'&&(arRows(db,'receipt').some(r=>r.state==='active'&&r.allocations.some(a=>a.document_key===d.key))||arRows(db,'realization').some(r=>r.state==='active'&&r.document_key===d.key)))throw Error('入金照合・見込みとの対応を解除してから売掛仕訳を取消してください');
    const j=journalForEdit(db,d.journal_id);if(j.version!==Number(input.journal_version))throw Error('仕訳が更新されています');
    const lines=j.lines.map(l=>l.account==='売上高'&&input.tax_code?{...l,tax_code:input.tax_code,invoice_class:input.invoice_class||l.invoice_class}:l);
    const result=saveLocalJournal(db,{...j,lines,status:action==='post'?'posted':action==='reopen'?'draft':'void',expected_version:j.version,reason:why},{receivable:true});
    return arPut(db,'document',d.key,{...existing,tax_rate:saleTaxRate(db,lines.find(l=>l.account_id===account(db,'売上高'))?.tax_code,existing.tax_rate??10),journal_hash:arJournalHash(db,result.id)},{expected_version:d.version,action:action==='post'?'post_sale':action==='reopen'?'reopen_sale':'void_sale',reason:why});
  }
  const party=cleanText(input.party,'取引先',200),precision=input.due_precision==='month'?'month':'day',due=dueDate(input.due_date,precision),terms={party,invoice_number:String(input.invoice_number||'').trim().slice(0,100),due_date:due,due_precision:precision,withholding_yen:yen(input.withholding_yen,'源泉徴収額'),fee_yen:yen(input.fee_yen,'振込手数料')};
  if(action==='edit_draft'){
    if(!existing)throw Error('売掛金が見つかりません');const j=journalForEdit(db,existing.journal_id);if(j.status!=='draft'||!j.editable||j.version!==Number(input.journal_version))throw Error('最新の売掛売上下書きを開いてください');
    const gross=natural(input.gross_yen,'請求総額'),salesDate=editableDate(input.sales_date,db);if(terms.withholding_yen+terms.fee_yen>=gross)throw Error('源泉徴収・手数料を確認してください');if(input.tax_rate!=null&&![0,8,10].includes(Number(input.tax_rate)))throw Error('売上税率を確認してください');
    const invoice=existing.invoice_key?receivableInvoices(db).find(i=>i.key===existing.invoice_key):null;if(invoice&&(invoice.amount_review||invoice.gross_yen!==gross||invoice.sales_date!==salesDate))throw Error('請求書原本と売上日・請求総額が一致しません');
    saveLocalJournal(db,{...j,occurred_on:salesDate,description:party+' '+(terms.invoice_number?'請求書 '+terms.invoice_number:'売掛売上'),expected_version:j.version,reason:why,lines:[line(account(db,'売掛金'),gross,0,party),line(account(db,'売上高'),0,gross,party,input.tax_code||'UNSPECIFIED',input.invoice_class||'NONE')]},{receivable:true});
    return arPut(db,'document',existing.key,{...existing,...claim(db,j.id),...terms,terms_confirmed:true,tax_rate:saleTaxRate(db,input.tax_code,input.tax_rate??existing.tax_rate??10),...(invoice?{invoice_hash:invoice.hash}:{})},{expected_version:existing.version,action:'edit_sale_draft',reason:why});
  }
  if(action==='terms'){
    if(!existing)throw Error('売掛金が見つかりません');if(!documentState(db,existing).valid)throw Error('元の売掛仕訳との再照合が必要です');
    if(terms.withholding_yen+terms.fee_yen>=existing.face_yen)throw Error('源泉徴収・手数料が売掛額以上になっています');
    const allocated=receivableProjection(db).receipts.filter(r=>r.valid).flatMap(r=>r.allocations).filter(a=>a.document_key===existing.key);if(terms.withholding_yen<total(allocated,'withholding_yen')||terms.fee_yen<total(allocated,'fee_yen'))throw Error('照合済みの控除額を下回る設定にはできません');
    return arPut(db,'document',existing.key,{...existing,...terms,terms_confirmed:true},{expected_version:existing.version,action:'terms',reason:why});
  }
  let c,invoice=null;
  if(input.invoice_key){invoice=receivableInvoices(db).find(i=>i.key===input.invoice_key);if(!invoice||invoice.hash!==input.invoice_hash)throw Error('請求書原本が更新されています。再読み込みしてください');if(invoice.amount_review)throw Error(invoice.amount_basis);if(arRows(db,'document').some(d=>d.invoice_key===invoice.key))throw Error('この請求書は登録済みです');}
  if(action==='adopt'){
    c=claim(db,natural(input.journal_id,'仕訳ID'));if(!c||c.journal_status!=='posted'||c.multiple_parties)throw Error('単一取引先の確定済み売掛仕訳を選択してください');if(c.journal_hash!==input.journal_hash)throw Error('元仕訳が更新されています');
    if(arRows(db,'document').some(d=>d.journal_id===c.journal_id))throw Error('この仕訳は登録済みです');
    if(invoice&&(invoice.sales_date!==c.sales_date||invoice.gross_yen!==(c.sales_gross_yen||c.face_yen)))throw Error('請求書と元仕訳の売上日・請求総額が一致しません');
    if(!canBookDate(db,c.sales_date)){if(input.opening_confirmed!==true)throw Error('過年度の残額は回収済み分を照合して確認してください');const amount=natural(input.opening_remaining_yen,'確認した未回収額');if(amount>c.face_yen)throw Error('元の売掛額を超えています');c={...c,face_yen:amount,opening_as_of:editableDate(input.opening_as_of,db)};}
  }else if(action==='create'){
    const gross=natural(input.gross_yen,'請求総額'),salesDate=editableDate(input.sales_date,db);if(invoice&&(invoice.gross_yen!==gross||invoice.sales_date!==salesDate))throw Error('請求書原本と売上日・請求総額が一致しません');
    if(terms.invoice_number&&arRows(db,'document').some(d=>norm(d.party)===norm(party)&&d.invoice_number===terms.invoice_number&&db.prepare('SELECT status FROM journal_entries WHERE id=?').get(d.journal_id)?.status!=='void'))throw Error('同じ取引先・請求番号の売掛金が登録済みです');
    if(terms.withholding_yen+terms.fee_yen>=gross)throw Error('源泉徴収・手数料を確認してください');
    if(input.tax_rate!=null&&![0,8,10].includes(Number(input.tax_rate)))throw Error('売上税率を確認してください');
    const result=saveLocalJournal(db,{occurred_on:salesDate,description:party+' '+(terms.invoice_number?'請求書 '+terms.invoice_number:'売掛売上'),status:'draft',request_key:'ar-sale-'+arHash(input.request_key),lines:[line(account(db,'売掛金'),gross,0,party),line(account(db,'売上高'),0,gross,party,input.tax_code||'UNSPECIFIED',input.invoice_class||'NONE')]},{receivable:true});c=claim(db,result.id);
  }else throw Error('操作を確認してください');
  if(terms.withholding_yen+terms.fee_yen>=c.face_yen)throw Error('源泉徴収・手数料が未回収額以上になっています');
  return arPut(db,'document','journal:'+c.journal_id,{...c,...terms,terms_confirmed:true,...(action==='create'?{tax_rate:saleTaxRate(db,input.tax_code,input.tax_rate??10)}:{}),origin:action==='adopt'?'adopted':'local',invoice_key:invoice?.key||null,invoice_hash:invoice?.hash||null,opening_as_of:c.opening_as_of||null},{action:action==='adopt'?'adopt':'draft_sale',reason:why});
});}
export function matchReceivable(db,input){return arTransaction(db,input,()=>{
  const why=reason(input),source=resolveReceipt(db,input);if(source.source_hash!==input.source_hash)throw Error('入金明細が更新されています。再読み込みしてください');
  if(!source.booked&&source.existing_journal_candidates?.length&&input.separate_receipt_confirmed!==true)throw Error('同じ口座・日付・金額の回収仕訳があります。既存仕訳を選ぶか、別の入金であることを確認してください');
  const p=receivableProjection(db),old=arRows(db,'receipt').find(r=>r.key===source.key);
  if(old?.state==='active'||p.receipts.some(r=>source.booked?.id&&r.journal_id===source.booked.id||r.source_ids.some(id=>source.source_ids.includes(id))))throw Error('この入金は照合済みです。先に照合を解除してください');
  if(!Array.isArray(input.allocations)||!input.allocations.length)throw Error('照合先の売掛金を選択してください');
  const used=new Set(),allocations=input.allocations.map(a=>{
    const d=p.documents.find(d=>d.key===a.document_key);if(!d?.valid||d.blocked_by_receipt||d.journal_status!=='posted')throw Error('有効な確定済み売掛金を選択してください。失効した入金は先に解除してください');if(d.version!==Number(a.expected_version))throw Error('売掛金が更新されています');if(used.has(d.key))throw Error('同じ売掛金を重複して選択しています');used.add(d.key);
    if(source.occurred_on<d.sales_date||source.occurred_on<(d.opening_as_of||d.sales_date))throw Error('売上・残額確認日より前の入金は照合できません');
    const face=natural(a.face_yen,'回収対象額'),withholding=yen(a.withholding_yen,'源泉徴収額'),fee=yen(a.fee_yen,'手数料');if(face>d.remaining_yen)throw Error('未回収額を超えています');if(withholding+fee>=face)throw Error('差引入金額が0円以下です');
    const other=p.receipts.filter(r=>r.valid).flatMap(r=>r.allocations).filter(x=>x.document_key===d.key);if(withholding+total(other,'withholding_yen')>d.withholding_yen||fee+total(other,'fee_yen')>d.fee_yen)throw Error('登録した源泉徴収・手数料を超えています。請求条件を先に確認してください');
    return {document_key:d.key,document_hash:d.journal_hash,face_yen:face,withholding_yen:withholding,fee_yen:fee};
  });
  const advance=yen(input.advance_yen,'余剰入金');if(total(allocations,'face_yen')-total(allocations,'withholding_yen')-total(allocations,'fee_yen')+advance!==source.amount_yen)throw Error('差引回収額と余剰入金の合計が銀行入金に一致しません');
  if(source.booked){const ls=jlines(db,source.booked.id);if(source.booked.face_yen!==total(allocations,'face_yen'))throw Error('既存仕訳の売掛回収額と一致しません');const wh=ls.filter(l=>l.account==='事業主貸'&&/源泉/.test((l.memo||'')+' '+(l.sub_account_name||'')));const fees=ls.filter(l=>l.account==='支払手数料');if(total(wh,'debit_yen')!==total(allocations,'withholding_yen')||total(fees,'debit_yen')!==total(allocations,'fee_yen')||ls.filter(l=>l.account==='前受金').reduce((n,l)=>n+l.credit_yen-l.debit_yen,0)!==advance)throw Error('既存仕訳の源泉徴収・手数料・前受金の内訳と一致しません');}
  const result=arPut(db,'receipt',source.key,{...source,existing_journal_id:source.source_id&&source.booked&&!sourceGroup(db,source.source_id).entries.some(e=>e.id===source.booked.id)?source.booked.id:null,separate_receipt_confirmed:input.separate_receipt_confirmed===true,allocations,advance_yen:advance,origin:input.automatic?'automatic':'manual',journal_id:source.booked?.id||null,journal_hash:source.booked?.hash||null},{expected_version:old?.version||0,state:'active',action:input.automatic?'match_automatic':'match',reason:why});
  if(input.remember_payer===true&&!input.automatic){const parties=[...new Set(allocations.map(a=>p.documents.find(d=>d.key===a.document_key).party))];if(parties.length!==1)throw Error('振込名義の登録は単一の取引先への入金で行ってください');const key=arHash([source.source_key,norm(source.label)]),prior=arRows(db,'alias').find(a=>a.key===key);if(prior&&prior.party!==parties[0])throw Error('この振込名義は別の取引先で登録されています');arPut(db,'alias',key,{source_key:source.source_key,payer:norm(source.label),party:parties[0]},{expected_version:prior?.version||0,action:'payer',reason:why});}
  return result;
});}
export function receivableReceiptOperation(db,input){return arTransaction(db,input,()=>{
  const r=arRows(db,'receipt').find(r=>r.key===input.key);if(!r||r.state!=='active'||r.version!==Number(input.expected_version))throw Error('入金照合が更新されています');const why=reason(input);
  if(input.action==='release'){
    const j=r.journal_id?journalForEdit(db,r.journal_id):null;if(j?.status==='draft'){saveLocalJournal(db,{...j,status:'void',expected_version:j.version,source_sha256:j.source?.source_sha256,reason:why},{receivable:true});}
    // Posted journals stay intact; a subsequent match reuses the existing journal.
    return arPut(db,'receipt',r.key,{...r,journal_hash:r.journal_id?arJournalHash(db,r.journal_id):null},{expected_version:r.version,state:'released',action:'release',reason:why});
  }
  const p=receivableProjection(db),current=p.receipts.find(x=>x.key===r.key);if(!current?.valid)throw Error(current?.review_reason||'照合を確認してください');const s=resolveReceipt(db,r);editableDate(s.occurred_on,db);
  let result;if(input.action==='draft'){
    if(r.journal_id)throw Error('回収仕訳は作成済みです');const opts=bookkeepingOptions(db),binding=s.binding,ls=[line(binding.account_id,s.amount_yen,0,'売掛金回収','OUT_OF_SCOPE','NONE',{sub_account_key:binding.sub_account_key})];
    for(const a of r.allocations){const d=p.documents.find(d=>d.key===a.document_key);ls.push(line(account(db,'売掛金'),0,a.face_yen,d.party,'OUT_OF_SCOPE','NONE',{sub_account_key:d.ar_sub_account_key}));if(a.withholding_yen)ls.push(line(account(db,'事業主貸'),a.withholding_yen,0,'源泉徴収 '+d.party));if(a.fee_yen)ls.push(line(account(db,'支払手数料'),a.fee_yen,0,'振込手数料 '+d.party,input.fee_tax_code||'UNSPECIFIED',input.fee_invoice_class||'NONE'));}
    if(r.advance_yen)ls.push(line(account(db,'前受金'),0,r.advance_yen,'未配賦の余剰入金（要確認）'));
    const reusable=s.reusable_journal_id?journalForEdit(db,s.reusable_journal_id):null;
    result=saveLocalJournal(db,{...(reusable?{id:reusable.id,expected_version:reusable.version,reason:why}:{}),occurred_on:s.occurred_on,description:'売掛金回収 '+r.allocations.map(a=>p.documents.find(d=>d.key===a.document_key).party).join('・'),source_transaction_id:s.source_id,source_sha256:s.source_sha256,request_key:'ar-receipt-'+arHash(input.request_key),status:'draft',lines:ls},{receivable:true});
  }else if(input.action==='post'){
    if(!r.journal_id)throw Error('先に回収仕訳の下書きを作成してください');const j=journalForEdit(db,r.journal_id);if(j.status!=='draft')throw Error('下書きの回収仕訳だけを確定できます');if(j.version!==Number(input.journal_version))throw Error('仕訳が更新されています');
    const lines=j.lines.map(l=>l.account==='支払手数料'&&input.fee_tax_code?{...l,tax_code:input.fee_tax_code,invoice_class:input.fee_invoice_class||l.invoice_class}:l);
    result=saveLocalJournal(db,{...j,lines,status:'posted',expected_version:j.version,source_sha256:s.source_sha256,reason:why},{receivable:true});
  }else throw Error('操作を確認してください');
  return arPut(db,'receipt',r.key,{...r,journal_id:result.id,journal_hash:arJournalHash(db,result.id)},{expected_version:r.version,state:'active',action:input.action==='draft'?'draft_collection':'post_collection',reason:why});
});}
export function realizeReceivable(db,input){return arTransaction(db,input,()=>{
  const why=reason(input),existing=arRows(db,'realization').find(r=>r.key===input.key);
  if(input.action==='release'){if(!existing||existing.version!==Number(input.expected_version))throw Error('実現の状態が更新されています');return arPut(db,'realization',existing.key,existing,{expected_version:existing.version,state:'released',action:'release_realization',reason:why});}
  const forecast=receivableForecasts(db).find(f=>f.key===input.forecast_key),d=receivableProjection(db).documents.find(d=>d.key===input.document_key);if(!forecast||forecast.forecast_hash!==input.forecast_hash)throw Error('売上見込みが更新されています');if(!d?.valid||d.journal_status!=='posted'||d.version!==Number(input.expected_document_version))throw Error('確定済みの売掛金を選択してください');
  if(d.sales_date.slice(0,7)!==forecast.sales_month)throw Error('見込みと実際の売上月が異なります');const links=arRows(db,'realization').filter(r=>r.state==='active');if(links.some(r=>r.document_key===d.key))throw Error('この売掛金は見込みに対応済みです');
  const amount=natural(input.forecast_yen,'置き換える見込み額');if(amount+total(links.filter(r=>r.forecast_key===forecast.key),'forecast_yen')>forecast.gross_yen)throw Error('元の見込み額を超えています');
  return arPut(db,'realization',randomUUID(),{forecast_key:forecast.key,forecast_hash:forecast.forecast_hash,forecast_yen:amount,document_key:d.key,document_hash:d.journal_hash,actual_gross_yen:d.sales_gross_yen||d.face_yen},{state:'active',action:input.automatic?'realize_automatic':'realize',reason:why});
});}
export function saveReceivableAlias(db,input){return arTransaction(db,input,()=>{
  const existing=arRows(db,'alias').find(a=>a.key===input.key);if(!existing||existing.version!==Number(input.expected_version))throw Error('振込名義の対応が更新されています');
  return arPut(db,'alias',existing.key,{...existing,enabled:input.enabled===true,party:cleanText(input.party||existing.party,'取引先',200)},{expected_version:existing.version,action:input.enabled===true?'payer':'disable_payer',reason:reason(input)});
});}
