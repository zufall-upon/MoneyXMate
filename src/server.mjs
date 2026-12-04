import {appEnv,defaultCredentialDirectory} from './app-identity.mjs';
import {prepareFirstRun} from './first-run.mjs';
import {applicationSettings,saveApplicationSettings} from './application-settings.mjs';
import {mfCredentialStore} from './mf-credential-store.mjs';
import {cloudImportController,cloudSources} from './cloud-import.mjs';
import {moneytreeSyncController} from './moneytree-sync.mjs';
import {runImportChecks} from './import-checks.mjs';
import {calendarTransactions} from './calendar-state.mjs';
import {latestImportCheck,IMPORT_CHECK_VERSION} from './import-check-state.mjs';
import {dashboardState} from './dashboard.mjs';
import {householdAnalysis,householdSummary} from './household-analysis.mjs';
import {latestPlanner} from './planner-live.mjs';
import {dataFreshness} from './data-freshness.mjs';
import {utilityJournalOriginal} from './household-utility-audit.mjs';
import {fxController} from './investment-fx.mjs';
import {mercoinRoutes} from './mercoin.mjs';
import {saveDashboardAmendments} from './dashboard-amendments.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {openRuntime} from './runtime-state.mjs';
import {readDataContext,dataManager} from './data-manager.mjs';
import { openLedger } from './db.mjs';
import {dailyImportState,importDailyFile} from './daily-import.mjs';
import { decideMeMatch, pendingMeMatches, visibleTransactions,planAutomaticPurchases,applyAutomaticPurchases } from './me-reconciliation.mjs';
import { closingState, saveClosingRecord, inspectClosingCsv, importClosingCsv, exportClosingCsv } from './closing.mjs';
import { booksState,booksCsv,backupLedger } from './books.mjs';
import { reconciliationState } from './corrections.mjs';
import {bookkeepingOptions,bookkeepingState,journalForEdit,sourceForEdit,saveLocalJournal,saveAccountBinding} from './bookkeeping.mjs';
import {ruleState,saveRule,importMfRules,previewRules,previewSource,applyRules,originalRule} from './journal-rules.mjs';
import {ensurePlanner,plannerState,plannerSheet,newPlanner,plannerScenario,previewPlanner,savePlanner,duplicatePlanner,importPlannerExcel,yearEndPlanner,plannerActuals} from './planner.mjs';
import {plannerTaxEvidence} from './planner-evidence.mjs';
import {spendingReview} from './planner-spending.mjs';
import {spendingSourceEvidence} from './planner-spending-evidence.mjs';
import {invoiceController} from './invoice-controller.mjs';
import {directImportController} from './direct-import-controller.mjs';
import {dataRevision} from './data-revision.mjs';
import {ensureSourceReviews,sourceReviewDetail,saveSourceReviews} from './source-review.mjs';
import {decorateSourceWorkflows,sourceWorkflow,bookkeepingWorkspace} from './source-workflow.mjs';
import {ensureReceivables} from './receivable-state.mjs';
import {receivableState,syncReceivables,saveReceivableDocument,matchReceivable,receivableReceiptOperation,realizeReceivable,saveReceivableAlias} from './receivables.mjs';

const appVersion=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const host = '127.0.0.1';
const port = Number(process.env.PORT || 4317);
const appDirectory = fileURLToPath(new URL('../',import.meta.url));
const publicDir = path.join(appDirectory,'public');
const baseDatabase=path.resolve(process.env.LEDGER_DB||'work/ledger.sqlite'),managementHome=path.resolve(appEnv('DATA_HOME')||path.join(path.dirname(baseDatabase),'data-management'));
const credentialDirectory=path.resolve(defaultCredentialDirectory());
prepareFirstRun(baseDatabase,managementHome);
let context=readDataContext(baseDatabase,managementHome),runtime,db,invoiceRoutes,directRoutes,moneytreeRoutes,cloudRoutes,refreshInvestmentFx,automaticStartup;

function json(res,status,data){ res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); res.end(JSON.stringify(data)); }
async function body(req,limit=10_000_000){
  const chunks=[];
  let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size>limit) throw new Error('ファイルが大きすぎます');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
