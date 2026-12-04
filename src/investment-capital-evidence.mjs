import {formatJst} from '../public/history-format.js';
export function addInvestmentCapitalEvidence(nodes,v){
  const c=v.capital;if(!c)return;
  const node=(key,title,value,description,rows=[],extra={})=>nodes[key]={key,title,value,description,rows,unit:'yen',...extra},ref=(key,label,extra={})=>({ref:key,label:label||nodes[key].title,value:nodes[key].value,unit:nodes[key].unit,...extra});
  for(const o of c.observations){const balance=v.observations.find(s=>s.observation_id===o.observation_id);
    for(const p of o.portfolios){
      const suffix=o.observation_id+':'+p.key,balanceKey='investment-capital-balance:'+suffix,inputKey='investment-capital-deposits:'+suffix,outputKey='investment-capital-withdrawals:'+suffix,key='investment-capital-point:'+suffix;
      node(balanceKey,p.label+'の円換算残高',p.balance_yen,'帳簿で指定した範囲に含まれる口座グループの残高です。証券会社の預り金も含みます。',balance.balances.filter(b=>p.account_ids.includes(String(b.id))).map(b=>ref('investment-point:'+o.observation_id+':'+b.id,b.label)));
      const activity=e=>({source_id:e.source_id,label:e.label,date:e.date,value:e.amount_yen,account:e.account,note:e.basis+(e.confirmation_snapshot_id?' ／ 本人確認 #'+e.confirmation_snapshot_id:'')});
      node(inputKey,p.label+'への入金累計',p.deposits_yen,'銀行側の実際の出金を、同じ取引の別コピーや購入明細と重ねず数えています。',p.deposits.map(activity),{formula:'比較の起点より後の投資入金の合計'});
      node(outputKey,p.label+'から受け取った額',p.withdrawals_yen,'比較の起点より後に銀行で受け取った投資口座からの出金・受取金です。別の金融機関の投信解約は含めません。',p.withdrawals.map(activity));
      const links=[];
      if(p.reset){const resetKey='investment-capital-reset:'+p.key,excludedKey='investment-capital-excluded:'+p.key;if(!nodes[resetKey]){
        node(excludedKey,'起点以前の入出金（今回の比較から除外）',p.excluded_before_reset.length,'原本を残したまま、全額出金後の比較へ加算しない入出金です。',p.excluded_before_reset.map(activity),{unit:'count',rows_unit:'yen'});
        node(resetKey,p.label+'の比較の起点',p.reset.opening_balance_yen,p.reset.confirmation+'。基準日 '+p.reset.after_date+' の開始残高 '+p.reset.opening_balance_yen+'円から比較します。',[],{metadata:'本人指定の比較条件 ／ 確認記録 #'+p.mapping_snapshot_id,links:[{key:excludedKey,label:'起点以前の入出金を確認'}],original:{confirmation_snapshot_id:p.mapping_snapshot_id,reset:p.reset}});
      }links.push({key:resetKey,label:'開始残高と比較の起点を確認'});}
      node(key,p.label+'｜入出金との差額（参考）',p.difference_yen,p.explanation,[ref(balanceKey,'取得時点の残高'),ref(outputKey,'銀行で受け取った額'),ref(inputKey,'銀行から入れた額',{coefficient:-1}),...(p.reset?[ref('investment-capital-reset:'+p.key,'開始残高',{coefficient:-1})]:[])],{formula:'残高 ＋ 受取・出金 − 入金 − 開始残高 ＝ 参考差額',metadata:'残高取得（日本時間） '+formatJst(o.observed_at)+(p.period_from?' ／ 起点 '+p.period_from:''),notice:c.scope,links});
    }
    node('investment-capital-point:'+o.observation_id+':all','入出金との差額・全体（参考）',o.difference_yen,'帳簿に保存した集計範囲でグループの差額を合計しています。比較期間・開始残高はグループごとの本人確認に従います。',o.portfolios.map(p=>ref('investment-capital-point:'+o.observation_id+':'+p.key,p.label)),{notice:c.scope,metadata:'残高取得（日本時間） '+formatJst(o.observed_at)});
  }
  const latest=c.observations.at(-1);if(!latest)return;
  const grouped=(prefix,title,value,description)=>node(prefix,title,value,description,latest.portfolios.map(p=>ref('investment-capital-'+(prefix==='investment-capital-inputs'?'deposits':'withdrawals')+':'+latest.observation_id+':'+p.key,p.label)));
  node('investment-capital-all','入出金との差額（参考）',c.difference_yen,c.awaiting_balance?'銀行の入出金を取得しました。対応する投資口座の残高更新を待っています。':'残高と、投資口座へ入れた額・銀行へ戻した額を比較した値です。売買単位の確定損益ではありません。',[ref('investment-capital-point:'+latest.observation_id+':all','グループ別の計算式・元明細')],{formula:'残高 ＋ 受取・出金 − 入金 − 開始残高',notice:c.scope});
  grouped('investment-capital-inputs','比較期間内の入金累計',c.deposits_yen,'対応を確認できた各投資口座の入金を、それぞれの比較起点から合計しています。');
  grouped('investment-capital-outputs','比較期間内の受取・出金',c.withdrawals_yen,'各口座グループの比較期間内に銀行へ戻った額です。');
  for(const p of c.portfolios)node('investment-capital:'+p.key,p.label+'の差額（参考）',p.difference_yen,p.explanation,[ref('investment-capital-point:'+latest.observation_id+':'+p.key,'残高・受取・入金の内訳を確認')],{notice:c.scope});
}
