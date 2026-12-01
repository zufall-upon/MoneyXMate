import {applicationSettings} from './application-settings.mjs';
import {validInvestmentAccounts} from './investment-history.mjs';
import {cachedFxRates,fxForDay,jstDay} from './investment-fx.mjs';
const dateOf=s=>new Date(s.includes('T')?s:s.replace(' ','T')+'Z');
const rounded=n=>Math.round(n*100)/100;
export const retirementAccount=(group,account)=>/pension|defined_contribution|retirement|ideco/i.test(account.account_subtype||'')||!account.account_subtype&&/確定拠出|確定給付|iDeCo|企業年金|国民年金基金/i.test([group.institutionName,account.nickname,account.institution_account_name].join(' '));
export function balanceTrend(points){
  const current=points.at(-1),prior=points.at(-2);
  if(!current||!prior||current.yen==null||prior.yen==null)return {direction:'unknown',symbol:'…',delta_yen:null,percent:null,label:'比較待ち',reason:'比較できる残高と換算レートが2時点分必要です'};
  if(current.members!==prior.members)return {direction:'unknown',symbol:'…',delta_yen:null,percent:null,label:'対象口座の変更',reason:'口座の追加・削除・通貨変更があるため、単純な前回比を出しません'};
  const delta=current.yen-prior.yen,direction=delta>0?'up':delta<0?'down':'flat',symbol=delta>0?'▲':delta<0?'▼':'→';let streak=0;
  for(let i=points.length-1;i>0;i--){const p=points[i],q=points[i-1];if(p.yen==null||q.yen==null||p.members!==q.members||Math.sign(p.yen-q.yen)!==Math.sign(delta))break;streak++;}
  return {direction,symbol,delta_yen:delta,percent:prior.yen>0?rounded(delta/prior.yen*100):null,label:direction==='flat'?'前回と同じ':'前回より'+(direction==='up'?'増加':'減少'),streak,previous_observation_id:prior.observation_id,previous_at:prior.observed_at,previous_yen:prior.yen,current_yen:current.yen,reason:'取得時点の残高の前回比。入出金・為替の影響を含み、運用損益ではありません'};
}
export function investmentSeries(db){
  const excludeRetirement=applicationSettings(db).investment_scope.exclude_retirement,scopeLabel=excludeRetirement?'投資口座全体（年金を除く）':'投資口座全体（年金を含む）',rates=cachedFxRates(db),has=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='investment_account_observations'").get();
  const snapshots=has?db.prepare("SELECT o.id observation_id,o.observed_at,s.id snapshot_id,s.payload_json FROM investment_account_observations o JOIN mcp_snapshots s ON s.id=o.snapshot_id ORDER BY o.observed_at,o.id").all():db.prepare("SELECT id observation_id,retrieved_at observed_at,id snapshot_id,payload_json FROM mcp_snapshots WHERE provider='moneytree' AND scope='accounts' AND method='show_accounts' ORDER BY retrieved_at,id").all();
  const observations=[];
  for(const s of snapshots){let payload;try{payload=JSON.parse(s.payload_json);}catch{continue;}if(!validInvestmentAccounts(payload)||!Number.isFinite(+dateOf(s.observed_at)))continue;
    const date=jstDay(dateOf(s.observed_at)),fx=fxForDay(rates,date),balances=[],excluded_retirement=[];
    for(const g of payload.accountGroups.investments)for(const a of g.accounts){const yen=a.currency==='JPY'?Math.round(a.current_balance):a.currency==='USD'&&fx?Math.round(a.current_balance*fx.jpy_per_usd):null,b={id:a.id,label:(g.institutionName||'投資口座')+' ／ '+(a.nickname||a.institution_account_name||a.id),institution:g.institutionName||'',institution_key:g.institutionKey||a.institution_entity_key||'',kind:a.account_subtype,currency:a.currency,amount:a.current_balance,yen,fx:a.currency==='USD'?fx:null,snapshot_id:s.snapshot_id,observation_id:s.observation_id,observed_at:s.observed_at,original:a};if(excludeRetirement&&retirementAccount(g,a))excluded_retirement.push(b);else balances.push(b);}
    const members=balances.map(b=>b.id+':'+b.currency).sort().join('|'),complete=balances.length>0&&balances.every(b=>b.yen!=null);
    observations.push({observation_id:s.observation_id,snapshot_id:s.snapshot_id,observed_at:s.observed_at,date,balances,excluded_retirement,members,yen:complete?balances.reduce((n,b)=>n+b.yen,0):null,missing_currencies:[...new Set(balances.filter(b=>b.yen==null).map(b=>b.currency))]});
  }
  const latest=observations.at(-1),accounts=latest?.balances||[],series=[{key:'all',label:scopeLabel,points:observations.map(o=>({observation_id:o.observation_id,snapshot_id:o.snapshot_id,observed_at:o.observed_at,date:o.date,yen:o.yen,members:o.members}))}];
  for(const account of accounts){const points=observations.map(o=>{const b=o.balances.find(b=>String(b.id)===String(account.id));return {observation_id:o.observation_id,snapshot_id:o.snapshot_id,observed_at:o.observed_at,date:o.date,yen:b?.yen??null,amount:b?.amount??null,currency:b?.currency??null,members:b?b.id+':'+b.currency:'missing',fx:b?.fx??null};});series.push({key:String(account.id),label:account.label,points});account.trend=balanceTrend(points);}
  for(const s of series){s.trend=balanceTrend(s.points);s.current_yen=s.points.at(-1)?.yen??null;}
  return {retirement_excluded:excludeRetirement,scope_label:scopeLabel,snapshot_id:latest?.snapshot_id||null,observation_id:latest?.observation_id||null,observed_at:latest?.observed_at||null,valuation_date:latest?.date||null,balances:accounts,observations,series,total_yen:latest?.yen??null,excluded_retirement:latest?.excluded_retirement||[],missing_currencies:latest?.missing_currencies||[],trend:series[0].trend,fx:latest?fxForDay(rates,latest.date):null,fx_latest_date:rates.at(-1)?.date||null,observation_count:observations.length};
}
