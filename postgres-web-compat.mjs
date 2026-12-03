// Transitional adapter for disposable local compatibility testing ONLY.
// Synchronous waits deliberately preserve the existing SQLite call contract; never use for production.
import {Worker,MessageChannel,receiveMessageOnPort} from 'node:worker_threads';
import {realpathSync,statSync} from 'node:fs';
import {dirname} from 'node:path';
const identityTables=new Set(['users','spaces','posts','comments','verification','reports','notifications','admin_audit','community_events','conversations','messages','message_reports','course_assignments','course_quizzes','course_sessions','reward_ledger','kids_profiles','live_rooms','live_questions','live_reports','ad_campaigns','test_orders','test_payouts','gateway_test_orders','video_playlists','playlist_items','audio_playlists','audio_playlist_items']);
const utc="to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";
export function translate(sql,args=[],mode='all'){
 if(typeof sql!=='string'||!sql.trim())throw Error('Expected SQL statement');
 const named=args.length===1&&args[0]&&typeof args[0]==='object'&&!Array.isArray(args[0])&&!ArrayBuffer.isView(args[0]);
 const values=named?[]:[...args];let n=0;const names=new Map();
 // Protect literals and quoted identifiers while translating code tokens.
 const parts=sql.split(/('(?:[^']|'')*'|"(?:[^"]|"")*")/g);
 for(let i=0;i<parts.length;i+=2){parts[i]=parts[i]
 .replace(/\bunixepoch\(\)/gi,'floor(extract(epoch FROM clock_timestamp()))::bigint')
 .replace(/\bCURRENT_TIMESTAMP\b/gi,utc)
 .replace(/\binstr\s*\(/gi,'strpos(')
 .replace(/\bLIKE\b/gi,'ILIKE')
 .replace(/\bWHERE\s+1(?=\s*$|\s+(?:AND|OR|ORDER|GROUP|LIMIT)\b)/gi,'WHERE TRUE')
 .replace(/\bMAX\((best|last_read|completed|viewed),/gi,'GREATEST($1,')
 .replace(/\bMIN\(expires,/gi,'LEAST(expires,')
 .replace(/\b(shortViews|videoViews)\b/g,'"$1"')
 .replace(/\?|\$[a-zA-Z_][a-zA-Z0-9_]*/g,m=>{if(m==='?'){if(named)throw Error('Mixed parameter styles');return '$'+(++n)}if(!named||!Object.hasOwn(args[0],m))throw Error('Unknown named parameter '+m);if(!names.has(m)){values.push(args[0][m]);names.set(m,values.length)}return '$'+names.get(m)});}
 let text=parts.join('').trim();if(!named&&n!==values.length)throw Error('SQL parameter count mismatch');
 const ignore=/^INSERT OR IGNORE INTO /i.test(text);if(ignore)text=text.replace(/^INSERT OR IGNORE INTO /i,'INSERT INTO ')+' ON CONFLICT DO NOTHING';
 if(/^INSERT OR /i.test(text))throw Error('Unsupported SQLite conflict syntax');
 const table=text.match(/^INSERT INTO\s+([a-z_][a-z0-9_]*)\b/i)?.[1];
 if(mode==='run'&&identityTables.has(table)&&! /\bRETURNING\b/i.test(text))text+=' RETURNING id';
 return {text,values};
}
export function normalizeRows(result){return result.rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>{const field=result.fields?.find(f=>f.name===k);if(typeof v==='boolean')v=Number(v);else if(v!==null&&field&&[20,1700].includes(field.dataTypeID)){v=Number(v);if(!Number.isSafeInteger(v))throw Error('Unsafe PostgreSQL integer in '+k)}return [k,v]})));}
export function validateSocket(socket){if(typeof socket!=='string'||!/^\/tmp\/platform-pg-[A-Za-z0-9]+\/socket$/.test(socket))throw Error('Private generated PostgreSQL socket required');const parent=dirname(socket),p=statSync(parent),s=statSync(socket);if(realpathSync(parent)!==realpathSync(dirname(realpathSync(socket)))||!p.isDirectory()||!s.isDirectory()||p.uid!==process.getuid()||s.uid!==process.getuid()||(p.mode&0o077)||(s.mode&0o077))throw Error('Unsafe rehearsal socket permissions');return socket;}
export function createCompatibilityDb(socket){validateSocket(socket);const channel=new MessageChannel(),signal=new Int32Array(new SharedArrayBuffer(4));let closed=false,dead=false;
 const worker=new Worker(new URL('./postgres-web-worker.mjs',import.meta.url),{workerData:{socket,port:channel.port2,signal:signal.buffer},transferList:[channel.port2]});worker.on('error',()=>{dead=true});
 const receive=()=>{const wait=Atomics.wait(signal,0,0,15000);if(wait==='timed-out'){dead=true;void worker.terminate();throw Error('PostgreSQL compatibility worker timed out; rehearsal stopped')}const msg=receiveMessageOnPort(channel.port1)?.message;Atomics.store(signal,0,0);if(!msg)throw Error('Missing compatibility worker response');if(msg.error)throw Object.assign(Error(msg.error),{code:msg.code});return msg.value;};
 try{receive()}catch(e){void worker.terminate();throw e}
 const request=(payload)=>{if(closed||dead)throw Error('Compatibility worker unavailable');channel.port1.postMessage(payload);return receive();};
 return {prepare(sql){return {all(...args){return request({op:'query',...translate(sql,args) }).rows},get(...args){return request({op:'query',...translate(sql,args)}).rows[0]},run(...args){const r=request({op:'query',...translate(sql,args,'run')});return {changes:r.count,lastInsertRowid:r.rows[0]?.id??0}}}},exec(sql){const t=sql.trim();if(!['BEGIN IMMEDIATE','COMMIT','ROLLBACK'].includes(t))throw Error('Unexpected compatibility exec: '+t.slice(0,100));return request({op:'query',text:t==='BEGIN IMMEDIATE'?'BEGIN ISOLATION LEVEL SERIALIZABLE':t,values:[]})},close(){if(closed)return;try{if(!dead)request({op:'close'})}finally{closed=true;channel.port1.close();void worker.terminate();}}};
}
