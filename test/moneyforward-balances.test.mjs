import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';
import {moneyForwardAccountingApi} from '../src/moneyforward-accounting-api.mjs';
import {fetchMoneyForwardTrialBalances} from '../src/moneyforward-balances.mjs';

function fixture(db) {
  const bank=db.prepare("SELECT id FROM accounts WHERE name='普通預金'").get().id;
  const expense=db.prepare("SELECT id FROM accounts WHERE name='通信費'").get().id;
  const entry=postEntry(db,{occurred_on:'2026-01-02',description:'ネット',lines:[{account_id:expense,debit_yen:100},{account_id:bank,credit_yen:100}]});
  const snapshot=Number(db.prepare("INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES('moneyforward','fixture','fixture','{}','{}','fixture')").run().lastInsertRowid);
  db.prepare('INSERT INTO moneyforward_journals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(entry.id,'1234-5678',2026,'fixture',1,'journal_entry','JOURNAL_TYPE_NORMAL',1,null,snapshot,'fixture','');
}
const office={code:'1234-5678',type:'INDIVIDUAL',accounting_periods:[{fiscal_year:2026,start_date:'2026-01-01',end_date:'2026-12-31'}]};
function report(type) {
  const bs=type==='trial_balance_bs';
  return {report_type:type,start_date:'2026-01-01',end_date:'2026-12-31',columns:['opening_balance','debit_amount','credit_amount','closing_balance','ratio'],
    rows:[{type:'financial_statement_item',name:'集計',values:bs?[500,0,100,400,100]:[0,100,0,100,100],rows:[
      {type:'account',name:bs?'普通預金':'通信費',values:bs?[500,0,100,400,100]:[0,100,0,100,100],
        rows:bs?[{type:'sub_account',name:'口座',values:[500,0,100,400,100]}]:null}
    ]}]};
}
test('試算表は公式GET経路で取得し、補助科目を二重集計せず原本を保全、開始残高を自動反映しない',async t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());fixture(db);
  let exchanges=0;
  const api=moneyForwardAccountingApi('test-key',async(url,options)=>{
    const u=new URL(url);
    if(u.pathname==='/auth/exchange'){exchanges++;assert.equal(options.method,'POST');return Response.json({access_token:'token',token_type:'Bearer',expires_in:3600});}
    assert.equal(u.hostname,'api-accounting.moneyforward.com');assert.equal(options.method,'GET');assert.equal(options.headers.Authorization,'Bearer token');
    if(u.pathname.endsWith('accessible_offices'))return Response.json({accessible_offices:[office]});
    assert.equal(u.searchParams.get('office_code'),office.code);assert.equal(u.searchParams.get('start_date'),'2026-01-01');
    assert.equal(u.searchParams.get('with_sub_accounts'),'true');assert.equal(u.searchParams.get('include_tax'),'true');
    return Response.json(report(u.pathname.endsWith('_bs')?'trial_balance_bs':'trial_balance_pl'));
  });
  const [first]=await fetchMoneyForwardTrialBalances(db,api,office.code,[2026]);
  assert.equal(first.accounts,2);assert.equal(first.snapshots,2);assert.equal(first.turnover_differences,0);assert.equal(first.opening_applied,false);
  const [second]=await fetchMoneyForwardTrialBalances(db,api,office.code,[2026]);assert.equal(second.snapshots,0);assert.equal(exchanges,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_log').get().n,1);
});
test('試算表の期間不一致ではBS・PLの部分保存も行わない',async t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  const api={read:async(kind,args)=>{
    const payload=kind==='offices'?{accessible_offices:[office]}:report(kind);
    if(kind==='trial_balance_pl')payload.start_date='2025-01-01';
    return {method:kind,request:args,data:payload,payload};
  }};
  await assert.rejects(fetchMoneyForwardTrialBalances(db,api,office.code,[2026]),/期間/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mcp_snapshots').get().n,0);
});