let receivableRevision='';
function refreshReceivables(){const revision=dataRevision(db);if(revision===receivableRevision)return;syncReceivables(db);receivableRevision=dataRevision(db);}
function adopt(next){runtime=next;({db,invoiceRoutes,directRoutes,moneytreeRoutes,cloudRoutes,refreshInvestmentFx,automaticStartup}=next);receivableRevision='';}
const makeRuntime=file=>openRuntime({file,port,body,json,credentialDirectory});
adopt(makeRuntime(context.file));
let activeApi=0;
const management=dataManager({root:appDirectory,home:managementHome,baseFile:baseDatabase,credentialDirectory,json,body,getRuntime:()=>runtime,getContext:()=>context,
 drain:async()=>{const until=Date.now()+35000;while(activeApi){if(Date.now()>until)throw Error('処理中の操作があります。少し待ってから実行してください');await new Promise(resolve=>setTimeout(resolve,40));}},
 activate:async(next,{rollback}={})=>{const prior=context;await runtime.ready;if(runtime.busy())throw Error('取り込み・接続処理中です');await runtime.close();try{adopt(makeRuntime(next.file));management.persist(next);context=next;}catch(error){try{await runtime.close();}catch{}await rollback?.();adopt(makeRuntime(prior.file));management.persist(prior);context=prior;throw error;}}
});

