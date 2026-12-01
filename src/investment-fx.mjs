import {createHash} from 'node:crypto';
export const ECB_URL='https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';
export const ECB_REFERENCE='https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html';
export const jstDay=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).format(value||new Date());
const dayValid=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function parseEcbRates(xml,today=jstDay()){
  if(typeof xml!=='string'||xml.length>1000000||/<!DOCTYPE|<!ENTITY/i.test(xml)||!xml.includes('European Central Bank'))throw Error('為替の取得原本を確認できません');
  const rates=[],seen=new Set();
  for(const block of xml.matchAll(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g)){
    const date=block[1];if(!dayValid(date)||date>today||seen.has(date))throw Error('為替の公表日が不正です');seen.add(date);
    const currencies={};for(const match of block[2].matchAll(/<Cube\s+([^>]+)\/>/g)){
      const attrs=Object.fromEntries([...match[1].matchAll(/([a-z]+)=['"]([^'"]+)['"]/g)].map(m=>[m[1],m[2]]));
      if(!['USD','JPY'].includes(attrs.currency))continue;
      if(currencies[attrs.currency]!=null||!/^\d+(?:\.\d+)?$/.test(attrs.rate))throw Error('為替の通貨・数値が不正です');
      const n=Number(attrs.rate);if(!Number.isFinite(n)||n<=0||n>100000)throw Error('為替の数値が不正です');currencies[attrs.currency]=n;
    }
    if(!currencies.USD||!currencies.JPY)throw Error('同じ公表日のUSD・JPYレートがありません');
    rates.push({date,usd_per_eur:currencies.USD,jpy_per_eur:currencies.JPY,jpy_per_usd:currencies.JPY/currencies.USD});
  }
  if(!rates.length)throw Error('USD/JPYの公表レートがありません');
  return rates.sort((a,b)=>a.date.localeCompare(b.date));
}
export function cachedFxRates(db){
  const dates=new Map();for(const s of db.prepare("SELECT id,payload_json,retrieved_at FROM mcp_snapshots WHERE provider='ecb' AND scope='foreign-exchange' AND method='eurofxref_hist_90d' ORDER BY id").all()){
    try{const p=JSON.parse(s.payload_json);if(p.source_url!==ECB_URL)continue;for(const r of parseEcbRates(p.xml))dates.set(r.date,{...r,snapshot_id:s.id,retrieved_at:s.retrieved_at});}catch{}
  }
  return [...dates.values()].sort((a,b)=>a.date.localeCompare(b.date));
}
export function fxForDay(rates,day){
  const rate=rates.filter(r=>r.date<=day).at(-1);if(!rate)return null;
  const age=Math.round((Date.parse(day+'T00:00:00Z')-Date.parse(rate.date+'T00:00:00Z'))/86400000);
  return age<=7?{...rate,age_days:age,stale:age>4}:null;
}
export function storeEcbRates(db,xml,today=jstDay()){
  const rates=parseEcbRates(xml,today),payload={source_url:ECB_URL,reference_url:ECB_REFERENCE,xml},raw=JSON.stringify(payload),sha=createHash('sha256').update(raw).digest('hex');
  const result=db.prepare("INSERT INTO mcp_snapshots(provider,scope,method,request_json,payload_json,sha256) VALUES('ecb','foreign-exchange','eurofxref_hist_90d',?,?,?) ON CONFLICT(provider,scope,method,request_json,sha256) DO NOTHING").run(JSON.stringify({url:ECB_URL}),raw,sha);
  return {stored:Number(result.changes),date:rates.at(-1).date,days:rates.length};
}
export function fxController(db,{fetcher=fetch,now=()=>new Date()}={}){
  let pending=null,lastChecked=0,lastResult=null;
  const latest=db.prepare("SELECT MAX(retrieved_at) time FROM mcp_snapshots WHERE provider='ecb' AND scope='foreign-exchange'").get();if(latest?.time)lastChecked=Date.parse(latest.time.replace(' ','T')+'Z');
  const refresh=async function({force=false}={}){
    if(pending)return pending;
    if(!force&&+now()-lastChecked<6*3600000)return lastResult||{cached:true,date:cachedFxRates(db).at(-1)?.date||null};
    pending=(async()=>{try{
      const response=await fetcher(ECB_URL,{signal:AbortSignal.timeout(10000),redirect:'error',headers:{accept:'application/xml,text/xml'}});
      if(!response.ok)throw Error('公表レートの取得先が応答しませんでした');
      const reader=response.body?.getReader();if(!reader)throw Error('為替データがありません');const chunks=[];let size=0;
      for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1000000){await reader.cancel();throw Error('為替データが大きすぎます');}chunks.push(value);}
      const xml=Buffer.concat(chunks).toString('utf8'),result=storeEcbRates(db,xml,jstDay(now()));return lastResult={...result,cached:false,error:null};
    }catch{return lastResult={cached:true,error:'為替を更新できませんでした。保存済みの公表日を確認してください。',date:cachedFxRates(db).at(-1)?.date||null};}
    finally{lastChecked=+now();pending=null;}})();return pending;
  };refresh.isRunning=()=>!!pending;return refresh;
}
