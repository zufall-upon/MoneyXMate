import test from 'node:test';
import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';
import {ensurePlanner} from '../src/planner.mjs';
import {dashboardState} from '../src/dashboard.mjs';
import {ensureMercoin,importMercoinReport,mercoinView,refreshMercoinQuote} from '../src/mercoin.mjs';
import {renderInvestmentPanel} from '../public/investment-chart.js';

const end='2024-02-29',today='2024-03-05',stamp=Date.parse(today+'T12:00:00+09:00');
function report(fields,day=end){
  const date=day.replaceAll('-','/'),first=date.slice(0,8)+'01';
  return Buffer.from(['取引日時,取引種別,通貨ペア,増加数量','2024/2/2,購入,ETH/JPY,0.12',
    ',,,,作成基準日時：'+date+' 23:59:59',',,,,作成対象期間：'+first+'~'+date,',,,,月末残高',
    ',,,,'+fields.map(([s])=>s).join(','),',,,,'+fields.map(([,q])=>q).join(',')].join('\r\n'));
}
function setup(t){const db=openLedger(':memory:');t.after(()=>db.close());ensureMercoin(db);return db;}

test('月間報告とその後の購入を取得額に含め、次月の報告書を入れても数量・取得額を重ねない',async t=>{
  const db=setup(t);
  function source(day,rows,qty) {
    const tail=report([['ETH',qty]],day).toString().split('\r\n').slice(2);
    return Buffer.from(['取引日時,取引種別,通貨ペア,増加通貨名,増加数量,減少通貨名,減少数量,手数料通貨,手数料数量',...rows,...tail].join('\r\n'));
  }
  importMercoinReport(db,source(end,['2024/2/2 09:00:00,購入,ETH/JPY,ETH,0.2,JPY,20000,,'],'0.2'),end);
  db.prepare('INSERT INTO mercoin_adjustments(reference,symbol,stamp,kind,quantity,amount_yen) VALUES(?,?,?,?,?,?)')
    .run('fixture','ETH',stamp-1000,'purchase','0.1',15000);
  await ticker(db,{ETH:100000});
  const current=mercoinView(db,today).assets[0];
  assert.equal(current.cost_yen,35000);assert.equal(current.holding_profit.value,-5000);
  const next='2024-03-31',file=source(next,['2024/3/5 12:00:00,購入,ETH/JPY,ETH,0.1,JPY,15000,,'],'0.30');
  importMercoinReport(db,file,next);importMercoinReport(db,file,next);
  await ticker(db,{ETH:120000},Date.parse(next+'T23:59:59+09:00'));
  const later=mercoinView(db,next).assets[0];
  assert.equal(later.cost_yen,35000);assert.equal(later.holding_profit.value,1000);
});
function ticker(db,prices,at=stamp){
  return refreshMercoinQuote(db,{now:()=>at,fetcher:async url=>{
    const match=/^https:\/\/public\.bitbank\.cc\/([a-z0-9]+)_jpy\/ticker$/.exec(url);
    assert.ok(match);const price=prices[match[1].toUpperCase()];
    assert.ok(price);return Response.json({success:1,data:{last:String(price),open:String(price-10),timestamp:at}});
  }});
}
for (const fields of [[['BTC','0.125']],[['JPY','1000'],['BTC','0'],['ETH','0.24']],
    [['XRP','1'],['ETH','0.24'],['BTC','0.125'],['JPY','25']]]){
  test('銘柄の列・数量に合わせた取込と円換算 '+fields.map(f=>f[0]).join('/'),async t=>{
    const db=setup(t);ensurePlanner(db);
    const read=()=>dashboardState(db,{month:today.slice(0,7)},today),before=read();
    assert.doesNotMatch(renderInvestmentPanel(before),/mercoin-chart|メルコイン/);
    const file=report(fields);assert.equal(importMercoinReport(db,file,today).inserted,1);
    assert.equal(importMercoinReport(db,file,today).duplicates,1);
    assert.deepEqual(Buffer.from(db.prepare('SELECT original FROM mercoin_reports').get().original),file);
    assert.equal(mercoinView(db,'2024-02-01'),null);
    const prices={BTC:1600000,ETH:300000,XRP:230};
    const symbols=fields.filter(([s,q])=>s!=='JPY'&&Number(q)>0).map(([s])=>s).sort();
    const fetched=await ticker(db,prices);assert.equal(fetched.status,'complete');assert.deepEqual(fetched.quotes.map(q=>q.symbol),symbols);
    assert.equal((await ticker(db,prices)).duplicates,symbols.length);
    await ticker(db,{BTC:1600800,ETH:300100,XRP:231},stamp+60000);
    const state=read();assert.deepEqual(state.investments.mercoin.assets.map(a=>a.symbol),symbols);
    for(const a of state.investments.mercoin.assets){
      const html=renderInvestmentPanel(state,{selected:a.series.key});assert.ok(html.includes('value="'+a.series.key+'" selected'));
      assert.ok(html.includes('data-mercoin-chart="'+a.series.key+'"'));assert.doesNotMatch(html,/画像|image\?day/);
      assert.equal(a.series.points[0].yen,Math.round(Number(a.quantity)*prices[a.symbol]));
      assert.equal(a.change_24h_yen,a.current.yen-Math.round(Number(a.quantity)*a.current.opening));
      for(const p of a.series.points){assert.ok(html.includes(p.evidence_key));assert.ok(state.evidence.nodes[p.evidence_key].references.some(r=>r.url.endsWith('symbol='+a.symbol+'&stamp='+p.stamp)));}
    }
    for(const key of ['overview','budget','cash','indicators','taxes'])assert.deepEqual(state[key],before[key],key);
  });
}
test('不正数量・重複列・同月の別原本を拒否し、残高ゼロなら価格を取りに行かない',async t=>{
  const db=setup(t);
  for(const value of ['','-1','NaN','1e9'])assert.throws(()=>importMercoinReport(db,report([['BTC',value]]),today),/数量/);
  assert.throws(()=>importMercoinReport(db,report([['ETH','1'],['ETH','2']]),today),/数量/);
  assert.throws(()=>importMercoinReport(db,report([['ETH','1']]),'2024-02-28'),/対象期間/);
  importMercoinReport(db,report([['BTC','0'],['ETH','0']]),today);
  assert.throws(()=>importMercoinReport(db,report([['ETH','1']]),today),/異なる原本/);
  assert.equal((await ticker(db,{})).received,0);
  assert.deepEqual(mercoinView(db,today).assets,[]);
});
test('一部の相場が取得できない場合は成功した銘柄だけを更新する',async t=>{
  const db=setup(t);importMercoinReport(db,report([['ETH','1'],['BTC','2']]),today);
  await ticker(db,{BTC:1000000,ETH:200000});
  const result=await ticker(db,{BTC:1100000},stamp+60000);
  assert.equal(result.status,'partial');assert.deepEqual(result.failures,['ETH']);
  const view=mercoinView(db,today);
  assert.equal(view.assets.find(a=>a.symbol==='ETH').current.price,200000);
  assert.equal(view.assets.find(a=>a.symbol==='BTC').current.price,1100000);
  const stale=await refreshMercoinQuote(db,{now:()=>stamp+86400000,fetcher:async()=>Response.json({success:1,data:{last:'1',open:'1',timestamp:stamp}})});
  assert.equal(stale.status,'failed');
});
test('旧版の原本から全銘柄を復元し、既存の相場はETHにだけ紐付ける',t=>{
  const db=openLedger(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE mercoin_reports(day TEXT PRIMARY KEY,quantity TEXT NOT NULL,original BLOB NOT NULL);CREATE TABLE mercoin_quotes(stamp INTEGER PRIMARY KEY,day TEXT,price REAL,opening REAL,original TEXT);CREATE INDEX mercoin_quote_day ON mercoin_quotes(day,stamp)');
  db.prepare('INSERT INTO mercoin_reports VALUES(?,?,?)').run(end,'0.2',report([['ETH','0.2'],['BTC','0.1']]));
  db.prepare('INSERT INTO mercoin_quotes VALUES(?,?,?,?,?)').run(stamp,today,300000,290000,'{}');
  ensureMercoin(db);ensureMercoin(db);const [btc,eth]=mercoinView(db,today).assets;
  assert.equal(btc.quantity,'0.1');assert.equal(btc.current,null);assert.equal(eth.current.yen,60000);
});
test('月末残高の後の購入・残高確認は次の報告書で置き換わり、過去の評価は当時の数量を使う',async t=>{
  const db=setup(t);importMercoinReport(db,report([['ETH','0.10'],['BTC','0.01']]),today);
  await ticker(db,{BTC:1000000,ETH:300000});
  const add=db.prepare('INSERT INTO mercoin_adjustments(reference,symbol,stamp,kind,quantity) VALUES(?,?,?,?,?)');
  add.run('test-purchase','ETH',stamp+15000,'purchase','0.050');add.run('test-confirmation','BTC',stamp+30000,'balance','0');
  const dayView=()=>mercoinView(db,today);assert.deepEqual(dayView().assets.map(a=>a.quantity),['0.150']);
  await ticker(db,{ETH:310000},stamp+60000);
  assert.deepEqual(dayView().assets[0].series.points.map(p=>p.yen),[30000,46500]);
  assert.equal(dayView().assets[0].series.trend.delta_yen,null);
  const next='2024-03-31';importMercoinReport(db,report([['ETH','0.150'],['BTC','0']],next),next);
  const later=mercoinView(db,next);assert.equal(later.assets[0].quantity,'0.150');assert.equal(later.assets[0].adjusted,false);
  const before=Date.parse(next+'T12:00:00+09:00'),after=Date.parse('2024-04-01T12:00:00+09:00');
  await ticker(db,{ETH:400000},before);await ticker(db,{ETH:400000},after);
  assert.equal(mercoinView(db,'2024-04-01').assets[0].current.report_day,next);
});
