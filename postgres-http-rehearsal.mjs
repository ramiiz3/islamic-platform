// Synthetic-only loopback HTTP integration test. Never import into the hosted web server.
import http from 'node:http';
import assert from 'node:assert/strict';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {textFlags} from './moderation.mjs';
import {contentLanguage} from './feed-query.mjs';
const derive=promisify(scrypt), synthetic=email=>typeof email==='string'&&/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(email);
const digest=t=>'sha256:'+createHash('sha256').update(t).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};
const clean=(v,n)=>String(v??'').trim().slice(0,n);
const categories=['Quran','Naat & Hamd','Islamic Studies','Arabic & Urdu','Education','Community','Poetry','General'];
async function passwordHash(pw){const salt=randomBytes(16).toString('hex');return salt+':'+(await derive(pw,salt,64)).toString('hex')}
async function passwordMatches(pw,h){if(typeof h!=='string'||!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(h))return false;const [salt,key]=h.split(':');return timingSafeEqual(Buffer.from(key,'hex'),await derive(pw,salt,64));}
const cookieToken=req=>{const t=(req.headers.cookie||'').match(/(?:^|;\s*)session=([a-f0-9]{64})(?:;|$)/)?.[1];return t?digest(t):''};
function cookie(res,t){res.setHeader('Set-Cookie',`session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${t?604800:0}`)}
function json(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value))}
async function body(req){if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail(415,'JSON required');let n=0,parts=[];for await(const chunk of req){n+=chunk.length;if(n>65536)fail(413,'Request too large');parts.push(chunk)}let v;try{v=JSON.parse(Buffer.concat(parts).toString())}catch{fail(400,'Invalid JSON')}if(!v||typeof v!=='object'||Array.isArray(v))fail(400,'Expected a JSON object');return v}
const id=v=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1)fail(400,'Invalid member or post ID');return n};
const publicUser=u=>u?{id:id(u.id),name:u.name,email:u.email,kind:u.kind,role:u.role,badge:u.badge,avatar:u.avatar}:null;
// Dependencies are supplied only by the temporary local rehearsal. No public listener or real users.
export async function startHttpRehearsal({get,reads,writes,logout}){
 const secret=randomBytes(32).toString('hex');let origin;const throttle=new Map();
 const server=http.createServer(async(req,res)=>{try{
  if(req.headers['x-platform-rehearsal']!==secret||req.headers.host!==origin?.slice(7))fail(403,'Private rehearsal only');
  if(req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')fail(403,'Invalid request origin');
  if(!['GET','POST'].includes(req.method))fail(405,'Method not allowed');
  const url=new URL(req.url,origin);if(url.origin!==origin)fail(403,'Invalid URL');const p=url.pathname,m=req.method,t=cookieToken(req);
  const user=t?(await get("SELECT u.* FROM platform_rehearsal.sessions s JOIN platform_rehearsal.users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires>$2 AND u.status='active'",[t,Date.now()]))[0]:null;
  const u=user&&synthetic(user.email)?user:null;
  const rotate=async member=>{const token=randomBytes(32).toString('hex');await writes.session({actor:id(member.id),passwordHash:member.password,oldDigest:t,newDigest:digest(token),expires:Date.now()+604800000});cookie(res,token)};
  if(p==='/healthz'&&m==='GET')return json(res,{ok:true,mode:'synthetic-postgres-http',version:'0.24.11'});
  if(p==='/api/me'&&m==='GET')return json(res,{user:publicUser(u),registrationOpen:true,passwordRecovery:false});
  if(['/api/register','/api/login'].includes(p)&&m==='POST'){
   const b=await body(req),email=clean(b.email,160).toLowerCase(),pw=b.password;
   if(!synthetic(email)||typeof pw!=='string'||pw.length<10||pw.length>128)fail(400,'Synthetic account and password required');
   const key=email;const attempts=(throttle.get(key)||0)+1;throttle.set(key,attempts);if(attempts>12)fail(429,'Too many rehearsal attempts');
   if(p==='/api/register'){
    const name=clean(b.name,70);if(!name||b.adult!==true)fail(400,'Name and adult confirmation required');
    const newId=await writes.register({name,email,passwordHash:await passwordHash(pw),kind:'Member',code:clean(b.referral,24).toUpperCase()});
    const member=(await get('SELECT * FROM platform_rehearsal.users WHERE id=$1',[newId]))[0];await rotate(member);return json(res,{user:publicUser(member)},201);
   }
   const member=(await get('SELECT * FROM platform_rehearsal.users WHERE email=$1',[email]))[0];if(!member||!await passwordMatches(pw,member.password))fail(401,'Incorrect email or password');if(member.status!=='active')fail(403,'Account suspended');await rotate(member);return json(res,{user:publicUser(member)});
  }
  if(!u)fail(401,'Please sign in');const actor=id(u.id),context={actor,sessionDigest:t};
  if(p==='/api/logout'&&m==='POST'){await logout(t,actor);cookie(res,'');return json(res,{ok:true})}
  if(p==='/api/feed'&&m==='GET')return json(res,await reads.sessionFeed(t,url.searchParams));
  if(['/api/friends','/api/people'].includes(p)&&m==='GET'){const lists=await reads.sessionMembers(t,clean(url.searchParams.get('q'),100));return json(res,{people:p==='/api/friends'?lists.friends:lists.people})}
  let match=p.match(/^\/api\/friends\/(\d+)$/);if(match&&m==='POST'){const b=await body(req);return json(res,await writes.social({...context,target:id(match[1]),kind:'friend',action:b.action}))}
  match=p.match(/^\/api\/people\/(\d+)\/(follow|block)$/);if(match&&m==='POST')return json(res,await writes.social({...context,target:id(match[1]),kind:match[2]}));
  if(p==='/api/posts'&&m==='POST'){
   const b=await body(req),txt=clean(b.body,5000),category=clean(b.category,40),visibility=b.visibility||'public';
   if(b.kind!=='text'||b.media||b.space||b.story||!txt||!categories.includes(category)||b.policy!==true||!['public','friends','followers','private'].includes(visibility))fail(400,'Valid personal text post and policy confirmation required');
   const flags=textFlags(txt),manual=(await get("SELECT value FROM platform_rehearsal.settings WHERE key='publication'"))[0]?.value==='manual';
   return json(res,await writes.post({...context,kind:'text',category,txt,visibility,language:contentLanguage(b.language),flags,status:manual||flags.length?'pending':'published'}),201);
  }
  match=p.match(/^\/api\/posts\/(\d+)\/(like|save|comments|report|report-comment)$/);if(match&&m==='POST'){
   const op=match[2],b=await body(req),txt=clean(b.body||b.reason,1000),flags=op==='comments'?textFlags(txt):[],manual=(await get("SELECT value FROM platform_rehearsal.settings WHERE key='publication'"))[0]?.value==='manual';
   return json(res,await writes.engagement({...context,postId:id(match[1]),op,txt,flags,status:manual||flags.length?'pending':'published',commentId:Number(b.commentId)}));
  }
  fail(501,'Route not implemented in PostgreSQL HTTP rehearsal');
 }catch(e){if(!res.headersSent)json(res,{error:Number.isInteger(e.status)?e.message:'Rehearsal operation failed'},Number.isInteger(e.status)&&e.status>=400&&e.status<600?e.status:500);else res.destroy();}});
 server.requestTimeout=15000;server.headersTimeout=10000;
 await new Promise((ok,err)=>{server.once('error',err);server.listen(0,'127.0.0.1',ok)});origin='http://127.0.0.1:'+server.address().port;
 return {origin,secret,close:()=>new Promise((ok,err)=>{server.close(e=>e?err(e):ok());server.closeAllConnections()})};
}
export async function exerciseHttp(deps){
 const h=await startHttpRehearsal(deps);let a='',b='';const pw='rehearsal-test-password-24';
 const call=async(path,{cookie='',data,status=200,headers={}}={})=>{const r=await fetch(h.origin+path,{method:data===undefined?'GET':'POST',headers:{'x-platform-rehearsal':h.secret,...(cookie?{Cookie:cookie}:{}),...(data===undefined?{}:{'Content-Type':'application/json'}),...headers},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(15000)});const d=await r.json();assert.equal(r.status,status,path+': '+JSON.stringify(d));return {d,cookie:r.headers.get('set-cookie')?.split(';')[0],rawCookie:r.headers.get('set-cookie')}};
 try{
  assert.equal((await fetch(h.origin+'/healthz')).status,403);assert.equal((await call('/healthz')).d.mode,'synthetic-postgres-http');await call('/api/feed',{status:401});
  await call('/api/register',{data:{name:'Not synthetic',email:'real@example.com',password:pw,adult:true},status:400});
  const reg=async n=>call('/api/register',{data:{name:'HTTP '+n,email:`rehearsal-http-${n}@example.invalid`,password:pw,adult:true},status:201});
  const aa=await reg('alice'),bb=await reg('badr');a=aa.cookie;b=bb.cookie;const ai=aa.d.user.id,bi=bb.d.user.id;assert.match(aa.rawCookie,/HttpOnly; SameSite=Strict/);assert.equal(aa.d.user.password,undefined);
  await call('/api/login',{data:{email:aa.d.user.email,password:'incorrect-password'},status:401});
  const rotated=await call('/api/login',{cookie:a,data:{email:aa.d.user.email,password:pw}});await call('/api/feed',{cookie:a,status:401});a=rotated.cookie;
  assert.equal((await call('/api/me',{cookie:a})).d.user.id,ai);
  assert.deepEqual((await call('/api/people?q=HTTP%20badr',{cookie:a})).d.people.map(x=>x.id),[bi]);
  await call(`/api/friends/${bi}`,{cookie:a,data:{action:'accept'},status:403});await call(`/api/friends/${bi}`,{cookie:a,data:{action:'request'}});await call(`/api/friends/${bi}`,{cookie:a,data:{action:'request'},status:409});
  await call(`/api/friends/${ai}`,{cookie:b,data:{action:'accept'}});assert.ok((await call('/api/friends',{cookie:a})).d.people.some(x=>x.id===bi&&x.friend==='accepted'));
  const post=async(visibility,body)=> (await call('/api/posts',{cookie:a,data:{kind:'text',category:'General',body,visibility,policy:true,language:'ur'},status:201})).d.id;
  const pub=await post('public','سلام'),fr=await post('friends','Friends HTTP'),priv=await post('private','Private HTTP');
  let feed=(await call('/api/feed?limit=1&language=ur',{cookie:b})).d;assert.equal(feed.posts[0].id,fr);assert.equal(feed.nextBefore,fr);assert.ok(!feed.posts.some(x=>x.id===priv));assert.ok((await call('/api/feed?before='+feed.nextBefore,{cookie:b})).d.posts.some(x=>x.id===pub));
  await call(`/api/posts/${priv}/like`,{cookie:b,data:{},status:404});assert.equal((await call(`/api/posts/${fr}/like`,{cookie:b,data:{}})).d.active,true);await call(`/api/posts/${fr}/comments`,{cookie:b,data:{body:'تعليق'}});
  await call(`/api/people/${ai}/block`,{cookie:b,data:{}});assert.ok(!(await call('/api/feed',{cookie:b})).d.posts.some(x=>x.user_id===ai));await call(`/api/posts/${fr}/like`,{cookie:b,data:{},status:404});
  await call('/api/posts',{cookie:a,headers:{Origin:'https://example.invalid'},data:{},status:403});await call('/api/upload',{cookie:a,data:{},status:501});
  await call('/api/logout',{cookie:a,data:{}});await call('/api/feed',{cookie:a,status:401});
  return ['HTTP registration, login and cookie rotation','HTTP friend discovery and acceptance','HTTP feed privacy and pagination','HTTP engagement and blocking','HTTP logout, origin guard and unsupported-route rejection'];
 }finally{await h.close()}
}
