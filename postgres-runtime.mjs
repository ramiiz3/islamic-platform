import {feedQuery,feedPage,normalizePgFeed} from './feed-query.mjs';
// Isolated read-only PostgreSQL runtime. Never connects the live web app to a rehearsal database.
import {readFileSync} from 'node:fs';
import {peopleQuery,friendsQuery} from './social-queries.mjs';
export function poolConfig(env=process.env){
 let url;try{url=new URL(env.PG_REHEARSAL_URL||'')}catch{throw Error('Set PG_REHEARSAL_URL for a dedicated test database.');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||!url.password||!url.pathname.slice(1)||url.search||url.hash)throw Error('Use a PostgreSQL test URL without query parameters or fragments.');
 const max=Number(env.PG_REHEARSAL_POOL_SIZE||4);if(!Number.isSafeInteger(max)||max<1||max>12)throw Error('Pool size must be 1–12.');
 if(env.NODE_TLS_REJECT_UNAUTHORIZED==='0')throw Error('TLS certificate verification must remain enabled.');
 const hostname=url.hostname.replace(/^\[|\]$/g,'');
 return {host:hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,...(env.PG_REHEARSAL_CA_FILE?{ca:readFileSync(env.PG_REHEARSAL_CA_FILE,'utf8')}:{})},max,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:10000,idle_in_transaction_session_timeout:15000,application_name:'platform-rehearsal-readonly',options:'-c default_transaction_read_only=on'};
}
function safeInt(v){const n=Number(v);if(!Number.isSafeInteger(n))throw Error('Database integer exceeds safe JavaScript range.');return n}
export function createReadRuntime(pool){
 async function snapshot(fn){const client=await pool.connect();let discard=false;try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query('SET LOCAL search_path TO pg_catalog, platform_rehearsal');
  // Ensure actual imported schema exists; never fall back to public tables.
  const check=await client.query("SELECT to_regclass('platform_rehearsal.users') IS NOT NULL AS ready, current_setting('transaction_read_only')='on' AS readonly");
  if(!check.rows[0]?.ready||!check.rows[0]?.readonly)throw Error('Private rehearsal schema or read-only transaction unavailable.');
  const result=await fn(client);await client.query('COMMIT');return result;
 }catch(e){try{await client.query('ROLLBACK')}catch{discard=true}throw e}finally{client.release(discard)}}
 async function list(client,id,search){
  const people=peopleQuery(id,search,'postgres'),friends=friendsQuery(id,'postgres');
  const a=await client.query(people.sql,people.args),b=await client.query(friends.sql,friends.args);
  const normalize=(row)=>({...row,id:safeInt(row.id),...(row.sender===undefined?{}:{sender:safeInt(row.sender)})});
  return {people:a.rows.map(normalize),friends:b.rows.map(normalize)};
 }
 async function memberList(id,search=''){return snapshot(async client=>{
  const r=await client.query("SELECT 1 FROM platform_rehearsal.users WHERE id=$1 AND status='active'",[id]);if(!r.rowCount)throw Error('Active rehearsal member not found.');return list(client,id,search);
 })}
 async function sessionMembers(digest,search='',now=Date.now()){if(!/^sha256:[a-f0-9]{64}$/.test(digest)||!Number.isSafeInteger(now))throw Error('Invalid session context');return snapshot(async client=>{
  const r=await client.query("SELECT u.id,u.email FROM platform_rehearsal.sessions s JOIN platform_rehearsal.users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires>$2 AND u.status='active'",[digest,now]);
  if(!r.rowCount||!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(r.rows[0].email))throw Object.assign(Error('Session unavailable'),{status:401});return list(client,safeInt(r.rows[0].id),search);
 })}
 async function sessionFeed(digest,params,now=Date.now()){
  if(!/^sha256:[a-f0-9]{64}$/.test(digest)||!Number.isSafeInteger(now))throw Error('Invalid session context');
  return snapshot(async client=>{const r=await client.query("SELECT u.id,u.email FROM platform_rehearsal.sessions s JOIN platform_rehearsal.users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires>$2 AND u.status='active'",[digest,now]);
   if(!r.rowCount||!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(r.rows[0].email))throw Object.assign(Error('Session unavailable'),{status:401});
   const f=feedQuery(safeInt(r.rows[0].id),params,'postgres');const posts=await client.query(f.sql,f.args);return feedPage(normalizePgFeed(posts.rows),f.limit);
  });
 }
 return {memberList,sessionMembers,sessionFeed,close:()=>pool.end()};
}
export async function connectRehearsal(env=process.env){
 const config=poolConfig(env);let pg;try{pg=await import('pg')}catch{throw Error('Install the optional pg driver in the private test environment first.');}
 const Pool=pg.Pool||pg.default.Pool;const pool=new Pool(config);pool.on('error',()=>console.error('Idle PostgreSQL rehearsal connection failed.'));return createReadRuntime(pool);
}
