import { lazy, Suspense, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { scheduleContentHandoff } from '../lib/content-navigation.js';
import Icon from './ui/Icon.jsx';
import './daily-brief.css';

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
function Item({ item, onOffer }) {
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
    case 'gap': {
      const top = matches[0];
      title = gap.dayLabel + ' · ' + gap.start + '–' + gap.end + ' is free';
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
        detail = stamp(when) + (item.forms ? ' · Waiting for the form' : '');
      }
      actions = client ? (
        <>
          {button('Client record', record)}
          {kind === 'check_record' && (
            <details className="db-care">
              <summary>Next steps</summary>
              <div>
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
    [offer, setOffer] = useState(null);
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
    setData({});
    for (const path of ['brief', 'openings']) {
      const field = path === 'brief' ? 'actions' : 'openings';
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
    onSummary({ owner, urgent: data.brief.blocked72, count: data.brief.actions.length });
    return () => onSummary(null);
  }, [owner, onSummary, data.brief]);
  const missing = [
    ...(data.brief?.missing || []),
    ...(data.brief === null ? ['client checks and requests'] : []),
    ...(data.openings === null ? ['diary openings'] : []),
  ];
  const busy = data.brief === undefined || data.openings === undefined;
  const decisions = data.brief?.actions || [];
  const salon = new Set(['receipts', 'costs', 'setupReviews', 'reviews']);
  const groups = [
    ['Clients', decisions.filter((x) => !salon.has(x.kind))],
    ['Openings', data.openings?.openings || []],
    ['Salon', decisions.filter((x) => salon.has(x.kind))],
  ].filter(([, items]) => items.length);
  const [selected, actions] = groups.find(([label]) => label === group) || groups[0] || ['', []];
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
                setGroup(label);
                setLimit(1);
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
        <Item key={item.id || item.thread || selected + i} item={item} onOffer={setOffer} />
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
