#!/usr/bin/env python3
"""Create a verified private snapshot, or migrate a quiesced source to persistent storage.
No source rows are changed. Never use --cutover while the old site can accept requests.
Requires Python 3.7+ (SQLite online backup API). No third-party modules.
"""
import argparse, hashlib, json, os, pathlib, re, shutil, sqlite3, sys, tempfile, time, urllib.parse, urllib.request, zipfile
from pathlib import Path
os.umask(0o077)

def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
    return h.hexdigest()

def copy_checked(src,dst,size=None):
    if src.is_symlink() or not src.is_file(): raise RuntimeError('Missing or unsafe referenced file: '+src.name)
    if size is not None and src.stat().st_size != size: raise RuntimeError('Media size mismatch: '+src.name)
    dst.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(str(src),str(dst))
    if sha(src)!=sha(dst): raise RuntimeError('File changed during copy: '+src.name)

def inspect(db):
    if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]: raise RuntimeError('SQLite integrity check failed')
    if db.execute('PRAGMA foreign_key_check').fetchone(): raise RuntimeError('SQLite foreign key check failed')
    return {'users':db.execute('SELECT count(*) FROM users').fetchone()[0],
            'owners':db.execute("SELECT count(*) FROM users WHERE role='owner' AND status='active'").fetchone()[0],
            'posts':db.execute('SELECT count(*) FROM posts').fetchone()[0],
            'apk_configured':bool(db.execute("SELECT value FROM settings WHERE key='release_androidApk' AND value<>''").fetchone())}

def apk_check(path):
    with zipfile.ZipFile(str(path)) as z:
        names=set(z.namelist())
        if 'AndroidManifest.xml' not in names or 'classes.dex' not in names: raise RuntimeError('File is not an Android application archive')
        if z.testzip() is not None: raise RuntimeError('APK archive checksum failed')

def fetch_apk(url,dest):
    # Only the owner's explicitly supplied EAS artifact URL, never user-supplied web requests.
    u=urllib.parse.urlsplit(url)
    if u.scheme!='https' or u.netloc!='expo.dev' or not re.fullmatch(r'/artifacts/eas/[A-Za-z0-9_-]+\.apk',u.path) or u.query or u.fragment: raise RuntimeError('Use the exact Expo APK artifact HTTPS URL')
    req=urllib.request.Request(url,headers={'User-Agent':'CommunityPlatformBackup/0.14.1'})
    with urllib.request.urlopen(req,timeout=60) as r, dest.open('xb') as f:
        if urllib.parse.urlsplit(r.geturl()).scheme!='https': raise RuntimeError('Insecure APK redirect')
        n=0
        while True:
            b=r.read(1024*1024)
            if not b: break
            n+=len(b)
            if n>250*1024*1024: raise RuntimeError('APK exceeds backup size limit')
            f.write(b)
    apk_check(dest)

