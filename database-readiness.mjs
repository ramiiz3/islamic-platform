// Read-only SQLite assessment and isolated PostgreSQL rehearsal export.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,mkdirSync,openSync,closeSync,writeSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,dirname,relative,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const project=dirname(fileURLToPath(import.meta.url));
const ident=s=>'"'+String(s).replaceAll('"','""')+'"';
const lit=s=>"'"+String(s).replaceAll("'","''")+"'";
const schema='platform_rehearsal';
const qualified=t=>ident(schema)+'.'+ident(t);
function fail(m){throw new Error(m)}
function type(c){switch(c.type.toUpperCase()){case 'INTEGER':return 'BIGINT';case 'TEXT':return 'TEXT';case 'REAL':return 'DOUBLE PRECISION';case 'BLOB':return 'BYTEA';default:fail('Unsupported column type: '+c.type)}}
function def(c){const d=c.dflt_value;if(d==null)return '';if(d==='CURRENT_TIMESTAMP'&&c.type==='TEXT')return " DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";if(d==='unixepoch()'&&c.type==='INTEGER')return ' DEFAULT floor(extract(epoch FROM clock_timestamp()))::bigint';if(/^(?:NULL|-?\d+(?:\.\d+)?|'(?:[^']|'')*')$/i.test(d))return ' DEFAULT '+d;fail('Unsupported default for '+c.name)}
function value(v,c){if(v===null)return 'NULL';if(c.type==='INTEGER'&&typeof v==='bigint')return String(v);if(c.type==='REAL'&&(typeof v==='number'||typeof v==='bigint')&&Number.isFinite(Number(v)))return String(v);if(c.type==='TEXT'&&typeof v==='string'){if(v.includes('\0'))fail('NUL in text: PostgreSQL cannot preserve it');return `convert_from(decode('${Buffer.from(v,'utf8').toString('hex')}','hex'),'UTF8')`;}if(c.type==='BLOB'&&v instanceof Uint8Array)return `decode('${Buffer.from(v).toString('hex')}','hex')`;fail('Unexpected SQLite value type for '+c.name);}
export function inspect(db){
 if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')fail('SQLite integrity check failed');
 if(db.prepare('PRAGMA foreign_key_check').get())fail('SQLite foreign key violations found; repair before export');
 const extras=db.prepare("SELECT name,type,sql FROM sqlite_schema WHERE type IN ('trigger','view') AND name NOT LIKE 'sqlite_%'").all();
 const recoveryTrigger='CREATE TRIGGER recovery_invalidate AFTER UPDATE OF password,role,status,email ON users WHEN OLD.password<>NEW.password OR OLD.role<>NEW.role OR OLD.status<>NEW.status OR OLD.email<>NEW.email BEGIN DELETE FROM password_recovery WHERE user_id=NEW.id; END';
 if(extras.length!==1||extras[0].type!=='trigger'||extras[0].name!=='recovery_invalidate'||extras[0].sql!==recoveryTrigger)fail('Unrecognised views or triggers require explicit migration');
 const tables=db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({name,sql})=>{
  if(!/^[a-z][a-z0-9_]*$/.test(name)||!/^(CREATE TABLE )/i.test(sql)||/\b(?:WITHOUT ROWID|STRICT|AUTOINCREMENT|COLLATE|GENERATED)\b/i.test(sql))fail('Unsupported schema: '+name);
  const cols=db.prepare(`PRAGMA table_xinfo(${ident(name)})`).all();if(!cols.length||cols.some(c=>c.hidden||!/^[a-z][a-z0-9_]*$/.test(c.name)))fail('Unsupported columns: '+name);
  cols.forEach(c=>{type(c);def(c)});const pk=cols.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk);if(!pk.length)fail('Missing primary key: '+name);
  const identity=pk.length===1&&pk[0].type==='INTEGER'?pk[0].name:null;
  const checks=[...sql.matchAll(/\bCHECK\s*\(\s*([a-z][a-z0-9_]*\s+IN\s*\((?:\s*(?:'[^']*'|\d+)\s*,?)+\))\s*\)/gi)].map(m=>m[1]);
  if(checks.length!==(sql.match(/\bCHECK\s*\(/gi)||[]).length)fail('Unsupported CHECK constraint: '+name);
  const indexes=db.prepare(`PRAGMA index_list(${ident(name)})`).all().filter(i=>i.origin!=='pk').map(i=>{
   if(i.partial)fail('Partial index requires review: '+i.name);
   const keys=db.prepare(`PRAGMA index_xinfo(${ident(i.name)})`).all().filter(k=>k.key).map(k=>{if(k.cid<0||k.coll!=='BINARY')fail('Unsupported index: '+i.name);return ident(k.name)+(k.desc?' DESC':'');});
   return {...i,keys};});
  const groups=new Map();for(const fk of db.prepare(`PRAGMA foreign_key_list(${ident(name)})`).all()){if(!fk.to||fk.match!=='NONE'||!['NO ACTION','RESTRICT','CASCADE','SET NULL','SET DEFAULT'].includes(fk.on_update)||!['NO ACTION','RESTRICT','CASCADE','SET NULL','SET DEFAULT'].includes(fk.on_delete))fail('Unsupported foreign key: '+name);if(!groups.has(fk.id))groups.set(fk.id,[]);groups.get(fk.id).push(fk)}
  const rows=db.prepare(`SELECT count(*) AS n FROM ${ident(name)}`).get().n;
  return {name,cols,pk,identity,checks,indexes,fks:[...groups.values()].map(g=>g.sort((a,b)=>a.seq-b.seq)),rows};
 });
 if(!tables.some(t=>t.name==='users')||!tables.some(t=>t.name==='posts')||!tables.some(t=>t.name==='media_objects'))fail('Expected v0.23+ platform database');
 return tables;
}
export function* exportSQL(db,tables){
 yield '-- PRIVATE rehearsal only. Contains passwords hashes, sessions and private content. Never commit.\n\\set ON_ERROR_STOP on\nBEGIN;\nSET LOCAL standard_conforming_strings = on;\nSET LOCAL search_path = pg_catalog;\nCREATE SCHEMA '+ident(schema)+';\nREVOKE ALL ON SCHEMA '+ident(schema)+' FROM PUBLIC;\n';
 for(const t of tables){const cols=t.cols.map(c=>ident(c.name)+' '+type(c)+(c.name===t.identity?' GENERATED BY DEFAULT AS IDENTITY':def(c))+(c.notnull?' NOT NULL':''));cols.push('PRIMARY KEY ('+t.pk.map(c=>ident(c.name)).join(', ')+')');for(const c of t.checks)cols.push('CHECK ('+c+')');for(const i of t.indexes.filter(i=>i.origin==='u'))cols.push('UNIQUE ('+i.keys.join(', ')+')');yield `CREATE TABLE ${qualified(t.name)} (${cols.join(', ')});\n`;}
 for(const t of tables){const names=t.cols.map(c=>ident(c.name)).join(', ');const stmt=db.prepare(`SELECT ${names} FROM ${ident(t.name)}`);stmt.setReadBigInts(true);let batch=[];let n=0;for(const r of stmt.iterate()){batch.push('('+t.cols.map(c=>value(r[c.name],c)).join(',')+')');n++;if(batch.length===100){yield `INSERT INTO ${qualified(t.name)} (${names}) VALUES\n${batch.join(',\n')};\n`;batch=[];}}if(batch.length)yield `INSERT INTO ${qualified(t.name)} (${names}) VALUES\n${batch.join(',\n')};\n`;if(n!==t.rows)fail('Unexpected snapshot count: '+t.name);
  if(t.identity){const col=ident(t.identity),q=qualified(t.name);yield `SELECT setval(pg_get_serial_sequence(${lit(q)}, ${lit(t.identity)})::regclass, GREATEST(COALESCE(MAX(${col}),1),1), COALESCE(MAX(${col}),0)>=1) FROM ${q};\n`;}
 }
 for(const t of tables){for(const g of t.fks){const f=g[0];yield `ALTER TABLE ${qualified(t.name)} ADD FOREIGN KEY (${g.map(x=>ident(x.from)).join(',')}) REFERENCES ${qualified(f.table)} (${g.map(x=>ident(x.to)).join(',')}) ON UPDATE ${f.on_update} ON DELETE ${f.on_delete};\n`;}
 for(const i of t.indexes.filter(i=>i.origin==='c'))yield `CREATE ${i.unique?'UNIQUE ':''}INDEX ${ident(i.name)} ON ${qualified(t.name)} (${i.keys.join(', ')});\n`;
 yield `DO $verify$ BEGIN IF (SELECT count(*) FROM ${qualified(t.name)}) <> ${t.rows} THEN RAISE EXCEPTION 'Row count mismatch: ${t.name}'; END IF; END; $verify$;\n`;}
 yield `CREATE FUNCTION ${qualified('invalidate_recovery')}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$ BEGIN DELETE FROM ${qualified('password_recovery')} WHERE user_id=NEW.id; RETURN NEW; END; $fn$;
CREATE TRIGGER recovery_invalidate AFTER UPDATE OF password,role,status,email ON ${qualified('users')} FOR EACH ROW WHEN (OLD.password<>NEW.password OR OLD.role<>NEW.role OR OLD.status<>NEW.status OR OLD.email<>NEW.email) EXECUTE FUNCTION ${qualified('invalidate_recovery')}();
COMMIT;
`;
}
function outside(p,root){const r=relative(root,p);return r==='..'||r.startsWith('..'+(process.platform==='win32'?'\\':'/'))||isAbsolute(r)}
export async function main(argv=process.argv.slice(2)){
 process.umask(0o077);const [mode='check',source=join(process.env.DATA_DIR||join(project,'data'),'platform.sqlite'),output]=argv;
 if(!['check','export'].includes(mode)||argv.length>(mode==='export'?3:2)||mode==='export'&&!output)fail('Usage: node database-readiness.mjs check [database] | export <database> <new-private-directory>');
 if(!existsSync(source)||!lstatSync(source).isFile())fail('Existing SQLite database required');
 const db=new DatabaseSync(realpathSync(source),{readOnly:true});let dest,created=false;
 try{db.exec('PRAGMA query_only=ON; BEGIN');const tables=inspect(db);const report={mode:'sqlite-source-only',tables:tables.length,rows:tables.reduce((n,t)=>n+t.rows,0),indexes:tables.reduce((n,t)=>n+t.indexes.length,0),foreignKeys:tables.reduce((n,t)=>n+t.fks.length,0),integrity:'ok',rowCounts:Object.fromEntries(tables.map(t=>[t.name,t.rows])),postgresRuntime:'not enabled'};
 if(mode==='export'){
  dest=resolve(output);const parent=realpathSync(dirname(dest));dest=join(parent, dest.split(/[\\/]/).pop());if(!outside(dest,realpathSync(project))||!outside(dest,dirname(realpathSync(source))))fail('Export directory must be outside the project and source data directory');
  mkdirSync(dest,{mode:0o700});created=true;const file=join(dest,'rehearsal.sql'),fd=openSync(file,'wx',0o600);const hash=createHash('sha256');try{for(const s of exportSQL(db,tables)){const b=Buffer.from(s);let off=0;while(off<b.length)off+=writeSync(fd,b,off,b.length-off);hash.update(b)}}finally{closeSync(fd)}
  report.export={directory:dest,sha256:hash.digest('hex'),targetSchema:schema,warning:'Contains sensitive account data. Isolated test database only. Never upload to GitHub.'};writeFileSync(join(dest,'manifest.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
 }
 db.exec('COMMIT');console.log(JSON.stringify(report,null,2));return report;
 }catch(e){if(created)rmSync(dest,{recursive:true,force:true});throw e;}finally{db.close()}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error('Database readiness stopped:',e.message);process.exitCode=1});
