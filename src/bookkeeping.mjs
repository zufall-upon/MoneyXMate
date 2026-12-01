import {bookkeepingStart,canBookDate,japanToday} from './application-settings.mjs';
import {createHash} from 'node:crypto';
import {postEntry} from './db.mjs';
import {isCalendarDate} from './mcp-history.mjs';
import {closingOptions} from './closing.mjs';
import {remoteSourceContext,syncRemoteProjection} from './remote-projection.mjs';
import {purchaseLink} from './me-purchases.mjs';
import {guardReceivableJournal} from './receivable-state.mjs';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const sourceKey=row=>JSON.stringify([row.source,row.source_account,row.source_account_label||row.source_account]);
export const sourceHash=row=>digest([row.id,row.source,row.source_account,row.source_account_label,row.occurred_on,row.description,row.amount_yen,row.payload_json]);
export function snapshotObject(value){
  if(value.structuredContent)return value.structuredContent;
  if(value.content)return JSON.parse(value.content.filter(item=>item.type==='text').map(item=>item.text).join('\n'));
  return value;
}
export function masterRows(db,method,key){
  const rows=db.prepare('SELECT scope,payload_json FROM mcp_snapshots WHERE provider=? AND method=? ORDER BY id').all('moneyforward',method);
  return rows.flatMap(row=>(snapshotObject(JSON.parse(row.payload_json))[key]||[]).map(item=>({...item,office_code:row.scope})));
}
export function bookkeepingOptions(db){
  const {accounts,subAccounts}=closingOptions(db);
  const mapping=db.prepare('SELECT * FROM moneyforward_accounts').all();
  for(const sub of masterRows(db,'mfc_ca_getSubAccounts','sub_accounts')){
    const account=mapping.find(row=>row.office_code===sub.office_code&&row.external_id===sub.account_id);
    if(account)subAccounts.push({account_id:account.account_id,key:'id:'+sub.id,name:sub.name});
  }
  const taxes=[{code:'OUT_OF_SCOPE',name:'対象外',available:true},{code:'UNSPECIFIED',name:'未選択（確定前に選択）',available:false},
    ...masterRows(db,'mfc_ca_getTaxes','taxes').map(row=>({code:'MF:'+row.id,name:row.name,available:row.available!==false,
      review_required:row.tax_rate===0.08&&!row.name.includes('軽')}))];
  const connections=masterRows(db,'mfc_ca_getConnectedAccounts','connected_accounts').flatMap(row=>{
    const items=row.connected_sub_accounts?.length?row.connected_sub_accounts:[row];
    return items.map(sub=>({key:JSON.stringify([row.id,sub===row?null:sub.id]),name:row.name+(sub===row?'':' / '+sub.name),
      account_id:mapping.find(item=>item.office_code===row.office_code&&item.external_id===sub.account_id)?.account_id,
      sub_account_key:sub.sub_account_id?'id:'+sub.sub_account_id:null,category:row.service_category_code}));
  });
  connections.push(...db.prepare('SELECT key,name,account_id,sub_account_key FROM historical_rule_connections').all().map(row=>({...row,historical:true})));
  const sources=db.prepare(`SELECT DISTINCT source,source_account,source_account_label FROM source_transactions ORDER BY source,source_account,source_account_label`).all()
    .map(row=>({key:sourceKey(row),label:(row.source_account_label||row.source_account)+' / '+row.source+' / '+row.source_account}));
  const unique=(rows,key)=>[...new Map(rows.map(row=>[key(row),row])).values()];
  return {edit_from:bookkeepingStart(db),accounts:accounts.filter(row=>row.active),subAccounts:unique(subAccounts,row=>row.account_id+':'+row.key),
    taxes:unique(taxes,row=>row.code),connections:unique(connections,row=>row.key),sources:unique(sources,row=>row.key),
    bindings:db.prepare('SELECT * FROM transaction_account_bindings').all(),
    sourceReviews:db.prepare('SELECT * FROM source_account_reviews').all().map(row=>({...row,evidence:JSON.parse(row.evidence_json)})),
    invoices:[{code:'INVOICE_KIND_NOT_TARGET',name:'対象外'},{code:'INVOICE_KIND_QUALIFIED',name:'適格'},
      {code:'INVOICE_KIND_NOT_QUALIFIED',name:'適格以外'},{code:'NONE',name:'区分なし'},
      ...db.prepare('SELECT DISTINCT invoice_class code,invoice_class name FROM journal_lines').all()].filter((row,index,all)=>all.findIndex(x=>x.code===row.code)===index)};
}
export function editableDate(date,db){
  if(!db||!bookkeepingStart(db))throw new Error('初期設定で記帳の開始日を指定してください');
  if(!isCalendarDate(date)||!canBookDate(db,date)||date>'2200-12-31')throw new Error('日常記帳は設定した開始日 '+bookkeepingStart(db)+' 以降の日付を指定してください');
  return date;
}
export function natural(value,label,{zero=false}={}){
  if(!/^\d+$/.test(String(value))||!Number.isSafeInteger(Number(value))||Number(value)<(zero?0:1)||Number(value)>999_999_999_999)throw new Error(label+'は円単位の整数で入力してください');
  return Number(value);
}
export function cleanText(value,label,max=500){
  const text=String(value??'').trim();if(!text||text.length>max)throw new Error(label+'を'+max+'文字以内で入力してください');return text;
}
export function normalizeTags(value=[]){
  if(!Array.isArray(value)||value.length>100)throw new Error('タグは100件以内で指定してください');
  return [...new Set(value.map(tag=>cleanText(tag,'タグ',100)))];
}
export function normalizeLine(db,line,{posted=false,template=false,options=bookkeepingOptions(db)}={}){
  const account=options.accounts.find(row=>row.id===Number(line.account_id));if(!account)throw new Error('有効な勘定科目を選択してください');
  const sub=line.sub_account_key?options.subAccounts.find(row=>row.account_id===account.id&&row.key===line.sub_account_key):null;
  if(line.sub_account_key&&!sub)throw new Error('補助科目が勘定科目と一致しません');
  const tax=options.taxes.find(row=>row.code===line.tax_code);if(!tax)throw new Error('税区分を選択してください');
  if(posted&&!tax.available)throw new Error('未選択・旧税区分は確定に使えません。税区分を確認してください');
  if(!options.invoices.some(row=>row.code===line.invoice_class))throw new Error('インボイス区分を選択してください');
  const common={account_id:account.id,sub_account_key:sub?.key||null,sub_account_name:sub?.name||null,tax_code:tax.code,invoice_class:line.invoice_class,memo:String(line.memo||'').slice(0,500)};
  if(template){
    if(!['debit','credit'].includes(line.side)||!['source','remainder','fixed'].includes(line.amount_type))throw new Error('ルールの借貸と金額指定を確認してください');
    return {...common,side:line.side,amount_type:line.amount_type,amount_yen:line.amount_type==='fixed'?natural(line.amount_yen,'固定金額'):null};
  }
  const debit=natural(line.debit_yen||0,'借方',{zero:true}),credit=natural(line.credit_yen||0,'貸方',{zero:true});
  if((debit>0)===(credit>0))throw new Error('各行は借方または貸方のどちらか一方に金額を入力してください');
  return {...common,debit_yen:debit,credit_yen:credit};
}
export function sourceGroup(db,id){
  const row=db.prepare('SELECT * FROM source_transactions WHERE id=?').get(id);if(!row)throw new Error('元明細が見つかりません');
  let match=db.prepare('SELECT * FROM moneyforward_me_matches WHERE me_id=? OR moneytree_id=?').get(id,id);
  const ids=[...new Set([id,match?.me_id,match?.moneytree_id].filter(Boolean))];
  const remote=[];
  for(let index=0;index<ids.length;index++){
    const context=remoteSourceContext(db,ids[index]);if(context){remote.push(context);for(const related of context.ids)if(!ids.includes(related))ids.push(related);}
    const pair=db.prepare('SELECT me_id,moneytree_id FROM moneyforward_me_matches WHERE me_id=? OR moneytree_id=?').get(ids[index],ids[index]);
    for(const related of [pair?.me_id,pair?.moneytree_id].filter(Boolean))if(!ids.includes(related))ids.push(related);
    for(const related of purchaseLink(db,ids[index])?.ids||[])if(!ids.includes(related))ids.push(related);
  }
  const purchase=ids.map(sourceId=>purchaseLink(db,sourceId)).find(Boolean)||null;
  if(purchase)match={...purchase.meta,me_id:purchase.me_id,moneytree_id:purchase.moneytree_id,state:purchase.valid?'matched':'pending'};
  const entries=db.prepare(`SELECT id,status,source_transaction_id FROM journal_entries WHERE source_transaction_id IN (${ids.map(()=>'?')})`).all(...ids);
  const binding=db.prepare('SELECT * FROM transaction_account_bindings WHERE source_key=?').get(sourceKey(row));
  const ownRemote=remoteSourceContext(db,id),remotePending=remote.some(r=>r.pending);
  return {row,match,ids,entries,binding,purchase,remote:remote.length?{pending:remotePending,blocked_reason:remotePending?'MF明細の重複・変更の照合を先に完了してください':ownRemote?.own?.canonical_source_id?'重複するMF明細です。照合先の明細から記帳してください':remote.find(r=>r.accounting_block_reason)?.accounting_block_reason||null}:null};
}
export function journalForEdit(db,id){
  const row=db.prepare(`SELECT e.*,j.version,j.rule_id,j.rule_version FROM journal_entries e LEFT JOIN local_journals j ON j.journal_entry_id=e.id WHERE e.id=?`).get(id);
  if(!row)throw new Error('仕訳が見つかりません');
  const lines=db.prepare('SELECT l.*,a.name account FROM effective_journal_lines l JOIN accounts a ON a.id=l.account_id WHERE journal_entry_id=? ORDER BY line_no,segment_no').all(id);
  const metadata=db.prepare('SELECT metadata_json FROM local_journals WHERE journal_entry_id=?').get(id);
  return {...row,lines,tags:metadata?JSON.parse(metadata.metadata_json).tags:[],editable:row.version!=null&&canBookDate(db,row.occurred_on),
    source:row.source_transaction_id?sourceForEdit(db,row.source_transaction_id):null,
    history:db.prepare('SELECT * FROM local_journal_history WHERE journal_entry_id=? ORDER BY version').all(id)};
}
export function sourceForEdit(db,id){
  const {row,match,entries,binding,remote}=sourceGroup(db,id);
  return {id:row.id,source:row.source,source_account:row.source_account_label||row.source_account,occurred_on:row.occurred_on,description:row.description,amount_yen:row.amount_yen,
    status:row.status,source_key:sourceKey(row),source_sha256:sourceHash(row),binding:binding||null,existing_journal_id:entries[0]?.id||null,
    pending:match?.state==='pending'||remote?.pending||false,excluded:match?.included===0||match?.transfer===1,blocked_reason:remote?.blocked_reason||null,
    canonical_source_id:remoteSourceContext(db,id)?.own?.canonical_source_id||(purchaseLink(db,id)?.me_id===id?purchaseLink(db,id).moneytree_id:null)};
}
function snapshot(db,id){
  const e=db.prepare('SELECT * FROM journal_entries WHERE id=?').get(id);
  const metadata=db.prepare('SELECT metadata_json FROM local_journals WHERE journal_entry_id=?').get(id);
  return {...e,tags:metadata?JSON.parse(metadata.metadata_json).tags:[],lines:db.prepare('SELECT l.*,d.sub_account_key,d.sub_account_name FROM journal_lines l LEFT JOIN journal_line_details d ON d.journal_line_id=l.id WHERE journal_entry_id=? ORDER BY line_no').all(id)};
}
export function saveLocalJournal(db,input,{rule=null,receivable=false}={}){
  db.exec('SAVEPOINT save_local_journal');
  try{
    const options=bookkeepingOptions(db),id=input.id==null?null:natural(input.id,'仕訳ID');
    const status=input.status||'draft';if(!['draft','posted','void'].includes(status))throw new Error('保存する状態を選択してください');
    const date=editableDate(input.occurred_on,db),description=cleanText(input.description,'摘要',2000);
    if(!Array.isArray(input.lines)||input.lines.length<2||input.lines.length>100)throw new Error('仕訳は2〜100行で入力してください');
    const lines=input.lines.map(line=>normalizeLine(db,line,{posted:status==='posted',options}));
    const debit=lines.reduce((sum,line)=>sum+line.debit_yen,0),credit=lines.reduce((sum,line)=>sum+line.credit_yen,0);
    if(!Number.isSafeInteger(debit)||debit<=0||debit!==credit)throw new Error('借方と貸方の合計が一致していません');
    const sourceId=input.source_transaction_id==null?null:natural(input.source_transaction_id,'元明細ID');
    const oldMeta=id?db.prepare('SELECT metadata_json FROM local_journals WHERE journal_entry_id=?').get(id):null;
    const tags=normalizeTags(input.tags??(oldMeta?JSON.parse(oldMeta.metadata_json).tags:[]));
    const normalized={occurred_on:date,description,status,source_transaction_id:sourceId,lines,tags};
    guardReceivableJournal(db,{id,sourceId,sourceIds:sourceId?sourceGroup(db,sourceId).ids:[],receivable});
    let prior=null,managed=null;
    if(id){
      managed=db.prepare('SELECT * FROM local_journals WHERE journal_entry_id=?').get(id);
      if(!managed)throw new Error('移行済み・過年度の仕訳はこの画面では編集できません');
      prior=snapshot(db,id);editableDate(prior.occurred_on,db);
      if(natural(input.expected_version,'版')!==managed.version)throw new Error('別の画面で更新されています。再読み込みしてください');
      if(prior.source_transaction_id!==sourceId)throw new Error('元明細の紐付けは変更できません');
      cleanText(input.reason,'変更・取消の理由',1000);
    }else{
      if(status==='void')throw new Error('新しい仕訳を取消状態では作成できません');
      const key=cleanText(input.request_key,'登録キー',100);
      const existing=db.prepare('SELECT * FROM local_journals WHERE request_key=?').get(key);
      if(existing){if(existing.request_sha256!==digest(normalized))throw new Error('同じ登録キーの内容が変わりました');db.exec('RELEASE save_local_journal');return {id:existing.journal_entry_id,duplicate:true,version:existing.version};}
    }
    if(sourceId){
      const group=sourceGroup(db,sourceId),source=group.row;editableDate(source.occurred_on,db);
      if(input.source_sha256!==sourceHash(source))throw new Error('元明細の内容が変わりました。再読み込みしてください');
      if(group.match?.state==='pending')throw new Error('Moneytreeとの重複照合を先に完了してください');
      if(!id&&group.remote?.blocked_reason)throw new Error(group.remote.blocked_reason);
      if(!id&&group.purchase&&sourceId!==group.purchase.moneytree_id)throw new Error('関連付けたMoneytree側の明細から記帳してください');
      if(group.entries.some(entry=>entry.id!==id))throw new Error('この元明細または重複する明細には既に仕訳があります');
      if(!group.binding&&debit!==Math.abs(source.amount_yen))throw new Error('元明細の金額と仕訳合計が一致していません。差引入金・手数料等の複合仕訳は、先に取込口座の対応を設定してください');
      if(group.binding){
        const amount=lines.filter(line=>line.account_id===group.binding.account_id&&(line.sub_account_key||null)===(group.binding.sub_account_key||null))
          .reduce((sum,line)=>sum+line.debit_yen-line.credit_yen,0);
        if(amount!==source.amount_yen)throw new Error('設定した取込口座の増減額と元明細が一致していません');
      }
    }
    let result;
    if(id){
      db.prepare('UPDATE journal_entries SET occurred_on=?,description=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(date,description,status,id);
      db.prepare('DELETE FROM journal_lines WHERE journal_entry_id=?').run(id);
      const insert=db.prepare('INSERT INTO journal_lines(journal_entry_id,line_no,account_id,debit_yen,credit_yen,tax_code,invoice_class,memo) VALUES(?,?,?,?,?,?,?,?)');
      lines.forEach((line,index)=>insert.run(id,index+1,line.account_id,line.debit_yen,line.credit_yen,line.tax_code,line.invoice_class,line.memo));
      db.prepare('UPDATE local_journals SET version=version+1 WHERE journal_entry_id=?').run(id);
      result={id,entry_no:prior.entry_no,version:managed.version+1};
    }else{
      result=postEntry(db,normalized,{withinTransaction:true,status});result.version=1;
      db.prepare('INSERT INTO local_journals(journal_entry_id,version,request_key,request_sha256,rule_id,rule_version) VALUES(?,1,?,?,?,?)')
        .run(result.id,input.request_key,digest(normalized),rule?.id||null,rule?.version||null);
    }
    const stored=db.prepare('SELECT id FROM journal_lines WHERE journal_entry_id=? ORDER BY line_no').all(result.id);
    db.prepare('UPDATE local_journals SET metadata_json=? WHERE journal_entry_id=?').run(JSON.stringify({tags}),result.id);
    stored.forEach((line,index)=>db.prepare('INSERT INTO journal_line_details(journal_line_id,sub_account_key,sub_account_name) VALUES(?,?,?)')
      .run(line.id,lines[index].sub_account_key,lines[index].sub_account_name));
    if(sourceId)db.prepare('UPDATE source_transactions SET status=? WHERE id=?').run(status==='posted'?'posted':'review',sourceId);
    const after=snapshot(db,result.id),operation=id?(status==='void'?'void':'update'):'create';
    db.prepare('INSERT INTO local_journal_history(journal_entry_id,version,operation,before_json,after_json,reason) VALUES(?,?,?,?,?,?)')
      .run(result.id,result.version,operation,prior?JSON.stringify(prior):null,JSON.stringify(after),String(input.reason||'新規登録'));
    if(id)db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('journal_entry',?,?,?,?)")
      .run(id,operation,JSON.stringify(prior),JSON.stringify(after));
    db.exec('RELEASE save_local_journal');return result;
  }catch(error){db.exec('ROLLBACK TO save_local_journal; RELEASE save_local_journal');throw error;}
}
export function saveAccountBinding(db,input){
  const options=bookkeepingOptions(db);if(!options.sources.some(row=>row.key===input.source_key))throw new Error('取込口座を選択してください');
  const line=normalizeLine(db,{...input,tax_code:'OUT_OF_SCOPE',invoice_class:'NONE',debit_yen:1},{options});
  if(input.connection_key&&!options.connections.some(row=>row.key===input.connection_key))throw new Error('MF連携口座を選択してください');
  const before=db.prepare('SELECT * FROM transaction_account_bindings WHERE source_key=?').get(input.source_key);
  if((before?.version||0)!==Number(input.expected_version))throw new Error('口座設定が更新されています。再読み込みしてください');
  const after={source_key:input.source_key,account_id:line.account_id,sub_account_key:line.sub_account_key,connection_key:input.connection_key||null,version:(before?.version||0)+1};
  db.exec('SAVEPOINT bind_account');try{
    db.prepare('INSERT INTO transaction_account_bindings(source_key,account_id,sub_account_key,connection_key,version) VALUES(?,?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET account_id=excluded.account_id,sub_account_key=excluded.sub_account_key,connection_key=excluded.connection_key,version=excluded.version')
      .run(after.source_key,after.account_id,after.sub_account_key,after.connection_key,after.version);
    db.prepare("INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES('account_binding',0,'save',?,?)").run(before?JSON.stringify(before):null,JSON.stringify(after));
    syncRemoteProjection(db);
    db.exec('RELEASE bind_account');return after;
  }catch(error){db.exec('ROLLBACK TO bind_account; RELEASE bind_account');throw error;}
}
export function bookkeepingState(db,input){
  const month=String(input.month||japanToday().slice(0,7));if(!/^\d{4}-\d{2}$/.test(month))throw new Error('表示月を指定してください');
  const from=month+'-01';if(!isCalendarDate(from)||from<'1900-01-01'||from>'2200-12-31')throw Error('表示月を確認してください');
  const to=month+'-31';
  const sources=db.prepare('SELECT id FROM source_transactions WHERE occurred_on BETWEEN ? AND ? ORDER BY occurred_on,id').all(from,to).map(row=>sourceForEdit(db,row.id));
  const visible=sources.filter(row=>!row.pending).filter(row=>{
    if(row.canonical_source_id)return false;
    const match=db.prepare('SELECT moneytree_id FROM moneyforward_me_matches WHERE me_id=?').get(row.id);
    return !match?.moneytree_id||row.existing_journal_id&&db.prepare('SELECT source_transaction_id FROM journal_entries WHERE id=?').get(row.existing_journal_id).source_transaction_id===row.id;
  });
  const entries=db.prepare(`SELECT e.*,j.version,SUM(l.debit_yen) amount_yen FROM journal_entries e JOIN local_journals j ON j.journal_entry_id=e.id
    JOIN journal_lines l ON l.journal_entry_id=e.id WHERE e.occurred_on BETWEEN ? AND ? GROUP BY e.id ORDER BY e.occurred_on DESC,e.id DESC`).all(from,to);
  return {month,read_only:!bookkeepingStart(db)||to<bookkeepingStart(db),edit_from:bookkeepingStart(db),latest_source_month:db.prepare('SELECT MAX(occurred_on) date FROM source_transactions').get().date?.slice(0,7)||null,sources:visible,entries,pending_duplicates:sources.filter(row=>row.pending).length};
}
