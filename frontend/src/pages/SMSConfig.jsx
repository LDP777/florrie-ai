import { PrivateText, PrivateSection, PrivateAmount, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { useState, useEffect, useRef, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ds, type } from '../lib/designSystem.js';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { monthlyMessageUsage, smsSettingsChanges, writeSmsSettings } from '../lib/sms-settings.js';
import PageHeader from '../components/ui/PageHeader.jsx';
import Button from '../components/ui/Button.jsx';

const tabs = ['Overview', 'Message examples', 'Settings'];
const initialRead = { loading: true, error: null, data: null };
const inputStyle = { ...ds.input, width: '100%', minHeight: 44, boxSizing: 'border-box' };
const linkStyle = { ...ds.btnSecondary, display: 'inline-flex', alignItems: 'center', minHeight: 44, boxSizing: 'border-box', textDecoration: 'none' };
const templates = [
  { id: 'booking_confirmation', name: 'Booking confirmation', required: true, trigger: 'After booking', message: 'Hi {name}, your {treatment} is confirmed for {date} at {time}. {business}' },
  { id: 'reminder_24h', name: '24-hour reminder', required: true, trigger: 'Before the appointment', message: 'Reminder: {name}, your {treatment} is tomorrow at {time}. See you then! {business}' },
  { id: 'reminder_1h', name: '1-hour reminder', trigger: 'Before the appointment', message: '{name}, your appointment is in 1 hour at {time}. {business}' },
  { id: 'rebook_nudge', name: 'Rebooking reminder', trigger: 'When a client is due to rebook', message: 'Hey {name}! Ready to book in again? {booking_link}, {business}' },
];

function ReadIssue({ state, label, retry }) {
  if (state.loading) return <p role="status" style={type.bodySmall}>Loading {label}…</p>;
  if (!state.error) return null;
  return <div role="alert" style={{ marginBottom: 12 }}>
    <p style={type.bodySmall}>Couldn’t load {label}. <PrivateText>{state.error}</PrivateText></p>
    <button style={ds.btnSecondary} onClick={retry}>Retry {label}</button>
  </div>;
}

const deliveryLabels = {
  whatsapp: 'Delivered on WhatsApp', text: 'Delivered by text', accepted: 'Text accepted, delivery unconfirmed',
  unknown: 'Delivery unconfirmed', failed: 'Phone delivery failed', stopped: 'Stopped', waiting: 'Waiting for a receipt',
};
const kinds = { appointment_reminder: 'Appointment', patch_test: 'Patch test', consultation_form: 'Consultation form' };
const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
function ReminderReport({ state, retry }) {
  const { hidden } = useClientPrivacy();
  const rows = state.data?.reminders || [];
  const delivered = rows.filter(r => ['whatsapp','text'].includes(r.status)).length;
  const counts = [
    ['failed', 'failed'], ['accepted', 'unconfirmed'], ['waiting', 'waiting'], ['stopped', 'stopped'],
  ].map(([status,label]) => {
    const count = rows.filter(r => r.status === status || (status === 'accepted' && r.status === 'unknown')).length;
    return count ? count + ' ' + label : null;
  }).filter(Boolean);
  const check = r => !r.ended && ['failed','unknown','accepted'].includes(r.status);
  const attention = rows.filter(check).length;
  return <section aria-label="Reminder delivery" style={{ ...ds.card, marginBottom: 16 }}>
    <h2 style={type.heading}>Reminder delivery</h2>
    <ReadIssue state={state} label="reminder delivery" retry={retry} />
    {!state.loading && !state.error && <>
      <p style={type.bodySmall}>WhatsApp and text · Last 7 days</p>
      <p>{rows.length ? delivered + ' of ' + rows.length + ' delivered' : 'No tracked reminders yet'}</p>
      {counts.length > 0 && <p style={type.bodySmall}>{counts.join(' · ')}</p>}
      {rows.length > 0 && <details>
        <summary style={{ cursor:'pointer', paddingBlock:12, color:'var(--accent)', fontWeight:600 }}>
          {attention ? 'Check ' + attention + (attention === 1 ? ' reminder' : ' reminders') : 'See each reminder'}
        </summary>
        <p style={type.bodySmall}>An email may have arrived separately. Check before sending again.</p>
        {[...rows].sort((a,b) => Number(check(b))-Number(check(a))).map((r,i) =>
          <div key={i} style={{ borderTop:'1px solid var(--border)', paddingBlock:10 }}>
            <strong>{kinds[r.kind] || 'Reminder'}</strong>
            <div style={type.bodySmall}>{deliveryLabels[r.status] || 'Delivery unconfirmed'}</div>
            {!hidden && (r.appointment_id
              ? <Link style={{ display:'inline-flex', minHeight:44, alignItems:'center', color:'var(--accent)' }}
                  to={'/calendar/week?view=day&date=' + r.starts_at.slice(0,10) + '&appt=' + encodeURIComponent(r.appointment_id)}>
                  {when.format(new Date(r.starts_at))} · Open booking
                </Link>
              : <small>Original time {when.format(new Date(r.starts_at))}</small>)}
          </div>)}
      </details>}
      <Button variant="quiet" onClick={retry}>Refresh delivery</Button>
    </>}
  </section>;
}

export default function SMSConfig({ owner }) {
  return owner?.id ? <SMSForOwner key={owner.id} owner={owner} /> : null;
}

function SMSForOwner({ owner }) {
  const [tab, setTab] = useState(0);
  const [config, setConfig] = useState(initialRead);
  const [report, setReport] = useState(initialRead);
  const [usage, setUsage] = useState(initialRead);
  const [prefs, setPrefs] = useState(initialRead);
  const [form, setForm] = useState({ name: '' });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState(null);
  const [testPhone, setTestPhone] = useState('');
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState(null);
  const [deliveryId, setDeliveryId] = useState(null);
  const [checkingDelivery, setCheckingDelivery] = useState(false);
  const mounted = useRef(false);
  const reads = useRef({ config: 0, usage: 0, prefs: 0, report: 0 });
  const savePending = useRef(false);
  const testPending = useRef(false);
  const blocked = useRef(false);
  const checkedAuth = useMemo(() => Object.fromEntries(['getSession', 'refreshSession'].map(method => [method, async () => {
    const result = await supabase.auth[method]();
    if (blocked.current || result.data?.session?.user?.id !== owner.auth_id) throw new Error('Your account changed. Reopen SMS for your signed-in salon.');
    return result;
  }])), [owner.auth_id]);

  async function load(kind) {
    if (blocked.current) return false;
    const revision = ++reads.current[kind];
    const setter = { config: setConfig, usage: setUsage, prefs: setPrefs, report: setReport }[kind];
    const current = () => mounted.current && !blocked.current && revision === reads.current[kind];
    setter(previous => ({ ...previous, loading: true, error: null }));
    try {
      const path = { report: '/api/notifications/sms/reminders', config: '/api/notifications/sms/config', usage: '/api/whatsapp/status', prefs: '/api/notifications/preferences' }[kind];
      const response = await readAuthenticatedJson({ auth: checkedAuth, url: `${API_BASE}${path}` });
      let data = response;
      if (kind === 'report' && (!Array.isArray(data?.reminders) || data.reminders.some(row =>
        typeof row?.starts_at !== 'string' || !Number.isFinite(Date.parse(row.starts_at)) || typeof row.status !== 'string'))) throw new Error('Please try again.');
      if (kind === 'usage') data = monthlyMessageUsage(response);
      if (kind === 'prefs') {
        data = response?.client_reminder_prefs;
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Please try again.');
      }
      if (kind === 'config' && (!data || (typeof data.provider?.configured !== 'boolean' && typeof data.bird_configured !== 'boolean') || typeof data.sms_originator !== 'string')) {
        throw new Error('Please try again.');
      }
      if (!current()) return;
      setter({ data, error: null, loading: false });
      if (kind === 'config') setForm({ name: data.sms_originator || 'Florrie' });
      return true;
    } catch (error) {
      if (current()) setter(previous => ({ ...previous, loading: false, error: error.message }));
      return false;
    }
  }

  useEffect(() => {
    mounted.current = true;
    load('config'); load('usage'); load('prefs'); load('report');
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user?.id && session.user.id !== owner.auth_id) {
        blocked.current = true;
        for (const key of Object.keys(reads.current)) reads.current[key]++;
        const unavailable = { data: null, loading: false, error: 'Your account changed. Reopen SMS for your signed-in salon.' };
        setConfig(unavailable); setUsage(unavailable); setPrefs(unavailable); setReport(unavailable);
        setForm({ name: '' }); setTestPhone(''); setTestMsg(null); setDeliveryId(null); setSaveMsg(null);
      }
    });
    return () => { listener?.subscription?.unsubscribe(); mounted.current = false; for (const key of Object.keys(reads.current)) reads.current[key]++; };
  }, [owner.auth_id]);

  const cfg = config.data;
  const changes = cfg ? smsSettingsChanges(cfg, form) : {};
  const dirty = Object.keys(changes).length > 0;
  const edit = (key, value) => { setForm(previous => ({ ...previous, [key]: value })); setSaveMsg(null); };

  async function saveConfig() {
    if (!cfg || !dirty || savePending.current) return;
    savePending.current = true;
    setSaving(true); setSaveMsg(null);
    try {
      if (changes.sms_originator && !/\p{L}/u.test(changes.sms_originator)) {
        throw new Error('Include a letter in the business name so it cannot be mistaken for a sending number.');
      }
      const data = await writeSmsSettings({ auth: checkedAuth, url: `${API_BASE}/api/notifications/sms/config`, method: 'PUT', body: changes });
      if (!mounted.current || blocked.current) return;
      const verified = await load('config');
      if (!verified || !mounted.current || blocked.current) return;
      setSaveMsg({ ok: true, text: data.warnings?.[0] ? `Saved. ${data.warnings[0]}` : 'SMS settings saved.' });
    } catch (error) {
      if (mounted.current && !blocked.current) setSaveMsg({ ok: false, text: error.message });
    } finally { savePending.current = false; if (mounted.current) setSaving(false); }
  }

  async function sendTest() {
    if (!(cfg?.provider?.test_available ?? cfg?.provider?.available) || !testPhone.trim() || testPending.current || checkingDelivery || dirty) return;
    testPending.current = true;
    setTesting(true); setTestMsg(null); setDeliveryId(null);
    const phone = testPhone.trim();
    try {
      const result = await writeSmsSettings({ auth: checkedAuth, url: `${API_BASE}/api/notifications/sms/test`, method: 'POST', body: { phone } });
      if (mounted.current && !blocked.current) {
        setTestMsg({ ok: true, text: `Test accepted for sending to ${phone}. Check the phone to confirm it arrived.` });
        setDeliveryId(result.deliveryId || null);
        load('usage');
      }
    } catch (error) {
      if (mounted.current && !blocked.current) setTestMsg({ ok: false, text: error.message });
    } finally { testPending.current = false; if (mounted.current) setTesting(false); }
  }

  async function checkDelivery() {
    if (!deliveryId || checkingDelivery) return;
    setCheckingDelivery(true);
    try {
      const result = await readAuthenticatedJson({ auth: checkedAuth, url: `${API_BASE}/api/notifications/sms/delivery/${encodeURIComponent(deliveryId)}` });
      if (mounted.current && !blocked.current) setTestMsg({ ok: result.status === 'delivered', text:
        result.status === 'delivered' ? 'The network confirmed delivery. Check that you can see the text on your phone.'
          : result.status === 'failed' ? 'The network could not deliver this text.'
            : 'Delivery is not confirmed yet. Check your phone before sending again.' });
    } catch (error) { if (mounted.current && !blocked.current) setTestMsg({ ok: false, text: error.message }); }
    finally { if (mounted.current) setCheckingDelivery(false); }
  }

  const replyReady = !!cfg?.two_way;
  const selectedChannel = prefs.data?.channel || (prefs.data ? 'whatsapp' : null);
  const channelName = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email' }[selectedChannel];
  const preferenceLink = <Link to="/settings?section=notifications" style={linkStyle}>Reminder preferences</Link>;

  return <div style={ds.page}>
    <PageHeader title="SMS" subtitle="Reminders, provided by Florrie" />
    <ReminderReport state={report} retry={() => load('report')} />
    <div style={{ ...ds.card, marginBottom: 16 }}>
      <ReadIssue state={config} label="SMS setup" retry={() => load('config')} />
      {cfg && <>
        <h2 style={type.heading}>{cfg.provider?.available ? 'Check your SMS connection' : cfg.provider?.status === 'testing' ? 'SMS testing in progress' : 'SMS approval in progress'}</h2>
        <p style={type.bodySmall}>{cfg.provider?.message || 'We could not verify SMS readiness. Check again before relying on it.'}</p>
        <p style={type.bodySmall}>{replyReady ? `Replies go to your Florrie Inbox via ${cfg.sms_inbound_number}.` : cfg.sender_type === 'name'
          ? 'Texts come from Florrie and name your salon. Clients use their booking link to make changes; this sender cannot receive replies.'
          : 'Texts use Florrie’s sending number. Clients manage their appointment through the booking link; replies to that number do not reach your Inbox.'}</p>
        <button style={ds.btnSecondary} disabled={config.loading} onClick={() => load('config')}>Check SMS status</button>
      </>}
    </div>

    <section aria-label="Plan message usage" style={{ ...ds.card, marginBottom: 16 }}>
      <h2 style={type.heading}>This month’s messages</h2>
      <ReadIssue state={usage} label="message usage" retry={() => load('usage')} />
      {usage.data && !usage.error && <>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', margin: '12px 0' }}>
          {[
            ['Counted this month', `${usage.data.total_sent} / ${usage.data.free_limit}`],
            ['Included remaining', usage.data.remaining],
            ['Extra message charges', `£${(usage.data.overage_total_pence / 100).toFixed(2)}`],
          ].map(([label, value]) => <div key={label} style={{ flex: '1 1 90px' }}>
            <div style={{ ...type.heading, fontSize: 20 }}>{label === 'Extra message charges' ? <PrivateAmount>{value}</PrivateAmount> : value}</div><div style={type.bodySmall}>{label}</div>
          </div>)}
        </div>
        <p style={type.bodySmall}>{usage.data.sms_sent} SMS · {usage.data.whatsapp_sent} WhatsApp · {new Date(usage.data.month).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</p>
      </>}
      <p style={type.bodySmall}>SMS and chargeable WhatsApp messages share your monthly allowance. Beyond it, SMS costs 6p and WhatsApp costs 5p per message.</p>
      <Link to="/settings?section=payments" style={{ ...linkStyle, marginTop: 8 }}>Plan and billing</Link>
    </section>

    <div style={ds.tabBar} role="tablist" aria-label="SMS sections">
      {tabs.map((name, index) => <button key={name} role="tab" aria-selected={tab === index} onClick={() => setTab(index)} style={{ ...ds.tab, minHeight: 44, ...(tab === index ? ds.tabActive : {}) }}>{name}</button>)}
    </div>

    {tab === 0 && <div style={ds.card}>
      <h2 style={type.heading}>Choose how clients hear from you</h2>
      <ReadIssue state={prefs} label="reminder preferences" retry={() => load('prefs')} />
      {!prefs.error && channelName && <p style={type.body}>Your preferred reminder channel is {channelName}.</p>}
      <p style={type.bodySmall}>Manage your reminder channel and optional follow-ups in one place. Saving SMS setup here does not change those choices.</p>
      {preferenceLink}
      <h3 style={{ ...type.heading, marginTop: 24 }}>Receiving replies</h3>
      <p style={type.bodySmall}>{replyReady
        ? 'A dedicated sending channel and reply number are saved. Incoming texts use your usual Florrie reply controls.'
        : 'Use the booking link for changes to an appointment, or your connected Instagram or WhatsApp for conversations.'}</p>
    </div>}

    {tab === 1 && <div>
      <div style={{ ...ds.card, marginBottom: 12 }}>
        <p style={type.bodySmall}>These are message examples, not a record of sent texts. Wording varies with the booking. Your preferences decide which channel is used.</p>
        <ReadIssue state={prefs} label="reminder preferences" retry={() => load('prefs')} />
        {preferenceLink}
      </div>
      {templates.map(template => {
        const status = !prefs.data || prefs.error ? 'Status unavailable' : template.required ? 'Core reminder'
          : (template.id === 'reminder_1h' ? prefs.data.reminder_1h === true : prefs.data.rebook_nudge !== false) ? 'On' : 'Off';
        return <section key={template.id} aria-label={template.name} style={{ ...ds.card, marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12 }}>
            <h2 style={type.heading}>{template.name}</h2><span style={ds.badge}>{status}</span>
          </div>
          <p style={type.bodySmall}>{template.trigger}</p>
          <p style={{ ...type.body, background: 'var(--bg-subtle)', borderRadius: 10, padding: 12 }}>{template.message.replace('{business}', cfg?.sms_originator || '{business}')}</p>
        </section>;
      })}
    </div>}

    {tab === 2 && <div>
      {!cfg ? <div style={ds.card}><ReadIssue state={config} label="SMS setup" retry={() => load('config')} /></div> : <>
        <div style={{ ...ds.card, marginBottom: 12 }}>
          <h2 style={type.heading}>Sending details</h2>
          <p style={type.bodySmall}>To change the channel used for reminders, open your reminder preferences.</p>
          {preferenceLink}
          <fieldset disabled={saving || testing} style={{ border: 0, padding: 0, margin: '20px 0 12px', minWidth: 0 }}>
            <label htmlFor="sms-name" style={ds.inputLabel}>Business name in messages</label>
            <p style={type.bodySmall}>This name appears in message examples. Your sending number is managed by Florrie.</p>
            <input id="sms-name" style={inputStyle} value={form.name} onChange={event => edit('name', event.target.value.slice(0, 50))} />

          </fieldset>
          <button onClick={saveConfig} disabled={saving || testing || !dirty} style={ds.btnPrimary}>{saving ? 'Saving…' : 'Save SMS settings'}</button>
          {dirty && <p style={type.bodySmall}>You have unsaved changes.</p>}
          {saveMsg && <p role={saveMsg.ok ? 'status' : 'alert'} style={{ ...type.bodySmall, color: saveMsg.ok ? 'var(--success)' : 'var(--danger)' }}>{saveMsg.text}</p>}
        </div>
        {(cfg.provider?.test_available ?? cfg.provider?.available) && <PrivateSection placeholder="Test recipient details hidden"><div style={ds.card}>
          <h2 style={type.heading}>Check a test message</h2>
          <p style={type.bodySmall}>Send one text to your own phone using the saved setup. It counts towards your message usage.</p>
          {dirty && <p style={type.bodySmall}>Save your changes before sending a test.</p>}
          <label htmlFor="sms-test" style={ds.inputLabel}>Your phone number</label>
          <input id="sms-test" inputMode="tel" style={inputStyle} placeholder="+447700900000" value={testPhone} disabled={testing} onChange={event => setTestPhone(event.target.value)} />
          <button onClick={sendTest} disabled={testing || checkingDelivery || saving || dirty || !testPhone.trim()} style={{ ...ds.btnPrimary, marginTop: 12 }}>{testing ? 'Sending…' : 'Send test SMS'}</button>
          {testMsg && <p role={testMsg.ok ? 'status' : 'alert'} style={{ ...type.bodySmall, color: testMsg.ok ? 'var(--success)' : 'var(--danger)' }}>{testMsg.text}</p>}
          {deliveryId && <Button variant="secondary" onClick={checkDelivery} disabled={checkingDelivery || testing}>{checkingDelivery ? 'Checking…' : 'Check delivery'}</Button>}
        </div></PrivateSection>}
      </>}
    </div>}
  </div>;
}
