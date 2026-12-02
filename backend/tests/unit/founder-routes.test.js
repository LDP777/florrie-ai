import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import { createFounderRouter, founderOptions, founderAccountsCsv, founderWaitlistCsv, founderCsvCell } from '../../src/routes/founder.js';

describe('Founder query boundary', () => {
  it('accepts only bounded scalar filters and a paired date range', () => {
    expect(founderOptions({ from: '2026-12-01', to: '2026-12-02', include_internal: 'true', limit: '50' })).toMatchObject({ includeInternal: true, limit: 50, page: 1, export: false });
    for (const query of [{ from: '2026-12-01' }, { to: ['2026-12-01'] }, { include_internal: 'yes' }, { status: 'anything' }, { limit: '101' }, { page: '0' }, { search: 'x'.repeat(161) }, { search: 'a\nSECRET' }, { from: 'bad', to: 'bad' }]) expect(() => founderOptions(query)).toThrow();
  });
  it('pins exports to the whole filtered result with a strict cap', () => {
    expect(founderOptions({ page: '9', limit: '1', search: ' studio ' }, true)).toMatchObject({ page: 1, limit: 10000, export: true, search: 'studio' });
  });
  it('quotes content and prevents spreadsheet formulas after whitespace', () => {
    for (const text of ['=HYPERLINK("bad")', '+123', '-1+1', '@SUM(1)', '  =1', '\t=1', '\r@x', '\uFEFF=1']) expect(founderCsvCell(text)).toMatch(/^"'/);
    expect(founderCsvCell('A,"B"\nC')).toBe('"A,""B""\nC"');
    const csv = founderAccountsCsv([{ auth_id: 'safe', email: 'owner@example.com', secret: 'NEVER EXPORT', client_message: 'PRIVATE', counts: { bookings: 0 } }]);
    expect(csv).toContain('owner@example.com');
    expect(csv).not.toContain('NEVER EXPORT');
    expect(csv).not.toContain('PRIVATE');
  });
});

describe('Founder HTTP routes', () => {
  let server, base;
  const calls = [];
  const analytics = { snapshot: vi.fn(), accounts: vi.fn(), account: vi.fn(), waitlist: vi.fn() };
  const authorize = context => (req, res, next) => {
    calls.push(context);
    if (req.headers.authorization !== 'Bearer founder-fixture') return res.status(403).json({ error: 'denied' });
    req.founder = { auth_user_id: 'founder', email: 'founder@example.com' };
    next();
  };
  const get = path => fetch(base + path, { headers: { authorization: 'Bearer founder-fixture' } });
  beforeAll(async () => {
    const app = express(); app.use(createFounderRouter({ analytics, authorize, limits: false }));
    server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise(resolve => server.close(resolve)));
  it('requires founder authorization on every data and export route', async () => {
    for (const path of ['/access', '/dashboard', '/accounts', '/accounts-export', '/accounts/uuid', '/waitlist', '/waitlist-export']) {
      const result = await fetch(base + path); expect(result.status).toBe(403); expect(result.headers.get('cache-control')).toContain('no-store');
    }
    expect(analytics.snapshot).not.toHaveBeenCalled(); expect(analytics.accounts).not.toHaveBeenCalled(); expect(analytics.account).not.toHaveBeenCalled();
    expect(calls.map(c => c.endpoint)).toEqual(['access', 'dashboard', 'accounts', 'accounts_export', 'account', 'waitlist', 'waitlist_export']);
    expect(calls[3].action).toBe('export'); expect(calls[4].subject({ params: { authId: 'subject' } })).toBe('subject');
  });
  it('returns only verified email at access and no-cache headers', async () => {
    const result = await get('/access'); expect(await result.json()).toEqual({ authorized: true, viewer: { email: 'founder@example.com' } });
    expect(result.headers.get('vary')).toContain('Authorization');
  });
  it('supports authenticated POST reads which older GET-caching workers cannot replay', async () => {
    const denied = await fetch(base + '/access', { method: 'POST' }); expect(denied.status).toBe(403);
    const allowed = await fetch(base + '/access', { method: 'POST', headers: { authorization: 'Bearer founder-fixture' } });
    expect(allowed.status).toBe(200); expect(allowed.headers.get('cache-control')).toContain('no-store');
    expect(await allowed.json()).toEqual({ authorized: true, viewer: { email: 'founder@example.com' } });
  });
  it('does not forward provider or SQL details on failures', async () => {
    analytics.snapshot.mockRejectedValueOnce(new Error('secret token, SELECT all_client_messages'));
    const result = await get('/dashboard'); expect(result.status).toBe(503); expect(await result.text()).not.toMatch(/secret|SELECT|messages/);
  });
  it('does not pass malformed filters into expensive analytics calls', async () => {
    analytics.snapshot.mockClear(); const result = await get('/dashboard?limit=9999'); expect(result.status).toBe(400); expect(analytics.snapshot).not.toHaveBeenCalled();
  });
  it('refuses partial exports rather than silently dropping accounts', async () => {
    analytics.accounts.mockResolvedValueOnce({ total: 25, items: [] }); expect((await get('/accounts-export')).status).toBe(503);
    analytics.accounts.mockResolvedValueOnce({ total: 10001, items: [] }); expect((await get('/accounts-export')).status).toBe(413);
    analytics.accounts.mockResolvedValueOnce({ total: 1, items: [{ auth_id: 'one', business_name: '=malicious' }] });
    const result = await get('/accounts-export'); expect(result.status).toBe(200); expect(result.headers.get('content-disposition')).toContain('florrie-accounts.csv'); expect(await result.text()).toContain("'=malicious");
  });
  it('defaults to artist profiles and consenting launch subscribers',async()=>{
    expect(founderOptions().status).toBe('artists');
    expect(founderOptions({},false,'waitlist').status).toBe('active');
    expect(()=>founderOptions({status:'pending'},false,'waitlist')).toThrow();
    analytics.waitlist.mockResolvedValueOnce({items:[],total:0});
    expect((await get('/waitlist')).status).toBe(200);
    expect(analytics.waitlist).toHaveBeenLastCalledWith(expect.objectContaining({status:'active',includeInternal:false}));
  });
  it('bounds waitlist exports and excludes private tokens from CSV',async()=>{
    analytics.waitlist.mockResolvedValueOnce({total:1,items:[]});expect((await get('/waitlist-export')).status).toBe(503);
    analytics.waitlist.mockResolvedValueOnce({total:10001,items:[]});expect((await get('/waitlist-export')).status).toBe(413);
    const row={name:'=formula',email:'subscriber@example.test',status:'active',unsubscribe_token:'PRIVATE_TOKEN',welcome_claim:'PRIVATE_CLAIM'};
    analytics.waitlist.mockResolvedValueOnce({total:1,items:[row]});
    const result=await get('/waitlist-export');expect(result.status).toBe(200);expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.text()).toContain("'=formula");expect(founderWaitlistCsv([row])).not.toMatch(/PRIVATE_TOKEN|PRIVATE_CLAIM/);
    expect(calls.at(-1)).toMatchObject({endpoint:'waitlist_export',action:'export'});
  });
  it('returns 404 for deleted or missing accounts', async () => {
    analytics.account.mockResolvedValueOnce(null); expect((await get('/accounts/uuid')).status).toBe(404);
  });
});
