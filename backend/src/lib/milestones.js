import { moneyDate, periodWindow, reportableTransactions, shiftDate } from './money-reporting.js';
import { salonWallInstant } from './booking-preparation.js';
import { effectiveHours, validHoursDate } from './effective-hours.js';

// A visit is one completed appointment. A return needs a second calendar
// day, so two treatments on one visit never manufacture a returning client.
const STEPS = [1, 10, 25, 50, 100];
function nextCount(n) {
  return STEPS.find(v => v > n) ?? (n < 500 ? (Math.floor(n / 50) + 1) * 50
    : n < 1000 ? (Math.floor(n / 250) + 1) * 250 : (Math.floor(n / 500) + 1) * 500);
}
const point = (kind, value, date) => ({ id: kind + '-' + value, kind, value, date });
const byDate = (a, b) => b.date.localeCompare(a.date) || b.value - a.value;

export function visitHistory(appointments, today, forecast = null) {
  const people = new Map(), days = new Map(), history = [];
  const counts = { visits: 0, clients: 0, returning: 0 };
  function add(kind, date) {
    const prev = counts[kind]++;
    if (counts[kind] === nextCount(prev)) history.push(point(kind, counts[kind], date));
  }
  // Appointment timestamps encode salon wall time in the UTC fields. Ledger
  // timestamps below are real instants and must use the salon timezone.
  const visits = appointments.filter(a => a.status === 'completed' && a.starts_at)
    .map(a => ({ day: moneyDate(a.starts_at, 'UTC'), client: a.client_id }))
    .filter(a => a.day && a.day <= today).sort((a,b) => a.day.localeCompare(b.day));
  let busiest = null;
  function record(day, client) {
    add('visits', day);
    if (!client) return;
    if (!people.has(client)) {
      people.set(client, day);
      add('clients', day);
    } else if (people.get(client) && people.get(client) !== day) {
      people.set(client, null);
      add('returning', day);
    }
  }
  for (const { day, client } of visits) {
    record(day,client);
    days.set(day, (days.get(day) || 0) + 1);
    if (days.get(day) > (busiest?.value || 0)) busiest = point('busiest', days.get(day), day);
  }
  const goals = Object.entries(counts).map(([kind, value]) => ({ kind, value, target: nextCount(value) }))
    .sort((a,b) => (a.target-a.value) - (b.target-b.value));
  // Freeze actual achievements before simulating confirmed appointments.
  // No predicted date can create an earned card or notification.
  const earned = history.slice().sort(byDate);
  if (forecast) {
    const end = shiftDate(today, 30);
    const upcoming = forecast.rows.filter(a => ['confirmed','booked'].includes(a.status))
      .map(a => ({ day: moneyDate(a.starts_at,'UTC'), client: a.client_id,
        at: Date.parse(salonWallInstant(a.starts_at,forecast.timezone)) }))
      .filter(a => a.day >= today && a.day < end && a.at >= forecast.now.getTime())
      .sort((a,b) => a.at-b.at);
    for (const a of upcoming) {
      record(a.day,a.client);
      for (const goal of goals) {
        if (!goal.possibleDate && counts[goal.kind] >= goal.target) goal.possibleDate = a.day;
      }
    }
  }
  return { goals, busiest, history: earned };
}

const weeklySteps = [10000, 25000, 50000, 100000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000];
export function incomeHistory(transactions, now, timezone) {
  const today = moneyDate(now, timezone), daily = new Map();
  for (const t of reportableTransactions(transactions, now)) {
    if (t.reporting_status !== 'received') continue;
    const day = moneyDate(t.created_at, timezone);
    daily.set(day, (daily.get(day) || 0) + Number(t.amount_cents));
  }
  const weeks = new Map();
  for (const day of [...daily.keys()].sort()) {
    const start = periodWindow('week', day).start;
    const w = weeks.get(start) || { total: 0, crossings: new Map() };
    w.total += daily.get(day);
    // A refund can undo a threshold. Only celebrate it when the net
    // total still qualifies. A later recovery gets the later date.
    for (const target of weeklySteps) {
      if (w.total < target) w.crossings.delete(target);
      else if (!w.crossings.has(target)) w.crossings.set(target, day);
    }
    weeks.set(start, w);
  }
  const earned = new Set(), history = [];
  let best = null;
  for (const [start, w] of weeks) {
    if (w.total > (best?.value || 0)) best = { ...point('bestWeek', w.total, start), start };
    for (const [value, date] of w.crossings) {
      if (earned.has(value)) continue;
      earned.add(value);
      history.push({ ...point('income', value, date), start });
    }
  }
  const start = periodWindow('week', today).start;
  return { best, week: { start, value: weeks.get(start)?.total || 0 }, history: history.sort(byDate) };
}

