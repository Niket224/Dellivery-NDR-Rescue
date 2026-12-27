import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { outcomeKey } from './tms/client.js';
import { opening } from './templates.js';

export const HOUR = 3600000;
export function vault(hex) {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('Missing or invalid DATA_KEY');
  const key = Buffer.from(hex, 'hex');
  return {
    hash(value) { return createHmac('sha256', key).update(value).digest('hex'); },
    seal(value, binding) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(binding));
      const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(value, binding) {
      const bytes = Buffer.from(value, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
      decipher.setAAD(Buffer.from(binding));
      decipher.setAuthTag(bytes.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    },
  };
}

export async function models(db, secret) {
  const box = vault(secret);
  const shipments = db.collection('shipments');
  const conversations = db.collection('conversations');
  const messages = db.collection('messages');
  const outcomes = db.collection('outcomes');
  const timeline = db.collection('timelineEvents');
  const optOuts = db.collection('optOuts');
  const policies=db.collection('brandPolicies');
  // One bounded createIndexes command per collection; preserve names and options.
  const options={maxTimeMS:45000};
  await Promise.all([
    shipments.createIndexes([{key:{tenant:1,awb:1},unique:true}],options),
    conversations.createIndexes([{key:{tenant:1,awb:1,ndr_id:1},unique:true},
      {key:{tenant:1,ndr_id:1}},{key:{state:1,due:1}}],options),
    messages.createIndexes([{key:{conversation:1,at:1}}],options),
    outcomes.createIndexes([{key:{status:1,retryAt:1}},{key:{conversation:1,status:1}}],options),
    timeline.createIndexes([{key:{tenant:1,awb:1,at:1}}],options),
    optOuts.createIndexes([{key:{tenant:1,phoneHash:1},unique:true}],options),
    policies.createIndexes([{key:{tenant:1,brand:1},unique:true}],options),
  ]);
  function applyPolicy(c,policy) {
    c.tone=policy?.tone ?? 'standard';
    c.actions=policy?.actions;
    c.languages=policy?.languages;
    if (c.languages && !c.languages.includes(c.language)) c.language=c.languages[0];
    return c;
  }
  // Bring successful pre-console writes into the same reporting cohort.
  async function backfillResolutions() {
    let last;
    for (;;) {
      const filter={state:'resolved',resolvedAt:{$exists:false}};
      if (last!==undefined) filter._id={$gt:last};
      const legacy=await conversations.find(filter,{projection:{_id:1},timeoutMS:15000})
        .sort({_id:1}).limit(100).toArray();
      if (!legacy.length) return;
      last=legacy.at(-1)._id;
      const done=await outcomes.find({conversation:{$in:legacy.map(c=>c._id)},status:'done',action:{$ne:'opt-out'}},
        {projection:{conversation:1,updatedAt:1,action:1},timeoutMS:15000}).toArray();
      if (done.length) await conversations.bulkWrite(done.map(o=>({updateOne:{
        filter:{_id:o.conversation,state:'resolved',resolvedAt:{$exists:false}},
        update:{$set:{resolvedAt:o.updatedAt,resolution:o.action}}
      }})),{timeoutMS:15000});
      if (legacy.length<100) return;
    }
  }
  const transaction = fn => db.client.withSession(session =>
    session.withTransaction(() => fn({session}), {writeConcern:{w:'majority'}}));
  const event = (c,type,at) => ({conversation:c._id, tenant:c.tenant, awb:c.awb, type, at});
  function message(c,sender,text,at) {
    const id = randomUUID();
    const sensitive = sender==='agent' && c.draft?.action==='address' && c.state==='confirming';
    return { _id:id, conversation:c._id, sender, at, sensitive,
      turn:c.version, body:box.seal(text,id) };
  }
  const identity = c => ({tenant:c.tenant,phoneHash:c.phoneHash});
  const encoded = c => {
    const { draft, city, customerName, address, ...safe } = c;
    return {...safe, private:box.seal({draft,city,customerName,address},c._id)};
  };
  const decode = c => c && Object.assign(c,box.open(c.private,c._id));
  const load = async id => decode(await conversations.findOne({_id:id}));
  const suppressed = async c => !!await optOuts.findOne(identity(c));

  // A single transaction per page avoids a database round trip per shipment.
  async function startPage(rows,key,at,source) {
    const tenant = box.hash(key);
    const ids = rows.map(r => r.ndr_id);
    return transaction(async opts => {
      const known = await conversations.find({tenant,ndr_id:{$in:ids}},
        source === 'inbox' ? {...opts,projection:{ndr_id:1}} : opts).toArray();
      const seen = new Set(known.map(c => c.ndr_id));
      const fresh = [];
      for (const row of rows) {
        if (seen.has(row.ndr_id) || row.payment_mode?.toLowerCase() !== 'cod') continue;
        seen.add(row.ndr_id);
        const phone = String(row.customer?.phone ?? '').replace(/\D/g,'').slice(-10);
        const attemptedAt = new Date(row.attempted_at);
        if (!phone || !row.awb || !row.ndr_id || !Number.isFinite(+attemptedAt)) continue;
        const id = randomUUID();
        fresh.push({ _id:id, tenant, awb:row.awb, ndr_id:row.ndr_id, source, version:0,
          phoneHash:box.hash(phone), token:box.seal(key,'token:'+id),
          language:row.customer.preferred_language || 'en', reason:row.reason_code,
          customerName:row.customer?.name,address:row.address,city:row.address?.city, brand:row.brand, state:'collecting', createdAt:at,
          attemptedAt, deadline:new Date(+attemptedAt + HOUR/2), due:new Date(+at + HOUR),
          reminded:false, takenOver:false });
      }
      if (!fresh.length) return source === 'inbox' ? [] : known.map(decode);
      const blocked = new Set(await optOuts.distinct('phoneHash',
        {tenant,phoneHash:{$in:fresh.map(c=>c.phoneHash)}},opts));
      const configs=await policies.find({tenant,brand:{$in:fresh.map(c=>c.brand)}},opts).toArray();
      const history = [], inbox = [];
      for (const c of fresh) {
        applyPolicy(c,configs.find(p=>p.brand===c.brand));
        history.push(event(c,'ndr_received',at));
        if (blocked.has(c.phoneHash)) {
          c.state = 'optedOut';
          history.push(event(c,'suppressed',at));
        } else {
          c.firstContactAt = at;
          c.late = at > c.deadline;
          inbox.push(message(c,'agent',opening(c),at));
          history.push(event(c,c.late ? 'opening_late' : 'opening',at));
        }
      }
      await shipments.bulkWrite(fresh.map(c => ({updateOne:{
        filter:{tenant,awb:c.awb},update:{$set:{brand:c.brand,reason:c.reason,attemptedAt:c.attemptedAt,
          ndr_id:c.ndr_id,status:c.state}},upsert:true,
      }})),opts);
      await conversations.insertMany(fresh.map(encoded),opts);
      if (inbox.length) await messages.insertMany(inbox,opts);
      await timeline.insertMany(history,opts);
      return source === 'inbox' ? fresh : [...known.map(decode),...fresh];
    });
  }

  // Compare-and-swap the conversation and append messages, timeline and the
  // immutable write intent together. No network side effects inside a transaction.
  async function save(c,at,{input,text,type,write,completion,human} = {}) {
    return transaction(async opts => {
      c.updatedAt=at;
      if (human) {
        if (await optOuts.findOne(identity(c),opts)) throw Error('Suppressed');
        c.humanReplies=(c.humanReplies||0)+1;
      }
      if (completion?.status==='done' && c.state==='resolved') c.resolvedAt=at;
      const changed = await conversations.replaceOne({_id:c._id,version:c.version},
        encoded({...c,version:c.version+1}),opts);
      if (!changed.matchedCount) throw new Error('Stale conversation');
      const history = [];
      if (input) {
        await messages.insertOne(message(c,'customer',input,at),opts);
        history.push(event(c,'customer_message',at));
      }
      if (write) {
        const id = outcomeKey(c.awb,c.ndr_id,write.action);
        const sealed = box.seal(write.payload,id);
        // _id is the exact TMS key. A second insert cannot replace the first payload.
        await outcomes.insertOne({_id:id,conversation:c._id,awb:c.awb,ndr_id:c.ndr_id,
          action:write.action, confirmedAt:at, payload:sealed,status:'pending',retryAt:at,attempts:0},opts);
        if (write.action === 'opt-out') {
          await outcomes.updateMany({conversation:c._id,status:'pending',action:{$ne:'opt-out'}},
            {$set:{status:'cancelled',updatedAt:at}},opts);
          await optOuts.updateOne(identity(c),{$setOnInsert:{at}}, {...opts,upsert:true});
        }
      }
      if (completion) {
        const result = await outcomes.updateOne({_id:completion.id,status:'pending'},
          {$set:{status:completion.status,retryAt:completion.retryAt,updatedAt:at},$inc:{attempts:1}},opts);
        if (!result.matchedCount) throw new Error('Outcome already completed');
      }
      history.push(event(c,type ?? c.state,at));
      if (text) {
        await messages.insertOne(message(c,human?'human':'agent',text,at),opts);
        history.push(event(c,human?'human_message':'agent_message',at));
      }
      await timeline.insertMany(history,opts);
      await shipments.updateOne({tenant:c.tenant,awb:c.awb,ndr_id:c.ndr_id},{$set:{status:c.state}},opts);
    });
  }
  async function demoView(id) {
    const c=await load(id);
    const [history,done,blocked]=await Promise.all([
      messages.find({conversation:id}).sort({at:1,turn:1,sender:-1}).toArray(),
      outcomes.findOne({conversation:id,status:'done'},{sort:{confirmedAt:-1}}),
      suppressed(c),
    ]);
    const state=blocked?'optedOut':c.takenOver?'human':c.state;
    const transcript=history.map(m=>{
      const text=box.open(m.body,m._id);
      let display=text;
      if (m.sensitive) {
        display=text.split(':')[0]+': ••••••';
      }
      return {sender:m.sender,text:display||'•••',at:m.at};
    });
    const result=done?{action:done.action}:null;
    if (done?.action==='reattempt') {
      const {date,slot}=box.open(done.payload,done._id);
      Object.assign(result,{date,slot});
    }
    return {state,language:c.language,messages:transcript,result,question:c.question,choosingDay:c.choosingDay,actions:c.actions,
      slot:c.draft?.action==='reattempt'?c.draft.payload.slot:undefined,
      day:c.draft?.action==='reattempt'?c.draft.payload.date:undefined};
  }
  return { startPage,load,save,suppressed,demoView,backfillResolutions,
    refreshPolicy:async c=>applyPolicy(c,await policies.findOne({tenant:c.tenant,brand:c.brand})),
    tenant:key=>box.hash(key),
    async nextCheck(key,at) {
      return conversations.findOneAndUpdate({tenant:box.hash(key),state:'resolved',deliveredAt:{$exists:false},
        resolution:{$in:['reattempt','address','payment-mode']},$or:[{checkAt:{$exists:false}},{checkAt:{$lte:at}}]},
        {$set:{checkAt:new Date(+at+HOUR)}},{sort:{checkAt:1},returnDocument:'after'});
    },
    async delivered(c,at) {
      await transaction(async opts=>{
        const update=await conversations.updateOne({_id:c._id,state:'resolved',deliveredAt:{$exists:false}},
          {$set:{deliveredAt:at,updatedAt:at},$inc:{version:1}},opts);
        if (update.modifiedCount) await timeline.insertOne(event(c,'delivery_verified',at),opts);
      });
    },
    messageText:m=>box.open(m.body,m._id),
    token:c => box.open(c.token,'token:'+c._id),
    payload:o => box.open(o.payload,o._id),
    pending:id => outcomes.findOne({conversation:id,status:'pending'}),
    retries:at => outcomes.distinct('conversation',{status:'pending',retryAt:{$lte:at}}),
    due:at => conversations.distinct('_id',{state:{$in:['collecting','confirming']},due:{$lte:at}}),
  };
}
