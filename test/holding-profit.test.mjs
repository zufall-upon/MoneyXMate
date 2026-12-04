import test from 'node:test';
import assert from 'node:assert/strict';
import {attachHoldingProfits} from '../src/holding-profit.mjs';
import {closingCost} from '../src/mercoin-cost.mjs';

const group={account:{account_nickname:'Sample',institution_entity_key:'sample',account_currency:'USD',account_detail_type:'positions'}};
const balance={original:{nickname:'Sample'},institution_key:'sample',currency:'USD',id:42};
function accountProfit(positions,account=group.account){
  const row={...balance};
  attachHoldingProfits({groups:[{account,positions}]},[row]);
  return row.holding_profit;
}
test('含み損益は配信値を優先し、取得総額・評価総額がそろう銘柄を同じ通貨で加算する',()=>{
  const p={position_currency:'USD',position_market_value:150,position_acquisition_value:100,position_quantity:5};
  assert.equal(accountProfit([{...p,position_profit:48},p]).value,98);
  assert.equal(accountProfit([{...p,position_profit:0}]).value,0);
  assert.equal(accountProfit([{...p,position_profit:-8}]).value,-8);
  assert.equal(accountProfit([p,{...p,position_currency:'JPY'}]).value,null);
  assert.equal(accountProfit([p,{...p,position_acquisition_value:null}]).value,null);
  assert.equal(accountProfit([]).value,null);
  assert.equal(accountProfit([],{...group.account,account_detail_type:'transactions'}).applicable,false);
  const rows=[{...balance},{...balance,id:43}];
  attachHoldingProfits({groups:[{...group,positions:[p]}]},rows);
  assert.ok(rows.every(b=>b.holding_profit===undefined));
});

const end='2024-04-30';
const buy=['2024/4/2 9:00:00','購入','BTC/JPY','BTC','0.4','JPY','400','',''];
const sell=['2024/4/3 9:00:00','売却','BTC/JPY','JPY','300','BTC','0.2','',''];
test('売却後に残った取得額を数量で配分し、不明な持ち越しや不明な手数料は保留する',()=>{
  assert.equal(closingCost([sell,buy],'BTC',end,'0.2',null),200);
  assert.equal(closingCost([buy],'BTC',end,'0.5',null),null);
  assert.equal(closingCost([buy],'BTC',end,'0.5',{quantity:'0.1',cost:90}),490);
  assert.equal(closingCost([buy],'BTC',end,'0.5',{quantity:'0.2',cost:90}),null);
  assert.equal(closingCost([[...buy.slice(0,-2),'BTC','0.02']],'BTC',end,'0.4',null),null);
  assert.equal(closingCost([], 'BTC',end,'1',null),null);
});
