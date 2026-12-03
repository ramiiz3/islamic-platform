// Private offline video preparation. Never serve these files as public static assets.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {promises as fs} from 'node:fs';
import {resolve,join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile), MiB=1024*1024;
const tools={ffmpeg:process.env.FFMPEG_BIN||'ffmpeg',ffprobe:process.env.FFPROBE_BIN||'ffprobe'};
async function invoke(tool,args,cwd,timeout=120000){
 try{return (await exec(tools[tool],args,{cwd,timeout,killSignal:'SIGKILL',maxBuffer:1024*1024,env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C'}})).stdout;}
 catch(e){throw Error(e.code==='ENOENT'?`${tool} is not installed. Install FFmpeg on the dedicated local worker.`:`${tool} failed or exceeded its processing limit.`);}
}
const localInput=['-protocol_whitelist','file,pipe','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm','-probesize','5000000','-analyzeduration','5000000'];
async function probe(input,cwd,restrict=true){return JSON.parse(await invoke('ffprobe',['-v','error',...(restrict?localInput:[]),'-show_entries','format=duration,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate:stream_disposition=attached_pic:stream_side_data=rotation','-of','json',input],cwd,15000));}
function validate(info,kind){
 const duration=Number(info.format?.duration), limit=kind==='short'?180:600;
 if(!Number.isFinite(duration)||duration<=0||duration>limit)throw Error(`Video duration must be between 0 and ${limit} seconds.`);
 const videos=info.streams?.filter(s=>s.codec_type==='video'&&!s.disposition?.attached_pic)||[], audios=info.streams?.filter(s=>s.codec_type==='audio')||[];
 if(videos.length!==1||audios.length>1)throw Error('Use one video track and at most one audio track.');
 const v=videos[0]; if(!Number.isInteger(v.width)||!Number.isInteger(v.height)||v.width<2||v.height<2||v.width>4096||v.height>4096||v.width*v.height>3840*2160)throw Error('Unsupported video dimensions.');
 const [n,d]=String(v.avg_frame_rate).split('/').map(Number);if(!Number.isFinite(n/d)||n/d<=0||n/d>120)throw Error('Unsupported frame rate.');
 return {duration,video:v,audio:audios[0]};
}
// A trusted operator must provide an output directory outside the website, media and database directories.
export async function prepareVideo(input,output,{kind='video'}={}){
 if(!['short','video'].includes(kind))throw Error('Choose short or video.');
 input=resolve(input);output=resolve(output);const parent=dirname(output);
 const source=await fs.lstat(input);if(!source.isFile()||source.size<1||source.size>30*MiB)throw Error('Input must be a regular video file up to 30 MiB.');
 const realParent=await fs.realpath(parent);if(realParent.split(/[\\/]/).some(x=>['public','media','hbuilds','data'].includes(x)))throw Error('Use a separate private output directory.');
 output=join(realParent,basename(output));try{await fs.lstat(output);throw Error('Output already exists; choose a new directory.');}catch(e){if(e.code!=='ENOENT')throw e;}
 const work=await fs.mkdtemp(join(realParent,'.video-prep-'));await fs.chmod(work,0o700);
 try{
  const local=join(work,'input.bin');await fs.copyFile(input,local);await fs.chmod(local,0o600);
  const copied=await fs.stat(local);if(copied.size!==source.size||copied.size>30*MiB)throw Error('Input changed during copying.');
  const {duration,video,audio}=validate(await probe(local,work),kind);
  const rotated=video.side_data_list?.some(x=>Math.abs(Number(x.rotation))%180===90);const w=rotated?video.height:video.width,h=rotated?video.width:video.height;
  const sizes=[{name:'low',max:640,rate:600000},{name:'standard',max:1280,rate:1600000}];
  const renditions=[];let last='';
  for(const r of sizes){
   const scale=Math.min(1,r.max/Math.max(w,h)), width=Math.max(2,Math.floor(w*scale/2)*2),height=Math.max(2,Math.floor(h*scale/2)*2),dims=`${width}x${height}`;if(dims===last)continue;last=dims;
   const mp4=`${r.name}.mp4`, playlist=`${r.name}.m3u8`;
   await invoke('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n','-max_alloc','134217728','-threads','2',...localInput,'-i',local,'-map',`0:${video.index}`,...(audio?['-map',`0:${audio.index}`]:['-an']),'-map_metadata','-1','-map_chapters','-1','-sn','-dn','-vf',`scale=${width}:${height},setsar=1,fps=30`,'-filter_threads','1','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-threads','2','-b:v',String(r.rate),'-maxrate',String(r.rate),'-bufsize',String(r.rate*2),'-g','120','-keyint_min','120','-sc_threshold','0','-flags','+cgop',...(audio?['-c:a','aac','-b:a','96k','-ac','2','-ar','48000']:[]),'-t',String(duration+0.1),'-fs',String(150*MiB),'-movflags','+faststart',mp4],work);
   const verified=await probe(mp4,work);const actual=Number(verified.format?.duration),v=verified.streams.find(s=>s.codec_type==='video');if(!Number.isFinite(actual)||Math.abs(actual-duration)>0.6||v?.width!==width||v?.height!==height||!!verified.streams.find(s=>s.codec_type==='audio')!==!!audio)throw Error('Output validation failed.');
   await invoke('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n','-protocol_whitelist','file,pipe','-i',mp4,'-map','0:v:0','-map','0:a:0?','-c','copy','-f','hls','-hls_time','4','-hls_playlist_type','vod','-hls_flags','independent_segments','-hls_segment_filename',`${r.name}-%05d.ts`,playlist],work);
   const pl=await fs.readFile(join(work,playlist),'utf8');const segments=pl.split(/\r?\n/).filter(s=>s&&!s.startsWith('#'));if(!pl.includes('#EXT-X-ENDLIST')||!segments.length||segments.some(s=>!new RegExp(`^${r.name}-[0-9]{5}\\.ts$`).test(s)))throw Error('Invalid generated playlist.');
   for(const segment of segments)if(!(await fs.stat(join(work,segment))).size)throw Error('Empty generated segment.');
   renditions.push({name:r.name,width,height,mp4,playlist,segments:segments.length,bytes:(await fs.stat(join(work,mp4))).size,bandwidth:Math.ceil((r.rate+(audio?96000:0))*1.2)});
  }
  await invoke('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n','-protocol_whitelist','file,pipe','-i',renditions[0].mp4,'-frames:v','1','-vf','scale=320:-2','-threads','1','thumbnail.jpg'],work);
  const master='#EXTM3U\n#EXT-X-VERSION:3\n'+renditions.map(r=>`#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.width}x${r.height}\n${r.playlist}\n`).join('');await fs.writeFile(join(work,'master.m3u8'),master,{mode:0o600});
  await fs.unlink(local);const files=await fs.readdir(work);let total=0;for(const file of files){const f=join(work,file);total+=(await fs.stat(f)).size;await fs.chmod(f,0o600);}if(total>500*MiB)throw Error('Prepared media exceeds output budget.');
  const result={status:'prepared-private',kind,durationSeconds:duration,sourceBytes:source.size,outputBytes:total,hasAudio:!!audio,moderation:'not-reviewed',master:'master.m3u8',thumbnail:'thumbnail.jpg',renditions};
  await fs.writeFile(join(work,'manifest.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
  // Reserve the destination exclusively before transferring the completed private bundle.
  await fs.mkdir(output,{mode:0o700});try{for(const f of await fs.readdir(work))await fs.rename(join(work,f),join(output,f));}catch(e){await fs.rm(output,{recursive:true,force:true});throw e;}
  return result;
 }finally{await fs.rm(work,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [input,output,kind='video']=process.argv.slice(2);if(!input||!output){console.error('Usage: npm run video:prepare -- INPUT PRIVATE_OUTPUT_DIRECTORY [video|short]');process.exitCode=1;}else try{console.log(JSON.stringify(await prepareVideo(input,output,{kind}),null,2));}catch(e){console.error('Video preparation stopped: '+e.message);process.exitCode=1;}
}
