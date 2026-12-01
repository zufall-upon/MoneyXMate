import {cashAccountKind,isCardSettlement} from './cash-account-kind.mjs';
import {classifyInvestmentReceipt} from './investment-receipts.mjs';
const clean=s=>String(s||'').normalize('NFKC').replace(/\s/g,'');

// Forecast cash uses bank settlements. Purchase/order feeds remain evidence, not
// a second withdrawal. This policy is independent of bookkeeping auto-post rules.
export function forecastCash(sources,receipts,{purposeBySourceId=new Map()}={}){
  const events=[],evidence=[],receiptIds=new Set(receipts.map(r=>r.source_id).filter(Boolean));
  const pairs=Map.groupBy(sources,r=>`${r.occurred_on}:${Math.abs(r.amount_yen)}`);
  for(const r of sources){
    const account=clean(r.source_account),text=clean(r.description),category=clean(r.category),n=r.amount_yen;
    const type=cashAccountKind(r),marketplace=type==='marketplace';
    const investmentAccount=type==='investment';
    const credit=type==='credit';
    const settlement=isCardSettlement(r);
    const pension=/コクミンネンキン|国民年金/.test(text)&&!/iDeCo/i.test(text);
    const saving=!marketplace&&!credit&&!pension&&!/定期積金口座/.test(account)&&n<0&&(/テイキツミキン|定期積金|シヨウキボ|小規模企業共済|NISA|iDeCo/i.test(text+' '+category)||/投資/.test(category));
    const siblings=pairs.get(`${r.occurred_on}:${Math.abs(n)}`)||[];
    const opposite=siblings.length===2&&siblings.some(p=>p.id!==r.id&&p.amount_yen===-n&&p.source_account!==r.source_account);
    const transfer=r.source_transfer===true||/振替|口座間/.test(category);
    const purpose=purposeBySourceId.get(r.id)||r.cash_purpose?.kind;
    let role,kind;
    if(purpose==='investment_transfer'&&n<0){role='本人確認済みの投資口座への入金';kind='investment_transfers';}
    else if(marketplace)role='通販の商品明細（決済側に集約・照合候補）';
    else if(investmentAccount)role='投資口座内の取引（銀行・現金の増減とは別）';
    else if(credit)role='カード利用明細（銀行の引落時に集計）';
    else if(purpose==='loan'&&n<0){role='確認済みローン返済';kind='cost';}
    else if(purpose==='savings'&&n<0||saving){role='積立支払';kind='savings';}
    else if(settlement){role='カード引落支払';kind='cost';}
    else if(purpose==='cost'&&n<0&&r.included_in_total){role='照合済みの店舗支払';kind='cost';}
    else if(n>0&&r.included_in_total&&(purpose==='investment_receipt'||classifyInvestmentReceipt(r))){role='投資の受取（生活費の収入へ含めない）';kind='investment_receipts';}
    else if(transfer||opposite&&siblings.some(p=>/振替|口座間/.test(p.category||''))){role='銀行・現金の振替（消費支出とは別）';if(['bank','cash'].includes(r.cash_account_type)&&['moneytree-mcp','moneyforward-direct'].includes(r.source))kind='transfer';}
    else if(!r.included_in_total)role='計算対象外（除外）';
    else if(n>0&&receiptIds.has(r.id))role='取引先入金（売上入金欄に計上）';
    else if(n>0){role='その他の実入金（税務上の売上と分離）';kind='other';}
    else if(/所得税|住民税|市県民税|消費税|個人事業税/.test(category+' '+text)){role='実際の税金納付（対象年度は未照合）';kind='tax_payments';}
    else if(n<0){role='生活・事業の実支払';kind='cost';}
    else role='金額なし';
    const row={source_id:r.id,date:r.occurred_on,account:r.source_account,label:r.description,amount:n,role};
    evidence.push(row);
    if(kind)events.push({key:'source-cash-'+r.id,date:r.occurred_on,amount:n,account:r.source_account,label:r.description,kind,source_id:r.id});
  }
  return {events,evidence};
}

// Summary cells are an explicit caller mapping, never B/C row conventions.
export function excelComparison(sheet,{cells:map}={}){
 const source=new Map(sheet.cells.map(c=>[c.cell,c])),keys=['monthly_net_sales','monthly_vat','monthly_withholding','monthly_spending','monthly_saving','monthly_old_tax','monthly_free'];
 if(map&&Object.values(map).some(c=>typeof c!=='string'||!/^[A-Z]+[1-9]\d*$/.test(c)))throw Error('比較用のセル対応を確認してください');
 const values=Object.fromEntries(keys.map(k=>[k,map&&typeof source.get(map[k])?.value==='number'?source.get(map[k]).value:null]));
 return {sheet:sheet.name,actual_year:sheet.actual_year,...values,supported:!!map,free_formula:map?source.get(map.monthly_free)?.formula??null:null,rows:[],reason:map?'指定したセルの保存値を参照':'比較用のセル対応が未設定。配置から売上や支出を推測しません'};
}
