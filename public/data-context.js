export function installDataContext(){
 const original=window.fetch.bind(window);
 const ready=original('/api/data-management/context').then(r=>{if(!r.ok)throw Error('使用する帳簿を確認できません');return r.json();});
 window.fetch=async(input,init)=>{
  const request=new Request(input instanceof Request?input:new URL(input,location.href),init),url=new URL(request.url);
  if(url.origin!==location.origin||!url.pathname.startsWith('/api/')||url.pathname.startsWith('/api/data-management')||url.pathname==='/api/health')return original(request);
  const context=await ready,headers=new Headers(request.headers);headers.set('X-MoneyXMate-Context',context.id);
  const response=await original(request,{headers});if(response.headers.get('x-moneyxmate-context-changed')==='1'){location.reload();throw Error('使用するデータが切り替わったため、画面を更新しています');}return response;
 };
 ready.then(async context=>{const settings=await original('/api/app-settings').then(r=>r.json());if(!settings.setup_complete&&!['/setup','/data-management','/bookkeeping-help'].includes(location.pathname)){location.replace('/setup');return;}document.body.dataset.contextMode=context.mode;if(context.mode!=='test'&&!settings.demo)return;const banner=document.createElement('div');banner.className='data-context-banner';banner.setAttribute('role','status');banner.innerHTML=(settings.demo?'架空データのデモ <span>外部連携は無効です</span>':'🧪 再取り込みテスト中 <span>元の帳簿は変更されません</span>')+' <a href="/data-management#test">元の帳簿に戻る</a>';document.querySelector('.app-workspace')?.prepend(banner);}).catch(()=>{});
}
