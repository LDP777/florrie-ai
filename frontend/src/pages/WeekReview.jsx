import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useBeautician, supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { PrivateAmount, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import PageLoader from '../components/PageLoader.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import Icon from '../components/ui/Icon.jsx';
import '../styles/week-review.css';

const date = day => new Date(day + 'T12:00:00Z');
const offset = (day,n) => new Date(+date(day) + n * 86400000).toISOString().slice(0,10);
const label = (day,year=false) => date(day).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:year?'numeric':undefined,timeZone:'UTC'});
const range = s => label(s.from,s.from.slice(0,4)!==s.to.slice(0,4)) + ' – ' + label(s.to,true);
const gbp = n => (n/100).toLocaleString('en-GB',{style:'currency',currency:'GBP',minimumFractionDigits:n%100 ? 2 : 0});
const count = (n,one,many=one+'s') => n+' '+(n===1?one:many);
const duration = n => [n>=60 && Math.floor(n/60)+'h', (n%60 || !n) && (n%60)+' min'].filter(v=>typeof v==='string').join(' ');

function useReport(path) {
  const [request,setRequest] = useState(0);
  const [state,setState] = useState(null);
  useEffect(()=>{
    let live = true;
    readAuthenticatedJson({auth:supabase.auth,url:API_BASE+path}).then(data=>{
      if (live) setState({path,request,data});
    }).catch(()=>{ if (live) setState({path,request,failed:true}); });
    return ()=>{live=false;};
  },[path,request]);
  return [state?.path===path && state.request===request ? state : null,()=>setRequest(n=>n+1)];
}

function Waiting() {
  const {hidden} = useClientPrivacy();
  const [state,retry] = useReport('/api/inbox/waiting');
  if (!state) return <p role="status">Checking your inbox…</p>;
  const rows=state.data?.waiting, deposits=state.data?.deposits;
  if (!Array.isArray(rows)) return <div className="wr-line">Inbox unavailable <button onClick={retry}>Try again</button></div>;
  return <section aria-label="Waiting now" className="wr-now">
    <div className="wr-line"><h2>Waiting now</h2><Link to="/inbox">Inbox <Icon name="arrow-right" size={15}/></Link></div>
    {rows.length ? <details><summary>{count(rows.length,'recent chat')} to check</summary>
      {hidden ? <p>Turn off privacy to see these conversations.</p> : rows.map(r=>
        <Link className="wr-link" key={r.client_id} to={'/inbox?client='+encodeURIComponent(r.client_id)}>
          <span><strong>{r.name}</strong><small>{r.title}</small></span><Icon name="chevron-right" size={17}/>
        </Link>)}
    </details> : <p>No recent chats flagged for a reply.</p>}
    {Array.isArray(deposits) && deposits.length>0 && <details><summary>{count(deposits.length,'booking')} awaiting a deposit</summary>
      {hidden ? <p>Turn off privacy to see these bookings.</p> : deposits.map(a=>
        <Link className="wr-link" key={a.id} to={'/calendar/week?date='+a.starts_at.slice(0,10)+'&appt='+encodeURIComponent(a.id)}>
          <span><strong>{a.name}</strong><small>{label(a.starts_at.slice(0,10))} · {a.starts_at.slice(11,16)}</small></span><Icon name="chevron-right" size={17}/>
        </Link>)}
    </details>}
    {deposits===null && <Link className="wr-link" to="/deposits">Check deposits separately <Icon name="arrow-right" size={16}/></Link>}
  </section>;
}

function ShareWeek({stats:s}) {
  const [note,setNote]=useState('');
  const parts=[
    s.ai_bookings>0 && count(s.ai_bookings,'appointment')+' booked by Florrie',
    s.messages_answered>0 && count(s.messages_answered,'reply','replies')+' sent by Florrie',
    s.gaps_filled>0 && count(s.gaps_filled,'opening')+' booked after an offer',
    s.bookings_taken>0 && count(s.bookings_taken,'online booking'),
    s.brought_back>0 && count(s.brought_back,'client')+' rebooked after a reminder',
    s.minutes_saved>0 && 'About '+duration(s.minutes_saved)+' of admin saved',
  ].filter(Boolean);
  if (!parts.length) return null;
  async function share(){
    const text=['My week with Florrie',range(s),'',...parts,'','florrie.ai'].join('\n');
    setNote('');
    try {
      if (navigator.share) await navigator.share({text});
      else { await navigator.clipboard.writeText(text); setNote('Copied to clipboard.'); }
    } catch(e){ if(e.name!=='AbortError') setNote('Couldn’t share just now. Please try again.'); }
  }
  return <div className="wr-share"><button onClick={share}><Icon name="share" size={16}/> Share highlights</button>
    <small role="status">{note || 'Leaves out names and money.'}</small></div>;
}

