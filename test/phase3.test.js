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

test('clear rules never call Groq, including confirmation, STOP, address and abuse',async()=>{
  let calls=0;
  const interpreter={interpret:async()=>{calls++;return {intent:'unknown'};}};
  for (const text of ['tomorrow evening','parso subah','STOP','idiot','refund please','return it','pay online','ஞாயிறு காலை','कल शाम','cricket score today']) {
    await decide(fresh(),text,now,{},interpreter);
  }
  await decide({...fresh(),reason:'ADDRESS_ISSUE'},'8 Placeholder Road, near Gate, 110001',now,
    {getPincode:async()=>({serviceable:true})},interpreter);
  assert.equal(calls,0);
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
