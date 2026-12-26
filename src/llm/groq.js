import {readFileSync} from 'node:fs';
// Delivery terms and chat spellings supplement the corpus vocabulary.
const vocabulary = new Set(`
  yes no not never please confirm cancel stop refuse refused ordered order return
  reschedule deliver delivery again available unavailable today tomorrow day after
  morning afternoon evening monday tuesday wednesday thursday friday saturday sunday
  address wrong change correct landmark pincode cash cod ready prepaid online pay
  help agent human later don't didn't do want to i me my is the in at on
  haan han nahi nahin mat karo kar do chahiye kal aaj parso subah dopahar shaam
  pata galat badlo paise payment bhejo band
  postpone push back bring parcel package another try retry move shift next
  date time slot later sooner late early come send arrive drop leave
  can would could you instead change mind keep cannot won't can't unsure maybe
  link upi digital switch collect refuse reject sender cancelation cancellation
  afternoon noon night before lunch dinner breakfast tmr tmrw tomorow tommorow
  moring mornin mrng evning eve pls plz post lunch cashless doorstep accept
  recommend phone good what who won why how advice information
  but however yet rather changed mind now then already still wait wrong mistake
  no longer anymore keep actually prefer only if unless without did this it
  call calling calls texting messages messaging contact continue office till until
  gpay google paytm phonepe transfer bank card money via use using immediately
  uske agle agla uski din ko ke baad ruko ruk abhi du doon se ab par hi maine kiya tha
  thi pe mere hoon hain le lunga doge toh rakhna sakta
  missed travelling sorry was ready works time out home not try or and for
  useless idiots idiot stupid hell company worst wasting bothering bother rude
  bekaar pagal dimaag khao log tum baar kyun ho message
  discount refund free offer delivery छूट रिफंड தள்ளுபடி
  doge toh to phir baje jab tak le sakta mujhe na hai tum ho karo nahi uske
  advise sport sports results question suggest information cricket match score
  chahie wapas bhejna karna aa jao bhej dena aana parson sham dopher ha ji
  ka hai din baad pehle fir dobara lena rakhna mujhe
  ऑनलाइन ऑर्डर रद्द वापस भेजें चाहिए फिर समय बदलें रविवार
  मैं था थी हूँ मैंने यह किया अब कर क्या सकता करें कीजिए चाहिए ले जाइए
  बेकार परेशान तुम लोग हो करो माफ़ फ़ोन भेज दीजिए में आ है सही
  நான் இதை செய்யவில்லை செய்யுங்கள் இனி அனுப்புங்கள் வாருங்கள் போன் எடுக்கவில்லை
  நீங்கள் பயனற்றவர்கள் தொல்லை செய்யாதீர்கள் கொடுத்தால் வாங்குகிறேன்
  ஞாயிறு ரத்துசெய் செலுத்தலாமா பிறகு வேண்டாம் மாற்றுங்கள்
  ஆன்லைனில் ஆர்டர் ரத்து திருப்பி அனுப்பவும் வேண்டும்
  हाँ हां नहीं मत करो कल आज परसों सुबह दोपहर शाम पता गलत बदलो पैसे नकद भुगतान बंद
  ஆம் இல்லை வேண்டாம் இன்று நாளை மறுநாள் காலை மதியம் மாலை முகவரி தவறு மாற்றவும் பணம் நிறுத்து
`.trim().split(/\s+/u));

for (const lang of ['en','hi','hinglish','ta']) {
  const words=readFileSync(new URL('./words/'+lang+'.txt',import.meta.url),'utf8');
  for (const word of words.trim().split(/\s+/)) vocabulary.add(word);
}
for (const word of "will won't should would may can must delivering delivered receiving redeliver redelivery courier driver reached absent refused attempt attempted attempts undelivered missed retry rescheduled rescheduling arriving order parcel collect collection aaya aya aayi mila mili ghar bhejenge aaoge kab kyun kyu dubara wapas lijiye bhejiye पहुंचा मिला मिली आएगा आएगी क्यों आएंगे आएँगे கிடைக்கவில்லை வந்தது வந்தீர்கள் அனுப்ப முடியவில்லை கொடுக்க couldn't isn't wasn't weren't hasn't haven't wouldn't i'm ठीक मिल सकता कृपया दोबारा भेजना करना फिर மீண்டும் வர முடியுமா ஏன் வரவில்லை வீட்டில் இல்லை".split(' ')) vocabulary.add(word);

