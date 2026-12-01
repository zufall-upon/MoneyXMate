import {cashAccountKind} from './cash-account-kind.mjs';
import {createHash} from 'node:crypto';
import {incomeRuleEvidence} from './journal-rules.mjs';
import {classifyInvestmentReceipt} from './investment-receipts.mjs';
const sum=rows=>rows.reduce((n,r)=>n+r,0),norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s/g,'');
export const incomeSourceHash=r=>createHash('sha256').update(JSON.stringify([r.id,r.source,r.source_account,r.external_id,r.occurred_on,r.amount_yen,r.description,r.payload_json])).digest('hex');
const kinds={sales:'売上の入金',insurance:'保険金・給付金',temporary:'臨時収入',rebate:'キャッシュバック・利息',family:'家族からの入金',other:'内訳未確認の入金'};
export function dashboardIncome(db,state,input,sources,evidence){
  const rows=[],excluded=[],expenseIDs=new Set(state.budget.expenses.map(e=>e.source_id)),get=db.prepare('SELECT * FROM source_transactions WHERE id=?');
  const receiptIDs=new Set((input.actual_receipts||[]).map(r=>r.source_id).filter(Boolean));for(const r of state.receivables?.receipts||[])if(r.valid)for(const id of r.source_ids||[])receiptIDs.add(id);
  const capitalWithdrawals=new Set((state.investments?.capital?.portfolios||[]).flatMap(p=>[...p.withdrawals,...p.excluded_before_reset.filter(r=>r.kind==='withdrawal')]).map(r=>r.source_id));
  for(const s of sources.filter(r=>r.amount_yen>0&&r.occurred_on.startsWith(state.month)&&r.occurred_on<=state.as_of)){
    const e=evidence.get(s.id),raw=get.get(s.id),text=norm([s.description,e?.memo,...(e?.records||[]).map(r=>r.category)].join(' ')),peers=sources.filter(r=>r.id!==s.id&&r.occurred_on===s.occurred_on&&r.amount_yen===-s.amount_yen),row={source_id:s.id,date:s.occurred_on,label:e?.memo&&!/^\d+\s*[/／]\s*\d+$/.test(e.memo)?e.memo:s.description,original:s.description,account:s.account_display||s.source_account,amount_yen:s.amount_yen,source_sha256:incomeSourceHash(raw)};
    const exclude=reason=>excluded.push({...row,reason});
    if(!s.included_in_total||s.source_transfer||['pending','changed'].includes(s.remote_state)||s.status==='ignored'){exclude('振替・集計対象外・照合待ち');continue;}
    const investment=(state.investment_receipts?.all||[]).find(r=>r.source_id===s.id)||classifyInvestmentReceipt(s,e);
    if(investment){exclude(investment.reason);continue;}
    if(expenseIDs.has(s.id)){exclude('返金として支出から差引済み。入金へ重ねない');continue;}
    if(['marketplace','credit'].includes(cashAccountKind(s))){exclude('通販原本・カード側の入金を銀行入金へ重ねない');continue;}
    if(/口座間|振替|期首残高|開始残高|前期繰越|繰越残高|元入金|借入金|融資/.test(text)||peers.length===1&&/振替|口座間/.test(peers[0].category||'')){exclude('口座間振替・開始残高・借入などの資金移動');continue;}
    if(capitalWithdrawals.has(s.id)||/投資信託受取金|投信購入取消|^解約|償還|担定元利金|担定満期/.test(text)){exclude('投資・預金の回収。生活・事業の収入へ含めない');continue;}
    const rule=incomeRuleEvidence(db,s.id);if(rule?.credits.some(r=>/借入金|元入金|資本金|普通預金|貯蓄預金|当座預金/.test(r.name))){exclude('一致ルールが示す借入・口座移動');continue;}
    let kind,basis;
    const receiptProof=e?.semantic_tags?.find(t=>t.tag==='売上の入金'&&t.journal_ids?.length);
    if(receiptProof){kind='sales';basis=receiptProof.basis;}
    else if(/保険金|給付金|保険.*受取/.test(text)){kind='insurance';basis='入金原本の保険金・給付金の記載、または照合済みの保険関連メモ';}
    else if(receiptIDs.has(s.id)||/事業・副業|売上|売掛金/.test(text)||rule?.credits.some(r=>r.name==='売掛金'||r.kind==='revenue'&&/売上/.test(r.name))){kind='sales';basis=receiptIDs.has(s.id)?'保存済みの実入金・売掛回収と同じ明細':rule?.basis||'取得元の事業収入の分類';}
    else if(/キャッシュバック|デビ[ッツ]トcb|デビ[ッツ]トcp|受取利子|利子所得|預金利息/.test(text)){kind='rebate';basis='入金摘要・取得元の還元金または利息の記載';}
    else if(/臨時収入|一時所得|懸賞|当選金|トトトウセンキン/.test(text)){kind='temporary';basis='取得元の一時収入分類・摘要';}
    else if(/家族|生活費受取|仕送り/.test(text)){kind='family';basis='取得元の家族からの入金の記載';}
    else {kind='other';basis='実際の入金。収入の内訳は未確認';}
    const alias_hashes={};for(const id of new Set([s.id,...(e?.records||[]).map(r=>r.id)])){const own=get.get(id);if(own&&own.occurred_on===s.occurred_on&&own.amount_yen===s.amount_yen)alias_hashes[id]=incomeSourceHash(own);}
    rows.push({...row,alias_hashes,kind,kind_label:kinds[kind],basis,rule_id:rule?.rule_id||null,eligible_extra:['insurance','temporary','rebate'].includes(kind)});
  }
  const parts=Object.entries(kinds).map(([kind,label])=>({kind,label,amount_yen:sum(rows.filter(r=>r.kind===kind).map(r=>r.amount_yen)),rows:rows.filter(r=>r.kind===kind)}));
  return {rows,parts,total_yen:sum(rows.map(r=>r.amount_yen)),temporary_yen:sum(rows.filter(r=>['insurance','temporary'].includes(r.kind)).map(r=>r.amount_yen)),unknown_yen:sum(rows.filter(r=>r.kind==='other').map(r=>r.amount_yen)),excluded};
}
