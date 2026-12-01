import {purposeOverride} from '../src/purpose-overrides.mjs';
const configuredFood=purposeOverride([{text:'カワチ',purpose:'food:groceries'}],'カワチ');
import test from 'node:test';import assert from 'node:assert/strict';
import {spendingReview} from '../src/planner-spending.mjs';import {matchSpendingItems} from '../src/spending-match.mjs';
import {spendingSourceEvidence} from '../src/planner-spending-evidence.mjs';import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';
const item=(key,label,monthly=1000,extra={})=>({key,label,kind:'expense',monthly_yen:monthly,months:Array.from({length:12},(_,i)=>i+1),lag:0,day:10,match_text:'',match_account:'',...extra});
const source=(id,description,amount,extra={})=>({id,source:'moneytree-mcp',occurred_on:'2026-10-05',description,amount_yen:amount,source_account:'銀行',cash_scope:'bank-a',category:'',included_in_total:1,budget_eligible:true,cash_account_type:'bank',...extra});
const scenario=(items,sources)=>({id:1,version:3,input:{year:2026,as_of:'2026-11-26',items,actual_receipts:[],use_actual_cash:true,actual_cash_events:[]},actuals:{sources,pending_duplicates:0},result:{monthly:[]}});
const row=(report,key)=>report.reports['2026-10'].monthly[0].budget_parts.find(p=>p.key===key);

test('本人指定のカワチを店舗メモ・摘要から食料品へ対応し、原明細の分類は保持する',()=>{
 const items=[item('food','一週間の食糧まとめ',51000),item('meal','外食代(土日)',10000)];
 for(const [description,memo] of [['RT (ユウチョデビット)','カワチ'],['RT (ユウチョデビット)','カワチ米'],['RT (ユウチョデビット)カワチ',''],['カワチ薬品','']]){
  const s=source(1,description,-9190,{category:'衣服'}),e={generic_debit:description==='RT (ユウチョデビット)',memo,records:[],purpose_override:configuredFood},before=structuredClone({s,e});
  const m=matchSpendingItems(items,s,e);assert.deepEqual(m.map(m=>m.item.key),['food']);assert.equal(m[0].basis,'登録した用途ルール：カワチ → 食料品');assert.deepEqual({s,e},before);
 }
 const p=scenario(items,[source(1,'RT (ユウチョデビット)',-9190,{category:'衣服'}),source(2,'RT (ユウチョデビット)',-2980,{category:'衣服'})]),before=structuredClone(p),e=new Map([[1,{generic_debit:true,memo:'カワチ',records:[],purpose_override:configuredFood}],[2,{generic_debit:true,memo:'SayoDevice',records:[{description:'RT (ユウチョデビット)',category:'食費 / 食料品'}]}]]);
 const r=spendingReview(p,e).reports['2026-10'];assert.equal(r.cost_yen,12170);assert.equal(r.matched_yen,9190);assert.equal(r.unmatched_yen,2980);assert.equal(r.categories.find(c=>c.item_key==='food').actual_yen,9190);assert.deepEqual(p,before);
});

