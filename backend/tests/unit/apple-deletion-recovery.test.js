import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { encrypt } from '../../src/lib/crypto.js';
import { createAppleConsentService } from '../../src/services/apple-consent.js';
import { createDeletionOperations } from '../../src/services/account-deletion-operations.js';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
const { createAccountDeletionService } = await import('../../src/services/account-deletion.js');

const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { APPLE_CONSENT_CLEANUP_ENABLED: 'true', APPLE_NATIVE_CLIENT_ID: 'ai.florrie.app', APPLE_SIGN_IN_TEAM_ID: 'TEAM123456', APPLE_SIGN_IN_KEY_ID: 'KEY1234567', APPLE_SIGN_IN_PRIVATE_KEY: key, ENCRYPTION_KEY: '34'.repeat(32) };
const user = { id: 'owner', identities: [{ provider: 'apple' }] }, profile = { id: 'salon', auth_id: user.id };
let row, tokenRow, request, service, operations, tokenStore;
beforeEach(() => {
  row = null;
  tokenRow = { id: 'token', auth_id: user.id, code_hash: 'a'.repeat(64), subject_hash: 'b'.repeat(64), state: 'ready', created_at: new Date().toISOString() };
  tokenRow.token_encrypted = encrypt({ authId: user.id, codeHash: tokenRow.code_hash, subjectHash: tokenRow.subject_hash, clientId: 'ai.florrie.app', refreshToken: 'private-refresh-sentinel' }, env.ENCRYPTION_KEY);
  tokenStore = {
    recovery: async () => ({ rows: tokenRow.state === 'ready' ? [tokenRow] : [], hasRevoked: tokenRow.state === 'revoked',
      unconfirmed: ['exchanging', 'needs_review', 'failed'].includes(tokenRow.state) ? tokenRow : null }),
    revoked: vi.fn(async value => { expect(value.auth_id).toBe(user.id); tokenRow.state = 'revoked'; tokenRow.token_encrypted = null; }),
  };
  request = vi.fn(async () => ({ status: 200 }));
  const appleConsent = createAppleConsentService({ env, request, store: tokenStore });
  operations = Object.fromEntries(['preflight','access','customerMemberships','customerVouchers','business','billing','storage','auth'].map(name => [name, vi.fn(async () => {})]));
  operations.providers = { apple: createDeletionOperations({}, { stripe: null, appleConsent }).providers.apple };
  const store = {
    find: async () => row && structuredClone(row), profile: async () => profile,
    create: async payload => { row = { id: 'deletion', status: 'pending', completed_steps: {}, ...payload }; return structuredClone(row); },
    inventory: async () => ({ profile, connections: { email: null, google_reviews: null, whatsapp: null } }),
    membershipInventory: async () => [],
    voucherInventory: async () => [],
    claim: async (_id, lease) => { row.lease_token = lease; return structuredClone(row); },
    get: async () => structuredClone(row),
    save: async (_id, _lease, patch) => { Object.assign(row, patch); return structuredClone(row); },
    clearExpiredSecrets: async () => {}, pending: async () => [{ id: row.id }],
  };
  service = createAccountDeletionService({ store, operations, encode: JSON.stringify, decode: JSON.parse });
});

describe('Apple cleanup in the account-deletion worker', () => {
  it('removes business/Auth during an Apple outage and retains encrypted recovery until a later retry succeeds', async () => {
    request.mockResolvedValueOnce({ status: 503 });
    const pending = await service.request(user);
    expect(pending).toMatchObject({ completed: false, status: 'pending', pending_step: 'provider_apple' });
    expect(pending).not.toHaveProperty('provider_action');
    expect(operations.business).toHaveBeenCalledTimes(1); expect(operations.auth).toHaveBeenCalledTimes(1);
    expect(row.snapshot_encrypted).not.toBeNull(); expect(tokenRow.token_encrypted).not.toBeNull();
    expect(JSON.stringify(pending)).not.toContain('private-refresh-sentinel');
    expect(await service.retryPending()).toEqual({ attempted: 1, completed: 1 });
    expect(operations.auth).toHaveBeenCalledTimes(1); expect(tokenRow.token_encrypted).toBeNull(); expect(row.snapshot_encrypted).toBeNull();
  });
  it('accepts an already-reserved token arriving after Auth removal and completes on retry', async () => {
    const encrypted = tokenRow.token_encrypted; tokenRow.state = 'exchanging'; tokenRow.token_encrypted = null;
    const pending = await service.request(user);
    expect(pending.completed).toBe(false); expect(operations.auth).toHaveBeenCalledTimes(1); expect(request).not.toHaveBeenCalled();
    tokenRow.state = 'ready'; tokenRow.token_encrypted = encrypted;
    expect(await service.retryPending()).toEqual({ attempted: 1, completed: 1 });
    expect(tokenRow.state).toBe('revoked');
  });
  it('repeats Apple revocation if saving its success failed, without dropping the token', async () => {
    tokenStore.revoked.mockRejectedValueOnce(new Error('write unavailable'));
    expect((await service.request(user)).completed).toBe(false);
    expect(tokenRow.state).toBe('ready'); expect(tokenRow.token_encrypted).not.toBeNull();
    expect(await service.retryPending()).toEqual({ attempted: 1, completed: 1 });
    expect(request).toHaveBeenCalledTimes(2); expect(tokenRow.token_encrypted).toBeNull();
  });
});
