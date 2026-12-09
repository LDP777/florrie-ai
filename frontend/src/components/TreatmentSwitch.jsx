import { useEffect, useRef, useState } from 'react';
import Button from './ui/Button';
import Money from './ui/Money';
import '../styles/booking-change.css';

async function read(url, body, signal) {
  const res = await fetch(url, { cache: 'no-store', signal, ...(body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Please check your booking again.');
  return data;
}

export default function TreatmentSwitch({ base, requested, appointment, onClose }) {
  const [choice, choose] = useState(requested || 'choose');
  const [result, setResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState('');
  const busy = useRef(false);
  const heading = useRef(null);
  const picker = choice === 'choose';
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    read(base + (picker ? '/treatments' : '/treatment-quote'), picker ? null : { treatment_id: choice }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setResult({ ...data, choice }); })
      .catch(err => { if (!controller.signal.aborted) setResult({ choice, error: err.message }); });
    return () => controller.abort();
  }, [base, choice, picker]);
  const current = result?.choice === choice ? result : null;
  const quote = current?.quote;
  const frequent = current?.frequent || [];
  const rank = id => frequent.includes(id) ? frequent.indexOf(id) : frequent.length;
  const options = current?.treatments?.filter(t => t.id !== current.current_treatment_id)
    .sort((a, b) => rank(a.id) - rank(b.id));
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [choice, receipt, current?.error]);
  async function confirm() {
    if (!quote || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const data = await read(base + '/change-treatment', { treatment_id: quote.treatmentId, revision: quote.revision });
      if (!data.success) throw new Error('Please reopen your booking to check the treatment.');
      setReceipt(data.message || 'Your treatment has changed.');
    } catch (err) {
      // A lost response may follow a successful write. Never retry the write automatically.
      setResult({ choice, error: err instanceof TypeError ? 'We lost the connection. Reopen your booking to check what was saved.' : err.message });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  const date = new Date(appointment.startsAt).toLocaleDateString('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  return <main className="booking-change">
    <p className="bc-kicker">{appointment.beautician.name}</p>
    <h1 ref={heading} tabIndex={-1}>{receipt ? 'Treatment changed' : picker ? 'Choose a treatment' : current?.error ? 'Check your booking' : 'Your treatment change'}</h1>
    <p>{date}</p>
    {receipt ? <p className="bc-card" role="status">{receipt}</p> : <>
      {!current && <p role="status">Checking your appointment…</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {options && <><p>Currently booked for {appointment.treatment?.name}. Pick a replacement to see the price and finish time.</p>
        {!options.length && <p>Please message the salon to change this treatment.</p>}
        {options.map(t => <Button key={t.id} className="bc-option" variant="secondary" onClick={() => choose(t.id)}>
          <span>{t.name}<small>{t.duration_minutes} min{frequent.includes(t.id) && ' · Often chosen instead'}</small></span><Money pence={t.price_cents} />
        </Button>)}
      </>}
      {quote && <>
        <div className="bc-card">
          <p className="bc-time"><strong>{quote.startsAt.slice(11, 16)} start stays the same</strong><br />Finish at {quote.finishesAt.slice(11, 16)} · {quote.duration} min</p>
          <dl>
            <dt>Current treatment</dt><dd>{quote.previous}{quote.previousPrice != null && <Money pence={quote.previousPrice} />}</dd>
            <dt>New treatment</dt><dd><strong>{quote.name}</strong><Money pence={quote.price} /></dd>
            {quote.paid > 0 && <><dt>Already paid</dt><dd>Deposit carried over<Money pence={quote.paid} /></dd></>}
            <dt className="bc-total">Left to pay <Money pence={quote.remaining} /></dt>
          </dl>
        </div>
        {quote.patch && <p className="bc-note">Check your patch test details in your booking before your visit.</p>}
        {quote.consultation && <p className="bc-note">The salon may send a consultation form for this treatment.</p>}
        <Button disabled={saving} onClick={confirm}>{saving ? 'Saving…' : 'Confirm treatment change'}</Button>
        <p className="bc-note bc-centre">No payment will be taken now.</p>
      </>}
      {!picker && current && <Button disabled={saving} variant="secondary" onClick={() => choose('choose')}>Choose a different treatment</Button>}
    </>}
    <Button variant="quiet" disabled={saving} onClick={onClose}>{receipt ? 'View updated booking' : 'Back to my booking'}</Button>
  </main>;
}
