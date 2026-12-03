// Bounded local-only workload. Never accepts an external target or existing data path.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
const root=dirname(fileURLToPath(import.meta.url));
export async function runLoad({users=8,concurrency=20,requests=1000}={}){
 for(const [key,value,max] of [['users',users,8],['concurrency',concurrency,40],['requests',requests,5000]])if(!Number.isSafeInteger(value)||value<1||value>max)throw Error('Invalid '+key);
 const temp=mkdtempSync(join(tmpdir(),'platform-load-'));let child,exited,log='';
 try{
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const base=`http://127.0.0.1:${port}`;
 // Deliberately do not inherit production credentials, NODE_OPTIONS, storage or gateway settings.
 const env={PATH:process.env.PATH||'/usr/bin:/bin',HOME:temp,DATA_DIR:join(temp,'data'),HOST:'127.0.0.1',PORT:String(port),PLATFORM_MODE:'local',REGISTRATION_MODE:'open',MEMBER_TRUST_MODE:'off',DB_BACKEND:'sqlite'};
 child=spawn(process.execPath,['server.mjs'],{cwd:root,env,stdio:['ignore','pipe','pipe']});exited=once(child,'exit');exited.catch(()=>{});
 child.stdout.on('data',b=>{log=(log+b.toString()).slice(-16000)});child.stderr.on('data',b=>{log=(log+b.toString()).slice(-16000)});
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 for(let i=0;!log.includes(`Platform running at ${base}`);i++){if(i>=200||child.exitCode!==null)throw Error('Synthetic server failed to start: '+log);await sleep(50);}
 async function call(path,{cookie,body,headers={},expected=200}={}){const start=performance.now();const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'manual'});const raw=await response.text();assert.equal(response.status,expected,`${path}: ${raw.slice(0,300)}`);return {ms:performance.now()-start,data:JSON.parse(raw),cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};}
 const health=await call('/healthz');assert.equal(health.data.mode,'local');assert.equal(health.headers.get('x-frame-options'),'DENY');assert.equal(health.headers.get('x-content-type-options'),'nosniff');assert.ok(health.headers.get('content-security-policy').includes("object-src 'none'"));
 const accounts=[];for(let i=0;i<users;i++){const a=await call('/api/register',{body:{name:`Synthetic Member ${i}`,email:`member${i}@example.test`,password:'synthetic-only-long-password',adult:true},expected:201});assert.ok(a.cookie);assert.equal(a.data.user.role,'member');assert.match(a.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);accounts.push(a);}
 const first=accounts[0];await call('/api/feed',{expected:401});await call('/api/admin/infrastructure',{cookie:first.cookie,expected:403});await call('/api/posts',{cookie:first.cookie,body:{kind:'text',category:'General',body:'forbidden cross origin',policy:true},headers:{Origin:'https://invalid.example'},expected:403});
 for(const a of accounts){await call('/api/posts',{cookie:a.cookie,body:{kind:'text',category:'General',body:'Synthetic benchmark post',policy:true},expected:201});}
 const routes=['/api/feed','/api/people?q=Synthetic','/api/friends','/api/notifications','/api/me'];let cursor=0;const times=[],failures=[],counts={};const begin=performance.now();
 await Promise.all(Array.from({length:Math.min(concurrency,requests)},async()=>{while(true){const i=cursor++;if(i>=requests)return;const a=accounts[((i%10===9&&Math.floor(i/10)<15-users)?Math.floor(i/10):i)%accounts.length];const route=(i%10===9&&Math.floor(i/10)<15-users)?'/api/posts':routes[i%routes.length];try{const r=await call(route,{cookie:a.cookie,...(route==='/api/posts'?{body:{kind:'text',category:'General',body:'Synthetic concurrent post',policy:true},expected:201}:{})});if(route==='/api/me')assert.equal(r.data.user.id,a.data.user.id);times.push(r.ms);counts[route]=(counts[route]||0)+1;}catch(e){if(failures.length<10)failures.push(String(e.message).slice(0,300));}}}));
 const seconds=(performance.now()-begin)/1000;times.sort((a,b)=>a-b);const quantile=q=>times.length?Math.round(times[Math.ceil(times.length*q)-1]*100)/100:null;
 // Measured requests exclude fixture setup and security checks. Writes are deliberately bounded.
 return {status:times.length===requests?'passed':'failed',runtime:'actual SQLite HTTP server; synthetic loopback only',users,concurrency,requests,successful:times.length,failed:requests-times.length,seconds:+seconds.toFixed(3),requestsPerSecond:+(times.length/seconds).toFixed(1),latencyMs:{p50:quantile(.5),p95:quantile(.95),p99:quantile(.99)},routes:counts,securityChecks:['security headers','session cookie flags','anonymous feed denial','member admin denial','cross-origin write denial','session isolation'],failures,liveDatabaseTouched:false};
 }finally{if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),5000);try{await exited;}finally{clearTimeout(timer)}}rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){try{const report=await runLoad();console.log(JSON.stringify(report,null,2));if(report.status!=='passed')process.exitCode=1;}catch(e){console.error('Load rehearsal stopped: '+e.message);process.exitCode=1;}}
