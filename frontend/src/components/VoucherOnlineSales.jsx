import { useEffect, useRef, useState } from 'react';
import { PrivateAmount, PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import Toggle from './ui/Toggle.jsx';
import Icon from './ui/Icon.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { moneyApi } from '../lib/money-requests.js';
import { voucherMoney as money, voucherDate } from './vouchers/voucher-view.js';
import './vouchers/voucher-owner.css';

const api = (path, options) => moneyApi({ auth: supabase.auth, url: `${API_BASE}/api/voucher-commerce/owner${path}`, options });
const labels = { paid: 'Paid', pending: 'Awaiting payment', expired: 'Checkout expired', refund_pending: 'Refund in progress', refunded: 'Refunded', partially_refunded: 'Part refunded' };

export function VoucherShopSettings({ embedded = false, onSaved, onBusyChange }) {
  const { hidden } = useClientPrivacy();
  const [settings, setSettings] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function load() {
    setError('');
    try { const data = await api('/settings'); setSettings(data.settings); }
    catch (err) { setError(err.message); }
  }
  useEffect(() => { load(); }, []);
  async function save(event) {
    event.preventDefault();
    if (lock.current || hidden) return;
    lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    try {
      const data = await api('/settings', { method: 'PUT', body: JSON.stringify({ enabled: settings.enabled, expires_months: settings.expires_months }) });
      setSettings(data.settings); onSaved?.(data.settings);
      if (!embedded) setNotice('Online voucher settings saved.');
    } catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); onBusyChange?.(false); }
  }
  return <section>
    {!embedded && <h2 style={{ fontSize: 17 }}>Sell vouchers online</h2>}
    {error && <p role="alert" className="voucher-error">{error} {!settings && <button className="voucher-button voucher-button--quiet" onClick={load}>Try again</button>}</p>}
    {notice && <p role="status" className="voucher-notice">{notice}</p>}
    {!settings ? !error && <p role="status" className="voucher-help">Loading gift shop…</p> : <form onSubmit={save}>
      <p className="voucher-help">Buyers pay online. Florrie emails the gift after payment.</p>
      {!settings.stripe_ready && <p className="voucher-help">Connect payments in <a href="/settings">Settings</a> to open your shop.</p>}
      {!settings.email_ready && <p role="alert" className="voucher-error">Email delivery is unavailable. Contact Florrie support before opening your shop.</p>}
      {!settings.url && <p className="voucher-help">Set your booking link in Settings to create your gift shop.</p>}
      <div className="voucher-setting-row"><span>Online voucher sales<small>{settings.enabled ? 'Your shop accepts new purchases' : 'Existing vouchers still work'}</small></span><Toggle ariaLabel="Online voucher sales" checked={settings.enabled} disabled={busy || hidden || (!settings.enabled && !settings.ready)} onChange={enabled => setSettings(p => ({ ...p, enabled }))}/></div>
      <label className="voucher-setting-row">Valid for<select aria-label="Online voucher expiry" value={settings.expires_months} disabled={busy || hidden} onChange={event => setSettings(p => ({ ...p, expires_months: Number(event.target.value) }))}>{[3, 6, 12].map(n => <option key={n} value={n}>{n} months</option>)}</select></label>
      <p className="voucher-help">Applies to new purchases only.</p>
      <button type="submit" className="voucher-button voucher-button--primary voucher-button--full" disabled={busy || hidden}>{busy ? 'Saving…' : 'Save online settings'}</button>
      <details className="voucher-details"><summary>Payment fees</summary><p className="voucher-help">Card and Florrie payment fees apply as shown in your payment settings.</p></details>
    </form>}
  </section>;
}

