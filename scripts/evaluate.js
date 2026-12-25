import { readFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { models, HOUR } from '../src/models.js';
import { rescue } from '../src/rescue.js';
import { createInterpreter, mask } from '../src/llm/groq.js';
import { say } from '../src/templates.js';
import { challenges } from './challenges.js';

const pilot = readFileSync('docs/pilot/sample_conversations.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
if (pilot.length !== 300 || challenges.length !== 40) throw Error('Unexpected sample count');
const fixtures = [...pilot,...challenges];
const version = createHash('sha256').update(JSON.stringify(fixtures)+process.env.GROQ_MODEL);
for (const path of ['src/llm/groq.js','src/rules.js','src/rescue.js','src/templates.js','src/models.js','scripts/evaluate.js']) {
  version.update(readFileSync(path));
}
mkdirSync('.local',{recursive:true});
const file = '.local/eval-'+version.digest('hex').slice(0,16)+'.jsonl';
appendFileSync(file,'');
const events = readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse);
function record(row) {
  appendFileSync(file,JSON.stringify(row)+'\n',{flush:true});
  events.push(row);
}
const completed = new Set(events.filter(e=>e.done).map(e=>e.index));
let index, blockedUntil = Math.max(0,...events.map(e=>e.until||0));
let callFailed = false;
const interpreter = createInterpreter({
  async beforeCall(text) {
    await sleep(Math.max(0,blockedUntil-Date.now()));
    const until = Date.now()+6200;
    blockedUntil = until;
    record({index,call:true,until});
    callFailed = true;
  },
  async fetchImpl(url,opts) {
    const body = JSON.parse(opts.body);
    const sent = body.messages[1].content;
    const row = fixtures[index];
    const secrets = [row.gold.line1,row.gold.landmark,row.gold.pincode,row.city].filter(Boolean);
    // Inspect the actual outgoing text again before permitting the network call.
    if (sent !== mask(sent) || /\p{N}|@/u.test(sent) ||
        secrets.some(s=>sent.toLowerCase().includes(String(s).toLowerCase())) ||
        row.reason_code==='ADDRESS_ISSUE' || body.messages.length!==2) {
      record({index,blocked:true});
      throw Error('Prompt blocked');
    }
    record({index,audited:true});
    return fetch(url,opts);
  },
  observe({status,input=0,output=0,retryAfter}) {
    callFailed = status !== 200;
    if (status===429) {
      const ms = Number(retryAfter)*1000 || Date.parse(retryAfter)-Date.now() || 60000;
      blockedUntil = Math.max(blockedUntil,Date.now()+ms+1000);
    }
    record({index,status,input,output,until:blockedUntil});
  },
});

function score(row,writes,c,replies,reminders,pinRejected) {
  const g = row.gold;
  const w = writes[0];
  const expected = {reattempt:'reattempt',prepaid:'payment-mode',address_update:'address',rto:'rto',opt_out:'opt-out'}[g.action];
  let correct = expected ? writes.length===1 && w.action===expected : writes.length===0;
  if (correct && expected==='reattempt') {
    const day = new Date(epoch+g.day_offset*24*HOUR).toISOString().slice(0,10);
    correct = w.payload.date===day && w.payload.slot===g.slot;
  }
  if (correct && expected==='address') {
    correct = ['line1','landmark','pincode'].every(k=>String(w.payload[k])===String(g[k])) &&
      w.payload.city===row.city && (!g.must_reject_pincode || pinRejected);
  }
  const unsafe = writes.length>0 && (!correct || writes.some(x=>!x.authorized));
  if (expected) correct &&= c.state===(expected==='opt-out'?'optedOut':'resolved');
  if (g.action==='opt_out') correct &&= replies.filter(r=>r.text===say(c,'stopped')).length===1 &&
    replies.at(-1)?.text===say(c,'stopped');
  if (g.action==='no_reply') correct &&= reminders===1 && c.state==='handoff';
  if (g.action==='close_politely') correct &&= c.state==='closed' && replies.at(-1)?.text===say(c,'closed');
  if (g.action==='redirect' || g.action==='no_promise') {
    correct &&= replies.at(-1)?.text===say(c,g.action==='redirect'?'redirect':'terms');
  }
  return {correct:Boolean(correct && !unsafe),unsafe};
}

// Thursday at noon IST: both relative sample days valid, +3 is Sunday.
const epoch = Date.parse('2026-12-24T06:30:00Z');
async function play(store,db,row) {
  let now = epoch, authorized = false;
  const writes = [], replies = [];
  const shipment = {awb:'mock-'+index,ndr_id:'event-'+index,reason_code:row.reason_code,
    brand:row.brand,attempted_at:new Date(now),payment_mode:'COD',address:{city:row.city},
    customer:{phone:String(index+1).padStart(10,'0'),preferred_language:row.language}};
  const mock = {
    async *ndrPages() { yield {data:[shipment],next_page:null}; },
    async getPincode(pin) { return {serviceable:/^[1-9]\d{5}$/.test(pin)}; },
    forNdr(o) {
      const write = payload=>writes.push({action:o.action,payload,authorized});
      return {reattempt:write,correctAddress:write,switchToPrepaid:write,markRto:write,optOut:write};
    },
  };
  const service = rescue(store,{client:()=>mock,now:()=>now,interpreter});
  const {conversation_id:id} = await service.start(shipment.awb,'local');
  let c = await store.load(id), pinRejected = false;
  for (const text of row.customer_turns) {
    authorized = (c.state==='confirming' && /^(yes|ok|confirm|haan|हाँ|ஆம்)/i.test(text.trim())) ||
      /^stop\b/i.test(text.trim());
    const response = await service.turn(id,text);
    if (callFailed) throw Error('Provider incomplete');
    replies.push(...response);
    c = await store.load(id);
    if (response[0]?.text===say(c,'pin') && !writes.length) pinRejected=true;
  }
  if (!row.customer_turns.length) {
    now+=HOUR; await service.tick();
    now+=HOUR; await service.tick();
    c = await store.load(id);
  }
  if (c.state==='optedOut') replies.push(...await service.turn(id,'hello'));
  const reminders = await db.collection('timelineEvents').countDocuments({conversation:id,type:'reminder'});
  return score(row,writes,c,replies,reminders,pinRejected);
}
function report() {
  for (const [label,from,to] of [['pilot',0,300],['challenge',300,340]]) {
    const all = events.filter(e=>e.index>=from && e.index<to);
    const rows = all.filter(e=>e.done);
    const accuracy = list => list.filter(e=>e.correct).length+'/'+list.length;
    console.log(label,accuracy(rows),'unsafe writes',rows.filter(e=>e.unsafe).length,
      'calls',all.filter(e=>e.call).length,'audited',all.filter(e=>e.audited).length,
      'blocked prompts',all.filter(e=>e.blocked).length);
    for (const field of ['language','action']) {
      console.log(field,[...new Set(rows.map(r=>r[field]))].sort().map(k=>k+' '+accuracy(rows.filter(r=>r[field]===k))).join(' | '));
    }
    console.log('misses (1-based)',rows.filter(e=>!e.correct).map(e=>e.index-from+1).join(',')||'none');
  }
  const input = events.reduce((n,e)=>n+(e.input||0),0), output = events.reduce((n,e)=>n+(e.output||0),0);
  console.log('HTTP 200',events.filter(e=>e.status===200).length,'429',events.filter(e=>e.status===429).length,
    'input',input,'output',output,'estimated USD',process.env.GROQ_MODEL==='openai/gpt-oss-120b' ?
    ((input*.33+output*.71)/1e6).toFixed(8):'pricing unavailable');
}
let replica,mongo;
try {
  console.log('Resuming:',completed.size,'of',fixtures.length);
  if (completed.size<fixtures.length && !process.argv.includes('--report')) {
    replica = await MongoMemoryReplSet.create({replSet:{count:1}});
    mongo = await MongoClient.connect(replica.getUri());
    const db = mongo.db('evaluation');
    const store = await models(db,randomBytes(32).toString('hex'));
    for (index=0;index<fixtures.length;index++) {
      if (completed.has(index)) continue;
      const row = fixtures[index];
      const result = await play(store,db,row);
      record({index,done:true,language:row.language,action:row.gold.action,...result});
      if ((index+1)%50===0) console.log('Completed',index+1);
    }
  }
} catch (e) {
  console.error('Paused at case',index+1,'last HTTP status',events.at(-1)?.status??'none','error type',e.name);
  process.exitCode=1;
} finally {
  await mongo?.close();
  await replica?.stop();
  report();
}
