const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
const date=value=>String(value??'').replaceAll('-','/');
export function formatJst(value){
  if(!value)return '日時不明';
  const raw=String(value).trim(),iso=/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(raw)?raw.replace(' ','T')+'Z':raw;
  const instant=new Date(iso);if(!Number.isFinite(instant.getTime()))return '日時不明';
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(instant).replaceAll('-','/');
}
export const historyActions={create:'登録',update:'変更',void:'取消',delete:'削除',import:'取込',import_moneyforward:'MFから取込',sync_moneyforward_update:'MFの訂正を反映',sync_moneyforward_removed:'MFで削除された仕訳を取消',sync_moneyforward_restore:'MFで復元された仕訳を反映',balance_correction:'残高の補正仕訳を登録',reclassify:'補助科目・配分を修正',save:'設定を保存',same:'同じ明細として照合',separate:'別の明細として追加',link:'購入内容を関連付け',auto_link:'購入内容を自動で関連付け',unlink:'購入内容の関連付けを解除',data_review:'取込設定を整理'};
const entities={journal_entry:'仕訳',journal_line_revision:'仕訳の補助科目',asset:'固定資産',allocation:'家事按分',reconciliation_case:'残高の確認事項',journal_rule:'自動仕訳ルール',account_binding:'取込口座の対応',rule_connection:'MF連携口座',rule_review:'自動仕訳ルールの確認',source_account_review:'取込口座の確認',me_purchase:'明細と購入内容',me_reconciliation:'明細の重複照合'};
const labels={occurred_on:'取引日',description:'摘要',status:'状態',account_id:'勘定科目',account:'勘定科目',sub_account_key:'補助科目',sub_account_name:'補助科目',debit_yen:'借方',credit_yen:'貸方',tax_code:'税区分',invoice_class:'インボイス区分',memo:'行の摘要',name:'名称',year:'対象年',asset_key:'管理番号',acquired_on:'取得日',service_on:'供用開始日',cost_yen:'取得価額',opening_yen:'期首帳簿価額',method:'償却方法',life:'耐用年数',rate_ppm:'償却率',months:'償却月数',residual_yen:'残存価額',depreciation_yen:'減価償却費',business_bps:'事業利用割合',rounding:'端数処理',basis:'計算の根拠',sub_scope:'対象の補助科目',reason:'変更理由',title:'確認事項',data_json:'確認内容',enabled:'ルールの有効化',priority:'優先順位',text:'摘要の照合文字',match_type:'照合方法',direction:'入出金の方向',min_yen:'金額の下限',max_yen:'金額の上限',source_key:'取込口座',connection_key:'MF連携口座',fallback:'補助ルールとして使用',tags:'タグ',description_aliases:'照合できる別表記',rule_id:'ルール番号',reviewed_version:'確認した版',block_auto:'自動仕訳を保留',inserted:'取込件数',needs_conversion:'再設定が必要な件数',all_disabled:'取込ルールを無効で保存',moneytree_id:'対応するMoneytree明細',origin:'関連付け方法',total_before_yen:'関連付け前の集計額',total_after_yen:'関連付け後の集計額'};
const ignored=new Set(['id','key','version','created_at','updated_at','source_file_id','request_key','request_sha256','source_snapshot_id','source_sha256','evidence','link','reason']);
const stable=value=>value==null||value===''||Array.isArray(value)&&!value.length?'null':JSON.stringify(value&&typeof value==='object'?Array.isArray(value)?value.map(v=>JSON.parse(stable(v))):Object.fromEntries(Object.keys(value).sort().map(k=>[k,JSON.parse(stable(value[k]??null))])):value??null);
const parse=value=>{try{return value==null?null:typeof value==='string'?JSON.parse(value):value;}catch{return null;}};
const nameOf=(collection,id)=>collection instanceof Map?collection.get(id)||collection.get(String(id)):collection?.find?.(item=>item.id===id)?.name;
function text(value,key,context){
  if(value==null||value==='')return 'なし';
  if(key==='data_json'){
    const data=parse(value);if(data&&typeof data==='object')return [data.summary,...(data.checks||[]),...(data.tables||[]).map(table=>[table.title,(table.headers||[]).join(' / '),...(table.rows||[]).map(row=>row.join(' / '))].filter(Boolean).join('\n')),...(data.evidence||[]).map(source=>'資料：'+(source.name||source.file_id||'保存資料'))].filter(Boolean).join('\n')||'確認内容を更新（詳細は原記録を参照）';
  }
  if(key==='account_id')return nameOf(context.accounts,value)||'科目ID '+value;
  if(key==='tax_code')return nameOf(context.taxes,value)||({OUT_OF_SCOPE:'対象外',EXEMPT:'非課税',TAXABLE_10:'課税10％',TAXABLE_8:'軽減8％'}[value])||value;
  if(key==='invoice_class')return ({NONE:'対象外',INVOICE_KIND_NOT_TARGET:'対象外',QUALIFIED:'適格請求書',INVOICE_KIND_QUALIFIED:'適格請求書',INVOICE_KIND_QUALIFIED_INVOICE:'適格請求書',UNKNOWN:'未確認'}[value])||value;
  if(key==='business_bps')return (value/100)+'％';
  if(key==='rate_ppm')return String(value/1e6);
  if(key.endsWith('_yen')||key==='amount_yen')return yen(value);
  if(['occurred_on','acquired_on','service_on'].includes(key))return date(value);
  if(key==='source_key'){const keyParts=parse(value);return Array.isArray(keyParts)?keyParts[2]||keyParts[1]||value:value;}
  if(typeof value==='boolean'||['enabled','fallback','block_auto','all_disabled'].includes(key))return value?'する':'しない';
  if(key==='months')return value+'か月';if(key==='life')return value+'年';
  const choices={side:{debit:'借方',credit:'貸方'},amount_type:{remainder:'貸借を合わせる残額',source:'元明細額',fixed:'固定金額'},status:{posted:'確定',draft:'下書き',void:'取消',open:'確認中',confirmed:'確認済み',resolved:'解決',pending:'保留',duplicate:'重複',legacy:'旧設定',manual:'手動で確認・設定',ready:'準備済み',source_review:'取込明細の確認待ち',tax_review:'税区分の確認待ち',unverified:'未確認',ambiguous:'口座の判別待ち',payment_reconciliation:'引落・購入の照合待ち',verified:'確認済み'},method:{straight:'定額法',declining:'定率法',immediate:'一括経費'},rounding:{round:'四捨五入',floor:'切捨て',ceil:'切上げ'},sub_scope:{all:'すべて'},match_type:{exact:'完全一致',contains:'含む',prefix:'前方一致',starts_with:'前方一致'},direction:{expense:'出金',income:'入金',both:'両方'},origin:{auto:'自動',manual:'手動'}};
  if(choices[key]?.[value])return choices[key][value];
  if(Array.isArray(value))return value.map(v=>typeof v==='object'?Object.entries(v).filter(([k])=>!ignored.has(k)).map(([k,v])=>(labels[k]||'保存項目')+'：'+text(v,k,context)).join('、'):String(v)).join(' / ');
  if(typeof value==='object')return Object.entries(value).filter(([k])=>!ignored.has(k)).map(([k,v])=>(labels[k]||'保存項目')+'：'+text(v,k,context)).join('、');
  return String(value);
}
function differences(before,after,context,prefix=''){
  const changes=[];
  for(const key of new Set([...Object.keys(Array.isArray(before)?{}:before||{}),...Object.keys(Array.isArray(after)?{}:after||{})])){
    if(ignored.has(key)||key==='lines'||key==='allocations'||stable(before?.[key])===stable(after?.[key]))continue;
    changes.push({field:prefix+(labels[key]||'その他の保存項目'),before:text(before?.[key],key,context),after:text(after?.[key],key,context),key});
  }
  const beforeLines=Array.isArray(before)?before:before?.lines||before?.allocations||[],afterLines=Array.isArray(after)?after:after?.lines||after?.allocations||[];
  for(let i=0;i<Math.max(beforeLines.length,afterLines.length);i++){
    const fields=['account_id','sub_account_name','debit_yen','credit_yen','tax_code','invoice_class','memo','side','amount_type','amount_yen'];
    for(const key of fields)if(stable(beforeLines[i]?.[key])!==stable(afterLines[i]?.[key]))changes.push({field:(i+1)+'行目・'+(labels[key]||({side:'貸借',amount_type:'金額の決め方'}[key])||'保存項目'),before:text(beforeLines[i]?.[key],key,context),after:text(afterLines[i]?.[key],key,context),key});
  }
  return changes;
}
export function presentHistory(row,context={}){
  const before=parse(row.before_json),after=parse(row.after_json),value=after||before||{},entity=entities[row.entity_type]||'登録内容',changes=differences(before,after,context),entryDate=value.occurred_on||row.entry_date||'',description=value.description??value.name??value.title??row.record_description??'';
  const account=nameOf(context.accounts,value.account_id),target=(row.entity_type==='journal_entry'||row.entity_type==='journal_line_revision'?row.record_label:null)||value.name||value.title||account||row.record_label||text(value.source_key,'source_key',context);
  const sourceName=['account_binding','source_account_review'].includes(row.entity_type)&&value.source_key?text(value.source_key,'source_key',context):null;const targetLabel=sourceName||(target&&target!=='なし'?target:entity+' #'+(value.rule_id||row.entity_id));
  const amount=Array.isArray(value.lines)?value.lines.reduce((n,line)=>n+Number(line.debit_yen||0),0):value.cost_yen??null;
  const operation=historyActions[row.action]||'記録された操作';
  if(row.before_json&&before===null)for(const change of changes)change.before='記録を読み取れません';
  if(row.after_json&&after===null)for(const change of changes)change.after='記録を読み取れません';
  let summary;
  if(row.before_json&&before===null||row.after_json&&after===null)summary='読み取れない原記録があります。詳細で保存内容を確認してください。';
  else if(row.before_json&&changes.length)summary=changes.slice(0,3).map(change=>['description','memo','basis','reason','data_json','description_aliases'].includes(change.key)?change.field+'を変更':change.field+'：'+change.before+' → '+change.after).join(' ／ ')+(changes.length>3?' ／ ほか'+(changes.length-3)+'項目':'');
  else if(value.lines?.length)summary=value.lines.map(line=>`${line.debit_yen?'借方':'貸方'} ${text(line.account_id,'account_id',context)} ${yen(line.debit_yen||line.credit_yen||0)}`).join(' ／ ');
  else if(row.entity_type==='allocation')summary='事業利用 '+text(value.business_bps,'business_bps',context)+' ／ 補助科目 '+text(value.sub_scope,'sub_scope',context);
  else if(row.entity_type==='asset')summary='取得価額 '+text(value.cost_yen,'cost_yen',context)+' ／ 供用開始日 '+text(value.service_on,'service_on',context);
  else if(row.entity_type==='me_purchase'){
    const linked=value.link||value;summary=(row.action==='unlink'?'購入内容との関連付けを解除':'Moneytree明細 #'+linked.moneytree_id+' に購入内容を関連付け')+(value.total_before_yen!=null&&value.total_after_yen!=null?value.total_before_yen===value.total_after_yen?'。集計額は変更なし':'。集計額 '+yen(value.total_before_yen)+' → '+yen(value.total_after_yen):'');
  }
  else if(row.entity_type==='me_reconciliation'&&value.moneytree_id)summary='Moneytree明細 #'+value.moneytree_id+' と同じ明細として照合';
  else summary=changes.filter(change=>change.key!=='reason').slice(0,3).map(change=>change.field+'：'+change.after).join(' ／ ')||operation;
  return {...row,recorded_jst:formatJst(row.changed_at||row.created_at),operation_label:operation,entity_label:entity,target_label:targetLabel,entry_date:entryDate,description,amount_yen:amount,summary,changes,reason:value.reason||row.reason||'',original_valid:(!row.before_json||before!==null)&&(!row.after_json||after!==null)};
}
export function groupHistory(rows){
  const groups=new Map(),output=[];
  for(const row of rows){
    const bulk=['import_moneyforward','import','data_review'].includes(row.action)||(row.entity_type==='journal_rule'&&row.action==='save');
    const key=bulk?[row.changed_at,row.entity_type,row.action].join('|'):null;
    if(!key){output.push({kind:'record',...row});continue;}
    let group=groups.get(key);if(!group){group={kind:'group',...row,members:[]};groups.set(key,group);output.push(group);}group.members.push(row);
  }
  return output.map(group=>group.kind==='group'&&group.members.length===1?{kind:'record',...group.members[0]}:group);
}
