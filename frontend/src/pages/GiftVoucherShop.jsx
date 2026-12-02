import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import Button from '../components/ui/Button.jsx';
import { API_BASE } from '../lib/config.js';
import Icon from '../components/ui/Icon';

const money = value => `£${(value / 100).toFixed(2)}`;
const empty = { type: 'amount', amount_cents: 5000, treatment_id: '', purchaser_name: '', purchaser_email: '', recipient_name: '', recipient_email: '', message: '' };
const readSaved = key => { try { return JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; } };
async function request(path, body, signal) {
  const controller = new AbortController(), abort = () => controller.abort();
  const timer = setTimeout(abort, 25000);
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(`${API_BASE}/api/voucher-commerce/public/${path}`, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || 'Could not load the voucher page. Try again.'); error.canEdit = data.can_edit === true; throw error; }
    return data;
  } catch (error) { if (error.name === 'AbortError') throw new Error('This is taking too long. Keep this page and check again.'); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

export default function GiftVoucherShop() {
  const { slug } = useParams();
  const key = `florrie-voucher-checkout:${slug}`;
  const pending = useRef(readSaved(key));
  const [catalogue, setCatalogue] = useState(null), [form, setForm] = useState(pending.current || empty);
  const [sendToSelf, setSendToSelf] = useState(!!pending.current && pending.current.recipient_email === pending.current.purchaser_email);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [order, setOrder] = useState(null), [refresh, setRefresh] = useState(0);
  const lock = useRef(false);
  const params = new URLSearchParams(window.location.search), purchase = params.get('purchase');
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || (pending.current?.request_id === purchase ? pending.current.token : null);
  const path = encodeURIComponent(slug);

  useEffect(() => {
    let cancelled = false, timer, attempts = 0;
    const controller = new AbortController();
    setError('');
    async function load() {
      try {
        if (purchase) {
          if (!token) throw new Error('Open the full purchase link from the device you used for checkout. Contact the business if you need help.');
          const data = await request(`${path}/orders/${encodeURIComponent(purchase)}/status`, { token }, controller.signal);
          if (cancelled) return;
          setOrder(data);
          if (data.status !== 'pending') { try { sessionStorage.removeItem(key); } catch { /* Private browsing can disable storage. */ } pending.current = null; }
          if (attempts++ < 20 && (data.status === 'pending' || data.delivery?.some(d => ['pending', 'sending'].includes(d.status)))) timer = setTimeout(load, 4000);
        } else {
          const data = await request(path, null, controller.signal);
          if (!cancelled) setCatalogue(data);
        }
      } catch (err) { if (!cancelled) setError(err.message); }
    }
    load();
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [slug, purchase, token, refresh]);

  const update = (field, value) => setForm(previous => ({ ...previous, [field]: value }));
  async function checkout(event) {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      if (!pending.current) {
        const random = crypto.getRandomValues(new Uint8Array(32));
        pending.current = { ...form, purchaser_name: form.purchaser_name.trim(), recipient_name: form.recipient_name.trim(), purchaser_email: form.purchaser_email.trim(),
          recipient_email: (sendToSelf ? form.purchaser_email : form.recipient_email).trim(), request_id: crypto.randomUUID(), token: Array.from(random, x => x.toString(16).padStart(2, '0')).join(''),
          ...(form.type === 'treatment' ? { amount_cents: undefined } : { treatment_id: undefined }) };
        try { sessionStorage.setItem(key, JSON.stringify(pending.current)); } catch { /* The return URL also carries this secret in its fragment. */ }
      }
      const input = pending.current;
      const result = await request(`${path}/orders`, input);
      if (result.checkout_url) {
        const checkoutUrl = new URL(result.checkout_url);
        if (checkoutUrl.protocol !== 'https:' || checkoutUrl.hostname !== 'checkout.stripe.com') throw new Error('The checkout link could not be verified. Try again.');
        window.location.assign(checkoutUrl.href);
      } else {
        window.location.assign(`/gift-vouchers/${path}?purchase=${encodeURIComponent(input.request_id)}#token=${input.token}`);
      }
    } catch (err) {
      if (err.canEdit) { pending.current = null; try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ } }
      setError(err.message);
    }
    finally { lock.current = false; setBusy(false); }
  }
  async function cancelCheckout() {
    if (lock.current || !window.confirm('Cancel this unpaid checkout? You can start again with different details once Stripe confirms it has closed.')) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const data = await request(`${path}/orders/${encodeURIComponent(purchase)}/cancel`, { token, confirm: true });
      setOrder(data);
      if (data.status !== 'pending') { pending.current = null; try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ } }
    } catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); }
  }
  const value = form.type === 'treatment' ? catalogue?.treatments?.find(t => t.id === form.treatment_id)?.price_cents : form.amount_cents;
  const voucherExpired = order?.voucher?.expires_at && Date.parse(order.voucher.expires_at) <= Date.now();
  const field = (name, label, type = 'text', maxLength = 150) => <label style={s.label}>{label}<input required type={type} maxLength={maxLength} value={form[name]} disabled={busy || !!pending.current}
    onChange={e => update(name, e.target.value)} style={s.input} autoComplete={name === 'purchaser_email' ? 'email' : 'off'} /></label>;

  return <main style={s.page}>
    <div style={s.brand}><Icon name="gift" size={28} /><span>Gift vouchers</span></div>
    <h1 style={s.title}>{order?.business_name || catalogue?.business_name || 'A treat for someone you love'}</h1>
    {error && <div role="alert" style={s.error}>{error}<Button style={s.quiet} onClick={() => setRefresh(n => n + 1)}>Check again</Button></div>}
    {purchase ? order ? <section style={s.card} aria-live="polite">
      <h2 style={s.heading}>{order.status === 'refunded' ? 'Payment refunded' : order.status === 'refund_pending' ? 'Refund in progress' : order.voucher?.status === 'cancelled' ? 'Voucher unavailable' : order.voucher?.status === 'redeemed' ? 'Voucher used' : voucherExpired ? 'Voucher expired' : order.voucher ? 'Your voucher is ready' : order.status === 'expired' ? 'Checkout expired' : 'Payment not completed'}</h2>
      {order.status === 'pending' && <><p>Complete payment to receive your voucher. If you have paid, check again in a moment.</p>{order.checkout_url && <a style={s.primary} href={order.checkout_url}>Continue to payment</a>}<Button variant="quiet" style={s.quiet} disabled={busy} onClick={cancelCheckout}>Cancel this checkout</Button></>}
      {order.status === 'expired' && <p>This checkout has expired. You can start a new purchase below.</p>}
      {order.status === 'refund_pending' && <p>The business is refunding this payment. You cannot use the voucher while the refund is in progress.</p>}
      {order.status === 'refunded' && <p>The business refunded {money(order.refunded_cents)}. Your bank may take a few days to show it. This voucher cannot be used.</p>}
      {order.voucher && ['paid', 'partially_refunded'].includes(order.status) && <>
        <p style={s.value}>{money(order.voucher.remaining_cents)}</p>
        {order.voucher.treatment_name && <p>For {order.voucher.treatment_name}</p>}
        <p style={s.code}>{order.voucher.code}</p>
        <p>Valid until {new Date(order.voucher.expires_at).toLocaleDateString('en-GB', { dateStyle: 'long' })}.</p>
        {order.status === 'partially_refunded' && <p>The business refunded {money(order.refunded_cents)}. The balance above reflects that refund.</p>}
        <p>{voucherExpired || order.voucher.status !== 'active' ? 'This voucher cannot be used. Contact the business if you need help.' : order.delivery?.some(d => d.status === 'needs_review') ? 'The business needs to check the email delivery. Keep this code so you can use your voucher.'
          : order.delivery?.length && order.delivery.every(d => d.status === 'sent') ? 'We have sent your voucher emails. Check your spam folder if they have not arrived.' : 'We are sending your voucher emails. You can keep this code now.'}</p>
        {order.voucher.status === 'active' && !voucherExpired && <a style={s.primary} href={`/book/${path}`}>Book with your voucher</a>}
        <p style={s.hint}>Keep your code safe. Anyone with it can use the remaining credit.</p>
      </>}
      <Button style={s.quiet} onClick={() => setRefresh(n => n + 1)}>Refresh payment and delivery</Button>
      {['expired', 'refunded'].includes(order.status) && <a href={`/gift-vouchers/${path}`} style={s.quiet}>Back to gift vouchers</a>}
    </section> : !error && <p role="status">Checking your payment…</p>
      : catalogue ? !catalogue.available ? <section style={s.card}><h2 style={s.heading}>Online vouchers are unavailable</h2><p>Contact the business to ask about a gift voucher.</p><a href={`/book/${path}`} style={s.quiet}>View the booking page</a></section>
        : <form style={s.card} onSubmit={checkout}>
          <p>Choose a value or treatment, then choose where to send the voucher after payment.</p>
          {pending.current && <p role="status" style={s.hint}>You have a checkout in progress. Continue with the same details to avoid buying twice.</p>}
          {pending.current && <a style={s.quiet} href={`/gift-vouchers/${path}?purchase=${pending.current.request_id}#token=${pending.current.token}`}>Check or cancel this checkout</a>}
          <fieldset disabled={busy || !!pending.current} style={s.fieldset}>
            <legend style={s.label}>Choose your gift</legend>
            <div style={s.options}>{['amount', ...(catalogue.treatments.length ? ['treatment'] : [])].map(type => <Button key={type} type="button" aria-pressed={form.type === type} onClick={() => update('type', type)} style={{ ...s.choice, ...(form.type === type ? s.selected : {}) }}>{type === 'amount' ? 'Choose a value' : 'Choose a treatment'}</Button>)}</div>
            {form.type === 'amount' ? <div style={s.options}>{catalogue.amounts.map(amount => <Button key={amount} type="button" aria-pressed={form.amount_cents === amount} onClick={() => update('amount_cents', amount)} style={{ ...s.choice, ...(form.amount_cents === amount ? s.selected : {}) }}>{money(amount)}</Button>)}</div>
              : <label style={s.label}>Treatment<select required value={form.treatment_id} onChange={e => update('treatment_id', e.target.value)} style={s.input}><option value="">Choose a treatment</option>{catalogue.treatments.map(t => <option key={t.id} value={t.id}>{t.name} · {money(t.price_cents)}</option>)}</select></label>}
          </fieldset>
          {field('purchaser_name', 'Your name')}{field('purchaser_email', 'Your email', 'email', 254)}
          {field('recipient_name', 'Recipient name')}
          <fieldset disabled={busy || !!pending.current} style={s.fieldset}>
            <legend style={s.label}>Send the voucher to</legend>
            <label style={{ display: 'flex', minHeight: 44, gap: 8, alignItems: 'center' }}><input type="radio" name="delivery" checked={!sendToSelf} onChange={() => setSendToSelf(false)} /> The recipient now</label>
            <label style={{ display: 'flex', minHeight: 44, gap: 8, alignItems: 'center' }}><input type="radio" name="delivery" checked={sendToSelf} onChange={() => setSendToSelf(true)} /> Me, so I can give it later</label>
          </fieldset>
          {!sendToSelf && field('recipient_email', 'Recipient email', 'email', 254)}
          <p style={s.hint}>{sendToSelf ? 'We will email the voucher to your email address. You can forward it or share the code when you are ready.' : 'We will email the voucher to your recipient after payment and send a copy to you.'}</p>
          <label style={s.label}>Message (optional)<textarea value={form.message} maxLength={1000} rows={3} disabled={busy || !!pending.current} onChange={e => update('message', e.target.value)} style={s.input} /></label>
          <p style={s.hint}>Valid for {catalogue.expires_months} months from payment, with {catalogue.business_name}. Your recipient can enter the code when booking or show it to the business.</p>
          <Button type="submit" disabled={busy || !value} style={s.primary}>{busy ? 'Opening checkout…' : `Continue to pay ${value ? money(value) : ''}`}</Button>
          <p style={s.hint}>Pay by card through Stripe. For questions about a refund, contact the business.</p>
        </form> : !error && <p role="status">Loading gift vouchers…</p>}
    <p style={s.footer}>Powered by Florrie</p>
  </main>;
}

