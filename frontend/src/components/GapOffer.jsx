import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import Icon from './ui/Icon';
import { scheduleContentHandoff } from '../lib/content-navigation.js';
import Sheet from './vouchers/VoucherSheet';
import './vouchers/voucher-owner.css';
import './gap-offer.css';

const channels = { email: 'Email', whatsapp: 'WhatsApp', instagram: 'Instagram' };
const time = (gap) => ({ date: gap.date, start_time: gap.start, end_time: gap.end });
const label = (gap) =>
  new Date(gap.date + 'T12:00:00').toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });
const range = (gap) => gap.start + ' – ' + gap.end;
const count = (n) => n + ' client' + (n === 1 ? '' : 's');

async function request(action, body, signal) {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in again to see your diary.');
  const response = await fetch(API_BASE + '/api/gap-offers/' + action, {
    method: 'POST',
    signal: signal || AbortSignal.timeout(45000),
    headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Please try again.');
    error.skipped = [400, 401, 403, 409, 429].includes(response.status);
    throw error;
  }
  return result;
}

export default function GapOffer({ date, initialGap, onClose, returnTo }) {
  const navigate = useNavigate();
  const [start, setStart] = useState(date);
  const [gap, setGap] = useState(initialGap || null);
  const [step, setStep] = useState(initialGap ? 'people' : 'times');
  const [first, setFirst] = useState('');
  const [times, setTimes] = useState([]);
  const [info, setInfo] = useState(null);
  const [browse, setBrowse] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [rows, setRows] = useState([]);
  const [preview, setPreview] = useState(0);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const lock = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setSelected([]);
    setQuery('');
    setBrowse(false);
    setInfo(null);
    request(gap ? 'people' : 'times', gap ? time(gap) : { date: start }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (gap) {
          setInfo(data);
          setMessage(data.message);
        } else {
          setFirst(data.first);
          setTimes(data.gaps);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [gap, start, retry]);

  const people = info?.people || [];
  const search = query.trim().toLowerCase();
  const visible = people.filter((p) =>
    search ? p.name.toLowerCase().includes(search) : browse || p.reason || selected.includes(p.id),
  );
  const suggested = people.filter((p) => p.reason);
  const suggest = !search;
  const picks = suggest ? suggested : visible;
  const add = picks
    .filter((p) => !p.recentVisit && !p.alreadyBooked && !selected.includes(p.id))
    .slice(0, 20 - selected.length);
  const ready = rows.filter((r) => r.approval);
  const payload = () => {
    const seen = people.filter((p) => selected.includes(p.id) && p.recentVisit);
    return {
      ...time(gap),
      message: message.trim(),
      ids: selected,
      ...(seen.length ? { seenVisits: Object.fromEntries(seen.map((p) => [p.id, p.recentVisit])) } : {}),
    };
  };
  function toggle(id) {
    setSelected((old) =>
      old.includes(id) ? old.filter((v) => v !== id) : old.length < 20 ? [...old, id] : old,
    );
  }
  function back() {
    setError('');
    if (step === 'people') {
      setGap(null);
      setStep('times');
    } else setStep(step === 'review' ? 'message' : 'people');
  }
  async function review() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await request('review', payload());
      setRows(data.rows);
      setPreview(0);
      setStep('review');
    } catch (err) {
      setError(err.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function send() {
    if (lock.current || !ready.length) return;
    lock.current = true;
    setBusy(true);
    setResults([]);
    setStep('results');
    try {
      for (const row of ready) {
        if (!alive.current) break;
        let result;
        try {
          result = await request('send', { ...payload(), ids: [row.id], approval: row.approval });
        } catch (err) {
          result = err.skipped
            ? { status: 'skipped', detail: err.message }
            : {
                status: 'unknown',
                detail: 'Could not confirm. Check the diary and thread before trying again.',
              };
        }
        setResults((old) => [...old, { ...row, ...result }]);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const titles = {
    times: 'Offer a gap',
    people: 'Choose clients',
    message: 'Your message',
    review: 'Check your offer',
    results: busy ? 'Sending offers' : 'Offer summary',
  };
  const next = (text, action, disabled = false) => (
    <button className="gap-primary" disabled={disabled || busy} onClick={action}>
      {text}
    </button>
  );
  const blocked = rows.filter((r) => r.error);
  const skipped = blocked.map((r) => (
    <div className="gap-result" key={r.id}>
      <strong>{people.find((p) => p.id === r.id)?.name}</strong>
      <small>Skipped · {r.error}</small>
    </div>
  ));
  let footer;
  if (step === 'people' && people.length)
    footer = next(
      selected.length ? 'Write to ' + count(selected.length) : 'Select clients',
      () => setStep('message'),
      !selected.length,
    );
  if (step === 'message') footer = next(busy ? 'Checking…' : 'Review offer', review, !message.trim());
  if (step === 'review')
    footer = ready.length
      ? next('Send to ' + count(ready.length), send)
      : next('Change selection', () => setStep('people'));
  if (step === 'results')
    footer = next(busy ? 'Sending ' + results.length + ' of ' + ready.length : 'Done', onClose);
  return (
    <Sheet
      title={titles[step]}
      onClose={onClose}
      busy={busy}
      focusKey={step}
      footer={footer}
      onBack={step === 'times' || step === 'results' ? undefined : back}
    >
      <div className="gap-flow">
        {gap && (
          <div className="gap-summary">
            <Icon name="calendar" size={19} />
            <strong>{label(gap)}</strong>
            <span>{range(gap)}</span>
          </div>
        )}
        {step === 'times' && (
          <>
            <label className="gap-date">
              Week starting
              <input
                type="date"
                min={first}
                value={first && start < first ? first : start}
                onChange={(e) => {
                  if (e.target.value) setStart(e.target.value);
                }}
              />
            </label>
            {!loading && !error && !times.length && (
              <p>No openings fit a treatment this week. Try another date.</p>
            )}
            {!loading &&
              !error &&
              times.map((g, i) => (
                <div key={g.date + g.start}>
                  {times[i - 1]?.date !== g.date && <h3>{label(g)}</h3>}
                  <button
                    className="gap-slot"
                    onClick={() => {
                      setGap(g);
                      setStep('people');
                    }}
                  >
                    <strong>{range(g)}</strong>
                    <span>{g.duration_minutes} min</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                </div>
              ))}
            {!initialGap && (
              <button
                className="gap-link"
                onClick={() => navigate('/smart-schedule', { state: { calendarReturnTo: returnTo } })}
              >
                View full schedule
              </button>
            )}
          </>
        )}
        {loading && <p role="status">Checking {gap ? 'clients' : 'your diary'}…</p>}
        {step === 'people' && info && (
          <>
            {info.quiet && <p>Offers can go out between 8am and 9pm salon time.</p>}
            {(!people.length || info.quiet) && (
              <button
                className="gap-link"
                onClick={() => navigate('/content', { state: scheduleContentHandoff(gap) })}
              >
                Draft an availability post
              </button>
            )}
            {!!people.length && (
              <>
                <input
                  type="search"
                  className="gap-input"
                  aria-label="Search clients"
                  placeholder="Search clients"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <div className="gap-tools">
                  {add.length > 0 && (
                    <button
                      className="gap-link"
                      onClick={() => setSelected([...selected, ...add.map((p) => p.id)])}
                    >
                      Select {add.length}{' '}
                      {suggest ? 'suggested' : add.length === visible.length ? 'shown' : 'more'}
                    </button>
                  )}
                  {selected.length > 0 && (
                    <button className="gap-link" onClick={() => setSelected([])}>
                      Clear selection
                    </button>
                  )}
                </div>
                {suggest && !suggested.length && (
                  <small>
                    {info.suggestionsUnavailable
                      ? 'Couldn’t check booking patterns. Choose clients by name.'
                      : 'No clear matches for this time. Choose clients by name.'}
                  </small>
                )}
                <small>These clients agreed to offers and last-minute openings. Choose up to 20.</small>
              </>
            )}
            {!visible.length && (search || !people.length) && (
              <p>
                {query
                  ? 'No matching names.'
                  : 'No one to message right now. Florrie checks who agreed to offers, how to reach them and when you last contacted them.'}
              </p>
            )}
            {visible.map((p, i) => (
              <div key={p.id}>
                {(!i || !!visible[i - 1].reason !== !!p.reason) && (
                  <h3>{p.reason ? 'Best matches for this gap' : 'Other clients'}</h3>
                )}
                <label className="gap-person">
                  <input
                    type="checkbox"
                    checked={selected.includes(p.id)}
                    disabled={selected.length === 20 && !selected.includes(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                  <span>
                    <strong>{p.name}</strong>
                    {p.reason && <small>{p.reason}</small>}
                    {p.recentVisit && <small>{p.recentVisit}</small>}
                    {p.alreadyBooked && <small>Already has an appointment</small>}
                  </span>
                  <small>{channels[p.channel]}</small>
                </label>
              </div>
            ))}
            {!search && people.length > suggested.length && (
              <button className="gap-link" aria-expanded={browse} onClick={() => setBrowse(!browse)}>
                {browse ? 'Hide other clients' : 'Browse other clients'}
              </button>
            )}
          </>
        )}
        {step === 'message' && (
          <>
            <p>Each person gets a private message with their name.</p>
            <label>
              Message
              <textarea
                className="gap-input"
                rows={5}
                maxLength={450}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            <small>Added to each message</small>
            <p>{info.booking}</p>
            <p>{info.business}</p>
          </>
        )}
        {step === 'review' && (
          <>
            {ready.length > 0 && (
              <>
                <p>Send separately to {count(ready.length)}. The time stays open until someone books.</p>
                <label>
                  Preview for
                  <span className="gap-preview-choice">
                    <select
                      className="gap-input"
                      value={preview}
                      onChange={(e) => setPreview(Number(e.target.value))}
                    >
                      {ready.map((r, i) => (
                        <option key={r.id} value={i}>
                          {r.name} · {channels[r.channel]}
                        </option>
                      ))}
                    </select>
                    <Icon name="chevron-down" size={18} />
                  </span>
                </label>
                <div className="gap-preview">
                  {ready[preview].body}
                  <small>{ready[preview].footer}</small>
                </div>
                <h3>Sending to</h3>
                {ready.map((r) => (
                  <div className="gap-recipient" key={r.id}>
                    <span>
                      {r.name}
                      {r.recentVisit && <small>{r.recentVisit}</small>}
                    </span>
                    <small>{channels[r.channel]}</small>
                  </div>
                ))}
              </>
            )}
            {!!blocked.length && (
              <>
                <h3>Cannot send to {blocked.length}</h3>
                {skipped}
              </>
            )}
          </>
        )}
        {step === 'results' && (
          <div aria-live="polite">
            <h3>{results.filter((r) => r.status === 'sent').length} sent</h3>
            {results.map((r) => (
              <div className="gap-result" key={r.id}>
                <strong>{r.name}</strong>
                <small>{r.detail}</small>
              </div>
            ))}
            {skipped}
          </div>
        )}
        {error && (
          <div role="alert">
            <p>{error}</p>
            {['times', 'people'].includes(step) && (
              <button className="gap-link" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
