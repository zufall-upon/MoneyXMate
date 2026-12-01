import { createHash } from 'node:crypto';
import { isCalendarDate } from './mcp-history.mjs';
import { decodeCsv, parseCsv } from './csv.mjs';

const allocationFields = {
  account: ['勘定科目'], sub_scope: ['補助科目'], business_percent: ['事業利用比率(%)','事業利用比率','事業専用割合'],
  rounding: ['端数処理'], basis: ['按分根拠','根拠','摘要']
};
const assetFields = {
  asset_key: ['管理番号','資産番号'], name: ['名前','資産の名称','資産名'], account: ['勘定科目','種類'],
  acquired_on: ['取得日'], service_on: ['事業供用開始日','償却開始日','供用開始日'],
  cost_yen: ['取得価額','取得価額(円)'], opening_yen: ['今期償却前残高','期首残高'],
  method: ['償却方法','減価償却方法'], life: ['耐用年数'], rate: ['償却率'], months: ['償却月数','償却期間','本年度中の償却期間'],
  residual_yen: ['残存価額'], depreciation_yen: ['今期償却額','今期償却予定額'],
  business_percent: ['事業利用比率(%)','事業利用比率','事業専用割合'], rounding: ['端数処理'], basis: ['摘要','備考']
};
export const closingFields = { allocation: allocationFields, asset: assetFields };
const tables = { allocation: 'business_allocations', asset: 'fixed_asset_years' };
const nfk = value => String(value ?? '').normalize('NFKC').trim();

export function yearValue(value) {
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new Error('年度を確認してください');
  return year;
}
function integer(value, label, min = 0, max = 999_999_999_999) {
  const text = nfk(value).replaceAll(',', '');
  if (!/^\d+$/.test(text)) throw new Error(`${label}は整数で入力してください`);
  const result = Number(text);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`${label}の範囲を確認してください`);
  return result;
}
function decimal(value, scale, label) {
  const text = nfk(value).replace(/%$/, '');
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error(`${label}を確認してください`);
  const [whole, fraction = ''] = text.split('.');
  const digits = String(scale).length - 1;
  if (fraction.length > digits) throw new Error(`${label}の小数点以下が多すぎます`);
  return integer(whole, label, 0, 1_000_000) * scale + Number(fraction.padEnd(digits, '0'));
}
function dateValue(value, label) {
  const match = nfk(value).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const date = match ? `${match[1]}-${match[2].padStart(2,'0')}-${match[3].padStart(2,'0')}` : '';
  if (!isCalendarDate(date)) throw new Error(`${label}を確認してください`);
  return date;
}
function roundingValue(value, fallback) {
  const aliases = { '切り捨て': 'floor', '切り上げ': 'ceil', '四捨五入': 'round' };
  const rounding = aliases[value] ?? value ?? fallback;
  if (!['floor','ceil','round'].includes(rounding)) throw new Error('端数処理を確認してください');
  return rounding;
}
function rateAmount(amount, numerator, denominator, mode) {
  const product = BigInt(amount) * BigInt(numerator);
  const divisor = BigInt(denominator);
  const sign = product < 0 ? -1n : 1n;
  const absolute = product * sign;
  const remainder = absolute % divisor;
  let result = absolute / divisor;
  if (mode === 'ceil' && remainder || mode === 'round' && remainder * 2n >= divisor) result++;
  return Number(result * sign);
}
function textValue(value, label, required = true) {
  const text = String(value ?? '').trim();
  if ((required && !text) || text.length > 5000) throw new Error(`${label}を確認してください`);
  return text;
}
function accountValue(db, value) {
  const account = typeof value === 'number' ? db.prepare('SELECT * FROM accounts WHERE id=?').get(value)
    : db.prepare('SELECT * FROM accounts WHERE name=?').all(String(value ?? ''));
  if (Array.isArray(account)) {
    if (account.length !== 1) throw new Error('勘定科目名が見つからないか、同名科目が複数あります');
    return account[0];
  }
  if (!account) throw new Error('勘定科目を選択してください');
  return account;
}
function subScope(db, accountId, value) {
  const text = textValue(value, '補助科目');
  if (['all','全て','すべて'].includes(text)) return 'all';
  if (['none','なし','補助科目なし'].includes(text)) return 'none';
  const options = closingOptions(db).subAccounts.filter(sub => sub.account_id === accountId &&
    (sub.key === text || sub.name === text));
  if (options.length !== 1) throw new Error('補助科目を一意に確認できません。「全て」「補助科目なし」または補助科目名を指定してください');
  return options[0].key;
}

