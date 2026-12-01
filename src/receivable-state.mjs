import {createHash} from 'node:crypto';

export const arHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function hasReceivables(db){return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='receivable_documents'").get();}
export function ensureReceivables(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS receivable_documents(key TEXT PRIMARY KEY,version INTEGER NOT NULL,value_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS receivable_receipts(key TEXT PRIMARY KEY,version INTEGER NOT NULL,state TEXT NOT NULL,value_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS receivable_realizations(key TEXT PRIMARY KEY,version INTEGER NOT NULL,state TEXT NOT NULL,value_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS receivable_aliases(key TEXT PRIMARY KEY,version INTEGER NOT NULL,value_json TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS receivable_requests(key TEXT PRIMARY KEY,request_sha256 TEXT NOT NULL,response_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS receivable_history(id INTEGER PRIMARY KEY,entity_type TEXT NOT NULL,entity_key TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,reason TEXT NOT NULL,before_json TEXT,after_json TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER IF NOT EXISTS receivable_history_no_update BEFORE UPDATE ON receivable_history BEGIN SELECT RAISE(ABORT,'売掛金の履歴は変更できません');END;
    CREATE TRIGGER IF NOT EXISTS receivable_history_no_delete BEFORE DELETE ON receivable_history BEGIN SELECT RAISE(ABORT,'売掛金の履歴は削除できません');END;
  `);
}
const tables={document:'receivable_documents',receipt:'receivable_receipts',realization:'receivable_realizations',alias:'receivable_aliases'};
export function arRows(db,kind){if(!hasReceivables(db))return [];return db.prepare('SELECT * FROM '+tables[kind]).all().map(row=>({...JSON.parse(row.value_json),key:row.key,version:row.version,...(row.state?{state:row.state}:{})}));}
export function arPut(db,kind,key,value,{expected_version=0,state,action,reason}={}){
  const table=tables[kind],before=db.prepare('SELECT * FROM '+table+' WHERE key=?').get(key);
  if((before?.version||0)!==Number(expected_version))throw Error('売掛金の状態が更新されています。再読み込みしてください');
  const version=(before?.version||0)+1,after={...value,key,version,...(state?{state}:{})};
  if(before)db.prepare('UPDATE '+table+' SET version=?,value_json=?,updated_at=CURRENT_TIMESTAMP'+(state?',state=?':'')+' WHERE key=?').run(version,JSON.stringify(after),...(state?[state]:[]),key);
  else db.prepare('INSERT INTO '+table+'(key,version,value_json'+(state?',state':'')+') VALUES(?,?,?'+(state?',?':'')+')').run(key,version,JSON.stringify(after),...(state?[state]:[]));
  db.prepare('INSERT INTO receivable_history(entity_type,entity_key,version,action,reason,before_json,after_json) VALUES(?,?,?,?,?,?,?)').run(kind,key,version,action||'update',String(reason||'状態を更新'),before?.value_json||null,JSON.stringify(after));
  return after;
}
export function arTransaction(db,input,fn){
  ensureReceivables(db);if(!String(input.request_key||'').trim()||String(input.request_key).length>100)throw Error('登録キーが必要です');
  const hash=arHash(input);db.exec('SAVEPOINT receivable_change');
  try{const prior=db.prepare('SELECT * FROM receivable_requests WHERE key=?').get(input.request_key);if(prior){if(prior.request_sha256!==hash)throw Error('同じ登録キーの内容が変わっています');db.exec('RELEASE receivable_change');return {...JSON.parse(prior.response_json),duplicate:true};}
    const result=fn();db.prepare('INSERT INTO receivable_requests(key,request_sha256,response_json) VALUES(?,?,?)').run(input.request_key,hash,JSON.stringify(result));db.exec('RELEASE receivable_change');return result;
  }catch(e){db.exec('ROLLBACK TO receivable_change; RELEASE receivable_change');throw e;}
}
export function arJournalHash(db,id){
  const e=db.prepare('SELECT occurred_on,description,status,source_transaction_id FROM journal_entries WHERE id=?').get(id);
  if(!e)return null;
  return arHash({entry:e,lines:db.prepare('SELECT account_id,debit_yen,credit_yen,tax_code,invoice_class,memo,sub_account_key,sub_account_name FROM effective_journal_lines WHERE journal_entry_id=? ORDER BY line_no,segment_no').all(id)});
}
// Financial mutations use the existing editor. Managed journals are locked to
// the receivables operation so the subledger and general ledger cannot diverge.
export function guardReceivableJournal(db,{id,sourceId,sourceIds=[],receivable=false}){
  if(receivable||!hasReceivables(db))return;
  const docs=arRows(db,'document'),receipts=arRows(db,'receipt').filter(r=>r.state==='active');
  if(id&&(docs.some(d=>d.journal_id===id)||receipts.some(r=>r.journal_id===id)))throw Error('売掛管理と連動する仕訳です。「売掛金・入金」の画面から操作してください');
  if(sourceId&&receipts.some(r=>[sourceId,...sourceIds].some(x=>r.source_ids?.includes(x))))throw Error('売掛金の入金に照合済みです。「売掛金・入金」から回収仕訳を作成してください');
}
export function receivableSourceTask(db,ids){
  return arRows(db,'receipt').find(r=>r.state==='active'&&r.source_ids?.some(id=>ids.includes(id)));
}
