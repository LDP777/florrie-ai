import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from '../../src/lib/crypto.js';
import { migrateDefaultEncryption } from '../../src/lib/default-encryption-migration.js';

let rows, writes, conflict;
const token = { refresh_token: 'fictional-refresh-token' };
const db = { from: table => {
  let patch, filters = {}, pageAfter, max;
  const q = {
    select: () => q, not: () => q, order: () => q,
    limit: n => { max = n; return q; }, gt: (_, id) => { pageAfter = id; return q; },
    update: value => { patch = value; return q; },
    eq: (field, value) => { filters[field] = value; return q; },
    is: (field, value) => { filters[field] = value; return q; },
    then: done => {
      if (!patch) return Promise.resolve({ data: structuredClone(rows.filter(r => !pageAfter || r.id > pageAfter).slice(0, max)) }).then(done);
      writes.push({ table, patch, filters });
      const row = rows.find(r => r.id === filters.id);
      if (conflict) return Promise.resolve(conflict === 'deleting' ? { error: { code: '23514', message: 'Account deletion has been requested' } } : { data: [] }).then(done);
      Object.assign(row, patch); return Promise.resolve({ data: [{ id: row.id }] }).then(done);
    },
  }; return q;
} };
beforeEach(() => { rows = []; writes = []; conflict = false; vi.stubEnv('ENCRYPTION_KEY', ''); vi.stubEnv('ENCRYPTION_LEGACY_KEY', ''); vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', ''); });
afterEach(() => vi.unstubAllEnvs());

it('audits without writing and then re-encrypts existing calendar JSONB with a safe equality check', async () => {
  const old = encrypt(token); rows = [{ id: '1', google_calendar_tokens: old }, { id: '2', google_calendar_tokens: token }];
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
  const dry = await migrateDefaultEncryption(db, { table: 'beauticians' });
  expect(dry.needs_migration).toBe(2); expect(dry.plaintext).toBe(1); expect(writes).toHaveLength(0);
  const applied = await migrateDefaultEncryption(db, { table: 'beauticians', apply: true });
  expect(applied.changed).toBe(2); expect(writes[0].filters.google_calendar_tokens).toBe(JSON.stringify(old));
  vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', 'false');
  expect(rows.map(r => decrypt(r.google_calendar_tokens))).toEqual([token, token]);
  expect((await migrateDefaultEncryption(db, { table: 'beauticians' })).needs_migration).toBe(0);
});

it('preserves concurrent token refreshes and reports conflicts for another pass', async () => {
  rows = [{ id: '1', google_calendar_tokens: encrypt(token) }];
  const old = rows[0].google_calendar_tokens;
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)); conflict = true;
  const result = await migrateDefaultEncryption(db, { table: 'beauticians', apply: true });
  expect(result.conflicted).toBe(1); expect(result.changed).toBe(0); expect(rows[0].google_calendar_tokens).toBe(old);
});

it('leaves a frozen deletion profile untouched while migrating other records', async () => {
  rows = [{ id: '1', google_calendar_tokens: encrypt(token) }];
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32)); conflict = 'deleting';
  expect(await migrateDefaultEncryption(db, { table: 'beauticians', apply: true })).toMatchObject({ changed: 0, conflicted: 1 });
});

it('rewraps calendar tokens inside deletion snapshots but leaves explicit provider tokens unchanged', async () => {
  const explicit = encrypt(token, 'cd'.repeat(32));
  rows = [{ id: '1', snapshot_encrypted: encrypt({ auth_id: 'user', beautician_id: 'salon', google_calendar_tokens: encrypt(token), connections: { email: { credentials: explicit } } }), lease_token: null }];
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
  const result = await migrateDefaultEncryption(db, { table: 'account_deletions', apply: true });
  expect(result.changed).toBe(1); expect(writes[0].filters.lease_token).toBeNull();
  vi.stubEnv('ENCRYPTION_LEGACY_READ_ENABLED', 'false');
  const saved = decrypt(rows[0].snapshot_encrypted);
  expect(decrypt(saved.google_calendar_tokens)).toEqual(token); expect(saved.connections.email.credentials).toBe(explicit);
});

it('leaves active leases and unreadable records intact and stops at the bounded cursor', async () => {
  rows = [{ id: '1', snapshot_encrypted: 'broken', lease_token: null }, { id: '2', snapshot_encrypted: 'still-owned', lease_token: 'lease' }, { id: '3', snapshot_encrypted: 'later' }];
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
  const result = await migrateDefaultEncryption(db, { table: 'account_deletions', apply: true, limit: 2 });
  expect(result).toMatchObject({ scanned: 2, unreadable: 1, leased: 1, next_after: '2', has_more: true, changed: 0 });
  expect(writes).toHaveLength(0); expect(JSON.stringify(result)).not.toMatch(/broken|still-owned/);
});

it('refuses unapproved columns and an absent dedicated key', async () => {
  await expect(migrateDefaultEncryption(db, { table: 'email_connections', apply: true })).rejects.toThrow('allowed');
  await expect(migrateDefaultEncryption(db, { table: 'beauticians', apply: true })).rejects.toThrow('dedicated');
  expect(writes).toHaveLength(0);
});
