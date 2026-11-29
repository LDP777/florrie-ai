import { createHash } from 'node:crypto';
import { supabase } from '../config.js';
import logger from '../lib/logger.js';
import { migrateDefaultEncryption } from '../lib/default-encryption-migration.js';

const targets = ['beauticians', 'account_deletions'];
const totals = ['scanned', 'verified', 'needs_migration', 'changed', 'plaintext', 'conflicted', 'leased', 'unreadable'];
const clean = result => !result.needs_migration && !result.conflicted && !result.leased && !result.unreadable;

// Scheduler leases prevent concurrent runs; compare-and-swap protects each
// credential. The checkpoint survives restarts and contains counts/cursors only.
export async function runDefaultEncryptionMigration({ db = supabase, env = process.env, migrate = migrateDefaultEncryption } = {}) {
  if (!env.ENCRYPTION_KEY) return { status: 'not_configured' };
  if (!/^[a-f0-9]{64}$/i.test(env.ENCRYPTION_KEY)) throw new Error('Dedicated encryption key is invalid');
  if (env.ENCRYPTION_LEGACY_READ_ENABLED === 'false') return { status: 'legacy_disabled' };
  const fingerprint = createHash('sha256').update(env.ENCRYPTION_KEY).digest('hex');
  const saved = await db.from('default_encryption_migration_state').select('*').eq('id', 'default-v2').maybeSingle();
  if (saved.error) throw new Error('Encryption migration checkpoint is unavailable');
  const state = saved.data?.key_fingerprint === fingerprint ? structuredClone(saved.data.progress || {}) : {};
  if (state.status === 'complete') return { status: 'complete', tables: state.tables };
  state.tables ||= {};
  for (const table of targets) {
    const prior = state.tables[table] || {};
    if (prior.verified_clean) continue;
    const result = await migrate(db, { table, apply: true, limit: 100, after: prior.after || null });
    const cumulative = Object.fromEntries(totals.map(key => [key, (prior.totals?.[key] || 0) + (result[key] || 0)]));
    state.tables[table] = result.has_more
      ? { after: result.next_after, totals: cumulative, verified_clean: false, last_audit: prior.last_audit || null }
      : { after: null, totals: {}, verified_clean: clean(cumulative), last_audit: cumulative };
    const complete = targets.every(name => state.tables[name]?.verified_clean);
    const needsReview = Object.values(state.tables).some(item => item.last_audit?.unreadable);
    state.status = complete ? 'complete' : needsReview ? 'needs_review' : 'working';
    const written = await db.from('default_encryption_migration_state').upsert({ id: 'default-v2',
      key_fingerprint: fingerprint, progress: state, updated_at: new Date().toISOString() }).select('id');
    if (written.error || written.data?.length !== 1) throw new Error('Encryption migration checkpoint was not confirmed');
  }
  const report = { status: state.status, tables: Object.fromEntries(Object.entries(state.tables).map(([table, value]) => [table,
    { verified_clean: value.verified_clean, counts: value.last_audit || value.totals }])) };
  logger.info(report, 'Default encryption migration checked');
  return report;
}
