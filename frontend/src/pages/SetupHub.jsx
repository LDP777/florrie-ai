import {bookingCheck,guestPage} from '../lib/booking-launch.js';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase, useBeautician } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { useAiPermission } from '../contexts/AiPermissionContext.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';

export default function SetupHub() {
  const { beautician } = useBeautician();
  return beautician?.id ? <SalonSetup key={beautician.id} owner={beautician}/> : <p role="status">Loading your salon…</p>;
}
function SalonSetup({ owner }) {
  const aiPermission = useAiPermission();
  const [params] = useSearchParams();
  const checking = params.get('check') === '1';
  const [check, setCheck] = useState(undefined);
  const [status, setStatus] = useState(null), [error, setError] = useState(''), [reload, setReload] = useState(0);
  const [copied, setCopied] = useState(false);
  const [showChecks,setShowChecks]=useState(false);
  const [guest,setGuest]=useState(null);
  useEffect(()=>{
    let active=true;
    setGuest(null);setCopied(false);
    const slug=status?.business?.slug;
    if(slug && !status.readiness.items.some(i=>!i.optional&&i.state!=='ready')){
      guestPage(API_BASE,slug).then(page=>bookingCheck(status,page,owner.id,slug))
        .then(check=>{if(active)setGuest(check.count>0&&!check.missing.length);})
        .catch(()=>{if(active)setGuest(false);});
    }
    return ()=>{active=false;};
  },[status,owner.id]);
  useEffect(() => {
    let active = true;
    setError(''); setStatus(null); setCheck(undefined);
    const auth = Object.fromEntries(['getSession', 'refreshSession'].map(method => [method, async () => {
      const result = await supabase.auth[method]();
      if (result.data?.session?.user?.id !== owner.auth_id) throw new Error('Your account changed. Reopen setup.');
      return result;
    }]));
    if (checking) readAuthenticatedJson({ auth, url: `${API_BASE}/api/setup/check` })
      .then(data => { if (active) setCheck(data); })
      .catch(() => { if (active) setCheck(null); });
    else readAuthenticatedJson({ auth, url: `${API_BASE}/api/setup/status` }).then(data => {
      if (!Array.isArray(data?.readiness?.items)) throw new Error('Setup is being updated. Try again shortly.');
      if (active) setStatus(data);
    }).catch(e => { if (active) setError(e.message); });
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user?.id && session.user.id !== owner.auth_id) {
        active = false; setCheck(null); setStatus(null); setError('Your account changed. Reopen setup for your signed-in salon.');
      }
    });
    const visible = () => { if (document.visibilityState === 'visible') setReload(n => n + 1); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; listener?.subscription?.unsubscribe(); document.removeEventListener('visibilitychange', visible); };
  }, [owner.auth_id, reload, checking]);
  const items = status?.readiness?.items || [], next = items.find(i => !i.optional && i.state !== 'ready');
  const replies = status ? describeReplies(status, aiPermission) : null;
  const groups = [...new Set(items.map(i => i.group))];
  const bookingUrl = status?.business?.slug ? `https://florrie.ai/book/${encodeURIComponent(status.business.slug)}` : null;
  async function copyLink() {
    try { await navigator.clipboard.writeText(bookingUrl); setCopied(true); } catch { setError('Could not copy. Open your booking page and copy its address.'); }
  }
  if (checking) return <main className="salon-setup"><style>{css}</style>
    <PageHeader title="Salon check" action={<Button variant="quiet" onClick={() => setReload(n => n + 1)}>Refresh</Button>}/>
    {check === undefined ? <p role="status">Checking your salon…</p> : !check ? <p role="alert">Couldn’t run these checks. Tap Refresh to try again.</p> : <SalonChecks check={check}/>}
    <Link className="su-row" to="/setup">Booking setup and connections <Icon name="arrow-right" size={16}/></Link>
  </main>;
  return <main className="salon-setup"><style>{css}</style>
    <Link className="su-back" to="/more">All tools</Link>
    <PageHeader eyebrow="YOUR SALON, READY" title="Make Florrie yours." subtitle="Pick up where you left off. Your saved settings stay with your salon."/>
    {error && <p role="alert" className="su-error">{error} <Button variant="quiet" onClick={() => setReload(n => n + 1)}>Try again</Button></p>}
    {!status && !error && <p role="status">Checking your saved setup…</p>}
    {status && <>
      <section className="su-next" aria-label="Your next setup step">
        <div className="su-progress"><span>{status.readiness.done} of {status.readiness.total} booking checks ready</span><Button variant="quiet" onClick={() => setReload(n => n + 1)}>Refresh checks</Button></div>
        <progress aria-label="Booking setup" max={status.readiness.total} value={status.readiness.done}/>
        <span className="su-eyebrow">{next ? 'NEXT FOR YOUR SALON' : 'YOUR BOOKING PAGE'}</span>
        <h2>{next?.label || (guest===false?'Check your public page':guest?'Try your booking link':'Checking your public page…')}</h2>
        <p>{next?.detail || (guest===false?'We couldn’t verify a priced treatment on your page. Preview it and refresh the checks.':guest?'Choose a treatment and time as a client before sharing your link.':'')}</p>
        <Button as={Link} to={next?.path || (bookingUrl ? `/book/${encodeURIComponent(status.business.slug)}` : '/business?tab=booking')}>{next?.state === 'unknown' ? 'Review this check' : next ? 'Continue setup' : 'Preview booking page'} <Icon name="arrow-right" size={16}/></Button>
        {bookingUrl && !next && guest && <Button variant="secondary" onClick={copyLink}>{copied?'Link copied':'Copy link'}</Button>}
      </section>
      {bookingUrl&&<a className="su-address" href={bookingUrl} target="_blank" rel="noopener noreferrer">{bookingUrl.replace('https://','')}</a>}
      <Link className="su-row" to="/connections"><span className="su-row-body"><span className="su-label">Connect Instagram or WhatsApp</span><span className="su-detail">Check access and try a test enquiry.</span></span><Icon name="chevron-right" size={18}/></Link>
      <section className="su-replies" aria-label="Current reply settings"><Icon name="message-circle" size={22}/><div><h2>Your reply settings</h2><p>{replies.summary}</p><p>Existing booking help: {replies.bookingHelp}.</p><p>Instagram: {replies.instagram}.</p><Link to="/settings?section=ai">Review reply settings →</Link></div></section>
      <style>{`.su-list>summary,.su-address{display:block;min-height:44px;padding:13px 0;font-size:15px;color:var(--accent);cursor:pointer;overflow-wrap:anywhere}.su-list>summary{display:list-item;font-weight:600;list-style:revert}.su-next a+button{margin:8px 0 0 8px}`}</style>
      <details className="su-list" open={showChecks} onToggle={e=>setShowChecks(e.currentTarget.open)}><summary>All setup checks</summary>
      {groups.map(group => <section key={group} className="su-group"><h2>{group}</h2>{items.filter(i => i.group === group).map(item => <Link className="su-row" to={item.path} key={item.key}>
        <span className={`su-dot su-dot-${item.state}`} aria-hidden="true">{item.state === 'ready' ? <Icon name="check" size={16}/> : item.state === 'unknown' ? '?' : '·'}</span>
        <span className="su-row-body"><span className="su-label">{item.label}</span><span className="su-detail">{item.key === 'replies' ? replies.summary : item.detail}</span><span className="su-state">{item.key === 'connections' ? (status.channels.test_receipt ? 'Test received' : 'Test in connections') : item.key === 'policy' ? 'Current terms' : item.state === 'unknown' ? 'Not checked' : item.state === 'ready' ? 'Saved' : item.optional ? 'Optional' : 'Needs attention'}</span></span><Icon name="chevron-right" size={18}/>
      </Link>)}</section>)}
      </details>
    </>}
  </main>;
}

