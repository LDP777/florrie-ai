import { useEffect, useRef, useState } from 'react';
import { PrivateAmount, PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import Button from './ui/Button.jsx';
import Toggle from './ui/Toggle.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { moneyApi } from '../lib/money-requests.js';

const money = amount => `£${(amount / 100).toFixed(2)}`;
const api = (path, options) => moneyApi({ auth: supabase.auth, url: `${API_BASE}/api/voucher-commerce/owner${path}`, options });
const labels = { paid: 'Paid', pending: 'Awaiting payment', expired: 'Checkout expired', refund_pending: 'Refund in progress', refunded: 'Refunded', partially_refunded: 'Part refunded' };

export default function VoucherOnlineSales({ vouchers = [], onChanged }) {
  const { hidden } = useClientPrivacy();
  const [settings, setSettings] = useState(null), [orders, setOrders] = useState([]), [more, setMore] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function load() {
    setError('');
    try {
      const [config, data] = await Promise.all([api('/settings'), api('/orders')]);
      setSettings(config.settings); setOrders(data.orders); setMore(data.orders.length === 100);
    } catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);
  async function change(action) {
    if (lock.current || hidden) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); }
  }
  const deliveryText = order => order.delivery?.some(d => d.status === 'needs_review') ? 'Email delivery needs checking'
    : order.delivery?.length && order.delivery.every(d => d.status === 'sent') ? 'Voucher emails sent'
    : order.delivery?.some(d => d.status === 'pending' || d.status === 'sending') ? 'Voucher emails pending' : '';
  return <div>
    {error && <p role="alert" style={s.error}>{error} <Button style={s.quiet} onClick={load}>Try again</Button></p>}
    {notice && <p role="status" style={s.hint}>{notice}</p>}
    {!settings ? !error && <p role="status">Loading online vouchers…</p> : <>
      <section style={s.card}>
        <h2 style={s.title}>Sell vouchers online</h2>
        <p style={s.hint}>Share your voucher page. Buyers pay through your Stripe connection, and Florrie emails the voucher and receipt after payment.</p>
        {!settings.stripe_ready && <p style={s.hint}>Connect your payment account in <a href="/settings">Settings</a> before turning this on.</p>}
        {!settings.email_ready && <p role="alert" style={s.hint}>Voucher email delivery is unavailable. Contact Florrie support before turning this on.</p>}
        {!settings.url && <p style={s.hint}>Set your booking link in Settings to create a voucher page.</p>}
        <div style={s.row}><span>Online voucher sales</span><Toggle ariaLabel="Online voucher sales" checked={settings.enabled} disabled={busy || hidden || (!settings.enabled && !settings.ready)} onChange={enabled => setSettings(p => ({ ...p, enabled }))} /></div>
        <label style={s.row}>Vouchers expire after<select aria-label="Online voucher expiry" value={settings.expires_months} disabled={busy || hidden} style={s.select} onChange={e => setSettings(p => ({ ...p, expires_months: Number(e.target.value) }))}>{[3, 6, 12].map(n => <option key={n} value={n}>{n} months</option>)}</select></label>
        <p style={s.hint}>The expiry applies to new purchases. Card and Florrie payment fees apply as shown in your payment settings.</p>
        <Button style={s.primary} disabled={busy || hidden} onClick={() => change(async () => { const data = await api('/settings', { method: 'PUT', body: JSON.stringify({ enabled: settings.enabled, expires_months: settings.expires_months }) }); setSettings(data.settings); setNotice('Online voucher settings saved.'); })}>{busy ? 'Saving…' : 'Save online settings'}</Button>
        {settings.url && <><p style={{ ...s.hint, overflowWrap: 'anywhere' }}>{settings.url}</p><div style={s.actions}>
          <Button style={s.quiet} onClick={() => change(async () => { await navigator.clipboard.writeText(settings.url); setNotice('Voucher page link copied.'); })}>Copy voucher link</Button>
          <a href={settings.url} target="_blank" rel="noreferrer" style={s.quiet}>Preview page</a>
        </div></>}
      </section>
      <section>
        <div style={s.row}><h2 style={s.title}>Online purchases</h2><Button style={s.quiet} disabled={busy} onClick={load}>Refresh</Button></div>
        {!orders.length && <p style={s.hint}>Your online voucher purchases will appear here.</p>}
        {orders.map(order => {
          const voucher = vouchers.find(v => v.id === order.voucher_id);
          const refundable = order.status === 'paid' && voucher?.remaining_cents === order.amount_cents && ['active', 'expired'].includes(voucher?.status);
          const resendable = ['paid', 'partially_refunded'].includes(order.status) && voucher?.status === 'active';
          return <article key={order.id} style={s.card}>
            <div style={s.row}><strong><PrivateAmount>{money(order.amount_cents)}</PrivateAmount></strong><span style={s.hint}>{labels[order.status] || order.status}</span></div>
            <p style={s.hint}>For <PrivateText>{order.recipient_name}</PrivateText> from <PrivateText>{order.purchaser_name}</PrivateText></p>
            <p style={s.hint}>{new Date(order.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
            {order.refunded_cents > 0 && <p style={s.hint}><PrivateAmount>{money(order.refunded_cents)}</PrivateAmount> refunded</p>}
            {order.refund_fee_status === 'pending' && order.status === 'refunded' && <p style={s.hint}>The buyer has their refund. Your Florrie fee refund is pending.</p>}
            {order.refund_fee_status === 'needs_review' && <p style={s.error}>The buyer has their refund. Contact Florrie support to check your fee refund.</p>}
            {deliveryText(order) && <p style={s.hint}>{deliveryText(order)}</p>}
            {order.attention_reason && <p role="alert" style={s.error}>{order.attention_reason === 'checkout_lookup_required' ? 'This checkout needs a Stripe payment check. Check Stripe before asking the buyer to pay again.'
              : 'The voucher is on hold while its refund is checked. Check Stripe or contact Florrie support before taking another payment.'}</p>}
            <div style={s.actions}>
              {resendable && <Button style={s.quiet} disabled={busy || hidden} onClick={() => {
                if (!window.confirm('Send another copy of the voucher emails? If an earlier email arrived, the recipients will have two copies of the same code.')) return;
                change(async () => { const result = await api(`/orders/${order.id}/delivery`, { method: 'POST', body: JSON.stringify({ confirm_another_copy: true }) }); setNotice(result.pending ? 'Email delivery is queued for another attempt.' : 'Voucher delivery checked.'); await load(); });
              }}>Send another copy</Button>}
              {refundable && <Button style={s.quiet} disabled={busy || hidden} onClick={() => {
                if (!window.confirm(`Refund ${money(order.amount_cents)} to the buyer and cancel this unused voucher?`)) return;
                change(async () => { const result = await api(`/orders/${order.id}/refund`, { method: 'POST', body: JSON.stringify({ confirm: true }) }); setNotice(result.status === 'refunded' ? 'Voucher refunded and cancelled.' : 'Refund requested. The voucher is on hold while Stripe confirms it.'); await load(); onChanged?.(); });
              }}>Refund unused voucher</Button>}
            </div>
          </article>;
        })}
        {more && <Button disabled={busy} style={s.quiet} onClick={() => change(async () => { const data = await api(`/orders?offset=${orders.length}`); setOrders(p => [...p, ...data.orders]); setMore(data.orders.length === 100); })}>Load earlier purchases</Button>}
        <p style={s.hint}>You can refund a completely unused voucher here. Florrie returns its fee; the Stripe processing estimate stays charged. For a partly used voucher, arrange the refund with the buyer and use Stripe. Florrie updates the remaining credit when Stripe confirms the refund.</p>
      </section>
    </>}
  </div>;
}

const s = {
  card: { border: '1px solid var(--border, #E8DDD4)', background: 'var(--bg-card, #FFFCF9)', borderRadius: 14, padding: 16, marginBottom: 14 },
  title: { fontSize: 16, fontWeight: 650, margin: '0 0 8px' }, hint: { fontSize: 12, lineHeight: 1.6, color: 'var(--text-muted, #6B5D54)' },
  row: { display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, fontSize: 13 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: 12 }, select: { minHeight: 44, font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid var(--border, #E8DDD4)', borderRadius: 8, padding: '5px 8px' },
  primary: { width: '100%', minHeight: 44, border: 0, borderRadius: 9, background: 'var(--accent, #92405e)', color: '#fff', font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer' },
  quiet: { minHeight: 44, display: 'inline-flex', alignItems: 'center', font: 'inherit', fontSize: 12, border: 0, background: 'transparent', padding: '6px 0', textDecoration: 'underline', color: 'var(--accent, #92405e)', cursor: 'pointer' },
  error: { fontSize: 12, lineHeight: 1.6, padding: 10, border: '1px solid #bd6c64', borderRadius: 8 },
};
