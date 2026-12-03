// Static inventory; intentionally conservative, not a claim of full compatibility.
import {readFileSync} from 'node:fs';
const lines=readFileSync(new URL('./server.mjs',import.meta.url),'utf8').split('\n');
const rules={directReads:/\b(?:q|one)\s*\(/g,directWrites:/\brun\s*\(/g,explicitTransactions:/\btransaction\s*\(/g,sqliteSpecific:/\b(?:DatabaseSync|PRAGMA|lastInsertRowid|INSERT OR IGNORE|INSERT OR REPLACE|unixepoch\s*\(|db\.prepare)\b/gi};
const inventory=Object.fromEntries(Object.entries(rules).map(([k,re])=>{const locations=lines.flatMap((s,i)=>{const n=[...s.matchAll(re)].length;return n?[{line:i+1,occurrences:n}]:[]});return [k,{occurrences:locations.reduce((n,x)=>n+x.occurrences,0),lines:locations.map(x=>x.line)}]}));
console.log(JSON.stringify({runtime:'SQLite',postgresWebRuntimeEnabled:false,scope:'server.mjs lexical inventory; includes definitions and may miss aliases or dynamic queries',inventory,readyForCutover:false},null,2));
