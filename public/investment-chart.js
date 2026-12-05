import {esc,yen} from './entry-form.js';
import {basisLink,basisUrl} from './dashboard-evidence.js';
import {formatJst} from './history-format.js';
import {holdingsUpdateGuide,moneytreeUpdateSteps,moneytreeWebLink} from './moneytree-import.js';
const money=n=>n==null?'換算待ち':yen(n),foreign=(n,c)=>n.toLocaleString('ja-JP',{maximumFractionDigits:2})+' '+c;
const capitalValue=(n,waiting=false)=>n==null?(waiting?'残高反映待ち':'対応待ち'):(n>0?'+':'')+yen(n);
export function capitalBadge(value,waiting=false){const kind=value==null?'unknown':value>0?'up':value<0?'down':'flat',symbol=value==null?'…':value>0?'▲':value<0?'▼':'→';return `<span class="investment-trend trend-${kind}"><span aria-hidden="true">${symbol}</span> ${esc(capitalValue(value,waiting))}</span>`;}
export function chartScale(values){
  const valid=values.filter(Number.isFinite);if(!valid.length)return null;
  const min=Math.min(...valid),max=Math.max(...valid),span=max-min;
  let step=500;while(span/step>6){const power=10**Math.floor(Math.log10(step)),n=step/power;step=n<2?2*power:n<5?5*power:10*power;}
  let low=Math.floor(min/step)*step,high=Math.ceil(max/step)*step;if(high-low<2*step){low-=step;high+=step;}low=Math.max(min>=0?0:-Infinity,low);if(high===low)high+=step;
  const ticks=[];for(let n=low;n<=high+step/100;n+=step)ticks.push(n);
  return {min:low,max:high,step,ticks};
}
export function trendBadge(trend,{compact=false,link=esc}={}){
  if(!trend||trend.delta_yen==null)return `<span class="investment-trend trend-unknown">${link(trend?.label||'比較待ち')}</span>`;
  const delta=(trend.delta_yen>0?'+':'')+yen(trend.delta_yen),pct=trend.percent==null?'':`（${trend.percent>0?'+':''}${trend.percent.toFixed(2)}%）`;
  const streak=trend.streak>1?(trend.direction==='flat'?trend.streak+'回変化なし':trend.streak+'回連続'+(trend.direction==='up'?'増加':'減少')):'';
  return `<span class="investment-trend trend-${esc(trend.direction)}" title="${esc([trend.reason,streak].filter(Boolean).join(' ／ '))}">${link(trend.symbol+' '+delta+(compact?'':pct))}${!compact&&streak?'<span class="investment-trend-caption">'+esc(streak)+'</span>':''}</span>`;
}

