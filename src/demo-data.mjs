// Deliberately fictional fixtures, used only in a separate demo dataset.
import {importRows} from './db.mjs';
import {ensurePlanner,savePlanner} from './planner.mjs';
import {newPlannerInput} from './planner-model.mjs';
import {saveLocalJournal,sourceHash} from './bookkeeping.mjs';
import {ensureApplicationSettings,saveApplicationSettings,japanToday} from './application-settings.mjs';
export function seedDemo(db,today=japanToday()){
 ensurePlanner(db);ensureApplicationSettings(db);
 if(db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n||db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n||db.prepare('SELECT COUNT(*) n FROM planner_scenarios').get().n)throw Error('デモは空の専用帳簿にだけ作成できます');
 const year=Number(today.slice(0,4)),month=today.slice(0,7),at=day=>month+'-'+String(Math.min(day,Number(today.slice(8)))).padStart(2,'0');
 db.prepare('INSERT INTO application_settings VALUES(1,0,?,CURRENT_TIMESTAMP)').run(JSON.stringify({demo:true}));
 saveApplicationSettings(db,{expected_version:0,bookkeeping_start:year+'-01-01',reason:'架空データのデモ用設定'});
 const examples=[['sample-income','株式会社サンプル 制作代金',300000,'事業・副業','売上高',2],['sample-food','サンプルスーパー 食料品',-6800,'食費 / 食料品','事業主貸',5],['sample-web','デモ開発サービス 月額',-6000,'事業経費','通信費',8],['sample-dining','サンプル食堂',-2400,'食費 / 外食','事業主貸',12],['sample-daily','サンプル日用品店',-1800,'日用品','事業主貸',15]];
 const account=name=>db.prepare('SELECT id FROM accounts WHERE name=?').get(name)?.id;
 for(const [id,description,amount,category,counter,day] of examples){
  importRows(db,[{source:'demo',source_account:'fictional-bank',source_account_label:'架空銀行・デモ普通預金',external_id:id,occurred_on:at(day),description,amount_yen:amount,category,raw:{fictional:true}}]);
  const source=db.prepare('SELECT * FROM source_transactions WHERE source=? AND external_id=?').get('demo',id);
  const rows=amount>0?[[account('普通預金'),amount,0],[account(counter),0,amount]]:[[account(counter),-amount,0],[account('普通預金'),0,-amount]];
  saveLocalJournal(db,{request_key:'demo-'+id,source_transaction_id:source.id,source_sha256:sourceHash(source),occurred_on:at(day),description:'【架空】'+description,status:'posted',lines:rows.map(([account_id,debit_yen,credit_yen])=>({account_id,debit_yen,credit_yen,tax_code:'OUT_OF_SCOPE',invoice_class:'INVOICE_KIND_NOT_TARGET'}))});
 }
 const input=newPlannerInput(year,today);input.name='架空データの家計・事業プラン';input.note='すべて架空の金額・条件です。実際の帳簿・税額ではありません。';
 input.monthly_sales.forEach(m=>{m.amount=m.month===Number(month.slice(5))?300000:0;m.receipt_date=at(2);});
 input.tax={...input.tax,blue:0,resident_levy:0,resident_exempt:true,business_rate:0,business_months:12,consumption_method:'manual',consumption_manual:0};
 input.items=[['food','食費',45000,0],['web','開発サービス',6000,100],['daily','日用品',10000,0]].map(([key,label,monthly_yen,expense_pct])=>({key,label,monthly_yen,kind:'expense',expense_pct,deduction_kind:'none',months:Array.from({length:12},(_,i)=>i+1),day:28,lag:0,confirmed:true,reason:'架空データのデモ'}));
 savePlanner(db,{request_key:'fictional-demo-plan',input});
 return {fictional:true,month,transactions:examples.length};
}
