"""Optional local YAMNet triage. Requires a trusted local SavedModel, tensorflow and ffmpeg.
No uploaded audio is sent to a network service. Never certifies vocal-only content.
"""
import sys, subprocess, json, csv, io, os
import numpy as np
import tensorflow as tf
if len(sys.argv)!=3 or not os.path.isdir(sys.argv[2]):
    raise SystemExit('A trusted local YAMNet SavedModel directory is required')
file, model_path = sys.argv[1:]
# Limit processing to first 120s; every outcome requires full human review.
raw = subprocess.run([os.environ.get('MODERATION_FFMPEG','ffmpeg'),'-nostdin','-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm,mp3,wav,ogg','-i',file,'-map','0:a:0','-t','120','-ac','1','-ar','16000','-f','f32le','pipe:1'],check=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=35).stdout
wave = np.frombuffer(raw,dtype='<f4')
if wave.size < 1600: raise SystemExit('Insufficient audio')
model = tf.saved_model.load(model_path)
with tf.io.gfile.GFile(model.class_map_path().numpy().decode(),'r') as f:
    labels=[r['display_name'] for r in csv.DictReader(io.StringIO(f.read()))]
# Specific instrument labels, not singing or generic music (vocal recitation may match those).
terms=('guitar','piano','keyboard (musical)','organ','synthesizer','drum','percussion','cymbal','violin','cello','flute','saxophone','trumpet','trombone','clarinet','accordion','harp','sitar','tabla','musical instrument','bass guitar','banjo','ukulele','xylophone','marimba','oboe','bassoon','harmonica')
indices=[i for i,label in enumerate(labels) if any(t in label.lower() for t in terms)]
if not indices: raise SystemExit('Unexpected model labels')
peaks=np.zeros(len(labels))
for start in range(0,len(wave),16000*10):
    scores,_,_=model(tf.convert_to_tensor(wave[start:start+16000*10],dtype=tf.float32))
    peaks=np.maximum(peaks,np.max(scores.numpy(),axis=0))
rank=sorted(indices,key=lambda i:peaks[i],reverse=True)[:3]
hits=[i for i in rank if peaks[i]>=0.35]
msg='First %.1f seconds sampled; full human review required. '%(wave.size/16000)
msg+=('Possible instrument signals: '+', '.join('%s (%.2f)'%(labels[i],peaks[i]) for i in hits)) if hits else 'No strong instrument signal in sampled audio; not a clearance.'
print(json.dumps({'state':'flagged' if hits else 'uncertain','detail':msg}))
