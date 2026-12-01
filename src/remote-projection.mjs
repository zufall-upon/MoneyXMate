import {balancedClaimGroups} from './remote-claim-groups.mjs';
import {createHash} from 'node:crypto';
import {importRows} from './db.mjs';
import {allPurchases} from './me-purchases.mjs';
import {feedAccounts,bankDescription,compatibleBankDescription} from './feed-accounts.mjs';

export const REMOTE_PROJECTION_VERSION='remote-calendar-v3-balanced-claims';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key=row=>JSON.stringify([row.source,row.source_account,row.source_account_label||row.source_account]);
const norm=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const description=bankDescription;
const exists=(db,table)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
export function hasRemoteProjection(db){return exists(db,'remote_projection_links');}
export function ensureRemoteProjection(db){
  db.exec(`CREATE TABLE IF NOT EXISTS remote_projection_links(
    source_id INTEGER PRIMARY KEY REFERENCES source_transactions(id),office_code TEXT NOT NULL,external_id TEXT NOT NULL,
    record_id INTEGER NOT NULL REFERENCES remote_import_transactions(id),normalized_record_id INTEGER NOT NULL REFERENCES remote_import_transactions(id),
    state TEXT NOT NULL,canonical_source_id INTEGER REFERENCES source_transactions(id),evidence_json TEXT NOT NULL,
    UNIQUE(office_code,external_id));
    CREATE INDEX IF NOT EXISTS remote_projection_canonical ON remote_projection_links(canonical_source_id);
    CREATE TABLE IF NOT EXISTS remote_projection_history(id INTEGER PRIMARY KEY,source_id INTEGER NOT NULL REFERENCES source_transactions(id),
      action TEXT NOT NULL,before_json TEXT,after_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS remote_projection_decisions(id INTEGER PRIMARY KEY,source_id INTEGER NOT NULL REFERENCES source_transactions(id),
      record_id INTEGER NOT NULL REFERENCES remote_import_transactions(id),kind TEXT NOT NULL CHECK(kind IN ('same','distinct')),
      candidate_id INTEGER REFERENCES source_transactions(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TRIGGER IF NOT EXISTS remote_projection_history_no_update BEFORE UPDATE ON remote_projection_history BEGIN SELECT RAISE(ABORT,'明細反映履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_projection_history_no_delete BEFORE DELETE ON remote_projection_history BEGIN SELECT RAISE(ABORT,'明細反映履歴は削除できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_projection_decision_no_update BEFORE UPDATE ON remote_projection_decisions BEGIN SELECT RAISE(ABORT,'照合判断履歴は変更できません'); END;
    CREATE TRIGGER IF NOT EXISTS remote_projection_decision_no_delete BEFORE DELETE ON remote_projection_decisions BEGIN SELECT RAISE(ABORT,'照合判断履歴は削除できません'); END;`);
}

