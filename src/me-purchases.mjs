import {createHash} from 'node:crypto';

export const hasMePurchases=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='me_purchase_links'").get();
export const purchaseHash=row=>createHash('sha256').update(JSON.stringify([row.id,row.source,row.source_account,row.source_account_label,row.occurred_on,row.description,row.amount_yen,row.payload_json])).digest('hex');
export const purchaseToken=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function ensureMePurchases(db){
  db.exec(`CREATE TABLE IF NOT EXISTS me_purchase_links(
    me_id INTEGER PRIMARY KEY REFERENCES source_transactions(id),moneytree_id INTEGER NOT NULL UNIQUE REFERENCES source_transactions(id),
    bank_me_id INTEGER NOT NULL REFERENCES source_transactions(id),me_sha256 TEXT NOT NULL,moneytree_sha256 TEXT NOT NULL,bank_sha256 TEXT NOT NULL,
    request_token TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS me_purchase_history(id INTEGER PRIMARY KEY,me_id INTEGER NOT NULL REFERENCES source_transactions(id),
    action TEXT NOT NULL CHECK(action IN ('link','unlink')),before_json TEXT,after_json TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER IF NOT EXISTS me_purchase_history_no_update BEFORE UPDATE ON me_purchase_history BEGIN SELECT RAISE(ABORT,'購入関連付けの履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS me_purchase_history_no_delete BEFORE DELETE ON me_purchase_history BEGIN SELECT RAISE(ABORT,'購入関連付けの履歴は削除できません'); END;`);
  const columns=db.prepare('PRAGMA table_info(me_purchase_links)').all().map(c=>c.name);
  if(!columns.includes('origin'))db.exec("ALTER TABLE me_purchase_links ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('manual','auto'))");
  if(!columns.includes('evidence_json'))db.exec("ALTER TABLE me_purchase_links ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json))");
}
export function purchaseLink(db,id){
  if(!hasMePurchases(db))return null;
  const link=db.prepare('SELECT * FROM me_purchase_links WHERE me_id=? OR moneytree_id=? OR bank_me_id=?').get(id,id,id);
  return link?inspectPurchase(db,link):null;
}
export function inspectPurchase(db,link){
  const get=id=>db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id),me=get(link.me_id),moneytree=get(link.moneytree_id),bank=get(link.bank_me_id);
  const meta=db.prepare('SELECT * FROM moneyforward_me_matches WHERE me_id=?').get(link.me_id),pair=db.prepare('SELECT * FROM moneyforward_me_matches WHERE me_id=?').get(link.bank_me_id);
  const originalsValid=!!me&&!!moneytree&&!!bank&&purchaseHash(me)===link.me_sha256&&purchaseHash(moneytree)===link.moneytree_sha256&&purchaseHash(bank)===link.bank_sha256&&
    meta?.included===1&&meta.transfer===0&&pair?.moneytree_id===link.moneytree_id&&pair.included===0&&pair.transfer===1;
  let review_reason=originalsValid?'':'関連付け後に原明細または銀行の照合関係が変わっています。';
  if(originalsValid&&link.origin==='auto'){
    const competing=db.prepare(`SELECT COUNT(*) n FROM moneyforward_me_matches m JOIN source_transactions t ON t.id=m.me_id
      WHERE m.included=1 AND m.transfer=0 AND m.state NOT IN ('distinct','matched') AND t.occurred_on=? AND t.amount_yen=? AND m.me_id<>?
      AND NOT EXISTS(SELECT 1 FROM me_purchase_links p WHERE p.me_id=m.me_id)`).get(me.occurred_on,me.amount_yen,me.id).n;
    const payments=db.prepare("SELECT COUNT(*) n FROM source_transactions WHERE source='moneytree-mcp' AND occurred_on=? AND amount_yen=?").get(me.occurred_on,me.amount_yen).n;
    if(competing||payments!==1)review_reason='自動紐付け後に同日・同額の購入候補または銀行明細が増えたため、再照合が必要です。';
  }
  return {...link,origin:link.origin||'manual',evidence:JSON.parse(link.evidence_json||'{}'),valid:originalsValid&&!review_reason,review_reason,ids:[link.me_id,link.moneytree_id,link.bank_me_id],me,moneytree,bank,meta};
}
export function allPurchases(db){return hasMePurchases(db)?db.prepare('SELECT * FROM me_purchase_links').all().map(l=>inspectPurchase(db,l)):[];}
// Only verified full-amount purchase relations affect current projections.
// Never rewrite the original amount, category or the bank-side transfer flag.
export function projectPurchases(db,rows){
  const links=allPurchases(db),byId=new Map(links.flatMap(l=>l.ids.map(id=>[id,l])));
  return rows.filter(r=>byId.get(r.id)?.me_id!==r.id).map(row=>{
    const link=byId.get(row.id);if(!link)return row;
    const held=['pending','changed'].includes(row.remote_state)||!link.valid;
    return {...row,included_in_total:held?0:link.meta.included*(1-link.meta.transfer),purchase_source_id:link.me_id,purchase_valid:link.valid,
      purchase_description:link.me.description,purchase_category:link.me.category,purchase_transfer:link.meta.transfer};
  });
}
