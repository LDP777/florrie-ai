import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/lib/logger.js', () => ({ default: { info: vi.fn() } }));
const { runDefaultEncryptionMigration } = await import('../../src/services/default-encryption-migration.js');
const env = { ENCRYPTION_KEY: 'ab'.repeat(32) };
let record, saved, checkpointFails;
const db = { from: vi.fn(() => {
  let write;
  const query = { select: () => query, eq: () => query,
    maybeSingle: async () => ({ data: record, error: null }),
    upsert: value => { write = structuredClone(value); return query; },
    then: done => {
      if (checkpointFails) return Promise.resolve({ error: { message: 'offline' } }).then(done);
      record = write; saved.push(write); return Promise.resolve({ data: [{ id: write.id }] }).then(done);
    },
  }; return query;
}) };
const result = (extra = {}) => ({ scanned: 1, verified: 1, needs_migration: 0, changed: 0, plaintext: 0, conflicted: 0, leased: 0, unreadable: 0, has_more: false, next_after: 'cursor', ...extra });
beforeEach(() => { record = null; saved = []; checkpointFails = false; vi.clearAllMocks(); });

it('does no database work before key configuration or after the legacy reader is disabled', async () => {
  const migrate = vi.fn();
  expect(await runDefaultEncryptionMigration({ db, env: {}, migrate })).toEqual({ status: 'not_configured' });
  expect(await runDefaultEncryptionMigration({ db, env: { ...env, ENCRYPTION_LEGACY_READ_ENABLED: 'false' }, migrate })).toEqual({ status: 'legacy_disabled' });
  expect(db.from).not.toHaveBeenCalled(); expect(migrate).not.toHaveBeenCalled();
});

it('bounds each table and resumes a stored cursor after a process restart', async () => {
  const migrate = vi.fn().mockResolvedValueOnce(result({ has_more: true, next_after: 'first-cursor', needs_migration: 1, changed: 1 }))
    .mockResolvedValueOnce(result()).mockResolvedValueOnce(result());
  expect((await runDefaultEncryptionMigration({ db, env, migrate })).status).toBe('working');
  expect(migrate).toHaveBeenNthCalledWith(1, db, { table: 'beauticians', apply: true, limit: 100, after: null });
  await runDefaultEncryptionMigration({ db, env, migrate });
  expect(migrate).toHaveBeenNthCalledWith(3, db, { table: 'beauticians', apply: true, limit: 100, after: 'first-cursor' });
  expect(record.progress.tables.beauticians.last_audit.needs_migration).toBe(1);
  expect(record.progress.tables.beauticians.verified_clean).toBe(false);
});

it('requires a fresh zero-legacy audit before completion and then becomes a no-op', async () => {
  const migrate = vi.fn().mockResolvedValueOnce(result({ needs_migration: 1, changed: 1 })).mockResolvedValueOnce(result()).mockResolvedValueOnce(result());
  expect((await runDefaultEncryptionMigration({ db, env, migrate })).status).toBe('working');
  expect((await runDefaultEncryptionMigration({ db, env, migrate })).status).toBe('complete');
  const calls = migrate.mock.calls.length;
  expect((await runDefaultEncryptionMigration({ db, env, migrate })).status).toBe('complete');
  expect(migrate).toHaveBeenCalledTimes(calls);
});

it('keeps unknown ciphertext and a failed checkpoint visible, without recording any ciphertext', async () => {
  const migrate = vi.fn().mockResolvedValue(result({ verified: 0, unreadable: 1 }));
  expect((await runDefaultEncryptionMigration({ db, env, migrate })).status).toBe('needs_review');
  expect(record.progress.tables.beauticians.verified_clean).toBe(false);
  checkpointFails = true;
  await expect(runDefaultEncryptionMigration({ db, env, migrate })).rejects.toThrow('not confirmed');
  expect(Object.keys(saved[0]).sort()).toEqual(['id', 'key_fingerprint', 'progress', 'updated_at']);
});
