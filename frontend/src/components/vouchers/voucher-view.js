import { voucherIsActive } from '../../pages/more-reliability.js';

export const creditLeft = voucher => Math.max(0, Number(voucher.remaining_cents ?? voucher.amount_cents) || 0);
export const voucherMoney = cents => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: cents % 100 ? 2 : 0 }).format((cents || 0) / 100);
export const voucherDate = value => value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }) : 'No expiry';
export function voucherState(voucher) {
  if (voucherIsActive(voucher)) return creditLeft(voucher) < voucher.amount_cents ? 'Part used' : 'Ready to use';
  if (voucher.status === 'cancelled') return 'Cancelled';
  if (voucher.status === 'redeemed' || creditLeft(voucher) === 0) return 'Used';
  return 'Expired';
}
export function matchesVoucher(voucher, query) {
  const term = query.trim().toLowerCase();
  return !term || [voucher.recipient_name, voucher.purchaser_name, voucher.code, voucher.treatment_name].some(value => String(value || '').toLowerCase().includes(term));
}
