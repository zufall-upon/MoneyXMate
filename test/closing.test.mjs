import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';
import { saveClosingRecord, closingState, importClosingCsv, inspectClosingCsv, assetCalculation, exportClosingCsv } from '../src/closing.mjs';

function ledger(t) {
  const db=openLedger(':memory:');
  t.after(()=>db.close());
  return db;
}
function assetInput(db, changes={}) {
  return {
    year:2026,asset_key:'PC-01',name:'作業用PC',account_id:db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id,
    acquired_on:'2025-04-01',service_on:'2025-05-01',cost_yen:300000,opening_yen:240000,method:'定額法',
    life:4,rate:'0.250',months:12,residual_yen:1,depreciation_yen:'',business_percent:'80',rounding:'ceil',basis:'',
    ...changes
  };
}
function ruleInput(db,changes={}) {
  return {
    year:2026,account_id:db.prepare("SELECT id FROM accounts WHERE name='通信費'").get().id,
    sub_scope:'all',business_percent:'70',rounding:'floor',basis:'業務用の利用時間から算出',...changes
  };
}

test('家事按分は確定経費を税区分ごとに集計し、下書きとMF家事按分仕訳を除く', t=>{
  const db=ledger(t);
  const account=ruleInput(db).account_id;
  const bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
  const source=postEntry(db,{occurred_on:'2026-01-01',description:'通信料',lines:[
    {account_id:account,debit_yen:120000,tax_code:'tax10'}, {account_id:bank,credit_yen:120000}
  ]});
  postEntry(db,{occurred_on:'2026-02-01',description:'未実現',lines:[
    {account_id:account,debit_yen:1000},{account_id:bank,credit_yen:1000}
  ]},{status:'draft'});
  const adjustment=postEntry(db,{occurred_on:'2026-12-31',description:'家事分',lines:[
    {account_id:bank,debit_yen:36000},{account_id:account,credit_yen:36000,tax_code:'tax10'}
  ]});
  const snap=Number(db.prepare("INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES('mf','test','test','{}','{}','test')").run().lastInsertRowid);
  db.prepare("INSERT INTO moneyforward_journals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(adjustment.id,'test',2026,'mf1',1,'adjusting_entry','JOURNAL_TYPE_HOME_DEVOTE',1,null,snap,'hash','');
  saveClosingRecord(db,'allocation',ruleInput(db));
  const state=closingState(db,2026);
  assert.equal(state.allocations[0].preview.total_yen,120000);
  assert.equal(state.allocations[0].preview.business_yen,84000);
  assert.equal(state.allocations[0].preview.private_yen,36000);
  assert.equal(state.existingAllocationEntries.length,1);
  assert.equal(state.existingAllocationEntries[0].lines.find(line=>line.account_id===account).account,'通信費');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,3);
  assert.equal(source.id,1);
});

