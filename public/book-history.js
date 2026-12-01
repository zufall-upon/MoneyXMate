import {groupHistory} from './history-format.js';
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
export function historyDetails(row){
  return `${row.reason?`<p><strong>変更理由：</strong>${esc(row.reason)}</p>`:''}${row.changes.length?`<div class="table-scroll"><table class="history-diff"><thead><tr><th>項目</th><th>${row.before_json?'変更前':'登録前'}</th><th>${row.before_json?'変更後':'登録内容'}</th></tr></thead><tbody>${row.changes.map(change=>`<tr><th>${esc(change.field)}</th><td>${esc(change.before)}</td><td>${esc(change.after)}</td></tr>`).join('')}</tbody></table></div>`:'<p>比較できる項目の変更は記録されていません。</p>'}
    ${!row.original_valid?'<p>原記録を読み取れない部分があります。保存された内容は下で確認できます。</p>':''}<details class="history-original"><summary>保存された原記録（JSON）</summary><b>変更前</b><pre>${esc(row.before_json||'なし')}</pre><b>変更後</b><pre>${esc(row.after_json||'なし')}</pre></details>`;
}
const time=value=>`<time>${esc(value.slice(0,10))}<span>${esc(value.slice(11))}</span></time>`;
function recordRow(row){
  return `<tr class="history-record" data-history-id="${row.id}"><td class="history-time">${time(row.recorded_jst)}</td><td><strong>${esc(row.operation_label)}</strong><span class="history-target">${esc(row.entity_label)} · ${esc(row.target_label)}</span>${row.entry_date?`<span class="history-meta">取引日 ${esc(row.entry_date.replaceAll('-','/'))}</span>`:''}${row.common_setting?'<span class="history-meta">年度共通の設定</span>':''}</td><td>${row.description&&row.description!==row.target_label?`<strong class="history-description">${esc(row.description)}</strong>`:''}<span>${esc(row.summary)}</span>${row.reason?`<span class="history-reason">理由：${esc(row.reason)}</span>`:''}</td><td><button type="button" class="secondary" data-history-detail="${row.id}" aria-expanded="false" aria-label="${esc(row.target_label)}の変更内容">詳細</button></td></tr><tr class="history-detail" data-history-detail-row="${row.id}" hidden><td colspan="4"></td></tr>`;
}
const headers='<colgroup><col class="history-time-col"><col class="history-target-col"><col><col class="history-action-col"></colgroup><thead><tr><th>記録日時<br>日本時間</th><th>対象・操作</th><th>内容・変更点</th><th>詳細</th></tr></thead>';
const table=rows=>`<div class="table-scroll"><table class="history-table">${headers}<tbody>${rows}</tbody></table></div>`;
const printViews=new WeakMap();
export function historyPrint(root,printing){
  const view=printViews.get(root);if(!view)return;
  if(printing){view.html=root.innerHTML;root.innerHTML=table(view.state.history.map(recordRow).join(''));}
  else if(view.html!=null){root.innerHTML=view.html;view.html=null;}
}
export function renderBookHistory(root,state){
  printViews.set(root,{state,html:null});
  let page=0,grouped=true;const size=25,byId=new Map(state.history.map(row=>[row.id,row])),groupPages=new Map(),groups=new Map();
  function groupRow(group){
    groups.set(String(group.id),group);const dates=group.members.map(row=>row.entry_date).filter(Boolean).sort(),labels=group.members.map(row=>row.target_label).filter(Boolean).sort((a,b)=>a.localeCompare(b,'ja',{numeric:true}));
    return `<tr class="history-group" data-history-group="${group.id}"><td class="history-time">${time(group.recorded_jst)}</td><td><strong>${esc(group.operation_label)}</strong><span class="history-target">${esc(group.entity_label)} ${group.members.length.toLocaleString('ja-JP')}件</span>${group.common_setting?'<span class="history-meta">年度共通の設定</span>':''}</td><td>${dates.length?`<span>取引日 ${esc(dates[0].replaceAll('-','/'))} ～ ${esc(dates.at(-1).replaceAll('-','/'))}</span>`:''}${labels.length?`<span class="history-meta">${esc(labels[0])} ～ ${esc(labels.at(-1))}</span>`:''}<span class="history-meta">同じ記録日時の履歴をまとめています。個々の記録は保持しています。</span></td><td><button type="button" class="secondary" data-history-expand="${group.id}" aria-expanded="false">内訳</button></td></tr><tr class="history-detail" data-history-group-row="${group.id}" hidden><td colspan="4"></td></tr>`;
  }
  function members(group){
    const index=groupPages.get(String(group.id))||0,rows=group.members.slice(index*size,(index+1)*size);
    return `<div class="history-member-heading"><strong>${esc(group.operation_label)} · ${group.members.length}件の内訳</strong><span>${index*size+1}〜${Math.min((index+1)*size,group.members.length)}件</span><button type="button" class="secondary" data-history-group-prev="${group.id}" ${index===0?'disabled':''}>前へ</button><button type="button" class="secondary" data-history-group-next="${group.id}" ${(index+1)*size>=group.members.length?'disabled':''}>次へ</button></div>${table(rows.map(recordRow).join(''))}`;
  }
  function draw(){
    groups.clear();const rows=grouped?groupHistory(state.history):state.history.map(row=>({kind:'record',...row})),pages=Math.max(1,Math.ceil(rows.length/size));page=Math.min(page,pages-1);
    root.innerHTML=`<div class="history-list-toolbar"><strong>${state.history.length.toLocaleString('ja-JP')}件の履歴</strong><label><input type="checkbox" data-history-grouped ${grouped?'checked':''}>同時刻の一括取込・設定整理をまとめる</label><span>${rows.length?`${page*size+1}〜${Math.min((page+1)*size,rows.length)} / ${rows.length}行`:''}</span><button type="button" class="secondary" data-history-prev ${page===0?'disabled':''}>前へ</button><button type="button" class="secondary" data-history-next ${page+1>=pages?'disabled':''}>次へ</button></div>${rows.length?table(rows.slice(page*size,(page+1)*size).map(row=>row.kind==='group'?groupRow(row):recordRow(row)).join('')):'<p class="empty">条件に合う履歴がありません。</p>'}`;
  }
  root.onchange=event=>{if(event.target.hasAttribute('data-history-grouped')){grouped=event.target.checked;page=0;draw();}};
  root.onclick=event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.hasAttribute('data-history-prev')){page--;draw();return;}if(button.hasAttribute('data-history-next')){page++;draw();return;}
    if(button.hasAttribute('data-history-detail')){const id=button.dataset.historyDetail,target=root.querySelector('[data-history-detail-row="'+id+'"]');if(target){if(!target.cells[0].innerHTML)target.cells[0].innerHTML=historyDetails(byId.get(Number(id)));target.hidden=!target.hidden;button.setAttribute('aria-expanded',String(!target.hidden));}return;}
    if(button.hasAttribute('data-history-expand')){const id=button.dataset.historyExpand,target=root.querySelector('[data-history-group-row="'+id+'"]');if(target){if(!target.cells[0].innerHTML)target.cells[0].innerHTML=members(groups.get(id));target.hidden=!target.hidden;button.setAttribute('aria-expanded',String(!target.hidden));}return;}
    const id=button.dataset.historyGroupPrev||button.dataset.historyGroupNext;if(id){groupPages.set(id,(groupPages.get(id)||0)+(button.hasAttribute('data-history-group-prev')?-1:1));root.querySelector('[data-history-group-row="'+id+'"] td').innerHTML=members(groups.get(id));}
  };
  draw();
}
