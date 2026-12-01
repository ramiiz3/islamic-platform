import {mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
// Never break a lock automatically: a crashed process requires operator review.
export function lockStorage(data,mode){
 const path=join(data,'.platform-lock');
 mkdirSync(data,{recursive:true,mode:0o700});
 try{mkdirSync(path,{mode:0o700})}catch(e){if(e.code==='EEXIST')throw Error('Data directory locked. Stop the server/backup first. If it crashed, verify no process is using the data before removing .platform-lock.');throw e}
 try{writeFileSync(join(path,'info.json'),JSON.stringify({pid:process.pid,mode,started:new Date().toISOString()}),{mode:0o600});}catch(e){rmSync(path,{recursive:true,force:true});throw e}
 let done=false;const release=()=>{if(!done){done=true;rmSync(path,{recursive:true,force:true})}};
 process.once('exit',release);return release;
}
export function checkAdminLock(data){try{const l=JSON.parse(readFileSync(join(data,'.platform-lock','info.json'),'utf8'));if(l.mode!=='server')throw Error('Backup/restore in progress. Try again after it finishes.')}catch(e){if(e.code!=='ENOENT')throw e}}
