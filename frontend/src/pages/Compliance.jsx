import { PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useBeautician, supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import './client-checks.css';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import ClientLookup from '../components/ClientLookup.jsx';
import ClientCareRecord from '../components/ClientCareRecord.jsx';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';

const REASONS = {
  never_been_in: 'No previous visits or patch test on record',
  been_in_but_nothing_on_record: 'Returning client, with no patch test written down',
  booked_not_attended: 'Patch test booked, but not recorded as done',
  reaction_on_record: 'A reaction is noted on the last patch test',
  could_not_check: 'The record could not be checked. Review it before deciding.',
};
const dateLabel = (date) =>
  date
    ? new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
    : 'Date to confirm';

export default function Compliance() {
  const { hidden: clientDetailsHidden } = useClientPrivacy();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = ['records', 'templates'].includes(params.get('tab')) ? params.get('tab') : 'checks';
  const clientId = params.get('clientId') || '';
  const responseId = tab === 'records' && clientId && params.get('response');
  const { beautician, loading } = useBeautician();
  const [checks, setChecks] = useState({ loading: true });
  const [forms, setForms] = useState({ loading: true });
  const [reviews, setReviews] = useState({ loading: true });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (loading) return;
    if (!beautician) {
      setChecks({ error: 'Sign in to load client checks.' });
      setForms({ error: 'Sign in to load forms.' });
      setReviews({ error: 'Sign in to load reviews.' });
      return;
    }
    const controller = new AbortController();
    const load = async (path, setState, field) => {
      setState({ loading: true });
      try {
        const body = await readAuthenticatedJson({ auth: supabase.auth, url: `${API_BASE}${path}` });
        if (!Array.isArray(body[field])) throw new Error('This information could not be loaded.');
        if (!controller.signal.aborted) setState({ rows: body[field], until: body.checkedUntil });
      } catch (err) {
        if (!controller.signal.aborted) setState({ error: err.message });
      }
    };
    if (tab === 'checks') {
      void load('/api/appointments/patch-test-alerts?days=21', setChecks, 'alerts');
      void load('/api/consultation-forms/reviews/pending', setReviews, 'reviews');
    }
    if (tab === 'templates') void load('/api/consultation-forms', setForms, 'forms');
    return () => controller.abort();
  }, [beautician?.id, loading, retry, tab]);
  const openClient = (id, response) =>
    setParams({ tab: 'records', clientId: id, ...(response ? { response } : {}) });
  const renderError = (message) => (
    <div role="alert" style={S.error}>
      <p>
        <PrivateText>{message}</PrivateText>
      </p>
      <Button variant="secondary" onClick={() => setRetry((n) => n + 1)}>
        Try again
      </Button>
    </div>
  );

  if (responseId)
    return (
      <div className="care-hub" style={S.page}>
        <ClientLookup value={clientId} headingOnly>
          <ClientCareRecord key={clientId + ':' + responseId} clientId={clientId} responseId={responseId} />
        </ClientLookup>
        <Button variant="quiet" onClick={() => openClient(clientId)}>
          All client records <Icon name="arrow-right" size={16} />
        </Button>
      </div>
    );

  return (
    <div className="care-hub" style={S.page}>
      <h1 style={S.title}>Client checks</h1>
      <nav aria-label="Client check views" style={S.tabs}>
        {[
          ['checks', 'Upcoming'],
          ['records', 'Client records'],
          ['templates', 'Templates'],
        ].map(([key, label]) => (
          <Button
            key={key}
            variant={tab === key ? 'primary' : 'quiet'}
            aria-pressed={tab === key}
            onClick={() => {
              if (key !== tab) setParams(key === 'checks' ? {} : { tab: key });
            }}
            style={{ whiteSpace: 'normal', minWidth: 0, flex: '1 1 0', fontSize: 12, padding: '8px 5px' }}
          >
            {label}
          </Button>
        ))}
      </nav>
      {tab === 'checks' && (
        <section aria-label="Consultations to review" style={{ marginBottom: 28 }}>
          <h2 style={S.heading}>Answers to review</h2>
          {reviews.loading ? (
            <p role="status">Checking consultations…</p>
          ) : reviews.error ? (
            renderError(reviews.error)
          ) : !reviews.rows?.length ? (
            <p style={S.description}>No answers waiting for you.</p>
          ) : (
            <div className="care-hub__queue">
              {reviews.rows.map((r) => (
                <article key={r.id} style={S.card}>
                  <h3 style={S.client}>
                    <PrivateText placeholder="Client">{r.client_name}</PrivateText>
                  </h3>
                  <p style={{ ...S.description, margin: '8px 0 14px' }}>
                    {r.starts_at ? `${dateLabel(r.starts_at)} · ` : ''}
                    {r.status === 'completed' ? 'Consultation received' : 'Concern reported in saved answers'}
                    {r.booking_status?.startsWith('cancelled') ? ' · Booking cancelled' : ''}
                  </p>
                  <Button variant="secondary" onClick={() => openClient(r.client_id, r.id)}>
                    Read and review
                  </Button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
      {tab === 'checks' && (
        <section aria-label="Upcoming patch-test checks">
          <div style={S.sectionHeader}>
            <div>
              <h2 style={S.heading}>Patch tests</h2>
              <p style={S.description}>
                {checks.error
                  ? 'Patch tests unavailable'
                  : checks.until
                    ? `${checks.rows.length} to check through ${dateLabel(checks.until)}`
                    : ''}
              </p>
            </div>
            <Link to="/patch-tests" style={S.textLink}>
              All patch tests <Icon name="arrow-right" size={16} inline />
            </Link>
          </div>
          {checks.loading ? (
            <p role="status">Loading upcoming checks…</p>
          ) : checks.error ? (
            renderError(checks.error)
          ) : checks.rows.length ? (
            <div className="care-hub__queue">
              {checks.rows.map((client) => (
                <article key={`${client.client_id}-${client.appointment_id}`} style={S.card}>
                  <div style={S.cardTop}>
                    <span style={S.avatar}>
                      <PrivateText placeholder="•">{client.client_name?.slice(0, 1) || 'C'}</PrivateText>
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <h3 style={S.client}>
                        <PrivateText placeholder="Client">{client.client_name}</PrivateText>
                      </h3>
                      <p style={S.note}>
                        {client.treatment || 'Upcoming treatment'} · {dateLabel(client.appointment_date)}
                      </p>
                    </div>
                  </div>
                  <p style={{ ...S.description, margin: '14px 0' }}>
                    {REASONS[client.reason] || 'Review the patch-test evidence for this booking.'}
                  </p>
                  <div style={S.actions}>
                    <Button variant="secondary" onClick={() => openClient(client.client_id)}>
                      Client record
                    </Button>
                    <Button
                      variant="tonal"
                      onClick={() =>
                        navigate(`/patch-tests?clientId=${encodeURIComponent(client.client_id)}&log=1`)
                      }
                    >
                      Record a test
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div style={S.empty}>
              <Icon name="check-circle" size={26} color="var(--success)" />
              <h3 style={S.client}>No patch-test checks in this window</h3>
              <p style={S.description}>You can still review a client’s records or record a test below.</p>
              <Button variant="secondary" onClick={() => setParams({ tab: 'records' })}>
                Find a client
              </Button>
            </div>
          )}
          <Link to="/setup?check=1" className="care-week">
            This week’s outstanding forms <Icon name="arrow-right" size={16} />
          </Link>
        </section>
      )}
      {tab === 'records' && (
        <section aria-label="Client paperwork">
          <ClientLookup
            value={clientId}
            onChange={(client) => openClient(client.id)}
            onProfile={() => navigate('/clients', { state: { clientId } })}
          >
            {clientId && <ClientCareRecord key={clientId} clientId={clientId} />}
          </ClientLookup>
        </section>
      )}
      {tab === 'templates' && (
        <section>
          <div style={S.sectionHeader}>
            <div>
              <h2 style={S.heading}>The questions you ask</h2>
              <p style={S.description}>Reusable templates. Completed answers live in Client records.</p>
            </div>
            <Link
              to="/consultation-forms/new"
              className="fl-btn fl-btn--primary fl-btn--md"
              style={{ textDecoration: 'none' }}
            >
              New form
            </Link>
          </div>
          {forms.loading ? (
            <p role="status">Loading templates…</p>
          ) : forms.error ? (
            renderError(forms.error)
          ) : forms.rows.length ? (
            <div className="care-hub__queue">
              {forms.rows.map((form) => (
                <Link key={form.id} to={`/consultation-forms/${form.id}`} style={S.shortcut}>
                  <Icon name="file" size={22} />
                  <span style={{ flex: 1 }}>
                    <strong>{form.name}</strong>
                    <span style={S.note}>
                      {form.is_default ? 'Default consultation template' : 'Consultation template'}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={18} />
                </Link>
              ))}
            </div>
          ) : (
            <div style={S.empty}>
              <h3 style={S.client}>Start with your first form</h3>
              <p style={S.description}>
                Create a template, then choose it from a client’s profile to send it.
              </p>
              <Button onClick={() => navigate('/consultation-forms/new')}>Create a form</Button>
            </div>
          )}
        </section>
      )}
      <div style={{ ...S.actions, marginTop: 24 }}>
        <Link
          to="/patch-tests"
          className="fl-btn fl-btn--secondary fl-btn--md"
          style={{ textDecoration: 'none' }}
        >
          All patch-test records
        </Link>
        <Link
          to="/photo-consent"
          className="fl-btn fl-btn--quiet fl-btn--md"
          style={{ textDecoration: 'none' }}
        >
          Photo consent
        </Link>
      </div>
    </div>
  );
}
const S = {
  page: {
    maxWidth: 1040,
    margin: '0 auto',
    padding: '20px 20px var(--scroll-pad-bottom)',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-body)',
  },
  title: {
    fontFamily: "var(--font-display, 'Playfair Display', Georgia, serif)",
    fontSize: 'clamp(34px,5vw,46px)',
    fontWeight: 500,
    margin: '0 0 16px',
    lineHeight: 1.1,
  },
  description: { fontSize: 13, lineHeight: 1.65, color: 'var(--text-secondary)', margin: 0 },
  note: { fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, display: 'block', margin: '4px 0 0' },
  shortcut: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: 18,
    textDecoration: 'none',
    color: 'var(--text-primary)',
    background: 'var(--bg-card)',
    border: '1px solid var(--border)',
    borderRadius: 18,
  },
  tabs: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 5,
    padding: 5,
    background: 'var(--bg-subtle)',
    borderRadius: 18,
    marginTop: 20,
    marginBottom: 26,
  },
  heading: {
    fontFamily: "var(--font-display, 'Playfair Display', Georgia, serif)",
    fontWeight: 500,
    fontSize: 25,
    margin: 0,
  },
  sectionHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    marginBottom: 18,
  },
  textLink: { fontSize: 13, fontWeight: 600, color: 'var(--accent)', padding: '12px 0' },
  card: { background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 20, padding: 20 },
  cardTop: { display: 'flex', alignItems: 'center', gap: 12 },
  avatar: {
    width: 42,
    height: 42,
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 15,
    background: 'var(--accent-light)',
    color: 'var(--accent)',
    fontWeight: 700,
  },
  client: { fontSize: 16, fontWeight: 700, margin: 0, overflowWrap: 'anywhere' },
  actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
  error: { background: 'var(--danger-bg)', color: 'var(--danger)', padding: 20, borderRadius: 18 },
  empty: {
    display: 'grid',
    justifyItems: 'start',
    gap: 12,
    padding: 26,
    border: '1px solid var(--border)',
    borderRadius: 20,
    background: 'var(--bg-card)',
  },
};
