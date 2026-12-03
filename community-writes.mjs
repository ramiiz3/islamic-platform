// Shared community and course transactions. All authorization is checked inside the transaction.
const stmt=(sql,...args)=>({sql,args});
const valid=n=>Number.isSafeInteger(n)&&n>0;
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};
const text=(v,n)=>typeof v==='string'&&v.length<=n;
const educator=u=>['Teacher','Scholar','Institution'].includes(u.badge);
const synthetic=u=>/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(u?.email||'');
export function* communityPlan({actor,op,spaceId,lessonId,target,action,type,name,description='',rules='',privacy='public',posting='admins',title,body,syntheticOnly=false}){
 if(!valid(actor))fail(400,'Invalid account');
 const me=(yield stmt('SELECT id,email,status,badge FROM users WHERE id=?',actor))[0];
 if(me?.status!=='active')fail(403,'Account unavailable');
 const guard=u=>{if(syntheticOnly&&!synthetic(u))throw Error('Only synthetic rehearsal accounts may be modified.')};guard(me);
 if(op==='create'){
  if(!['page','channel','group','course'].includes(type)||!text(name,80)||!name.trim()||!text(description,1000)||!text(rules,2000))fail(400,'Name and type required');
  if(type==='course'&&!educator(me))fail(403,'Course publishing requires verified teacher, scholar or institution.');
  const id=Number((yield stmt('INSERT INTO spaces(owner,type,name,description,privacy,rules,posting) VALUES(?,?,?,?,?,?,?) RETURNING id',actor,type,name,description,type==='group'&&privacy==='private'?'private':'public',rules,type==='group'&&posting!=='admins'?'members':'admins'))[0]?.id);if(!valid(id))throw Error('Invalid space ID');
  yield stmt('INSERT INTO memberships(user_id,space_id) VALUES(?,?)',actor,id);return {id};
 }
 if(op==='complete'){
  if(!valid(lessonId))fail(404,'Lesson not found');const lesson=(yield stmt('SELECT space_id FROM lessons WHERE id=?',lessonId))[0];if(!lesson)fail(404,'Lesson not found');spaceId=Number(lesson.space_id);
 }
 if(!valid(spaceId))fail(404,'Space not found');
 const s=(yield stmt("SELECT s.*,u.email,COALESCE(cs.paused,0) paused FROM spaces s JOIN users u ON u.id=s.owner LEFT JOIN course_settings cs ON cs.space_id=s.id WHERE s.id=? AND u.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=s.owner) OR (target=? AND user_id=s.owner))",spaceId,actor,actor))[0];
 if(!s||(s.type==='course'&&Number(s.paused)))fail(404,'Space unavailable');guard(s);
 const owner=Number(s.owner),member=(yield stmt('SELECT 1 FROM memberships WHERE space_id=? AND user_id=?',spaceId,actor)).length>0;
 if(op==='community-join'){
  if(!['page','group'].includes(s.type))fail(400,'Choose pages or groups');if(owner===actor)fail(400,'The owner cannot leave');
  if(member){yield stmt('DELETE FROM community_roles WHERE space_id=? AND user_id=?',spaceId,actor);yield stmt('DELETE FROM memberships WHERE space_id=? AND user_id=?',spaceId,actor);yield stmt('DELETE FROM community_rsvp WHERE user_id=? AND event_id IN (SELECT id FROM community_events WHERE space_id=?)',actor,spaceId);return {state:'left'}}
  if((yield stmt('SELECT 1 FROM community_requests WHERE space_id=? AND user_id=?',spaceId,actor)).length){yield stmt('DELETE FROM community_requests WHERE space_id=? AND user_id=?',spaceId,actor);return {state:'cancelled'}}
  if(s.type==='group'&&s.privacy==='private'){yield stmt('INSERT INTO community_requests(space_id,user_id) VALUES(?,?)',spaceId,actor);yield stmt("INSERT INTO notifications(user_id,actor,kind) VALUES(?,?,'community_request')",owner,actor);return {state:'requested'}}
  yield stmt('INSERT INTO memberships(user_id,space_id) VALUES(?,?)',actor,spaceId);return {state:'joined'};
 }
 if(op==='request'){
  if(!['page','group'].includes(s.type))fail(400,'Choose pages or groups');
  if(owner!==actor&&(!member||!(yield stmt("SELECT 1 FROM community_roles WHERE space_id=? AND user_id=? AND role='admin'",spaceId,actor)).length))fail(403,'Community administrator required');
  if(!valid(target)||!['approve','decline'].includes(action))fail(400,'Request unavailable');
  const u=(yield stmt("SELECT u.email FROM community_requests r JOIN users u ON u.id=r.user_id WHERE r.space_id=? AND r.user_id=? AND u.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=u.id) OR (target=? AND user_id=u.id) OR (user_id=? AND target=u.id) OR (target=? AND user_id=u.id))",spaceId,target,actor,actor,owner,owner))[0];if(!u)fail(400,'Request unavailable');guard(u);
  yield stmt('DELETE FROM community_requests WHERE space_id=? AND user_id=?',spaceId,target);
  if(action==='approve'){yield stmt('INSERT INTO memberships(user_id,space_id) VALUES(?,?) ON CONFLICT(user_id,space_id) DO NOTHING',target,spaceId);if(target!==actor)yield stmt("INSERT INTO notifications(user_id,actor,kind) VALUES(?,?,'community_approved')",target,actor)}return {ok:true};
 }
 if(op==='join'){
  if(!['course','channel'].includes(s.type))fail(400,'Use community membership controls');
  if(member&&owner!==actor)yield stmt('DELETE FROM memberships WHERE space_id=? AND user_id=?',spaceId,actor);
  if(!member)yield stmt('INSERT INTO memberships(user_id,space_id) VALUES(?,?)',actor,spaceId);return {ok:true};
 }
 if(s.type!=='course')fail(404,'Course unavailable');
 if(op==='lesson'){
  if(owner!==actor||!educator(me))fail(403,'Verified course instructor only');if(!text(title,120)||!title.trim()||!text(body,10000)||!body.trim())fail(400,'Title and lesson required');
  yield stmt('INSERT INTO lessons(space_id,title,body) VALUES(?,?,?)',spaceId,title,body);return {ok:true};
 }
 if(op==='complete'){if(!member)fail(403,'Join the course first');yield stmt('INSERT INTO progress(user_id,lesson_id) VALUES(?,?) ON CONFLICT(user_id,lesson_id) DO NOTHING',actor,lessonId);return {ok:true}}
 fail(400,'Unknown action');
}
