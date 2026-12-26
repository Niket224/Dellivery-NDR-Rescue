import { HOUR } from './models.js';
import { available } from './schedule.js';
import { decide, isStop, messageLanguage } from './rules.js';
import { confirmation, opening, say } from './templates.js';
import { createTmsClient, outcomeKey, TmsError } from './tms/client.js';
import { mask } from './llm/groq.js';

const terminal = new Set(['resolved','optedOut','closed','handoff']);
const replies = text => text ? [{text}] : [];
const prohibitedHumanReply = text => /\b(?:refund|discount|free delivery|free shipping|cashback|10% off|money back)\b|छूट|रिफंड|मुफ़्त डिलीवरी|தள்ளுபடி|இலவச விநியோகம்/i.test(text);

// Each HTTP request waits for earlier turns, including their write-backs.
// Mongo version checks also reject stale commits from overlapping processes.
export function rescue(store, { client = key => createTmsClient({key}), now = Date.now, interpreter } = {}) {
  const turns = new Map();
  function serial(id,work) {
    const previous = turns.get(id) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(work);
    turns.set(id,task);
    return task.finally(() => { if (turns.get(id) === task) turns.delete(id); });
  }

  async function start(awb,key,source='eval',ndrId) {
    for await (const page of client(key).ndrPages({awb})) {
      const row = page.data.find(r => r.awb === awb && (!ndrId || r.ndr_id===ndrId));
      if (!row) continue;
      const [c] = await store.startPage([row],key,new Date(now()),source);
      if (!c) return null;
      const silent = c.takenOver || terminal.has(c.state) || await store.suppressed(c);
      return {conversation_id:c._id,messages:replies(silent ? null : opening(c))};
    }
    return null;
  }

  async function dispatch(c) {
    const o = await store.pending(c._id);
    if (!o) return [];
    if (o.awb !== c.awb || o.ndr_id !== c.ndr_id || o._id !== outcomeKey(c.awb,c.ndr_id,o.action)) {
      throw new Error('Outcome binding mismatch');
    }
    const opt = o.action === 'opt-out';
    const suppressed = !opt && await store.suppressed(c);
    const payload = store.payload(o);
    const tms = client(store.token(c)).forNdr(o);
    let status = 'done';
    try {
      if (suppressed) status = 'cancelled';
      else if (opt) await tms.optOut();
      else if (o.action === 'reattempt') await tms.reattempt(payload);
      else if (o.action === 'address') await tms.correctAddress(payload);
      else if (o.action === 'payment-mode') await tms.switchToPrepaid();
      else if (o.action === 'rto') await tms.markRto(payload.reason);
      else throw new Error('Invalid outcome');
    } catch (error) {
      const transient = error instanceof TmsError && (!error.status || error.status === 429 || error.status >= 500);
      status = transient && o.attempts < 2 ? 'pending' : 'failed';
    }
    const at = new Date(now());
    const silent = opt || suppressed || await store.suppressed(c);
    c.state = silent ? 'optedOut' : status === 'done' ? 'resolved' : status === 'pending' ? 'writing' : 'handoff';
    if (c.state==='resolved') c.resolution=o.action;
    c.needsOps = status === 'failed';
    const text = opt && !c.stopAcknowledged && !c.takenOver ? say(c,'stopped') :
      silent || status === 'pending' ? null : say(c,c.state);
    if (opt) { c.stopAcknowledged=true; c.takenOver=false; }
    await store.save(c,at,{text,type:'write_'+status,completion:{
      id:o._id,status,retryAt:new Date(+at + 60000 * (o.attempts+1)),
    }});
    if (status === 'pending' && !opt) throw new TmsError(503);
    return replies(text);
  }

  function turn(id,input) {
    return serial(id,async () => {
      const c = await store.load(id);
      if (!c) return null;
      if (c.state === 'optedOut' || await store.suppressed(c)) return [];
      const stop = isStop(input);
      if (!stop && c.takenOver) {
        await store.refreshPolicy(c);
        const detected=messageLanguage(c,input);
        if (!c.languages || c.languages.includes(detected)) c.language=detected;
        await store.save(c,new Date(now()),{input,type:'during_takeover'});
        return [];
      }
      if (!stop && terminal.has(c.state)) return [];
      if (c.state === 'writing' && !stop) return dispatch(c);
      const at = new Date(now());
      const api=client(store.token(c));
      // Chats opened before shipment-aware masking need their private context
      // restored before using Groq. A failed lookup leaves local rules available.
      if (!stop && !c.address && interpreter) {
        try {
          for await (const page of api.ndrPages({awb:c.awb})) {
            const row=page.data.find(r=>r.ndr_id===c.ndr_id && r.awb===c.awb);
            if (row) {
              c.address=row.address;
              c.customerName=row.customer?.name;
              break;
            }
          }
        } catch { /* No unprotected fallback. */ }
      }
      if (!stop) await store.refreshPolicy(c);
      let result = await decide(c,input,+at,api,c.address ? interpreter : undefined);
      const action=result.write?.action ?? c.draft?.action ?? (c.choosingDay?'reattempt':null);
      if (!stop && action && c.actions && !c.actions.includes(action)) {
        delete c.draft;
        c.state='handoff';
        result={text:say(c,'handoff')};
      }
      c.due = new Date(+at + HOUR);
      if (result.write) {
        c.state = stop ? 'optedOut' : 'writing';
        delete c.draft;
      }
      await store.save(c,at,{input,...result,type:result.write ? 'confirmed_'+result.write.action : c.state});
      if (!result.write) return replies(result.text);
      return dispatch(await store.load(id));
    });
  }

  async function tick() {
    const at = new Date(now());
    const jobs = (await store.retries(at)).map(id => () => serial(id,async () => {
      const o = await store.pending(id);
      if (o && o.retryAt <= at) await dispatch(await store.load(id));
    }));
    for (const id of await store.due(at)) {
      jobs.push(() => serial(id,async () => {
        const c = await store.load(id);
        if (!c || c.takenOver || terminal.has(c.state) || c.state === 'writing' || c.due > at) return;
        if (await store.suppressed(c)) {
          c.state = 'optedOut';
          return store.save(c,at,{type:'suppressed'});
        }
        await store.refreshPolicy(c);
        if (c.draft && c.actions && !c.actions.includes(c.draft.action)) {
          delete c.draft;
          c.state='handoff';
          return store.save(c,at,{type:'brand_handoff',text:say(c,'handoff')});
        }
        if (c.reminded || c.repeats>=2) {
          c.state = 'handoff';
          return store.save(c,at,{type:'no_reply_handoff'});
        }
        c.reminded = true;
        c.due = new Date(+at + HOUR);
        const plan=c.draft?.action==='reattempt'?c.draft.payload:null;
        const slots=plan?.date?available(plan.date,+at):[];
        if (plan?.date && (!slots.length || (plan.slot && !slots.includes(plan.slot)))) {
          c.state='collecting';
          delete c.draft;
          c.question='whichDay';
          c.choosingDay=true;
        }
        const prompt = c.state==='confirming' ? confirmation(c,c.draft) :
          c.question==='whichSlot' && slots.length ? say(c,'remaining')+' '+slots.map(s=>say(c,s)).join(' / ') :
          c.question && c.question!=='opening' ? say(c,c.question) : opening(c);
        c.repeats=(c.repeats||1)+1;
        await store.save(c,at,{type:'reminder',text:say(c,'reminder')+' '+prompt});
      }));
    }
    // A whole seed batch may become due together. Bound the transaction load.
    let failed = false;
    for (let i = 0; i < jobs.length; i += 12) {
      const batch = await Promise.allSettled(jobs.slice(i,i+12).map(run => run()));
      if (batch.some(r => r.status === 'rejected')) failed = true;
    }
    if (failed) throw new Error('Some jobs require retry');
  }

  let scan;
  function poll(key) {
    if (scan) return scan;
    scan = (async () => {
      for await (const page of client(key).ndrPages({background:true})) {
        await store.startPage(page.data,key,new Date(now()),'inbox');
      }
    })().finally(() => { scan = null; });
    return scan;
  }
  async function verifyDelivery(key) {
    const c=await store.nextCheck(key,new Date(now()));
    if (!c) return;
    const shipment=await client(key).getShipment(c.awb,true);
    if (shipment.awb===c.awb && shipment.status?.toLowerCase()==='delivered') {
      await store.delivered(c,new Date(now()));
    }
  }

  function operate(id,tenant,action,template) {
    return serial(id,async()=>{
      const c=await store.load(id);
      if (!c || c.tenant!==tenant || !['collecting','confirming','handoff'].includes(c.state) ||
          await store.suppressed(c)) return false;
      const at=new Date(now());
      await store.refreshPolicy(c);
      if (action==='take' && !c.takenOver) {
        c.takenOver=true;
        delete c.draft;
        delete c.choosingDay;
        c.state='collecting';
      } else if (action==='release' && c.takenOver) {
        c.takenOver=false;
        delete c.question;
        c.unclear=c.repeats=0;
        c.due=new Date(+at+HOUR);
      } else if (action==='reply' && c.takenOver) {
        const text=typeof template==='object' ? template?.text :
          humanOptions(c).find(o=>o.key===template)?.text;
        if (typeof text!=='string' || !text.trim() || text.length>1000 || prohibitedHumanReply(text)) return false;
        await store.save(c,at,{human:true,text:text.trim(),type:'operator_reply'});
        return true;
      } else return false;
      await store.save(c,at,{type:action==='take'?'operator_joined':'operator_released'});
      return true;
    });
  }
  return {start,turn,tick,poll,operate,verifyDelivery};

}

export function humanOptions(c) {
  const keys=['humanHelp','humanCheck','humanThanks'];
  if (!c.actions || c.actions.includes('reattempt')) keys.push('whichDay','whichSlot');
  if (!c.actions || c.actions.includes('address')) keys.push('address');
  return keys.map(key=>({key,text:say(c,key)}));
}