export function closingOptions(db) {
  const accounts = db.prepare('SELECT id,name,kind,active FROM accounts ORDER BY name,id').all();
  const subAccounts = db.prepare(`
    SELECT DISTINCT a.account_id, 'id:' || l.sub_account_id AS key, l.sub_account_name name
    FROM moneyforward_journal_lines l JOIN journal_lines j ON j.id=l.journal_line_id
    JOIN moneyforward_journals m ON m.journal_entry_id=j.journal_entry_id
    JOIN moneyforward_accounts a ON a.office_code=m.office_code AND a.account_id=j.account_id
    WHERE l.sub_account_id IS NOT NULL ORDER BY name`).all();
  subAccounts.push(...db.prepare('SELECT account_id,key,name FROM local_sub_accounts ORDER BY name').all());
  return { accounts, subAccounts };
}

function allocationValue(db, input, year) {
  const account = accountValue(db, input.account_id ?? input.account);
  if (account.kind !== 'expense' || account.name === '減価償却費') throw new Error('家事按分は減価償却費以外の経費科目を指定してください');
  const business = decimal(input.business_percent, 100, '事業利用比率');
  if (business > 10000) throw new Error('事業利用比率は0〜100%です');
  return {
    year: yearValue(year), account_id: account.id, sub_scope: subScope(db,account.id,input.sub_scope),
    business_bps: business, rounding: roundingValue(input.rounding || undefined, 'ceil'),
    basis: textValue(input.basis, '按分根拠', false)
  };
}
function assetValue(db, input, year) {
  const account = accountValue(db, input.account_id ?? input.account);
  if (account.kind !== 'asset') throw new Error('固定資産の勘定科目を指定してください');
  const acquired = dateValue(input.acquired_on, '取得日');
  const serviceText=nfk(input.service_on);
  const service = /^\d{4}-\d{2}$/.test(serviceText) && isCalendarDate(serviceText+'-01') ? serviceText
    : serviceText ? dateValue(serviceText, '供用開始日') : '';
  const beforeAcquired=service.length===7?service<acquired.slice(0,7):service<acquired;
  if (acquired > `${year}-12-31` || (service && (beforeAcquired || service > `${year}-12-31`))) throw new Error('取得日・供用開始日・年度の関係を確認してください');
  const cost = integer(input.cost_yen, '取得価額', 1);
  const opening = integer(input.opening_yen, '償却前残高', 0, cost);
  const residual = integer(input.residual_yen, '残存価額', 0, cost);
  const manual = input.depreciation_yen === '' || input.depreciation_yen == null ? null
    : integer(input.depreciation_yen, '今期償却額', 0, Math.max(0,opening-residual));
  if (!service && manual == null) throw new Error('供用開始日が未確認です。確認済みの今期償却額を入力してください');
  const rate = input.rate === '' || input.rate == null ? null : decimal(input.rate, 1_000_000, '償却率');
  if (rate != null && rate > 1_000_000) throw new Error('償却率は0〜1です');
  const business = decimal(input.business_percent, 100, '事業利用比率');
  if (business > 10000) throw new Error('事業利用比率は0〜100%です');
  const maxMonths = Number(service.slice(0,4)) === Number(year) ? 13-Number(service.slice(5,7)) : 12;
  return {
    year: yearValue(year), asset_key: textValue(input.asset_key,'管理番号'), name: textValue(input.name,'資産名'),
    account_id: account.id, acquired_on: acquired, service_on: service, cost_yen: cost, opening_yen: opening,
    method: textValue(input.method,'償却方法'), life: integer(input.life,'耐用年数',1,100),
    rate_ppm: rate, months: integer(input.months,'償却月数',0,maxMonths), residual_yen: residual,
    depreciation_yen: manual, business_bps: business, rounding: roundingValue(input.rounding || undefined,'ceil'),
    basis: textValue(input.basis,'備考',false)
  };
}

