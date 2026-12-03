// Shared parameterized transaction plans. Callers authenticate sessions and validate input.
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const stmt=(sql,...args)=>({sql,args});
const valid=id=>Number.isSafeInteger(id)&&id>0;
const synthetic=email=>typeof email==='string'&&/^rehearsal-[a-z0-9-]+@example\.invalid$/.test(email);
const safeId=v=>{const n=Number(v);if(!valid(n))throw Error('Invalid generated database ID');return n};
function checkSynthetic(rows,only){if(only&&rows.some(r=>!synthetic(r.email)))throw Error('Only synthetic rehearsal accounts may be modified.');}
export function* registerPlan({name,email,passwordHash,kind,code='',syntheticOnly=false}){
 if(typeof name!=='string'||!name||name.length>70||typeof email!=='string'||email!==email.toLowerCase()||email.length>160||!/^\S+@\S+\.\S+$/.test(email)||typeof passwordHash!=='string'||!/^\w{32}:[a-f0-9]{128}$/.test(passwordHash)||typeof kind!=='string'||!kind||typeof code!=='string'||code.length>24)fail(400,'Invalid registration');
 if(syntheticOnly&&!synthetic(email))throw Error('Only synthetic rehearsal accounts may be modified.');
 if((yield stmt('SELECT id FROM users WHERE email=?',email)).length)fail(409,'Email already registered');
 const ref=code?(yield stmt("SELECT c.user_id,x.email FROM reward_codes c JOIN users x ON x.id=c.user_id WHERE c.code=? AND x.status='active'",code))[0]:null;
 if(code&&!ref)fail(400,'Invalid referral code');if(ref)checkSynthetic([ref],syntheticOnly);
 // ON CONFLICT avoids a unique violation even if two requests race for the same email.
 const rows=yield stmt('INSERT INTO users(name,email,password,kind) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id',name,email,passwordHash,kind);
 if(!rows.length)fail(409,'Email already registered');const id=safeId(rows[0].id);
 yield stmt('INSERT INTO reward_claims(user_id,referrer) VALUES(?,?)',id,ref?safeId(ref.user_id):null);
 return id;
}
export function* checkConversation({actor,conversation,syntheticOnly=false}){
 if(!valid(actor)||!valid(conversation))fail(400,'Invalid conversation');
 const c=(yield stmt('SELECT kind FROM conversations WHERE id=?',conversation))[0];
 const members=yield stmt('SELECT x.id,x.status,x.email,cm.active FROM conversation_members cm JOIN users x ON x.id=cm.user_id WHERE cm.conversation_id=?',conversation);
 checkSynthetic(members,syntheticOnly);const active=members.filter(x=>Number(x.active)===1);
 if(!c||!active.some(x=>Number(x.id)===actor&&x.status==='active'))fail(404,'Conversation unavailable');
 if(c.kind==='direct'){
  if(active.length!==2||active.some(x=>x.status!=='active'))fail(404,'Conversation unavailable');
  const a=safeId(active[0].id),b=safeId(active[1].id);
  if(!(yield stmt("SELECT 1 FROM friends WHERE status='accepted' AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))",a,b,b,a)).length)fail(404,'Conversation unavailable');
 }
 if((yield stmt('SELECT 1 FROM conversation_members cm JOIN blocks b ON ((b.user_id=? AND b.target=cm.user_id) OR (b.target=? AND b.user_id=cm.user_id)) WHERE cm.conversation_id=? AND cm.user_id<>? LIMIT 1',actor,actor,conversation,actor)).length)fail(404,'Conversation unavailable');
 return true;
}
export function* textMessagePlan({actor,conversation,text,syntheticOnly=false}){
 if(typeof text!=='string'||!text.trim()||text.length>4000)fail(400,'Write a message');
 yield* checkConversation({actor,conversation,syntheticOnly});
 const rows=yield stmt("INSERT INTO messages(conversation_id,sender,kind,body,voice_key,mime) VALUES(?,?,'text',?,NULL,NULL) RETURNING id",conversation,actor,text);
 return safeId(rows[0].id);
}
export function* redeemPlan({actor,item,syntheticOnly=false}){
 if(!valid(actor)||item!=='supporter')fail(400,'Unknown reward');
 const member=(yield stmt('SELECT status,email FROM users WHERE id=?',actor))[0];
 if(!member||member.status!=='active')fail(403,'Account unavailable');checkSynthetic([member],syntheticOnly);
 if((yield stmt('SELECT 1 FROM reward_unlocks WHERE user_id=? AND item=?',actor,item)).length)fail(409,'Already unlocked');
 const n=Number((yield stmt('SELECT COALESCE(SUM(delta),0) n FROM reward_ledger WHERE user_id=?',actor))[0].n);
 if(!Number.isSafeInteger(n))throw Error('Unsafe reward balance');if(n<100)fail(409,'Not enough coins');
 yield stmt('INSERT INTO reward_unlocks(user_id,item) VALUES(?,?)',actor,item);
 yield stmt('INSERT INTO reward_ledger(user_id,delta,event,description) VALUES(?,?,?,?)',actor,-100,'redeem:supporter:'+actor,'Supporter profile decoration');
 return {balance:n-100};
}
export function sqlitePlan(db,plan){db.exec('BEGIN IMMEDIATE');try{let next=plan.next();while(!next.done){const {sql,args}=next.value,s=db.prepare(sql);next=plan.next(sql.startsWith('SELECT ')||/ RETURNING (?:key AS )?id$/.test(sql)?s.all(...args):(s.run(...args),[]));}db.exec('COMMIT');return next.value;}catch(e){db.exec('ROLLBACK');throw e;}}