function context(db){
  const rows=db.prepare("SELECT * FROM source_transactions WHERE source<>'moneyforward-direct' ORDER BY id").all(),byId=new Map(rows.map(r=>[r.id,r]));
  const parent=new Map(rows.map(r=>[r.id,r.id])),find=id=>{let p=parent.get(id);while(p!==parent.get(p))p=parent.get(p);return p;};
  for(const m of db.prepare('SELECT me_id,moneytree_id FROM moneyforward_me_matches WHERE moneytree_id IS NOT NULL').all())if(parent.has(m.me_id)&&parent.has(m.moneytree_id))parent.set(find(m.me_id),find(m.moneytree_id));
  const purchases=allPurchases(db),held=new Set(purchases.filter(l=>!l.valid).flatMap(l=>l.ids));
  for(const l of purchases)if(parent.has(l.me_id)&&parent.has(l.moneytree_id))parent.set(find(l.me_id),find(l.moneytree_id));
  const booked=new Set(db.prepare('SELECT source_transaction_id FROM journal_entries WHERE source_transaction_id IS NOT NULL').all().map(r=>r.source_transaction_id));
  const groups=new Map();for(const r of rows){const id=find(r.id);if(!groups.has(id))groups.set(id,[]);groups.get(id).push(r);}
  const canonical=new Map();for(const list of groups.values()){const chosen=list.find(r=>booked.has(r.id))||list.find(r=>r.source==='moneytree-mcp')||list[0];for(const r of list)canonical.set(r.id,chosen.id);}
  const bindings=new Map(db.prepare('SELECT * FROM transaction_account_bindings').all().map(r=>[r.source_key,r]));
  const reviews=new Map(db.prepare('SELECT source_key,block_auto FROM source_account_reviews').all().map(r=>[r.source_key,r]));
  const buckets=new Map();for(const r of rows){const k=r.occurred_on+'/'+r.amount_yen;if(!buckets.has(k))buckets.set(k,[]);buckets.get(k).push(r);}
  return {byId,canonical,booked,bindings,reviews,buckets,groups,find,held,feed:feedAccounts(db)};
}
function candidatesFor(remote,ctx){
  const raw=JSON.parse(remote.payload_json),connection=JSON.stringify([raw.connected_account_id,raw.connected_sub_account_id||null]);
  const own=ctx.bindings.get(key(remote)),found=new Map();
  for(const offset of [0,-1,1,-2,2,-3,3]){
    const day=new Date(Date.parse(remote.occurred_on+'T00:00:00Z')+offset*86400_000).toISOString().slice(0,10);
    for(const row of ctx.buckets.get(day+'/'+remote.amount_yen)||[]){
      const binding=ctx.bindings.get(key(row)),blocked=ctx.reviews.get(key(row))?.block_auto||ctx.held.has(row.id);
      const sameConnection=binding?.connection_key===connection;
      const sameLedger=!!own&&!!binding&&own.account_id===binding.account_id&&!!own.sub_account_key&&own.sub_account_key===binding.sub_account_key;
      const knownDifferent=binding?.connection_key&&binding.connection_key!==connection&&!sameLedger||ctx.feed.different(row,{...remote,source:'moneyforward-direct',source_account:JSON.stringify([remote.office_code,raw.connected_account_id,raw.connected_sub_account_id||null])});
      if(knownDifferent)continue;
      const label=norm(row.source_account_label),parent=norm(remote.account_label.split(' / ')[0]);
      const labelMatch=label.length>=3&&parent.length>=3&&(label.startsWith(parent)||parent.startsWith(label));
      const sameDescription=description(row.description)===description(remote.description)&&description(remote.description).length>1;
      const sameCombined=description(row.description)===description(remote.description+(remote.memo||''));
      const sameFeed=ctx.feed.same(row,{...remote,source:'moneyforward-direct',source_account:JSON.stringify([remote.office_code,raw.connected_account_id,raw.connected_sub_account_id||null])}),compatible=compatibleBankDescription(row.description,remote.description,remote.memo||'')||(ctx.feed.get({...remote,source:'moneyforward-direct',source_account:JSON.stringify([remote.office_code,raw.connected_account_id,raw.connected_sub_account_id||null])})?.kind==='marketplace'&&remote.description.length===100&&description(remote.description).length>=40&&description(row.description).startsWith(description(remote.description)));
      if(!(sameConnection||sameLedger||sameFeed||labelMatch||sameDescription||sameCombined))continue;
      if(offset!==0&&!(sameDescription||sameCombined))continue;
      const canonical=ctx.canonical.get(row.id),strong=offset===0&&!blocked&&(sameConnection||sameLedger||sameFeed)&&compatible&&remote.amount_yen!==0;
      const candidate=found.get(canonical)||{id:canonical,strong:false,via:[],occurred_on:ctx.byId.get(canonical).occurred_on,description:ctx.byId.get(canonical).description,source_account_label:ctx.byId.get(canonical).source_account_label,amount_yen:remote.amount_yen};
      candidate.strong ||= strong;if(sameFeed)candidate.account_basis='金融機関・口座番号またはカード名を取得原本で照合';candidate.via.push(row.id);found.set(canonical,candidate);
    }
  }
  return [...found.values()].sort((a,b)=>a.id-b.id);
}
function autoBinding(db,row,raw,ctx){
  if(ctx.bindings.has(key(row)))return;
  const connection=JSON.stringify([raw.connected_account_id,raw.connected_sub_account_id||null]);
  const matches=[...ctx.bindings.values()].filter(b=>b.connection_key===connection),unique=new Map(matches.map(b=>[JSON.stringify([b.account_id,b.sub_account_key]),b]));
  if(unique.size!==1)return;
  const b=[...unique.values()][0];db.prepare('INSERT INTO transaction_account_bindings(source_key,account_id,sub_account_key,connection_key,version) VALUES(?,?,?,?,1)').run(key(row),b.account_id,b.sub_account_key,connection);
  db.prepare("INSERT INTO remote_projection_history(source_id,action,after_json) VALUES(?,'binding',?)").run(row.id,JSON.stringify({version:REMOTE_PROJECTION_VERSION,source_key:key(row),account_id:b.account_id,sub_account_key:b.sub_account_key,connection_key:connection,reason:'既存の同一MF連携口座の対応を継承'}));
  ctx.bindings.set(key(row),{source_key:key(row),account_id:b.account_id,sub_account_key:b.sub_account_key,connection_key:connection,version:1});
}

