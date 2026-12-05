import { useEffect, useState } from 'react';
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
  const [rows, setRows] = useState(null),
    [revision, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null);
    readAuthenticatedJson({ auth: supabase.auth, url: API_BASE + '/api/gap-offers/receipts' })
      .then((r) => {
        if (active) setRows(Array.isArray(r.receipts) ? r.receipts : false);
      })
      .catch(() => {
        if (active) setRows(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  if (rows === false)
    return (
      <p>
        Couldn’t check recent card receipts.{' '}
        <button type="button" onClick={() => retry((n) => n + 1)}>
          Try again
        </button>
      </p>
    );
  if (!rows?.length)
    return expanded ? (
      <p role="status">
        {rows ? 'No unmatched card deposits or full payments in the last 30 days.' : 'Checking receipts…'}
      </p>
    ) : null;
  return (
    <details
      className="receipt-checks"
      open={expanded}
      style={{
        padding: '6px 16px',
        borderRadius: 18,
        background: 'var(--surface, #fffaf6)',
        marginBottom: 16,
      }}
    >
      <summary style={{ cursor: 'pointer', padding: '13px 0', color: 'var(--accent)', fontWeight: 600 }}>
        {rows.length} card {rows.length === 1 ? 'receipt' : 'receipts'} to check
      </summary>
      <p>
        Compare these deposits and full payments from the last 30 days with Stripe before refunding or
        charging again.
      </p>
      {rows.map((row, i) => (
        <article
          key={i}
          style={{ borderTop: '1px solid var(--border-light)', padding: '12px 0', lineHeight: 1.5 }}
        >
          <strong>
            {new Date(row.received).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
            {row.pence != null
              ? ' · ' + (row.pence / 100).toLocaleString('en-GB', { style: 'currency', currency: 'GBP' })
              : ''}
          </strong>
          <div>Stripe reference ending {row.reference}</div>
          <div>{reasons[row.issue]}</div>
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
    </details>
  );
}
