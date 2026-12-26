import {opsRouter} from '../src/ops.js';
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { models, HOUR } from '../src/models.js';
import { rescue } from '../src/rescue.js';
import { createApp } from '../src/app.js';
import { TmsError } from '../src/tms/client.js';
import { RequestQueue } from '../src/tms/queue.js';
import { createTmsClient } from '../src/tms/client.js';

let replica, mongo, seq = 0;
const origin = Date.parse('2026-12-23T18:30:00Z');
const token = 'private-test-credential';
before(async () => {
  replica = await MongoMemoryReplSet.create({instanceOpts:[{launchTimeout:45000}],replSet:{count:1}});
  mongo = await MongoClient.connect(replica.getUri());
});
after(async () => { await mongo?.close(); await replica?.stop(); });

function row(awb,reason = 'CUSTOMER_NOT_REACHABLE',lang='en') {
  return {awb, ndr_id:'ndr-'+awb, brand:'test',reason_code:reason, payment_mode:'COD',
    attempted_at:new Date(origin).toISOString(),customer:{phone:'0000000000',preferred_language:lang},
    address:{city:'Example City'}};
}
async function setup(rows=[row('A')], interpreter) {
  const db = mongo.db('test'+(++seq));
  const secret = randomBytes(32).toString('hex');
  const store = await models(db,secret);
  const writes = [];
  const fixture = { time:origin,db,store,writes,secret };
  const client = key => {
    assert.ok(key === token);
    return {
      async *ndrPages({awb}={}) { yield {data:rows.filter(r=>!awb || r.awb===awb)}; },
      async getPincode(pin) { return {serviceable:pin==='110001'}; },
      forNdr(o) {
        const send = async payload => {
          assert.equal((await store.pending(o.conversation)).status,'pending');
          writes.push({id:o._id,action:o.action,payload});
          await fixture.onWrite?.();
        };
        return {reattempt:send,correctAddress:send,markRto:send,switchToPrepaid:send,optOut:send};
      },
    };
  };
  fixture.options = {client,now:()=>fixture.time,interpreter};
  fixture.service = rescue(store,fixture.options);
  fixture.open = async (awb='A') => (await fixture.service.start(awb,token)).conversation_id;
  return fixture;
}

test('support menu survives restarts, stops after two prompts and cannot write',async()=>{
  const f=await setup([row('A','FUTURE_DELIVERY_REQUESTED','hinglish'),row('B')]);
  const id=await f.open();
  for (let i=0;i<2;i++) {
    await rescue(f.store,f.options).turn(id,'???');
    assert.equal((await f.store.demoView(id)).question,'redirect');
  }
  await rescue(f.store,f.options).turn(id,'???');
  assert.equal((await f.store.demoView(id)).state,'handoff');
  const second=await f.open('B');
  await f.service.turn(second,'???');
  await f.service.turn(second,'baat');
  assert.equal((await f.store.load(second)).state,'handoff');
  assert.equal(await f.db.collection('timelineEvents').countDocuments({type:'handoff'}),2);
  assert.equal(f.writes.length,0);
});

test('a slot that closes before confirmation cannot be booked',async()=>{
  const f=await setup();
  const id=await f.open();
  f.time=origin+12*HOUR-1;
  await f.service.turn(id,'today morning');
  f.time++;
  await f.service.turn(id,'yes');
  const view=await f.store.demoView(id);
  assert.equal(view.question,'whichSlot');
  assert.doesNotMatch(view.messages.at(-1).text,/morning/i);
  f.time=origin+20*HOUR;
  await f.service.turn(id,'today evening');
  assert.equal((await f.store.demoView(id)).question,'whichDay');
  assert.equal(f.writes.length,0);
});

test('cash-not-ready: repeated return requests hand off instead of a third confirmation',async()=>{
  const f=await setup([row('A','COD_NOT_READY')],{interpret:()=>assert.fail('unexpected Groq call')});
  const id=await f.open();
  for(const text of ['wapas','wapis kardo','cancel']){
    await rescue(f.store,f.options).turn(id,text);
  }
  const view=await f.store.demoView(id);
  assert.equal(view.state,'handoff');
  assert.equal(view.messages.filter(m=>m.sender==='agent' && m.text.includes('Parcel wapas')).length,2);
  assert.match(view.messages.at(-1).text,/agent/);
  await f.service.turn(id,'yes');
  assert.equal(f.writes.length,0);
});

