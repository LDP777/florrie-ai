import { readAllMoney } from './read-all-money.js';
import {
  hasExplicitBookingRequest,
  declinesBookingNow,
  isPassiveBookingInterest,
} from './booking-request.js';
import { appointmentChangeIntent } from './appointment-message-scenario.js';
import { isBookingProblem } from './booking-problem.js';

export async function checkedRead(query) {
  const { data, error } = await query.abortSignal(AbortSignal.timeout(6500));
  if (error || data === undefined) throw Error('Could not check the current records');
  return data;
}

const day = 86400000;
const label = (v) => new Date(v).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });
export function matchingMonths(now, zone) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone || 'Europe/London' }).format(now);
  const [year, month, date] = today.split('-').map(Number);
  const days = Math.min(date, new Date(Date.UTC(year, month - 1, 0)).getUTCDate());
  const range = (m) => ({
    from: new Date(Date.UTC(year, m, 1)).toISOString(),
    until: new Date(Date.UTC(year, m, days + 1)).toISOString(),
  });
  return { current: range(month - 1), previous: range(month - 2), days };
}

// These are visits by appointment date, never takings or the date a deposit arrived.
// Each visit contributes to exactly one primary treatment, even with add-ons.
export function compareVisits(period, current, previous, names) {
  if (!current.length && !previous.length) return null;
  const counts = new Map();
  for (const [side, rows] of [
    ['current', current],
    ['previous', previous],
  ])
    for (const row of rows) {
      const id = row.treatment_id;
      if (!counts.has(id))
        counts.set(id, { name: names.get(id) || 'Other treatments', current: 0, previous: 0 });
      counts.get(id)[side]++;
    }
  const direction = current.length >= previous.length ? 1 : -1;
  const changes = [...counts.values()]
    .filter((x) => x.current !== x.previous)
    .sort(
      (a, b) =>
        direction * (b.current - b.previous - (a.current - a.previous)) || a.name.localeCompare(b.name),
    );
  return {
    kind: 'trend',
    days: period.days,
    month: label(period.current.from),
    previousMonth: label(period.previous.from),
    current: current.length,
    previous: previous.length,
    changes: changes.slice(0, 3),
  };
}

export async function recentTrend(db, owner, now) {
  const period = matchingMonths(now, owner.timezone);
  const appointments = ({ from, until }) =>
    readAllMoney(
      () =>
        db
          .from('appointments')
          .select('id,treatment_id', { count: 'exact' })
          .eq('beautician_id', owner.id)
          .in('status', ['confirmed', 'in_progress', 'completed'])
          .not('treatment_id', 'is', null)
          .gte('starts_at', from)
          .lt('starts_at', until)
          .order('id')
          .abortSignal(AbortSignal.timeout(6500)),
      { maxRows: 10000 },
    );
  const [a, b] = await Promise.all([appointments(period.current), appointments(period.previous)]);
  const ids = [...new Set([...a, ...b].map((r) => r.treatment_id))],
    names = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    for (const t of await checkedRead(
      db
        .from('treatments')
        .select('id,name')
        .eq('beautician_id', owner.id)
        .in('id', ids.slice(i, i + 50)),
    ))
      names.set(t.id, t.name);
  }
  return compareVisits(period, a, b, names);
}

const choice =
  /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|tomorrow|today|morning|afternoon|evening|first one|second one|earlier one|later one|half (?:past )?\w+|\d{1,2}(?:st|nd|rd|th|[:.]\d\d| ?[ap]m))\b/i;
