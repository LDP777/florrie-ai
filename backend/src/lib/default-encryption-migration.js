import { decrypt, encrypt, isEncrypted } from './crypto.js';

// Only these columns use crypto.js's default key. Email, review and WhatsApp
// credentials use explicit provider keys and must not be rewritten here.
const targets = {
  beauticians: { column: 'google_calendar_tokens', json: true },
  account_deletions: { column: 'snapshot_encrypted', json: false },
};

function replacement(table, value) {
  const encrypted = isEncrypted(value);
  let plain = encrypted ? decrypt(value) : value;
  if (!plain || typeof plain !== 'object' || Array.isArray(plain)) throw new Error('Unrecognised encrypted record');
  let required = !encrypted || !value.startsWith('v2:');
  if (table === 'beauticians') {
    if (!plain.access_token && !plain.refresh_token) throw new Error('Calendar token missing');
  } else {
    if (!plain.auth_id || !plain.beautician_id) throw new Error('Deletion owner missing');
    // A saved deletion inventory can retain a calendar token from before the
    // key transition. Rewrap that token before disabling the legacy reader.
    if (isEncrypted(plain.google_calendar_tokens) && !plain.google_calendar_tokens.startsWith('v2:')) {
      plain = { ...plain, google_calendar_tokens: encrypt(decrypt(plain.google_calendar_tokens)) };
      required = true;
    }
  }
  return { required, sealed: required ? encrypt(plain) : value, plaintext: !encrypted };
}

export async function migrateDefaultEncryption(db, { table, apply = false, limit = 200, after = null } = {}) {
  const target = targets[table];
  if (!target || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Choose an allowed table and a limit from 1 to 1000');
  if (!/^[a-f0-9]{64}$/i.test(process.env.ENCRYPTION_KEY || '')) throw new Error('Configure the dedicated ENCRYPTION_KEY before migration');
  const result = { table, apply, scanned: 0, verified: 0, needs_migration: 0, plaintext: 0,
    changed: 0, conflicted: 0, leased: 0, unreadable: 0, next_after: after, has_more: false };
  while (result.scanned < limit) {
    const count = Math.min(50, limit - result.scanned);
    let query = db.from(table).select(`id,${target.column}${table === 'account_deletions' ? ',lease_token' : ''}`)
      .not(target.column, 'is', null).order('id').limit(count);
    if (result.next_after) query = query.gt('id', result.next_after);
    const { data, error } = await query;
    if (error) throw new Error('Encryption inventory could not be read');
    if (!Array.isArray(data)) throw new Error('Encryption inventory was not confirmed');
    for (const row of data) {
      result.scanned += 1; result.next_after = row.id;
      if (row.lease_token) { result.leased += 1; continue; }
      let update;
      try { update = replacement(table, row[target.column]); }
      catch { result.unreadable += 1; continue; }
      result.verified += 1;
      if (!update.required) continue;
      result.needs_migration += 1;
      if (update.plaintext) result.plaintext += 1;
      if (!apply) continue;
      // Compare-and-swap preserves a concurrent refresh or deletion checkpoint.
      let write = db.from(table).update({ [target.column]: update.sealed }).eq('id', row.id)
        .eq(target.column, target.json ? JSON.stringify(row[target.column]) : row[target.column]);
      if (table === 'account_deletions') write = write.is('lease_token', null);
      const saved = await write.select('id');
      if (saved.error?.code === '23514' && saved.error.message === 'Account deletion has been requested') {
        result.conflicted += 1; continue;
      }
      if (saved.error) throw new Error('Encryption migration could not save a record');
      if (saved.data?.length === 1) result.changed += 1;
      else result.conflicted += 1;
    }
    if (data.length < count) return result;
  }
  // A full page can have more rows. Continue from next_after, then run a fresh
  // audit from the start to retry any leases/conflicts and confirm zero legacy.
  result.has_more = true;
  return result;
}
