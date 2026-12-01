import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openLedger} from './fixture-ledger.mjs';import {importRows,postEntry} from '../src/db.mjs';
import {newPlannerInput} from './fixture-planner.mjs';import {calculatePlanner,basicDeduction,incomeBand,validatePlanner} from '../src/planner-model.mjs';
import {ensurePlanner,importPlannerExcel,plannerState,plannerSheet,plannerScenario,newPlanner,previewPlanner,savePlanner,duplicatePlanner,plannerActuals} from '../src/planner.mjs';
import {readPlannerXlsx,defaultsFromSheet} from '../src/planner-excel.mjs';
import {backupLedger} from '../src/books.mjs';
import {buildYearEndForecast} from '../src/planner-forecast.mjs';
import {forecastCash,excelComparison} from '../src/planner-cash.mjs';
import {estimateVat,reservePeriod} from '../src/planner-vat.mjs';
import {plannerTaxEvidence} from '../src/planner-evidence.mjs';

function neutral(){const x=newPlannerInput(2027,'2026-11-26');x.monthly_sales.forEach(r=>r.amount=0);Object.assign(x.tax,{conditions_confirmed:true,resident_levy:5000,business_rate:5,consumption_method:'manual',consumption_manual:0});x.balances=[{key:'bank',label:'銀行',amount:1000000,date:'2027-01-01',source:'確認済み'}];x.balances_confirmed=true;x.tax_funds=[];return x;}
function item(extra={}){return {key:'cost',label:'生活費',monthly_yen:1000,kind:'expense',expense_pct:0,deduction_kind:'none',months:[1,2,3,4,5,6,7,8,9,10,11,12],day:10,lag:0,account:'銀行',confirmed:true,actual_months:{},...extra};}
function fresh(t){const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());return db;}
// A fixture OOXML ZIP, including formulas, cached values, phonetics and XML entities.
function zipFixture(){const files={
 'xl/workbook.xml':'<workbook><sheets><sheet name="202511_2026年" r:id="r1"/><sheet name="古い案" r:id="r2"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>',
 'xl/sharedStrings.xml':'<sst><si><t>電気</t><rPh sb="0" eb="1"><t>デンキ</t></rPh></si><si><t>顧客 &amp; A</t></si></sst>',
 'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="B6" t="s"><v>1</v></c><c r="C6"><v>100000</v></c><c r="D6"><f>C6*0.1</f><v>10000</v></c><c r="B32" t="s"><v>0</v></c><c r="C32"><v>1000</v></c><c r="D32"><f>C32*0.1</f><v>100</v></c></row></sheetData></worksheet>',
 'xl/worksheets/sheet2.xml':'<worksheet><sheetData><row><c r="B1" t="inlineStr"><is><t>保存値</t></is></c><c r="I1"><f t="shared" si="0" ref="I1:I2">$C$32+C32</f><v>2000</v></c><c r="I2"><f t="shared" si="0"/><v>3000</v></c></row></sheetData></worksheet>'};
 const chunks=[],central=[];let offset=0;for(const [name,value] of Object.entries(files)){const n=Buffer.from(name),data=Buffer.from(value),compressed=deflateRawSync(data),local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(8,8);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(n.length,26);chunks.push(local,n,compressed);const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(8,10);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);central.push(c,n);offset+=local.length+n.length+compressed.length;}
 const c=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(c.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...chunks,c,end]);
}

