import {cashAccountKind} from './cash-account-kind.mjs';
// Physical feed identities are independent of bookkeeping account bindings.
// Only institution + full bank number (or a uniquely identified card) can
// bridge providers. A matching amount never establishes account identity.
const exists=(db,table)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const norm=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s()（）・/／]/g,'');
const institution=value=>norm(value).replace(/郵便局|投資信託|クレジット|デビット|vpassid/g,'');
const digits=value=>String(value||'').normalize('NFKC').match(/\d{4,}/g)?.at(-1)||'';
const name=value=>norm(value).replace(/[0-9*＊#-]/g,'');
const sameInstitution=(a,b)=>a&&b&&(a===b||a.includes('jcb')&&b.includes('jcb')||a.includes('三井住友カード')&&b.includes('三井住友カード'));
const unwrap=value=>value?.accountGroups?value:value?.data?.accountGroups?value.data:value;
export function bankDescription(value){return String(value||'').normalize('NFKC').toLowerCase().replace(/\s+edi情報\s+\S+.*$/iu,'').replace(/\s+/g,'').replace(/^(振替支払|振替入金|振込入金|振込|出金|入金|自払)/,'').replace(/[ァィゥェォャュョッ]/g,c=>({'ァ':'ア','ィ':'イ','ゥ':'ウ','ェ':'エ','ォ':'オ','ャ':'ヤ','ュ':'ユ','ョ':'ヨ','ッ':'ツ'}[c])).replace(/[\p{P}\p{S}ー]/gu,'');}
export function compatibleBankDescription(left,right,memo=''){
 const a=bankDescription(left),b=bankDescription(right),combined=bankDescription(right+memo);
 if(a&&[b,combined].includes(a))return true;
 const generic=s=>/^rt(?:ユウチヨデビツト|paypay)$/.test(s);
 return !!a&&!!b&&(generic(a)&&b.startsWith(a)||generic(b)&&a.startsWith(b));
}
export function feedAccounts(db){
 const mt=new Map(),mf=new Map();
 for(const snapshot of db.prepare("SELECT payload_json FROM mcp_snapshots WHERE provider='moneytree' AND scope='accounts' ORDER BY id DESC").all()){
  const value=parse(snapshot.payload_json),data=unwrap(value?.structuredContent?.data??value);if(!data?.accountGroups)continue;
  for(const [group,groups]of Object.entries(data.accountGroups))for(const g of groups||[])for(const a of g.accounts||[]){if(mt.has(String(a.id)))continue;
   const label=a.nickname||a.institution_account_name||'',kind=a.account_subtype==='credit_card'?'credit':a.account_subtype==='debit_card'?'debit':group==='investments'?'investment':['eMoney','wallets'].includes(group)?'cash':'bank';
   mt.set(String(a.id),{key:'moneytree:'+a.id,institution:institution(g.institutionName),label,number:digits(a.institution_account_number),kind,subtype:a.account_subtype||'',currency:a.currency,account:a});
  }
 }
 if(exists(db,'remote_import_snapshots'))for(const s of db.prepare("SELECT s.method,s.body,r.office_code FROM remote_import_snapshots s JOIN remote_import_runs r ON r.id=s.run_id WHERE lower(s.method) LIKE '%connectedaccounts' OR lower(s.method) LIKE '%connected_accounts' ORDER BY s.id DESC").all()){
  if(!/connected_?accounts/i.test(s.method))continue;const data=parse(Buffer.from(s.body).toString());
  for(const a of data?.connected_accounts||[])for(const sub of a.connected_sub_accounts?.length?a.connected_sub_accounts:[null]){
   const key=JSON.stringify([s.office_code,a.id,sub?.id||null]);if(mf.has(key))continue;const label=sub?.name||a.name;
   const kind=a.service_category_code==='commerce'?'marketplace':a.service_category_code==='card'?'credit':a.service_category_code==='bank'?'bank':/デビット/.test(a.name)?'debit':/投資信託|NISA|株式|証券|確定拠出|年金取引/.test(label)?'investment':a.service_category_code==='wallet'?'cash':cashAccountKind({source_account:a.name+' '+label});
   const identity={key:'mf:'+key,institution:institution(a.name),label,number:digits(label),kind,subtype:kind==='bank'?/定期/.test(label)?'term':/貯蓄/.test(label)?'chochiku':'savings':'',category:a.service_category_code,account_id:sub?.account_id||a.account_id,sub_account_id:sub?.sub_account_id||a.sub_account_id};
   const possible=[...mt.values()].filter(t=>t.kind===kind&&sameInstitution(identity.institution,t.institution)&&(kind==='bank'?identity.number.length>=5&&identity.number===t.number&&(!t.subtype||identity.subtype===t.subtype):kind==='credit'||kind==='debit'?identity.number&&identity.number===t.number||name(label).length>=6&&name(label)===name(t.label):false));
   if(possible.length===1){identity.key=possible[0].key;identity.basis='取得元の金融機関・口座番号またはカード名が一意に一致';}
   if(kind==='marketplace'){const text=a.name+' '+label,shop=/amazon/i.test(text)?'amazon':/楽天/.test(text)?'rakuten':/yahoo/i.test(text)?'yahoo':/askul/i.test(text)?'askul':null;if(shop)identity.key='commerce:'+shop;}
   mf.set(key,identity);
  }
 }
 const get=row=>{
  if(row.source==='moneytree-mcp')return mt.get(String(row.source_account))||null;
  if(row.source==='moneyforward-me'){
   const label=row.source_account_label||row.source_account,inst=institution(label),kind=/デビット/.test(label)?'debit':/カード|CARDBiz|VISA|JCB/i.test(label)?'credit':/amazon|楽天市場|yahoo|askul/i.test(label)?'marketplace':'bank';
   if(kind==='marketplace'){const shop=/amazon/i.test(label)?'amazon':/楽天/.test(label)?'rakuten':/yahoo/i.test(label)?'yahoo':'askul';return {key:'commerce:'+shop,kind,institution:inst,label};}
   const known=new Map([...mf.values()].filter(a=>a.kind===kind&&a.key.startsWith('moneytree:')&&sameInstitution(inst,a.institution)&&(!digits(label)||a.number===digits(label))).map(a=>[a.key,a]));return known.size===1?[...known.values()][0]:null;
  }
  if(row.source==='moneyforward-direct'){const key=parse(row.source_account);return Array.isArray(key)?mf.get(JSON.stringify(key))||null:null;}return null;
 };
 return {get,moneytree:mt,moneyforward:mf,same:(a,b)=>{const x=get(a),y=get(b);return !!x&&!!y&&x.key===y.key;},different:(a,b)=>{const x=get(a),y=get(b);return !!x&&!!y&&x.key.startsWith('moneytree:')&&y.key.startsWith('moneytree:')&&x.key!==y.key;}};
}
export function annotateFeedAccounts(db,rows){const accounts=feedAccounts(db),get=db.prepare('SELECT * FROM source_transactions WHERE id=?');return rows.map(r=>{const own=get.get(r.id),a=own&&accounts.get(own);return a?{...r,cash_account_type:a.kind,account_identity_key:a.key,account_identity_basis:a.basis||'取得元の口座マスター'}:r;});}