export function syncRemoteProjection(db){
  if(!exists(db,'remote_import_heads'))return {version:REMOTE_PROJECTION_VERSION,added:0,new:0,matched:0,pending:0,changed:0,total:0};
  ensureRemoteProjection(db);db.exec('SAVEPOINT remote_projection');
  try{
    const heads=db.prepare('SELECT r.* FROM remote_import_heads h JOIN remote_import_transactions r ON r.id=h.record_id ORDER BY r.id').all();
    const prior=db.prepare('SELECT * FROM remote_projection_links WHERE office_code=? AND external_id=?'),source=db.prepare('SELECT * FROM source_transactions WHERE id=?');
    const history=db.prepare('INSERT INTO remote_projection_history(source_id,action,before_json,after_json) VALUES(?,?,?,?)');
    const ctx=context(db),work=[];let added=0;
    for(const r of heads){
      if(digest(JSON.parse(r.payload_json))!==r.sha256)throw Error('MF原明細のハッシュが一致しません');
      const raw=JSON.parse(r.payload_json),account=JSON.stringify([r.office_code,raw.connected_account_id,raw.connected_sub_account_id||null]);
      const row={source:'moneyforward-direct',source_account:account,source_account_label:r.account_label,external_id:r.external_id,occurred_on:r.occurred_on,description:r.description,amount_yen:r.amount_yen,category:null,remote_record_id:r.id,raw};
      const old=prior.get(r.office_code,r.external_id);let normalized=old?source.get(old.source_id):null,normalizedRecordId=old?.normalized_record_id||r.id,changed=false;
      if(!normalized){
        const inserted=importRows(db,[row],{withinTransaction:true});if(inserted.inserted!==1)throw Error('MF明細を共通明細へ登録できません');
        normalized=db.prepare("SELECT * FROM source_transactions WHERE source='moneyforward-direct' AND source_account=? AND external_id=?").get(account,r.external_id);added++;
        history.run(normalized.id,'materialize',null,JSON.stringify({version:REMOTE_PROJECTION_VERSION,record_id:r.id,row}));
      }else if(old.normalized_record_id!==r.id){
        const related=[normalized.id,old.canonical_source_id].filter(Boolean),booked=db.prepare(`SELECT 1 FROM journal_entries WHERE source_transaction_id IN (${related.map(()=>'?')}) LIMIT 1`).get(...related);
        if(booked){changed=true;}else{
          const before={occurred_on:normalized.occurred_on,description:normalized.description,amount_yen:normalized.amount_yen,payload_json:normalized.payload_json};
          db.prepare('UPDATE source_transactions SET occurred_on=?,description=?,amount_yen=?,payload_json=?,source_account_label=? WHERE id=?').run(row.occurred_on,row.description,row.amount_yen,JSON.stringify(row),row.source_account_label,normalized.id);
          history.run(normalized.id,'source_revision',JSON.stringify(before),JSON.stringify({version:REMOTE_PROJECTION_VERSION,record_id:r.id,row}));normalized=source.get(normalized.id);normalizedRecordId=r.id;
        }
      }
      autoBinding(db,normalized,raw,ctx);
      const list=candidatesFor({...normalized,...r,source:normalized.source,source_account:normalized.source_account,source_account_label:normalized.source_account_label},ctx);
      const decision=db.prepare('SELECT * FROM remote_projection_decisions WHERE source_id=? AND record_id=? ORDER BY id DESC LIMIT 1').get(normalized.id,r.id);
      const priorDecision=!decision&&!!db.prepare('SELECT 1 FROM remote_projection_decisions WHERE source_id=? LIMIT 1').get(normalized.id);
      work.push({r,row:normalized,old,normalizedRecordId,list,decision,priorDecision,changed,raw});
    }
    // Bank settlement and its verified commerce item are separate feed streams.
    // Each stream may claim its one original; competing records in that same
    // physical stream still block one another.
    const claimKey=(item,id)=>JSON.stringify([id,ctx.feed.get(item.row)?.key||JSON.stringify([item.raw.connected_account_id,item.raw.connected_sub_account_id||null])]);
    const claims=new Map(),manualClaims=new Map();
    for(const item of work){
      if(item.decision?.kind==='distinct'||item.changed)continue;
      const strong=item.decision?.kind==='same'?[{id:ctx.canonical.get(item.decision.candidate_id)||item.decision.candidate_id}]:item.list.filter(c=>c.strong);
      if(strong.length===1)claims.set(claimKey(item,strong[0].id),(claims.get(claimKey(item,strong[0].id))||0)+1);
      if(item.decision?.kind==='same'&&strong.length===1)manualClaims.set(strong[0].id,(manualClaims.get(strong[0].id)||0)+1);
    }
    const balanced=balancedClaimGroups(work,claimKey,ctx,description);
    const upsert=db.prepare(`INSERT INTO remote_projection_links(source_id,office_code,external_id,record_id,normalized_record_id,state,canonical_source_id,evidence_json) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(source_id) DO UPDATE SET record_id=excluded.record_id,normalized_record_id=excluded.normalized_record_id,state=excluded.state,canonical_source_id=excluded.canonical_source_id,evidence_json=excluded.evidence_json`);
    const summary={version:REMOTE_PROJECTION_VERSION,added,new:0,matched:0,pending:0,changed:0,total:work.length};
    for(const item of work){
      const {r,row,old,list,decision,priorDecision,changed,normalizedRecordId}=item;let state='new',canonical=null;
      const previouslyMatched=!!old&&(['auto','matched'].includes(old.state)||JSON.parse(old.evidence_json).previously_matched===true);
      if(changed)state='changed';
      else if(decision?.kind==='distinct')state='distinct';
      else if(decision?.kind==='same'){
        canonical=ctx.canonical.get(decision.candidate_id);state=canonical&&list.some(c=>c.id===canonical)&&manualClaims.get(canonical)===1?'matched':'pending';if(state==='pending')canonical=null;
      }else{
        const strong=list.filter(c=>c.strong);
        if(strong.length===1&&!manualClaims.has(strong[0].id)&&claims.get(claimKey(item,strong[0].id))===1){state='auto';canonical=strong[0].id;}
        else if(balanced.has(item)){state='auto';canonical=balanced.get(item).canonical;}
        else if(list.length)state='pending';
        if(priorDecision){state='pending';canonical=null;}
        if(previouslyMatched&&!canonical){state='pending';}
      }
      const evidence={version:REMOTE_PROJECTION_VERSION,...(balanced.has(item)?{multiset:balanced.get(item).evidence}:{}),candidates:list,decision_id:decision?.id||null,mf_status:r.source_status,previously_matched:previouslyMatched||['auto','matched'].includes(state)};
      const next={source_id:row.id,office_code:r.office_code,external_id:r.external_id,record_id:r.id,normalized_record_id:normalizedRecordId,state,canonical_source_id:canonical,evidence_json:JSON.stringify(evidence)};
      if(!old||JSON.stringify(old)!==JSON.stringify(next)){upsert.run(...Object.values(next));history.run(row.id,'reconcile',old?JSON.stringify(old):null,JSON.stringify(next));}
      if(['auto','matched'].includes(state))summary.matched++;else if(state==='changed')summary.changed++;else if(state==='pending')summary.pending++;else summary.new++;
    }
    db.exec('RELEASE remote_projection');return summary;
  }catch(error){db.exec('ROLLBACK TO remote_projection; RELEASE remote_projection');throw error;}
}

