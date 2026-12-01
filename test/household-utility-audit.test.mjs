import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
import {ensurePlanner} from '../src/planner.mjs';
import {householdAnalysis,householdSummary} from '../src/household-analysis.mjs';
import {utilityType,utilityJournalOriginal} from '../src/household-utility-audit.mjs';
function fixture(t){const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());return db;}
function journal(db,{date='2020-01-23',description='東北電力(2020/01)',amount=1000,other='未払金',refund=false,status='posted',external='utility',key=null}){
 const account=(name,kind)=>{const a=db.prepare('SELECT id FROM accounts WHERE name=?').get(name);return a?.id||Number(db.prepare('INSERT INTO accounts(code,name,kind,normal_side) VALUES(?,?,?,?)').run('test:'+name,name,kind,kind==='expense'?'debit':'credit').lastInsertRowid);};
 const water=account('水道光熱費','expense'),counter=account(other,other==='未払金'?'liability':other==='事業主貸'?'equity':'asset');
 const original={id:external,transaction_date:date,branches:[{debitor:{account_name:refund?other:'水道光熱費',value:amount},creditor:{account_name:refund?'水道光熱費':other,value:amount,sub_account_name:'テストカード'},remark:description}]},payload=JSON.stringify({journals:[original]}),sha=createHash('sha256').update(payload).digest('hex');
 const snapshot=Number(db.prepare('INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES(?,?,?,?,?,?)').run('moneyforward','office/'+date.slice(0,4),'api_getJournals',JSON.stringify({external}),payload,sha).lastInsertRowid);
 const id=Number(db.prepare('INSERT INTO journal_entries(entry_no,occurred_on,description,status) VALUES(?,?,?,?)').run('MF:'+external,date,description,status).lastInsertRowid);
 db.prepare('INSERT INTO journal_lines(journal_entry_id,line_no,account_id,debit_yen,credit_yen) VALUES(?,?,?,?,?)').run(id,1,water,refund?0:amount,refund?amount:0);
 db.prepare('INSERT INTO journal_lines(journal_entry_id,line_no,account_id,debit_yen,credit_yen) VALUES(?,?,?,?,?)').run(id,2,counter,refund?amount:0,refund?0:amount);
 db.prepare('INSERT INTO moneyforward_journals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id,'office',Number(date.slice(0,4)),external,id,'journal_entry','JOURNAL_TYPE_NORMAL',1,key,snapshot,sha,'');return id;
}
const put=(db,id,date,description,amount,category)=>importRows(db,[{source:'fixture',source_account:'銀行',external_id:id,occurred_on:date,description,amount_yen:amount,category}]);

test('明細に欠けたカード払いの電気・ガスをMF原本から補完し、照合済み水道と家事按分を二重加算しない',t=>{
 const db=fixture(t);put(db,'water','2020-01-16','水道料金',-2000,'水道・光熱費 / 水道代');
 journal(db,{description:'東北電力',amount:1000});journal(db,{date:'2020-01-17',description:'仙台市ガス局',amount:1500,external:'gas'});journal(db,{date:'2020-01-16',description:'水道料金',amount:2000,external:'water'});journal(db,{date:'2020-12-31',description:'家事按分',amount:2000,refund:true,other:'事業主貸',external:'allocation'});
 const params={month:'2026-11',base_year:'2020',utilities:'journal'},before=JSON.stringify(db.prepare('SELECT * FROM source_transactions').all());const a=householdAnalysis(db,params,'2026-11-29');
 assert.equal(a.base.total_yen,4500);assert.equal(a.base.utility_audit.supplement_count,2);assert.equal(a.base.utility_audit.matched_count,1);assert.equal(a.base.utility_audit.adjustment_count,1);
 assert.equal(householdAnalysis(db,{...params,utilities:'sources'},'2026-11-29').base.total_yen,2000);
 assert.equal(householdAnalysis(db,{...params,scope:'consumption'},'2026-11-29').base.total_yen,2000);assert.equal(JSON.stringify(db.prepare('SELECT * FROM source_transactions').all()),before);
 const original=utilityJournalOriginal(db,a.base.utility_audit.supplements.find(r=>r.utility_kind==='電気').journal_id);assert.equal(original.checksum_ok,true);assert.equal(original.original.branches[0].debitor.value,1000);
});
test('同額の別用途だけで一致とせず、曖昧な光熱費や下書きを無条件に補完しない',t=>{
 const db=fixture(t);put(db,'food','2020-01-23','食料品',-1000,'食費');journal(db,{amount:1000});journal(db,{amount:1000,external:'draft',status:'draft'});journal(db,{description:'光熱費',amount:3000,external:'ambiguous'});
 const r=householdAnalysis(db,{month:'2026-11',base_year:'2020',utilities:'journal'},'2026-11-29');assert.equal(r.base.total_yen,2000);assert.equal(r.base.utility_audit.supplement_count,1);assert.equal(r.base.utility_audit.review_count,1);
});
test('既存の原本キーで結ばれた支払は日付が離れても再加算を保留する',t=>{
 const db=fixture(t);put(db,'key','2020-02-10','東北電力',-1000,'水道・光熱費 / 電気代');journal(db,{key:'key'});const r=householdAnalysis(db,{month:'2026-11',base_year:'2020',utilities:'journal'},'2026-11-29');assert.equal(r.base.total_yen,1000);assert.equal(r.base.utility_audit.review_count,1);assert.equal(r.base.utility_audit.supplement_count,0);
});
test('返金は銀行との反対仕訳なら差し引き、未払金の増減や年末振替を支出に混ぜない',t=>{
 const db=fixture(t);journal(db,{amount:2000});journal(db,{amount:300,refund:true,other:'普通預金',external:'refund',description:'東北電力 返金'});const r=householdAnalysis(db,{month:'2026-11',base_year:'2020',utilities:'journal'},'2026-11-29');assert.equal(r.base.total_yen,1700);
});
test('ガス・灯油という複合分類や電気ケトルを、家庭用ガス・電気の記録として数えない',()=>{
 assert.equal(utilityType('ENEOS-SS','水道・光熱費 / ガス・灯油代'),'灯油・ガス（未区別）');assert.equal(utilityType('象印 電気ケトル','家具・家電'),'その他');assert.equal(utilityType('ガス料','水道・光熱費 / ガス・灯油代'),'ガス');
});
test('同じ取得明細キーの複数仕訳を二重に補完せず、仕訳だけの月を収入0円と判定しない',t=>{
 const db=fixture(t);journal(db,{key:'duplicate',external:'one'});journal(db,{key:'duplicate',external:'two'});
 const a=householdAnalysis(db,{month:'2026-11',base_year:'2020',utilities:'journal'},'2026-11-29');assert.equal(a.base.utility_audit.review_count,2);assert.equal(a.base.utility_audit.supplement_count,0);
 for(let i=0;i<12;i++){const date=new Date(Date.UTC(2025,10+i,10)).toISOString().slice(0,10);journal(db,{date,amount:1000,external:date});}
 const s=householdSummary(db,{month:'2026-11'},'2026-11-29');assert.equal(s.monthly_yen,null);assert.equal(s.supplement_yen,0);assert.equal(s.unapplied_utility_candidates_yen,12000);assert.equal(s.net_yen,null);
});
test('年間収支とホームサマリーで投資回収・分配金・借入を分離し、範囲を変えても全体収支を維持する',t=>{
 const db=fixture(t);for(const year of [2020,2025,2026])for(let m=1;m<=12;m++){const date=year+'-'+String(m).padStart(2,'0')+'-10';for(const [id,description,amount,category]of [['spend','食料品',-1000,'食費'],['sales','売掛金 回収',800,'事業・副業'],['dividend','投信分配金',1000,'投資'],['redeem','投資信託受取金',10000,'投資'],['loan','借入金',10000,'収入']])put(db,id+date,date,description,amount,category);}
 const params={month:'2026-11'},r=householdAnalysis(db,params,'2026-11-29'),s=householdSummary(db,params,'2026-11-29');assert.equal(r.target.income.total_yen,9600);assert.equal(r.target.income.net_yen,-2400);assert.equal(r.target.income.deficit_months,12);assert.equal(r.target.income.monthly.reduce((n,m)=>n+m.net_yen,0),-2400);assert.equal(s.net_yen,-2400);assert.equal(s.monthly_yen,1000);assert.equal(householdAnalysis(db,{...params,scope:'consumption'},'2026-11-29').target.income.net_yen,-2400);
});
