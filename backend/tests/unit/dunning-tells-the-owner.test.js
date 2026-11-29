/**
 * A declined renewal used to produce nothing.
 *
 * Neither webhook handled invoice.payment_failed or invoice.paid. Stripe
 * retried the dead card in silence, the subscription slid to past_due, the
 * paywall locked the diary, and the owner found out from a client who could
 * not book. No email, no banner, no Sentry.
 *
 * Now: invoice.payment_failed marks the salon past_due, stamps
 * payment_failed_at so the grace period has a clock, emails the owner, and
 * tells Sentry. invoice.paid puts it back and clears the stamp.
 *
 * payment_failed_at comes from migration 20260902_backend027, which is
 * applied by hand, so both halves are tested with the column present AND
 * missing. A missing column must cost the marker only, never the status,
 * which is why the two are separate writes.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_dunning';
process.env.APP_URL = 'https://app.florrie.test';

/* ------------------------------------------------------------- the stripe -- */
const fakeStripe = {
  webhooks: {
    constructEvent: (p) =>
      typeof p === 'string' || Buffer.isBuffer(p) ? JSON.parse(p.toString()) : p,
  },
  paymentIntents: { retrieve: async () => ({ status: 'succeeded' }) },
  customers: { create: async () => ({ id: 'cus_1' }) },
  subscriptions: { create: async () => ({ id: 'sub_1' }), retrieve: vi.fn(async id => structuredClone(liveSubscriptions.get(id))) },
  invoices: { retrieve: async id => structuredClone(liveInvoices.get(id)) },
};
vi.mock('stripe', () => ({
  default: class FakeStripe { constructor() { return fakeStripe; } },
}));

/* ----------------------------------------------------------------- the db -- */
const db = { beauticians: [], stripe_events: [], billing_notices: [] };
const schema = { paymentFailedAtExists: true };
const liveInvoices = new Map();
const liveSubscriptions = new Map();
let noticeSeq=0, missingReceipt=false, ownerDatabaseFailure=null;

function makeBuilder(table) {
  const preds = [];
  let pending = null;
  let inserted = null;
  const rows = () => (db[table] || []).filter(r => preds.every(p => p(r)));
  const settle = () => {
    if(table==='beauticians' && ownerDatabaseFailure===(pending?'write':'read')) return {data:null,error:{code:'08006',message:'Temporary database failure'}};
    if (pending) {
      if(table==='beauticians' && ownerDatabaseFailure==='marker' && 'payment_failed_at' in pending) {
        return {data:null,error:{code:'23514',message:'Failure marker write rejected'}};
      }
      // PostgREST: an unknown column anywhere in the payload rejects the
      // WHOLE update, resolved as { data: null, error }.
      if (table === 'beauticians' && !schema.paymentFailedAtExists && 'payment_failed_at' in pending) {
        return { data: null, error: { code: '42703', message: 'column beauticians.payment_failed_at does not exist' } };
      }
      const hit = rows();
      for (const r of hit) Object.assign(r, pending);
      return { data: hit, error: null };
    }
    if (inserted) {
      // stripe_events.id is the PRIMARY KEY; the two webhook routes rely on
      // the 23505 to decide who processes an event.
      if (table === 'stripe_events' && db.stripe_events.some(e => e.id === inserted.id)) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "stripe_events_pkey"' } };
      }
      if (table === 'billing_notices') {
        if (db.billing_notices.some(n=>n.notice_key===inserted.notice_key)) return { data:null,error:{code:'23505'} };
        inserted={id:`notice_${++noticeSeq}`,status:'pending',first_attempt_at:null,next_attempt_at:new Date().toISOString(),...inserted};
      }
      db[table].push(inserted);
      return { data: [inserted], error: null };
    }
    return { data: rows(), error: null };
  };
  const b = {
    select() { return b; },
    update(p) { pending = p; return b; },
    insert(p) { inserted = { ...p }; return b; },
    eq(c, v) { preds.push(r => (c === 'data->billing_claim->>token' ? r.data?.billing_claim?.token : r[c]) === v); return b; },
    is(c, v) { return b.eq(c, v); },
    maybeSingle() { const s = settle(); return Promise.resolve({ data: structuredClone(s.data?.[0] || null), error: s.error }); },
    single() { const s = settle(); return Promise.resolve({ data: structuredClone(s.data?.[0] || null), error: s.error }); },
    then(res) { return Promise.resolve(settle()).then(res); },
  };
  return b;
}
const supabase = { rpc: async (name,args) => {
  if (name === 'is_deleted_account_event') return { data: false, error: null };
  if (name === 'claim_billing_notice') {
    const row=db.billing_notices.find(n=>n.id===args.p_id);
    if(!row||!['pending','sending'].includes(row.status)||row.lease_token) return {data:[],error:null};
    Object.assign(row,{status:'sending',lease_token:args.p_lease});return {data:[structuredClone(row)],error:null};
  }
  throw new Error('Unexpected RPC: ' + name);
}, from: t => makeBuilder(t) };

