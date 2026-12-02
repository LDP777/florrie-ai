import Button from '../components/ui/Button.jsx';
import { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { API_BASE } from '../lib/config.js';
import { bookingHeaders } from '../lib/booking-auth.js';
import { waitForBookingAuth } from '../lib/booking-auth-fetch.js';
import BookingEmailVerification from '../components/BookingEmailVerification.jsx';

const money = value => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(value / 100);
const date = value => value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
const perks = value => (Array.isArray(value) ? value : []).map(item => typeof item === 'string' ? item : item.label || '').filter(Boolean);
const tokenPattern = /^[a-f0-9]{64}$/;

async function request(path, body, headers = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetch(`${API_BASE}/api/membership-billing/public${path}`, {
      method: body ? 'POST' : 'GET', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || 'Could not check this membership. Try again.'); error.code = data.code; throw error; }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('We could not confirm the result yet. Keep your membership link and try again.');
    throw error;
  } finally { clearTimeout(timeout); }
}

function savedAttempt(planId) {
  try {
    const value = JSON.parse(sessionStorage.getItem(`membership-checkout:${planId}`));
    return value && tokenPattern.test(value.token) && value.id ? value : null;
  } catch { return null; }
}
function newAttempt(planId) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const value = { id: crypto.randomUUID(), token: [...bytes].map(b => b.toString(16).padStart(2, '0')).join('') };
  try { sessionStorage.setItem(`membership-checkout:${planId}`, JSON.stringify(value)); } catch { /* The visible management link still provides recovery. */ }
  return value;
}

