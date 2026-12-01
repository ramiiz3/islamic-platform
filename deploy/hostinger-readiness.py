#!/usr/bin/env python3
"""Read-only deployment diagnostics. No secrets, session values, or user details are printed."""
import argparse,json,sqlite3
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--domain',required=True);a=p.parse_args()
base=Path.home()/'domains'/a.domain/'hbuilds';private=Path.home()/'platform-private'/a.domain

def inspect(path):
    dbfile=path/'platform.sqlite'
    if not dbfile.is_file(): return {'path':str(path),'exists':False}
    result={'path':str(path.resolve()),'exists':True,'storage_lock':(path/'.platform-lock').exists(),'apk_present':(path/'releases'/'android.apk').is_file()}
    try:
        with sqlite3.connect(dbfile.resolve().as_uri()+'?mode=ro',uri=True,timeout=5) as db:
            result['quick_check']=db.execute('PRAGMA quick_check').fetchone()[0]=='ok'
            result['users']=db.execute('SELECT COUNT(*) FROM users').fetchone()[0]
            result['active_owners']=db.execute("SELECT COUNT(*) FROM users WHERE role='owner' AND status='active'").fetchone()[0]
            result['posts']=db.execute('SELECT COUNT(*) FROM posts').fetchone()[0]
            result['apk_link_configured']=bool(db.execute("SELECT 1 FROM settings WHERE key='release_androidApk' AND value<>''").fetchone())
    except (sqlite3.Error,OSError) as exc: result['check_error']=str(exc)
    return result
current=base/'current'/'nodejs'/'data'
versions=sorted(base.glob('versions/*/nodejs/data/platform.sqlite'))
print(json.dumps({'current_path':inspect(current),'persistent_path':inspect(private/'data'),'build_databases':[str(x.parent) for x in versions], 'recovery_snapshots':[str(x.parent) for x in sorted((private/'snapshots').glob('*/snapshot-manifest.json'))]},indent=2))
print('Read-only check. This does not prove the running process uses a particular database. Do not deploy until the active database and maintenance cutover are confirmed.')