export function assetCalculation(asset) {
  const canCalculate = Boolean(asset.service_on) && ['定額法','定額'].includes(asset.method) && asset.acquired_on >= '2007-04-01' && asset.rate_ppm != null;
  const estimate = canCalculate ? Math.min(Math.max(0,asset.opening_yen-asset.residual_yen),
    rateAmount(asset.cost_yen,asset.rate_ppm*asset.months,12_000_000,asset.rounding)) : null;
  const depreciation = asset.depreciation_yen ?? estimate;
  return {
    estimate_yen: estimate, depreciation_yen: depreciation,
    closing_yen: depreciation == null ? null : asset.opening_yen-depreciation,
    business_yen: depreciation == null ? null : rateAmount(depreciation,asset.business_bps,10000,asset.rounding),
    calculation: asset.depreciation_yen != null ? '入力額' : canCalculate ? '定額法の参考計算' : '償却額の入力が必要',
    missing_fields: asset.service_on ? [] : ['供用開始日']
  };
}

function existingAdjustments(db, year, type) {
  const entries = db.prepare(`SELECT e.id,e.entry_no,e.occurred_on,e.description,m.memo,SUM(l.debit_yen) amount_yen
    FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id
    JOIN journal_lines l ON l.journal_entry_id=e.id
    WHERE m.fiscal_year=? AND m.entered_by=? AND e.status='posted' GROUP BY e.id ORDER BY e.id`).all(year,type);
  const lines = db.prepare(`SELECT l.line_no,l.account_id,a.name account,a.kind,l.debit_yen,l.credit_yen,
      l.tax_code,l.invoice_class,l.memo,d.sub_account_id,d.sub_account_name,d.tax_name,d.tax_long_name
    FROM journal_lines l JOIN accounts a ON a.id=l.account_id
    LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
    WHERE l.journal_entry_id=? ORDER BY l.line_no`);
  return entries.map(entry => ({ ...entry, lines:lines.all(entry.id) }));
}
function allocationCalculation(db, rule) {
  const grouped = db.prepare(`
    SELECT l.tax_code,l.invoice_class,SUM(l.debit_yen-l.credit_yen) total_yen,COUNT(*) lines
    FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
    LEFT JOIN moneyforward_journals m ON m.journal_entry_id=e.id
    LEFT JOIN moneyforward_journal_lines d ON d.journal_line_id=l.id
    WHERE e.status='posted' AND e.occurred_on BETWEEN ? AND ? AND l.account_id=?
      AND COALESCE(m.entered_by,'') NOT IN ('JOURNAL_TYPE_HOME_DEVOTE','JOURNAL_TYPE_DEPRECIATION')
      AND (?='all' OR (?='none' AND d.sub_account_id IS NULL) OR ?='id:'||d.sub_account_id)
    GROUP BY l.tax_code,l.invoice_class ORDER BY l.tax_code,l.invoice_class
  `).all(`${rule.year}-01-01`,`${rule.year}-12-31`,rule.account_id,rule.sub_scope,rule.sub_scope,rule.sub_scope);
  const groups = grouped.map(group => {
    const business = rateAmount(group.total_yen,rule.business_bps,10000,rule.rounding);
    return { ...group, business_yen:business, private_yen:group.total_yen-business };
  });
  return {
    groups, total_yen:groups.reduce((sum,g)=>sum+g.total_yen,0),
    business_yen:groups.reduce((sum,g)=>sum+g.business_yen,0), private_yen:groups.reduce((sum,g)=>sum+g.private_yen,0)
  };
}
export function closingState(db, year) {
  year=yearValue(year);
  const options=closingOptions(db);
  const allocations=db.prepare('SELECT * FROM business_allocations WHERE year=? ORDER BY account_id,sub_scope').all(year)
    .map(rule=>({...rule,preview:allocationCalculation(db,rule)}));
  const assets=db.prepare('SELECT * FROM fixed_asset_years WHERE year=? ORDER BY asset_key').all(year)
    .map(asset=>({...asset,result:assetCalculation(asset)}));
  const journals=db.prepare(`SELECT COUNT(*) count,MIN(e.occurred_on) first_date,MAX(e.occurred_on) last_date,
      COALESCE(SUM(e.status='posted'),0) posted,COALESCE(SUM(e.status='draft'),0) draft
    FROM journal_entries e JOIN moneyforward_journals m ON m.journal_entry_id=e.id WHERE m.fiscal_year=?`).get(year);
  const previousYear=db.prepare(`SELECT MAX(fiscal_year) year FROM moneyforward_journals
    WHERE fiscal_year<? AND entered_by IN ('JOURNAL_TYPE_HOME_DEVOTE','JOURNAL_TYPE_DEPRECIATION')`).get(year).year;
  const previousAllocationEntries=previousYear==null?[]:existingAdjustments(db,previousYear,'JOURNAL_TYPE_HOME_DEVOTE');
  const previousDepreciationEntries=previousYear==null?[]:existingAdjustments(db,previousYear,'JOURNAL_TYPE_DEPRECIATION');
  // An adjustment identifies an expense, but does not establish the configured percentage
  // or whether a null sub-account means "all" or "none". Keep these as references only.
  const targets=new Map();
  for(const entry of previousAllocationEntries) for(const line of entry.lines.filter(line=>line.kind==='expense')) {
    const key=JSON.stringify([line.account_id,line.sub_account_id]);
    let target=targets.get(key);
    if(!target) {
      const scope=line.sub_account_id==null?'all':`id:${line.sub_account_id}`;
      target={account_id:line.account_id,account:line.account,sub_scope:line.sub_account_id==null?null:scope,
        sub_account_name:line.sub_account_name,source_year:previousYear,source_entries:[],private_yen:0,
        current_expenses:allocationCalculation(db,{year,account_id:line.account_id,sub_scope:scope,business_bps:0,rounding:'floor'})};
      targets.set(key,target);
    }
    if(!target.source_entries.includes(entry.entry_no))target.source_entries.push(entry.entry_no);
    target.private_yen+=line.credit_yen-line.debit_yen;
  }
  return {
    year,...options,allocations,assets,
    pendingReconciliations:db.prepare("SELECT key,title FROM reconciliation_cases WHERE year=? AND status='pending'").all(year),
    migration:{journals,previous_year:previousYear,allocation_references:[...targets.values()],previousDepreciationEntries},
    existingAllocationEntries:existingAdjustments(db,year,'JOURNAL_TYPE_HOME_DEVOTE'),
    existingDepreciationEntries:existingAdjustments(db,year,'JOURNAL_TYPE_DEPRECIATION')
  };
}

