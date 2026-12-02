import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
vi.mock('../../src/config.js', () => ({ supabase: {}, supabaseAnon: { auth: {} } }));
import { createFounderAuth } from '../../src/middleware/founder-auth.js';
import { createFounderAudit } from '../../src/services/founder-audit.js';
import { createFounderRouter } from '../../src/routes/founder.js';
const owner = '11111111-1111-4111-8111-111111111111', ordinary = '22222222-2222-4222-8222-222222222222', demo = '55555555-5555-4555-8555-555555555555';
const session = '33333333-3333-4333-8333-333333333333', ordinarySession = '44444444-4444-4444-8444-444444444444';
const migration = readFileSync(new URL('../../../supabase/migrations/20261202032743_founder_access_boundary.sql', import.meta.url), 'utf8');
let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,banned_until timestamptz,deleted_at timestamptz,raw_user_meta_data jsonb DEFAULT '{}',encrypted_password text DEFAULT 'private');
    CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,not_after timestamptz,user_agent text);
  `);
  await db.exec(migration);
  expect((await db.query('SELECT * FROM founder_operators')).rows).toEqual([]);
  expect((await db.query('SELECT * FROM founder_account_labels')).rows).toEqual([]);
}, 15000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec(`BEGIN;
    INSERT INTO auth.users(id,raw_user_meta_data) VALUES('${owner}','{}'),('${ordinary}','{"role":"founder","founder":true,"admin":true}'),('${demo}','{"founder":true}');
    INSERT INTO auth.sessions(id,user_id) VALUES('${session}','${owner}'),('${ordinarySession}','${ordinary}');
    INSERT INTO founder_operators(auth_user_id,enabled) VALUES('${owner}',true);
    INSERT INTO founder_account_labels(auth_user_id,kind) VALUES('${ordinary}','internal');
  `);
});
afterEach(async () => { await db.exec('ROLLBACK'); });
const params = (id = owner, sid = session, action = 'read', endpoint = 'dashboard', subject = null) => [id, sid, action, endpoint, subject];
const authorize = values => db.query('SELECT authorize_founder_access($1,$2,$3,$4,$5) AS result', values || params()).then(result => result.rows[0].result);
async function asRole(role, sql, args = []) {
  await db.exec('SAVEPOINT role_test');
  try { await db.exec(`SET LOCAL ROLE ${role}`); return await db.query(sql, args); }
  finally { await db.exec('ROLLBACK TO SAVEPOINT role_test'); }
}
async function rejects(sql, args, code) {
  await db.exec('SAVEPOINT expected_failure');
  try { await expect(db.query(sql, args)).rejects.toMatchObject({ code }); }
  finally { await db.exec('ROLLBACK TO SAVEPOINT expected_failure'); }
}

describe('founder access in PostgreSQL', () => {
  it('checks the live explicit grant/session and inserts only minimal audit fields', async () => {
    const result = await authorize(); expect(result.status).toBe('authorized');
    const rows = (await db.query('SELECT * FROM founder_access_events')).rows;
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ id: result.audit_id, actor_auth_user_id: owner, session_id: session, action: 'read', endpoint: 'dashboard', subject_id: null });
    expect(Object.keys(rows[0]).sort()).toEqual(['id','actor_auth_user_id','session_id','action','endpoint','subject_id','created_at'].sort());
    // No beautician table exists: salon approval, onboarding and trial cannot gate this RPC.
    const actual = await asRole('service_role', 'SELECT authorize_founder_access($1,$2,$3,$4,$5) AS result', params());
    expect(actual.rows[0].result.status).toBe('authorized');
  });
  it('does not grant ordinary or demo accounts through forged metadata or internal labels', async () => {
    expect(await authorize(params(ordinary, ordinarySession))).toEqual({ status: 'forbidden' });
    await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [demo, demo]);
    expect(await authorize(params(demo, demo))).toEqual({ status: 'forbidden' });
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(0);
  });
  it('denies a disabled or deleted operator immediately while keeping its session valid', async () => {
    await db.query('UPDATE founder_operators SET enabled=false WHERE auth_user_id=$1', [owner]);
    expect(await authorize()).toEqual({ status: 'forbidden' });
    await db.query('DELETE FROM founder_operators WHERE auth_user_id=$1', [owner]);
    expect(await authorize()).toEqual({ status: 'forbidden' });
  });
  it('rejects a missing, foreign, expired or revoked session', async () => {
    expect(await authorize(params(owner, ordinarySession))).toEqual({ status: 'invalid_session' });
    await db.query("UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id=$1", [session]);
    expect(await authorize()).toEqual({ status: 'invalid_session' });
    await db.query('DELETE FROM auth.sessions WHERE id=$1', [session]);
    expect(await authorize()).toEqual({ status: 'invalid_session' });
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(0);
  });
  it('rejects banned and soft-deleted users with a still-valid session', async () => {
    await db.query("UPDATE auth.users SET banned_until=now()+interval '1 hour' WHERE id=$1", [owner]);
    expect(await authorize()).toEqual({ status: 'invalid_session' });
    await db.query('UPDATE auth.users SET banned_until=NULL,deleted_at=now() WHERE id=$1', [owner]);
    expect(await authorize()).toEqual({ status: 'invalid_session' });
  });
  it('validates the fixed endpoint/action pairs and subject UUID relationship', async () => {
    expect((await authorize(params(owner, session, 'export', 'accounts_export'))).status).toBe('authorized');
    expect((await authorize(params(owner, session, 'read', 'account', ordinary))).status).toBe('authorized');
    for (const args of [params(owner, session, 'read', 'accounts?search=private'), params(owner, session, 'export', 'dashboard'), params(owner, session, 'read', 'account'), params(owner, session, 'read', 'accounts', ordinary)]) {
      await rejects('SELECT authorize_founder_access($1,$2,$3,$4,$5)', args, '22023');
    }
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(2);
  });
  it('cannot authorize when the audit insert fails', async () => {
    await db.exec("ALTER TABLE founder_access_events ADD CONSTRAINT simulate_audit_failure CHECK(endpoint<>'dashboard')");
    await rejects('SELECT authorize_founder_access($1,$2,$3,$4,$5)', params(), '23514');
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(0);
  });
  it('fails closed if role/session reads or audit writes are unavailable to the service caller', async () => {
    for (const revoke of ['REVOKE SELECT ON founder_operators FROM service_role', 'REVOKE SELECT(user_id) ON auth.sessions FROM service_role', 'REVOKE INSERT ON founder_access_events FROM service_role']) {
      await db.exec('SAVEPOINT permissions'); await db.exec(revoke);
      await expect(asRole('service_role', 'SELECT authorize_founder_access($1,$2,$3,$4,$5)', params())).rejects.toMatchObject({ code: '42501' });
      await db.exec('ROLLBACK TO SAVEPOINT permissions');
    }
  });
  it('denies direct public table access, role grants and RPC execution', async () => {
    for (const role of ['anon', 'authenticated']) for (const [sql, args] of [
      ['SELECT * FROM founder_operators', []], ['SELECT * FROM founder_account_labels', []], ['SELECT * FROM founder_access_events', []],
      ['INSERT INTO founder_operators(auth_user_id,enabled) VALUES($1,true)', [ordinary]],
      ['UPDATE founder_operators SET enabled=true WHERE auth_user_id=$1', [ordinary]],
      ['SELECT authorize_founder_access($1,$2,$3,$4,$5)', params()], ['SELECT purge_founder_access_events()', []],
    ]) await expect(asRole(role, sql, args)).rejects.toMatchObject({ code: '42501' });
    const tables = (await db.query("SELECT relrowsecurity FROM pg_class WHERE relname IN ('founder_operators','founder_account_labels','founder_access_events')")).rows;
    expect(tables).toHaveLength(3); expect(tables.every(row => row.relrowsecurity)).toBe(true);
    const functions = (await db.query("SELECT prosecdef,proconfig FROM pg_proc WHERE proname IN ('authorize_founder_access','purge_founder_access_events')")).rows;
    expect(functions).toHaveLength(2); expect(functions.every(row => row.prosecdef === false && row.proconfig.includes('search_path=""'))).toBe(true);
  });
  it('grants only the Auth columns needed by the invoker, never credentials or session tracking', async () => {
    expect((await asRole('service_role', 'SELECT id,user_id,not_after FROM auth.sessions')).rows).toHaveLength(2);
    for (const sql of ['SELECT encrypted_password FROM auth.users', 'SELECT raw_user_meta_data FROM auth.users', 'SELECT user_agent FROM auth.sessions']) {
      await expect(asRole('service_role', sql)).rejects.toMatchObject({ code: '42501' });
    }
  });
  it('purges audit rows after 90 days and cascades grants, labels and audit on actor deletion', async () => {
    await authorize(); await db.query('INSERT INTO founder_account_labels(auth_user_id,kind) VALUES($1,$2)', [owner, 'internal']);
    await db.query("INSERT INTO founder_access_events(actor_auth_user_id,session_id,action,endpoint,created_at) VALUES($1,$2,'read','access',now()-interval '91 days'),($1,$2,'read','access',now()-interval '89 days')", [owner, session]);
    expect((await asRole('service_role', 'SELECT purge_founder_access_events() AS count')).rows[0].count).toBe(1);
    await db.query('SELECT purge_founder_access_events()'); expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(2);
    await db.query('DELETE FROM auth.users WHERE id=$1', [owner]);
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM founder_operators')).rows).toHaveLength(0);
    expect((await db.query('SELECT auth_user_id FROM founder_account_labels')).rows).toEqual([{ auth_user_id: ordinary }]);
    expect(await authorize()).toEqual({ status: 'invalid_session' });
  });
});

describe('founder HTTP access with the actual service-only database boundary', () => {
  const now = Date.parse('2026-12-02T03:00:00Z'), seconds = now / 1000;
  const token = (id, sid) => ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: id, session_id: sid,
    role: 'authenticated', aud: 'authenticated', iat: seconds - 60, exp: seconds + 3540 })).toString('base64url'), 'fixture'].join('.');
  const bearer = token(owner, session), ordinaryBearer = token(ordinary, ordinarySession);
  const routes = ['/access', '/dashboard', '/accounts', '/accounts-export', `/accounts/${ordinary}`];
  const auth = { getUser: vi.fn(async value => ({ data: { user: value === bearer
    ? { id: owner, email: 'founder@example.test', email_confirmed_at: '2026-01-01T00:00:00Z' }
    : value === ordinaryBearer ? { id: ordinary, email: 'salon@example.test', email_confirmed_at: '2026-01-01T00:00:00Z', user_metadata: { founder: true, admin: true } }
      : null } })) };
  const analytics = { snapshot: vi.fn(), accounts: vi.fn(), account: vi.fn() };
  let server, base;
  const rpc = async (name, args) => {
    if (name !== 'authorize_founder_access') throw new Error('Unexpected RPC');
    await db.exec('SAVEPOINT http_rpc');
    try {
      await db.exec('SET LOCAL ROLE service_role');
      const data = await authorize([args.p_auth_user_id, args.p_session_id, args.p_action, args.p_endpoint, args.p_subject_id]);
      await db.exec('RESET ROLE; RELEASE SAVEPOINT http_rpc');
      return { data };
    } catch (error) {
      await db.exec('ROLLBACK TO SAVEPOINT http_rpc; RELEASE SAVEPOINT http_rpc');
      return { error };
    }
  };
  const request = (path, method = 'POST', value = bearer) => fetch(base + path, { method, headers: value ? { authorization: `Bearer ${value}` } : {} });
  beforeAll(async () => {
    const app = express();
    app.use(createFounderRouter({ analytics, authorize: createFounderAuth({ auth, audit: createFounderAudit({ db: { rpc } }), now: () => now }), limits: false }));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise(resolve => server.close(resolve)));
  beforeEach(() => {
    auth.getUser.mockClear();
    for (const fn of Object.values(analytics)) fn.mockReset();
  });
  it('keeps GET and POST data and exports inaccessible to anonymous or ordinary confirmed salon identities', async () => {
    for (const method of ['GET', 'POST']) for (const path of routes) for (const [value, status] of [[null, 401], [ordinaryBearer, 403]]) {
      const result = await request(path, method, value);
      expect(result.status).toBe(status); expect(result.headers.get('cache-control')).toContain('no-store');
      expect(await result.text()).not.toContain('salon@example.test');
    }
    expect(Object.values(analytics).every(fn => fn.mock.calls.length === 0)).toBe(true);
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toEqual([]);
  });
  it('audits every GET and POST before reading data and exposes only the verified viewer at access', async () => {
    const checked = async (endpoint, value) => {
      const audit = (await db.query('SELECT endpoint FROM founder_access_events WHERE endpoint=$1', [endpoint])).rows;
      expect(audit.length).toBeGreaterThan(0);
      return value;
    };
    analytics.snapshot.mockImplementation(() => checked('dashboard', { total: 3 }));
    analytics.accounts.mockImplementation(options => checked(options.export ? 'accounts_export' : 'accounts', {
      total: 1, items: [{ auth_id: ordinary, email: 'salon@example.test', counts: { bookings: 0 }, client_note: 'NEVER_EXPORT' }],
    }));
    analytics.account.mockImplementation(() => checked('account', { auth_id: ordinary }));
    for (const method of ['GET', 'POST']) for (const path of routes) {
      const result = await request(path + '?search=private-filter', method);
      expect(result.status).toBe(200); expect(result.headers.get('cache-control')).toContain('no-store');
      if (path === '/access') expect(await result.json()).toEqual({ authorized: true, viewer: { email: 'founder@example.test' } });
      else if (path === '/accounts-export') expect(await result.text()).not.toContain('NEVER_EXPORT');
      else await result.text();
    }
    const events = (await db.query('SELECT * FROM founder_access_events')).rows;
    expect(events).toHaveLength(10); expect(auth.getUser).toHaveBeenCalledTimes(10);
    expect(events.filter(event => event.action === 'export')).toHaveLength(2);
    expect(events.filter(event => event.endpoint === 'account').map(event => event.subject_id)).toEqual([ordinary, ordinary]);
    expect(JSON.stringify(events)).not.toContain('private-filter');
  });
  it('blocks a formerly authorized bearer after grant/session revocation and fails closed on audit outage', async () => {
    expect((await request('/access')).status).toBe(200);
    await db.query('UPDATE founder_operators SET enabled=false WHERE auth_user_id=$1', [owner]);
    expect((await request('/dashboard')).status).toBe(403);
    expect((await request('/accounts-export')).status).toBe(403);
    await db.query('UPDATE founder_operators SET enabled=true WHERE auth_user_id=$1', [owner]);
    await db.query('DELETE FROM auth.sessions WHERE id=$1', [session]);
    expect((await request('/dashboard')).status).toBe(401);
    await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [session, owner]);
    await db.exec('REVOKE INSERT ON founder_access_events FROM service_role');
    const failed = await request('/accounts-export');
    expect(failed.status).toBe(503); expect(await failed.text()).not.toMatch(/permission|INSERT|founder_access_events/);
    expect(Object.values(analytics).every(fn => fn.mock.calls.length === 0)).toBe(true);
    expect((await db.query('SELECT * FROM founder_access_events')).rows).toHaveLength(1);
  });
});
