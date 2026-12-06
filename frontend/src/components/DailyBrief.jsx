import { lazy, Suspense, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { scheduleContentHandoff } from '../lib/content-navigation.js';
import Icon from './ui/Icon.jsx';
import './daily-brief.css';

const BriefReview = lazy(() => import('./BriefReview.jsx'));
const GapOffer = lazy(() => import('./GapOffer.jsx'));
const labels = {
  review: 'Check a recorded reaction',
  timing_review: 'Check the time between test and treatment',
  check_record: 'Check the patch-test record',
  forms: 'Consultation still open',
  confirmation: 'Check the booking confirmation',
  link: 'An Instagram client wants to link their record',
  setupReviews: 'Ask for Google reviews after visits',
};
const stamp = (value) =>
  new Date(value.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }) +
  ' · ' +
  value.slice(11, 16);
function Item({ item, onOffer, onReview, onDismiss, onOpenings }) {
  const go = useNavigate();
  const { kind, name, when, client, gap, matches, count } = item;
  const diary = when
    ? '/calendar/week?date=' + when.slice(0, 10) + '&view=day&appt=' + encodeURIComponent(item.id)
    : '/calendar/week';
  const thread = '/inbox?client=' + encodeURIComponent(client);
  const record = '/compliance?tab=records&clientId=' + encodeURIComponent(client);
  const button = (text, path, state) => (
    <button type="button" onClick={() => go(path, { state })}>
      {text}
    </button>
  );
  let title = labels[kind],
    detail = when ? [name, stamp(when)].filter(Boolean).join(' · ') : '',
    actions;
  switch (kind) {
    case 'trend': {
      const diff = item.current - item.previous;
      const days = item.days === 1 ? 'Day 1' : 'Days 1–' + item.days;
      return (
        <article className="db-trend">
          <strong>
            {item.month} ·{' '}
            {diff === 0
              ? 'Level with ' + item.previousMonth
              : Math.abs(diff) +
                (Math.abs(diff) === 1 ? ' visit' : ' visits') +
                (diff > 0 ? ' ahead of ' : ' behind ') +
                item.previousMonth}
          </strong>
          <p>
            {days} · {item.current} visits against {item.previous}
          </p>
          <details>
            <summary>What changed?</summary>
            {item.changes.length ? (
              item.changes.map((c, i) => (
                <div key={i}>
                  <span>{c.name}</span>
                  <b>
                    {c.previous} → {c.current}
                  </b>
                </div>
              ))
            ) : (
              <p>The treatment counts are the same.</p>
            )}
            <small>
              Confirmed, in progress and completed visits by diary date. Each counts once under its main
              treatment. Up to three changes shown.
            </small>
          </details>
          {onOpenings && (
            <div className="db-actions">
              <button type="button" onClick={onOpenings}>
                Find a gap to fill
              </button>
            </div>
          )}
        </article>
      );
    }
    case 'enquiry':
      title = name + ' · No reply in this chat';
      detail = item.excerpt;
      actions = (
        <>
          <button type="button" onClick={() => onReview([item])}>
            Review reply
          </button>
          {button('Open chat', thread)}
          <button type="button" onClick={() => onDismiss(item.id)}>
            Handled elsewhere
          </button>
        </>
      );
      break;
    case 'gap': {
      const top = matches[0];
      title =
        (item.cancellation ? 'After a cancellation · ' : '') +
        gap.dayLabel +
        ' · ' +
        gap.start +
        '–' +
        gap.end +
        ' is free';
      detail = top
        ? top.name +
          ' · ' +
          top.reason +
          (matches.length > 1
            ? ' · ' + (matches.length - 1) + ' more ' + (matches.length === 2 ? 'match' : 'matches')
            : '')
        : item.treatment +
          ' fits here' +
          (item.options > 1
            ? ' along with ' +
              (item.options - 1) +
              ' other ' +
              (item.options === 2 ? 'treatment' : 'treatments')
            : '') +
          '.';
      actions = (
        <>
          <button type="button" onClick={() => onOffer(gap)}>
            Choose clients
          </button>
          {!gap.manual && button('Draft a post', '/content', scheduleContentHandoff(gap))}
        </>
      );
      break;
    }
    case 'link':
      detail = 'Check the two profiles before linking them.';
      actions = button('Compare profiles', '/inbox?client=' + encodeURIComponent(item.thread), {
        reviewProfile: true,
      });
      break;
    case 'reviews':
      title = count + (count === 1 ? ' review request needs' : ' review requests need') + ' approval';
      actions = button('Check drafts', '/outbox');
      break;
    case 'setupReviews':
      detail =
        item.mode === 'link'
          ? 'Add your salon’s review link.'
          : 'Choose when to ask and who approves each request.';
      actions = button('Set up reviews', '/reviews');
      break;
    case 'receipts':
      title = count + (count === 1 ? ' card receipt needs' : ' card receipts need') + ' a booking check';
      actions = button('Check receipts', '/money?tab=ledger&receipts=1');
      break;
    case 'costs':
      title = count + (count === 1 ? ' regular cost is' : ' regular costs are') + ' past due';
      actions = button('Check expenses', '/money?tab=expenses');
      break;
    case 'confirmation':
      detail += ' · No send recorded';
      actions = button('Check diary', diary);
      break;
    default:
      if (kind === 'check_record' && name) {
        title = 'Check the patch test for ' + name;
        detail = stamp(when) + (item.forms ? ' · Check the test before chasing the form' : '');
        if (item.canArrange === false) detail += ' · Check timing today';
      }
      if (kind === 'forms') {
        title =
          { booked: 'Patch test booked', waiting: 'Waiting period in progress' }[item.patch] ||
          'Check the consultation for ' + (name || 'this visit');
        detail = [
          ['booked', 'waiting'].includes(item.patch) ? name : null,
          stamp(when),
          item.forms === 1 ? '1 form pending' : item.forms + ' forms pending',
        ]
          .filter(Boolean)
          .join(' · ');
      }
      if (item.followUp)
        detail +=
          item.followUp === 'accepted'
            ? ' · Email accepted, awaiting client'
            : ' · Check the last email attempt';
      if (item.confirmation) detail += ' · Check confirmation';
      actions = client ? (
        <>
          <button type="button" onClick={() => onReview([item])}>
            {!item.followUp && kind === 'forms' && ['ready', 'not_required'].includes(item.patch)
              ? 'Review reminder'
              : 'Check visit'}
          </button>
          {item.confirmation && button('Check diary', diary)}
          {kind !== 'check_record' && button('Client record', record)}
          {kind === 'check_record' && (
            <details className="db-care">
              <summary>More options</summary>
              <div>
                {button('Client record', record)}
                {button(
                  'Record a previous test',
                  '/patch-tests?clientId=' + encodeURIComponent(client) + '&log=1',
                )}
                {item.canArrange
                  ? button('Arrange a test', thread, {
                      patchDraft: { clientId: client, appointment: item.id },
                    })
                  : button('Check timing', diary)}
                {button('Ask the client', thread, {
                  preparedDraft: {
                    clientId: client,
                    text:
                      'Hi' +
                      (name ? ' ' + name : '') +
                      ', I’m checking the patch test for your appointment. Have you already had one with us for this treatment? If so, could you let me know when?',
                  },
                })}
              </div>
              <p>
                {item.canArrange
                  ? 'Arrange a test opens a draft with the client’s booking link.'
                  : 'Check the timing with the client before proceeding.'}
              </p>
            </details>
          )}
          {kind === 'timing_review' && button('Check diary', diary)}
        </>
      ) : (
        button('Client checks', '/compliance')
      );
  }
  return (
    <article>
      <strong>{title}</strong>
      {detail && <p>{detail}</p>}
      <div className="db-actions">{actions}</div>
    </article>
  );
}

