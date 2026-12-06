import { readAllMoney } from '../lib/read-all-money.js';
import { loadTransactions } from '../lib/money-records.js';
import { moneyDate, shiftDate } from '../lib/money-reporting.js';
import { visitHistory, incomeHistory, diaryHistory, legacyMoments } from '../lib/milestones.js';
import logger from '../lib/logger.js';

export function completedVisits(db, owner, today) {
  return readAllMoney(() => db.from('appointments')
    .select('id,client_id,starts_at,status', { count: 'exact' })
    .eq('beautician_id', owner).eq('status', 'completed')
    .lt('starts_at', shiftDate(today, 1) + 'T00:00:00Z').order('starts_at').order('id'));
}

export async function artistMilestones(db, artist, now = new Date()) {
  const timezone = artist.timezone || 'Europe/London';
  const today = moneyDate(now, timezone);
  const unavailable = [];
  async function read(section, work) {
    try { return await work(); }
    catch (error) {
      unavailable.push(section);
      logger.warn({ section, code: error?.code }, 'milestone section unavailable');
      return null;
    }
  }
  const [visits, income, log] = await Promise.all([
    read('visits', async () => {
      const rows = await completedVisits(db, artist.id, today);
      const upcoming = await read('upcoming bookings', () => readAllMoney(() => db.from('appointments')
        .select('id,client_id,starts_at,status', { count: 'exact' })
        .eq('beautician_id', artist.id).in('status',['confirmed','booked'])
        .gte('starts_at',today + 'T00:00:00Z').lt('starts_at',shiftDate(today,30) + 'T00:00:00Z')
        .order('starts_at').order('id')));
      return visitHistory(rows, today, upcoming && { rows: upcoming, now, timezone });
    }),
    read('income', async () => incomeHistory(await loadTransactions(db, artist, now), now, timezone)),
    read('diary', () => readAllMoney(() => db.from('florrie_decisions')
      .select('id,suggestion_payload,created_at', { count: 'exact' })
      .eq('beautician_id', artist.id).eq('suggestion_type', 'money_moment')
      .not('suggestion_payload->>key', 'like', 'daily:%')
      .order('created_at').order('id'))),
  ]);
  if (!visits && !income && !log) throw new Error('Milestones unavailable');
  const milestones = legacyMoments(log || [], income, today);
  const profiles = milestones.filter(m => m.key.startsWith('clients_')).map(m => ({
    id: m.key, kind: 'profiles', value: Number(m.key.slice(8)), date: moneyDate(m.at, timezone),
  }));
  const history = [...(visits?.history || []), ...(income?.history || []), ...diaryHistory(log || [], today), ...profiles]
    .sort((a,b) => b.date.localeCompare(a.date));
  // Only totals and calendar dates leave the server. The unversioned field
  // lets installed builds keep reading their original card format.
  return { today, history, goals: visits?.goals || [], busiest: visits?.busiest || null,
    best: income?.best || null, week: income?.week || null, unavailable, milestones };
}
