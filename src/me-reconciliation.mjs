import {hasRemoteProjection,syncRemoteProjection} from './remote-projection.mjs';
import {annotateFeedAccounts,feedAccounts,bankDescription,compatibleBankDescription} from './feed-accounts.mjs';
import {projectMoneytreeDescriptions} from './moneytree-descriptions.mjs';
import {projectPurchaseBatches} from './purchase-batches.mjs';
import {projectInvestmentPurposes} from './investments.mjs';
import {allPurchases,purchaseLink,purchaseHash,purchaseToken,projectPurchases} from './me-purchases.mjs';
const identity = text => String(text ?? '').normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, '');
const generic = new Set(['', '手入力', '現金', '財布', '摘要なし', '不明', 'その他']);
const bucket = (date, amount) => `${date}/${amount}`;
const dateAt = (date, offset) => new Date(Date.parse(date + 'T00:00:00Z') + offset * 86_400_000).toISOString().slice(0, 10);

function sameAccountLabel(a, b) {
  if (a === b) return true;
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  // Providers may append the account type or a masked suffix in parentheses.
  return shorter.length >= 5 && longer.startsWith(shorter) && /^[([【・:\-]/u.test(longer.slice(shorter.length));
}

function reconciliationContext(db) {
  const feed=feedAccounts(db);
  const moneytree = db.prepare(`
    SELECT id,source,source_account,source_account_label,occurred_on,description,amount_yen,status,payload_json
    FROM source_transactions WHERE source='moneytree-mcp'`).all();
  const byAmountAndDate = new Map();
  const aliases = new Map();
  for (const row of moneytree) {
    const raw = JSON.parse(row.payload_json).raw;
    row.labels = new Set([row.source_account_label, raw?.account_name, raw?.institution_name].map(identity).filter(label => !generic.has(label)));
    row.key = bankDescription(row.description);
    const key = bucket(row.occurred_on, row.amount_yen);
    if (!byAmountAndDate.has(key)) byAmountAndDate.set(key, []);
    byAmountAndDate.get(key).push(row);
    for (const label of row.labels) {
      if (!aliases.has(label)) aliases.set(label, new Set());
      aliases.get(label).add(row.source_account);
    }
  }
  const accountIdentities = new Map();
  function equivalentAccounts(name) {
    if (!accountIdentities.has(name)) {
      const ids = new Set();
      for (const [label, accounts] of aliases) {
        if (!generic.has(name) && sameAccountLabel(name, label)) for (const id of accounts) ids.add(id);
      }
      accountIdentities.set(name, ids);
    }
    return accountIdentities.get(name);
  }
  function candidates(me) {
    const name = identity(me.source_account_label);
    const description = bankDescription(me.description);
    const exactDescription = row => (row.key === description||compatibleBankDescription(row.description,me.description)) && !generic.has(description);
    const accountMatches = equivalentAccounts(name);
    const sameAccount = row => accountMatches.has(row.source_account)||feed.same({...me,source:'moneyforward-me'},row);
    const found = [];
    for (const offset of [0, -1, 1, -2, 2, -3, 3]) {
      for (const row of byAmountAndDate.get(bucket(dateAt(me.occurred_on, offset), me.amount_yen)) ?? []) {
        if(feed.different({...me,source:'moneyforward-me'},row))continue;
        if (offset !== 0 && !(exactDescription(row) || sameAccount(row))) continue;
        found.push({
          row,
          strong: offset === 0 && me.amount_yen !== 0 && exactDescription(row) && sameAccount(row) &&
            (accountMatches.size === 1||feed.same({...me,source:'moneyforward-me'},row)) && !(me.status === 'posted' && row.status === 'posted')
        });
      }
    }
    return found;
  }
  return { candidates };
}

const meRowsSql = `SELECT m.*, t.occurred_on,t.description,t.amount_yen,t.source_account_label,t.status
  FROM moneyforward_me_matches m JOIN source_transactions t ON t.id=m.me_id`;
export const AUTO_PURCHASE_VERSION='me-purchase-auto-v2-commerce-account';

// Runs within the import or decision transaction. Manual confirmations are never reassigned.
export function reconcileMoneyForwardMe(db) {
  const { candidates } = reconciliationContext(db);
  const rows = db.prepare(meRowsSql + ' ORDER BY t.id').all();
  const manuallyLinked = new Set(rows.filter(row => row.state === 'matched').map(row => row.moneytree_id));
  const purchases=new Set(allPurchases(db).map(l=>l.me_id));
  const unresolved = rows.filter(row => !purchases.has(row.me_id)&&!['matched', 'distinct'].includes(row.state));
  const suggestions = new Map(unresolved.map(row => [row.me_id, candidates(row)]));
  const claims = new Map();
  for (const list of suggestions.values()) {
    for (const { row, strong } of list) {
      if (strong) claims.set(row.id, (claims.get(row.id) ?? 0) + 1);
    }
  }
  // Clear automatic links before reassigning to maintain the one-to-one constraint.
  db.exec("UPDATE moneyforward_me_matches SET state='visible', moneytree_id=NULL WHERE state='auto'");
  const update = db.prepare('UPDATE moneyforward_me_matches SET state=?, moneytree_id=? WHERE me_id=?');
  for (const row of unresolved) {
    const list = suggestions.get(row.me_id);
    const strong = list.filter(candidate => candidate.strong);
    const target = strong.length === 1 ? strong[0].row.id : null;
    if (target && claims.get(target) === 1 && !manuallyLinked.has(target)) {
      update.run('auto', target, row.me_id);
    } else {
      update.run(list.length ? 'pending' : 'visible', null, row.me_id);
    }
  }
}

function candidateAction(db,me,row){
  const existing=db.prepare(meRowsSql+' WHERE m.moneytree_id=?').get(row.id),attached=purchaseLink(db,row.id),own=purchaseLink(db,me.me_id);
  const ids=new Set([me.me_id,row.id,existing?.me_id,...(attached?.ids||[])].filter(Boolean));
  if(hasRemoteProjection(db))for(const id of ids)for(const r of db.prepare('SELECT source_id,canonical_source_id FROM remote_projection_links WHERE source_id=? OR canonical_source_id=?').all(id,id))for(const n of [r.source_id,r.canonical_source_id])if(n)ids.add(n);
  const journals=db.prepare(`SELECT id,status,source_transaction_id FROM journal_entries WHERE source_transaction_id IN (${[...ids].map(()=>'?')})`).all(...ids);
  const conflict=journals.length>1||(me.status==='posted'&&row.status==='posted');
  const linked=existing?{id:existing.me_id,description:existing.description,occurred_on:existing.occurred_on,amount_yen:existing.amount_yen,source_account_label:existing.source_account_label,state:existing.state,included:existing.included,transfer:existing.transfer}:null;
  const result=(mode,reason,extra={})=>({available:!!mode,mode,reason,linked,...extra});
  if(own)return result(null,own.valid?'すでに購入内容を関連付けています。':'関連付け後に原明細が変わっています。関連付けを解除して見直してください。');
  if(conflict)return result(null,'双方に仕訳があるため、仕訳の二重計上を先に照合してください。');
  if(!existing)return result('same','同日・同額などの候補です。同じ取引かを判断してください。');
  if(attached)return result(null,'この支払には、すでに別の購入内容が関連付いています。',{purchase:{id:attached.me_id,description:attached.me.description}});
  if(existing.included!==0||existing.transfer!==1||me.included!==1||me.transfer!==0)
    return result(null,'このMoneytree明細は別のME明細と照合済みです。二重の関連付けはできません。');
  if(me.occurred_on!==row.occurred_on||me.amount_yen!==row.amount_yen||me.amount_yen>=0||existing.occurred_on!==row.occurred_on||existing.amount_yen!==row.amount_yen)
    return result(null,'購入内容の関連付けは、銀行明細と同日・同額の出金1件に限ります。合算・分割払いは別途照合が必要です。');
  if(journals.some(e=>e.source_transaction_id===me.me_id))return result(null,'購入明細側に仕訳があります。既存仕訳を先に照合してください。');
  const get=id=>db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id),purchase=get(me.me_id),bank=get(existing.me_id);
  const token=purchaseToken({me:purchaseHash(purchase),moneytree:purchaseHash(row),bank:purchaseHash(bank),me_meta:me,bank_meta:existing,journals});
  return result('purchase','銀行側の照合を残し、この商品・サービスを同じ支払の購入内容として関連付けられます。',{
    token,total_before_yen:0,total_after_yen:me.amount_yen,total_delta_yen:me.amount_yen,
    impact:'銀行側はMEで振替・集計対象外です。関連付け後は購入側の集計設定で、支払額を1回だけ集計します。'});
}

function storePurchase(db,me,candidate,action,{origin='manual',evidence={}}={}){
  const get=id=>db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id);
  db.prepare('INSERT INTO me_purchase_links(me_id,moneytree_id,bank_me_id,me_sha256,moneytree_sha256,bank_sha256,request_token,origin,evidence_json) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(me.me_id,candidate.id,action.linked.id,purchaseHash(get(me.me_id)),purchaseHash(candidate),purchaseHash(get(action.linked.id)),action.token,origin,JSON.stringify(evidence));
  const stored=purchaseLink(db,me.me_id),after={origin,evidence,link:stored,total_before_yen:action.total_before_yen,total_after_yen:action.total_after_yen};
  db.prepare("INSERT INTO me_purchase_history(me_id,action,after_json) VALUES(?,'link',?)").run(me.me_id,JSON.stringify(after));
  db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,after_json) VALUES('me_purchase',?,?,?)").run(me.me_id,origin==='auto'?'auto_link':'link',JSON.stringify(after));
  return {me_id:me.me_id,moneytree_id:candidate.id,bank_me_id:action.linked.id,origin,evidence,total_delta_yen:action.total_delta_yen};
}

