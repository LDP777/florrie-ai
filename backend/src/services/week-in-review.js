// The Sunday notification and the private report use the same seven salon dates.
import { reviewPeriod, weeklyResults } from '../lib/weekly-results.js';
import { readAllMoney } from '../lib/read-all-money.js';
import { loadTransactions } from '../lib/money-records.js';
import { supabase } from '../config.js';
import logger from '../lib/logger.js';
import { pushTeamUpdate } from './push-notifications.js';

function isoWeek(d = new Date()) {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((date - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export async function computeWeekReview(beauticianId, { now = new Date(), timezone = 'Europe/London', end, db = supabase } = {}) {
  const period = reviewPeriod(now, timezone || 'Europe/London', end);
  const all = (table, columns, filter) => readAllMoney(() =>
    filter(db.from(table).select(columns, { count: 'exact' }).eq('beautician_id', beauticianId))
      .order('created_at').order('id'));
  const within = q => q.gte('created_at',period.start).lt('created_at',period.until);
  const [appointments, replies, offers, nudges, transactions, direct] = await Promise.all([
    all('appointments','id,client_id,created_at,starts_at,ends_at,status,ai_booked,booked_via,price_cents',within),
    all('messages','id,created_at,authored_by,ai_handled,digital_employee,send_status,external_message_id,whatsapp_message_id,delivered_at',
      q => within(q).eq('direction','outbound').eq('authored_by','ai').eq('ai_handled',true)),
    all('messages','id,client_id,created_at,template_name,send_status',
      q => q.eq('direction','outbound').like('template_name','gap_offer/%').lt('created_at',period.until)),
    all('ai_actions','id,client_id,created_at,outcome',
      q => q.in('action_type',['rebook_nudge','comeback']).eq('outcome','success')
        .gte('created_at',new Date(Date.parse(period.start)-7*86400000).toISOString()).lt('created_at',period.until)),
    // Reconcile across dates before filtering. A refund can arrive weeks after a deposit.
    loadTransactions(db,{id:beauticianId},now),
    all('appointments','id,created_at',q => q.or('ai_booked.eq.true,booked_via.eq.ai_front_desk').lt('created_at',period.until)),
  ]);
  return weeklyResults({period, appointments, replies, offers, nudges, transactions, directIds:new Set(direct.map(a=>a.id))});
}

/**
 * "about 40 minutes" / "about 2 hours", or null when nothing was saved.
 *
 * Null is the point: every caller has to decide what to say when the honest
 * answer is nothing, instead of being handed a "0" or a rounded-up "1" to
 * print unchallenged.
 *
 * @param {number} minutes
 * @returns {string|null}
 */
export function formatTimeSaved(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (m <= 0) return null;
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const hours = Math.floor(m / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}${m % 60 ? ' ' + formatTimeSaved(m % 60) : ''}`;
}

function buildPushCopy(stats) {
  const bits = [];
  if (stats.ai_bookings > 0) bits.push(`booked ${stats.ai_bookings} appointment${stats.ai_bookings === 1 ? '' : 's'}`);
  if (stats.messages_answered > 0) bits.push(`answered ${stats.messages_answered} message${stats.messages_answered === 1 ? '' : 's'}`);
  if (stats.gaps_filled > 0) bits.push(`${stats.gaps_filled} gap${stats.gaps_filled === 1 ? '' : 's'} booked after an offer`);
  if (stats.brought_back > 0) bits.push(`${stats.brought_back} rebooked after a reminder`);
  if (!bits.length) return null; // a quiet week sends nothing
  const saved = formatTimeSaved(stats.minutes_saved);
  return `Your week with Florrie · ${bits.join(', ')}${saved ? `. About ${saved} saved` : ''}. 🌸`;
}

/**
 * Hourly tick: Sunday evening (18:00-21:00 salon time), once per ISO week.
 */
export async function runWeekInReview() {
  const { data: beauticians, error } = await supabase
    .from('beauticians')
    .select('id, timezone')
    .limit(500);
  if (error) {
    logger.warn({ err: error }, 'week in review: beautician list failed');
    return { sent: 0 };
  }

  const week = isoWeek();
  let sent = 0;

  for (const b of beauticians || []) {
    try {
      const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: b.timezone || 'Europe/London',
        hour: '2-digit', hour12: false, weekday: 'long',
      });
      const parts = Object.fromEntries(fmt.formatToParts(new Date()).map(p => [p.type, p.value]));
      if (parts.weekday !== 'Sunday') continue;
      const hour = parseInt(parts.hour, 10);
      if (hour < 18 || hour >= 21) continue;

      const { data: prior } = await supabase
        .from('florrie_decisions')
        .select('id')
        .eq('beautician_id', b.id)
        .eq('suggestion_type', 'week_in_review')
        .contains('suggestion_payload', { week })
        .limit(1);
      if (prior?.length) continue;

      const stats = await computeWeekReview(b.id, {timezone:b.timezone});
      const copy = buildPushCopy(stats);

      const { error: markErr } = await supabase.from('florrie_decisions').insert({
        beautician_id: b.id,
        suggestion_type: 'week_in_review',
        suggestion_payload: { week, ...stats, skipped: !copy },
        // must satisfy the response CHECK (yes/no/tweak/dismissed)
        response: copy ? 'yes' : 'no',
        acted_on: !!copy,
      });
      if (markErr) {
        logger.error({ err: markErr, beauticianId: b.id }, 'week in review: dedupe insert FAILED, skipping push to avoid repeats');
        continue;
      }

      if (copy) {
        await pushTeamUpdate(b.id, 'weekly_review', copy, { url: '/week-review?end=' + stats.to });
        sent++;
      }
    } catch (err) {
      logger.warn({ err, beauticianId: b.id }, 'week in review: one beautician failed');
    }
  }

  if (sent) logger.info({ sent }, 'week in review: run complete');
  return { sent };
}