test('Excel履歴は数式・保存値・セル・年度を保全し、再取込で追加せず原本を更新できない',t=>{
 const db=fresh(t),bytes=zipFixture(),first=importPlannerExcel(db,bytes),second=importPlannerExcel(db,bytes);assert.equal(first.sheets,2);assert.equal(second.duplicate,true);
 const state=plannerState(db),sheet=plannerSheet(db,state.sheets[0].id);assert.equal(sheet.actual_year,null);assert.equal(plannerSheet(db,state.sheets[1].id).actual_year,null);
 assert.deepEqual(sheet.cells.find(c=>c.cell==='D32'),{cell:'D32',type:'n',style:null,value:100,formula:'C32*0.1'});assert.equal(sheet.cells.find(c=>c.cell==='B32').value,'電気');
 assert.equal(plannerSheet(db,state.sheets[1].id).cells.find(c=>c.cell==='I2').formula,'$C$32+C33');
 assert.deepEqual(Buffer.from(db.prepare('SELECT contents FROM planner_workbooks').get().contents),bytes);assert.throws(()=>db.exec('UPDATE planner_workbooks SET name=\'変更\''),/原本/);assert.throws(()=>db.exec('DELETE FROM planner_sheets'),/履歴/);
 assert.throws(()=>newPlanner(db,{year:2027,sheet_id:sheet.id,as_of:'2026-11-26'}),/変換する列を確認できません/);
 assert.throws(()=>readPlannerXlsx(Buffer.from('not excel')),/Excel/);
});
test('年払いを1月に全額配置し、四半期払い・月ずらしと月平均を分ける',()=>{
 const x=neutral();x.items=[item({months:[1]})];let r=calculatePlanner(x);assert.equal(r.monthly[0].cost,12000);assert.equal(r.monthly[11].cost,0);assert.equal(r.summary.before_tax_monthly_yen,-1000);
 x.items[0].months=[3,6,9,12];r=calculatePlanner(x);assert.deepEqual(r.monthly.map(m=>m.cost),[0,0,3000,0,0,3000,0,0,3000,0,0,3000]);
 x.items[0].lag=1;r=calculatePlanner(x);assert.equal(r.monthly[3].cost,3000);assert.equal(r.events.find(e=>e.date==='2028-01-10').amount,-3000);
});
test('月合計と顧客別は片方だけ、税込税抜・源泉徴収・翌年入金を区別する',()=>{
 const x=neutral();x.monthly_sales[0].amount=999999;x.monthly_sales[0].mode='details';x.sales=[{key:'client',name:'顧客',month:1,amount:100000,tax_mode:'net',tax_rate:10,withholding:10210,receipt_date:'2027-02-05',account:'銀行'}];
 let r=calculatePlanner(x);assert.equal(r.tax_basis.revenue_yen,110000);assert.equal(r.tax_basis.withholding_yen,10210);assert.equal(r.monthly[0].receipts,0);assert.equal(r.monthly[1].receipts,99790);
 x.sales[0].receipt_date='2028-01-05';r=calculatePlanner(x);assert.equal(r.tax_basis.revenue_yen,110000);assert.equal(r.monthly.reduce((n,m)=>n+m.receipts,0),0);
 x.monthly_sales[0].mode='total';r=calculatePlanner(x);assert.equal(r.tax_basis.revenue_yen,999999);
});
test('確認欄だけでは概算を止めず、真の金額欠落とゼロ入力を区別する',()=>{
 const x=neutral();x.tax.conditions_confirmed=false;let r=calculatePlanner(x);assert.equal(r.taxes.income,0);assert.equal(r.summary.monthly_free_yen,Math.round(-5000/12));assert.ok(r.assumptions.some(a=>a.includes('適用条件')));assert.equal(x.tax.conditions_confirmed,false);
 x.tax.conditions_confirmed=true;x.monthly_sales[0].amount=null;r=calculatePlanner(x);assert.equal(r.taxes.income,null);assert.equal(r.taxes.consumption,null);
 x.monthly_sales[0].amount=0;r=calculatePlanner(x);assert.equal(r.taxes.income,0);assert.equal(r.taxes.business,0);assert.equal(r.summary.monthly_free_yen,Math.round(-5000/12));
 x.balances[0].date='2026-12-31';r=calculatePlanner(x);assert.equal(r.summary.year_end_cash_yen,null);
});
test('対象年別基礎控除、所得税速算表、2027年付加税、消費税特例の年・適用条件',()=>{
 assert.equal(basicDeduction(2025,3000000),880000);assert.equal(basicDeduction(2027,4890000),1040000);assert.equal(basicDeduction(2027,4890001),670000);assert.equal(basicDeduction(2028,1320000),990000);
 const [,rate,offset]=incomeBand(7000000);assert.equal(7000000*rate-offset,974000);
 const x=neutral();x.monthly_sales.forEach(m=>m.amount=550000);x.items=[item({monthly_yen:100000,expense_pct:100})];x.tax.consumption_method='three';x.tax.consumption_eligible=true;
 const r=calculatePlanner(x);assert.equal(r.tax_basis.profit_yen,5400000);assert.equal(r.tax_basis.blue_yen,650000);assert.equal(r.tax_basis.basic_yen,1040000);assert.equal(r.tax_basis.base_tax_yen,314500);assert.equal(r.tax_basis.reconstruction_yen,3459);assert.equal(r.tax_basis.defense_yen,3145);assert.equal(r.taxes.income,321100);assert.equal(r.taxes.business,125000);assert.equal(r.taxes.consumption,180000);
 x.tax.consumption_method='two';assert.equal(calculatePlanner(x).taxes.consumption,null);x.tax.consumption_method='three';x.tax.consumption_eligible=false;const conditional=calculatePlanner(x);assert.equal(conditional.taxes.consumption,180000);assert.ok(conditional.assumptions.some(s=>s.includes('適用できない')));assert.equal(conditional.summary.annual_tax_range_yen[1]-conditional.summary.annual_tax_range_yen[0],420000);
});
test('取り置きは現金を減らさず、納付は取り置きから取り崩し、分割納付を二重計上しない',()=>{
 const x=neutral();x.tax_funds=[{key:'old',label:'前年税',kind:'manual',tax_year:2026,amount:100000,paid:0,reserved:40000,monthly_reserve:30000,due_date:'2027-03-15',account:'銀行'}];
 x.cash_events=[{key:'pay',label:'一部納付',kind:'tax_payment',date:'2027-02-15',amount:-20000,account:'銀行',to_account:'',tax_key:'old',confirmed:true}];
 const r=calculatePlanner(x);assert.equal(r.monthly[0].cash_end,1000000);assert.equal(r.monthly[0].reserved_end,70000);assert.equal(r.monthly[1].cash_end,980000);assert.equal(r.monthly[1].reserved_end,80000);assert.equal(r.monthly[2].cash_end,900000);assert.equal(r.monthly[2].reserved_end,0);assert.equal(r.monthly[2].free_end,900000);assert.equal(r.events.filter(e=>e.kind==='tax_payments').reduce((n,e)=>n-e.amount,0),100000);
});
test('口座間振替は合計資金を変えず、未確定還付を加算せず、積立は資産側へ残す',()=>{
 const x=neutral();x.balances.push({key:'bank2',label:'別口座',amount:0,date:'2027-01-01',source:'手入力'});x.items=[item({kind:'saving'})];x.cash_events=[{key:'move',label:'振替',kind:'transfer',date:'2027-01-05',amount:-50000,account:'銀行',to_account:'別口座',tax_key:'',confirmed:true},{key:'refund',label:'還付見込み',kind:'refund',date:'2027-01-07',amount:99999,account:'銀行',to_account:'',tax_key:'',confirmed:false}];
 const r=calculatePlanner(x);assert.equal(r.monthly[0].cash_end,999000);assert.equal(r.monthly[0].accounts.find(a=>a.label==='別口座').balance,50000);assert.equal(r.summary.year_end_savings_yen,12000);
});
test('採用実績は予算を置換し、同じ元明細の重複・振替・照合待ちを拒否する',()=>{
 const x=neutral();x.items=[item({actual_months:{1:2500},actual_source_ids:[10]})];const actuals={sources:[{id:10,included_in_total:1,amount_yen:-2500}]};const calculated=calculatePlanner(x,actuals);assert.equal(calculated.budget_rows[0].annual_yen,13500);assert.equal(calculated.monthly[0].cost,2500);assert.equal(calculated.monthly[1].cost,1000);
 x.items.push(item({key:'duplicate',actual_source_ids:[10]}));assert.throws(()=>calculatePlanner(x,actuals),/複数/);x.items.pop();assert.throws(()=>calculatePlanner(x,{sources:[]}),/保存時点/);
});
test('確認済みの銀行カード引落と振替分類は予算の購入実績へ重ねて採用しない',t=>{
 const db=fresh(t);importRows(db,[{source:'moneytree-mcp',source_account:'みずほ銀行',external_id:'settlement',occurred_on:'2027-01-05',description:'JCBカ ド',amount_yen:-10000},{source:'moneytree-mcp',source_account:'JCB Bizカード',external_id:'purchase',occurred_on:'2027-01-03',description:'文具購入',amount_yen:-10000}]);
 const actual=plannerActuals(db,2027,'2027-01-31'),settlement=actual.sources.find(r=>r.external_id==='settlement'||r.description==='JCBカ ド'),purchase=actual.sources.find(r=>r.description==='文具購入');assert.equal(settlement.budget_eligible,false);assert.equal(purchase.budget_eligible,true);
 const x=neutral();x.items=[item({actual_source_ids:[settlement.id]})];assert.throws(()=>calculatePlanner(x,actual),/カード引落/);
});
test('保存した案は実績更新後も再現でき、複製・履歴・競合拒否は帳簿を変えない',t=>{
 const db=fresh(t),base=neutral(),before=db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n;
 const first=savePlanner(db,{input:base,request_key:'one'});assert.equal(savePlanner(db,{input:base,request_key:'one'}).duplicate,true);
 importRows(db,[{source:'moneytree-mcp',source_account:'test',external_id:'first',occurred_on:'2027-01-03',description:'expense',amount_yen:-100}]);
 assert.equal(plannerScenario(db,first.id).actuals.sources.length,0);
 const request={id:first.id,base_version:1,expected_version:1,request_key:'one',input:base,reason:'見込み更新'};
 assert.equal(savePlanner(db,request).version,2);assert.throws(()=>savePlanner(db,request),/別の保存/);
 request.expected_version=2;request.refresh_actuals=true;request.input.as_of='2027-01-31';const third=savePlanner(db,request);assert.equal(third.version,3);assert.equal(third.actuals.sources.length,1);assert.equal(plannerScenario(db,first.id,1).actuals.sources.length,0);
 const copy=duplicatePlanner(db,{id:first.id,version:1});assert.deepEqual(copy.result,first.result);assert.deepEqual(copy.actuals,first.actuals);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,before);assert.throws(()=>db.exec('DELETE FROM planner_revisions'),/削除/);
});
test('バックアップは原本・試算・全版を含み復元できる',t=>{
 const db=fresh(t),folder=fs.mkdtempSync(path.join(os.tmpdir(),'planner-test-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));importPlannerExcel(db,zipFixture());const saved=savePlanner(db,{input:neutral(),request_key:'save'});const backup=backupLedger(db,folder),restored=new DatabaseSync(backup.file,{readOnly:true});assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(restored.prepare('SELECT COUNT(*) n FROM planner_sheets').get().n,2);assert.equal(JSON.parse(restored.prepare('SELECT result_json FROM planner_revisions WHERE scenario_id=?').get(saved.id).result_json).rule_version,saved.result.rule_version);restored.close();
});
test('不正な日付・金額・口座の重複・経費控除の二重計上を拒否する',()=>{
 const x=neutral();x.items=[item({monthly_yen:1.5})];assert.throws(()=>validatePlanner(x),/整数/);x.items=[item({deduction_kind:'social',expense_pct:100})];assert.throws(()=>validatePlanner(x),/両方/);x.items=[];x.balances.push({...x.balances[0],key:'copy'});assert.throws(()=>validatePlanner(x),/口座名/);x.balances.pop();x.as_of='2027-02-30';assert.throws(()=>validatePlanner(x),/日付/);
});

test('不足するのが生活費・残高だけなら税額は表示し、住民税所得割ゼロなら寄付余力もゼロ',()=>{
 const x=neutral();x.items=[item({monthly_yen:null})];x.balances=[];const r=calculatePlanner(x);assert.equal(r.taxes.income,0);assert.equal(r.taxes.consumption,0);assert.equal(r.summary.monthly_free_yen,null);assert.equal(r.summary.year_end_cash_yen,null);assert.equal(r.summary.year_end_change_yen,0);assert.equal(r.furusato_limit_yen,0);
});
test('今年の着地は売上回収を二重加算せず、按分と将来費用を反映し、基準日後の仕訳を読まない',t=>{
 const db=fresh(t);let no=0;
 const post=(date,description,debit,credit,amount,sub=false)=>{
  const id=postEntry(db,{occurred_on:date,description,lines:[{account_id:debit,debit_yen:amount,credit_yen:0},{account_id:credit,debit_yen:0,credit_yen:amount}]},{entryNo:'F-'+(++no),status:'posted'}).id;
  if(sub){const row=db.prepare('SELECT id FROM journal_lines WHERE journal_entry_id=? AND account_id=3').get(id);db.prepare("INSERT INTO journal_line_details(journal_line_id,sub_account_key,sub_account_name) VALUES(?,'client','顧客')").run(row.id);}
  return id;
 };
 post('2026-08-31','請求書',3,8,100,true);post('2026-09-01','顧客入金',2,3,100,true);importRows(db,[{source:'moneytree-mcp',source_account:'銀行',external_id:'unbooked-receipt',occurred_on:'2026-10-01',description:'未計上の取引先入金',amount_yen:250,category:'事業・副業'}]);
 post('2026-08-10','事業支出',12,2,100);post('2026-10-10','事業支出',12,2,100);post('2026-12-01','未来の売上',3,8,999999);post('2026-11-27','未来の経費',12,2,999999);
 const base=newPlannerInput(2026,'2026-11-26');base.items=[item({monthly_yen:1000})];const facts={sources:plannerActuals(db,2026,base.as_of).sources,recent:[],as_of:base.as_of};const x=buildYearEndForecast(db,base,facts,{sales_forecast:{12:1200}}),result=calculatePlanner(x,facts);
 assert.equal(result.tax_basis.revenue_yen,null);assert.equal(result.monthly[11].sales,1200);assert.equal(x.forecast_basis.recorded_revenue,100);assert.equal(x.forecast_basis.receipt_proxy,0);assert.equal(x.monthly_sales[9].amount,null);assert.ok(x.forecast_basis.receipt_review.some(r=>r.needs_review));assert.equal(x.forecast_basis.recorded_revenue,100);assert.equal(x.forecast_basis.receipt_review[0].add_to_forecast,0);assert.equal(x.forecast_basis.recorded_business_expense,200);assert.equal(result.monthly[8].receipts,100);assert.equal(result.monthly[9].receipts,250);assert.equal(result.monthly[10].receipts,0);assert.equal(result.monthly[11].receipts,0);assert.equal(result.summary.year_end_change_yen,null);assert.ok(result.unknown.some(r=>r.includes('入金予定日')));assert.equal(x.tax.conditions_confirmed,false);
});

test('MFの期首仕訳は売掛金貸方を含んでも入金にせず、銀行間移動の借方総額も売上にしない',t=>{
 const db=fresh(t),post=(description,lines)=>postEntry(db,{occurred_on:'2026-01-01',description,lines},{entryNo:description,status:'posted'}).id;
 const opening=post('MFからの繰越', [{account_id:2,debit_yen:1800000,credit_yen:0},{account_id:3,debit_yen:0,credit_yen:1800000}]);
 const snapshot=Number(db.prepare("INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES('mf','fixture','fixture','{}','{}','fixture')").run().lastInsertRowid);
 db.prepare("INSERT INTO moneyforward_journals(journal_entry_id,office_code,fiscal_year,external_id,original_no,journal_type,entered_by,is_realized,source_snapshot_id,source_sha256,memo) VALUES(?,'test',2026,'opening',1,'journal_entry','JOURNAL_TYPE_OPENING',1,?,'fixture','')").run(opening,snapshot);
 post('銀行間移動', [{account_id:1,debit_yen:100,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:100}]);
 post('回収', [{account_id:2,debit_yen:200,credit_yen:0},{account_id:3,debit_yen:0,credit_yen:200}]);
 const x=buildYearEndForecast(db,newPlannerInput(2026,'2026-11-26'),{sources:[]},{sales_forecast:{12:0}});
 assert.deepEqual(x.actual_receipts.map(r=>r.amount),[200]);assert.equal(x.forecast_basis.excluded_opening[0].positive_cash_yen,1800000);
 assert.equal(calculatePlanner(x).monthly[0].receipts,200);
});

test('カード・通販・振替を重ねず、定期積金と共済を復元し、満期解約・国民年金の誤カテゴリを区別する',()=>{
 const source=(id,account,amount,description,extra={})=>({id,source_account:account,occurred_on:'2026-10-16',amount_yen:amount,description,included_in_total:1,...extra});
 const sources=[source(1,'Amazon.co.jp',-100,'商品'),source(2,'JCB Bizカード',-100,'AMAZON'),source(3,'銀行',-100,'JCBカ ド',{included_in_total:0,source_transfer:true}),source(4,'銀行',-30000,'テイキツミキン',{included_in_total:0,source_transfer:true}),source(5,'銀行',-10000,'シヨウキボ'),source(6,'テスト銀行定期積金口座',-1250000,'満期',{source_transfer:true}),source(7,'銀行',1250000,'入金 テイキツミキン',{source_transfer:true}),source(8,'銀行',-18000,'振替支払 コクミンネンキン',{category:'投資'}),source(9,'銀行',147000,'税務署還付'),source(10,'銀行',100,'顧客入金'),source(11,'別銀行',100,'別の入金')];
 const r=forecastCash(sources,[{date:'2026-10-16',amount:100,source_id:10}]);
 assert.equal(r.events.filter(e=>e.kind==='cost').reduce((n,e)=>n-e.amount,0),18100);assert.equal(r.events.filter(e=>e.kind==='savings').reduce((n,e)=>n-e.amount,0),40000);
 assert.deepEqual(r.events.filter(e=>e.kind==='other').map(e=>e.amount),[147000,100]);assert.ok(!r.events.some(e=>[1,2,6,7,10].includes(e.source_id)));
});

test('年末予測の年払い・四半期払いを過去へ再配分せず、翌年払いは当年の現金余力に含めない',()=>{
 const x=neutral();x.year=2026;x.use_actual_cash=true;x.as_of='2026-11-26';x.balance_date='2026-11-27';x.tax_funds=[];x.monthly_sales.forEach(r=>r.receipt_date=r.receipt_date.replace('2027','2026'));
 x.items=[item({key:'annual',months:[1],cash_months:{1:0}}),item({key:'quarterly',months:[1,4,7,10],cash_months:{1:0,4:0,7:0,10:0}}),item({key:'late-annual',months:[12],lag:1})];
 const r=calculatePlanner(x);assert.equal(r.summary.annual_cost_yen,0);assert.equal(r.summary.before_tax_monthly_yen,0);assert.equal(r.events.filter(e=>e.kind==='cost').length,1);assert.equal(r.events.find(e=>e.kind==='cost').date,'2027-01-10');
});

test('実支払は元の日付で集計し、月別表・年間余力・積立の合計が一致する',()=>{
 const x=neutral();x.use_actual_cash=true;x.as_of='2027-11-26';x.actual_receipts=[{key:'receipt',date:'2027-01-15',amount:100000,account:'銀行',label:'入金'}];
 x.items=[];x.actual_cash_events=[{key:'one',date:'2027-01-16',amount:-30000,account:'銀行',label:'生活費',kind:'cost',source_id:1},{key:'two',date:'2027-01-20',amount:-10000,account:'銀行',label:'積立',kind:'savings',source_id:2},{key:'three',date:'2027-02-20',amount:1200,account:'銀行',label:'還付',kind:'other',source_id:3}];
 const r=calculatePlanner(x);assert.equal(r.summary.annual_cost_yen,r.monthly.reduce((n,m)=>n+m.cost,0));assert.equal(r.summary.annual_savings_yen,r.monthly.reduce((n,m)=>n+m.savings,0));assert.equal(r.summary.before_tax_monthly_yen,5100);assert.equal(r.events.find(e=>e.source_id===1).date,'2027-01-16');
 x.actual_cash_events.push({...x.actual_cash_events[0],key:'duplicated'});assert.throws(()=>calculatePlanner(x),/重複/);
});

test('Excel元式の余力を保存値と独立に照合し、税込入金・源泉・積立の意味を分離する',()=>{
 const values={B17:'定期積金',C17:30000,B22:'市県民税',C22:3200.25,B53:'小規模企業共済',C53:10000,C11:400000.5,D11:40000.05,E11:9000.25,C85:310000.25,F85:90000.25};
 const r=excelComparison({name:'202511_2026年',actual_year:2025,cells:Object.entries(values).map(([cell,value])=>({cell,value,formula:cell==='F85'?'C11-C85':null}))},{cells:{monthly_net_sales:'C11',monthly_spending:'C85',monthly_free:'F85',monthly_saving:'C17'}});
 assert.ok(Math.abs(r.monthly_net_sales-r.monthly_spending-r.monthly_free)<.01);assert.equal(r.monthly_saving,30000);assert.equal(r.actual_year,2025);assert.equal(r.free_formula,'C11-C85');
});

test('継続返済は候補として残し、契約期間・支払日が不明な将来へ自動補完しない',t=>{
 const db=fresh(t),x=newPlannerInput(2026,'2026-11-26');
 const sources=['2026-08-27','2026-09-28','2026-10-27'].map((occurred_on,i)=>({id:i+1,occurred_on,description:i?'振替支払 APアプラス':'APアプラス',source_account:'銀行',amount_yen:-23000,category:i?'カード返済':'自動車 / 自動車ローン',included_in_total:1}));
 const planned=buildYearEndForecast(db,x,{sources},{sales_forecast:{12:0}}),r=calculatePlanner(planned,{sources});
 assert.equal(planned.forecast_basis.cash_routines[0].monthly_yen,23000);assert.equal(r.monthly[10].cost,0);assert.equal(r.monthly[11].cost,0);assert.equal(planned.forecast_basis.cash_routines[0].day,null);assert.equal(r.summary.year_end_change_yen,null);assert.equal(r.tax_basis.expenses_yen,0);
 assert.equal(r.summary.annual_cost_yen,23000*3);planned.monthly_sales[11].amount=1300000;assert.equal(calculatePlanner(planned,{sources}).forecast_basis.forecast_revenue_months.find(m=>m.month===12).amount,1300000);
});

test('消費税は国税・地方税の端数処理を分け、2割・3割と簡易第五種を混同しない',()=>{
 const sales=[{gross:5500000,tax_rate:10}];assert.equal(estimateVat(sales,'two').total_yen,100000);assert.equal(estimateVat(sales,'three').total_yen,150000);assert.equal(estimateVat(sales,'simple5').total_yen,250000);
 const actual=estimateVat([{gross:2970000,tax_rate:10}],'two');assert.equal(actual.taxable_base_yen,undefined);assert.equal(actual.rates[0].taxable_base_yen,2700000);assert.equal(actual.national_sales_tax_yen,210600);assert.equal(actual.deemed_credit_yen,168480);assert.equal(actual.national_payable_yen,42100);assert.equal(actual.local_payable_yen,11800);assert.equal(actual.total_yen,53900);
 const small=estimateVat([{gross:13200,tax_rate:10}],'two');assert.equal(small.national_payable_yen,100);assert.equal(small.local_payable_yen,0);assert.equal(small.total_yen,100);assert.equal(estimateVat([{gross:100000,tax_rate:0}],'two').total_yen,0);
 const x=neutral();x.tax.consumption_method='simple5';x.monthly_sales[0].amount=5500000;assert.equal(calculatePlanner(x).taxes.consumption,250000);
});

test('取り置き回数は過ぎた月初を数えず、将来の残高基準日と納付予定日にも従う',()=>{
 assert.deepEqual(reservePeriod('2026-11-26','2026-11-27','2027-03-31'),{count:4,first_date:'2026-12-01'});
 assert.deepEqual(reservePeriod('2026-11-26','2027-01-01','2027-03-31'),{count:3,first_date:'2027-01-01'});
 assert.deepEqual(reservePeriod('2027-01-01','2027-01-01','2027-03-31'),{count:2,first_date:'2027-02-01'});
 assert.deepEqual(reservePeriod('2026-11-26','2026-11-27','2026-11-30'),{count:0,first_date:null});
 const x=neutral();x.as_of='2026-11-26';x.balance_date='2026-11-27';x.tax_funds=[{key:'vat',label:'消費税',kind:'manual',tax_year:2026,amount:53900,paid:0,reserved:0,monthly_reserve:10000,due_date:'2027-03-31',account:'銀行'}];const f=calculatePlanner(x).funds[0];assert.equal(f.months_left,4);assert.equal(f.required_monthly,13475);assert.equal(f.shortage,13900);
});

test('税額根拠は保存結果を変えず、元帳との一致・未採用候補・後からの差分を区別する',t=>{
 const db=fresh(t),owner=db.prepare("SELECT id FROM accounts WHERE name='事業主貸'").get().id;
 const invoice=postEntry(db,{occurred_on:'2026-08-31',description:'源泉のある請求',lines:[{account_id:3,debit_yen:90,credit_yen:0},{account_id:owner,debit_yen:10,credit_yen:0},{account_id:8,debit_yen:0,credit_yen:100}]},{entryNo:'PROOF-1',status:'posted'});
 const ownerLine=db.prepare('SELECT id FROM journal_lines WHERE journal_entry_id=? AND account_id=?').get(invoice.id,owner);db.prepare("INSERT INTO journal_line_details(journal_line_id,sub_account_key,sub_account_name) VALUES(?,'tax','源泉所得税')").run(ownerLine.id);
 postEntry(db,{occurred_on:'2026-09-18',description:'シヨウキボ',lines:[{account_id:owner,debit_yen:50,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:50}]},{entryNo:'PROOF-2',status:'posted'});
 const input=buildYearEndForecast(db,newPlannerInput(2026,'2026-11-26'),{sources:[]},{sales_forecast:{12:1000}});const saved=savePlanner(db,{input,request_key:'tax-proof'}),before=JSON.stringify(saved.result),count=db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n;
 const e=plannerTaxEvidence(db,saved);assert.equal(e.components.withholding.current_sum,10);assert.ok(e.components.withholding.rows[0].book_url.includes('q=PROOF-1'));assert.equal(e.components.deductions.unused_small[0].amount,50);assert.ok(e.checks.every(c=>c.matched));assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,count);
 postEntry(db,{occurred_on:'2026-09-30',description:'後から追加',lines:[{account_id:3,debit_yen:99,credit_yen:0},{account_id:8,debit_yen:0,credit_yen:99}]},{entryNo:'PROOF-3',status:'posted'});
 const changed=plannerTaxEvidence(db,plannerScenario(db,saved.id));assert.ok(changed.checks.some(c=>c.label.includes('計上済み売上')&&!c.matched&&c.difference===99));assert.equal(JSON.stringify(plannerScenario(db,saved.id).result),before);
});
