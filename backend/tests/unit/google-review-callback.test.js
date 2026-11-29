import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import { signOAuthState } from '../../src/lib/oauth-state.js';

const callback = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/google-reviews.js', () => ({ createGoogleReviews: () => ({ callback }), reviewFingerprint: () => 'fingerprint' }));
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/middleware/auth.js', () => ({ requireAuth: (_req, _res, next) => next() }));
vi.mock('../../src/lib/ai-client.js', () => ({ default: class {} }));
vi.mock('../../src/lib/ai-permission.js', () => ({ requireAiPermission: (_req, _res, next) => next(), sendAiPermissionError: () => false }));
vi.mock('../../src/services/review-requests.js', () => ({ listReviewRequests: vi.fn() }));
vi.mock('../../src/services/review-request-settings.js', () => ({ readReviewRequestSettings: vi.fn(), saveReviewRequestSettings: vi.fn() }));
vi.mock('../../src/services/voice-profile.js', () => ({ buildVoiceGuide: () => '' }));

const { default: router } = await import('../../src/routes/google-reviews.js');
const app = express(); app.use('/api/google-reviews', router);
const server = createServer(app); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
afterAll(() => new Promise(resolve => server.close(resolve)));
const call = params => fetch(`http://127.0.0.1:${server.address().port}/api/google-reviews/callback?${new URLSearchParams(params)}`, { redirect: 'manual' });
const state = native => signOAuthState({ beauticianId: 'fictional-salon', purpose: 'google-reviews', native, nonce: 'fictional-nonce' });
beforeEach(() => { process.env.OAUTH_STATE_SECRET = 'fictional-callback-test-secret'; process.env.FRONTEND_URL = 'https://florrie.test'; callback.mockReset(); });

it('keeps an iPhone cancellation in the system browser with a way back to Florrie', async () => {
  const response = await call({ state: state(true), error: 'access_denied' });
  expect(response.status).toBe(200); expect(response.headers.get('location')).toBeNull();
  expect(await response.text()).toContain('Connection cancelled');
  expect(callback).not.toHaveBeenCalled();
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('cache-control')).toBe('no-store');
});
it('does not redirect a failed iPhone connection to a separate website sign-in', async () => {
  callback.mockRejectedValue(new Error('Expired state or failed token exchange'));
  const response = await call({ state: state(true), code: 'fictional-code' });
  const html = await response.text();
  expect(response.status).toBe(200); expect(html).toContain('Google connection not completed');
  expect(html).toContain('Close this browser to return to Florrie'); expect(html).not.toContain('fictional-code');
});
it('returns desktop cancellations to Reviews without attempting token exchange', async () => {
  const response = await call({ state: state(false), error: 'access_denied' });
  expect(response.status).toBe(302); expect(response.headers.get('location')).toBe('https://florrie.test/reviews?google=cancelled');
  expect(callback).not.toHaveBeenCalled();
});
it('only announces success after the service confirms the connection', async () => {
  callback.mockResolvedValue({ native: true });
  const response = await call({ state: state(true), code: 'fictional-code' });
  expect(await response.text()).toContain('return to Florrie and choose your business');
  expect(callback).toHaveBeenCalledOnce();
});
it('does not echo provider-controlled error text into its return page', async () => {
  const response = await call({ state: state(true), error: '<script>bad()</script>', error_description: 'secret' });
  const html = await response.text(); expect(html).toContain('Google connection not completed');
  expect(html).not.toContain('<script>'); expect(html).not.toContain('secret'); expect(callback).not.toHaveBeenCalled();
});
