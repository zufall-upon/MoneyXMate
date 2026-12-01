import {inflateRawSync} from 'node:zlib';
import path from 'node:path';

// Small, read-only OOXML reader. The original ZIP is retained; formulas are never executed.
const xml=s=>String(s).replace(/&#x([0-9a-f]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi,(_,h,d,n)=>h||d?String.fromCodePoint(parseInt(h||d,h?16:10)):({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[n]));
const attrs=s=>Object.fromEntries([...s.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)].map(m=>[m[1],xml(m[2])]));
const textNodes=s=>[...s.replace(/<rPh\b[\s\S]*?<\/rPh>/g,'').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m=>xml(m[1])).join('');
function translateFormula(formula,from,to){
  const position=cell=>{const [,col,row]=cell.match(/^([A-Z]+)(\d+)$/);return [col.split('').reduce((n,c)=>n*26+c.charCodeAt(0)-64,0),Number(row)];};
  const a=position(from),b=position(to);
  return formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/g).map((part,i)=>i%2?part:part.replace(/(?<![A-Za-z0-9_])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(!])/g,(all,ac,col,ar,row)=>{
    const c=col.split('').reduce((n,v)=>n*26+v.charCodeAt(0)-64,0)+(ac?0:b[0]-a[0]),r=Number(row)+(ar?0:b[1]-a[1]);if(c<1||c>16384||r<1||r>1048576)return '#REF!';let n=c,label='';while(n){n--;label=String.fromCharCode(65+n%26)+label;n=Math.floor(n/26);}return ac+label+ar+r;
  })).join('');
}
export function readPlannerXlsx(bytes){
  if(bytes.length>10_000_000)throw new Error('Excelは10MB以内にしてください');
  const files=new Map();let end=-1,total=0;
  for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--)if(bytes.readUInt32LE(p)===0x06054b50){end=p;break;}
  if(end<0)throw new Error('Excel形式を確認してください');
  const count=bytes.readUInt16LE(end+10);let p=bytes.readUInt32LE(end+16);
  if(count>2000)throw new Error('Excel内のファイル数が多すぎます');
  for(let i=0;i<count;i++){
    if(bytes.readUInt32LE(p)!==0x02014b50)throw new Error('Excelの圧縮形式を確認してください');
    const flags=bytes.readUInt16LE(p+8),method=bytes.readUInt16LE(p+10),size=bytes.readUInt32LE(p+20),expanded=bytes.readUInt32LE(p+24),nl=bytes.readUInt16LE(p+28),el=bytes.readUInt16LE(p+30),cl=bytes.readUInt16LE(p+32),offset=bytes.readUInt32LE(p+42);
    const name=bytes.subarray(p+46,p+46+nl).toString('utf8');p+=46+nl+el+cl;
    total+=expanded;if(flags&1||expanded>12_000_000||total>40_000_000)throw new Error('暗号化・大きすぎるExcelは取り込めません');
    if(!name.endsWith('.xml')&&!name.endsWith('.rels'))continue;
    if(files.has(name)||bytes.readUInt32LE(offset)!==0x04034b50)throw new Error('Excel内の項目が不正です');
    const start=offset+30+bytes.readUInt16LE(offset+26)+bytes.readUInt16LE(offset+28);
    const data=bytes.subarray(start,start+size);
    const value=method===0?data:method===8?inflateRawSync(data,{maxOutputLength:12_000_000}):null;
    if(!value||value.length!==expanded)throw new Error('Excelを展開できませんでした');
    const source=value.toString('utf8');if(/<!DOCTYPE|<!ENTITY/i.test(source))throw new Error('外部定義のあるExcelには対応していません');
    files.set(name,source.replace(/\r\n?/g,'\n'));
  }
  const book=files.get('xl/workbook.xml'),rels=files.get('xl/_rels/workbook.xml.rels');
  if(!book||!rels)throw new Error('Excelブックが見つかりません');
  const targets=new Map([...rels.matchAll(/<Relationship\b([^>]+)\/?\s*>/g)].map(m=>{const a=attrs(m[1]);return [a.Id,a.TargetMode==='External'?null:a.Target];}));
  const strings=[...(files.get('xl/sharedStrings.xml')||'').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m=>textNodes(m[1]));
  const sheets=[];
  for(const match of book.matchAll(/<sheet\b([^>]+)\/?\s*>/g)){
    const a=attrs(match[1]),target=targets.get(a['r:id']);if(!target)throw new Error('シート参照が不正です');
    const file=target.startsWith('/')?target.slice(1):path.posix.normalize('xl/'+target);
    const sheet=files.get(file);if(!sheet)throw new Error('シートを読み取れませんでした');
    const cells=[],shared=new Map();
    for(const m of sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
      const c=attrs(m[1]),body=m[2]||'',raw=body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1],formulaTag=body.match(/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/),formula=formulaTag?.[2],formulaAttrs=formulaTag?attrs(formulaTag[1]):{};
      if(formulaAttrs.t==='shared'&&formula!=null)shared.set(formulaAttrs.si,{formula:xml(formula),cell:c.r});
      let value=raw==null?null:xml(raw);
      if(c.t==='s')value=strings[Number(raw)]??null;
      else if(c.t==='inlineStr')value=textNodes(body);
      else if(c.t==='b')value=raw==='1';
      else if(raw!=null&&(!c.t||c.t==='n')){value=Number(raw);if(!Number.isFinite(value))throw new Error('Excelの数値に読み取れない値があります');}
      if(value!==null||formulaTag)cells.push({cell:c.r,type:c.t||'n',style:c.s??null,value,formula:formula==null?null:xml(formula),...(Object.keys(formulaAttrs).length?{formula_attributes:formulaAttrs}:{} )});
    }
    for(const cell of cells)if(cell.formula_attributes?.t==='shared'&&cell.formula==null){const anchor=shared.get(cell.formula_attributes.si);if(!anchor)throw new Error('共有数式の参照がありません');cell.formula=translateFormula(anchor.formula,anchor.cell,cell.cell);cell.formula_expanded=true;}
    sheets.push({name:a.name,index:sheets.length,cells,actual_year:null});
  }
  if(!sheets.length||sheets.length>100)throw new Error('シート数を確認してください');
  return sheets;
}

