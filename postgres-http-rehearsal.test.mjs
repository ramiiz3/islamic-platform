import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {seedSqlite} from './postgres-local-rehearsal.mjs';import {exerciseHttp} from './postgres-http-rehearsal.mjs';
import {registerPlan,sqlitePlan} from './account-writes.mjs';import {rotateSessionPlan,postPlan} from './core-writes.mjs';import {engagementPlan} from './engagement-writes.mjs';
import {socialPlan} from './social-writes.mjs';import {peopleQuery,friendsQuery} from './social-queries.mjs';import {feedQuery,feedPage} from './feed-query.mjs';
test('Synthetic HTTP integration exercise using real SQLite plans (PostgreSQL engine separately tested on Mac)',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'platform-http-test-'));let db;try{seedSqlite(dir);db=new DatabaseSync(join(dir,'platform.sqlite'));db.exec('PRAGMA foreign_keys=ON');
 const get=(sql,args=[])=>db.prepare(sql.replaceAll('platform_rehearsal.','').replace(/\$\d+/g,'?')).all(...args);
 const session=t=>{const u=get("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.status='active'",[t,Date.now()])[0];if(!u)throw Object.assign(Error('Session unavailable'),{status:401});return u;};
 const wrap=plan=>async i=>{if(i.sessionDigest&&session(i.sessionDigest).id!==i.actor)throw Object.assign(Error('Session unavailable'),{status:401});return sqlitePlan(db,plan({...i,syntheticOnly:true}));};
 const reads={sessionFeed:async(t,p)=>{const f=feedQuery(session(t).id,p);return feedPage(get(f.sql,f.args),f.limit);},sessionMembers:async(t,s)=>{const id=session(t).id,a=peopleQuery(id,s),b=friendsQuery(id);return {people:get(a.sql,a.args),friends:get(b.sql,b.args)}}};
 const checks=await exerciseHttp({get,reads,writes:{register:wrap(registerPlan),session:wrap(rotateSessionPlan),post:wrap(postPlan),social:wrap(socialPlan),engagement:wrap(engagementPlan)},logout:(t,id)=>db.prepare('DELETE FROM sessions WHERE token=? AND user_id=?').run(t,id)});assert.equal(checks.length,5);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true})}
});
