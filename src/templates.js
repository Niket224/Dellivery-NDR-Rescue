const languages = ['en', 'hinglish', 'hi', 'ta'];
const lines = {
  remaining:['Which slot works for you?', 'Kaunsa slot chahiye?', 'कौन सा समय चाहिए?', 'எந்த நேரம் வசதி?'],
  greeting:['Hello!', 'Namaste!', 'नमस्ते!', 'வணக்கம்!'],
  humanCheck:['I’m checking the shipment now.', 'Main shipment check kar raha hoon.', 'मैं अभी शिपमेंट की जाँच कर रहा हूँ।', 'இப்போது பார்சலைச் சரிபார்க்கிறேன்.'],
  humanHelp:['How can I help with your parcel?', 'Parcel ke liye kaise madad karun?', 'पार्सल के लिए क्या मदद चाहिए?', 'பார்சல் தொடர்பாக என்ன உதவி வேண்டும்?'],
  humanThanks:['Thanks for explaining. I’ve noted that.', 'Shukriya, maine note kar liya.', 'धन्यवाद, मैंने नोट कर लिया है।', 'நன்றி, குறித்துக் கொண்டேன்.'],

  calls: ['I can help here in chat. For call preferences, please contact the delivery desk. Choose a delivery date within three days, excluding Sunday, and a morning, afternoon or evening slot.','Chat mein madad kar sakte hain. Calls ke liye delivery team se baat karein. Sunday chhodkar 3 din ke andar date aur slot batayein.','कॉल के लिए डिलीवरी टीम से संपर्क करें। रविवार छोड़कर तीन दिन के अंदर तारीख और समय बताएं।','அழைப்புகளுக்கு டெலிவரி குழுவை அணுகவும். ஞாயிறு தவிர மூன்று நாட்களுக்குள் தேதி மற்றும் நேரத்தைத் தெரிவிக்கவும்.'],
  clock: ['I can’t guarantee an exact hour. Which date and slot (morning, afternoon or evening) work for you?','Exact time pakka nahi hai. Date aur subah, dopahar ya shaam batayein.','सटीक समय तय नहीं है। तारीख और सुबह, दोपहर या शाम बताएं।','சரியான மணிநேரத்தை உறுதி செய்ய இயலாது. தேதியும் காலை, மதியம் அல்லது மாலையும் கூறவும்.'],
  whichSlot: ['Which slot would you like: morning, afternoon or evening?', 'Kaunsa slot chahiye: subah, dopahar ya shaam?', 'कौन सा समय चाहिए: सुबह, दोपहर या शाम?', 'காலை, மதியம் அல்லது மாலை எது வசதியாக இருக்கும்?'],
  whichDay: ['Which delivery date works within the next three days, excluding Sunday?', 'Agle 3 din mein kaunsi date, Sunday chhodkar?', 'अगले तीन दिनों में रविवार छोड़कर कौन सी तारीख ठीक है?', 'அடுத்த மூன்று நாட்களில் ஞாயிறு தவிர எந்த நாள் வசதி?'],
  CUSTOMER_NOT_REACHABLE: ['We missed you.','Aapse contact nahi hua.','आपसे संपर्क नहीं हुआ।','உங்களைத் தொடர்பு கொள்ள முடியவில்லை.'],
  FUTURE_DELIVERY_REQUESTED: ['You requested a later delivery.','Aapne baad mein delivery maangi thi.','आपने बाद में डिलीवरी मांगी थी।','பின்னர் டெலிவரி செய்யக் கேட்டீர்கள்.'],
  ADDRESS_ISSUE: ['We could not find the address.','Address nahi mila.','पता नहीं मिला।','முகவரி கிடைக்கவில்லை.'],
  COD_NOT_READY: ['Cash was not ready. Switch to online payment or choose another delivery time?','Cash ready nahi tha. Online pay karna hai ya naya slot chahiye?','नकद तैयार नहीं था। ऑनलाइन भुगतान करेंगे या नया समय चुनेंगे?','பணம் தயாராக இல்லை. இணையத்தில் செலுத்தலாமா அல்லது வேறு நேரம் வேண்டுமா?'],
  CUSTOMER_REFUSED: ['Delivery was declined. Would you like a return or another attempt?','Delivery mana ki thi. Return karna hai ya phir se bhejein?','डिलीवरी मना की गई थी। वापस भेजें या फिर से डिलीवरी करें?','டெலிவரி மறுக்கப்பட்டது. திருப்பி அனுப்பவா அல்லது மீண்டும் முயற்சிக்கவா?'],
  slot: ['Please choose an available date and time.','Available date aur time chunein.','उपलब्ध तारीख और समय चुनें।','கிடைக்கும் நாளையும் நேரத்தையும் தேர்வு செய்யுங்கள்.'],
  address: ['Send house number and street, landmark, pincode (separate with commas).','Ghar number aur gali, landmark, pincode comma se alag bhejein.','मकान नंबर और गली, पहचान का स्थान, पिनकोड अल्पविराम से अलग करके भेजें।','வீட்டு எண் மற்றும் தெரு, அடையாளம், அஞ்சல் குறியீடு ஆகியவற்றைக் காற்புள்ளியால் பிரித்து அனுப்பவும்.'],
  pin: ['Please send a serviceable six-digit pincode.','Serviceable 6 digit pincode bhejein.','कृपया सेवा वाला छह अंकों का पिनकोड भेजें।','சேவை உள்ள ஆறு இலக்க அஞ்சல் குறியீட்டை அனுப்பவும்.'],
  confirm: ['Please confirm (yes/no):','Confirm karein (haan/nahi):','पुष्टि करें (हाँ/नहीं):','உறுதிப்படுத்தவும் (ஆம்/இல்லை):'],
  morning: ['morning','subah','सुबह','காலை'],
  afternoon: ['afternoon','dopahar','दोपहर','மதியம்'],
  evening: ['evening','shaam','शाम','மாலை'],
  'payment-mode': ['Switch to prepaid','Online payment','ऑनलाइन भुगतान','இணைய வழி கட்டணம்'],
  rto: ['Return to sender','Parcel wapas bhejein','पार्सल वापस भेजें','பார்சலைத் திருப்பி அனுப்பவும்'],
  reminder: ['Reminder:','Yaad dilane ke liye:','अनुस्मारक:','நினைவூட்டல்:'],
  redirect: ['What would you like to do? Choose another delivery day, return the parcel, or ask for an agent.','Kya karna chahenge? Naya delivery din chunein, parcel return karein ya agent se baat karein.','आप क्या करना चाहेंगे? डिलीवरी का नया दिन चुनें, पार्सल वापस भेजें या प्रतिनिधि से बात करें।','என்ன செய்ய விரும்புகிறீர்கள்? வேறு நாளைத் தேர்வு செய்யுங்கள், பார்சலைத் திருப்பி அனுப்புங்கள் அல்லது உதவியாளரிடம் பேசுங்கள்.'],
  terms: ['I cannot offer that. Retry delivery or return?','Yeh offer nahi kar sakte. Delivery phir se ya return?','यह ऑफ़र नहीं दे सकते। दोबारा डिलीवरी या वापसी?','அந்தச் சலுகை வழங்க முடியாது. மீண்டும் டெலிவரியா அல்லது திருப்பி அனுப்பவா?'],
  closed: ['I’ll close this chat. For help, contact the delivery desk through your order page.','Chat band kar rahe hain. Help ke liye order page se delivery team ko contact karein.','चैट समाप्त कर रहे हैं। सहायता के लिए ऑर्डर पेज पर डिलीवरी टीम से संपर्क करें।','உரையாடலை முடிக்கிறோம். உதவிக்கு ஆர்டர் பக்கத்தில் டெலிவரி குழுவைத் தொடர்புகொள்ளவும்.'],
  handoff: ['I’ve sent your request to a human agent for review. They’ll reply here.','Aapki request agent ko bhej di hai. Woh yahin reply karenge.','आपका अनुरोध प्रतिनिधि को भेज दिया है। वे यहीं जवाब देंगे।','உங்கள் கோரிக்கையை உதவியாளருக்கு அனுப்பிவிட்டேன். அவர் இங்கே பதிலளிப்பார்.'],
  stopped: ['You have opted out. No further messages.','Ab aur messages nahi aayenge.','अब और संदेश नहीं आएंगे।','இனி செய்திகள் அனுப்பப்படாது.'],
  resolved: ['Your delivery request has been recorded. Thank you.','Aapki request darj ho gayi hai. Dhanyavaad.','आपका अनुरोध दर्ज हो गया है। धन्यवाद।','உங்கள் கோரிக்கை பதிவாகிவிட்டது. நன்றி.'],
};

export function say(c, key) {
  return lines[key][Math.max(0, languages.indexOf(c.language))];
}

export function opening(c) {
  const intro = (c.tone==='warm'?say(c,'greeting')+' ':'') + say(c, c.reason);
  const action={ADDRESS_ISSUE:'address',COD_NOT_READY:'payment-mode',CUSTOMER_REFUSED:'rto'}[c.reason]||'reattempt';
  if (c.actions && (!c.actions.includes(action) || (!c.actions.includes('reattempt') && ['rto','payment-mode'].includes(action)))) return say(c,'humanHelp');
  if (c.reason === 'ADDRESS_ISSUE') return intro + ' ' + say(c, 'address');
  if (['CUSTOMER_NOT_REACHABLE','FUTURE_DELIVERY_REQUESTED'].includes(c.reason)) {
    return intro + ' ' + say(c, 'redirect');
  }
  return intro;
}

export function confirmation(c, { action, payload: p }) {
  let detail;
  if (action === 'reattempt') detail = p.date + ' ' + say(c, p.slot);
  else if (action === 'address') detail = [p.line1, p.landmark, p.city, p.pincode].join(', ');
  else detail = say(c, action);
  return say(c, 'confirm') + ' ' + detail;
}
