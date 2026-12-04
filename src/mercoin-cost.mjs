// Quantities in the CSV are decimal strings. Reconcile them exactly before
// accepting any reconstruction of the cost of the remaining position.
const amount = /^\d+(?:\.\d+)?$/;
const required = ['取引日時','取引種別','通貨ペア','増加通貨名','増加数量','減少通貨名','減少数量','手数料通貨','手数料数量'];

export function costRecords(rows) {
  const fields = required.map(name => rows[0].indexOf(name));
  if (fields.includes(-1)) return null;
  const end = rows.findIndex(row => row.includes('月末残高'));
  if (end < 1) return null;
  return rows.slice(1, end).map(row => fields.map(i => row[i] ?? ''));
}

export function closingCost(records, symbol, day, closing, previous) {
  if (Number(closing) === 0) return 0;
  if (!records) return null;
  const trades = [];
  for (const [date, kind, pair, incoming, received, outgoing, paid, feeCurrency, fee] of records) {
    if (![incoming,outgoing,feeCurrency,...pair.split('/')].includes(symbol)) continue;
    const month = /^(\d{4})\/(\d{1,2})\//.exec(date);
    if (!month || month[1]+'-'+month[2].padStart(2,'0') !== day.slice(0,7) ||
        (fee !== '' && (!amount.test(fee) || Number(fee) !== 0))) return null;
    const buy = kind === '購入' && incoming === symbol && outgoing === 'JPY';
    const sell = kind === '売却' && outgoing === symbol && incoming === 'JPY';
    if ((!buy && !sell) || !amount.test(received) || !amount.test(paid)) return null;
    const quantity = buy ? received : paid;
    const yen = Number(buy ? paid : received);
    if (!(Number(quantity) > 0) || !Number.isSafeInteger(yen) || yen < 0) return null;
    const parts = /^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})$/.exec(date);
    if (!parts) return null;
    trades.push({buy,quantity,yen,time:parts.slice(1).map(s=>s.padStart(2,'0')).join('')});
  }
  trades.sort((a,b)=>a.time.localeCompare(b.time));
  const scale = Math.max(...[closing, previous?.quantity ?? '0'].map(s=>s.split('.')[1]?.length ?? 0),
    trades.reduce((n,t)=>Math.max(n,t.quantity.split('.')[1]?.length ?? 0),0));
  const units = s => {const [whole, fraction=''] = s.split('.'); return BigInt(whole+fraction.padEnd(scale,'0'));};
  const net = trades.reduce((sum,t)=>sum+(t.buy ? 1n : -1n)*units(t.quantity),0n);
  let balance = units(closing)-net;
  if (balance < 0n || (previous && balance !== units(previous.quantity))) return null;
  let cost = balance === 0n ? 0 : previous?.cost ?? null;
  for (const t of trades) {
    const n = units(t.quantity);
    if (t.buy) {
      if (cost !== null) cost += t.yen;
      balance += n;
    } else {
      if (n > balance) return null;
      if (cost !== null) cost *= Number(balance-n)/Number(balance);
      balance -= n;
      if (balance === 0n) cost = 0;
    }
  }
  return cost;
}
