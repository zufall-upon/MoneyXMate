import {bookkeepingStart,canBookDate} from './application-settings.mjs';
import {sourceGroup,sourceKey,bookkeepingOptions,bookkeepingState} from './bookkeeping.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {ruleRows,previewSource} from './journal-rules.mjs';
import {decorateSourceReviews} from './source-review.mjs';
import {receivableSourceTask} from './receivable-state.mjs';

// Read-only projection. Receipt acknowledgements are deliberately not inputs:
// only actual reconciliation, journal, account and rule state creates work.
export function workflowContext(db){return {rules:ruleRows(db),options:bookkeepingOptions(db)};}
export function sourceWorkflow(db,id,context,purchaseProjection){
  const group=sourceGroup(db,id),s=group.row,editable=canBookDate(db,s.occurred_on);
  const books='/books?'+new URLSearchParams({year:s.occurred_on.slice(0,4),from:s.occurred_on,to:s.occurred_on});
  const result=(state,label,reason,extra={})=>({state,label,reason,needs_action:false,editable,
    books_url:books,...extra});
  if(group.match?.state==='pending'||group.remote?.pending)return result('pending',group.purchase?.origin==='auto'&&!group.purchase.valid?'自動紐付けを再照合':'重複・変更の照合待ち',group.purchase?.review_reason||'同じ取引かを決めるまで、重複候補を集計・自動仕訳から保留しています。',{needs_action:true,reconciliation_source_id:group.purchase?.me_id||id});
  if(!isCalendarDate(s.occurred_on)||!Number.isSafeInteger(s.amount_yen)||!String(s.description||'').trim())return result('attention','元明細に不備','日付・円単位の金額・摘要に不備があります。取得原本を確認してください。',{needs_action:true,action:'detail'});
  const entry=group.entries.find(e=>e.status==='posted')||group.entries.find(e=>e.status==='draft')||group.entries[0];
  const receipt=receivableSourceTask(db,group.ids);
  if(receipt&&entry?.status!=='posted')return result('receivable','売掛金の回収仕訳',receipt.journal_id?'回収仕訳の下書きを確認・確定してください':'入金を売掛金に照合済みです。回収仕訳を作成してください',{needs_action:editable,action:'receivable',action_url:'/receivables?receipt='+encodeURIComponent(receipt.key),receivable_key:receipt.key});
  if(entry)return result(entry.status,entry.status==='posted'?'仕訳確定済み':entry.status==='draft'?'下書きあり':'仕訳取消済み',
    entry.status==='draft'?'科目・税区分を見直し、仕訳画面で確定できます。':'紐付いた仕訳を表示します。',
    {needs_action:editable&&entry.status!=='posted',journal_id:entry.id,action:'journal',action_url:editable?'/bookkeeping?journal_id='+entry.id:books});
  if(group.remote?.blocked_reason){
    const reason=group.remote.blocked_reason,excluded=reason.includes('対象外');
    return result(excluded?'excluded':'external',excluded?'MF側で会計対象外':'MF側で仕訳済み・未連携',reason,
      {needs_action:editable&&!excluded,action:'books',action_url:books});
  }
  if(purchaseProjection&&group.match?.included===0&&s.status!=='ignored')return result(editable?'purchase_ready':'archive',editable?'購入の支払を自動照合済み':'過年度（購入の支払を自動照合済み）','家計の集計では購入内容と実決済を照合して1回だけ計上しています。帳簿の仕訳は別に確認します。',{needs_action:editable,action:editable?'entry':'books',action_url:editable?'/bookkeeping?source_id='+id:books});
  if(group.match?.included===0||group.match?.transfer===1||s.status==='ignored'||s.amount_yen===0)
    return result('excluded',group.match?.transfer===1?'振替（自動仕訳対象外）':'自動仕訳対象外','取込元の対象外・振替設定、または金額0円のため、ルール適用から除外しています。');
  if(!editable)return result('archive','過年度（閲覧）',bookkeepingStart(db)?'記帳開始日より前の明細は閲覧のみです。':'記帳の開始日が未設定です。初期設定で指定してください。',{action:'books',action_url:books});
  context??=workflowContext(db);
  const accountReview=context.options.sourceReviews.find(r=>r.source_key===sourceKey(s));
  if(accountReview?.block_auto)return result('attention','口座の判断が必要',accountReview.reason,{needs_action:true,action:'binding',action_url:'/rules?source_id='+id+'#bindings'});
  if(!group.binding)return result('attention','口座の対応が未設定','この取込口座を、帳簿の勘定科目・補助科目へ対応付けてください。',{needs_action:true,action:'binding',action_url:'/rules?source_id='+id+'#bindings'});
  const preview=previewSource(db,id,context.rules,context.options);
  if(preview.state==='matched')return result('ready','仕訳候補あり',preview.rule_name,{needs_action:true,action:'draft',
    selection:{source_id:id,rule_id:preview.rule_id,preview_sha256:preview.preview_sha256},
    candidate:{rule_id:preview.rule_id,rule_name:preview.rule_name,description:preview.entry.description,lines:preview.entry.lines.map(l=>({
      account:context.options.accounts.find(a=>a.id===l.account_id)?.name||String(l.account_id),sub_account:l.sub_account_name,
      debit_yen:l.debit_yen,credit_yen:l.credit_yen,tax:context.options.taxes.find(t=>t.code===l.tax_code)?.name||l.tax_code,invoice_class:l.invoice_class}))}});
  return result('attention',preview.state==='ambiguous'?'ルールが競合':preview.state==='no_match'?'仕訳ルールなし':'自動仕訳を保留',preview.reason,
    {needs_action:true,action:preview.state==='no_match'?'entry':'rule',action_url:preview.state==='no_match'?'/bookkeeping?source_id='+id:'/rules?source_id='+id+'#rules',
      rule_id:preview.rule_id||null});
}
export function decorateSourceWorkflows(db,transactions){
  let context;return decorateSourceReviews(db,transactions).map(row=>{
    if(canBookDate(db,row.occurred_on))context??=workflowContext(db);
    return {...row,workflow:sourceWorkflow(db,row.id,context,row.purchase_projection)};
  });
}

export function bookkeepingWorkspace(db,input){const state=bookkeepingState(db,input),sources=decorateSourceWorkflows(db,state.sources);return {...state,sources,candidate_count:sources.filter(r=>r.workflow.state==='ready').length};}
