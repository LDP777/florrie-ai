import { createHash } from 'node:crypto';
import { bookingChangeAccess } from './booking-self-service.js';

const review = 'Please message the salon so they can check your booking and payments before changing the treatment.';

// Shared by preview and commit. Only an uncomplicated, confirmed visit can be
// repriced here. No checkout, refund, waiver or new payment is implied.
export function switchTerms(appt, treatment, transactions, patchSatisfied = false) {
  const access = bookingChangeAccess(appt);
  if (appt.status !== 'confirmed' || !(access.hoursUntil > 0)) {
    return { error: 'Only an upcoming, confirmed appointment can be changed here. Please contact the salon.' };
  }
  if (access.withinCancellationWindow) {
    return { error: `Your visit is within the salon’s ${access.cancellationNoticeHours}-hour notice period. Please ask them about changing treatments.` };
  }
  if (appt.treatment_id === treatment.id) return { error: 'You already have this treatment booked.' };
  if (appt.extra_treatment_ids?.length) return { error: 'This visit includes several treatments. Please ask the salon to change one and keep the others.' };
  if (appt.discount_meta?.type === 'voucher') return { error: 'This booking uses a gift voucher. Please contact the salon to change its treatment so your voucher credit stays correct.' };
  if (appt.package_redemption || appt.client_package_id || appt.discount_cents || appt.discount_meta ||
      appt.payment_type === 'full' || ['pending', 'processing', 'refunded', 'disputed'].includes(appt.deposit_status) ||
      !Number.isInteger(treatment.duration_minutes) || treatment.duration_minutes <= 0 ||
      !Number.isInteger(treatment.price_cents) || treatment.price_cents <= 0) return { error: review };
  const payments = transactions.filter(t => !['failed', 'cancelled'].includes(t.status) && t.type !== 'tip');
  if (payments.length > 1 || payments.some(t => t.status !== 'completed' || t.type !== 'deposit')) return { error: review };
  const paid = !!(payments.length || appt.deposit_paid || (appt.stripe_payment_intent_id && appt.deposit_status === 'paid'));
  const deposit = paid ? (appt.deposit_amount_cents ?? appt.deposit_cents ?? payments[0]?.amount_cents) : 0;
  if (!Number.isInteger(deposit) || deposit < 0 || deposit > treatment.price_cents ||
      (payments.length && payments[0].amount_cents !== deposit) ||
      (!paid && (appt.deposit_cents > 0 || appt.deposit_amount_cents > 0 || appt.stripe_payment_intent_id))) return { error: review };

  const startsAt = String(appt.starts_at).slice(0, 19);
  const finish = minutes => new Date(Date.parse(startsAt + 'Z') + minutes * 60000).toISOString().slice(0, 19);
  const buffer = Math.max(appt.buffer_minutes || 0, treatment.buffer_minutes || 0);
  const quote = {
    previous: appt.treatments?.name || 'Your current treatment', previousPrice: appt.price_cents,
    treatmentId: treatment.id, name: treatment.name, startsAt,
    finishesAt: finish(treatment.duration_minutes), duration: treatment.duration_minutes,
    price: treatment.price_cents, paid: deposit, remaining: treatment.price_cents - deposit,
    patch: !!treatment.requires_patch_test && !patchSatisfied, consultation: !!(treatment.requires_consultation || treatment.consultation_form_id),
  };
  const endsAt = finish(quote.duration + buffer + (appt.extra_padding_minutes || 0));
  const revision = createHash('sha256').update(JSON.stringify([
    appt.id, appt.updated_at, appt.treatment_id, treatment.consultation_form_id, quote, endsAt,
  ])).digest('hex');
  return { quote: { ...quote, revision }, endsAt, buffer };
}

// Ranking is a convenience only. Never pick or price a replacement from
// popularity. Keep every eligibility check in the diary path.
export async function frequentReplacements(db, salon, original, eligible) {
  try {
    const { data, error } = await db.from('treatment_switch_counts').select('replacement_id,selections')
      .eq('beautician_id', salon).eq('original_id', original).gte('selections', 3)
      .order('selections', { ascending: false });
    if (error) return [];
    const allowed = new Set(eligible.map(t => t.id));
    return data.filter(row => allowed.has(row.replacement_id)).slice(0, 2).map(row => row.replacement_id);
  } catch { return []; }
}

export async function rememberReplacement(db, salon, original, replacement, logger) {
  try {
    const { error } = await db.rpc('count_treatment_switch', {
      p_salon: salon, p_original: original, p_replacement: replacement,
    });
    if (error) throw error;
  } catch {
    logger.warn('Could not count a confirmed treatment choice');
  }
}
