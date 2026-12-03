// Shared database-only plans. Network calls and signature checks remain outside transactions.
import {checkConversation} from './account-writes.mjs';
import {quoteDiscount,validatePaid} from './payments.mjs';
const s=(sql,...args)=>({sql,args});
const fail=(status,message)=>{throw Object.assign(Error(message),{status})};
const id=n=>Number.isSafeInteger(n)&&n>0;
function guard(u,syntheticOnly){if(syntheticOnly&&!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(u?.email||''))throw Error('Only synthetic rehearsal accounts may be modified.');}
function number(x){const n=Number(x);if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid database amount');return n;}
export function* operationsPlan({op,actor,target,action,role,reason,amount,orderId,reference,useCoins,event,key,size,mime,backend,limits,day,conversation,token,now,syntheticOnly=false}){
 if(op==='paid'){
  const link=event?.payload?.payment_link?.entity;
  const row=(yield s('SELECT g.*,u.email FROM gateway_test_orders g JOIN users u ON u.id=g.buyer WHERE g.provider_id=? AND g.reference=?',String(link?.id||''),String(link?.reference_id||'')))[0];
  if(!row)fail(409,'Unknown test checkout');guard(row,syntheticOnly);
  const payment=validatePaid(event,{...row,total:number(row.total)});
  if(row.status==='test_paid'&&row.payment_id===payment)return {ok:true,test:true};
  if(row.status!=='awaiting_test_payment'||(yield s('SELECT id FROM gateway_test_orders WHERE payment_id=?',payment)).length)fail(409,'Test payment already used or invalid state');
  // UTC text format matches SQLite's existing timestamp representation.
  yield s('UPDATE gateway_test_orders SET status=?,payment_id=?,paid_at=? WHERE id=?','test_paid',payment,new Date().toISOString().slice(0,19).replace('T',' '),Number(row.id));return {ok:true,test:true};
 }
 if(!id(actor))fail(400,'Invalid account');
 const me=(yield s('SELECT id,email,status,role FROM users WHERE id=?',actor))[0];
 if(me?.status!=='active')fail(403,'Account unavailable');guard(me,syntheticOnly);
 if(op==='payout'){
  if(!id(amount)||amount<100||amount>10000000)fail(400,'Invalid amount in integer paise');
  if(!(yield s("SELECT 1 FROM creator_applications WHERE user_id=? AND status='approved'",actor)).length)fail(403,'Approved creator required');
  const earned=number((yield s("SELECT COALESCE(SUM(share),0) n FROM test_orders WHERE creator=? AND status='simulated'",actor))[0].n);
  const reserved=number((yield s("SELECT COALESCE(SUM(amount),0) n FROM test_payouts WHERE user_id=? AND status IN ('pending','simulated')",actor))[0].n);
  if(amount>earned-reserved)fail(400,'Insufficient simulated balance');
  yield s('INSERT INTO test_payouts(user_id,amount) VALUES(?,?)',actor,amount);return {ok:true};
 }
 if(op==='checkout'){
  if(!id(orderId)||typeof reference!=='string'||!/^test_[a-f0-9]{28}$/.test(reference))fail(400,'Invalid test checkout');
  const o=(yield s("SELECT * FROM test_orders WHERE id=? AND buyer=? AND status='pending'",orderId,actor))[0];if(!o)fail(404,'Pending test order unavailable');
  const old=(yield s('SELECT * FROM gateway_test_orders WHERE order_id=?',orderId))[0];if(old)return {...old,id:Number(old.id),total:number(old.total),existing:true};
  const coins=Number((yield s('SELECT COALESCE(SUM(delta),0) n FROM reward_ledger WHERE user_id=?',actor))[0].n);if(!Number.isSafeInteger(coins))throw Error('Unsafe coin balance');
  const subtotal=number(o.amount),d=quoteDiscount(subtotal,coins,useCoins);
  const rows=yield s('INSERT INTO gateway_test_orders(order_id,buyer,reference,subtotal,coins,discount,total) VALUES(?,?,?,?,?,?,?) RETURNING id',orderId,actor,reference,subtotal,d.coins,d.discount,d.total);
  return {id:Number(rows[0].id),reference,total:d.total,status:'creating'};
 }
 if(op==='reserve-media'){
  if(typeof key!=='string'||!/^(media|voice)\/[a-f0-9]{40}$/.test(key)||!id(size)||size>30*1024*1024||!['local','r2'].includes(backend)||typeof mime!=='string'||!['image/jpeg','image/png','image/webp','video/mp4','video/webm','audio/mpeg','audio/wav','audio/ogg'].includes(mime)||!Number.isSafeInteger(day)||day<0||!['memberDaily','platformDaily','total'].every(k=>id(limits?.[k])))fail(400,'Invalid media reservation');
  if(key.startsWith('voice/')&&(!mime.startsWith('audio/')||size>10*1024*1024)||mime.startsWith('image/')&&size>10*1024*1024)fail(413,'Media too large or invalid type');
  const member=number((yield s('SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE owner=? AND created>=?',actor,day))[0].n);
  const platform=number((yield s('SELECT COALESCE(SUM(size),0) n FROM media_objects WHERE created>=?',day))[0].n);
  const total=number((yield s('SELECT COALESCE(SUM(size),0) n FROM media_objects'))[0].n);
  const legacy=number((yield s("SELECT COALESCE(SUM(size),0) n FROM media WHERE NOT EXISTS (SELECT 1 FROM media_objects WHERE key='media/'||media.id)"))[0].n);
  if(member+size>limits.memberDaily||platform+size>limits.platformDaily||total+legacy+size>limits.total)fail(429,'Media upload allowance reached. Try later or contact support.');
  yield s('INSERT INTO media_objects(key,owner,size,mime,backend,state) VALUES(?,?,?,?,?,?)',key,actor,size,mime,backend,'reserved');return {ok:true};
 }
 if(op==='finalize-media'){
  if(typeof key!=='string'||!/^(media|voice)\/[a-f0-9]{40}$/.test(key)||typeof token!=='string'||!/^sha256:[a-f0-9]{64}$/.test(token)||!Number.isSafeInteger(now)||!['member','moderator','admin','owner'].includes(role))fail(400,'Invalid media finalization');
  const session=(yield s('SELECT user_id FROM sessions WHERE token=? AND expires>?',token,now))[0];
  if(Number(session?.user_id)!==actor||me.role!==role)fail(401,'Session changed. Sign in again.');
  const obj=(yield s('SELECT owner,size,mime,state,backend FROM media_objects WHERE key=?',key))[0];
  if(!obj||Number(obj.owner)!==actor||obj.state!=='reserved')fail(409,'Media reservation unavailable');
  // Claim the reservation before inserting a media row. Concurrent PostgreSQL
  // transactions conflict on this row and retry from a fresh snapshot.
  // The claim is rolled back if any later validation or insert fails.
  const claimed=yield s("UPDATE media_objects SET state='ready' WHERE key=? AND owner=? AND state='reserved' RETURNING key AS id",key,actor);
  if(claimed.length!==1)fail(409,'Media reservation unavailable');
  const fileId=key.split('/')[1];let result;
  if(key.startsWith('voice/')){
   yield* checkConversation({actor,conversation,syntheticOnly});
   if(!['audio/mpeg','audio/wav','audio/ogg'].includes(obj.mime))fail(400,'Invalid voice media');
   const rows=yield s("INSERT INTO messages(conversation_id,sender,kind,body,voice_key,mime) VALUES(?,?,'voice','',?,?) RETURNING id",conversation,actor,fileId,obj.mime);
   result={id:number(rows[0].id)};
  }else{
   const inserted=yield s('INSERT INTO media(id,owner,mime,size) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id',fileId,actor,obj.mime,number(obj.size));
   if(inserted.length!==1)fail(409,'Media identifier already exists');result={id:fileId,mime:obj.mime};
  }
  return result;
 }
 if(op==='admin-account'){
  if(!['owner','admin'].includes(me.role))fail(403,'Administrator only');
  if(!id(target)||!['suspend','restore','revoke_sessions','role'].includes(action)||typeof reason!=='string'||!reason.trim()||reason.length>500)fail(400,'An administrative reason is required');
  const t=(yield s('SELECT id,email,role FROM users WHERE id=?',target))[0];if(!t)fail(404,'Account not found');guard(t,syntheticOnly);
  if(target===actor||t.role==='owner'||(me.role!=='owner'&&t.role!=='member'))fail(403,'Protected account');
  if(action==='role'){if(me.role!=='owner'||!['admin','moderator','member'].includes(role))fail(403,'Only the owner can appoint staff');yield s('UPDATE users SET role=? WHERE id=?',role,target);}
  if(action==='suspend'||action==='restore')yield s('UPDATE users SET status=? WHERE id=?',action==='suspend'?'suspended':'active',target);
  yield s('DELETE FROM sessions WHERE user_id=?',target);yield s('UPDATE kids_sessions SET expires=0 WHERE profile IN (SELECT id FROM kids_profiles WHERE parent=?)',target);
  yield s('INSERT INTO admin_audit(actor,target,action,reason) VALUES(?,?,?,?)',actor,target,action+(action==='role'?': '+role:''),reason);return {ok:true};
 }
 fail(400,'Unknown operation');
}