function audit(db, kind, id, before, after) {
  db.prepare('INSERT INTO audit_log(entity_type,entity_id,action,before_json,after_json) VALUES(?,?,?,?,?)')
    .run(kind,id,before?'update':'create',before?JSON.stringify(before):null,JSON.stringify(after));
}
function persist(db,kind,value,{id=null,version=null,fileId=null,importing=false}={}) {
  const table=tables[kind];
  if (!table) throw new Error('管理種別を確認してください');
  let before=null;
  if (id != null) {
    before=db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(integer(id,'ID',1));
    if (!before || before.year!==value.year || before.version!==Number(version)) throw new Error('他の操作で更新されています。画面を再読込してください');
  }
  const keys=Object.keys(value);
  if(importing) {
    const found=kind==='asset' ? db.prepare('SELECT * FROM fixed_asset_years WHERE year=? AND asset_key=?').get(value.year,value.asset_key)
      : db.prepare('SELECT * FROM business_allocations WHERE year=? AND account_id=? AND sub_scope=?').get(value.year,value.account_id,value.sub_scope);
    if(found) {
      // Re-reading the same original must not overwrite subsequent, audited edits.
      if(found.source_file_id===fileId) return 'duplicate';
      if(keys.every(key=>found[key]===value[key])) return 'duplicate';
      throw new Error('同じ年度・管理番号または按分対象に異なる内容があります。編集画面で確認してください');
    }
  }
  if(kind==='allocation') {
    const overlaps=db.prepare(`SELECT * FROM business_allocations WHERE year=? AND account_id=?
      AND id<>? AND (sub_scope=? OR sub_scope='all' OR ?='all')`).all(value.year,value.account_id,id??-1,value.sub_scope,value.sub_scope);
    if (overlaps.length) throw new Error('家事按分の対象科目・補助科目が別の設定と重複しています');
  }
  if(before) {
    if(kind==='asset' && before.asset_key!==value.asset_key) throw new Error('管理番号は変更できません');
    db.prepare(`UPDATE ${table} SET ${keys.map(key=>key+'=?').join(',')},version=version+1 WHERE id=?`).run(...Object.values(value),id);
    audit(db,kind,id,before,value);
  } else {
    const result=db.prepare(`INSERT INTO ${table}(${keys.join(',')},source_file_id) VALUES(${keys.map(()=>'?').join(',')},?)`)
      .run(...Object.values(value),fileId);
    audit(db,kind,Number(result.lastInsertRowid),null,value);
  }
  return 'saved';
}
export function saveClosingRecord(db,kind,input) {
  const year=yearValue(input.year);
  const value=kind==='allocation'?allocationValue(db,input,year):kind==='asset'?assetValue(db,input,year):null;
  if(!value)throw new Error('管理種別を確認してください');
  db.exec('SAVEPOINT closing_write');
  try {
    persist(db,kind,value,{id:input.id,version:input.version});
    db.exec('RELEASE closing_write');
    return { saved:true };
  }catch(error){db.exec('ROLLBACK TO closing_write; RELEASE closing_write');throw error;}
}

