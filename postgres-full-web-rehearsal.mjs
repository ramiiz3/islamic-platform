import {DatabaseSync} from 'node:sqlite';
// Runs a generated copy of the actual web server against the disposable imported database.
// The original server and live data remain untouched; never deploy this generated copy.
import {readFileSync,writeFileSync,readdirSync,cpSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
const project=dirname(fileURLToPath(import.meta.url));
function replaceOnce(source,needle,replacement){if(source.split(needle).length!==2)throw Error('Unexpected web source: '+needle.slice(0,80));return source.replace(needle,replacement)}
export function prepareWebSource(source,adapterUrl){
 // All DDL was already applied by the verified schema import. No SQLite migration runs on PostgreSQL.
 let removed=0;source=source.replace(/db\.exec\(`(?:PRAGMA journal_mode=WAL;|CREATE (?:TABLE|INDEX) IF NOT EXISTS)[\s\S]*?`\);/g,()=>{removed++;return ''});
 if(removed!==19)throw Error('Unexpected schema bootstrap count: '+removed);
 let schemaChecks=0;source=source.split('\n').filter(line=>{if(line.includes("q('PRAGMA table_info(")){schemaChecks++;return false}return true}).join('\n');if(schemaChecks!==6)throw Error('Unexpected schema check count: '+schemaChecks);
 source=replaceOnce(source,"const db=new DatabaseSync(join(data,'platform.sqlite'));",`const db=createCompatibilityDb(process.env.PG_COMPAT_SOCKET);`);
 source=replaceOnce(source,'const server=http.createServer(async(req,res)=>{try{',"const server=http.createServer(async(req,res)=>{try{if(req.headers['x-platform-full-web']!==process.env.PG_COMPAT_SECRET||!process.env.PG_COMPAT_SECRET)error(403,'Private rehearsal only');");
 // The harness supplies only synthetic inputs. Restrict registration even if a local caller obtains its secret.
 source=replaceOnce(source,"if(!name||!/^\\S+@\\S+\\.\\S+$/.test(email)","if(!/^rehearsal-[a-z0-9-]+@example\\.invalid$/.test(email)||!name||!/^\\S+@\\S+\\.\\S+$/.test(email)");
 return `import {createCompatibilityDb} from ${JSON.stringify(adapterUrl)};\n`+source;
}
async function freePort(){const s=createServer();await new Promise((ok,err)=>{s.once('error',err);s.listen(0,'127.0.0.1',ok)});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
export async function exerciseActualWeb({dir,socket,get,env,sqliteControl=false,asyncRuntime=false}){
 const root=join(dir,sqliteControl?'sqlite-web-control':'postgres-full-web'),data=join(root,'isolated-data');mkdirSync(root,{mode:0o700});mkdirSync(data,{mode:0o700});
 for(const name of readdirSync(project))if(name.endsWith('.mjs')&&!name.endsWith('.test.mjs')&&name!=='server.mjs')cpSync(join(project,name),join(root,name));
 cpSync(join(project,'public'),join(root,'public'),{recursive:true});
 let source=readFileSync(join(project,'server.mjs'),'utf8');
 if(asyncRuntime){source=readFileSync(join(project,'server-async.mjs'),'utf8').replace("from './async-web-db.mjs'",'from '+JSON.stringify(pathToFileURL(join(project,'async-web-db.mjs')).href));if(sqliteControl){const seed=spawnSync(process.execPath,[join(project,'server.mjs'),'owner','rehearsal-unused@example.invalid'],{env:{...env,DATA_DIR:data},encoding:'utf8',timeout:30000});if(seed.status!==1||!seed.stderr.includes('Register this account first.'))throw Error('Async control schema initialization failed: '+seed.stderr);}}
 else if(!sqliteControl)source=prepareWebSource(source,pathToFileURL(join(project,'postgres-web-compat.mjs')).href);
 else source=replaceOnce(source,'const server=http.createServer(async(req,res)=>{try{',"const server=http.createServer(async(req,res)=>{try{if(req.headers['x-platform-full-web']!==process.env.PG_COMPAT_SECRET||!process.env.PG_COMPAT_SECRET)error(403,'Private rehearsal only');");
 writeFileSync(join(root,'server.mjs'),source,{mode:0o600});const port=await freePort(),secret=randomBytes(32).toString('hex'),origin='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[join(root,'server.mjs')],{cwd:root,env:{...env,DATA_DIR:data,PORT:String(port),HOST:'127.0.0.1',PLATFORM_MODE:'local',REGISTRATION_MODE:'open',MEMBER_TRUST_MODE:'review',PG_COMPAT_SOCKET:socket||'',PG_COMPAT_SECRET:secret,PG_ASYNC_SQLITE_CONTROL:asyncRuntime&&sqliteControl?'1':''},stdio:['ignore','pipe','pipe']});let logs='',exit=null;const exited=new Promise(r=>{child.on('exit',(code,signal)=>{exit={code,signal};r()});child.on('error',e=>{exit={error:e.message};r()})});for(const stream of [child.stdout,child.stderr])stream.on('data',b=>logs=(logs+b.toString()).slice(-10000));
 const pw='synthetic-fullweb-password';const checks=[];
 const call=async(path,{data:payload,cookie='',status=200}={})=>{const r=await fetch(origin+path,{method:payload===undefined?'GET':'POST',headers:{'x-platform-full-web':secret,...(cookie?{Cookie:cookie}:{}),...(payload===undefined?{}:{'Content-Type':Buffer.isBuffer(payload)?'application/octet-stream':'application/json'})},body:payload===undefined?undefined:Buffer.isBuffer(payload)?payload:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});const body=r.headers.get('content-type')?.includes('application/json')?await r.json():await r.arrayBuffer();assert.equal(r.status,status,path+' '+JSON.stringify(body));return {body,cookie:r.headers.get('set-cookie')?.split(';')[0]}};
 try{
  let ready=false;for(let i=0;i<120;i++){if(exit)break;try{await call('/healthz');ready=true;break}catch{await delay(100)}}if(!ready)throw Error('Actual web server did not start');
  assert.equal((await fetch(origin+'/healthz')).status,403);await call('/');await call('/api/feed',{status:401});
  const register=async n=>call('/api/register',{data:{name:'Full Web '+n,email:`rehearsal-fullweb-${n}@example.invalid`,password:pw,adult:true,kind:'Member'},status:201});
  const a=await register('alice'),b=await register('badr'),ai=a.body.user.id,bi=b.body.user.id;let ac=a.cookie,bc=b.cookie;
  assert.ok(Number.isSafeInteger(ai)&&Number.isSafeInteger(bi));assert.equal((await call('/api/me',{cookie:ac})).body.user.id,ai);await call('/api/account/security',{cookie:ac});checks.push('actual web registration, session cookies and account security');
  if(asyncRuntime){const reads=await Promise.all(Array.from({length:12},(_,i)=>call('/api/me',{cookie:i%2?ac:bc})));assert.ok(reads.every((r,i)=>r.body.user.id===(i%2?ai:bi)));checks.push('concurrent HTTP requests with isolated account cookies');}
  assert.ok((await call('/api/people?q=Full%20Web%20badr',{cookie:ac})).body.people.some(u=>u.id===bi));await call('/api/friends/'+bi,{cookie:ac,data:{action:'request'}});await call('/api/friends/'+ai,{cookie:bc,data:{action:'accept'}});
  const post=(await call('/api/posts',{cookie:ac,data:{kind:'text',category:'General',body:'Actual web rehearsal',visibility:'friends',policy:true},status:201})).body.id;assert.ok((await call('/api/feed',{cookie:bc})).body.posts.some(p=>p.id===post));await call('/api/posts/'+post+'/like',{cookie:bc,data:{}});await call('/api/posts/'+post+'/comments',{cookie:bc,data:{body:'Synthetic comment'}});await call('/api/notifications',{cookie:ac});await call('/api/notifications/read',{cookie:ac,data:{}});checks.push('actual friends feed, engagement and notifications');
  const chat=(await call('/api/messages/start',{cookie:ac,data:{kind:'direct',members:[bi]},status:201})).body.id;
  const msg=(await call(`/api/messages/thread/${chat}/send`,{cookie:ac,data:{body:'سلام'},status:201})).body.id;await call('/api/messages/inbox',{cookie:bc});await call(`/api/messages/thread/${chat}`,{cookie:bc});await call(`/api/messages/thread/${chat}/read`,{cookie:bc,data:{id:msg}});checks.push('actual private messaging and read position');
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6ZkAAAAASUVORK5CYII=','base64');const media=(await call('/api/upload',{cookie:ac,data:image})).body.id;await call('/api/profile',{cookie:ac,data:{name:'Full Web alice',avatar:media}});await call('/media/'+media,{cookie:bc});await call('/media/'+media,{status:404});checks.push('actual media upload and authenticated photo access');
  for(const path of ['/api/shorts','/api/watch','/api/listen','/api/education','/api/channels','/api/rewards','/api/studio','/api/business','/api/payments/test','/api/live'])await call(path,{cookie:ac});checks.push('actual discovery, learning, coins, finance and live-room read endpoints');
  const kid=(await call('/api/kids/create',{cookie:ac,data:{nickname:'Synthetic child',minutes:20,consent:true,password:pw},status:201})).body.id;const childCookie=(await call('/api/kids/start',{cookie:ac,data:{id:kid,password:pw}})).cookie;await call('/api/feed',{cookie:childCookie,status:403});await call('/api/kids/state',{cookie:childCookie});ac=(await call('/api/kids/exit',{cookie:childCookie,data:{password:pw}})).cookie;await call('/api/feed',{cookie:ac});checks.push('actual restricted child session and password-protected exit');
  await call('/api/admin/overview',{cookie:bc,status:403});
  if(!sqliteControl||asyncRuntime){
   if(sqliteControl){const d=new DatabaseSync(join(data,'platform.sqlite'));try{assert.equal(d.prepare("UPDATE users SET role='owner' WHERE id=? AND email='rehearsal-fullweb-alice@example.invalid'").run(ai).changes,1);}finally{d.close();}}
   else await get("UPDATE platform_rehearsal.users SET role='owner' WHERE id=$1 AND email='rehearsal-fullweb-alice@example.invalid'",[ai]);
   await call('/api/admin/overview',{cookie:ac});await call('/api/admin/storage',{cookie:ac});checks.push('actual administrative read and owner permissions');
   if(asyncRuntime){
    await call('/api/admin/infrastructure',{cookie:bc,status:403});
    const before=(await call('/api/admin/infrastructure',{cookie:ac})).body;
    assert.equal(before.registrationOpen,true);assert.ok(before.monthlyBytes>=image.length);
    await call('/api/admin/infrastructure',{cookie:ac,data:{uploadsPaused:true,registrationPaused:true,monthlyMB:1}});
    assert.equal((await call('/api/me',{cookie:bc})).body.registrationOpen,false);
    await call('/api/register',{data:{},status:403});await call('/api/upload',{cookie:bc,data:image,status:503});
    await call('/api/admin/infrastructure',{cookie:ac,data:{uploadsPaused:false,registrationPaused:false,monthlyMB:before.policy.monthlyMB}});
    assert.equal((await call('/api/me',{cookie:bc})).body.registrationOpen,true);
    await call('/api/upload',{cookie:bc,data:image});
    checks.push('actual owner infrastructure policy, member denial, pause and resume');
   }
  }
  await call('/api/people/'+ai+'/block',{cookie:bc,data:{}});assert.ok(!(await call('/api/feed',{cookie:bc})).body.posts.some(p=>p.id===post));await call(`/api/messages/thread/${chat}`,{cookie:bc,status:404});await call('/api/logout',{cookie:bc,data:{}});await call('/api/feed',{cookie:bc,status:401});checks.push('actual blocking and session revocation');return checks;
 }catch(e){throw Error('Actual web compatibility rehearsal failed: '+e.message+'\n'+logs.slice(-5000),{cause:e})}finally{if(!exit){child.kill('SIGTERM');await Promise.race([exited,delay(3000)]);if(!exit){child.kill('SIGKILL');await exited}}}
}
