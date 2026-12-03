// Offline copy only: never delete source files. Requires an existing verified database backup.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,lstatSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {lockStorage} from './storage-lock.mjs';
import {storageConfig,createR2,MiB,uploadLimits} from './cloud-storage.mjs';
const data=resolve(process.env.DATA_DIR||'data'),cfg=storageConfig();
if(!cfg||!existsSync(join(data,'platform.sqlite'))||process.argv[2]!=='--copy')throw Error('Set R2 credentials and DATA_DIR; stop the server and run node migrate-media.mjs --copy after an independent verified backup.');
const unlock=lockStorage(data,'media-migration');let db;
try{
 db=new DatabaseSync(join(data,'platform.sqlite'));const q=(sql,...a)=>db.prepare(sql).all(...a),one=(sql,...a)=>db.prepare(sql).get(...a),run=(sql,...a)=>db.prepare(sql).run(...a);
 const target=cfg.host+'/'+cfg.bucket,previous=one("SELECT value FROM settings WHERE key='media_r2_target'");if(previous&&previous.value!==target)throw Error('R2 target mismatch.');
 const rows=q(`SELECT 'media/'||id key,owner,mime,size FROM media UNION ALL SELECT 'voice/'||voice_key key,sender owner,mime,NULL size FROM messages WHERE voice_key IS NOT NULL`);
 const work=[];let total=0;for(const row of rows){if(!/^(media|voice)\/[a-f0-9]{40}$/.test(row.key))throw Error('Invalid media key');const obj=one('SELECT * FROM media_objects WHERE key=?',row.key);if(obj?.backend==='r2'){if(obj.state!=='ready')throw Error('Review reserved cloud object first');continue;}if(obj&&obj.state!=='ready')throw Error('Review reserved local object first');const file=join(data,row.key),st=lstatSync(file);if(!st.isFile()||st.size<1||st.size>30*MiB||row.size!==null&&row.size!==st.size||obj&&obj.size!==st.size)throw Error('Invalid local object '+row.key);work.push({...row,size:st.size,file,existing:!!obj});total+=st.size;}
 const existing=one('SELECT COALESCE(SUM(size),0) n FROM media_objects').n,additional=work.filter(x=>!x.existing).reduce((a,b)=>a+b.size,0);if(existing+additional>uploadLimits().total)throw Error('Migration would exceed MEDIA_TOTAL_MB. Review usage first.');
 run("INSERT INTO settings(key,value) VALUES('media_r2_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",target);
 const r2=createR2(cfg),sha=x=>createHash('sha256').update(x).digest('hex');let copied=0;
 for(const row of work){const b=readFileSync(row.file);if(b.length!==row.size)throw Error('File changed during migration.');await r2.put(row.key,b,row.mime);const remote=await r2.read(row.key,row.size);if(sha(remote)!==sha(b))throw Error('Cloud read-back checksum mismatch.');run(`INSERT INTO media_objects(key,owner,size,mime,backend,state) VALUES(?,?,?,?,'r2','ready') ON CONFLICT(key) DO UPDATE SET backend='r2',state='ready'`,row.key,row.owner,row.size,row.mime);copied++;}
 console.log(JSON.stringify({copied,bytes:total,localFilesRetained:true}));
}finally{db?.close();unlock();}
