// Shared transaction plans. The caller must authenticate and validate media/space permissions.
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const stmt=(sql,...args)=>({sql,args});
const valid=n=>Number.isSafeInteger(n)&&n>0;
const digest=v=>typeof v==='string'&&/^sha256:[a-f0-9]{64}$/.test(v);
const synthetic=v=>/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(v);
function* member(actor,only){if(!valid(actor))fail(400,'Invalid member');const u=(yield stmt('SELECT id,status,email,password FROM users WHERE id=?',actor))[0];if(!u||u.status!=='active')fail(403,'Account unavailable');if(only&&!synthetic(u.email))throw Error('Only synthetic rehearsal accounts may be modified.');return u;}
export function* rotateSessionPlan({actor,passwordHash,oldDigest='',newDigest,expires,syntheticOnly=false}){
 if(typeof passwordHash!=='string'||!digest(newDigest)||(oldDigest!==''&&!digest(oldDigest))||oldDigest===newDigest||!valid(expires))fail(400,'Invalid session rotation');
 const u=yield* member(actor,syntheticOnly);if(u.password!==passwordHash)fail(401,'Credentials changed. Sign in again.');
 if(oldDigest){if(syntheticOnly){const prior=(yield stmt('SELECT u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?',oldDigest))[0];if(prior&&!synthetic(prior.email))throw Error('Only synthetic sessions may be modified.');}yield stmt('DELETE FROM sessions WHERE token=?',oldDigest);}
 yield stmt('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)',newDigest,actor,expires);return {ok:true};
}
export function* postPlan({actor,space=null,kind,category,txt,media=null,status,visibility,expires=null,title='',language='und',flags=[],syntheticOnly=false}){
 if(!['text','photo','short','video','audio'].includes(kind)||!['published','pending'].includes(status)||!['public','friends','followers','private'].includes(visibility)||typeof category!=='string'||typeof txt!=='string'||typeof title!=='string'||!['en','ur','ar','hi','bn','und'].includes(language)||!Array.isArray(flags))fail(400,'Invalid post');
 if(syntheticOnly&&(space!==null||media!==null||kind!=='text'||expires!==null))throw Error('Rehearsal supports synthetic personal text posts only.');
 yield* member(actor,syntheticOnly);
 const rows=yield stmt('INSERT INTO posts(user_id,space_id,kind,category,body,media,status,visibility,expires,title,language) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id',actor,space,kind,category,txt,media,status,visibility,expires,title,language);
 const id=Number(rows[0]?.id);if(!valid(id))throw Error('Invalid post ID');
 yield stmt("INSERT INTO moderation_checks(entity,entity_id,flags,audio_state,detail) VALUES('post',?,?,?,'') ON CONFLICT(entity,entity_id) DO UPDATE SET flags=excluded.flags,audio_state=excluded.audio_state,detail='',updated=CURRENT_TIMESTAMP",id,JSON.stringify(flags),['short','video','audio'].includes(kind)?'queued':'none');return {id,status};
}
