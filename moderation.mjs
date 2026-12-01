import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
// Conservative triage, not a general-purpose language classifier. Never remove on a rule match.
export function textFlags(value){
 const s=String(value??'').normalize('NFKC').toLowerCase().replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g,'');
 const out=[];
 if((s.match(/https?:\/\/|www\./g)||[]).length>=5)out.push('Many external links');
 if(/\b(?:send|share|provide|enter|give)\b[\s\S]{0,55}\b(?:otp|one.time password|seed phrase|recovery phrase|bank password)\b/.test(s))out.push('Possible credential solicitation');
 if(/\b(?:guaranteed|double your|triple your)\b[\s\S]{0,45}\b(?:profit|money|returns|investment)\b/.test(s))out.push('Possible misleading financial promotion');
 return out;
}
export async function inspectAudio(file,{model=process.env.MODERATION_YAMNET_MODEL,python=process.env.MODERATION_PYTHON||'python3',worker,ffprobe=process.env.MODERATION_FFPROBE||'ffprobe'}={}){
 let streams;try{const r=await exec(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm,mp3,wav,ogg','-show_entries','stream=codec_type:format=duration','-of','json',file],{timeout:10000,maxBuffer:65536});streams=JSON.parse(r.stdout);}catch{return {state:'unavailable',detail:'Media probe unavailable or unreadable; manual review required.'}}
 if(!Array.isArray(streams.streams)||!streams.streams.length)return {state:'unavailable',detail:'No readable streams; manual review required.'};
 if(!streams.streams.some(x=>x.codec_type==='audio'))return {state:'no-audio',detail:'No audio stream reported by probe; visual review still required.'};
 if(!model)return {state:'manual',detail:'Audio stream present. Instrument classifier not configured; listen manually.'};
 try{const r=await exec(python,[worker,file,model],{timeout:120000,maxBuffer:65536,env:{...process.env,TF_CPP_MIN_LOG_LEVEL:'3',CUDA_VISIBLE_DEVICES:'-1'}});const d=JSON.parse(r.stdout);if(!['flagged','uncertain'].includes(d.state)||typeof d.detail!=='string')throw Error('Invalid classifier output');return {state:d.state,detail:d.detail.slice(0,500)}}catch{return {state:'unavailable',detail:'Instrument classifier failed or timed out; manual review required.'}}
}
