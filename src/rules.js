import { validateSlot } from './tms/client.js';
import { confirmation, opening, say } from './templates.js';
import { mask } from './llm/groq.js';

const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const slots = {
  morning: /\bmorning\b|\bsubah\b|सुबह|காலை/,
  afternoon: /\bafternoon\b|\bdopahar\b|दोपहर|மதியம்/,
  evening: /\bevening\b|\bshaam\b|शाम|மாலை/,
};

export function isStop(text) {
  return /^(?:please\s+)?stop(?:\s|[.!?,]|$)|\bunsubscribe\b|do not (?:message|contact)|don't message|message mat bhej|संदेश बंद|मैसेज बंद|संदेश मत भेज|செய்தி அனுப்ப வேண்டாம்|செய்திகளை நிறுத்து/i.test(text.trim());
}

function dateOf(text, now) {
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (iso) return iso;
  const day = new Date(now + 330 * 60000);
  let offset;
  if (/day after tomorrow|\bparso[n]?\b|परसों|நாளை மறுநாள்/.test(text)) offset = 2;
  else if (/\btomorrow\b|\bkal\b|कल|நாளை/.test(text)) offset = 1;
  else if (/\btoday\b|\baaj\b|आज|இன்று/.test(text)) offset = 0;
  else if (/\bin (?:three|3) days\b|तीन दिन बाद|மூன்று நாட்களில்/.test(text)) offset = 3;
  else {
    const target = weekdays.findIndex(name => text.includes(name));
    if (target < 0) return;
    offset = (target - day.getUTCDay() + 7) % 7;
  }
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0,10);
}

function collectAddress(raw, prior, city) {
  const parts = raw.split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
  const pin = raw.match(/(?<!\d)[1-9]\d{5}(?!\d)/)?.[0];
  const draft = { ...prior, city };
  if (pin) draft.pincode = pin;
  if (parts.length && /\d{4,}/.test(parts.at(-1))) parts.pop();
  if (parts.length) {
    const landmark = parts.length > 1 ? parts.pop() : null;
    const line = parts.join(', ').split(/[.।]\s+/).at(-1)
      .replace(/^(?:full address:|it is |address:|पता:|முகவரி:)\s*/i, '').trim();
    if (/\d/.test(line)) draft.line1 = line;
    const marker = landmark ?? (draft.line1 && !pin && !/\d/.test(line) ? line : '');
    if (marker) draft.landmark = marker.replace(/^(?:near |landmark[: ]+|पास |नज़दीक |लैंडमार्क[: ]+)|(?: ke paas| அருகில்| के पास)$/gi,'').trim();
  }
  return draft;
}