// Unmount the whole view, including open offers, as soon as privacy is on.
export default function DailyBrief({ owner, onSummary }) {
  const { hidden } = useClientPrivacy();
  return !owner || hidden ? null : <Brief key={owner} owner={owner} onSummary={onSummary} />;
}

function Brief({ owner, onSummary }) {
  const [data, setData] = useState({}),
    [refresh, setRefresh] = useState(0),
    [group, setGroup] = useState(null),
    [limit, setLimit] = useState(1),
    [offer, setOffer] = useState(null),
    [review, setReview] = useState(null),
    [batch, setBatch] = useState(0),
    [dismissed, setDismissed] = useState(() => {
      try {
        return JSON.parse(sessionStorage.getItem('brief-done-' + owner)) || [];
      } catch {
        return [];
      }
    });
  const dismiss = (ids) => {
    setDismissed(ids);
    try {
      sessionStorage.setItem('brief-done-' + owner, JSON.stringify(ids.slice(-80)));
    } catch {}
  };
  const pick = (label) => {
    setGroup(label);
    setLimit(1);
    setBatch(0);
  };
  const reload = () => setRefresh((n) => n + 1);
  const go = useNavigate();
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', check);
    const interval = setInterval(check, 300000);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  useEffect(() => {
    let current = true;
    for (const path of ['brief', 'openings', 'opportunities']) {
      const field = path === 'brief' ? 'actions' : path === 'opportunities' ? 'enquiries' : 'openings';
      const save = (value) => {
        if (current) setData((prev) => ({ ...prev, [path]: value }));
      };
      readAuthenticatedJson({ auth: supabase.auth, url: API_BASE + '/api/gap-offers/' + path })
        .then((r) => save(Array.isArray(r?.[field]) ? r : null))
        .catch(() => save(null));
    }
    return () => {
      current = false;
    };
  }, [refresh]);
  useEffect(() => {
    if (!onSummary || !data.brief) return;
    const unanswered = (data.opportunities?.enquiries || []).filter(x=>!dismissed.includes(x.id));
    onSummary({ owner, urgent: data.brief.blocked72, count: data.brief.actions.length + unanswered.length });
    return () => onSummary(null);
  }, [owner, onSummary, data.brief, data.opportunities, dismissed]);
  const missing = [
    ...(data.brief?.missing || []),
    ...(data.opportunities?.missing || []),
    ...(data.opportunities === null ? ['Instagram and monthly visits'] : []),
    ...(data.brief === null ? ['client checks and requests'] : []),
    ...(data.openings === null ? ['diary openings'] : []),
  ];
  const busy = data.brief === undefined || data.openings === undefined || data.opportunities === undefined;
  const decisions = data.brief?.actions || [];
  const salon = new Set(['receipts', 'costs', 'setupReviews', 'reviews']);
  const enquiries = (data.opportunities?.enquiries || []).filter((x) => !dismissed.includes(x.id));
  const trend = data.opportunities?.trend;
  const care = decisions.filter(
    (x) =>
      x.client &&
      !x.followUp &&
      ['forms', 'check_record'].includes(x.kind) &&
      !['waiting', 'booked', 'review', 'timing_review'].includes(x.patch),
  );
  const groups = [
    ['Clients', decisions.filter((x) => !salon.has(x.kind))],
    ['Instagram', enquiries],
    ['Openings', data.openings?.openings || []],
    ['Salon', [...(trend ? [trend] : []), ...decisions.filter((x) => salon.has(x.kind))]],
  ].filter(([, items]) => items.length);
  const [selected, actions] = groups.find(([label]) => label === group) || groups[0] || ['', []];
  const candidates = selected === 'Clients' ? care : selected === 'Instagram' ? enquiries : [];
  const start = batch >= candidates.length ? 0 : batch;
  const reviewable = candidates.slice(start, start + 8);
  return (
    <section id="florrie-daily-brief" className="today-card daily-brief" aria-label="Today’s brief">
      <header>
        <span>
          <Icon name="sparkles" size={17} />
          Today’s brief
        </span>
        <button type="button" onClick={reload} aria-label="Refresh today’s brief">
          <Icon name="refresh" size={17} />
        </button>
      </header>
      {groups.length > 1 && (
        <div className="db-groups" role="group" aria-label="Choose part of the brief">
          {groups.map(([label, items]) => (
            <button
              type="button"
              key={label}
              aria-pressed={label === selected}
              onClick={() => {
                pick(label);
              }}
            >
              {label} <span>{items.length}</span>
            </button>
          ))}
        </div>
      )}
      {selected === 'Clients' && data.brief?.blocked72 > 0 && (
        <p className="db-due">
          {data.brief.blocked72} {data.brief.blocked72 === 1 ? 'check' : 'checks'} due within 72 hours
        </p>
      )}
      {dismissed.length > 0 && data.opportunities?.enquiries?.some((x) => dismissed.includes(x.id)) && (
        <button
          type="button"
          onClick={() => {
            dismiss([]);
            pick('Instagram');
          }}
        >
          Show handled enquiries
        </button>
      )}
      {candidates.length > 1 && (
        <div className="db-batch">
          <button type="button" onClick={() => setReview(reviewable)}>
            <Icon name="sparkles" size={16} />
            {selected === 'Clients' ? 'Review visits together' : 'Review replies together'} ·{' '}
            {candidates.length > 8 ? start + 1 + '–' + (start + reviewable.length) + ' of ' : ''}
            {candidates.length}
          </button>
          {candidates.length > 8 && (
            <button type="button" onClick={() => setBatch(start + 8 >= candidates.length ? 0 : start + 8)}>
              {start + 8 >= candidates.length ? 'First group' : 'Next group'}
            </button>
          )}
        </div>
      )}
      {!actions.length && (
        <p role="status">
          {busy
            ? 'Checking the week ahead…'
            : missing.length
              ? 'Part of your brief is unavailable.'
              : 'You’re up to date with these checks.'}
        </p>
      )}
      {actions.slice(0, limit).map((item, i) => (
        <Item
          key={item.id || item.thread || selected + i}
          item={item}
          onOffer={setOffer}
          onReview={setReview}
          onDismiss={(id) => dismiss([...dismissed, id])}
          onOpenings={data.openings?.openings?.length ? () => pick('Openings') : null}
        />
      ))}
      {!!missing.length && (
        <p role="status">
          Couldn’t check {missing.join(', ')}.{' '}
          <button type="button" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      <footer>
        {actions.length > 1 && (
          <button
            type="button"
            aria-expanded={limit > 1}
            onClick={() => setLimit(limit >= actions.length ? 1 : limit + 4)}
          >
            {limit >= actions.length ? 'Show less' : 'See ' + Math.min(4, actions.length - limit) + ' more'}{' '}
            <Icon name={limit >= actions.length ? 'chevron-up' : 'chevron-down'} size={14} />
          </button>
        )}
        <button type="button" onClick={() => go('/setup?check=1')}>
          Salon check <Icon name="arrow-right" size={14} />
        </button>
      </footer>
      {review && (
        <Suspense fallback={<p role="status">Opening review…</p>}>
          <BriefReview
            items={review}
            onChange={reload}
            onClose={() => {
              setReview(null);
              reload();
            }}
          />
        </Suspense>
      )}
      {offer && (
        <Suspense fallback={<p role="status">Opening the diary…</p>}>
          <GapOffer
            date={offer.date}
            initialGap={offer}
            returnTo="/today"
            onClose={() => {
              setOffer(null);
              reload();
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
