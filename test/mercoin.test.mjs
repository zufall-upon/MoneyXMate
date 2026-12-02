import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import {ensurePlanner} from '../src/planner.mjs';
import {dashboardState} from '../src/dashboard.mjs';
import {cloudSources} from '../src/cloud-import.mjs';
import {ensureMercoin,importMercoinReport,mercoinView,refreshMercoinQuote,ETH_TICKER} from '../src/mercoin.mjs';
import {renderInvestmentPanel} from '../public/investment-chart.js';

const end='2024-02-29', today='2024-03-05';
function report(amount='0.12500000'){
  return Buffer.from([
    '取引日時,取引種別,取引形態,通貨ペア,増加通貨名,増加数量,備考',
    '2024/2/1 12:00:00,購入,自己,ETH/JPY,ETH,0.02,"サンプル,明細"',
    ',,,,,,,作成基準日時：2024/2/29 23:59:59,,,',
    ',,,,,,,作成対象期間：2024/2/1~2024/2/29,,,',
    ',,,,,,,月末残高,,,',',,,,,,,BTC,JPY,XRP,ETH',
    ',,,,,,,0.5,50000,0,'+amount
  ].join('\r\n'));
}
function setup(t){
  const db=openLedger(':memory:');t.after(()=>db.close());ensureMercoin(db);return db;
}
function ticker(db,price,stamp){
  return refreshMercoinQuote(db,{now:()=>stamp,fetcher:async url=>{
    assert.equal(url,ETH_TICKER);
    return Response.json({success:1,data:{last:String(price),open:'400000',timestamp:stamp}});
  }});
}
test('取引量とは独立にETH月末残高を取り込み、原本と期間を検証する',t=>{
  const db=setup(t),file=report();
  assert.deepEqual(importMercoinReport(db,file,today),{day:end,quantity:'0.12500000',inserted:1,duplicates:0});
  assert.equal(importMercoinReport(db,file,today).duplicates,1);
  assert.throws(()=>importMercoinReport(db,report('1'),today),/異なる原本/);
  for(const invalid of ['','-1','NaN','1e9'])assert.throws(()=>importMercoinReport(db,report(invalid),today),/ETH数量/);
  assert.throws(()=>importMercoinReport(db,file,'2024-02-28'),/対象期間/);
  assert.throws(()=>importMercoinReport(db,Buffer.from(file.toString().replace('XRP,ETH','ETH,ETH')),today),/ETH数量/);
  assert.deepEqual(Buffer.from(db.prepare('SELECT original FROM mercoin_reports').get().original),file);
  assert.equal(mercoinView(db,'2024-02-01'),null);
  const zero=Buffer.from(report('0').toString().replaceAll('2024/2/','2024/1/').replaceAll('/29','/31'));
  importMercoinReport(db,zero,today);
  assert.equal(mercoinView(db,'2024-01-31').report.quantity,'0');
  assert.equal(mercoinView(db,today).report.day,end);
});
test('報告書がある口座だけを一覧・グラフに表示し、日々の更新で家計と予算を保持する',async t=>{
  const db=setup(t);ensurePlanner(db);
  const read=()=>dashboardState(db,{month:today.slice(0,7)},today),before=read();
  const stamp=Date.parse(today+'T03:00:00Z');
  const source=cloudSources({mercoin:{enabled:()=>!!mercoinView(db)?.report,run:()=>ticker(db,420000,stamp)}}).find(s=>s.id==='mercoin');
  assert.equal(source.enabled(),false);
  assert.doesNotMatch(renderInvestmentPanel(before),/メルコイン|mercoin|ETH/);
  importMercoinReport(db,report(),today);
  assert.match(renderInvestmentPanel(read()),/相場の取得待ち/);
  assert.equal(source.enabled(),true);
  assert.equal(mercoinView(db,today).value_yen,null);
  await source.run();await source.run();
  await ticker(db,419200,stamp+60000);
  await assert.rejects(()=>refreshMercoinQuote(db,{fetcher:async()=>{throw Error();}}),/前回/);
  await assert.rejects(()=>refreshMercoinQuote(db,{now:()=>stamp+86400000,fetcher:async()=>Response.json({success:1,data:{last:'1',open:'1',timestamp:stamp}})}),/配信時刻/);
  assert.equal(mercoinView(db,end).series.points.length,0);
  const after=read(),v=after.investments.mercoin;
  assert.equal(v.series.points.length,2);assert.equal(v.value_yen,52400);
  assert.equal(v.change_24h_yen,2400);assert.equal(v.series.trend.delta_yen,-100);
  for (const key of ['overview','budget','cash','indicators','taxes']) assert.deepEqual(after[key],before[key],key);
  const html=renderInvestmentPanel(after);assert.match(html,/52,400/);assert.doesNotMatch(html,/画像|image\?day|ChatGPT/);
  assert.match(html,/mercoin\/report\?day=/);assert.match(html,/investment-account-table[\s\S]+data-mercoin-chart/);
  assert.match(html,/value="mercoin-eth" selected/);
  for(const p of v.series.points){assert.ok(html.includes(p.evidence_key));assert.ok(after.evidence.nodes[p.evidence_key].references.some(r=>r.url.endsWith('stamp='+p.stamp)));}
});

test('複数月の価格にはその時点で有効な報告書を使い、数量変更で推移の線を区切る',async t=>{
  const db=setup(t), march='2024-03-31', april='2024-04-01';
  importMercoinReport(db,report(),april);
  const before=Date.parse(march+'T12:00:00+09:00'),after=Date.parse(april+'T12:00:00+09:00');
  await ticker(db,400000,before);
  importMercoinReport(db,Buffer.from(report('0.25').toString().replaceAll('2024/2/','2024/3/').replaceAll('/29','/31')),april);
  assert.equal(mercoinView(db,march).current,null);
  await ticker(db,400000,after);
  const view=mercoinView(db,april);
  assert.deepEqual(view.series.points.map(p=>p.yen),[50000,100000]);assert.equal(view.series.trend.delta_yen,null);
  assert.equal(view.series.trend.label,'保有数量が変更');
});