export function planAutomaticPurchases(db,{from='0000-01-01',to='9999-12-31'}={}){
  const rows=db.prepare(meRowsSql+" WHERE m.state='pending' AND m.included=1 AND m.transfer=0 ORDER BY t.occurred_on,t.id").all();
  const ctx=reconciliationContext(db),lists=new Map(rows.map(me=>[me.me_id,ctx.candidates(me)])),claims=new Map();
  for(const me of rows){if(purchaseLink(db,me.me_id))continue;for(const {row} of lists.get(me.me_id))if(row.occurred_on===me.occurred_on)claims.set(row.id,(claims.get(row.id)||0)+1);}
  const proposals=[],held=[];
  for(const me of rows){
    if(me.occurred_on<from||me.occurred_on>to)continue;
    const link=purchaseLink(db,me.me_id);if(link?.valid)continue;
    const list=lists.get(me.me_id),hold=reason=>held.push({me_id:me.me_id,occurred_on:me.occurred_on,reason});
    if(link){hold(link.review_reason||'既存の関連付けを見直してください。');continue;}
    const last=db.prepare('SELECT action FROM me_purchase_history WHERE me_id=? ORDER BY id DESC LIMIT 1').get(me.me_id);
    if(last?.action==='unlink'){hold('手動で解除したため、自動では再関連付けしません。');continue;}
    if(list.length!==1){hold(`銀行明細の候補が${list.length}件のため、自動では特定できません。`);continue;}
    if(!/Amazon\.co\.jp|楽天市場|Yahoo!ショッピング|ASKUL/i.test(me.source_account_label||'')){hold('通販の購入口座ではありません。同額の別口座支払を購入内容へ関連付けません。');continue;}
    const candidate=list[0].row,action=candidateAction(db,me,candidate);
    if(!action.available||action.mode!=='purchase'){hold(action.mode==='same'?'銀行側のME明細との照合が未成立です。同日・同額だけでは購入内容を自動で特定できません。':action.reason);continue;}
    if(claims.get(candidate.id)!==1){hold(`同じ支払に購入内容の候補が${claims.get(candidate.id)}件あるため、判断が必要です。`);continue;}
    const sourceReview=db.prepare('SELECT reason FROM source_account_reviews WHERE source_key=? AND block_auto=1').get(JSON.stringify([candidate.source,candidate.source_account,candidate.source_account_label||candidate.source_account]));
    if(sourceReview){hold(sourceReview.reason);continue;}
    const payments=db.prepare("SELECT COUNT(*) n FROM source_transactions WHERE source='moneytree-mcp' AND occurred_on=? AND amount_yen=?").get(me.occurred_on,me.amount_yen).n;
    if(payments!==1){hold(`同日・同額の銀行明細が${payments}件あるため、判断が必要です。`);continue;}
    const reason='銀行側は照合済み・振替対象。購入側は集計対象。同日・同額で、銀行明細と購入内容の候補が各1件です。';
    const evidence={version:AUTO_PURCHASE_VERSION,reason,date:me.occurred_on,amount_yen:me.amount_yen,bank_pair_state:action.linked.state,
      bank_included:action.linked.included,bank_transfer:action.linked.transfer,purchase_included:me.included,purchase_transfer:me.transfer,payment_candidates:payments,purchase_candidates:claims.get(candidate.id)};
    proposals.push({me_id:me.me_id,moneytree_id:candidate.id,token:action.token,occurred_on:me.occurred_on,total_delta_yen:action.total_delta_yen,evidence});
  }
  return {version:AUTO_PURCHASE_VERSION,proposals,held};
}

