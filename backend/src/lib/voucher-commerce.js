import { createHash } from 'node:crypto';
import { z } from 'zod';
import { totalApplicationFee } from './platform-fees.js';

export const VOUCHER_AMOUNTS = [2000, 2500, 3000, 4000, 5000, 7500, 10000];
export const voucherShopSchema = z.object({ enabled: z.boolean(), expires_months: z.union([z.literal(3), z.literal(6), z.literal(12)]) }).strict();
export const voucherOrderSchema = z.object({
  request_id: z.uuid(), token: z.string().regex(/^[a-f0-9]{64}$/),
  type: z.enum(['amount', 'treatment']), amount_cents: z.number().int().optional(), treatment_id: z.uuid().optional(),
  purchaser_name: z.string().trim().min(1).max(150), purchaser_email: z.email().max(254).transform(v => v.toLowerCase()),
  recipient_name: z.string().trim().min(1).max(150), recipient_email: z.email().max(254).transform(v => v.toLowerCase()),
  message: z.string().trim().max(1000).default(''),
}).strict().refine(v => v.type === 'treatment' ? !!v.treatment_id : VOUCHER_AMOUNTS.includes(v.amount_cents), { message: 'Choose a voucher value or treatment.' });
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export const orderFingerprint = input => tokenHash(JSON.stringify({ type: input.type, amount_cents: input.type === 'amount' ? input.amount_cents : null,
  treatment_id: input.type === 'treatment' ? input.treatment_id : null, purchaser_name: input.purchaser_name, purchaser_email: input.purchaser_email,
  recipient_name: input.recipient_name, recipient_email: input.recipient_email, message: input.message }));
export const providerId = object => typeof object === 'string' ? object : object?.id;

export class VoucherCommerceError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}
export function voucherCheckoutPayload(order, token, appUrl, now = new Date()) {
  const base = new URL(`/gift-vouchers/${encodeURIComponent(order.booking_slug)}`, appUrl);
  base.searchParams.set('purchase', order.id);
  base.hash = `token=${token}`;
  const cancel = new URL(base); cancel.searchParams.set('cancelled', '1');
  // The brace placeholder must reach Stripe without URLSearchParams encoding it.
  const success = `${base.origin}${base.pathname}${base.search}&session_id={CHECKOUT_SESSION_ID}${base.hash}`;
  const metadata = { type: 'gift_voucher', voucher_order_id: order.id, beautician_id: order.beautician_id };
  return { mode: 'payment', payment_method_types: ['card'], client_reference_id: order.id, customer_email: order.purchaser_email,
    expires_at: Math.floor(+now / 1000) + 3600, success_url: success, cancel_url: cancel.href, metadata,
    line_items: [{ quantity: 1, price_data: { currency: 'gbp', unit_amount: order.amount_cents,
      product_data: { name: `${order.business_name} gift voucher`, description: order.treatment_name || `£${(order.amount_cents / 100).toFixed(2)} voucher` } } }],
    payment_intent_data: { metadata, application_fee_amount: totalApplicationFee(order.amount_cents), transfer_data: { destination: order.stripe_account_id } },
  };
}

export function verifyVoucherPayment(order, session, intent, charge) {
  const meta = session.metadata || {};
  if (session.id !== order.checkout_session_id || session.client_reference_id !== order.id || meta.type !== 'gift_voucher'
    || meta.voucher_order_id !== order.id || meta.beautician_id !== order.beautician_id || session.mode !== 'payment'
    || session.payment_status !== 'paid' || session.currency !== 'gbp' || session.amount_total !== order.amount_cents
    || providerId(session.payment_intent) !== intent?.id || intent.status !== 'succeeded' || intent.currency !== 'gbp'
    || intent.amount_received !== order.amount_cents || intent.amount !== order.amount_cents
    || intent.metadata?.voucher_order_id !== order.id || intent.metadata?.beautician_id !== order.beautician_id
    || intent.metadata?.type !== 'gift_voucher' || providerId(intent.transfer_data?.destination) !== order.stripe_account_id
    || providerId(intent.latest_charge) !== charge?.id || providerId(charge?.payment_intent) !== intent.id || charge.paid !== true
    || charge.amount !== order.amount_cents || charge.currency !== 'gbp' || !Number.isSafeInteger(charge.amount_refunded)
    || !Number.isSafeInteger(charge.created) || charge.created <= 0
    || charge.amount_refunded < 0 || charge.amount_refunded > order.amount_cents) {
    throw new VoucherCommerceError('Payment details could not be verified. Contact the business.', 409);
  }
  return { intent: intent.id, charge: charge.id, refunded: charge.amount_refunded };
}

export { giftVoucherUrl, voucherDeliveryEmail } from './voucher-email.js';
