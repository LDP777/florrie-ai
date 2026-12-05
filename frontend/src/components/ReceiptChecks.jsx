import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';

const reasons = {
  unlinked: 'No matching booking. It may have been deleted.',
  client: 'The client details do not match.',
  reference: 'The booking has a different payment reference.',
  conflict: 'Receipts disagree about the booking, client or amount.',
};
export default function ReceiptChecks({ expanded }) {
  return <>
    <ReceiptList expanded={expanded} />
    <ReceiptList deleted expanded={false} />
  </>;
}

function ReceiptList({ expanded, deleted = false }) {
  const heading = useRef(null);
  const changingPage = useRef(false);
  const [result, setResult] = useState(null);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(expanded);
  const [revision, retry] = useState(0);
  useEffect(() => { if (expanded) setOpen(true); }, [expanded]);
  useEffect(() => {
    let active = true;
    setResult(null);
    readAuthenticatedJson({ auth: supabase.auth, url: API_BASE + '/api/gap-offers/receipts/history?offset=' + offset + (deleted ? '&group=deleted' : '') })
      .then((r) => {
        if (!active) return;
        if (!Array.isArray(r.receipts) || !Number.isSafeInteger(r.total) || r.total < 0 || !Number.isSafeInteger(r.pageSize) || r.pageSize < 1) {
          setResult(false);
        } else if (offset && !r.receipts.length) {
          setOffset(0);
        } else {
          setResult(r);
        }
      })
      .catch(() => {
        if (active) setResult(false);
      });
    return () => {
      active = false;
    };
  }, [revision, offset, deleted]);
  useEffect(() => {
    if (result && changingPage.current && heading.current) {
      changingPage.current = false;
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'start' });
    }
  }, [result]);
  function move(next) {
    changingPage.current = true;
    setOffset(next);
  }
  const rows = result?.receipts;
  if (result === false)
    return (
      <p>
        {deleted ? 'Couldn’t check payments for deleted bookings.' : 'Couldn’t check card receipts.'}{' '}
        <button type="button" onClick={() => retry((n) => n + 1)}>
          Try again
        </button>
      </p>
    );
  if (!rows?.length)
    return open && (!deleted || !rows) ? (
      <p role="status">
        {rows ? 'No unmatched card deposits or full payments.' : 'Checking receipts…'}
      </p>
    ) : null;
  return (
    <details
      className="receipt-checks"
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
      style={{
        padding: '6px 16px',
        borderRadius: 18,
        background: 'var(--surface, #fffaf6)',
        marginBottom: 16,
      }}
    >
      <summary ref={heading} style={{ scrollMarginTop: 100, cursor: 'pointer', padding: '13px 0', color: 'var(--accent)', fontWeight: 600 }}>
        {deleted
          ? 'Payments for deleted bookings (' + result.total + ')'
          : result.total + (result.total === 1 ? ' card receipt' : ' card receipts') + ' to check'}
      </summary>
      <p>
        {deleted
          ? 'The original Stripe payments match bookings that were later deleted. Check Stripe for any refunds.'
          : 'The booking is missing or the details differ. This doesn’t mean the client owes money. Check Stripe before charging or refunding.'}
      </p>
      {rows.map((row, i) => (
        <article
          key={i}
          style={{ borderTop: '1px solid var(--border-light)', padding: '12px 0', lineHeight: 1.5 }}
        >
          <strong>
            {new Date(row.received).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' })}
            {row.pence != null
              ? ' · ' + (row.pence / 100).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' })
              : ''}
          </strong>
          <div>Stripe reference ending {row.reference}</div>
          {deleted && row.visit_day && (
            <div>Original visit · {new Date(row.visit_day + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}</div>
          )}
          {!deleted && <div>{reasons[row.issue]}</div>}
          {row.visit_day && row.appointment_id && (
            <Link
              style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, color: 'var(--accent)' }}
              to={'/calendar/week?date=' + row.visit_day + '&view=day&appt=' + row.appointment_id}
            >
              Check booking →
            </Link>
          )}
        </article>
      ))}
      {(offset > 0 || offset + rows.length < result.total) && (
        <nav aria-label={deleted ? 'Deleted booking payments' : 'Receipt pages'} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <button className="fl-tap" type="button" disabled={!offset} onClick={() => move(Math.max(0, offset - result.pageSize))}>Newer</button>
          <span>{offset + 1} to {offset + rows.length} of {result.total}</span>
          <button className="fl-tap" type="button" disabled={offset + rows.length >= result.total} onClick={() => move(offset + rows.length)}>Older</button>
        </nav>
      )}
    </details>
  );
}
