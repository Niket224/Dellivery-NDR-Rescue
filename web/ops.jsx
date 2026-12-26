import {useState,useEffect,useRef} from 'react';
import {LogOut,Settings2,SendHorizontal,Headphones,Info,ArrowLeft,X,MessagesSquare,History,LockKeyhole,RefreshCw} from 'lucide-react';
import './ops.css';

const status={collecting:'In progress',confirming:'Confirming',writing:'Saving',resolved:'Resolved',
  closed:'Closed',handoff:'Needs support',human:'With agent',delivered:'Delivered',optedOut:'Opted out'};
const labels={reattempt:'Re-attempt',address:'Address change','payment-mode':'Prepaid switch',rto:'Return to sender'};
const stamp=t=>new Date(t).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'});
const money=n=>n==null?'—':'₹'+n.toFixed(2);
const duration=n=>n==null?'—':n<60000?Math.round(n/1000)+'s':Math.round(n/60000)+' min';
async function api(path,data,method=data?'POST':'GET'){
  const res=await fetch('/api/ops/'+path,{method,headers:{'X-Ops':'1','Content-Type':'application/json'},
    body:JSON.stringify(data),signal:AbortSignal.timeout(10000)});
  if(!res.ok) throw Object.assign(new Error(({401:'Sign in with your ops credentials.',409:'This chat has changed. Refresh and try again.',
    429:'Too many attempts. Wait a minute.',503:'Ops login is not configured.'})[res.status]||'Could not complete the request.'),{status:res.status});
  return res.status===204?null:res.json();
}

function Brand({ticket,languages,close,saved}){
  const [draft,set]=useState(),[error,fail]=useState(''),[busy,wait]=useState(false);
  const dialog=useRef();
  useEffect(()=>{dialog.current.showModal();api('brand/'+ticket.id).then(set).catch(e=>fail(e.message));},[]);
  function options(key,items){
    return Object.entries(items).map(([id,label])=><label key={id}><input type="checkbox" checked={draft[key].includes(id)}
      onChange={e=>set({...draft,[key]:e.target.checked?[...draft[key],id]:draft[key].filter(x=>x!==id)})}/>{label}</label>);
  }
  async function save(){
    wait(true);
    try {await api('brand/'+ticket.id,draft,'PUT');saved();}
    catch(e){fail(e.message);wait(false);}
  }
  return <dialog ref={dialog} className="policy" onCancel={close} aria-label="Brand settings">
    <button className="close" aria-label="Close" onClick={close}><X size={18}/></button>
    <h2>{ticket.brand}</h2><p>Brand settings · all shipments</p>
    {draft&&<><label>Opening tone<select value={draft.tone} onChange={e=>set({...draft,tone:e.target.value})}>
      <option value="standard">Standard</option><option value="warm">Warm greeting</option></select></label>
      <fieldset><legend>Allowed bot actions</legend>{options('actions',labels)}</fieldset>
      <fieldset><legend>Languages</legend>{options('languages',languages)}</fieldset>
      <p>The first enabled language is the fallback. Disabled actions go to support. STOP always works.</p>
      <button className="op-primary" disabled={busy||!draft.languages.length} onClick={save}>Save settings</button></>}
    {error&&<p role="alert">{error}</p>}
  </dialog>;
}

