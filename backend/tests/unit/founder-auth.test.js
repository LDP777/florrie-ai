import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/config.js', () => ({ supabase: {}, supabaseAnon: { auth: {} } }));
import { createFounderAuth } from '../../src/middleware/founder-auth.js';
import { createFounderAudit, pruneFounderAccessEvents } from '../../src/services/founder-audit.js';

const owner = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const session = '33333333-3333-4333-8333-333333333333', auditId = '44444444-4444-4444-8444-444444444444';
const now = Date.parse('2026-12-02T03:00:00Z'), seconds = now / 1000;
const jwt = changes => ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated', session_id: session, iat: seconds - 60, exp: seconds + 3540, ...changes })).toString('base64url'), 'signature'].join('.');
function fixture() {
  const user = { id: owner, email: 'founder@example.test', email_confirmed_at: '2026-01-01T00:00:00Z' };
  const auth = { getUser: vi.fn(async () => ({ data: { user }, error: null })) };
  const audit = vi.fn(async () => 'authorized');
  const requireFounder = createFounderAuth({ auth, audit, now: () => now });
  async function call({ claims, header = `Bearer ${jwt(claims)}`, route = { endpoint: 'dashboard' }, extras = {} } = {}) {
    const req = { headers: { authorization: header }, ...extras }, res = { headers: {}, statusCode: 200,
      set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    const next = vi.fn(); await requireFounder(route)(req, res, next);
    return { req, res, next };
  }
  return { user, auth, audit, requireFounder, call };
}

describe('private founder authorization', () => {
  it('freshly verifies every exact bearer and confirms the audit before granting access', async () => {
    const f = fixture(), order = [];
    f.audit.mockImplementation(async () => { order.push('audit'); return 'authorized'; });
    const result = await f.call({ extras: { user: { id: other }, beautician: { owner_access_approved: true } } });
    expect(f.auth.getUser).toHaveBeenCalledWith(jwt());
    expect(f.audit).toHaveBeenCalledWith({ authUserId: owner, sessionId: session, endpoint: 'dashboard', action: 'read', subjectId: null });
    expect(result.next).toHaveBeenCalledOnce(); expect(order).toEqual(['audit']);
    expect(result.req.founder).toEqual({ auth_user_id: owner, session_id: session, email: 'founder@example.test' });
    expect(result.req.user.id).toBe(other); expect(result.res.headers['Cache-Control']).toBe('no-store');
    await f.call(); expect(f.auth.getUser).toHaveBeenCalledTimes(2); expect(f.audit).toHaveBeenCalledTimes(2);
  });
  it('allows the explicit founder independently of salon approval, trial and onboarding', async () => {
    const f = fixture();
    const { next } = await f.call({ extras: { beautician: { owner_access_approved: false, subscription_status: 'expired', onboarding_completed_at: null } } });
    expect(next).toHaveBeenCalledOnce();
  });
  it('denies ordinary salons and forged metadata despite a confirmed email', async () => {
    const f = fixture(); f.user.user_metadata = { founder: true, role: 'founder', admin: true }; f.user.app_metadata = { founder: true };
    f.audit.mockResolvedValue('forbidden');
    const { res, next } = await f.call({ claims: { user_metadata: { founder: true }, app_metadata: { founder: true } }, extras: { beautician: { owner_access_approved: true } } });
    expect(res.statusCode).toBe(403); expect(next).not.toHaveBeenCalled();
  });
  it('checks operator revocation again on the next request without a role cache', async () => {
    const f = fixture(); expect((await f.call()).next).toHaveBeenCalledOnce();
    f.audit.mockResolvedValue('forbidden'); expect((await f.call()).res.statusCode).toBe(403);
    expect(f.audit).toHaveBeenCalledTimes(2);
  });
  it('rejects a deleted user or revoked session even if the bearer is not expired', async () => {
    const f = fixture(); f.audit.mockResolvedValue('invalid_session');
    expect((await f.call()).res.statusCode).toBe(401);
    f.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await f.call()).res.statusCode).toBe(401); expect(f.audit).toHaveBeenCalledOnce();
  });
  it.each(['', 'token', 'Basic token', 'Bearer token', `Bearer ${jwt()} extra`, `Bearer ${'a'.repeat(17000)}`])('rejects malformed authorization without calling Auth: %s', async header => {
    const f = fixture(); const result = await f.call({ header });
    expect(result.res.statusCode).toBe(401); expect(result.next).not.toHaveBeenCalled(); expect(f.auth.getUser).not.toHaveBeenCalled();
  });
  it.each([
    { sub: other }, { role: 'service_role' }, { aud: 'other' }, { session_id: other + 'bad' }, { session_id: null },
    { exp: seconds }, { iat: seconds + 61 }, { exp: seconds + 3601, iat: seconds }, { iat: null }, { exp: null }, { nbf: seconds + 31 },
  ])('rejects verified tokens with invalid identity, session or lifetime: %j', async claims => {
    const f = fixture(); const result = await f.call({ claims });
    expect(result.res.statusCode).toBe(401); expect(f.audit).not.toHaveBeenCalled();
  });
  it.each([{ status: 401 }, { status: 403 }, { status: 400, code: 'bad_jwt' }, { code: 'user_not_found' }, { status: 400, name: 'AuthSessionMissingError' }])('returns 401 for authoritative invalid Auth responses: %j', async error => {
    const f = fixture(); f.auth.getUser.mockResolvedValue({ data: {}, error });
    expect((await f.call()).res.statusCode).toBe(401); expect(f.audit).not.toHaveBeenCalled();
  });
  it.each([{ status: 503 }, { status: 429 }, { status: 400, code: 'unexpected_failure' }])('returns 503 for Auth unavailability instead of pretending permission was denied: %j', async error => {
    const f = fixture(); f.auth.getUser.mockResolvedValue({ data: {}, error });
    expect((await f.call()).res.statusCode).toBe(503); expect(f.audit).not.toHaveBeenCalled();
  });
  it('fails closed without logging or returning dependency errors containing sensitive data', async () => {
    const f = fixture(); f.auth.getUser.mockRejectedValue(new Error('private token and query details'));
    let result = await f.call(); expect(result.res.statusCode).toBe(503); expect(JSON.stringify(result.res.body)).not.toContain('private token');
    f.auth.getUser.mockResolvedValue({ data: { user: f.user } }); f.audit.mockRejectedValue(new Error('private audit details'));
    result = await f.call(); expect(result.res.statusCode).toBe(503); expect(result.next).not.toHaveBeenCalled();
    expect(result.res.headers['Cache-Control']).toBe('no-store');
  });
  it('passes only the static endpoint and subject UUID to audit, excluding request details', async () => {
    const f = fixture();
    await f.call({ route: { endpoint: 'account', subject: req => req.params.authId }, extras: { params: { authId: other },
      originalUrl: '/accounts?search=private@example.test', query: { search: 'private@example.test' }, body: { medical: 'private' }, ip: '127.0.0.1' } });
    expect(f.audit.mock.calls[0][0]).toEqual({ authUserId: owner, sessionId: session, action: 'read', endpoint: 'account', subjectId: other });
    await f.call({ route: { endpoint: 'accounts_export', action: 'export' } });
    expect(f.audit.mock.calls[1][0].action).toBe('export');
  });
  it('rejects dynamic audit names and invalid subject IDs', async () => {
    const f = fixture(); expect(() => f.requireFounder({ endpoint: '/accounts?email=person@example.test' })).toThrow();
    expect(() => f.requireFounder({ endpoint: 'accounts_export', action: 'read' })).toThrow();
    expect((await f.call({ route: { endpoint: 'account', subject: () => 'private@example.test' } })).res.statusCode).toBe(400);
    expect(f.audit).not.toHaveBeenCalled();
  });
  it('does not disclose an unconfirmed email as the verified founder viewer', async () => {
    const f = fixture(); f.user.email_confirmed_at = null;
    expect((await f.call()).req.founder.email).toBeNull();
  });
});

