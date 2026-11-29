import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ results: {}, calls: [] }));
vi.mock('../../src/config.js', () => ({
  supabase: {
    from(table) {
      const call = { table, columns: null, filters: [] };
      state.calls.push(call);
      const settle = () => {
        const key = table === 'outbound_sends'
          ? (call.filters.some(([column, values]) => column === 'status' && values.includes('pending_approval')) ? 'recent' : 'monthly')
          : table;
        const result = state.results[key];
        if (result instanceof Error) return Promise.reject(result);
        return Promise.resolve(result || { data: null, error: null, count: 0 });
      };
      const query = {
        select(columns) { call.columns = columns; return query; },
        eq(column, value) { call.filters.push([column, value]); return query; },
        in(column, value) { call.filters.push([column, value]); return query; },
        gte() { return query; },
        maybeSingle: settle,
        then(resolve, reject) { return settle().then(resolve, reject); },
      };
      return query;
    },
  },
}));
vi.mock('../../src/lib/logger.js', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../../src/services/whatsapp-metering.js', () => ({
  getMonthlyUsage: async () => ({ total_sent: 0, free_limit: 120 }),
}));

const { isKnownClient, clientAutonomyOverride, evaluateOutbound } = await import('../../src/lib/outbound-guard.js');
const client = { id: 'c1', marketing_consent: true, marketing_opted_out_at: null, messaging_autonomy: 'florrie' };
const input = { beauticianId: 'b1', clientId: 'c1', client, messageType: 'rebook_nudge', channel: 'instagram' };

