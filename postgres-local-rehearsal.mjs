// Operator-only real PostgreSQL exercise. Never reads the live SQLite database or accepts a remote URL.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,rmSync,writeFileSync,realpathSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {sourceDigests,verifyImportedRows} from './migration-parity.mjs';
import {inspect,exportSQL} from './database-readiness.mjs';
import {registerPlan,sqlitePlan} from './account-writes.mjs';
import {createWriteRuntime} from './postgres-writes.mjs';
import {exerciseHttp} from './postgres-http-rehearsal.mjs';
import {exerciseActualWeb} from './postgres-full-web-rehearsal.mjs';
import {createReadRuntime} from './postgres-runtime.mjs';
const project=dirname(fileURLToPath(import.meta.url));
const database='platform_rehearsal_local',user='rehearsal_owner',port=55432;
const hash='a'.repeat(32)+':'+ 'b'.repeat(128),newHash='c'.repeat(32)+':'+ 'd'.repeat(128),digest='sha256:'+'e'.repeat(64);
export function cleanEnvironment(env=process.env){return {PATH:env.PATH||'/usr/bin:/bin',HOME:env.HOME||'/tmp',LANG:'C',LC_ALL:'C',TMPDIR:'/tmp'};}
export function localConfig(socket){if(!/^\/tmp\/platform-pg-[a-zA-Z0-9]+\/socket$/.test(socket))throw Error('Only a private, generated Unix socket is allowed.');return {host:socket,port,user,database,ssl:false,options:'-c search_path=pg_catalog',max:4,connectionTimeoutMillis:5000,idleTimeoutMillis:1000,statement_timeout:10000,application_name:'platform-local-rehearsal'};}
export function binaryPaths(bin){if(!bin)throw Error('Set PG_LOCAL_BIN to the installed PostgreSQL bin directory.');const root=realpathSync(bin);const tools=Object.fromEntries(['initdb','pg_ctl','psql'].map(n=>[n,join(root,n)]));if(Object.values(tools).some(p=>!existsSync(p)))throw Error('PostgreSQL initdb, pg_ctl and psql are required.');return tools;}
function call(bin,args,env,{timeout=60000}={}){const r=spawnSync(bin,args,{env,encoding:'utf8',timeout,maxBuffer:4*1024*1024});if(r.status!==0)throw Error(`${bin.split('/').pop()} failed: ${(r.stderr||r.error?.message||'unknown error').slice(-1600)}`);return r.stdout;}
export function seedSqlite(dir){
 if(existsSync(join(dir,'platform.sqlite')))throw Error('Synthetic directory already contains a database; refusing to modify it.');
 const env={...cleanEnvironment(),DATA_DIR:dir};const out=spawnSync(process.execPath,[join(project,'server.mjs'),'owner','rehearsal-unused@example.invalid'],{env,encoding:'utf8',timeout:30000});
 if(out.status!==1||!out.stderr.includes('Register this account first.')||!existsSync(join(dir,'platform.sqlite')))throw Error('Synthetic SQLite schema initialization failed.');
 const db=new DatabaseSync(join(dir,'platform.sqlite'));try{db.exec('PRAGMA foreign_keys=ON');
  const reg=(name,email)=>sqlitePlan(db,registerPlan({name,email,passwordHash:hash,kind:'Member'}));
  const a=reg('Alice %','rehearsal-alice@example.invalid'),b=reg('بدر','rehearsal-badr@example.invalid');
  db.prepare('INSERT INTO reward_codes(user_id,code) VALUES(?,?)').run(a,'SYNTHETIC');
  db.prepare('INSERT INTO reward_ledger(user_id,delta,event,description) VALUES(?,?,?,?)').run(a,100,'test:welcome','Synthetic reward');
  const c=db.prepare("INSERT INTO conversations(kind,owner) VALUES('direct',?) RETURNING id").get(a).id;
  db.prepare('INSERT INTO conversation_members(conversation_id,user_id) VALUES(?,?)').run(c,a);db.prepare('INSERT INTO conversation_members(conversation_id,user_id) VALUES(?,?)').run(c,b);
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run('sha256:'+'1'.repeat(64),a,Date.now()+600000);
  const child=db.prepare('INSERT INTO kids_profiles(parent,nickname,minutes) VALUES(?,?,?) RETURNING id').get(a,'Synthetic child',20).id;
  db.prepare('INSERT INTO kids_sessions VALUES(?,?,?)').run('sha256:'+'2'.repeat(64),child,Date.now()+600000);
  db.prepare('INSERT INTO password_recovery VALUES(?,?,?,?)').run(a,digest,Date.now(),Date.now()+600000);
  const tables=inspect(db);return {a,b,c,child,tables,digests:sourceDigests(db,tables),sql:[...exportSQL(db,tables)].join('')};
 }finally{db.close()}
}
export async function run(){
 if(process.getuid?.()===0)throw Error('Run the isolated PostgreSQL rehearsal as your normal Mac user, not root.');
 const bins=binaryPaths(process.env.PG_LOCAL_BIN);let pg;try{pg=await import('pg')}catch{throw Error('Install the optional pg driver: npm install --no-save --package-lock=false --ignore-scripts pg@8');}
 const Pool=pg.Pool||pg.default.Pool;process.umask(0o077);const dir=mkdtempSync('/tmp/platform-pg-'),cluster=join(dir,'cluster'),socket=join(dir,'socket'),source=join(dir,'synthetic');mkdirSync(socket,{mode:0o700});mkdirSync(source,{mode:0o700});const env=cleanEnvironment();let startAttempted=false,admin,reads,writes;
 const cleanup=()=>{if(startAttempted){const r=spawnSync(bins.pg_ctl,['-D',cluster,'-m','fast','-w','-t','15','stop'],{env,encoding:'utf8',timeout:25000});if(r.status!==0&&existsSync(join(cluster,'postmaster.pid'))){console.error('Temporary cluster could not be stopped; private directory retained:',dir);return false;}}rmSync(dir,{recursive:true,force:true});return true;};
 const interrupt=()=>{cleanup();process.exit(130)};process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
 try{
  const f=seedSqlite(source),sql=join(dir,'synthetic.sql');writeFileSync(sql,f.sql,{mode:0o600});
  call(bins.initdb,['-D',cluster,'-A','trust','-U',user,'--no-locale','-E','UTF8'],env);
  // No TCP listener, private socket directory, only this newly created cluster.
  startAttempted=true;call(bins.pg_ctl,['-D',cluster,'-l',join(dir,'postgres.log'),'-o',`-h '' -k ${socket} -p ${port}`,'-w','-t','20','start'],env);
  const psql=['-X','-h',socket,'-p',String(port),'-U',user,'-v','ON_ERROR_STOP=1'];
  call(bins.psql,[...psql,'-d','postgres','-c',`CREATE DATABASE ${database}`],env);
  call(bins.psql,[...psql,'-d',database,'-f',sql],env);
  const config=localConfig(socket);admin=new Pool(config);admin.on('error',()=>{});const pool1=new Pool({...config,options:'-c default_transaction_read_only=on'}),pool2=new Pool({...config,options:'-c default_transaction_read_only=on'});pool1.on('error',()=>{});pool2.on('error',()=>{});reads=createReadRuntime(pool1);writes=createWriteRuntime(pool2);
  const get=async(sql,args=[])=> (await admin.query(sql,args)).rows;
  assert.equal((await get("SELECT current_database() AS db, current_setting('listen_addresses') AS listen"))[0].db,database);
  assert.equal((await get("SELECT current_setting('listen_addresses') AS listen"))[0].listen,'');
  assert.equal(Number((await get("SELECT count(*) n FROM information_schema.tables WHERE table_schema='platform_rehearsal' AND table_type='BASE TABLE'"))[0].n),f.tables.length);
  const parity=await verifyImportedRows(get,f.tables,f.digests);assert.equal(parity.tables,66);
  const act=(actor,target,kind,action)=>writes.social({actor,target,kind,action});
  assert.deepEqual((await reads.memberList(f.b,'%')).people.map(x=>x.id),[f.a]);
  assert.deepEqual(await act(f.a,f.b,'friend','request'),{friend:'sent'});assert.deepEqual(await act(f.b,f.a,'friend','accept'),{friend:'accepted'});
  const snapshots=await Promise.all(Array.from({length:12},()=>reads.memberList(f.a)));assert.ok(snapshots.every(s=>s.friends.some(x=>x.id===f.b&&x.friend==='accepted')));
  const input={name:'Synthetic referral',email:'rehearsal-referral@example.invalid',passwordHash:hash,kind:'Member',code:'SYNTHETIC'};
  const registrations=await Promise.allSettled([writes.register(input),writes.register(input)]);assert.equal(registrations.filter(x=>x.status==='fulfilled').length,1);assert.equal(registrations.filter(x=>x.status==='rejected'&&x.reason.status===409).length,1);
  const id=registrations.find(x=>x.status==='fulfilled').value;assert.equal(Number((await get('SELECT referrer FROM platform_rehearsal.reward_claims WHERE user_id=$1',[id]))[0].referrer),f.a);
  await writes.message({actor:f.a,conversation:f.c,text:'السلام عليكم'});assert.equal((await get('SELECT body FROM platform_rehearsal.messages'))[0].body,'السلام عليكم');
  const coins=await Promise.allSettled([writes.redeem({actor:f.a,item:'supporter'}),writes.redeem({actor:f.a,item:'supporter'})]);assert.equal(coins.filter(x=>x.status==='fulfilled').length,1);assert.equal(Number((await get('SELECT sum(delta) n FROM platform_rehearsal.reward_ledger WHERE user_id=$1',[f.a]))[0].n),0);
  assert.deepEqual(await act(f.b,f.a,'block'),{active:true});await assert.rejects(writes.message({actor:f.a,conversation:f.c,text:'blocked'}),e=>e.status===404);assert.ok(!(await reads.memberList(f.a)).people.some(x=>x.id===f.b));
  // Exercise the same feed and post/session plans used by the SQLite web server, via the real PostgreSQL pool.
  const tokenA='sha256:'+'3'.repeat(64),tokenB='sha256:'+'4'.repeat(64),oldA='sha256:'+'1'.repeat(64);
  await writes.session({actor:f.a,passwordHash:hash,oldDigest:oldA,newDigest:tokenA,expires:Date.now()+600000});
  await writes.session({actor:f.b,passwordHash:hash,newDigest:tokenB,expires:Date.now()+600000});
  await assert.rejects(reads.sessionFeed(oldA,new URLSearchParams()),e=>e.status===401);
  const post=(visibility,txt,status='published')=>writes.post({actor:f.a,kind:'text',category:'General',txt,status,visibility,language:'ur',flags:status==='pending'?['test']:[]});
  const pub=await post('public','Public post'),priv=await post('private','Private post'),fr=await post('friends','Friends post'),pend=await post('public','Pending post','pending');
  const own=await reads.sessionFeed(tokenA,new URLSearchParams('limit=2'));assert.equal(own.posts.length,2);assert.equal(own.nextBefore,fr.id);
  const older=await reads.sessionFeed(tokenA,new URLSearchParams('before='+own.nextBefore));assert.deepEqual(older.posts.map(p=>p.id),[priv.id,pub.id]);
  assert.equal((await reads.sessionFeed(tokenB,new URLSearchParams())).posts.length,0); // block remains from prior scenario
  await act(f.b,f.a,'block');assert.deepEqual((await reads.sessionFeed(tokenB,new URLSearchParams('language=ur'))).posts.map(p=>p.id),[pub.id]);
  await act(f.a,f.b,'friend','request');await act(f.b,f.a,'friend','accept');assert.deepEqual((await reads.sessionFeed(tokenB,new URLSearchParams('view=friends-feed'))).posts.map(p=>p.id),[fr.id,pub.id]);
  assert.equal(Number((await get("SELECT count(*) n FROM platform_rehearsal.moderation_checks WHERE entity='post'"))[0].n),4);
  const engage=(postId,op,extra={})=>writes.engagement({actor:f.b,postId,op,...extra});
  await assert.rejects(engage(priv.id,'like'),e=>e.status===404);
  assert.deepEqual(await engage(fr.id,'like'),{active:true});assert.deepEqual(await engage(fr.id,'like'),{active:false});
  assert.deepEqual(await engage(pub.id,'save'),{active:true});
  assert.deepEqual(await engage(pub.id,'comments',{txt:'تعليق',status:'published'}),{ok:true,status:'published'});
  const comment=(await get('SELECT id,body FROM platform_rehearsal.comments WHERE post_id=$1',[pub.id]))[0];assert.equal(comment.body,'تعليق');
  assert.deepEqual(await engage(pub.id,'report-comment',{txt:'Synthetic report',commentId:Number(comment.id)}),{ok:true});
  await act(f.a,f.b,'block');await assert.rejects(engage(pub.id,'save'),e=>e.status===404);
  await act(f.a,f.b,'block'); // remove prior block
  const community=(actor,op,extra={})=>writes.community({actor,op,...extra});
  const group=(await community(f.a,'create',{type:'group',name:'Private group',privacy:'private'})).id;
  assert.deepEqual(await community(f.b,'community-join',{spaceId:group}),{state:'requested'});
  await assert.rejects(community(f.b,'request',{spaceId:group,target:f.b,action:'approve'}),e=>e.status===403);
  assert.deepEqual(await community(f.a,'request',{spaceId:group,target:f.b,action:'approve'}),{ok:true});
  assert.equal(Number((await get('SELECT count(*) n FROM platform_rehearsal.memberships WHERE space_id=$1',[group]))[0].n),2);
  await assert.rejects(community(f.b,'create',{type:'course',name:'Unauthorized'}),e=>e.status===403);
  await get("UPDATE platform_rehearsal.users SET badge='Teacher' WHERE id=$1",[f.a]);
  const course=(await community(f.a,'create',{type:'course',name:'Arabic learning'})).id;
  await community(f.a,'lesson',{spaceId:course,title:'Alif',body:'First letter'});
  const lessonId=Number((await get('SELECT id FROM platform_rehearsal.lessons WHERE space_id=$1',[course]))[0].id);
  await assert.rejects(community(f.b,'complete',{lessonId}),e=>e.status===403);
  await community(f.b,'join',{spaceId:course});
  await Promise.all([community(f.b,'complete',{lessonId}),community(f.b,'complete',{lessonId})]);
  assert.equal(Number((await get('SELECT count(*) n FROM platform_rehearsal.progress WHERE lesson_id=$1',[lessonId]))[0].n),1);
  await get('INSERT INTO platform_rehearsal.course_settings VALUES($1,1)',[course]);
  await assert.rejects(community(f.b,'complete',{lessonId}),e=>e.status===404);
  const reset={digest,passwordHash:newHash,now:Date.now()};assert.deepEqual(await writes.reset(reset),{ok:true});await assert.rejects(writes.reset(reset),e=>e.status===400);assert.equal(Number((await get('SELECT count(*) n FROM platform_rehearsal.sessions WHERE user_id=$1',[f.a]))[0].n),0);assert.equal(Number((await get('SELECT expires FROM platform_rehearsal.kids_sessions WHERE profile=$1',[f.child]))[0].expires),0);
  assert.equal((await get('SELECT password FROM platform_rehearsal.users WHERE id=$1',[f.a]))[0].password,newHash);await assert.rejects(reads.sessionFeed(tokenA,new URLSearchParams()),e=>e.status===401);
  const ops=(op,extra={})=>writes.operations({op,...extra});
  await get("INSERT INTO platform_rehearsal.creator_applications(user_id,statement,status) VALUES($1,'Synthetic','approved')",[f.a]);
  await get("INSERT INTO platform_rehearsal.test_orders(buyer,kind,amount,creator,share,status) VALUES($1,'course',10000,$2,8000,'simulated')",[f.b,f.a]);
  const payouts=await Promise.allSettled([ops('payout',{actor:f.a,amount:5000}),ops('payout',{actor:f.a,amount:5000})]);
  assert.equal(payouts.filter(x=>x.status==='fulfilled').length,1);assert.equal(payouts.filter(x=>x.status==='rejected'&&x.reason.status===400).length,1);
  const orderId=Number((await get("INSERT INTO platform_rehearsal.test_orders(buyer,kind,amount) VALUES($1,'premium',9900) RETURNING id",[f.b]))[0].id);
  const reference='test_'+'a'.repeat(28);
  const checkout=await ops('checkout',{actor:f.b,orderId,reference});assert.equal(checkout.total,9900);
  assert.equal((await ops('checkout',{actor:f.b,orderId,reference:'test_'+'b'.repeat(28)})).existing,true);
  await get("UPDATE platform_rehearsal.gateway_test_orders SET provider_id='plink_abc',status='awaiting_test_payment' WHERE id=$1",[checkout.id]);
  const event={event:'payment_link.paid',payload:{payment_link:{entity:{id:'plink_abc',reference_id:reference,status:'paid',currency:'INR',amount:9900,amount_paid:9900,accept_partial:false,order_id:'order_1'}},payment:{entity:{id:'pay_abc',currency:'INR',amount:9900,status:'captured',captured:true,amount_refunded:0,order_id:'order_1'}}}};
  const invalid=structuredClone(event);invalid.payload.payment.entity.amount=1;await assert.rejects(ops('paid',{event:invalid}),e=>e.status===409);
  await Promise.all([ops('paid',{event}),ops('paid',{event})]);assert.equal((await get('SELECT status FROM platform_rehearsal.gateway_test_orders WHERE id=$1',[checkout.id]))[0].status,'test_paid');
  assert.equal((await get('SELECT status FROM platform_rehearsal.test_orders WHERE id=$1',[orderId]))[0].status,'pending');
  const quota={mime:'image/jpeg',size:60,backend:'r2',limits:{memberDaily:100,platformDaily:100,total:100},day:Math.floor(Date.now()/86400000)*86400};
  const reservations=await Promise.allSettled([ops('reserve-media',{...quota,actor:f.a,key:'media/'+'a'.repeat(40)}),ops('reserve-media',{...quota,actor:f.b,key:'media/'+'b'.repeat(40)})]);
  assert.equal(reservations.filter(x=>x.status==='fulfilled').length,1);assert.equal(reservations.filter(x=>x.status==='rejected'&&x.reason.status===429).length,1);
  const winner=reservations[0].status==='fulfilled'?f.a:f.b,key='media/'+(winner===f.a?'a':'b').repeat(40),mediaToken='sha256:'+'9'.repeat(64);
  await get('INSERT INTO platform_rehearsal.sessions(token,user_id,expires) VALUES($1,$2,$3)',[mediaToken,winner,Date.now()+600000]);
  const final={actor:winner,key,token:mediaToken,role:'member',now:Date.now()};
  const completed=await Promise.allSettled([ops('finalize-media',final),ops('finalize-media',final)]);
  assert.equal(completed.filter(x=>x.status==='fulfilled').length,1,'Exactly one media completion must succeed');assert.equal(completed.filter(x=>x.status==='rejected'&&x.reason.status===409).length,1,'Duplicate media completion must return 409; outcomes: '+completed.map(x=>x.status==='fulfilled'?'fulfilled':`${x.reason.status||x.reason.code||'error'}: ${x.reason.message}`).join('; '));
  assert.equal((await get('SELECT state FROM platform_rehearsal.media_objects WHERE key=$1',[key]))[0].state,'ready');
  const voiceKey='voice/'+'c'.repeat(40),voiceToken='sha256:'+'8'.repeat(64);
  await get('INSERT INTO platform_rehearsal.sessions(token,user_id,expires) VALUES($1,$2,$3)',[voiceToken,f.a,Date.now()+600000]);
  await ops('reserve-media',{...quota,actor:f.a,key:voiceKey,mime:'audio/ogg',size:10,limits:{memberDaily:1000,platformDaily:1000,total:1000}});
  const voiceFinal={actor:f.a,key:voiceKey,conversation:f.c,token:voiceToken,role:'member',now:Date.now()};
  await act(f.a,f.b,'block');await assert.rejects(ops('finalize-media',voiceFinal),e=>e.status===404);
  await act(f.a,f.b,'block');await act(f.a,f.b,'friend','request');await act(f.b,f.a,'friend','accept');
  const voice=await ops('finalize-media',voiceFinal);assert.equal((await get('SELECT voice_key FROM platform_rehearsal.messages WHERE id=$1',[voice.id]))[0].voice_key,'c'.repeat(40));
  const action={actor:f.b,target:f.a,action:'suspend',reason:'Synthetic audit'};await assert.rejects(ops('admin-account',action),e=>e.status===403);
  await get("UPDATE platform_rehearsal.users SET role='owner' WHERE id=$1",[f.b]);
  await ops('admin-account',action);assert.equal((await get('SELECT status FROM platform_rehearsal.users WHERE id=$1',[f.a]))[0].status,'suspended');
  assert.equal(Number((await get('SELECT count(*) n FROM platform_rehearsal.admin_audit WHERE actor=$1 AND target=$2',[f.b,f.a]))[0].n),1);
  await assert.rejects(ops('admin-account',{...action,target:f.b}),e=>e.status===403);await ops('admin-account',{...action,action:'restore'});
  // Authorization is checked again within the PostgreSQL transaction, not only at the HTTP boundary.
  await assert.rejects(writes.social({actor:f.a,target:f.b,kind:'follow',sessionDigest:'sha256:'+'0'.repeat(64)}),e=>e.status===401);
  await assert.rejects(reads.sessionMembers('sha256:'+'0'.repeat(64)),e=>e.status===401);
  const httpChecks=await exerciseHttp({get,reads,writes,logout:(token,actor)=>get("DELETE FROM platform_rehearsal.sessions s USING platform_rehearsal.users u WHERE s.token=$1 AND s.user_id=$2 AND u.id=s.user_id AND u.email LIKE 'rehearsal-%@example.invalid'",[token,actor])});
  // Fresh database, not the mutated transaction fixture. No real application records.
  call(bins.psql,[...psql,'-d','postgres','-c','CREATE DATABASE platform_rehearsal_fullweb'],env);
  call(bins.psql,[...psql,'-d','platform_rehearsal_fullweb','-f',sql],env);
  const fullPool=new Pool({...config,database:'platform_rehearsal_fullweb'});fullPool.on('error',()=>{});let fullChecks;
  try{fullChecks=await exerciseActualWeb({dir,socket,env,asyncRuntime:true,get:async(text,args)=>(await fullPool.query(text,args)).rows});}finally{await fullPool.end();}
  console.log(JSON.stringify({status:'passed' ,engine:'real local PostgreSQL',tables:f.tables.length,checks:['schema import, row counts and full synthetic row digests','pool reads','friendship and block privacy','concurrent duplicate registration','referral integrity','multilingual message','concurrent coin redemption','one-time password recovery and session revocation','session rotation and authenticated feed','post/moderation atomic writes','friends-only/private/blocked/pending feed visibility and pagination','likes, saves, comments, reports and blocked engagement','private group requests and approvals','course enrollment, instructor authorization and concurrent lesson completion','concurrent simulated payouts and test payment reconciliation','concurrent media quotas and atomic media finalization','administrative permissions and audit',...httpChecks,...fullChecks],liveDatabaseTouched:false,webRuntime:'SQLite default; asynchronous PostgreSQL web candidate rehearsal only; full cutover not enabled'},null,2));
 }finally{try{await Promise.allSettled([reads?.close(),writes?.close(),admin?.end()])}finally{process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);if(!cleanup())process.exitCode=1;}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(e=>{console.error('PostgreSQL rehearsal stopped:',e.stack||e.message);process.exitCode=1});
