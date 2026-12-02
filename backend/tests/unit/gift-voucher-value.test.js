import { describe, it, expect } from 'vitest';
import { giftVoucherSchema, giftVoucherRow, voucherAppliesTo } from '../../src/lib/gift-vouchers.js';
import { completionTakingsCents, treatmentBalanceBeforeDeposit } from '../../src/lib/money-guards.js';
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
describe('gift voucher value', () => {
  it('creates spendable credit with a stable retry code and calendar-month expiry', () => {
    const input = giftVoucherSchema.parse({ id, amount_cents: 5000, purchaser_name: 'Buyer', recipient_name: 'Recipient', expires_months: 6 });
    const first = giftVoucherRow(input, owner, null, new Date('2026-08-31T10:00:00Z'));
    expect(first.remaining_cents).toBe(5000);
    expect(first.expires_at).toBe('2027-02-28T10:00:00.000Z');
    expect(giftVoucherRow(input, owner).code).toBe(first.code);
    expect(first).not.toHaveProperty('buyer_name');
  });
  it('uses the salon treatment value and restricts the eligible treatment', () => {
    const input = giftVoucherSchema.parse({ id, type: 'treatment', treatment_id: id, amount_cents: 1, purchaser_name: 'Buyer', recipient_name: 'Recipient' });
    const row = giftVoucherRow(input, owner, { id, name: 'Training demo treatment', price_cents: 6500 });
    expect(row.amount_cents).toBe(6500);
    expect(voucherAppliesTo(row, [id])).toBe(true);
    expect(voucherAppliesTo(row, [owner])).toBe(false);
    expect(voucherAppliesTo({ ...row, treatment_id: null }, [id])).toBeFalsy();
  });
  it('rejects empty buyers, invalid money and unsupported expiry options', () => {
    for (const bad of [{ amount_cents: -1 }, { amount_cents: 1.5 }, { purchaser_name: '' }, { expires_months: 99 }]) {
      expect(giftVoucherSchema.safeParse({ amount_cents: 5000, purchaser_name: 'Buyer', recipient_name: 'Recipient', ...bad }).success).toBe(false);
    }
  });
  it('never charges or records the spent voucher value as new appointment cash', () => {
    const appt = { price_cents: 6500, discount_cents: 5000, deposit_cents: 1000, deposit_paid: true };
    expect(treatmentBalanceBeforeDeposit(appt)).toBe(1500);
    expect(completionTakingsCents(appt)).toBe(500);
    expect(completionTakingsCents({ ...appt, discount_cents: 6500 })).toBe(0);
    expect(completionTakingsCents({ ...appt, discount_cents: 9000, discount_meta: { treatment_discount_cents: 5000 } })).toBe(500);
  });
});
