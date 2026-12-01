const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=value=>Number(value||0).toLocaleString('ja-JP');
const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(value);
const shift=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
export function mountDirectImport(dialog,{status}={}){
  const panel=dialog.querySelector('#mfDirectPanel');
  panel.innerHTML=`<div class="daily-import-direct-title"><h3>MFクラウド会計・確定申告</h3><span id="mfDirectStatus">接続状況を確認中…</span></div>
    <p id="mfDirectFeedback" role="status" aria-live="polite"></p><details id="mfDirectSettings"><summary>初回の接続・APIキーを設定</summary><form id="mfDirectConnect" class="daily-import-connect">
      <label>APIキー<input id="mfDirectKey" type="password" autocomplete="off" required></label><label>接続方式<select id="mfDirectMode"><option value="api">公式API</option><option value="mcp">公式MCP</option></select></label><button type="submit">保存して接続</button>
      <label class="daily-import-wide"><input id="mfDirectSave" type="checkbox" checked> このPCに保存（次回から入力不要）</label><label class="daily-import-wide"><input id="mfDirectAlsoInvoice" type="checkbox"> 請求書にもこのキーで接続を試す（任意）</label><p class="daily-import-wide daily-import-meta">キーはこのPCに暗号化して保存します。同じWindowsユーザーで次回から自動接続します。明細の参照専用です。</p></form></details>
    <div class="daily-import-request"><label>事業者<select id="mfDirectOffice"><option value="">接続すると選べます</option></select></label><label>開始日<input id="mfDirectFrom" type="date"></label><label>終了日<input id="mfDirectTo" type="date"></label></div>
    <div class="daily-import-request"><button id="mfDirectStart" type="button" disabled>MFから最新を取得</button><button id="mfDirectCancel" type="button" class="secondary" hidden>取得を中断</button><button id="mfDirectForget" type="button" class="secondary" hidden>保存した接続情報を削除</button></div>
    <p class="daily-import-meta">取得後に共通明細とカレンダーへ反映します。同じ明細は1件にまとめ、曖昧な重複は照合待ちにします。仕訳は自動確定しません。</p>
    <p id="mfDirectProgress" role="status" aria-live="polite"></p>
    <details id="mfDirectRecords"><summary>取得した原明細・既存明細との照合候補 <span id="mfDirectRecordCount"></span></summary><p class="daily-import-meta">日付と金額が同じ既存明細を候補として表示します。一致・別取引の確定はしていません。直近100件を表示します。</p><div class="daily-import-record-scroll"><table><thead><tr><th>日付・口座</th><th>取引内容・メモ</th><th>金額</th><th>既存の照合候補</th></tr></thead><tbody id="mfDirectRows"></tbody></table></div></details>`;
  const $=id=>dialog.querySelector('#'+id);let alive=true,timer=null,initialized=false,inFlight=false,connection=null,notifiedRun=null;
  const post=async(url,input={})=>{const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});const data=await response.json();if(!response.ok){const error=Error(data.error||'取得できませんでした');error.requiresInvoiceSetup=data.requires_invoice_setup;throw error;}return data;};
  const read=async url=>{const r=await fetch(url);const data=await r.json();if(!r.ok)throw Error(data.error||'接続状況を読み込めません');return data;};
  function schedule(running){if(timer)clearTimeout(timer);timer=null;if(running&&dialog.open&&alive)timer=setTimeout(()=>{void refresh();},1200);}
  async function refresh(){
    try{
      const state=await read('/api/direct-import');if(!alive)return;connection=state.connection;
      $('mfDirectStatus').textContent=connection.connected?`✓ 接続OK · ${connection.mode==='mcp'?'MCP':'API'} · ${connection.saved?'このPCに保存済み':'今回のみ'}`:connection.error||'未接続';
      const feedback=$('mfDirectFeedback');feedback.textContent=connection.connected?'✓ 接続OK：'+(connection.offices||[]).map(o=>o.name).join('・')+' · '+(connection.saved?'このPCに保存済み。次回から入力不要です。':'今回のみの接続です。'):connection.connecting?'↻ MFへの接続を確認中…':connection.error||'';feedback.className=connection.connected?'daily-import-connection-ok':connection.error?'error':'';
      if(!initialized){const end=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());$('mfDirectFrom').value=shift(end,-7);$('mfDirectTo').value=end;$('mfDirectSettings').open=!connection.connected;initialized=true;}
      const previous=$('mfDirectOffice').value,offices=connection.offices||[],signature=JSON.stringify(offices.map(o=>[o.code,o.name]));
      if($('mfDirectOffice').dataset.offices!==signature){$('mfDirectOffice').innerHTML='<option value="">事業者を選択</option>'+offices.map(o=>`<option value="${esc(o.code)}">${esc(o.name)}（${esc(o.code)}）</option>`).join('');$('mfDirectOffice').value=offices.some(o=>o.code===previous)?previous:offices.length===1?offices[0].code:'';$('mfDirectOffice').dataset.offices=signature;}
      for(const id of ['mfDirectOffice','mfDirectFrom','mfDirectTo'])$(id).disabled=connection.running;
      $('mfDirectStart').disabled=!connection.connected||connection.running||inFlight;$('mfDirectForget').hidden=!connection.connected&&!connection.saved;$('mfDirectForget').disabled=connection.running;$('mfDirectCancel').hidden=!connection.running;
      $('mfDirectConnect').querySelectorAll('input,select,button').forEach(n=>n.disabled=connection.running||inFlight);
      const job=state.job||state.runs[0]?.report;
      const p=state.projection||{},matched=(p.auto||0)+(p.matched||0),pending=(p.pending||0)+(p.changed||0),standalone=(p.new||0)+(p.distinct||0);
      $('mfDirectProgress').textContent=job?job.status==='running'?`取得中 · ${number(job.pages)}ページ・${number(job.received)}件`:job.status==='complete'?`取得完了 · ${job.start_date}〜${job.end_date} · 原明細 ${number(job.received)}件（原本新規 ${number(job.inserted)}・取込済み ${number(job.duplicates)}・変更版 ${number(job.revisions)}）。カレンダー反映済み：単独明細 ${number(standalone)}・既存と一致 ${number(matched)}・照合待ち ${number(pending)}。購入内容の自動紐付け ${number(job.automatic_purchases||0)}件。`:`取得未完了：${job.error||'履歴を確認してください'}`:'';
      if(job?.verification){const v=job.verification;$('mfDirectProgress').textContent+=' 自動検算：'+(v.status==='failed'?'⚠ 不一致・検査未完了':v.status==='attention'?'△ 計算一致・確認事項あり':'✓ 一致')+'（'+number(v.passed)+'項目一致・注意'+number(v.issue_count)+'件）。';}
      $('mfDirectProgress').classList.toggle('error',!!job&&(['partial','interrupted'].includes(job.status)||job.verification?.status==='failed'));
      $('mfDirectRecordCount').textContent=number(state.total_records)+'件';
      $('mfDirectRows').innerHTML=state.records.length?state.records.map(r=>`<tr><td>${esc(r.occurred_on)}<br>${esc(r.account_label)}</td><td>${esc(r.description)}${r.memo&&r.memo!==r.description?'<br>'+esc(r.memo):''}<br><a href="/api/direct-import/snapshot/${r.snapshot_id}" target="_blank" rel="noreferrer noopener">元の応答JSON</a> · ${esc(r.source_status)}</td><td class="number">${yen(r.amount_yen)}</td><td>${r.candidates.length?r.candidates.map(c=>`<a href="/bookkeeping?source_id=${c.id}">${esc(c.description)}</a> · ${esc(c.source_account_label||c.source)}`).join('<br>'):'候補なし（未判定）'}</td></tr>`).join(''):'<tr><td colspan="4">まだ直接取得した明細はありません。</td></tr>';
      if(job?.status==='complete'&&job.id!==notifiedRun){notifiedRun=job.id;window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'moneyforward-direct',projection:state.projection}}));}
      const archive=await read('/api/invoice-archive');if(!alive)return;const invoiceButton=dialog.querySelector('#invoiceDirectStart');if(invoiceButton){invoiceButton.disabled=archive.running||archive.connection.connecting||inFlight;invoiceButton.textContent=archive.running?'取得中…':'請求書を直接取得';invoiceButton.dataset.connected=String(archive.connection.connected);}const invoiceStatus=dialog.querySelector('#invoiceDirectStatus');if(invoiceStatus){invoiceStatus.textContent=archive.connection.connected?'✓ 接続OK：'+archive.connection.office.name+(archive.connection.saved?' · このPCに保存済み':' · 今回のみ'):archive.connection.error||'未接続。取得時に保存済みのMF接続を確認します';invoiceStatus.classList.toggle('error',!!archive.connection.error);}
      schedule(connection.running||archive.running);
    }catch(error){if(alive)status(error.message,true);}
  }
  $('mfDirectConnect').addEventListener('submit',async event=>{
    event.preventDefault();if(inFlight)return;const key=$('mfDirectKey').value,transport=$('mfDirectMode').value,alsoInvoice=$('mfDirectAlsoInvoice').checked,save=$('mfDirectSave').checked;$('mfDirectKey').value='';inFlight=true;status('MFへ接続を確認中…');
    try{
      await post('/api/direct-import/connect',{key,transport,save});
      let note='✓ MF会計の接続OK。'+(save?'このPCに保存済みです。':'今回のみの接続です。')+'事業者と期間を確認し「MFから最新を取得」を押してください。';
      if(alsoInvoice){const archive=await read('/api/invoice-archive');if(archive.connection.connected)note+=' 請求書は接続OKのため、接続情報を保持しました。';else try{await post('/api/invoice-archive/connect-key',{key,save});note+=' 請求書も接続OKです。';}catch(error){note+=' 請求書は別の接続設定が必要です。';}}
      status(note);$('mfDirectFeedback').textContent=note;$('mfDirectFeedback').className='daily-import-connection-ok';$('mfDirectSettings').open=false;
    }catch(error){status(error.message,true);}finally{inFlight=false;await refresh();}
  });
  $('mfDirectStart').addEventListener('click',async()=>{
    if(inFlight)return;inFlight=true;$('mfDirectStart').disabled=true;
    try{await post('/api/direct-import/start',{office_code:$('mfDirectOffice').value,start_date:$('mfDirectFrom').value,end_date:$('mfDirectTo').value});$('mfDirectRecords').open=true;status('MFから明細を取得しています。取得はこのPCで続行します。');}
    catch(error){status(error.message,true);}finally{inFlight=false;await refresh();}
  });
  $('mfDirectCancel').addEventListener('click',async()=>{try{await post('/api/direct-import/cancel');status('取得の中断を要求しました。応答済みの原本は残します。');}catch(e){status(e.message,true);}});
  $('mfDirectForget').addEventListener('click',async()=>{try{await post('/api/direct-import/forget');status('保存したMF会計の接続情報を削除しました。保存済みの明細・帳票は残ります。');}catch(e){status(e.message,true);}await refresh();});
  dialog.querySelector('#invoiceDirectStart')?.addEventListener('click',async()=>{
    if(inFlight)return;inFlight=true;const button=dialog.querySelector('#invoiceDirectStart');button.disabled=true;button.textContent='請求書の接続を確認中…';
    try{await post('/api/invoice-archive/start');status('MF請求書の新規・更新分を確認しています。初回のみ全期間を取得します。');}catch(e){status(e.message,true);const invoiceStatus=dialog.querySelector('#invoiceDirectStatus');if(invoiceStatus){invoiceStatus.textContent=e.message;invoiceStatus.classList.add('error');}}finally{inFlight=false;await refresh();}
  });
  dialog.addEventListener('close',()=>{if(timer)clearTimeout(timer);timer=null;$('mfDirectKey').value='';});
  window.addEventListener('pagehide',event=>{if(event.persisted)return;alive=false;if(timer)clearTimeout(timer);},{once:true});
  return {refresh};
}
