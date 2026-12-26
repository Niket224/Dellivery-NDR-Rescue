import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import {MongoClient} from 'mongodb';
import {models,HOUR} from '../src/models.js';
import {rescue} from '../src/rescue.js';
import {createApp} from '../src/app.js';
import {metrics,opsRouter} from '../src/ops.js';

test('reported rescues require verified delivery; costs, median, returns and duplicate AWBs',()=>{
  const env={COST_PER_CONTACT_INR:'1.50',COST_PER_HUMAN_REPLY_INR:'2'};
  const rows=[{awb:'a',firstContactAt:10,resolvedAt:30,resolution:'reattempt',humanReplies:1},
    {awb:'b',firstContactAt:10,resolvedAt:50,resolution:'rto'},{awb:'c'}];
  assert.equal(metrics(rows,env).perRescue,null);
  rows[0].deliveredAt=100;
  assert.deepEqual(metrics(rows,env),{contacted:2,resolved:2,rescued:1,percent:50,medianMs:30,rates:[1.5,2],perRescue:5});
  assert.equal(metrics([...rows,rows[0]],{}).rescued,1);
  assert.equal(metrics(rows,{}).perRescue,null);
});

test('ops auth, tenant isolation, masked history, takeover, policy and TMS delivery verification',{timeout:60000},async t=>{
  const replica=await MongoMemoryReplSet.create({instanceOpts:[{launchTimeout:45000}],replSet:{count:1}});
  const client=await MongoClient.connect(replica.getUri());
  t.after(async()=>{await client.close();await replica.stop();});
  const db=client.db('desk'),store=await models(db,randomBytes(32).toString('hex'));
  const env={TMS_API_KEY:'test',OPS_USERNAME:'agent',OPS_PASSWORD:'fixture'};
  let now=Date.parse('2026-12-24T06:30:00Z'),status='scheduled',writes=0;
  const api={getShipment:async awb=>({awb,status}),forNdr:()=>({reattempt:()=>writes++,optOut:()=>writes++})};
  const bot=rescue(store,{client:()=>api,now:()=>now,interpreter:{interpret:()=>assert.fail('unexpected model call')}});
  const start=async(i,key='test')=>(await store.startPage([{awb:'hidden-awb-100'+i,ndr_id:'n'+i,brand:'Store',
    reason_code:'CUSTOMER_NOT_REACHABLE',attempted_at:new Date(now),payment_mode:'COD',
    address:{city:'HiddenCity',line1:'Private Road'},customer:{phone:'900000000'+i,name:'Green Hope'}}],
    key,new Date(now),'demo'))[0]._id;
  const id=await start(1),other=await start(2,'other');
  const server=createApp(bot,false,null,opsRouter(db,store,bot,env)).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  let cookie='';
  const request=(route,data,method=data?'POST':'GET')=>fetch('http://127.0.0.1:'+server.address().port+'/api/ops/'+route,
    {method,headers:{'X-Ops':'1',Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
  assert.equal((await request('queue')).status,401);
  assert.equal((await request('login',{username:'agent',password:'wrong'})).status,401);
  const login=await request('login',{username:'agent',password:'fixture'});
  assert.equal(login.status,204);
  cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('chat/'+other)).status,404);
  const queue=await (await request('queue')).json();
  assert.equal(queue.items.length,1);
  const chat='chat/'+id;
  await bot.turn(id,'naalaikku vaanga');
  assert.equal((await (await request('queue?language=ta')).json()).items[0].language,'ta');
  assert.equal((await request(chat+'/take',{})).status,204);
  assert.deepEqual(await bot.turn(id,'yes'),[]);
  await bot.turn(id,'Green Hope phone 9000000001');
  now+=2*HOUR;await bot.tick();
  assert.equal(writes,0);
  assert.equal((await request(chat+'/reply',{template:'arbitrary text'})).status,409);
  assert.equal((await request(chat+'/reply',{text:'I can check your parcel and update you shortly.'})).status,204);
  assert.equal((await request(chat+'/reply',{text:'I can give you a refund and free delivery.'})).status,409);
  assert.equal((await request(chat+'/reply',{template:'humanCheck'})).status,204);
  const customer=await store.demoView(id);
  assert.equal(customer.state,'human');
  assert.equal(customer.messages.at(-1).sender,'human');
  assert.equal(customer.messages.length,7);
  const view=await (await request(chat)).json();
  assert.ok(view.timeline.some(e=>e.type==='operator_joined'));
  assert.ok(!/green|hope|9000000001|hidden-awb|private road|fixture/i.test(JSON.stringify([queue,view])));
  assert.equal((await request(chat+'/release',{})).status,204);
  await bot.turn(id,'yes');
  assert.equal(writes,0);
  await bot.turn(id,'tomorrow morning');await bot.turn(id,'yes');
  assert.equal(writes,1);
  await bot.verifyDelivery('test');
  assert.equal((await (await request('queue')).json()).metrics.rescued,0);
  now+=HOUR;status='delivered';await bot.verifyDelivery('test');
  assert.equal((await (await request('queue')).json()).metrics.rescued,1);
  const policy={tone:'warm',languages:['hi'],actions:['reattempt']};
  assert.equal((await request('brand/'+id,policy,'PUT')).status,204);
  const next=await start(3);
  assert.match((await store.demoView(next)).messages[0].text,/नमस्ते/);
  await bot.turn(next,'return it');
  assert.equal((await store.demoView(next)).state,'handoff');
  assert.equal((await request('chat/'+next+'/take',{})).status,204);
  assert.deepEqual(await bot.turn(next,'STOP'),[]);
  assert.equal((await store.demoView(next)).state,'optedOut');
  assert.equal((await request('chat/'+next+'/reply',{template:'humanCheck'})).status,409);
  await request('logout',{});
  assert.equal((await request('queue')).status,401);
});
