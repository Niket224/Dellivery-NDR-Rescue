import { createApp } from '../src/app.js';
import { rescue } from '../src/rescue.js';
import { models } from '../src/models.js';
import { createTmsClient } from '../src/tms/client.js';
import { createInterpreter } from '../src/llm/groq.js';
import { once } from 'node:events';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';

const flag = '.local/live-eval-booked';
const key = process.env.TMS_API_KEY;
const baseUrl = 'https://d2fx6o52qv8n2b.cloudfront.net';
const tms = createTmsClient({key,baseUrl});
let server,replica,mongo;
async function post(path,data) {
  const res = await fetch('http://127.0.0.1:'+server.address().port+'/api/eval/conversations'+path,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  console.log('POST',path ? 'messages' : 'conversations',res.status);
  if (!res.ok) throw Error();
  return res.json();
}
try {
  if (existsSync(flag)) throw Error();
  const {value:page} = await tms.ndrPages().next();
  const row = page.data.find(r=>r.reason_code==='FUTURE_DELIVERY_REQUESTED' && r.payment_mode.toLowerCase()==='cod');
  const before = await tms.getShipment(row.awb);
  if (before.opted_out || before.next_attempt || before.timeline.some(x=>x.event==='REATTEMPT_SCHEDULED')) throw Error();
  replica = await MongoMemoryReplSet.create({replSet:{count:1}});
  mongo = await MongoClient.connect(replica.getUri());
  const store = await models(mongo.db('local_eval'),process.env.DATA_KEY);
  const service = rescue(store,{client:token=>createTmsClient({key:token,baseUrl}),interpreter:createInterpreter()});
  process.env.EVAL_ENABLED='true';
  server = createApp(service).listen(0,'127.0.0.1');
  await once(server,'listening');
  const start = await post('',{awb:row.awb,tms_api_key:key});
  const path = '/'+start.conversation_id+'/messages';
  const day = new Date(Date.now()+330*60000+86400000);
  if (day.getUTCDay()===0) day.setUTCDate(day.getUTCDate()+1);
  const date = day.toISOString().slice(0,10);
  await post(path,{text:date+' evening'});
  const c = await store.load(start.conversation_id);
  if (c.state!=='confirming' || c.draft.action!=='reattempt' || c.draft.payload.date!==date ||
    c.draft.payload.slot!=='evening') throw Error();
  mkdirSync('.local',{recursive:true});
  writeFileSync(flag,row.awb,{flag:'wx'});
  await post(path,{text:'yes'});
  const after = await tms.getShipment(row.awb);
  console.log('Timeline before:',before.timeline.length,'after:',after.timeline.length);
  for (const item of after.timeline) {
    console.log(new Date(item.at).toISOString(),/^[A-Z_]+$/.test(item.event)?item.event:'prior event');
  }
  const count = after.timeline.filter(t=>t.event==='REATTEMPT_SCHEDULED').length;
  if (count!==1 || after.timeline.length!==before.timeline.length+1 ||
    after.next_attempt?.date!==date || after.next_attempt?.slot!=='evening') throw Error();
  console.log('Verified:',date,'evening IST; bookings:',count);
} catch (e) {
  console.error('Live verification incomplete',e.name,e.status??'');
  process.exitCode=1;
} finally {
  server?.close();
  await mongo?.close();
  await replica?.stop();
}
