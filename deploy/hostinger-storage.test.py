import json, pathlib, sqlite3, subprocess, tempfile, unittest, zipfile, sys
from pathlib import Path
SCRIPT=Path(__file__).with_name('hostinger-storage.py')
class StorageTest(unittest.TestCase):
 def test_backup_and_cutover(self):
  with tempfile.TemporaryDirectory() as root:
   root=Path(root);source=root/'hbuilds'/'old'/'data';source.mkdir(parents=True);private=root/'private';media='a'*40;voice='b'*40
   db=sqlite3.connect(str(source/'platform.sqlite'));db.executescript("PRAGMA journal_mode=WAL; CREATE TABLE users(id INTEGER PRIMARY KEY,role TEXT,status TEXT);INSERT INTO users VALUES(1,'owner','active'); CREATE TABLE posts(id INTEGER PRIMARY KEY);INSERT INTO posts VALUES(1); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);INSERT INTO settings VALUES('release_androidApk','https://example.com/test.apk'); CREATE TABLE media(id TEXT,size INTEGER);CREATE TABLE messages(voice_key TEXT);");db.execute('INSERT INTO media VALUES(?,?)',(media,3));db.execute('INSERT INTO messages VALUES(?)',(voice,));db.commit()
   for name,mid in [('media',media),('voice',voice)]: (source/name).mkdir();(source/name/mid).write_bytes(b'abc')
   apk=root/'dummy.apk'
   with zipfile.ZipFile(apk,'w') as z: z.writestr('AndroidManifest.xml',b'test fixture');z.writestr('classes.dex',b'test fixture')
   def run(*args):return subprocess.run([sys.executable,str(SCRIPT),'--source',str(source),'--private-root',str(private),'--apk-file',str(apk),*args],capture_output=True,text=True)
   lock=source/'.platform-lock';lock.mkdir();(lock/'info.json').write_text('{"mode":"server"}')
   r=run();self.assertEqual(r.returncode,0,r.stderr);snap=next((private/'snapshots').iterdir());m=json.loads((snap/'snapshot-manifest.json').read_text());self.assertEqual(m['summary']['owners'],1);self.assertTrue(m['summary']['apk_archived']);self.assertEqual((snap/'media'/media).read_bytes(),b'abc');self.assertTrue(lock.exists());self.assertFalse((private/'data').exists())
   self.assertNotEqual(run('--cutover','--maintenance-confirmed').returncode,0);self.assertTrue(lock.exists());(lock/'info.json').unlink();lock.rmdir();db.execute('INSERT INTO posts VALUES(2)');db.commit();db.close();self.assertNotEqual(run('--cutover').returncode,0)
   r=run('--cutover','--maintenance-confirmed');self.assertEqual(r.returncode,0,r.stderr);d=sqlite3.connect(str(private/'data'/'platform.sqlite'));self.assertEqual(d.execute('SELECT count(*) FROM posts').fetchone()[0],2);self.assertEqual(d.execute('SELECT role FROM users').fetchone()[0],'owner');self.assertEqual(d.execute("SELECT value FROM settings WHERE key='release_androidApk'").fetchone()[0],'https://example.com/test.apk');d.close();self.assertNotEqual(run('--cutover','--maintenance-confirmed').returncode,0);self.assertTrue((source/'platform.sqlite').exists());self.assertFalse(lock.exists())
if __name__=='__main__':unittest.main()
