import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/middleware/require-plan.js', () => ({ paywall: vi.fn() }));
const { clientPrivacyAccess } = await import('../../src/middleware/client-privacy-access.js');
const id = '11111111-1111-4111-8111-111111111111';
describe('client privacy access after subscription expiry', () => {
  it.each([['GET', `/${id}/export`], ['DELETE', `/${id}`]])('passes %s %s to the authenticated owner route', (method, path) => {
    const billing = vi.fn(), next = vi.fn();
    clientPrivacyAccess(billing)({ method, path }, {}, next);
    expect(next).toHaveBeenCalledOnce(); expect(billing).not.toHaveBeenCalled();
  });
  it.each([['GET', '/'], ['GET', `/${id}`], ['POST', `/${id}/export`], ['PATCH', `/${id}`], ['DELETE', '/all'], ['GET', `/${id}/export/anything`]])('keeps %s %s subject to normal billing rules', (method, path) => {
    const billing = vi.fn(), next = vi.fn();
    clientPrivacyAccess(billing)({ method, path }, {}, next);
    expect(billing).toHaveBeenCalledOnce(); expect(next).not.toHaveBeenCalled();
  });
});
