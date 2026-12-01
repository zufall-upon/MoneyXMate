export const IMPORT_CHECK_VERSION='2026-12-01.5-explicit-scopes-and-dates';
export function ensureImportChecks(db){db.exec(`CREATE TABLE IF NOT EXISTS import_check_runs(
  id INTEGER PRIMARY KEY,provider TEXT NOT NULL,rule_version TEXT NOT NULL,source_revision TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('passed','attention','failed')),report_json TEXT NOT NULL,
  checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TRIGGER IF NOT EXISTS import_check_no_update BEFORE UPDATE ON import_check_runs BEGIN SELECT RAISE(ABORT,'取込検算の履歴は変更できません'); END;
  CREATE TRIGGER IF NOT EXISTS import_check_no_delete BEFORE DELETE ON import_check_runs BEGIN SELECT RAISE(ABORT,'取込検算の履歴は削除できません'); END;`);}
export function latestImportCheck(db,id){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='import_check_runs'").get())return null;
  const row=id?db.prepare('SELECT * FROM import_check_runs WHERE id=?').get(Number(id)):db.prepare('SELECT * FROM import_check_runs ORDER BY id DESC LIMIT 1').get();
  return row?{...JSON.parse(row.report_json),id:row.id,checked_at:row.checked_at}:null;
}
