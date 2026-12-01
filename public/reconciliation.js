import {watchData} from './data-refresh.js';
import {formatJst} from './history-format.js';
const el=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
const table=(headers,rows)=>rows.length?`<div class="table-scroll"><table class="journal-table"><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:'<p class="empty">記録はありません。</p>';
el('reconciliationYear').value=new URLSearchParams(location.search).get('year')||Number(new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'}).slice(0,4));
let sequence=0;
async function load(){
  const request=++sequence,year=el('reconciliationYear').value;
  const response=await fetch('/api/reconciliation?year='+encodeURIComponent(year)),data=await response.json();
  if(!response.ok)throw new Error(data.error);if(request!==sequence)return;
  history.replaceState(null,'','/reconciliation?year='+data.year);
  el('reconciliationExport').href='/api/reconciliation/export?year='+data.year;
  el('openingReadiness').textContent=data.next_year.year+'年の開始残高：'+(data.next_year.ready?'残高確認済み':'確認中');
  el('openingReason').textContent=data.next_year.reason;
  el('openingBlockers').innerHTML=data.next_year.blocking_reasons.map(item=>'<li>'+esc(item)+'</li>').join('');
  const key=row=>JSON.stringify([row.account_id,row.sub_account]);
  const before=new Map(data.before.map(row=>[key(row),row])),after=new Map(data.after.map(row=>[key(row),row]));
  el('balanceComparison').innerHTML=table(['科目','補助科目','修正前','修正後','差額'],[...new Set([...before.keys(),...after.keys()])].map(k=>{
    const old=before.get(k),next=after.get(k),label=next||old,a=old?.balance_yen??0,b=next?.balance_yen??0;
    return [esc(label.account),esc(label.sub_account),yen(a),yen(b),yen(b-a)];
  }));
  el('reconciliationCases').innerHTML=data.cases.map(item=>`<article class="adjustment-card" data-accent="${item.status==='resolved'?'positive':'review'}"><h3>${esc(item.title)} <small>${item.status==='resolved'?'確認済み':'要確認'}</small></h3>
    <p>${esc(item.data.summary||'')}</p>${(item.data.checks||[]).length?'<ul>'+item.data.checks.map(line=>'<li>'+esc(line)+'</li>').join('')+'</ul>':''}
    ${(item.data.tables||[]).map(detail=>'<h4>'+esc(detail.title)+'</h4>'+table(detail.headers,detail.rows.map(row=>row.map(esc)))).join('')}
    ${(item.data.evidence||[]).length?'<details><summary>根拠資料</summary><ul>'+item.data.evidence.map(source=>'<li>'+(source.file_id?`<a href="/api/reconciliation/evidence/${Number(source.file_id)}${source.page?'#page='+Number(source.page):''}" target="_blank" rel="noopener">${esc(source.name)}</a>`:esc(source.name))+'</li>').join('')+'</ul></details>':''}</article>`).join('');
  el('correctionEntries').innerHTML=table(['日付','番号','内容','補正理由'],data.additions.map(row=>[esc(row.occurred_on),esc(row.entry_no),esc(row.description),esc(row.reason)]));
  const allocations=rows=>rows.map(row=>esc(row.sub_account_name||'補助科目なし')+' '+yen(row.debit_yen||row.credit_yen)).join('<br>');
  el('lineRevisions').innerHTML=table(['元仕訳','修正前','修正後','理由・履歴'],data.revisions.map(row=>[
    esc(row.occurred_on)+'<small>'+esc(row.entry_no)+' / '+row.line_no+'</small>',allocations(row.before),allocations(row.after),
    esc(row.reason)+'<small>履歴 #'+row.id+'　'+esc(formatJst(row.created_at))+'（日本時間）</small>'
  ]));
  el('reconciliationMessage').textContent='';
}
function failed(error){el('reconciliationMessage').textContent=error.message;}
el('reconciliationForm').onsubmit=event=>{event.preventDefault();load().catch(failed);};load().catch(failed);

watchData({reload:load,ledger:true});
