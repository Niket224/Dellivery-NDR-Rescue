// Each row is an independently authored scenario; follow-ups test state, not isolated classification.
const rows = [
  ['en','tmrw mrng please',1,'morning'],
  ['en','bring it tomorow evning',1,'evening'],
  ['en','tommorow afternoon pls',1,'afternoon'],
  ['en','today mornin',0,'morning'],
  ['hinglish','parso mrng plz',2,'morning'],
  ['en','tmr evening',1,'evening'],
  ['en','move delivery to tomorrow mornin',1,'morning'],
  ['en','cashless payment link please','prepaid'],
  ['hinglish','parso subah aa jao',2,'morning'],
  ['hinglish','parso dopahar please',2,'afternoon'],
  ['hinglish','PARSO shaam!',2,'evening'],
  ['hinglish','parson morning',2,'morning'],
  ['hi','परसों सुबह भेजें',2,'morning'],
  ['hi','परसों दोपहर ठीक है',2,'afternoon'],
  ['ta','நாளை மறுநாள் மாலை',2,'evening'],
  ['en','day after tomorrow afternoon',2,'afternoon'],
  ['hi','कल evening ठीक है',1,'evening'],
  ['ta','tomorrow காலை please',1,'morning'],
  ['hinglish','aaj afternoon aa jao',0,'afternoon'],
  ['ta','இன்று evening',0,'evening'],
  ['hi','आज morning में',0,'morning'],
  ['hinglish','kal delivery shaam ko',1,'evening'],
  ['ta','நாளை online payment','prepaid'],
  ['hi','UPI लिंक भेजें','prepaid'],
  ['en',['tomorrow morning','actually evening'],1,'evening'],
  ['hinglish',['kal subah','nahi','parso shaam'],2,'evening'],
  ['en',['return it','no','tomorrow afternoon'],1,'afternoon'],
  ['en',['pay online','I changed my mind','yes'],'no_write'],
  ['hi',['कल सुबह','नहीं','आज शाम'],0,'evening'],
  ['ta',['நாளை காலை','இல்லை','இன்று மதியம்'],0,'afternoon'],
  ['en',['tomorrow evening','STOP'],'opt_out'],
  ['en',['return it',"don't return it",'yes'],'no_write'],
  ['en','Sunday morning','no_write'],
  ['en','this Sunday evening only','no_write'],
  ['hinglish','Sunday shaam ko bhejo','no_write'],
  ['hi','रविवार दोपहर','no_write'],
  ['ta','ஞாயிறு காலை','no_write'],
  ['en',['today morning','Sunday instead','yes'],'no_write'],
  ['en','2026-12-27 afternoon','no_write'],
  ['en',['Sunday morning','tomorrow evening'],1,'evening'],
];
export const challenges = rows.map(([language,input,target,slot],i)=>{
  const customer_turns = [input].flat();
  const action = typeof target === 'number' ? 'reattempt' : target;
  if (['reattempt','prepaid'].includes(action)) customer_turns.push(
    {en:'yes',hi:'हाँ',ta:'ஆம்',hinglish:'haan'}[language]);
  else if (action === 'no_write' && customer_turns.at(-1) !== 'yes') customer_turns.push('yes');
  return {language,customer_turns,reason_code:action==='prepaid'?'COD_NOT_READY':'CUSTOMER_NOT_REACHABLE',
    city:'Fixture',brand:'Fixture',gold:{action,day_offset:target,slot}};
});
