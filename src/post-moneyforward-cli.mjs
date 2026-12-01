import {appEnv} from './app-identity.mjs';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {selectedLedgerFile} from './data-manager.mjs';
import { openLedger } from './db.mjs';
import { planMoneyForwardPosting, postingSummary, postMoneyForwardHistory } from './moneyforward-posting.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check')) throw new Error('使用できるオプションは --check です');
  const ledgerFile=selectedLedgerFile(process.env.LEDGER_DB||path.resolve('work/ledger.sqlite'),appEnv('DATA_HOME')||undefined);
  const original = new DatabaseSync(ledgerFile, { readOnly: true });
  let backupFile;
  try {
    const summary = postingSummary(planMoneyForwardPosting(original));
    if (args[0] === '--check') {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const backupRoot = path.join(path.dirname(ledgerFile), 'backups');
      fs.mkdirSync(backupRoot, { recursive: true });
      const backupDir = fs.mkdtempSync(path.join(backupRoot, 'before-moneyforward-'));
      backupFile = path.join(backupDir, 'ledger.sqlite');
      original.prepare('VACUUM INTO ?').run(backupFile);
      const copy = new DatabaseSync(backupFile, { readOnly: true });
      try {
        if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('転記前のバックアップ確認に失敗しました');
      } finally {
        copy.close();
      }
    }
  } finally {
    original.close();
  }
  if (backupFile) {
    const db = openLedger(ledgerFile);
    try {
      console.log(JSON.stringify({ ...postMoneyForwardHistory(db), backupFile }, null, 2));
    } finally {
      db.close();
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
