import { parseMoneyInput } from '../lib/money-view.js';
export function promoStatus(code, now = new Date()) {
  if (new Date(code.valid_until) < now) return 'expired';
  if (code.max_uses != null && (code.current_uses || 0) >= code.max_uses) return 'used';
  if (!code.is_active) return 'paused';
  if (new Date(code.valid_from) > now) return 'scheduled';
  return 'active';
}
export function promoFormPayload(form) {
  const value = form.discount_type === 'fixed' ? parseMoneyInput(form.discount_value) : Number(form.discount_value);
  if (!Number.isSafeInteger(value) || value <= 0 || (form.discount_type === 'percentage' && value > 100)) throw new Error('Enter a percentage from 1 to 100, or a valid amount in pounds.');
  const max = form.max_uses === '' ? null : Number(form.max_uses);
  if (max !== null && (!Number.isSafeInteger(max) || max < 1)) throw new Error('Enter a whole number of uses, or leave it blank.');
  const from = new Date(form.valid_from + 'T00:00:00');
  const until = new Date(form.valid_until + 'T23:59:59.999');
  if (!form.code.trim() || !Number.isFinite(from.getTime()) || !Number.isFinite(until.getTime()) || until <= from) throw new Error('Add a code and a valid start and end date.');
  return { code: form.code.trim().toUpperCase(), discount_type: form.discount_type, discount_value: value, max_uses: max, valid_from: from.toISOString(), valid_until: until.toISOString() };
}
export function promoView(code) {
  return { ...code, type: code.discount_type === 'percentage' ? 'percent' : 'fixed', value: code.discount_value,
    maxUses: code.max_uses, used: code.current_uses || 0, status: promoStatus(code), treatments: [], expiresAt: code.valid_until, createdAt: code.created_at };
}
