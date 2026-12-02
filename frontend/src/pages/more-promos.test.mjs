import test from 'node:test';
import assert from 'node:assert/strict';
import { promoFormPayload, promoStatus } from './more-promos.js';
const form = { code: ' summer ', discount_type: 'fixed', discount_value: '20.50', max_uses: '', valid_from: '2027-01-01', valid_until: '2027-02-01' };
test('pounds become pence, percentage stays a percentage', () => {
  assert.equal(promoFormPayload(form).discount_value, 2050);
  assert.equal(promoFormPayload({ ...form, discount_type: 'percentage', discount_value: '20' }).discount_value, 20);
  assert.throws(() => promoFormPayload({ ...form, discount_type: 'percentage', discount_value: '101' }));
  assert.throws(() => promoFormPayload({ ...form, max_uses: '1.5' }));
});
test('paused, future, expired and exhausted codes are distinct', () => {
  const code = { is_active: true, valid_from: '2027-01-01', valid_until: '2027-02-01' };
  const now = new Date('2027-01-15');
  assert.equal(promoStatus(code, now), 'active');
  assert.equal(promoStatus({ ...code, is_active: false }, now), 'paused');
  assert.equal(promoStatus({ ...code, max_uses: 1, current_uses: 1 }, now), 'used');
  assert.equal(promoStatus(code, new Date('2026-12-01')), 'scheduled');
  assert.equal(promoStatus(code, new Date('2027-03-01')), 'expired');
});