describe('founder audit transport', () => {
  const args = { authUserId: owner, sessionId: session, endpoint: 'dashboard', action: 'read' };
  it('requires the RPC to confirm a persisted audit ID', async () => {
    const db = { rpc: vi.fn(async () => ({ data: { status: 'authorized', audit_id: auditId } })) }, audit = createFounderAudit({ db });
    expect(await audit(args)).toBe('authorized');
    expect(db.rpc).toHaveBeenCalledWith('authorize_founder_access', { p_auth_user_id: owner, p_session_id: session, p_action: 'read', p_endpoint: 'dashboard', p_subject_id: null });
    for (const result of [{ data: { status: 'authorized' } }, { data: null }, { data: { status: 'unknown' } }, { data: { status: 'authorized', audit_id: auditId }, error: { message: 'failed' } }]) {
      db.rpc.mockResolvedValue(result); await expect(audit(args)).rejects.toThrow();
    }
  });
  it('uses the fixed 90-day purge RPC and refuses unconfirmed retention', async () => {
    const db = { rpc: vi.fn(async () => ({ data: 3 })) };
    expect(await pruneFounderAccessEvents({ db })).toEqual({ deleted: 3 }); expect(db.rpc).toHaveBeenCalledWith('purge_founder_access_events');
    db.rpc.mockResolvedValue({ data: null }); await expect(pruneFounderAccessEvents({ db })).rejects.toThrow();
  });
});
