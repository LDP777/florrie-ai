import { useEffect, useRef, useState } from 'react';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { moneyApi } from '../lib/money-requests.js';
import './GiftCard.css';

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
    {open && <GiftDelivery voucher={voucher}/>}
  </details>;
}
function GiftDelivery({ voucher }) {
  const [data, setData] = useState(null), [email, setEmail] = useState(voucher.recipient_email || ''), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const operation = useRef(null), lock = useRef(false);
  const base = `/vouchers/${voucher.id}`;
  async function load() { try { setData(await api(`${base}/gift`)); setError(''); } catch (err) { setError(err.message); } }
  useEffect(() => { let live = true; api(`${base}/gift`).then(result => { if (live) setData(result); }).catch(err => { if (live) setError(err.message); }); return () => { live = false; }; }, [base]);
  async function copy() { try { await navigator.clipboard.writeText(data.gift_url); setNotice('Gift link copied. Send it in WhatsApp, a text or an email.'); } catch { setNotice('Open the gift card and copy its full address from your browser.'); } }
  async function send(event) {
    event.preventDefault(); if (lock.current) return;
    const another = ['sent','needs_review','skipped'].includes(data?.delivery?.status);
    if (another && !operation.current && !window.confirm('Send another copy of this gift card? It uses the same balance, so it cannot be spent twice.')) return;
    if (operation.current && operation.current.email !== email.trim().toLowerCase()) { setError('Check the first delivery before changing the email address.'); return; }
    operation.current ||= { email: email.trim().toLowerCase(), request_id: crypto.randomUUID(), confirm_another_copy: another };
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { const result = await api(`${base}/delivery`, { method:'POST', body:JSON.stringify(operation.current) }); setData(result); operation.current = null; setNotice(result.delivery?.status === 'sent' ? 'Gift email sent.' : 'Gift email queued. We will retry if the email service is busy.'); }
    catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); }
  }
  return <div>
    {error && <p role="alert" className="gift-error">{error} <button className="gift-quiet" onClick={load}>Check delivery</button></p>}
    {!data ? !error && <p className="gift-hint">Loading gift card…</p> : <>
      {data.gift_url && <div style={{display:'flex',gap:14,flexWrap:'wrap'}}><a className="gift-secondary" href={data.gift_url} target="_blank" rel="noreferrer">Open / print gift</a><button className="gift-quiet" onClick={copy}>Copy gift link</button></div>}
      {!voucher.purchase_order_id ? <form onSubmit={send}>
        <label className="gift-field">Send gift to<input className="gift-input" type="email" required maxLength={254} autoComplete="off" value={email} disabled={busy || !!operation.current} onChange={event => setEmail(event.target.value)} placeholder="Buyer or recipient’s email"/></label>
        <p className="gift-hint">Send to the buyer to keep it a surprise, or directly to the recipient.</p>
        {data.delivery && <p className="gift-hint" role="status">{data.delivery.status === 'sent' ? `Email sent to ${data.delivery.delivery_email}` : data.delivery.status === 'needs_review' ? 'The previous delivery needs checking before another copy is sent.' : ['pending','sending'].includes(data.delivery.status) ? 'Email queued for delivery.' : 'Email was not sent.'}</p>}
        <button className="gift-secondary" type="submit" disabled={busy || !data.email_ready}>{busy ? 'Sending…' : data.delivery?.status === 'sent' ? 'Send another copy' : 'Send gift email'}</button>
        {!data.email_ready && <p className="gift-hint">Email is unavailable. You can still copy and share the gift link.</p>}
      </form> : <p className="gift-hint">Email delivery and resend options are in Online sales.</p>}
    </>}
    {notice && <p className="gift-hint" role="status">{notice}</p>}
  </div>;
}
