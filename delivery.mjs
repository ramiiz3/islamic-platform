import {createReadStream,readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {join,extname} from 'node:path';
// Only explicitly public, immutable-for-this-process assets enter this cache.
export function staticDelivery(root,types,names){
 const assets=new Map(names.map(name=>{const data=readFileSync(join(root,name));const gzip=/\.(html|js|css|svg|webmanifest)$/.test(name)&&data.length>=1024?gzipSync(data,{level:6}):null;return [name,{data,gzip,mime:types[extname(name)]||'application/octet-stream'}]}));
 for(const a of assets.values()){a.etag='"'+createHash('sha256').update(a.data).digest('hex')+'"';if(a.gzip)a.gzipTag='"'+createHash('sha256').update(a.gzip).digest('hex')+'"';}
 return (req,res,name)=>{const a=assets.get(name);if(!a)return false;if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD','Cache-Control':'no-store'});res.end();return true;}
 const accepts=String(req.headers['accept-encoding']||'').split(',').some(v=>{const [coding,...params]=v.trim().split(';');return coding.toLowerCase()==='gzip'&&!params.some(p=>/^\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(p));});const compressed=!!a.gzip&&accepts,buf=compressed?a.gzip:a.data,tag=compressed?a.gzipTag:a.etag;
 const headers={'Content-Type':a.mime,'Cache-Control':'no-cache',ETag:tag,'Vary':'Accept-Encoding',...(compressed?{'Content-Encoding':'gzip'}:{})};
 if(String(req.headers['if-none-match']||'').split(',').map(x=>x.trim().replace(/^W\//,'')).some(x=>x==='*'||x===tag)){res.writeHead(304,headers);res.end();return true;}
 res.writeHead(200,{...headers,'Content-Length':buf.length});res.end(req.method==='HEAD'?undefined:buf);return true;};
}
// Authorization must be completed by the caller before accessing private files.
export function sendFile(req,res,file,mime,headers={}){
 const size=statSync(file).size;const common={'Content-Type':mime,'Cache-Control':'private, no-store','Accept-Ranges':'bytes',...headers};
 let start=0,end=size-1,status=200;const range=req.headers.range;
 if(range){const m=/^bytes=(\d*)-(\d*)$/.exec(range);let valid=!!m&&!!(m[1]||m[2])&&size>0;if(valid){if(!m[1]){const n=Number(m[2]);valid=Number.isSafeInteger(n)&&n>0;start=Math.max(0,size-n);}else{start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),size-1):size-1;valid=Number.isSafeInteger(start)&&(!m[2]||Number.isSafeInteger(Number(m[2])))&&start>=0&&start<=end&&start<size;}}if(!valid){res.writeHead(416,{...common,'Content-Range':`bytes */${size}`,'Content-Length':0});return res.end();}status=206;common['Content-Range']=`bytes ${start}-${end}/${size}`;}
 res.writeHead(status,{...common,'Content-Length':Math.max(0,end-start+1)});if(req.method==='HEAD'||size===0)return res.end();const stream=createReadStream(file,{start,end});stream.on('error',()=>res.destroy());res.once('close',()=>stream.destroy());return stream.pipe(res);
}
