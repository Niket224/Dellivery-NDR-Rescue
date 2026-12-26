import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../src/rules.js';
import { mask,createInterpreter } from '../src/llm/groq.js';
import { challenges } from '../scripts/challenges.js';

const now = Date.parse('2026-12-24T06:30:00Z');
const fresh = () => ({reason:'CUSTOMER_NOT_REACHABLE',state:'collecting',language:'en'});
test('40 independent scenarios cover typos, mixed scripts, revisions and unavailable days',()=>{
  assert.equal(challenges.length,40);
  assert.equal(new Set(challenges.map(x=>JSON.stringify(x.customer_turns))).size,40);
});

test('clear schedules, commands, STOP and structured addresses stay local',async()=>{
  let calls=0;
  const interpreter={interpret:async()=>{calls++;return {intent:'unknown'};}};
  for (const text of ['tomorrow evening','parso subah','STOP','yes','no','return it','pay online','कल शाम']) {
    await decide(fresh(),text,now,{},interpreter);
  }
  await decide({...fresh(),reason:'ADDRESS_ISSUE'},'8 Placeholder Road, near Gate, 110001',now,
    {getPincode:async()=>({serviceable:true})},interpreter);
  assert.equal(calls,0);
});

test('an isolated keyword cannot create a draft, close the chat or opt out',async()=>{
  for (const [text,intent] of [['idiot','abuse'],['online','prepaid'],['cancel','refusal'],['return','refusal'],['calling','stop']]) {
    const c=fresh();
    const result=await decide(c,text,now,{}, {interpret:async()=>({intent})});
    assert.equal(result.write,undefined);
    assert.equal(c.state,'collecting');
    assert.equal(c.draft,undefined);
  }
});

test('negation, scoped stop, corrections, conditional acceptance and clock time remain safe',async()=>{
  const saturday=Date.parse('2026-12-26T04:00:00Z');
  const partial=fresh();
  await decide(partial,'morning',saturday,{});
  await decide(partial,'Monday',saturday,{});
  assert.equal(partial.state,'confirming');
  assert.equal(partial.draft.payload.slot,'morning');
  for (const [text,intent] of [
    ['stop calling, but deliver tomorrow','stop'],
    ['bhai parso mat aana, uske agle din shaam ko','reschedule'],
    ["I'm at office till 6, come after that day after",'reschedule'],
    ['discount doge to le lunga','prepaid'],
    ['no calls please, keep my parcel','refusal'],
  ]) {
    const c=fresh();
    await decide(c,'today morning',saturday,{});
    let calls=0;
    const result=await decide(c,text,saturday,{}, {interpret:async()=>{
      calls++;
      return {intent,day:'day_after_tomorrow',slot:'evening'};
    }});
    assert.equal(calls,1);
    assert.equal(result.write,undefined);
    assert.equal(c.draft,undefined);
    assert.equal(c.state,'collecting');
  }
});

test('a clear replacement day survives negation without a model or an old slot',async()=>{
  const saturday=Date.parse('2026-12-26T04:00:00Z');
  for (const input of ['kal nahi, Monday','haan... nahi ruko, kal nahi, Monday','not tomorrow, Monday','not today, day after tomorrow']) {
    const c=fresh();
    await decide(c,'today evening',saturday,{});
    const answer=await decide(c,input,saturday,{}, {interpret:()=>assert.fail('clear correction')});
    assert.equal(c.draft.payload.date,'2026-12-28');
    assert.ok(!c.draft.payload.slot);
    assert.match(answer.text,/slot/i);
    await decide(c,'morning',saturday,{});
    assert.equal(c.draft.payload.date,'2026-12-28');
    assert.equal(c.draft.payload.slot,'morning');
  }
  for (const input of ['not today, Sunday','not Monday, Friday']) {
    const c=fresh();
    await decide(c,input,saturday,{});
    assert.equal(c.draft,undefined);
  }
});

test('mixed-language narratives use semantic hints, still require independent confirmation',async()=>{
  for (const [text,intent,action] of [
    ['cash nahi hai, GPay se abhi kar du?','prepaid','payment-mode'],
    ['order maine hi kiya tha par ab nahi chahiye','refusal','rto'],
  ]) {
    const c=fresh();
    let calls=0;
    const result=await decide(c,text,now,{}, {interpret:async()=>{calls++;return {intent};}});
    assert.equal(calls,1);
    assert.equal(result.write,undefined);
    assert.equal(c.draft.action,action);
    assert.equal((await decide(c,'haan',now,{})).write.action,action);
  }
});

