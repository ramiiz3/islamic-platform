// Explicit operator-only exercise on synthetic test accounts. Mutates only the disposable rehearsal database.
import {connectWriteRehearsal} from './postgres-writes.mjs';
import assert from 'node:assert/strict';
const [a,b]=process.argv.slice(2).map(Number);
if(process.argv.length!==4||![a,b].every(x=>Number.isSafeInteger(x)&&x>0)||a===b){console.error('Usage: npm run db:postgres:write-check -- <synthetic-member-id> <synthetic-member-id>');process.exit(1)}
let r;
try{
 r=await connectWriteRehearsal();
 const act=(actor,target,kind,action)=>r.social({actor,target,kind,action});
 // Start with a fresh pair, no friendships, blocks or follows. This exercise deliberately creates notifications.
 assert.deepEqual(await act(a,b,'friend','request'),{friend:'sent'});
 assert.deepEqual(await act(b,a,'friend','accept'),{friend:'accepted'});
 assert.deepEqual(await act(a,b,'follow'),{active:true});
 assert.deepEqual(await act(b,a,'block'),{active:true});
 await assert.rejects(act(a,b,'friend','request'),e=>e.status===403);
 assert.deepEqual(await act(b,a,'block'),{active:false});
 console.log(JSON.stringify({status:'passed',mode:'synthetic-postgres-write-rehearsal',operations:6,warning:'Synthetic notification records retained. Discard rehearsal database after testing.'}));
}catch{console.error('Write rehearsal failed. Check TLS, driver, schema, permissions and fresh synthetic accounts. No live application switch performed.');process.exitCode=1}finally{if(r)await r.close();}
