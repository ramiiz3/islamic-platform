// Shared v1 launch controls for the isolated asynchronous web candidate.
// Call mutating methods inside the same serializable transaction as the operation.
import {fingerprint,matchingStep} from './security.mjs';
import {opsPolicy,monthStart} from './infrastructure.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};
export function launchControls(db,{secret=null,clock=Date.now,registrationMode='closed',MiB=1048576}={}){
 const one=async(sql,...args)=>db.prepare(sql).get(...args);
 const run=async(sql,...args)=>db.prepare(sql).run(...args);
 const setting=async key=>(await one('SELECT value FROM settings WHERE key=?',key))?.value;
 const set=async(key,value)=>run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,value);
 async function initialize(){await db.transaction(async()=>{
  const previous=await setting('owner_mfa_fingerprint');
  if(previous&&!secret)throw Error('Owner MFA is configured. Restore OWNER_TOTP_SECRET before starting.');
  if(secret&&previous!==fingerprint(secret)){
   if(!await one("SELECT id FROM users WHERE role='owner' AND status='active'"))throw Error('Create the owner account before enabling MFA.');
   await run("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='owner')");
   await run("DELETE FROM kids_sessions WHERE profile IN (SELECT id FROM kids_profiles WHERE parent IN (SELECT id FROM users WHERE role='owner'))");
   await set('owner_mfa_fingerprint',fingerprint(secret));await set('owner_mfa_step','-1');
  }
 });}
 async function consumeOwnerCode(user,code){if(user.role!=='owner')return;
  const previous=await setting('owner_mfa_fingerprint');
  if(previous&&(!secret||fingerprint(secret)!==previous))fail(503,'Owner authenticator configuration changed.');
  if(!secret)return;
  if(!previous)fail(503,'Owner authenticator not initialized.');
  const last=Number(await setting('owner_mfa_step')??-1);
  const step=matchingStep(secret,code,clock(),last);if(step===null)fail(401,'Enter a fresh authenticator code.');
  // Compare-and-set, in the session transaction: one accepted use even under contention.
  const changed=await run('UPDATE settings SET value=? WHERE key=? AND value=?',String(step),'owner_mfa_step',String(last));
  if(changed.changes!==1)fail(401,'Enter a fresh authenticator code.');
 }
 async function policy(){const rows=await db.prepare("SELECT key,value FROM settings WHERE key IN ('ops_monthly_mb','ops_upload_pause','ops_registration_pause')").all();const values=new Map(rows.map(x=>[x.key,x.value]));return opsPolicy(k=>values.get(k));}
 async function registrationOpen(){return registrationMode==='open'&&!(await policy()).registrationPaused;}
 async function requireRegistration(){if(!await registrationOpen())fail(403,'Registration is temporarily closed.');}
 async function monthUsage(){return (await one('SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE created>=?',monthStart(clock()))).n;}
 async function requireUpload(size=0){const p=await policy();if(p.uploadsPaused)fail(503,'Media uploads are temporarily paused.');if(size>0&&await monthUsage()+size>p.monthlyMB*MiB)fail(429,'Monthly platform upload allowance reached.');}
 async function updatePolicy(input){if(typeof input.uploadsPaused!=='boolean'||typeof input.registrationPaused!=='boolean'||!Number.isSafeInteger(input.monthlyMB)||input.monthlyMB<1||input.monthlyMB>102400)fail(400,'Invalid infrastructure policy. Monthly budget must be 1–102400 MiB.');
  await set('ops_upload_pause',input.uploadsPaused?'1':'0');await set('ops_registration_pause',input.registrationPaused?'1':'0');await set('ops_monthly_mb',String(input.monthlyMB));}
 return {initialize,consumeOwnerCode,policy,registrationOpen,requireRegistration,monthUsage,requireUpload,updatePolicy};
}
