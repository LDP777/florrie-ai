import test from 'node:test';
import assert from 'node:assert/strict';
import { cashUpTotals } from './more-cash-up.js';
const now = new Date('2026-06-30T23:30:00Z');
const row = (id, type, amount_cents, extra = {}) => ({ id, type, amount_cents, status: 'completed', payment_method: 'card_online', created_at: now.toISOString(), ...extra });
test('cash-up matches Money, including refunds, tips, full payments and duplicate receipts', () => {
  const totals = cashUpTotals([
    row('1', 'full_payment', 5000, { stripe_payment_intent_id: 'pi_1' }),
    row('2', 'payment', 5000, { stripe_payment_intent_id: 'pi_1' }),
    row('3', 'refund', -1000), row('4', 'tip', 500, { payment_method: 'cash' }),
    row('5', 'late_cancel_fee', 2000, { payment_method: 'bank_transfer' }),
    row('6', 'payment', 9999, { status: 'pending' }),
  ], [{ date: '2026-07-01', amount_cents: 1000 }], '2026-07-01', 'Europe/London', now);
  assert.deepEqual(totals, { totalRevenue: 65, cashTaken: 5, cardTaken: 40, otherTaken: 20, tipsReceived: 5, expenses: 10 });
});
test('cash-up preserves a negative refund day and never invents appointment cash', () => {
  assert.equal(cashUpTotals([row('1', 'refund', -1000)], [], '2026-07-01', 'Europe/London', now).totalRevenue, -10);
  assert.equal(cashUpTotals([], [], '2026-07-01', 'Europe/London', now).totalRevenue, 0);
});
