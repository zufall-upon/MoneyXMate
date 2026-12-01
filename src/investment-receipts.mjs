// Investment receipts are cash movements, never a living-income envelope.
// Keep the source and its meaning separate from portfolio valuation differences.
const norm=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
export function classifyInvestmentReceipt(source,evidence={}, {investmentAccount=false}={}){
  if(source.amount_yen<=0)return null;
  const text=norm([source.description,source.category,evidence.memo,...(evidence.records||[]).flatMap(r=>[r.category,r.description,r.memo])].join(' '));
  const confirmed=source.cash_purpose;if(confirmed?.kind==='investment_receipt')return {kind:['withdrawal','dividend','distribution','interest','redemption'].includes(confirmed.receipt_kind)?confirmed.receipt_kind:'withdrawal',label:'本人確認済みの投資受取',needs_review:false,reason:confirmed.basis+'。生活費の収入・追加予算には含めません'};
  const investmentTag=evidence.semantic_tags?.some(t=>/nisa|ideco|小規模企業共済|投資|証券/i.test(t.tag));
  const financial=/株式|投資信託|投信|有価証券|債券|etf|reit|証券|securities|mutualfund/.test(text);
  let kind,label,review=false;
  if(/配当金?|配当所得|dividends?/.test(text)){kind='dividend';label='配当金';}
  else if(/分配金|分配所得|cashdistribution/.test(text)||financial&&/distribution/.test(text)){kind='distribution';label='分配金';}
  else if(financial&&/利金|クーポン|coupon|interest/.test(text)){kind='interest';label='投資商品の利金';}
  else if(/投資信託受取金|投信購入取消|償還/.test(text)||financial&&/売却|換金|解約|受取|払戻|sale|redemption/.test(text)){kind='redemption';label='投資商品の売却・回収';}
  else if(investmentAccount||investmentTag||/配当|投資収入|運用収入|投資利益/.test(text)||financial&&/入金|振込|送金/.test(text)){kind='review';label='投資に関する受取（内訳要確認）';review=true;}
  else return null;
  return {kind,label,needs_review:review,reason:(review?'投資口座・取得元の投資分類から分離。元本回収・利益の内訳を確認':'原明細・照合済み購入内容の「'+label+'」の記載から分離')+'。生活費の収入・追加予算には含めません'};
}
export function investmentReceiptMap(db,sources,evidence=new Map()){
  const accountIds=new Set();
  const originalAccount=db.prepare('SELECT source_account FROM source_transactions WHERE id=?');
  const snapshot=db.prepare("SELECT payload_json FROM mcp_snapshots WHERE provider='moneytree' AND scope='accounts' AND method='show_accounts' ORDER BY id DESC LIMIT 1").get();
  if(snapshot){let p;try{p=JSON.parse(snapshot.payload_json);}catch{}for(const g of p?.accountGroups?.investments||[])for(const a of g.accounts||[])accountIds.add(String(a.id));}
  return new Map(sources.flatMap(s=>{const found=classifyInvestmentReceipt(s,evidence.get(s.id),{investmentAccount:s.source==='moneytree-mcp'&&s.amount_yen>0&&accountIds.has(originalAccount.get(s.id)?.source_account)});return found?[[s.id,{...found,source_id:s.id,date:s.occurred_on,label:evidence.get(s.id)?.display_label||s.description,original:s.description,account:s.account_display||s.source_account,amount_yen:s.amount_yen}]]:[];}));
}
