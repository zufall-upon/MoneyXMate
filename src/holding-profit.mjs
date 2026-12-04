import {matchesHoldingAccount} from './investment-holdings.mjs';

function positionProfit(p) {
  if (Number.isFinite(p.position_profit)) return p.position_profit;
  if (Number.isFinite(p.position_market_value) && Number.isFinite(p.position_acquisition_value))
    return p.position_market_value - p.position_acquisition_value;
  return null;
}

export function attachHoldingProfits(holdings, balances) {
  if (!holdings) return;
  for (const group of holdings.groups) {
    const {account,positions} = group;
    for (const p of positions) p.unrealized_profit = positionProfit(p);
    const matches = balances.filter(b => matchesHoldingAccount(account, b));
    if (matches.length !== 1) continue;
    const [balance] = matches;
    if (holdings.groups.filter(g => matchesHoldingAccount(g.account, balance)).length !== 1) continue;
    if (account.account_detail_type === 'transactions') {
      balance.holding_profit = {applicable:false};
      continue;
    }
    const currency = positions[0]?.position_currency;
    const complete = /^[A-Z]{3}$/.test(currency ?? '') &&
      positions.every(p => p.position_currency === currency && p.unrealized_profit !== null);
    group.balance_id = balance.id;
    balance.holding_profit = {
      value:complete ? positions.reduce((sum,p) => sum + p.unrealized_profit, 0) : null,
      currency:complete ? currency : null,
      evidence_key:'investment-holding-profit:' + balance.id
    };
  }
}
