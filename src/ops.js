import express from 'express';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {HOUR} from './models.js';
import {humanOptions} from './rescue.js';
import {maskPrivate} from './llm/groq.js';

const defaults={tone:'standard',languages:['en','hinglish','hi','ta'],actions:['reattempt','address','payment-mode','rto']};
const digest=value=>createHash('sha256').update(value).digest();
const equal=(a,b)=>typeof a==='string' && timingSafeEqual(digest(a),digest(b));
const subset=(items,choices)=>Array.isArray(items) && items.length<=choices.length &&
  new Set(items).size===items.length && items.every(i=>choices.includes(i));

export function metrics(rows,env) {
  const contacts=rows.filter(c=>c.firstContactAt);
  const contacted=new Set(contacts.map(c=>c.awb)).size;
  const resolved=contacts.filter(c=>c.resolvedAt);
  const rescued=new Set(resolved.filter(c=>c.deliveredAt && c.resolution!=='rto').map(c=>c.awb)).size;
  const times=resolved.map(c=>Math.max(0,c.resolvedAt-c.firstContactAt)).sort((a,b)=>a-b);
  const middle=Math.floor(times.length/2);
  const rates=[env.COST_PER_CONTACT_INR,env.COST_PER_HUMAN_REPLY_INR];
  const priced=rates.every(v=>typeof v==='string' && v.trim() && Number.isFinite(+v) && +v>=0);
  const cost=contacts.length*rates[0]+rows.reduce((n,c)=>n+(c.humanReplies||0),0)*rates[1];
  return {contacted,resolved:new Set(resolved.map(c=>c.awb)).size,rescued,
    percent:contacted?100*rescued/contacted:null,
    medianMs:times.length?(times[middle]+times[(times.length-1)>>1])/2:null,
    rates:priced?rates.map(Number):null,perRescue:priced&&rescued?cost/rescued:null};
}

export function opsRouter(db,store,service,env=process.env) {
  const router=express.Router();
  const tenant=store.tenant(env.TMS_API_KEY);
  const sessions=new Map(), attempts=new Map();
  const conversations=db.collection('conversations');
  const policies=db.collection('brandPolicies');
  const cookie={path:'/api/ops',httpOnly:true,sameSite:'strict',secure:env.NODE_ENV==='production'};
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.get('X-Ops')!=='1'||req.get('Sec-Fetch-Site')==='cross-site') return res.sendStatus(403);
    req.token=req.headers.cookie?.match(/(?:^|;\s*)ndr_ops=([a-f0-9]{64})(?:;|$)/)?.[1];
    next();
  },express.json({limit:'4kb'}));
  router.post('/login',(req,res)=>{
    if (!env.OPS_USERNAME?.trim() || !env.OPS_PASSWORD?.trim()) return res.sendStatus(503);
    const now=Date.now();
    for (const [k,v] of attempts) if (v.until<=now) attempts.delete(k);
    for (const [k,v] of sessions) if (v<=now) sessions.delete(k);
    const counter=attempts.get(req.ip)??{until:now+60000,count:0};
    attempts.set(req.ip,counter);
    if (++counter.count>8) return res.sendStatus(429);
    if (!equal(req.body?.username,env.OPS_USERNAME)||!equal(req.body?.password,env.OPS_PASSWORD)) return res.sendStatus(401);
    attempts.delete(req.ip);
    const token=randomBytes(32).toString('hex');
    sessions.delete(req.token);
    sessions.set(token,now+8*HOUR);
    res.cookie('ndr_ops',token,{...cookie,maxAge:8*HOUR}).sendStatus(204);
  });
  router.use((req,res,next)=>{
    if (!(sessions.get(req.token)>Date.now())) return res.sendStatus(401);
    next();
  });
  router.post('/logout',(req,res)=>{
    sessions.delete(req.token);
    res.clearCookie('ndr_ops',cookie).sendStatus(204);
  });
  router.get('/queue',async(req,res)=>{
    const rows=await conversations.find({tenant},{projection:{awb:1,brand:1,reason:1,state:1,language:1,
      firstContactAt:1,createdAt:1,updatedAt:1,resolvedAt:1,resolution:1,deliveredAt:1,
      humanReplies:1,takenOver:1,phoneHash:1}}).toArray();
    const blocked=new Set(await db.collection('optOuts').distinct('phoneHash',{tenant}));
    const items=rows.map(c=>({id:c._id,suffix:c.awb.slice(-4),brand:c.brand,reason:c.reason,
      language:c.language,at:c.updatedAt||c.createdAt,
      status:blocked.has(c.phoneHash)?'optedOut':c.deliveredAt?'delivered':c.takenOver?'human':c.state}))
      .filter(item=>['status','reason','brand','language'].every(k=>!req.query[k]||item[k]===req.query[k]))
      .sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id));
    const pageSize=50;
    const pages=Math.max(1,Math.ceil(items.length/pageSize));
    const page=Math.min(pages,Math.max(1,Math.floor(Number(req.query.page)||1)));
    res.json({items:items.slice((page-1)*pageSize,page*pageSize),page,pages,total:items.length,
      brands:[...new Set(rows.map(c=>c.brand))].sort(),metrics:metrics(rows,env)});
  });
  router.get('/chat/:id',async(req,res)=>{
    const c=await store.load(req.params.id);
    if (!c||c.tenant!==tenant) return res.sendStatus(404);
    await store.refreshPolicy(c);
    const [messages,timeline]=await Promise.all([
      db.collection('messages').find({conversation:c._id}).sort({at:1,turn:1,sender:-1}).toArray(),
      db.collection('timelineEvents').find({tenant,awb:c.awb},{projection:{_id:0,type:1,at:1}}).sort({at:1}).toArray(),
    ]);
    res.json({messages:messages.map(m=>({sender:m.sender,at:m.at,
      text:maskPrivate(store.messageText(m),c)})),timeline,options:humanOptions(c)});
  });
  router.post('/chat/:id/:action',async(req,res)=>{
    const reply = req.params.action==='reply' ?
      (typeof req.body?.text==='string' && req.body.text.trim() ? {text:req.body.text} : req.body?.template) : req.body?.template;
    const ok=await service.operate(req.params.id,tenant,req.params.action,reply);
    res.sendStatus(ok?204:409);
  });
  router.get('/brand/:id',async(req,res)=>{
    const row=await conversations.findOne({_id:req.params.id,tenant});
    if (!row) return res.sendStatus(404);
    const policy=await policies.findOne({tenant,brand:row.brand});
    const {tone,languages,actions}=policy??defaults;
    res.json({tone,languages,actions});
  });
  router.put('/brand/:id',async(req,res)=>{
    const row=await conversations.findOne({_id:req.params.id,tenant});
    if(!row) return res.sendStatus(404);
    const {tone,languages,actions}=req.body??{};
    if(!['standard','warm'].includes(tone)||!subset(languages,defaults.languages)||!languages.length||
      !subset(actions,defaults.actions)) return res.sendStatus(400);
    await policies.updateOne({tenant,brand:row.brand},{$set:{tone,languages,actions}},{upsert:true});
    res.sendStatus(204);
  });
  return router;
}
