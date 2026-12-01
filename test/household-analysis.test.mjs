import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';import {ensurePlanner} from '../src/planner.mjs';
import {compareHouseholdPeriods,householdAnalysis} from '../src/household-analysis.mjs';
const row=(id,date,amount,extra={})=>({source_id:id,date,amount_yen:amount,household_yen:amount,group:'food',label:'食料品',...extra});
const period=(months,rows,observed_months=months)=>({months,rows,observed_months,providers:[],partial_months:[],pending_count:0,classification_conflicts:0});
test('年払い・大口支払を勝手に取り除かず、比較期間の月数で平均し、費目の差を全体へ一致させる',()=>{
 const a=period(['2020-01','2020-02'],[row(1,'2020-01-10',1000),row(2,'2020-02-10',1000),row(3,'2020-02-11',300000,{group:'housing'})]),b=period(['2026-01','2026-02'],[row(4,'2026-01-10',2000),row(5,'2026-02-10',2000)]),before=structuredClone(a),result=compareHouseholdPeriods(a,b);
 assert.equal(result.base.monthly_yen,151000);assert.equal(result.target.monthly_yen,2000);assert.equal(result.delta_yen,-149000);assert.equal(result.base.large_payments.length,1);assert.equal(result.groups.reduce((n,g)=>n+g.delta_yen,0),result.delta_yen);assert.deepEqual(a,before);
});
test('取込記録のない月は0円にせず、平均・増減・増加アドバイスを保留する',()=>{
 const a=period(['2020-01','2020-02'],[row(1,'2020-01-10',1000)],['2020-01']),b=period(['2026-01'],[row(2,'2026-01-10',3000)]),r=compareHouseholdPeriods(a,b);assert.equal(r.base.monthly_yen,null);assert.equal(r.delta_yen,null);assert.equal(r.comparable,false);assert.ok(r.groups.every(g=>g.delta_yen==null));assert.ok(!r.advice.some(a=>a.kind==='increase'));
});
test('返金と割り切れない月平均でも丸めた内訳を合計に一致させ、家計の消費は家計分だけ比較する',()=>{
 const a=period(['2020-01','2020-02','2020-03'],[row(1,'2020-01-02',10,{group:'food'}),row(2,'2020-02-02',-2,{group:'shopping'}),row(3,'2020-03-02',11,{group:'business',household_yen:0})]),b=period(['2026-01','2026-02','2026-03'],[row(4,'2026-01-02',20,{group:'food'}),row(5,'2026-02-02',-4,{group:'shopping'})]);
 for(const scope of ['all','consumption']){const r=compareHouseholdPeriods(a,b,{scope});assert.equal(r.groups.reduce((n,g)=>n+g.base.monthly_yen,0),r.base.monthly_yen);assert.equal(r.groups.reduce((n,g)=>n+g.delta_yen,0),r.delta_yen);if(scope==='consumption')assert.equal(r.base.total_yen,8);}
});
test('ホームと同じ利用日支出で比較し、カード引落・積立・投資受取を再加算せず、元データを更新しない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const rows=[];
 for(const year of [2020,2026])for(let month=1;month<=(year===2020?12:10);month++){const date=year+'-'+String(month).padStart(2,'0')+'-10',factor=year===2020?1:2;for(const [kind,amount,description,category,account]of [['food',-1000*factor,'食料品','食費 / 食料品','銀行'],['card',-200*factor,'外食','食費 / 外食','JCBカード'],['settlement',-200*factor,'自払 JCBカード','カード返済','銀行'],['saving',-5000,'iDeCo掛金','積立','銀行'],['dividend',300,'投資信託分配金','投資','銀行']])rows.push({source:'fixture',source_account:account,source_account_label:account,external_id:date+kind,occurred_on:date,description,amount_yen:amount,category});}
 importRows(db,rows);const before=db.prepare('SELECT * FROM source_transactions').all(),journals=db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n;
 const result=householdAnalysis(db,{base_year:'2020',target:'year',month:'2026-11'},'2026-11-29');assert.equal(result.base.monthly_yen,1200);assert.equal(result.target.monthly_yen,2400);assert.equal(result.delta_yen,1200);assert.equal(result.target.months.length,10);assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,journals);
 const consumed=householdAnalysis(db,{base_year:'2020',target:'year',scope:'consumption'},'2026-11-29');assert.equal(consumed.target.monthly_yen,2400);
 assert.throws(()=>householdAnalysis(db,{base_year:'oops'},'2026-11-29'),/確認/);
});
test('途中月を年換算・日割り推計しない。記録更新後はキャッシュを使い回さない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const put=(id,date)=>importRows(db,[{source:'fixture',source_account:'銀行',external_id:id,occurred_on:date,description:'食料品',amount_yen:-500,category:'食費'}]);put('old','2020-11-01');put('new','2026-11-01');
 const params={base_year:'2020',target:'selected',month:'2026-11'},a=householdAnalysis(db,params,'2026-11-29');assert.equal(a.target.total_yen,500);assert.ok(a.warnings.some(w=>w.includes('途中')));put('new2','2026-11-03');const b=householdAnalysis(db,params,'2026-11-29');assert.equal(b.target.total_yen,1000);assert.notEqual(a.revision,b.revision);
});
test('比較元の前後半の差と、光熱費の記録範囲の違いをアドバイスへ明示する',()=>{
 const months=Array.from({length:12},(_,i)=>'2020-'+String(i+1).padStart(2,'0'));
 const a=period(months,months.map((m,i)=>row(i,m+'-10',i<6?1000:101000,{group:'housing'}))),b=period(['2026-01'],[row(20,'2026-01-10',200000,{group:'housing'})]);
 assert.ok(compareHouseholdPeriods(a,b).advice.some(a=>a.evidence==='earlier-half'));
 const first=period(months.slice(0,6),[row(1,'2020-01-10',1000,{group:'utilities',utility_kind:'水道'})]),later=period(months.slice(0,6).map(m=>m.replace('2020','2026')),months.slice(0,6).map((m,i)=>row(i,m.replace('2020','2026')+'-10',1000,{group:'utilities',utility_kind:'電気'})));
 const advice=compareHouseholdPeriods(first,later).advice.find(a=>a.evidence==='utilities');assert.match(advice.text,/電気の記録 0\/6か月 → 6\/6か月/);assert.match(advice.text,/取得範囲/);
});
test('標準は前年の同じ12か月と比べ、2025年通年のような重なる範囲と混ぜない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());const rows=[];
 for(let i=0;i<24;i++){const date=new Date(Date.UTC(2024,10+i,10)).toISOString().slice(0,10);rows.push({source:'fixture',source_account:'銀行',external_id:date,occurred_on:date,description:'食料品',amount_yen:i<12?-100:-200,category:'食費'});}importRows(db,rows);
 const r=householdAnalysis(db,{month:'2026-11'},'2026-11-29');assert.equal(r.options.base_mode,'previous');assert.deepEqual([r.base.from,r.base.to],['2024-11','2025-10']);assert.deepEqual([r.target.from,r.target.to],['2025-11','2026-10']);assert.equal(r.base.monthly_yen,100);assert.equal(r.target.monthly_yen,200);assert.equal(r.delta_yen,100);assert.ok(!r.warnings.some(w=>w.includes('重なる')));
});
test('途中月の前年同期も同じ日までにそろえ、前年の月末分を余計に加えない',t=>{
 const db=openLedger(':memory:');ensurePlanner(db);t.after(()=>db.close());importRows(db,[['2025-11-29',-100],['2025-11-30',-1000],['2026-11-29',-200],['2026-11-30',-2000]].map(([occurred_on,amount_yen])=>({source:'fixture',source_account:'銀行',external_id:occurred_on,occurred_on,description:'食料品',amount_yen,category:'食費'})));
 const r=householdAnalysis(db,{month:'2026-11',target:'selected'},'2026-11-29');assert.equal(r.base.as_of,'2025-11-29');assert.equal(r.base.total_yen,100);assert.equal(r.target.total_yen,200);assert.equal(r.delta_yen,100);
});
