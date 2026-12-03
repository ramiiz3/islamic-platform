import {createHash,createHmac} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
const sha=b=>createHash('sha256').update(b).digest('hex');
const hmac=(key,value)=>createHmac('sha256',key).update(value).digest();
const empty=Buffer.alloc(0);
const fail=(status,message)=>Object.assign(new Error(message),{status});
export function signObject({method,host,path,access,secret,body=empty,headers={},now=new Date(),region='auto'}){
 const date=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=date.slice(0,8),hash=sha(body);
 const signed={...headers,host,'x-amz-content-sha256':hash,'x-amz-date':date};
 const names=Object.keys(signed).sort(),canonical=names.map(k=>k+':'+String(signed[k]).trim().replace(/\s+/g,' ')+'\n').join(''),list=names.join(';');
 const scope=`${day}/${region}/s3/aws4_request`,request=[method,path,'',canonical,list,hash].join('\n');
 const key=hmac(hmac(hmac(hmac('AWS4'+secret,day),region),'s3'),'aws4_request');
 const signature=hmac(key,['AWS4-HMAC-SHA256',date,scope,sha(request)].join('\n')).toString('hex');
 return {...signed,authorization:`AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${list}, Signature=${signature}`};
}
export function storageConfig(env=process.env){
 const mode=env.MEDIA_STORAGE||'local';if(!['local','r2'].includes(mode))throw Error('MEDIA_STORAGE must be local or r2');
 if(mode==='local')return null;
 const account=env.R2_ACCOUNT_ID||'',bucket=env.R2_BUCKET||'',access=env.R2_ACCESS_KEY_ID||'',secret=env.R2_SECRET_ACCESS_KEY||'';
 if(!/^[a-f0-9]{32}$/i.test(account)||!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)||!access||!secret||/\s/.test(access+secret))throw Error('R2 configuration incomplete. Set account ID, private bucket and scoped S3 credentials.');
 return {host:`${account}.r2.cloudflarestorage.com`,bucket,access,secret};
}
export function createR2(config,fetcher=globalThis.fetch){
 if(!config)return null;
 async function request(method,key,{body=empty,mime,range,signal}={}){
  if(!/^(media|voice)\/[a-f0-9]{40}$/.test(key))throw Error('Invalid object key');
  const path=`/${config.bucket}/${key}`,headers=signObject({...config,method,path,body,headers:{...(mime?{'content-type':mime}:{}),...(range?{range}:{})}});
  let result;try{result=await fetcher(`https://${config.host}${path}`,{method,headers,body:method==='PUT'?body:undefined,redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(90000)]):AbortSignal.timeout(90000)});}catch{throw fail(503,'Cloud media storage temporarily unavailable.');}
  if(![200,201,204,206].includes(result.status)){await result.body?.cancel().catch(()=>{});throw fail(result.status===416?416:503,'Cloud media storage temporarily unavailable.');}return result;
 }
 return {async put(key,body,mime){const r=await request('PUT',key,{body,mime});await r.body?.cancel();},async read(key,size){const r=await request('GET',key);if(Number(r.headers.get('content-length'))!==size||size>30*1024*1024){await r.body?.cancel();throw fail(503,'Media size mismatch.');}const chunks=[];let n=0;for await(const c of r.body){n+=c.length;if(n>size)throw fail(503,'Media size mismatch.');chunks.push(c);}if(n!==size)throw fail(503,'Media size mismatch.');return Buffer.concat(chunks);},async serve(req,res,key,mime,size){
  const common={'Content-Type':mime,'Cache-Control':'private, no-store','Accept-Ranges':'bytes'};
  if(!['GET','HEAD'].includes(req.method))throw fail(405,'Method not allowed');
  let range,expected=size,status=200;const raw=req.headers.range;
  if(raw){const match=/^bytes=(\d*)-(\d*)$/.exec(raw);let start,end; if(match&&(match[1]||match[2])&&size>0){if(!match[1]){const suffix=Number(match[2]);if(Number.isSafeInteger(suffix)&&suffix>0){start=Math.max(0,size-suffix);end=size-1;}}else{start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}}
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||end>=size){res.writeHead(416,{...common,'Content-Range':`bytes */${size}`,'Content-Length':0});return res.end();}range=`bytes=${start}-${end}`;expected=end-start+1;status=206;common['Content-Range']=`bytes ${start}-${end}/${size}`;
  }
  // Do not expose a reusable signed URL; access is checked by the application each request.
  const abort=new AbortController();const close=()=>abort.abort();res.once('close',close);
  try{const r=await request(req.method,key,{range,signal:abort.signal});if(r.status!==status||Number(r.headers.get('content-length'))!==expected||range&&r.headers.get('content-range')!==common['Content-Range']||r.headers.get('content-encoding')){await r.body?.cancel();throw fail(503,'Cloud media response mismatch.');}res.writeHead(status,{...common,'Content-Length':expected});if(req.method==='HEAD')return res.end();await pipeline(Readable.fromWeb(r.body),res);}finally{res.off('close',close);}
 }};
}
export const MiB=1024*1024;
export function uploadLimits(env=process.env){const get=(key,d)=>{const n=Number(env[key]||d);if(!Number.isSafeInteger(n)||n<1||n>1000000)throw Error('Invalid '+key);return n*MiB;};return {memberDaily:get('MEDIA_MEMBER_DAILY_MB',200),platformDaily:get('MEDIA_PLATFORM_DAILY_MB',2048),total:get('MEDIA_TOTAL_MB',10240)};}
