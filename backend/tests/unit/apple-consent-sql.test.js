import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const owner = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const session = '33333333-3333-4333-8333-333333333333', otherSession = '44444444-4444-4444-8444-444444444444';
const hash = 'a'.repeat(64), migration = readFileSync(new URL('../../../supabase/migrations/20261130002541_apple_consent_token_recovery.sql', import.meta.url), 'utf8');
let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA public,auth TO service_role,anon,authenticated;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,banned_until timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb DEFAULT '{}');
    CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,not_after timestamptz);
    CREATE TABLE auth.identities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,provider text,provider_id text,identity_data jsonb,UNIQUE(provider,provider_id));
    CREATE TABLE beauticians(id uuid PRIMARY KEY,auth_id uuid UNIQUE,owner_access_approved boolean DEFAULT true);
    CREATE TABLE account_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),auth_id uuid UNIQUE,beautician_id uuid,status text DEFAULT 'pending');
    GRANT ALL ON beauticians,account_deletions TO service_role;
    CREATE FUNCTION freeze_for_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      PERFORM 1 FROM beauticians WHERE id=NEW.beautician_id AND auth_id=NEW.auth_id FOR UPDATE;
      UPDATE beauticians SET owner_access_approved=false WHERE id=NEW.beautician_id;
      DELETE FROM auth.sessions WHERE user_id=NEW.auth_id; RETURN NEW;
    END $$;
    CREATE TRIGGER freeze_owner BEFORE INSERT ON account_deletions FOR EACH ROW EXECUTE FUNCTION freeze_for_test();
  `);
  await db.exec(migration);
}, 15000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`BEGIN;
    INSERT INTO auth.users(id,raw_user_meta_data) VALUES('${owner}','{"sub":"victim","provider":"apple"}'),('${other}','{}');
    INSERT INTO auth.sessions VALUES('${session}','${owner}',NULL),('${otherSession}','${other}',NULL);
    INSERT INTO auth.identities(user_id,provider,provider_id,identity_data) VALUES('${owner}','apple','apple-owner','{"sub":"untrusted-metadata"}'),('${other}','apple','apple-other','{}');
    INSERT INTO beauticians(id,auth_id) VALUES('${owner}','${owner}'),('${other}','${other}');
  `);
});
afterEach(async () => { await db.exec('ROLLBACK'); });
const begin = (id = owner, sid = session, codeHash = hash, subject = 'apple-owner') => db.query('SELECT begin_apple_consent_exchange($1,$2,$3,$4) AS result', [id, sid, codeHash, subject]);
async function fails(query, args, code) {
  await db.exec('SAVEPOINT failure');
  try { await expect(db.query(query, args)).rejects.toMatchObject({ code }); } finally { await db.exec('ROLLBACK TO SAVEPOINT failure'); }
}
async function asRole(role, sql, args = []) {
  await db.exec('SAVEPOINT roles');
  try { await db.exec(`SET LOCAL ROLE ${role}`); return await db.query(sql, args); }
  finally { await db.exec('ROLLBACK TO SAVEPOINT roles'); }
}

describe('Apple token recovery in PostgreSQL', () => {
  it('uses Auth provider_id rather than editable metadata, with a real session belonging to this owner', async () => {
    expect((await db.query('SELECT apple_consent_context($1,$2) AS result', [owner, session])).rows[0].result).toEqual({ subject: 'apple-owner' });
    expect((await db.query('SELECT apple_consent_context($1,$2) AS result', [owner, otherSession])).rows[0].result).toBeNull();
    await fails('SELECT begin_apple_consent_exchange($1,$2,$3,$4)', [owner, session, hash, 'victim'], '23514');
    expect((await db.query('SELECT * FROM apple_consent_tokens')).rows).toHaveLength(0);
  });
  it('rejects replay across sessions and owners without replacing the first record', async () => {
    await begin();
    await fails('SELECT begin_apple_consent_exchange($1,$2,$3,$4)', [other, otherSession, hash, 'apple-other'], '23505');
    expect((await db.query('SELECT auth_id,session_id,state FROM apple_consent_tokens')).rows).toEqual([{ auth_id: owner, session_id: session, state: 'exchanging' }]);
  });
  it('rejects expired sessions, blocked owners and deleted Auth users', async () => {
    for (const sql of [
      `UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id='${session}'`,
      `UPDATE auth.users SET banned_until=now()+interval '1 day' WHERE id='${owner}'`,
      `UPDATE auth.users SET deleted_at=now() WHERE id='${owner}'`,
      `UPDATE beauticians SET owner_access_approved=false WHERE id='${owner}'`,
    ]) {
      await db.exec('SAVEPOINT state'); await db.exec(sql);
      expect((await db.query('SELECT apple_consent_context($1,$2) AS result', [owner, session])).rows[0].result).toBeNull();
      await fails('SELECT begin_apple_consent_exchange($1,$2,$3,$4)', [owner, session, hash, 'apple-owner'], '23514');
      await db.exec('ROLLBACK TO SAVEPOINT state');
    }
  });
  it('freezes new exchanges when deletion starts but preserves the result of an already-reserved exchange', async () => {
    const id = (await begin()).rows[0].result.id;
    await db.query('INSERT INTO account_deletions(auth_id,beautician_id) VALUES($1,$1)', [owner]);
    await fails('SELECT begin_apple_consent_exchange($1,$2,$3,$4)', [owner, session, 'b'.repeat(64), 'apple-owner'], '23514');
    await db.query('DELETE FROM beauticians WHERE auth_id=$1', [owner]);
    await db.query('DELETE FROM auth.users WHERE id=$1', [owner]);
    await asRole('service_role', 'SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [id, owner, hash, 'encrypted-recovery-token'.repeat(3)]);
    // The role helper rolls back; run the actual write to inspect durability.
    await db.query('SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [id, owner, hash, 'encrypted-recovery-token'.repeat(3)]);
    expect((await db.query('SELECT auth_id,state,token_encrypted FROM apple_consent_tokens')).rows).toEqual([{ auth_id: owner, state: 'ready', token_encrypted: 'encrypted-recovery-token'.repeat(3) }]);
    expect((await db.query('SELECT id FROM auth.users')).rows).toEqual([{ id: other }]);
  });
  it('does not let a late response change the reserved owner or code', async () => {
    const id = (await begin()).rows[0].result.id;
    await fails('SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [id, other, hash, 'encrypted-recovery-token'.repeat(3)], '23514');
    await fails('SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [id, owner, 'b'.repeat(64), 'encrypted-recovery-token'.repeat(3)], '23514');
    expect((await db.query('SELECT state,token_encrypted FROM apple_consent_tokens')).rows).toEqual([{ state: 'exchanging', token_encrypted: null }]);
  });
  it('takes a complete recovery snapshot across a late exchange and an older revoked token', async () => {
    const first = (await begin()).rows[0].result.id;
    await db.query("UPDATE apple_consent_tokens SET state='revoked' WHERE id=$1", [first]);
    const late = (await begin(owner, session, 'b'.repeat(64))).rows[0].result.id;
    const before = (await db.query('SELECT apple_consent_recovery($1) AS result', [owner])).rows[0].result;
    expect(before).toMatchObject({ rows: [], unconfirmed: { state: 'exchanging' }, hasRevoked: true });
    await db.query('SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [late, owner, 'b'.repeat(64), 'encrypted-recovery-token'.repeat(3)]);
    const after = (await db.query('SELECT apple_consent_recovery($1) AS result', [owner])).rows[0].result;
    expect(after.unconfirmed).toBeNull(); expect(after.rows).toHaveLength(1); expect(after.rows[0].id).toBe(late); expect(after.hasRevoked).toBe(true);
  });
  it('clears recovery records only in the same transaction as completed deletion', async () => {
    await begin(); await begin(other, otherSession, 'b'.repeat(64), 'apple-other');
    await db.query('INSERT INTO account_deletions(auth_id,beautician_id) VALUES($1,$1)', [owner]);
    await db.query("UPDATE account_deletions SET status='needs_review' WHERE auth_id=$1", [owner]);
    expect((await db.query('SELECT id FROM apple_consent_tokens')).rows).toHaveLength(2);
    await db.query("UPDATE account_deletions SET status='completed' WHERE auth_id=$1", [owner]);
    expect((await db.query('SELECT auth_id FROM apple_consent_tokens')).rows).toEqual([{ auth_id: other }]);
  });
  it('keeps the table and privileged functions inaccessible to both public API roles', async () => {
    await begin();
    for (const role of ['anon', 'authenticated']) {
      for (const [sql, args] of [
        ['SELECT * FROM apple_consent_tokens', []],
        ['SELECT apple_consent_context($1,$2)', [owner, session]],
        ['SELECT apple_consent_recovery($1)', [owner]],
        ['SELECT begin_apple_consent_exchange($1,$2,$3,$4)', [owner, session, hash, 'apple-owner']],
        ['SELECT finish_apple_consent_exchange($1,$2,$3,$4)', [owner, owner, hash, 'sealed'.repeat(10)]],
      ]) await expect(asRole(role, sql, args)).rejects.toMatchObject({ code: '42501' });
    }
    expect((await asRole('service_role', 'SELECT auth_id FROM apple_consent_tokens')).rows).toEqual([{ auth_id: owner }]);
    const rls = (await db.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.apple_consent_tokens'::regclass")).rows[0];
    expect(rls.relrowsecurity).toBe(true);
  });
});
