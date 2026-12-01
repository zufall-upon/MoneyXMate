import {bookkeepingStart} from './application-settings.mjs';
import {bookkeepingOptions,masterRows,snapshotObject,digest,sourceKey,sourceHash,sourceGroup,normalizeLine,natural,cleanText,editableDate,saveLocalJournal,normalizeTags} from './bookkeeping.mjs';
import {receivableSourceTask} from './receivable-state.mjs';

function normalizeRule(db,input,options=bookkeepingOptions(db)){
  const enabled=input.enabled===true;
  if(!['exact','starts_with','contains'].includes(input.match_type))throw new Error('摘要の一致条件を選択してください');
  if(!['expense','income'].includes(input.direction))throw new Error('入金・出金を選択してください');
  const min=input.min_yen==null||input.min_yen===''?null:natural(input.min_yen,'下限金額',{zero:true});
  const max=input.max_yen==null||input.max_yen===''?null:natural(input.max_yen,'上限金額',{zero:true});
  if(min!=null&&max!=null&&min>max)throw new Error('金額の上下限を確認してください');
  if(input.source_key&&!options.sources.some(row=>row.key===input.source_key))throw new Error('取込元口座を選択してください');
  if(input.connection_key&&!options.connections.some(row=>row.key===input.connection_key))throw new Error('対応するMF連携口座が見つかりません。取込元口座の条件を設定し直してください');
  if(!Array.isArray(input.lines)||input.lines.length<2||input.lines.length>100)throw new Error('ルールの仕訳は2〜100行で指定してください');
  const lines=input.lines.map(line=>normalizeLine(db,line,{template:true,posted:enabled,options}));
  const aliases=input.description_aliases||[];
  if(!Array.isArray(aliases)||aliases.length>200)throw new Error('摘要の別表記が多すぎます');
  const descriptionAliases=aliases.map(alias=>({source:cleanText(alias.source,'別表記の取得元',100),text:cleanText(alias.text,'摘要の別表記',500)}));
  for(const side of ['debit','credit']){
    const rows=lines.filter(line=>line.side===side);
    if(!rows.length||rows.filter(line=>line.amount_type==='remainder').length>1)throw new Error('借方・貸方にそれぞれ1行以上を指定し、「貸借を合わせる残額」は各側1行までにしてください');
  }
  return {name:cleanText(input.name,'ルール名',200),enabled,priority:natural(input.priority??100,'優先順位',{zero:true}),
    text:cleanText(input.text,'照合する摘要',500),match_type:input.match_type,direction:input.direction,min_yen:min,max_yen:max,
    source_key:input.source_key||null,connection_key:input.connection_key||null,fallback:input.fallback===true,
    description:String(input.description||'').slice(0,2000),tags:normalizeTags(input.tags||[]),description_aliases:descriptionAliases,lines};
}
export function ruleRows(db){return db.prepare('SELECT * FROM journal_rules ORDER BY id').all().map(row=>({...row,config:JSON.parse(row.config_json)}));}
export function originalRule(db,id){
  const rule=db.prepare('SELECT * FROM journal_rules WHERE id=?').get(id);if(!rule?.source_snapshot_id)throw new Error('MF原本のあるルールではありません');
  const snapshot=db.prepare('SELECT * FROM mcp_snapshots WHERE id=?').get(rule.source_snapshot_id);
  const raw=snapshotObject(JSON.parse(snapshot.payload_json)).journal_rules.find(row=>'mf:'+snapshot.scope+':'+row.id===rule.rule_key);
  if(!raw)throw new Error('MF原本のルールが見つかりません');
  return {snapshot_id:snapshot.id,source_sha256:rule.source_sha256,raw};
}
export function ruleState(db){
  const options=bookkeepingOptions(db);
  const reviews=new Map(db.prepare('SELECT * FROM journal_rule_reviews').all().map(row=>[row.rule_id,row]));
  const rules=ruleRows(db).map(row=>{
    const warnings=[];
    if(row.conversion_error)warnings.push(row.conversion_error);
    if(row.config.connection_key&&!options.bindings.some(binding=>binding.connection_key===row.config.connection_key))warnings.push('取込口座との対応が未設定');
    for(const line of row.config.lines||[])if(!options.taxes.find(tax=>tax.code===line.tax_code)?.available)warnings.push('旧税区分・未選択の税区分を確認');
    if((row.config.lines||[]).some(line=>options.taxes.find(tax=>tax.code===line.tax_code)?.review_required))warnings.push('旧標準8%の扱いを確認（軽減8%とは別区分）');
    const review=reviews.get(row.id);
    return {...row,warnings:[...new Set(warnings)],review:review?.reviewed_version===row.version?{...review,evidence:JSON.parse(review.evidence_json)}:null};
  });
  return {rules,options,policy:bookkeepingStart(db)?'適用は記帳開始日 '+bookkeepingStart(db)+' 以降の未仕訳明細を下書きにします。確定仕訳は自動変更しません。':'記帳開始日が未設定です。初期設定で指定してください。'};
}
export function convertMfRule(db,raw,officeCode,options=bookkeepingOptions(db)){
  if(raw.journal_template?.branches?.length!==1)throw new Error('複合テンプレートは画面で再設定してください');
  const mapping=db.prepare('SELECT * FROM moneyforward_accounts WHERE office_code=?').all(officeCode),branch=raw.journal_template.branches[0];
  const lines=[['debit',branch.debitor],['credit',branch.creditor]].map(([side,line])=>{
    if(!line||!['ORIGINAL_AMOUNT','UNFIXED_AMOUNT'].includes(line.value_type))throw new Error('金額指定方法は画面で再設定してください');
    if(line.department_id||line.trade_partner_code)throw new Error('部門・取引先の条件は個別の確認が必要です');
    const account=mapping.find(row=>row.external_id===line.account_id);if(!account)throw new Error('勘定科目を対応付けできません');
    return {side,account_id:account.account_id,sub_account_key:line.sub_account_id?'id:'+line.sub_account_id:null,tax_code:line.tax_id?'MF:'+line.tax_id:'UNSPECIFIED',invoice_class:line.invoice_kind||'INVOICE_KIND_NOT_TARGET',amount_type:line.value_type==='ORIGINAL_AMOUNT'?'source':'remainder',amount_yen:null,memo:''};
  });
  return normalizeRule(db,{name:raw.content||'MFルール',enabled:false,priority:raw.priority??100,text:raw.content,
    match_type:{exact:'exact',forward:'starts_with'}[raw.condition_content_match_type],direction:{EXPENSE:'expense',INCOME:'income'}[raw.side],min_yen:raw.value_min,max_yen:raw.value_max,
    connection_key:JSON.stringify([raw.connected_account_id,raw.connected_sub_account_id||null]),fallback:raw.is_fallback_rule===true,description:branch.remark||'',tags:raw.journal_template.tags||[],lines},options);
}
export function saveRule(db,input){
  db.exec('SAVEPOINT save_rule');try{
    const config=normalizeRule(db,input.config),id=input.id?natural(input.id,'ルールID'):null;
    const before=id?db.prepare('SELECT * FROM journal_rules WHERE id=?').get(id):null;
    if(id&&!before)throw new Error('ルールが見つかりません');
    if(id&&Number(input.expected_version)!==before.version)throw new Error('ルールが更新されています。再読み込みしてください');
    const key=id?before.rule_key:'local:'+cleanText(input.request_key,'登録キー',100);
    if(!id){const old=db.prepare('SELECT * FROM journal_rules WHERE rule_key=?').get(key);if(old){if(old.config_json!==JSON.stringify(config))throw new Error('同じ登録キーのルールが変更されています');db.exec('RELEASE save_rule');return {id:old.id,version:old.version,duplicate:true};}}
    const version=(before?.version||0)+1;
    let ruleId=id;
    if(id)db.prepare('UPDATE journal_rules SET version=?,config_json=?,conversion_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(version,JSON.stringify(config),id);
    else ruleId=Number(db.prepare("INSERT INTO journal_rules(rule_key,version,config_json,origin) VALUES(?,1,?,'local')").run(key,JSON.stringify(config)).lastInsertRowid);
    db.prepare('INSERT INTO journal_rule_history(rule_id,version,before_json,after_json) VALUES(?,?,?,?)').run(ruleId,version,before?.config_json||null,JSON.stringify(config));
    db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('journal_rule',?,'save',?,?)").run(ruleId,before?.config_json||null,JSON.stringify(config));
    db.exec('RELEASE save_rule');return {id:ruleId,version};
  }catch(error){db.exec('ROLLBACK TO save_rule; RELEASE save_rule');throw error;}
}
export function importMfRules(db){
  const options=bookkeepingOptions(db),mapping=db.prepare('SELECT * FROM moneyforward_accounts').all();
  const snapshots=db.prepare("SELECT * FROM mcp_snapshots WHERE provider='moneyforward' AND method='mfc_ca_getJournalRules' ORDER BY id").all();
  const candidates=new Map();
  for(const snapshot of snapshots){
    const rows=snapshotObject(JSON.parse(snapshot.payload_json)).journal_rules;
    if(!Array.isArray(rows))throw new Error('退避ルールの形式を確認できません');
    for(const raw of rows){
      if(!raw.id)throw new Error('退避ルールにIDがありません');
      const key='mf:'+snapshot.scope+':'+raw.id,hash=digest(raw),prior=candidates.get(key);
      if(prior&&prior.hash!==hash)throw new Error('同じMFルールに複数の退避版があります。移行対象を確認してください');
      candidates.set(key,{raw,snapshot,hash});
    }
  }
  let inserted=0,duplicates=0,changed_sources=0,needs_conversion=0;
  db.exec('SAVEPOINT import_rules');try{
    for(const [key,{raw,snapshot,hash}] of candidates){
      const existing=db.prepare('SELECT * FROM journal_rules WHERE rule_key=?').get(key);
      if(existing){existing.source_sha256===hash?duplicates++:changed_sources++;continue;}
      let config,error=null;
      try{
        config=convertMfRule(db,raw,snapshot.scope,options);
      }catch(cause){error=cause.message;needs_conversion++;config={name:raw.content||'MFルール',enabled:false,text:raw.content||'',match_type:'exact',direction:raw.side==='INCOME'?'income':'expense',priority:raw.priority??100,
        min_yen:null,max_yen:null,source_key:null,connection_key:JSON.stringify([raw.connected_account_id,raw.connected_sub_account_id||null]),description:'',fallback:false,lines:[]};}
      const id=Number(db.prepare("INSERT INTO journal_rules(rule_key,version,config_json,origin,source_snapshot_id,source_sha256,conversion_error) VALUES(?,1,?,'moneyforward',?,?,?)")
        .run(key,JSON.stringify(config),snapshot.id,hash,error).lastInsertRowid);
      db.prepare('INSERT INTO journal_rule_history(rule_id,version,after_json) VALUES(?,1,?)').run(id,JSON.stringify(config));inserted++;
    }
    if(inserted)db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,after_json) VALUES('journal_rule',0,'import',?)")
      .run(JSON.stringify({inserted,needs_conversion,all_disabled:true}));
    db.exec('RELEASE import_rules');return {inserted,duplicates,changed_sources,needs_conversion};
  }catch(error){db.exec('ROLLBACK TO import_rules; RELEASE import_rules');throw error;}
}
const normalize=text=>String(text).normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
function matches(rule,source,binding){
  const c=rule.config,amount=Math.abs(source.amount_yen);
  if(!c.enabled||rule.conversion_error||source.amount_yen===0)return false;
  if((c.direction==='expense')!==(source.amount_yen<0))return false;
  if(c.min_yen!=null&&amount<c.min_yen||c.max_yen!=null&&amount>c.max_yen)return false;
  if(c.source_key&&c.source_key!==sourceKey(source)||c.connection_key&&c.connection_key!==binding?.connection_key)return false;
  const description=normalize(source.description),text=normalize(c.text);
  if((c.description_aliases||[]).some(alias=>alias.source===source.source&&normalize(alias.text)===description))return true;
  return c.match_type==='exact'?description===text:c.match_type==='starts_with'?description.startsWith(text):description.includes(text);
}
function instantiate(rule,source){
  const amount=Math.abs(source.amount_yen),lines=[];
  const known=side=>rule.config.lines.filter(line=>line.side===side).reduce((sum,line)=>sum+(line.amount_type==='fixed'?line.amount_yen:line.amount_type==='source'?amount:0),0);
  const total=Math.max(amount,known('debit'),known('credit'));
  for(const side of ['debit','credit']){
    const rows=rule.config.lines.filter(line=>line.side===side);
    for(const line of rows){
      const value=line.amount_type==='fixed'?line.amount_yen:line.amount_type==='source'?amount:total-known(side);
      if(!Number.isSafeInteger(value)||value<=0)throw new Error('固定金額と明細額が合いません');
      lines.push({...line,debit_yen:side==='debit'?value:0,credit_yen:side==='credit'?value:0});
    }
  }
  if(lines.reduce((sum,line)=>sum+line.debit_yen,0)!==total||lines.reduce((sum,line)=>sum+line.credit_yen,0)!==total)throw new Error('ルールの固定金額と明細額が一致しません');
  return {occurred_on:source.occurred_on,description:rule.config.description||source.description,source_transaction_id:source.id,source_sha256:sourceHash(source),status:'draft',tags:rule.config.tags||[],lines};
}
// Read-only classification uses the same account/text/amount matcher as posting
// rules. It does not pass the editable-year boundary or create any journal.
export function incomeRuleEvidence(db,id){
  const group=sourceGroup(db,id),source=group.row;if(source.amount_yen<=0||source.status==='ignored'||group.remote?.blocked_reason)return null;
  let candidates=ruleRows(db).filter(rule=>matches(rule,source,group.binding));if(candidates.some(r=>!r.config.fallback))candidates=candidates.filter(r=>!r.config.fallback);if(!candidates.length)return null;
  const priority=Math.min(...candidates.map(r=>r.config.priority));candidates=candidates.filter(r=>r.config.priority===priority);if(candidates.length!==1)return null;
  const rule=candidates[0],get=db.prepare('SELECT name,kind FROM accounts WHERE id=?');return {rule_id:rule.id,rule_name:rule.config.name,credits:rule.config.lines.filter(l=>l.side==='credit').map(l=>({...get.get(l.account_id),account_id:l.account_id})),basis:'同じ取込口座・摘要・金額条件に一致する有効な自動仕訳ルール'};
}
export function previewSource(db,id,rules=ruleRows(db),options=bookkeepingOptions(db)){
  const group=sourceGroup(db,id),source=group.row;
  const row={source_id:id,occurred_on:source.occurred_on,description:source.description,source_account:source.source_account_label||source.source_account,amount_yen:source.amount_yen};
  try{editableDate(source.occurred_on,db);}catch(error){return {...row,state:'blocked',reason:error.message};}
  if(receivableSourceTask(db,group.ids))return {...row,state:'blocked',reason:'売掛金の入金に照合済みです。売掛金・入金の画面で回収仕訳を作成・確定してください'};
  if(group.entries.length)return {...row,state:'already',reason:'仕訳作成済み',journal_id:group.entries[0].id};
  if(group.remote?.blocked_reason)return {...row,state:'blocked',reason:group.remote.blocked_reason};
  if(group.purchase&&id!==group.purchase.moneytree_id)return {...row,state:'blocked',reason:'関連付けた購入内容・銀行側ME明細です。Moneytree側の明細から記帳してください'};
  const review=db.prepare('SELECT * FROM source_account_reviews WHERE source_key=?').get(sourceKey(source));
  if(review?.block_auto)return {...row,state:'blocked',reason:review.reason};
  if(source.status!=='review'||group.match?.state==='pending'||group.match?.included===0||group.match?.transfer===1)return {...row,state:'blocked',reason:'対象外・振替・重複照合待ちのため手動で確認してください'};
  // The ME side of a matched pair is hidden. Its Moneytree side is the canonical input.
  if(group.match?.me_id===id&&group.match.moneytree_id)return {...row,state:'blocked',reason:'Moneytree側の明細から記帳してください'};
  let candidates=rules.filter(rule=>matches(rule,source,group.binding));
  if(candidates.some(rule=>!rule.config.fallback))candidates=candidates.filter(rule=>!rule.config.fallback);
  if(!candidates.length)return {...row,state:'no_match',reason:'有効なルールが一致しません'};
  const priority=Math.min(...candidates.map(rule=>rule.config.priority));candidates=candidates.filter(rule=>rule.config.priority===priority);
  if(candidates.length!==1)return {...row,state:'ambiguous',reason:'同じ優先順位のルールが複数一致しました',candidates:candidates.map(rule=>({id:rule.id,name:rule.config.name}))};
  const rule=candidates[0];
  try{
    normalizeRule(db,rule.config,options);
    const entry=instantiate(rule,source);
    if(!group.binding&&entry.lines.reduce((sum,line)=>sum+line.debit_yen,0)!==Math.abs(source.amount_yen))throw new Error('差引入出金の仕訳には取込口座の対応を設定してください');
    if(group.binding){const net=entry.lines.filter(line=>line.account_id===group.binding.account_id&&(line.sub_account_key||null)===(group.binding.sub_account_key||null))
      .reduce((sum,line)=>sum+line.debit_yen-line.credit_yen,0);if(net!==source.amount_yen)throw new Error('MFテンプレートの口座と取込口座の設定が一致しません');}
    return {...row,state:'matched',rule_id:rule.id,rule_name:rule.config.name,entry,
      preview_sha256:digest({source:sourceHash(source),rules:rules.map(r=>[r.id,r.version,r.config_json,r.conversion_error]),binding:group.binding||null,purchase:group.purchase?.request_token||null})};
  }catch(error){return {...row,state:'blocked',reason:error.message,rule_id:rule.id,rule_name:rule.config.name};}
}
export function previewRules(db,input){
  const from=editableDate(input.from,db),to=editableDate(input.to,db);if(from>to)throw new Error('対象期間を確認してください');
  const ids=db.prepare('SELECT id FROM source_transactions WHERE occurred_on BETWEEN ? AND ? ORDER BY occurred_on,id LIMIT 501').all(from,to);
  if(ids.length>500)throw new Error('一度に確認できる明細は500件までです。期間を短くしてください');
  const rules=ruleRows(db),options=bookkeepingOptions(db);
  return {from,to,rows:ids.map(row=>previewSource(db,row.id,rules,options))};
}
export function applyRules(db,input){
  if(!Array.isArray(input.selected)||!input.selected.length||input.selected.length>100)throw new Error('適用する明細を1〜100件選択してください');
  if(new Set(input.selected.map(row=>row.source_id)).size!==input.selected.length)throw new Error('同じ明細が複数選ばれています');
  db.exec('SAVEPOINT apply_rules');try{
    const rules=ruleRows(db),options=bookkeepingOptions(db),results=[];
    for(const selected of input.selected){
      const preview=previewSource(db,natural(selected.source_id,'元明細ID'),rules,options);
      if(preview.state!=='matched'||preview.rule_id!==selected.rule_id||preview.preview_sha256!==selected.preview_sha256)throw new Error('明細またはルールが変わりました。候補を再表示してください');
      const rule=rules.find(row=>row.id===preview.rule_id);
      results.push(saveLocalJournal(db,{...preview.entry,request_key:'rule:'+rule.id+':source:'+preview.source_id,reason:'ルール適用：'+rule.config.name},{rule}));
    }
    db.exec('RELEASE apply_rules');return {created:results.length,entries:results};
  }catch(error){db.exec('ROLLBACK TO apply_rules; RELEASE apply_rules');throw error;}
}
