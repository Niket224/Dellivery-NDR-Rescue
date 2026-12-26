import { validateSlot } from './tms/client.js';
import { available } from './schedule.js';
import { confirmation, opening, say } from './templates.js';
import { mask, localAddress, hasContent } from './llm/privacy.js';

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
  morning: /\b(?:morning|subah|kaalai|kalai)\b|सुबह|காலை/,
  afternoon: /\b(?:afternoon|dopahar|madh?iyam)\b|दोपहर|மதியம்/,
  evening: /\b(?:evening|shaam|maalai|malai)\b|शाम|மாலை/,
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
  const value = t.replace(/^(?:please |actually )/,'').replace(/(?: please| ko)$/,'')
    .replace(/^(?:please )?(?:deliver|come|redeliver|bring it)(?: on)? /,'')
    .replace(/ (?:aa jao|aao|bhejo|vaanga|vanga|வாருங்கள்|आ जाओ)$/u,'')
    .replace(/\bnaa?lai(?:kku|ki)?\b/gu,'நாளை').replace(/\b(?:indru|innaikku)\b/g,'இன்று');
  const slot = Object.keys(slots).find(k => slots[k].test(value));
  const rawDay = (slot ? value.replace(slots[slot],'') : value).trim();
  const day = weekdayForms.get(rawDay) ?? rawDay;
  if (!day) return slot ? {slot} : null;
  if (!weekdays.includes(day) && !/^(?:\d{4}-\d{2}-\d{2}|today|tomorrow|day after tomorrow|in (?:3|three) days|kal|aaj|parson?|आज|कल|परसों|இன்று|நாளை|நாளை மறுநாள்)$/.test(day)) return null;
  return {date:dateOf(day,now),slot};
}

export function messageLanguage(c,raw) {
  const t=normalize(raw);
  const day=weekdayForms.get(t)??t;
  if (/^(?:yes|y|no|nope|ok(?:ay)?|confirm|sure|haan|han|ji|nahi|nahin|हाँ|हां|जी|नहीं|ஆம்|சரி|இல்லை|stop|agent|human|cancel|[\p{N}\s/:+.-]+)$/u.test(t)
      || weekdays.includes(day) || /^(?:today|tomorrow|day after tomorrow|kal|parson?|aaj|आज|कल|परसों|இன்று|நாளை|நாளை மறுநாள்|naa?lai(?:kku|ki)?)$/u.test(t)
      || Object.values(slots).some(re=>t.match(re)?.[0]===t)) return c.language;
  if (/\p{Script=Devanagari}/u.test(t)) return 'hi';
  if (/\p{Script=Tamil}/u.test(t)) return 'ta';
  if (/\b(?:naa?lai(?:kku|ki)?|indru|innaikku|vaanga|vanga|vendam|venum|vendum|varunga|anuppunga|pannunga|illainga|mudiyuma|pesanum|kaalai|maalai|madh?iyam)\b/.test(t)) return 'ta';
  if (/\b([wv]ap[ai]s|wapsi|kar|kardo|baat|haan|nahi|nahin|chahiye|kal|parso|aaj|bhej|bhejo|galat|karo|sahi|kya|ghar|hai|tha|ko|ka|se|mat|aao|jao|mujhe|mera|meri|din|shaam|subah|dopahar|karen|karo|kijiye|paisa|paise|kahan|kab|kya|nehi|naya)\b/.test(t)) return 'hinglish';
  if (/\b[a-z]+\s+[a-z]+|\b(?:today|tomorrow|please|help|reschedule|delivery|return|calling|cancelled)\b/.test(t)) return 'en';
  return c.language;
}