test('MFの実形式CSVを検算し、供用開始年月の追記後も同じ原本を再取込しない',t=>{
  const db=ledger(t);
  db.prepare("INSERT INTO accounts(code,name,kind,normal_side) VALUES('1500','車両運搬具','asset','debit')").run();
  const csv=Buffer.from('取得日,種類,名前,取得価額,減価償却方法,耐用年数,今期償却前残高,今期償却予定額,特別償却額,償却率,本年度中の償却期間,今期償却後残高,経費算入額,事業利用比率(%),摘要1,摘要2\n2025/02/15,車両運搬具,業務車両,300000,定額法,4,240000,75000,0,0.25,12 / 12,165000,60000,80,摘要その1,摘要その2');
  const preview=inspectClosingCsv(db,'asset',2026,csv);
  assert.equal(preview.rows[0].error,undefined);
  assert.equal(preview.rows[0].service_on,'');
  assert.match(preview.rows[0].asset_key,/^MF-/);
  assert.equal(preview.rows[0].basis,'摘要その1\n摘要その2');
  assert.deepEqual(importClosingCsv(db,'asset',2026,csv),{saved:1,duplicates:0});
  let [asset]=closingState(db,2026).assets;
  assert.deepEqual(asset.result.missing_fields,['供用開始日']);
  saveClosingRecord(db,'asset',{...asset,service_on:'2025-04',business_percent:80,rate:0.25});
  assert.deepEqual(importClosingCsv(db,'asset',2026,csv),{saved:0,duplicates:1});
  [asset]=closingState(db,2026).assets;
  assert.equal(asset.service_on,'2025-04');
  assert.equal(asset.result.closing_yen,165000);
  assert.throws(()=>importClosingCsv(db,'asset',2026,Buffer.from(csv.toString().replace('165000','165001'))),/一致しません/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM closing_import_files').get().n,1);
  assert.throws(()=>saveClosingRecord(db,'asset',{...asset,service_on:'2025-01',business_percent:80,rate:0.25}),/取得日/);
});

test('家事按分の事業分の端数処理はMF実例に合わせ、外側の取消で原本・設定・履歴を一緒に戻す',t=>{
  const db=ledger(t);
  const expense=ruleInput(db).account_id;
  const bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
  postEntry(db,{occurred_on:'2026-01-01',description:'ネット',lines:[{account_id:expense,debit_yen:6502},{account_id:bank,credit_yen:6502}]});
  saveClosingRecord(db,'allocation',ruleInput(db,{business_percent:85,rounding:undefined}));
  const [rule]=closingState(db,2026).allocations;
  assert.equal(rule.preview.business_yen,5527);assert.equal(rule.preview.private_yen,975);
  const before=db.prepare('SELECT COUNT(*) n FROM audit_log').get().n;
  db.exec('BEGIN IMMEDIATE');
  importClosingCsv(db,'allocation',2027,Buffer.from(exportClosingCsv(db,'allocation',2026)));
  db.exec('ROLLBACK');
  assert.equal(closingState(db,2027).allocations.length,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM closing_import_files').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_log').get().n,before);
});

test('資産台帳は事業割合・期末上限を適用し、定率法は明示した償却額を保持する', t=>{
  const db=ledger(t);
  saveClosingRecord(db,'asset',assetInput(db));
  let [asset]=closingState(db,2026).assets;
  assert.equal(asset.result.depreciation_yen,75000);
  assert.equal(asset.result.business_yen,60000);
  assert.equal(asset.result.closing_yen,165000);
  saveClosingRecord(db,'asset',assetInput(db,{id:asset.id,version:asset.version,opening_yen:10000}));
  [asset]=closingState(db,2026).assets;
  assert.equal(asset.result.depreciation_yen,9999);
  assert.throws(()=>saveClosingRecord(db,'asset',assetInput(db,{id:asset.id,version:1})),/更新/);
  assert.throws(()=>saveClosingRecord(db,'asset',assetInput(db,{asset_key:'PC-02',service_on:'2026-10-01',months:12})),/償却月数/);
  const declining={...asset,method:'定率法',depreciation_yen:null};
  assert.equal(assetCalculation(declining).depreciation_yen,null);
  assert.equal(assetCalculation({...declining,depreciation_yen:2500}).closing_yen,7500);
});

test('CSV取込は原本を保持して再実行に耐え、別内容と対象重複はまとめて拒否する',t=>{
  const db=ledger(t);
  saveClosingRecord(db,'allocation',ruleInput(db));
  const csv=Buffer.from(exportClosingCsv(db,'allocation',2026));
  const preview=inspectClosingCsv(db,'allocation',2026,csv);
  assert.equal(preview.rows[0].business_bps,7000);
  assert.deepEqual(importClosingCsv(db,'allocation',2026,csv,preview.mapping),{saved:0,duplicates:1});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM closing_import_files').get().n,1);
  assert.throws(()=>saveClosingRecord(db,'allocation',ruleInput(db,{sub_scope:'none'})),/重複/);
  const conflict=Buffer.from(csv.toString().replace('"70"','"80"'));
  assert.throws(()=>importClosingCsv(db,'allocation',2026,conflict,preview.mapping),/異なる/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM closing_import_files').get().n,1);
  saveClosingRecord(db,'asset',assetInput(db));
  const assets=Buffer.from(exportClosingCsv(db,'asset',2026));
  const assetPreview=inspectClosingCsv(db,'asset',2026,assets);
  assert.equal(assetPreview.rows[0].error,undefined);
  assert.deepEqual(importClosingCsv(db,'asset',2026,assets,assetPreview.mapping),{saved:0,duplicates:1});
});
