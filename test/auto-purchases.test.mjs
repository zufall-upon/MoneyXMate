import test from 'node:test';import assert from 'node:assert/strict';
import {openLedger} from './fixture-ledger.mjs';import {importRows} from '../src/db.mjs';import {importMoneytreePages} from '../src/mcp-history.mjs';
import {parseCsv} from '../src/csv.mjs';import {importMoneyForwardMe} from '../src/moneyforward-me.mjs';
import {planAutomaticPurchases,applyAutomaticPurchases,pendingMeMatches,visibleTransactions,decideMeMatch,reconcileMoneyForwardMe} from '../src/me-reconciliation.mjs';
import {purchaseLink} from '../src/me-purchases.mjs';import {sourceGroup} from '../src/bookkeeping.mjs';
import {collectDirectMf,ensureDirectImport} from '../src/direct-import.mjs';
const date='2027-01-05',from='2027-01-01',to='2027-01-31';
const raw=(id=1)=>({id,account_id:10,date,amount:-1780,currency:'JPY',description:'RT (ユウチョデビット)',account_name:'総合',institution_name:'ゆうちょ銀行'});
const csv=(extra=[])=>['計算対象,日付,内容,金額(円),保有金融機関,大項目,中項目,メモ,振替,ID',
 `0,${date},RT (ユウチョデビット),-1780,ゆうちょ銀行,食費,食料品,,1,bank`,
 `1,${date},鼻炎スプレー,-1780,楽天市場,日用品,ドラッグストア,,0,purchase`,...extra].join('\n');
function ledger(t){const db=openLedger(':memory:');t.after(()=>db.close());return db;}
function mt(db,records=[raw()]){return importMoneytreePages(db,[{startDate:from,endDate:to,totalCount:records.length,transactions:records}]);}
function me(db,extra=[]){const text=csv(extra);return importMoneyForwardMe(db,parseCsv(text),Buffer.from(text));}
const total=db=>visibleTransactions(db,from,to).reduce((n,r)=>n+(r.included_in_total?r.amount_yen:0),0);
function pendingFixture(t){const db=ledger(t);me(db);const r=raw();importRows(db,[{source:'moneytree-mcp',source_account:'10',source_account_label:'総合',external_id:'1',occurred_on:date,amount_yen:-1780,description:r.description,raw:r}]);reconcileMoneyForwardMe(db);return db;}