export async function decide(c, raw, now, tms, interpreter) {
  const t = raw.normalize('NFC').trim().toLowerCase().replace(/[.!?,।]+$/u,'');
  if (/[\u0900-\u097f]/u.test(t)) c.language = 'hi';
  else if (/[\u0b80-\u0bff]/u.test(t)) c.language = 'ta';
  else if (/\b(haan|nahi|chahiye|kal|parso|aaj|bhej|galat|karo|bhaiya|sahi|bekaar|pagal|lunga|kya|ghar)\b/.test(t)) c.language = 'hinglish';
  else if (/\b(tomorrow|today|please|yes|want|ordered|online payment|address is|return it)\b/.test(t)) c.language = 'en';

  const reply = key => ({ text: say(c,key) });
  function propose(action, payload) {
    c.draft = { action, payload };
    c.state = 'confirming';
    return { text: confirmation(c,c.draft) };
  }
  if (isStop(raw)) return { write: { action: 'opt-out', payload: {} } };
  if (/idiot|useless|go to hell|worst company|fuck|stupid|bekaar|pagal|बेकार|बेवकूफ|பயனற்ற|முட்டாள்/.test(t)) {
    c.state = 'closed';
    return reply('closed');
  }
  if (/human|agent|supervisor|प्रतिनिधि|மனித/.test(t)) {
    c.state = 'handoff';
    return reply('handoff');
  }
  if (/refund|discount|free delivery|छूट|रिफंड|தள்ளுபடி|பணம் திரும்ப/.test(t)) {
    c.state = 'collecting';
    delete c.draft;
    return reply('terms');
  }
  const yes = /^(yes|y|ok(?:ay)?|confirm|sure|haan|han|हाँ|हां|जी|ஆம்|சரி)(?:[,\s]+(?:correct|please|confirm|sahi hai|ji|सही है|சரி|करें))?$/.test(t);
  if (yes && c.state === 'confirming') {
    if (c.draft.action === 'reattempt') {
      try { validateSlot(c.draft.payload.date, c.draft.payload.slot, now); }
      catch { delete c.draft; c.state = 'collecting'; return reply('slot'); }
    }
    return { write: c.draft };
  }
  if (yes) return {text:opening(c)};
  if (/^(no|nope|nahi|नहीं|இல்லை)$|changed my mind$|don't (?:cancel|return)|do not (?:cancel|return)|cancel mat|not (?:tomorrow|today|on sunday)|मत भेजो/.test(t)) {
    delete c.draft;
    c.state = 'collecting';
    return { text: opening(c) };
  }
  if (/\b(?:cancel|refuse|return|never ordered|not ordered|didn't order|did not order|don't want|do not want|wapas|nahi chahiye)\b|रद्द|वापस|नहीं चाहिए|ரத்து|திருப்பி|வேண்டாம்/.test(t)
      && !/don't (?:cancel|return)|do not (?:cancel|return)|cancel mat/.test(t)) {
    return propose('rto', { reason: 'Customer confirmed refusal' });
  }
  if (/\b(prepaid|online|upi)\b|ऑनलाइन|ஆன்லைன்|ஆன்லைனில்/.test(t) && !/not online|no online|don't|नहीं करूंगा|not (?:pay|prepaid)|online nahi/.test(t)) {
    return propose('payment-mode', { mode: 'prepaid' });
  }
  let date = dateOf(t,now);
  const matches = Object.keys(slots).filter(k => slots[k].test(t));
  const old = c.draft;
  c.state = 'collecting';
  delete c.draft;
  if (/sunday|रविवार|ஞாயிறு/.test(t)) return reply('slot');
  const addressTurn = c.reason === 'ADDRESS_ISSUE' || old?.action === 'address' || /address|पता|முகவரி/.test(t);
  const unrelated = /score|match|मैच|மேட்ச்/.test(t);
  if (unrelated) return reply('redirect');
  const incomplete = !date || !matches.length;
  const priorSlot = old?.action === 'reattempt' ? old.payload : {};
  const canMerge = (date || priorSlot.date) && (matches.length || priorSlot.slot) && (date || matches.length);
  const singleDetail = (date || matches.length) && !/\s/.test(t);
  if (interpreter && !addressTurn && incomplete && !canMerge && !singleDetail) {
    // Provider results can suggest a draft, never consent, opt-out or a write.
    const hint = await interpreter.interpret(mask(raw));
    if (hint.intent === 'handoff' || hint.intent === 'human') {
      c.state = 'handoff';
      return reply('handoff');
    }
    if (/not|don't|never|nahi|मत|नहीं|இல்லை/.test(t)) return reply('redirect');
    if (hint.intent === 'prepaid') return propose('payment-mode',{mode:'prepaid'});
    if (hint.intent === 'refusal') return propose('rto',{reason:'Customer confirmed refusal'});
    if (hint.intent === 'address') return reply('address');
    if (hint.intent !== 'reschedule') return reply('redirect');
    if (!date && hint.day) date = dateOf(hint.day.replaceAll('_',' '),now);
    if (!matches.length && hint.slot) matches.push(hint.slot);
  }
  if (matches.length || date) {
    if (matches.length > 1) return reply('slot');
    const prior = old?.action === 'reattempt' ? old.payload : {};
    const payload = { date: date ?? prior.date, slot: matches[0] ?? prior.slot, note: '' };
    if (!payload.date || !payload.slot) {
      c.draft = { action: 'reattempt', payload };
      return reply('slot');
    }
    try { validateSlot(payload.date, payload.slot, now); }
    catch { return reply('slot'); }
    return propose('reattempt',payload);
  }
  if (addressTurn) {
    const payload = collectAddress(raw, old?.action === 'address' ? old.payload : {}, c.city);
    c.draft = { action: 'address', payload };
    if (!payload.line1 || !payload.landmark || !payload.city) return reply('address');
    if (!payload.pincode) return reply('pin');
    try {
      const pin = await tms.getPincode(payload.pincode);
      if (pin.serviceable !== true || pin.valid === false) {
        delete payload.pincode;
        return reply('pin');
      }
    } catch { c.state = 'handoff'; return reply('handoff'); }
    return propose('address',payload);
  }
  return reply('redirect');
}
