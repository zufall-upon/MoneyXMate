// Existing scenarios explicitly start local bookkeeping in the fixture year.
// Production databases have no start date until the user configures one.
import {openLedger as openDatabase} from '../src/db.mjs';
import {ensureApplicationSettings} from '../src/application-settings.mjs';
export function openLedger(...args){const db=openDatabase(...args);ensureApplicationSettings(db);db.prepare('INSERT OR IGNORE INTO application_settings VALUES(1,1,?,CURRENT_TIMESTAMP)').run(JSON.stringify({bookkeeping_start:'2027-01-01',setup_complete:true}));return db;}