function Report() {
  const [params,setParams]=useSearchParams();
  const {hidden}=useClientPrivacy();
  const end=params.get('end');
  const [state,retry]=useReport('/api/activity/week-review'+(end?'?end='+encodeURIComponent(end):''));
  const s=state?.data;
  const go=day=>setParams(day?{end:day}:{},{replace:true});
  if (!state) return <PageLoader/>;
  if (!s?.from || !s?.to || !Number.isFinite(s.ai_bookings)) return <main className="wr"><PageHeader title="Your week"/>
    <p role="alert">We couldn’t load these figures.</p><button onClick={retry}>Try again</button>
    {end && <button onClick={()=>go(null)}>Latest week</button>}</main>;
  const latest=s.to===s.today;
  return <main className="wr">
    <PageHeader title="Your week"/>
    <nav className="wr-dates" aria-label="Choose week">
      <button aria-label="Previous week" onClick={()=>go(offset(s.to,-7))}><Icon name="chevron-left" size={19}/></button>
      <strong aria-live="polite">{range(s)}</strong>
      <button aria-label="Next week" disabled={latest} onClick={()=>go(offset(s.to,7)>=s.today?null:offset(s.to,7))}><Icon name="chevron-right" size={19}/></button>
    </nav>
    {!latest && <button className="wr-latest" onClick={()=>go(null)}>Back to the last 7 days</button>}
    <section className="wr-card" aria-label="Florrie’s work">
      <div className="wr-hero">
        <div aria-hidden="true" className="wr-flower">{[0,1,2,3,4].map(i=><i key={i} style={{transform:'rotate('+i*72+'deg)'}}/>)}</div>
        <span>Booked by Florrie</span>
        <strong><PrivateAmount>{gbp(s.booked_value_pence)}</PrivateAmount></strong>
        <p>{count(s.ai_bookings,'confirmed booking')}{s.unpriced_bookings>0?' · '+s.unpriced_bookings+' without a price':''}</p>
      </div>
      <dl className="wr-facts">
        <div><dt>Received on Florrie bookings</dt><dd><PrivateAmount>{gbp(s.ai_received_pence)}</PrivateAmount></dd></div>
        <div><dt>Replies Florrie sent</dt><dd>{s.messages_answered}</dd></div>
        <div><dt>Gaps booked after an offer</dt><dd>{s.gaps_filled}</dd></div>
        {s.brought_back>0 && <div><dt>Rebooked after a reminder</dt><dd>{s.brought_back}</dd></div>}
        <div><dt>Estimated admin saved</dt><dd>{duration(s.minutes_saved)}</dd></div>
      </dl>
      <details className="wr-how"><summary>How we count</summary>
        <p>Booked value uses the prices of appointments Florrie made in these seven days. We leave out unconfirmed, cancelled and missed visits.</p>
        <p>Received includes recorded payments on Florrie bookings during these dates, less refunds. The booking itself may be older. We leave out payments assumed when visits finish.</p>
        <p>Each opening counts once when an invited client books inside the offered time. A return counts when someone books within seven days of a recorded reminder. Either could also be a Florrie booking.</p>
        <p>We count a reply when the messaging service accepts it. That doesn’t tell us whether the client read it.</p>
        {s.unverified_replies>0 && <p>We left out {count(s.unverified_replies,'older reply','older replies')} with no send confirmation.</p>}
        <p>Allow three minutes per sent reply and five per direct booking. This is an estimate. Drafts, reminders and your own replies add no time.</p>
      </details>
    </section>
    <section className="wr-salon"><h2>Across your salon</h2>
      <dl className="wr-facts"><div><dt>Booking page appointments</dt><dd>{s.bookings_taken}</dd></div>
        <div><dt>Recorded payments, less refunds</dt><dd><PrivateAmount>{gbp(s.takings_pence)}</PrivateAmount></dd></div></dl>
      <Link className="wr-link" to="/money">Open Money <Icon name="arrow-right" size={16}/></Link>
    </section>
    {latest && <Waiting/>}
    {!hidden && <ShareWeek key={s.to} stats={s}/>}
  </main>;
}

export default function WeekReview(){
  const {beautician,loading}=useBeautician();
  if(loading) return <PageLoader/>;
  if(!beautician) return <p>Sign in to see your week.</p>;
  return <Report key={beautician.id}/>;
}
