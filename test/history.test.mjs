import test from 'node:test';import assert from 'node:assert/strict';
import {formatJst,presentHistory,groupHistory} from '../public/history-format.js';
import {booksState,booksCsv,historyFilters} from '../src/books.mjs';
import {openLedger} from './fixture-ledger.mjs';import {postEntry} from '../src/db.mjs';import {parseCsv,decodeCsv} from '../src/csv.mjs';

test('履歴日時をUTCの原値から日本時間へ変換し、日・年境界と明示された時差を正しく扱う',()=>{
 assert.equal(formatJst('2026-11-26 01:51:19'),'2026/11/26 10:51:19');
 assert.equal(formatJst('2026-12-31T15:00:00Z'),'2027/01/01 00:00:00');
 assert.equal(formatJst('2027-01-01T00:00:00+09:00'),'2027/01/01 00:00:00');
 assert.equal(formatJst('broken'),'日時不明');assert.equal(formatJst(null),'日時不明');
});
test('MF取込を日本語・摘要・科目・金額で説明し、原記録を変更しない',()=>{
 const row={id:1,entity_type:'journal_entry',entity_id:7,action:'import_moneyforward',record_label:'MF2026-00001',changed_at:'2026-11-26 01:51:19',before_json:null,after_json:JSON.stringify({occurred_on:'2026-01-03',description:'ネット料金',lines:[{account_id:1,debit_yen:650,credit_yen:0},{account_id:2,debit_yen:0,credit_yen:650}]})},before=structuredClone(row),h=presentHistory(row,{accounts:new Map([[1,'通信費'],[2,'未払金']])});
 assert.equal(h.operation_label,'MFから取込');assert.equal(h.target_label,'MF2026-00001');assert.equal(h.description,'ネット料金');assert.match(h.summary,/借方 通信費.*650/);assert.match(h.summary,/貸方 未払金.*650/);assert.equal(h.amount_yen,650);assert.equal(h.recorded_jst,'2026/11/26 10:51:19');assert.deepEqual(row,before);
});
test('固定資産の実際の変更項目を特定し、版番号・取込ファイルなどの管理情報を変更と誤表示しない',()=>{
 const previous={id:1,version:1,source_file_id:10,year:2026,name:'車両',service_on:'2025-04-01',business_bps:6000,cost_yen:770000},next={year:2026,name:'車両',service_on:'2025-03-01',business_bps:6000,cost_yen:770000};
 const h=presentHistory({id:2,entity_type:'asset',entity_id:1,action:'update',changed_at:'2026-11-26 02:00:00',before_json:JSON.stringify(previous),after_json:JSON.stringify(next)});
 assert.equal(h.changes.length,1);assert.deepEqual(h.changes[0],{field:'供用開始日',before:'2025/04/01',after:'2025/03/01',key:'service_on'});assert.equal(h.summary,'供用開始日：2025/04/01 → 2025/03/01');
});
test('仕訳の状態・金額・科目の変更を説明し、保存順序や行IDを差分に含めない',()=>{
 const line={id:1,account_id:1,debit_yen:1000,credit_yen:0,tax_code:'OUT_OF_SCOPE',memo:'旧'},before={status:'draft',description:'同じ摘要',lines:[line]},after={lines:[{...line,id:99,account_id:2,debit_yen:1200,memo:'新'}],description:'同じ摘要',status:'posted'};
 const h=presentHistory({entity_type:'journal_entry',action:'update',entity_id:5,before_json:JSON.stringify(before),after_json:JSON.stringify(after)},{accounts:new Map([[1,'通信費'],[2,'消耗品費']])});
 assert.ok(h.changes.some(c=>c.field==='状態'&&c.before==='下書き'&&c.after==='確定'));assert.ok(h.changes.some(c=>c.field==='1行目・勘定科目'&&c.before==='通信費'&&c.after==='消耗品費'));assert.ok(h.changes.some(c=>c.field==='1行目・借方'&&c.after.includes('1,200')));assert.ok(!h.changes.some(c=>/ID|保存項目/.test(c.field)));
});
test('補助科目の分割は配分行の前後と理由で表示し、JSONの配列添字を項目名にしない',()=>{
 const h=presentHistory({entity_type:'journal_line_revision',action:'reclassify',entity_id:1,before_json:JSON.stringify([{sub_account_name:'補助なし',debit_yen:1000,credit_yen:0}]),after_json:JSON.stringify({allocations:[{sub_account_name:'カードA',debit_yen:400,credit_yen:0},{sub_account_name:'カードB',debit_yen:600,credit_yen:0}],reason:'銀行の支払元と照合'})});
 assert.equal(h.reason,'銀行の支払元と照合');assert.ok(h.changes.some(c=>c.field==='1行目・補助科目'&&c.after==='カードA'));assert.ok(h.changes.some(c=>c.field==='2行目・補助科目'&&c.after==='カードB'));assert.ok(!h.changes.some(c=>c.field==='その他の保存項目'));
});
test('同時刻の大量取込だけをまとめ、個別の編集や別日時の記録を混ぜず全件を保持する',()=>{
 const make=(id,action,changed_at='2026-11-26 01:51:19')=>({id,entity_type:'journal_entry',action,changed_at});
 const rows=[make(5,'update'),make(4,'import_moneyforward'),make(3,'import_moneyforward'),make(2,'update'),make(1,'import_moneyforward','2026-11-25 01:51:19')],groups=groupHistory(rows);
 assert.equal(groups.length,4);assert.deepEqual(groups[1].members.map(m=>m.id),[4,3]);assert.equal(groups[0].kind,'record');assert.equal(groups[2].kind,'record');assert.equal(groups.reduce((n,g)=>n+(g.members?.length||1),0),rows.length);
});
test('履歴の記録日を日本時間で検索し、取引年度と区別。CSVは日本語要約とUTC原記録を同時に保持する',t=>{
 const db=openLedger(':memory:');t.after(()=>db.close());const accounts=db.prepare('SELECT * FROM accounts').all(),expense=accounts.find(a=>a.name==='通信費').id,bank=accounts.find(a=>a.name==='普通預金').id;
 const posted=postEntry(db,{occurred_on:'2026-01-03',description:'年境界テスト',lines:[{account_id:expense,debit_yen:650},{account_id:bank,credit_yen:650}]});db.prepare("UPDATE audit_log SET changed_at='2026-12-31 15:30:00' WHERE entity_id=?").run(posted.id);
 const before=db.prepare('SELECT * FROM audit_log').all(),raw=before[0].after_json;
 const selected=booksState(db,{year:2026,history_from:'2027-01-01',history_to:'2027-01-01'});assert.equal(selected.history.length,1);assert.equal(selected.history[0].recorded_jst,'2027/01/01 00:30:00');assert.equal(booksState(db,{year:2026,history_to:'2026-12-31'}).history.length,0);
 assert.equal(booksState(db,{year:2026,history_q:'通信費'}).history.length,1);assert.equal(booksState(db,{year:2026,history_action:'update'}).history.length,0);
 const csv=parseCsv(decodeCsv(Buffer.from(booksCsv(db,{year:2026,history_from:'2027-01-01'},'history'))));assert.equal(csv.rows.length,1);assert.equal(csv.rows[0]['記録日時(日本時間)'],'2027/01/01 00:30:00');assert.equal(csv.rows[0]['記録日時(UTC)'],'2026-12-31 15:30:00');assert.equal(csv.rows[0]['操作'],'登録');assert.equal(csv.rows[0]['変更後JSON'],raw);assert.deepEqual(db.prepare('SELECT * FROM audit_log').all(),before);
 assert.throws(()=>historyFilters({history_from:'2026-02-30'}),/記録日/);assert.throws(()=>historyFilters({history_from:'2027-01-01',history_to:'2026-12-31'}),/記録日/);
});
test('年度共通の設定は選択した場合のみ含め、取引日の移動は変更前の年度でも追跡できる',t=>{
 const db=openLedger(':memory:');t.after(()=>db.close());const accounts=db.prepare('SELECT * FROM accounts').all(),expense=accounts.find(a=>a.name==='通信費').id,bank=accounts.find(a=>a.name==='普通預金').id;
 const posted=postEntry(db,{occurred_on:'2027-01-03',description:'移動',lines:[{account_id:expense,debit_yen:650},{account_id:bank,credit_yen:650}]});db.prepare("UPDATE journal_entries SET occurred_on='2028-01-03' WHERE id=?").run(posted.id);
 db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,after_json) VALUES('account_binding',0,'save',?)").run(JSON.stringify({source_key:'["moneytree","a","銀行A"]',account_id:bank}));
 const a=booksState(db,{year:2027}),b=booksState(db,{year:2027,history_common:'1'});assert.equal(a.history.length,1);assert.equal(a.history[0].entry_date,'2027-01-03');assert.equal(b.history.length,2);assert.equal(b.history.find(h=>h.entity_type==='account_binding').target_label,'銀行A');assert.equal(b.history.find(h=>h.entity_type==='account_binding').common_setting,1);
});