test('MT→MEとME→MTの両方の取込順で、根拠が揃う購入内容を自動関連付けする',t=>{
 for(const order of ['mt-first','me-first']){const db=ledger(t);let imported;
  if(order==='mt-first'){mt(db);imported=me(db);}else{me(db);imported=mt(db);}
  assert.equal(imported.automatic_purchases,1);assert.equal(total(db),-1780);assert.equal(pendingMeMatches(db,from,to).length,0);
  const link=db.prepare('SELECT * FROM me_purchase_links').get();assert.equal(link.origin,'auto');assert.equal(purchaseLink(db,link.me_id).valid,true);
  const evidence=JSON.parse(link.evidence_json);assert.equal(evidence.payment_candidates,1);assert.equal(evidence.purchase_candidates,1);assert.equal(evidence.bank_transfer,1);assert.equal(evidence.purchase_transfer,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='auto_link'").get().n,1);
  assert.equal(me(db).automatic_purchases,0);assert.equal(mt(db).automatic_purchases,0);assert.equal(applyAutomaticPurchases(db).created,0);assert.equal(total(db),-1780);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_history').get().n,1);
 }
});
test('保存済み明細を読み取り専用で計画し、元データ・銀行照合・仕訳を変えずに適用する',t=>{
 const db=pendingFixture(t),sources=db.prepare('SELECT * FROM source_transactions').all(),pairs=db.prepare('SELECT * FROM moneyforward_me_matches').all();
 const p=planAutomaticPurchases(db);assert.equal(p.proposals.length,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);
 const result=applyAutomaticPurchases(db,{trigger:'startup'});assert.equal(result.created,1);assert.equal(result.links[0].evidence.trigger,'startup');assert.equal(total(db),-1780);
 assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),sources);assert.deepEqual(db.prepare('SELECT * FROM moneyforward_me_matches').all(),pairs);assert.equal(db.prepare('SELECT COUNT(*) n FROM journal_entries').get().n,0);
});
test('同じ支払を複数の購入が争うと両方を保留し、1件を別の支払と判断した後は残りを自動処理する',t=>{
 const db=ledger(t);mt(db);me(db,[`1,${date},別の商品,-1780,Amazon.co.jp,日用品,その他,,0,other`]);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);const pending=pendingMeMatches(db,from,to);assert.equal(pending.length,2);assert.ok(pending.every(p=>p.automatic_reason.includes('候補が2件')));
 decideMeMatch(db,pending[0].id,{kind:'distinct'});assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,1);assert.equal(pendingMeMatches(db,from,to).length,0);
});
test('同日同額の銀行候補が複数なら自動で特定しない',t=>{
 const db=ledger(t);mt(db,[raw(1),raw(2)]);me(db);assert.equal(applyAutomaticPurchases(db).created,0);assert.equal(total(db),-3560);
 const plan=planAutomaticPurchases(db);assert.ok(plan.held.some(h=>h.reason.includes('候補が2件')));assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);
});
test('手動解除を取り込みや再起動相当の処理で戻さず、本人の再関連付けを優先する',t=>{
 const db=ledger(t);mt(db);me(db);const first=db.prepare('SELECT * FROM me_purchase_links').get();decideMeMatch(db,first.me_id,{kind:'unlink_purchase',expected_token:first.request_token});
 assert.equal(applyAutomaticPurchases(db,{trigger:'startup'}).created,0);assert.equal(me(db).automatic_purchases,0);assert.equal(mt(db).automatic_purchases,0);assert.equal(total(db),0);
 const pending=pendingMeMatches(db,from,to)[0];assert.match(pending.automatic_reason,/手動で解除/);const c=pending.candidates[0];decideMeMatch(db,pending.id,{kind:'purchase',moneytree_id:c.id,expected_token:c.token});
 assert.equal(purchaseLink(db,first.me_id).origin,'manual');assert.equal(applyAutomaticPurchases(db).created,0);assert.equal(total(db),-1780);
});
test('自動関連付けの後に購入候補が増えたら元の関係を保存したまま集計と自動仕訳を保留する',t=>{
 const db=ledger(t);mt(db);me(db);const first=db.prepare('SELECT * FROM me_purchase_links').get();me(db,[`1,${date},別の商品,-1780,Amazon.co.jp,日用品,その他,,0,later`]);
 const link=purchaseLink(db,first.me_id);assert.equal(link.valid,false);assert.match(link.review_reason,/候補または銀行明細が増え/);assert.equal(total(db),0);assert.equal(sourceGroup(db,first.moneytree_id).match.state,'pending');
 assert.equal(pendingMeMatches(db,from,to).length,2);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_history').get().n,1);
});
test('口座の自動処理を保留している場合は理由を示して待つ',t=>{
 const db=ledger(t);mt(db);db.prepare('INSERT INTO source_account_reviews(source_key,status,block_auto,reason,evidence_json) VALUES(?,?,1,?,?)').run('["moneytree-mcp","10","総合"]','pending','普通口座か貯蓄口座か選んでください','{}');me(db);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);assert.match(pendingMeMatches(db,from,to)[0].automatic_reason,/貯蓄口座/);
});
test('自動処理の履歴保存に失敗したら外側のCSV取込ごと取り消し、部分的に関連付けない',t=>{
 const db=ledger(t);mt(db);const before=db.prepare('SELECT * FROM source_transactions').all();db.exec("CREATE TRIGGER fail_auto BEFORE INSERT ON me_purchase_history BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 assert.throws(()=>me(db),/fixture failure/);assert.deepEqual(db.prepare('SELECT * FROM source_transactions').all(),before);assert.equal(db.prepare('SELECT COUNT(*) n FROM me_purchase_links').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM moneyforward_me_files').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM audit_log').get().n,0);
});
test('MFの直接取込からも同じ自動関連付けを実行する',async t=>{
 const db=pendingFixture(t),client={read:async(kind,request)=>{const data=kind==='connected_accounts'?{connected_accounts:[]}:{transactions:[],metadata:{total_count:0,total_pages:1}};return {method:'fixture',request,payload:data,data};}};
 ensureDirectImport(db);
 const result=await collectDirectMf(db,client,{office:{code:'1234-5678',name:'テスト',type:'INDIVIDUAL'},start_date:from,end_date:to});assert.equal(result.status,'complete');assert.equal(result.automatic_purchases,1);assert.equal(total(db),-1780);
});
