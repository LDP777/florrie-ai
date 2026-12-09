import { moneyDate, shiftDate, sumMoney } from './money-reporting.js';
import { salonWallInstant } from './booking-preparation.js';

const booked = new Set(['confirmed', 'in_progress', 'completed']);
const sent = new Set(['sent', 'delivered', 'read']);
const direct = a => a.ai_booked || a.booked_via === 'ai_front_desk';

export function reviewPeriod(now, timezone, end) {
  const today = moneyDate(now, timezone);
  const to = end || today;
  if (typeof to !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(to) || !Number.isFinite(Date.parse(to)) ||
      shiftDate(to, 0) !== to || to > today || to < '2000-01-01') throw new RangeError('Invalid week');
  const from = shiftDate(to, -6);
  const midnight = day => salonWallInstant(day + 'T00:00:00', timezone);
  const start = midnight(from), next = midnight(shiftDate(to, 1));
  if (!start || !next) throw new RangeError('Invalid week');
  return { from, to, today, start, until: new Date(Math.min(+now + 1, Date.parse(next))).toISOString() };
}

// A gap is one advertised window, even if it went to ten people or two short
// visits fit inside it. Diary timestamps store local wall time in the UTC slot.
function matchedWindows(offers, visits) {
  const filled = new Set(), matched = new Set();
  const byClient = new Map();
  for (const m of offers) {
    if (!m.client_id || (m.send_status && !sent.has(m.send_status))) continue;
    const parts = /^gap_offer\/(\d{4}-\d\d-\d\d)\/(\d\d:\d\d)\/(\d\d:\d\d)$/.exec(m.template_name || '');
    if (!parts) continue;
    const [, day, start, end] = parts;
    const list = byClient.get(m.client_id) || [];
    list.push({ key: m.template_name, start: Date.parse(day+'T'+start+'Z'), end: Date.parse(day+'T'+end+'Z'), sent: Date.parse(m.created_at) });
    byClient.set(m.client_id, list);
  }
  for (const a of visits) {
    const start = Date.parse(a.starts_at), end = Date.parse(a.ends_at);
    const offer = (byClient.get(a.client_id) || []).filter(g => g.sent <= Date.parse(a.created_at)
      && start >= g.start && end > start && end <= g.end).sort((x,y) => y.sent-x.sent)[0];
    if (offer) { filled.add(offer.key); matched.add(a.id); }
  }
  return { count: filled.size, matched };
}

export function weeklyResults({ period, appointments, replies, offers, nudges, transactions, directIds }) {
  const inside = x => Date.parse(x.created_at) >= Date.parse(period.start) && Date.parse(x.created_at) < Date.parse(period.until);
  const visits = appointments.filter(a => inside(a) && booked.has(a.status));
  const bookedByFlorrie = visits.filter(direct);
  const authored = replies.filter(m => inside(m) && m.authored_by === 'ai' && m.ai_handled && m.digital_employee === 'front_desk');
  const receipt = m => !!(m.external_message_id || m.whatsapp_message_id || m.delivered_at);
  const messages = authored.filter(m => sent.has(m.send_status) || (!m.send_status && receipt(m))).length;
  const unverified = authored.filter(m => !m.send_status && !receipt(m)).length;
  const gaps = matchedWindows(offers, visits);
  const returned = new Set(visits.filter(a => a.client_id && !gaps.matched.has(a.id) && nudges.some(n =>
    n.client_id === a.client_id && n.outcome === 'success' && Date.parse(a.created_at) >= Date.parse(n.created_at)
    && Date.parse(a.created_at) - Date.parse(n.created_at) <= 7*86400000)).map(a => a.client_id));
  const received = transactions.filter(x => inside(x) && x.reporting_status === 'received');
  const cash = received.filter(x => directIds.has(x.appointment_id));
  const minutes = messages * 3 + bookedByFlorrie.length * 5;
  return {
    from: period.from, to: period.to, today: period.today,
    messages_answered: messages, unverified_replies: unverified, gaps_filled: gaps.count, brought_back: returned.size,
    bookings_taken: visits.filter(a => a.booked_via === 'booking_page' && !direct(a)).length,
    ai_bookings: bookedByFlorrie.length,
    booked_value_pence: bookedByFlorrie.reduce((n,a) => n + (Number(a.price_cents) || 0), 0),
    unpriced_bookings: bookedByFlorrie.filter(a => a.price_cents == null).length,
    ai_received_pence: sumMoney(cash), takings_pence: sumMoney(received),
    total_handled: messages + bookedByFlorrie.length,
    minutes_saved: minutes, hours_saved: Math.round(minutes / 60),
  };
}
