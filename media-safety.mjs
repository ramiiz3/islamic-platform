import {createConnection} from 'node:net';
import {isAbsolute} from 'node:path';

// Private Unix socket only. Never trust a client-supplied endpoint or expose clamd over TCP.
export function safetyConfig(env=process.env){
 const mode=env.MEDIA_SCAN_MODE||'off',socket=env.CLAMD_SOCKET||'',photo=env.PHOTO_REVIEW_MODE||'instant';
 if(!['off','required'].includes(mode)||!['instant','manual'].includes(photo))throw Error('Invalid media safety configuration.');
 if(mode==='required'&&(!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100))throw Error('MEDIA_SCAN_MODE=required needs a private absolute CLAMD_SOCKET path.');
 return Object.freeze({mode,socket,photo});
}
export function scanBuffer(buffer,{socket,timeoutMs=15000}={}){
 if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>30*1024*1024||typeof socket!=='string'||!isAbsolute(socket))return Promise.resolve('unavailable');
 return new Promise(resolve=>{
  let done=false,submitted=false,reply=Buffer.alloc(0),client,timer;
  function finish(state){if(done)return;done=true;clearTimeout(timer);client?.destroy();resolve(state);}
  try{client=createConnection({path:socket});}catch{return finish('unavailable');}
  timer=setTimeout(()=>finish('unavailable'),timeoutMs);
  client.on('error',()=>finish('unavailable'));client.on('close',()=>finish('unavailable'));
  client.on('data',chunk=>{
   if(done)return;if(reply.length+chunk.length>4096)return finish('unavailable');reply=Buffer.concat([reply,chunk]);
   const end=reply.indexOf(0);if(end===-1)return;
   const result=reply.subarray(0,end).toString('utf8');
   if(end!==reply.length-1)return finish('unavailable');
   if(/^stream: [^\r\n]+ FOUND$/.test(result))return finish('infected');
   finish(submitted&&result==='stream: OK'?'clean':'unavailable');
  });
  client.once('connect',()=>{
   if(done)return;const chunks=[Buffer.from('zINSTREAM\0')];
   for(let i=0;i<buffer.length;i+=65536){const part=buffer.subarray(i,i+65536),len=Buffer.alloc(4);len.writeUInt32BE(part.length);chunks.push(len,part);}
   chunks.push(Buffer.alloc(4));
   client.write(Buffer.concat(chunks),err=>{if(err)finish('unavailable');});submitted=true;
  });
 });
}
export function createMediaSafety(config){
 const counts={clean:0,infected:0,unavailable:0};
 return {status:()=>({malwareMode:config.mode,photoReview:config.photo,counts:{...counts},scope:'new uploads; counters since server start'}),async check(buffer){
  if(config.mode==='off')return;
  const verdict=await scanBuffer(buffer,config);counts[verdict]++;
  if(verdict==='infected')throw Object.assign(Error('Upload rejected by malware screening.'),{status:422});
  if(verdict!=='clean')throw Object.assign(Error('Media security scanner unavailable. Try again later.'),{status:503});
 }};
}
export function postSafetyFlags(flags,kind,config){return kind==='photo'&&config.photo==='manual'?[...flags,'Photo requires manual visual review']:[...flags];}