// Match a complete command, never a keyword inside a condition or negation.
function returnCommand(t) {
  const command=t.replace(/^please | please$/g,'').replace(/\bkar\s*do\b/g,'kardo');
  return /^(?:return|cancel)(?: it| (?:my |the |this )?(?:order|parcel|package))?$/.test(command) ||
    /^(?:(?:order|parcel|package) )?(?:[wv]ap[ai]s|return|cancel)(?: kardo| karo| bhej do| bhejo)?$/.test(command) ||
    /^(?:mujhe )?(?:(?:ye|yeh|mera) )?(?:(?:parcel|order) )?nahin? chahiye$/.test(command) ||
    /^(?:कृपया )?(?:(?:पार्सल|ऑर्डर) )?(?:वापस|रद्द)(?: कर दो| करें| करो| भेजें| भेज दो)?$|^(?:मुझे )?नहीं चाहिए$/u.test(command) ||
    /^(?:பார்சலை(?:த்)? )?(?:திருப்பி அனுப்ப(?:வும்|ுங்கள்)|ரத்து செய்(?:யுங்கள்|யவும்)?|வேண்டாம்)$/u.test(command) ||
    /^i (?:don't|do not|no longer) (?:want|need) (?:it|this|the parcel|my order|this order)(?: anymore)?$/.test(command);
}

function requestsAgent(t,menu) {
  if (menu && /^(?:baat|talk|speak|call|बात|कॉल|பேச|பேசணும்|அழைப்பு)$/.test(t)) return true;
  return /^(?:please )?(?:(?:i (?:want|need|would like) to )?(?:talk to |speak to |connect me to )?(?:an? )?(?:agent|human|human agent|supervisor|representative|person)|call me(?: back)?|call karo|(?:mujhe )?(?:agent|insaan|support) se baat(?: karni hai| karao)?|(?:मुझे )?(?:एजेंट|प्रतिनिधि|इंसान) से बात(?: करनी है| कराएं| करें)?|प्रतिनिधि|एजेंट|कॉल करो|कॉल करें|फोन करो|बात करनी है|உதவியாளர்|முகவர்|ஏஜென்ட்|(?:உதவியாளரிடம்|முகவரிடம்|ஏஜெண்டிடம்|மனிதரிடம்) பேச(?: வேண்டும்|வும்|ணும்)?|அழைக்கவும்|என்னை அழைக்கவும்)(?: please)?$/u.test(t);
}

// Persist question identity separately from localized prose and the original NDR.
export async function decide(c,raw,now,tms,interpreter) {
  const previous=c.question;
  const priorDraft=c.draft;
  const result=await interpretTurn(c,raw,now,tms,interpreter);
  const question=result.write?undefined:c.state==='confirming'?'confirm':result.question;
  c.question=question;
  c.unclear=question==='redirect' ? (c.unclear||0)+1 : 0;
  const sameDraft=question!=='confirm'||JSON.stringify(priorDraft)===JSON.stringify(c.draft);
  c.repeats=question && previous===question && sameDraft ? (c.repeats||1)+1 : 1;
  if (c.unclear>=3 || c.repeats>2) {
    c.state='handoff';
    delete c.draft;
    delete c.choosingDay;
    delete c.question;
    return {text:say(c,'handoff')};
  }
  return result;
}

async function interpretTurn(c,raw,now,tms,interpreter) {
  const t = normalize(raw);
  const detected=messageLanguage(c,t);
  if (!c.languages || c.languages.includes(detected)) c.language=detected;
  const reply = key => ({text:say(c,key),question:key});
  const menu=['redirect','terms'].includes(c.question) ||
    (!c.question && !c.choosingDay && !c.draft && !['ADDRESS_ISSUE','COD_NOT_READY'].includes(c.reason));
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
      const remaining=available(payload.date,now);
      if (!remaining.length) { c.choosingDay=true; return reply('whichDay'); }
      if (payload.slot && !remaining.includes(payload.slot)) delete payload.slot;
      if (!payload.slot && remaining.length<3) {
        c.draft={action:'reattempt',payload};
        return {question:'whichSlot',text:say(c,'remaining')+' '+remaining.map(k=>say(c,k)).join(' / ')};
      }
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
  if (confirming && old?.action==='reattempt' && /^(?:please )?cancel(?: please)?$/.test(t)) {
    return reply('redirect');
  }
  if (returnCommand(t)) return propose('rto',{reason:'Customer confirmed refusal'});
  const yes=/^(yes|y|ok(?:ay)?|confirm|sure|haan|han|हाँ|हां|जी|ஆம்|சரி)(?:[,\s]+(?:correct|please|confirm|sahi hai|ji|सही है|சரி|करें))?$/.test(t);
  if (yes && confirming && old) {
    if (old.action==='reattempt') {
      try { validateSlot(old.payload.date,old.payload.slot,now); }
      catch { return askSchedule({date:old.payload.date}); }
    }
    return {write:old};
  }
  if (yes && old?.action==='reattempt') return askSchedule(old.payload);
  if (yes || /^(no|nope|nahi|नहीं|இல்லை)$/.test(t)) return {text:opening(c),question:'opening'};
  if (requestsAgent(t,menu || c.question==='opening')) return finish('handoff');
  if (/^(?:new date|another day|naya din|nayi date|नई तारीख|வேறு நாள்)$/u.test(t)) {
      c.choosingDay=true;
      return reply('whichDay');
  }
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
  if (/^(?:please )?(?:pay online|switch to prepaid|online pay karo|ऑनलाइन भुगतान|ஆன்லைனில் செலுத்தலாமா|இணைய வழி கட்டணம்)$/.test(t)) return propose('payment-mode',{mode:'prepaid'});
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
    return {text:opening(c),question:'opening'};
  }
  const masked=mask(raw,c);
  if (!interpreter || !hasContent(masked)) return reply('redirect');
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
  if ((masked.replaceAll('[MASK]','').match(/[\p{L}\p{M}]+/gu)??[]).length<2) return reply('redirect');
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