export default function VoucherOnlineSales({ vouchers = [], onChanged, mode = 'all' }) {
  const { hidden } = useClientPrivacy();
  const [orders, setOrders] = useState([]), [more, setMore] = useState(false), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function load() {
    setError(''); setLoading(true);
    try { const data = await api('/orders'); setOrders(data.orders); setMore(data.orders.length === 100); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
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
    : order.delivery?.length && order.delivery.every(d => d.status === 'sent') ? 'Gift emails sent'
    : order.delivery?.some(d => ['pending', 'sending'].includes(d.status)) ? 'Gift emails queued' : '';
  return <div>
    {mode === 'all' && <VoucherShopSettings/>}
    <div className="voucher-list-heading"><div><h2>Online purchases</h2><p>Payments and gift delivery</p></div><button className="voucher-icon-button" aria-label="Refresh purchases" disabled={busy || loading} onClick={load}><Icon name="refresh" size={17}/></button></div>
    {error && <p role="alert" className="voucher-error">{error} <button className="voucher-button voucher-button--quiet" disabled={busy || loading} onClick={load}>Try again</button></p>}
    {notice && <p role="status" className="voucher-notice">{notice}</p>}
    {loading && <p className="voucher-help" role="status">Checking purchases…</p>}
    {!loading && !error && !orders.length && <div className="voucher-empty"><Icon name="gift" size={26}/><strong>No online purchases yet</strong>Share your gift shop to let people buy online.</div>}
    {orders.map(order => {
      const voucher = vouchers.find(v => v.id === order.voucher_id);
      const refundable = order.status === 'paid' && voucher?.remaining_cents === order.amount_cents && ['active', 'expired'].includes(voucher?.status);
      const resendable = ['paid', 'partially_refunded'].includes(order.status) && voucher?.status === 'active';
      const attention = order.attention_reason || order.refund_fee_status === 'needs_review' || order.delivery?.some(d => d.status === 'needs_review');
      return <details key={order.id} className="voucher-order" open={mode === 'all' || !!attention}>
        <summary><span><strong>For <PrivateText>{order.recipient_name}</PrivateText></strong><small>{voucherDate(order.created_at)}{attention ? ' · Needs attention' : ''}</small></span><span className="voucher-order__amount"><strong><PrivateAmount>{money(order.amount_cents)}</PrivateAmount></strong><small>{labels[order.status] || order.status}</small></span><Icon name="chevron-down" size={15}/></summary>
        <div className="voucher-order__body">
          <p className="voucher-help">Bought by <PrivateText>{order.purchaser_name}</PrivateText></p>
          {order.refunded_cents > 0 && <p className="voucher-help"><PrivateAmount>{money(order.refunded_cents)}</PrivateAmount> refunded</p>}
          {order.refund_fee_status === 'pending' && order.status === 'refunded' && <p className="voucher-help">The buyer has their refund. Your Florrie fee refund is pending.</p>}
          {order.refund_fee_status === 'needs_review' && <p className="voucher-error">The buyer has their refund. Contact Florrie support to check your fee refund.</p>}
          {deliveryText(order) && <p className="voucher-help">{deliveryText(order)}</p>}
          {order.attention_reason && <p role="alert" className="voucher-error">{order.attention_reason === 'checkout_lookup_required' ? 'Check this payment in Stripe before asking the buyer to pay again.' : 'This voucher is on hold while its refund is checked. Check Stripe or contact Florrie support before taking another payment.'}</p>}
          <div className="voucher-actions">
            {resendable && <button className="voucher-button" disabled={busy || hidden} onClick={() => {
              if (!window.confirm('Send another copy of the voucher emails? Both copies use the same voucher balance.')) return;
              change(async () => { const result = await api(`/orders/${order.id}/delivery`, { method: 'POST', body: JSON.stringify({ confirm_another_copy: true }) }); setNotice(result.pending ? 'Email delivery is queued for another attempt.' : 'Voucher delivery checked.'); await load(); });
            }}>Send another copy</button>}
            {refundable && <button className="voucher-button" disabled={busy || hidden} onClick={() => {
              if (!window.confirm(`Refund ${money(order.amount_cents)} to the buyer and cancel this unused voucher?`)) return;
              change(async () => { const result = await api(`/orders/${order.id}/refund`, { method: 'POST', body: JSON.stringify({ confirm: true }) }); setNotice(result.status === 'refunded' ? 'Voucher refunded and cancelled.' : 'Refund requested. The voucher is on hold while Stripe confirms it.'); await load(); onChanged?.(); });
            }}>Refund unused voucher</button>}
          </div>
        </div>
      </details>;
    })}
    {more && <button disabled={busy || loading} className="voucher-button voucher-button--full" onClick={() => change(async () => { const data = await api(`/orders?offset=${orders.length}`); setOrders(p => [...p, ...data.orders]); setMore(data.orders.length === 100); })}>Load earlier purchases</button>}
    {!!orders.length && <details className="voucher-details"><summary>About refunds</summary><p className="voucher-help">Refund a completely unused voucher here. Florrie returns its fee; Stripe processing fees stay charged. For a partly used voucher, arrange the refund with the buyer and use Stripe. The remaining credit updates when Stripe confirms the refund.</p></details>}
  </div>;
}
