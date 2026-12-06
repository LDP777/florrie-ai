import { bookingCheck, guestPage } from '../lib/booking-launch.js';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';

const API = import.meta.env.VITE_API_URL || '';

// A saved slug alone does not mean there is anything for a client to book.
// Read the page a guest actually sees and compare it with the owner's checks.
export default function BookingLaunch({ owner, slug, finish, edit, busy }) {
  const [result, setResult] = useState(undefined),
    [retry, setRetry] = useState(0),
    [note, setNote] = useState('');
  const path = '/book/' + encodeURIComponent(slug);
  const url = 'https://florrie.ai' + path;
  useEffect(() => {
    let current = true;
    setResult(undefined);
    setNote('');
    Promise.all([
      readAuthenticatedJson({ auth: supabase.auth, url: API + '/api/setup/status' }),
      guestPage(API, slug),
    ])
      .then(([status, page]) => bookingCheck(status, page, owner, slug))
      .then((info) => {
        if (current) setResult(info);
      })
      .catch(() => {
        if (current) setResult(null);
      });
    return () => {
      current = false;
    };
  }, [owner, slug, retry]);
  const next = result?.missing[0];
  const label = (item) =>
    item.key === 'stripe'
      ? 'Set up card payments for deposits'
      : item.key === 'care'
        ? 'Check your consultation forms'
        : item.label;
  function fix(item) {
    const step = { hours: 3, treatments: 2, name: 1, link: 4 }[item.key];
    if (step) edit(step);
    else finish(item.path);
  }
  async function share(copy) {
    setNote('');
    try {
      if (!copy && navigator.share) {
        await navigator.share({ title: 'Book with me', url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setNote('Booking link copied.');
    } catch (e) {
      if (e.name !== 'AbortError') setNote('Press and hold the link above to copy it.');
    }
  }
  return (
    <section className="oj-launch" aria-label="Check your booking page">
      <p className="oj-kicker">
        <Icon name="check" size={16} /> Booking link saved
      </p>
      <h1>{next ? 'Before you share' : 'Your booking page'}</h1>
      <a className="oj-url" href={url} target="_blank" rel="noopener noreferrer">
        florrie.ai{path}
      </a>
      {result === undefined && <p role="status">Checking what clients can see…</p>}
      {result === null && (
        <p role="status">
          Your link is saved. We couldn’t check the page.{' '}
          <button className="oj-text" type="button" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {result && (
        <>
          <p>
            {result.count === 0
              ? 'No priced treatments are showing yet.'
              : result.count +
                ' ' +
                (result.count === 1 ? 'treatment is' : 'treatments are') +
                ' showing on your page.'}{' '}
            {result.payments}.
          </p>
          {next ? (
            <div className="oj-next">
              <strong>{label(next)}</strong>
              <p>
                {next.key === 'stripe'
                  ? 'You’ve chosen a deposit. Connect Stripe to take it when clients book.'
                  : next.detail}
              </p>
              <Button fullWidth disabled={busy} onClick={() => fix(next)}>
                Continue setup
              </Button>
              {result.missing.slice(1).map((item) => (
                <button key={item.key} className="oj-text oj-also" disabled={busy} onClick={() => fix(item)}>
                  {label(item)} <Icon name="chevron-right" size={16} />
                </button>
              ))}
            </div>
          ) : (
            <>
              <Button fullWidth as="a" href={url} target="_blank" rel="noopener noreferrer">
                View as a client <Icon name="arrow-right" size={17} />
              </Button>
              <p>Check a time and your terms before sharing.</p>
              <div className="oj-share">
                <Button variant="secondary" onClick={() => share(true)}>
                  Copy link
                </Button>
                {typeof navigator.share === 'function' && (
                  <Button variant="secondary" onClick={() => share(false)}>
                    Share link
                  </Button>
                )}
              </div>
            </>
          )}
          {note && <p role="status">{note}</p>}
          <details className="oj-terms">
            <summary>Payments and cancellation</summary>
            <p>{result.policy}</p>
            <button
              type="button"
              className="oj-text"
              disabled={busy}
              onClick={() => finish('/settings?section=policy')}
            >
              Edit terms
            </button>
            <button
              type="button"
              className="oj-text"
              disabled={busy}
              onClick={() => finish('/settings?section=payments')}
            >
              Payment settings
            </button>
          </details>
        </>
      )}
      <Button
        fullWidth
        variant={result ? 'secondary' : 'primary'}
        disabled={busy}
        onClick={() => finish('/setup')}
      >
        Review my setup
      </Button>
      <Button fullWidth variant="quiet" disabled={busy} onClick={() => finish('/')}>
        Continue to Florrie
      </Button>
    </section>
  );
}
