import { beforeAll, afterAll, beforeEach, afterEach, it, expect, vi } from 'vitest';
import express from 'express';
const state = vi.hoisted(() => ({ rows: {}, readError: false, writes: 0 }));
vi.mock('../../src/config.js', () => ({ supabase: { from: () => {
  let owner;
  const q = { select: () => q, eq: (key, value) => { if (key === 'id') owner = value; return q; },
    update: () => { state.writes++; return q; },
    single: async () => ({ data: state.rows[owner] ? { ...state.rows[owner] } : null, error: state.readError ? { message: 'private database error' } : null }) };
  return q;
} } }));
vi.mock('../../src/middleware/auth.js', () => ({ requireAuth: (req, res, next) => {
  if (req.headers.authorization !== 'Bearer owner-session') return res.status(401).json({ error: 'Sign in' });
  req.beautician = { id: 'owner' }; next();
} }));
vi.mock('../../src/lib/logger.js', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const { default: router } = await import('../../src/routes/instagram.js');
const realFetch = global.fetch;
let server, base, provider;
beforeAll(async () => {
  const app = express(); app.use(express.json(), router);
  server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => {
  state.rows = { owner: { instagram_page_id: 'owner-ig', instagram_page_token: 'owner-token', instagram_dm_mode: 'off' },
    other: { instagram_page_id: 'other-ig', instagram_page_token: 'other-token' } };
  state.readError = false; state.writes = 0;
  provider = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true }) }));
  vi.stubGlobal('fetch', provider);
});
afterEach(() => vi.unstubAllGlobals());
const post = (body = {}, auth = true) => realFetch(base + '/message-setup', { method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer owner-session' } : {}) }, body: JSON.stringify(body) });

it('requires the owner session before reading or contacting Instagram', async () => {
  expect((await post({}, false)).status).toBe(401); expect(provider).not.toHaveBeenCalled();
});
it('subscribes only the authenticated salon, with no token or reply-setting writes', async () => {
  const response = await post({ beautician_id: 'other', access_token: 'injected-token' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ webhook_subscribed: true, account_id: 'owner-ig' });
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(provider).toHaveBeenCalledTimes(1);
  const [url, options] = provider.mock.calls[0];
  expect(new URL(url).searchParams.get('access_token')).toBe('owner-token');
  expect(new URL(url).searchParams.get('subscribed_fields')).toBe('messages');
  expect(options.method).toBe('POST'); expect(options.signal).toBeInstanceOf(AbortSignal);
  expect(state.writes).toBe(0); expect(state.rows.owner.instagram_dm_mode).toBe('off');
});
it.each([{}, { success: false }, { success: 'true' }])('does not claim success from an unconfirmed provider response %j', async body => {
  provider.mockResolvedValue({ ok: true, status: 200, json: async () => body });
  expect((await post()).status).toBe(503);
});
it('makes an expired or under-permissioned grant actionable without exposing provider data', async () => {
  provider.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { code: 190, message: 'private-token-details' } }) });
  const response = await post();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'Reconnect Instagram and approve message access.', needs_reconnect: true });
});
it('does not contact Instagram when the saved account is missing or unreadable', async () => {
  state.readError = true; expect((await post()).status).toBe(503);
  state.readError = false; state.rows.owner = null; expect((await post()).status).toBe(409);
  expect(provider).not.toHaveBeenCalled();
});
it('cannot mark a replacement account ready after an in-flight subscription', async () => {
  provider.mockImplementation(async () => {
    state.rows.owner.instagram_page_token = 'new-token';
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  const response = await post(); expect(response.status).toBe(409);
  expect((await response.json()).error).toContain('changed'); expect(state.writes).toBe(0);
});
it('returns a retry after a timeout without leaking request credentials', async () => {
  provider.mockRejectedValue(new Error('https://provider?access_token=private-token'));
  const response = await post(); expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private-token');
});
