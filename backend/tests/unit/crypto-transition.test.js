import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { decrypt, encrypt, isEncrypted } from '../../src/lib/crypto.js';

const dedicated = '23'.repeat(32), provider = '45'.repeat(32), legacy = '67'.repeat(32);
const payload = { refresh_token: 'fictional-test-token', owner: 'demo-owner' };
// Independent writer for the pre-transition production format.
function oldCipher(value, key) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(v => v.toString('base64')).join(':');
}
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('SUPABASE_SERVICE_KEY', 'fictional-old-service-key');
  vi.stubEnv('ENCRYPTION_KEY', '');
  vi.stubEnv('ENCRYPTION_LEGACY_KEY', '');
  vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('dedicated default-key transition', () => {
  it('can deploy the reader before provisioning the dedicated key', () => {
    const before = encrypt(payload);
    expect(before.split(':')).toHaveLength(3);
    expect(decrypt(before)).toEqual(payload);
    vi.stubEnv('ENCRYPTION_KEY', dedicated);
    expect(decrypt(before)).toEqual(payload);
    const after = encrypt(payload);
    expect(after).toMatch(/^v2:/); expect(isEncrypted(after)).toBe(true);
    expect(decrypt(after)).toEqual(payload);
  });
  it('reads real legacy service-derived and historical configured-key envelopes', () => {
    const oldKey = createHash('sha256').update('fictional-old-service-key').digest('hex');
    const old = oldCipher(payload, oldKey), configured = oldCipher(payload, dedicated);
    vi.stubEnv('ENCRYPTION_KEY', dedicated);
    expect(decrypt(old)).toEqual(payload); expect(decrypt(configured)).toEqual(payload);
  });
  it('can pin the old key before the Supabase service credential changes', () => {
    const old = oldCipher(payload, legacy);
    vi.stubEnv('ENCRYPTION_KEY', dedicated); vi.stubEnv('ENCRYPTION_LEGACY_KEY', legacy);
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'rotated-service-key');
    expect(decrypt(old)).toEqual(payload);
  });
  it('does not try a legacy key for versioned data, altered versions or altered ciphertext', () => {
    vi.stubEnv('ENCRYPTION_KEY', legacy);
    const oldVersioned = encrypt(payload);
    vi.stubEnv('ENCRYPTION_KEY', dedicated); vi.stubEnv('ENCRYPTION_LEGACY_KEY', legacy);
    expect(() => decrypt(oldVersioned)).toThrow();
    expect(() => decrypt(oldVersioned.replace('v2:', 'v3:'))).toThrow('Unknown');
    expect(isEncrypted(oldVersioned.replace('v2:', 'v3:'))).toBe(false);
    // Stripping the version must fail GCM authentication, even with its key.
    expect(() => decrypt(oldVersioned.slice(3), legacy)).toThrow();
  });
  it('stops reading legacy default values after the verified migration', () => {
    const old = encrypt(payload);
    vi.stubEnv('ENCRYPTION_KEY', dedicated);
    const current = encrypt(payload);
    vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', 'false');
    expect(() => decrypt(old)).toThrow('needs migration'); expect(decrypt(current)).toEqual(payload);
    vi.stubEnv('ENCRYPTION_KEY', ''); expect(() => encrypt(payload)).toThrow('required');
  });
  it('leaves explicit email, WhatsApp and Google-review keys independent', () => {
    const old = encrypt(payload, provider);
    vi.stubEnv('ENCRYPTION_KEY', dedicated); vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', 'false');
    expect(encrypt(payload, provider).split(':')).toHaveLength(3);
    expect(decrypt(old, provider)).toEqual(payload);
    expect(() => decrypt(old, dedicated)).toThrow();
  });
  it('rejects malformed keys and envelopes without exposing data', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32) + 'junk');
    expect(() => encrypt(payload)).toThrow('64 hex');
    for (const value of ['a:b:c', '::::', null, 'v2:a:b:c', oldCipher(payload, provider) + ':extra']) {
      expect(isEncrypted(value)).toBe(false); expect(() => decrypt(value)).toThrow();
    }
  });
});
