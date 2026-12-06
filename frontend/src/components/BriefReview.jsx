import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import Sheet from './vouchers/VoucherSheet.jsx';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';
import './vouchers/voucher-owner.css';

const target = ({ id, client, kind }) => ({ id, client, kind: kind === 'enquiry' ? kind : 'care' });
const describe = (when) =>
  new Date(when.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }) +
  ' · ' +
  when.slice(11, 16);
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

function RecordTest({ row, onSave, busy }) {
  const [test, setTest] = useState(row.tests.length === 1 ? row.tests[0].id : '');
  return (
    <details className="br-record">
      <summary>Record a previous test</summary>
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
  const initial = async (signal) => {
    setError('');
    try {
      const result = await post('gap-offers/brief/preview', { items: items.map(target) }, signal);
      if (!Array.isArray(result.rows) || result.rows.length !== items.length)
        throw Error('Couldn’t check every selection.');
      if (!signal.aborted) setRows(result.rows.map((r) => ({ ...r, selected: !many && !!r.approval })));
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
      onChange();
      edit(row.id, { approval: null, selected: false, tests: [], reason: 'Checking again…' });
      const data = await post('gap-offers/brief/preview', { items: [target(row)] }, signal);
      if (!data.rows?.[0]) throw Error();
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...data.rows[0], selected: false } : r)));
      setNote(
        data.rows[0].approval ? 'Record saved. Review the new message before sending.' : 'Record saved.',
      );
    } catch (e) {
      if (saved) edit(row.id, { reason: 'Record saved. Reopen the check for the latest details.' });
      setError(saved ? 'Couldn’t refresh the check.' : e.message || 'Check the record before trying again.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function send() {
    if (lock.current || !selected.length) return;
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
      : 'Check this visit';
  return (
    <Sheet
      title={title}
      onClose={onClose}
      busy={busy}
      footer={
        <div className="br-foot">
          {error && <p role="alert">{error}</p>}
          {note && <p role="status">{note}</p>}
          {rows.some((r) => r.approval && !r.outcome) ? (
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
          ) : (
            <Button fullWidth variant="secondary" onClick={onClose} disabled={busy}>
              Done
            </Button>
          )}
        </div>
      }
    >
      <div className="br-body">
        {!rows.length && !error && <p role="status">Checking the latest records…</p>}
        {many && rows.some((r) => r.approval) && (
          <p>Choose who to contact. Each person gets their own message.</p>
        )}
        {rows.map((row, i) => (
          <section key={row.id} className="br-recipient">
            <h3>{row.name || items[i].name || 'Client'}</h3>
            {row.when && (
              <p>
                {describe(row.when)}
                {row.service ? ' · ' + row.service : ''}
              </p>
            )}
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
            {row.tests?.map((t) => (
              <p key={t.id}>
                <strong>{t.name}</strong> ·{' '}
                {t.date
                  ? 'Record dated ' +
                    new Date(t.date.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      timeZone: 'UTC',
                    }) +
                    (t.result ? ' · ' + t.result : '')
                  : 'Check previous records'}
              </p>
            ))}
            {row.forms?.map((f, j) => (
              <p key={j}>
                {f.name} · {f.status === 'received' ? 'Received' : 'Pending'}
              </p>
            ))}
            {row.phone && <small>{row.phone}</small>}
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
                {!!row.tests?.length && ['needed', 'check_record'].includes(row.patch) && (
                  <RecordTest row={row} onSave={record} busy={busy} />
                )}
                {row.approval && (
                  <>
                    <label className="br-message">
                      {row.purpose === 'patch'
                        ? 'Ask about a test'
                        : row.purpose === 'form'
                          ? 'Form reminder'
                          : 'Your reply'}
                      {row.channel !== 'instagram' ? ' · ' + row.destination : ''}
                      <textarea
                        rows={5}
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
                )}
              </>
            )}
            <div className="br-links">
              {row.kind === 'care' && row.when && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    go(
                      '/calendar/week?date=' +
                        row.when.slice(0, 10) +
                        '&view=day&appt=' +
                        encodeURIComponent(row.id),
                    )
                  }
                >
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
                  onClick={() => go('/compliance?tab=records&clientId=' + encodeURIComponent(row.client))}
                >
                  Full record
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
    </Sheet>
  );
}
