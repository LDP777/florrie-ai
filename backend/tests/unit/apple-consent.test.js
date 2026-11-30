import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { encrypt, decrypt } from '../../src/lib/crypto.js';
import { APPLE_ISSUER, APPLE_NATIVE_CLIENT_ID, appleConsentConfig, appleClientSecret, appleHash, createAppleIdentityVerifier, AppleConsentError, verifiedSupabaseSessionId } from '../../src/lib/apple-sign-in.js';
import { createAppleConsentService, createAppleConsentStore } from '../../src/services/apple-consent.js';
import { createDeletionOperations, CleanupReviewRequired } from '../../src/services/account-deletion-operations.js';

const clock = Date.parse('2026-11-30T00:00:00Z'), seconds = clock / 1000;
const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = { ...apple.publicKey.export({ format: 'jwk' }), kid: 'apple-key', use: 'sig', alg: 'RS256' };
const env = { APPLE_CONSENT_CLEANUP_ENABLED: 'true', APPLE_NATIVE_CLIENT_ID,
  APPLE_SIGN_IN_TEAM_ID: 'TEAM123456', APPLE_SIGN_IN_KEY_ID: 'KEY1234567',
  APPLE_SIGN_IN_PRIVATE_KEY: signing.privateKey.export({ type: 'pkcs8', format: 'pem' }), ENCRYPTION_KEY: '12'.repeat(32) };
const userId = '11111111-1111-4111-8111-111111111111', sessionId = '22222222-2222-4222-8222-222222222222';
const nonce = 'ab'.repeat(32), code = 'synthetic-code-private-sentinel';
const claims = { iss: APPLE_ISSUER, aud: APPLE_NATIVE_CLIENT_ID, sub: 'apple-owner', nonce: appleHash(nonce), iat: seconds, exp: seconds + 3600 };
function jwt(overrides = {}, header = {}) {
  const prefix = [ { alg: 'RS256', kid: 'apple-key', ...header }, { ...claims, ...overrides } ].map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return `${prefix}.${sign('RSA-SHA256', Buffer.from(prefix), apple.privateKey).toString('base64url')}`;
}
const keysResponse = () => ({ ok: true, json: async () => ({ keys: [publicJwk] }) });

