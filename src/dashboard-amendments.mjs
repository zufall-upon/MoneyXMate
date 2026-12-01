import {createHash} from 'node:crypto';
export function ensureDashboardAmendments(db){db.exec(`CREATE TABLE IF NOT EXISTS dashboard_budget_amendments(
  id INTEGER PRIMARY KEY,scenario_id INTEGER NOT NULL REFERENCES planner_scenarios(id),month TEXT NOT NULL,
  values_json TEXT NOT NULL,request_key TEXT NOT NULL UNIQUE,payload_sha256 TEXT NOT NULL,reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);CREATE INDEX IF NOT EXISTS dashboard_budget_amendments_latest ON dashboard_budget_amendments(scenario_id,month,id);
CREATE TRIGGER IF NOT EXISTS dashboard_amendments_no_update BEFORE UPDATE ON dashboard_budget_amendments BEGIN SELECT RAISE(ABORT,'追加予算の履歴は変更できません'); END;
CREATE TRIGGER IF NOT EXISTS dashboard_amendments_no_delete BEFORE DELETE ON dashboard_budget_amendments BEGIN SELECT RAISE(ABORT,'追加予算の履歴は削除できません'); END;`);}
export function dashboardAmendments(db,scenarioId,month,income){
  const latest=scenarioId?db.prepare('SELECT * FROM dashboard_budget_amendments WHERE scenario_id=? AND month=? ORDER BY id DESC LIMIT 1').get(scenarioId,month):null;let records=[];try{records=JSON.parse(latest?.values_json||'[]');}catch{}
  const bySource=new Map(income.rows.map(r=>[r.source_id,r])),allocations=[],invalid=[];
  const resolved=records.map(r=>({record:r,source:bySource.get(r.source_id)||income.rows.find(s=>s.alias_hashes?.[r.source_id]===r.source_sha256)}));
  for(const {record,source} of resolved){if(record.amount_yen===0)continue;const unique=source&&resolved.filter(r=>r.source?.source_id===source.source_id&&r.record.amount_yen>0).length===1,valid=unique&&source.eligible_extra&&source.alias_hashes?.[record.source_id]===record.source_sha256&&source.kind===record.income_kind&&record.amount_yen<=source.amount_yen;
    if(valid)allocations.push({...record,stored_source_id:record.source_id,source_id:source.source_id,income:source});else invalid.push({...record,reason:'元の入金の対象・金額・分類が変わったか、同じ入金の充当が重複したため保留'});
  }
  return {id:latest?.id||0,created_at:latest?.created_at||null,amount_yen:allocations.reduce((n,r)=>n+r.amount_yen,0),allocations,invalid,history:scenarioId?db.prepare('SELECT id,created_at,reason,values_json FROM dashboard_budget_amendments WHERE scenario_id=? AND month=? ORDER BY id DESC').all(scenarioId,month):[]};
}
export function saveDashboardAmendments(db,input,state){
  if(!state.scenario||Number(input.scenario_id)!==state.scenario.id||input.month!==state.month)throw Error('追加予算の年度・予算案を選び直してください');
  if(!Number.isSafeInteger(input.expected_id)||input.expected_id<0||!Number.isSafeInteger(input.expected_plan_version)||typeof input.request_key!=='string'||!input.request_key||input.request_key.length>100||!Array.isArray(input.allocations)||input.allocations.length>500)throw Error('追加予算の入力を確認してください');
  const rows=[],seen=new Set(),income=new Map(state.overview.income.rows.map(r=>[r.source_id,r]));
  for(const record of input.allocations){if(!Number.isSafeInteger(record.source_id)||seen.has(record.source_id)||!Number.isSafeInteger(record.amount_yen)||record.amount_yen<0||typeof record.source_sha256!=='string')throw Error('金額は0円以上の整数で、入金は1回だけ指定してください');seen.add(record.source_id);const source=income.get(record.source_id);
    if(record.amount_yen===0)continue;if(!source||!source.eligible_extra||source.source_sha256!==record.source_sha256||record.amount_yen>source.amount_yen)throw Error('入金額を超える追加予算や、対象外の入金は使えません');
    rows.push({source_id:record.source_id,amount_yen:record.amount_yen,source_sha256:source.source_sha256,income_kind:source.kind});}
  rows.sort((a,b)=>a.source_id-b.source_id);const digest=createHash('sha256').update(JSON.stringify([state.scenario.id,state.month,rows])).digest('hex'),prior=db.prepare('SELECT * FROM dashboard_budget_amendments WHERE request_key=?').get(input.request_key);
  if(prior){if(prior.payload_sha256!==digest)throw Error('同じ保存要求で別の金額は登録できません');return {id:prior.id,duplicate:true};}
  db.exec('SAVEPOINT dashboard_amendment');try{const latest=db.prepare('SELECT MAX(id) id FROM dashboard_budget_amendments WHERE scenario_id=? AND month=?').get(state.scenario.id,state.month).id||0,plan=db.prepare('SELECT version FROM planner_scenarios WHERE id=?').get(state.scenario.id);if(latest!==input.expected_id||plan.version!==input.expected_plan_version)throw Error('予算または追加枠が更新されています。読み直してから保存してください');
    const result=db.prepare('INSERT INTO dashboard_budget_amendments(scenario_id,month,values_json,request_key,payload_sha256,reason) VALUES(?,?,?,?,?,?)').run(state.scenario.id,state.month,JSON.stringify(rows),input.request_key,digest,typeof input.reason==='string'&&input.reason.length<=500?input.reason:'TOPで臨時収入の追加予算を設定');db.exec('RELEASE dashboard_amendment');return {id:Number(result.lastInsertRowid),duplicate:false};
  }catch(error){db.exec('ROLLBACK TO dashboard_amendment; RELEASE dashboard_amendment');throw error;}
}
