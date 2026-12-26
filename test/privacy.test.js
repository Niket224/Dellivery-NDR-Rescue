import test from 'node:test';
import assert from 'node:assert/strict';
import {mask,maskPrivate,createInterpreter} from '../src/llm/groq.js';
import {decide} from '../src/rules.js';
import {say} from '../src/templates.js';

const now=Date.parse('2026-12-24T06:30:00Z');
const refused=()=>({reason:'CUSTOMER_REFUSED',state:'collecting',language:'en'});
const env={GROQ_API_KEY:'fixture',GROQ_MODEL:'test-model'};
const noModel={interpret:()=>assert.fail('Unexpected customer data sent to interpreter')};

test('refused parcel: return, retry, available day, unavailable day and explanation never act without consent',async()=>{
  for (const [text,expected] of [["I don't want it",'confirm'],['please send it again','whichDay'],
      ['I was not at home, can you come tomorrow?','whichSlot'],['why was it not delivered?','CUSTOMER_REFUSED']]) {
    const c=refused();
    const reply=await decide(c,text,now,{},{
      interpret:async masked=>{
        assert.equal(masked,text);
        return {intent:'reschedule',day:'tomorrow',slot:null};
      },
    });
    assert.ok(reply.text.startsWith(say(c,expected)));
    assert.equal(reply.write,undefined);
    if (expected==='confirm') assert.equal(c.draft.action,'rto');
    if (expected==='whichSlot') assert.equal(c.draft.payload.date,'2026-12-25');
  }
  const c=refused();
  const sunday=await decide(c,'tomorrow',now+2*86400000,{},noModel);
  assert.equal(sunday.text,say(c,'whichDay'));
  assert.ok(c.choosingDay && !c.draft);
});

test('ordinary speech survives masking; unclear text gives options in all four languages',async()=>{
  for (const [language,text] of Object.entries({en:'i was not at home can you come tomorrow',
    hinglish:'kal ghar par nahi tha',hi:'मैं घर पर नहीं था',ta:'நான் வீட்டில் இல்லை'})) {
    assert.equal(mask(text),text.normalize('NFC'));
    const c={...refused(),language};
    const reply=await decide(c,'???',now,{},noModel);
    assert.equal(reply.text,say(c,'redirect'));
    assert.doesNotMatch(reply.text,/help with delivery only/i);
    assert.equal(reply.write,undefined);
  }
});

test('local address handling bypasses both routing and direct Groq requests',async()=>{
  let calls=0;
  const adapter=createInterpreter({env,fetchImpl:async()=>{calls++;throw Error();}});
  for (const text of ['Please try 88 Fixture Road tomorrow evening','I am at 12 green park, can you retry?',
    'I moved to 19 Garden View, next to the park, can you retry?',
    'Can you come to flat 42, Blue Tower after lunch?',
    'kal 14 lotus nagar ke paas aana', 'कल मकान ९, गली ३ पर आना',
    'நாளை ௫ மலர் தெரு அருகில் வாருங்கள்','Please try again at 400001',
    'Please come to spring valley after lunch']) {
    const c={...refused(),address:{line1:'Spring Valley'}};
    const result=await decide(c,text,now,{},noModel);
    assert.equal(result.write,undefined);
    assert.equal(mask(text,c),'[MASK]');
    if (!text.includes('spring valley')) await adapter.interpret(text);
  }
  assert.equal(calls,0);
});

test('actual Groq payload excludes names, phone, city and dictionary-word shipment details',async()=>{
  const prompts=[];
  const adapter=createInterpreter({env,fetchImpl:async(_,request)=>{
    prompts.push(JSON.parse(request.body).messages[1].content);
    return Response.json({choices:[{finish_reason:'stop',message:{
      content:JSON.stringify({intent:'unknown',day:null,slot:null})}}]});
  }});
  const c={...refused(),customerName:'Hope Green',address:{line1:'Summer Field',city:'Reading',pincode:'123456'}};
  for (const text of [
    'please tell hope green in reading I need it again tomorrow',
    'please check with summer tomorrow about my parcel',
    'Rose will receive my parcel tomorrow',
    'Please call rose white, can you deliver tomorrow?',
    'My name is Rose White, can you retry tomorrow?',
    'Please ask for Deep Kumar, I can pay tomorrow',
    'मेरा नाम आशा है, कृपया कल आना',
    'என் பெயர் மலர், நாளை வர முடியுமா',
    'mera naam aman hai, kal phir aana',
    'please try tomorrow, phone +91 90000 12345',
  ]) await decide({...c},text,now,{},adapter);
  assert.equal(prompts.length,10);
  for(const prompt of prompts) {
    assert.match(prompt,/\[MASK\]/);
    assert.doesNotMatch(prompt,/hope|green|reading|summer|field|rose|white|deep|kumar|आशा|மலர்|aman|\p{N}/iu);
  }
});


test('calendar evidence overrides wrong or missing model offsets without bypassing confirmation',async()=>{
  for (const [request,day] of [
    ['Please come the day after tomorrow in the evening','tomorrow'],
    ['நாளை மறுநாள் மாலை வாருங்கள்',null],
    ['परसों शाम को आना','today'],
    ['parso shaam ko aana','tomorrow'],
  ]) {
    const c=refused();
    const reply=await decide(c,request,now,{},{
      interpret:async()=>({intent:'reschedule',day,slot:'evening'}),
    });
    assert.equal(c.draft.payload.date,'2026-12-26');
    assert.equal(c.state,'confirming');
    assert.equal(reply.write,undefined);
  }
  for (const request of ['not tomorrow evening please','come today or tomorrow morning']) {
    const c=refused();
    await decide(c,request,now,{},{
      interpret:async()=>({intent:'reschedule',day:'tomorrow',slot:'morning'}),
    });
    assert.equal(c.draft,undefined);
    assert.equal((await decide(c,'yes',now,{})).write,undefined);
  }
});

test('ops display masking preserves readable sentences in all four languages',()=>{
  const cases=[
    ['Please deliver tomorrow to Aarav Sharma at 88 Fixture Road, pincode 110001.','Please deliver tomorrow to ••• at •••, pincode •••.','Aarav Sharma','Fixture City'],
    ['Kal Rohan ke ghar, 19 Lotus Nagar, 560001 par bhejna.','Kal ••• ke ghar, •••, ••• par bhejna.','Rohan','Lotus Nagar'],
    ['कृपया आशा वर्मा को 22 कमल रोड, पिनकोड 400001 पर भेजें।','कृपया ••• को •••, पिनकोड ••• पर भेजें।','आशा वर्मा','कमल रोड'],
    ['மலர் அவர்களுக்கு 7 தாமரை தெரு, அஞ்சல் குறியீடு 600001 அனுப்புங்கள்.','••• அவர்களுக்கு •••, அஞ்சல் குறியீடு ••• அனுப்புங்கள்.','மலர்','தாமரை தெரு'],
  ];
  for(const [input,expected,name,address] of cases){
    const result=maskPrivate(input,{customerName:name,address:{line1:address}});
    assert.equal(result,expected);
    assert.doesNotMatch(result,/Aarav|Rohan|आशा|மலர்|Fixture Road|Lotus Nagar|कमल रोड|தாமரை தெரு|110001|560001|400001|600001/u);
    assert.ok(result.length>20);
  }
  const bot='We missed you. Choose a day from today through the next 3 days, except Sunday.';
  assert.equal(maskPrivate(bot,{}),bot);
});
