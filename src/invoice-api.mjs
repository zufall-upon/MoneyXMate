import {randomBytes,timingSafeEqual} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';

export const INVOICE_SCOPE='mfc/invoice/data.read';
const API='https://invoice.moneyforward.com/api/v3',AUTH='https://api.biz.moneyforward.com';
const routes={office:()=>'/office',partners:()=>'/partners',departments:p=>`/partners/${encodeURIComponent(p.id)}/departments`,items:()=>'/items',billings:()=>'/billings',billing:p=>`/billings/${encodeURIComponent(p.id)}`,billing_items:p=>`/billings/${encodeURIComponent(p.id)}/items`,quotes:()=>'/quotes',quote:p=>`/quotes/${encodeURIComponent(p.id)}`,quote_items:p=>`/quotes/${encodeURIComponent(p.id)}/items`,sent_histories:()=>'/sent_histories'};
const secret=value=>{if(typeof value!=='string'||!value.trim()||value.length>8000||/[\r\n]/.test(value))throw Error('接続情報を入力してください');return value.trim();};
export class InvoiceHttpError extends Error{constructor(status){super(`MF請求書API：HTTP ${status}${status===401||status===403?'（接続方式または請求書の参照権限を確認）':''}`);this.status=status;}}
const oauthCodes=new Set(['invalid_client','invalid_grant','invalid_request','unauthorized_client','unsupported_grant_type','invalid_scope','temporarily_unavailable','server_error','access_denied']);
function oauthError(stage,{status,code}={}){
  const detail=stage==='callback'?'接続リンクの期限切れ・再使用、または認可情報の不一致です。接続リンクを作り直してMFで許可してください':stage==='save'?'認可は完了しましたが、このPCへの接続情報の保存に失敗しました':stage==='office'?'トークン発行後、MF請求書の事業者確認に失敗しました。許可した事業者と請求書の参照権限を確認してください':code==='invalid_client'||status===401?'MFでの許可後、アプリの認証に失敗しました。Client ID・Client Secretが同じ連携用アプリの値か確認してください（認証方式はPOST・BASICを自動確認しました）':code==='invalid_grant'?'MFでの許可後、認可コードまたは更新トークンが拒否されました。接続リンクを作り直して、もう一度許可してください':code==='invalid_scope'?'請求書の読み取り権限が認められませんでした。MF側の参照権限を確認してください':'MFでの許可後、トークンを取得できませんでした。時間をおいて接続リンクからやり直してください';
  const error=Error(detail+(status?`（HTTP ${status}）`:''));error.safeOAuth=true;error.stage=stage;error.status=status;error.oauthCode=code;return error;
}
async function jsonResponse(response){
  if(!response.ok){await response.body?.cancel();throw new InvoiceHttpError(response.status);}
  if(!response.headers.get('content-type')?.includes('json')){await response.body?.cancel();throw Error('MFからJSON以外の応答が返りました。ログイン状態・API設定を確認してください');}
  return response.json();
}
export function invoiceConnection({fetchImpl=globalThis.fetch,callbackUrl,onOAuthChanged}={}){
  let credentials=null,token=null,refresh=null,expires=0,pending=null,office=null,lastError='',refreshing,oauthFailure=null;
  const postToken=async(parameters,client)=>{
    // Retry the other registered client-authentication method only when MF
    // explicitly rejects the client. Never reuse an accepted/expired code.
    for(const [attempt,method] of [client.method,client.method==='post'?'basic':'post'].entries()){
      const headers={'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body=new URLSearchParams(parameters);
      if(method==='basic')headers.Authorization='Basic '+Buffer.from(encodeURIComponent(client.id)+':'+encodeURIComponent(client.secret)).toString('base64');
      else{body.set('client_id',client.id);body.set('client_secret',client.secret);}
      const response=await fetchImpl(AUTH+'/token',{method:'POST',headers,body:body.toString(),redirect:'error',signal:AbortSignal.timeout(30_000)});
      if(response.ok){const data=await jsonResponse(response);client.method=method;return data;}
      const data=await response.json().catch(()=>null),code=oauthCodes.has(data?.error)?data.error:undefined;
      if(attempt===0&&response.status===401&&(!code||code==='invalid_client'))continue;
      throw oauthError('token',{status:response.status,code});
    }
  };
  const adopt=data=>{if(typeof data.access_token!=='string'||!data.access_token||data.token_type?.toLowerCase()!=='bearer'||!Number.isFinite(data.expires_in)||data.expires_in<=0)throw Error('認証応答の形式に未対応です');if(data.scope&&data.scope.split(' ').some(s=>s!==INVOICE_SCOPE))throw Error('請求書の参照専用以外のスコープが返りました');token=data.access_token;refresh=data.refresh_token||null;expires=Date.now()+Math.max(0,data.expires_in-45)*1000;};
  const saveOAuth=async()=>{if(onOAuthChanged&&credentials?.type==='oauth')await onOAuthChanged({type:'oauth',client_id:credentials.id,client_secret:credentials.secret,method:credentials.method,refresh_token:refresh});};
  async function obtainToken(force=false){
    if(!force&&token&&expires>Date.now())return token;if(!credentials)throw Error('MF請求書へ接続してください');
    if(refreshing)return refreshing;
    refreshing=(async()=>{
      if(credentials.type==='key')adopt(await jsonResponse(await fetchImpl(AUTH+'/auth/exchange',{method:'POST',headers:{Accept:'application/json',Authorization:'Bearer '+credentials.key},redirect:'error',signal:AbortSignal.timeout(30_000)})));
      else if(refresh){const prior=refresh;adopt(await postToken({grant_type:'refresh_token',refresh_token:refresh},credentials));refresh=refresh||prior;if(office)await saveOAuth();}else throw Error('接続の期限が切れました。もう一度認可してください');
      return token;
    })();try{return await refreshing;}finally{refreshing=null;}
  }
  async function read(kind,parameters={}){
    if(!Object.hasOwn(routes,kind))throw Error('参照専用の取得対象ではありません');
    if(parameters.id!=null&&(typeof parameters.id!=='string'||!parameters.id||parameters.id.length>200))throw Error('MFの識別番号を確認してください');
    const endpoint=routes[kind](parameters),url=new URL(API+endpoint);
    for(const key of ['page','per_page'])if(parameters[key]!=null)url.searchParams.set(key,String(parameters[key]));
    if(['range_key','from','to'].some(key=>parameters[key]!=null)){
      const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
      if(!['billings','quotes'].includes(kind)||parameters.range_key!=='updated_at'||!date(parameters.from)||!date(parameters.to)||parameters.from>parameters.to)throw Error('請求書・見積書の更新日範囲を確認してください');
      for(const key of ['range_key','from','to'])url.searchParams.set(key,parameters[key]);
    }
    let renewed=false;
    for(let attempt=0;;attempt++){
      const response=await fetchImpl(url.toString(),{method:'GET',headers:{Accept:'application/json',Authorization:'Bearer '+await obtainToken()},redirect:'error',signal:AbortSignal.timeout(45_000)});
      if(response.status===401&&!renewed&&credentials?.type==='oauth'&&refresh){await response.body?.cancel();await obtainToken(true);renewed=true;continue;}
      if([429,500,502,503,504].includes(response.status)&&attempt<2){const retry=Number(response.headers.get('retry-after'));await response.body?.cancel();if(retry>15)throw new InvoiceHttpError(response.status);await pause(retry>0?retry*1000:500*(attempt+1));continue;}
      if(!response.ok){await response.body?.cancel();throw new InvoiceHttpError(response.status);}
      if(!response.headers.get('content-type')?.includes('json')){await response.body?.cancel();throw Error('MF請求書からJSON以外の応答が返りました');}
      const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>20_000_000)throw Error('MFの応答が大きすぎます');
      let data;try{data=JSON.parse(bytes.toString('utf8'));}catch{throw Error('MFのJSONを読み取れません');}
      return {endpoint:url.pathname+url.search,bytes,data};
    }
  }
  async function connectKey(key){
    token=null;refresh=null;office=null;pending=null;oauthFailure=null;credentials={type:'key',key:secret(key)};lastError='';
    try{const result=await read('office');if(typeof result.data.id!=='string'||!result.data.id)throw Error('請求書の事業者を確認できません');office=result.data;return status();}catch(e){credentials=null;token=null;lastError=e.message;throw e;}
  }
  function beginOAuth({client_id,client_secret,method='post'}){
    if(!['post','basic'].includes(method))throw Error('認証方式を確認してください');
    const state=randomBytes(32).toString('base64url');pending={state,until:Date.now()+10*60_000,client:{type:'oauth',id:secret(client_id),secret:secret(client_secret),method}};
    lastError='';oauthFailure=null;const u=new URL(AUTH+'/authorize');u.search=new URLSearchParams({response_type:'code',client_id:pending.client.id,redirect_uri:callbackUrl,scope:INVOICE_SCOPE,state}).toString();return {url:u.toString(),redirect_uri:callbackUrl,scope:INVOICE_SCOPE};
  }
  async function finishOAuth(params){
    const task=pending,state=params.get('state')||'',stateBytes=Buffer.from(state);
    if(!task||task.until<Date.now()||stateBytes.length!==Buffer.byteLength(task.state)||!timingSafeEqual(stateBytes,Buffer.from(task.state)))throw oauthError('callback');pending=null;
    let stage='callback';
    try{
      if(params.get('error')||params.get('iss')&&params.get('iss')!==AUTH)throw oauthError(stage);
      const code=secret(params.get('code'));token=null;refresh=null;office=null;credentials=task.client;
      stage='token';adopt(await postToken({grant_type:'authorization_code',code,redirect_uri:callbackUrl},credentials));
      stage='office';const result=await read('office');if(!result.data.id)throw Error('事業者を確認できません');office=result.data;
      stage='save';await saveOAuth();lastError='';oauthFailure=null;return status();
    }catch(e){const safe=e.safeOAuth?e:oauthError(stage,{status:e.status});credentials=null;token=null;refresh=null;office=null;expires=0;lastError=safe.message;oauthFailure={stage:safe.stage,code:safe.oauthCode||null,http_status:safe.status||null};throw safe;}
  }
  async function restoreOAuth(value){token=null;office=null;expires=0;credentials={type:'oauth',id:secret(value.client_id),secret:secret(value.client_secret),method:value.method};if(!['post','basic'].includes(credentials.method))throw Error('認証方式を確認してください');refresh=secret(value.refresh_token);try{const result=await read('office');if(!result.data.id)throw Error('事業者を確認できません');office=result.data;await saveOAuth();lastError='';return status();}catch(e){credentials=null;token=null;refresh=null;lastError=e.message;throw e;}}
  function status(){return {connected:Boolean(office&&credentials),mode:credentials?.type||null,office:office?{id:office.id,name:office.name||''}:null,expires_at:expires?new Date(expires).toISOString():null,redirect_uri:callbackUrl,scope:INVOICE_SCOPE,error:lastError,oauth:{status:pending&&pending.until>Date.now()?'awaiting_approval':oauthFailure?'failed':office&&credentials?.type==='oauth'?'connected':'idle',expires_at:pending?new Date(pending.until).toISOString():null,method:credentials?.type==='oauth'?credentials.method:null,failure:oauthFailure}};}
  return {read,connectKey,beginOAuth,finishOAuth,restoreOAuth,status,pdf:url=>downloadInvoicePdf(url,{fetchImpl,getBearer:()=>obtainToken()}),forget(){credentials=null;token=null;refresh=null;pending=null;office=null;expires=0;lastError='';oauthFailure=null;},setError(message,failure){lastError=message;if(failure)oauthFailure=failure;},fetchImpl};
}

