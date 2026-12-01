// A provider's formal account type or a saved binding precedes display names.
export function cashAccountKind(row){
 if(['bank','cash','credit','debit','investment','marketplace'].includes(row.cash_account_type))return row.cash_account_type;
 const label=String(row.source_account_label||row.source_account||'').normalize('NFKC');
 if(/Amazon\.co\.jp|楽天市場|Yahoo!ショッピング|ASKUL/i.test(label))return 'marketplace';
 if(/デビット|debit/i.test(label))return 'debit';
 if(/カード|CARDBiz|VISA|JCB/i.test(label))return 'credit';
 if(/証券|投資信託|確定拠出|defined_contribution|brokerage/i.test(label))return 'investment';
 if(/現金|財布|wallet/i.test(label))return 'cash';
 return 'bank'; // Legacy input with no provider type: an explicit compatibility fallback.
}

export function isCardSettlement(row){
 if(row.amount_yen>=0||['credit','marketplace','investment'].includes(cashAccountKind(row)))return false;
 const category=String(row.category||'').normalize('NFKC'),text=String(row.description||'').normalize('NFKC').replace(/\s/g,'');
 return /カード.*返済|カード.*引落|カード.*引き落とし/.test(category)||/カード(?:ご?利用代金|支払|代金|引落|引き落)|(?:^自払|^振替支払).*(?:カード|card)$|^[a-z0-9・.ーｰ]+カ[ーｰ]?ド$/i.test(text);
}
