import { readFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { models, HOUR } from '../src/models.js';
import { rescue } from '../src/rescue.js';
import { createInterpreter, mask } from '../src/llm/groq.js';
import { decide } from '../src/rules.js';
import { say } from '../src/templates.js';
import { challenges } from './challenges.js';

const pilot = readFileSync('docs/pilot/sample_conversations.jsonl','utf8').trim().split(/\r?\n/).map(JSON.parse);
if (pilot.length !== 300 || challenges.length !== 40) throw Error('Unexpected sample count');
const fixtures = [...pilot,...challenges];
const version = createHash('sha256').update(JSON.stringify(fixtures)+process.env.GROQ_MODEL);
for (const path of [...['en','hi','hinglish','ta'].map(lang=>'src/llm/words/'+lang+'.txt'),'src/llm/groq.js','src/rules.js','src/rescue.js','src/templates.js','src/models.js','scripts/evaluate.js']) {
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
// Optional replay of a previous run from the same model and prompt. Import
// interpretations only, never outcomes or scores. Re-run every conversation.
const source=process.argv.filter(v=>v.startsWith('--reuse=')).flatMap(arg=>{
  const id=arg.slice(8);
  if (!/^[a-f0-9]{16}$/.test(id)) throw Error('Invalid checkpoint ID');
  return readFileSync('.local/eval-'+id+'.jsonl','utf8').split('\n').filter(Boolean).map(JSON.parse);
});
const completed = new Set(events.filter(e=>e.done).map(e=>e.index));
let index, blockedUntil = Math.max(0,...[...source,...events].map(e=>e.until||0));
let callFailed = false;
const provider = createInterpreter({
  timeoutMs:25000,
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
    const texts = sent.startsWith('{') ? Object.values(JSON.parse(sent)) : [sent];
    const secrets = fixtures.flatMap(row=>[row.gold.line1,row.gold.landmark,row.gold.pincode,row.city]).filter(Boolean);
    // Inspect the actual outgoing text again before permitting the network call.
    if (body.messages.length!==2 || texts.some(t=>t!==mask(t) || /\p{N}|@/u.test(t) ||
        secrets.some(s=>t.toLowerCase().includes(String(s).toLowerCase())))) {
      record({index,blocked:true});
      throw Error('Prompt blocked');
    }
    record({index,audited:true,prompts:texts.length});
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

// Only identical provider inputs can share an interpretation. Never cache
// an outcome, a conversation, raw text, or a failed provider response.
const cache = new Map([...source,...events].filter(e=>e.digest).map(e=>[e.digest,e.hint]));
const interpreter = {
  async interpret(text) {
    record({index,routed:true});
    const digest = createHash('sha256').update(text).digest('hex');
    if (cache.has(digest)) {
      record({index,hit:true});
      return cache.get(digest);
    }
    const hint = await provider.interpret(text);
    if (!callFailed && hint.intent!=='handoff') {
      cache.set(digest,hint);
      record({index,digest,hint});
    }
    return hint;
  },
};

async function prefetch(from,to) {
  const pending=new Map();
  for (let i=from;i<to;i++) {
    if (completed.has(i)) continue;
    const {language,reason_code,city,customer_turns}=fixtures[i];
    if (!customer_turns.length) continue;
    // Only use the first turn and production routing. Further turns run
    // on demand against their actual conversation state.
    await decide({language,reason:reason_code,city,state:'collecting'},customer_turns[0],epoch,
      {getPincode:async()=>({serviceable:true})},{interpret: async text=>{
        const digest=createHash('sha256').update(text).digest('hex');
        if (!cache.has(digest)) pending.set(digest,text);
        return {intent:'rephrase'};
      }});
  }
  const items=[...pending];
  index=from;
  for (let n=0;n<items.length;n+=5) {
    const batch=items.slice(n,n+5);
    const answers=await provider.interpretBatch(batch.map(([,text])=>text));
    if (callFailed) throw Error('Provider incomplete');
    if (!answers) continue; // Invalid batches fall back to individual requests.
    batch.forEach(([digest],j)=>{
      const hint=answers[j];
      cache.set(digest,hint);
      record({index,digest,hint});
    });
  }
}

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
      'reused hints',all.filter(e=>e.hit).length,'calls',all.filter(e=>e.call).length,'audited',all.filter(e=>e.audited).length,
      'blocked prompts',all.filter(e=>e.blocked).length,'masked inputs sent',all.reduce((n,e)=>n+(e.prompts||0),0),'model-routed turns',all.filter(e=>e.routed).length);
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
  console.log('Checkpoint:',file,'Resuming:',completed.size,'of',fixtures.length);
  if (completed.size<fixtures.length && !process.argv.includes('--report')) {
    replica = await MongoMemoryReplSet.create({replSet:{count:1}});
    mongo = await MongoClient.connect(replica.getUri());
    const db = mongo.db('evaluation');
    const store = await models(db,randomBytes(32).toString('hex'));
    for (let from=0;from<fixtures.length;from+=50) {
      const to=Math.min(from+50,fixtures.length);
      await prefetch(from,to);
      for (index=from;index<to;index++) {
      if (completed.has(index)) continue;
      const row = fixtures[index];
      const result = await play(store,db,row);
      record({index,done:true,language:row.language,action:row.gold.action,...result});
      if ((index+1)%50===0) console.log('Completed',index+1);
      }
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