// The diary can change after a push. Preserve the date a snapshot was
// recorded. Old rows summed durations and called 90% a full day, so they
// cannot substantiate an occupancy percentage, even when the sum is 100%.
export function diaryHistory(log, today) {
  const unique = new Map();
  for (const row of log) {
    const p = row.suggestion_payload || {};
    const date = p.key?.match?.(/^fully_booked:(\d{4}-\d{2}-\d{2})$/)?.[1];
    if (!validHoursDate(date) || date > today || unique.has(date)) continue;
    const verified = p.coverageVersion === 2 && p.workMins > 0 && p.bookedMins === p.workMins;
    unique.set(date, { id: 'day-' + date, kind: verified ? 'full' : 'busy', date });
  }
  return [...unique.values()].sort(byDate);
}

const stamp = (day, clock) => Date.parse(day + 'T' + clock.slice(0,5) + ':00Z');
export function fullDiary(date, weekly, blocks, appointments) {
  const hours = effectiveHours(weekly, date, blocks.dateHours);
  if (!hours || blocks.closedDays.has(date)) return null;
  const start = stamp(date, hours.start), end = stamp(date, hours.end);
  const intervals = blocks.intervals.map(b => [+b.start, +b.end, 'block']);
  for (const a of appointments) {
    if (!['confirmed','booked','in_progress','completed'].includes(a.status)) continue;
    const from = Date.parse(a.starts_at), to = Date.parse(a.ends_at);
    if (Number.isFinite(from) && to > from) intervals.push([from, to, 'visit']);
  }
  // Split at each boundary, subtract breaks first and count overlapping
  // appointments just once. Only count appointments covering open time.
  const edges = [...new Set([start, end, ...intervals.flatMap(([a,b]) => [a,b]).filter(t => t > start && t < end)])].sort((a,b) => a-b);
  const seen = new Set();
  let work = 0, booked = 0;
  for (let i = 1; i < edges.length; i++) {
    const left = edges[i-1], right = edges[i];
    const covering = intervals.filter(([a,b]) => a <= left && b >= right);
    if (covering.some(([, ,type]) => type === 'block')) continue;
    work += right - left;
    if (covering.length) booked += right - left;
    covering.forEach(v => seen.add(v));
  }
  if (!work || work !== booked || seen.size < 4) return null;
  return { key: 'fully_booked:' + date, coverageVersion: 2, workMins: work / 60000, bookedMins: booked / 60000 };
}

// Older iPhone builds render every fully_booked key as 100%. Supply only
// claims their built-in labels can represent, including genuine profile counts.
export function legacyMoments(log, income, today) {
  const rows = diaryHistory(log, today).filter(m => m.kind === 'full')
    .map(m => ({ key: 'fully_booked:' + m.date, at: m.date + 'T12:00:00Z', payload: {} }));
  const week = income?.history.find(m => m.value === 100000);
  if (week) rows.push({ key: 'first_1k_week', at: week.date + 'T12:00:00Z', payload: { pence: week.value } });
  const seen = new Set();
  for (const { suggestion_payload: p, created_at } of log) {
    if (!p || p.baseline || !/^clients_\d+$/.test(p.key) || seen.has(p.key)) continue;
    seen.add(p.key);
    rows.push({ key: p.key, at: created_at, payload: { count: p.count } });
  }
  return rows.sort((a,b) => b.at.localeCompare(a.at));
}

export function eveningIncome(transactions, now, timezone) {
  const today = moneyDate(now, timezone);
  const days = Array.from({ length: 5 }, (_,i) => shiftDate(today, -7*i));
  const totals = new Map(days.map(d => [d,0]));
  for (const t of reportableTransactions(transactions, now)) {
    if (t.reporting_status !== 'received') continue;
    const d = moneyDate(t.created_at, timezone);
    if (totals.has(d)) totals.set(d, totals.get(d) + Number(t.amount_cents));
  }
  const [value, ...prior] = totals.values();
  return { value, beatPrevious: Math.max(...prior) > 0 && value > Math.max(...prior) };
}
