// Shared transaction plans. Only fixed, parameterized SQL is emitted; no external side effects.
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const valid=id=>Number.isSafeInteger(id)&&id>0;
const stmt=(sql,...args)=>({sql,args});
export function* socialPlan({actor,target,kind,action}){
 if(!valid(actor)||!valid(target)||actor===target)fail(400,'Invalid account');
 if(!['friend','follow','block'].includes(kind)||kind==='friend'&&!['request','accept','remove'].includes(action))fail(400,'Invalid action');
 const members=yield stmt('SELECT id,status FROM users WHERE id IN (?,?) ORDER BY id',actor,target);
 const me=members.find(x=>Number(x.id)===actor),other=members.find(x=>Number(x.id)===target);
 if(me?.status!=='active'||!other||kind!=='block'&&other.status!=='active')fail(403,'Account unavailable');
 const pair=[actor,target,target,actor];
 const blocks=yield stmt('SELECT user_id,target FROM blocks WHERE (user_id=? AND target=?) OR (user_id=? AND target=?)',...pair);
 if(kind!=='block'&&blocks.length)fail(403,'Account unavailable');
 if(kind==='friend'){
  const fs=yield stmt("SELECT sender,recipient,status FROM friends WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?) ORDER BY CASE WHEN status='accepted' THEN 0 ELSE 1 END,sender",...pair);
  const f=fs[0];
  if(action==='request'){
   if(f)fail(409,'Request already exists');
   yield stmt("INSERT INTO friends(sender,recipient,status) VALUES(?,?,'pending')",actor,target);
   yield stmt("INSERT INTO notifications(user_id,actor,kind) VALUES(?,?,'friend_request')",target,actor);
   return {friend:'sent'};
  }
  if(action==='accept'){
   if(fs.length!==1||Number(f.recipient)!==actor||f.status!=='pending')fail(403,'No incoming request');
   yield stmt("UPDATE friends SET status='accepted' WHERE sender=? AND recipient=?",target,actor);
   yield stmt("INSERT INTO notifications(user_id,actor,kind) VALUES(?,?,'friend_accept')",target,actor);
   return {friend:'accepted'};
  }
  yield stmt('DELETE FROM friends WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)',...pair);
  return {friend:'none'};
 }
 if(kind==='follow'){
  const old=yield stmt('SELECT 1 FROM follows WHERE user_id=? AND target=?',actor,target);
  if(old.length)yield stmt('DELETE FROM follows WHERE user_id=? AND target=?',actor,target);
  else {yield stmt('INSERT INTO follows(user_id,target) VALUES(?,?)',actor,target);yield stmt("INSERT INTO notifications(user_id,actor,kind) VALUES(?,?,'follow')",target,actor);}
  return {active:!old.length};
 }
 const old=blocks.some(x=>Number(x.user_id)===actor);
 if(old)yield stmt('DELETE FROM blocks WHERE user_id=? AND target=?',actor,target);
 else {
  yield stmt('INSERT INTO blocks(user_id,target) VALUES(?,?)',actor,target);
  yield stmt('DELETE FROM follows WHERE (user_id=? AND target=?) OR (user_id=? AND target=?)',...pair);
  yield stmt('DELETE FROM friends WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)',...pair);
 }
 return {active:!old};
}
// SQLite stays synchronous: never hold a SQLite transaction across an await.
export function sqliteSocial(db,input){
 db.exec('BEGIN IMMEDIATE');try{
  const plan=socialPlan(input);let next=plan.next();while(!next.done){const {sql,args}=next.value;const s=db.prepare(sql);next=plan.next(sql.startsWith('SELECT ')?s.all(...args):(s.run(...args),[]));}
  db.exec('COMMIT');return next.value;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