beforeEach(() => {
  state.calls = [];
  state.results = {
    appointments: { count: 0, error: null },
    clients: { data: { ...client }, error: null },
    beauticians: { data: { timezone: 'Europe/London', autonomy: { proactive: 'auto' } }, error: null },
    recent: { count: 0, error: null },
    monthly: { count: 0, error: null },
  };
  vi.useFakeTimers({ now: new Date('2026-09-06T11:00:00Z'), toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('a failed permission read cannot authorize an autonomous send', () => {
  it.each(['pending', 'needs_review', 'completed'])('blocks transactional reminders and proactive sends after a %s deletion request', async status => {
    state.results.account_deletions = { data: { id: 'deletion-request', status }, error: null };
    for (const messageType of ['appointment_reminder', 'patch_test', 'booking_confirmation', 'rebook_nudge']) {
      expect(await evaluateOutbound({ ...input, messageType })).toMatchObject({ decision: 'block', reason: 'account_deleted' });
    }
    const lookup = state.calls.find(call => call.table === 'account_deletions');
    expect(lookup.filters).toContainEqual(['beautician_id', 'b1']);
  });
  it.each([{ data: null, error: { message: 'offline' } }, new Error('offline'), {}])('holds reminders when deletion status cannot be checked: %j', async failure => {
    state.results.account_deletions = failure;
    expect(await evaluateOutbound({ ...input, messageType: 'appointment_reminder' }))
      .toMatchObject({ decision: 'block', reason: 'account_status_unavailable' });
  });
  it.each([
    { count: null, error: { message: 'database unavailable' } },
    { count: null, error: null },
    new Error('network unavailable'),
  ])('holds unknown client history for review: %j', async result => {
    state.results.appointments = result;
    expect(await isKnownClient('b1', 'c1')).toBe(true);
    const decision = await evaluateOutbound({ ...input, messageType: 'ai_reply' });
    expect(decision.decision).toBe('approve');
  });

  it('distinguishes a successful zero count from unknown history', async () => {
    expect(await isKnownClient('b1', 'c1')).toBe(false);
    expect(state.calls[0].filters).toContainEqual(['beautician_id', 'b1']);
    expect(state.calls[0].filters).toContainEqual(['client_id', 'c1']);
  });

  it.each([
    { data: null, error: { message: 'database unavailable' } },
    { data: null, error: null },
    { data: {}, error: null },
    new Error('network unavailable'),
  ])('drafts when the client override cannot be read: %j', async result => {
    state.results.clients = result;
    expect(await clientAutonomyOverride('b1', 'c1')).toBe('drafts');
  });

  it('retains an explicitly unset or saved human-only override', async () => {
    state.results.clients = { data: { messaging_autonomy: null }, error: null };
    expect(await clientAutonomyOverride('b1', 'c1')).toBe(null);
    expect(await clientAutonomyOverride('b1', 'c1', { messaging_autonomy: 'just_me' })).toBe('just_me');
  });
});

describe('proactive delivery requires consent and readable frequency limits', () => {
  it.each([false, null])('does not contact a client with consent=%j', async consent => {
    const verdict = await evaluateOutbound({ ...input, client: { ...client, marketing_consent: consent } });
    expect(verdict).toMatchObject({ decision: 'block', reason: 'no_consent' });
  });

  it('re-reads missing consent and blocks if the stored answer is false', async () => {
    const incomplete = { ...client };
    delete incomplete.marketing_consent;
    state.results.clients.data.marketing_consent = false;
    expect(await evaluateOutbound({ ...input, client: incomplete })).toMatchObject({ decision: 'block', reason: 'no_consent' });
    expect(state.calls.some(c => c.table === 'clients' && c.columns.includes('marketing_consent'))).toBe(true);
  });

  it.each(['recent', 'monthly'])('blocks when the %s send history is unreadable', async key => {
    state.results[key] = { count: null, error: { message: 'database unavailable' } };
    expect(await evaluateOutbound(input)).toMatchObject({ decision: 'block', reason: 'frequency_unavailable' });
  });

  it('still permits explicitly trusted, consented outreach with zero previous sends', async () => {
    expect(await evaluateOutbound(input)).toMatchObject({ decision: 'send', reason: 'client_trusted_florrie' });
  });

  it('does not bypass an unreadable global switch for a trusted client', async () => {
    state.results.beauticians = { data: null, error: { message: 'database unavailable' } };
    expect(await evaluateOutbound(input)).toMatchObject({ decision: 'block', reason: 'autonomy_unavailable' });
  });

  it('uses the client row ID for frequency checks when no separate ID was supplied', async () => {
    expect((await evaluateOutbound({ ...input, clientId: undefined })).decision).toBe('send');
    for (const call of state.calls.filter(c => c.table === 'outbound_sends')) {
      expect(call.filters).toContainEqual(['client_id', client.id]);
    }
  });

  it('does not apply marketing permission to a booking confirmation', async () => {
    expect(await evaluateOutbound({ ...input, messageType: 'booking_confirmation', client: { ...client, marketing_consent: false } }))
      .toMatchObject({ decision: 'send', reason: 'transactional' });
  });
});

describe('owner-confirmed review automation',()=>{
  const review=()=>({...input,messageType:'review_request',client:{...client,messaging_autonomy:null},confirmedReviewVisit:true});
  it('honours explicit review auto for a known client after a verified visit',async()=>{
    state.results.appointments.count=3;
    state.results.beauticians.data.autonomy={review_request:'auto'};
    expect(await evaluateOutbound(review())).toMatchObject({decision:'send',reason:'confirmed_visit_review'});
    expect((await evaluateOutbound({...review(),confirmedReviewVisit:false})).decision).toBe('approve');
  });
  it('does not widen the generic proactive auto setting',async()=>{
    state.results.appointments.count=3;
    expect((await evaluateOutbound(review())).decision).toBe('approve');
  });
  it.each(['drafts','just_me'])('preserves the client’s %s override',async messaging_autonomy=>{
    state.results.beauticians.data.autonomy={review_request:'auto'};
    expect((await evaluateOutbound({...review(),client:{...client,messaging_autonomy}})).decision).toBe('approve');
  });
  it('preserves off, consent and opt-out checks',async()=>{
    state.results.beauticians.data.autonomy={review_request:'off'};
    expect((await evaluateOutbound(review())).decision).toBe('block');
    state.results.beauticians.data.autonomy.review_request='auto';
    expect((await evaluateOutbound({...review(),client:{...client,marketing_consent:false}})).decision).toBe('block');
    expect((await evaluateOutbound({...review(),client:{...client,marketing_opted_out_at:new Date().toISOString()}})).decision).toBe('block');
  });
});

it.each(['pending_storage','needs_review','completed'])('blocks reminders and AI sends for a client with %s erasure',async status=>{
 state.results.client_erasure_jobs={data:{id:'client-erase',status},error:null};
 for(const messageType of ['appointment_reminder','patch_test','booking_confirmation','rebook_nudge','ai_reply'])
  expect(await evaluateOutbound({...input,messageType})).toMatchObject({decision:'block',reason:'client_erased'});
 const lookup=state.calls.find(call=>call.table==='client_erasure_jobs');
 expect(lookup.filters).toContainEqual(['beautician_id','b1']); expect(lookup.filters).toContainEqual(['client_id','c1']);
});
it('holds a reminder if client erasure state cannot be verified',async()=>{
 state.results.client_erasure_jobs={data:null,error:{message:'offline'}};
 expect(await evaluateOutbound({...input,messageType:'appointment_reminder'})).toMatchObject({decision:'block',reason:'client_status_unavailable'});
});
