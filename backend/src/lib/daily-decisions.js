import { salonCheck } from './salon-check.js';
import { matchGapClients } from './gap-offer-matches.js';

const care = new Set(['review', 'timing_review', 'check_record']);
export function decisionsForVisits(visits) {
  if (!Array.isArray(visits)) return [];
  // One decision per visit. The record also shows any outstanding forms.
  return visits
    .flatMap(({ id, client, name, when, patch, forms, confirmation, canArrange, within72 }) => {
      const kind = care.has(patch) ? patch : forms ? 'forms' : confirmation ? 'confirmation' : null;
      if (!kind) return [];
      return [{ kind, id, when, client, name, forms, confirmation, canArrange, within72 }];
    })
    .sort((a, b) => Number(!care.has(a.kind)) - Number(!care.has(b.kind)) || a.when.localeCompare(b.when));
}

export function chooseOpenings(gaps, menu, now, people, requests, appointments) {
  const ranked = gaps
    .map((original) => {
      // Lead time can rule out the start of an otherwise free window. Use the
      // first time a client can actually book in both the offer and the post.
      const first = Math.min(...original.fits.map((t) => t.first));
      const start =
        String(Math.floor(first / 60)).padStart(2, '0') + ':' + String(first % 60).padStart(2, '0');
      const [h, m] = original.end.split(':').map(Number);
      const gap = { ...original, start, duration_minutes: h * 60 + m - first };
      const matches = matchGapClients(people, gap, requests, appointments, now, menu).filter((p) => p.reason);
      const score = matches.some((p) => p.waiting)
        ? 3
        : matches.some((p) => !p.overdue && !p.returning)
          ? 2
          : matches.length
            ? 1
            : 0;
      const { date, end, dayLabel, duration_minutes, manual } = gap;
      return {
        score,
        kind: 'gap',
        gap: { date, start, end, dayLabel, duration_minutes, manual },
        treatment: gap.fits.find((t) => t.first === first)?.name,
        options: gap.fits.length,
        matches: matches.map(({ name, reason, overdue }) => ({ name, reason, overdue: !!overdue })),
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.gap.date.localeCompare(b.gap.date) ||
        b.matches.length - a.matches.length ||
        a.gap.start.localeCompare(b.gap.start),
    );
  // Avoid suggesting the same group three times when several times would fit.
  const chosen = [];
  for (const item of ranked) {
    if (chosen.some((p) => p.gap.date === item.gap.date)) continue;
    if (!item.score && (chosen.length || item.gap.manual)) continue;
    const { score, ...entry } = item;
    chosen.push(entry);
    if (chosen.length === 3) break;
  }
  return chosen;
}

async function result(query, field = 'data') {
  try {
    const r = await query.abortSignal(AbortSignal.timeout(5000));
    return r.error ? null : (r[field] ?? null);
  } catch {
    return null;
  }
}

export async function dailyDecisions(db, owner, now = new Date()) {
  const [check, links, reviews, visits, receipts] = await Promise.all([
    salonCheck(db, owner, now, { detailed: true }),
    result(
      db
        .from('salon_profile_links')
        .select('thread_id')
        .eq('beautician_id', owner)
        .is('approved_at', null)
        .not('requested_at', 'is', null)
        .gt('expires_at', now.toISOString())
        .order('expires_at'),
    ),
    result(
      db
        .from('outbound_sends')
        .select('id', { count: 'exact', head: true })
        .eq('beautician_id', owner)
        .eq('message_type', 'review_request')
        .eq('status', 'pending_approval'),
      'count',
    ),
    result(
      db
        .from('appointments')
        .select('id')
        .eq('beautician_id', owner)
        .eq('status', 'completed')
        .gte('ends_at', new Date(+now - 30 * 86400000).toISOString())
        .limit(1),
    ),
    result(db.rpc('salon_receipt_checks', { p_owner: owner })),
  ]);
  const missing = [];
  if (!check.visits || check.visits.some((v) => !v.patch)) missing.push('some client checks');
  if (!links) missing.push('profile requests');
  if (reviews === null || !check.reviews || !visits) missing.push('reviews');
  if (check.costs === null) missing.push('regular costs');
  if (!receipts) missing.push('card receipts');
  const actions = decisionsForVisits(check.visits);
  for (const link of links || []) actions.push({ kind: 'link', thread: link.thread_id });
  if (reviews > 0) actions.push({ kind: 'reviews', count: reviews });
  else if (visits?.length && ['link', 'start'].includes(check.reviews))
    actions.push({ kind: 'setupReviews', mode: check.reviews });
  if (receipts?.length) actions.push({ kind: 'receipts', count: receipts.length });
  if (check.costs > 0) actions.push({ kind: 'costs', count: check.costs });
  const blocked72 = missing.includes('some client checks')
    ? null
    : check.visits.filter((v) => v.within72 && v.forms && care.has(v.patch)).length;
  return { actions, missing, blocked72, checkedAt: now.toISOString() };
}
