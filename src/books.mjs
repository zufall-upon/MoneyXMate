import { createHash } from 'node:crypto';
import { mkdirSync,mkdtempSync,readFileSync,writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { yearValue } from './closing.mjs';
import { isCalendarDate } from './mcp-history.mjs';
import {masterRows} from './bookkeeping.mjs';
import {presentHistory,historyActions} from '../public/history-format.js';

export function bookFilters(input={}) {
  const year=yearValue(input.year);
  const from=input.from||`${year}-01-01`,to=input.to||`${year}-12-31`;
  if(!isCalendarDate(from)||!isCalendarDate(to)||from>to||!from.startsWith(year+'-')||!to.startsWith(year+'-'))throw new Error('検索期間は選択した年度内で指定してください');
  const amount=value=>{
    if(value==null||value==='')return null;
    if(!/^\d+$/.test(String(value))||!Number.isSafeInteger(Number(value)))throw new Error('検索金額を確認してください');
    return Number(value);
  };
  const min=amount(input.min),max=amount(input.max),account=amount(input.account);
  if(min!=null&&max!=null&&min>max)throw new Error('検索金額の範囲を確認してください');
  const q=String(input.q||'').trim();
  if(q.length>500)throw new Error('検索語は500文字以内です');
  return {year,from,to,min,max,account,q};
}
export function historyFilters(input={}){
  const from=input.history_from||'',to=input.history_to||'',q=String(input.history_q||'').trim(),action=String(input.history_action||'');
  if(from&&!isCalendarDate(from)||to&&!isCalendarDate(to)||from&&to&&from>to)throw new Error('履歴の記録日（日本時間）の範囲を確認してください');
  if(q.length>500||action&&!/^[a-z_]{1,50}$/.test(action))throw new Error('履歴の検索条件を確認してください');
  return {from,to,q,action,common:input.history_common==='1'||input.history_common===true};
}
function historyRows(db,year,common=false) {
  return db.prepare(`SELECT h.*,
      COALESCE(e.entry_no,a.name,c.name,re.entry_no,st.description) record_label,
      COALESCE(e.description,re.description,st.description) record_description,
      COALESCE(e.occurred_on,re.occurred_on,st.occurred_on) entry_date,
      CASE WHEN h.entity_type IN ('journal_rule','account_binding','rule_connection','rule_review','source_account_review') THEN 1 ELSE 0 END common_setting
    FROM audit_log h
    LEFT JOIN journal_entries e ON h.entity_type='journal_entry' AND e.id=h.entity_id
    LEFT JOIN fixed_asset_years a ON h.entity_type='asset' AND a.id=h.entity_id
    LEFT JOIN business_allocations b ON h.entity_type='allocation' AND b.id=h.entity_id
    LEFT JOIN journal_line_revisions r ON h.entity_type='journal_line_revision' AND r.id=h.entity_id
    LEFT JOIN journal_lines rl ON rl.id=r.journal_line_id
    LEFT JOIN journal_entries re ON re.id=rl.journal_entry_id
    LEFT JOIN accounts c ON c.id=b.account_id
    LEFT JOIN source_transactions st ON h.entity_type IN ('me_purchase','me_reconciliation') AND st.id=h.entity_id
    WHERE (e.occurred_on BETWEEN ? AND ?) OR a.year=? OR b.year=? OR (re.occurred_on BETWEEN ? AND ?)
      OR (st.occurred_on BETWEEN ? AND ?)
      OR (h.entity_type='journal_entry' AND (substr(json_extract(CASE WHEN json_valid(h.after_json) THEN h.after_json ELSE '{}' END,'$.occurred_on'),1,4)=? OR substr(json_extract(CASE WHEN json_valid(h.before_json) THEN h.before_json ELSE '{}' END,'$.occurred_on'),1,4)=?))
      OR (h.entity_type='reconciliation_case' AND json_extract(CASE WHEN json_valid(h.after_json) THEN h.after_json ELSE '{}' END,'$.year')=?)
      OR (?=1 AND h.entity_type IN ('journal_rule','account_binding','rule_connection','rule_review','source_account_review'))
    ORDER BY h.changed_at DESC,h.id DESC`)
    .all(`${year}-01-01`,`${year}-12-31`,year,year,`${year}-01-01`,`${year}-12-31`,`${year}-01-01`,`${year}-12-31`,String(year),String(year),year,common?1:0);
}
export function booksState(db,input) {
  const filters=bookFilters(input);
  const accounts=db.prepare('SELECT id,code,name,normal_side,kind FROM accounts ORDER BY code,id').all();
  if(filters.account!=null&&!accounts.some(a=>a.id===filters.account))throw new Error('勘定科目を確認してください');
  const annual=db.prepare(`SELECT e.id journal_id,e.entry_no,e.occurred_on,e.description,e.created_at,
      l.id line_id,l.line_no,l.segment_no,l.line_label,l.revision_id,l.account_id,a.code account_code,a.name account,a.normal_side,l.debit_yen,l.credit_yen,
      l.tax_code,l.invoice_class,l.memo,l.sub_account_name,d.sub_account_name original_sub_account_name,d.tax_name,d.tax_long_name,d.source_value_yen,d.source_tax_yen,
      m.external_id source_journal_id,m.source_snapshot_id,m.source_sha256,m.original_no,j.metadata_json
    FROM journal_entries e JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id
    LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
    LEFT JOIN moneyforward_journals m ON m.journal_entry_id=e.id
    LEFT JOIN local_journals j ON j.journal_entry_id=e.id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ?
    ORDER BY e.occurred_on,COALESCE(m.original_no,e.id),e.id,l.line_no,l.segment_no`).all(`${filters.year}-01-01`,`${filters.year}-12-31`);
  const balances=new Map();
  const entries=new Map();
  const taxes=new Map(masterRows(db,'mfc_ca_getTaxes','taxes').map(tax=>['MF:'+tax.id,tax]));
  for(const line of annual) {
    line.tags=line.metadata_json?JSON.parse(line.metadata_json).tags:[];delete line.metadata_json;
    if(!line.tax_name&&taxes.has(line.tax_code)){line.tax_name=taxes.get(line.tax_code).abbreviation;line.tax_long_name=taxes.get(line.tax_code).name;}
    const sign=line.normal_side==='debit'?1:-1;
    const net=(balances.get(line.account_id)||0)+sign*(line.debit_yen-line.credit_yen);
    balances.set(line.account_id,net);
    line.year_net_yen=net;
    if(!entries.has(line.journal_id))entries.set(line.journal_id,{id:line.journal_id,entry_no:line.entry_no,occurred_on:line.occurred_on,description:line.description,amount_yen:0,lines:[]});
    const entry=entries.get(line.journal_id);entry.lines.push(line);entry.amount_yen+=line.debit_yen;
  }
  const needle=filters.q.normalize('NFKC').toLocaleLowerCase('ja');
  // Match whole entries so a search cannot silently export only one side of a journal.
  const selected=[...entries.values()].filter(entry=>entry.occurred_on>=filters.from&&entry.occurred_on<=filters.to&&
    (filters.min==null||entry.amount_yen>=filters.min)&&(filters.max==null||entry.amount_yen<=filters.max)&&
    (filters.account==null||entry.lines.some(line=>line.account_id===filters.account))&&
    (!needle||[entry.entry_no,entry.description,...entry.lines.flatMap(line=>[line.account,line.sub_account_name,line.memo])]
      .concat(entry.lines.flatMap(line=>line.tags)).join('\n').normalize('NFKC').toLocaleLowerCase('ja').includes(needle)));
  const lines=selected.flatMap(entry=>entry.lines);
  const generalLedger=lines.filter(line=>filters.account==null||line.account_id===filters.account)
    .sort((a,b)=>a.account_code.localeCompare(b.account_code,'ja')||a.account_id-b.account_id);
  const historyContext={accounts,taxes:new Map([...taxes].map(([key,tax])=>[key,tax.name||tax.abbreviation]))};
  const hFilters=historyFilters(input),allHistory=historyRows(db,filters.year,hFilters.common).map(row=>presentHistory(row,historyContext));
  const history=allHistory.filter(row=>(!hFilters.from||row.recorded_jst.slice(0,10)>=hFilters.from.replaceAll('-','/'))&&(!hFilters.to||row.recorded_jst.slice(0,10)<=hFilters.to.replaceAll('-','/'))&&(!hFilters.action||row.action===hFilters.action)&&(!hFilters.q||[row.target_label,row.description,row.summary,row.reason,row.entity_label,row.operation_label,...row.changes.flatMap(c=>[c.field,c.before,c.after])].join('\n').normalize('NFKC').toLowerCase().includes(hFilters.q.normalize('NFKC').toLowerCase())));
  return {filters,accounts,entries:selected,generalLedger,history,history_filters:hFilters,history_total:allHistory.length,history_options:[...new Set(allHistory.map(row=>row.action))].map(action=>({value:action,label:historyActions[action]||'その他の操作'})),
    totals:{entries:selected.length,lines:lines.length,debit_yen:lines.reduce((n,l)=>n+l.debit_yen,0),credit_yen:lines.reduce((n,l)=>n+l.credit_yen,0)},
    opening_balances:'開始残高は未照合です。元帳の累計は取込済みの年内仕訳（期首仕訳を含む）だけの増減で、口座・資産等の実残高としては使えません',
    history_scope:'MoneyOwnMateへの取込・登録後の記録です。MF内で行った過去の訂正・削除は含みません。'};
}
function csv(rows) {
  const cell=value=>{
    const text=String(value??'');
    // Formula-like text is escaped for spreadsheet use; JSON exports retain the original.
    const safe=typeof value==='string'&&/^[=+@\-\t\r]/.test(text)?"'"+text:text;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n');
}
export function booksCsv(db,input,kind) {
  const state=booksState(db,input);
  if(kind==='history')return csv([['履歴ID','記録日時(日本時間)','対象','番号・科目','操作','取引日','摘要・名称','内容・変更点','変更理由','記録日時(UTC)','対象種別コード','対象ID','操作コード','変更前JSON','変更後JSON'],
    ...state.history.map(row=>[row.id,row.recorded_jst,row.entity_label,row.target_label,row.operation_label,row.entry_date,row.description,row.summary,row.reason,row.changed_at,row.entity_type,row.entity_id,row.action,row.before_json,row.after_json])]);
  if(!['journal','general-ledger'].includes(kind))throw new Error('出力する帳簿を選択してください');
  const lines=kind==='journal'?state.entries.flatMap(entry=>entry.lines):state.generalLedger;
  const headers=['日付','仕訳番号','行番号','摘要','科目コード','勘定科目','補助科目','借方金額','貸方金額','税区分','インボイス区分','行摘要','元仕訳ID','原本SHA256','修正履歴ID','元の補助科目','タグ'];
  if(kind==='general-ledger')headers.push('年内増減累計(期首残高未照合)');
  return csv([headers,...lines.map(line=>{
    const values=[line.occurred_on,line.entry_no,line.line_label,line.description,line.account_code,line.account,line.sub_account_name,
      line.debit_yen,line.credit_yen,line.tax_long_name||line.tax_name||line.tax_code,line.invoice_class,line.memo,line.source_journal_id,line.source_sha256,line.revision_id,line.original_sub_account_name,line.tags.join(' / ')];
    if(kind==='general-ledger')values.push(line.year_net_yen);
    return values;
  })]);
}
export function backupLedger(db,directory='work/backups') {
  mkdirSync(directory,{recursive:true});
  const folder=mkdtempSync(path.join(directory,'manual-'));
  const file=path.resolve(folder,'ledger.sqlite');
  db.prepare('VACUUM INTO ?').run(file);
  const restored=new DatabaseSync(file,{readOnly:true});
  try {
    if(restored.prepare('PRAGMA quick_check').get().quick_check!=='ok'||restored.prepare('PRAGMA foreign_key_check').all().length)
      throw new Error('バックアップの整合性を確認できませんでした');
  }finally{restored.close();}
  const manifest={created_at:new Date().toISOString(),sha256:createHash('sha256').update(readFileSync(file)).digest('hex'),file:'ledger.sqlite'};
  writeFileSync(path.join(folder,'manifest.json'),JSON.stringify(manifest,null,2));
  return {file,manifest};
}
