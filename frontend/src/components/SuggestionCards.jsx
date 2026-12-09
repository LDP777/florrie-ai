import { PrivateAmount, PrivateSection, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { API_BASE } from '../lib/config.js';
import Icon, { iconName } from './ui/Icon';
import Button from './ui/Button.jsx';

const BriefReview = lazy(() => import('./BriefReview.jsx'));

async function api(path, body) {
  return readAuthenticatedJson({
    auth: supabase.auth,
    url: `${API_BASE}${path}`,
    ...(body
      ? {
          request: async (url, options) => {
            const response = await fetch(url, {
              ...options,
              method: 'POST',
              headers: { ...options.headers, 'Content-Type': 'application/json' },
              signal: AbortSignal.timeout(35000),
              body: JSON.stringify(body),
            });
            const data = await response.json();
            if (!response.ok && response.status !== 401)
              throw new Error(data.error || 'Could not finish this check. Please try again.');
            return { ok: response.ok, status: response.status, data };
          },
        }
      : {}),
  });
}

// Earlier servers provide a person and an action but no short headline.
function headline(card) {
  if (card.headline || card.title) return card.headline || card.title;
  if (card.person) {
    switch (card.type) {
      case 'lead':
        return `Reply to ${card.person}`;
      case 'patch_test':
        return `Check ${card.person}’s visit`;
      case 'set_price':
        return `Add a price for ${card.person}`;
      case 'money':
        return `Check ${card.person}’s payment`;
      case 'lapsed_regular':
        return `Invite ${card.person} back`;
    }
  }
  return card.action_label || card.summary || 'Review suggestion';
}

function ThoughtRow({ card, expanded, toggle, busy, choose, prepare, open, reviewVisit, failure, children }) {
  const panel = useId();
  const label = headline(card);
  const detail = card.detail || card.summary;
  const care = card.type === 'patch_test' && card.action?.kind === 'care_day';
  const facts = (card.evidence?.facts || [card.evidence?.label]).filter(Boolean);
  const source = card.evidence?.link_to || card.link_to;
  const primary = care
    ? card.visit
      ? 'Check this visit'
      : 'Open appointment'
    : card.action?.kind === 'thread_draft'
      ? 'Open conversation'
      : card.action_label || 'Review suggestion';

  function proceed() {
    if (care && card.visit) reviewVisit([card.visit]);
    else if (care) open(card.link_to, card.link_state);
    else prepare(card);
  }

  return (
    <article className="fl-thought" data-kind={card.type}>
      <h3>
        <button
          type="button"
          className="fl-thought-toggle"
          aria-expanded={expanded}
          aria-controls={panel}
          onClick={toggle}
          disabled={!!busy}
        >
          <span className="fl-thought-icon">
            <Icon name={iconName(card.icon)} size={17} strokeWidth={1.8} />
          </span>
          <span className="fl-thought-label">{label}</span>
          {card.time_label && <span className="fl-thought-time">{card.time_label}</span>}
          <Icon name="chevron-down" size={16} className="fl-thought-chevron" />
        </button>
      </h3>
      <div id={panel} hidden={!expanded} className="fl-thought-panel">
        {expanded && failure && (
          <p role="alert" className="fl-thought-error">
            {failure}
          </p>
        )}
        {expanded &&
          (children || (
            <>
              {detail && detail !== label && <p className="fl-thought-summary">{detail}</p>}
              <div className="fl-thought-actions">
                <Button size="sm" disabled={!!busy} onClick={proceed}>
                  {busy === card.id ? 'Checking…' : primary}
                </Button>
                <details className="fl-thought-later">
                  <summary>Not now</summary>
                  <button type="button" disabled={!!busy} onClick={() => choose(card, 'later')}>
                    Remind me in 4 hours
                  </button>
                  <button type="button" disabled={!!busy} onClick={() => choose(card, 'not_useful')}>
                    Not useful this week
                  </button>
                  {card.type === 'holiday_habit' && (
                    <button type="button" disabled={!!busy} onClick={() => choose(card, 'keep_open')}>
                      Leave this day as it is
                    </button>
                  )}
                </details>
              </div>
              {(card.consideration || facts.length > 0 || source || care) && (
                <details className="fl-thought-evidence">
                  <summary>
                    Why this came up <Icon name="chevron-down" size={14} />
                  </summary>
                  {card.consideration && <p>{card.consideration}</p>}
                  {facts.length > 0 && (
                    <ul>
                      {facts.map((fact, i) => (
                        <li key={i}>{fact}</li>
                      ))}
                    </ul>
                  )}
                  {card.confidence && <p className="fl-thoughts-meta">{card.confidence}</p>}
                  {source && (
                    <button
                      type="button"
                      className="fl-thoughts-link"
                      onClick={() => open(source, card.evidence?.link_state || card.link_state)}
                    >
                      View the source <Icon name="arrow-up-right" size={13} />
                    </button>
                  )}
                  {care && !card.dayPlanInBrief && (
                    <button
                      type="button"
                      className="fl-thoughts-link"
                      disabled={!!busy}
                      onClick={() => prepare(card)}
                    >
                      Plan the whole day
                    </button>
                  )}
                </details>
              )}
            </>
          ))}
      </div>
    </article>
  );
}

export default function SuggestionCards({ showEmpty = false }) {
  const { hidden } = useClientPrivacy();
  // Unmount the whole disclosure, including any visit sheet or pending handoff.
  if (hidden) return showEmpty ? <PrivateSection placeholder="Suggestions hidden" /> : null;
  return <Suggestions showEmpty={showEmpty} />;
}

export function useThoughtFeed({ today = false, enabled = true } = {}) {
  const polls = useRef(0),
    generation = useRef(0);
  const [state, setState] = useState({ status: 'loading', cards: [] });
  const [revision, setRevision] = useState({ n: 0, fresh: false });
  const refresh = (fresh = true) => setRevision((v) => ({ n: v.n + 1, fresh }));
  useEffect(() => {
    if (!enabled) return;
    let timer;
    const visible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        timer = setTimeout(() => {
          polls.current = 0;
          refresh();
        }, 250);
      }
    };
    for (const event of ['focus', 'online', 'florrie:refresh-counts'])
      window.addEventListener(event, visible);
    document.addEventListener('visibilitychange', visible);
    const interval = setInterval(visible, 60000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
      for (const event of ['focus', 'online', 'florrie:refresh-counts'])
        window.removeEventListener(event, visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) {
      setState({ status: 'loading', cards: [] });
      return;
    }
    const read = ++generation.current;
    let cancelled = false,
      timer;
    const params = new URLSearchParams();
    if (today) params.set('surface', 'today');
    if (revision.fresh) params.set('fresh', '1');
    api('/api/florrie-thinks' + (params.size ? '?' + params : ''))
      .then((json) => {
        if (cancelled || read !== generation.current) return;
        setState({
          status: 'ready',
          cards: Array.isArray(json.cards) ? json.cards : [],
          partial: json.partial,
          checked: json.checked_at,
          thinking: json.thinking,
        });
        if (json.thinking && polls.current++ < 20) timer = setTimeout(() => refresh(false), 3000);
      })
      .catch(() => {
        if (!cancelled && read === generation.current)
          setState((s) => (today ? { cards: [], status: 'error' } : { ...s, status: 'error' }));
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [revision, enabled, today]);
  function remove(id) {
    generation.current++;
    setState((s) => ({ ...s, cards: s.cards.filter((c) => c.id !== id) }));
    refresh();
  }
  return { state, refresh, remove };
}

function Suggestions({ showEmpty }) {
  const feed = useThoughtFeed();
  return <ThoughtControls feed={feed} showEmpty={showEmpty} heading="Priorities and ideas" />;
}

// Both surfaces use exactly the same checked previews, dismissals and confirmations.
// A brief supplies its own layout and can reuse just the action for a matched record.
export function ThoughtControls({
  feed,
  showEmpty = false,
  children,
  onChange,
  quiet = false,
  heading = 'Florrie thinks',
}) {
  const { state, refresh, remove } = feed;
  const [expanded, setExpanded] = useState(null);
  const [visit, setVisit] = useState(null);
  const headingRef = useRef(null),
    triggerRef = useRef(null);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(null),
    [failure, setFailure] = useState(null);
  const [prepared, setPrepared] = useState(null),
    [completed, setCompleted] = useState(null);
  const alive = useRef(true),
    resultRef = useRef(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!prepared && !completed) return;
    resultRef.current?.focus({ preventScroll: true });
    resultRef.current?.scrollIntoView({ block: 'nearest' });
  }, [prepared, completed]);
  useEffect(() => {
    if (expanded && !state.cards.some((card) => card.id === expanded)) {
      setExpanded(null);
      setPrepared(null);
    }
  }, [state.cards, expanded]);
  async function choose(card, choice) {
    if (busy) return;
    setBusy(card.id);
    setFailure(null);
    try {
      await api('/api/suggestions/respond', {
        suggestion_id: card.id,
        suggestion_type: card.type,
        suggestion_payload: { key: card.id },
        response: 'dismissed',
        choice,
      });
      if (!alive.current) return;
      remove(card.id);
      if (prepared?.id === card.id) setPrepared(null);
    } catch (e) {
      if (alive.current) setFailure(e.message || 'Could not save your choice. Please try again.');
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  async function prepare(card) {
    if (busy) return;
    if (card.action?.kind === 'navigate') {
      open(card.link_to, card.link_state);
      return;
    }
    setBusy(card.id);
    setFailure(null);
    setPrepared(null);
    setCompleted(null);
    try {
      const result = await api('/api/florrie-thinks/prepare', { id: card.id });
      if (!alive.current) return;
      // Use the freshly checked destination. Opening a conversation only fills its editor.
      if (result.kind === 'source' && result.link_to) return open(result.link_to, result.link_state);
      if (card.action?.kind === 'thread_draft' && result.kind === 'drafts' && result.link_to) {
        const draft = result.drafts?.[0];
        return open(
          result.link_to,
          draft ? { preparedDraft: { clientId: draft.client_id, text: draft.text } } : undefined,
        );
      }
      setPrepared(result);
    } catch (e) {
      if (alive.current) {
        setFailure(e.message || 'Could not check this suggestion. Please refresh.');
        refresh();
      }
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  async function confirm() {
    if (busy || !prepared?.confirmation_token) return;
    setBusy('confirm');
    setFailure(null);
    try {
      const result = await api('/api/florrie-thinks/confirm', {
        confirmation_token: prepared.confirmation_token,
      });
      if (!alive.current) return;
      setCompleted(result);
      setPrepared(null);
      refresh();
      onChange?.();
      window.dispatchEvent(new Event('florrie:refresh-counts'));
    } catch (e) {
      if (alive.current)
        setFailure(e.message || 'Could not confirm the change. Check the diary before trying again.');
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  const open = (path, linkState) => {
    navigate(path, linkState ? { state: linkState } : undefined);
  };
  function toggle(id, button) {
    if (busy) return;
    setFailure(null);
    setPrepared(null);
    triggerRef.current = button;
    setExpanded(expanded === id ? null : id);
    // Make room for the floating controls when switching away from a tall row.
    requestAnimationFrame(() => {
      if (button.isConnected) button.closest('article')?.scrollIntoView({ block: 'nearest' });
    });
  }
  const closePreview = () => {
    setPrepared(null);
    setFailure(null);
    (triggerRef.current?.isConnected
      ? triggerRef.current
      : headingRef.current?.querySelector('[aria-expanded="true"]')
    )?.focus({ preventScroll: true });
  };
  const preview = (card) =>
    prepared?.id === card.id && (
      <div ref={resultRef} className="fl-thought-prepared" tabIndex={-1}>
        <div className="fl-thoughts-heading">
          <span className="fl-thought-kicker">Ready for you to review</span>
          <button
            className="fl-thought-close"
            aria-label="Close suggestion preview"
            disabled={!!busy}
            onClick={closePreview}
          >
            <Icon name="x" size={20} />
          </button>
        </div>
        {prepared.title && prepared.title !== headline(card) && <h4>{prepared.title}</h4>}
        {prepared.kind === 'protect_time' && (
          <>
            <p>{prepared.preview}</p>
            {prepared.confirmation_token && (
              <Button disabled={!!busy} onClick={confirm}>
                {busy === 'confirm'
                  ? 'Confirming…'
                  : prepared.start_time
                    ? 'Protect this time'
                    : 'Keep this day off'}
              </Button>
            )}
            <button className="fl-thoughts-link" onClick={() => open(prepared.link_to)}>
              Check the diary
            </button>
          </>
        )}
        {prepared.kind === 'task' && (
          <PreparedTask task={prepared.task} onAsk={(prompt) => open('/voice', { prompt })} />
        )}
        {prepared.kind === 'drafts' && (
          <>
            {prepared.note && <p>{prepared.note}</p>}
            {prepared.drafts.map((d) => (
              <div className="fl-thought-draft" key={d.client_id}>
                <span className="fl-thought-kicker">{d.client_name} · Draft, not sent</span>
                <p>{d.text}</p>
                <Button
                  variant="secondary"
                  onClick={() =>
                    open(`/inbox?client=${encodeURIComponent(d.client_id)}`, {
                      preparedDraft: { clientId: d.client_id, text: d.text },
                    })
                  }
                >
                  Review in the conversation
                </Button>
              </div>
            ))}
            <p className="fl-thoughts-meta">
              Check the wording and the client’s contact preferences before sending.
            </p>
          </>
        )}
        {prepared.kind === 'source' && <p>{prepared.summary}</p>}
        {prepared.kind !== 'protect_time' && prepared.link_to && (
          <button className="fl-thoughts-link" onClick={() => open(prepared.link_to, prepared.link_state)}>
            View the original record
          </button>
        )}
      </div>
    );
  const row = (card) => (
    <ThoughtRow
      key={card.id}
      card={card}
      expanded={expanded === card.id}
      failure={failure}
      toggle={(e) => toggle(card.id, e.currentTarget)}
      busy={busy}
      choose={choose}
      prepare={prepare}
      open={open}
      reviewVisit={setVisit}
    >
      {preview(card)}
    </ThoughtRow>
  );
  const receipt = completed && (
    <div className="fl-thought-prepared" ref={resultRef} tabIndex={-1}>
      <p role="status">{completed.message}</p>
      <Button variant="secondary" onClick={() => open(completed.link_to)}>
        See it in my calendar
      </Button>
      <button className="fl-thoughts-link" onClick={() => setCompleted(null)}>
        Done
      </button>
    </div>
  );
  const visitSheet = visit && (
    <Suspense fallback={<p role="status">Checking this visit…</p>}>
      <BriefReview
        items={visit}
        onClose={() => setVisit(null)}
        onChange={() => {
          refresh();
          onChange?.();
        }}
      />
    </Suspense>
  );
  function run(card) {
    if (busy) return;
    setExpanded(card.id);
    prepare(card);
  }
  const errorFor = (card) =>
    expanded === card.id && failure ? (
      <p role="alert" className="fl-thought-error">
        {failure}
      </p>
    ) : null;
  function plan(card) {
    return (
      <div className="db-plan">
        <button
          type="button"
          className="fl-thoughts-link"
          disabled={!!busy}
          onClick={(event) => {
            triggerRef.current = event.currentTarget;
            prepared?.id === card.id ? closePreview() : run(card);
          }}
          aria-expanded={prepared?.id === card.id}
        >
          <Icon name="sparkles" size={14} />
          {busy === card.id ? 'Checking…' : card.planLabel}
        </button>
        {errorFor(card)}
        {prepared?.id === card.id && card.type === 'busy_day' && <p>{card.summary}</p>}
        {preview(card)}
      </div>
    );
  }
  if (children)
    return (
      <>
        {children({ row, plan, run, busy, receipt, errorFor })}
        {visitSheet}
      </>
    );
  if (quiet && !state.cards.length && !completed && !failure) return null;
  if (state.status === 'loading')
    return (
      <section className="fl-thoughts" aria-busy="true">
        <h2>{heading}</h2>
        <p className="fl-thoughts-meta">Checking your day…</p>
      </section>
    );
  if (
    !state.cards.length &&
    !state.partial &&
    !showEmpty &&
    state.status !== 'error' &&
    !completed &&
    !failure
  )
    return null;
  return (
    <section className="fl-thoughts" aria-label={heading} ref={headingRef}>
      <div className="fl-thoughts-heading">
        <h2>
          <Icon name="sparkles" size={18} />
          {heading}
        </h2>
        {state.checked && (
          <span className="fl-thoughts-meta">
            <span className="fl-thought-checked">Checked </span>
            {new Date(state.checked).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>
      {!quiet && (state.partial || state.status === 'error') && (
        <p role="status" className="fl-thoughts-meta">
          Some suggestions are unavailable.{' '}
          <button className="fl-thoughts-link" onClick={() => refresh()}>
            Check again
          </button>
        </p>
      )}
      {!state.cards.length && !completed && !state.partial && state.status === 'ready' && (
        <p className="fl-thoughts-meta">No new suggestions from the records checked.</p>
      )}
      {receipt}
      <div className="fl-thoughts-list">{state.cards.map(row)}</div>
      {!quiet && state.thinking && (
        <p className="fl-thoughts-meta" role="status">
          Checking for more ideas…
        </p>
      )}
      {failure && !expanded && (
        <p role="alert" className="fl-thought-error">
          {failure}
        </p>
      )}
      {visitSheet}
    </section>
  );
}

function PreparedTask({ task, onAsk }) {
  return (
    <div>
      <p>{task.intro}</p>
      <div className="fl-thought-facts">
        {task.cards?.map((c, i) => (
          <div key={i}>
            <span>{c.label}</span>
            <strong>
              <PrivateAmount>{c.value}</PrivateAmount>
            </strong>
            {c.detail && <small>{c.detail}</small>}
          </div>
        ))}
      </div>
      {task.items?.map((item, i) => (
        <div className="fl-thought-result-item" key={i}>
          <strong>{item.label}</strong>
          <span>{item.value}</span>
          <p>{item.detail}</p>
        </div>
      ))}
      {task.suggestion && <p className="fl-thought-consideration">{task.suggestion}</p>}
      {task.draft && (
        <div className="fl-thought-draft">
          <span className="fl-thought-kicker">Draft, not sent</span>
          <p>{task.draft}</p>
        </div>
      )}
      <details className="fl-thought-evidence">
        <summary>Sources & things to check</summary>
        <ul>
          {task.limits?.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </details>
      {task.next_prompt && (
        <Button variant="secondary" onClick={() => onAsk(task.next_prompt)}>
          {task.next_label || 'Continue with Florrie'}
        </Button>
      )}
    </div>
  );
}