export function inspectClosingCsv(db,kind,year,bytes,mapping) {
  year=yearValue(year);
  const fields=closingFields[kind];
  if(!fields)throw new Error('管理種別を確認してください');
  const csv=parseCsv(decodeCsv(bytes));
  if(!csv.rows.length)throw new Error('CSVに明細がありません');
  const suggested=Object.fromEntries(Object.entries(fields).map(([key,aliases])=>[key,
    csv.headers.find(header=>aliases.some(alias=>nfk(alias)===nfk(header)))??'']));
  mapping??=suggested;
  const nativeAsset=kind==='asset' && csv.headers.includes('種類') && csv.headers.includes('減価償却方法') && csv.headers.includes('今期償却後残高');
  const notices=[];
  if(nativeAsset && !mapping.asset_key)notices.push('管理番号の列がないため、取得日・種類・名前・取得価額からMoneyXMate用の管理番号を作成します。');
  if(nativeAsset && !mapping.service_on)notices.push('供用開始日は未確認のまま保存します。取得日で代用しません。');
  const normalized=csv.rows.map((row,index)=>{
    const input=Object.fromEntries(Object.keys(fields).map(key=>[key,mapping[key]?row[mapping[key]]:'']));
    if(kind==='asset' && !mapping.residual_yen) input.residual_yen=1;
    try{
      if(nativeAsset) {
        if(!mapping.asset_key)input.asset_key='MF-'+createHash('sha256').update(JSON.stringify([
          dateValue(input.acquired_on,'取得日'),nfk(input.account),nfk(input.name),integer(input.cost_yen,'取得価額',1)
        ])).digest('hex').slice(0,20);
        const months=nfk(input.months).match(/^(\d+)\s*\/\s*12$/);
        if(months)input.months=months[1];
        if(!mapping.basis)input.basis=[row['摘要1'],row['摘要2']].filter(Boolean).join('\n');
        if(nfk(row['特別償却額']) && integer(row['特別償却額'],'特別償却額')!==0)throw new Error('特別償却を含む台帳は償却額の内訳確認が必要です');
      }
      const value=kind==='asset'?assetValue(db,input,year):allocationValue(db,input,year);
      if(nativeAsset) {
        const result=assetCalculation(value);
        if(result.closing_yen!==integer(row['今期償却後残高'],'今期償却後残高') || result.business_yen!==integer(row['経費算入額'],'経費算入額'))
          throw new Error('償却後残高または経費算入額がCSVと一致しません。端数処理・償却額を確認してください');
      }
      return value;
    }
    catch(error){return {error:`${index+2}行目 ${error.message}`};}
  });
  return {headers:csv.headers,mapping,rows:normalized,count:normalized.length,notices};
}
export function importClosingCsv(db,kind,year,bytes,mapping) {
  const result=inspectClosingCsv(db,kind,year,bytes,mapping);
  const errors=result.rows.filter(row=>row.error);
  if(errors.length) throw new Error(errors.slice(0,5).map(row=>row.error).join(' / '));
  db.exec('SAVEPOINT closing_write');
  try {
    const hash=createHash('sha256').update(bytes).digest('hex');
    db.prepare('INSERT INTO closing_import_files(sha256,contents) VALUES(?,?) ON CONFLICT(sha256) DO NOTHING').run(hash,bytes);
    const fileId=db.prepare('SELECT id FROM closing_import_files WHERE sha256=?').get(hash).id;
    let saved=0,duplicates=0;
    for(const row of result.rows) {
      const status=persist(db,kind,row,{fileId,importing:true});
      if(status==='duplicate')duplicates++;else saved++;
    }
    db.exec('RELEASE closing_write');
    return {saved,duplicates};
  }catch(error){db.exec('ROLLBACK TO closing_write; RELEASE closing_write');throw error;}
}

