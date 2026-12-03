// Transaction plan for one-time recovery. Token digests and password hashes are supplied by the authenticated recovery route.
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const stmt=(sql,...args)=>({sql,args});
export function* resetPasswordPlan({digest,passwordHash,now,syntheticOnly=false}){
 if(typeof digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(digest)||typeof passwordHash!=='string'||! /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash)||!Number.isSafeInteger(now)||now<0)fail(400,'Invalid recovery request');
 const row=(yield stmt("SELECT r.user_id,x.email FROM password_recovery r JOIN users x ON x.id=r.user_id WHERE r.token_digest=? AND r.expires>? AND x.status='active' AND x.role='member'",digest,now))[0];
 if(!row)fail(400,'This reset link is invalid or expired. Request a new link.');
 if(syntheticOnly&&!/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(row.email))throw Error('Only synthetic rehearsal accounts may be modified.');
 const id=Number(row.user_id);if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid recovery user ID');
 yield stmt('UPDATE users SET password=? WHERE id=?',passwordHash,id);
 yield stmt('DELETE FROM password_recovery WHERE user_id=?',id);
 yield stmt('DELETE FROM sessions WHERE user_id=?',id);
 yield stmt('UPDATE kids_sessions SET expires=0 WHERE profile IN (SELECT id FROM kids_profiles WHERE parent=?)',id);
 return {ok:true};
}
