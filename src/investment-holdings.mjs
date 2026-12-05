import {fetchClaudeHoldings} from './claude-holdings.mjs';
import {applicationSettings} from './application-settings.mjs';
import {investmentSeries,retirementAccount} from './investment-series.mjs';
import {jstDay} from './investment-fx.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const joinKey = a => JSON.stringify([a.institution_entity_key, a.account_nickname]);
export const matchesHoldingAccount = (account, balance) => account.institution_entity_key === balance.institution_key &&
  [balance.original?.nickname, balance.original?.institution_account_name].some(name => name &&
    (name === account.account_nickname || name === account.institution_account_name)) &&
  (account.account_currency === 'unknown' || account.account_currency === balance.currency);
const schemaError = () => Error('Moneytreeの口座と銘柄の対応を確認できないため、前回の明細を保持しました。');

const pension = a => retirementAccount({institutionName:a.institution_name},{...a,nickname:a.account_nickname});
export function groupHoldings(raw, balances, excludeRetirement=false) {
  if (!Array.isArray(raw?.investment_accounts) || !Array.isArray(raw.positions) || raw.transactions !== null) throw schemaError();
  const accounts = new Map(), covered = new Set();
  for (const a of raw.investment_accounts) {
    if (!a || !Number.isFinite(a.account_balance) || typeof a.account_currency!=='string' || !a.account_nickname || !a.institution_entity_key || !['positions','transactions'].includes(a.account_detail_type)) throw schemaError();
    const key = joinKey(a), matched = balances.filter(b => matchesHoldingAccount(a, b));
    if (accounts.has(key) || matched.length > 1) throw schemaError();
    const balance = matched[0];
    if (balance && covered.has(balance.id)) throw schemaError();
    if (balance) covered.add(balance.id);
    accounts.set(key, {included: !(excludeRetirement && pension(a)), account:a, positions:[]});
  }
  for (const p of raw.positions) {
    const group = p && accounts.get(joinKey(p));
    if (!group || group.account.account_detail_type !== 'positions' || typeof p.position_date !== 'string' ||
        typeof p.position_currency !== 'string' || !['position_name','position_ticker'].every(k => p[k] === null || typeof p[k] === 'string') ||
        !['position_quantity','position_market_value','position_acquisition_value','position_profit'].every(k => p[k] === null || Number.isFinite(p[k]))) throw schemaError();
    group.positions.push(p);
  }
  if (covered.size !== balances.length) throw schemaError();
  return [...accounts.values()].filter(g => g.included).map(({account,positions}) => ({account,positions}));
}

export function holdingsView(db, asOf, excludeRetirement=false) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='investment_holdings_observations'").get()) return null;
  const row = db.prepare('SELECT fetched_at,groups_json FROM investment_holdings_observations WHERE observed_day<=? ORDER BY observed_day DESC,id DESC LIMIT 1').get(asOf);
  if (!row) return null;
  const groups = JSON.parse(row.groups_json).filter(g => !(excludeRetirement && pension(g.account)));
  return {fetched_at:row.fetched_at, groups};
}

export function holdingsController(db, {authorized, fetchHoldings=fetchClaudeHoldings, getBalances=()=>investmentSeries(db).balances, retryDelay=()=>delay(3000)} = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS investment_holdings_settings(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,last_error TEXT);
    INSERT OR IGNORE INTO investment_holdings_settings(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS investment_holdings_observations(id INTEGER PRIMARY KEY,observed_day TEXT NOT NULL,fetched_at TEXT NOT NULL,groups_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS holdings_by_day ON investment_holdings_observations(observed_day,id);`);
  if(!db.prepare('PRAGMA table_info(investment_holdings_settings)').all().some(c=>c.name==='last_attempt_at'))
    db.exec('ALTER TABLE investment_holdings_settings ADD COLUMN last_attempt_at TEXT');
  let active,progress;
  const settings = () => db.prepare('SELECT enabled,last_error,last_attempt_at FROM investment_holdings_settings WHERE id=1').get();
  const lastSuccess=db.prepare(`SELECT fetched_at,json_array_length(groups_json) AS accounts,
    (SELECT COALESCE(SUM(json_array_length(value,'$.positions')),0) FROM json_each(groups_json)) AS positions
    FROM investment_holdings_observations ORDER BY id DESC LIMIT 1`);
  const state = () => {
    const s=settings(),latest=lastSuccess.get();
    return {...s,enabled:!!s.enabled,running:!!active,progress:progress?{...progress}:null,
      fetched_at:latest?.fetched_at??null,accounts:latest?.accounts??null,positions:latest?.positions??null};
  };
  async function collect(discover) {
    try {
      const balances = discover ? [] : getBalances();
      if (balances.some(b => !b.institution_key)) throw Error('先にMoneytreeの投資口座残高を取り込んでください。');
      const institutions=[...new Set(balances.map(b => b.institution_key))].sort();
      const updateStage=stage=>{progress.stage=stage;};
      let raw;
      try{raw=await fetchHoldings(institutions,updateStage);}
      catch(error){
        if(error.code!=='transient')throw error;
        progress.attempt=2;updateStage('一時的に応答がなく、自動再試行を準備中');
        await retryDelay();
        try{raw=await fetchHoldings(institutions,updateStage);}
        catch(second){if(second.code==='transient')throw Error(second.message+' 自動再試行も終了しました。次の「日々の取り込み」で再度確認します。');throw second;}
      }
      const groups = groupHoldings(raw, balances,applicationSettings(db).investment_scope.exclude_retirement), time = new Date();
      db.prepare('INSERT INTO investment_holdings_observations(observed_day,fetched_at,groups_json) VALUES(?,?,?)').run(jstDay(time),time.toISOString(),JSON.stringify(groups));
      db.prepare('UPDATE investment_holdings_settings SET last_error=NULL,last_attempt_at=? WHERE id=1').run(time.toISOString());
      return {status:'complete', accounts:groups.length, received:groups.reduce((n,g)=>n+g.positions.length,0)};
    } catch (error) {
      db.prepare('UPDATE investment_holdings_settings SET last_error=?,last_attempt_at=? WHERE id=1').run(error.message,new Date().toISOString());
      if(error.code==='needs_setup')return {status:'needs_setup',message:error.message};
      throw error;
    }
  }
  return {
    state,
    enabled:() => authorized() && !!settings().enabled,
    setEnabled(value) {
      if (!authorized() || typeof value !== 'boolean') throw Error('初期設定と銘柄取得の設定を確認してください。');
      if (active) throw Error('銘柄を取得中です。完了後に変更してください。');
      db.prepare('UPDATE investment_holdings_settings SET enabled=?,last_error=NULL WHERE id=1').run(Number(value));
      return state();
    },
    run({discover=false}={}) {
      if (!authorized() || !settings().enabled) throw Error('詳細取り込みでClaudeによる保有銘柄の取得を有効にしてください。');
      if (!active){
        progress={started_at:new Date().toISOString(),attempt:1,stage:'保有銘柄の取得を開始中'};
        active=collect(discover).finally(()=>{active=null;progress=null;});
      }
      return active;
    },
    isRunning:() => !!active
  };
}
