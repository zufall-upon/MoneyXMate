import {esc,api as holdingsRequest} from './entry-form.js';
import {mountCloudImport,holdingsProgress} from './cloud-import.js';
import {mountMoneytreeImport,moneytreeUpdateSteps,moneytreeWebLink} from './moneytree-import.js';
import {mountDirectImport} from './direct-import.js';
const number=value=>Number(value||0).toLocaleString('ja-JP');
const dateTime=value=>{
  if(!value)return 'まだ取り込んでいません';
  const date=new Date(value.includes('T')?value:value.replace(' ','T')+'Z');
  return Number.isNaN(date.getTime())?value:new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(date);
};
const shiftDate=(date,days)=>{const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
function renderClaudeReference({accounts,transactions}) {
  if(!accounts&&!transactions)return '<p>参照用の記録はまだありません。ChatGPT経由で明細を取得できた日は、そちらの明細を使用します。</p>';
  const table=(title,snapshot,kind)=>{
    if(!snapshot)return '<p>'+title+'は未取得です。</p>';
    const values=snapshot.rows.map(r=>kind==='accounts'?
      [r.institution_name,r.account_nickname,r.account_balance_original_currency,r.account_currency]:
      [r.transaction_date,r.transaction_description,r.transaction_amount,r.account_currency]);
    const headers=kind==='accounts'?['金融機関','口座','残高','通貨']:['日付','摘要','金額','通貨'];
    return '<h4>'+title+' '+values.length+'件</h4><p>'+esc(snapshot.from_day?snapshot.from_day+' ～ '+snapshot.to_day:snapshot.to_day)+' ／ 取得 '+esc(dateTime(snapshot.fetched_at))+'</p><div class="table-scroll"><table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+values.map(row=>'<tr>'+row.map(x=>'<td>'+esc(typeof x==='number'?x.toLocaleString('ja-JP',{maximumFractionDigits:12}):x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
  };
  return '<p>Claudeの明細には取引IDがないため、ここで原本を確認できます。帳簿への登録には対応するCSV・JSONを利用できます。</p>'+table('口座残高',accounts,'accounts')+table('取引明細',transactions,'transactions');
}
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
    <p class="daily-import-note">MCP・APIで明細や帳票をこのPCへ取得します。使う連携だけ設定できます。Claude・ChatGPTの両方が未設定でも、MF連携と対応するCSV・JSONを利用できます。</p>
    <div class="daily-import-sources">
      <section id="mfDirectPanel" class="daily-import-source daily-import-direct"></section>
      <section class="daily-import-source"><div><h3>Moneytree</h3><p>銀行・カード明細、口座残高、保有銘柄</p><p data-status="moneytree-mcp" class="daily-import-meta">保存状況を確認中…</p></div>
        <div class="daily-import-source-actions"><button type="button" id="moneytreeUpdate">ChatGPT/Claude経由で更新</button></div>
        <div class="daily-import-source-detail"><p>Moneytreeに反映済みの明細・残高を読み込みます。下のClaude連携を有効にすると、保有銘柄も取得します。</p><details><summary>Moneytree側の更新を待っているとき</summary><p>新しい約定が見当たらない場合は、口座の更新状況を確認してください。${moneytreeUpdateSteps} ${moneytreeWebLink}</p></details><div id="moneytreeUpdateStatus" class="moneytree-sync-status cloud-import-sources" role="status" aria-live="polite">更新状況を確認しています。</div><div id="moneytreeUpdateDetails" class="moneytree-sync-details"></div>
          <fieldset><legend>保有銘柄（Claude経由）</legend><label><input type="checkbox" id="holdingsEnabled" disabled> Moneytreeの更新と日々の取り込みでClaudeを使う</label> <button type="button" id="holdingsRefresh" class="secondary" disabled>銘柄だけ更新</button><p class="daily-import-meta">このPCのClaude CodeとClaudeに接続したMoneytreeを使います。銘柄・評価額を取得します。ChatGPT経由で取得できないときは、口座残高と直近30日の明細も参照用に保存します。取得ごとにClaudeの利用枠を使います。</p><p id="holdingsStatus" role="status"></p><details id="claudeReference"><summary>Claudeで取得した口座・明細を確認</summary><div id="claudeReferenceRows"></div></details></fieldset>
          <details><summary>補完用：取得済みJSONを取り込む</summary><button type="button" class="secondary" data-upload="moneytree-mcp">明細JSONを取り込む</button><div class="daily-import-request"><label>開始日<input type="date" id="dailyImportFrom"></label><label>終了日<input type="date" id="dailyImportTo"></label><button type="button" class="secondary" id="dailyImportCopy">取得の依頼文をコピー</button></div>
            <p class="daily-import-meta">前回の明細日から7日重ねた期間を候補にします。同じ取引IDは再登録しません。</p><textarea id="dailyImportRequest" aria-label="Moneytreeへの取得依頼文" readonly hidden></textarea></details></div></section>
      <section class="daily-import-source"><div><h3>メルコイン</h3><p>暗号資産の月末保有数量</p><p id="mercoinImportState" class="daily-import-meta" role="status"></p></div>
        <div class="daily-import-source-actions"><button type="button" data-upload="mercoin">月間報告書CSVを取り込む</button></div>
        <p class="daily-import-source-detail">数量は報告書で、円換算の参考価格は「日々の取り込み」で更新します。<a href="https://help.jp.mercari.com/guide/articles/1369/" target="_blank" rel="noreferrer">報告書の取得方法</a></p></section>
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
  const moneytree=mountMoneytreeImport(dialog);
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
  $('claudeReference').addEventListener('toggle',async()=>{
    if(!$('claudeReference').open)return;
    const holder=$('claudeReferenceRows');holder.textContent='読み込み中…';
    try{const data=await holdingsRequest('/api/investments/claude-reference');holder.innerHTML=renderClaudeReference(data);}catch(e){holder.textContent=e.message;}
  });
  const holdingsUrl='/api/investments/holdings',toggle=$('holdingsEnabled'),update=$('holdingsRefresh'),info=$('holdingsStatus');
  let changingHoldings=false,firstHoldingsCheck;
  function displayHoldings(s){
    if(s.running)clearInterval(firstHoldingsCheck);
    toggle.checked=s.enabled;toggle.disabled=changingHoldings||s.running;update.disabled=toggle.disabled||!s.enabled;
    update.textContent=s.running?'銘柄を取得中…':'銘柄だけ更新';
    if(changingHoldings&&!s.running)return;
    const result=s.running?holdingsProgress(s):s.last_error?'銘柄を更新できませんでした。'+s.last_error:!s.enabled?'銘柄の自動取得はオフです。':s.fetched_at&&s.positions!=null?'✓ '+number(s.accounts)+'口座・保有銘柄 '+number(s.positions)+'件を取得済み。':'次の「日々の取り込み」で取得します。';
    info.textContent=result+(s.fetched_at?' ／ 最終成功 '+dateTime(s.fetched_at):'');
  }
  async function holdingsAction(action){
    if(!action)return cloud.refresh();
    if(changingHoldings)return;
    changingHoldings=true;toggle.disabled=update.disabled=true;
    let requestError='';
    try{
      if(action==='settings')await holdingsRequest(holdingsUrl,{action,enabled:toggle.checked});
      if(action==='refresh'){
        info.textContent='保有銘柄の取得を開始しています…';
        firstHoldingsCheck=setInterval(()=>void cloud.refresh(),1500);
        const r=await holdingsRequest(holdingsUrl,{action});
        if(r.status==='complete')window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'holdings'}}));
      }
    }catch(error){requestError=error.message;}
    finally{clearInterval(firstHoldingsCheck);changingHoldings=false;}
    await cloud.refresh();
    try{
      const s=await holdingsRequest(holdingsUrl);
      displayHoldings(s);
      if(requestError&&!s.running&&!s.last_error)info.textContent=requestError+' '+info.textContent;
    }catch(error){info.textContent=requestError||error.message;}
  }
  toggle.addEventListener('change',()=>void holdingsAction('settings'));
  update.addEventListener('click',()=>void holdingsAction('refresh'));
  async function refreshMercoinState(){
    const node=$('mercoinImportState');
    try{const state=await holdingsRequest('/api/investments/mercoin');node.textContent=state?.report?state.report.day+' 月末報告書 ／ '+(state.assets.map(a=>a.quantity+' '+a.symbol).join('、')||'保有残高なし')+(state.report.warning?' ／ '+state.report.warning:''):'報告書は未登録です。';}
    catch(e){node.textContent=e.message;}
  }
  const openDetails=source=>{
    if(!dialog.open)dialog.showModal();
    void refreshMercoinState();void holdingsAction();void refresh();void direct.refresh();void moneytree.refresh();void cloud.refresh();
    const target=source==='holdings'?$('holdingsRefresh'):source==='accounting'?$('mfDirectStart'):null;
    if(target){target.scrollIntoView({block:'center'});target.focus({preventScroll:true});}
  };
  const cloud=mountCloudImport({trigger,detailsButton,openDetails,main:document.querySelector('body main'),moneytreeButton:$('moneytreeUpdate'),moneytreeStatus:$('moneytreeUpdateStatus'),onHoldingsState:displayHoldings});
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(busy){event.preventDefault();status('取り込み中です。結果が出るまでお待ちください。');}});
  dialog.addEventListener('close',()=>{file.value='';});
  dialog.querySelectorAll('[data-upload]').forEach(button=>button.addEventListener('click',()=>{
    provider=button.dataset.upload;file.accept=provider==='moneytree-mcp'?'.json':provider?'.csv':'.csv,.json';file.value='';file.click();
  }));
  file.addEventListener('change',async()=>{
    const selected=file.files[0];if(!selected||busy)return;setBusy(true);$('dailyImportCounts').replaceChildren();$('dailyImportResultActions').hidden=true;$('dailyImportResultTitle').textContent='取り込み結果';status(selected.name+' を取り込み中…');
    try{
      if(provider==='mercoin'){
        const response=await fetch('/api/investments/mercoin/report',{method:'POST',headers:{'content-type':'text/csv'},body:selected});
        const data=await response.json();if(!response.ok)throw Error(data.error||'報告書を取り込めませんでした。');
        status(data.day+' 月末 '+(data.balances.filter(b=>Number(b.quantity)>0).map(b=>b.quantity+' '+b.symbol).join('、')||'保有残高なし')+(data.duplicates?'（取込済み）':' を登録しました。')+' 「日々の取り込み」で円換算額を更新できます。');
        await refreshMercoinState();window.dispatchEvent(new CustomEvent('moneyxmate:imported',{detail:{provider:'mercoin'}}));return;
      }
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
  window.addEventListener('moneyxmate:imported',()=>{if(!alive)return;void refresh();if(dialog.open){void holdingsAction();void moneytree.refresh();}});
  window.addEventListener('pagehide',event=>{if(!event.persisted)alive=false;},{once:true});
}
