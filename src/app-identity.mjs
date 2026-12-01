import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
export const APP_NAME='MoneyXMate';
// Stable compatibility identifiers refer to existing installations, never UI branding.
export const LEGACY_APP_NAME='MoneyOwnMate';
export const isAppName=value=>value===APP_NAME||value===LEGACY_APP_NAME;
export const appEnv=(suffix,env=process.env)=>env['MONEYXMATE_'+suffix]||env['MONEYOWN_'+suffix];
export function defaultCredentialDirectory({env=process.env,home=os.homedir(),exists=fs.existsSync}={}){
 const explicit=appEnv('CREDENTIAL_DIR',env);if(explicit)return explicit;
 const local=env.LOCALAPPDATA||path.join(home,'AppData','Local'),current=path.join(local,APP_NAME,'credentials'),legacy=path.join(local,LEGACY_APP_NAME,'credentials');
 return !exists(current)&&exists(legacy)?legacy:current;
}
