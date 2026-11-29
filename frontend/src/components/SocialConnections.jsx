import ChannelLogo from './ui/ChannelLogo.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { isNativeApp } from '../lib/platform.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { startInstagramConnection, finishInstagramMessageSetup } from '../lib/instagram-connect.js';
import Button from './ui/Button.jsx';
import ChannelProof from './ChannelProof.jsx';
import WhatsAppSignup from './WhatsAppSignup.jsx';
import Icon from './ui/Icon.jsx';

function ConnectionSteps({ connected, tested }) {
  return <ol className="mc-progress" aria-label="Connection progress">
    <li className={connected ? 'is-done' : 'is-current'}><span aria-hidden="true">{connected ? '✓' : '1'}</span>Connect account</li>
    <li className={tested ? 'is-done' : connected ? 'is-current' : ''}><span aria-hidden="true">{tested ? '✓' : '2'}</span>Check an enquiry</li>
  </ol>;
}

export default function SocialConnections({ owner }) {
  return owner?.id ? <ConnectionsForOwner key={owner.id} owner={owner}/> : null;
}

function ConnectionsForOwner({ owner }) {
  const [params] = useSearchParams();
  const [channels, setChannels] = useState({});
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [repairing, setRepairing] = useState(false), [repairNote, setRepairNote] = useState('');
  const [provedAccount, setProvedAccount] = useState(null);
  const [provedPhone, setProvedPhone] = useState(null);
  const [showWhatsApp, setShowWhatsApp] = useState(params.get('connect') === 'whatsapp');
  const whatsappCard = useRef(null);
  const focusedWhatsApp = useRef(false);
  const generation = useRef(0), alive = useRef(true), blocked = useRef(false);
  const checkedAuth = useMemo(() => Object.fromEntries(['getSession', 'refreshSession'].map(method => [method, async () => {
    const result = await supabase.auth[method]();
    if (blocked.current || result.data?.session?.user?.id !== owner.auth_id) throw new Error('Your salon context changed.');
    return result;
  }])), [owner.auth_id]);
  const refresh = useCallback(async () => {
    if (blocked.current) return;
    const version = ++generation.current;
    // Keep failures independent: an email or Meta outage must not erase another channel.
    setChannels({}); setRepairNote(''); setError('');
    await Promise.allSettled([
      ['instagram', '/api/instagram/status'], ['whatsapp', '/api/whatsapp/status'],
      ['signup', '/api/whatsapp/embedded/availability'],
      ['instagramSignup', '/api/instagram/connect-check'], ['sms', '/api/notifications/sms/config'],
    ].map(async ([key, path]) => {
      try {
        const data = await readAuthenticatedJson({ auth: checkedAuth, url: `${API_BASE}${path}` });
        const check = key === 'sms' ? data?.provider?.available : key === 'instagramSignup' ? data?.signup?.available : data?.[key === 'signup' ? 'available' : 'connected'];
        if (typeof check !== 'boolean') throw new Error('Incomplete connection status');
        if (alive.current && generation.current === version) setChannels(previous => ({ ...previous, [key]: { data } }));
      } catch {
        if (alive.current && generation.current === version) setChannels(previous => ({ ...previous, [key]: { error: true } }));
      }
    }));
  }, [checkedAuth]);
  useEffect(() => {
    alive.current = true; void refresh();
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user?.id && session.user.id !== owner.auth_id) {
        blocked.current = true; generation.current++;
        setChannels({ instagram: { error: true }, whatsapp: { error: true }, signup: { error: true }, instagramSignup: { error: true }, sms: { error: true } });
        setError('Your account changed. Reopen connections for your signed-in salon.');
      }
    });
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', visible);
    let listener, disposed = false;
    if (isNativeApp()) import('@capacitor/browser').then(async ({ Browser }) => {
      listener = await Browser.addListener('browserFinished', refresh); if (disposed) await listener.remove();
    }).catch(() => {});
    return () => { authListener?.subscription?.unsubscribe(); disposed = true; alive.current = false; generation.current++; document.removeEventListener('visibilitychange', visible); void listener?.remove(); };
  }, [refresh, owner.auth_id]);
  useEffect(() => {
    if (params.get('connect') === 'whatsapp') {
      setShowWhatsApp(true);
      // Wait for the status read so the app's route scroll reset has finished.
      if (channels.whatsapp && !focusedWhatsApp.current) {
        focusedWhatsApp.current = true;
        whatsappCard.current?.scrollIntoView({ block: 'start' });
      }
    }
  }, [params, channels.whatsapp]);
  async function connectInstagram() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await startInstagramConnection({ api: API_BASE, native: isNativeApp(), returnTo: 'connections', beforeOpen: () => checkedAuth.getSession(), getToken: async () => {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !alive.current || data?.session?.user?.id !== owner.auth_id) throw new Error('Reopen connections for your signed-in salon.');
        return data.session.access_token;
      } });
    } catch (e) { if (alive.current) setError(e.message); }
    finally { if (alive.current) setBusy(false); }
  }
  async function repairInstagram() {
    if (repairing || blocked.current) return;
    const version = generation.current;
    setRepairing(true); setError(''); setRepairNote('');
    try {
      const result = await finishInstagramMessageSetup({ api: API_BASE, getToken: async () => {
        const { data, error: sessionError } = await checkedAuth.getSession();
        if (sessionError) throw new Error('Please sign in again.');
        return data.session.access_token;
      } });
      if (!alive.current || blocked.current || generation.current !== version) return;
      if (channels.instagram?.data?.account_id !== result.account_id) throw new Error('Your Instagram connection changed. Check connections again.');
      setChannels(previous => previous.instagram?.data?.account_id === result.account_id
        ? { ...previous, instagram: { data: { ...previous.instagram.data, webhook_subscribed: true } } } : previous);
      setRepairNote('Message setup finished. Send a test enquiry below to check it reaches Inbox.');
    } catch (e) {
      if (!alive.current || blocked.current || generation.current !== version) return;
      setError(e.message);
      if (e.needsReconnect) setChannels(previous => ({ ...previous, instagram: { data: { ...previous.instagram?.data, needs_reconnect: true } } }));
    } finally { if (alive.current) setRepairing(false); }
  }
  const ig = channels.instagram?.data, wa = channels.whatsapp?.data, signup = channels.signup?.data;
  const igSignup = channels.instagramSignup?.data?.signup, sms = channels.sms?.data;
  const igProved = !!ig?.account_id && provedAccount === ig.account_id;
  const waProved = !!wa?.phone_number_id && provedPhone === wa.phone_number_id;
  const igVerified = ig?.connected && !ig.needs_reconnect && ig.token_valid === true && (ig.webhook_subscribed === true || igProved);
  const igLabel = !channels.instagram ? 'Checking…' : channels.instagram.error ? 'Couldn’t check' : ig?.needs_reconnect ? 'Reconnect needed' : igProved && igVerified ? 'Test enquiry received' : igVerified ? 'Access verified' : ig?.connected ? ig.token_valid === true ? 'Account connected' : 'Couldn’t check access' : 'Not connected';
  const waLabel = !channels.whatsapp ? 'Checking…' : channels.whatsapp.error ? 'Couldn’t check' : wa?.retry_exhausted ? 'Needs attention' : wa?.pending_activation ? 'Finishing setup' : waProved ? 'Test enquiry received' : wa?.connected ? 'Connection saved' : 'Not connected';
  return <>
    <div className="mc-social-heading"><span className="mc-eyebrow">YOUR ACCOUNTS</span><Button variant="quiet" size="sm" onClick={refresh}>Check connections</Button></div>
    {params.get('ig') === 'error' && <p role="alert" className="mc-alert">Instagram setup didn’t finish. Check you’re signing into a Business or Creator account, then try again.</p>}
    {params.get('ig') === 'success' && <p role="status" className="mc-note">{params.get('ig_setup') === 'pending' && !igVerified ? 'Instagram sign-in finished. Tap Finish message setup below, then check a test enquiry.' : 'Instagram sign-in finished. Check a test enquiry below.'}</p>}
    {error && <p role="alert" className="mc-alert">{error}</p>}
    <div className="mc-social-grid">
      <section className="mc-card mc-channel" aria-label="Instagram connection">
        <div className="mc-heading"><span className="mc-icon mc-icon-instagram"><ChannelLogo channel="instagram"/></span><div><h2>Instagram</h2><span className={`mc-status${igProved ? ' mc-status-ready' : ''}`}>{igLabel}</span></div></div>
        <p className="mc-detail">{ig?.connected ? ig.page_name ? `@${ig.page_name.replace(/^@/, '')}` : 'Your salon’s Instagram account is saved.' : 'Client DMs and posts, together in Florrie.'}</p>
        <ConnectionSteps connected={ig?.connected && !ig.needs_reconnect} tested={igProved}/>
        {ig?.connected && !igVerified && <p className="mc-note">{ig.needs_reconnect ? 'Reconnect this account and approve message access.' : ig.token_valid !== true ? 'We couldn’t check Instagram access just now. Tap Check connections to try again.' : ig.webhook_subscribed === false ? 'Your account is saved. Finish message setup so enquiries can reach Inbox.' : 'Your sign-in works. Check a test enquiry below to confirm messages reach Inbox.'}</p>}
        {!ig?.connected && !igSignup?.available && <p className="mc-detail">{igSignup?.message || 'Checking whether this account can connect…'}</p>}
        {channels.instagramSignup?.error && <p className="mc-note">Couldn’t check sign-in availability. Tap Check connections to try again.</p>}
        <div className="mc-actions">{igVerified ? !igProved && <Link className="mc-action" to="/inbox">Open Inbox <span aria-hidden="true">→</span></Link> : (!ig?.connected || ig.needs_reconnect) ? <Button onClick={connectInstagram} disabled={busy || !channels.instagram || !!channels.instagram.error || !igSignup?.available}><ChannelLogo channel="instagram" tone="white" size={20}/>{busy ? 'Opening Instagram…' : igSignup?.status === 'approval_pending' ? 'Awaiting Meta approval' : ig?.connected ? 'Reconnect Instagram' : 'Connect Instagram'}</Button> : ig.token_valid === true && <Button variant="secondary" onClick={repairInstagram} disabled={repairing}>{repairing ? 'Checking message setup…' : 'Finish message setup'}</Button>}</div>
        {repairNote && !igProved && <p role="status" className="mc-note">{repairNote}</p>}
        {ig?.connected && !ig.needs_reconnect && !blocked.current && <ChannelProof key={ig.account_id || 'instagram'} ownerId={owner.id} channel="instagram" connectionId={ig.account_id} auth={checkedAuth} onVerified={received => setProvedAccount(received ? ig.account_id : null)}/>}
        {!ig?.connected && <details className="mc-help"><summary>What do I need?</summary><p className="mc-detail">An Instagram Business or Creator account. Sign in through Instagram and approve access to messages and posts. You don’t need a Facebook Page.</p></details>}
      </section>
      <section ref={whatsappCard} className="mc-card mc-channel" aria-label="WhatsApp connection">
        <div className="mc-heading"><span className="mc-icon mc-icon-whatsapp"><ChannelLogo channel="whatsapp"/></span><div><h2>WhatsApp</h2><span className={`mc-status${waProved ? ' mc-status-ready' : ''}`}>{waLabel}</span></div></div>
        <p className="mc-detail">{wa?.connected ? 'Your salon’s number is saved.' : 'Client conversations and appointment reminders.'}</p>
        <ConnectionSteps connected={wa?.connected && !wa.pending_activation} tested={waProved}/>
        {!wa?.connected && !channels.whatsapp?.error && <>
          {showWhatsApp ? <WhatsAppSignup compact owner={owner} onReturn={refresh}/> : <>
            {signup && !signup.available && !signup.business_app_available && <p className="mc-detail">Connection is being prepared for your salon. Your current WhatsApp keeps working.</p>}
            <div className="mc-actions"><Button onClick={()=>setShowWhatsApp(true)} disabled={!channels.whatsapp || !signup || !!channels.signup?.error}><ChannelLogo channel="whatsapp" tone="white" size={20}/>{signup?.available || signup?.business_app_available ? 'Connect WhatsApp' : 'View setup options'}</Button></div>
          </>}
        </>}
        {(channels.whatsapp?.error || channels.signup?.error) && <p className="mc-note">Couldn’t check WhatsApp. Tap Check connections to try again.</p>}
        {(wa?.pending_activation || wa?.retry_exhausted) && <p className="mc-note">{wa.retry_exhausted ? 'Your number needs attention. Open WhatsApp settings to see the next step.' : 'Meta is finishing your number setup. Check connections again shortly.'}</p>}
        {wa?.connected && !wa.pending_activation && !blocked.current && <ChannelProof key={wa.phone_number_id || 'whatsapp'} ownerId={owner.id} channel="whatsapp" connectionId={wa.phone_number_id} auth={checkedAuth} onVerified={received=>setProvedPhone(received ? wa.phone_number_id : null)}/>}
        {(wa?.connected || wa?.pending_activation || wa?.retry_exhausted) && <Link className="mc-action" to="/whatsapp">WhatsApp settings <span aria-hidden="true">→</span></Link>}
      </section>
    </div>
    <div className="mc-replies"><Icon name="shield" size={19}/><p>Connecting keeps your reply preferences as they are.</p><Link className="mc-action" to="/settings?section=ai">Reply settings →</Link></div>
    <section className="mc-card mc-sms-summary" aria-label="SMS reminders"><div className="mc-heading"><span className="mc-icon"><Icon name="mail" size={23}/></span><div><h2>SMS reminders</h2><span className="mc-status">{!channels.sms ? 'Checking…' : channels.sms.error ? 'Couldn’t check' : sms?.provider?.available ? 'Ready for a test' : 'Approval in progress'}</span></div></div><p className="mc-detail">Provided by Florrie. No separate account to connect.</p><Link className="mc-action" to="/sms">Check SMS setup →</Link></section>
  </>;
}