function Metrics({data}){
  const [show,toggle]=useState(false);
  return <>
    <div className="kpi">{[['Contacted',data.contacted],['Resolved',data.resolved],
      ['Rescued',data.percent==null?'—':data.percent.toFixed(1)+'%'],
      ['Median resolution',duration(data.medianMs)],['Cost / rescue',money(data.perRescue)]].map(([label,value])=>
      <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
    <div className="op-note"><span>{data.rescued} verified deliveries · All shipments</span>
      <button aria-expanded={show} onClick={()=>toggle(!show)}><Info size={15}/>Metric definitions</button></div>
    {show&&<div className="definitions">
      <p><b>Contacted</b> · Distinct shipments with an opening message in chat, not proof of a read.</p>
      <p><b>Resolved</b> · Contacted shipments with a successful TMS outcome, including returns but excluding opt-outs.</p>
      <p><b>Rescued</b> · Distinct shipments verified delivered by the TMS after a non-return resolution, divided by contacted shipments. Bookings alone do not count.</p>
      <p><b>Median resolution</b> · Median time from first contact to successful write per resolved NDR.</p>
      <p><b>Cost / rescue</b> · Estimated contact and human reply costs divided by verified rescues. {data.rates?
        money(data.rates[0])+' per contacted NDR, '+money(data.rates[1])+' per human reply.':'Rates not configured.'} A dash means missing data or zero denominator.</p>
    </div>}
  </>;
}

export default function Ops({reasons,languages,Logo}){
  const [session,auth]=useState(null),[queue,setQueue]=useState(null),[selected,select]=useState(''),
    [detail,setDetail]=useState(null),[filters,filter]=useState({}),[timeline,tab]=useState(false),
    [policy,edit]=useState(null),[error,fail]=useState(''),[busy,wait]=useState(false),
    [mobile,focus]=useState(false),[choice,choose]=useState(''),[freeText,setFreeText]=useState(''),[notice,tell]=useState('');
  const seq=useRef(0),log=useRef(),polling=useRef(false);
  const [page,setPage]=useState(1);
  const shown=queue?.items||[];
  const ticket=shown.find(t=>t.id===selected)||shown[0];
  const chat=ticket&&detail?.id===ticket.id?detail:null;
  const dictionaries={status,reason:Object.fromEntries(Object.entries(reasons).map(([key,[name]])=>[key,name])),
    brand:Object.fromEntries((queue?.brands||[]).map(x=>[x,x])),language:languages};
  function failed(e){
    if(e.status===401){auth(false);setQueue(null);setDetail(null);edit(null);}
    fail(e.name==='TimeoutError'?'Request timed out. Please refresh.':e.message);
  }
  async function refresh(){
    const n=++seq.current;
    polling.current=true;
    try {
      const data=await api('queue?'+new URLSearchParams({...filters,page}));
      if(n!==seq.current)return;
      setQueue(data);setPage(data.page);auth(true);
      if(ticket){
        const result=await api('chat/'+ticket.id);
        if(n===seq.current)setDetail({...result,id:ticket.id});
      }
    }catch(e){if(n===seq.current)failed(e);}finally{if(n===seq.current)polling.current=false;}
  }
  useEffect(()=>{
    if(session===false)return;
    refresh();
    const timer=setInterval(()=>{if(!document.hidden&&!busy&&!polling.current)refresh();},4000);
    return ()=>{clearInterval(timer);seq.current++;};
  },[session,ticket?.id,busy,page,filters]);
  useEffect(()=>{if(ticket)select(ticket.id);choose('');tab(false);},[ticket?.id]);
  useEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight;},[chat?.id,chat?.messages.length,timeline]);
  async function run(fn){
    wait(true);fail('');tell('');seq.current++;
    try{await fn();}catch(e){failed(e);}finally{wait(false);}
  }
  function act(action){
    const id=ticket.id;
    run(async()=>{await api('chat/'+id+'/'+action,action==='reply'?{text:freeText}:{template:choice});choose('');setFreeText('');});
  }
  if(!session)return <div className="ops signin">
    <form onSubmit={e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));
      run(async()=>{await api('login',data);auth(true);});}}>
      <Logo/><h1>Dellivery Ops</h1><p>Sign in to the delivery rescue desk.</p>
      <label>Username<input name="username" autoComplete="username" required/></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required/></label>
      {error&&session!==null&&<small role="alert">{error}</small>}
      <button className="op-primary" disabled={busy}>Sign in</button><a href="/">Back to customer chat</a>
    </form></div>;
  const options=chat?.options||[];
  const taking=ticket?.status==='human';
  return <div className="ops">
    <header><div className="nav"><Logo/><h1>Dellivery</h1><span className="divider"/><b>Ops desk</b>
      <a href="/" target="_blank" rel="noreferrer">Customer chat ↗</a>
      <button title="Sign out" onClick={()=>run(async()=>{await api('logout',{});auth(false);setQueue(null);setDetail(null);})}><LogOut size={17}/>Sign out</button></div></header>
    <div className="desk">
      {queue&&<Metrics data={queue.metrics}/>}
      {error&&<div role="alert">{error} <button onClick={()=>{fail('');refresh();}}>Refresh</button></div>}
      {notice&&<div role="status">{notice}</div>}
      <div className="op-tools"><h2>Conversations <small>{queue?.total}</small></h2>
        {Object.entries(dictionaries).map(([key,dict])=><select key={key} aria-label={key} value={filters[key]||''}
          onChange={e=>{setPage(1);filter({...filters,[key]:e.target.value});focus(false);}}>
          <option value="">All {({status:'statuses',brand:'brands',language:'languages',reason:'reasons'})[key]}</option>
          {Object.entries(dict).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>)}
        <button aria-label="Refresh queue" onClick={()=>{fail('');refresh();}}><RefreshCw size={16}/></button>
      </div>
      <div className={'workspace '+(mobile&&ticket?'show-detail':'')}>
        <div className="queue" key={queue?.page}>
          {queue?.pages>1&&<nav className="pages" aria-label="Conversation pages">
            <button disabled={page<=1||busy} onClick={()=>setPage(page-1)}>Previous</button>
            <small>Page {queue.page} of {queue.pages}</small>
            <button disabled={page>=queue.pages||busy} onClick={()=>setPage(page+1)}>Next</button>
          </nav>}
          {shown.map(t=><button className="row" key={t.id} aria-pressed={ticket?.id===t.id} onClick={()=>{select(t.id);focus(true);tell('');}}>
            <b>{t.brand}</b><small>{stamp(t.at)}</small>
            <span>{reasons[t.reason]?.[0]||t.reason}</span><em className={t.status}>{status[t.status]}</em>
            <small>•••• {t.suffix} · {languages[t.language]}</small>
          </button>)}
          {!shown.length&&<p>No matching shipments. <button onClick={()=>{setPage(1);filter({});}}>Clear filters</button></p>}
        </div>
        <div className="detail">{ticket?<><div className="op-head">
          <button className="op-back" aria-label="Back" onClick={()=>focus(false)}><ArrowLeft/></button>
          <div><h3>{ticket.brand} · •••• {ticket.suffix}</h3><small>{status[ticket.status]} · {languages[ticket.language]}</small></div>
          <button aria-label="Brand settings" title="Brand settings" onClick={()=>edit(ticket)}><Settings2 size={19}/></button>
          {['human','collecting','confirming','handoff'].includes(ticket.status)&&<button className="op-primary" disabled={busy}
            onClick={()=>act(taking?'release':'take')}><Headphones size={16}/>{taking?'Release':'Take over'}</button>}
        </div>
        <div className="tabs"><button aria-pressed={!timeline} onClick={()=>tab(false)}><MessagesSquare size={16}/>Chat</button>
          <button aria-pressed={timeline} onClick={()=>tab(true)}><History size={16}/>Timeline</button><small>Masked · IST</small></div>
        <div className="op-log" ref={log}>
          {!chat?'Loading…':timeline?chat.timeline.map((e,i)=><div className="event" key={i}><i/>{e.type.replaceAll('_',' ')}<small>{stamp(e.at)}</small></div>):
          chat.messages.map((m,i)=><div className={'op-msg '+m.sender} key={i}>
            <small>{{agent:'Bot',customer:'Customer',human:'Support agent'}[m.sender]} · {stamp(m.at)}</small>{m.text}</div>)}
        </div>
        {taking&&chat&&<div className="op-compose"><textarea aria-label="Free-text human reply" maxLength={1000} value={freeText}
          onChange={e=>setFreeText(e.target.value)} placeholder="Type a reply…" rows="2"/>
          <select aria-label="Human reply" value={choice} onChange={e=>choose(e.target.value)}>
          <option value="">Choose a reply · bot paused</option>{options.map(o=><option key={o.key} value={o.key}>{o.text}</option>)}</select>
          <button className="op-primary" disabled={busy||(!choice&&!freeText.trim())} onClick={()=>act('reply')}><SendHorizontal size={16}/>Send</button></div>}
        </>:<p>Select a conversation</p>}</div>
      </div>
    </div>
    {policy&&<Brand ticket={policy} languages={languages} close={()=>edit(null)} saved={()=>{edit(null);tell('Settings saved for '+policy.brand);refresh();}}/>}
  </div>;
}
