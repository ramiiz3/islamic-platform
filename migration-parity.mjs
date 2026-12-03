// Synthetic rehearsal only: compare row multisets without printing record contents.
import {createHash} from 'node:crypto';
const ident=s=>{if(!/^[a-z][a-z0-9_]*$/.test(s))throw Error('Unexpected identifier');return '"'+s+'"'};
function cell(v,c){
 if(v===null)return null;
 if(c.type==='INTEGER'){if(typeof v==='bigint'||typeof v==='number'&&Number.isSafeInteger(v)||typeof v==='string'&&/^-?\d+$/.test(v))return ['integer',BigInt(v).toString()];}
 if(c.type==='REAL'&&typeof v==='number'&&Number.isFinite(v))return ['real',v===0?0:v];
 if(c.type==='TEXT'&&typeof v==='string')return ['text',v];
 if(c.type==='BLOB'&&v instanceof Uint8Array)return ['bytes',Buffer.from(v).toString('hex')];
 throw Error('Unexpected migrated value type: '+c.name);
}
export function rowDigest(rows,cols){
 const hashes=[];for(const row of rows){if(hashes.length>=100000)throw Error('Rehearsal digest row limit exceeded');hashes.push(createHash('sha256').update(JSON.stringify(cols.map(c=>cell(row[c.name],c)))).digest('hex'));}
 return {rows:hashes.length,sha256:createHash('sha256').update(hashes.sort().join('\n')).digest('hex')};
}
export function sourceDigests(db,tables){return Object.fromEntries(tables.map(t=>{const stmt=db.prepare('SELECT '+t.cols.map(c=>ident(c.name)).join(',')+' FROM '+ident(t.name));stmt.setReadBigInts(true);return [t.name,rowDigest(stmt.iterate(),t.cols)];}));}
export async function verifyImportedRows(query,tables,expected){
 let count=0;for(const t of tables){const rows=await query('SELECT '+t.cols.map(c=>ident(c.name)).join(',')+' FROM platform_rehearsal.'+ident(t.name));const found=rowDigest(rows,t.cols),want=expected[t.name];if(!want||found.rows!==want.rows||found.sha256!==want.sha256)throw Error('Imported data mismatch: '+t.name);count+=found.rows;}
 return {tables:tables.length,rows:count};
}
