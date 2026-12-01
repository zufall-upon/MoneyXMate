import {createHash} from 'node:crypto';
import {postEntry} from './db.mjs';
import {yearValue} from './closing.mjs';
import {isCalendarDate} from './mcp-history.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function text(value,label) {if(typeof value!=='string'||!value.trim()||value.length>10000)throw new Error(label+'を確認してください');return value.trim();}
function originalLine(db,id) {
  const line=db.prepare(`SELECT l.*,e.entry_no,e.occurred_on,e.status,a.name account,d.sub_account_id,d.sub_account_name,
      m.source_sha256 original_snapshot_sha256
    FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN accounts a ON a.id=l.account_id
    LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
    LEFT JOIN moneyforward_journals m ON m.journal_entry_id=e.id WHERE l.id=?`).get(id);
  if(!line||line.status!=='posted')throw new Error('確定済みの修正元仕訳を確認できません');
  return line;
}
function currentAllocation(db,line) {
  const revision=db.prepare('SELECT * FROM journal_line_revisions WHERE journal_line_id=? ORDER BY version DESC LIMIT 1').get(line.id);
  return {revision,allocations:revision?JSON.parse(revision.after_json):[{
    debit_yen:line.debit_yen,credit_yen:line.credit_yen,sub_account_key:line.sub_account_id==null?null:'id:'+line.sub_account_id,sub_account_name:line.sub_account_name
  }]};
}
export function sourceLineFingerprint(db,id) {return hash(originalLine(db,id));}
export function revisionTargets(db,accountId) {
  const originals=db.prepare(`SELECT DISTINCT 'id:'||d.sub_account_id key,d.sub_account_name name
    FROM moneyforward_journal_lines d JOIN journal_lines l ON l.id=d.journal_line_id WHERE l.account_id=? AND d.sub_account_id IS NOT NULL`).all(accountId);
  return [...originals,...db.prepare('SELECT key,name FROM local_sub_accounts WHERE account_id=?').all(accountId)];
}
export function reviseSubaccounts(db,input) {
  const key=text(input.correction_key,'修正キー'),reason=text(input.reason,'修正理由');
  if(!input.evidence||!Object.keys(input.evidence).length)throw new Error('修正根拠が必要です');
  db.exec('SAVEPOINT revise_subaccount');
  try {
    const line=originalLine(db,input.line_id);
    if(line.account!=='未払金')throw new Error('この修正は未払金の補助科目だけに対応しています');
    if(sourceLineFingerprint(db,line.id)!==input.source_sha256)throw new Error('修正元の内容が変わっています');
    const targets=revisionTargets(db,line.account_id);
    if(!Array.isArray(input.allocations)||!input.allocations.length||input.allocations.length>50)throw new Error('補助科目への配分を確認してください');
    const seen=new Set();
    const after=input.allocations.map(segment=>{
      const target=segment.sub_account_key==null?{key:null,name:null}:targets.find(target=>target.key===segment.sub_account_key);
      if(!target||seen.has(target.key))throw new Error('補助科目が不明か配分先が重複しています');seen.add(target.key);
      const debit=segment.debit_yen,credit=segment.credit_yen;
      if(!Number.isSafeInteger(debit)||!Number.isSafeInteger(credit)||debit<0||credit<0||
        !((debit>0&&credit===0)||(credit>0&&debit===0)))throw new Error('配分金額を確認してください');
      if((line.debit_yen>0&&credit>0)||(line.credit_yen>0&&debit>0))throw new Error('借方・貸方は変更できません');
      return {debit_yen:debit,credit_yen:credit,sub_account_key:target.key,sub_account_name:target.name};
    });
    if(after.reduce((n,s)=>n+s.debit_yen,0)!==line.debit_yen||after.reduce((n,s)=>n+s.credit_yen,0)!==line.credit_yen)throw new Error('配分額が元の仕訳金額と一致しません');
    const existing=db.prepare('SELECT * FROM journal_line_revisions WHERE correction_key=?').get(key);
    if(existing) {
      if(existing.journal_line_id!==line.id||existing.after_json!==JSON.stringify(after))throw new Error('同じ修正キーに異なる内容があります');
      db.exec('RELEASE revise_subaccount');return {changed:false,id:existing.id};
    }
    const current=currentAllocation(db,line);
    if((current.revision?.version??0)!==input.expected_version)throw new Error('修正内容が更新されています。再確認してください');
    if(current.revision&&current.revision.source_sha256!==input.source_sha256)throw new Error('修正元と履歴の対応を確認できません');
    const result=db.prepare(`INSERT INTO journal_line_revisions(journal_line_id,version,correction_key,source_sha256,before_json,after_json,reason,evidence_json)
      VALUES(?,?,?,?,?,?,?,?)`).run(line.id,input.expected_version+1,key,input.source_sha256,JSON.stringify(current.allocations),JSON.stringify(after),reason,JSON.stringify(input.evidence));
    const id=Number(result.lastInsertRowid);
    db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('journal_line_revision',?,'reclassify',?,?)")
      .run(id,JSON.stringify(current.allocations),JSON.stringify({allocations:after,reason,evidence:input.evidence}));
    db.exec('RELEASE revise_subaccount');return {changed:true,id};
  }catch(error){db.exec('ROLLBACK TO revise_subaccount; RELEASE revise_subaccount');throw error;}
}
export function reverseSubaccountRevision(db,id,reason) {
  const old=db.prepare('SELECT * FROM journal_line_revisions WHERE id=?').get(id);
  if(!old)throw new Error('修正履歴が見つかりません');
  const line=originalLine(db,old.journal_line_id),current=currentAllocation(db,line);
  if(current.revision?.id!==old.id)throw new Error('後続の修正があります。最新の履歴から戻してください');
  return reviseSubaccounts(db,{line_id:line.id,expected_version:old.version,source_sha256:old.source_sha256,
    correction_key:'reverse:'+id,allocations:JSON.parse(old.before_json),reason,evidence:{reverses_revision:id}});
}
export function postBalanceCorrection(db,{correction_key,entry,reason,evidence}) {
  text(correction_key,'修正キー');text(reason,'修正理由');
  if(!evidence||!Object.keys(evidence).length)throw new Error('修正根拠が必要です');
  if(!isCalendarDate(entry.occurred_on))throw new Error('補正仕訳の日付を確認してください');
  for(const line of entry.lines??[]) {
    const account=db.prepare('SELECT kind FROM accounts WHERE id=?').get(line.account_id);
    if(!['asset','liability'].includes(account?.kind))throw new Error('この機能は資産・負債の移行補正だけに対応しています');
    if(!Number.isSafeInteger(line.debit_yen??0)||!Number.isSafeInteger(line.credit_yen??0)||
      (line.debit_yen??0)<0||(line.credit_yen??0)<0)throw new Error('補正金額は円単位の整数で指定してください');
  }
  if(!Number.isSafeInteger((entry.lines??[]).reduce((sum,line)=>sum+(line.debit_yen??0),0))||
    !Number.isSafeInteger((entry.lines??[]).reduce((sum,line)=>sum+(line.credit_yen??0),0)))throw new Error('補正合計金額の範囲を確認してください');
  const entryHash=hash(entry);
  db.exec('SAVEPOINT balance_correction');
  try {
    const old=db.prepare('SELECT * FROM journal_correction_links WHERE correction_key=?').get(correction_key);
    if(old) {
      if(old.entry_sha256!==entryHash)throw new Error('同じ修正キーに異なる補正があります');
      const saved=db.prepare('SELECT * FROM journal_entries WHERE id=?').get(old.journal_entry_id);
      const stored=db.prepare('SELECT account_id,debit_yen,credit_yen,tax_code,invoice_class,memo FROM journal_lines WHERE journal_entry_id=? ORDER BY line_no').all(old.journal_entry_id);
      const normalized=entry.lines.map(line=>({account_id:line.account_id,debit_yen:line.debit_yen||0,credit_yen:line.credit_yen||0,
        tax_code:line.tax_code||'OUT_OF_SCOPE',invoice_class:line.invoice_class||'NONE',memo:line.memo||null}));
      if(!saved||saved.status!=='posted'||saved.occurred_on!==entry.occurred_on||saved.description!==entry.description||JSON.stringify(stored)!==JSON.stringify(normalized))throw new Error('保存済みの補正仕訳が変更されています');
      db.exec('RELEASE balance_correction');return {changed:false,id:old.journal_entry_id};
    }
    const result=postEntry(db,entry,{withinTransaction:true,auditAction:'balance_correction'});
    db.prepare('INSERT INTO journal_correction_links(journal_entry_id,correction_key,reason,evidence_json,entry_sha256) VALUES(?,?,?,?,?)')
      .run(result.id,correction_key,reason,JSON.stringify(evidence),entryHash);
    db.exec('RELEASE balance_correction');return {changed:true,id:result.id};
  }catch(error){db.exec('ROLLBACK TO balance_correction; RELEASE balance_correction');throw error;}
}
export function saveReconciliationCase(db,{key,year,title,status,data}) {
  year=yearValue(year);text(key,'確認項目キー');text(title,'確認項目名');
  if(!['pending','resolved'].includes(status))throw new Error('確認状態を確認してください');
  const before=db.prepare('SELECT * FROM reconciliation_cases WHERE key=?').get(key);
  if(before&&before.year!==year)throw new Error('確認項目の年度は変更できません');
  const value={key,year,title,status,data_json:JSON.stringify(data)};
  if(before&&before.year===year&&before.title===title&&before.status===status&&before.data_json===value.data_json)return;
  db.prepare(`INSERT INTO reconciliation_cases(key,year,title,status,data_json) VALUES(?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET title=excluded.title,status=excluded.status,data_json=excluded.data_json,updated_at=CURRENT_TIMESTAMP`).run(key,year,title,status,value.data_json);
  db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('reconciliation_case',0,?,?,?)")
    .run(before?'update':'create',before?JSON.stringify(before):null,JSON.stringify(value));
}
export function reconciliationState(db,year) {
  year=yearValue(year);
  const balances=table=>db.prepare(`SELECT a.id account_id,a.name account,COALESCE(d.sub_account_name,'補助科目なし') sub_account,
      SUM(CASE WHEN a.normal_side='debit' THEN l.debit_yen-l.credit_yen ELSE l.credit_yen-l.debit_yen END) balance_yen
    FROM ${table} l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN accounts a ON a.id=l.account_id
    ${table==='journal_lines'?'LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id':'LEFT JOIN effective_journal_lines d ON d.id=l.id AND d.segment_no=l.segment_no'}
    LEFT JOIN journal_correction_links c ON c.journal_entry_id=e.id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? AND a.name IN ('未払金','前払金','車両運搬具')
      ${table==='journal_lines'?'AND c.journal_entry_id IS NULL':''}
    GROUP BY a.id,d.sub_account_name ORDER BY a.name,sub_account`).all(`${year}-01-01`,`${year}-12-31`);
  const revisions=db.prepare(`SELECT r.*,e.entry_no,e.occurred_on,e.description,l.line_no FROM journal_line_revisions r
    JOIN journal_lines l ON l.id=r.journal_line_id JOIN journal_entries e ON e.id=l.journal_entry_id
    WHERE e.occurred_on BETWEEN ? AND ? ORDER BY r.id`).all(`${year}-01-01`,`${year}-12-31`)
    .map(r=>({...r,before:JSON.parse(r.before_json),after:JSON.parse(r.after_json),evidence:JSON.parse(r.evidence_json)}));
  const additions=db.prepare(`SELECT c.*,e.entry_no,e.occurred_on,e.description FROM journal_correction_links c JOIN journal_entries e ON e.id=c.journal_entry_id
    WHERE e.occurred_on BETWEEN ? AND ?`).all(`${year}-01-01`,`${year}-12-31`);
  const cases=db.prepare('SELECT * FROM reconciliation_cases WHERE year=? ORDER BY key').all(year).map(row=>({...row,data:JSON.parse(row.data_json)}));
  const negatives=db.prepare(`SELECT a.name account,SUM(CASE WHEN a.normal_side='debit' THEN l.debit_yen-l.credit_yen ELSE l.credit_yen-l.debit_yen END) balance_yen
    FROM effective_journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN accounts a ON a.id=l.account_id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? AND a.name IN ('現金','売掛金','車両運搬具') GROUP BY a.id HAVING balance_yen<0`).all(`${year}-01-01`,`${year}-12-31`);
  const blockers=cases.filter(row=>row.status==='pending').map(row=>row.title);
  blockers.push(...negatives.map(row=>row.account+'のマイナス残高'));
  if(!cases.some(row=>row.key==='yearend-actual-balances:'+year))blockers.push(`${year}年12月31日の実残高との照合`);
  return {year,before:balances('journal_lines'),after:balances('effective_journal_lines'),revisions,additions,cases,
    next_year:{year:year+1,ready:blockers.length===0,blocking_reasons:blockers,
      reason:blockers.length?'確認項目が残っているため、開始残高はまだ確定していません。':'開始残高作成のための残高確認が完了しています。',negative_accounts:negatives}};
}
