import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Package, PhoneMissed, MapPin, Wallet, CalendarClock, PackageX, ArrowLeft, RotateCcw,
  SendHorizontal, CheckCheck, ShieldCheck, CircleHelp, X, CheckCircle2, ChevronRight,
  MessageCircle, Clock3, LoaderCircle, ArrowRight, Languages, Headphones} from 'lucide-react';
import parcel from './parcel.svg';
import './style.css';
import Ops from './ops.jsx';
import {schedule,available} from '../src/schedule.js';

const reasons={
  CUSTOMER_NOT_REACHABLE:['Customer unreachable',PhoneMissed,'peach'],
  ADDRESS_ISSUE:['Address issue',MapPin,'blue'],
  COD_NOT_READY:['Cash not ready',Wallet,'gold'],
  FUTURE_DELIVERY_REQUESTED:['Delivery postponed',CalendarClock,'purple'],
  CUSTOMER_REFUSED:['Delivery refused',PackageX,'rose'],
};
const languages={en:'English',hi:'हिन्दी',ta:'தமிழ்',hinglish:'Hinglish'};
const states={resolved:'Resolved',closed:'Chat closed',optedOut:'Opted out',handoff:'Sent to support',writing:'Saving update'};
const outcomes={'payment-mode':'Switched to prepaid',reattempt:'Delivery rescheduled',address:'Address updated',rto:'Return confirmed','opt-out':'Messages stopped'};
const time=at=>new Date(at).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Kolkata'});
const dateLabel=date=>new Date(date+'T00:00:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
const tracking=t=>t.suffix?'AWB •••• '+t.suffix:'Select to request a fresh shipment';
async function api(path='',data) {
  const response=await fetch('/api/demo/shipments'+path,{
    method:data?'POST':'GET',headers:{'X-Demo':'1','Content-Type':'application/json'},
    body:JSON.stringify(data),signal:AbortSignal.timeout(45000),
  });
  if (response.status===429) throw Error('Please wait '+(response.headers.get('Retry-After')||60)+' seconds before trying again.');
  if (response.status===409 || response.status===404) throw Error('This shipment is no longer available. Reload the shipment list.');
  if (!response.ok) throw Error('Could not reach the sandbox. Check your connection and try again.');
  return response.json();
}
function Logo() {
  return <span className="logo"><Package size={24} strokeWidth={2.1}/></span>;
}
function choices(c) {
  const [date,back,agent,today,tomorrow,...slots]=({
    en:['New date','Return parcel','Talk to an agent','Today','Tomorrow','Morning','Afternoon','Evening'],
    hinglish:['Naya din','Parcel wapas','Agent se baat','Aaj','Kal','Subah','Dopahar','Shaam'],
    hi:['नई तारीख','वापस भेजें','प्रतिनिधि से बात','आज','कल','सुबह','दोपहर','शाम'],
    ta:['வேறு நாள்','திருப்பி அனுப்பவும்','உதவியாளரிடம் பேசவும்','இன்று','நாளை','காலை','மதியம்','மாலை']
  })[c.language]||['New date','Return parcel','Talk to an agent','Today','Tomorrow','Morning','Afternoon','Evening'];
  const [yes,no,pay]=({
    en:['Yes, confirm','No, change it','Pay online'],
    hi:['हाँ, पुष्टि करें','नहीं, बदलें','ऑनलाइन भुगतान'],
    hinglish:['Haan, confirm','Nahi, badlein','Online pay karo'],
    ta:['ஆம், உறுதி செய்','இல்லை, மாற்றவும்','இணைய வழி கட்டணம்']
  })[c.language]??['Yes, confirm','No, change it','Pay online'];
  const allowed=questionChoices(c,{date,today,tomorrow,slots,yes,no,pay}).filter(([,value])=>{
    if (!c.actions || ['yes','no'].includes(value)) return true;
    return c.actions.includes(value===pay?'payment-mode':'reattempt');
  });
  // Brand-restricted returns go to support, never directly to TMS.
  return [...allowed,[back,back],[agent,'agent']];
}
function questionChoices(c,{date,today,tomorrow,slots,yes,no,pay}) {
  const retry=[date,date];
  const now=Date.now(),remaining=c.day?available(c.day,now):[];
  if (c.state==='confirming' && (!c.day || remaining.includes(c.slot))) return [[yes,'yes'],[no,'no']];
  if (remaining.length) return remaining.map(k=>{
    const label=slots[['morning','afternoon','evening'].indexOf(k)];
    return [label,label];
  });
  if (c.day || c.choosingDay || ['whichDay','slot','clock','calls'].includes(c.question)) {
    return schedule(now).filter(d=>!c.slot||c.day||d.slots.includes(c.slot)).map(({date,offset})=>
      [offset===0?today:offset===1?tomorrow:dateLabel(date),date]);
  }
  const opening=!c.question||c.question==='opening';
  if (opening && c.reason==='COD_NOT_READY') return [[pay,pay],retry];
  if (['address','pin'].includes(c.question)||(opening && c.reason==='ADDRESS_ISSUE')) return [];
  return [retry];
}

function Ticket({ticket,selected,onClick,disabled}) {
  const [label,Icon,tone]=reasons[ticket.reason];
  return <button className={'ticket '+(selected?'selected':'')} aria-pressed={selected} onClick={onClick} disabled={disabled}>
    <span className={'reason '+tone}><Icon size={22}/></span>
    <span className="summary"><strong>{ticket.brand}</strong><span>{label}</span><small>{tracking(ticket)}</small></span>
    {states[ticket.state]?<CheckCircle2 size={18} aria-label={states[ticket.state]}/>:<ChevronRight size={18}/>}
  </button>;
}

function Info({mode,onClose,onFresh}) {
  const dialog=useRef(null);
  useEffect(()=>{dialog.current.showModal();},[]);
  const help=mode==='help';
  return <dialog ref={dialog} onCancel={onClose} aria-labelledby="modal-title">
    <button className="close" aria-label="Close" onClick={onClose}><X size={20}/></button>
    <Logo/><h2 id="modal-title">{help?'How the demo works':'Start a fresh chat?'}</h2>
    {help?<><p>Choose a shipment and reply as the customer. Type in English, Hinglish, Hindi or Tamil, or use a quick reply.</p>
      <p>Confirming a change updates the sandbox shipment. Type STOP to opt out or “agent” to request support.</p>
      <p>Use fictional details only. Chat messages stay in this demo; no phone messages are sent.</p></>:
      <p>You’ll open a different sandbox shipment with the same delivery issue. The previous chat, delivery history and any opt-out stay on record.</p>}
    <div className="actions">{!help&&<button onClick={onClose}>Cancel</button>}
      <button className="primary" onClick={help?onClose:onFresh}>{help?'Got it':'Start fresh'}<ArrowRight size={16}/></button></div>
  </dialog>;
}

function Thread({chat,busy,pending,send,error,retry,back,fresh}) {
  const [,tick]=useState(0);
  useEffect(()=>{
    const timer=setInterval(()=>tick(n=>n+1),1000);
    return ()=>clearInterval(timer);
  },[]);
  const end=useRef(null),input=useRef(null);
  const [draft,setDraft]=useState('');
  const last=chat.messages.at(-1);
  const human=chat.state==='human';
  const done=states[chat.state];
  const result=chat.result;
  useEffect(()=>{end.current?.scrollIntoView({block:'nearest'});},[last?.at,busy,chat.id]);
  useEffect(()=>{if(!busy&&window.innerWidth>760) input.current?.focus();},[busy]);
  async function submit(text){
    if(!text.trim()||busy) return;
    if(await send(text)) setDraft('');
  }
  return <>
    <div className="chathead">
      <button className="back" onClick={back} aria-label="Back to shipments"><ArrowLeft/></button>
      <div className="avatar"><Logo/><i/></div>
      <div className="identity"><strong>{human?'Delivery support':'Dellivery Assist'}</strong><small>{human?'Human agent connected':done||'Online'}</small></div>
      <button className="fresh" onClick={fresh} disabled={busy}><RotateCcw size={16}/>Start fresh</button>
    </div>
    <div className="thread" role="log" aria-live="polite">
      <div className="date">{new Date(chat.messages[0]?.at).toDateString()===new Date().toDateString()?'Today':new Date(chat.messages[0]?.at).toLocaleDateString('en-GB')}</div>
      <div className="receipt">
        <img src={parcel} alt=""/>
        <div><small>DELIVERY UPDATE</small><h3>{chat.brand}</h3><span>{tracking(chat)}</span></div>
        <div className="issue"><Clock3 size={15}/>{reasons[chat.reason][0]}</div>
      </div>
      {chat.messages.map((m,i)=><div key={i} className={'bubble '+m.sender}>{m.sender==='human'&&<b className="human-label">Support agent</b>}{m.text}
        <small>{time(m.at)}{m.sender==='customer'&&<CheckCheck size={16}/>}</small></div>)}
      {pending&&<div className="bubble customer pending">Sending…</div>}
      {busy&&!human&&<div className="bubble typing" aria-label="Assistant is typing"><i/><i/><i/></div>}
      {done&&<div className="result">
        {chat.state==='handoff'?<Headphones/>:chat.state==='writing'?<LoaderCircle className="spin"/>:<CheckCircle2/>}
        <strong>{outcomes[result?.action]||done}</strong>
        {result?.date&&<span>{dateLabel(result.date)} · {result.slot} IST</span>}
        {chat.state==='writing'&&<span>Waiting for the sandbox to confirm.</span>}
      </div>}
      <div ref={end}/>
    </div>
    <div className="footer">
      {error&&<div className="error" role="alert">{error}<button onClick={retry}>Refresh</button></div>}
      {!done?<><div className="quick">{!human&&choices(chat).map(([label,value])=>
        <button key={value} disabled={busy} onClick={()=>submit(value)}>{label}</button>)}</div>
        <form onSubmit={e=>{e.preventDefault();submit(draft);}}>
          <input ref={input} aria-label="Message" maxLength={1000} autoComplete="off" value={draft}
            readOnly={busy} onChange={e=>setDraft(e.target.value)} placeholder="Type a message…"/>
          <button className="send" aria-label="Send message" disabled={busy||!draft.trim()}><SendHorizontal size={21}/></button>
        </form></>:<div className="complete">{done}<button onClick={fresh} disabled={busy}>Try another shipment <ArrowRight size={16}/></button></div>}
    </div>
  </>;
}

function App() {
  const [list,setList]=useState([]),[chat,setChat]=useState(null),[mode,setMode]=useState(null);
  const [busy,setBusy]=useState('list'),[error,setError]=useState(''),[mobile,setMobile]=useState(false);
  const [selected,setSelected]=useState(null);
  const lock=useRef(false),version=useRef(0);
  function display(data,prior) {
    setError('');
    setChat(data);setSelected(data.id);
    setList(items=>items.map(t=>t.id===(prior||data.id)?data:t));
  }
  async function run(type,fn) {
    if(lock.current) return false;
    lock.current=true;version.current++;
    setBusy(type);setError('');
    try { await fn();return true; }
    catch(e) {setError(e.name==='TimeoutError'?'The request timed out. Refresh to check its status.':e.message);return false;}
    finally {lock.current=false;setBusy('');}
  }
  const open=async t=>{setSelected(t.id);setChat(null);display(await api('/'+t.id+'/open',{}));};
  const load=()=>run('list',async()=>{
    const data=await api();setList(data);
    const ready=data.find(t=>t.id===selected && t.suffix)||data.find(t=>t.suffix);
    if(ready && (window.innerWidth>760 || mobile)) await open(ready);
  });
  useEffect(()=>{load();},[]);
  useEffect(()=>{
    if(!chat || ['closed','resolved','optedOut'].includes(chat.state)) return;
    const id=setInterval(async()=>{
      if(lock.current||document.hidden) return;
      const current=version.current;
      try{
        const update=await api('/'+chat.id);
        if(version.current===current && (chat.messages.length!==update.messages.length || chat.state!==update.state)) display(update);
      }catch{ /* Preserve the visible conversation on a background network failure. */ }
    },3500);
    return ()=>clearInterval(id);
  },[chat]);
  return <div className="page">
    <header><div className="nav"><Logo/><h1>Dellivery</h1><span className="divider"/><span className="subtitle">Delivery rescue</span>
      <a href="/ops" className="ops-link">Ops</a><span className="sandbox"><i/>Sandbox</span><button className="help" onClick={()=>setMode('help')}><CircleHelp size={18}/><span>How it works</span></button></div></header>
    <main className={mobile?'showchat':''}>
      <aside>
        <div className="sidehead"><h2>Shipments</h2><span>{list.length||'–'}</span></div>
        <p>Select a shipment to start chatting.</p>
        <div className="tickets">
          {list.map(t=><Ticket key={t.id} ticket={t} selected={selected===t.id} disabled={!!busy}
            onClick={()=>{setMobile(true);run('open',()=>open(t));}}/>)}
          {!list.length&&busy&&<div className="loading"><LoaderCircle className="spin"/>Finding shipments…</div>}
          {error&&!chat&&<div className="error">{error}<button onClick={load}>Retry</button></div>}
        </div>
        <div className="privacy"><ShieldCheck size={19}/><span>Customer details are masked.<br/>No real messages are sent.</span></div>
      </aside>
      <section>
        {chat?<Thread key={chat.id} chat={chat} busy={!!busy} pending={busy==='send'} error={error}
          retry={()=>run('refresh',async()=>display(await api('/'+chat.id)))}
          send={text=>run('send',async()=>{
            try { display(await api('/'+chat.id+'/messages',{text})); }
            catch(error) {
              // The write may have committed before the response was lost. Read
              // the durable state, never resubmit the customer's confirmation.
              const current=await api('/'+chat.id).catch(()=>null);
              if (!current || (current.state===chat.state && current.messages.length===chat.messages.length)) throw error;
              display(current);
            }
          })}
          fresh={()=>setMode('fresh')} back={()=>setMobile(false)}/>:
          <div className="loading">{busy?<><LoaderCircle className="spin"/>Opening chat…</>:<>
            <MessageCircle/>{error||'Select a shipment'}<button onClick={()=>{setMobile(false);load();}}>Reload shipments</button></>}</div>}
      </section>
    </main>
    <div className="bottom"><Languages size={16}/> English · Hinglish · हिन्दी · தமிழ்</div>
    {mode&&<Info mode={mode} onClose={()=>setMode(null)} onFresh={()=>{setMode(null);run('fresh',async()=>display(await api('/'+chat.id+'/fresh',{}),chat.id));}}/>}
  </div>;
}
createRoot(document.getElementById('root')).render(location.pathname==='/ops'?<Ops reasons={reasons} languages={languages} Logo={Logo}/>:<App/>);
