import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,readFile,writeFile,mkdir,readdir,stat,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {prepareVideo} from './video-worker.mjs';
const ff=process.env.FFMPEG_BIN||'ffmpeg',fp=process.env.FFPROBE_BIN||'ffprobe';
let available=true;try{execFileSync(ff,['-version'],{stdio:'ignore'});execFileSync(fp,['-version'],{stdio:'ignore'});}catch{available=false;}
test('real encoding, multiple HLS renditions, audio and private outputs',{skip:!available,timeout:120000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'video-worker-test-'));try{
 const input=join(root,'source.mp4'),out=join(root,'prepared');execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=size=960x540:rate=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','5','-c:v','libx264','-threads','2','-c:a','aac',input]);
 const result=await prepareVideo(input,out,{kind:'short'});assert.equal(result.status,'prepared-private');assert.equal(result.hasAudio,true);assert.equal(result.moderation,'not-reviewed');assert.equal(result.renditions.length,2);assert.equal(result.renditions[0].width,640);assert.equal(result.renditions[1].width,960);
 assert.match(await readFile(join(out,'master.m3u8'),'utf8'),/RESOLUTION=640x360/);assert.ok((await stat(join(out,'thumbnail.jpg'))).size>0);assert.equal((await stat(out)).mode&0o777,0o700);
 for(const r of result.renditions){assert.ok(r.segments>=2);const data=JSON.parse(execFileSync(fp,['-v','error','-show_streams','-of','json',join(out,r.mp4)],{encoding:'utf8'}));assert.ok(data.streams.some(s=>s.codec_name==='aac'));assert.ok(data.streams.some(s=>s.codec_name==='h264'));execFileSync(ff,['-v','error','-i',join(out,r.playlist),'-f','null','-']);}
 assert.deepEqual(JSON.parse(await readFile(join(out,'manifest.json'),'utf8')),result);assert.ok(!(await readdir(out)).includes('input.bin'));await assert.rejects(prepareVideo(input,out),/already exists/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('invalid, oversized, symlink and public-output inputs rejected',{timeout:30000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'video-worker-reject-'));try{const input=join(root,'bad.mp4');await writeFile(input,'not video');const out=join(root,'out');await assert.rejects(prepareVideo(input,out));await symlink(input,join(root,'link'));await assert.rejects(prepareVideo(join(root,'link'),out),/regular video/);await mkdir(join(root,'public'));await assert.rejects(prepareVideo(input,join(root,'public','out')),/private output/);await writeFile(join(root,'big'),Buffer.alloc(30*1024*1024+1));await assert.rejects(prepareVideo(join(root,'big'),out),/30 MiB/);assert.ok(!(await readdir(root)).some(f=>f==='out'||f.startsWith('.video-prep-')));}finally{await rm(root,{recursive:true,force:true});}
});
test('short duration limit and silent video preservation',{skip:!available,timeout:90000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'video-worker-duration-'));try{const input=join(root,'long.mp4');execFileSync(ff,['-v','error','-f','lavfi','-i','color=size=64x64:rate=1','-t','181','-c:v','libx264','-threads','1',input]);await assert.rejects(prepareVideo(input,join(root,'long-out'),{kind:'short'}),/180 seconds/);const silent=join(root,'silent.mp4');execFileSync(ff,['-v','error','-f','lavfi','-i','color=size=128x256:rate=15','-t','2','-c:v','libx264','-threads','1',silent]);const result=await prepareVideo(silent,join(root,'silent-out'));assert.equal(result.hasAudio,false);assert.equal(result.renditions.length,1);assert.equal(result.renditions[0].height,256);assert.equal(result.renditions[0].width,128);}finally{await rm(root,{recursive:true,force:true});}
});