export function exportClosingCsv(db,kind,year) {
  const state=closingState(db,year);
  const names=new Map(state.accounts.map(account=>[account.id,account.name]));
  const scopeName=rule=>rule.sub_scope==='all'?'全て':rule.sub_scope==='none'?'補助科目なし':
    state.subAccounts.find(sub=>sub.account_id===rule.account_id && sub.key===rule.sub_scope)?.name??rule.sub_scope;
  const rounding={floor:'切り捨て',ceil:'切り上げ',round:'四捨五入'};
  const fieldNames=Object.keys(closingFields[kind]??{});
  if(!fieldNames.length)throw new Error('管理種別を確認してください');
  const rows=(kind==='asset'?state.assets:state.allocations).map(record=>({
    ...record,account:names.get(record.account_id),business_percent:record.business_bps/100,
    sub_scope:kind==='allocation'?scopeName(record):'', rate:record.rate_ppm==null?'':record.rate_ppm/1_000_000,
    rounding:rounding[record.rounding],depreciation_yen:record.depreciation_yen??''
  }));
  // Quoting protects separators and newlines. Imports keep user-entered values verbatim.
  const quote=value=>'"'+String(value??'').replaceAll('"','""')+'"';
  const headers=fieldNames.map(key=>closingFields[kind][key][0]);
  return '\uFEFF'+[headers,...rows.map(row=>fieldNames.map(key=>row[key]))].map(row=>row.map(quote).join(',')).join('\r\n');
}
