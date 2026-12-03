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

const escape = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function giftVoucherUrl(slug, voucher, appUrl) {
  if (!voucher.gift_token) return null;
  const url = new URL(`/gift-vouchers/${encodeURIComponent(slug)}/gift`, appUrl);
  url.hash = `gift=${voucher.gift_token}`;
  return url.href;
}
export function voucherDeliveryEmail(order, voucher, kind, appUrl) {
  const amount = `£${(voucher.remaining_cents / 100).toFixed(2)}`;
  const expiry = voucher.expires_at ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }).format(new Date(voucher.expires_at)) : null;
  const url = new URL(`/book/${encodeURIComponent(order.booking_slug)}`, appUrl).href;
  const giftUrl = giftVoucherUrl(order.booking_slug, voucher, appUrl);
  const subject = kind === 'buyer' ? `Your ${order.business_name} gift voucher receipt` : `A gift voucher for ${order.recipient_name}`;
  const intro = kind === 'buyer' ? `Thank you, ${order.purchaser_name}. You bought a ${order.business_name} voucher for ${order.recipient_name}.`
    : `${order.purchaser_name} has sent you a gift voucher for ${order.business_name}.`;
  const details = `Value: ${amount}${voucher.treatment_name ? `, for ${voucher.treatment_name}` : ''}.${expiry ? ` Valid until ${expiry}.` : ''}`;
  const instructions = 'Enter this code when booking, or show it to the business. Keep it safe: anyone with the code can use its remaining credit.';
  return { to: kind === 'buyer' ? order.purchaser_email : order.recipient_email, subject,
    text: `${intro}\n\n${details}\nVoucher code: ${voucher.code}\n${order.message ? `\n${order.message}\n` : ''}\n${giftUrl ? `Open, print or share your gift card: ${giftUrl}\n` : ''}${instructions}\nBook: ${url}\n\nContact ${order.business_name} about your voucher or a refund.`,
    html: `<div style="background:#fbf6f1;padding:36px 18px;color:#241b17;font-family:'Plus Jakarta Sans',Arial,sans-serif"><div style="max-width:520px;margin:auto;text-align:center"><p style="font-size:13px;letter-spacing:2px">${escape(order.business_name)}</p><h1 style="font-family:'Playfair Display',Georgia,serif;font-size:36px;font-weight:400;margin:24px 0">A little time for you.</h1><p style="font-size:14px;line-height:1.7">${escape(intro)}</p><div style="border:1px solid #e3cbd3;border-radius:22px;background:#fffaf7;padding:30px 22px;margin:28px 0"><p style="color:#92405e;font-size:12px;letter-spacing:2px">A GIFT FOR ${escape(String(order.recipient_name || 'someone special').toUpperCase())}</p><p style="font-family:'Playfair Display',Georgia,serif;font-size:48px;margin:18px 0;color:#92405e">${escape(amount)}</p>${voucher.treatment_name ? `<p>${escape(voucher.treatment_name)}</p>` : ''}${order.message ? `<p style="font-size:16px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere">${escape(order.message)}</p>` : ''}<p style="font-size:13px">From ${escape(order.purchaser_name)}</p><p style="border-top:1px solid #e3cbd3;padding-top:20px;font-size:15px;letter-spacing:1px;overflow-wrap:anywhere">${escape(voucher.code)}</p>${expiry ? `<p style="font-size:12px;color:#6b5d54">Valid until ${escape(expiry)}</p>` : ''}</div><p><a href="${escape(giftUrl || url)}" style="display:inline-block;background:#92405e;color:white;border-radius:28px;padding:16px 28px;text-decoration:none;font-weight:bold">${giftUrl ? 'Open your gift card' : 'Book your treatment'}</a></p><p style="font-size:13px;line-height:1.7">${giftUrl ? 'Save it for yourself, print it or share it with someone special.<br>' : ''}${escape(instructions)}</p><p style="font-size:12px;line-height:1.7;color:#6b5d54">Contact ${escape(order.business_name)} about your voucher or a refund.<br>Sent with Florrie</p></div></div>`,
  };
}