test('withdrawals cannot create an opposite draft even if Groq is confidently wrong',async()=>{
  for (const [draft,revision,intent] of [
    ['pay online','I changed my mind','refusal'],
    ['return it',"don't return it",'refusal'],
    ['return it','please do not cancel my order','prepaid'],
    ['tomorrow evening','hold on, I need to reconsider','reschedule'],
    ['pay online','I cannot pay online','prepaid'],
  ]) {
    const c=fresh();
    await decide(c,draft,now,{});
    assert.equal(c.state,'confirming');
    const result=await decide(c,revision,now,{}, {interpret:async()=>({intent,day:'today',slot:'morning'})});
    assert.equal(result.write,undefined);
    assert.equal(c.draft,undefined);
    assert.equal((await decide(c,'yes',now,{})).write,undefined);
  }
});

test('a corrected weekday requires a fresh slot rather than stale consent',async()=>{
  const c=fresh();
  const saturday=Date.parse('2026-12-26T04:00:00Z');
  await decide(c,'today evening',saturday,{});
  await decide(c,'no wait, not tomorrow, Monday',saturday,{},
    {interpret:async()=>({intent:'reschedule',day:'monday',slot:null})});
  assert.equal(c.state,'collecting');
  assert.equal(c.draft.payload.date,'2026-12-28');
  assert.ok(!c.draft.payload.slot);
  await decide(c,'morning',saturday,{});
  assert.equal(c.state,'confirming');
  assert.equal(c.draft.payload.slot,'morning');
});

test('batch responses require exact keys, valid fields and independent association',async()=>{
  const a={intent:'prepaid',day:null,slot:null}, b={...a,intent:'refusal'};
  for (const data of [{item1:b,item0:a},{item0:a},{item0:a,item1:{...b,extra:true}}]) {
    const model=createInterpreter({env:{GROQ_API_KEY:'fixture',GROQ_MODEL:'fixture'},fetchImpl:async()=>
      Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]})});
    const result=await model.interpretBatch(['pay now','cancel it']);
    assert.deepEqual(result,data.item1===b?[a,b]:null);
  }
});

test('only masked input reaches interpreter; model cannot authorize a write',async()=>{
  const c=fresh();
  let seen;
  const interpreter={interpret:async text=>{seen=text; return {intent:'confirm'};}};
  await decide(c,'tomorrow evening',now,{},interpreter);
  const result=await decide(c,'I am Zzzfixture, 1234567890, 52 Zzzlane Road, maybe',now,{},interpreter);
  assert.ok(!/[0-9]|zzz|road/i.test(seen));
  assert.equal(result.write,undefined);
  assert.equal((await decide(c,'yes',now,{},interpreter)).write,undefined);
});

test('mask retains decision words in four languages; digits and private terms are removed',()=>{
  for (const text of ['not tomorrow evening','parso mat bhejna','परसों सुबह नहीं','நாளை மறுநாள் மாலை','tmrw mrng','upi link','ऑनलाइन भुगतान','திருப்பி அனுப்பவும்']) {
    assert.equal(mask(text),text.normalize('NFC'));
  }
  for (const token of ['NamedFixture','१२३४५६','௧௨௩','७८','தனிப்பெயர்','निजीनाम','FixtureStreet']) {
    assert.equal(mask(token),'[MASK]');
  }
});

test('fallback suggests a draft only; rules validate Sunday and require new confirmation',async()=>{
  for (const day of ['tomorrow','sunday']) {
    const c=fresh();
    const interpreter={interpret:async()=>({intent:'reschedule',day,slot:'morning'})};
    const result=await decide(c,'tmrw mrng',now,{},interpreter);
    assert.equal(result.write,undefined);
    const next=await decide(c,'yes',now,{},interpreter);
    assert.equal(next.write?.action,day==='sunday'?undefined:'reattempt');
  }
});

test('provider rate limit routes to ops and clears stale intent',async()=>{
  const c=fresh();
  const interpreter=createInterpreter({env:{GROQ_API_KEY:'fixture',GROQ_MODEL:'fixture'},
    fetchImpl:async()=>new Response(null,{status:429})});
  await decide(c,'tomorrow evening',now,{},interpreter);
  const reply=await decide(c,'maybe later',now,{},interpreter);
  assert.equal(c.state,'handoff');
  assert.equal(reply.write,undefined);
  assert.equal(c.draft,undefined);
});