export function applyAutomaticPurchases(db,{trigger='import',sync=true,from,to}={}){
  db.exec('SAVEPOINT auto_purchases');
  try{
    const retired=[];for(const link of allPurchases(db)){if(link.origin!=='auto'||/Amazon\.co\.jp|楽天市場|Yahoo!ショッピング|ASKUL/i.test(link.me?.source_account_label||''))continue;db.prepare('DELETE FROM me_purchase_links WHERE me_id=?').run(link.me_id);const before=JSON.stringify(link),after=JSON.stringify({reason:'通販口座ではない明細を同日・同額だけで関連付けた旧処理を取り消し',version:AUTO_PURCHASE_VERSION});db.prepare("INSERT INTO me_purchase_history(me_id,action,before_json,after_json) VALUES(?,'unlink',?,?)").run(link.me_id,before,after);db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('me_purchase',?,'auto_unlink',?,?)").run(link.me_id,before,after);retired.push(link.me_id);}if(retired.length)reconcileMoneyForwardMe(db);
    const plan=planAutomaticPurchases(db,{from,to}),ctx=reconciliationContext(db),created=[];
    for(const proposal of plan.proposals){
      const me=db.prepare(meRowsSql+" WHERE m.me_id=? AND m.state='pending'").get(proposal.me_id),candidate=ctx.candidates(me).find(c=>c.row.id===proposal.moneytree_id)?.row;
      const action=candidate&&candidateAction(db,me,candidate);
      if(!action?.available||action.mode!=='purchase'||action.token!==proposal.token)throw Error('自動関連付けの候補が更新されています。取込を再実行してください');
      created.push(storePurchase(db,me,candidate,action,{origin:'auto',evidence:{...proposal.evidence,trigger}}));
    }
    if(sync&&(created.length||retired.length))syncRemoteProjection(db);
    db.exec('RELEASE auto_purchases');return {version:AUTO_PURCHASE_VERSION,created:created.length,retired:retired.length,links:created,held:plan.held};
  }catch(error){db.exec('ROLLBACK TO auto_purchases; RELEASE auto_purchases');throw error;}
}

export function pendingMeMatches(db, from, to) {
  const rows = db.prepare(meRowsSql + " WHERE m.state='pending' AND t.occurred_on BETWEEN ? AND ? ORDER BY t.occurred_on,t.id").all(from, to);
  if (!rows.length) return [];
  const { candidates } = reconciliationContext(db);
  const held=new Map(planAutomaticPurchases(db).held.map(r=>[r.me_id,r.reason]));
  return rows.filter(r=>!purchaseLink(db,r.me_id)?.valid).map(me => ({
    id: me.me_id, occurred_on:me.occurred_on, description:me.description, amount_yen:me.amount_yen, source_account_label:me.source_account_label,
    automatic_reason:held.get(me.me_id)||null,
    purchase_link:purchaseLink(db,me.me_id)?{me_id:me.me_id,token:purchaseLink(db,me.me_id).request_token,valid:false,reason:purchaseLink(db,me.me_id).review_reason||'関連付けを見直してください。'}:null,
    candidates: candidates(me)
      .map(({row}) => ({
        id: row.id, occurred_on: row.occurred_on, description: row.description, amount_yen: row.amount_yen,
        source_account_label: row.source_account_label,
        ...candidateAction(db,me,row)
      }))
  }));
}

export function decideMeMatch(db, meId, decision) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior=purchaseLink(db,meId);
    if(decision.kind==='purchase'&&prior?.me_id===meId&&prior.moneytree_id===decision.moneytree_id&&prior.request_token===decision.expected_token&&prior.valid){db.exec('COMMIT');return {saved:true,duplicate:true};}
    if(decision.kind==='unlink_purchase'){
      if(prior?.me_id!==meId)throw Error('関連付けが見つかりません。画面を更新してください');
      if(decision.expected_token!==prior.request_token)throw Error('関連付けが変わりました。画面を更新してください');
      db.prepare('DELETE FROM me_purchase_links WHERE me_id=?').run(meId);
      db.prepare("INSERT INTO me_purchase_history(me_id,action,before_json) VALUES(?,'unlink',?)").run(meId,JSON.stringify(prior));
      db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json) VALUES('me_purchase',?,'unlink',?)").run(meId,JSON.stringify(prior));
      reconcileMoneyForwardMe(db);applyAutomaticPurchases(db,{trigger:'manual_decision',sync:false});syncRemoteProjection(db);db.exec('COMMIT');return {saved:true,unlinked:true};
    }
    if(prior?.me_id===meId)throw Error('関連付けを解除してから照合し直してください');
    const me = db.prepare(meRowsSql + " WHERE m.me_id=? AND m.state='pending'").get(meId);
    if (!me) throw new Error('照合待ち明細が見つかりません。画面を更新してください');
    let moneytreeId = null;
    if (decision.kind === 'same'||decision.kind==='purchase') {
      moneytreeId = decision.moneytree_id;
      const { candidates } = reconciliationContext(db);
      const candidate = candidates(me).find(({row}) => row.id === moneytreeId)?.row;
      if(!candidate)throw Error('このMoneytree明細は紐付けできません。候補を選び直してください');
      const action=candidateAction(db,me,candidate);
      if(!action.available||action.mode!==decision.kind)throw Error('紐付けできません。'+action.reason);
      if(decision.kind==='purchase'){
        if(action.token!==decision.expected_token)throw Error('明細または照合関係が変わりました。画面を更新して選び直してください');
        storePurchase(db,me,candidate,action);
        syncRemoteProjection(db);db.exec('COMMIT');return {saved:true,purchase_linked:true,total_delta_yen:action.total_delta_yen};
      }
    } else if (decision.kind !== 'distinct') {
      throw new Error('照合結果を選択してください');
    }
    db.prepare('UPDATE moneyforward_me_matches SET state=?, moneytree_id=? WHERE me_id=?')
      .run(moneytreeId ? 'matched' : 'distinct', moneytreeId, meId);
    db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,after_json) VALUES('me_reconciliation',?,?,?)")
      .run(meId, decision.kind, JSON.stringify({ moneytree_id: moneytreeId }));
    reconcileMoneyForwardMe(db);
    applyAutomaticPurchases(db,{trigger:'manual_decision',sync:false});
    syncRemoteProjection(db);
    db.exec('COMMIT');
    return { saved: true };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function visibleTransactions(db, from, to) {
  const remote=hasRemoteProjection(db);
  const margin=(date,n)=>/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date+'T00:00:00Z'))?dateAt(date,n):date;
  const rows=db.prepare(`
    SELECT t.id,t.source,COALESCE(t.source_account_label,t.source_account) source_account,
      t.occurred_on,t.description,t.amount_yen,t.category,t.status,
      CASE WHEN m.state='pending' THEN 0 ELSE COALESCE(m.included,rev.included,1) * (1-COALESCE(m.transfer,rev.transfer,0)) END ${remote?"* CASE WHEN rp.state IN ('pending','changed') THEN 0 ELSE 1 END":''} AS included_in_total,
      CASE WHEN m.moneytree_id IS NOT NULL OR rev.me_id IS NOT NULL THEN 1 ELSE 0 END AS reconciled
      ${remote?`,rp.state remote_state,rp.record_id remote_record_id,
        CASE WHEN EXISTS(SELECT 1 FROM remote_projection_links alias WHERE alias.canonical_source_id=t.id AND alias.state IN ('auto','matched')) THEN 1 ELSE 0 END remote_reconciled`:''}
    FROM source_transactions t
    LEFT JOIN moneyforward_me_matches m ON m.me_id=t.id
    LEFT JOIN source_transactions mt ON mt.id=m.moneytree_id
    LEFT JOIN moneyforward_me_matches rev ON rev.moneytree_id=t.id
    LEFT JOIN source_transactions me ON me.id=rev.me_id
    ${remote?'LEFT JOIN remote_projection_links rp ON rp.source_id=t.id':''}
    WHERE t.occurred_on BETWEEN ? AND ?
      AND (COALESCE(m.state,'visible') <> 'pending' OR t.source='moneyforward-me' AND (t.source_account_label LIKE '%Amazon.co.jp%' OR t.source_account_label LIKE '%楽天市場%' OR t.source_account_label LIKE '%Yahoo!ショッピング%' OR t.source_account_label LIKE '%ASKUL%'))
      AND (m.moneytree_id IS NULL OR (t.status='posted' AND mt.status<>'posted'))
      AND (rev.me_id IS NULL OR me.status<>'posted' OR t.status='posted')
      ${remote?"AND (rp.state IS NULL OR rp.state NOT IN ('auto','matched'))":''}
    ORDER BY t.occurred_on,t.id
  `).all(margin(from,-3),margin(to,3));
  const purchased=projectPurchases(db,annotateFeedAccounts(db,rows)),annotated=projectMoneytreeDescriptions(db,purchased),reconciled=projectPurchaseBatches(db,annotated);
  return projectInvestmentPurposes(db,reconciled).filter(r=>r.occurred_on>=from&&r.occurred_on<=to);
}
