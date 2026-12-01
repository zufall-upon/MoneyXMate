// A read-only calculation graph produced from the exact dashboard operands.
// Values are references to the existing projection, never manually maintained
// copies of a particular month's amounts.
import {addDashboardIndicatorEvidence} from './dashboard-indicator-evidence.mjs';
import {addDashboardReviewEvidence} from './dashboard-review-evidence.mjs';
import {addDashboardIncomeEvidence} from './dashboard-income-evidence.mjs';
const sum=rows=>rows.reduce((n,r)=>n+(r.value??0),0);
export function dashboardEvidence(state,input){
  const {budget:b,cash,savings,taxes}=state,nodes={},planPath='/planner'+(state.scenario?'?id='+state.scenario.id:'?year='+input.year),month=state.month;
  const node=(key,title,value,description,rows=[],extra={})=>(nodes[key]={key,title,value,unit:'yen',description,rows,...extra});
  const ref=(key,label,value,note='',extra={})=>({ref:key,label,value,note,...extra});
  const source=(e,note='')=>({source_id:e.source_id,label:e.label||e.original||'元明細',date:e.date,value:e.amount_yen??e.amount,account:e.account,note:[note,e.basis,e.label!==e.original?e.original:''].filter(Boolean).join(' ／ '),kind:e.kind});
  const partId=(key,kind='part')=>kind+':'+key;
  const behavior=p=>p.behavior==='fixed'?'固定費':'変動費';
  node('days-elapsed','今月の経過日数',b.days_elapsed,'表示月の初日から集計日まで。当日を含みます。',[],{unit:'days'});
  node('days-remaining','今月の残り日数',b.days_remaining,'集計日の翌日から月末まで。',[],{unit:'days'});
  for(const p of b.parts){
    const id=partId(p.key),budgetId=partId(p.key,'budget'),actualId=partId(p.key,'actual'),fixedId=partId(p.key,'fixed'),terms=p.budget_terms||{};
    const monthly=terms.months?.length===12,settings=[{label:'登録した月平均予算',value:terms.monthly_yen,note:'保存した試算案の予算設定',workspace_url:planPath+'#budget'},{label:'支払月',text:(terms.months||[]).map(m=>m+'月').join('・')||'未設定',note:monthly?'毎月支払う設定':'月平均から年間額を作り、指定した支払月へ配分'},{label:'支払日・時期',text:(terms.day||'未設定')+'日'+(terms.lag?' ／ '+terms.lag+'か月後に支払う':''),note:[terms.start_date?'開始 '+terms.start_date:'',terms.end_date?'終了 '+terms.end_date:''].filter(Boolean).join(' ／ ')}];
    node(budgetId,p.label+'｜今月の予算',p.budget_yen,'この月に配置された支払予定の合計です。年払いや四半期払いは支払月に配置します。',p.payments?.map(e=>({label:p.label,date:e.date,value:e.amount_yen,note:'登録した予算の支払予定',workspace_url:planPath+'#budget'}))||[],{formula:'今月の支払予定額の合計',settings,workspace_url:planPath+'#budget'});
    node(actualId,p.label+'｜使った額',p.actual_yen,'この予算項目へ一意に対応した明細です。',p.details.map(e=>source(e,behavior(p))),{formula:'対応した明細の支出額の合計（返金は差し引く）'});
    const paidUtility=p.variable_bill&&p.payment_state==='paid',fixedReason=p.payment_state==='budget_used'?'登録予算の額まで実支払を確認しました。請求の完了までは未確認です。':p.payment_state==='needs_review'?'請求額で完了したのか、一部支払なのかが未設定のため算出保留です。':p.behavior!=='fixed'?'変動費のため、固定費として別に確保しません。':paidUtility?'今月の光熱費の引落があり、支払済みです。予算より安かった差額を、未払いとして再び確保しません。':'固定額の支払は、予算から対応した実績を差し引き、残額を確保します。';
    node(fixedId,p.label+'｜残しておく固定費',p.remaining_fixed_yen,fixedReason,[ref(budgetId,'今月の予算',p.budget_yen),ref(actualId,'対応した支払',p.actual_yen,'差し引く',{coefficient:-1})],{formula:p.behavior!=='fixed'?'変動費：固定費としての確保は0円':paidUtility?'今月の引落を支払済みと認識：残り0円':'最大（今月の予算 − 対応した支払、0円）'});
    node(id,p.label,p.budget_yen,behavior(p)+'として集計しています。判定：'+p.behavior_origin,[ref(budgetId,'今月の予算',p.budget_yen),ref(actualId,'使った額',p.actual_yen),ref(fixedId,'残しておく固定費',p.remaining_fixed_yen)],{settings:[{label:'固定費・変動費の扱い',text:behavior(p),note:p.behavior_origin},...settings],workspace_url:planPath+'#budget'});
    nodes[budgetId].links=[{key:id,label:'この項目の予算・実績・残り固定費'},{key:actualId,label:'対応した実支払と元明細'}];
    nodes[actualId].links=[{key:id,label:'予算と固定費・変動費の扱い'}];
  }
  node('budget','今月の予算',b.budget_yen,'保存した予算案のうち、表示月に支払う生活・事業の予算です。積立と税金の取り置きは別枠です。',b.parts.map(p=>ref(partId(p.key,'budget'),p.label,p.budget_yen,behavior(p)+' ／ '+(p.dates.join('・')||'この月の支払予定なし'))),{formula:'各項目の「今月の支払予定」の合計',workspace_url:planPath+'#budget'});
  node('spent','使った額',b.spent_yen,'カードは利用日に数えます。銀行のカード引落、通販の購入内容の写し、振替などは同じ支出へ重ねません。',b.expenses.map(e=>source(e,e.item_key?b.parts.find(p=>p.key===e.item_key)?.label:'予算への分類待ち')),{formula:'集計対象の明細の支出額の合計（返金は差し引く）',links:[{key:'excluded',label:'支出へ加えなかった明細と理由'},{key:'card-usage',label:'カード利用分'},{key:'bank-spending',label:'銀行・現金等の支出分'},{key:'unclassified',label:'予算に未分類の支出'}]});
  node('fixed','残しておく固定費',b.remaining_fixed_yen,'固定費ごとに未払いの予算を確保します。支払済み・一部支払・支払予定なしも、各項目から確認できます。',b.parts.filter(p=>p.behavior==='fixed').map(p=>ref(partId(p.key,'fixed'),p.label,p.remaining_fixed_yen,p.payment_state==='paid'?'支払済み':p.payment_state==='partial'?'一部支払済み':'対応する支払なし')),{formula:'固定費ごとの残額の合計'});
  node('available','通常予算だけの残り（固定費確保後）',b.available_yen,'臨時追加枠を含めずに比較した通常予算との差額です。口座残高や資金不足そのものではありません。',[ref('budget','通常予算',b.budget_yen),ref('spent','使った額',b.spent_yen,'差し引く',{coefficient:-1}),ref('fixed','残しておく固定費',b.remaining_fixed_yen,'差し引く',{coefficient:-1})],{formula:'通常予算 − 使った額 − 残しておく固定費'});
  node('daily','1日に使える目安',b.daily_allowance_yen,'残り予算がマイナスなら、新たに使える目安は0円です。',[ref('available','今月あと使える予算',b.available_yen),ref('days-remaining','残り日数',b.days_remaining,'集計日の翌日から月末まで',{unit:'days'})],{formula:'0円以上の残り予算 ÷ 残り日数（円未満切捨て）'});
  node('variable','変動費とは・今月の対象明細',b.variable_spent_yen,'残りの日の使い方で増減する支出です。食費・外食・日用品などが該当します。この画面では予算設定・項目名から判定し、予算に未分類の支出も変動費として仮に含めています。',b.expenses.filter(e=>e.behavior==='variable').map(e=>source(e,e.item_key?'変動費：'+b.parts.find(p=>p.key===e.item_key)?.label:'分類待ちのため変動費として仮計上')),{formula:'変動費と判定した明細の支出額の合計',links:[{key:'unclassified',label:'分類待ちの支出を確認'},{key:'variable-items',label:'変動費に設定されている予算項目'}]});
  node('variable-items','変動費の予算項目',b.parts.filter(p=>p.behavior==='variable').length,'固定費・変動費は項目の設定を優先し、未設定なら項目名と支払月から判定します。',b.parts.filter(p=>p.behavior==='variable').map(p=>ref(partId(p.key),p.label,p.budget_yen,p.behavior_origin)),{unit:'count',rows_unit:'yen',workspace_url:planPath+'#budget'});
  node('unclassified','予算に未分類の支出',b.unclassified_yen,'予算項目の対応が決まっていなくても、実際の支出なので「使った額」に含めます。ペース予測では変動費へ仮計上します。',b.expenses.filter(e=>!e.item_key).map(e=>source(e,'分類待ち')),{formula:'予算項目を一意に決められなかった明細の支出額の合計'});
  node('card-usage','カード利用日に数えた支出',b.card_usage_yen,'カードの利用日で支出へ計上した分です。銀行の引落時には、同じ支出をもう一度加えません。',b.expenses.filter(e=>e.kind==='card').map(e=>source(e)));
  node('bank-spending','銀行・現金等で数えた支出',b.bank_spending_yen,'銀行・現金・デビット等の支出で、積立や税金、振替、カード引落との重複を除いた分です。',b.expenses.filter(e=>e.kind==='bank').map(e=>source(e)));
  node('excluded','使った額へ加えない明細',b.excluded.length,'集計対象外の理由と、元明細の入出金額を示します。下の金額の合計を「使った額」には加えません。',b.excluded.map(e=>source(e,e.reason)),{unit:'count',rows_unit:'yen'});
  node('pace-variable','今のペースで今後使う変動費',b.pace.future_variable_yen,'固定費は日割りで増やしません。変動費だけを、これまでの実績ペースで残りの日数へ延長した目安です。',[ref('variable','今月の変動費',b.variable_spent_yen),ref('days-elapsed','経過日数',b.days_elapsed,'当日を含む',{unit:'days'}),ref('days-remaining','残り日数',b.days_remaining,'翌日から月末まで',{unit:'days'})],{formula:b.days_elapsed?'最大（今月の変動費 ÷ 経過日数 × 残り日数、0円）を四捨五入':'実績がまだないため、0円以上の残り予算を使用'});
  node('within-variable','残り予算を守る場合の追加の変動費',b.within_budget.future_variable_yen,'残り予算がマイナスなら、ここから変動費を使わない（追加0円）という条件です。既に使った額や、残す固定費は消えません。',[ref('available','今月あと使える予算',b.available_yen)],{formula:'最大（今月あと使える予算、0円）',links:[{key:'variable',label:'変動費の対象と元明細'}]});
  for(const [key,estimate] of [['pace',b.pace],['within',b.within_budget]]){
    node(key+'-spending',(key==='pace'?'今のペース':'残り予算を守る条件')+'｜月末の支出見込み',estimate.spending_yen,'今月の実績に、残す固定費と、条件ごとの追加の変動費を加えた見込みです。',[ref('spent','使った額',b.spent_yen),ref('fixed','残しておく固定費',b.remaining_fixed_yen),ref(key==='pace'?'pace-variable':'within-variable','これから使う変動費',estimate.future_variable_yen)],{formula:'使った額 ＋ 残しておく固定費 ＋ これから使う変動費'});
    node(key+'-budget',(key==='pace'?'今のペース':'残り予算を守る条件')+'｜月末の予算の残り',estimate.budget_remaining_yen,'マイナスは予算超過です。ホームの「予算超過」はその絶対額を表示します。',[ref('budget','今月の予算',b.budget_yen),ref(key+'-spending','月末の支出見込み',estimate.spending_yen,'差し引く',{coefficient:-1})],{formula:'今月の予算 − 月末の支出見込み'});
  }
  const savingRows=b.cash_events.filter(e=>e.kind==='savings'&&e.date.startsWith(month)).map(e=>source({...e,amount_yen:-e.amount},'積立の支払：生活費と別枠'));
  node('savings-actual','積立｜支払済み',savings.actual_yen,'積立と判定した今月の支払です。予算の消費支出と分けています。',savingRows,{formula:'今月の積立支払の合計'});
  node('savings-planned','積立｜今月の予定',savings.planned_yen,'登録した積立の支払予定です。',savings.parts.map(p=>ref('saving:'+p.id+':planned',p.label,p.planned_yen)),{workspace_url:planPath+'#budget'});
  node('savings-remaining','積立｜これから支払う額',savings.remaining_yen,'各積立の予定から、対応した実支払を差し引いた残額です。',savings.parts.map(p=>ref('saving:'+p.id,p.label,p.remaining_yen)),{formula:'各積立の 最大（予定 − 対応した支払、0円）の合計'});
  for(const p of savings.parts){const id='saving:'+p.id;
    node(id+':planned',p.label+'｜今月の予定',p.planned_yen,'保存した予算の支払予定です。',[{label:'今月の積立予定',date:p.date,value:p.planned_yen,workspace_url:planPath+'#budget'}],{workspace_url:planPath+'#budget'});
    node(id+':actual',p.label+'｜対応した支払',p.actual_yen,'この積立予定に一意に対応した明細です。',p.details.map(e=>source(e,'支払済み')));
    node(id,p.label+'｜残りの支払予定',p.remaining_yen,'今月の積立予定と対応した支払です。',[ref(id+':planned','今月の予定',p.planned_yen),ref(id+':actual','対応した実支払',p.actual_yen,'差し引く',{coefficient:-1})],{formula:'最大（予定 − 対応した実支払、0円）',workspace_url:planPath+'#budget'});
  }
  node('tax-shortage','税金｜追加で準備する額',taxes.shortage_yen,'保存した概算と入力済みの支払額・確保額を使います。申告税額の確定ではありません。',taxes.items.map(t=>ref('tax:'+t.key,t.label,t.shortage_yen,'支払予定 '+t.date)),{formula:'各税金の 最大（必要額 − 支払済み − 確保済み、0円）の合計',workspace_url:planPath+'#tax'});
  node('tax-secured','税金｜確保済み',taxes.secured_yen,'税金の準備として登録した確保額です。口座残高の内訳であり、確保しただけで預金を減らしません。',taxes.items.map(t=>ref('tax:'+t.key+':secured',t.label,t.secured_yen)),{workspace_url:planPath+'#tax'});
  for(const t of taxes.items){const fund=input.tax_funds.find(f=>f.key===t.key),id='tax:'+t.key;
    node(id+':needed',t.label+'｜必要額',t.needed_yen,'必要額の空欄は同じ対象年の保存した概算を使用します。',[{label:'必要額',value:t.needed_yen,note:fund?.amount!=null?'入力した必要額':'保存した税額概算',workspace_url:planPath+'#tax'}],{workspace_url:planPath+'#tax'});
    node(id+':paid',t.label+'｜支払済み',fund?.paid??null,'支払済みとして登録した金額です。',[{label:'支払済みの登録額',value:fund?.paid??null,workspace_url:planPath+'#tax'}],{workspace_url:planPath+'#tax'});
    node(id+':secured',t.label+'｜確保済み',t.secured_yen,'口座内で税金の準備に回した登録額です。納付済み額とは分けています。',[{label:'確保済みの登録額',value:t.secured_yen,workspace_url:planPath+'#tax'}],{workspace_url:planPath+'#tax'});
    node(id+':payment',t.label+'｜残りの納付予定額',t.payment_yen,'確保済み額も、納付時には口座から支払います。追加で準備する額とは別の値です。',[ref(id+':needed','必要額',t.needed_yen),ref(id+':paid','支払済み',fund?.paid??null,'差し引く',{coefficient:-1})],{formula:'最大（必要額 − 支払済み、0円）',workspace_url:planPath+'#tax'});
    node(id,t.label+'｜追加で準備する額',t.shortage_yen,'支払済み・確保済みを除いて、これから追加で準備する金額です。',[ref(id+':needed','必要額',t.needed_yen),ref(id+':paid','支払済み',fund?.paid??null,'差し引く',{coefficient:-1}),ref(id+':secured','確保済み',t.secured_yen,'差し引く',{coefficient:-1})],{formula:'最大（必要額 − 支払済み − 確保済み、0円）',workspace_url:planPath+'#tax'});
  }
  const c=cash.components||{},bankParts=c.fixed_bank_parts||[],cardParts=c.fixed_card_parts||[];
  node('cash-receipts','ここから月末までの入金予定',sum((c.receipts||[]).map(r=>({value:r.amount_yen}))),cash.receivables_unresolved?'売掛金・見込み・入金の照合待ちがあるため、資金見通しは保留しています。':'売上の発生月ではなく、登録した入金予定日で数えています。',(c.receipts||[]).map(r=>({label:r.label,date:r.date,value:r.amount_yen,note:r.note,workspace_url:r.id?.startsWith('family-')?planPath+'#budget':r.document_key?'/receivables?year='+input.year+'&document='+encodeURIComponent(r.document_key):'/planner'+(r.source_scenario_id?'?id='+r.source_scenario_id:state.scenario?'?id='+state.scenario.id:'?year='+input.year)+'#sales'})));
  node('cash-manual','追加の入出金予定',sum((c.manual||[]).map(r=>({value:r.amount_yen}))), '確認済みの登録予定から、口座間振替を除いた増減です。',(c.manual||[]).map(r=>({label:r.label,date:r.date,value:r.amount_yen,workspace_url:planPath+'#balance'})),{workspace_url:planPath+'#balance'});
  node('cash-fixed','月末までに口座から支払う固定費',sum(bankParts.map(p=>({value:p.remaining_fixed_yen}))), '残す固定費のうち、銀行・現金払いとして扱う分です。カード側の未払いを口座引落として重ねません。',bankParts.map(p=>ref(partId(p.key,'fixed'),p.label,p.remaining_fixed_yen)),{links:[{key:'cash-card-fixed',label:'口座引落へ重ねていないカード側の固定費'}]});
  node('cash-card-fixed','口座引落へ重ねないカード側の固定費',sum(cardParts.map(p=>({value:p.remaining_fixed_yen}))), '予算では確保し、口座の見通しでは引落予定日が未確認のため別扱いです。',cardParts.map(p=>ref(partId(p.key,'fixed'),p.label,p.remaining_fixed_yen)));
  node('cash-taxes','ここから月末までの納税予定',sum((c.taxes||[]).map(t=>({value:t.payment_yen}))), '予定日が集計日より後・月末までの税金です。追加の入出金予定に同じ税金があれば、重ねません。',(c.taxes||[]).map(t=>ref('tax:'+t.key+':payment',t.label,t.payment_yen,'支払予定 '+t.date)));
  node('opening-balance','見通しの出発点の口座残高',cash.observed_balance_yen,cash.confirmed?'確認済みの開始残高に、その日以降の実入出金を加えます。':'開始残高が未確認のため、口座残高の総額は表示していません。', [...(c.balances||[]).map(r=>({label:r.label,date:r.date,value:r.amount,note:'登録した開始残高',workspace_url:planPath+'#balance'})),...(c.observed||[]).map(e=>source(e,'開始残高の日以降の実入出金'))],{workspace_url:planPath+'#balance'});
  for(const [key,estimate,variableKey] of [['pace',cash.pace,'pace-variable'],['within',cash.within_budget,'within-variable']]){
    node(key+'-cash',(key==='pace'?'今のペース':'残り予算を守る条件')+'｜ここから月末の入出金差',estimate.change_yen,'口座残高そのものではなく、集計日より後の予定による増減です。変動費は当月中に支払うという仮定です。',[ref('cash-receipts','入金予定',nodes['cash-receipts'].value),ref('cash-manual','追加の入出金予定',nodes['cash-manual'].value),ref('cash-fixed','口座から支払う固定費',nodes['cash-fixed'].value,'差し引く',{coefficient:-1}),ref('savings-remaining','積立の残り',savings.remaining_yen,'差し引く',{coefficient:-1}),ref('cash-taxes','納税予定',nodes['cash-taxes'].value,'差し引く',{coefficient:-1}),ref(variableKey,'これから支払う変動費',nodes[variableKey].value,'差し引く',{coefficient:-1})],{formula:'入金予定 ＋ 追加入出金 − 口座払いの固定費 − 積立の残り − 納税予定 − 追加の変動費',notice:cash.receivables_unresolved?'売掛金の照合待ちがあるため、金額の確定を保留しています。':cash.card_due_unconfirmed?'カードの引落日が未確認の分があります。予算の支出額と口座の増減は同じにはなりません。':''});
    node(key+'-balance',(key==='pace'?'今のペース':'残り予算を守る条件')+'｜月末の口座残高',estimate.balance_yen,'確認した開始残高と実入出金、これからの予定を使用します。',[ref('opening-balance','見通しの出発点',cash.observed_balance_yen),ref(key+'-cash','ここから月末の入出金差',estimate.change_yen)],{formula:'見通しの出発点の口座残高 ＋ ここから月末の入出金差'});
  }
  const ar=state.receivables?.year_end;
  node('receivables','年末の売掛見込み',ar?.total_yen??0,'当年の売上と入金月を分離した年末の見込みです。見込みから実際の売掛金への対応・消込は売掛金管理で確認できます。',(ar?.items||[]).map(r=>({label:r.label,date:r.sales_month,value:r.gross_yen,note:'入金予定 '+r.receipt_date+(r.receipt_precision==='month'?'（月内・日付未定）':''),workspace_url:r.document_key?'/receivables?year='+input.year+'&document='+encodeURIComponent(r.document_key):planPath+'#sales'})),{workspace_url:'/receivables?year='+input.year});
  for(const r of state.agenda){const fixed=r.type==='fixed'?b.parts.find(p=>'fixed-'+p.key===r.id):null,saving=r.type==='saving'?savings.parts.find(p=>p.id===r.id):null,target=fixed?partId(fixed.key,'fixed'):saving?'saving:'+saving.id:r.type==='tax'?'tax:'+r.key+':payment':null;
    node('event:'+r.id,r.label,r.amount_yen,r.note||'登録された予定・対応が必要な項目です。',target?[ref(target,'予定額の根拠',nodes[target]?.value,'予定一覧の出金はマイナスで表示',{coefficient:-1})]:r.source_id?[{source_id:r.source_id,label:r.label,date:r.source_date||r.date,value:r.amount_yen,note:r.note}]:[{label:r.label,date:r.date,value:r.amount_yen,note:r.date_precision==='month'?'月内・日付未定':r.date_kind==='suggested'?'対応の目安の日付':'登録した予定日',workspace_url:r.action==='receivable'||r.document_key?'/receivables?year='+input.year:planPath+(r.id.startsWith('family-')?'#budget':r.type==='receipt'?'#sales':'#balance')}]);
  }
  node('agenda-tasks','対応が必要な作業',state.task_count,'口座・重複・仕訳・売掛金など、現在のデータから判定した作業です。',state.agenda.filter(r=>r.type==='task').map(r=>ref('event:'+r.id,r.label,r.amount_yen,r.note)),{unit:'count',rows_unit:'yen'});
  node('agenda-schedules','これからの予定',state.agenda.length-state.task_count,'保存した予算・入金予定・納税予定から組み立てた予定です。',state.agenda.filter(r=>r.type!=='task').map(r=>ref('event:'+r.id,r.label,r.amount_yen,r.date)),{unit:'count',rows_unit:'yen'});
  addDashboardIndicatorEvidence(nodes,state);
  addDashboardReviewEvidence(nodes,state);
  addDashboardIncomeEvidence(nodes,state);
  return {schema_version:1,month,as_of:state.as_of,revision:state.revision,scenario:state.scenario,nodes};
}
