import { sortTasks, taskFor } from './brief-care.js';

// The brief owns individual jobs. A thought earns space on Today when it gives
// the artist a different decision. Join on records and salon wall times, never
// display names or generated text. Do this before tabs, pagination or the cap.
const salonKinds = new Set(['receipts', 'costs', 'reviews', 'setupReviews']);
const ideaKinds = new Set([
  'holiday_habit',
  'personal_rhythm',
  'busy_day',
  'before_time_off',
  'lapsed_regular',
]);

function slotFor(card) {
  if (card.slot) return card.slot;
  // During rollout the previous server puts the start in the stable ID.
  const parts = /^gap-(\d{4}-\d\d-\d\d)-(\d\d:\d\d)$/.exec(card.id);
  return parts && { date: parts[1], start: parts[2], end: card.expires_at?.slice(11, 16) };
}

function overlaps(a, b) {
  if (!a?.date || a.date !== b?.date) return false;
  const start = a.start?.slice(0, 5),
    end = a.end?.slice(0, 5);
  return start === b.start || (start < b.end && end > b.start);
}

function dayName(date) {
  if (!date || !Number.isFinite(Date.parse(date))) return 'the day';
  return new Date(date + 'T12:00Z').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function visitDay(row) {
  return row.when?.slice(0, 10) || row.card?.action?.date;
}

function personalHeadline(card) {
  const action = card.action;
  if (!action?.date) return card;
  const day = dayName(action.date);
  if (card.type === 'personal_rhythm' && action.start_time && action.end_time)
    return { ...card, headline: `Keep ${action.start_time}–${action.end_time} free on ${day}?` };
  if (card.type === 'holiday_habit' && action.note)
    return { ...card, headline: `Take ${action.note} off?`, time_label: day };
  if (card.type === 'busy_day') return { ...card, headline: `Plan a fuller day on ${day}` };
  return card;
}

export function composeToday(data, dismissed = [], cards = [], standalone = false) {
  const decisions = data.brief?.actions || [];
  const clients = sortTasks(decisions.filter((x) => !salonKinds.has(x.kind))).map((x) => ({ ...x }));
  const salon = decisions.filter((x) => salonKinds.has(x.kind));
  const extraWork = [];
  const allEnquiries = data.opportunities?.enquiries || [];
  const replies = allEnquiries.filter((x) => !dismissed.includes(x.id)).map((x) => ({ ...x }));
  const openings = (data.openings?.openings || []).map((x) => ({ ...x }));
  const ideas = [],
    seen = new Set();
  const contacts = new Set(allEnquiries.map((x) => x.client).filter(Boolean));
  const plans = new Map();
  const pending = [];
  const compare = data.opportunities?.trend;

  for (const card of cards) {
    if (!card?.id || seen.has(card.id)) continue;
    seen.add(card.id);
    const action = card.action || {};
    const row = { kind: 'thought', id: card.id, card };
    if (card.type === 'lead') {
      const id = action.message_id || card.id.replace(/^lead-/, '');
      if (action.client_id) contacts.add(action.client_id);
      if (data.opportunities === undefined || dismissed.includes(id)) continue;
      const match = replies.find((x) => x.id === id);
      if (match) {
        if (action.kind === 'thread_draft' && action.client_id === match.client) match.draft = card;
      } else if (!action.client_id || !allEnquiries.some((x) => x.client === action.client_id)) {
        replies.push(row);
      }
    } else if (card.type === 'patch_test') {
      if (data.brief === undefined) continue;
      const id = card.appointment_id || card.visit?.id || card.id.replace(/^patch-/, '');
      const visit = clients.find((x) => x.kind !== 'confirmation' && x.id === id);
      if (visit) {
        if (action.date && !plans.has(action.date)) plans.set(action.date, card);
      } else {
        // Extra care checks still outrank forms that are already with the client.
        const waiting = clients.findIndex((x) => x.kind !== 'thought' && taskFor(x).waiting);
        clients.splice(waiting < 0 ? clients.length : waiting, 0, row);
      }
    } else if (card.type === 'gap') {
      if (data.openings === undefined) continue;
      const slot = slotFor(card);
      if (!openings.some((x) => overlaps(slot, x.gap))) openings.push({ ...row, gap: slot });
    } else if (ideaKinds.has(card.type)) pending.push(personalHeadline(card));
    else extraWork.push(row); // Prices, payments, drafts awaiting approval and any new kinds of work.
  }

  salon.push(...extraWork);
  for (const card of pending) {
    const a = card.action || {};
    if (a.kind === 'care_day') {
      if (data.brief === undefined) continue;
      if (a.date && clients.some((x) => visitDay(x) === a.date)) {
        plans.set(a.date, card);
        continue;
      }
    }
    if (a.kind === 'protect_time') {
      if (data.openings === undefined) continue;
      const slot = { date: a.date, start: a.start_time || '00:00', end: a.end_time || '24:00' };
      const opening = openings.find((x) => overlaps(slot, x.gap));
      if (opening) {
        // Present keeping the time and offering it as alternatives in one place.
        const choice =
          card.type === 'personal_rhythm' && a.start_time && a.end_time
            ? { ...card, headline: `Keep your usual ${a.start_time}–${a.end_time} free?` }
            : card;
        (opening.alternatives ||= []).push(choice);
        continue;
      }
    }
    if (
      card.type === 'lapsed_regular' &&
      (data.opportunities === undefined || contacts.has(card.link_state?.clientId))
    )
      continue;
    if (
      card.type === 'before_time_off' &&
      (data.opportunities === undefined || a.clients?.some((x) => contacts.has(x.id)))
    )
      continue;
    ideas.push(card);
  }
  for (const [date, plan] of plans) {
    const first =
      clients.find((x) => visitDay(x) === date) ||
      clients.find((x) => x.id === (plan.appointment_id || plan.visit?.id));
    if (!first) continue;
    first.plan = { ...plan, planLabel: 'Plan all visits on ' + dayName(date) };
    for (const row of clients) {
      if (row.card && visitDay(row) === date) row.card = { ...row.card, dayPlanInBrief: true };
    }
  }

  // Start on a waiting enquiry when every visit is already waiting on a client.
  const repliesFirst =
    !standalone && replies.length && clients.length && clients.every((x) => taskFor(x).waiting);
  const groups = [
    ['Clients', clients],
    [standalone ? 'Instagram' : 'Replies', replies],
    ['Openings', openings],
    ['Salon', standalone && compare ? [compare, ...salon] : salon],
  ].filter(([label, items]) => items.length || label === 'Salon');
  if (repliesFirst) [groups[0], groups[1]] = [groups[1], groups[0]];
  const urgent = decisions.filter(
    (x) => x.within72 && (x.reviewForm || ['check_record', 'review', 'timing_review'].includes(x.kind)),
  ).length;
  return {
    groups,
    clients,
    replies,
    compare,
    ideas: ideas.slice(0, 3),
    urgent,
    count: clients.length + replies.length + openings.length + salon.length,
  };
}
