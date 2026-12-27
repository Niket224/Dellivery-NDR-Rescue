import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTmsClient, TmsError } from './tms/client.js';
import { vault, HOUR } from './models.js';

const reasons=['CUSTOMER_NOT_REACHABLE','ADDRESS_ISSUE','COD_NOT_READY',
  'FUTURE_DELIVERY_REQUESTED','CUSTOMER_REFUSED'];
const publicTicket = t => ({
  id:t._id, reason:t.reason, brand:t.brand, suffix:t.pending?null:t.awb.slice(-4),
  language:t.language, opened:!!t.conversation,
});

// Keep the budget independent of cookies so a new session cannot reset it.
function limit(max,windowMs) {
  const buckets=new Map();
  return (req,res,next)=>{
    const now=Date.now();
    for (const [id,b] of buckets) if (b.until<=now) buckets.delete(id);
    const bucket=buckets.get(req.ip)??{count:0,until:now+windowMs};
    buckets.set(req.ip,bucket);
    if (++bucket.count>max) {
      res.set('Retry-After',String(Math.ceil((bucket.until-now)/1000)));
      return res.sendStatus(429);
    }
    next();
  };
}

export async function demoRouter(db,store,service,{
  key=process.env.TMS_API_KEY,secret=process.env.DATA_KEY,tms=createTmsClient({key}),
}={}) {
  const router=express.Router();
  const tickets=db.collection('demoTickets');
  const pool=db.collection('demoCandidates');
  const box=vault(secret);
  const tenant=box.hash(key);
  await Promise.all([
    pool.createIndexes([{key:{tenant:1,awb:1},unique:true},
      {key:{expires:1},expireAfterSeconds:0}],{maxTimeMS:45000}),
    tickets.createIndexes([{key:{tenant:1,awb:1},unique:true},
      {key:{tenant:1,owner:1,reason:1},unique:true,partialFilterExpression:{active:true}},
      {key:{expires:1},expireAfterSeconds:0}],{maxTimeMS:45000}),
  ]);
  router.use(limit(100,60000), (req,res,next)=>{
    res.set('Cache-Control','no-store');
    if (req.get('X-Demo')!=='1' || req.get('Sec-Fetch-Site')==='cross-site') return res.sendStatus(403);
    const token=req.headers.cookie?.match(/(?:^|;\s*)ndr_demo=([a-f0-9]{64})(?:;|$)/)?.[1];
    const session=token || randomBytes(32).toString('hex');
    if (!token) res.cookie('ndr_demo',session,{httpOnly:true,sameSite:'strict',
      secure:req.secure || process.env.NODE_ENV==='production',path:'/api/demo',maxAge:24*HOUR});
    req.owner=box.hash('browser:'+session);
    next();
  },express.json({limit:'8kb'}));

  // Cache only reservation metadata. Never share a transcript or raw phone.
  let refresh;
  async function fill() {
    const seen=new Set();
    for await (const page of tms.ndrPages({background:true})) {
      const updates=[];
      for(const r of page.data) {
        const phone=String(r.customer?.phone??'').replace(/\D/g,'').slice(-10);
        if (!phone || !r.awb || !r.ndr_id || !reasons.includes(r.reason_code) ||
            r.payment_mode?.toLowerCase()!=='cod') continue;
        seen.add(r.reason_code);
        updates.push({updateOne:{filter:{tenant,awb:r.awb},upsert:true,update:{$set:{
          ndr_id:r.ndr_id,brand:r.brand,reason:r.reason_code,language:r.customer.preferred_language||'en',
          phoneHash:box.hash(phone),expires:new Date(Date.now()+HOUR)
        }}}});
      }
      if (updates.length) await pool.bulkWrite(updates);
      if (seen.size===reasons.length) break;
    }
  }

  // Allocate different, untouched sandbox NDRs, never reset an existing one.
  // A unique AWB reservation also isolates browsers racing to start the same chat.
  async function allocate(owner,needed,prior) {
    const issued=[];
    async function reserve(rows) {
      const query={tenant,awb:{$in:rows.map(r=>r.awb)}};
      const [used,active,blocked]=await Promise.all([
        tickets.distinct('awb',query),
        db.collection('conversations').distinct('awb',{...query,$or:[{version:{$gt:0}},{state:{$ne:'collecting'}},{source:{$ne:'inbox'}}]}),
        db.collection('optOuts').distinct('phoneHash',{tenant}),
      ]);
      const taken=new Set([...used,...active]);
      for (const r of rows) {
        if (!needed.has(r.reason) || taken.has(r.awb) || blocked.includes(r.phoneHash)) continue;
        const ticket={_id:randomUUID(),owner,tenant,awb:r.awb,ndr:r.ndr_id,brand:r.brand,
          language:r.language||'en',reason:r.reason,pending:!!r.pending,
          active:!prior,expires:new Date(Date.now()+HOUR)};
        try { await tickets.insertOne(ticket); }
        catch (e) {
          if (e.code!==11000) throw e;
          const existing=await tickets.findOne({tenant,owner,reason:r.reason,active:true});
          if (!prior && existing) {issued.push(existing);needed.delete(r.reason);}
          continue;
        }
        issued.push(ticket);
        needed.delete(r.reason);
      }
    }
    const cached=()=>pool.find({tenant,reason:{$in:[...needed]},expires:{$gt:new Date()}}).toArray();
    await reserve(await cached());
    if (needed.size) {
      const inbox=await db.collection('conversations').find({tenant,reason:{$in:[...needed]},
        source:'inbox',state:'collecting',version:0},{projection:{awb:1,ndr_id:1,reason:1,language:1,brand:1,phoneHash:1}}).toArray();
      if (inbox.length) await reserve(inbox);
    }
    if (needed.size) {
      refresh??=fill().catch(()=>{}).finally(()=>{refresh=undefined;});
      let timer;
      await Promise.race([refresh,new Promise(resolve=>{timer=setTimeout(resolve,3000);})]);
      clearTimeout(timer);
      await reserve(await cached());
    }
    // A busy TMS or an exhausted seed must not remove a reason from the UI.
    // This is a selector, not a fabricated AWB. Provision only on selection.
    if (needed.size) await reserve([...needed].map(reason=>({reason,pending:true,
      brand:'New sandbox shipment',awb:'pending:'+randomUUID()})));
    return issued;
  }

  async function open(ticket) {
    if (ticket.conversation) return ticket;
    if (ticket.pending) {
      const row=await tms.createSandboxNdr({reason_code:ticket.reason,language:ticket.language,
        customer_name:'Demo Customer'},'demo-'+ticket._id);
      if (!row?.awb || !row.ndr_id || row.reason_code!==ticket.reason) return null;
      ticket=await tickets.findOneAndUpdate({_id:ticket._id,pending:true},
        {$set:{awb:row.awb,ndr:row.ndr_id,brand:row.brand,pending:false}},
        {returnDocument:'after'});
      if (!ticket) return null;
    }
    if ((await tms.getShipment(ticket.awb)).opted_out!==false) {
      await tickets.updateOne({_id:ticket._id},{$set:{active:false}});
      return null;
    }
    const start=await service.start(ticket.awb,key,'demo',ticket.ndr);
    if (!start) {
      await tickets.updateOne({_id:ticket._id},{$set:{active:false}});
      return null;
    }
    const c=await store.load(start.conversation_id);
    if (c.version!==0 || c.state!=='collecting' || await store.suppressed(c)) {
      await tickets.updateOne({_id:ticket._id},{$set:{active:false}});
      return null;
    }
    return tickets.findOneAndUpdate({_id:ticket._id},{$set:{conversation:c._id},$unset:{expires:''}},
      {returnDocument:'after'});
  }

  router.get('/shipments',limit(12,60000),async(req,res)=>{
    const list=await tickets.find({tenant,owner:req.owner,active:true}).toArray();
    const needed=new Set(reasons.filter(reason=>!list.some(t=>t.reason===reason)));
    if (needed.size) list.push(...await allocate(req.owner,needed));
    if (!list.length) return res.sendStatus(503);
    res.json(list.sort((a,b)=>reasons.indexOf(a.reason)-reasons.indexOf(b.reason)).map(publicTicket));
  });
  router.use('/shipments/:id',async(req,res,next)=>{
    const ticket=await tickets.findOne({_id:req.params.id,tenant,owner:req.owner});
    if (!ticket) return res.sendStatus(404);
    req.ticket=ticket;
    next();
  });
  async function respond(ticket,res) {
    if (!ticket?.conversation) return res.sendStatus(409);
    res.json({...publicTicket(ticket),...await store.demoView(ticket.conversation)});
  }
  router.post('/shipments/:id/open',limit(20,60000),async(req,res)=>respond(await open(req.ticket),res));
  router.get('/shipments/:id',async(req,res)=>respond(req.ticket,res));
  router.post('/shipments/:id/messages',limit(15,60000),async(req,res)=>{
    const {text}=req.body??{};
    if (!req.ticket.conversation || !req.ticket.active) return res.sendStatus(409);
    if (typeof text!=='string' || !text.trim() || text.length>1000) return res.sendStatus(400);
    try { await service.turn(req.ticket.conversation,text); }
    catch (err) {
      // A lost upstream response leaves a durable pending outcome. Let the
      // web client track it without resending consent. Eval keeps its contract.
      if (!(err instanceof TmsError) || !(await store.pending(req.ticket.conversation))) throw err;
      res.status(202);
    }
    return respond(req.ticket,res);
  });
  router.post('/shipments/:id/fresh',limit(5,60000),async(req,res)=>{
    const previous=req.ticket;
    if (!previous.active || !previous.conversation) return res.sendStatus(409);
    const [next]=await allocate(req.owner,new Set([previous.reason]),previous);
    if (!next) return res.sendStatus(503);
    const replacement=await open(next);
    if (!replacement) return res.sendStatus(409);
    await db.client.withSession(session=>session.withTransaction(async()=>{
      const updated=await tickets.updateOne({_id:previous._id,active:true},{$set:{active:false}},{session});
      if (!updated.matchedCount) throw new Error('Shipment already changed');
      await tickets.updateOne({_id:next._id},{$set:{active:true}},{session});
    }));
    return respond(replacement,res);
  });
  return router;
}