const s = {
  page: { minHeight: '100dvh', padding: '32px 20px 48px', maxWidth: 520, margin: '0 auto', color: 'var(--text-primary, #241B17)', fontFamily: "var(--font-body, 'Plus Jakarta Sans', sans-serif)", lineHeight: 1.6 },
  brand: { display: 'flex', gap: 10, alignItems: 'center', color: 'var(--accent, #92405e)', fontSize: 14, fontWeight: 600 },
  title: { fontFamily: "var(--font-display, 'Playfair Display', Georgia, serif)", fontSize: 32, lineHeight: 1.2, margin: '20px 0' },
  heading: { fontFamily: "var(--font-display, 'Playfair Display', Georgia, serif)", fontSize: 25, margin: '0 0 12px' },
  card: { padding: 22, background: 'var(--bg-card, #FFFCF9)', border: '1px solid var(--border, #E8DDD4)', borderRadius: 18, fontSize: 14 },
  label: { display: 'block', fontWeight: 600, margin: '16px 0 8px', fontSize: 13 },
  input: { display: 'block', boxSizing: 'border-box', width: '100%', minHeight: 46, marginTop: 6, border: '1px solid var(--border, #E8DDD4)', borderRadius: 9, padding: '10px 12px', font: 'inherit', fontSize: 16, background: 'var(--bg-card, #FFFCF9)', color: 'inherit' },
  fieldset: { padding: 0, margin: 0, border: 0, minWidth: 0 }, options: { display: 'flex', flexWrap: 'wrap', gap: 8, margin: '8px 0 12px' },
  choice: { font: 'inherit', minHeight: 44, borderRadius: 9, border: '1px solid var(--border, #E8DDD4)', padding: '8px 13px', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  selected: { borderColor: 'var(--accent, #92405e)', color: 'var(--accent, #92405e)', background: 'var(--accent-light, #F6E7EC)' },
  primary: { display: 'block', boxSizing: 'border-box', width: '100%', minHeight: 46, padding: '12px 14px', border: 0, borderRadius: 10, background: 'var(--accent, #92405e)', color: '#fff', font: 'inherit', fontWeight: 600, textDecoration: 'none', textAlign: 'center', cursor: 'pointer' },
  quiet: { display: 'block', font: 'inherit', fontSize: 13, background: 'transparent', color: 'var(--accent, #92405e)', padding: '12px 0', border: 0, textDecoration: 'underline', cursor: 'pointer' },
  error: { padding: 16, border: '1px solid #bd6c64', borderRadius: 10, background: '#fff3f0', marginBottom: 16 },
  value: { fontSize: 34, fontWeight: 700, margin: '16px 0 8px' }, code: { fontSize: 16, fontWeight: 700, letterSpacing: 1.2, overflowWrap: 'anywhere', padding: 14, border: '1px dashed var(--accent, #92405e)', borderRadius: 10 },
  hint: { fontSize: 12, color: 'var(--text-muted, #6B5D54)' }, footer: { fontSize: 11, textAlign: 'center', marginTop: 28, color: 'var(--text-muted, #6B5D54)' },
};
