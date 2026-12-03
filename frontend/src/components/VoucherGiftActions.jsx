import { useEffect, useRef, useState } from 'react';
import { PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { moneyApi } from '../lib/money-requests.js';
import Icon from './ui/Icon.jsx';
import './GiftCard.css';
import './vouchers/voucher-owner.css';

const api = (path, options) => moneyApi({ auth: supabase.auth, url: `${API_BASE}/api/voucher-commerce/owner${path}`, options });
export function VoucherShopLink({ onSettings, refreshKey }) {
  const [settings, setSettings] = useState(null), [notice, setNotice] = useState('');
  useEffect(() => { let live = true; api('/settings').then(data => { if (live) setSettings(data.settings); }).catch(() => {}); return () => { live = false; }; }, [refreshKey]);
  return <section style={{ border: '1px solid var(--border)', borderRadius: 16, padding: '16px 18px', marginBottom: 18, background: 'var(--bg-card)' }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}><strong style={{fontSize:14}}>Your gift shop</strong><span className="gift-hint">{settings ? settings.enabled ? 'Open for gifts' : 'Not open yet' : 'Online vouchers'}</span></div>
    <p className="gift-hint" style={{margin:'6px 0 10px'}}>Anyone can buy a gift for someone special. No Florrie account needed.</p>
    <div style={{display:'flex',gap:12,flexWrap:'wrap'}}>
      {settings?.enabled && settings.url && <><button className="gift-secondary" onClick={async () => { try { await navigator.clipboard.writeText(settings.url); setNotice('Shop link copied.'); } catch { setNotice(settings.url); } }}>Copy shop link</button><a className="gift-quiet" href={settings.url} target="_blank" rel="noreferrer">View shop</a></>}
      <button className="gift-quiet" onClick={onSettings}>{settings?.enabled ? 'Shop settings' : 'Set up online sales'}</button>
    </div>
    {notice && <p className="gift-hint" style={{overflowWrap:'anywhere'}} role="status">{notice}</p>}
  </section>;
}

export default function VoucherGiftActions({ voucher }) {
  const { hidden } = useClientPrivacy();
  const [open, setOpen] = useState(false);
  if (hidden) return <button className="gift-quiet" disabled>Share or send gift</button>;
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)} style={{borderTop:'1px solid var(--border)',marginTop:12,paddingTop:6}}>
    <summary className="gift-quiet" style={{display:'list-item',cursor:'pointer',marginLeft:16}}>Share or send gift</summary>
    {open && <VoucherGiftDelivery voucher={voucher}/>}
  </details>;
}
export function VoucherGiftDelivery({ voucher, onBusyChange }) {
  const { hidden } = useClientPrivacy();
  const [data, setData] = useState(null), [email, setEmail] = useState(voucher.recipient_email || '');
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const operation = useRef(null), lock = useRef(false);
  const base = `/vouchers/${voucher.id}`;
  const online = !!voucher.purchase_order_id;
  async function load() {
    try { setData(await api(`${base}/gift`)); setError(''); }
    catch (err) { setError(err.message); }
  }
  useEffect(() => {
    let live = true;
    api(`${base}/gift`).then(result => { if (live) setData(result); }).catch(err => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [base]);
  async function copy() {
    if (hidden) return;
    try { await navigator.clipboard.writeText(data.gift_url); setNotice('Gift link copied.'); }
    catch { setError('Open the gift card and copy its address from your browser.'); }
  }
  async function send(event) {
    event.preventDefault();
    if (lock.current || hidden) return;
    const another = online || ['sent', 'needs_review', 'skipped'].includes(data?.delivery?.status);
    if (another && !operation.current && !window.confirm(online
      ? 'Send another copy to the original buyer and recipient? Both copies use the same voucher balance.'
      : 'Send another copy of this gift card? It uses the same balance, so it cannot be spent twice.')) return;
    if (operation.current && operation.current.email !== email.trim().toLowerCase()) { setError('Check the first delivery before changing the email address.'); return; }
    operation.current ||= { email: email.trim().toLowerCase(), request_id: crypto.randomUUID(), confirm_another_copy: another };
    lock.current = true; setBusy(true); onBusyChange?.(true); setError(''); setNotice('');
    try {
      if (online) {
        const result = await api(`/orders/${voucher.purchase_order_id}/delivery`, { method: 'POST', body: JSON.stringify({ confirm_another_copy: true }) });
        setNotice(result.pending ? 'Email delivery is queued for another attempt.' : 'Voucher delivery checked.');
        await load();
      } else {
        const result = await api(`${base}/delivery`, { method: 'POST', body: JSON.stringify(operation.current) });
        setData(result);
        setNotice(result.delivery?.status === 'sent' ? 'Gift email sent.' : 'Gift email queued. We will retry if the email service is busy.');
      }
      operation.current = null;
    } catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); onBusyChange?.(false); }
  }
  const orderDelivery = data?.order_delivery || [];
  const deliveryStatus = online
    ? orderDelivery.some(d => d.status === 'needs_review') ? 'Email delivery needs checking.'
      : orderDelivery.length && orderDelivery.every(d => d.status === 'sent') ? 'Gift emails sent.'
      : orderDelivery.some(d => ['pending', 'sending'].includes(d.status)) ? 'Gift emails queued.' : ''
    : data?.delivery?.status === 'sent' ? <>Email sent to <PrivateText>{data.delivery.delivery_email}</PrivateText>.</>
      : data?.delivery?.status === 'needs_review' ? 'Check the earlier delivery before sending another copy.'
      : ['pending', 'sending'].includes(data?.delivery?.status) ? 'Gift email queued.' : '';
  return <div>
    {error && <p role="alert" className="voucher-error">{error} <button className="voucher-button voucher-button--quiet" disabled={busy} onClick={load}>Check delivery</button></p>}
    {!data ? !error && <p className="voucher-help">Loading gift card…</p> : <>
      <form onSubmit={send}>
        {online ? <p className="voucher-help">Email a copy to the original buyer and recipient. The gift keeps its existing balance.</p> : <>
          <PrivateText placeholder="Email hidden"><label className="voucher-field">Send gift to<input className="voucher-input" type="email" required maxLength={254} autoComplete="off" value={email} disabled={busy || !!operation.current} onChange={event => setEmail(event.target.value)} placeholder="Buyer or recipient’s email"/></label></PrivateText>
          <p className="voucher-help">Send to the buyer to keep it a surprise, or directly to the recipient.</p>
        </>}
        {deliveryStatus && !notice && <p className="voucher-help" role="status">{deliveryStatus}</p>}
        <button className={`voucher-button voucher-button--full${online || data.delivery?.status === 'sent' ? '' : ' voucher-button--primary'}`} type="submit" disabled={hidden || busy || !data.email_ready}><Icon name="mail" size={17}/>{busy ? 'Sending…' : online || data.delivery?.status === 'sent' ? 'Send another copy' : 'Send gift email'}</button>
        {!data.email_ready && <p className="voucher-help">Email is unavailable. You can still copy and share the gift link.</p>}
      </form>
      {notice && <p className="voucher-notice" role="status">{notice}</p>}
      {data.gift_url && <div className="voucher-send-options">
        {hidden ? <button className="voucher-button" disabled>Open / print gift</button> : <a className="voucher-button" href={data.gift_url} target="_blank" rel="noreferrer">Open / print gift</a>}
        <button className="voucher-button" disabled={hidden || busy} onClick={copy}><Icon name="link" size={16}/>Copy gift link</button>
      </div>}
    </>}
  </div>;
}
