import {appEnv} from './app-identity.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {selectedLedgerFile} from './data-manager.mjs';
import { openLedger } from './db.mjs';
import { importMoneytreePages,importMoneytreeAccounts } from './mcp-history.mjs';
import { connectMoneyForward, importMoneyForwardHistory, moneyForwardOffices } from './moneyforward.mjs';
import { moneyForwardAccountingApi } from './moneyforward-accounting-api.mjs';
import { fetchMoneyForwardTrialBalances } from './moneyforward-balances.mjs';
import { backupLedger } from './books.mjs';

const [provider, action, ...args] = process.argv.slice(2);
const dbPath=()=>selectedLedgerFile(process.env.LEDGER_DB||path.resolve('work/ledger.sqlite'),appEnv('DATA_HOME')||undefined);

try {
  if (provider === 'moneytree' && action === 'import' && args.length === 1) {
    const content = JSON.parse(fs.readFileSync(args[0], 'utf8').replace(/^\uFEFF/, ''));
    const pages = Array.isArray(content) ? content : [content.data ?? content];
    const db = openLedger(dbPath());
    try {
      const accounts=content?.structuredContent?.data??content.data??content;
      console.log(accounts?.accountGroups?.investments?importMoneytreeAccounts(db,accounts):importMoneytreePages(db, pages));
    } finally {
      db.close();
    }
  } else if (provider === 'moneyforward' &&
      ['offices', 'fetch', 'fetch-single', 'fetch-journals', 'fetch-journals-api', 'fetch-balances-api'].includes(action)) {
    let [officeCode, ...yearArgs] = args;
    const balancesOnly = action === 'fetch-balances-api';
    const accountingApi = action === 'fetch-journals-api' || balancesOnly;
    const journalsOnly = action === 'fetch-journals' || accountingApi;
    const useOfficeCode = action === 'fetch' || journalsOnly;
    if ((!useOfficeCode && args.length) || (useOfficeCode &&
        (!/^[a-z\d]{4}-[a-z\d]{4}$/i.test(officeCode ?? '') || yearArgs.some(year => !/^\d{4}$/.test(year)))) ||
        (journalsOnly && !yearArgs.length)) {
      throw new Error('事業者番号と対象年度を確認してください');
    }
    const apiKey = process.env.MONEYFORWARD_API_KEY;
    const client = accountingApi ? moneyForwardAccountingApi(apiKey) : await connectMoneyForward(apiKey);
    if (accountingApi) console.log(balancesOnly?'MoneyForward 会計APIで試算表と開始残高を取得します':'MoneyForward 会計APIで仕訳を取得します');
    if (!useOfficeCode) {
      const offices = (await moneyForwardOffices(client)).filter(office => office.type === 'INDIVIDUAL');
      console.table(offices.map(({ code, name, accounting_periods }) => ({
        code, name, years: accounting_periods?.map(period => period.fiscal_year).join(', ')
      })));
      if (action === 'fetch-single') {
        if (offices.length !== 1) throw new Error('一覧で事業者を確認し、対象の事業者番号を指定してください');
        officeCode = offices[0].code;
      }
    }
    if (officeCode) {
      const db = openLedger(dbPath());
      try {
        if(balancesOnly) {
          backupLedger(db);
          const reports=await fetchMoneyForwardTrialBalances(db,client,officeCode,yearArgs.map(Number));
          fs.mkdirSync('work/imports/moneyforward-balances',{recursive:true});
          fs.writeFileSync(`work/imports/moneyforward-balances/report-${Date.now()}.json`,JSON.stringify(reports,null,2));
          console.table(reports.map(({year,snapshots,accounts,turnover_differences,note})=>({year,snapshots,accounts,turnover_differences,note})));
          // Source journals and local balances are unchanged.
        } else {
        const report = await importMoneyForwardHistory(db, client, officeCode, yearArgs.map(Number), { journalsOnly });
        console.table(report);
        if (report.some(item => item.error)) process.exitCode = 1;
        }
      } finally {
        db.close();
      }
    }
  } else {
    throw new Error('使い方: mcp:mt -- import <JSON> / mcp:mf -- offices / mcp:mf -- fetch <事業者番号> [年度...]');
  }
} catch (error) {
  console.error(error instanceof SyntaxError ? '取得データのJSON形式が不正です' : error.message);
  process.exitCode = 1;
}