describe('Apple cryptographic verification', () => {
  it('requires the explicit gate, exact native audience, server encryption key and a P-256 signing key', () => {
    expect(appleConsentConfig(env)).not.toBeNull();
    for (const change of [{ APPLE_CONSENT_CLEANUP_ENABLED: 'false' }, { APPLE_NATIVE_CLIENT_ID: 'foreign' }, { APPLE_SIGN_IN_TEAM_ID: '' }, { APPLE_SIGN_IN_PRIVATE_KEY: 'not-a-key' }, { ENCRYPTION_KEY: '' }]) expect(appleConsentConfig({ ...env, ...change })).toBeNull();
  });
  it('signs a short-lived ES256 client secret with the configured app ID', () => {
    const secret = appleClientSecret(appleConsentConfig(env), clock), parts = secret.split('.');
    expect(JSON.parse(Buffer.from(parts[0], 'base64url'))).toEqual({ alg: 'ES256', kid: env.APPLE_SIGN_IN_KEY_ID });
    expect(JSON.parse(Buffer.from(parts[1], 'base64url'))).toEqual({ iss: env.APPLE_SIGN_IN_TEAM_ID, sub: APPLE_NATIVE_CLIENT_ID, aud: APPLE_ISSUER, iat: seconds - 30, exp: seconds + 300 });
    expect(verify('sha256', Buffer.from(parts.slice(0, 2).join('.')), { key: signing.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'))).toBe(true);
  });
  it('accepts only a signed, fresh token with this nonce, subject and audience', async () => {
    const request = vi.fn(async () => keysResponse()), verifyToken = createAppleIdentityVerifier({ request, now: () => clock });
    const options = { nonce: appleHash(nonce), subject: 'apple-owner', code };
    expect((await verifyToken(jwt(), options)).sub).toBe('apple-owner');
    expect((await verifyToken(jwt({ c_hash: createHash('sha256').update(code).digest().subarray(0, 16).toString('base64url') }), options)).sub).toBe('apple-owner');
    for (const changes of [{ iss: 'https://attacker.test' }, { aud: 'wrong-app' }, { aud: [APPLE_NATIVE_CLIENT_ID, 'wrong-app'] }, { sub: 'victim' }, { nonce: 'wrong' }, { exp: seconds }, { iat: seconds + 61 }, { iat: seconds - 601 }, { nbf: seconds + 500 }, { c_hash: 'wrong' }]) {
      await expect(verifyToken(jwt(changes), options)).rejects.toMatchObject({ code: 'APPLE_IDENTITY_INVALID' });
    }
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('https://appleid.apple.com/auth/keys');
  });
  it('rejects tampering and header key/algorithm injection without following a supplied URL', async () => {
    const request = vi.fn(async () => keysResponse()), verifyToken = createAppleIdentityVerifier({ request, now: () => clock });
    for (const header of [{ alg: 'none' }, { alg: 'HS256' }, { jku: 'https://attacker.test/key' }, { jwk: publicJwk }, { crit: ['any'] }]) await expect(verifyToken(jwt({}, header))).rejects.toBeInstanceOf(AppleConsentError);
    expect(request).not.toHaveBeenCalled();
    const original = jwt().split('.'); original[1] = Buffer.from(JSON.stringify({ ...claims, sub: 'tampered' })).toString('base64url');
    await expect(verifyToken(original.join('.'))).rejects.toBeInstanceOf(AppleConsentError);
  });
  it('does not expose raw fetch failures containing credentials', async () => {
    const verifyToken = createAppleIdentityVerifier({ request: async () => { throw new Error('SENSITIVE-SENTINEL'); }, now: () => clock });
    try { await verifyToken(jwt()); throw new Error('expected failure'); } catch (error) { expect(error).toBeInstanceOf(AppleConsentError); expect(error.stack).not.toContain('SENSITIVE-SENTINEL'); }
  });
  it('extracts a session only from a verified bearer belonging to the same user', () => {
    const token = payload => `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.x`;
    expect(verifiedSupabaseSessionId(token({ sub: userId, role: 'authenticated', session_id: sessionId }), userId)).toBe(sessionId);
    for (const payload of [{ sub: 'foreign', role: 'authenticated', session_id: sessionId }, { sub: userId, role: 'service_role', session_id: sessionId }, { sub: userId, role: 'authenticated', session_id: 'bad' }]) expect(() => verifiedSupabaseSessionId(token(payload), userId)).toThrow(AppleConsentError);
  });
});

let records, store, request, service, active;
beforeEach(() => {
  records = []; active = true;
  store = {
    hasRecovery: async () => !!records.length,
    context: vi.fn(async () => active ? { subject: 'apple-owner' } : null),
    begin: vi.fn(async ({ authId, sessionId: session, codeHash, subject }) => {
      if (!active) throw new AppleConsentError('APPLE_SESSION_INVALID', 409);
      if (records.some(row => row.code_hash === codeHash)) throw new AppleConsentError('APPLE_CODE_REPLAYED', 409);
      const row = { id: `record-${records.length}`, auth_id: authId, session_id: session, code_hash: codeHash, subject_hash: appleHash(subject), state: 'exchanging', created_at: new Date(clock).toISOString() };
      records.push(row); return { id: row.id };
    }),
    finish: vi.fn(async (id, authId, codeHash, token) => {
      const row = records.find(row => row.id === id && row.auth_id === authId && row.code_hash === codeHash && row.state === 'exchanging');
      if (!row) throw new Error('wrong reservation'); Object.assign(row, { state: 'ready', token_encrypted: token });
    }),
    fail: vi.fn(async (id, authId, state) => { const row = records.find(row => row.id === id && row.auth_id === authId && row.state === 'exchanging'); if (row) row.state = state; }),
    recovery: vi.fn(async authId => ({ rows: records.filter(row => row.auth_id === authId && row.state === 'ready'),
      unconfirmed: records.find(row => row.auth_id === authId && ['failed','needs_review','exchanging'].includes(row.state)),
      hasRevoked: records.some(row => row.auth_id === authId && row.state === 'revoked') })),
    revoked: vi.fn(async row => { Object.assign(row, { state: 'revoked', token_encrypted: null }); }),
  };
  request = vi.fn(async url => url.endsWith('/keys') ? keysResponse() : url.endsWith('/token')
    ? { ok: true, status: 200, json: async () => ({ id_token: jwt(), refresh_token: 'refresh-token-private-sentinel' }) }
    : { status: 200 });
  service = createAppleConsentService({ store, env, request, now: () => clock });
});
const capture = () => service.capture({ authId: userId, sessionId, authorizationCode: code, identityToken: jwt(), nonce });
const snapshot = { auth_id: userId, identity_providers: ['apple'] };

describe('owner-bound Apple exchange and durable deletion recovery', () => {
  it('reads ready tokens and unresolved exchanges from one database snapshot', async () => {
    const snapshot = { rows: [], unconfirmed: { state: 'exchanging' }, hasRevoked: true };
    const db = { rpc: vi.fn(async () => ({ data: snapshot })), from: vi.fn(() => { throw new Error('Non-atomic read'); }) };
    expect(await createAppleConsentStore(db).recovery(userId)).toEqual(snapshot);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('apple_consent_recovery', { p_auth_id: userId }); expect(db.from).not.toHaveBeenCalled();
  });
  it('exchanges once, stores encrypted recovery and never returns credentials', async () => {
    expect(await capture()).toEqual({ captured: true, enabled: true });
    expect(records[0].token_encrypted).not.toContain('private-sentinel');
    expect(decrypt(records[0].token_encrypted, env.ENCRYPTION_KEY)).toMatchObject({ authId: userId, clientId: APPLE_NATIVE_CLIENT_ID, refreshToken: 'refresh-token-private-sentinel' });
    const [, options] = request.mock.calls.find(([url]) => url.endsWith('/token'));
    const body = new URLSearchParams(options.body);
    expect(body.get('code')).toBe(code); expect(body.has('redirect_uri')).toBe(false); expect(options.redirect).toBe('error');
    await expect(capture()).rejects.toMatchObject({ code: 'APPLE_CODE_REPLAYED' });
    expect(request.mock.calls.filter(([url]) => url.endsWith('/token'))).toHaveLength(1);
  });
  it('rejects a wrong Apple subject and stale owner/session before contacting the token endpoint', async () => {
    await expect(service.capture({ authId: userId, sessionId, authorizationCode: code, identityToken: jwt({ sub: 'victim' }), nonce })).rejects.toMatchObject({ code: 'APPLE_IDENTITY_INVALID' });
    active = false; await expect(capture()).rejects.toMatchObject({ code: 'APPLE_SESSION_INVALID' });
    expect(store.begin).not.toHaveBeenCalled(); expect(request.mock.calls.filter(([url]) => url.endsWith('/token'))).toHaveLength(0);
  });
  it('rechecks the session atomically after identity verification', async () => {
    request.mockImplementation(async () => { active = false; return keysResponse(); });
    await expect(capture()).rejects.toMatchObject({ code: 'APPLE_SESSION_INVALID' });
    expect(records).toHaveLength(0);
  });
  it('preserves a late token against its original owner after deletion removes the session', async () => {
    request.mockImplementation(async url => {
      if (url.endsWith('/keys')) return keysResponse();
      active = false;
      return { ok: true, status: 200, json: async () => ({ id_token: jwt(), refresh_token: 'late-token-private-sentinel' }) };
    });
    await capture(); expect(records[0].auth_id).toBe(userId); expect(records[0].state).toBe('ready');
    request.mockResolvedValue({ status: 200 });
    await service.revokeForDeletion(snapshot); expect(records[0].token_encrypted).toBeNull();
  });
  it('keeps an uncertain provider exchange for review without leaking the error or reusing the code', async () => {
    request.mockImplementation(async url => { if (url.endsWith('/keys')) return keysResponse(); throw new Error('provider leaked private-sentinel'); });
    await expect(capture()).rejects.toThrow('Apple permission cleanup could not be confirmed.');
    expect(records[0].state).toBe('needs_review');
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
    await expect(capture()).rejects.toMatchObject({ code: 'APPLE_CODE_REPLAYED' });
    expect(JSON.stringify(records)).not.toContain('private-sentinel');
  });
  it('rejects a mismatched identity in the exchange response instead of attaching a foreign token', async () => {
    request.mockImplementation(async url => url.endsWith('/keys') ? keysResponse() : { ok: true, json: async () => ({ id_token: jwt({ sub: 'victim' }), refresh_token: 'victim-secret' }) });
    await expect(capture()).rejects.toBeInstanceOf(AppleConsentError);
    expect(records[0]).not.toHaveProperty('token_encrypted'); expect(records[0].state).toBe('needs_review');
  });
  it('keeps the encrypted token through revocation outages, then clears it only after Apple 200', async () => {
    await capture(); const encrypted = records[0].token_encrypted;
    request.mockResolvedValueOnce({ status: 503 });
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_UNAVAILABLE' });
    expect(records[0].token_encrypted).toBe(encrypted); expect(records[0].state).toBe('ready');
    await service.revokeForDeletion(snapshot);
    expect(records[0].state).toBe('revoked'); expect(records[0].token_encrypted).toBeNull();
    await service.revokeForDeletion(snapshot); expect(store.revoked).toHaveBeenCalledTimes(1);
  });
  it('does not treat an Apple 400 as successful revocation', async () => {
    await capture(); request.mockResolvedValue({ status: 400 });
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
    expect(records[0].state).toBe('ready');
  });
  it('does not claim completion when a new grant failed capture after an earlier revocation', async () => {
    records.push({ id: 'earlier', auth_id: userId, state: 'revoked', created_at: new Date(clock - 60000).toISOString() });
    request.mockImplementation(async url => url.endsWith('/keys') ? keysResponse() : { ok: false, status: 400, json: async () => ({ error: 'invalid_client' }) });
    await expect(capture()).rejects.toBeInstanceOf(AppleConsentError);
    expect(records[1].state).toBe('failed');
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
  });
  it('rejects transplanted ciphertext from another owner or authorization code', async () => {
    await capture();
    records[0].token_encrypted = encrypt({ authId: 'victim', clientId: APPLE_NATIVE_CLIENT_ID, codeHash: records[0].code_hash, subjectHash: records[0].subject_hash, refreshToken: 'victim-secret' }, env.ENCRYPTION_KEY);
    request.mockClear(); await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' }); expect(request).not.toHaveBeenCalled();
  });
  it('never claims automatic cleanup for legacy Apple accounts without a token', async () => {
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
    const operations = createDeletionOperations({}, { stripe: null, appleConsent: service });
    await expect(operations.providers.apple(snapshot)).rejects.toBeInstanceOf(CleanupReviewRequired);
    await expect(service.revokeForDeletion({ auth_id: userId, identity_providers: ['email', 'google'] })).resolves.toBeUndefined();
  });
  it('keeps sign-in working with missing keys and cannot discard saved tokens if the gate is later disabled', async () => {
    const disabled = createAppleConsentService({ store, env: {}, request });
    expect(await disabled.capture({})).toEqual({ captured: false, enabled: false });
    expect(request).not.toHaveBeenCalled(); expect(store.context).not.toHaveBeenCalled();
    await expect(disabled.revokeForDeletion({ auth_id: userId, identity_providers: ['email'] })).resolves.toBeUndefined();
    await capture();
    await expect(disabled.revokeForDeletion({ auth_id: userId, identity_providers: ['email'] })).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
  });
  it('leaves a pending exchange retryable, then marks an abandoned exchange for review', async () => {
    records.push({ id: 'pending', auth_id: userId, state: 'exchanging', created_at: new Date(clock).toISOString() });
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_UNAVAILABLE' });
    records[0].created_at = new Date(clock - 120001).toISOString();
    await expect(service.revokeForDeletion(snapshot)).rejects.toMatchObject({ code: 'APPLE_REVIEW_REQUIRED' });
  });
});
