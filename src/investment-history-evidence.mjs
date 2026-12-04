import {ECB_URL,ECB_REFERENCE} from './investment-fx.mjs';
import {formatJst} from '../public/history-format.js';
import {addInvestmentCapitalEvidence} from './investment-capital-evidence.mjs';
export function addInvestmentHistoryEvidence(nodes,v){
  const node=(key,title,value,description,rows=[],extra={})=>nodes[key]={key,title,value,description,rows,unit:'yen',...extra};
  const ref=(key,label,extra={})=>({ref:key,label:label||nodes[key].title,value:nodes[key].value,unit:nodes[key].unit,...extra});
  for(const g of v.holdings?.groups??[]){
    const b=v.balances.find(b=>b.id===g.balance_id);
    if(!b?.holding_profit?.evidence_key)continue;
    const {value,currency,evidence_key}=b.holding_profit;
    const unit=c=>c==='JPY'?'yen':'currency:'+c;
    node(evidence_key,b.label+'の含み損益',value,'保有銘柄ごとの評価損益を同じ通貨で合計しています。損益の配信がない銘柄は、評価額と取得額がそろった場合に差額を使います。',
      g.positions.map(p=>({label:p.position_name||p.position_ticker||'保有銘柄',date:p.position_date,value:p.unrealized_profit,unit:unit(p.position_currency),note:p.position_profit!=null?'Moneytreeの評価損益':'評価額 − 取得額'})),
      {unit:unit(currency||b.currency),metadata:'銘柄の取得 '+formatJst(v.holdings.fetched_at),notice:value==null?'通貨または損益を確認できないため、口座の合計は保留しています。':null});
  }
  for(const {series,symbol,current,cost_yen,holding_profit} of v.mercoin?.assets??[]){
    for(const p of series.points)node(p.evidence_key,series.label+'の参考評価額',p.yen,'保有数量をbitbankの銘柄別配信価格で円換算しました。',
      [{label:'評価に使った数量',text:p.quantity+' '+symbol},...p.notes.map(n=>({label:n.kind==='purchase'?'報告書後の購入':'確認済み数量',date:n.day,text:n.quantity+' '+symbol})),{label:'1 '+symbol+'の価格',value:p.price,note:formatJst(p.observed_at)}],
      {formula:p.quantity+' '+symbol+' × '+p.price.toLocaleString('ja-JP')+' 円/'+symbol+'（円未満四捨五入）',
       references:[{label:'月間報告書CSV',url:'/api/investments/mercoin/report?day='+p.report_day},{label:'取得時の相場',url:'/api/investments/mercoin/quote?symbol='+symbol+'&stamp='+p.stamp}]});
    if(holding_profit)node(holding_profit.evidence_key,series.label+'の含み損益',holding_profit.value,
      '報告書の売買と月末数量を照合し、その後の確認済み購入を加えます。一部売却した場合は、売却直前の平均取得単価で残りの取得額を求めます。',
      [...(current?[ref(current.evidence_key,'保有分の参考評価額')]:[{label:'参考評価額',value:null}]),{label:'保有分の取得額',value:cost_yen,coefficient:-1}],
      {formula:'参考評価額 − 保有分の取得額（円単位）',references:[{label:'月間報告書CSV',url:'/api/investments/mercoin/report?day='+v.mercoin.report.day}],
       notice:holding_profit.value==null?'数量に対応する購入額または参考価格を確かめられるまで算出を保留します。':null});
    node('mercoin-history:'+symbol,series.label+'の評価履歴',series.points.length,'各時点の評価額と計算根拠を確認できます。',
      series.points.slice().reverse().map(p=>ref(p.evidence_key,formatJst(p.observed_at))),{unit:'count'});
    if(symbol==='ETH'){
      nodes['mercoin-history']=nodes['mercoin-history:ETH'];
      for(const p of series.points)nodes['mercoin-quote:'+p.stamp]=nodes[p.evidence_key];
    }
  }
  for(const observation of v.observations){
    for(const b of observation.balances){const point='investment-point:'+observation.observation_id+':'+b.id,fxkey=b.fx?'investment-fx:'+b.fx.snapshot_id+':'+b.fx.date:null;
      if(fxkey&&!nodes[fxkey])node(fxkey,'USDの円換算レート｜'+b.fx.date,b.fx.jpy_per_usd,'ECBが同じ公表日に示したEUR基準のJPYとUSDから計算した参照レートです。両替時の約定レートではありません。',[
        {label:'1 EURあたりのJPY',value:b.fx.jpy_per_eur,unit:'decimal'},
        {label:'1 EURあたりのUSD',value:b.fx.usd_per_eur,unit:'decimal'}
      ],{unit:'rate:USDJPY',formula:b.fx.jpy_per_eur+' ÷ '+b.fx.usd_per_eur+' = '+b.fx.jpy_per_usd+' 円/USD',metadata:'為替の公表日 '+b.fx.date+' ／ 保存原本 #'+b.fx.snapshot_id,original:{snapshot_id:b.fx.snapshot_id,source_url:ECB_URL,date:b.fx.date,usd_per_eur:b.fx.usd_per_eur,jpy_per_eur:b.fx.jpy_per_eur},references:[{label:'ECBの公表レートと説明',url:ECB_REFERENCE},{label:'ECB公表原本（直近90日）',url:ECB_URL}]});
      node(point,b.label+'｜取得時点の円換算残高',b.yen,b.currency==='JPY'?'原通貨が日本円の口座残高です。':b.fx?'同じ取得日以前の公表レートで換算し、口座ごとに円未満を四捨五入しています。':'この時点に使える換算レートがありません。円換算の合計も保留します。',[
        {label:'取得時点の原通貨残高',value:b.amount,unit:b.currency==='JPY'?'yen':'currency:'+b.currency},...(fxkey?[ref(fxkey,'採用した公表レート')]:[])
      ],{metadata:'残高の取得（日本時間） '+formatJst(observation.observed_at)+' ／ 保存原本 #'+b.snapshot_id,formula:b.currency==='JPY'?'原通貨残高 = 円残高':b.fx?b.amount+' '+b.currency+' × '+b.fx.jpy_per_usd+' 円/'+b.currency+' → '+b.yen+'円（四捨五入）':null,notice:'入出金・為替を含む口座残高です。金融機関側の更新日は未取得。取得価額・運用損益ではありません。',original:{snapshot_id:b.snapshot_id,observation_id:observation.observation_id,observed_at:observation.observed_at,account:b.original}});
    }
    node('investment-observation:'+observation.observation_id,'投資口座の円換算残高合計',observation.yen,'この取得時点に含まれる全投資口座の円換算残高を合計しています。換算できない口座があれば合計を保留します。',observation.balances.map(b=>ref('investment-point:'+observation.observation_id+':'+b.id,b.label)),{metadata:'残高の取得（日本時間） '+formatJst(observation.observed_at),formula:'各口座の円換算残高の合計',notice:'入出金・為替を含みます。運用損益ではありません。'});
  }
  const latest=v.observations.at(-1);
  node('investment-converted-total','投資口座残高（'+(v.retirement_excluded?'年金を除く':'年金を含む')+'・円換算）',v.total_yen,'帳簿に保存した集計範囲で、円口座と公表レートで換算した外貨口座を合わせた取得時点の参考残高です。',latest?latest.balances.map(b=>ref('investment-point:'+latest.observation_id+':'+b.id,b.label)):[],{links:[{key:'investment-history',label:'残高の取得履歴を確認'}]});
  for(const series of v.series){const trend=series.trend,key='investment-change:'+series.key;
    node(key,series.label+'の前回比',trend.delta_yen,trend.reason,series.points.slice(-2).reverse().map((p,i)=>{const label=i?'前回取得の残高':'今回取得の残高',target=series.key==='all'?'investment-observation:'+p.observation_id:'investment-point:'+p.observation_id+':'+series.key;return nodes[target]?ref(target,label,{coefficient:i?-1:1}):{label,value:null,note:'この時点に対象口座がありません'};}),{formula:trend.delta_yen==null?null:'今回の円換算残高 − 前回の円換算残高',notice:'増加＝運用益、減少＝運用損とは限りません。'});
    if(series.key!=='all'&&latest){const b=latest.balances.find(b=>String(b.id)===series.key);if(b)node('investment-yen:'+b.id,b.label+'の円換算残高',b.yen,'取得残高と、取得日以前の参照レートを使用しています。',[ref('investment-point:'+latest.observation_id+':'+b.id,'取得時点の原本と換算式')],{links:[{key,label:'前回との増減を確認'}]});}
  }
  node('investment-history','投資残高の取得履歴',v.observation_count,'実際に取得した時点だけを表示します。取得していない日や過去残高を補ってはいません。同じ原本の再取得も取得時刻を追記して保持します。',v.observations.slice().reverse().map(o=>ref('investment-observation:'+o.observation_id,'取得（日本時間） '+formatJst(o.observed_at))),{unit:'count',rows_unit:'yen'});
  addInvestmentCapitalEvidence(nodes,v);
}
