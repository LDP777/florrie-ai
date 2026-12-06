// Evening alerts use the same settled ledger and completed visits as the
// artist's pages. Opening Milestones never writes a record or sends a push.
import { createHash } from 'node:crypto';
import { supabase } from '../config.js';
import logger from '../lib/logger.js';
import { pushTeamUpdate } from './push-notifications.js';
import { completedVisits } from './artist-milestones.js';
import { loadBlocks } from '../lib/free-slots.js';
import { readAllMoney } from '../lib/read-all-money.js';
import { loadTransactions } from '../lib/money-records.js';
import { moneyDate, shiftDate } from '../lib/money-reporting.js';
import { eveningIncome, fullDiary, incomeHistory, visitHistory } from '../lib/milestones.js';

async function recorded(db, owner, key) {
  const { data, error } = await db.from('florrie_decisions').select('id')
    .eq('beautician_id', owner).eq('suggestion_type', 'money_moment')
    .contains('suggestion_payload', { key }).limit(1);
  if (error) throw error;
  return data.length > 0;
}

// Two running hosts can both see an empty log. Reserve the same UUID on
// both before delivery. Old, randomly keyed records are checked first.
export async function reserveMoment(db, owner, payload) {
  if (await recorded(db, owner, payload.key)) return false;
  const h = createHash('sha256').update(JSON.stringify(['money_moment', owner, payload.key])).digest('hex');
  const id = [h.slice(0,8), h.slice(8,12), '8'+h.slice(13,16), 'a'+h.slice(17,20), h.slice(20,32)].join('-');
  const { error } = await db.from('florrie_decisions').insert({
    id, beautician_id: owner, suggestion_type: 'money_moment', suggestion_payload: payload,
    response: 'yes', acted_on: true,
  });
  if (error?.code === '23505') return false;
  if (error) throw error;
  return true;
}

const pounds = cents => '£' + (cents / 100).toLocaleString('en-GB', { minimumFractionDigits: cents % 100 ? 2 : 0 });
export function celebration(item) {
  const n = item.value?.toLocaleString('en-GB');
  switch (item.kind) {
    case 'returning': return item.value === 1 ? 'Your first returning client on record.' : n + ' clients have come back for another visit.';
    case 'clients': return item.value === 1 ? 'Your first client visit on record.' : 'You’ve seen ' + n + ' different clients.';
    case 'visits': return item.value === 1 ? 'Your first completed appointment.' : n + ' appointments completed.';
    case 'income': return 'You reached ' + pounds(item.value) + ' in recorded income this week.';
    case 'full': return 'Every open minute in today’s diary was booked.';
    default: return null;
  }
}

async function checkFullDay(db, b, today) {
  const start = new Date(today + 'T00:00:00Z');
  const bookings = await readAllMoney(() => db.from('appointments')
    .select('id,starts_at,ends_at,status', { count: 'exact' }).eq('beautician_id', b.id)
    .lt('starts_at', shiftDate(today,1) + 'T00:00:00Z').gt('ends_at', start.toISOString())
    .in('status', ['confirmed','booked','in_progress','completed']).order('id'));
  if (bookings.length < 4) return null;
  const blocks = await loadBlocks(b.id, start, start, { requireComplete: true });
  return fullDiary(today, b.working_hours, blocks, bookings);
}

export async function eveningForArtist(b, now, { db = supabase, push = pushTeamUpdate, checkDay = checkFullDay } = {}) {
  const timezone = b.timezone || 'Europe/London';
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now));
  const result = { summaries: 0, milestones: 0, failures: 0 };
  if (hour < 19 || hour >= 21) return result;
  const today = moneyDate(now, timezone);
  const dailyKey = 'daily:' + today, alertKey = 'celebration:' + today;
  const candidates = [];
  async function attempt(section, work) {
    try { await work(); }
    catch (error) {
      result.failures++;
      logger.warn({ section, code: error?.code, beauticianId: b.id }, 'evening check failed');
    }
  }

  // Keep the three sources independent. A failed money read can never
  // become a zero, suppress a later retry or hide a genuine diary moment.
  await attempt('income', async () => {
    const rows = await loadTransactions(db, b, now);
    candidates.push(...incomeHistory(rows, now, timezone).history);
    const { value, beatPrevious } = eveningIncome(rows, now, timezone);
    if (value <= 0 || !(await reserveMoment(db, b.id, { key: dailyKey, pence: value }))) return;
    const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: timezone }).format(now);
    const summary = pounds(value) + ' recorded today.' + (beatPrevious ? ' Your strongest ' + weekday + ' in five weeks.' : '');
    await push(b.id, 'daily_money_summary', summary, { url: '/money' });
    result.summaries++;
  });
  await attempt('visits', async () => {
    const rows = await completedVisits(db, b.id, today);
    candidates.unshift(...visitHistory(rows, today).history);
  });
  await attempt('diary', async () => {
    const day = await checkDay(db, b, today);
    if (!day) return;
    if (!(await reserveMoment(db, b.id, day))) return;
    candidates.push({ kind: 'full', id: 'day-' + today, date: today });
  });

  // Rebuilding history is silent. Multiple thresholds on the same day
  // get one alert at most, with the rest visible on the page.
  const item = candidates.find(m => m.date === today && celebration(m));
  if (item) await attempt('milestone', async () => {
    if (!(await reserveMoment(db, b.id, { key: alertKey, moment: item.id }))) return;
    await push(b.id, 'milestone', celebration(item), { url: '/milestones' });
    result.milestones++;
  });
  return result;
}

export async function runMoneyMoments() {
  const now = new Date();
  const artists = await readAllMoney(() => supabase.from('beauticians')
    .select('id,timezone,working_hours', { count: 'exact' }).order('id'));
  const totals = { summaries: 0, milestones: 0, failures: 0 };
  for (const b of artists) {
    try {
      const result = await eveningForArtist(b, now);
      for (const key of Object.keys(totals)) totals[key] += result[key];
    } catch (error) {
      totals.failures++;
      logger.warn({ code: error?.code, beauticianId: b.id }, 'evening checks failed for artist');
    }
  }
  return totals;
}
