// Local provider boundary. Unknown vocabulary is not evidence of private data.
const hidden='[MASK]';
const words=text=>text.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)??[];
const location=/\b(?:flat|bungalow|residency|heights|gardens|house|apartment|apt|floor|tower|block|building|villa|plot|road|rd|street|lane|avenue|colony|nagar|sector|gali|marg|society|landmark|near|opposite|beside|pin\s*code|address|ke paas|moved to|reside at|my location is|i live (?:at|in)|drop (?:it )?(?:at|off at)|(?:deliver|send)(?: it)? (?:to|at))\b|\bpata\b(?!\s+nahin?\b)|पता(?! नहीं)|गली|मकान|सड़क|रोड|नगर|कॉलोनी|फ्लैट|के पास|पिनकोड|मंजिल|मार्ग|முகவரி|தெரு|சாலை|வீட்டு எண்|வீடு|அருகில்|நகர்|அடுக்குமாடி|காலனி|அஞ்சல் குறியீடு/iu;
const contact=/[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}.-]+|https?:\/\/\S+|(?:\+?\p{N}[\s()./-]*){5,}\p{N}|\p{N}{5,}/giu;
const spoken=/(?:^|(?<=\s))(?:(?:zero|one|two|three|four|five|six|seven|eight|nine|oh|ek|do|teen|chaar|paanch|chhe|saat|aath|nau|शून्य|एक|दो|तीन|चार|पाँच|छह|सात|आठ|नौ|பூஜ்ஜியம்|ஒன்று|இரண்டு|மூன்று|நான்கு|ஐந்து|ஆறு|ஏழு|எட்டு|ஒன்பது)(?:[ -]+|(?=[,;.!?।]|$))){4,}/giu;

