import { Fragment, lazy, Suspense, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { scheduleContentHandoff } from '../lib/content-navigation.js';
import Icon from './ui/Icon.jsx';
import { visitTime as stamp, appointmentPath, taskFor } from '../lib/brief-care.js';
import { composeToday } from '../lib/today-focus.js';
import { ThoughtControls, useThoughtFeed } from './SuggestionCards.jsx';
import './daily-brief.css';

const BriefReview = lazy(() => import('./BriefReview.jsx'));
const GapOffer = lazy(() => import('./GapOffer.jsx'));
const labels = {
  setupReviews: 'Ask for Google reviews after visits',
};
function Item({ item, onOffer, onReview, onDismiss, onOpenings, controls, comparing }) {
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
      const changes = (
        <>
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
        </>
      );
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
          {comparing ? (
            <div className="db-changes">{changes}</div>
          ) : (
            <details>
              <summary>What changed?</summary>
              {changes}
            </details>
          )}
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
          {item.draft ? (
            <>
              <button type="button" disabled={!!controls.busy} onClick={() => controls.run(item.draft)}>
                {controls.busy === item.draft.id ? 'Checking…' : 'Open chat'}
              </button>
              {controls.errorFor(item.draft)}
              {controls.errorFor(item.draft) &&
                button('Go straight to Inbox', '/inbox?client=' + encodeURIComponent(client))}
            </>
          ) : (
            button('Open chat', '/inbox?client=' + encodeURIComponent(client))
          )}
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

// Standalone Voice keeps its brief. On Today both columns read one owner-scoped snapshot.
export default function DailyBrief({ owner }) {
  const { hidden } = useClientPrivacy();
  return !owner || hidden ? null : <StandaloneBrief key={owner} owner={owner} />;
}
function StandaloneBrief({ owner }) {
  const source = useBriefFeed(owner, true);
  return <Brief source={source} focus={composeToday(source.data, source.dismissed, [], true)} />;
}

function useBriefFeed(owner, enabled) {
  const [data, setData] = useState({}),
    [refresh, setRefresh] = useState(0),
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
  const reload = () => setRefresh((n) => n + 1);
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('florrie:refresh-counts', check);
    window.addEventListener('online', check);
    const interval = setInterval(check, 300000);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('florrie:refresh-counts', check);
      window.removeEventListener('online', check);
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) {
      setData({});
      return;
    }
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
  }, [refresh, enabled]);
  return { data, dismissed, dismiss, reload };
}

export function TodayFocus({ owner, onSummary, children }) {
  const { hidden } = useClientPrivacy();
  const enabled = !!owner && !hidden;
  const source = useBriefFeed(owner, enabled);
  const feed = useThoughtFeed({ today: true, enabled });
  const focus = composeToday(source.data, source.dismissed, feed.state.cards);
  const { count, urgent } = focus;
  const ideas = focus.ideas.length;
  useEffect(() => {
    onSummary(enabled ? { owner, count, urgent, ideas } : null);
    return () => onSummary(null);
  }, [owner, enabled, count, urgent, ideas, onSummary]);
  if (!enabled) return children(null, null);
  const reload = () => {
    source.reload();
    feed.refresh();
  };
  const thoughtIssue = feed.state.partial || feed.state.status === 'error';
  const ideaFeed = { ...feed, state: { ...feed.state, cards: focus.ideas } };
  return children(
    <ThoughtControls feed={feed} onChange={source.reload}>
      {(controls) => (
        <Brief
          source={{ ...source, reload, thoughtIssue, checking: feed.state.status === 'loading' }}
          focus={focus}
          controls={controls}
        />
      )}
    </ThoughtControls>,
    <ThoughtControls feed={ideaFeed} onChange={source.reload} quiet />,
  );
}

function Brief({ source, focus, controls }) {
  const { data, dismissed, dismiss, reload } = source;
  const go = useNavigate();
  const [group, setGroup] = useState(null),
    [expanded, setExpanded] = useState(false),
    [offer, setOffer] = useState(null),
    [review, setReview] = useState(null),
    [batch, setBatch] = useState(0);
  const pick = (label) => {
    setGroup(label);
    setExpanded(false);
    setBatch(0);
  };
  const missing = [
    ...(source.thoughtIssue ? ['some suggestions'] : []),
    ...(data.brief?.missing || []),
    ...(data.opportunities?.missing || []),
    ...(data.opportunities === null ? ['Instagram and monthly visits'] : []),
    ...(data.brief === null ? ['client checks and requests'] : []),
    ...(data.openings === null ? ['diary openings'] : []),
  ];
  const busy =
    source.checking ||
    data.brief === undefined ||
    data.openings === undefined ||
    data.opportunities === undefined;
  const { clients, groups, replies, compare } = focus;
  const inbox = controls ? 'Replies' : 'Instagram';
  const enquiries = replies.filter((x) => x.kind === 'enquiry');
  const care = clients.filter(
    (x) =>
      x.client &&
      !x.followUp &&
      !x.reviewForm &&
      ['forms', 'check_record'].includes(x.kind) &&
      !['waiting', 'booked', 'review', 'timing_review'].includes(x.patch),
  );
  const [selected, actions] = groups.find(([label]) => label === group) || groups[0];
  const isClients = selected === 'Clients';
  const groupByWait = isClients && clients.some((x) => taskFor(x).waiting);
  const collapsed = isClients ? 2 : 1;

  const visible = actions.slice(0, expanded ? actions.length : collapsed);

  const candidates = selected === 'Clients' ? care : selected === inbox ? enquiries : [];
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
            pick(inbox);
          }}
        >
          Show handled enquiries
        </button>
      )}
      {controls?.receipt}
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
          {groupByWait && (i === 0 || taskFor(item).waiting !== taskFor(visible[i - 1]).waiting) && (
            <h3 className="db-section">{taskFor(item).waiting ? 'Waiting' : 'For you'}</h3>
          )}
          {item.kind === 'thought' ? (
            <div className="db-extra">{controls.row(item.card)}</div>
          ) : (
            <Item
              controls={controls}
              item={item}
              onOffer={setOffer}
              onReview={setReview}
              onDismiss={(id) => dismiss([...dismissed, id])}
              onOpenings={data.openings?.openings?.length ? () => pick('Openings') : null}
            />
          )}
          {item.plan && controls.plan(item.plan)}
          {item.alternatives?.map((card) => (
            <div key={card.id} className="db-extra db-alternative">
              {controls.row(card)}
            </div>
          ))}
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
      {controls && selected === 'Salon' && compare && (
        <details className="db-comparison">
          <summary>Compare monthly visits</summary>
          <Item
            item={compare}
            comparing
            onOpenings={groups.some(([label]) => label === 'Openings') ? () => pick('Openings') : null}
          />
        </details>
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
