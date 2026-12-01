import test from 'node:test';
import assert from 'node:assert/strict';
import {expenseDetails} from '../src/planner-expenses.mjs';

const source=(id,raw,extra={})=>({line_id:id,segment_no:1,journal_id:id,line_no:1,date:'2026-01-10',account_id:1,account:'通信費',sub_account_key:'internet',sub_account_name:'インターネット',tax_code:'A',invoice_class:'qualified',debit_yen:Math.max(0,raw),credit_yen:Math.max(0,-raw),description:'利用料 '+id,entry_no:'TEST-'+id,book_url:'/books?q=TEST-'+id,...extra});
const group=(raw,business,ids,extra={})=>({month:0,account:'通信費',raw,business_yen:business,journal_ids:ids,rule:{business_bps:8500},...extra});
const view=(extra={})=>expenseDetails({groups:[],sourceRows:[],assets:[],adopted:0,recorded:0,future:0,year:2026,asOf:'2026-11-26',...extra});
const sum=rows=>rows.reduce((n,r)=>n+r.adopted_yen,0);

test('旧保存版を科目・補助科目へ対応し、返金を含めた1円配分でも保存集計額を保持する',()=>{
  const sourceRows=[source(1,101),source(2,-2),source(3,100)],groups=[group(199,169,[3,1,2])],before=structuredClone({sourceRows,groups});
  const r=view({sourceRows,groups,adopted:169,recorded:169});
  assert.deepEqual(r.detail_rows.map(d=>d.adopted_yen),[86,-2,85]);
  assert.equal(sum(r.detail_rows),169);assert.equal(r.categories[0].raw_yen,199);
  assert.equal(r.categories[0].sub_account_name,'インターネット');assert.equal(r.categories[0].count,3);
  assert.deepEqual(r.unresolved_groups,[]);assert.deepEqual({sourceRows,groups},before);
});

test('元帳変更・複数の対応候補では仕訳別金額を推測せず保存版の集計を残す',()=>{
  const a=source(1,100),b=source(1,100,{line_id:2,tax_code:'B'}),groups=[group(100,85,[1])];
  const ambiguous=view({groups,sourceRows:[a,b],adopted:85,recorded:85});
  assert.deepEqual(ambiguous.unresolved_groups,[0]);assert.equal(ambiguous.detail_rows.length,1);assert.equal(ambiguous.detail_rows[0].unmatched,true);assert.equal(ambiguous.detail_total,85);
  const changed=view({groups,sourceRows:[source(1,120)],adopted:85,recorded:85});
  assert.deepEqual(changed.unresolved_groups,[0]);assert.equal(changed.detail_rows[0].raw_yen,100);assert.equal(changed.detail_total,85);
  const dimensioned=view({groups:[{...groups[0],tax_code:'A',invoice_class:'qualified'}],sourceRows:[a,b],adopted:85,recorded:85});
  assert.deepEqual(dimensioned.unresolved_groups,[]);assert.equal(dimensioned.detail_rows[0].entry_no,'TEST-1');
});

test('同日同科目同額は候補表示だけとし、補助科目・相手口座・合計を保全する',()=>{
  const rows=[source(1,51480,{description:'Adobe Creative Cloud',sub_account_key:'',sub_account_name:'',counter_accounts:[{account:'未払金',sub_account_name:'Amazon'}]}),source(2,51480,{description:'AMZN DIGITAL',sub_account_key:'',sub_account_name:'',counter_accounts:[{account:'未払金',sub_account_name:'JCB'}]})];
  const r=view({groups:[group(102960,102960,[1,2],{rule:null})],sourceRows:rows,adopted:102960,recorded:102960});
  assert.equal(r.duplicate_groups.length,1);assert.equal(r.duplicate_groups[0].count,2);assert.equal(r.detail_total,102960);assert.equal(r.detail_rows.length,2);
  assert.deepEqual(r.detail_rows.map(d=>d.counter_accounts[0].sub_account_name),['Amazon','JCB']);
  assert.ok(r.detail_rows.every(d=>d.same_amount_group===r.duplicate_groups[0].key));
});

test('実績・償却・予測・直接入力差額を別項目にし、保存採用額と必ず一致させる',()=>{
  const r=view({groups:[group(100,85,[1])],sourceRows:[source(1,100)],recorded:85,assets:[{key:'car',name:'社用車',result:{depreciation_yen:1000,business_yen:600},basis:'台帳の保存値'}],future:200,monthlyEstimate:100,monthAmounts:[0,0,0,0,0,0,0,80,100,120,0,0],adopted:900});
  assert.equal(r.detail_total,900);assert.equal(sum(r.categories),900);
  assert.deepEqual(r.detail_rows.map(r=>[r.scope,r.adopted_yen]),[['ledger',85],['depreciation',600],['forecast',200],['adjustment',15]]);
  assert.equal(r.detail_rows.find(d=>d.scope==='forecast').raw_yen,null);
  assert.equal(r.detail_rows.find(d=>d.scope==='depreciation').business_bps,6000);
  assert.deepEqual(r.future_basis.reference,[{month:8,adopted_yen:80},{month:9,adopted_yen:100},{month:10,adopted_yen:120}]);
});

test('予算案は入力項目名・Excel由来を表示し、実績と混ぜない',()=>{
  const r=view({adopted:1020,budget:[{key:'net',label:'インターネット',annual_yen:1200,expense_yen:1020,expense_pct:85,source_sheet:'最新案',source_cell:'C32'}]});
  assert.equal(r.detail_rows[0].scope,'budget');assert.equal(r.detail_rows[0].sub_account_name,'インターネット');assert.match(r.detail_rows[0].memo,/最新案.*C32/);assert.equal(r.detail_total,1020);assert.equal(r.categories.length,1);
});
