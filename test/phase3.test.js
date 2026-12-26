import test from 'node:test';
import assert from 'node:assert/strict';
import { decide,messageLanguage } from '../src/rules.js';
import { mask,createInterpreter } from '../src/llm/groq.js';
import { challenges } from '../scripts/challenges.js';
import {say} from '../src/templates.js';
import {schedule} from '../src/schedule.js';

test('support requests in all four languages bypass Groq, including short menu answers',async()=>{
  for (const [language,inputs] of Object.entries({
    en:['talk','agent','speak to a human','call me'],
    hinglish:['baat','agent','agent se baat karni hai','call karo'],
    hi:['बात','एजेंट से बात करनी है','कॉल करो'],
    ta:['பேச','முகவரிடம் பேச வேண்டும்','அழைக்கவும்'],
  })) for(const text of inputs) {
    const c={...fresh(),language,reason:'ADDRESS_ISSUE'};
    await decide(c,'???',now,{});
    const reply=await decide(c,text,now,{}, {interpret:()=>assert.fail('expected local handoff')});
    assert.equal(c.state,'handoff',text);
    assert.equal(reply.text,say({language},'handoff'));
    assert.equal(reply.write,undefined);
  }
});

test('IST slots expire at noon, 16:00 and 20:00; Sundays never open',()=>{
  const midnight=Date.parse('2026-12-24T00:00:00+05:30');
  const today=ms=>schedule(ms).find(d=>d.offset===0)?.slots??[];
  for(const [hour,slot] of [[12,'morning'],[16,'afternoon'],[20,'evening']]){
    const at=midnight+hour*3600000;
    assert.ok(today(at-1).includes(slot));
    assert.ok(!today(at).includes(slot));
  }
  assert.deepEqual(schedule(midnight+20*3600000).map(d=>d.offset),[1,2]);
});

const now = Date.parse('2026-12-24T06:30:00Z');
const fresh = () => ({reason:'CUSTOMER_NOT_REACHABLE',state:'collecting',language:'en'});
test('latest sentence selects language; short answers keep the current language',async()=>{
  for(const language of ['en','hi','hinglish','ta']){
    for (const text of ['yes','ok','haan','Monday','2026-12-28','560034','१२३४५६','morning','shaam','शाम','மாலை']) {
      assert.equal(messageLanguage({language},text),language,text);
    }
  }
  const c=fresh();
  for(const [input,language] of [['kal aa jao','hinglish'],['naalaikku vaanga','ta'],['कल आ जाओ','hi'],['Please come tomorrow','en'],['நாளை வாருங்கள்','ta']]){
    const response=await decide(c,input,now,{});
    assert.equal(c.language,language);
    assert.equal(response.text,say(c,'whichSlot'));
    assert.equal(c.draft.payload.date,'2026-12-25');
    await decide(c,'evening',now,{});
  }
  const handoff=await decide(c,'agent',now,{});
  assert.equal(handoff.text,say({language:'ta'},'handoff'));
});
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

test('whole return commands bypass Groq across all reasons and interrupt active drafts',async()=>{
  const interpreter={interpret:()=>assert.fail('clear return reached model')};
  assert.equal(mask('wapis kardo'),'wapis kardo');
  for(const reason of ['COD_NOT_READY','ADDRESS_ISSUE','CUSTOMER_NOT_REACHABLE','CUSTOMER_REFUSED','FUTURE_DELIVERY_REQUESTED']){
    for(const [language,commands] of Object.entries({
      en:['cancel','cancel my order','Return parcel'],hinglish:['wapas','wapis kardo','return kar do','nahi chahiye','Parcel wapas'],
      hi:['वापस कर दो','वापस भेजें'],ta:['திருப்பி அனுப்புங்கள்','திருப்பி அனுப்பவும்']
    })) for(const command of commands){
      for(const action of [null,'address','payment-mode','reattempt']){
        const c={...fresh(),reason};
        if(action)c.draft={action,payload:{}};
        const result=await decide(c,command,now,{},interpreter);
        assert.equal(result.write,undefined);
        assert.equal(c.language,language,command);
        assert.equal(c.state,'confirming',command);
        assert.ok(result.text.includes(say(c,'rto')));
        assert.equal((await decide(c,'yes',now,{},interpreter)).write.action,'rto');
      }
    }
  }
});

test('an isolated ambiguous keyword cannot create a draft, close the chat or opt out',async()=>{
  for (const [text,intent] of [['idiot','abuse'],['online','prepaid'],['calling','stop']]) {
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

test('mask retains decision words and short time values but removes known private terms',()=>{
  for (const text of ['not tomorrow evening','parso mat bhejna','परसों सुबह नहीं','நாளை மறுநாள் மாலை','tmrw mrng','upi link','ऑनलाइन भुगतान','திருப்பி அனுப்பவும்']) {
    assert.equal(mask(text),text.normalize('NFC'));
  }
  for (const token of ['NamedFixture','தனிப்பெயர்','निजीनाम','FixtureStreet']) {
    assert.equal(mask(token,{customerName:token}),'[MASK]');
  }
  assert.equal(mask('१२३४५६'),'[MASK]');
  assert.equal(mask('after 6 pm'),'after 6 pm');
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
