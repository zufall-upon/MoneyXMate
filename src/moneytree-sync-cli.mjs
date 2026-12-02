import {isAppName} from './app-identity.mjs';
import path from 'node:path';import {fileURLToPath} from 'node:url';import {randomUUID} from 'node:crypto';
const base='http://127.0.0.1:4317',workspace=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
try{
 const trigger=process.argv[2]||'scheduled';if(!['manual','scheduled'].includes(trigger))throw Error('manual または scheduled を指定してください');
 const read=async(url,init)=>{for(let attempt=0;attempt<2;attempt++){try{const r=await fetch(base+url,{signal:AbortSignal.timeout(60000),...init}),data=await r.json();if(!r.ok&&r.status!==409)throw Error(data.error||'MoneyXMateに接続できません');return data;}catch(error){if(attempt===1||!['TypeError','TimeoutError','AbortError'].includes(error.name))throw error;await new Promise(r=>setTimeout(r,250));}}};
 const health=await read('/api/health');if(!isAppName(health.app)||path.resolve(health.workspace).toLowerCase()!==workspace.toLowerCase())throw Error('MoneyXMateの保存先が想定と異なります');
 const first=await read('/api/moneytree-sync/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_key:'scheduled-'+randomUUID(),trigger})});
 if(first.job?.status==='needs_setup'){console.log(first.job.error||first.job.stage);process.exit(0);}
 const id=first.job?.id;if(!Number.isSafeInteger(id))throw Error('取得の依頼を確認できません');let job=first.job;
 for(const end=Date.now()+330000;job.status==='running'&&Date.now()<end;){await new Promise(r=>setTimeout(r,1200));job=(await read('/api/moneytree-sync?id='+id)).job;}
 if(job.status==='needs_setup'){console.log(job.error||job.stage);process.exit(0);}
 if(job.status!=='complete')throw Error(job.error||'Moneytreeの取得を完了できませんでした。アプリの取得結果を確認してください');
 if(job.report.verification?.error_count>0||job.report.verification?.status==='failed')throw Error('自動検算に不一致があります。アプリの取得結果を確認してください');
 console.log(JSON.stringify({status:'complete',run_id:id,from:job.from_date,to:job.to_date,received:job.report.received,inserted:job.report.inserted,duplicates:job.report.duplicates,verification_errors:job.report.verification?.error_count,verification_attention:job.report.verification?.issue_count}));
}catch(error){console.error(error.message);process.exitCode=1;}
