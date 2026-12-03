import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { API_BASE } from '../lib/config.js';
import Icon from '../components/ui/Icon';
import GiftCard, { voucherMoney } from '../components/GiftCard.jsx';
import { GiftHeader, GiftHelp, GiftReceipt, useGiftKeyboard } from '../components/GiftJourney.jsx';

const empty = { type: 'amount', amount_cents: 5000, treatment_id: '', purchaser_name: '', purchaser_email: '', recipient_name: '', recipient_email: '', message: '' };
const readSaved = key => { try { const saved = JSON.parse(sessionStorage.getItem(key) || 'null'); return saved && /^[a-f0-9]{64}$/.test(saved.token) && /^[a-f0-9-]{36}$/i.test(saved.request_id) ? saved : null; } catch { return null; } };
async function request(path, body, signal) {
  const controller = new AbortController(), abort = () => controller.abort();
  const timer = setTimeout(abort, 25000);
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(API_BASE + '/api/voucher-commerce/public/' + path, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || 'Could not load the gift page. Try again.'); error.canEdit = data.can_edit === true; throw error; }
    return data;
  } catch (error) { if (error.name === 'AbortError') throw new Error('This is taking too long. Keep this page and check again.'); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

export default function GiftVoucherShop() {
  const { slug } = useParams();
  return <GiftShop key={slug} slug={slug}/>;
}
function GiftShop({ slug }) {
  const [params, setParams] = useSearchParams();
  const key = 'florrie-voucher-checkout:' + slug;
  const pending = useRef(readSaved(key));
  const [catalogue, setCatalogue] = useState(null), [form, setForm] = useState(pending.current || { ...empty });
  const [sendToSelf, setSendToSelf] = useState(!pending.current || pending.current.recipient_email === pending.current.purchaser_email);
  const [messageOpen, setMessageOpen] = useState(!!pending.current?.message);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [order, setOrder] = useState(null), [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const lock = useRef(false), formHeading = useRef(null);
  const keyboard = useGiftKeyboard();
  const purchase = params.get('purchase');
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || (pending.current?.request_id === purchase ? pending.current.token : null);
  const path = encodeURIComponent(slug);
  const requestedStep = Number(params.get('step'));
  const step = pending.current ? 3 : [1, 2, 3].includes(requestedStep) ? requestedStep : 1;
  const selectedTreatment = catalogue?.treatments?.find(t => t.id === form.treatment_id);
  const value = form.type === 'treatment' ? selectedTreatment?.price_cents : form.amount_cents;
  const business = order?.business_name || catalogue?.business_name || 'Gift vouchers';
  function goStep(next, options = {}) {
    const query = new URLSearchParams(params);
    if (next === 1) query.delete('step'); else query.set('step', String(next));
    setParams(query, { replace: !!options.replace }); setError('');
  }
  function edit(next) { setEditing(true); if (next === 2 && form.message) setMessageOpen(true); goStep(next); }
  useEffect(() => { if (!purchase) formHeading.current?.focus(); }, [step, purchase, catalogue]);
  useEffect(() => {
    let cancelled = false, timer, attempts = 0;
    const controller = new AbortController();
    setError(''); if (purchase) setOrder(null);
    async function load() {
      try {
        if (purchase) {
          if (!token) throw new Error('Open the full purchase link from the device you used for checkout. Contact the business if you need help.');
          const data = await request(path + '/orders/' + encodeURIComponent(purchase) + '/status', { token }, controller.signal);
          if (cancelled) return;
          setOrder(data);
          if (data.status !== 'pending') { try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ } pending.current = null; }
          if (attempts++ < 20 && (data.status === 'pending' || data.delivery?.some(d => ['pending', 'sending'].includes(d.status)))) timer = setTimeout(load, 4000);
        } else {
          const data = await request(path, null, controller.signal);
          if (!cancelled) setCatalogue(data);
        }
      } catch (err) { if (!cancelled) setError(err.message); }
    }
    load(); return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [slug, purchase, token, refresh]);
  const update = (field, next) => setForm(previous => ({ ...previous, [field]: next }));
  const hasPersonalDetails = () => ['purchaser_name', 'recipient_name', 'purchaser_email'].every(name => String(form[name] || '').trim())
    && (sendToSelf || String(form.recipient_email || '').trim());
  useEffect(() => {
    if (!catalogue || purchase || pending.current) return;
    if (step > 1 && !value) goStep(1, { replace: true });
    else if (step === 3 && !hasPersonalDetails()) goStep(2, { replace: true });
  }, [step, catalogue, purchase]);
  async function checkout(event) {
    event.preventDefault();
    if (!pending.current && step < 3) {
      if (step === 2 && !hasPersonalDetails()) { setError('Add the names and email details before continuing.'); return; }
      const next = editing ? 3 : step + 1; setEditing(false); goStep(next); return;
    }
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      if (!pending.current) {
        const random = crypto.getRandomValues(new Uint8Array(32));
        pending.current = { ...form, purchaser_name: form.purchaser_name.trim(), recipient_name: form.recipient_name.trim(), purchaser_email: form.purchaser_email.trim(),
          recipient_email: (sendToSelf ? form.purchaser_email : form.recipient_email).trim(), request_id: crypto.randomUUID(), token: Array.from(random, x => x.toString(16).padStart(2, '0')).join(''),
          ...(form.type === 'treatment' ? { amount_cents: undefined } : { treatment_id: undefined }) };
        try { sessionStorage.setItem(key, JSON.stringify(pending.current)); } catch { /* The return URL carries the secret in its fragment. */ }
      }
      const input = pending.current, result = await request(path + '/orders', input);
      if (result.checkout_url) {
        const url = new URL(result.checkout_url);
        if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com') throw new Error('The checkout link could not be verified. Try again.');
        window.location.assign(url.href);
      } else window.location.assign('/gift-vouchers/' + path + '?purchase=' + encodeURIComponent(input.request_id) + '#token=' + input.token);
    } catch (err) {
      if (err.canEdit) { pending.current = null; try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ } }
      setError(err.message);
    } finally { lock.current = false; setBusy(false); }
  }
  async function cancelCheckout() {
    if (lock.current || !window.confirm('Cancel this unpaid checkout? You can start again once Stripe confirms it has closed.')) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const data = await request(path + '/orders/' + encodeURIComponent(purchase) + '/cancel', { token, confirm: true }); setOrder(data);
      if (data.status !== 'pending') { pending.current = null; try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ } }
    } catch (err) { setError(err.message); }
    finally { lock.current = false; setBusy(false); }
  }
  const field = (name, label, type = 'text', hint = '') => <label className="gift-field">{label}
    <input required aria-label={label} name={name} type={type} maxLength={type === 'email' ? 254 : 150} value={form[name] || ''} disabled={busy || !!pending.current}
      onChange={event => update(name, event.target.value)} className="gift-input" autoComplete={name === 'purchaser_email' ? 'email' : name === 'purchaser_name' ? 'name' : 'off'}/>
    {hint && <small>{hint}</small>}</label>;
  const preview = compact => <GiftCard preview compact={compact} business={business} recipient={form.recipient_name} from={form.purchaser_name}
    message={form.message} amount={value} treatment={form.type === 'treatment' ? selectedTreatment?.name || 'Selected treatment' : null}/>;
  const reviewRow = (label, content, next) => <div className="gift-review-row"><dl><dt>{label}</dt><dd>{content}</dd></dl>
    {!pending.current && <button className="gift-edit" type="button" onClick={() => edit(next)} aria-label={'Edit ' + label.toLowerCase()}>Edit</button>}</div>;
  return <main className={'gift-page ' + (purchase ? 'gift-receipt-page' : 'gift-shop')} data-step={step} data-keyboard={keyboard}>
    <GiftHeader business={business} presentation={order?.presentation || catalogue?.presentation}/>
    {purchase ? <>
      {error ? <div className="gift-error" role="alert">{error}<button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Check again</button></div>
        : order ? <GiftReceipt order={order} slug={slug} refresh={() => setRefresh(n => n + 1)} cancel={cancelCheckout} busy={busy}/>
          : <p className="gift-status-panel" role="status">Checking your payment…</p>}
    </> : catalogue ? !catalogue.available ? <section className="gift-status-panel">
      <h1 className="gift-heading">Gifts are unavailable right now.</h1><GiftHelp business={business} presentation={catalogue.presentation} slug={slug}/>
    </section> : <div className="gift-layout">
      <form className="gift-form" onSubmit={checkout}>
        <ol className="gift-steps" aria-label="Gift purchase steps">{['Choose', 'Personalise', 'Review'].map((label, index) =>
          <li key={label} aria-current={step === index + 1 ? 'step' : undefined} data-complete={step > index + 1}><span>{step > index + 1 ? <Icon name="check" size={11}/> : index + 1}</span>{label}</li>)}</ol>
        <h1 className="gift-heading" ref={formHeading} tabIndex={-1}>{step === 1 ? <>A little time,<br/><em>just for them.</em></> : step === 2 ? <>Make it <em>theirs.</em></> : <>Ready to <em>give.</em></>}</h1>
        {pending.current && <div className="gift-status-panel"><p>You have a checkout in progress. Continue with the same details to avoid buying twice.</p>
          <a className="gift-quiet" href={'/gift-vouchers/' + path + '?purchase=' + pending.current.request_id + '#token=' + pending.current.token}>Check or cancel this checkout</a></div>}
        <fieldset disabled={busy || !!pending.current} className="gift-fields">
          {step === 1 && <>
            {catalogue.treatments.length > 0 && <div className="gift-tabs" role="group" aria-label="Gift type">{['amount', 'treatment'].map(type => <button className="gift-choice" key={type} type="button" aria-pressed={form.type === type} onClick={() => update('type', type)}>{type === 'amount' ? 'Gift credit' : 'A treatment'}</button>)}</div>}
            {form.type === 'amount' ? <div className="gift-value-options" role="group" aria-label="Gift amount">{catalogue.amounts.map(amount => <button className="gift-choice" key={amount} type="button" aria-pressed={form.amount_cents === amount} onClick={() => update('amount_cents', amount)}>{voucherMoney(amount)}</button>)}</div>
              : <label className="gift-field">Treatment<select aria-label="Treatment" required value={form.treatment_id} onChange={event => update('treatment_id', event.target.value)} className="gift-input"><option value="">Choose a treatment</option>{catalogue.treatments.map(t => <option key={t.id} value={t.id}>{t.name} · {voucherMoney(t.price_cents)}</option>)}</select></label>}
            <div className="gift-mobile-preview">{preview(true)}</div>
            <p className="gift-validity"><Icon name="check" size={14}/><span>Valid for {catalogue.expires_months} months. {form.type === 'amount' ? 'Unused credit stays on the gift.' : 'Credit is for the selected treatment.'}</span></p>
          </>}
          {step === 2 && <>
            <div className="gift-name-fields">{field('recipient_name', 'Recipient name')}{field('purchaser_name', 'Your name')}</div>
            <details className="gift-message-details" open={messageOpen} onToggle={event => { if (event.currentTarget.isConnected) setMessageOpen(event.currentTarget.open); }}>
              <summary>Your message <small>Optional</small></summary>
              <label className="gift-field"><span className="gift-sr-only">A personal message</span><textarea aria-label="A personal message" className="gift-input" rows={3} maxLength={1000} value={form.message} onChange={event => update('message', event.target.value)} placeholder="Write a little something for them…"/></label>
            </details>
            {field('purchaser_email', 'Your email', 'email', 'For your receipt.')}
            <fieldset className="gift-delivery-fields"><legend>Send the gift to</legend>
              <div className="gift-delivery-choice">
                <label><input type="radio" name="delivery" checked={sendToSelf} onChange={() => setSendToSelf(true)}/><span>Me</span></label>
                <label><input type="radio" name="delivery" checked={!sendToSelf} onChange={() => setSendToSelf(false)}/><span>The recipient</span></label>
              </div>
              <p className="gift-hint">{sendToSelf ? 'We email you the gift to print or share.' : 'We email their gift after payment. You get the receipt.'}</p>
              {!sendToSelf && field('recipient_email', 'Recipient email', 'email')}
            </fieldset>
          </>}
        </fieldset>
        {step === 3 && <>
          <div className="gift-review-preview">{preview(true)}{!pending.current && <button type="button" className="gift-edit gift-edit--preview" onClick={() => edit(1)}>Edit gift</button>}</div>
          <div className="gift-review-list">
            {form.type === 'treatment' && reviewRow('Treatment', <>Towards {selectedTreatment?.name || 'your selected treatment'}</>, 1)}
            {reviewRow('To & from', <>{form.recipient_name} · From {form.purchaser_name}</>, 2)}
            {reviewRow('Delivery', <>{sendToSelf ? 'Email to you' : 'Email to ' + form.recipient_name + ' after payment'}<span className="gift-review-email">{sendToSelf ? form.purchaser_email : form.recipient_email}</span></>, 2)}
            {form.message && reviewRow('Your message', <div className="gift-review-message">{form.message}</div>, 2)}
          </div>
          <p className="gift-hint">Valid for {catalogue.expires_months} months from purchase.</p>
          <div className="gift-total"><span>Total</span><strong>{value ? voucherMoney(value) : 'Check your checkout'}</strong></div>
        </>}
        <div className="gift-flow-footer">
          {error && <div className="gift-error" role="alert">{error}</div>}
          {step > 1 && !pending.current && <button type="button" className="gift-back" disabled={busy} onClick={() => { setEditing(false); goStep(step - 1); }}><Icon name="chevron-left" size={14}/>Back</button>}
          <button type="submit" className="gift-primary" disabled={busy || (!value && !pending.current)}>{busy ? 'Opening checkout…' : step === 1 ? editing ? 'Save gift' : 'Make it personal' : step === 2 ? 'Review my gift' : 'Continue to payment' + (value ? ' · ' + voucherMoney(value) : '')}<Icon name="arrow-right" size={16}/></button>
          <p className="gift-footer-note">{step === 1 ? 'No account needed · Secure payment' : step === 2 ? 'Your details stay here when you go back.' : <>Pay securely with Stripe. <a href="/privacy" target="_blank" rel="noreferrer">Privacy</a></>}</p>
        </div>
      </form>
      <aside className="gift-desktop-preview" aria-label="Your gift preview">{preview(false)}<p className="gift-hint">A gift to email, print or share.</p></aside>
    </div> : error ? <section><h1 className="gift-heading">Gift vouchers</h1><div className="gift-error" role="alert">{error}<button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Try again</button></div></section> : <p role="status">Loading gift vouchers…</p>}
    {!purchase && catalogue?.available && <GiftHelp business={business} presentation={catalogue.presentation} slug={slug}/>}
    <p className="gift-footer">Made with <em>Florrie</em></p>
  </main>;
}
