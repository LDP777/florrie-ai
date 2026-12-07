import { Fragment, lazy, Suspense, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { scheduleContentHandoff } from '../lib/content-navigation.js';
import Icon from './ui/Icon.jsx';
import { visitTime as stamp, appointmentPath, taskFor, sortTasks } from '../lib/brief-care.js';
import './daily-brief.css';

const BriefReview = lazy(() => import('./BriefReview.jsx'));
const GapOffer = lazy(() => import('./GapOffer.jsx'));
const labels = {
  setupReviews: 'Ask for Google reviews after visits',
};
function Item({ item, onOffer, onReview, onDismiss, onOpenings }) {
  const go = useNavigate();
  const { kind, name, when, client, gap, matches, count } = item;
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
          {button('Open chat', '/inbox?client=' + encodeURIComponent(client))}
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
      return (
        <button
          type="button"
          className="db-task"
          onClick={() =>
            go('/inbox?client=' + encodeURIComponent(item.thread), { state: { reviewProfile: true } })
          }
        >
          <span className="db-symbol">
            <Icon name="message" size={20} />
          </span>
          <span>
            <strong>Compare profiles</strong>
            <small>Someone on Instagram wants to link their record</small>
          </span>
          <Icon name="chevron-right" size={17} />
        </button>
      );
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
    default: {
      const task = taskFor(item);
      const open = () => {
        if (kind === 'confirmation') go(appointmentPath(item));
        else if (client) onReview([item]);
        else go('/compliance');
      };
      return (
        <button type="button" className="db-task" onClick={open}>
          <span className="db-symbol" data-waiting={task.waiting}>
            <Icon name={task.icon} size={20} />
          </span>
          <span>
            <strong>{task.title}</strong>
            <small>{[stamp(when), item.service].filter(Boolean).join(' · ')}</small>
          </span>
          <Icon name="chevron-right" size={17} />
        </button>
      );
    }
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
    [expanded, setExpanded] = useState(false),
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
    setExpanded(false);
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
    const unanswered = (data.opportunities?.enquiries || []).filter((x) => !dismissed.includes(x.id));
    const urgent = data.brief.actions.filter(
      (x) => x.within72 && (x.reviewForm || ['check_record', 'review', 'timing_review'].includes(x.kind)),
    ).length;
    onSummary({ owner, urgent, count: data.brief.actions.length + unanswered.length });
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
  const clients = sortTasks(decisions.filter((x) => !salon.has(x.kind)));
  const care = clients.filter(
    (x) =>
      x.client &&
      !x.followUp &&
      !x.reviewForm &&
      ['forms', 'check_record'].includes(x.kind) &&
      !['waiting', 'booked', 'review', 'timing_review'].includes(x.patch),
  );
  const groups = [
    ['Clients', clients],
    ['Instagram', enquiries],
    ['Openings', data.openings?.openings || []],
    ['Salon', [...(trend ? [trend] : []), ...decisions.filter((x) => salon.has(x.kind))]],
  ].filter(([label, items]) => items.length || label === 'Salon');
  const [selected, actions] = groups.find(([label]) => label === group) || groups[0];
  const isClients = selected === 'Clients';
  const collapsed = isClients ? 2 : 1;

  const visible = actions.slice(0, expanded ? actions.length : collapsed);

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
          {groups.map(([label]) => (
            <button
              type="button"
              key={label}
              aria-pressed={label === selected}
              onClick={() => {
                pick(label);
              }}
            >
              {label}
            </button>
          ))}
        </div>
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
      {!actions.length && (
        <p role="status">
          {busy
            ? 'Checking the week ahead…'
            : missing.length
              ? 'Part of your brief is unavailable.'
              : 'You’re up to date with these checks.'}
        </p>
      )}
      {visible.map((item, i) => (
        <Fragment key={item.id || item.thread || selected + i}>
          {isClients && (i === 0 || taskFor(item).waiting !== taskFor(visible[i - 1]).waiting) && (
            <h3 className="db-section">{taskFor(item).waiting ? 'Waiting' : 'For you'}</h3>
          )}
          <Item
            item={item}
            onOffer={setOffer}
            onReview={setReview}
            onDismiss={(id) => dismiss([...dismissed, id])}
            onOpenings={data.openings?.openings?.length ? () => pick('Openings') : null}
          />
        </Fragment>
      ))}
      {candidates.length > 1 && (!isClients || expanded || actions.length <= collapsed) && (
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
      {!!missing.length && (
        <p role="status">
          Couldn’t check {missing.join(', ')}.{' '}
          <button type="button" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {(actions.length > collapsed || selected === 'Salon') && (
        <footer>
          {actions.length > collapsed && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Show fewer' : 'See all ' + actions.length}
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} />
            </button>
          )}
          {selected === 'Salon' && (
            <button type="button" onClick={() => go('/setup?check=1')}>
              Salon check <Icon name="arrow-right" size={14} />
            </button>
          )}
        </footer>
      )}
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
