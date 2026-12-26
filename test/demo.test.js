import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import {MongoClient} from 'mongodb';
import {createApp} from '../src/app.js';
import {models} from '../src/models.js';
import {rescue} from '../src/rescue.js';
import {demoRouter} from '../src/demo.js';
import {TmsError} from '../src/tms/client.js';

test('browser sandbox isolates chats, masks PII, preserves opt-outs, and limits requests',async t=>{
  const replica=await MongoMemoryReplSet.create({instanceOpts:[{launchTimeout:45000}],replSet:{count:1}});
  const client=await MongoClient.connect(replica.getUri());
  t.after(async()=>{await client.close();await replica.stop();});
  const secret=randomBytes(32).toString('hex'), key='private-fixture';
  const db=client.db('demo'),store=await models(db,secret);
  const reasons=['CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE','CUSTOMER_REFUSED','COD_NOT_READY','FUTURE_DELIVERY_REQUESTED'];
  const rows=Array.from({length:30},(_,i)=>({
    awb:'private-shipment-'+(1000+i),ndr_id:'private-event-'+i,attempted_at:new Date(),
    reason_code:reasons[i%5],brand:'Example',payment_mode:'COD',address:{city:'SecretCity'},
    customer:{name:'SecretName',phone:String(9000000000+i),preferred_language:'en'},
  }));
  const writes=[];
  const tms={async *ndrPages(){yield {page:1,data:rows};},getPincode:async()=>({serviceable:true}),
    getShipment:async awb=>({opted_out:awb===rows[3].awb}),
    forNdr:o=>({optOut:()=>writes.push(o.action),reattempt:()=>writes.push(o.action)})};
  const service=rescue(store,{client:()=>tms,now:()=>Date.parse('2026-12-26T04:00:00Z')});
  const router=await demoRouter(db,store,service,{key,secret,tms});
  const server=createApp(service,false,router).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/demo/shipments';
  let cookie='';
  const request=(path='',body,session=cookie)=>fetch(url+path,{method:body?'POST':'GET',
    headers:{'X-Demo':'1',Cookie:session,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await fetch(url)).status,403);
  const response=await request();
  cookie=response.headers.get('set-cookie').split(';')[0];
  const list=await response.json();
  assert.equal(new Set(list.map(t=>t.reason)).size,5);
  const pages=tms.ndrPages;
  let scans=0;
  tms.ndrPages=async function*(){scans++;throw new TmsError(429);};
  const cached=await (await request('',undefined,'')).json();
  assert.equal(scans,0);
  assert.equal(new Set(cached.map(t=>t.reason)).size,5);
  assert.ok(cached.every(t=>t.suffix && !list.some(old=>old.suffix===t.suffix)));
  assert.ok(!/Secret|9000000000/.test(JSON.stringify(await db.collection('demoCandidates').find().toArray())));
  tms.ndrPages=pages;
  assert.ok(!/private|Secret|9000000000/.test(JSON.stringify(list)));
  const blocked=list.find(t=>t.reason==='COD_NOT_READY');
  assert.equal((await request('/'+blocked.id+'/open',{})).status,409);
  assert.equal(await db.collection('conversations').countDocuments(),0);
  const path='/'+list[0].id;
  assert.equal((await request(path+'/open',{},'')).status,404);
  const chat=await (await request(path+'/open',{})).json();
  assert.equal(chat.messages.length,1);
  const send=async text=>(await request(path+'/messages',{text})).json();
  assert.equal((await send('kal nahi, Monday')).day,'2026-12-28');
  assert.equal((await send('evening')).state,'confirming');
  const result=await send('yes');
  assert.equal(result.result.date,'2026-12-28');
  assert.deepEqual(writes,['reattempt']);
  const next=await request(path+'/fresh',{});
  assert.equal(next.status,200);
  const fresh=await next.json();
  assert.notEqual(fresh.id,chat.id);
  assert.equal(fresh.reason,chat.reason);
  assert.equal((await (await request(path)).json()).state,'resolved');
  assert.equal((await request(path+'/messages',{text:'yes'})).status,409);
  const stop=await (await request('/'+fresh.id+'/messages',{text:'STOP'})).json();
  assert.equal(stop.state,'optedOut');
  assert.equal((await request('/'+fresh.id+'/fresh',{})).status,200);
  assert.equal(await db.collection('optOuts').countDocuments(),1);
  assert.equal(await db.collection('outcomes').countDocuments(),2);
  const address='/'+list.find(t=>t.reason==='ADDRESS_ISSUE').id;
  await request(address+'/open',{});
  const view=await (await request(address+'/messages',{text:'21 SecretStreet, SecretLandmark, 110001'})).json();
  assert.equal(view.state,'confirming');
  assert.equal(view.messages.find(m=>m.sender==='customer').text,'21 SecretStreet, SecretLandmark, 110001');
  assert.ok(!/Secret|110001|private/.test(JSON.stringify(view.messages.filter(m=>m.sender==='agent'))));
  assert.equal((await request(address,undefined,'')).status,404);
  const raw=await db.collection('messages').find().toArray();
  assert.ok(!/Secret|110001/.test(JSON.stringify(raw)));
  assert.ok(!/Secret/.test(JSON.stringify(await db.collection('conversations').find().toArray())));
  const refused='/'+list.find(t=>t.reason==='CUSTOMER_REFUSED').id;
  await request(refused+'/open',{});
  const original="  I DON'T want it… 😕  ";
  await request(refused+'/messages',{text:original});
  const reopened=await (await request(refused)).json();
  assert.equal(reopened.messages.find(m=>m.sender==='customer').text,original);
  assert.equal((await request(refused,undefined,'')).status,404);
  for(let i=0;i<15;i++) await request(address+'/messages',{text:''});
  assert.equal((await request(address+'/messages',{text:'yes'})).status,429);
});

test('web chat reports a pending booking after a lost response and recovers once', {timeout:75000}, async t=>{
  const replica=await MongoMemoryReplSet.create({instanceOpts:[{launchTimeout:45000}],replSet:{count:1}});
  const client=await MongoClient.connect(replica.getUri());
  t.after(async()=>{await client.close();await replica.stop();});
  const secret=randomBytes(32).toString('hex'),key='local';
  const db=client.db('pending'),store=await models(db,secret);
  let now=Date.parse('2026-12-25T03:00:00Z');
  const row={awb:'mock-1234',ndr_id:'test',reason_code:'COD_NOT_READY',payment_mode:'COD',brand:'Demo',
    customer:{phone:'9000000000',preferred_language:'hi'},address:{city:'Test'},attempted_at:new Date(now)};
  const bookings=new Set();
  const tms={async *ndrPages(){yield {data:[row]};},getShipment:async()=>({opted_out:false}),
    forNdr:o=>({reattempt:async()=>{if(!bookings.has(o._id)){bookings.add(o._id);throw new TmsError(0);}}})};
  const service=rescue(store,{client:()=>tms,now:()=>now});
  const router=await demoRouter(db,store,service,{key,secret,tms});
  const server=createApp(service,false,router).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/demo/shipments';
  const headers={'X-Demo':'1','Content-Type':'application/json'};
  const list=await fetch(url,{headers});
  headers.Cookie=list.headers.get('set-cookie').split(';')[0];
  const items=await list.json();
  assert.equal(new Set(items.map(t=>t.reason)).size,5);
  const path=url+'/'+items.find(t=>t.reason==='COD_NOT_READY').id;
  const post=(route,body)=>fetch(path+route,{method:'POST',headers,body:JSON.stringify(body)});
  await post('/open',{});
  assert.equal((await (await post('/messages',{text:'naalaikku vaanga'})).json()).language,'ta');
  await post('/messages',{text:'evening'});
  const pending=await post('/messages',{text:'yes'});
  assert.equal(pending.status,202);
  assert.equal((await pending.json()).state,'writing');
  now+=61000;
  await service.tick();
  const final=await (await fetch(path,{headers})).json();
  assert.equal(final.state,'resolved');
  assert.equal(final.result.date,'2026-12-26');
  assert.equal(final.language,'ta');
  assert.match(final.messages.at(-1).text,/பதிவாகிவிட்டது/);
  assert.equal(bookings.size,1);
});
