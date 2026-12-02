import {fetchClaudeAccounts, fetchClaudeTransactions} from './claude-holdings.mjs';
import {jstDay} from './investment-fx.mjs';

const referenceDays = 30;
const types = ['accounts','transactions'];
export function bankReferenceController(db,{
  accounts=fetchClaudeAccounts,transactions=fetchClaudeTransactions,today=jstDay
}={}) {
  db.exec(`CREATE TABLE IF NOT EXISTS claude_moneytree_reference(id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,from_day TEXT,to_day TEXT NOT NULL,fetched_at TEXT NOT NULL,payload_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS claude_reference_kind ON claude_moneytree_reference(kind,id);`);
  function latest(kind) {
    const row=db.prepare('SELECT * FROM claude_moneytree_reference WHERE kind=? ORDER BY id DESC LIMIT 1').get(kind);
    if (!row) return null;
    const {payload_json,...meta}=row;
    return {...meta,rows:JSON.parse(payload_json)[kind]};
  }
  async function run(kind) {
    if (!types.includes(kind)) throw Error('未対応の読み取りです。');
    const to=today(), from=new Date(Date.parse(to+'T00:00:00Z')-(referenceDays-1)*86400000).toISOString().slice(0,10);
    try {
      const data=kind==='accounts'?await accounts():await transactions(from,to);
      const rows=data?.[kind];
      if (!Array.isArray(rows)) throw Error('Moneytreeの取得結果を確認できません。前回の原本を保持しました。');
      if (kind==='transactions') {
        if (rows.length!==data.transaction_total_count || !rows.every(r=>typeof r.transaction_date==='string'&&
          r.transaction_date.slice(0,10)>=from&&r.transaction_date.slice(0,10)<=to&&Number.isFinite(r.transaction_amount)&&typeof r.account_currency==='string')) {
          throw Error('Moneytreeの明細件数・対象期間・金額を確認できません。前回の原本を保持しました。');
        }
      } else if (!rows.every(r=>typeof r.account_nickname==='string' && typeof r.account_currency==='string' && Number.isFinite(r.account_balance_original_currency))) {
        throw Error('Moneytreeの口座と残高を確認できません。前回の原本を保持しました。');
      }
      db.prepare('INSERT INTO claude_moneytree_reference(kind,from_day,to_day,fetched_at,payload_json) VALUES(?,?,?,?,?)')
        .run(kind,kind==='accounts'?null:from,to,new Date().toISOString(),JSON.stringify(data));
      return {status:'complete',received:rows.length};
    } catch (error) {
      if (error.code==='needs_setup') return {status:'needs_setup',message:error.message};
      throw error;
    }
  }
  return {run,latest:()=>Object.fromEntries(types.map(k=>[k,latest(k)]))};
}
