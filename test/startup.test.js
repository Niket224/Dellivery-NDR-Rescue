import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import {MongoClient} from 'mongodb';
import {models} from '../src/models.js';

function start(t,uri) {
  const child=spawn(process.execPath,['src/server.js'],{
    env:{...process.env,PORT:'0',MONGODB_URI:uri,MONGODB_DB:'startup',DATA_KEY:'a'.repeat(64),
      TMS_API_KEY:'fixture-secret',GROQ_API_KEY:'fixture-secret',GROQ_MODEL:'fixture',
      LLM_PROVIDER:'groq',POLL_ENABLED:'false'},
    stdio:['ignore','pipe','pipe'],
  });
  t.after(()=>child.kill());
  const lines=createInterface({input:child.stdout});
  const listening=Promise.withResolvers(),ready=Promise.withResolvers();
  let output='';
  lines.on('line',line=>{
    output+=line;
    const match=line.match(/listening 0\.0\.0\.0:(\d+)/);
    if(match) listening.resolve('http://127.0.0.1:'+match[1]);
    if(line.includes('ready serving')) ready.resolve();
  });
  child.stderr.on('data',chunk=>{output+=chunk;});
  return {url:listening.promise,ready:ready.promise,child,logs:()=>output};
}

test('port and health are live during a stalled Mongo handshake; other routes wait',{timeout:15000},async t=>{
  const stalled=createServer(socket=>socket.on('error',()=>{})).listen(0,'127.0.0.1');
  await once(stalled,'listening');
  t.after(()=>{stalled.close();});
  const server=start(t,'mongodb://127.0.0.1:'+stalled.address().port);
  const url=await server.url;
  for (const path of ['/health','/','/ops','/api/eval/conversations']) {
    const res=await fetch(url+path,{signal:AbortSignal.timeout(3000),method:path.startsWith('/api')?'POST':'GET'});
    assert.equal(res.status,path==='/health'?200:503);
    assert.equal(await res.text(),path==='/health'?'{"ok":true}':'starting');
  }
});

test('startup failures exit with step and safe code, not the URI',{timeout:15000},async t=>{
  const server=start(t,'bad-uri-with-fixture-secret');
  const [code]=await once(server.child,'exit');
  assert.equal(code,1);
  assert.match(server.logs(),/db connect failed code=/);
  assert.doesNotMatch(server.logs(),/fixture-secret/);
});

test('existing indexes support readiness and batched reporting backfill',{timeout:90000},async t=>{
  const replica=await MongoMemoryReplSet.create({instanceOpts:[{launchTimeout:45000}],replSet:{count:1}});
  const client=await MongoClient.connect(replica.getUri());
  t.after(async()=>{await client.close();await replica.stop();});
  const db=client.db('startup');
  await db.collection('conversations').createIndex({tenant:1,awb:1,ndr_id:1},{unique:true});
  const server=start(t,replica.getUri());
  const url=await server.url;
  await server.ready;
  assert.match(server.logs(),/db connect complete.*models complete.*demo router complete.*ready serving/);
  assert.equal((await fetch(url+'/api/ops/queue',{headers:{'X-Ops':'1'},signal:AbortSignal.timeout(3000)})).status,401);
  server.child.kill();
  await once(server.child,'exit');
  const store=await models(db,'a'.repeat(64));
  const rows=Array.from({length:105},(_,i)=>({_id:String(i),awb:String(i),state:'resolved'}));
  await db.collection('conversations').insertMany(rows);
  await db.collection('outcomes').insertMany(rows.slice(1).map(c=>({
    conversation:c._id,action:'reattempt',status:'done',updatedAt:new Date(),
  })));
  await store.backfillResolutions();
  assert.equal(await db.collection('conversations').countDocuments({resolution:'reattempt'}),104);
});