const sentryMessages = [];
const sentryExceptions = [];
const loggedErrors = [];
const loggedWarnings = [];
const emails = [];

vi.mock('../../src/config.js', () => ({ supabase, supabaseAnon: supabase, supabaseAdmin: supabase }));
vi.mock('../../src/lib/logger.js', () => ({
  default: {
    info() {}, debug() {}, fatal() {},
    warn(...args) { loggedWarnings.push(args); },
    error(...args) { loggedErrors.push(args); },
  },
}));
vi.mock('@sentry/node', () => ({
  captureMessage(msg, ctx) { sentryMessages.push({ msg, ctx }); },
  captureException(err, ctx) { sentryExceptions.push({ err, ctx }); },
  setUser() {},
}));
vi.mock('../../src/middleware/auth.js', () => ({
  requireAuth: (req, _res, next) => { req.beautician = { id: 'biz-1' }; next(); },
}));
vi.mock('../../src/services/notifications.js', () => ({
  notifyBookingConfirmed: async () => ({}),
  sendEmail: async (args) => { emails.push(args); return missingReceipt ? null : { id: 'email_1' }; },
}));
vi.mock('../../src/services/push-notifications.js', () => ({ pushBookingConfirmed: async () => {} }));
vi.mock('../../src/services/stripe-cleanup.js', () => ({ cleanupStripeEvents: async () => ({ deleted: 0 }) }));
vi.mock('../../src/services/policy-fees.js', () => ({ chargePolicyFee: async () => ({}) }));

const { default: stripeRouter } = await import('../../src/routes/stripe.js');
const { default: billingRouter } = await import('../../src/routes/billing.js');
const { DUNNING_EVENT_TYPES } = await import('../../src/services/dunning.js');

/* ------------------------------------------------------------- the server -- */
const app = express();
app.use(express.json());
app.use('/api/stripe', stripeRouter);
app.use('/api/billing', billingRouter);
const server = createServer(app);
await new Promise(r => server.listen(0, r));
const PORT = server.address().port;