let closing=false;
const server=http.createServer(async(req,res)=>{
  let counted=false;
  try{
    if(closing)return json(res,503,{error:'MoneyXMateを終了しています'});
    const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!allowedHosts.includes(req.headers.host) ||
        (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
      return json(res,403,{error:'ローカル画面から操作してください'});
    }
    const u=new URL(req.url,`http://${host}:${port}`);
    // Older open tabs may still use the previous context header.
    const currentContext=req.headers['x-moneyxmate-context'],oldContext=req.headers['x-moneyown-context'];
    if(currentContext&&oldContext&&currentContext!==oldContext)return json(res,409,{error:'使用するデータが変わりました。画面を再読み込みしてください'});
    if(oldContext&&!currentContext)req.headers['x-moneyxmate-context']=oldContext;
    if(await management.handle(req,res,u))return;
    if(req.method==='GET'&&u.pathname==='/api/health')return json(res,200,{app:'MoneyXMate',app_version:appVersion,workspace:path.resolve('.'),database:baseDatabase,active_database:context.file,data_mode:context.mode,pid:process.pid,automatic_purchases:automaticStartup.created,setup_required:!applicationSettings(db).setup_complete});
    if(u.pathname.startsWith('/api/')){
      if(management.busy())return json(res,503,{error:'バックアップ・復元の処理中です。完了までお待ちください',maintenance:true});
      if((req.headers['x-moneyxmate-context']&&req.headers['x-moneyxmate-context']!==context.id)||(req.headers.origin&&!['GET','HEAD','OPTIONS'].includes(req.method)&&req.headers['x-moneyxmate-context']!==context.id)){res.setHeader('x-moneyxmate-context-changed','1');res.setHeader('x-moneyown-context-changed','1');return json(res,409,{error:'使用するデータが変わりました。画面を再読み込みしてください'});}
      activeApi++;counted=true;
    }
    if(req.method==='GET'&&u.pathname==='/api/app-settings')return json(res,200,{...applicationSettings(db),context});
    if(req.method==='POST'&&u.pathname==='/api/app-settings'){
      if(!req.headers['content-type']?.startsWith('application/json')||req.headers['x-moneyxmate-context']!==context.id)throw Error('初期設定画面から実行してください');
      const input=JSON.parse((await body(req,10000)).toString('utf8'));return json(res,200,saveApplicationSettings(db,input));
    }
    if(applicationSettings(db).demo&&req.method==='POST'&&/^\/api\/(?:cloud-import|moneytree-sync|direct-import|invoice-archive|investments|investment-fx)/.test(u.pathname))return json(res,403,{error:'架空データのデモでは外部連携を実行しません。元の帳簿へ戻って接続してください'});
    if(await mercoinRoutes(db,req,res,u,{body,json,contextId:context.id}))return;
    if(req.method==='GET'&&u.pathname==='/api/investments/claude-reference')return json(res,200,runtime.bankReference.latest());
    if(u.pathname==='/api/investments/holdings'){
      const holdings=runtime.holdings;
      if(req.method==='GET')return json(res,200,holdings.state());
      if(req.method==='POST'){
        if(!req.headers['content-type']?.startsWith('application/json')||req.headers['x-moneyxmate-context']!==context.id)throw Error('詳細取り込みから実行してください');
        const input=JSON.parse((await body(req,1000)).toString('utf8'));
        if(input.action==='settings'){
          if(cloudRoutes.state().running)throw Error('日々の取り込みが完了してから設定を変更してください。');
          return json(res,200,holdings.setEnabled(input.enabled));
        }
        if(input.action==='refresh')return json(res,200,await holdings.run());
        throw Error('銘柄取得の操作を確認してください');
      }
    }
    if(await invoiceRoutes(req,res,u))return;
    if(await directRoutes(req,res,u))return;
    if(await moneytreeRoutes(req,res,u))return;
    if(await cloudRoutes(req,res,u))return;
    // Every import, ledger update and reconciliation changes dataRevision. The
    // next screen/poll refreshes the same projections; no per-import repair job.
    if(u.pathname.startsWith('/api/')&&req.method==='GET')refreshReceivables();
    if(req.method==='GET'&&['/api/receivables','/api/receivables/export'].includes(u.pathname)){
      const state=receivableState(db,Object.fromEntries(u.searchParams));
      if(u.pathname.endsWith('/export')){res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-disposition':'attachment; filename="receivables.json"'});return res.end(JSON.stringify({...state,time_zone:'Asia/Tokyo'},null,2));}
      return json(res,200,{...state,revision:dataRevision(db)});
    }
    if(req.method==='POST'&&u.pathname.startsWith('/api/receivables/')){
      if(!req.headers['content-type']?.startsWith('application/json'))throw Error('売掛金画面から操作してください');
      const input=JSON.parse((await body(req)).toString('utf8')),action=u.pathname.split('/').pop();
      const handler={document:saveReceivableDocument,match:matchReceivable,receipt:receivableReceiptOperation,realize:realizeReceivable,alias:saveReceivableAlias};
      if(action==='sync'){receivableRevision='';refreshReceivables();return json(res,200,receivableState(db));}
      if(!handler[action])return json(res,404,{error:'操作が見つかりません'});
      const result=handler[action](db,input);refreshReceivables();return json(res,200,result);
    }
    if(req.method==='GET'&&u.pathname==='/api/household-analysis')return json(res,200,householdAnalysis(db,Object.fromEntries(u.searchParams)));
    if(req.method==='GET'&&u.pathname==='/api/household-analysis-summary')return json(res,200,householdSummary(db,Object.fromEntries(u.searchParams)));
    if(req.method==='GET'&&u.pathname==='/api/household-analysis/utility-original')return json(res,200,utilityJournalOriginal(db,Number(u.searchParams.get('journal_id'))));
    if(req.method==='GET'&&u.pathname==='/api/dashboard')return json(res,200,dashboardState(db,Object.fromEntries(u.searchParams)));
    if(req.method==='POST'&&u.pathname==='/api/dashboard/income-allocation'){
      if(!req.headers['content-type']?.startsWith('application/json'))throw Error('ホームの追加予算設定から保存してください');
      const input=JSON.parse((await body(req,100000)).toString('utf8')),state=dashboardState(db,{month:input.month,scenario_id:input.scenario_id});return json(res,200,saveDashboardAmendments(db,input,state));
    }
    if(req.method==='POST'&&u.pathname==='/api/investments/refresh-fx'){
      if(!req.headers['content-type']?.startsWith('application/json'))throw Error('ホームの為替更新を使用してください');
      const input=JSON.parse((await body(req,1000)).toString('utf8'));return json(res,200,await refreshInvestmentFx({force:input.force===true}));
    }
    if(req.method==='GET'&&u.pathname==='/api/data-revision')return json(res,200,{revision:dataRevision(db)});
    if(req.method==='GET'&&u.pathname==='/api/data-status')return json(res,200,dataFreshness(db));
    const livePlannerMatch=u.pathname.match(/^\/api\/planner\/live\/(\d+)$/);
    if(req.method==='GET'&&livePlannerMatch)return json(res,200,latestPlanner(db,Number(livePlannerMatch[1])));
    if(req.method==='GET'&&u.pathname==='/api/import-checks')return json(res,200,latestImportCheck(db,u.searchParams.get('id')));
    if(req.method==='GET'&&u.pathname==='/api/daily-import')return json(res,200,dailyImportState(db));
    const sourceReview=u.pathname.match(/^\/api\/source-review\/(\d+)$/);
    if(req.method==='GET'&&sourceReview){const id=Number(sourceReview[1]),detail=sourceReviewDetail(db,id);return json(res,200,{...detail,workflow:sourceWorkflow(db,id,undefined,detail.purchase_projection)});}
    if(req.method==='POST'&&u.pathname==='/api/source-review'){
      if(!req.headers['content-type']?.startsWith('application/json'))throw Error('ローカル画面の確認ボタンを使用してください');
      return json(res,200,saveSourceReviews(db,JSON.parse((await body(req)).toString('utf8'))));
    }
    if(req.method==='GET'&&u.pathname==='/api/planner')return json(res,200,plannerState(db));
    const spendingMatch=u.pathname.match(/^\/api\/planner\/scenario\/(\d+)\/spending$/);
    if(req.method==='GET'&&spendingMatch){let plan=u.searchParams.get('view')==='live'?latestPlanner(db,spendingMatch[1]):plannerScenario(db,spendingMatch[1],u.searchParams.get('version'));if(u.searchParams.get('view')!=='live'&&u.searchParams.get('actuals')!=='saved')plan={...plan,actuals:plannerActuals(db,plan.input.year,plan.input.as_of),comparison_actuals_mode:'latest'};return json(res,200,spendingReview(plan,spendingSourceEvidence(db,plan)));}
    if(req.method==='POST'&&u.pathname==='/api/planner/spending'){const plan={...previewPlanner(db,{...JSON.parse((await body(req)).toString('utf8')),refresh_actuals:true}),comparison_actuals_mode:'latest'};return json(res,200,spendingReview(plan,spendingSourceEvidence(db,plan)));}
    const taxEvidenceMatch=u.pathname.match(/^\/api\/planner\/scenario\/(\d+)\/evidence$/);
    if(req.method==='GET'&&taxEvidenceMatch)return json(res,200,plannerTaxEvidence(db,plannerScenario(db,taxEvidenceMatch[1],u.searchParams.get('version'))));
    if(req.method==='POST'&&u.pathname==='/api/planner/evidence'){const request=JSON.parse((await body(req)).toString('utf8')),plan=previewPlanner(db,request);return json(res,200,plannerTaxEvidence(db,{...plan,id:request.id,version:request.base_version,view_mode:request.view_mode||'saved'}));}
    const plannerMatch=u.pathname.match(/^\/api\/planner\/(scenario|sheet)\/(\d+)$/);
    if(req.method==='GET'&&plannerMatch)return json(res,200,plannerMatch[1]==='sheet'?plannerSheet(db,plannerMatch[2]):plannerScenario(db,plannerMatch[2],u.searchParams.get('version')));
    if(req.method==='POST'&&u.pathname==='/api/planner/excel')return json(res,200,importPlannerExcel(db,await body(req),u.searchParams.get('name')||'生活費試算.xlsx'));
    if(req.method==='POST'&&u.pathname==='/api/planner/forecast')return json(res,200,yearEndPlanner(db,JSON.parse((await body(req)).toString('utf8'))));
    if(req.method==='POST'&&['/api/planner/new','/api/planner/preview','/api/planner/save','/api/planner/duplicate'].includes(u.pathname)){
      const input=JSON.parse((await body(req)).toString('utf8'));
      const action=u.pathname.split('/').pop();return json(res,200,({new:newPlanner,preview:previewPlanner,save:savePlanner,duplicate:duplicatePlanner})[action](db,input));
    }
    if(req.method==='GET'&&u.pathname==='/api/bookkeeping/options')return json(res,200,bookkeepingOptions(db));
    if(req.method==='GET'&&u.pathname==='/api/bookkeeping')return json(res,200,bookkeepingWorkspace(db,Object.fromEntries(u.searchParams)));
    const editingMatch=u.pathname.match(/^\/api\/bookkeeping\/(source|journal)\/(\d+)$/);
    if(req.method==='GET'&&editingMatch)return json(res,200,editingMatch[1]==='source'?sourceForEdit(db,Number(editingMatch[2])):journalForEdit(db,Number(editingMatch[2])));
    if(req.method==='POST'&&['/api/bookkeeping/save','/api/bookkeeping/binding'].includes(u.pathname)){
      const input=JSON.parse((await body(req)).toString('utf8'));
      return json(res,200,u.pathname.endsWith('/binding')?saveAccountBinding(db,input):saveLocalJournal(db,input));
    }
    if(req.method==='GET'&&u.pathname==='/api/rules')return json(res,200,ruleState(db));
    const originalRuleMatch=u.pathname.match(/^\/api\/rules\/(\d+)\/original$/);
    if(req.method==='GET'&&originalRuleMatch)return json(res,200,originalRule(db,Number(originalRuleMatch[1])));
    const ruleHistoryMatch=u.pathname.match(/^\/api\/rules\/(\d+)\/history$/);
    if(req.method==='GET'&&ruleHistoryMatch)return json(res,200,db.prepare('SELECT * FROM journal_rule_history WHERE rule_id=? ORDER BY version').all(Number(ruleHistoryMatch[1])));
    if(req.method==='GET'&&u.pathname==='/api/rules/source')return json(res,200,previewSource(db,Number(u.searchParams.get('id'))));
    if(req.method==='POST'&&u.pathname==='/api/rules/import-mf')return json(res,200,importMfRules(db));
    if(req.method==='POST'&&['/api/rules/save','/api/rules/preview','/api/rules/apply'].includes(u.pathname)){
      const input=JSON.parse((await body(req)).toString('utf8'));
      const action={'/api/rules/save':saveRule,'/api/rules/preview':previewRules,'/api/rules/apply':applyRules}[u.pathname];
      return json(res,200,action(db,input));
    }
    const evidenceMatch=u.pathname.match(/^\/api\/reconciliation\/evidence\/(\d+)$/);
    if(req.method==='GET'&&evidenceMatch) {
      const file=db.prepare('SELECT contents,sha256 FROM closing_import_files WHERE id=?').get(Number(evidenceMatch[1]));
      if(!file)return json(res,404,{error:'原本が見つかりません'});
      const bytes=Buffer.from(file.contents),mime=bytes[0]===255&&bytes[1]===216?'image/jpeg':bytes.subarray(0,4).equals(Buffer.from([137,80,78,71]))?'image/png':bytes.subarray(0,4).toString()==='%PDF'?'application/pdf':'application/octet-stream';
      res.writeHead(200,{'content-type':mime,'cache-control':'no-store','x-content-type-options':'nosniff','x-source-sha256':file.sha256});
      return res.end(bytes);
    }
    if(req.method==='GET'&&['/api/reconciliation','/api/reconciliation/export'].includes(u.pathname)) {
      const result=reconciliationState(db,u.searchParams.get('year'));
      if(u.pathname.endsWith('/export')) {
        res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-disposition':'attachment; filename="reconciliation.json"'});
        return res.end(JSON.stringify(result,null,2));
      }
      return json(res,200,result);
    }
    if(req.method==='GET'&&u.pathname==='/api/books')return json(res,200,booksState(db,Object.fromEntries(u.searchParams)));
    if(req.method==='GET'&&u.pathname==='/api/books/export') {
      const input=Object.fromEntries(u.searchParams);
      const asJson=input.format==='json';
      const data=asJson?JSON.stringify((()=>{const state=booksState(db,input);return input.kind==='history'?{year:state.filters.year,filters:state.history_filters,scope:state.history_scope,time_zone:'Asia/Tokyo',history:state.history}:state;})(),null,2):booksCsv(db,input,input.kind);
      res.writeHead(200,{'content-type':asJson?'application/json; charset=utf-8':'text/csv; charset=utf-8','cache-control':'no-store',
        'content-disposition':`attachment; filename="books.${asJson?'json':'csv'}"`});
      return res.end(data);
    }
    if(req.method==='POST'&&u.pathname==='/api/books/backup') {
      const backup=backupLedger(db,path.join(runtime.dataRoot,'backups'));
      res.writeHead(200,{'content-type':'application/vnd.sqlite3','cache-control':'no-store',
        'content-disposition':'attachment; filename="moneyxmate-backup.sqlite"','x-backup-sha256':backup.manifest.sha256});
      return fs.createReadStream(backup.file).pipe(res);
    }
    if(req.method==='GET'&&u.pathname==='/api/closing') {
      return json(res,200,closingState(db,u.searchParams.get('year')));
    }
    if(req.method==='POST'&&u.pathname==='/api/closing/save') {
      const input=JSON.parse((await body(req)).toString('utf8'));
      return json(res,200,saveClosingRecord(db,input.kind,input.record));
    }
    if(req.method==='POST'&&['/api/closing/preview','/api/closing/import'].includes(u.pathname)) {
      const bytes=await body(req);
      const kind=u.searchParams.get('kind'),year=u.searchParams.get('year');
      const mapping=u.searchParams.has('mapping')?JSON.parse(u.searchParams.get('mapping')):undefined;
      const result=u.pathname.endsWith('/preview')?inspectClosingCsv(db,kind,year,bytes,mapping):importClosingCsv(db,kind,year,bytes,mapping);
      return json(res,200,result);
    }
    if(req.method==='GET'&&u.pathname==='/api/closing/export') {
      const csv=exportClosingCsv(db,u.searchParams.get('kind'),u.searchParams.get('year'));
      res.writeHead(200,{'content-type':'text/csv; charset=utf-8','cache-control':'no-store',
        'content-disposition':'attachment; filename="closing-register.csv"'});
      return res.end(csv);
    }
    if(req.method==='GET'&&u.pathname==='/api/accounts') return json(res,200,db.prepare('SELECT * FROM accounts WHERE active=1 ORDER BY code').all());
    if(req.method==='GET'&&u.pathname==='/api/transactions'){
      const from=u.searchParams.get('from')||'0000-01-01',to=u.searchParams.get('to')||'9999-12-31';
      return json(res,200,decorateSourceWorkflows(db,calendarTransactions(db,from,to)));
    }
    if(req.method==='GET'&&u.pathname==='/api/me-reconciliation'){
      const from=u.searchParams.get('from')||'0000-01-01',to=u.searchParams.get('to')||'9999-12-31';
      return json(res,200,pendingMeMatches(db,from,to));
    }
    const reconcileMatch = u.pathname.match(/^\/api\/me-reconciliation\/(\d+)$/);
    if(req.method==='POST'&&reconcileMatch){
      const id=Number(reconcileMatch[1]);
      if(!Number.isSafeInteger(id)) return json(res,404,{error:'照合待ち明細が見つかりません'});
      return json(res,200,decideMeMatch(db,id,JSON.parse((await body(req)).toString('utf8'))));
    }
    if(req.method==='GET'&&u.pathname==='/api/journals'){
      const from=u.searchParams.get('from')||'0000-01-01',to=u.searchParams.get('to')||'9999-12-31';
      const entries=db.prepare(`
        SELECT e.*, SUM(l.debit_yen) amount_yen, mf.original_no, mf.journal_type, mf.entered_by, mf.fiscal_year
        FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id
        LEFT JOIN moneyforward_journals mf ON mf.journal_entry_id=e.id
        WHERE e.occurred_on BETWEEN ? AND ? GROUP BY e.id
        ORDER BY e.occurred_on DESC, mf.original_no DESC, e.id DESC`).all(from,to);
      return json(res,200,entries);
    }
    const journalMatch = u.pathname.match(/^\/api\/journals\/(\d+)$/);
    if(req.method==='GET'&&journalMatch){
      const id=Number(journalMatch[1]);
      if(!Number.isSafeInteger(id)) return json(res,404,{error:'仕訳が見つかりません'});
      const entry=db.prepare(`
        SELECT e.id,e.entry_no,e.occurred_on,e.description,e.status,mf.memo,mf.original_no,mf.journal_type,mf.entered_by,lj.version local_version
        FROM journal_entries e LEFT JOIN moneyforward_journals mf ON mf.journal_entry_id=e.id
        LEFT JOIN local_journals lj ON lj.journal_entry_id=e.id WHERE e.id=?`).get(id);
      if(!entry) return json(res,404,{error:'仕訳が見つかりません'});
      const lines=db.prepare(`
        SELECT l.line_no,l.line_label,l.segment_no,l.revision_id,a.name account,l.debit_yen,l.credit_yen,l.tax_code,l.invoice_class,l.memo,
          mf.branch_no,mf.source_value_yen,mf.source_tax_yen,l.sub_account_name,mf.sub_account_name original_sub_account_name,mf.tax_name,mf.tax_long_name
        FROM effective_journal_lines l JOIN accounts a ON a.id=l.account_id
        LEFT JOIN moneyforward_journal_lines mf ON mf.journal_line_id=l.id
        WHERE l.journal_entry_id=? ORDER BY l.line_no,l.segment_no`).all(id);
      return json(res,200,{ ...entry, lines });
    }
    if(req.method==='POST'&&u.pathname==='/api/import'){
      return json(res,200,importDailyFile(db,await body(req),{type:req.headers['content-type']||'',provider:req.headers['x-import-provider']||''}));
    }
    if(req.method==='POST'&&u.pathname==='/api/journals') return json(res,201,saveLocalJournal(db,JSON.parse((await body(req)).toString('utf8'))));
    if(req.method==='GET'&&['/fonts/noto-sans-jp-v1.ttf','/fonts/outfit-v1.ttf'].includes(u.pathname)){
      res.writeHead(200,{'content-type':'font/ttf','cache-control':'public, max-age=31536000, immutable','x-content-type-options':'nosniff'});return fs.createReadStream(path.join(publicDir,u.pathname.slice(1))).pipe(res);
    }
    if(req.method==='GET'&&u.pathname==='/favicon.png'){res.writeHead(200,{'content-type':'image/png','cache-control':'public, max-age=86400','x-content-type-options':'nosniff'});return fs.createReadStream(path.join(publicDir,'favicon.png')).pipe(res);}
    if(req.method==='GET'&&['/setup','/setup.js','/setup.css','/data-refresh.js','/household-analysis','/household-analysis.js','/household-analysis.css','/data-management','/data-management.js','/data-management.css','/data-context.js','/','/dashboard-overview.js','/investment-chart.js','/calendar','/receivables','/receivables.js','/receivables.css','/dashboard.js','/dashboard-evidence.js','/dashboard.css','/app.js','/calendar-evidence.js','/style.css','/source-review.js','/source-review.css','/closing','/closing.js','/books','/books.js','/book-history.js','/history-format.js','/bookkeeping-help','/reconciliation','/reconciliation.js','/bookkeeping','/bookkeeping.js','/rules','/rules.js','/entry-form.js','/planner','/planner.js','/planner-tax.js','/planner-evidence.js','/planner-expenses.js','/planner-spending.js','/payment-schedule.js','/planner-budget.js','/planner.css','/shell.js','/month-navigation.js','/disclosure-motion.js','/shell.css','/accents.css','/theme.css','/daily-import.js','/cloud-import.js','/moneytree-import.js','/daily-import.css','/direct-import.js','/invoice-archive','/invoice-archive.js','/invoice-archive.css'].includes(u.pathname)){
      const file=u.pathname==='/'?'dashboard.html':u.pathname==='/calendar'?'index.html':['/setup','/household-analysis','/data-management','/receivables','/closing','/books','/bookkeeping-help','/reconciliation','/bookkeeping','/rules','/planner','/invoice-archive'].includes(u.pathname)?u.pathname.slice(1)+'.html':u.pathname.slice(1);
      const ext=path.extname(file); res.writeHead(200,{'content-type':ext==='.js'?'text/javascript; charset=utf-8':ext==='.css'?'text/css; charset=utf-8':'text/html; charset=utf-8','cache-control':'no-store'}); return fs.createReadStream(path.join(publicDir,file)).pipe(res);
    }
    json(res,404,{error:'not found'});
  }catch(e){if(!res.headersSent)json(res,400,{error:e.message});else res.destroy();}finally{if(counted)activeApi--;}
});
server.listen(port,host,()=>console.log(`MoneyXMate: http://${host}:${port}`));

// Only a desktop launcher that started this process owns its input pipe.
if(process.env.MONEYXMATE_TRAY_CONTROL==='1'){
  let ownerGone=false,pending=false;
  async function requestExit(){
    if(pending||closing)return;
    pending=true;
    try{
      await runtime.ready;
      if(activeApi||management.busy()||runtime.busy()){
        if(ownerGone)setTimeout(requestExit,1000);
        else process.stdout.write('MONEYXMATE_BUSY\n');
        return;
      }
      closing=true;
      server.close(async()=>{try{await runtime.close();process.exit(0);}catch{process.exit(1);}});
      server.closeIdleConnections();
    }finally{pending=false;}
  }
  const {createInterface}=await import('node:readline');
  const control=createInterface({input:process.stdin});
  control.on('line',line=>{if(line==='quit')void requestExit();});
  control.on('close',()=>{ownerGone=true;void requestExit();});
}
