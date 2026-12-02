import {CALCULATION_POLICY_VERSION} from './calculation-policy.mjs';
import {createHash} from 'node:crypto';
import {hasRemoteProjection} from './remote-projection.mjs';
export function dataRevision(db){
  const parts=[CALCULATION_POLICY_VERSION,db.prepare('SELECT COUNT(*) n,MAX(id) id,MAX(imported_at) imported_at FROM source_transactions').get(),
    db.prepare('SELECT COUNT(*) n,MAX(id) id,MAX(updated_at) updated_at FROM journal_entries').get(),
    db.prepare('SELECT MAX(id) id FROM audit_log').get(),
    db.prepare('SELECT MAX(id) id FROM mcp_snapshots').get()];
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='moneytree_fetch_history'").get())parts.push(db.prepare('SELECT MAX(id) id FROM moneytree_fetch_history').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='investment_account_observations'").get())parts.push(db.prepare('SELECT MAX(id) id FROM investment_account_observations').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dashboard_budget_amendments'").get())parts.push(db.prepare('SELECT MAX(id) id FROM dashboard_budget_amendments').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='investment_holdings_observations'").get())parts.push(db.prepare('SELECT MAX(id) id FROM investment_holdings_observations').get());
  if(hasRemoteProjection(db))parts.push(db.prepare('SELECT MAX(id) id FROM remote_projection_history').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='mercoin_adjustments'").get())parts.push(db.prepare('SELECT (SELECT COUNT(*) FROM mercoin_reports) reports,(SELECT COUNT(*) FROM mercoin_quotes) quotes,(SELECT MAX(stamp) FROM mercoin_quotes) stamp,(SELECT COUNT(*) FROM mercoin_adjustments) adjustments,(SELECT COUNT(*) FROM mercoin_account_values) marks').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_review_history'").get())parts.push(db.prepare('SELECT MAX(id) id FROM source_review_history').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='planner_revisions'").get())parts.push(db.prepare('SELECT MAX(id) id FROM planner_revisions').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='application_settings'").get())parts.push(db.prepare('SELECT version,updated_at FROM application_settings WHERE id=1').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mf_journal_sync_runs'").get())parts.push(db.prepare('SELECT id,status,checked_at FROM mf_journal_sync_runs ORDER BY id DESC LIMIT 1').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='receivable_history'").get())parts.push(db.prepare('SELECT MAX(id) id FROM receivable_history').get());
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoice_archive_records'").get())parts.push(db.prepare('SELECT MAX(id) id FROM invoice_archive_records').get());
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
