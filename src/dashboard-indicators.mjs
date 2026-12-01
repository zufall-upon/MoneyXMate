// Read-only household indicators over the dashboard's canonical, deduplicated
// consumption rows. No import classifications, budgets or journals are changed.
import {matchedMerchantPurpose} from './merchant-memo.mjs';
import {explicitFoodProduct,isBankFee} from './spending-purpose.mjs';
const sum=rows=>rows.reduce((n,r)=>n+r,0);
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const pct=(n,d)=>n==null||d==null||d<=0||n<0?null:Math.round(n/d*1000)/10;
const foodNames={groceries:'食料品',dining:'外食',other:'その他飲食'};
const services=[['openai','OpenAI / ChatGPT',/\bopenai\b|chatgpt/],['anthropic','Anthropic / Claude',/\banthropic\b|\bclaude\b/],['aws','AWS',/\baws(?:japan)?\b|amazon\s*web\s*services/],['gemini','Google Gemini',/google\s*gemini|google\s*ai/],['copilot','Microsoft Copilot',/copilot/],['cursor','Cursor',/\bcursor\b/],['adobe','Adobe',/\badobe\b/],['chatwork','Chatwork',/chatwork/]];
function categoryType(text){
  const t=norm(text);if(!t)return null;
  if(/事業経費|事業用|業務用/.test(t))return 'business';
  if(/ローン|借入|返済|税金|社会保障|保険料|年金|共済|投資|貯蓄|積立|寄付|寄附/.test(t))return 'excluded';
  if(/ペット|医薬|サプリ|ビタミン|喫煙|たばこ/.test(t))return 'household';
  if(/外食|飲食店|レストラン|カフェ/.test(t))return 'food:dining';
  if(/酒|飲料|飲み物/.test(t))return 'food:other';
  if(/食費|食料|食品|食糧/.test(t))return 'food:groceries';
  if(/日用品|衣服|被服|医療|ドラッグストア|薬|水道|電気|ガス|光熱|通信|電話|ネット代|携帯|パーソナルケア|趣味|娯楽|家具|家賃|住居費|住宅賃貸|交通|ガソリン|調理器具|シリコーンターナー|泡立て器/.test(t))return 'household';
  return null;
}
function itemType(item){
  const t=norm(item?.label);if(!t)return null;
  if(item.kind!=='expense'||/ローン|借入|返済|年金|保険|共済|税|寄付|寄附|宝くじ|ジャンボ|積金/.test(t))return 'excluded';
  return item.expense_pct===100?'business':categoryType(t);
}
function classify(row,item,source,e){
  const text=norm([row.original,row.label,source?.description,e?.memo].join(' ')),matched=itemType(item);
  if(isBankFee(row.original,(e?.records||[]).map(r=>r.category).join(' ')))return {type:'fee',basis:'取得原本の銀行手数料区分・摘要。食費ではないことは判別済み。家計・事業の配分は未指定'};
  if(e?.purpose_override)return {type:e.purpose_override.type,basis:e.purpose_override.basis};
  const confirmedBusiness=e?.semantic_tags?.find(t=>t.tag==='事業経費'&&t.journal_ids?.length);
  if(confirmedBusiness)return {type:'business',basis:confirmedBusiness.basis+' ／ 仕訳 #'+confirmedBusiness.journal_ids.join('・')};
  const product=explicitFoodProduct(text);if(product)return product;
  // A food budget/category must not turn pet food, supplements or tobacco into
  // human food. A known mixed basket still needs an itemized source to split it.
  const nonFood=/ペット|ドッグフード|キャットフード|犬用|猫用|医薬|ビタミン|サプリ|たばこ|タバコ|喫煙|ニコチン/.test(text);
  if(matched)return {type:nonFood&&matched.startsWith('food:')?'household':matched,basis:'予算項目との対応：'+item.label+' ／ '+row.basis,allocation:item.expense_pct};
  const records=e?.records||[],purchase=records.filter(r=>/購入内容/.test(r.role||''));
  if(e?.purchase_verified&&purchase.length){
    const types=[...new Set(purchase.map(r=>categoryType(r.category)||categoryType(r.description)).filter(Boolean))];
    if(types.length===1)return {type:nonFood&&types[0].startsWith('food:')?'household':types[0],basis:'照合済みの購入内容の分類：'+purchase.map(r=>r.category).join(' ／ ')};
    if(!types.length&&categoryType(source?.category)==='household')return {type:'household',basis:'購入内容の原本を照合済み。取得元の家計支出分類を維持'};
    return {type:'unknown',basis:'照合済みの購入内容の用途が一意に決まらない'};
  }
  const merchant=matchedMerchantPurpose(e);if(merchant)return {type:nonFood&&merchant.type.startsWith('food:')?'household':merchant.type,basis:merchant.basis};
  if(e?.usage_unconfirmed)return {type:'unknown',basis:'銀行の汎用デビット摘要だけでは購入用途を特定できない'};
  const raw=records.length?records:[{category:source?.category}],types=[...new Set(raw.map(r=>categoryType(r.category)).filter(Boolean))];
  // Differences within household consumption are harmless for the denominator,
  // but food vs non-food disagreement must not inflate the food numerator.
  if(types.length===1)return {type:nonFood&&types[0].startsWith('food:')?'household':types[0],basis:'取得原本の分類：'+raw.map(r=>r.category).filter(Boolean).join(' ／ ')};
  return {type:'unknown',basis:types.length>1?'取得元の用途分類が異なるため保留':'家計・事業・用途の分類待ち'};
}
export function dashboardIndicators(budget,input,sources=[],evidence=new Map()){
  const sourceMap=new Map(sources.map(s=>[s.id,s])),items=new Map((input.items||[]).map(i=>[i.key,i]));
  const rows=budget.expenses.map(r=>{
    const item=items.get(r.item_key),e=evidence.get(r.source_id),s=sourceMap.get(r.source_id),c=classify(r,item,s,e),amount=r.amount_yen;
    const allocation=c.allocation??item?.expense_pct,configured=Number.isFinite(allocation)&&allocation>=0&&allocation<=100,business=c.type==='business'?amount:['excluded','unknown','fee'].includes(c.type)?0:configured?Math.round(amount*allocation/100):0;
    const household=['household','food:groceries','food:dining','food:other'].includes(c.type)?amount-business:0;
    const serviceText=[r.original,s?.description,item?.label].join(' ').normalize('NFKC').toLowerCase(),service=services.find(([, ,re])=>re.test(serviceText));
    const base={...r,classification:c.type,classification_basis:c.basis,classification_reference:c.reference||null,household_yen:household,business_yen:business,excluded_yen:c.type==='excluded'?amount:0,unknown_yen:c.type==='unknown'?amount:0,known_nonfood_yen:c.type==='fee'?amount:0,food_kind:c.type.startsWith('food:')?c.type.slice(5):null,allocation_pct:configured?allocation:null,service_key:service?.[0]||null,service_label:service?.[1]||null};
    const components=s?.purchase_projection?.components||[],products=components.filter(p=>p.amount_yen<0),gross=sum(products.map(p=>-p.amount_yen));
    if(products.length<2||amount<0||gross<amount)return base;
    // Split only a verified basket. Shared discounts/points are apportioned by
    // item amount, preserving every yen; never call an entire mixed basket food.
    const lines=products.map(p=>{const exact=-p.amount_yen*amount/gross,food=explicitFoodProduct(p.description),type=food?.type||categoryType(p.category)||categoryType(p.description)||'unknown';return {...p,type,amount_yen:Math.floor(exact),remainder:exact-Math.floor(exact),reference:food?.reference};});
    let left=amount-sum(lines.map(p=>p.amount_yen));for(const p of [...lines].sort((a,b)=>b.remainder-a.remainder||a.source_id-b.source_id)){if(!left)break;p.amount_yen++;left--;}
    const split={household_yen:0,business_yen:0,excluded_yen:0,unknown_yen:0,known_nonfood_yen:0,food_parts_yen:{groceries:0,dining:0,other:0}};
    for(const p of lines){const biz=p.type==='business'?p.amount_yen:!['excluded','unknown'].includes(p.type)&&configured?Math.round(p.amount_yen*allocation/100):0;split.business_yen+=biz;if(p.type==='excluded')split.excluded_yen+=p.amount_yen;else if(p.type==='unknown')split.unknown_yen+=p.amount_yen;else if(p.type!=='business'){split.household_yen+=p.amount_yen-biz;if(p.type.startsWith('food:'))split.food_parts_yen[p.type.slice(5)]+=p.amount_yen-biz;}}
    return {...base,...split,classification:'mixed',food_kind:null,classification_reference:lines.find(p=>p.reference)?.reference||null,classification_basis:'自動照合した商品別の内訳で食費・非食費を分離'+(gross!==amount?'。値引き・充当は商品金額の比率で配分':''),component_breakdown:lines.map(p=>({source_id:p.source_id,label:p.description,amount_yen:p.amount_yen,type:p.type}))};
  });
  const foodParts=Object.entries(foodNames).map(([key,label])=>({key,label,amount_yen:sum(rows.map(r=>r.food_parts_yen?.[key]??(r.food_kind===key?r.household_yen:0)))}));
  const food=sum(foodParts.map(p=>p.amount_yen)),consumption=sum(rows.map(r=>r.household_yen)),unknown=sum(rows.map(r=>r.unknown_yen)),gross=sum(rows.map(r=>Math.max(0,r.amount_yen))),unknownGross=sum(rows.filter(r=>r.classification==='unknown').map(r=>Math.max(0,r.amount_yen)));
  const fixedParts=budget.parts.filter(p=>p.behavior==='fixed'),fixed=fixedParts.some(p=>p.budget_yen==null)?null:sum(fixedParts.map(p=>p.budget_yen));
  const serviceParts=services.map(([key,label])=>({key,label,amount_yen:sum(rows.filter(r=>r.service_key===key).map(r=>r.amount_yen)),count:rows.filter(r=>r.service_key===key).length})).filter(p=>p.count).sort((a,b)=>b.amount_yen-a.amount_yen);
  return {schema_version:1,month:budget.month,as_of:budget.as_of,rows,
    food:{amount_yen:food,parts:foodParts,daily_yen:budget.days_elapsed?Math.round(food/budget.days_elapsed):null},
    fees:{amount_yen:sum(rows.map(r=>r.known_nonfood_yen)),scope:'家計・事業の配分は未指定'},
    engel:{percent:food<=consumption?pct(food,consumption):null,food_yen:food,consumption_yen:consumption,unknown_yen:unknown,unknown_gross_yen:unknownGross,unknown_count:rows.filter(r=>r.classification==='unknown').length,business_yen:sum(rows.map(r=>r.business_yen)),excluded_yen:sum(rows.map(r=>r.excluded_yen)),coverage_percent:pct(gross-unknownGross,gross),is_reference:true},
    fixed:{percent:pct(fixed,budget.budget_yen),budget_yen:fixed,total_yen:budget.budget_yen},
    services:{amount_yen:sum(serviceParts.map(p=>p.amount_yen)),parts:serviceParts},
    progress:{budget_percent:pct(budget.spent_yen,budget.budget_yen),elapsed_percent:pct(budget.days_elapsed,budget.days_elapsed+budget.days_remaining)}};
}