function CheckLink({ to, title, detail }) {
  return <Link className="su-row" to={to}><span className="su-row-body"><span className="su-label">{title}</span>
    <span className="su-detail">{detail}</span></span><Icon name="chevron-right" size={17}/></Link>;
}

function SalonChecks({ check }) {
  const [all, setAll] = useState(false);
  const visits = check.visits;
  const patchNote = { check_record:'Check which treatments the patch test covers', review:'Review the test record',
    timing_review:'Check test timing', booked:'Patch test booked', waiting:'Waiting period in progress',
    ready:'Review the outstanding form', not_required:'Review the outstanding form' };
  const reviews = { link: 'Add your Google review link to get started', start: 'Choose how to request reviews after visits',
    paused: 'Client messages are paused', off: 'Switched off', ask: 'Set to ask you before sending', auto: 'Set to send automatically' };
  return <>
    <section className="su-group"><h2>Next seven days</h2>
      {!Array.isArray(visits) ? <p role="alert">Couldn’t check the diary. Try Refresh or open your calendar.</p>
        : visits.length === 0 ? <p>No forms or confirmations to check for confirmed visits.</p>
        : <>
          <p className="su-detail">Tap a visit to check the client record. If the confirmation is missing, you’ll go to the diary.</p>
          {visits.slice(0, all ? visits.length : 4).map(({when, forms, confirmation, client, patch}, i) =>
            <CheckLink key={when+i} to={client && !confirmation ? `/compliance?tab=records&clientId=${encodeURIComponent(client)}` : `/calendar?view=day&date=${when.slice(0,10)}`}
              title={new Date(when+'Z').toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})}
              detail={[forms > 0 && (patchNote[patch] || 'Check test record'), forms > 0 && (forms === 1 ? 'One form pending' : forms+' forms pending'), confirmation && 'No confirmation recorded'].filter(Boolean).join(' · ')}/>)}
          {visits.length > 4 && <Button variant="quiet" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : 'Show all '+visits.length+' bookings to check'}</Button>}
        </>}
    </section>
    <section className="su-group"><h2>Across your salon</h2>
      <CheckLink to="/money?tab=expenses" title="Regular costs" detail={!Number.isInteger(check.costs) ? 'Couldn’t check your costs' : check.costs === 0 ? 'No overdue entries' : check.costs === 1 ? 'One schedule is behind' : check.costs+' schedules are behind'}/>
      <CheckLink to="/reviews" title="Google review requests" detail={reviews[check.reviews] || 'Couldn’t check your settings'}/>
      <CheckLink to="/compliance" title="Client checks" detail="Check patch tests and flagged answers"/>
    </section>
  </>;
}

