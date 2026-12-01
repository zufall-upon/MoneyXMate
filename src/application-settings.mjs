import {isCalendarDate} from './mcp-history.mjs';
export const japanToday=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});
export function ensureApplicationSettings(db){db.exec('CREATE TABLE IF NOT EXISTS application_settings(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,value_json TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');}
export function applicationSettings(db){
 const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='application_settings'").get(),row=exists?db.prepare('SELECT * FROM application_settings WHERE id=1').get():null;
 const data=row?JSON.parse(row.value_json):{};
 return {version:row?.version||0,merchant_rules:Array.isArray(data.merchant_rules)?data.merchant_rules:[],investment_scope:{exclude_retirement:data.investment_scope?.exclude_retirement===true},bookkeeping_start:data.bookkeeping_start||null,setup_complete:data.setup_complete===true,demo:data.demo===true,updated_at:row?.updated_at||null};
}
export const bookkeepingStart=db=>applicationSettings(db).bookkeeping_start;
export const canBookDate=(db,date)=>!!bookkeepingStart(db)&&isCalendarDate(date)&&date>=bookkeepingStart(db);
export function saveApplicationSettings(db,input){
 ensureApplicationSettings(db);const before=applicationSettings(db);
 if(Number(input.expected_version)!==before.version)throw Error('設定が更新されています。読み直してください');
 if(!isCalendarDate(input.bookkeeping_start)||input.bookkeeping_start<'1900-01-01'||input.bookkeeping_start>'2200-12-31')throw Error('記帳を開始する日を指定してください');
 const merchant_rules=input.merchant_rules===undefined?before.merchant_rules:input.merchant_rules;
 if(!Array.isArray(merchant_rules)||merchant_rules.length>100||merchant_rules.some(r=>!r||typeof r.text!=='string'||!r.text.trim()||r.text.length>200||!['food:groceries','food:dining','food:other','household','business'].includes(r.purpose)))throw Error('用途ルールの摘要と用途を確認してください');
 const investment_scope=input.investment_scope===undefined?before.investment_scope:input.investment_scope;
 if(!investment_scope||typeof investment_scope.exclude_retirement!=='boolean')throw Error('投資の集計範囲を確認してください');
 const after={investment_scope:{exclude_retirement:investment_scope.exclude_retirement},bookkeeping_start:input.bookkeeping_start,setup_complete:true,demo:before.demo,merchant_rules:merchant_rules.map(r=>({text:r.text.trim(),purpose:r.purpose}))};
 db.exec('SAVEPOINT application_preferences');try{
  db.prepare('INSERT INTO application_settings VALUES(1,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET version=excluded.version,value_json=excluded.value_json,updated_at=CURRENT_TIMESTAMP').run(before.version+1,JSON.stringify(after));
  db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('application_settings',1,'save',?,?)").run(JSON.stringify(before),JSON.stringify({...after,reason:String(input.reason||'画面から記帳の開始日を設定')}));
  db.exec('RELEASE application_preferences');return applicationSettings(db);
 }catch(e){db.exec('ROLLBACK TO application_preferences; RELEASE application_preferences');throw e;}
}
