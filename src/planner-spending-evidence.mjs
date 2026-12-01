import {japanTransactionDate} from './transaction-date.mjs';
// Read-only annotations from preserved originals. Saved amounts and classifications
// stay untouched; conflicts are surfaced rather than silently resolved.
import {applicationSettings} from './application-settings.mjs';
import {purposeOverride} from './purpose-overrides.mjs';
import {purchaseLink} from './me-purchases.mjs';
import {spendingNorm} from './spending-match.mjs';
import {feedRuleTags} from './mf-feed-settings.mjs';
const provider=s=>s==='moneyforward-me'?'MF ME':s==='moneytree-mcp'?'Moneytree':s;
const parse=s=>{try{return JSON.parse(s);}catch{return {};}};
const memoOf=r=>{const p=parse(r?.payload_json),raw=p.raw||{};return [raw['メモ'],raw.memo,p.memo].find(v=>typeof v==='string'&&v.trim())?.trim()||'';};
const normalized=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s・/／]/g,'');
const categoryDiffers=(a,b)=>{const left=normalized(a),right=normalized(b);return Boolean(left&&right&&!left.includes(right)&&!right.includes(left));};
export const genericDebit=s=>/^(?:RT\s*)?[（(]?ユウチ[ョヨ]デビ[ッツ]ト[）)]?$/i.test(String(s||'').normalize('NFKC').trim());