function describeReplies({ replies, channels }, ai) {
  const permissionKnown = !!ai?.permission && !ai.error;
  const allowed = permissionKnown && ai.permission.granted === true;
  const permissionStep = permissionKnown ? 'off until you allow AI' : 'AI permission not confirmed';
  const connected = [channels.whatsapp && 'WhatsApp', channels.sms && 'SMS'].filter(Boolean);
  const summary = replies.paused ? 'Automatic replies are paused in your settings.'
    : !permissionKnown ? 'Check AI permission in Settings before relying on automatic replies.'
    : !allowed ? 'AI replies are off. Allow AI in Settings when you’re ready.'
    : !connected.length ? 'Connect WhatsApp or SMS to use your saved reply settings.'
    : replies.automatic ? `${connected.join(' and ')} new-enquiry replies are enabled in your settings. Check delivery in Connections.`
    : 'New-enquiry replies are off. Existing booking help follows the settings below.';
  const bookingHelp = replies.paused ? 'paused' : !replies.booking_help ? 'off in your settings'
    : !allowed ? permissionStep : !connected.length && !channels.instagram ? 'waiting for a message connection'
    : 'enabled in your settings';
  const savedMode = replies.instagram === 'ai' ? 'AI mode saved' : replies.instagram === 'redirect' ? 'redirect message saved' : 'manual replies';
  const instagram = !channels.instagram ? `not connected (${savedMode})` : replies.paused ? 'paused'
    : replies.instagram === 'ai' && !allowed ? permissionStep : savedMode;
  return { summary, bookingHelp, instagram };
}
const css = `
.salon-setup{max-width:760px;margin:auto;padding:20px 20px 36px;color:var(--text-primary);font-family:var(--font-body)}
.salon-setup a{color:var(--accent)}.su-back{display:inline-block;padding:10px 0;margin-bottom:8px;font-size:13px}.su-next{padding:24px;border-radius:24px;background:var(--tone-1);border:1px solid var(--border-light);margin:22px 0 16px}.su-progress{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}.su-next progress{display:block;width:100%;height:5px;margin:12px 0 26px;accent-color:var(--accent)}.su-eyebrow{font-size:11px;font-weight:700;letter-spacing:.12em;color:var(--accent)}.su-next h2{font-family:var(--font-display);font-size:27px;font-weight:500;margin:8px 0}.su-next p,.su-replies p{font-size:13px;line-height:1.65;color:var(--text-secondary);margin:8px 0 16px}.su-next .fl-btn{gap:8px}.su-replies{display:flex;gap:14px;padding:20px;margin-bottom:24px;background:var(--bg-card);border:1px solid var(--border-light);border-radius:20px}.su-replies>svg{color:var(--accent);flex-shrink:0}.su-replies h2{font-size:15px;margin:0}.su-replies p{margin:6px 0}.su-replies a{display:inline-block;padding:9px 0;font-size:12px}.su-group{margin:24px 0}.su-group>h2,.su-link h2{font-family:var(--font-display);font-weight:500;font-size:21px;margin:0 0 10px}.su-row{display:flex;align-items:center;gap:12px;text-decoration:none;padding:17px 4px;border-bottom:1px solid var(--border-light);min-height:70px}.su-row-body{display:flex;flex-direction:column;gap:5px;flex:1;min-width:0}.su-label{font-size:14px;font-weight:650;color:var(--text-primary)}.su-detail{font-size:12px;line-height:1.5;color:var(--text-secondary);overflow-wrap:anywhere}.su-state{font-size:11px;font-weight:650;color:var(--accent)}.su-dot{display:grid;place-items:center;width:25px;height:25px;flex-shrink:0;border:1px solid var(--border);border-radius:50%;color:var(--text-muted)}.su-dot-ready{background:var(--success-bg);color:var(--success);border-color:var(--success)}.su-link{padding:20px;background:var(--bg-card);border:1px solid var(--border-light);border-radius:20px}.su-link p{font-size:13px;overflow-wrap:anywhere}.su-link>div{display:flex;gap:10px}.su-footnote{font-size:12px;line-height:1.7;color:var(--text-muted);margin:20px 0}.su-error{padding:16px;background:var(--danger-bg);border-radius:16px;font-size:13px}.salon-setup a:focus-visible{outline:2px solid var(--accent);outline-offset:4px}.su-next a.fl-btn--primary{color:var(--on-brand,#fff)}
`;
