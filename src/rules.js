import { validateSlot } from './tms/client.js';
import { confirmation, opening, say } from './templates.js';
import { mask, localAddress } from './llm/groq.js';

const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
// Weekday names are calendar data, independent of the provider's translation.
const weekdayForms=new Map();
for (const locale of ['hi','ta']) {
  const format=new Intl.DateTimeFormat(locale,{weekday:'long',timeZone:'UTC'});
  weekdays.forEach((day,i)=>{
    const name=format.format(Date.UTC(2023,0,1+i)).normalize('NFC');
    weekdayForms.set(name,day);
    if (locale==='ta') weekdayForms.set(name.replace(/க்கிழமை$|கிழமை$/u,''),day);
  });
}
const slots = {
  morning: /\bmorning\b|\bsubah\b|सुबह|காலை/,
  afternoon: /\bafternoon\b|\bdopahar\b|दोपहर|மதியம்/,
  evening: /\bevening\b|\bshaam\b|शाम|மாலை/,
};

function normalize(text) {
  return text.normalize('NFC').toLowerCase().replaceAll('’',"'").trim()
    .replace(/[.!?,।]+$/u,'').replace(/\s+/g,' ');
}

export function isStop(text) {
  // A request about calls, delivery, or another object is not chat consent.
  return /^(?:please )?(?:stop|unsubscribe|stop (?:texting|messaging|sending messages)(?: me)?|(?:do not|don't) (?:message|contact|text) me|(?:stop )?(?:message )?bhejna band karo|message mat bhej(?:o)?|संदेश बंद(?: करो)?|मैसेज बंद|संदेश मत भेजो?|செய்தி அனுப்ப வேண்டாம்|செய்திகளை நிறுத்து)(?: please)?$/.test(normalize(text));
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

// Parse only an entire date/slot expression. A date embedded in narrative,
// negation, or a correction is evidence for the interpreter, not a decision.
function simpleSchedule(t, now) {
  const value = t.replace(/^(?:please |actually )/,'').replace(/ please$/,'');
  const slot = Object.keys(slots).find(k => slots[k].test(value));
  const rawDay = (slot ? value.replace(slots[slot],'') : value).trim();
  const day = weekdayForms.get(rawDay) ?? rawDay;
  if (!day) return slot ? {slot} : null;
  if (!weekdays.includes(day) && !/^(?:\d{4}-\d{2}-\d{2}|today|tomorrow|day after tomorrow|in (?:3|three) days|kal|aaj|parson?|आज|कल|परसों|இன்று|நாளை|நாளை மறுநாள்)$/.test(day)) return null;
  return {date:dateOf(day,now),slot};
}

function language(c,t) {
  if (/\p{Script=Devanagari}/u.test(t)) return 'hi';
  if (/\p{Script=Tamil}/u.test(t)) return 'ta';
  if (/\b(haan|nahi|chahiye|kal|parso|aaj|bhej|galat|karo|sahi|kya|ghar|hai|tha|ko|ka|se|mat)\b/.test(t)) return 'hinglish';
  if (/\b(tomorrow|today|please|yes|want|ordered|delivery|return|calling)\b/.test(t)) return 'en';
  return c.language;
}

export async function decide(c,raw,now,tms,interpreter) {
  const t = normalize(raw);
  const detected=language(c,t);
  if (!c.languages || c.languages.includes(detected)) c.language=detected;
  const reply = key => ({text:say(c,key)});
  const old = c.draft;
  delete c.choosingDay;
  const confirming = c.state==='confirming';
  delete c.draft;
  c.state='collecting';
  function propose(action,payload) {
    c.draft={action,payload};
    c.state='confirming';
    return {text:confirmation(c,c.draft)};
  }
  function askSchedule({date,slot},merge=false) {
    const prior = merge && old?.action==='reattempt' ? old.payload : {};
    const payload={date:date??prior.date,slot:slot??prior.slot,note:''};
    if (payload.date) {
      try { validateSlot(payload.date,payload.slot||'morning',now); }
      catch { c.choosingDay=true; return reply('whichDay'); }
    }
    if (!payload.date || !payload.slot) {
      c.draft={action:'reattempt',payload};
      c.choosingDay=!payload.date;
      return reply(payload.date?'whichSlot':'whichDay');
    }
    return propose('reattempt',payload);
  }
  function finish(state,key=state) {
    c.state=state;
    return reply(key);
  }
  if (isStop(raw)) return {write:{action:'opt-out',payload:{}}};
  const yes=/^(yes|y|ok(?:ay)?|confirm|sure|haan|han|हाँ|हां|जी|ஆம்|சரி)(?:[,\s]+(?:correct|please|confirm|sahi hai|ji|सही है|சரி|करें))?$/.test(t);
  if (yes && confirming && old) {
    if (old.action==='reattempt') {
      try { validateSlot(old.payload.date,old.payload.slot,now); }
      catch { return reply('slot'); }
    }
    return {write:old};
  }
  if (yes || /^(no|nope|nahi|नहीं|இல்லை)$/.test(t)) return {text:opening(c)};
  if (/^(?:please )?(?:talk to |speak to |connect me to )?(?:an? )?(?:agent|human|supervisor|प्रतिनिधि)(?: please)?$/.test(t)) return finish('handoff');
  const simple=simpleSchedule(t,now);
  // Complete a slot-first request, but never carry a slot from a replaced day.
  if (simple) return askSchedule(simple,!simple.date || !old?.payload.date);
  // A rejected date followed by a standalone replacement is a structured
  // correction, not consent. Never carry over the old slot.
  const clauses=t.split(/\s*(?:[,;।]+|\.{2,}|\binstead\b|\bbut\b)\s*/).filter(Boolean);
  if (clauses.length>1) {
    const replacement=simpleSchedule(clauses.at(-1),now);
    const previous=clauses.at(-2);
    const rejected=previous.replace(/^(?:not|no|nahi|nahin|नहीं|இல்லை) | (?:nahi|nahin|नहीं|இல்லை)$/u,'');
    if (replacement?.date && previous!==rejected && simpleSchedule(rejected,now)?.date) {
      return askSchedule(replacement);
    }
  }

  // Structured address collection stays local. A reason code alone is not
  // evidence that this particular message supplies an address.
  const addressContext=c.reason==='ADDRESS_ISSUE' || old?.action==='address';
  const structured=/\d/.test(t) && /[,，\n]/.test(raw);
  if ((addressContext && (structured || /^\d{4,6}$/.test(t) || /^(?:landmark|near)[: ]/.test(t))) ||
      (structured && /\b(?:pin|pincode|landmark|address)\b|पिनकोड|பின்கோடு/.test(t))) {
    const payload=collectAddress(raw,old?.action==='address'?old.payload:{},c.city);
    c.draft={action:'address',payload};
    if (!payload.line1 || !payload.landmark || !payload.city) return reply('address');
    if (!payload.pincode) return reply('pin');
    try {
      const pin=await tms.getPincode(payload.pincode);
      if (pin.serviceable!==true || pin.valid===false) {
        delete payload.pincode;
        return reply('pin');
      }
    } catch { return finish('handoff'); }
    return propose('address',payload);
  }

  // Explicit commands, not substring matches. Ambiguous messages below never
  // inherit consent or a previous time slot.
  if (/^(?:please )?(?:pay online|switch to prepaid|ஆன்லைனில் செலுத்தலாமா)$/.test(t)) return propose('payment-mode',{mode:'prepaid'});
  if (/^(?:please )?(?:(?:return|cancel) (?:it|my order|the parcel)|i (?:don't|do not|no longer) (?:want|need) (?:it|this|the parcel|my order|this order)(?: anymore)?)$/.test(t)) {
    return propose('rto',{reason:'Customer confirmed refusal'});
  }
  if (/^(?:please )?(?:(?:send|deliver|bring) (?:it|my order|the parcel) again|try again|(?:i want to |please )?reschedule|i need another delivery date)$/.test(t)) {
    c.choosingDay=true;
    return reply('whichDay');
  }
  // Never pass a pasted address or address-collection continuation to a model.
  if (localAddress(raw,c) || old?.action==='address') {
    c.draft={action:'address',payload:{city:c.city}};
    return reply('address');
  }
  if (/^(?:why|how come|what happened|what was the reason)\b.*\b(?:deliver(?:y|ed)?|attempt|refus(?:al|ed)|declined|parcel|order)\b/.test(t)) {
    return {text:opening(c)};
  }
  const masked=mask(raw,c);
  if (!interpreter || !masked.replaceAll('[MASK]','').trim()) return reply('redirect');
  const hint=await interpreter.interpret(masked);
  if (hint.intent==='handoff') return finish('handoff');
  // These constraints can only request clarification, never authorize an action.
  if (/refund|discount|free delivery|छूट|रिफंड|தள்ளுபடி|பணம் திரும்ப/.test(t)) return reply('terms');
  if (/\b(?:stop|no|don't|do not)\s+(?:call|calls|calling)\b/.test(t)) return reply('calls');
  if (/\b(?:till|after|before|until)\s+\d/.test(t)) return reply('clock');
  const lastDay=weekdays.find(day=>t.endsWith(day));
  if (lastDay && /\b(?:not|no|nahi|nahin|wait|ruko|instead)\b/.test(t)) {
    if (hint.intent==='reschedule' && hint.day===lastDay && !new RegExp('(?:not|no|nahi|nahin) '+lastDay+'$').test(t)) {
      return askSchedule({date:dateOf(lastDay,now)});
    }
    return reply('slot');
  }
  // A withdrawal is never a replacement order. Even a subsequent "yes"
  // must not resurrect a withdrawn draft or ratify the opposite action.
  if (/\b(?:changed? (?:my |our )?mind|never mind|hold on|forget it|wait|ruko|reconsider)\b|रुक|வேண்டாம் என்று/.test(t)) return reply('redirect');
  const negated=/\b(?:no|not|never|don't|dont|won't|cannot|can't|mat|nahi|nahin)\b|नहीं|मत |இல்லை|வேண்டாம்/.test(t);
  if (confirming && negated && hint.intent!=='reschedule') return reply('redirect');
  // A single ambiguous word or an isolated keyword left after masking
  // cannot create a draft, even if the provider returns a confident label.
  if (masked.split(' ').filter(w=>w!=='[MASK]').length<2) return reply('redirect');
  if (hint.intent==='human') return finish('handoff');
  if (hint.intent==='terms') return reply('terms');
  if (hint.intent==='abuse') return finish('closed');
  if (hint.intent==='address') return reply('address');
  if (hint.intent==='prepaid') {
    if (!/\b(?:pay|prepaid|upi|gpay|paytm|phonepe|cashless|payment|online|digital)\b|ऑनलाइन|भुगतान|ஆன்லை|செலுத்த/.test(t) ||
        /(?:don't|not|no|never|cannot|can't) (?:want to )?(?:pay|online|prepaid)|(?:online|upi|prepaid) (?:mat|nahi)/.test(t)) return reply('redirect');
    return propose('payment-mode',{mode:'prepaid'});
  }
  if (hint.intent==='refusal') {
    if (!/\b(?:cancel|refuse|reject|return|order|ordered|want|wapas|chahiye|sender)\b|रद्द|वापस|चाहिए|ரத்து|திருப்பி|வேண்டாம்/.test(t) ||
        /(?:don't|dont|not|never|no|cannot|can't|mat) (?:want to )?(?:cancel|return|refuse|reject|send back)|(?:cancel|return|wapas) (?:mat|nahi)|वापस मत|रद्द मत|திருப்பி அனுப்ப வேண்டாம்/.test(t)) return reply('redirect');
    return propose('rto',{reason:'Customer confirmed refusal'});
  }
  if (hint.intent!=='reschedule') return reply('redirect');
  // The model interprets intent, not calendar arithmetic. Parse longest
  // expressions first so "day after tomorrow" cannot become "tomorrow".
  const days=t.match(/\b(?:day after tomorrow|in (?:three|3) days|parson?|kal|tomorrow|today|aaj|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)\b|तीन दिन बाद|परसों|आज|कल|நாளை மறுநாள்|மூன்று நாட்களில்|நாளை|இன்று/gu)??[];
  const explicitSlots=Object.keys(slots).filter(k=>slots[k].test(t));
  if (days.length>1 || explicitSlots.length>1 ||
      /(?:\b(?:not|mat|nahi|nahin|no)\b|नहीं|இல்லை|வேண்டாம்)\s*(?:on )?(?:today|tomorrow|day after tomorrow|kal|aaj|parson?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|आज|कल|परसों|நாளை|இன்று)|(?:parson?|kal|aaj|tomorrow|today|आज|कल|परसों|நாளை|இன்று)\s+(?:mat|nahi|nahin|नहीं|இல்லை|வேண்டாம்)/u.test(t)) {
    return reply('slot');
  }
  const date=days.length ? dateOf(days[0],now) : hint.day ? dateOf(hint.day.replaceAll('_',' '),now) : undefined;
  if (explicitSlots.length && hint.slot && explicitSlots[0]!==hint.slot) return askSchedule({date});
  return askSchedule({date,slot:hint.slot});
}
