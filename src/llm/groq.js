// Only fixed vocabulary can cross the provider boundary. Free text, including
// address components and numeric dates, stays local for deterministic handling.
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

export function mask(text) {
  if (typeof text !== 'string' || text.length > 2000) return '';
  const tokens = text.normalize('NFC').toLowerCase().replaceAll('’',"'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
  return tokens.map(t => vocabulary.has(t) ? t : '[MASK]').join(' ');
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