let eventSeq = 0;
const sendEvent = (event, path = '/api/stripe/webhook') => {
  if(event.type?.startsWith('invoice.') && !liveInvoices.has(event.data.object.id)) liveInvoices.set(event.data.object.id,structuredClone(event.data.object));
  return fetch(`http://127.0.0.1:${PORT}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=fake' },
  body: JSON.stringify({ id: `evt_${++eventSeq}`, created:Math.floor(Date.now()/1000), ...event }),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));
};

// An invoice the way Stripe sends it for a subscription renewal: the
// subscription's metadata is copied onto subscription_details.
const invoice = (overrides = {}) => ({
  id: 'in_1',
  customer: 'cus_ellie',
  subscription: 'sub_ellie',
  attempt_count: 1,
  amount_due: 2900,
  amount_remaining:2900,status:'open',paid:false,created:Math.floor(Date.now()/1000),
  subscription_details: { metadata: { beautician_id: 'biz-1', plan: 'florrie' } },
  ...overrides,
});
const paymentFailed = (inv = invoice()) => ({ type: 'invoice.payment_failed', data: { object: inv } });
const paid = (inv = invoice({status:'paid',paid:true,amount_remaining:0})) => ({ type: 'invoice.paid', data: { object: inv } });

const stored = () => db.beauticians.find(b => b.id === 'biz-1');

beforeEach(() => {
  db.beauticians = [{
    id: 'biz-1',
    email: 'ellie@example.com',
    first_name: 'Ellie',
    business_name: 'Ellie Lashes',
    subscription_plan: 'florrie',
    subscription_status: 'active',
    subscription_stripe_id: 'sub_ellie',
    stripe_customer_id: 'cus_ellie',
    payment_failed_at: null,
  }];
  db.stripe_events = [];
  db.billing_notices=[];liveInvoices.clear();noticeSeq=0;missingReceipt=false;ownerDatabaseFailure=null;
  liveSubscriptions.clear();
  liveSubscriptions.set('sub_ellie',{id:'sub_ellie',customer:'cus_ellie',status:'active',latest_invoice:'in_1'});
  fakeStripe.subscriptions.retrieve.mockReset().mockImplementation(async id=>structuredClone(liveSubscriptions.get(id)));
  schema.paymentFailedAtExists = true;
  sentryMessages.length = 0;
  sentryExceptions.length = 0;
  loggedErrors.length = 0;
  loggedWarnings.length = 0;
  emails.length = 0;
});

/* ============================================= invoice.payment_failed === */
describe('invoice.payment_failed, column present', () => {
  it('marks the salon past_due and stamps payment_failed_at', async () => {
    const r = await sendEvent(paymentFailed());
    expect(r.status).toBe(200);
    expect(stored().subscription_status).toBe('past_due');
    expect(stored().payment_failed_at).toBeTruthy();
    expect(Number.isNaN(new Date(stored().payment_failed_at).getTime())).toBe(false);
  });

  it('emails the owner: what happened, seven days, the billing page, clients unaffected', async () => {
    await sendEvent(paymentFailed());
    expect(emails).toHaveLength(1);
    const mail = emails[0];
    expect(mail.to).toBe('ellie@example.com');
    expect(mail.subject).toMatch(/payment did not go through/i);
    expect(mail.text).toMatch(/7-day grace period/);
    expect(mail.text).toContain('https://app.florrie.test/pricing');
    expect(mail.text).toMatch(/clients are not affected/i);
    expect(mail.html).toContain('https://app.florrie.test/pricing');
  });

  it('tells Sentry at warning level with the beautician id', async () => {
    await sendEvent(paymentFailed());
    const s = sentryMessages.find(m => /payment failed/i.test(m.msg));
    expect(s).toBeTruthy();
    expect(s.ctx.level).toBe('warning');
    expect(s.ctx.extra.beauticianId).toBe('biz-1');
  });

  it('finds the salon by subscription id when the invoice carries no metadata', async () => {
    await sendEvent(paymentFailed(invoice({ subscription_details: null })));
    expect(stored().subscription_status).toBe('past_due');
  });

  it('handles the current Stripe invoice parent shape without legacy subscription fields', async () => {
    await sendEvent(paymentFailed(invoice({ subscription_details: null, subscription: null,
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_ellie', metadata: { beautician_id: 'biz-1' } } } })));
    expect(stored().subscription_status).toBe('past_due');
    expect(emails).toHaveLength(1);
  });

  it('finds the salon by customer id as a last resort', async () => {
    await sendEvent(paymentFailed(invoice({ subscription_details: null, subscription: null })));
    expect(stored().subscription_status).toBe('past_due');
  });

  it('does nothing, but says so, for an invoice that matches no salon', async () => {
    await sendEvent(paymentFailed(invoice({ subscription_details: null, subscription: 'sub_nobody', customer: 'cus_nobody' })));
    expect(stored().subscription_status).toBe('active');
    expect(emails).toHaveLength(0);
    expect(loggedWarnings.some(([, msg]) => /no matching beautician/.test(msg))).toBe(true);
  });

  it('is handled on /api/billing/webhook too, since both URLs are mounted', async () => {
    await sendEvent(paymentFailed(), '/api/billing/webhook');
    expect(stored().subscription_status).toBe('past_due');
    expect(emails).toHaveLength(1);
  });

  it('does not process the same event twice across the two URLs', async () => {
    const ev = paymentFailed();
    liveInvoices.set(ev.data.object.id,structuredClone(ev.data.object));
    const id = 'evt_shared';
    const post = (path) => fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=fake' },
      body: JSON.stringify({ id, ...ev }),
    });
    await post('/api/stripe/webhook');
    await post('/api/billing/webhook');
    expect(db.stripe_events.filter(e => e.id === id)).toHaveLength(1);
    expect(emails).toHaveLength(1);
  });
  it('returns a retryable error for a missing email receipt, preserving the queue and grace start',async()=>{
    missingReceipt=true;const ev={...paymentFailed(),id:'evt_retry',created:Math.floor(Date.now()/1000)-3600};
    expect((await sendEvent(ev)).status).toBe(503);
    expect(db.stripe_events[0].processed_at).toBeNull();expect(db.billing_notices[0].status).toBe('pending');
    const started=stored().payment_failed_at;
    missingReceipt=false;expect((await sendEvent(ev)).status).toBe(200);
    expect(stored().payment_failed_at).toBe(started);expect(db.billing_notices).toHaveLength(1);
    expect(db.billing_notices[0]).toMatchObject({status:'sent',provider_id:'email_1'});
    expect(emails[0]).toEqual(emails[1]);
    expect((await sendEvent(ev)).body.duplicate).toBe(true);expect(emails).toHaveLength(2);
  });
  it('does not mark a recovered invoice past_due or send its delayed failure',async()=>{
    liveInvoices.set('in_1',invoice({status:'paid',paid:true,amount_remaining:0}));
    expect((await sendEvent(paymentFailed())).status).toBe(200);
    expect(stored().subscription_status).toBe('active');expect(stored().payment_failed_at).toBeNull();
    expect(emails).toHaveLength(0);expect(db.billing_notices).toHaveLength(0);
  });
  it.each(['/api/stripe/webhook','/api/billing/webhook'])('retries a failed status write at %s before sending the notice',async path=>{
    ownerDatabaseFailure='write';const ev={...paymentFailed(),id:'evt_failed_write'};
    expect((await sendEvent(ev,path)).status).toBe(503);
    expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();expect(emails).toHaveLength(0);
    ownerDatabaseFailure=null;expect((await sendEvent(ev,path)).status).toBe(200);
    expect(stored().subscription_status).toBe('past_due');expect(emails).toHaveLength(1);
  });
  it('ignores failures and recoveries belonging to an old subscription',async()=>{
    stored().subscription_stripe_id='sub_new';
    await sendEvent(paymentFailed());expect(stored().subscription_status).toBe('active');
    stored().subscription_status='past_due';await sendEvent(paid());
    expect(stored().subscription_status).toBe('past_due');expect(emails).toHaveLength(0);
  });
  it.each(['cancellation','replacement'])('does not overwrite a %s completed while checking a failed invoice',async change=>{
    const retrieve=fakeStripe.invoices.retrieve;
    fakeStripe.invoices.retrieve=async id=>{
      const snapshot=await retrieve(id);
      if(change==='cancellation')Object.assign(stored(),{subscription_stripe_id:null,subscription_status:'cancelled'});
      else Object.assign(stored(),{subscription_stripe_id:'sub_new',subscription_status:'active'});
      fakeStripe.invoices.retrieve=retrieve;
      return snapshot;
    };
    try {
      const ev={...paymentFailed(),id:`evt_failure_${change}`};
      expect((await sendEvent(ev)).status).toBe(503);
      expect(stored().subscription_status).toBe(change==='cancellation'?'cancelled':'active');
      expect(stored().payment_failed_at).toBeNull();expect(emails).toHaveLength(0);
      expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();
      expect((await sendEvent(ev)).status).toBe(200);
      expect(stored().subscription_status).toBe(change==='cancellation'?'cancelled':'active');
    } finally { fakeStripe.invoices.retrieve=retrieve; }
  });
  it('preserves recovery completed during a failed-invoice lookup even when the status returns to active',async()=>{
    stored().updated_at='2026-11-29T10:00:00.000Z';
    const retrieve=fakeStripe.invoices.retrieve;
    fakeStripe.invoices.retrieve=async id=>{
      const snapshot=await retrieve(id);
      Object.assign(stored(),{subscription_status:'active',payment_failed_at:null,updated_at:'2026-11-29T10:00:01.000Z'});
      liveInvoices.set(id,invoice({status:'paid',paid:true,amount_remaining:0}));
      fakeStripe.invoices.retrieve=retrieve;
      return snapshot;
    };
    try {
      const ev={...paymentFailed(),id:'evt_failure_during_recovery'};
      expect((await sendEvent(ev)).status).toBe(503);
      expect(stored()).toMatchObject({subscription_status:'active',payment_failed_at:null});
      expect(emails).toHaveLength(0);expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();
      expect((await sendEvent(ev)).status).toBe(200);
      expect(stored()).toMatchObject({subscription_status:'active',payment_failed_at:null});
    } finally { fakeStripe.invoices.retrieve=retrieve; }
  });
  it('keeps the status and grace marker unchanged if the marker write is rejected',async()=>{
    ownerDatabaseFailure='marker';
    expect((await sendEvent(paymentFailed())).status).toBe(503);
    expect(stored()).toMatchObject({subscription_status:'active',payment_failed_at:null});
    expect(emails).toHaveLength(0);expect(db.stripe_events[0].processed_at).toBeNull();
  });
});

describe('invoice.payment_failed, column missing', () => {
  beforeEach(() => {
    schema.paymentFailedAtExists = false;
    delete db.beauticians[0].payment_failed_at;
  });

  it('still writes past_due: the missing marker never blocks the status', async () => {
    await sendEvent(paymentFailed());
    expect(stored().subscription_status).toBe('past_due');
    expect('payment_failed_at' in stored()).toBe(false);
  });

  it('logs the missing column as a warning naming the migration, not as an error', async () => {
    await sendEvent(paymentFailed());
    expect(loggedWarnings.some(([, msg]) => /payment_failed_at is missing/.test(msg) && /20260902_backend027/.test(msg))).toBe(true);
    expect(sentryExceptions).toHaveLength(0);
  });

  it('still emails the owner', async () => {
    await sendEvent(paymentFailed());
    expect(emails).toHaveLength(1);
  });
});

/* ======================================================== invoice.paid === */
describe('invoice.paid, column present', () => {
  beforeEach(() => {
    db.beauticians[0].subscription_status = 'past_due';
    db.beauticians[0].payment_failed_at = '2026-08-30T09:00:00.000Z';
  });

  it('puts the salon back to active and clears the marker', async () => {
    await sendEvent(paid());
    expect(stored().subscription_status).toBe('active');
    expect(stored().payment_failed_at).toBeNull();
  });

  it('invoice.payment_succeeded does the same', async () => {
    await sendEvent({ type: 'invoice.payment_succeeded', data: { object: invoice({status:'paid',paid:true,amount_remaining:0}) } });
    expect(stored().subscription_status).toBe('active');
    expect(stored().payment_failed_at).toBeNull();
  });

  it('sends no email: good news needs no dunning notice', async () => {
    await sendEvent(paid());
    expect(emails).toHaveLength(0);
  });

  it.each(['/api/stripe/webhook','/api/billing/webhook'])('keeps a newer failed renewal when an earlier paid invoice arrives at %s',async path=>{
    liveSubscriptions.set('sub_ellie',{id:'sub_ellie',customer:'cus_ellie',status:'past_due',latest_invoice:'in_new'});
    const started=stored().payment_failed_at;
    expect((await sendEvent(paid(),path)).status).toBe(200);
    expect(stored().subscription_status).toBe('past_due');expect(stored().payment_failed_at).toBe(started);
  });
  it('ignores an older invoice even while the current subscription is active',async()=>{
    liveSubscriptions.get('sub_ellie').latest_invoice={id:'in_new'};
    await sendEvent(paid());expect(stored().subscription_status).toBe('past_due');
    expect(stored().payment_failed_at).toBe('2026-08-30T09:00:00.000Z');
  });
  it.each(['canceled','unpaid','paused','incomplete_expired'])('does not reopen a %s subscription',async status=>{
    liveSubscriptions.get('sub_ellie').status=status;
    stored().subscription_status='cancelled';await sendEvent(paid());
    expect(stored().subscription_status).toBe('cancelled');expect(stored().payment_failed_at).not.toBeNull();
  });
  it('requires the invoice to be paid at Stripe, not just in the event',async()=>{
    liveInvoices.set('in_1',invoice());
    await sendEvent(paid());expect(stored().subscription_status).toBe('past_due');
    expect(stored().payment_failed_at).not.toBeNull();
  });
  it('recovers only after the latest renewal is actually paid',async()=>{
    liveSubscriptions.get('sub_ellie').status='past_due';
    await sendEvent(paymentFailed());
    liveInvoices.set('in_1',invoice({status:'paid',paid:true,amount_remaining:0}));
    liveSubscriptions.get('sub_ellie').status='active';
    expect((await sendEvent(paid())).status).toBe(200);
    expect(stored()).toMatchObject({subscription_status:'active',payment_failed_at:null});
  });
  it('retries a provider outage without granting access or clearing the failure',async()=>{
    fakeStripe.subscriptions.retrieve.mockRejectedValueOnce(new Error('Stripe unavailable'));
    const ev={...paid(),id:'evt_paid_retry'};
    expect((await sendEvent(ev)).status).toBe(503);
    expect(stored().subscription_status).toBe('past_due');expect(stored().payment_failed_at).not.toBeNull();
    expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();
    expect((await sendEvent(ev)).status).toBe(200);
    expect(stored().payment_failed_at).toBeNull();
  });
  it('does not recover a different customer returned by Stripe',async()=>{
    liveSubscriptions.get('sub_ellie').customer='cus_other';
    expect((await sendEvent(paid())).status).toBe(503);
    expect(stored().subscription_status).toBe('past_due');expect(stored().payment_failed_at).not.toBeNull();
  });
  it.each(['/api/stripe/webhook','/api/billing/webhook'])('keeps a failed owner lookup retryable at %s',async path=>{
    ownerDatabaseFailure='read';const ev={...paid(),id:'evt_owner_read'};
    expect((await sendEvent(ev,path)).status).toBe(503);
    expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();expect(stored().subscription_status).toBe('past_due');
    ownerDatabaseFailure=null;expect((await sendEvent(ev,path)).status).toBe(200);
    expect(stored().subscription_status).toBe('active');expect(stored().payment_failed_at).toBeNull();
  });
  it.each(['cancel','replace'])('does not overwrite a local %s while Stripe is being checked',async change=>{
    fakeStripe.subscriptions.retrieve.mockImplementationOnce(async()=>{
      if(change==='cancel')stored().subscription_status='cancelled';
      else stored().subscription_stripe_id='sub_new';
      return structuredClone(liveSubscriptions.get('sub_ellie'));
    });
    expect((await sendEvent(paid())).status).toBe(503);
    expect(stored().subscription_status).toBe(change==='cancel'?'cancelled':'past_due');
    expect(stored().payment_failed_at).not.toBeNull();
  });
  it('does not clear a newer failure that leaves the same past_due status',async()=>{
    stored().updated_at='2026-11-29T10:00:00.000Z';
    const newestFailure='2026-11-29T10:00:01.000Z';
    fakeStripe.subscriptions.retrieve.mockImplementationOnce(async()=>{
      const snapshot=structuredClone(liveSubscriptions.get('sub_ellie'));
      Object.assign(stored(),{updated_at:newestFailure,payment_failed_at:newestFailure});
      Object.assign(liveSubscriptions.get('sub_ellie'),{status:'past_due',latest_invoice:'in_new'});
      return snapshot;
    });
    const ev={...paid(),id:'evt_recovery_before_new_failure'};
    expect((await sendEvent(ev)).status).toBe(503);
    expect(stored()).toMatchObject({subscription_status:'past_due',payment_failed_at:newestFailure});
    expect(db.stripe_events.find(x=>x.id===ev.id).processed_at).toBeNull();
    expect((await sendEvent(ev)).status).toBe(200);
    expect(stored()).toMatchObject({subscription_status:'past_due',payment_failed_at:newestFailure});
  });
});

describe('invoice.paid, column missing', () => {
  beforeEach(() => {
    schema.paymentFailedAtExists = false;
    db.beauticians[0].subscription_status = 'past_due';
    delete db.beauticians[0].payment_failed_at;
  });

  it('still writes active', async () => {
    await sendEvent(paid());
    expect(stored().subscription_status).toBe('active');
    expect(sentryExceptions).toHaveLength(0);
  });
});

/* ====================================================== the event list === */
describe('the dunning event types', () => {
  it('cover failed, paid and the older payment_succeeded name', () => {
    expect(DUNNING_EVENT_TYPES).toEqual(expect.arrayContaining(['invoice.payment_failed', 'invoice.paid', 'invoice.payment_succeeded']));
  });
});
