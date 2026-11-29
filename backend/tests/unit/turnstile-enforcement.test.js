import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifyTurnstile } from '../../src/middleware/turnstile.js';

const provider = vi.fn();
beforeEach(() => {
  vi.stubEnv('TURNSTILE_ENFORCE', 'true');
  vi.stubEnv('TURNSTILE_SECRET_KEY', 'fictional-test-secret');
  vi.stubGlobal('fetch', provider);
  provider.mockReset().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
async function submit(token = 'fictional-token') {
  const next = vi.fn();
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await verifyTurnstile({ body: { 'cf-turnstile-response': token }, ip: '192.0.2.1' }, res, next);
  return { next, res };
}

it.each(['', '   '])('refuses enforced verification with missing secret %j before any form action', async secret => {
  vi.stubEnv('TURNSTILE_SECRET_KEY', secret);
  const { next, res } = await submit();
  expect(next).not.toHaveBeenCalled(); expect(provider).not.toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(503);
});
it('preserves explicitly disabled verification without needing keys or a token', async () => {
  vi.stubEnv('TURNSTILE_ENFORCE', 'false'); vi.stubEnv('TURNSTILE_SECRET_KEY', '');
  const { next } = await submit(null);
  expect(next).toHaveBeenCalledOnce(); expect(provider).not.toHaveBeenCalled();
});
it('requires a token when enabled and accepts only a positive provider result', async () => {
  expect((await submit(null)).res.status).toHaveBeenCalledWith(400);
  expect(provider).not.toHaveBeenCalled();
  const { next } = await submit(); expect(next).toHaveBeenCalledOnce();
  const [url, options] = provider.mock.calls[0];
  expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
  expect(Object.fromEntries(options.body)).toEqual({ secret: 'fictional-test-secret', response: 'fictional-token', remoteip: '192.0.2.1' });
});
it('refuses a forged, expired or already used token', async () => {
  provider.mockResolvedValue({ ok: true, json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }) });
  const { next, res } = await submit();
  expect(next).not.toHaveBeenCalled(); expect(res.status).toHaveBeenCalledWith(400);
});
it.each(['network', 'non-json', 'http'])('does not bypass enforced security after a provider %s failure', async kind => {
  if (kind === 'network') provider.mockRejectedValue(new Error('Offline'));
  if (kind === 'non-json') provider.mockResolvedValue({ ok: true, json: async () => { throw new Error('Not JSON'); } });
  if (kind === 'http') provider.mockResolvedValue({ ok: false, status: 503, json: async () => ({ success: true }) });
  const { next, res } = await submit();
  expect(next).not.toHaveBeenCalled(); expect(res.status).toHaveBeenCalledWith(503);
});
