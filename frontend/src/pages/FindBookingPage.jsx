import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import BookingEmailVerification from '../components/BookingEmailVerification.jsx';
import Button from '../components/ui/Button';
import { bookingHeaders } from '../lib/booking-auth.js';
import { API_BASE } from '../lib/config.js';
import '../styles/booking-change.css';

export default function FindBookingPage() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const change = params.get('change');
  const next = change === null ? '' : '?change=' + encodeURIComponent(change || 'choose');
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [shop, setShop] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    setShop(null);
    fetch(API_BASE + '/api/booking/' + encodeURIComponent(slug) + '/page', { signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (!controller.signal.aborted) setShop(data); })
      .catch(() => {}); // Public branding is optional. Verification works without it.
    return () => controller.abort();
  }, [slug]);
  const [result, setResult] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setResult(null);
    if (!email) return;
    const controller = new AbortController();
    async function lookup() {
      try {
        const res = await fetch(API_BASE + '/api/booking/' + encodeURIComponent(slug) + '/manage', {
          method: 'POST', headers: await bookingHeaders(), body: '{}', cache: 'no-store', signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data.bookings)) throw new Error(data.error || 'We couldn’t open your bookings.');
        if (!controller.signal.aborted) setResult({ ...data, email, slug });
      } catch (err) {
        if (!controller.signal.aborted) setResult({ email, slug, error: err.message });
      }
    }
    lookup();
    return () => controller.abort();
  }, [email, slug, attempt]);
  const ready = result?.email === email && result.slug === slug ? result : null;
  const suggested = shop?.treatments?.find(t => t.id === change);
  return <main className="booking-change">
    <p className="bc-kicker">{ready?.salon || shop?.salon?.business_name || 'Florrie'}</p>
    <h1>{!email ? 'Find your booking' : change !== null ? 'Change treatment' : 'Your bookings'}</h1>
    {!email && suggested && <p>Want to switch to <strong>{suggested.name}</strong>? Check the time and price before you decide.</p>}
    {!email && <p>Use the email you booked with. We’ll send a code so only you can see your appointments.</p>}
    <BookingEmailVerification onVerified={setEmail} findingBooking />
    {!email && <p className="bc-note">Can’t access that inbox? Message the salon with your appointment date and time.</p>}
    {email && !ready && <p role="status">Checking your bookings…</p>}
    {ready?.error && <><p role="alert">{ready.error}</p><Button onClick={() => retry(n => n + 1)}>Try again</Button></>}
    {ready?.bookings?.length === 0 && <p role="status">We couldn’t find an upcoming booking under this email. Try another address or message the salon with your appointment date and time.</p>}
    {ready?.bookings?.length > 0 && <>
      <p>{change !== null ? 'Choose your appointment to check the finish time and price before confirming.' : 'Choose an appointment to manage it.'}</p>
      {ready.bookings.map(a => <Button key={a.token} variant="secondary" className="bc-option"
        onClick={() => navigate('/book/' + encodeURIComponent(slug) + '/manage/' + encodeURIComponent(a.token) + next)}>
        <span>{a.treatment}<small>{new Date(a.startsAt).toLocaleString('en-GB', {
          weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
        })}</small></span><span aria-hidden="true">›</span>
      </Button>)}
    </>}
  </main>;
}