const tokens = text => text.normalize('NFC').replaceAll('’',"'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
const street = /\b(?:flat|bungalow|cross|main road|complex|residency|heights|gardens|house|apartment|apt|floor|tower|block|building|villa|plot|road|rd|street|st|lane|avenue|colony|nagar|sector|gali|marg|society|landmark|near|opposite|behind|beside|pin\s*code|address|pata|ke paas|deliver (?:it )?to|send (?:it )?to|at my place|i live (?:at|in))\b|पता|गली|मकान|सड़क|रोड|नगर|के पास|पिनकोड|முகவரி|தெரு|சாலை|வீடு|அருகில்|நகர்/iu;
export function localAddress(text,c={}) {
  const value=text.normalize('NFC').toLowerCase();
  // Treat an unlabelled unit number plus a location as sensitive too.
  // Long phone numbers are masked tokens, not house numbers.
  const withoutTimes=value.replace(/\b(?:after|before|till|until|in) \d{1,2}(?: ?[ap]m)?\b/g,'');
  if (street.test(value) || /(?<!\p{N})\p{N}{6}(?!\p{N})/u.test(value) ||
      /(?:^|\s)(?:\p{N}+[a-z]?|[a-z]-?\p{N}+)[/-]\p{N}+/u.test(value) ||
      /(?:^|\s)\p{N}{1,5}[a-z]?\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+|[,，])/u.test(withoutTimes)) return true;
  if (/\b(?:moved to|reside at|my location is|drop (?:it )?(?:at|off at)|deliver (?:it )?at)\b/iu.test(value)) return true;
  const normalized=' '+tokens(value).join(' ')+' ';
  return [c.address?.line1,c.address?.landmark].some(field=>{
    const phrase=tokens(String(field??'').toLowerCase()).join(' ');
    return phrase && normalized.includes(' '+phrase+' ');
  });
}

export function mask(text,c={}) {
  if (typeof text !== 'string' || text.length > 2000) return '';
  if (localAddress(text,c)) return '[MASK]';
  const privateWords=new Set(tokens([c.customerName,c.city,...Object.values(c.address??{})].join(' ').toLowerCase()));
  const clean=text.normalize('NFC')
    .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|oh)(?:[ -]+(?:zero|one|two|three|four|five|six|seven|eight|nine|oh)){2,}\b/giu,' [MASK] ')
    .replace(/\S+@\S+|https?:\/\/\S+/giu,' [MASK] ')
    .replace(/\b(?:my name is|i am called|mera naam|ask for|hand (?:it )?to|recipient is)\s+[^,;.!?\n]+|(?:मेरा नाम|नाम है|என் பெயர்|எனது பெயர்)\s+[^,;।.!?\n]+/giu,' [MASK] ')
    .replace(/\b(?:call|contact|tell|ask|named|dear)\s+(?!me\b|us\b|the\b|again\b|tomorrow\b|today\b|later\b|please\b)[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+)?/giu,' [MASK] ')
    .replace(/^\p{Lu}[\p{Ll}\p{M}]+(?=\s+(?:will|can|is|has|should|would)\s+(?:receive|collect|accept|pay|be home|pick up)\b)/u,'[MASK]')
    .replace(/\b(?:for|with|to|from|i am|i'm|this is)\s+(?:Mr\.? |Ms\.? |Mrs\.? )?\p{Lu}[\p{Ll}\p{M}]+(?:\s+\p{Lu}[\p{Ll}\p{M}]+)*/gu,' [MASK] ')
    .replace(/(?:^|\s)(?:\p{Lu}[\p{Ll}\p{M}]+[ \t]+){1,3}\p{Lu}[\p{Ll}\p{M}]+(?=\s|$|[,.;!?])/gu,' [MASK] ');
  return tokens(clean).map((original,i)=>{
    const t=original.toLowerCase();
    const possibleName=i>0 && /^\p{Lu}\p{Ll}/u.test(original) && !/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|morning|afternoon|evening)$/.test(t);
    return !possibleName && t!=='mask' && !privateWords.has(t) && vocabulary.has(t) ? t : '[MASK]';
  }).join(' ');
}

