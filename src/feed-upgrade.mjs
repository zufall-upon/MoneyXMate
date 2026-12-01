import {reconcileMoneyForwardMe,applyAutomaticPurchases} from './me-reconciliation.mjs';
import {syncRemoteProjection} from './remote-projection.mjs';
export const FEED_RECONCILIATION_VERSION='2026-12-01-v4-formal-account-types';
export function upgradeFeedReconciliation(db,{backup=()=>null}={}){
 db.exec('CREATE TABLE IF NOT EXISTS feed_reconciliation_state(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL)');
 if(db.prepare('SELECT version FROM feed_reconciliation_state WHERE id=1').get()?.version===FEED_RECONCILIATION_VERSION)return {changed:false};
 const copy=db.prepare('SELECT COUNT(*) n FROM source_transactions').get().n?backup():null;
 db.exec('BEGIN IMMEDIATE');
 try{reconcileMoneyForwardMe(db);const automatic=applyAutomaticPurchases(db,{trigger:'system_upgrade',sync:false});const projection=syncRemoteProjection(db);db.prepare('INSERT INTO feed_reconciliation_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version').run(FEED_RECONCILIATION_VERSION);db.exec('COMMIT');return {changed:true,backup:copy,automatic,projection};}catch(error){db.exec('ROLLBACK');throw error;}
}
