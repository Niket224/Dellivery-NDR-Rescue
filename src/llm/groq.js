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
  score cricket match recommend phone good what who won why how
  chahie wapas bhejna karna aa jao bhej dena aana parson sham dopher ha ji
  match kaun jeeta ka hai din baad pehle fir dobara lena rakhna mujhe
  ऑनलाइन ऑर्डर रद्द वापस भेजें चाहिए फिर समय बदलें मैच कौन जीता रविवार
  ஞாயிறு ரத்துசெய் செலுத்தலாமா பிறகு வேண்டாம் மாற்றுங்கள்
  ஆன்லைனில் ஆர்டர் ரத்து திருப்பி அனுப்பவும் வேண்டும் மேட்ச் யார் ஜெயித்தார்
  हाँ हां नहीं मत करो कल आज परसों सुबह दोपहर शाम पता गलत बदलो पैसे नकद भुगतान बंद
  ஆம் இல்லை வேண்டாம் இன்று நாளை மறுநாள் காலை மதியம் மாலை முகவரி தவறு மாற்றவும் பணம் நிறுத்து
`.trim().split(/\s+/u));

export function mask(text) {
  if (typeof text !== 'string' || text.length > 2000) return '';
  const tokens = text.normalize('NFC').toLowerCase().replaceAll('’',"'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
  return tokens.map(t => vocabulary.has(t) ? t : '[MASK]').join(' ');
}

const intents = ['reschedule', 'address', 'prepaid', 'refusal', 'confirm', 'deny',
  'stop', 'human', 'unknown'];
const days = ['today', 'tomorrow', 'day_after_tomorrow', 'monday', 'tuesday',
  'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const slots = ['morning', 'afternoon', 'evening'];
const prompt = [
  'Interpret masked delivery text only. Return a JSON object with exactly three fields.',
  'intent: ' + intents.join('|'), 'day: null or ' + days.join('|'),
  'slot: null or ' + slots.join('|'),
  'Use day and slot only for reschedule and only when explicit.',
  'Recognize English, Hindi, Hinglish and Tamil, mixed language, abbreviations and typos. Parso means day_after_tomorrow in delivery requests. Unrelated topics are unknown.',
  'Masked tokens are unknown. Never guess. Use unknown for ambiguity.',
].join(' ');

function valid(value) {
  return value && Object.keys(value).sort().join() === 'day,intent,slot' &&
    intents.includes(value.intent) && value.intent !== 'unknown' &&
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
  return {
    async interpret(text) {
      const masked = mask(text);
      if (!masked.replaceAll('[MASK]', '').trim()) return { intent: 'rephrase' };
      await beforeCall(masked);
      try {
        const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: 'Bearer ' + GROQ_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: GROQ_MODEL, response_format: { type: 'json_object' },
            messages: [{ role: 'system', content: prompt }, { role: 'user', content: masked }],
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
        return valid(result) ? result : { intent: 'rephrase' };
      } catch {
        return { intent: 'handoff' };
      }
    },
  };
}
