import { latestVisits, recentVisitNote, tooSoonForOffer } from './gap-visit-spacing.js';
import { visitPatterns } from './client-learning.js';

const dayMs = 86400000;
const periods = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, 1440] };
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function clockMinutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function acceptsTime(request, weekday, treatment, date) {
  if (request.expires_at && Date.parse(request.expires_at) < Date.now()) return false;
  if (request.max_wait_days > 0 && request.created_at) {
    const lastDay = Date.parse(request.created_at.slice(0, 10)) + request.max_wait_days * dayMs;
    if (Date.parse(date) > lastDay) return false;
  }
  const days = request.preferred_days || [];
  if (days.length && !days.some((d) => d.toLowerCase().slice(0, 3) === weekday.toLowerCase().slice(0, 3)))
    return false;
  const time = request.preferred_time;
  const window = !time || time === 'any' ? [0, 1440] : periods[time];
  if (!window) return false;
  const from = request.preferred_time_start ? clockMinutes(request.preferred_time_start) : 0;
  const to = request.preferred_time_end ? clockMinutes(request.preferred_time_end) : 1440;
  const first = Math.ceil(Math.max(window[0], from, treatment.first) / 15) * 15;
  return first < window[1] && first <= to && first <= treatment.last;
}

function regularMatch(visits, treatment, date, weekday, now) {
  // Same treatment on distinct days. Recent visits reflect changes in routine.
  const recent = [...visits.values()].sort((a, b) => b.starts_at.localeCompare(a.starts_at)).slice(0, 6);
  if (recent.length < 3) return null;
  const pattern = visitPatterns(recent, now);
  const rhythm = pattern.rebooking_rhythm_days;
  if (!rhythm || pattern.rebooking_consistency < 0.65) return null;
  const difference = (Date.parse(date) - Date.parse(pattern.next_predicted_visit)) / dayMs;
  if (Math.abs(difference) > Math.max(3, rhythm * 0.25)) return null;

  let sameDay = 0,
    similarTime = 0;
  for (const row of recent) {
    const stamp = new Date(row.starts_at.slice(0, 19) + 'Z');
    if (weekdays[stamp.getUTCDay()] === weekday) sameDay++;
    const minutes = stamp.getUTCHours() * 60 + stamp.getUTCMinutes();
    if (minutes >= treatment.first - 60 && minutes <= treatment.last + 60) similarTime++;
  }
  const usualDay = sameDay > recent.length / 2;
  const usualTime = similarTime > recent.length / 2;
  let timing = 'about every ' + rhythm + ' days';
  if (rhythm === 7) timing = 'about once a week';
  else if (rhythm % 7 === 0) timing = 'about every ' + rhythm / 7 + ' weeks';
  let detail = '';
  if (usualDay) detail = ' · ' + sameDay + ' of the last ' + recent.length + ' on ' + weekday + 's';
  else if (usualTime) detail = ' · Usually around this time';
  return {
    reason: treatment.name + ' ' + timing + detail,
    preferences: Number(usualDay) + Number(usualTime),
    distance: Math.abs(difference) / rhythm,
  };
}

function compareRegular(a, b) {
  return b.preferences - a.preferences || a.distance - b.distance;
}

export function matchGapClients(people, gap, requests, appointments, now, treatments) {
  const last = latestVisits(appointments, treatments);
  const weekday = weekdays[new Date(gap.date + 'T00:00:00Z').getUTCDay()];
  const menu = new Map(gap.fits.map((t) => [t.id, t]));
  const eligible = new Set(people.map((p) => p.id));
  const booked = new Set();
  const history = new Map();
  for (const row of appointments) {
    if (!eligible.has(row.client_id)) continue;
    const start = Date.parse(row.starts_at);
    if (row.status !== 'completed') {
      if (start >= +now || Date.parse(row.ends_at) > +now) booked.add(row.client_id);
      continue;
    }
    if (!menu.has(row.treatment_id) || !(start <= +now && Date.parse(row.ends_at) <= +now)) continue;
    const key = row.client_id + '/' + row.treatment_id;
    if (!history.has(key)) history.set(key, new Map());
    history.get(key).set(row.starts_at.slice(0, 10), row);
  }

  // Explicit requests take precedence, oldest matching request first. A
  // conflicting waitlist preference should never become a history suggestion.
  const waiting = new Map(),
    requested = new Set();
  for (const request of requests) {
    const id = request.client_id;
    requested.add(id);
    const treatment = menu.get(request.treatment_id);
    if (!eligible.has(id) || booked.has(id) || waiting.has(id) || !treatment) continue;
    if (tooSoonForOffer(last.get(id), gap.date, treatment)) continue;
    if (acceptsTime(request, weekday, treatment, gap.date))
      waiting.set(id, 'On the waitlist for ' + treatment.name);
  }
  const regulars = new Map();
  for (const visits of history.values()) {
    const { client_id: id, treatment_id } = visits.values().next().value;
    if (booked.has(id) || requested.has(id) || tooSoonForOffer(last.get(id), gap.date)) continue;
    const match = regularMatch(visits, menu.get(treatment_id), gap.date, weekday, now);
    if (match && (!regulars.has(id) || compareRegular(match, regulars.get(id)) < 0)) regulars.set(id, match);
  }
  const ranked = [
    ...waiting,
    ...[...regulars].sort((a, b) => compareRegular(a[1], b[1])).map(([id, m]) => [id, m.reason]),
  ];
  const suggestions = new Map(ranked.slice(0, 5));
  const byId = new Map(
    people.map(({ id, name, channel }) => [
      id,
      { id, name, channel, recentVisit: recentVisitNote(last.get(id), gap.date) },
    ]),
  );
  const first = [...suggestions].map(([id, reason]) => ({
    ...byId.get(id),
    waiting: waiting.has(id),
    reason,
  }));
  const others = [...byId.values()]
    .filter((p) => !suggestions.has(p.id))
    .map((p) => ({ ...p, alreadyBooked: booked.has(p.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...first, ...others];
}
