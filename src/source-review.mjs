import {canBookDate} from './application-settings.mjs';
import {sourceGroup,sourceHash} from './bookkeeping.mjs';
import {hasMePurchases} from './me-purchases.mjs';
import {projectMoneytreeDescriptions} from './moneytree-descriptions.mjs';
import {visibleTransactions} from './me-reconciliation.mjs';

const tableExists=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const providerNames={'moneytree-mcp':'Moneytree','moneyforward-me':'MF ME','moneyforward-direct':'MF会計'};
export function ensureSourceReviews(db){
  db.exec(`CREATE TABLE IF NOT EXISTS source_reviews(source_id INTEGER PRIMARY KEY REFERENCES source_transactions(id),
    source_sha256 TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('checked','unchecked')),updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS source_review_history(id INTEGER PRIMARY KEY,source_id INTEGER NOT NULL REFERENCES source_transactions(id),
    action TEXT NOT NULL,source_sha256 TEXT NOT NULL,before_json TEXT,after_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER IF NOT EXISTS source_review_history_no_update BEFORE UPDATE ON source_review_history BEGIN SELECT RAISE(ABORT,'内容確認の履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS source_review_history_no_delete BEFORE DELETE ON source_review_history BEGIN SELECT RAISE(ABORT,'内容確認の履歴は削除できません'); END;`);
}
function original(row){try{return JSON.parse(row.payload_json);}catch{return {};}}
function sourceInfo(row){
  const payload=original(row),raw=payload.raw||payload,memo=raw['メモ']||raw.memo||payload.memo||'';
  const institution=raw.institution_name||'',label=row.source_account_label||row.source_account,number=String(raw.account_number||''),suffix=number.replace(/[^\d]/g,'').slice(-4);
  const account=institution&&!label.includes(institution)?institution+' '+label:label;
  return {id:row.id,source:row.source,provider:providerNames[row.source]||row.source,source_account:row.source_account,account_display:account+(suffix?'（'+suffix+'）':''),
    occurred_on:row.occurred_on,description:row.description,amount_yen:row.amount_yen,category:row.category,memo:String(memo),original:payload};
}
function reviewInfo(db,group,states){
  const hash=sourceHash(group.row),pending=group.match?.state==='pending'||group.remote?.pending||false;
  const current=states.get(group.row.id),checked=group.ids.map(id=>({state:states.get(id),row:id===group.row.id?group.row:db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id)}))
    .find(({state,row})=>state?.state==='checked'&&row&&state.source_sha256===sourceHash(row));
  const posted=group.entries.find(e=>e.status==='posted'),confirmed=!pending&&(!!checked||!!posted),changed=current?.state==='checked'&&current.source_sha256!==hash;
  return {state:pending?'pending':confirmed?'checked':'unchecked',confirmed,can_check:!pending,source_sha256:hash,
    label:pending?'重複・変更の照合':confirmed?'内容確認済み':changed?'内容が更新されました':'内容未確認',
    reason:pending?'同じ取引かを先に照合してください':confirmed?'内容を確認済みです。仕訳の状態は別に表示します':changed?'前回の確認後に元明細が変わっています。内容を確認し直してください':'日付・摘要・金額を見て、問題がなければ確認済みにしてください',
    confirmed_at:checked?.state.updated_at||null,derived_from:posted?'posted_journal':checked?'user':null};
}
function statesFor(db){return tableExists(db,'source_reviews')?new Map(db.prepare('SELECT * FROM source_reviews').all().map(r=>[r.source_id,r])):new Map();}
export function decorateSourceReviews(db,transactions){
  const states=statesFor(db);
  return transactions.map(row=>{const group=sourceGroup(db,row.id),info=sourceInfo(group.row),related=group.ids.filter(id=>id!==row.id).map(id=>sourceInfo(db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id)));
    const memos=[...new Set([info.memo,...related.map(r=>r.memo),...(group.purchase?.valid?[group.purchase.me.description]:[])].filter(m=>m&&!info.description.normalize('NFKC').includes(m.normalize('NFKC'))))];
    return {...row,account_display:info.account_display,display_memo:memos.join(' / '),provider:info.provider,purchase_origin:group.purchase?.origin||null,review:reviewInfo(db,group,states)};
  });
}
export function sourceReviewDetail(db,id){
  if(!Number.isSafeInteger(id)||id<=0)throw Error('明細を選び直してください');
  const group=sourceGroup(db,id),projected=projectMoneytreeDescriptions(db,[group.row])[0],info=sourceInfo(projected),states=statesFor(db),rawRelated=group.ids.map(sourceId=>db.prepare('SELECT * FROM source_transactions WHERE id=?').get(sourceId)),related=rawRelated.map(sourceInfo),observations=projectMoneytreeDescriptions(db,rawRelated).filter(r=>r.moneytree_description).map(r=>({...sourceInfo(r),...r.moneytree_description}));
  const date=group.row.occurred_on,offset=n=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),purchaseProjection=visibleTransactions(db,offset(-3),offset(3)).find(r=>r.purchase_projection&&(r.id===id||r.purchase_projection.bank_me_id===id||r.purchase_projection.components.some(c=>c.source_id===id)))?.purchase_projection||null;
  if(purchaseProjection)for(const c of purchaseProjection.components)if(!related.some(r=>r.id===c.source_id)){const original=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(c.source_id);if(original)related.push({...sourceInfo(original),relation:c.amount_yen<0?'自動照合した購入内容':'値引き・ポイント・ギフト券の充当'});}
  const journals=group.entries.map(e=>db.prepare('SELECT id,entry_no,occurred_on,description,status FROM journal_entries WHERE id=?').get(e.id));
  const history=tableExists(db,'source_review_history')?db.prepare(`SELECT id,source_id,action,created_at FROM source_review_history WHERE source_id IN (${group.ids.map(()=>'?')}) ORDER BY id DESC LIMIT 20`).all(...group.ids):[];
  const purchase=group.purchase,purchaseHistory=hasMePurchases(db)?db.prepare(`SELECT id,action,created_at,
    COALESCE(json_extract(after_json,'$.origin'),json_extract(before_json,'$.origin'),'manual') origin,
    COALESCE(json_extract(after_json,'$.evidence.reason'),json_extract(before_json,'$.evidence.reason')) reason
    FROM me_purchase_history WHERE me_id IN (${group.ids.map(()=>'?')}) ORDER BY id DESC`).all(...group.ids):[];
  return {...info,editable:canBookDate(db,info.occurred_on),observations,purchase_projection:purchaseProjection,review:reviewInfo(db,group,states),related,journals,history,purchase_link:purchase?{me_id:purchase.me_id,valid:purchase.valid,description:purchase.me.description,token:purchase.request_token,amount_yen:purchase.me.amount_yen,origin:purchase.origin,evidence:purchase.evidence,review_reason:purchase.review_reason}:null,purchase_history:purchaseHistory,can_create_journal:canBookDate(db,info.occurred_on)&&!group.remote?.blocked_reason&&group.match?.state!=='pending'&&!(group.match?.me_id===id&&group.match.moneytree_id)&&!group.entries.length,
    journal_note:group.entries.length?'紐付く仕訳があります':group.remote?.blocked_reason|| (!canBookDate(db,info.occurred_on)?'過年度は閲覧のみです。内容確認は保存できます。':'まだ仕訳を作成していません'),
    books_url:'/books?'+new URLSearchParams({year:info.occurred_on.slice(0,4),from:info.occurred_on,to:info.occurred_on}).toString()};
}
export function saveSourceReviews(db,{items,state}){
  if(!['checked','unchecked'].includes(state)||!Array.isArray(items)||!items.length||items.length>200)throw Error('確認する明細を1〜200件選択してください');
  if(new Set(items.map(i=>i.id)).size!==items.length)throw Error('同じ明細が複数選ばれています');
  ensureSourceReviews(db);db.exec('SAVEPOINT source_review');
  try{
    const validated=items.map(item=>{if(!Number.isSafeInteger(item.id)||item.id<=0)throw Error('明細を選び直してください');const group=sourceGroup(db,item.id);
      if(sourceHash(group.row)!==item.source_sha256)throw Error('明細が更新されています。一覧を読み直して確認してください');
      if(group.match?.state==='pending'||group.remote?.pending)throw Error('重複・変更の照合を先に完了してください');
      if(state==='unchecked'&&group.entries.some(e=>e.status==='posted'))throw Error('確定仕訳に紐付く明細は内容確認済みとして表示しています');return {group,item};});
    let changed=0;const done=new Set();
    for(const {group} of validated){for(const id of group.ids){if(done.has(id))continue;done.add(id);const row=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id),hash=sourceHash(row),before=db.prepare('SELECT * FROM source_reviews WHERE source_id=?').get(id);
      if(before?.state===state&&before.source_sha256===hash)continue;
      db.prepare('INSERT INTO source_reviews(source_id,source_sha256,state) VALUES(?,?,?) ON CONFLICT(source_id) DO UPDATE SET source_sha256=excluded.source_sha256,state=excluded.state,updated_at=CURRENT_TIMESTAMP').run(id,hash,state);
      const after=db.prepare('SELECT * FROM source_reviews WHERE source_id=?').get(id);db.prepare('INSERT INTO source_review_history(source_id,action,source_sha256,before_json,after_json) VALUES(?,?,?,?,?)').run(id,state,hash,before?JSON.stringify(before):null,JSON.stringify(after));changed++;
    }}
    db.exec('RELEASE source_review');return {saved:true,selected:items.length,changed,state};
  }catch(error){db.exec('ROLLBACK TO source_review; RELEASE source_review');throw error;}
}