// Source URLs come only from the MF response. Bearer credentials are never sent
// to PDF storage hosts; redirects are validated separately on every hop.
export function allowedInvoicePdfUrl(value){
  let u;try{u=new URL(value);}catch{throw Error('PDF URLの形式が不正です');}
  const host=u.hostname.toLowerCase();if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443'||!['moneyforward.com','mfcloud.com','amazonaws.com','cloudfront.net'].some(d=>host===d||host.endsWith('.'+d)))throw Error('未確認のPDF配信先です。MFから手動保存したPDFで補完してください');return u;
}
export async function downloadInvoicePdf(url,{fetchImpl=globalThis.fetch,getBearer}={}){
  let current=allowedInvoicePdfUrl(url);
  for(let hops=0;hops<5;hops++){
    const headers={Accept:'application/pdf'};if(getBearer&&current.hostname==='invoice.moneyforward.com')headers.Authorization='Bearer '+await getBearer();
    const response=await fetchImpl(current.toString(),{method:'GET',headers,redirect:'manual',signal:AbortSignal.timeout(45_000)});
    if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');await response.body?.cancel();if(!location)throw Error('PDFの転送先がありません');current=allowedInvoicePdfUrl(new URL(location,current).toString());continue;}
    if(!response.ok){await response.body?.cancel();throw new InvoiceHttpError(response.status);}
    const chunks=[];let size=0;for await(const bytes of response.body){size+=bytes.length;if(size>32_000_000){await response.body.cancel().catch(()=>{});throw Error('PDFが32MBを超えています');}chunks.push(bytes);}
    const bytes=Buffer.concat(chunks);if(!bytes.subarray(0,1024).toString('latin1').includes('%PDF-'))throw Error('PDFではない応答です。手動保存で補完してください');return bytes;
  }throw Error('PDFの転送が多すぎます');
}
