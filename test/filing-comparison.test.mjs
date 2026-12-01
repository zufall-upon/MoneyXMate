import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';
import {postBalanceCorrection} from '../src/corrections.mjs';
import {compareFilingBalanceSheet,compareMfOpeningCarry} from '../src/filing-comparison.mjs';

test('保存申告・MF原本・翌期繰越を分けて検算し、MoneyXMateの追加補正を原本へ混ぜない',t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  const account=name=>db.prepare('SELECT id FROM accounts WHERE name=?').get(name).id;
  const snap=Number(db.prepare("INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES('mf','fixture','fixture','{}','{}','fixture')").run().lastInsertRowid);
  function original(year,type,description,lines){
    const e=postEntry(db,{occurred_on:year+'-01-01',description,lines});
    db.prepare('INSERT INTO moneyforward_journals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(e.id,'1234-5678',year,'id'+e.id,e.id,'journal_entry',type,1,null,snap,'fixture','');
  }
  original(2025,'JOURNAL_TYPE_NORMAL','売上',[{account_id:account('普通預金'),debit_yen:500},{account_id:account('売上高'),credit_yen:500}]);
  original(2025,'JOURNAL_TYPE_NORMAL','経費',[{account_id:account('消耗品費'),debit_yen:100},{account_id:account('未払金'),credit_yen:100}]);
  original(2025,'JOURNAL_TYPE_NORMAL','生活費',[{account_id:account('事業主貸'),debit_yen:50},{account_id:account('普通預金'),credit_yen:50}]);
  original(2026,'JOURNAL_TYPE_OPENING','繰越不足',[{account_id:account('普通預金'),debit_yen:400},{account_id:account('未払金'),credit_yen:100},{account_id:account('元入金'),credit_yen:300}]);
  postBalanceCorrection(db,{correction_key:'local',reason:'別管理の補正',evidence:{source:'fixture'},entry:{occurred_on:'2026-01-01',description:'ローカル補正',lines:[{account_id:account('普通預金'),debit_yen:20},{account_id:account('未払金'),credit_yen:20}]}});
  const reference=compareFilingBalanceSheet(db,2025,{'普通預金':450,'未払金':100,'元入金':0,'青色申告特別控除前の所得金額':400});
  assert.equal(reference.every(row=>row.match),true);
  const carry=compareMfOpeningCarry(db,2026);
  assert.equal(carry.find(row=>row.account==='普通預金').difference_yen,-50);
  assert.equal(carry.find(row=>row.account==='元入金').previous_closing_yen,350);
  assert.equal(carry.find(row=>row.account==='元入金').difference_yen,-50);
  assert.equal(carry.find(row=>row.account==='未払金').match,true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,5);
});
