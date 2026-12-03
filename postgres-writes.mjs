import {operationsPlan} from './operations-writes.mjs';
import {communityPlan} from './community-writes.mjs';
import {engagementPlan} from './engagement-writes.mjs';
import {rotateSessionPlan,postPlan} from './core-writes.mjs';
// Isolated write rehearsal, not a public API. Use only a disposable synthetic PostgreSQL database.
import {poolConfig} from './postgres-runtime.mjs';
import {registerPlan,textMessagePlan,redeemPlan} from './account-writes.mjs';
import {resetPasswordPlan} from './session-writes.mjs';
import {socialPlan} from './social-writes.mjs';
import {setTimeout as delay} from 'node:timers/promises';
export function writeConfig(env=process.env){
 if(env.PG_WRITE_REHEARSAL!=='synthetic-only'||!env.PG_WRITE_REHEARSAL_URL)throw Error('Explicit synthetic-only write rehearsal configuration required.');
 const c=poolConfig({...env,PG_REHEARSAL_URL:env.PG_WRITE_REHEARSAL_URL});
 if(!/^platform_rehearsal_[a-z0-9_]+$/.test(c.database))throw Error('Use a dedicated platform_rehearsal_* database.');
 return {...c,application_name:'platform-synthetic-write-rehearsal',options:'-c default_transaction_read_only=on'};
}
export function createWriteRuntime(pool){
 async function attempt(input,kind){
  const client=await pool.connect();let discard=false;
  try{
   await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE');
   await client.query('SET LOCAL search_path TO pg_catalog, platform_rehearsal');
   await client.query("SET LOCAL lock_timeout TO '3s'");
   const check=await client.query("SELECT current_database() AS db, to_regclass('platform_rehearsal.users') IS NOT NULL AS ready, current_setting('transaction_read_only')='off' AS writable");
   const c=check.rows[0];if(!c?.ready||!c.writable||!/^platform_rehearsal_[a-z0-9_]+$/.test(c.db))throw Error('Dedicated writable rehearsal database required.');
   if(input.sessionDigest!==undefined){
    if(!/^sha256:[a-f0-9]{64}$/.test(input.sessionDigest)||!Number.isSafeInteger(input.actor))throw Object.assign(Error('Invalid session'),{status:401});
    const active=await client.query("SELECT u.email FROM platform_rehearsal.sessions s JOIN platform_rehearsal.users u ON u.id=s.user_id WHERE s.token=$1 AND s.user_id=$2 AND s.expires>$3 AND u.status='active'",[input.sessionDigest,input.actor,Date.now()]);
    if(active.rows.length!==1||!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(active.rows[0].email))throw Object.assign(Error('Session unavailable'),{status:401});
   }
   let plan;
   if(kind==='social'){
   if(!Number.isSafeInteger(input.actor)||!Number.isSafeInteger(input.target)||input.actor<1||input.target<1||input.actor===input.target)throw Error('Invalid synthetic IDs');
   // Explicitly refuse real email addresses; all writers in this rehearsal use the same serializable protocol.
   const fixture=await client.query("SELECT id,email FROM platform_rehearsal.users WHERE id IN ($1,$2) ORDER BY id FOR UPDATE",[input.actor,input.target]);
   if(fixture.rows.length!==2||fixture.rows.some(r=>!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(r.email)))throw Error('Only synthetic rehearsal accounts may be modified.');
   plan=socialPlan(input);
   }else {const build={register:registerPlan,message:textMessagePlan,redeem:redeemPlan,reset:resetPasswordPlan,session:rotateSessionPlan,post:postPlan,engagement:engagementPlan,community:communityPlan,operations:operationsPlan}[kind];if(!build)throw Error('Unknown rehearsal operation');plan=build({...input,syntheticOnly:true});}
   let next=plan.next();while(!next.done){const {sql,args}=next.value;let n=0;const pg=sql.replace(/\?/g,()=>'$'+(++n)).replace('updated=CURRENT_TIMESTAMP',"updated=to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')");const result=await client.query(pg,args);next=plan.next(result.rows);}
   await client.query('COMMIT');return next.value;
  }catch(e){try{await client.query('ROLLBACK')}catch{discard=true}throw e;}finally{client.release(discard);}
 }
 async function execute(input,kind){for(let i=0;;i++){try{return await attempt(input,kind)}catch(e){if(i>=2||!['40001','40P01'].includes(e.code))throw e;await delay(15*(i+1));}}}
 return {social:i=>execute(i,'social'),register:i=>execute(i,'register'),message:i=>execute(i,'message'),redeem:i=>execute(i,'redeem'),reset:i=>execute(i,'reset'),session:i=>execute(i,'session'),post:i=>execute(i,'post'),engagement:i=>execute(i,'engagement'),community:i=>execute(i,'community'),operations:i=>execute(i,'operations'),close:()=>pool.end()};
}
export async function connectWriteRehearsal(env=process.env){const config=writeConfig(env);let pg;try{pg=await import('pg')}catch{throw Error('Install pg in private rehearsal environment.');}const Pool=pg.Pool||pg.default.Pool;const pool=new Pool(config);pool.on('error',()=>console.error('Idle rehearsal connection failed.'));return createWriteRuntime(pool);}