function holdingProfitCell(data,profit){
  if(profit?.applicable===false)return '<span class="dash-muted">対象外</span>';
  if(!profit?.evidence_key)return '<span class="dash-muted">未取得</span>';
  const {value,currency,evidence_key}=profit;
  if(value==null)return basisLink(data,evidence_key,'未確認','trend-unknown');
  const text=(value>0?'+':'')+(currency==='JPY'?yen(value):foreign(value,currency));
  return basisLink(data,evidence_key,text,value>0?'trend-up':value<0?'trend-down':'trend-flat');
}
export function renderInvestmentChart(data,series,range='90'){
  if(!series.points.length)return '<p class="investment-chart-empty">まだ残高の取得履歴がありません。</p>';
  const all=series.points,last=all.at(-1),cutoff=range==='all'?null:new Date(Date.parse(last?.date+'T00:00:00Z')-Number(range)*86400000).toISOString().slice(0,10),points=all.filter(p=>!cutoff||p.date>=cutoff),scale=chartScale(points.map(p=>p.yen));
  if(!scale&&points.some(p=>p.awaiting_balance))return '<p class="investment-chart-empty">投資口座の残高反映待ちです。比較できる時点から差額を表示します。</p>';
  if(!scale)return '<p class="investment-chart-empty">円換算に使える残高・為替レートを取得すると、ここにグラフを表示します。</p>';
  const width=960,height=238,left=112,right=24,top=18,bottom=44,plotWidth=width-left-right,plotHeight=height-top-bottom;
  const dates=points.map(p=>Date.parse(p.observed_at.replace(' ','T')+(p.observed_at.includes('T')?'':'Z'))),firstTime=Math.min(...dates),lastTime=Math.max(...dates),x=i=>lastTime===firstTime?left+plotWidth/2:left+(dates[i]-firstTime)/(lastTime-firstTime)*plotWidth,y=value=>top+(scale.max-value)/(scale.max-scale.min)*plotHeight;
  const grid=scale.ticks.map(t=>`<g><line x1="${left}" x2="${width-right}" y1="${y(t)}" y2="${y(t)}" class="investment-grid"/><text x="${left-10}" y="${y(t)+5}" text-anchor="end">${esc(yen(t))}</text></g>`).join('');
  // Unknown conversion or a changed account set breaks the line instead of
  // inventing an intervening balance or presenting new accounts as gains.
  let previous=null;const paths=[],markers=[];
  points.forEach((p,i)=>{if(p.yen==null){previous=null;return;}if(previous&&previous.p.members===p.members)paths.push(`<path d="M${x(previous.i)},${y(previous.p.yen)} L${x(i)},${y(p.yen)}" class="investment-line trend-${p.yen>previous.p.yen?'up':p.yen<previous.p.yen?'down':'flat'}"/>`);previous={p,i};const key=p.evidence_key||(series.key==='all'?'investment-observation:'+p.observation_id:'investment-point:'+p.observation_id+':'+series.key),title=formatJst(p.observed_at)+' ／ '+yen(p.yen)+' ／ 根拠を確認';markers.push(`<a href="${esc(basisUrl(data,key))}" data-dash-basis="${esc(key)}" aria-label="${esc(title)}"><title>${esc(title)}</title><circle cx="${x(i)}" cy="${y(p.yen)}" r="5" class="investment-point"/><circle cx="${x(i)}" cy="${y(p.yen)}" r="12" class="investment-hit"/></a>`);});
  const indices=[...new Set([0,Math.floor((points.length-1)/2),points.length-1])],sameDay=points[0].date===points.at(-1).date;
  const labels=indices.map(i=>`<text x="${x(i)}" y="${height-16}" text-anchor="${i===0?'start':i===points.length-1?'end':'middle'}">${esc(sameDay?formatJst(points[i].observed_at).slice(11,19):points[i].date.replaceAll('-','/'))}</text>`).join('');
  return `<figure class="investment-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="investmentChartTitle investmentChartDescription"><title id="investmentChartTitle">${esc(series.label)}の${series.metric==='capital'?'入出金との差額（参考）':'円換算残高'}推移</title><desc id="investmentChartDescription">実際に取得した${points.filter(p=>p.yen!=null).length}時点を表示。縦軸は${scale.step}円刻み。${scale.min}円から${scale.max}円まで。取得していない時点は補いません。</desc>${grid}${paths.join('')}${markers.join('')}${labels}</svg><figcaption>縦軸 ${esc(yen(scale.step))}刻み${scale.step!==500?'（表示範囲に合わせて調整）':''}・${scale.min!==0?'拡大表示・':''}点を押すと計算根拠${points.length===1?' ／ まだ1時点です。次回の残高取得から推移を比較します。':''}${sameDay?' ／ '+esc(points[0].date.replaceAll('-','/'))+' 日本時間':''}</figcaption></figure>`;
}
export function renderHoldings(holdings, showGuide=true) {
  if (!holdings) return '<p class="dash-investment-note">この期間の保有銘柄は未取得です。ChatGPT連携では口座残高を表示します。銘柄は「詳細取り込み」でClaude連携を設定すると確認できます。</p>';
  const {groups,fetched_at}=holdings;
  const guide=showGuide?holdingsUpdateGuide():'';
  if (!groups.length) return '<p class="dash-investment-note">'+esc(formatJst(fetched_at))+' 取得時点で対象の投資口座は0件です。</p>'+guide;
  const count=groups.reduce((n,g)=>n+g.positions.length,0);
  const number=n=>n==null?'未取得':n.toLocaleString('ja-JP',{maximumFractionDigits:12});
  const price=(n,c)=>n==null?'未取得':c==='JPY'?yen(n):number(n)+' '+(c==='unknown'?'（通貨未取得）':c);
  const rows=groups.map(({account,positions})=>{
    const heading='<tr><th colspan="6">'+esc(account.institution_name)+' ／ '+esc(account.account_nickname)+'　残高 '+esc(price(account.account_balance,account.account_currency))+'</th></tr>';
    if (!positions.length) return heading+'<tr><td colspan="6">'+(account.account_detail_type==='transactions'?'現金等の取引口座':'取得した保有明細は0件')+'</td></tr>';
    return heading+positions.map(p=>'<tr><td>'+esc(p.position_name||'銘柄名未取得')+(p.position_ticker?'<small>'+esc(p.position_ticker)+'</small>':'')+'</td><td class="number">'+esc(number(p.position_quantity))+'</td><td class="number">'+esc(price(p.position_market_value,p.position_currency))+'</td><td class="number">'+esc(price(p.position_acquisition_value,p.position_currency))+'</td><td class="number">'+esc(price(p.unrealized_profit??p.position_profit,p.position_currency))+'</td><td>'+esc(p.position_date)+'</td></tr>').join('');
  }).join('');
  return '<details class="investment-holdings" open><summary>保有銘柄・'+count+'件</summary><p class="dash-investment-note">Moneytree照会 '+esc(formatJst(fetched_at))+' ／ 約定の反映時刻は取得できません。評価日は銘柄ごとに表示します。</p>'+guide+'<div class="table-scroll"><table class="dash-list"><thead><tr><th>銘柄・コード</th><th>数量</th><th>評価額</th><th>取得額</th><th>含み損益</th><th>評価日</th></tr></thead><tbody>'+rows+'</tbody></table></div></details>';
}
export function renderInvestmentPanel(data,{selected='all',range='90',metric='capital'}={}){
  const v=data.investments;if(!v)return '';
  const assets=v.mercoin?.assets??[],hasAccounts=v.balances.length>0,mark=v.mercoin?.mark;
  const confirmation=mark?'<p class="dash-investment-note">メルコインで確認した口座全体の運用額 '+esc(yen(mark.total_yen))+'（'+esc(mark.day)+'）</p>':'';
  if(!hasAccounts&&!assets.length)return confirmation+(v.holdings?renderHoldings(v.holdings):v.mercoin?'<p class="investment-chart-empty">登録した報告書・確認記録では暗号資産の保有残高は0です。</p>':'<p class="investment-chart-empty">「詳細取り込み」で投資口座の連携や月間報告書の取り込みができます。</p>');
  const proof=(key,label,cls)=>basisLink(data,key,label,cls),c=v.capital,canCapital=c?.portfolios.some(p=>p.basis_known);
  const mode=metric==='capital'&&canCapital&&!assets.some(a=>a.series.key===selected)?'capital':'balance';
  const choices=hasAccounts?[...(mode==='capital'?c.series:v.series)]:[];
  choices.push(...assets.map(a=>a.series));
  const series=choices.find(s=>s.key===selected)||choices[0],asset=assets.find(a=>a.series===series);
  const hasUsd=v.balances.some(b=>b.currency!=='JPY'),rate=hasUsd?v.fx:null;
  const difference=c?.difference_yen??null,differenceSymbol=difference==null?'…':difference>0?'▲':difference<0?'▼':'→',differenceClass='trend-'+(difference==null?'unknown':difference>0?'up':difference<0?'down':'flat');
  const summary=`<div class="investment-summary"><div><span>${esc((assets.length?'証券口座残高':'投資残高')+(v.retirement_excluded?'・年金を除く':'・年金を含む'))} <a href="/setup#investment-scope">集計範囲</a></span><strong>${proof('investment-converted-total',money(v.total_yen))}</strong></div><div><span>${proof('investment-capital-all','入出金との差額（参考）')}</span><strong>${proof('investment-capital-all',differenceSymbol+' '+capitalValue(difference,c?.awaiting_balance),differenceClass)}</strong></div><div><span>比較期間内の入金累計</span><b>${proof('investment-capital-inputs',money(c?.deposits_yen??null))}</b></div><div><span>比較期間内の受取・出金</span><b>${proof('investment-capital-outputs',money(c?.withdrawals_yen??null))}</b></div></div>`;
  const fxkey=rate?'investment-fx:'+rate.snapshot_id+':'+rate.date:null;
  const fxline=`<div class="investment-fx-line"><span>${rate?proof(fxkey,'1 USD = '+rate.jpy_per_usd.toLocaleString('ja-JP',{maximumFractionDigits:4})+'円')+' ／ ECB '+esc(rate.date.replaceAll('-','/'))+' 公表'+(rate.stale?' <span class="investment-warning">古い参照レート</span>':''):hasUsd?'USDの円換算レートは未取得・期限切れです':'円建て口座は為替換算不要です'}${v.missing_currencies?.length?' ／ 換算待ち '+esc(v.missing_currencies.join('・'))+' のため合計は保留':''}</span><button type="button" class="secondary" data-investment-refresh>為替を更新</button><span id="dashInvestmentFxMessage" role="status"></span></div>`;
  const controls=`<div class="investment-chart-heading"><h3>推移 ${proof(asset?'mercoin-history:'+asset.symbol:'investment-history',series.points.length+'時点')}</h3><label>表示<select data-investment-metric><option value="capital"${mode==='capital'?' selected':''}${!canCapital?' disabled':''}>入出金との差額</option><option value="balance"${mode==='balance'?' selected':''}>残高</option></select></label><label>口座<select data-investment-account>${choices.map(s=>`<option value="${esc(s.key)}"${s.key===series.key?' selected':''}>${esc(assets.length&&s.key==='all'?'証券口座全体'+(v.retirement_excluded?'（年金を除く）':'（年金を含む）'):s.label)}</option>`).join('')}</select></label><label>期間<select data-investment-range>${[['30','30日'],['90','90日'],['all','全期間']].map(([value,label])=>`<option value="${value}"${value===range?' selected':''}>${label}</option>`).join('')}</select></label><span>${mode==='capital'?capitalBadge(series.points.at(-1)?.yen??null,series.points.at(-1)?.awaiting_balance):trendBadge(series.trend,{compact:true})}</span></div>`;
  const portfolios=c?.portfolios.length?`<div class="table-scroll"><table class="dash-list investment-capital-table"><colgroup><col><col><col><col><col></colgroup><thead><tr><th>投資先・比較の起点</th><th>残高</th><th>入金累計</th><th>受取・出金</th><th>差額（参考）</th></tr></thead><tbody>${c.portfolios.map(p=>{const obs=c.observation_id,suffix=obs+':'+p.key;return `<tr><td>${proof('investment-capital:'+p.key,p.label)}<small>${p.reset?proof('investment-capital-reset:'+p.key,p.reset.after_date.replaceAll('-','/')+' 開始残高 '+money(p.reset.opening_balance_yen)):p.period_from?esc(p.period_from.replaceAll('-','/')+' 初回確認入金から'):'入金の対応待ち'}</small></td><td class="number">${proof('investment-capital-balance:'+suffix,money(p.balance_yen))}</td><td class="number">${proof('investment-capital-deposits:'+suffix,money(p.deposits_yen))}</td><td class="number">${proof('investment-capital-withdrawals:'+suffix,money(p.withdrawals_yen))}</td><td class="number">${proof('investment-capital:'+p.key,capitalValue(p.difference_yen,p.awaiting_balance),'trend-'+(p.difference_yen==null?'unknown':p.difference_yen>0?'up':p.difference_yen<0?'down':'flat'))}</td></tr>`;}).join('')}</tbody></table></div>`:'';
  const rows=v.balances.filter(b=>b.amount!==0||b.trend.delta_yen).map(b=>`<tr><td>${proof('investment-balance:'+b.id,b.label)}</td><td class="number">${proof('investment-yen:'+b.id,money(b.yen))}${b.currency!=='JPY'?'<small>'+proof('investment-balance:'+b.id,foreign(b.amount,b.currency))+'</small>':''}</td><td class="number investment-change-cell">${trendBadge(b.trend,{compact:true,link:label=>proof('investment-change:'+b.id,label)})}</td><td class="number">${holdingProfitCell(data,b.holding_profit)}</td></tr>`).join('');
  const assetRows=assets.map(asset=>{
    const {current,symbol,series,day,adjusted}=asset,report=v.mercoin.report;
    const label='<button type="button" class="link-button" data-mercoin-chart="'+esc(series.key)+'">'+esc(series.label)+'</button>';
    const amount=esc(asset.quantity)+' '+esc(symbol);
    const quantity=adjusted?amount+'（'+esc(day)+' 補完済み）':'<a href="/api/investments/mercoin/report?day='+esc(report.day)+'">'+amount+'</a>（'+esc(report.day)+' 月末）';
    const value=current?proof(current.evidence_key,money(current.yen)):'相場の取得待ち';
    const movement=current?trendBadge(series.trend,{compact:true})+'<small>24h '+capitalBadge(asset.change_24h_yen)+'</small>':'「日々の取り込み」で価格を更新';
    return '<tr><td>'+label+'<small>'+quantity+'</small></td><td class="number">'+value+'</td><td class="number investment-change-cell">'+movement+'</td><td class="number">'+holdingProfitCell(data,asset.holding_profit)+'</td></tr>';
  }).join('');
  const waitingNote=c?.awaiting_balance?'<div class="dash-investment-note"><strong>Moneytree側の残高更新待ち</strong><p>銀行の入出金は取得済みです。投資口座の残高が更新されると参考差額を表示します。</p><p>'+moneytreeUpdateSteps+' '+moneytreeWebLink+'</p></div>':'';
  const securities=summary+waitingNote+'<p class="investment-capital-formula">差額 ＝ 残高 ＋ 受取・出金 − 入金 − 開始残高。'+proof('investment-capital-all','比較期間・元明細を確認')+'</p>'+portfolios+(hasUsd?fxline:'');
  const table=`<div class="investment-account-heading">口座別の評価</div><div class="table-scroll"><table class="dash-list investment-account-table"><colgroup><col><col class="account-value-col"><col class="account-change-col"><col class="account-profit-col"></colgroup><thead><tr><th>投資口座</th><th class="number">残高（円換算）</th><th class="number">前回比</th><th class="number">含み損益</th></tr></thead><tbody>${rows}${assetRows}</tbody></table></div><p class="dash-investment-note">含み損益は、今持っている分が購入時からいくら増減したかを示します。${v.holdings?`銘柄取得 ${esc(formatJst(v.holdings.fetched_at))}。`:''}${hasUsd?'外貨建ては現地通貨で表示します。':''}</p>`;
  const notes=renderHoldings(v.holdings,!c?.awaiting_balance)+'<p class="dash-investment-note">集計範囲は帳簿の設定に従います。入出金との差額は取込範囲の参考値です。口座ごとの起点が異なり、為替・手数料等も含みます。'+proof('investment-purchases','売買単位の損益は未取得')+'。</p>';
  return (hasAccounts?securities:'')+controls+renderInvestmentChart(data,series,range)+table+confirmation+(hasAccounts?notes:'');
}
