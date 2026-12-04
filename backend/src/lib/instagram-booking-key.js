import { createHash } from 'node:crypto';

// Only the original Instagram thread may receive the private management link.
// Store a fingerprint on Checkout so changes to the client record fail closed.
export function instagramBookingKey(salon, client, recipient) {
  if (!salon || !client || !recipient) return null;
  return createHash('sha256').update(JSON.stringify([salon, client, recipient])).digest('hex');
}

// Both Stripe callbacks can race across servers. Claim one outbound message
// using its existing primary key (an application-defined UUIDv8).
export function receiptMessageId(appointmentId) {
  const bytes = createHash('sha256').update('instagram-booking-receipt/' + appointmentId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, '$1-$2-$3-$4-$5');
}

// Check the payment against the hold before either Stripe callback can mark it
// paid. A mismatched session needs reconciliation, never a second charge.
export async function matchingInstagramDeposit(db, session) {
  const m = session?.metadata;
  if (!m?.instagram_booking || session.mode !== 'payment' || session.currency !== 'gbp'
    || session.payment_status !== 'paid' || m.payment_type !== 'deposit' || !session.payment_intent) return null;
  const { data, error } = await db.from('appointments')
    .select('id, status, deposit_paid, deposit_cents, booked_via, management_token, beauticians(booking_slug)')
    .eq('id', m.appointment_id).eq('beautician_id', m.beautician_id).eq('client_id', m.client_id).maybeSingle();
  if (error) throw error;
  return data?.booked_via === 'ai_front_desk' && data.deposit_cents > 0 && data.deposit_cents === session.amount_total
    ? data : null;
}
