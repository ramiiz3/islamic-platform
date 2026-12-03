import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {sqliteSocial} from './social-writes.mjs';
import {createWriteRuntime,writeConfig} from './postgres-writes.mjs';
function fixture(){const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,status TEXT,email TEXT);CREATE TABLE friends(sender INTEGER,recipient INTEGER,status TEXT,PRIMARY KEY(sender,recipient));CREATE TABLE follows(user_id INTEGER,target INTEGER,PRIMARY KEY(user_id,target));CREATE TABLE blocks(user_id INTEGER,target INTEGER,PRIMARY KEY(user_id,target));CREATE TABLE notifications(id INTEGER PRIMARY KEY,user_id INTEGER,actor INTEGER,kind TEXT);INSERT INTO users VALUES(1,'active','rehearsal-a@example.invalid'),(2,'active','rehearsal-b@example.invalid'),(3,'suspended','rehearsal-c@example.invalid'),(4,'active','real@example.com');`);return db;}
const input=(actor,target,kind,action)=>({actor,target,kind,action});
const count=(db,table)=>db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
async function exercise(act,db){
 assert.deepEqual(await act(input(1,2,'friend','request')),{friend:'sent'});
 await assert.rejects(async()=>act(input(2,1,'friend','request')),e=>e.status===409);
 await assert.rejects(async()=>act(input(1,2,'friend','accept')),e=>e.status===403);
 assert.deepEqual(await act(input(2,1,'friend','accept')),{friend:'accepted'});
 assert.deepEqual(await act(input(1,2,'follow')),{active:true});
 assert.deepEqual(await act(input(2,1,'follow')),{active:true});
 assert.equal(count(db,'notifications'),4);
 assert.deepEqual(await act(input(2,1,'block')),{active:true});
 assert.equal(count(db,'friends'),0);assert.equal(count(db,'follows'),0);
 await assert.rejects(async()=>act(input(1,2,'friend','request')),e=>e.status===403);
 await assert.rejects(async()=>act(input(1,2,'follow')),e=>e.status===403);
 assert.deepEqual(await act(input(2,1,'block')),{active:false});
 await assert.rejects(async()=>act(input(1,3,'friend','request')),e=>e.status===403);
 assert.equal(count(db,'notifications'),4);
}
// Test double executes the emitted parameterized statements on SQLite. It is not a PostgreSQL engine.
function fakePool(db,{failOnce,failRollback=false,failCommit=false}={}){
 const clients=[];let failed=false,ended=false;
 return {clients,get ended(){return ended},async connect(){const c={calls:[],released:null};clients.push(c);return {async query(sql,args=[]){c.calls.push(sql);
 if(sql.startsWith('BEGIN')){db.exec('BEGIN IMMEDIATE');return {rows:[]}}
 if(sql.startsWith('SET LOCAL'))return {rows:[]};
 if(sql.startsWith('SELECT current_database'))return {rows:[{db:'platform_rehearsal_test',ready:true,writable:true}]};
 if(sql==='COMMIT'){if(failCommit){const e=new Error('unknown commit result');e.code='ECONNRESET';throw e}db.exec('COMMIT');return {rows:[]}}
 if(sql==='ROLLBACK'){db.exec('ROLLBACK');if(failRollback)throw Error('connection lost');return {rows:[]}}
 if(failOnce&&!failed&&sql.startsWith('INSERT INTO notifications')){failed=true;const e=new Error('injected conflict');e.code=failOnce;throw e;}
 const normalized=sql.replaceAll('platform_rehearsal.','').replace(/ FOR UPDATE$/,'').replace(/\$\d+/g,'?');const s=db.prepare(normalized);return {rows:sql.startsWith('SELECT ')?s.all(...args):(s.run(...args),[])};
 },release(discard){assert.equal(c.released,null);c.released=discard}}},async end(){ended=true}};
}
test('SQLite and PostgreSQL transaction plans preserve social semantics and notifications',async()=>{const a=fixture(),b=fixture();try{await exercise(i=>sqliteSocial(a,i),a);const pool=fakePool(b),r=createWriteRuntime(pool);await exercise(i=>r.social(i),b);assert.ok(pool.clients.every(c=>c.released===false));await r.close();assert.ok(pool.ended)}finally{a.close();b.close()}});
test('SQLite rollback removes friendship when notification fails',()=>{const db=fixture();try{db.exec("CREATE TRIGGER test_error BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'notification failure'); END;");assert.throws(()=>sqliteSocial(db,input(1,2,'friend','request')),/notification failure/);assert.equal(count(db,'friends'),0);assert.equal(count(db,'notifications'),0)}finally{db.close()}});
test('PostgreSQL conflict retry replays whole transaction and commits exactly one notification',async()=>{const db=fixture();try{const pool=fakePool(db,{failOnce:'40001'}),r=createWriteRuntime(pool);assert.deepEqual(await r.social(input(1,2,'friend','request')),{friend:'sent'});assert.equal(pool.clients.length,2);assert.equal(pool.clients[0].calls.at(-1),'ROLLBACK');assert.equal(pool.clients[1].calls.at(-1),'COMMIT');assert.equal(count(db,'friends'),1);assert.equal(count(db,'notifications'),1)}finally{db.close()}});
test('write rehearsal rejects real accounts and unsafe config; ambiguous commit is not retried',async()=>{const env={PG_WRITE_REHEARSAL:'synthetic-only',PG_WRITE_REHEARSAL_URL:'postgresql://x:y@db.example.test/platform_rehearsal_test'};assert.equal(writeConfig(env).ssl.rejectUnauthorized,true);assert.throws(()=>writeConfig({...env,PG_WRITE_REHEARSAL:'yes'}));assert.throws(()=>writeConfig({...env,PG_WRITE_REHEARSAL_URL:'postgresql://x:y@db.example.test/production'}));const db=fixture();try{const pool=fakePool(db);await assert.rejects(createWriteRuntime(pool).social(input(1,4,'friend','request')),/synthetic/);assert.equal(count(db,'friends'),0);const uncertain=fakePool(db,{failCommit:true,failRollback:true});await assert.rejects(createWriteRuntime(uncertain).social(input(1,2,'friend','request')),/unknown commit/);assert.equal(uncertain.clients.length,1);assert.equal(uncertain.clients[0].released,true);assert.equal(count(db,'friends'),0)}finally{db.close()}});
