import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import VisitCheck, { VisitFacts } from './VisitCheck.jsx';
import { appointmentPath, needsTestRecord, visitTime as describe, recordPath } from '../lib/brief-care.js';
import Sheet from './vouchers/VoucherSheet.jsx';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';
import './vouchers/voucher-owner.css';

const target = ({ id, client, kind }) => ({ id, client, kind: kind === 'enquiry' ? kind : 'care' });
async function post(path, body, signal) {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) throw Error('Sign in again and reopen the brief.');
  const response = await fetch(API_BASE + '/api/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  const json = await response.json();
  if (!response.ok) throw Error(json.error || 'Couldn’t check this request.');
  return json;
}

function RecordTest({ row, onSave, busy, inline = false }) {
  const [test, setTest] = useState(row.tests.length === 1 ? row.tests[0].id : '');
  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fields = Object.fromEntries(new FormData(e.currentTarget));
        onSave(row, fields);
      }}
    >
      <label>
        Treatment
        <select name="treatment_id" required value={test} onChange={(e) => setTest(e.target.value)}>
          <option value="">Choose treatment</option>
          {row.tests.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Date applied
        <input
          name="test_date"
          type="date"
          required
          max={new Intl.DateTimeFormat('sv-SE', { timeZone: row.zone }).format(new Date())}
        />
      </label>
      <label>
        Time, if recorded
        <input name="test_time" type="time" />
      </label>
      <label>
        Recorded outcome
        <select name="result" defaultValue="">
          <option value="">No outcome recorded</option>
          <option value="pass">Pass</option>
          <option value="reaction">Reaction</option>
          <option value="fail">Fail</option>
        </select>
      </label>
      <label>
        Record reference, optional
        <input name="notes" maxLength={500} />
      </label>
      <label className="br-pick">
        <input type="checkbox" required />I checked the original record for this treatment.
      </label>
      <button className="br-save" type="submit" disabled={busy}>
        Save and check again
      </button>
    </form>
  );
  return inline ? (
    form
  ) : (
    <details className="br-record">
      <summary>Record a previous test</summary>
      {form}
    </details>
  );
}

function ReviewEntry({ row, name, many, children }) {
  const body = <section className="br-recipient">{children}</section>;
  if (!many)
    return (
      <>
        <h3>{name}</h3>
        {body}
      </>
    );
  const status =
    row.outcome ||
    (row.selected
      ? 'Selected'
      : !row.approval
        ? 'Check details'
        : row.purpose === 'patch'
          ? 'Patch test'
          : row.purpose === 'form'
            ? 'Form reminder'
            : 'Instagram reply');
  return (
    <details className="br-batch-item">
      <summary>
        <span>
          <strong>{name}</strong>
          {row.when && <small>{[describe(row.when), row.service].filter(Boolean).join(' · ')}</small>}
          <b>{status}</b>
        </span>
        <Icon name="chevron-down" size={18} />
      </summary>
      {body}
    </details>
  );
}