export function spendingSourceEvidence(db,scenario){
  const postedJournals=new Map();
  for(const j of db.prepare(`SELECT m.office_code,m.source_transaction_key,e.id journal_id,e.entry_no,e.occurred_on,a.id account_id,a.name,a.kind,l.debit_yen,l.credit_yen,l.debit_yen-l.credit_yen amount FROM moneyforward_journals m JOIN journal_entries e ON e.id=m.journal_entry_id JOIN effective_journal_lines l ON l.journal_entry_id=e.id JOIN accounts a ON a.id=l.account_id WHERE e.status='posted' AND m.source_transaction_key IS NOT NULL`).all()){
    const key=JSON.stringify([j.office_code,j.source_transaction_key,j.occurred_on]),rows=postedJournals.get(key)||[];rows.push(j);postedJournals.set(key,rows);
  }
  const allocations=db.prepare('SELECT account_id,year,business_bps FROM business_allocations').all();
  const remoteTags=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_projection_links'").get()?feedRuleTags(db):()=>[];
  const source=db.prepare('SELECT id,source,source_account,external_id,occurred_on,description,amount_yen,category,payload_json,imported_at FROM source_transactions WHERE id=?');
  const pair=db.prepare("SELECT me_id,moneytree_id,state FROM moneyforward_me_matches WHERE (me_id=? OR moneytree_id=?) AND state IN ('auto','matched')");
  const bindings=new Map(db.prepare('SELECT * FROM transaction_account_bindings').all().map(r=>[r.source_key,r]));
  const rules=db.prepare('SELECT id,config_json FROM journal_rules').all().map(r=>({...r,config:JSON.parse(r.config_json)})).filter(r=>r.config.tags?.length);
  const tagEvidence=row=>{
    if(genericDebit(row.description))return [];
    const full=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(row.id),key=JSON.stringify([full.source,full.source_account,full.source_account_label||full.source_account]),binding=bindings.get(key),text=spendingNorm(full.description),plain=text.replace(/^(振替支払|自払|出金)/,'');
    const result=[];
    for(const rule of rules){const c=rule.config;if(c.source_key?c.source_key!==key:!c.connection_key||c.connection_key!==binding?.connection_key)continue;
      if((c.direction==='expense')!==(full.amount_yen<0)||c.min_yen!=null&&Math.abs(full.amount_yen)<c.min_yen||c.max_yen!=null&&Math.abs(full.amount_yen)>c.max_yen)continue;
      const word=spendingNorm(c.text),match=value=>c.match_type==='exact'?value===word:c.match_type==='starts_with'?value.startsWith(word):value.includes(word);
      if(!match(text)&&!match(plain)&&!(c.description_aliases||[]).some(a=>a.source===full.source&&spendingNorm(a.text)===text))continue;
      for(const tag of c.tags)result.push({tag,rule_id:rule.id,rule_name:c.name,amount_constrained:c.min_yen!=null&&c.min_yen===c.max_yen,basis:'取込口座・摘要が一致するMF保存ルールのタグ'});
    }return result;
  };
  const result=new Map();
  for(const saved of scenario.actuals.sources||[]){
    const own=source.get(saved.id);if(!own||own.occurred_on!==saved.occurred_on||own.amount_yen!==saved.amount_yen)continue;
    const records=[{...own,memo:memoOf(own),provider:provider(own.source),role:'支払の原本'}],candidate=saved.moneytree_description,observation=candidate&&candidate.source_id===own.id&&candidate.raw?.amount===own.amount_yen&&japanTransactionDate(candidate.raw?.date)===own.occurred_on&&String(candidate.raw.id)===String(own.external_id)&&String(candidate.raw.account_id)===own.source_account&&candidate.description===saved.description?candidate:null;
    if(observation)records.push({...own,description:observation.description,memo:'',provider:'Moneytree',role:'再取得した最新の摘要（取得履歴 #'+observation.snapshot_id+'）',snapshot_id:observation.snapshot_id,imported_at:observation.retrieved_at});
    const pairs=pair.all(saved.id,saved.id);
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_projection_links'").get())for(const remote of db.prepare("SELECT source_id,evidence_json FROM remote_projection_links WHERE canonical_source_id=? AND state IN ('auto','matched')").all(saved.id)){const r=source.get(remote.source_id);if(r&&r.occurred_on===saved.occurred_on&&r.amount_yen===saved.amount_yen&&!records.some(x=>x.id===r.id))records.push({...r,memo:memoOf(r),provider:'MF会計',group_matched:!!parse(remote.evidence_json).multiset,role:parse(remote.evidence_json).multiset?'同額・同口座・同日の件数が一致した支払の集合（個別ID対応は未特定）':'口座と摘要まで自動照合した同じ支払'});}
    // Never infer a link from the amount alone, or adopt ambiguous/changed pairs.
    if(pairs.length===1){const p=pairs[0],other=source.get(p.me_id===saved.id?p.moneytree_id:p.me_id);if(other&&other.occurred_on===saved.occurred_on&&other.amount_yen===saved.amount_yen)records.push({...other,memo:memoOf(other),provider:provider(other.source),role:p.state==='matched'?'照合した同じ支払':'自動照合された同じ支払'});}
    const link=purchaseLink(db,saved.id),purchase=link?.valid&&link.me.occurred_on===saved.occurred_on&&link.me.amount_yen===saved.amount_yen?link.me:null;
    if(purchase&&!records.some(r=>r.id===purchase.id))records.push({...purchase,memo:memoOf(purchase),provider:'MF ME',role:'本人が関連付けた購入内容'});
    const batch=saved.purchase_projection;
    if(batch)for(const c of batch.components){const r=source.get(c.source_id);if(r&&r.amount_yen===c.amount_yen&&r.occurred_on===c.date&&!records.some(x=>x.id===r.id))records.push({...r,memo:memoOf(r),provider:provider(r.source),role:r.amount_yen<0?'金額内訳まで自動照合した購入内容':'決済へ充当した値引き・ポイント・ギフト券'});}
    const me=purchase?records.find(r=>r.id===purchase.id):records.find(r=>r.source==='moneyforward-me'),remoteMemo=records.find(r=>r.provider==='MF会計'&&!r.group_matched&&r.memo),memo=me?.memo||records[0].memo||remoteMemo?.memo;
    const conflict=records.slice(1).some(r=>categoryDiffers(records[0].category,r.category)),generic=genericDebit(own.description),currentGeneric=genericDebit(saved.description);
    const tags=[...tagEvidence(own),...remoteTags(own)],meMeta=me?db.prepare('SELECT included,transfer FROM moneyforward_me_matches WHERE me_id=?').get(me.id):null;
    const journalProofs=[];
    for(const r of records.filter(r=>r.source==='moneyforward-direct'&&!r.group_matched&&r.amount_yen!==0)){let office;try{office=JSON.parse(r.source_account)[0];}catch{continue;}const matches=postedJournals.get(JSON.stringify([office,r.external_id,r.occurred_on]))||[],expenses=matches.filter(j=>j.kind==='expense');
      if(!matches.length||new Set(matches.map(j=>j.journal_id)).size!==1)continue;
      const cash=matches.filter(j=>/^(普通預金|当座預金|貯蓄預金|現金)$/.test(j.name));
      if(cash.reduce((n,j)=>n+j.amount,0)!==r.amount_yen)continue;
      const journal_ids=[...new Set(matches.map(j=>j.journal_id))];journalProofs.push({source_id:r.id,journal_id:journal_ids[0],entry_no:matches[0].entry_no,date:r.occurred_on,amount_yen:r.amount_yen,lines:matches.map(j=>({account:j.name,kind:j.kind,debit_yen:j.debit_yen,credit_yen:j.credit_yen}))});
      if(r.amount_yen<0&&expenses.length&&expenses.reduce((n,j)=>n+j.amount,0)===-r.amount_yen&&expenses.every(j=>/^(外注工賃|外注費|仕入高|仕入|広告宣伝費|接待交際費|支払報酬料)$/.test(j.name)&&!allocations.some(a=>a.account_id===j.account_id&&a.year===Number(r.occurred_on.slice(0,4))&&a.business_bps<10000)))tags.push({tag:'事業経費',journal_ids,basis:'MFの確定済み事業経費と、同口座の取得明細ID・日付・金額が一致'});
      const credits=matches.filter(j=>j.credit_yen>0);
      if(r.amount_yen>0&&cash.reduce((n,j)=>n+j.debit_yen,0)===r.amount_yen&&matches.reduce((n,j)=>n+j.debit_yen,0)===r.amount_yen&&credits.reduce((n,j)=>n+j.credit_yen,0)===r.amount_yen&&credits.every(j=>j.name==='売掛金'||j.kind==='revenue'&&/売上/.test(j.name)))tags.push({tag:'売上の入金',journal_ids,basis:'MFの確定仕訳 #'+journal_ids.join('・')+' の売掛金回収・売上入金と、明細ID・日付・金額が一致'});
    }
    const merchantPayment=!!batch||remoteMemo&&/^RT\s*[（(]PAYPAY[）)]/i.test(saved.description)&&/食費|食料|外食|飲食|日用品/.test(remoteMemo.category||'')||meMeta?.included===1&&meMeta.transfer===0&&(!!memo||!!observation&&!currentGeneric)&&/食費|食料|外食|日用品/.test(me.category||'')&&/^RT\s*[（(]/i.test(saved.description);
    const full=db.prepare('SELECT source,source_account,source_account_label FROM source_transactions WHERE id=?').get(own.id);
    result.set(saved.id,{source_id:saved.id,account_identity:JSON.stringify([full.source,full.source_account,full.source_account_label]),memo:memo||'',memo_provider:memo?(me?.memo?'MF ME':records[0].memo?records[0].provider:remoteMemo?.provider||records[0].provider):'',current_description:saved.description,moneytree_description:observation||null,purchase_projection:batch||null,generic_debit:generic,classification_conflict:conflict,usage_unconfirmed:generic&&!purchase&&!batch,purchase_verified:!!purchase||!!batch,semantic_tags:tags,posted_journal_proofs:journalProofs,payment_nature:merchantPayment?'purchase':null,display_label:batch?saved.purchase_description:memo||purchase?.description||(currentGeneric?'店舗・商品名不明':saved.description),records:records.map(r=>({id:r.id,provider:r.provider,description:r.description,memo:r.memo,category:r.category||'',role:r.role,imported_at:r.imported_at,...(r.snapshot_id?{snapshot_id:r.snapshot_id}:{})}))});
  }
  // A broad bank rule can label several different pension payments alike.
  // Use this payment’s own memo or an explicit amount-scoped saved rule.
  // Other dates may reveal ambiguity, but never supply its classification.
  const sourceMap=new Map((scenario.actuals.sources||[]).map(s=>[s.id,s])),anchors=new Map(),streams=new Map();
  const pensionLabel=memo=>/国民年金基金/.test(memo)?'国民年金基金':/ideco/i.test(memo)?'iDeco':/国民年金/.test(memo)?'国民年金':null;
  const keys=(saved,e)=>{const group=(saved.account_identity_key||saved.cash_scope||e.account_identity)+'|'+spendingNorm(saved.description).replace(/^(振替支払|自払|出金)/,'');return {group,amount:group+'|'+saved.amount_yen};};
  for(const [id,e] of result){const saved=sourceMap.get(id);if(!/国民年金|コクミンネンキン/.test(saved.description))continue;const key=keys(saved,e),label=pensionLabel(e.memo);if(!streams.has(key.group))streams.set(key.group,new Set());streams.get(key.group).add(saved.amount_yen);if(label){if(!anchors.has(key.amount))anchors.set(key.amount,[]);anchors.get(key.amount).push({label,source_id:id});}}
  for(const [id,e] of result){const saved=sourceMap.get(id);if(!/国民年金|コクミンネンキン/.test(saved.description))continue;const key=keys(saved,e),ownLabel=pensionLabel(e.memo),known=anchors.get(key.amount)||[],labels=new Set(known.map(a=>a.label)),specific=(e.semantic_tags||[]).filter(t=>t.amount_constrained&&pensionLabel(t.tag)),specificLabels=new Set(specific.map(t=>pensionLabel(t.tag))),label=ownLabel||(specificLabels.size===1?[...specificLabels][0]:null);
    if(label){e.semantic_tag_candidates=e.semantic_tags;e.semantic_tags=[...(e.semantic_tags||[]).filter(t=>!/ideco|国民年金/i.test(t.tag)),{tag:label,rule_id:null,basis:ownLabel?'原明細のメモ':'保存した口座・摘要・金額条件のルール',anchor_source_ids:known.map(a=>a.source_id)}];}
    else if((streams.get(key.group)?.size||0)>1||labels.size>0){e.semantic_tag_candidates=e.semantic_tags;e.semantic_tags=(e.semantic_tags||[]).filter(t=>!/ideco|国民年金/i.test(t.tag));e.pension_unresolved=true;e.purpose_note='同じ年金名義に複数種類の支払があり、この金額はメモから種類を特定できません。';}
  }
  const merchantRules=applicationSettings(db).merchant_rules;
  for(const [id,e] of result){const saved=sourceMap.get(id);const override=purposeOverride(merchantRules,[saved?.description,e.memo,...(e.records||[]).map(r=>r.description)].filter(Boolean).join(' '));if(override)e.purpose_override=override;}
  return result;
}
