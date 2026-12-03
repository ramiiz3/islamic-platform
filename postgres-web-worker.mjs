import {workerData} from 'node:worker_threads';
import {normalizeRows,validateSocket} from './postgres-web-compat.mjs';
const {socket,port,signal:buffer}=workerData;const signal=new Int32Array(buffer);
const send=m=>{port.postMessage(m);Atomics.store(signal,0,1);Atomics.notify(signal,0)};
const reject=e=>send({error:e.message,code:e.code});
let client;
try{
 validateSocket(socket);const pg=await import('pg'),Client=pg.Client||pg.default.Client;
 client=new Client({host:socket,port:55432,user:'rehearsal_owner',database:'platform_rehearsal_fullweb',ssl:false,connectionTimeoutMillis:5000,statement_timeout:10000,options:'-c search_path=pg_catalog,platform_rehearsal'});
 await client.connect();const check=(await client.query("SELECT current_database() db,current_setting('listen_addresses') listen,(SELECT count(*) FROM platform_rehearsal.users WHERE email !~ '^rehearsal-[a-z0-9-]+@example[.]invalid$') bad")).rows[0];if(check.db!=='platform_rehearsal_fullweb'||check.listen!==''||Number(check.bad)!==0)throw Error('Only disposable synthetic PostgreSQL databases allowed');send({value:true});
 port.on('message',async m=>{try{if(m.op==='close'){await client.end();send({value:true});port.close();return}if(m.op!=='query')throw Error('Unknown compatibility request');const r=await client.query(m.text,m.values);send({value:{rows:normalizeRows(r),count:r.rowCount}})}catch(e){reject(e)}});
}catch(e){reject(e);if(client)await client.end().catch(()=>{});port.close();}