export default function BriefReview({ items, onClose, onChange }) {
  const go = useNavigate();
  const [rows, setRows] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [note, setNote] = useState('');
  const active = useRef(null),
    lock = useRef(false);
  const many = items.length > 1;
  const singleVisit = !many && items[0].kind !== 'enquiry';
  const [step, setStep] = useState('visit');
  const visit = rows[0];
  // The footer must never approve an unseen message.
  const composing = singleVisit && !!visit?.approval && !visit.outcome && step === 'email';
  const initial = async (signal) => {
    setError('');
    try {
      const result = await post('gap-offers/brief/preview', { items: items.map(target) }, signal);
      if (!Array.isArray(result.rows) || result.rows.length !== items.length)
        throw Error('Couldn’t check every selection.');
      if (signal.aborted) return;
      if (
        result.rows.some(
          (r, i) => r.id !== items[i].id || r.client !== items[i].client || r.kind !== target(items[i]).kind,
        )
      )
        throw Error('The selection changed.');
      const row = result.rows[0];
      const flagged = row.forms?.filter((f) => f.review) || [];
      // "Read answers" can open the exact submission after the live recheck.
      // If there are competing concerns, show the visit and let the artist choose.
      if (
        singleVisit &&
        items[0].reviewForm &&
        row.when &&
        !row.reviewTest &&
        !row.confirmation &&
        !['review', 'timing_review', 'needed', 'check_record'].includes(row.patch) &&
        flagged.length === 1 &&
        flagged[0].responseId
      ) {
        go(recordPath(row, flagged[0]));
        return;
      }
      setRows(result.rows.map((r) => ({ ...r, selected: !many && !!r.approval })));
    } catch {
      if (!signal.aborted) setError('Couldn’t check these details. Close and try again.');
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    initial(controller.signal);
    return () => controller.abort();
  }, [items]);
  const edit = (id, fields) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...fields } : r)));
  // Only a group has recipient checkboxes. A newly available single draft
  // must still be sendable with its explicit Send button after saving a test.
  const selected = rows.filter((r) => (!many || r.selected) && r.approval && !r.outcome);
  async function record(row, fields) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNote('');
    const signal = active.current.signal;
    let saved = false;
    try {
      await post(
        'appointments/patch-test-records',
        {
          ...fields,
          client_id: row.client,
          brief_visit: { id: row.id, when: row.when },
          evidence_checked: true,
        },
        signal,
      );
      saved = true;
      setStep('visit');
      onChange();
      edit(row.id, { approval: null, selected: false, tests: [], reason: 'Checking again…' });
      const data = await post('gap-offers/brief/preview', { items: [target(row)] }, signal);
      const refreshed = data.rows?.[0];
      if (
        !refreshed ||
        refreshed.id !== row.id ||
        refreshed.client !== row.client ||
        refreshed.kind !== 'care'
      )
        throw Error();
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...data.rows[0], selected: false } : r)));
      setNote('Record saved.');
    } catch (e) {
      if (saved) edit(row.id, { reason: 'Record saved. Reopen the check for the latest details.' });
      setError(saved ? 'Couldn’t refresh the check.' : e.message || 'Check the record before trying again.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function send() {
    if (lock.current || !selected.length || (singleVisit && !composing)) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNote('');
    const signal = active.current.signal;
    let accepted = 0;
    try {
      for (const row of selected) {
        if (signal.aborted) break;
        let result;
        try {
          result = await post(
            'gap-offers/brief/send',
            { ...target(row), approval: row.approval, text: row.text.trim() },
            signal,
          );
        } catch {
          result = null;
        }
        if (result?.status === 'accepted') accepted++;
        edit(row.id, {
          selected: false,
          outcome: result?.detail || 'Couldn’t confirm this attempt. Check Inbox before trying again.',
        });
      }
      setStep('visit');
      if (!singleVisit)
        setNote(accepted + ' of ' + selected.length + ' accepted by the provider. Check each result below.');
      onChange();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const title = many
    ? items[0].kind === 'enquiry'
      ? 'Review replies'
      : 'Check these visits'
    : items[0].kind === 'enquiry'
      ? 'Reply on Instagram'
      : step === 'record'
        ? 'Record a patch test'
        : step === 'email'
          ? 'Review email'
          : visit?.name || items[0].name || 'Appointment';
  const editor = (row) =>
    row.approval &&
    !row.outcome && (
      <>
        <label className="br-message">
          <strong>
            {row.purpose === 'patch'
              ? 'Ask about a test'
              : row.purpose === 'form'
                ? 'Form reminder'
                : 'Your reply'}
          </strong>
          {row.channel !== 'instagram' && <small>To {row.destination}</small>}
          <textarea
            rows={6}
            maxLength={700}
            disabled={busy}
            value={row.text}
            onChange={(e) => edit(row.id, { text: e.target.value })}
          />
        </label>
        {row.attachment && (
          <small>
            <Icon name="link" size={15} />
            {row.attachment} included
          </small>
        )}
        {many && (
          <label className="br-pick">
            <input
              type="checkbox"
              checked={!!row.selected}
              disabled={busy}
              onChange={(e) => edit(row.id, { selected: e.target.checked })}
            />
            Send to {row.name}
          </label>
        )}
      </>
    );
  return (
    <Sheet
      title={title}
      focusKey={step}
      onBack={singleVisit && step !== 'visit' ? () => setStep('visit') : undefined}
      onClose={onClose}
      busy={busy}
      footer={
        (!singleVisit || error || note || composing || visit?.outcome) && (
          <div className="br-foot">
            {error && <p role="alert">{error}</p>}
            {note && <p role="status">{note}</p>}
            {(singleVisit ? composing : rows.some((r) => r.approval && !r.outcome)) ? (
              <Button
                fullWidth
                disabled={busy || !selected.length || selected.some((r) => !r.text?.trim())}
                onClick={send}
              >
                {busy
                  ? 'Checking…'
                  : many
                    ? 'Send separately (' + selected.length + ')'
                    : items[0].kind === 'enquiry'
                      ? 'Send Instagram reply'
                      : 'Send email'}
              </Button>
            ) : singleVisit && !visit?.outcome && !error ? null : (
              <Button fullWidth variant="secondary" onClick={onClose} disabled={busy}>
                Done
              </Button>
            )}
          </div>
        )
      }
    >
      <div className="br-body">
        {!rows.length && !error && <p role="status">Checking the latest records…</p>}
        {many && rows.some((r) => r.approval) && (
          <p>Open a name to check the message and select them. Each person gets a separate message.</p>
        )}
        {singleVisit && visit && (
          <VisitCheck
            row={visit}
            step={step}
            setStep={setStep}
            busy={busy}
            editor={editor(visit)}
            recorder={<RecordTest inline row={visit} onSave={record} busy={busy} />}
          />
        )}
        {!singleVisit &&
          rows.map((row, i) => (
            <ReviewEntry key={row.id} row={row} name={row.name || items[i].name || 'Client'} many={many}>
              {!!row.context?.length && (
                <details>
                  <summary>Earlier messages</summary>
                  {row.context.map((m, j) => (
                    <p key={j}>
                      <strong>{m.from}</strong> · {m.text}
                    </p>
                  ))}
                </details>
              )}
              {row.excerpt && <blockquote>{row.excerpt}</blockquote>}
              {row.kind === 'care' && (
                <details className="vc-details">
                  <summary>
                    Visit details <Icon name="chevron-down" size={16} />
                  </summary>
                  <VisitFacts row={row} />
                </details>
              )}
              {row.readyAt && row.patch === 'waiting' && (
                <p>
                  Check again after{' '}
                  {new Date(row.readyAt).toLocaleString('en-GB', {
                    timeZone: row.zone,
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                  .
                </p>
              )}
              {row.outcome ? (
                <p className="br-reason" role="status">
                  {row.outcome}
                </p>
              ) : (
                <>
                  {row.reason && <p className="br-reason">{row.reason}</p>}
                  {needsTestRecord(row) && <RecordTest row={row} onSave={record} busy={busy} />}
                  {editor(row)}
                </>
              )}
              <div className="br-links">
                {row.kind === 'care' && row.when && (
                  <button type="button" disabled={busy} onClick={() => go(appointmentPath(row))}>
                    Open appointment
                  </button>
                )}
                {row.tests?.length > 0 &&
                  ['needed', 'check_record'].includes(row.patch) &&
                  !row.approval &&
                  !row.outcome && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        go('/inbox?client=' + encodeURIComponent(row.client), {
                          state: {
                            preparedDraft: {
                              clientId: row.client,
                              text:
                                'Hi, I’m checking the patch test record for your appointment on ' +
                                describe(row.when) +
                                '. If you’ve had one with us, could you let me know when? I’ll check what we need to do next.',
                            },
                          },
                        })
                      }
                    >
                      Draft a question in Inbox
                    </button>
                  )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => go('/inbox?client=' + encodeURIComponent(row.client))}
                >
                  Open conversation
                </button>
                {row.kind === 'care' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      go(
                        recordPath(
                          row,
                          row.forms?.find((f) => f.review),
                        ),
                      )
                    }
                  >
                    Full record
                  </button>
                )}
              </div>
            </ReviewEntry>
          ))}
      </div>
    </Sheet>
  );
}
