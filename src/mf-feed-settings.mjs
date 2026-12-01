import {importMoneyForwardHistory} from './moneyforward.mjs';
import {bankDescription} from './feed-accounts.mjs';
const object=value=>{if(value?.structuredContent)return value.structuredContent;const text=value?.content?.find(c=>c.type==='text')?.text;return text?JSON.parse(text):value;};
export async function importFeedSettings(db,client,office){
 const report=await importMoneyForwardHistory(db,client,office.code,[],{mastersOnly:true});const failed=report.filter(r=>r.error);if(failed.length)throw Error('MFの初回設定取得を完了できませんでした: '+failed.map(r=>r.kind).join('・'));return report;
}
export function feedRuleTags(db){
 const rules=new Map();for(const s of db.prepare("SELECT id,scope,payload_json FROM mcp_snapshots WHERE provider='moneyforward' AND method='mfc_ca_getJournalRules' ORDER BY id").all()){
  let p;try{p=object(JSON.parse(s.payload_json));}catch{continue;}for(const r of p.journal_rules||[])if(r.id)rules.set(s.scope+':'+r.id,{...r,snapshot_id:s.id,office:s.scope});
 }
 const links=db.prepare("SELECT p.source_id,p.canonical_source_id FROM remote_projection_links p WHERE p.state IN ('auto','matched')").all(),byCanonical=Map.groupBy(links,l=>l.canonical_source_id),source=db.prepare('SELECT * FROM source_transactions WHERE id=?');
 return row=>{
  const originals=[row,...(byCanonical.get(row.id)||[]).map(l=>source.get(l.source_id))].filter(r=>r?.source==='moneyforward-direct'),result=[];
  for(const own of originals){let raw,scope;try{raw=JSON.parse(own.payload_json).raw;scope=JSON.parse(own.source_account)[0];}catch{continue;}const text=bankDescription(raw.content),value=Math.abs(own.amount_yen);
   if(/^rt(?:ユウチヨデビツト|paypay)$/.test(text))continue;
   const matches=[...rules.values()].filter(r=>r.office===scope&&!r.is_fallback_rule&&r.connected_account_id===raw.connected_account_id&&(r.connected_sub_account_id||null)===(raw.connected_sub_account_id||null)&&r.side===(own.amount_yen<0?'EXPENSE':'INCOME')&&(r.value_min==null||value>=r.value_min)&&(r.value_max==null||value<=r.value_max)&&(r.condition_content_match_type==='exact'?text===bankDescription(r.content):r.condition_content_match_type==='forward'&&text.startsWith(bankDescription(r.content))));
   const priority=Math.min(...matches.map(r=>r.priority??100));for(const r of matches.filter(r=>(r.priority??100)===priority))for(const tag of r.journal_template?.tags||[])result.push({tag,rule_id:null,mf_rule_id:r.id,amount_constrained:r.value_min!=null&&r.value_min===r.value_max,snapshot_id:r.snapshot_id,basis:'MFから取得した同口座・摘要・金額条件に一致する保存ルールのタグ'});
  }return [...new Map(result.map(r=>[r.tag,r])).values()];
 };
}