// Only the documented header-based budget table can become financial inputs.
// Arbitrary legacy spreadsheets remain preserved and viewable, never guessed.
export function defaultsFromSheet(sheet){
 const rows=new Map();for(const c of sheet.cells){const m=/^([A-Z]+)([1-9]\d*)$/.exec(c.cell);if(!m)throw Error('Excelのセル参照を確認してください');const n=Number(m[2]);if(!rows.has(n))rows.set(n,new Map());rows.get(n).set(m[1],c);}
 const headers=[...rows].filter(([,r])=>['区分','項目','月平均予算','事業割合','支払月','支払日'].every(h=>[...r.values()].some(c=>c.value===h)));
 if(headers.length!==1)throw Error('予算へ変換する列を確認できません。「区分・項目・月平均予算・事業割合・支払月・支払日」の見出しが各1列ある表を使用してください。元のExcelは閲覧できます');
 const [headerRow,h]=headers[0],columns=new Map();for(const [col,c] of h){if(typeof c.value!=='string'||!c.value)continue;if(columns.has(c.value))throw Error('Excelの見出しが重複しています');columns.set(c.value,col);}
 const kinds={'支出':'expense','積立':'saving','家族入金':'family','税金':'tax','振替':'transfer'},items=[];
 for(const [n,r]of [...rows].sort((a,b)=>a[0]-b[0])){if(n<=headerRow)continue;const get=k=>r.get(columns.get(k))?.value,label=get('項目');if(label==null||label==='')continue;if(typeof label!=='string'||!label.trim())throw Error('Excelの項目名を確認してください');
  const kind=kinds[get('区分')],amount=get('月平均予算'),pct=get('事業割合');if(!kind||typeof amount!=='number'||!Number.isFinite(amount)||amount<0||typeof pct!=='number'||pct<0||pct>100)throw Error(n+'行の区分・月平均予算・事業割合を確認してください');
  const value=get('支払月'),months=value==null||value===''?[]:value==='毎月'?Array.from({length:12},(_,i)=>i+1):String(value).replaceAll('月','').split(/[,、・\s]+/).map(Number);
  if(months.some(m=>!Number.isInteger(m)||m<1||m>12)||new Set(months).size!==months.length)throw Error(n+'行の支払月を確認してください');
  const day=get('支払日')===''?null:get('支払日')??null,lag=get('支払月のずらし')??0;if(day!=null&&(!Number.isInteger(day)||day<1||day>31)||!Number.isInteger(lag)||lag<0||lag>12)throw Error(n+'行の支払日を確認してください');
  const deduction=get('控除区分')||'なし',deduction_kind={'なし':'none','社会保険料':'social','小規模企業共済等':'small'}[deduction];if(!deduction_kind)throw Error(n+'行の控除区分を確認してください');
  items.push({key:'excel-'+n,label:label.trim(),monthly_yen:Math.round(amount),original_monthly_yen:amount,kind,expense_pct:pct,deduction_kind,account:String(get('口座')||''),payment:'',months,day,lag,note:String(get('メモ')||''),reason:'見出しに従って変換した予算。支払条件を確認',confirmed:false,source_sheet:sheet.name,source_cell:columns.get('月平均予算')+n,actual_months:{},match_text:'',match_account:''});
 }
 if(!items.length)throw Error('変換できる予算行がありません');return {items,sales:[],sheet:sheet.name};
}
