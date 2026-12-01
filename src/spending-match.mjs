import {matchedMerchantPurpose} from './merchant-memo.mjs';
import {explicitFoodProduct} from './spending-purpose.mjs';
export const spendingNorm=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s/g,'').replace(/[ァィゥェォャュョッ]/g,c=>({'ァ':'ア','ィ':'イ','ゥ':'ウ','ェ':'エ','ォ':'オ','ャ':'ヤ','ュ':'ユ','ョ':'ヨ','ッ':'ツ'}[c]));
const chatworkHelp='https://help.chatwork.com/hc/ja/articles/203126664';
const rules=[
 [/定期積金|定期積立/,/定期積金|テイキツミキン/], [/nisa/i,/nisa/i], [/小規模企業共済/,/小規模企業共済|シヨウキボ/i],
 [/国民年金基金/,/国民年金基金|年金基金|ネンキンキキン/], [/^国民年金$/,/国民年金(?!基金)|コクミンネンキン(?!キキン)/],
 [/ideco/i,/ideco/i], [/健康保険/,/国保|コクホ|健康保険/], [/住宅ローン/,/住宅ローン/], [/家賃|住居費/,/家賃|住居費/], [/自動車ローン|車両ローン/,/自動車ローン|車両ローン/],
 [/ネット代|通信回線/,/ブロードバンド|ネット代|インターネット接続|ネット利用料/], [/携帯料金/,/携帯電話|スマートフォン|ドコモ|ソフトバンク|携帯料金|オプテージ/],
 [/電気代/,/電気料|電気代|電力(?:料金)?(?:[)）]|$)|デンリヨク(?:料金)?$/], [/ガス代/,/ガス料|ガス代|プロパン/], [/水道代/,/水道料|水道代|スイドウ/],
 [/自動車保険/,/自動車保険/], [/ガソリン・灯油/,/ガソリン|灯油|燃料費|eneos/i], [/車両整備/,/自動車整備|車検|車両整備/],
 [/県民共済/,/県民共済|ケンミンキヨウサ/], [/歯医者/,/歯科|歯医者/], [/食糧|食費/,/食料品|食品|食糧|食費|生協|セイキヨウ/],
 [/外食/,/外食|マクドナルド|かつぱ寿司|吉野家|ほつともつと|モスバーガー/], [/たばこ/,/たばこ|タバコ|喫煙/],
 [/宝くじ/,/宝くじ|ジヤンボ|toto/i], [/jnca/i,/jnca/i], [/浄化槽/,/浄化槽/], [/固定資産税/,/固定資産税|コテイシサン/], [/軽自動車税/,/軽自動車税|ケイジドウシヤ/],
 [/aws/i,/aws|amazonwebservices/i], [/adobe/i,/adobe|creativecloud/i], [/chatwork/i,/chatwork|株式会社kubell/i],
 [/radiko/i,/radiko/i], [/mf家計簿/i,/マネーフオワードme/i], [/mfクラウド/i,/マネーフオワード.*確定申告/]
];
export function matchSpendingItems(items,source,evidence){
  if(evidence?.purpose_override?.type==='unknown')return [];
  const generic=!!evidence?.generic_debit,tags=evidence?.semantic_tags||[],explicit=[source.description,evidence?.memo,...(evidence?.records||[]).filter(r=>!/^RT\s*[（(]?(ユウチ|ユウチョ)/i.test(r.description)).map(r=>r.description)].filter(Boolean).map(spendingNorm).join(' ');
  const merchant=matchedMerchantPurpose(evidence),trustedCategories=(evidence?.purchase_verified?spendingNorm((evidence.records||[]).filter(r=>r.role.includes('購入内容')).map(r=>r.category).join(' ')):merchant?spendingNorm(merchant.category):generic?'':spendingNorm([source.category,...(evidence?.records||[]).map(r=>r.category)].join(' '))).replace(/ガス[・/／]*灯油(?:代)?/g,'');
  const category=spendingNorm(source.category),semantic=tags.map(t=>spendingNorm(t.tag)).join(' '),result=[];
  for(const item of items){
    if(item.match_account&&item.match_account!==source.source_account)continue;
    const label=spendingNorm(item.label);let basis='';
    if(item.match_text?.trim()){if(spendingNorm(explicit+' '+trustedCategories).includes(spendingNorm(item.match_text)))basis='登録した摘要条件';}
    else{
      if(evidence?.pension_unresolved&&/国民年金|ideco/.test(label))continue;
      if(/ideco/.test(semantic)&&/国民年金/.test(label))continue;
      if(/国民年金基金/.test(semantic+' '+spendingNorm(evidence?.memo))&&label==='国民年金')continue;
      if(/携帯|スマート/.test(category)&&/ネット代|通信回線/.test(label))continue;
      const configuredFood=/食糧|食費/.test(label)&&evidence?.purpose_override?.type==='food:groceries';
      if(/外食/.test(trustedCategories)&&/食糧|食費/.test(label)&&!configuredFood)continue;
      const rule=rules.find(([p])=>p.test(label)),pattern=rule?.[1];
      if(configuredFood)basis=evidence.purpose_override.basis;
      else if(/食糧|食費/.test(label)&&explicitFoodProduct(explicit))basis=explicitFoodProduct(explicit).basis;
      else if(pattern?.test(semantic))basis=tags.find(t=>pattern.test(spendingNorm(t.tag)))?.basis||'MFに保存されたタグ';
      else if(pattern?.test(explicit))basis=evidence?.memo?'摘要・店舗メモ':'支払先・摘要';
      else if(pattern?.test(trustedCategories))basis=merchant?.basis||'取込元の分類';
      else if(/ガス代/.test(label)&&category==='ガス')basis='取込元の分類「ガス」';
      else if(/電気代/.test(label)&&category==='電気')basis='取込元の分類「電気」';
      else if(!rule&&label.length>=3&&explicit.includes(label))basis='予算項目名との一致';
      if(!basis&&generic&&evidence?.memo&&(!merchant||merchant.type==='food:groceries')&&/食糧|食費/.test(label)&&/食料|食品|食糧|米$/.test(spendingNorm(evidence.memo)))basis='照合済みの食品メモ';
    }
    if(basis)result.push({item,basis,rule_ids:basis.startsWith('MF')?tags.filter(t=>rules.find(([p])=>p.test(label))?.[1].test(spendingNorm(t.tag))).map(t=>t.rule_id):[],source_url:/chatwork/.test(label)&&/kubell/.test(explicit)?chatworkHelp:null});
  }
  return result;
}
