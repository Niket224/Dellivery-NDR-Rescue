// TMS specifies dates and slot names only. Local policy: exclusive IST end hours.
const ends={morning:12,afternoon:16,evening:20};
const dayMs=86400000;
export function schedule(now) {
  const ist=new Date(Number(now)+330*60000);
  return [0,1,2,3].flatMap(offset=>{
    const day=new Date(+ist+offset*dayMs);
    const slots=Object.keys(ends).filter(k=>offset>0 || ist.getUTCHours()<ends[k]);
    if (!slots.length || day.getUTCDay()===0) return [];
    return [{date:day.toISOString().slice(0,10),offset,slots}];
  });
}

export function available(date,now) {
  return schedule(now).find(d=>d.date===date)?.slots??[];
}
