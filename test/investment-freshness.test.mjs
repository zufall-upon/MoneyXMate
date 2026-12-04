import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import {investmentCapital} from '../src/investment-capital.mjs';
import {groupHoldings} from '../src/investment-holdings.mjs';
import {renderHoldings} from '../public/investment-chart.js';

test('bank funding and independently polled broker balances keep separate observation times',t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  const account=(id,institution_key,amount,yen)=>({id,institution_key,institution:institution_key,currency:'USD',amount,yen});
  const sample=(observed_at,amount,yen,other)=>({
    observed_at,date:observed_at.slice(0,10),members:'a|b',
    balances:[account('a','first',amount,yen),account('b','second',other,other)],
    yen:yen+other
  });
  const observations=[
    sample('2025-05-08T01:00:00Z',100,15000,20),
    sample('2025-05-08T06:00:05Z',100,15050,22),
    sample('2025-05-09T01:00:00Z',100,14920,25),
    sample('2025-05-09T02:00:00Z',180,25200,25)
  ].map((o,i)=>({...o,observation_id:i+1}));
  const flow=(id,key,occurred_on,imported_at,amount_yen)=>({
    id,occurred_on,imported_at,amount_yen,description:'transfer',
    cash_purpose:{kind:'investment_transfer',institution_key:key}
  });
  const result=investmentCapital(db,{observations,balances:observations.at(-1).balances,snapshot_id:0},[
    flow(1,'first','2025-05-01','2025-05-06 09:00:00',-13000),
    flow(2,'second','2025-05-02','2025-05-06 09:00:00',-20),
    flow(3,'first','2025-05-08','2025-05-08 06:00:00',-8000)
  ]);
  assert.deepEqual(result.observations.map(o=>o.deposits_yen),[13020,21020,21020,21020]);
  assert.deepEqual(result.series[0].points.map(p=>p.yen),[2000,null,null,4205]);
  assert.deepEqual(result.observations.map(o=>o.awaiting_balance),[false,true,true,false]);
  assert.equal(result.observations[1].portfolios[1].difference_yen,2);
  assert.equal(result.observations[1].portfolios[0].deposits.length,2);
});

test('new broker subaccount and stock survive a lagging balance list',()=>{
  const account={institution_entity_key:'sample',institution_name:'架空証券',account_currency:'JPY',account_balance:100,account_nickname:'一般',account_detail_type:'positions'};
  const newAccount={...account,account_nickname:'新口座'};
  const position={institution_entity_key:'sample',account_nickname:'新口座',position_name:'架空銘柄',position_ticker:null,position_date:'2025-05-08',position_currency:'JPY',position_quantity:1,position_market_value:100,position_acquisition_value:95,position_profit:5};
  const known=[{id:'a',institution_key:'sample',currency:'JPY',original:{nickname:'一般'}}];
  const payload={investment_accounts:[account,newAccount,{...account,account_nickname:'年金',account_subtype:'pension'}],positions:[position],transactions:null};
  const groups=groupHoldings(payload,known,true);
  assert.deepEqual(groups.map(g=>g.positions),[[],[position]]);
  assert.match(renderHoldings({groups,fetched_at:'2025-05-08T06:00:00Z'}),/架空銘柄/);
  assert.throws(()=>groupHoldings({...payload,investment_accounts:[newAccount]},known,true));
});
