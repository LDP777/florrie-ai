import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
export const giftVoucherSchema = z.object({
  id: z.uuid().optional(),
  type: z.enum(['amount', 'treatment']).default('amount'),
  amount_cents: z.number().int().min(1).max(1000000).optional(),
  treatment_id: z.uuid().nullable().optional(),
  purchaser_name: z.string().trim().min(1).max(200),
  recipient_name: z.string().trim().min(1).max(200),
  recipient_email: z.union([z.email(), z.literal('')]).optional(),
  message: z.string().trim().max(5000).default(''),
  expires_months: z.union([z.literal(3), z.literal(6), z.literal(12)]).default(6),
}).refine(v => v.type === 'treatment' ? !!v.treatment_id : !!v.amount_cents, { message: 'Choose a voucher value or treatment.' });
export function giftVoucherRow(input, owner, treatment, now = new Date()) {
  const id = input.id || randomUUID();
  const expires = new Date(now);
  const day = expires.getUTCDate();
  expires.setUTCDate(1); expires.setUTCMonth(expires.getUTCMonth() + input.expires_months);
  expires.setUTCDate(Math.min(day, new Date(Date.UTC(expires.getUTCFullYear(), expires.getUTCMonth() + 1, 0)).getUTCDate()));
  return { id, beautician_id: owner, code: 'GIFT-' + createHash('sha256').update(id).digest('hex').slice(0, 12).toUpperCase(),
    type: input.type, treatment_id: treatment?.id || null, treatment_name: treatment?.name || null,
    amount_cents: treatment ? treatment.price_cents : input.amount_cents,
    remaining_cents: treatment ? treatment.price_cents : input.amount_cents,
    purchaser_name: input.purchaser_name, recipient_name: input.recipient_name,
    recipient_email: input.recipient_email || null, message: input.message, expires_at: expires.toISOString(), status: 'active' };
}
export function voucherAppliesTo(voucher, treatmentIds) {
  return voucher.type !== 'treatment' || (voucher.treatment_id && treatmentIds.includes(voucher.treatment_id));
}
