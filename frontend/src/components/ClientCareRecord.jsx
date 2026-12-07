import { PrivateSection } from '../contexts/ClientPrivacyContext.jsx';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import Icon from './ui/Icon.jsx';
import './client-care-record.css';
import Button from './ui/Button.jsx';

export default function ClientCareRecord({ clientId, data, responseId }) {
  const navigate = useNavigate();
  const [record, setRecord] = useState(data);
  const [busy, setBusy] = useState(data === undefined);
  const [error, setError] = useState(data === null ? 'Could not load consultation records.' : null);
  const [notice, setNotice] = useState(null);
  const [selectedForm, setSelectedForm] = useState('');
  const [signatures, setSignatures] = useState({});
  const [drafts, setDrafts] = useState({});
  const [signatureErrors, setSignatureErrors] = useState({});
  const read = (path) => readAuthenticatedJson({ auth: supabase.auth, url: `${API_BASE}${path}` });
  const readRecords = async () => {
    const body = await read(
      `/api/consultation-forms/responses/list?client_id=${encodeURIComponent(clientId)}`,
    );
    if (!Array.isArray(body?.responses) || !Array.isArray(body?.requests) || !Array.isArray(body?.templates))
      throw new Error('Could not load consultation records.');
    return body;
  };
  useEffect(() => {
    let cancelled = false;
    setDrafts({});
    setRecord(data);
    setSelectedForm('');
    setSignatures({});
    setSignatureErrors({});
    setNotice(null);
    setError(data === null ? 'Could not load consultation records.' : null);
    setBusy(data === undefined);
    if (data === undefined && clientId) {
      readRecords()
        .then((body) => {
          if (!cancelled) setRecord(body);
        })
        .catch(() => {
          if (!cancelled) setError('Could not load consultation records.');
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [clientId, data]);
  const dateLabel = (value) =>
    value
      ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
      : 'Date unavailable';
  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      setRecord(await readRecords());
    } catch (err) {
      setError(err.message || 'Could not load consultation records.');
    } finally {
      setBusy(false);
    }
  }
  const templates = record?.templates || [];
  const formId = selectedForm || templates.find((t) => t.is_default)?.id || templates[0]?.id || '';
  const pending = (record?.requests || []).some((r) => r.form_id === formId && r.status === 'pending');
  async function send() {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.access_token) throw new Error('Sign in again before sending a form.');
      const res = await fetch(`${API_BASE}/api/consultation-forms/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionData.session.access_token}`,
        },
        body: JSON.stringify({ client_id: clientId, form_id: formId }),
      });
      const result = await res.json();
      if (!res.ok || !result.sent) throw new Error(result.error || 'Could not send the form.');
      setNotice('The text service accepted the form link.');
      await refresh();
    } catch (err) {
      setError(err.message || 'Could not send the form.');
    } finally {
      setBusy(false);
    }
  }
  async function loadSignature(id) {
    setSignatureErrors((prev) => ({ ...prev, [id]: null }));
    try {
      const body = await read(`/api/consultation-forms/responses/${id}`);
      if (!body.response?.signature_data) throw new Error();
      setSignatures((prev) => ({ ...prev, [id]: body.response.signature_data }));
    } catch {
      setSignatureErrors((prev) => ({ ...prev, [id]: 'Could not load the signature. Try again.' }));
    }
  }
  async function loadDraft(id) {
    try {
      const body = await read(`/api/consultation-forms/responses/${id}`);
      setDrafts((prev) => ({ ...prev, [id]: body.response }));
    } catch {
      setError('Could not read the saved answers. Please try again.');
    }
  }
  async function markReviewed(row) {
    setBusy(true);
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      const res = await fetch(`${API_BASE}/api/consultation-forms/responses/${row.id}/review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${data?.session?.access_token}`,
        },
        body: JSON.stringify({ revision: row.booking_care?.revision }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Could not save the review.');
      setDrafts({});
      await refresh();
      setNotice('Review saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const needsReview = (r) =>
    !r.booking_care?.reviewed_at && (r.booking_care?.review_required || r.worth_knowing?.length);
  const careNote = (r) =>
    (r.booking_care?.patch_outcome || r.booking_care?.reviewed_at || needsReview(r)) && (
      <div className="cr-decision">
        {r.booking_care?.patch_outcome && (
          <p style={{ margin: '0 0 8px', fontSize: 13 }}>
            <strong>Client’s patch-test outcome: </strong>
            {
              {
                no_reaction: 'No reaction after 48 hours',
                reaction: 'Reaction reported',
                not_done: 'Has not had a patch test',
                unsure: 'Unsure',
              }[r.booking_care?.patch_outcome]
            }
          </p>
        )}
        {r.booking_care?.reviewed_at ? (
          <p style={styles.consultDate}>Reviewed {dateLabel(r.booking_care?.reviewed_at)}</p>
        ) : needsReview(r) ? (
          <>
            <p>You decide whether treatment can go ahead.</p>
            <Button
              disabled={busy}
              variant="primary"
              style={{ marginTop: 10 }}
              onClick={() => markReviewed(r)}
            >
              Mark as reviewed
            </Button>
          </>
        ) : null}
      </div>
    );
  const answered = new Set(record?.responses?.map((r) => r.id));
  const forms = [...(record?.responses || []), ...(record?.requests || [])];
  const groups = [
    [
      forms.some((r) => r.id === responseId && needsReview(r)) ? 'Read before treatment' : 'Selected form',
      forms.filter((r) => r.id === responseId),
    ],
    ['Needs your review', forms.filter((r) => r.id !== responseId && needsReview(r))],
    [
      'Waiting for the client',
      forms.filter(
        (r) => r.id !== responseId && !needsReview(r) && !answered.has(r.id) && r.status === 'pending',
      ),
    ],
    [
      'Past forms',
      forms.filter(
        (r) => r.id !== responseId && !needsReview(r) && (answered.has(r.id) || r.status !== 'pending'),
      ),
    ],
  ];
  function formRow(r) {
    const submitted = answered.has(r.id);
    const status = submitted
      ? r.has_signature
        ? 'Signed'
        : 'No signature recorded'
      : r.status === 'answers_removed'
        ? 'Answers no longer held'
        : r.status === 'expired'
          ? 'Link expired'
          : 'Awaiting response';
    const date = submitted ? dateLabel(r.completed_at) : 'Requested ' + dateLabel(r.sent_at);
    return (
      <details key={r.id} className="cr-form" open={r.id === responseId || undefined}>
        <summary>
          <span>
            <strong>{r.form_name}</strong>
            <small>
              {status} · {date}
            </small>
          </span>
          <Icon name="chevron-down" size={17} />
        </summary>
        {submitted ? (
          <>
            {(r.worth_knowing || []).map((note, i) => (
              <p key={i} style={styles.worthKnowingNote}>
                {note}
              </p>
            ))}
            {!r.pairs?.length && <p>No answers recorded.</p>}
            {(r.pairs || [])
              .filter((p) => p.type !== 'signature')
              .map((pair) => (
                <div key={pair.field_id} style={styles.consultPair}>
                  <span style={styles.consultQuestion}>{pair.question}</span>
                  <span style={{ ...styles.consultAnswer, overflowWrap: 'anywhere' }}>
                    {pair.answered ? pair.answer : 'Not answered'}
                  </span>
                </div>
              ))}
            {r.consent_text && (
              <div style={styles.consultConsent}>
                <strong>Consent wording</strong>
                <p style={{ whiteSpace: 'pre-wrap' }}>{r.consent_text}</p>
              </div>
            )}
            {r.has_signature &&
              (signatures[r.id] ? (
                <img src={signatures[r.id]} alt="Client signature" style={styles.consultSignature} />
              ) : (
                <Button variant="quiet" onClick={() => loadSignature(r.id)}>
                  View signature
                </Button>
              ))}
            {signatureErrors[r.id] && <p role="alert">{signatureErrors[r.id]}</p>}

            {careNote(r)}
          </>
        ) : (
          <>
            {r.expires_at && (
              <p>
                Link {r.status === 'expired' ? 'expired' : 'expires'} {dateLabel(r.expires_at)}
              </p>
            )}
            {r.booking_care?.saved_at ? (
              drafts[r.id] ? (
                <div>
                  {drafts[r.id].pairs
                    ?.filter((p) => p.answered)
                    .map((pair) => (
                      <p key={pair.field_id} style={styles.consultAnswer}>
                        <strong>{pair.question}</strong>
                        <br />
                        {pair.answer}
                      </p>
                    ))}
                  {careNote(drafts[r.id])}
                </div>
              ) : (
                <Button variant="quiet" onClick={() => loadDraft(r.id)}>
                  Read saved answers
                </Button>
              )
            ) : (
              <p>{r.status === 'pending' ? 'No answers saved yet.' : 'No answers available.'}</p>
            )}
          </>
        )}
      </details>
    );
  }
  return (
    <section className="cr-record" aria-label="Client care records">
      <PrivateSection placeholder="Client care records hidden">
        {!responseId && (
          <div className="cr-shortcuts">
            <Button
              variant="secondary"
              onClick={() => navigate(`/patch-tests?clientId=${encodeURIComponent(clientId)}`)}
            >
              <Icon name="shield" size={17} />
              Patch tests
            </Button>
            <Button
              variant="secondary"
              onClick={() => navigate(`/photo-consent?clientId=${encodeURIComponent(clientId)}`)}
            >
              <Icon name="camera" size={17} />
              Photo consent
            </Button>
          </div>
        )}
        {error && (
          <div role="alert">
            <p>{error}</p>
            <Button disabled={busy} onClick={refresh}>
              Retry records
            </Button>
          </div>
        )}
        {notice && (
          <p role="status" style={styles.consultSendResult}>
            {notice}
          </p>
        )}
        {busy && !record && <p role="status">Loading consultation records…</p>}
        {record && !error && (
          <>
            {responseId && !groups[0][1].length && (
              <p role="status">This form is no longer in the client’s record.</p>
            )}
            {!responseId && !forms.length && <p style={styles.noHistory}>No submitted answers available.</p>}
            {(responseId ? groups.slice(0, 1) : groups.slice(1)).map(
              ([heading, items]) =>
                items.length > 0 && (
                  <section key={heading} className="cr-group">
                    <h3>{heading}</h3>
                    <div>{items.map(formRow)}</div>
                  </section>
                ),
            )}
            {!responseId && (
              <details className="cr-send">
                <summary>
                  <Icon name="plus" size={18} />
                  {templates.length ? 'Send a form' : 'Set up a form'}
                </summary>
                {!!templates.length && (
                  <>
                    <label
                      htmlFor={`consultation-template-${clientId}`}
                      style={{ display: 'block', marginBottom: 6 }}
                    >
                      Choose a form
                    </label>
                    <select
                      id={`consultation-template-${clientId}`}
                      value={formId}
                      onChange={(e) => setSelectedForm(e.target.value)}
                      style={{
                        width: '100%',
                        minHeight: 44,
                        padding: 10,
                        borderRadius: 10,
                        marginBottom: 8,
                        background: 'var(--bg-card)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-light)',
                      }}
                    >
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.is_default ? ' (default)' : ''}
                        </option>
                      ))}
                    </select>
                    <Button fullWidth disabled={busy || !formId || pending} onClick={send}>
                      {busy ? 'Working…' : pending ? 'Already awaiting a response' : 'Send form by text'}
                    </Button>
                  </>
                )}
                <Button
                  variant="quiet"
                  style={{ ...styles.consultLinkBtn, marginTop: 12, minHeight: 44 }}
                  onClick={() => navigate('/consultation-forms')}
                >
                  {templates.length ? 'Edit templates' : 'Create a form template'}
                </Button>
              </details>
            )}
          </>
        )}
      </PrivateSection>
    </section>
  );
}

const styles = {
  noHistory: { color: 'var(--text-secondary)', fontSize: 14 },
  consultDate: { fontSize: 12, color: 'var(--text-muted)' },
  worthKnowingNote: {
    fontSize: 14,
    color: '#92405e',
    lineHeight: 1.45,
    margin: '8px 0 0',
  },
  consultPair: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: '8px 0',
    borderBottom: '1px solid var(--bg)',
  },
  consultQuestion: { fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.4 },
  consultAnswer: {
    fontSize: 15,
    fontWeight: 500,
    lineHeight: 1.45,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  consultSignature: {
    marginTop: 6,
    maxWidth: '100%',
    height: 'auto',
    borderRadius: 10,
    border: '1px solid var(--border, #E8DDD4)',
    background: '#fff',
  },
  consultLinkBtn: {
    alignSelf: 'flex-start',
    minHeight: 44,
    padding: '0 2px',
    background: 'none',
    border: 'none',
    color: '#92405e',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  consultSendResult: { fontSize: 12, color: 'var(--text-muted)', margin: '8px 0 0', lineHeight: 1.45 },
  consultConsent: { fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.6, margin: '10px 0 0' },
};