export function localAddress(text,c={}) {
  // Strip contact spans before looking for unit numbers. A phone followed by
  // two words is not a street, and a clock time is not a flat number.
  const value=text.normalize('NFKC').replace(/\p{Cf}/gu,'').toLowerCase();
  if (location.test(value) || /(?<!\p{N})\p{N}{6}(?!\p{N})/u.test(value)) return true;
  if (/\b(?:apartments|flats|towers|phase|enclave|layout|pincode|complex|chowk|sadan|vihar|bhavan|behind|next to|beside|ghar no|societies|avenue|blvd|plaza)\b|(?:^|\s)[a-z]-\d{1,5}(?:,|\s)|सोसाइटी|अपार्टमेंट|चौक|विहार|घर नंबर|பிளாட்|வீதி|மாடி|எதிரில்|அபார்ட்மெண்ட்|கதவு எண்/iu.test(value)) return true;
  const rest=value.replace(contact,' ').replace(/\b(?:after|before|till|until) \d{1,2}(?: ?[ap]m)?\b/g,' ')
    .replace(/\b\d{1,2}\s*(?:am|pm|hours?|days?|minutes?|mins?|din|baje)\b/g,' ')
    .replace(/\p{N}{1,2}\s*(?:दिन|बजे|மணி|நாள்|நாட்கள்)/gu,' ');
  if (/(?:^|\s)(?:no\.?\s*|#)\p{N}|\p{N}{1,4}[a-z]?\s*[,，]\s*\p{L}/u.test(rest) ||
      /(?:^|[\s,#])(?:\p{N}{1,5}[a-z]?|[a-z]-?\p{N}+)(?:[/-]\p{N}+|\s+[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+|[,，]))/u.test(rest)) return true;
  const normalized=' '+words(value).join(' ')+' ';
  return [c.address?.line1,c.address?.line2,c.address?.landmark].some(field=>{
    const phrase=words(String(field??'')).join(' ');
    return phrase && normalized.includes(' '+phrase+' ');
  });
}

// Context boundaries keep "I am not available" and "call me tomorrow"
// intact. These delimit name spans, not the vocabulary allowed to leave.
const boundary=/^(?:i|we|me|us|my|you|the|a|an|is|am|are|to|at|for|on|and|but|was|will|would|can|could|should|not|no|yes|now|later|again|here|there|home|away|back|available|unavailable|busy|ready|waiting|travelling|traveling|interested|sorry|still|please|today|tomorrow|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|delivery|deliver|order|parcel|package|return|cancel|send|call|pay|reschedule|agent|support|hai|hoon|hu|ko|se|ka|ke|ki|kal|aaj|parso|nahi|mat|bhejo|chahiye|hai|है|हूँ|हूं|को|से|पर|अभी|कल|आज|नहीं|कृपया|நான்|இன்று|நாளை|இல்லை|வீட்டில்|அவர்கள்|அவரிடம்|என்று|காலை|மாலை)$/iu;
const introduction=/(?:\b(?:my name is|i am called|mera naam(?: hai)?|naam hai|recipient is|ask for|hand (?:it )?to|leave (?:it )?with|contact|call|tell|named|dear|mr|mrs|ms)|मेरा नाम|नाम है|என் பெயர்|எனது பெயர்)\s*[:.]?\s+$/iu;
const self=/(?:\bi am|\bi['’]m|मैं|நான்)\s+$/iu;
const recipient=/^\s+(?:(?:tomorrow|today|kal|aaj|कल|आज|நாளை|இன்று)\s+)?(?:(?:will|can|should|would)\s+(?:receive|collect|accept|pay|pick up|be home)|(?:ko|se|ke paas)\s+(?:dena|de do|bhej|baat|lena)|को\s+(?:दें|देना|भेज)|(?:लेगा|लेंगी|लेंगे|वाला|बोल रहा|வாங்குவார்|அவரிடம்|அவர்களுக்கு|பெறுவார்))/iu;
const surname=/^(?:sharma|verma|singh|patel|kum[aá]r|gupta|iyer|nair|mehta|rao|khan|reddy|joshi|shah|das|kapoor|jain|mishra|agarwal|bhat|desai|menon|nambiar|sinha|malhotra|iyengar|kumaraswamy|शर्मा|वर्मा|सिंह|पटेल|गुप्ता|कुमार|जैन|जोशी|रावत|मिश्रा|खान|मेहता|ஐயர்|குமார்|ராஜன்|சிங்|செல்வன்|தேவி|ராமன்|நாயர்)$/iu;
const predicate=/^(?:\w+ing|stuck|out|very|really|extremely|late|happy|unhappy|disappointed|unwell|free|unable|fine|here|घर|बाहर|ऑफिस|रास्ते|இங்கே|வெளியே|வேலையில்)$/iu;
const action=/^(?:wapas|wapis|vapas|vapis|wapsi|vapsi|bhej|do|karo|kardo|naya|din|jaldi|phir|subah|shaam|dopahar|घर|कर|दो|भेजें|वापस|திருப்பி|அனுப்பவும்|அனுப்புங்கள்)$/iu;

// A local name denylist supplements context for scripts with no capitalization.
// Outside these detections, unseen tokens pass through unchanged.
const givenNames=new Set(words(
  'Aarav Aarush Aditi Abhishek Aditya Akash Aman Amit Anand Ananya Anjali Ankit Arjun Arun Ashok Ayush Deepak Devika Divya Gaurav Harish Ishaan Karthik Kavya Kiran Krishna Lakshmi Meena Mohan Neha Nisha Pooja Priya Rahul Raj Rajesh Rakesh Ravi Riya Rohan Rohit Sahil Sanjay Sanjeev Saurabh Shreya Sneha Suresh Vikram Vivek Vijay '+
  'आरव अदिति अमित अंजलि अर्जुन आकाश आशा अरुण अनन्या दीपक नेहा प्रिया पूजा राहुल रोहन रोहित राज राजेश रवि रिया राकेश सुरेश सुनीता सीमा सुमित मोहन विवेक विक्रम किरण कविता '+
  'அருண் அருள் அனிதா ஆனந்த் கார்த்திக் கவிதா கண்ணன் குமார் கணேஷ் பிரியா ராஜ் ராஜேஷ் ரவி ரமேஷ் ராகுல் லட்சுமி சுரேஷ் செல்வி விஜய் விக்ரம் மீனா முருகன்'));
const connector=/^(?:after|before|until|then|because|if|so|when|as|in|with|from|also|about|thanks|phone|email|aur|par|pe|bhai|mere|हैं|का|के|की|और|बहन|भाई|பிறகு|மற்றும்|வருவார்|வாங்குவார்|பெறுவார்)$/iu;
const familyEnding=/(?:chakraborty|chatterjee|mukherjee|banerjee|kulkarni|choudhary|saxena|tripathi|kapur|yadav|malik|agrawal|bansal|pandey|chopra|tiwari|सक्सेना|तिवारी|चौधरी|यादव|पांडेय|त्रिपाठी|अग्रवाल|चोपड़ा|செழியன்|கிருஷ்ணன்|சாமி|குமாரி|குமார்|செல்வம்|சுந்தரம்)$/iu;
const tamilRecipient=/(?:ிடம்|க்கு)$/u;
function redactNames(text,c) {
  const known=new Set(words([c.customerName,c.city,...Object.values(c.address??{})].join(' ')));
  const tokens=[...text.matchAll(/\[MASK\]|[\p{L}\p{M}\p{N}]+/gu)];
  const privateIndices=new Set();
  const candidate=i=>tokens[i] && tokens[i][0]!==hidden && !boundary.test(tokens[i][0]) &&
    !connector.test(tokens[i][0]) && !action.test(tokens[i][0]) && !/\p{N}/u.test(tokens[i][0]);
  const end=i=>tokens[i].index+tokens[i][0].length;
  const adjacent=i=>i>0 && /^[ \t]+$/.test(text.slice(end(i-1),tokens[i].index));
  for (const [i,match] of tokens.entries()) {
    const word=match[0];
    if (word===hidden) continue;
    const lower=word.toLowerCase();
    if (known.has(lower) || [...known].some(k=>k.length>=2 && lower.startsWith(k) &&
        /^(?:க்கு|உக்கு|இடம்|ிடம்|விடம்|யிடம்|को|जी|का|के|की)$/u.test(lower.slice(k.length)))) privateIndices.add(i);
    if (!candidate(i)) continue;
    const before=text.slice(Math.max(0,match.index-50),match.index);
    const after=text.slice(end(i),end(i)+60);
    if (givenNames.has(word.toLowerCase())) {
      privateIndices.add(i);
      if (candidate(i+1) && adjacent(i+1) && !predicate.test(tokens[i+1][0]) &&
          (/^\p{Lu}/u.test(tokens[i+1][0]) || /^\s*[,;:]|^$/u.test(text.slice(end(i+1))))) privateIndices.add(i+1);
    }
    // A contact verb can introduce an uncapitalized recipient. Keep the verb
    // and surrounding time; don't consume actions like "try delivering".
    const contactPair=/\b(?:try|reach out to|check with|connect with|pass to|give to)\s+$/iu.test(before) &&
      candidate(i+1) && adjacent(i+1) && resemblesName(word) && resemblesName(tokens[i+1][0]);
    if (contactPair) {
      privateIndices.add(i);
      privateIndices.add(i+1);
    }
    if (introduction.test(before) || /\b(?:notify|inform|message|reach|speak to|talk to)\s+$/iu.test(before) ||
        (self.test(before) && !predicate.test(word) &&
        !/^\s+(?:because|about|that)\b/i.test(after))) {
      privateIndices.add(i);
      for(let j=i+1;j<=i+2 && candidate(j) && adjacent(j);j++) {
        if (predicate.test(tokens[j][0])) break;
        privateIndices.add(j);
      }
    }
    if (recipient.test(after) || surname.test(word) || familyEnding.test(word) ||
        (tamilRecipient.test(word) && /^\s+(?:கொடுங்கள்|கொடு|தரவும்|அனுப்பு|ஒப்படை)/u.test(after))) {
      privateIndices.add(i);
      if(adjacent(i) && candidate(i-1)) privateIndices.add(i-1);
    }
    if (/^\p{Lu}[\p{Ll}\p{M}]+$/u.test(word) &&
        ((candidate(i+1) && /^\s+\p{Lu}\p{Ll}/u.test(after)) || /^\s+\[MASK\]/u.test(after) ||
         (adjacent(i) && /^\p{Lu}\p{Ll}/u.test(tokens[i-1][0]) && candidate(i-1)) ||
         /^\s*[,;:]/u.test(after) || /\b(?:for|with|from|to|by)\s+$/iu.test(before) ||
         /^\s+(?:tomorrow|today|kal|aaj|parso|is|was|has|will|can|ko|se)\b/iu.test(after))) privateIndices.add(i);
  }
  let output='',cursor=0;
  for(let i=0;i<tokens.length;i++) if(privateIndices.has(i)){
    output+=text.slice(cursor,tokens[i].index)+hidden;
    cursor=end(i);
  }
  return output+text.slice(cursor);
}

export function mask(text,c={}) {
  if (typeof text!=='string' || text.length>2000) return '';
  if (localAddress(text,c)) return hidden;
  const clean=text.normalize('NFC').replace(/\p{Cf}/gu,'').replace(contact,hidden)
    .replace(spoken,hidden+' ');
  return redactNames(clean,c).trim();
}

function resemblesName(word) {
  return !boundary.test(word) && !action.test(word) && !connector.test(word) &&
    !predicate.test(word) && !/(?:ुए|ें|िए|ना|िये|ீர்கள்|ங்கள்|ு(ங்கள்|ங்க)|வும்|வேண்டும்|வில்லை|less|ment|ed|able|tion)$/iu.test(word) &&
    (/^[a-z]+$/i.test(word) ? /[aeiouy].*[aeiouy]/i.test(word) :
      /[\p{Script=Tamil}\p{Script=Devanagari}]/u.test(word));
}

export function hasContent(text) {
  const rest=text.replaceAll(hidden,'').trim();
  // Clear single-word commands are handled locally before this boundary.
  if (!/[\p{L}\p{N}]/u.test(rest) || /^[\p{L}\p{M}\p{N}]+[.,!?।]?$/u.test(text.trim())) return false;
  // Do not guess whether a bare pair of name-like words is a recipient.
  // Keep the original locally and clarify. This never strips words from prose.
  const pair=/^([\p{L}\p{M}]{3,})\s+([\p{L}\p{M}]{3,})[.!,]?$/u.exec(text.trim());
  if (!pair) return true;
  return !pair.slice(1).every(resemblesName);
}