const intents = ['reschedule', 'address', 'prepaid', 'refusal', 'confirm', 'deny',
  'stop', 'human', 'abuse', 'terms', 'unknown'];
const days = ['today', 'tomorrow', 'day_after_tomorrow', 'in_three_days', 'monday', 'tuesday',
  'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const slots = ['morning', 'afternoon', 'evening'];
const prompt = [
  'Interpret masked delivery text only. Return a JSON object with exactly three fields.',
  'intent: ' + intents.join('|'), 'day: null or ' + days.join('|'),
  'slot: null or ' + slots.join('|'),
  'Use day and slot only for reschedule and only when explicit.',
  'Recognize English, Hindi, Hinglish and Tamil, mixed language, abbreviations and typos. Parso means day_after_tomorrow in delivery requests. Unrelated topics are unknown.',
  'Use the final affirmative request, never a negated option. Resolve relative offsets before returning day. Keep missing details null. Do not infer slots from clocks. A day following a two-day offset is in_three_days. A new weekday overrides earlier withdrawn dates.',
  'Refusal means no longer wanting the order. Prepaid includes requests to pay digitally even when cash is unavailable. Abuse means insults; terms means asking for a concession. Distinguish stopping calls from stopping messages.',
  'Masked tokens are unknown. Never guess. Use unknown for ambiguity.',
].join(' ');

function valid(value) {
  return value && Object.keys(value).sort().join() === 'day,intent,slot' &&
    intents.includes(value.intent) &&
    (value.day === null || days.includes(value.day)) &&
    (value.slot === null || slots.includes(value.slot)) &&
    (value.intent === 'reschedule' || (value.day === null && value.slot === null));
}

export function createInterpreter({ env = process.env, fetchImpl = globalThis.fetch,
  timeoutMs = 8000, beforeCall = async () => {}, observe = () => {} } = {}) {
  const { LLM_PROVIDER = 'groq', GROQ_API_KEY, GROQ_MODEL } = env;
  if (LLM_PROVIDER !== 'groq' || !GROQ_API_KEY?.trim() || !GROQ_MODEL?.trim()) {
    throw new Error('Groq configuration required');
  }
  async function request(masked,system = prompt, batchKeys) {
      if (!masked.replaceAll('[MASK]', '').trim()) return { intent: 'rephrase' };
      await beforeCall(masked);
      try {
        const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: 'Bearer ' + GROQ_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: GROQ_MODEL, temperature:0, response_format: { type: 'json_object' },
            messages: [{ role: 'system', content: system }, { role: 'user', content: masked }],
          }),
        });
        if (!response.ok) {
          observe({status:response.status,retryAfter:response.headers.get('retry-after')});
          await response.body?.cancel();
          return { intent: 'handoff' };
        }
        const data = await response.json();
        observe({status:response.status,input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens});
        const choice = data.choices[0];
        if (choice.finish_reason !== 'stop') return { intent: 'rephrase' };
        const result = JSON.parse(choice.message.content);
        if (batchKeys) {
          if (!result || Object.keys(result).length !== batchKeys.length ||
              !batchKeys.every(k=>Object.hasOwn(result,k) && valid(result[k]))) return null;
          return batchKeys.map(k=>result[k].intent==='unknown'?{intent:'rephrase'}:result[k]);
        }
        return valid(result) && result.intent !== 'unknown' ? result : { intent: 'rephrase' };
      } catch {
        return { intent: 'handoff' };
      }
  }
  return {
    interpret: text => request(mask(text)),
    // Offline evaluation only. Require exactly one independently validated
    // result per key; never align by array position on a partial response.
    async interpretBatch(texts) {
      const entries=texts.map((t,i)=>['item'+i,mask(t)]);
      const system=prompt+' For this batch, each input key is a separate unrelated customer. Return one JSON object keyed exactly like the input, each value the three-field object above. Never mix details across keys.';
      const answers=await request(JSON.stringify(Object.fromEntries(entries)),system,entries.map(([key])=>key));
      return Array.isArray(answers)?answers:null;
    },
  };
}
