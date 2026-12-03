import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/services/notifications.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../src/middleware/auth.js', () => ({ requireAuth: vi.fn() }));
vi.mock('../../src/lib/logger.js', () => ({ default: { warn: vi.fn() } }));
import { createVoucherCommerceRouter } from '../../src/routes/voucher-commerce.js';
import { VoucherCommerceError } from '../../src/lib/voucher-commerce.js';

const owner = '00000000-0000-4000-8000-000000000001', id = '00000000-0000-4000-8000-000000000002', token = 'a'.repeat(64);
let server, base, service;
beforeEach(async () => {
  service = Object.fromEntries(['settings', 'saveSettings', 'orders', 'refund', 'retryDelivery', 'catalogue', 'purchase', 'status', 'cancelCheckout', 'gift', 'ownerGift', 'sendManualGift'].map(name => [name, vi.fn(async () => ({ status: 'ok' }))]));
  const app = express(); app.use(express.json());
  app.use('/api/voucher-commerce', createVoucherCommerceRouter(service, (req, res, next) => {
    if (req.get('Authorization') !== 'Bearer fictional') return res.status(401).json({ error: 'Sign in' });
    req.beautician = { id: owner }; next();
  }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}/api/voucher-commerce`;
});
afterEach(async () => { await new Promise(resolve => server.close(resolve)); });
const request = (path, body, auth = false, method = body ? 'POST' : 'GET') => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer fictional' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
describe('voucher commerce HTTP boundary', () => {
  it('guards owner reads and all mutations with authenticated owner scope', async () => {
    for (const path of ['/owner/settings', '/owner/orders']) expect((await request(path)).status).toBe(401);
    expect((await request(`/owner/orders/${id}/refund`, { confirm: true })).status).toBe(401);
    expect((await request(`/owner/orders/${id}/delivery`, { confirm_another_copy: true })).status).toBe(401);
    await request(`/owner/orders/${id}/refund`, { confirm: true }, true);
    expect(service.refund).toHaveBeenCalledWith(id, owner);
    await request(`/owner/orders/${id}/delivery`, { confirm_another_copy: true }, true);
    expect(service.retryDelivery).toHaveBeenCalledWith(id, owner, true);
  });
  it('rejects amount/owner injection and validates before calling a payment service', async () => {
    const body = { request_id: id, token, type: 'amount', amount_cents: 1, purchaser_name: 'Buyer', purchaser_email: 'buyer@example.test', recipient_name: 'Recipient', recipient_email: 'recipient@example.test', message: '' };
    const bad = await request('/public/fictional-salon/orders', body);
    expect(bad.status).toBe(400); expect((await bad.json()).can_edit).toBe(true);
    expect((await request('/public/fictional-salon/orders', { ...body, amount_cents: 5000, beautician_id: 'other' })).status).toBe(400);
    expect(service.purchase).not.toHaveBeenCalled();
    expect((await request('/public/fictional-salon/orders', { ...body, amount_cents: 5000 })).status).toBe(200);
    expect(service.purchase).toHaveBeenCalledWith('fictional-salon', expect.objectContaining({ amount_cents: 5000 }));
  });
  it('requires bearer proof for public status and cancellation', async () => {
    expect((await request(`/public/fictional-salon/orders/${id}/status`, {})).status).toBe(400);
    expect((await request(`/public/fictional-salon/orders/${id}/cancel`, { token })).status).toBe(400);
    const response = await request(`/public/fictional-salon/orders/${id}/status`, { token });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(service.status).toHaveBeenCalledWith('fictional-salon', id, token);
    await request(`/public/fictional-salon/orders/${id}/cancel`, { token, confirm: true });
    expect(service.cancelCheckout).toHaveBeenCalledWith('fictional-salon', id, token);
  });
  it('returns retryable failures without leaking provider or buyer details', async () => {
    service.purchase.mockRejectedValue(new Error('private buyer@example.test provider secret'));
    const response = await request('/public/fictional-salon/orders', { request_id: id, token, type: 'amount', amount_cents: 5000, purchaser_name: 'Buyer', purchaser_email: 'buyer@example.test', recipient_name: 'Recipient', recipient_email: 'recipient@example.test' });
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('private');
    service.status.mockRejectedValue(new VoucherCommerceError('Voucher purchase not found.', 404));
    expect((await request(`/public/fictional-salon/orders/${id}/status`, { token })).status).toBe(404);
  });
  it('keeps gift access private and scopes owner delivery to the authenticated artist', async () => {
    expect((await request('/public/fictional-salon/gift',{})).status).toBe(400);
    const response=await request('/public/fictional-salon/gift',{token:id});
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(service.gift).toHaveBeenCalledWith('fictional-salon',id);
    expect((await request(`/owner/vouchers/${id}/gift`)).status).toBe(401);
    expect((await request(`/owner/vouchers/${id}/delivery`,{email:'buyer@example.test',request_id:id})).status).toBe(401);
    expect((await request(`/owner/vouchers/${id}/delivery`,{email:'buyer@example.test',request_id:id,beautician_id:'other'},true)).status).toBe(400);
    await request(`/owner/vouchers/${id}/delivery`,{email:'BUYER@example.test',request_id:id},true);
    expect(service.sendManualGift).toHaveBeenCalledWith(owner,id,{email:'buyer@example.test',request_id:id,confirm_another_copy:false});
  });

});
