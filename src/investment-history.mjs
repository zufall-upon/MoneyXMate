// Acquisition times are distinct from payload versions: A -> B -> A and a
// fresh observation of unchanged balances must both preserve chronology.
import {createHash} from 'node:crypto';
export const investmentSourceHash=r=>createHash('sha256').update(JSON.stringify([r.id,r.source,r.source_account,r.external_id,r.occurred_on,r.amount_yen,r.description,r.payload_json])).digest('hex');
export function ensureInvestmentHistory(db){
  db.exec(`CREATE TABLE IF NOT EXISTS investment_account_observations(
    id INTEGER PRIMARY KEY,snapshot_id INTEGER NOT NULL REFERENCES mcp_snapshots(id),
    observed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TRIGGER IF NOT EXISTS investment_observations_no_update BEFORE UPDATE ON investment_account_observations BEGIN SELECT RAISE(ABORT,'投資残高の取得履歴は変更できません'); END;
  CREATE TRIGGER IF NOT EXISTS investment_observations_no_delete BEFORE DELETE ON investment_account_observations BEGIN SELECT RAISE(ABORT,'投資残高の取得履歴は削除できません'); END;
  INSERT INTO investment_account_observations(snapshot_id,observed_at)
    SELECT s.id,s.retrieved_at FROM mcp_snapshots s WHERE s.provider='moneytree' AND s.scope='accounts' AND s.method='show_accounts'
      AND NOT EXISTS(SELECT 1 FROM investment_account_observations o WHERE o.snapshot_id=s.id);`);
}
export function validInvestmentAccounts(payload){
  const groups=payload?.accountGroups;if(!Array.isArray(groups?.investments))return false;
  const all=[...(groups.banks||[]),...groups.investments].flatMap(g=>Array.isArray(g.accounts)?g.accounts:[]);
  if(payload.accountCount!=null&&payload.accountCount!==all.length)return false;
  const seen=new Set();
  for(const g of groups.investments){if(!Array.isArray(g.accounts))return false;for(const a of g.accounts){if((typeof a.id!=='number'&&typeof a.id!=='string')||!String(a.id)||seen.has(String(a.id))||!/^[A-Z]{3}$/.test(a.currency)||!Number.isFinite(a.current_balance)||Math.abs(a.current_balance)>1e14)return false;seen.add(String(a.id));}}
  return true;
}
export function recordInvestmentObservation(db,snapshotId,payload){
  if(!validInvestmentAccounts(payload))return 0;
  return Number(db.prepare('INSERT INTO investment_account_observations(snapshot_id) VALUES(?)').run(snapshotId).changes);
}
