// Shared post engagement transactions; permission is checked within the transaction.
import {audience} from './feed-query.mjs';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const stmt=(sql,...args)=>({sql,args});
const valid=v=>Number.isSafeInteger(v)&&v>0;
const synthetic=v=>/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(v);
export function* engagementPlan({actor,postId,op,txt='',status='pending',flags=[],commentId=null,now=Math.floor(Date.now()/1000),syntheticOnly=false}){
 if(!valid(actor)||!valid(postId)||!valid(now)||!['like','save','comments','report','report-comment'].includes(op))fail(400,'Invalid post action');
 if(!['like','save'].includes(op)&&(typeof txt!=='string'||!txt.trim()||txt.length>1000))fail(400,'Enter a message');
 if(op==='comments'&&(!['published','pending'].includes(status)||!Array.isArray(flags)))fail(400,'Invalid comment');
 const me=(yield stmt('SELECT id,email,status,role FROM users WHERE id=?',actor))[0];
 if(me?.status!=='active')fail(403,'Account unavailable');
 if(syntheticOnly&&!synthetic(me.email))throw Error('Only synthetic rehearsal accounts may be modified.');
 const staff=['owner','admin','moderator'].includes(me.role)?1:0;
 const p=(yield stmt(`SELECT p.id,p.user_id,p.status,u.email FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=? AND (p.status='published' OR p.user_id=? OR ?=1) AND (${audience(actor)} OR ?=1) AND (p.expires IS NULL OR p.expires>? OR ?=1) AND (u.status='active' OR ?=1) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=p.user_id) OR (target=? AND user_id=p.user_id))`,postId,actor,staff,staff,now,staff,staff,actor,actor))[0];
 if(!p)fail(404,'Post not found');if(p.status!=='published')fail(400,'Post is not published');
 if(syntheticOnly&&!synthetic(p.email))throw Error('Only synthetic rehearsal accounts may be modified.');
 const author=Number(p.user_id);
 if(['like','save'].includes(op)){
  const table=op==='like'?'likes':'saves';const old=yield stmt(`SELECT 1 FROM ${table} WHERE user_id=? AND post_id=?`,actor,postId);
  if(old.length)yield stmt(`DELETE FROM ${table} WHERE user_id=? AND post_id=?`,actor,postId);
  else {yield stmt(`INSERT INTO ${table}(user_id,post_id) VALUES(?,?)`,actor,postId);if(op==='like'&&actor!==author)yield stmt("INSERT INTO notifications(user_id,actor,kind,post_id) VALUES(?,?,'like',?)",author,actor,postId);}
  return {active:!old.length};
 }
 if(op==='comments'){
  const row=(yield stmt('INSERT INTO comments(user_id,post_id,body,status) VALUES(?,?,?,?) RETURNING id',actor,postId,txt,status))[0];const id=Number(row?.id);if(!valid(id))throw Error('Invalid comment ID');
  yield stmt("INSERT INTO moderation_checks(entity,entity_id,flags,audio_state,detail) VALUES('comment',?,?,'none','')",id,JSON.stringify(flags));
  if(status==='published'&&actor!==author)yield stmt("INSERT INTO notifications(user_id,actor,kind,post_id) VALUES(?,?,'comment',?)",author,actor,postId);
  return {ok:true,status};
 }
 if(op==='report-comment'){
  if(!valid(commentId))fail(404,'Comment not found');
  const c=(yield stmt("SELECT c.id,u.email FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=? AND c.post_id=? AND c.status='published' AND u.status='active' AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=? AND target=c.user_id) OR (target=? AND user_id=c.user_id))",commentId,postId,actor,actor))[0];
  if(!c)fail(404,'Comment not found');if(syntheticOnly&&!synthetic(c.email))throw Error('Only synthetic rehearsal accounts may be modified.');
  yield stmt('INSERT INTO reports(user_id,post_id,reason,comment_id) VALUES(?,?,?,?)',actor,postId,txt,commentId);
 }else yield stmt('INSERT INTO reports(user_id,post_id,reason) VALUES(?,?,?)',actor,postId,txt);
 return {ok:true};
}
