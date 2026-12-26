import {mask,hasContent} from './privacy.js';
export {mask,localAddress} from './privacy.js';

// Display masking: preserve the sentence and redact only values that can
// identify a customer. Address messages stay local but must be readable in ops.
export function maskPrivate(text,c={}) {
  if (typeof text !== 'string' || text.length > 4000) return '';
  let display=text.normalize('NFC');
  const escape=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const privateValues=[c.customerName,c.city,...Object.values(c.address??{})]
    .filter(value=>typeof value==='string'&&value.trim()).sort((a,b)=>b.length-a.length);
  for (const value of privateValues) {
    display=display.replace(new RegExp(`(?<!\\p{L})\\p{N}{1,5}\\s+${escape(value)}(?!\\p{L})`,'giu'),'•••');
    display=display.replace(new RegExp(escape(value),'giu'),'•••');
  }
  display=display
    .replace(/(?<!\p{N})\p{N}{6}(?!\p{N})/gu,'•••')
    .replace(/(?<!\p{N})\+?\p{N}(?:[\s().-]*\p{N}){7,}(?!\p{N})/gu,value=>
      /^\d{4}-\d{2}-\d{2}$/.test(value)?value:'•••')
    .replace(/\b\d{1,5}\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,3}\s+(?:road|rd|street|st|lane|avenue|park|tower|view|nagar|colony|heights|residency)\b/giu,'•••')
    .replace(/\b(?:my name is|i am called|mera naam|call me|ask for|contact)\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,2}/giu,'•••')
    .replace(/(?:मेरा नाम|नाम है|என் பெயர்|எனது பெயர்)\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,2}/giu,'•••');
  return display;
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
  timeoutMs = 8000, beforeCall = async () => {}, observe = () => {}, warn = console.warn } = {}) {
  const { LLM_PROVIDER = 'groq', GROQ_API_KEY, GROQ_MODEL } = env;
  if (LLM_PROVIDER !== 'groq' || !GROQ_API_KEY?.trim() || !GROQ_MODEL?.trim()) {
    throw new Error('Groq configuration required');
  }
  async function request(masked,system = prompt, batchKeys) {
      if (!hasContent(masked)) return { intent: 'rephrase' };
      try {
        await beforeCall(masked);
        const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: 'Bearer ' + GROQ_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: GROQ_MODEL, temperature:0, response_format: { type: 'json_object' },
            messages: [{ role: 'system', content: system }, { role: 'user', content: masked }],
          }),
        });
        if (!response.ok) {
          warn('Groq request failed',Number(response.status));
          observe({status:response.status,retryAfter:response.headers.get('retry-after')});
          await response.body?.cancel();
          return { intent: 'handoff' };
        }
        const data = await response.json();
        observe({status:response.status,input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens});
        const choice = data.choices[0];
        if (choice.finish_reason !== 'stop') {
          warn('Groq response incomplete');
          return { intent: 'rephrase' };
        }
        const result = JSON.parse(choice.message.content);
        if (batchKeys) {
          if (!result || Object.keys(result).length !== batchKeys.length ||
              !batchKeys.every(k=>Object.hasOwn(result,k) && valid(result[k]))) {
            warn('Groq batch failed validation');
            return null;
          }
          return batchKeys.map(k=>result[k].intent==='unknown'?{intent:'rephrase'}:result[k]);
        }
        if (!valid(result)) {
          warn('Groq response failed validation');
          return {intent:'rephrase'};
        }
        return result.intent !== 'unknown' ? result : { intent: 'rephrase' };
      } catch {
        warn('Groq request or response processing failed');
        return { intent: 'handoff' };
      }
  }
  return {
    interpret: (text,context) => request(mask(text,context)),
    // Offline evaluation only. Require exactly one independently validated
    // result per key; never align by array position on a partial response.
    async interpretBatch(texts,contexts=[]) {
      const entries=texts.map((t,i)=>['item'+i,mask(t,contexts[i])]).filter(([,t])=>hasContent(t));
      const replies=texts.map(()=>({intent:'rephrase'}));
      if (!entries.length) return replies;
      const system=prompt+' For this batch, each input key is a separate unrelated customer. Return one JSON object keyed exactly like the input, each value the three-field object above. Never mix details across keys.';
      const answers=await request(JSON.stringify(Object.fromEntries(entries)),system,entries.map(([key])=>key));
      if (!Array.isArray(answers)) return null;
      entries.forEach(([key],i)=>{replies[Number(key.slice(4))]=answers[i];});
      return replies;
    },
  };
}
