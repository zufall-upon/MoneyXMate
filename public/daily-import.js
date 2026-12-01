import {mountCloudImport} from './cloud-import.js';
import {mountMoneytreeImport} from './moneytree-import.js';
import {mountDirectImport} from './direct-import.js';
const number=value=>Number(value||0).toLocaleString('ja-JP');
const dateTime=value=>{
  if(!value)return 'まだ取り込んでいません';
  const date=new Date(value.includes('T')?value:value.replace(' ','T')+'Z');
  return Number.isNaN(date.getTime())?value:new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(date);
};
const shiftDate=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
export function renderImportVerification(target,report){
  target.replaceChildren();if(!report){target.hidden=true;return;}target.hidden=false;target.dataset.accent=report.status==='failed'?'negative':report.status==='attention'?'review':'positive';
  const heading=document.createElement('h3');heading.textContent=(report.status==='failed'?'⚠ ':report.status==='attention'?'△ ':'✓ ')+'自動検算：'+(report.status==='failed'?'不一致・検査未完了':report.status==='attention'?'計算一致・確認事項あり':'一致');target.append(heading);
  const summary=document.createElement('p');summary.textContent=`${dateTime(report.checked_at)}（日本時間） ／ ${number(report.passed)}項目一致 ／ 注意 ${number(report.issue_count)}件`+(report.error?' ／ '+report.error:'');summary.classList.toggle('error',report.status==='failed');target.append(summary);
  const details=document.createElement('details'),title=document.createElement('summary');title.textContent='検算結果・確認する内容';details.append(title);
  for(const issue of report.import_issues||[]){const row=document.createElement('p');row.textContent='⚠ '+issue.label+'：'+issue.reason;details.append(row);}
  for(const month of report.months||[]){
    const label=document.createElement('h4');label.textContent=month.month;details.append(label);
    const list=document.createElement('ul');for(const c of month.checks||[]){const li=document.createElement('li');li.textContent=(c.status==='passed'?'✓ ':'⚠ ')+c.label;list.append(li);}details.append(list);
    for(const issue of month.issues||[]){const row=document.createElement('p');row.textContent=(issue.severity==='error'?'⚠ ':'△ ')+issue.label+'：'+issue.reason+' ';const href=issue.workspace_url;if(typeof href==='string'&&href.startsWith('/')&&!href.startsWith('//')){const link=document.createElement('a');link.href=href;link.textContent='確認する';row.append(link);}details.append(row);}
  }
  const home=document.createElement('a');home.href='/#dashAudit';home.textContent='ホームの最新検査・根拠を見る';details.append(home);target.append(details);
}

