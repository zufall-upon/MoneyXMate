import {bankReferenceController} from './claude-bank-reference.mjs';
import {ensureMercoin,latestMercoinReport,refreshMercoinQuote} from './mercoin.mjs';
import {holdingsController} from './investment-holdings.mjs';
import {assertLedgerIdentity} from './ledger-identity.mjs';
import {applicationSettings,ensureApplicationSettings} from './application-settings.mjs';
import {upgradeFeedReconciliation} from './feed-upgrade.mjs';
import {recalculateLatestPlans} from './planner-live.mjs';
import fs from 'node:fs';import path from 'node:path';
import {openLedger} from './db.mjs';import {ensurePlanner} from './planner.mjs';import {ensureSourceReviews} from './source-review.mjs';import {ensureReceivables} from './receivable-state.mjs';import {syncReceivables} from './receivables.mjs';
import {planAutomaticPurchases,applyAutomaticPurchases} from './me-reconciliation.mjs';import {backupLedger} from './books.mjs';
import {latestImportCheck,IMPORT_CHECK_VERSION} from './import-check-state.mjs';import {runImportChecks} from './import-checks.mjs';import {dataRevision} from './data-revision.mjs';
import {mfCredentialStore} from './mf-credential-store.mjs';import {invoiceController} from './invoice-controller.mjs';import {directImportController} from './direct-import-controller.mjs';import {moneytreeSyncController} from './moneytree-sync.mjs';import {cloudImportController,cloudSources} from './cloud-import.mjs';import {fxController} from './investment-fx.mjs';
export function openRuntime({file,port,body,json,credentialDirectory}){
 assertLedgerIdentity(file);
 const db=openLedger(file),dataRoot=path.dirname(file);let directRoutes;
 try{
  ensurePlanner(db);ensureSourceReviews(db);ensureReceivables(db);ensureApplicationSettings(db);
  const storedCredentials=applicationSettings(db).demo?null:mfCredentialStore({directory:credentialDirectory});
  const enabled=()=>applicationSettings(db).setup_complete&&!applicationSettings(db).demo;
  const credentialStore=storedCredentials?{get:scope=>enabled()?storedCredentials.get(scope):Promise.resolve(null),put:(scope,value)=>{if(!enabled())throw Error('初期設定を完了してください');return storedCredentials.put(scope,value);},remove:scope=>storedCredentials.remove(scope),info:scope=>enabled()?storedCredentials.info(scope):Promise.resolve({saved:false,supported:false}),get supported(){return enabled()&&storedCredentials.supported;}}:null;
  const invoiceRoutes=invoiceController(db,{port,body,json,credentialStore,directory:path.join(dataRoot,'invoice-archive')});
  directRoutes=directImportController(db,{body,json,credentialStore,directory:path.join(dataRoot,'direct-import')});
  const moneytreeRoutes=moneytreeSyncController(db,{body,json,directory:path.join(dataRoot,'moneytree-sync')});
  const bankReference=bankReferenceController(db);
  const holdings=holdingsController(db,{authorized:enabled});
  ensureMercoin(db);
  const mercoin={enabled:()=>enabled() && Boolean(latestMercoinReport(db)?.balances.length),run:()=>refreshMercoinQuote(db)};
  const cloudRoutes=cloudImportController(db,{body,json,sources:cloudSources({direct:directRoutes,moneytree:moneytreeRoutes,invoice:invoiceRoutes,holdings,bankReference,mercoin}),afterImport:()=>recalculateLatestPlans(db)});
  const upgrade=upgradeFeedReconciliation(db,{backup:()=>backupLedger(db,path.join(dataRoot,'automatic-purchases','backups'))});
  const refreshInvestmentFx=fxController(db);syncReceivables(db);
  const plan=planAutomaticPurchases(db),directory=path.join(dataRoot,'automatic-purchases');let backup=null;if(plan.proposals.length)backup=backupLedger(db,path.join(directory,'backups'));
  const automaticStartup=applyAutomaticPurchases(db,{trigger:'startup'});fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,'startup-last.json'),JSON.stringify({applied_at:new Date().toISOString(),backup,...automaticStartup,upgrade},null,2));
  const check=latestImportCheck(db);if(!check||check.rule_version!==IMPORT_CHECK_VERSION||check.source_revision!==dataRevision(db))runImportChecks(db,{provider:'startup'});
  const ready=Promise.all([directRoutes.ready,invoiceRoutes.ready]);
  return {db,dataRoot,holdings,bankReference,invoiceRoutes,directRoutes,moneytreeRoutes,cloudRoutes,refreshInvestmentFx,automaticStartup,ready,
   busy:()=>holdings.isRunning()||directRoutes.connection().running||directRoutes.connection().connecting||invoiceRoutes.connection().connecting||invoiceRoutes.isRunning()||moneytreeRoutes.isRunning()||cloudRoutes.state().running||refreshInvestmentFx.isRunning(),
   async close(){await ready;await directRoutes.close();db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();}};
 }catch(e){void directRoutes?.close();db.close();throw e;}
}