test('cancel discards a date; explicit return then yes produces exactly one RTO',async()=>{
  const f=await setup();
  const id=await f.open();
  await f.service.turn(id,'tomorrow morning');
  await f.service.turn(id,'cancel');
  const c=await f.store.load(id);
  assert.equal(c.question,'redirect');
  assert.equal(c.draft,undefined);
  await f.service.turn(id,'yes');
  await f.service.turn(id,'tomorrow afternoon');
  await f.service.turn(id,'cancel my order');
  assert.equal(f.writes.length,0);
  await Promise.all([f.service.turn(id,'yes'),f.service.turn(id,'yes')]);
  assert.deepEqual(f.writes.map(w=>w.action),['rto']);
});

async function http(t,service,enabled=true) {
  const server = createApp(service,enabled).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  return (path,body) => fetch('http://127.0.0.1:'+server.address().port+'/api/eval/conversations'+path,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}

test('eval routes gated; malformed bodies and absent AWBs fail safely',async t=>{
  const f = await setup();
  const disabled = await http(t,f.service,false);
  assert.equal((await disabled('',{})).status,404);
  assert.equal((await disabled('/id/messages',{text:'yes'})).status,404);
  const post = await http(t,f.service);
  assert.equal((await post('',{awb:'A'})).status,400);
  assert.equal((await post('',{awb:'B',tms_api_key:token})).status,404);
  assert.equal((await post('/id/messages',{text:42})).status,400);
});

test('eval switches language on sentences, retains pending dates and uses neutral confirmations',async t=>{
  const f=await setup([row('A','FUTURE_DELIVERY_REQUESTED','hi'),row('B','CUSTOMER_NOT_REACHABLE','hi')]);
  f.time=Date.parse('2026-12-26T03:00:00Z');
  const post=await http(t,f.service);
  const start=async awb=>(await post('',{awb,tms_api_key:token})).json();
  const a=await start('A');
  assert.match(a.messages[0].text,/डिलीवरी/);
  const send=async(c,text)=>(await (await post('/'+c.conversation_id+'/messages',{text})).json()).messages[0].text;
  // Friday -> Saturday; Monday is within +3, Sunday is not eligible.
  f.time=Date.parse('2026-12-25T03:00:00Z');
  assert.match(await send(a,'please deliver tomorrow evening'),/Please confirm.*2026-12-26 evening/);
  assert.match(await send(a,'kal nahi, Monday ko'),/Kaunsa slot/);
  assert.match(await send(a,'yes'),/Kaunsa slot/);
  assert.equal(f.writes.length,0);
  assert.match(await send(a,'morning'),/Confirm karein.*2026-12-28 subah/);
  assert.match(await send(a,'yes'),/Aapki request/);
  assert.equal(f.writes[0].payload.date,'2026-12-28');
  const b=await start('B');
  assert.match(await send(b,'कल शाम'),/पुष्टि/);
  assert.match(await send(b,'yes'),/अनुरोध/);
  assert.equal((await f.store.load(b.conversation_id)).language,'hi');
});

test('both eval contracts; simultaneous yes waits for one committed write; no plaintext credentials',async t=>{
  const f = await setup();
  const post = await http(t,f.service);
  const start = await (await post('',{awb:'A',tms_api_key:token})).json();
  assert.deepEqual(Object.keys(start),['conversation_id','messages']);
  assert.deepEqual(Object.keys(start.messages[0]),['text']);
  const path = '/'+start.conversation_id+'/messages';
  const proposal = await (await post(path,{text:'tomorrow evening'})).json();
  assert.match(proposal.messages[0].text,/2026-12-25 evening/);
  assert.equal(f.writes.length,0);
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  f.onWrite = () => { entered.resolve(); return gate.promise; };
  let returned = 0;
  const requests = [1,2].map(async () => {
    const response = await post(path,{text:'yes'});
    returned++;
    return response.json();
  });
  await entered.promise;
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(returned,0);
  gate.resolve();
  const results = await Promise.all(requests);
  assert.deepEqual(results.map(r=>r.messages.length).sort(),[0,1]);
  assert.equal(f.writes.length,1);
  assert.deepEqual(await (await post(path,{text:'yes'})).json(),{messages:[]});
  assert.equal(f.writes.length,1);
  for (const name of ['conversations','messages','timelineEvents','shipments','outcomes']) {
    const data = JSON.stringify(await f.db.collection(name).find().toArray());
    assert.ok(!data.includes(token) && !data.includes('0000000000') && !data.includes('Example City'));
  }
  assert.equal(await f.db.collection('timelineEvents').countDocuments({type:'write_done'}),1);
});

test('restart after commit but before dispatch recovers original sealed outcome; replacement rejected',async()=>{
  const f = await setup();
  const id = await f.open();
  await f.service.turn(id,'tomorrow morning');
  const broken = rescue({...f.store,pending:async()=>{ throw Error('crash'); }},f.options);
  await assert.rejects(broken.turn(id,'yes'),/crash/);
  assert.equal(f.writes.length,0);
  const saved = await f.store.pending(id);
  const fresh = await models(f.db,f.secret);
  const c = await fresh.load(id);
  await assert.rejects(fresh.save(c,new Date(origin),{write:{action:'reattempt',
    payload:{date:'2026-12-26',slot:'evening'}}}),e=>e.code===11000);
  assert.equal((await fresh.pending(id)).payload,saved.payload);
  const restarted = rescue(fresh,f.options);
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(f.writes,[{id:saved._id,action:'reattempt',payload:{date:'2026-12-25',slot:'morning',note:''}}]);
  assert.equal((await fresh.load(id)).state,'resolved');
});

test('lost response remains pending; replay uses identical key and payload',async()=>{
  const f = await setup();
  const id = await f.open();
  await f.service.turn(id,'tomorrow afternoon');
  f.onWrite = () => { throw new TmsError(0); };
  await assert.rejects(f.service.turn(id,'yes'),TmsError);
  assert.equal((await f.store.load(id)).state,'writing');
  f.time += 60000;
  f.onWrite = null;
  await rescue(f.store,f.options).tick();
  assert.equal(f.writes.length,2);
  assert.deepEqual(f.writes[0],f.writes[1]);
});

test('STOP during pending recovery cancels the retry and survives restart',async()=>{
  const f = await setup();
  const id = await f.open();
  await f.service.turn(id,'tomorrow afternoon');
  f.onWrite = () => { throw new TmsError(503); };
  await assert.rejects(f.service.turn(id,'yes'),TmsError);
  f.onWrite = null;
  await f.service.turn(id,'STOP');
  f.time += 2*HOUR;
  const fresh = rescue(await models(f.db,f.secret),f.options);
  await fresh.tick();
  assert.deepEqual(f.writes.map(w=>w.action),['reattempt','opt-out']);
  assert.deepEqual(await fresh.turn(id,'yes'),[]);
});

test('reminder preserves confirmation; permanent TMS rejection hands off without success',async()=>{
  const f = await setup();
  const id = await f.open();
  await f.service.turn(id,'tomorrow afternoon');
  f.time += HOUR;
  await f.service.tick();
  assert.equal((await f.store.load(id)).state,'confirming');
  f.onWrite = () => { throw new TmsError(422); };
  const replies = await f.service.turn(id,'yes');
  assert.match(replies[0].text,/review/);
  assert.equal((await f.store.load(id)).state,'handoff');
  assert.equal(await f.store.pending(id),null);
});

test('all five reasons and four languages: proposals require confirmation',async()=>{
  const f = await setup([row('A'),row('B','FUTURE_DELIVERY_REQUESTED','hi'),
    row('C','ADDRESS_ISSUE','hinglish'),row('D','COD_NOT_READY','ta'),row('E','CUSTOMER_REFUSED')],
    {interpret:async()=>({intent:'refusal'})});
  for (const [awb,input,yes,action,pattern] of [
    ['A','tomorrow evening','yes','reattempt',/confirm/],
    ['B','कल सुबह','हाँ, सही है','reattempt',/पुष्टि/],
    ['C','Address galat hai. 7 Test Road, Store ke paas, pincode 110001','Haan sahi hai','address',/karein/],
    ['D','ஆன்லைனில் செலுத்தலாமா?','ஆம், சரி','payment-mode',/உறுதிப்படுத்தவும்/],
    ['E','I never ordered this. Cancel it.','Yes, correct','rto',/Return/],
  ]) {
    const id = await f.open(awb);
    const before = f.writes.length;
    const proposal = await f.service.turn(id,input);
    assert.match(proposal[0].text,pattern);
    assert.equal(f.writes.length,before);
    await f.service.turn(id,yes);
    assert.equal(f.writes.length,before+1);
    assert.equal(f.writes.at(-1).action,action);
  }
});

test('unserviceable pincode must be corrected; address stays encrypted',async()=>{
  const f = await setup([row('A','ADDRESS_ISSUE')]);
  const id = await f.open();
  await f.service.turn(id,'7 Test Road, near Store, 999999');
  assert.equal((await f.store.load(id)).state,'collecting');
  const proposal = await f.service.turn(id,'110001');
  assert.match(proposal[0].text,/7 Test Road, Store/);
  await f.service.turn(id,'yes');
  assert.equal(f.writes[0].payload.pincode,'110001');
  for (const name of ['messages','conversations','outcomes']) {
    assert.ok(!JSON.stringify(await f.db.collection(name).find().toArray()).includes('Test Road'));
  }
});

test('STOP acknowledged once; suppresses reminders, future chats and duplicate messages',async()=>{
  const f = await setup([row('A'),row('B'),row('C')]);
  const id = await f.open();
  const other = await f.open('B');
  assert.equal((await f.service.turn(id,'STOP')).length,1);
  assert.deepEqual(await f.service.turn(id,'STOP'),[]);
  assert.deepEqual(await f.service.turn(other,'tomorrow'),[]);
  assert.deepEqual((await f.service.start('C',token)).messages,[]);
  f.time += HOUR;
  await f.service.tick();
  assert.equal(await f.db.collection('timelineEvents').countDocuments({type:'reminder'}),0);
  assert.deepEqual(f.writes.map(w=>w.action),['opt-out']);
});

test('one reminder, then ops; abuse closes and conditional offers never authorize a write',async()=>{
  const hints=['abuse','terms'];
  const f = await setup([row('A'),row('B'),row('C')],{interpret:async()=>({intent:hints.shift()})});
  const a = await f.open(), b = await f.open('B'), c = await f.open('C');
  await f.service.turn(b,'You useless idiots, stop wasting my time');
  assert.equal((await f.store.load(b)).state,'closed');
  await f.service.turn(c,'tomorrow morning');
  await f.service.turn(c,'Only with a discount');
  await f.service.turn(c,'yes');
  f.time += HOUR;
  await Promise.all([f.service.tick(),f.service.tick()]);
  f.time += HOUR;
  await f.service.tick();
  assert.equal((await f.store.load(a)).state,'handoff');
  assert.equal(await f.db.collection('timelineEvents').countDocuments({conversation:a,type:'reminder'}),1);
  assert.equal(f.writes.length,0);
});

test('IST Sunday, out-of-window and stale confirmations never write; partial slot corrections work',async()=>{
  const f = await setup();
  const id = await f.open();
  for (const t of ['2026-12-27 morning','2026-12-28 evening','today afternoon']) {
    await f.service.turn(id,t);
    if (t.startsWith('today')) f.time += 24*HOUR;
    await f.service.turn(id,'yes');
    assert.equal(f.writes.length,0);
  }
  await f.service.turn(id,'tomorrow');
  await f.service.turn(id,'morning');
  await f.service.turn(id,'evening');
  await f.service.turn(id,'yes');
  assert.equal(f.writes[0].payload.slot,'evening');
});

test('poll 2,000 synthetic NDRs in 40 pages under shared quota, deduplicate scans, flag late events and verify all 40 ops pages',async t=>{
  const f = await setup();
  let requests = 0;
  const queue = new RequestQueue(()=>f.time,async ms=>{f.time+=ms;});
  const tms = createTmsClient({key:token,queue,fetchImpl:async url=>{
    requests++;
    const page = Number(url.searchParams.get('page'));
    const data = Array.from({length:50},(_,i)=>row(page+'-'+i));
    if (page === 1) data[0].attempted_at = new Date(origin-HOUR).toISOString();
    return Response.json({data,next_page:page===40?null:page+1});
  }});
  const service = rescue(f.store,{...f.options,client:()=>tms});
  await Promise.all([service.poll(token),service.poll(token)]);
  assert.equal(requests,40);
  assert.equal(f.time-origin,60000);
  await service.poll(token);
  assert.equal(await f.db.collection('messages').countDocuments(),2000);
  assert.equal(await f.db.collection('conversations').countDocuments({late:false}),1999);
  assert.equal(await f.db.collection('conversations').countDocuments({late:true}),1);
  const router=opsRouter(f.db,f.store,service,{TMS_API_KEY:token,OPS_USERNAME:'desk',OPS_PASSWORD:'fixture'});
  const server=createApp(service,false,null,router).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/ops/';
  const headers={'X-Ops':'1','Content-Type':'application/json'};
  const login=await fetch(url+'login',{method:'POST',headers,signal:AbortSignal.timeout(5000),
    body:JSON.stringify({username:'desk',password:'fixture'})});
  assert.equal(login.status,204);
  headers.Cookie=login.headers.get('set-cookie').split(';')[0];
  const pending=new Set(await f.db.collection('conversations').distinct('_id',{source:'inbox'}));
  assert.equal(pending.size,2000);
  for(let page=1;page<=40;page++){
    const result=await fetch(url+'queue?page='+page,{headers,signal:AbortSignal.timeout(5000)});
    const data=await result.json();
    assert.equal(data.page,page);
    assert.equal(data.pages,40);
    assert.equal(data.items.length,50);
    assert.equal(data.metrics.contacted,2000);
    for(const item of data.items) assert.ok(pending.delete(item.id),'unexpected or duplicate conversation');
  }
  assert.equal(pending.size,0);
  const filtered=await (await fetch(url+'queue?brand=other',{headers,signal:AbortSignal.timeout(5000)})).json();
  assert.equal(filtered.total,0);
  assert.deepEqual(filtered.brands,['test']);
});
