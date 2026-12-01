import {DatabaseSync} from 'node:sqlite';
// Inspect an existing file without changing it. Never add our schema to an
// unrelated SQLite database, or replace a missing selected ledger with a new one.
export function assertLedgerIdentity(file){
 let db;try{db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA trusted_schema=OFF');
  for(const [table,columns] of [['accounts','id,code,name'],['source_transactions','id,occurred_on,description,amount_yen'],['journal_entries','id,occurred_on,status'],['journal_lines','id,journal_entry_id,debit_yen,credit_yen'],['audit_log','id,entity_type'],['mcp_snapshots','id,provider,payload_json']])db.prepare('SELECT '+columns+' FROM '+table+' LIMIT 0').all();
 }catch{throw Error('選択したファイルはMoneyOwnMateの帳簿として確認できません。ファイルの場所やバックアップを確認してください。空の帳簿で置き換えたり、別のDBへ書き込んだりはしません');}finally{db?.close();}
}