def main():
    a=argparse.ArgumentParser();a.add_argument('--source',required=True);a.add_argument('--private-root',required=True);a.add_argument('--apk-url');a.add_argument('--apk-file');a.add_argument('--cutover',action='store_true');a.add_argument('--maintenance-confirmed',action='store_true');args=a.parse_args()
    source=Path(args.source).resolve(); private=Path(args.private_root).resolve(); target=private/'data'
    if source==private or source in private.parents or private in source.parents or any(x in private.parts for x in ['hbuilds','public_html']): raise RuntimeError('Use a separate private storage directory outside deployment and public directories')
    dbfile=source/'platform.sqlite'
    if not dbfile.is_file() or dbfile.is_symlink(): raise RuntimeError('Existing database not found; no empty database will be created')
    if args.cutover and not args.maintenance_confirmed: raise RuntimeError('Cutover requires confirmed maintenance and a stopped old app')
    if args.cutover and target.exists(): raise RuntimeError('Persistent target already exists; refusing overwrite')
    if args.apk_url and args.apk_file: raise RuntimeError('Choose one APK source')
    private.mkdir(parents=True,exist_ok=True,mode=0o700);os.chmod(str(private),0o700)
    snapshots=private/'snapshots';snapshots.mkdir(exist_ok=True,mode=0o700)
    lock=None;temp=None
    try:
        if args.cutover:
            # Existing server/backup lock is never removed. Prevent a cooperating old app starting during copy.
            lock=source/'.platform-lock'
            try: lock.mkdir(mode=0o700)
            except FileExistsError: lock=None;raise RuntimeError('Old app or backup still holds its storage lock. No cutover performed.')
            (lock/'info.json').write_text(json.dumps({'pid':os.getpid(),'mode':'backup','started':time.time()}))
        temp=Path(tempfile.mkdtemp(prefix='.partial-',dir=str(private if args.cutover else snapshots)))
        src=sqlite3.connect(dbfile.as_uri()+'?mode=ro',uri=True,timeout=10)
        dest=sqlite3.connect(str(temp/'platform.sqlite'))
        try:
            if not hasattr(src,'backup'): raise RuntimeError('Python 3.7 or newer is required for a safe SQLite backup')
            src.backup(dest,pages=256,sleep=0.05)
            summary=inspect(dest)
            for (mid,size) in dest.execute('SELECT id,size FROM media'):
                if not re.fullmatch('[a-f0-9]{40}',mid): raise RuntimeError('Invalid media identifier')
                copy_checked(source/'media'/mid,temp/'media'/mid,size)
            for (mid,) in dest.execute('SELECT DISTINCT voice_key FROM messages WHERE voice_key IS NOT NULL'):
                if not re.fullmatch('[a-f0-9]{40}',mid): raise RuntimeError('Invalid voice identifier')
                copy_checked(source/'voice'/mid,temp/'voice'/mid)
            # Record the database copy only, not live data or individual account details.
        finally: dest.close();src.close()
        for name in ['media','voice','releases']:(temp/name).mkdir(exist_ok=True,mode=0o700)
        apk=temp/'releases'/'android.apk'
        if args.apk_url:
            try: fetch_apk(args.apk_url,apk)
            except Exception as exc:
                if args.cutover: raise
                if apk.exists(): apk.unlink()
                summary['apk_warning']='APK archive failed; database recovery snapshot is still retained: '+str(exc)
        elif args.apk_file: copy_checked(Path(args.apk_file).resolve(),apk);apk_check(apk)
        elif (source/'releases'/'android.apk').exists(): copy_checked(source/'releases'/'android.apk',apk);apk_check(apk)
        summary['apk_archived']=apk.exists()
        if apk.exists(): summary['apk_sha256']=sha(apk)
        manifest={'format':1,'created':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'source':str(source),'summary':summary,'files':{str(p.relative_to(temp)):sha(p) for p in sorted(temp.rglob('*')) if p.is_file()}}
        (temp/'snapshot-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
        final=target if args.cutover else snapshots/('snapshot-'+time.strftime('%Y%m%d-%H%M%S',time.gmtime())+'-'+temp.name[-8:])
        if final.exists(): raise RuntimeError('Destination exists; refusing overwrite')
        temp.rename(final);temp=None
        print(json.dumps({'status':'persistent copy prepared' if args.cutover else 'private snapshot verified','path':str(final),'summary':summary},indent=2))
        if not args.cutover: print('Online snapshot is a recovery point, NOT a live cutover. No deployment or source changes made.')
        else: print('Keep maintenance in place until DATA_DIR points to the new path and the new app is verified. Do not resume the old app.')
    finally:
        if temp is not None: shutil.rmtree(str(temp),ignore_errors=True)
        if lock is not None: shutil.rmtree(str(lock))
if __name__=='__main__':
    try: main()
    except Exception as e: print('Storage preparation stopped: '+str(e),file=sys.stderr);sys.exit(1)