test('MFの保存タグで住宅ローンの元金と利息を同じ予算に集計し、元データと予算を変更しない',()=>{
 const p=scenario([item('home','住宅ローン',60000)],[source(1,'振替支払 カシツケリソク',-20000),source(2,'振替支払 シヨウガシ',-40000)]),before=structuredClone(p),e=new Map([1,2].map(id=>[id,{semantic_tags:[{tag:'住宅ローン',rule_id:100+id}],records:[]}])) ;
 const r=spendingReview(p,e);assert.equal(row(r,'home').actual_matched_yen,60000);assert.equal(row(r,'home').actual_payments.length,2);assert.equal(r.reports.recent.cost_yen,60000);assert.deepEqual(p,before);
});
test('AWS・携帯・kubellをカード利用として対応し、銀行引落と二重加算しない',()=>{
 const p=scenario([item('aws','AWS',1967),item('phone','携帯料金',2200),item('net','ネット代',4800),item('chat','chatwork',770)],
 [source(1,'JCBカ ド',-20000,{category:'カード返済'}),...[[2,'AWS Japan',-94,'WEBサービス'],[3,'オプテージ利用料金',-2005,'携帯電話'],[4,'オプテージ利用料金',-2050,'携帯電話'],[5,'インターネットイニシアティブ',-650,'携帯電話'],[6,'株式会社ｋｕｂｅｌｌ',-9240,'WEBサービス']].map(([id,label,amount,category])=>source(id,label,amount,{source_account:'JCB Bizカード',cash_account_type:'credit',category}))]);
 const r=spendingReview(p);assert.equal(r.reports.recent.cost_yen,20000);assert.equal(row(r,'aws').card_usage_yen,94);assert.equal(row(r,'phone').card_usage_yen,4705);assert.equal(row(r,'net').status,'not_found');assert.equal(row(r,'chat').status,'card_annual');assert.equal(row(r,'chat').year_actual_yen,9240);assert.ok(row(r,'chat').card_payments[0].source_url.startsWith('https://help.chatwork.com/'));
 assert.equal(r.reports.recent.matched_yen+r.reports.recent.unmatched_yen,20000);
});
test('iDeCoタグのある年金名義の引落を生活費・国民年金へ混ぜず、積立として別表示する',()=>{
 const p=scenario([item('pension','国民年金',16920),item('fund','国民年金基金',11235)],[source(1,'コクミンネンキン',-5000,{category:'投資'})]),e=new Map([[1,{semantic_tags:[{tag:'iDeco',rule_id:8}],records:[]}]]),before=structuredClone(p),r=spendingReview(p,e);
 assert.equal(r.reports.recent.cost_yen,0);assert.equal(row(r,'pension').status,'savings');assert.equal(row(r,'pension').actual_matched_yen,null);assert.equal(r.reports['2026-10'].monthly[0].separate_movements[0].amount,-5000);assert.deepEqual(p,before);
});
test('MF側で店舗払いと確認できるPayPayを振替と誤除外せず、外食と食費へ重複対応しない',()=>{
 const p=scenario([item('food','一週間の食糧まとめ',51000),item('meal','外食代(土日)',10000)],[source(1,'RT (PAYPAY)',-1803,{category:'振替',budget_eligible:false})]);
 const e=new Map([[1,{memo:'吉野家',payment_nature:'purchase',records:[{description:'RT (PAYPAY)',category:'食費 / 外食',memo:'吉野家'}]}]]),r=spendingReview(p,e);assert.equal(r.reports.recent.cost_yen,1803);assert.equal(row(r,'meal').actual_matched_yen,1803);assert.equal(row(r,'food').actual_matched_yen,null);
});
test('同じ口座・支払先の判別済み記録から表記差を吸収し、別口座や汎用デビットへ波及しない',()=>{
 const p=scenario([item('gas','ガス代',5000)],[source(1,'SMBC(ガス会社',-4000,{category:'ガス',occurred_on:'2026-09-05'}),source(2,'振替支払 SMBC(ガス会社',-4500),source(3,'SMBC(ガス会社',-6000,{cash_scope:'bank-b'})]);
 const r=spendingReview(p);assert.equal(row(r,'gas').actual_matched_yen,null);assert.equal(r.reports['2026-10'].unmatched_yen,10500);p.input.items[0].match_text='SMBC(ガス会社';p.input.items[0].match_account='銀行';assert.equal(spendingReview(p).reports['2026-10'].categories.find(c=>c.item_key==='gas').actual_yen,10500);
 const e={generic_debit:true,memo:'SayoDevice',records:[{description:'RT (ユウチョデビット)',category:'食費 / 食料品'}]};assert.equal(matchSpendingItems([item('food','食糧')],source(9,'RT (ユウチョデビット)',-2980,{category:'衣服'}),e).length,0);
});
test('予算の支払月と実績月のずれ、別月のカード利用、取込に該当なしを区別する',()=>{
 const p=scenario([item('fee','JNCA年会費',2000,{months:[1]}),item('insurance','自動車保険',3333),item('missing','車両整備',3750)],[source(1,'DF.JNCA',-24000),source(2,'自動車保険',-24370,{occurred_on:'2026-05-10',source_account:'JCBカード',cash_account_type:'credit'})]);
 const r=spendingReview(p);assert.equal(row(r,'fee').status,'schedule');assert.equal(row(r,'fee').amount_yen,0);assert.equal(row(r,'fee').actual_matched_yen,24000);assert.equal(row(r,'insurance').status,'other_month');assert.equal(row(r,'insurance').year_actual_yen,24370);assert.equal(row(r,'missing').status,'not_found');assert.equal(row(r,'missing').actual_matched_yen,null);
});
test('ガス・灯油という広い分類を灯油と決めず、同口座の明確なガス支払を根拠に対応する',()=>{
 const p=scenario([item('gas','ガス代',5000),item('fuel','ガソリン・灯油',2200)],[source(1,'SMBC(ガス会社',-4000,{occurred_on:'2026-09-05',category:'水道・光熱費 / ガス・灯油代'}),source(2,'振替支払 SMBC(ガス会社',-4500,{category:'ガス'})]);
 const r=spendingReview(p);assert.equal(r.reports.year.categories.find(c=>c.item_key==='gas').actual_yen,4500);assert.equal(r.reports.year.categories.find(c=>c.item_key==='fuel').actual_yen,null);
});
test('複数の予算項目に該当する支払を、双方に加算しない',()=>{
 const p=scenario([item('a','電気代'),item('b','別の電気代',1000,{match_text:'電気料'})],[source(1,'電気料',-1500)]),r=spendingReview(p);
 assert.equal(row(r,'a').status,'ambiguous');assert.equal(row(r,'b').status,'ambiguous');assert.equal(r.reports.recent.matched_yen,0);assert.equal(r.reports.recent.cost_yen,1500);
});
test('国民年金基金のメモ・区分を国民年金本体の支払へ重ねない',()=>{
 const items=[item('base','国民年金'),item('fund','国民年金基金')],matches=matchSpendingItems(items,source(1,'コクミンネンキン',-11235),{memo:'国民年金基金',semantic_tags:[{tag:'国民年金基金',basis:'原明細のメモ'}],records:[]});assert.deepEqual(matches.map(m=>m.item.key),['fund']);
});
test('MFタグは口座・摘要・金額の条件を照合し、別口座や未関連明細から採用しない',t=>{
 const db=openLedger(':memory:');t.after(()=>db.close());importRows(db,[{source:'moneytree-mcp',source_account:'bank',source_account_label:'口座A',external_id:'one',occurred_on:'2026-10-05',description:'振替支払 コクミンネンキン',amount_yen:-5000}]);const own=db.prepare('SELECT * FROM source_transactions').get();
 db.prepare('INSERT INTO transaction_account_bindings(source_key,account_id,connection_key,version) VALUES(?,2,?,1)').run('["moneytree-mcp","bank","口座A"]','connection-a');
 const insert=(key,connection,tag,min=null)=>db.prepare("INSERT INTO journal_rules(rule_key,version,config_json,origin) VALUES(?,1,?,'moneyforward')").run(key,JSON.stringify({connection_key:connection,tags:[tag],text:'コクミンネンキン',direction:'expense',match_type:'exact',min_yen:min}));
 insert('good','connection-a','iDeco');insert('wrong-bank','connection-b','国民年金');insert('wrong-amount','connection-a','国民年金基金',20000);
 const p=scenario([], [source(own.id,own.description,-5000)]),before=db.prepare('SELECT * FROM source_transactions').all(),e=spendingSourceEvidence(db,p).get(own.id);assert.deepEqual(e.semantic_tags.map(t=>t.tag),['iDeco']);assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
test('同じ年金名義に広いiDeCoルールがあっても、明細メモで国民年金とiDeCoを分ける',t=>{
 const db=openLedger(':memory:');t.after(()=>db.close());const rows=[['n','2026-06-30',-17860,'国民年金'],['i','2026-07-26',-5000,'ideco'],['new-n','2026-09-30',-17860,''],['new-i','2026-10-26',-5000,'']].map(([external_id,occurred_on,amount_yen,memo])=>({source:'moneytree-mcp',source_account:'bank',source_account_label:'口座A',external_id,occurred_on,amount_yen,description:'コクミンネンキン',raw:{memo}}));importRows(db,rows);
 db.prepare('INSERT INTO transaction_account_bindings(source_key,account_id,connection_key,version) VALUES(?,2,?,1)').run('["moneytree-mcp","bank","口座A"]','connection-a');db.prepare("INSERT INTO journal_rules(rule_key,version,config_json,origin) VALUES('broad',1,?,'moneyforward')").run(JSON.stringify({connection_key:'connection-a',tags:['iDeco'],text:'コクミンネンキン',direction:'expense',match_type:'exact'}));
 const rawRows=db.prepare('SELECT * FROM source_transactions ORDER BY id').all(),p=scenario([item('national','国民年金',16920)],rawRows.map(s=>source(s.id,s.description,s.amount_yen,{occurred_on:s.occurred_on}))),e=spendingSourceEvidence(db,p);
 assert.equal(e.get(rawRows[0].id).semantic_tags[0].tag,'国民年金');assert.equal(e.get(rawRows[1].id).semantic_tags[0].tag,'iDeco');for(const i of [2,3]){assert.equal(e.get(rawRows[i].id).semantic_tags.length,0);assert.equal(e.get(rawRows[i].id).pension_unresolved,true);}assert.equal(spendingReview(p,e).reports.year.cost_yen,40720);assert.deepEqual(db.prepare('SELECT * FROM source_transactions ORDER BY id').all(),rawRows);
});
