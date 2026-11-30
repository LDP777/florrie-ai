import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { AppleConsentError } from '../../src/lib/apple-sign-in.js';
import { createAppleAuthRouter } from '../../src/routes/apple-auth.js';
const owner = '11111111-1111-4111-8111-111111111111', session = '22222222-2222-4222-8222-222222222222';
const bearer = `x.${Buffer.from(JSON.stringify({ sub: owner, role: 'authenticated', session_id: session })).toString('base64url')}.x`;
let server, base;
const service = { enabled: vi.fn(), capture: vi.fn() }, auth = { getUser: vi.fn() };
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use('/apple', createAppleAuthRouter({ service, auth }));
  server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); base = `http://127.0.0.1:${server.address().port}/apple`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => { vi.clearAllMocks(); service.enabled.mockReturnValue(true); service.capture.mockResolvedValue({ captured: true, enabled: true }); auth.getUser.mockImplementation(async token => token === bearer ? { data: { user: { id: owner, user_metadata: { sub: 'attacker-metadata' } } } } : { error: new Error('invalid') }); });
const body = { authorizationCode: 'private-code-sentinel', identityToken: 'private-jwt-sentinel', nonce: 'ab'.repeat(32) };
const call = (value = body, token = bearer) => fetch(`${base}/native-token`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(value) });

describe('native Apple capture routes', () => {
  it('takes owner and session from the verified bearer only', async () => {
    const response = await call(); expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(service.capture).toHaveBeenCalledWith({ authId: owner, sessionId: session, ...body });
    expect(await response.json()).toEqual({ captured: true, enabled: true });
  });
  it('rejects forged owner, subject or session request properties before exchange', async () => {
    for (const property of ['authId', 'subject', 'sessionId', 'provider', 'appleUserId']) expect((await call({ ...body, [property]: 'victim' })).status).toBe(400);
    expect(service.capture).not.toHaveBeenCalled();
  });
  it('does not accept an invalid or missing bearer', async () => {
    for (const token of ['', 'bad']) expect((await call(body, token)).status).toBe(401);
    expect(service.capture).not.toHaveBeenCalled();
  });
  it('skips auth and token processing when disabled, with no key material in capability output', async () => {
    service.enabled.mockReturnValue(false);
    expect(await (await fetch(`${base}/native-capability`)).json()).toEqual({ enabled: false });
    expect(await (await call()).json()).toEqual({ enabled: false, captured: false });
    expect(auth.getUser).not.toHaveBeenCalled(); expect(service.capture).not.toHaveBeenCalled();
  });
  it('returns a fixed error without logging provider or bearer material', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      service.capture.mockRejectedValue(new Error('provider-private-sentinel'));
      const response = await call(), text = await response.text();
      expect(response.status).toBe(503); expect(text).not.toContain('private-'); expect(text).not.toContain(bearer); expect(log).not.toHaveBeenCalled();
      service.capture.mockRejectedValue(new AppleConsentError('APPLE_CODE_REPLAYED', 409));
      expect((await call()).status).toBe(409);
    } finally { log.mockRestore(); }
  });
});