export function remoteProjectionReview(db,from='0000-01-01',to='9999-12-31'){
  if(!hasRemoteProjection(db))return [];
  return db.prepare(`SELECT p.*,r.occurred_on,r.description,r.memo,r.amount_yen,r.account_label,r.source_status FROM remote_projection_links p
    JOIN remote_import_transactions r ON r.id=p.record_id WHERE p.state IN ('pending','changed') AND r.occurred_on BETWEEN ? AND ? ORDER BY r.occurred_on,p.source_id`).all(from,to)
    .map(r=>({...r,candidates:JSON.parse(r.evidence_json).candidates,evidence_json:undefined}));
}
export function resolveRemoteProjection(db,{source_id,record_id,kind,candidate_id}){
  if(!hasRemoteProjection(db)||!Number.isSafeInteger(source_id)||!Number.isSafeInteger(record_id))throw Error('照合するMF明細を確認してください');
  db.exec('SAVEPOINT resolve_remote');try{
    const link=db.prepare('SELECT * FROM remote_projection_links WHERE source_id=?').get(source_id);
    if(!link||link.record_id!==record_id||!['pending','changed'].includes(link.state))throw Error('明細が更新されています。照合候補を読み直してください');
    if(link.state==='changed')throw Error('仕訳済みの元明細が変更されています。元仕訳と変更内容を先に確認してください');
    const candidates=JSON.parse(link.evidence_json).candidates;
    if(kind==='same'){
      if(!candidates.some(c=>c.id===candidate_id))throw Error('照合候補が一致しません');
      const booked=db.prepare('SELECT COUNT(*) n FROM journal_entries WHERE source_transaction_id IN (?,?)').get(source_id,candidate_id).n;
      if(booked>1||db.prepare("SELECT 1 FROM remote_projection_links WHERE canonical_source_id=? AND source_id<>? AND state IN ('auto','matched')").get(candidate_id,source_id))throw Error('この明細は既に別のMF明細または仕訳と紐付いています');
    }else if(kind!=='distinct')throw Error('同じ明細か別の明細かを選んでください');
    db.prepare('INSERT INTO remote_projection_decisions(source_id,record_id,kind,candidate_id) VALUES(?,?,?,?)').run(source_id,record_id,kind,kind==='same'?candidate_id:null);
    const projection=syncRemoteProjection(db);db.exec('RELEASE resolve_remote');return {saved:true,projection};
  }catch(error){db.exec('ROLLBACK TO resolve_remote; RELEASE resolve_remote');throw error;}
}

export function remoteSourceContext(db,id){
  if(!hasRemoteProjection(db))return null;
  const links=db.prepare(`SELECT p.*,r.source_status FROM remote_projection_links p JOIN remote_import_transactions r ON r.id=p.record_id
    WHERE p.source_id=? OR (p.canonical_source_id=? AND p.state IN ('auto','matched'))`).all(id,id);
  if(!links.length)return null;
  const own=links.find(l=>l.source_id===id),ids=[...new Set(links.flatMap(l=>[l.source_id,l.canonical_source_id]).filter(Boolean))];
  const pending=links.some(l=>['pending','changed'].includes(l.state));
  const accounting_block_reason=links.some(l=>l.source_status==='excluded')?'MF会計では対象外の明細です。家計の入出金には表示しますが、自動仕訳は保留します':
    links.some(l=>['registered','modified','new_voucher_attached'].includes(l.source_status))?'MF側で仕訳済みの明細です。移行仕訳との照合が必要です':null;
  const blocked_reason=pending?'MF明細の重複・変更の照合を先に完了してください':own?.canonical_source_id?'重複するMF明細です。照合先の明細から記帳してください':accounting_block_reason;
  return {ids,own,pending,blocked_reason,accounting_block_reason};
}
