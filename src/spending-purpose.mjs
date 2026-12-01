const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
export function explicitFoodProduct(text){
  const s=norm(text);if(/ペット|犬用|猫用|医薬|サプリ|ビタミン/.test(s))return null;
  if(/パルスイート/.test(s))return {type:'food:groceries',basis:'明細の商品名：パルスイート（料理用甘味料）',reference:{label:'味の素：パルスイートの商品説明',url:'https://www.ajinomoto.co.jp/products/detail/?ProductName=palsweet_1'}};
  return null;
}
export function isBankFee(text,categories=''){return /振込手数料|銀行手数料|atm手数料/.test(norm(categories))||/^(?:出金)?テ[スズ][ウー]リ[ヨョ][ウー]$/.test(norm(text))||/振込手数料|銀行手数料|atm手数料/.test(norm(text));}