export function mountDailyImport(header) {
  if(!header||document.getElementById('dailyImportDialog'))return;
  if(!document.querySelector('link[href="/daily-import.css"]')){const stylesheet=document.createElement('link');stylesheet.rel='stylesheet';stylesheet.href='/daily-import.css';document.head.append(stylesheet);}
  const trigger=header.querySelector('#importBtn')||document.createElement('button');
  trigger.type='button';trigger.textContent='日々の取り込み';trigger.classList.add('daily-import-trigger');trigger.dataset.dailyImport='';
  const detailsButton=document.createElement('button');detailsButton.type='button';detailsButton.className='secondary daily-import-details';detailsButton.textContent='詳細取り込み';detailsButton.setAttribute('aria-haspopup','dialog');detailsButton.setAttribute('aria-controls','dailyImportDialog');const actions=document.createElement('div');actions.className='daily-import-actions';actions.append(trigger,detailsButton);header.append(actions);
  const dialog=document.createElement('dialog');dialog.id='dailyImportDialog';dialog.className='daily-import-dialog';dialog.setAttribute('aria-labelledby','dailyImportTitle');
  dialog.innerHTML=`<div class="daily-import-heading"><h2 id="dailyImportTitle">詳細取り込み</h2><button type="button" class="secondary" data-close>閉じる</button></div>
    <p class="daily-import-note">MCP・APIで明細や帳票をこのPCへ取得します。初回だけ接続し、取得先と期間を確認してください。</p>
    <div class="daily-import-sources">
      <section id="mfDirectPanel" class="daily-import-source daily-import-direct"></section>
      <section class="daily-import-source"><div><h3>Moneytree</h3><p>銀行・カード明細</p><p data-status="moneytree-mcp" class="daily-import-meta">保存状況を確認中…</p></div>
        <div class="daily-import-source-actions"><button type="button" id="moneytreeUpdate">ChatGPT経由で更新</button></div>
        <div class="daily-import-source-detail"><p>このPCのChatGPT連携を使って、全口座の明細と残高を取得します。チャットへの入力は不要です。</p><p id="moneytreeUpdateStatus" class="moneytree-sync-status" role="status" aria-live="polite" data-accent="info">更新状況を確認しています。</p><div id="moneytreeUpdateDetails" class="moneytree-sync-details"></div>
          <details><summary>補完用：取得済みJSONを取り込む</summary><button type="button" class="secondary" data-upload="moneytree-mcp">明細JSONを取り込む</button><div class="daily-import-request"><label>開始日<input type="date" id="dailyImportFrom"></label><label>終了日<input type="date" id="dailyImportTo"></label><button type="button" class="secondary" id="dailyImportCopy">取得の依頼文をコピー</button></div>
            <p class="daily-import-meta">前回の明細日から7日重ねた期間を候補にします。同じ取引IDは再登録しません。</p><textarea id="dailyImportRequest" aria-label="Moneytreeへの取得依頼文" readonly hidden></textarea></details></div></section>
      <section class="daily-import-source"><div><h3>マネーフォワード ME（CSV補完）</h3><p>家計簿の収入・支出詳細</p><p data-status="moneyforward-me" class="daily-import-meta">保存状況を確認中…</p></div>
        <div class="daily-import-source-actions"><button type="button" data-upload="moneyforward-me">明細CSVを取り込む</button></div>
        <p class="daily-import-source-detail">Moneytreeと重なる明細は照合し、判断できないものは照合待ちにします。<a href="https://moneyforward.com/cf" target="_blank" rel="noreferrer noopener">MEを開く ↗</a></p></section>
      <section class="daily-import-source"><div><h3>MFクラウド請求書</h3><p>請求書・見積書・送付履歴・PDF</p><p data-status="invoice" class="daily-import-meta">保存状況を確認中…</p></div>
        <div class="daily-import-source-actions"><button id="invoiceDirectStart" type="button">請求書を直接取得</button></div>
        <div class="daily-import-source-detail"><p id="invoiceDirectStatus" role="status" aria-live="polite"></p><p>保存済みの帳票は重複登録せず、売上や仕訳へ自動反映しません。<a href="/invoice-archive#oauthSettings">請求書の接続を設定</a> ／ <a href="/invoice-archive">保管画面を開く</a></p></div></section>
    </div>
    <section id="dailyImportVerification" class="daily-import-result" aria-live="polite" hidden></section>
    <div class="daily-import-footer"><button type="button" class="secondary" data-upload="">その他のCSV・JSON</button><span>手元のファイルによる取り込みも補完用に利用できます。</span></div>
    <input type="file" id="dailyImportFile" accept=".csv,.json" hidden>
    <section id="dailyImportResult" class="daily-import-result" hidden><h3 id="dailyImportResultTitle">取り込み結果</h3><p id="dailyImportMessage" role="status" aria-live="polite"></p><div id="dailyImportCounts"></div><div id="dailyImportResultActions" class="daily-import-result-actions" hidden><a href="/calendar#reviewSection" data-import-view="reviewSection">明細・仕訳の処理を見る</a><a href="/calendar#meReview" data-import-view="meReview">重複の照合を見る</a><button type="button" class="secondary" id="dailyImportReload">表示を更新</button></div></section>`;
  document.body.append(dialog);
  const $=id=>dialog.querySelector('#'+id),file=$('dailyImportFile'),message=$('dailyImportMessage'),result=$('dailyImportResult');
  let provider='',busy=false,defaultsSet=false,alive=true;
  const setBusy=value=>{busy=value;dialog.querySelectorAll('[data-upload]').forEach(b=>b.disabled=value);trigger.disabled=value;};
  function status(text,error=false){result.hidden=false;message.textContent=text;message.classList.toggle('error',error);}
  const direct=mountDirectImport(dialog,{status});
  const moneytree=mountMoneytreeImport(dialog,{onComplete:async report=>{
    if(!alive)return;renderImportVerification($('dailyImportVerification'),report.verification);
    status('Moneytreeの更新が完了しました。追加 '+number(report.inserted)+'件・取込済み '+number(report.duplicates)+'件。');
    $('dailyImportCounts').replaceChildren();for(const [label,value] of [['追加',report.inserted],['取込済み',report.duplicates],['摘要更新',report.description_updates],['購入内容の自動紐付け',report.automatic_purchases]]){const item=document.createElement('span');item.textContent=label+' '+number(value)+'件';$('dailyImportCounts').append(item);}
    $('dailyImportResultActions').hidden=false;await refresh();window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'moneytree-mcp',...report}}));
  }});
  async function refresh(){
    try{
      const response=await fetch('/api/daily-import');const state=await response.json();if(!response.ok)throw Error(state.error||'保存状況を取得できません');if(!alive)return;
      renderImportVerification($('dailyImportVerification'),state.verification);
      for(const source of Object.values(state.sources)){
        const node=dialog.querySelector('[data-status="'+source.source+'"]');
        node.textContent=source.count?`${number(source.count)}件 · 明細 ${source.first_date}〜${source.last_date} · 最終保存 ${dateTime(source.saved_at)}`:dateTime(source.saved_at);
      }
      dialog.querySelector('[data-status="invoice"]').textContent=state.invoice?`${state.invoice.office_name} · 請求書 ${number(state.invoice.billings)}件・見積書 ${number(state.invoice.quotes)}件 · 最終取得 ${dateTime(state.invoice.saved_at)}${state.invoice.status==='api_complete'?'':' · 未完了'}`:'まだ取得していません';
      if(!defaultsSet){const last=state.sources['moneytree-mcp'].last_date;const end=state.today;$('dailyImportTo').value=end;$('dailyImportFrom').value=shiftDate(last&&last<end?last:end,last?-7:-30);defaultsSet=true;}
    }catch(error){if(alive)status('保存状況を取得できません。'+error.message,true);}
  }
  const openDetails=()=>{dialog.showModal();void refresh();void direct.refresh();void moneytree.refresh();};
  mountCloudImport({trigger,detailsButton,openDetails,main:document.querySelector('body main')});
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(busy){event.preventDefault();status('取り込み中です。結果が出るまでお待ちください。');}});
  dialog.addEventListener('close',()=>{file.value='';});
  dialog.querySelectorAll('[data-upload]').forEach(button=>button.addEventListener('click',()=>{
    provider=button.dataset.upload;file.accept=provider==='moneytree-mcp'?'.json':provider==='moneyforward-me'?'.csv':'.csv,.json';file.value='';file.click();
  }));
  file.addEventListener('change',async()=>{
    const selected=file.files[0];if(!selected||busy)return;setBusy(true);$('dailyImportCounts').replaceChildren();$('dailyImportResultActions').hidden=true;$('dailyImportResultTitle').textContent='取り込み結果';status(selected.name+' を取り込み中…');
    try{
      const response=await fetch('/api/import',{method:'POST',headers:{'content-type':/\.json$/i.test(selected.name)?'application/json':'text/csv','x-import-provider':provider},body:selected});
      const data=await response.json();if(!response.ok)throw Error(data.error||'取り込みに失敗しました');if(!alive)return;
      const name=data.provider==='moneyforward-me'?'マネーフォワード ME':data.provider==='moneytree-mcp'?'Moneytree':'ファイル';
      status(`${name}の取り込みが完了しました。${data.verification?.status==='failed'?'自動検算で不一致・検査未完了があります。下の結果を確認してください。':'自動検算の結果を下に表示します。'}仕訳は自動確定していません。`,data.verification?.status==='failed');
      renderImportVerification($('dailyImportVerification'),data.verification);
      const counts=[['追加',data.inserted],['取込済み',data.duplicates],['摘要更新',data.description_updates],['Moneytreeと一致',data.matched],['購入内容の自動紐付け',data.automatic_purchases],['照合待ち',data.pending],['元データの変更',data.revisions],['不正',data.invalid]];
      for(const [label,value] of counts){if(value==null)continue;const item=document.createElement('span');item.textContent=label+' '+number(value)+'件';$('dailyImportCounts').append(item);}
      $('dailyImportResultActions').hidden=false;await refresh();window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:data}));
    }catch(error){if(alive)status(error.message,true);}finally{file.value='';if(alive)setBusy(false);}
  });
  $('dailyImportCopy').addEventListener('click',async()=>{
    const from=$('dailyImportFrom').value,to=$('dailyImportTo').value;
    if(!from||!to||from>to){status('取得する開始日と終了日を確認してください。',true);return;}
    const text=`接続済みのMoneytreeから、${from}〜${to}の全口座の明細を読み取り専用で取得し、MoneyXMateへ取り込むJSONファイルを作ってください。ページの省略や件数の切り捨てをせず、各ページの件数を確認してください。形式は {"provider":"moneytree-mcp","pages":[{"startDate":"${from}","endDate":"${to}","totalCount":各ページのtransactions件数,"transactions":[...]}]}。各明細にはid、account_id、date、amount（円の符号付き整数）、currency（JPY）、description、account_name、category_nameを元の値で含めてください。期間を分割した場合は各ページの実際の期間を記録してください。未取得の口座・通貨・投資明細があれば明示してください。金融サービスのデータや設定は変更しないでください。`;
    $('dailyImportRequest').value=text;
    try{await navigator.clipboard.writeText(text);status('取得の依頼文をコピーしました。Moneytreeに接続済みのチャットへ貼り付けてください。');}
    catch{$('dailyImportRequest').hidden=false;$('dailyImportRequest').focus();$('dailyImportRequest').select();status('依頼文を表示しました。コピーしてMoneytreeに接続済みのチャットへ貼り付けてください。');}
  });
  dialog.querySelectorAll('[data-import-view]').forEach(link=>link.addEventListener('click',event=>{if(['/', '/calendar'].includes(location.pathname)){event.preventDefault();dialog.close();window.dispatchEvent(new CustomEvent('moneyxmate:view',{detail:link.dataset.importView}));}}));
  $('dailyImportReload').addEventListener('click',()=>location.reload());
  window.addEventListener('moneyxmate:imported',()=>{if(alive)void refresh();});
  window.addEventListener('pagehide',event=>{if(!event.persisted)alive=false;},{once:true});
}