export default function PublicMembership() {
  const { planId } = useParams();
  const location = useLocation();
  const token = location.pathname.endsWith('/manage') ? location.hash.slice(1) : '';
  const managing = location.pathname.endsWith('/manage');
  const [plan, setPlan] = useState(null);
  const [membership, setMembership] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [attempt, setAttempt] = useState(null);
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const previous = document.querySelector('meta[name="referrer"]');
    const meta = previous || document.createElement('meta');
    const oldValue = meta.content;
    meta.name = 'referrer'; meta.content = 'no-referrer';
    if (!previous) document.head.appendChild(meta);
    return () => { if (previous) meta.content = oldValue; else meta.remove(); };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true); setError(''); setPlan(null); setMembership(null); setConfirmCancel(false); setAgreed(false);
    setAttempt(savedAttempt(planId));
    const load = managing
      ? tokenPattern.test(token) ? request('/manage', { token }) : Promise.reject(new Error('Open your full private membership link. To recover it, open the original signup link and verify your checkout email.'))
      : request(`/plans/${planId}`);
    load.then(data => { if (active) { if (managing) setMembership(data); else setPlan(data); } })
      .catch(err => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [planId, managing, token, retry]);

  const managementLink = tokenPattern.test(token || attempt?.token || '')
    ? `${window.location.origin}/memberships/manage#${token || attempt.token}` : '';

  async function checkout(event) {
    event.preventDefault();
    if (busy || !plan || !agreed) return;
    setBusy(true); setError('');
    const current = attempt || newAttempt(planId); setAttempt(current);
    try {
      const result = await request(`/plans/${planId}/checkout`, { request_id: current.id, management_token: current.token,
        name, email, agreed_amount_cents: plan.amount_cents, accept_recurring: true });
      window.location.assign(result.url);
    } catch (err) {
      setError(err.message);
      if (err.code === 'membership_checkout_expired') {
        try { sessionStorage.removeItem(`membership-checkout:${planId}`); } catch { /* Optional cache. */ }
        setAttempt(null);
      }
    } finally { setBusy(false); }
  }
  async function cancel() {
    if (busy) return;
    setBusy(true); setError('');
    try { setMembership(await request('/cancel', { token, confirm: true })); setConfirmCancel(false); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function resume() {
    if (busy) return;
    setBusy(true); setError('');
    try { window.location.assign((await request('/resume', { token })).url); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function recover() {
    if (busy || !verifiedEmail) return;
    setBusy(true); setError('');
    try {
      const headers = await waitForBookingAuth(bookingHeaders);
      const result = await request(`/plans/${planId}/recover`, {}, headers);
      window.location.assign(result.url);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(managementLink); setCopied(true); }
    catch { setError('Select and copy your private link from the field below.'); }
  }

  const statusText = membership?.cancel_at_period_end ? 'Renewals stopped'
    : ({ active: 'Membership active', checkout_pending: 'Checkout not finished', incomplete: 'Payment needs attention',
      past_due: 'Payment overdue', unpaid: 'Payment overdue', paused: 'Membership paused', cancelled: 'Membership ended', expired: 'Checkout ended' })[membership?.status];

  return <main style={styles.page}>
    <div style={styles.brand}>florrie</div>
    <section style={styles.card}>
      {loading ? <p role="status">Loading your membership…</p> : <>
        <h1 style={styles.heading}>{managing ? membership?.plan_name || 'Your membership' : plan?.name || 'Membership signup'}</h1>
        {(membership?.business_name || plan?.business_name) && <p style={styles.muted}>{membership?.business_name || plan.business_name}</p>}
        {error && <div role="alert" style={styles.error}>{error}</div>}
        {!plan && !membership && <Button style={styles.secondary} disabled={busy} onClick={() => setRetry(n => n + 1)}>Try again</Button>}
        {plan && <>
          <p style={styles.price}>{money(plan.amount_cents)} <span style={styles.muted}>per month</span></p>
          {plan.description && <p style={styles.copy}>{plan.description}</p>}
          {perks(plan.benefits).length > 0 && <ul style={styles.perks}>{perks(plan.benefits).map((perk, i) => <li key={i}>{perk}</li>)}</ul>}
          <p style={styles.copy}>Pay {money(plan.amount_cents)} today, then each month until you cancel. Stop renewals any time from your private membership link. Your paid membership continues until the period ends.</p>
          <form onSubmit={checkout}>
            <label style={styles.label}>Your name<input required maxLength={160} autoComplete="name" value={name} onChange={event => setName(event.target.value)} disabled={busy} style={styles.input} /></label>
            <label style={styles.label}>Email for your membership<input required type="email" maxLength={254} autoComplete="email" autoCapitalize="none" value={email} onChange={event => setEmail(event.target.value)} disabled={busy} style={styles.input} /></label>
            <label style={styles.consent}><input type="checkbox" checked={agreed} onChange={event => setAgreed(event.target.checked)} disabled={busy} />
              <span>I agree to pay {money(plan.amount_cents)} each month until I cancel.</span>
            </label>
            <Button type="submit" disabled={busy || !agreed || !name.trim() || !email.trim()} style={{ ...styles.primary, opacity: busy || !agreed ? 0.6 : 1 }}>{busy ? 'Opening checkout…' : 'Continue to secure checkout'}</Button>
          </form>
          <p style={styles.small}>Stripe takes your card details and confirms the payment. Keep your private membership link to manage renewals.</p>
          {attempt && <a href={managementLink} style={styles.link}>Check this checkout or manage your membership</a>}
        </>}
        {membership && <>
          <p role="status" style={styles.status}>{statusText}</p>
          <p style={styles.price}>{money(membership.amount_cents)} <span style={styles.muted}>per month</span></p>
          {membership.cancel_at_period_end && <p style={styles.copy}>Your membership ends on {date(membership.current_period_end)}. No further renewals are scheduled.</p>}
          {membership.status === 'active' && !membership.cancel_at_period_end && membership.current_period_end && <p style={styles.copy}>Next renewal: {date(membership.current_period_end)}.</p>}
          {['past_due', 'unpaid', 'incomplete'].includes(membership.status) && <p style={styles.copy}>Stripe has not confirmed the payment. You can check the payment below or stop the membership.</p>}
          {perks(membership.benefits).length > 0 && <ul style={styles.perks}>{perks(membership.benefits).map((perk, i) => <li key={i}>{perk}</li>)}</ul>}
          {membership.status === 'checkout_pending' && <Button style={styles.primary} disabled={busy} onClick={resume}>{busy ? 'Opening checkout…' : 'Continue to checkout'}</Button>}
          {membership.payment_url && <a style={styles.link} href={membership.payment_url} rel="noreferrer">Check payment in Stripe</a>}
          {membership.can_cancel && !membership.cancel_at_period_end && (confirmCancel ? <div style={styles.confirm}>
            <p style={styles.copy}>Stop renewals? Your paid membership continues to the period end. An unpaid membership ends now. This does not issue a refund.</p>
            <Button style={styles.primary} disabled={busy} onClick={cancel}>{busy ? 'Confirming…' : 'Confirm stop renewals'}</Button>
            <Button style={styles.secondary} disabled={busy} onClick={() => setConfirmCancel(false)}>Keep membership</Button>
          </div> : <Button style={styles.secondary} disabled={busy} onClick={() => setConfirmCancel(true)}>{membership.status === 'checkout_pending' ? 'Close this checkout' : 'Stop renewals'}</Button>)}
          <Button style={styles.secondary} disabled={busy} onClick={() => setRetry(n => n + 1)}>Refresh status</Button>
          <div style={styles.savedLink}>
            <label style={styles.label}>Your private membership link<input readOnly aria-label="Private membership link" value={managementLink} onFocus={event => event.target.select()} style={styles.input} /></label>
            <Button style={styles.secondary} onClick={copy}>{copied ? 'Link copied' : 'Copy private link'}</Button>
            <p style={styles.small}>Save this link. Anyone with it can view this membership and stop renewals.</p>
          </div>
        </>}
      </>}
    </section>
    {!managing && <details style={{ ...styles.card, marginTop: 16 }}>
      <summary style={{ cursor: 'pointer', minHeight: 30 }}>Already joined? Recover your membership link</summary>
      <p style={styles.copy}>Verify the email you used at checkout to get a replacement private link.</p>
      <BookingEmailVerification onVerified={setVerifiedEmail} />
      <Button style={styles.primary} disabled={busy || !verifiedEmail} onClick={recover}>{busy ? 'Checking…' : 'Recover membership link'}</Button>
    </details>}
  </main>;
}

const styles = {
  page: { maxWidth: 520, margin: '0 auto', padding: '30px 18px 60px', fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif", color: 'var(--text, #241B17)' },
  brand: { fontSize: 22, fontWeight: 700, color: 'var(--accent, #92405e)', marginBottom: 24 },
  card: { background: 'var(--card-bg, #FFFCF9)', border: '1px solid var(--card-border, #E8DDD4)', borderRadius: 16, padding: 22 },
  heading: { fontSize: 26, lineHeight: 1.3, margin: '0 0 8px', overflowWrap: 'anywhere' },
  muted: { color: 'var(--text-muted, #6B5D54)', fontSize: 15, fontWeight: 400 },
  price: { fontSize: 30, fontWeight: 700, margin: '24px 0 14px' },
  copy: { fontSize: 14, lineHeight: 1.65 },
  small: { fontSize: 12, lineHeight: 1.6, color: 'var(--text-muted, #6B5D54)' },
  perks: { paddingLeft: 20, fontSize: 14, lineHeight: 1.8 },
  label: { display: 'block', fontSize: 13, margin: '14px 0' },
  input: { display: 'block', width: '100%', boxSizing: 'border-box', minHeight: 46, borderRadius: 9, border: '1px solid var(--card-border, #E8DDD4)', background: 'var(--card-bg, #FFFCF9)', color: 'inherit', fontFamily: 'inherit', fontSize: 16, padding: '10px 12px', marginTop: 6 },
  consent: { display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, lineHeight: 1.5, margin: '18px 0' },
  primary: { width: '100%', minHeight: 46, padding: '12px 16px', borderRadius: 10, border: 0, background: 'var(--accent, #92405e)', color: '#fff', fontFamily: 'inherit', fontSize: 14, fontWeight: 600, cursor: 'pointer', marginTop: 8 },
  secondary: { minHeight: 44, padding: '10px 14px', borderRadius: 10, border: '1px solid var(--card-border, #E8DDD4)', background: 'transparent', color: 'inherit', fontFamily: 'inherit', fontSize: 13, cursor: 'pointer', margin: '10px 8px 0 0' },
  link: { display: 'block', minHeight: 44, padding: '12px 0', color: 'var(--accent, #92405e)', fontSize: 14, overflowWrap: 'anywhere' },
  status: { borderRadius: 8, background: 'var(--bg, #FBF6F1)', padding: 12, fontSize: 14, fontWeight: 600 },
  error: { borderRadius: 8, background: '#F7E4E4', color: '#7E2027', padding: 12, fontSize: 14, lineHeight: 1.5, margin: '16px 0' },
  confirm: { borderTop: '1px solid var(--card-border, #E8DDD4)', marginTop: 16, paddingTop: 8 },
  savedLink: { borderTop: '1px solid var(--card-border, #E8DDD4)', marginTop: 24, paddingTop: 4 },
};