const stop =
  /\b(?:stop|unsubscribe|cancel(?:ling|led)?|reschedule|move my|already booked|booked now|sorted|no thanks|not anymore|can[’']?t make|never mind|nevermind|no longer|changed my mind|complaint|refund|reaction|swollen|allergy|birthday)\b/i;
const service =
  /\b(?:brows?|lashes?|lamination|lift|tint|wax|hybrid|stain|extensions?|facial|nails?|manicure|pedicure|massage|infills?|gel|threading)\b/i;
const wake =
  /\b(?:availability|available|slot|times?|appointment|which (?:day|date|treatment)|what treatment|book you|can you do)\b/i;

// Only unanswered client turns. Never infer that the person has no separate
// profile, or that a time they mention is still free. A human reviews the words.
export function openQuestion(messages, now) {
  const [latest, prior] = messages;
  const age = +now - Date.parse(latest?.created_at);
  if (
    latest?.direction !== 'inbound' ||
    !Number.isFinite(age) ||
    age < 20 * 60000 ||
    age >= day - 5 * 60000 ||
    prior?.created_at === latest.created_at
  )
    return null;
  // A treatment name often arrives as its own short bubble. Only combine
  // consecutive replies, and only use the last question in this conversation.
  let n = 1;
  while (
    n < 4 &&
    messages[n]?.direction === 'inbound' &&
    Date.parse(latest.created_at) - Date.parse(messages[n].created_at) < 10 * 60000
  )
    n++;
  const value = messages
    .slice(0, n)
    .reverse()
    .map((m) => m.content?.trim())
    .filter(Boolean)
    .join(' ');
  const prompt = messages[n];
  if (!latest.content?.trim()) return null;
  if (
    !value ||
    stop.test(value) ||
    declinesBookingNow(value) ||
    appointmentChangeIntent(value) ||
    isPassiveBookingInterest(value)
  )
    return null;
  const problem = isBookingProblem(value);
  const asked = prompt?.direction === 'outbound' && wake.test(prompt.content || '');
  const treatment = !!asked && /(?:which|what) treatment/i.test(prompt.content) && service.test(value);
  const reply = asked && choice.test(value);
  if (!problem && !reply && !treatment && !hasExplicitBookingRequest(value)) return null;
  const context = messages
    .slice(n, n + 2)
    .reverse()
    .filter((m) => m.content?.trim())
    .map((m) => ({
      from: m.direction === 'outbound' ? 'Salon' : 'Client',
      text: m.content.trim().slice(0, 320),
    }));
  return {
    message: latest.id,
    received: latest.created_at,
    excerpt: value.slice(0, 420),
    context,
    problem,
    treatment,
    choice: !!reply,
  };
}

export async function openEnquiries(db, owner, now, focus = null) {
  if (!owner.instagram_page_token) return [];
  // Read both directions, since a later artist reply closes the opportunity.
  const since = new Date(+now - day).toISOString();
  let query = db
    .from('messages')
    .select('id,client_id,direction,content,created_at')
    .eq('beautician_id', owner.id)
    .eq('channel', 'instagram')
    .gte('created_at', since);
  if (focus) query = query.eq('client_id', focus);
  const recent = await checkedRead(query.order('created_at', { ascending: false }).order('id').limit(500));
  const threads = new Map();
  for (const m of recent) {
    if (!m.client_id) continue;
    if (!threads.has(m.client_id)) threads.set(m.client_id, []);
    threads.get(m.client_id).push(m);
  }
  const questions = [...threads]
    .map(([id, rows]) => [id, openQuestion(rows, now)])
    .filter(([, q]) => q)
    .reverse()
    .slice(0, 35);
  if (!questions.length) return [];
  const ids = questions.map(([id]) => id);
  const [clients, links] = await Promise.all([
    checkedRead(
      db
        .from('clients')
        .select(
          'id,first_name,last_name,instagram_id,instagram_username,marketing_opted_out_at,blocked_at,archived_at,deleted_at,messaging_autonomy',
        )
        .eq('beautician_id', owner.id)
        .in('id', ids),
    ),
    checkedRead(
      db
        .from('salon_profile_links')
        .select('thread_id,client_id')
        .eq('beautician_id', owner.id)
        .in('thread_id', ids)
        .not('approved_at', 'is', null)
        .limit(101),
    ),
  ]);
  if (links.length > 100) throw Error('Check linked records in Inbox');
  const linked = [...new Set([...ids, ...links.map((l) => l.client_id)])];
  const booked = new Set();
  for (let i = 0; i < linked.length; i += 45) {
    const appts = await checkedRead(
      db
        .from('appointments')
        .select('client_id')
        .eq('beautician_id', owner.id)
        .in('client_id', linked.slice(i, i + 45))
        .in('status', ['pending', 'booked', 'confirmed', 'in_progress', 'completed'])
        .gte('starts_at', new Date(+now - 2 * day).toISOString())
        .limit(501),
    );
    if (appts.length > 500) throw Error('Check bookings in the diary');
    for (const a of appts) booked.add(a.client_id);
  }
  return questions.flatMap(([client, q]) => {
    const c = clients.find((x) => x.id === client);
    if (
      !c?.instagram_id ||
      c.blocked_at ||
      c.archived_at ||
      c.deleted_at ||
      c.marketing_opted_out_at ||
      c.messaging_autonomy === 'off' ||
      booked.has(client) ||
      links.some((l) => l.thread_id === client && booked.has(l.client_id))
    )
      return [];
    const name = c.instagram_username
      ? '@' + c.instagram_username.replace(/^@/, '')
      : [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Instagram enquiry';
    return [
      {
        kind: 'enquiry',
        id: q.message,
        client,
        name,
        received: q.received,
        excerpt: q.excerpt,
        ...(focus ? { context: q.context } : {}),
        problem: q.problem,
        treatment: q.treatment,
        choice: q.choice,
        address: c.instagram_id,
      },
    ];
  });
}

export async function opportunities(db, owner, now = new Date()) {
  const [messages, trend] = await Promise.allSettled([
    openEnquiries(db, owner, now),
    recentTrend(db, owner, now),
  ]);
  return {
    enquiries: messages.status === 'fulfilled' ? messages.value.map(({ address, ...item }) => item) : [],
    trend: trend.value || null,
    missing: [
      ...(messages.status === 'rejected' ? ['Instagram enquiries'] : []),
      ...(trend.status === 'rejected' ? ['monthly visits'] : []),
    ],
  };
}
