import test from 'node:test';
import assert from 'node:assert/strict';
import {createInterpreter,mask} from '../src/llm/groq.js';
import {decide} from '../src/rules.js';

// Inspect the final serialized user content, not just the helper's output.
// The transport never contacts a provider, even when a check fails.
function capture() {
  const sent=[];
  const adapter=createInterpreter({
    env:{GROQ_API_KEY:'mock',GROQ_MODEL:'mock'},
    fetchImpl:async(_,options)=>{
      const content=JSON.parse(options.body).messages[1].content;
      sent.push(content);
      const unknown={intent:'unknown',day:null,slot:null};
      const reply=content.startsWith('{')?
        Object.fromEntries(Object.keys(JSON.parse(content)).map(k=>[k,unknown])):unknown;
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
    },
  });
  return {sent,adapter};
}

test('COD routing: local commands make no request; unclear wording arrives intact',async()=>{
  const {sent,adapter}=capture();
  for(const raw of ['wapas','wapis kardo','cancel','wapsi chahiye','mat bhejo']){
    const c={language:'en',state:'collecting',reason:'COD_NOT_READY'};
    assert.equal(mask(raw),raw);
    const result=await decide(c,raw,Date.now(),{},adapter);
    assert.ok(!result.write);
    if(c.state==='confirming') assert.equal(c.draft.action,'rto');
  }
  assert.deepEqual(sent,['wapsi chahiye','mat bhejo']);
});

test('unseen words, languages, punctuation, negation and short time expressions survive',async()=>{
  const {sent,adapter}=capture();
  const inputs=[
    'I am extremely disappointed with the courier!', 'I am running late, retry after 6 pm.',
    'I am upset because the driver never came', 'I am not interested',
    'cash nahi hai, GPay se abhi kar du?',
    'Can you redelivr via the concierge tomorrow?', 'Vapas Bhej Do', 'wapsi chaahiye par kal mat bhejna',
    'मैं घर पर नहीं था, कृपया दोबारा भिजवाइए।','நான் வீட்டில் இல்லை, மறுபடியும் அனுப்புங்க!',
    'Please deliver in 2 days', 'சாயங்காலம் 5 மணிக்கு வர முடியுமா?',
  ];
  for(const s of inputs) await adapter.interpret(s);
  assert.deepEqual(sent,inputs.map(s=>s.normalize('NFC')));
});

test('known and introduced names, numbers and email are redacted in the payload',async()=>{
  const {sent,adapter}=capture();
  const context={customerName:'Summer Green',address:{line1:'Prairie Square',city:'Reading'}};
  const probes=[
    ['Summer Green in Reading, please retry','please retry'],
    ['mera naam ziva abrol hai, wapsi chahiye','wapsi chahiye'],
    ['I am Farah Dutt, mat bhejo','mat bhejo'],
    ['मेरा नाम गीतांजलि भट्ट है, आज मत भेजो','आज मत भेजो'],
    ['என் பெயர் கனிமொழி, நாளை வாருங்கள்','நாளை வாருங்கள்'],
    ['contact me at ziva+test@company.example, retry later','retry later'],
    ['कल +९१ ९९८८८ ७७६६५ पर कॉल करें','कॉल करें'],
    ['order ௧௨௩௪௫௬௭௮௯௦ நாளை வருமா','நாளை வருமா'],
    ['reference 123456789012345, after 5 pm','after 5 pm'],
  ];
  for(const [s,kept] of probes){
    await adapter.interpret(s,context);
    const body=sent.at(-1);
    assert.ok(body.includes(kept));
    assert.ok(body.includes('[MASK]'));
    assert.ok(!/summer|green|reading|ziva|abrol|farah|dutt|गीतांजलि|भट्ट|கனிமொழி|company|@|\p{N}{3}/iu.test(body));
  }
  assert.equal(sent.length,probes.length);
});

test('unintroduced names outside shipment context are removed without dropping intent',async()=>{
  const {sent,adapter}=capture();
  for(const [name,tail] of [
    ['Zarina Kulkarni','will collect tomorrow'],['elina roy','will receive my parcel tomorrow'],
    ['kavish anandani','ko dena kal'],['निधि तिवारी','को देना कल'],
    ['இனியா செழியன்','அவரிடம் கொடுங்கள்'],
  ]){
    await adapter.interpret(name+' '+tail);
    assert.equal(sent.at(-1),'[MASK] [MASK] '+tail);
  }
  for(const name of ['Farah Dutt','ரோஹித் குமார்','रचना वर्मा','Zivren','nivedita chakraborty',
    'तन्वी सक्सेना','இனியா செழியன்','zovian merell','मिहिर दवे','யாழினி முகிலன்',
    'zovian','யாழினி','मिहिर']) await adapter.interpret(name);
  assert.equal(sent.length,5);
  await adapter.interpret('please leave with Priya Nair after lunch');
  assert.equal(sent.at(-1),'please leave with [MASK] [MASK] after lunch');
  await adapter.interpret('அருணிடம் கொடுங்கள்');
  assert.equal(sent.at(-1),'[MASK] கொடுங்கள்');
  await adapter.interpret('please try zovian merell tomorrow');
  assert.equal(sent.at(-1),'please try [MASK] [MASK] tomorrow');
  await adapter.interpret('please try delivering tomorrow');
  assert.equal(sent.at(-1),'please try delivering tomorrow');
});

test('addresses never reach Groq, including direct and mixed batch calls',async()=>{
  const {sent,adapter}=capture();
  const context={address:{line1:'Meadow Court'}};
  const addresses=['Flat 6B, Iris Towers','House no. 24, Ocean Road','kal D-402, Bluebell Apartments aana',
    'near the water tank','14, Rose Nagar','नया पता: मकान ३, राम गली','கதவு எண் ௧௨, பூங்கா தெரு',
    'Meet at Meadow Court tonight','pincode 560001','pin ४००००१','No. 17, Old Mill Court'];
  for(const raw of addresses){
    const c={...context,reason:'COD_NOT_READY',language:'en',state:'collecting'};
    await decide(c,raw,Date.now(),{},adapter);
    await adapter.interpret(raw,context);
  }
  assert.equal(sent.length,0);
  const results=await adapter.interpretBatch(['mat bhejo',...addresses,'wapsi chahiye'],Array(addresses.length+2).fill(context));
  assert.deepEqual(Object.values(JSON.parse(sent[0])),['mat bhejo','wapsi chahiye']);
  assert.equal(results.length,addresses.length+2);
  assert.equal(sent.length,1);
});
