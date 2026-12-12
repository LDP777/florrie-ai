/**
 * Upgrading on day 3 must not cost you the other 11 days.
 *
 * Onboarding creates the subscription through /create-checkout with trial:true,
 * so those accounts get their 14 days. The pricing page goes through
 * /create-subscription-intent, which created the subscription with no trial at
 * all: tap "Upgrade" on day 3 of the trial and Stripe took £29 that minute and
 * the 11 remaining free days simply vanished. The customer who liked the
 * product enough to pay early was the one who got punished for it.
 *
 * The trial belongs to the ACCOUNT (beauticians.trial_ends_at), not to the
 * checkout screen you happen to have open, so both doors now read it from the
 * same place. With a trial there is no invoice to pay, so Stripe raises a
 * SetupIntent instead of a PaymentIntent, and the response has to say which
 * one the card form should confirm.
 */
import { artistCheckoutDb } from '../fixtures/artist-checkout-db.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';

process.env.STRIPE_PRICE_FLORRIE = 'price_florrie_monthly';
process.env.STRIPE_PRICE_FLORRIE_TEAM = 'price_team_monthly';
process.env.STRIPE_PRICE_FLORRIE_ANNUAL = 'price_florrie_annual';
process.env.STRIPE_PRICE_FLORRIE_TEAM_ANNUAL = 'price_team_annual';

const DAY = 86400000;

/* ------------------------------------------------------------- the stripe -- */
const stripeState = { subscriptionsCreated: [], checkoutSessions: [] };

const fakeStripe = {
  customers: { create: async () => ({ id: 'cus_new' }) },
  subscriptions: {
    retrieve: vi.fn(),
    update: vi.fn(),
    list: vi.fn(async () => ({ data: [] })),
    cancel: vi.fn(),
    create: async (params, options) => {
      stripeState.lastCreateOptions = options;
      stripeState.subscriptionsCreated.push(params);
      const trialDays = params.trial_period_days;
      if (trialDays) {
        // Stripe raises no invoice for a £0 first period, so there is no
        // PaymentIntent to confirm, only a pending SetupIntent for the card.
        return {
          id: 'sub_trialing',
          status: 'trialing',
          trial_end: Math.floor((Date.now() + trialDays * DAY) / 1000),
          latest_invoice: null,
          pending_setup_intent: { id: 'seti_1', client_secret: 'seti_1_secret' },
        };
      }
      return {
        id: 'sub_incomplete',
        status: 'incomplete',
        latest_invoice: { id: 'in_1', payment_intent: { id: 'pi_1', client_secret: 'pi_1_secret' } },
        pending_setup_intent: null,
      };
    },
  },
  checkout: {
    sessions: {
      list: vi.fn(async () => ({data:[]})),
      retrieve: vi.fn(), expire:vi.fn(),
      create: async (params, options) => {
        stripeState.checkoutSessions.push(params);
        stripeState.lastCreateOptions = options;
        return { id: 'cs_1', url: 'https://checkout.example/cs_1', client_secret: 'cs_1_secret' };
      },
    },
  },
  billingPortal: { sessions: { create: async () => ({ url: 'https://portal' }) } },
  webhooks: { constructEvent: p => (typeof p === 'string' ? JSON.parse(p) : p) },
};

vi.mock('stripe', () => ({
  default: class FakeStripe { constructor() { return fakeStripe; } },
}));

/* ----------------------------------------------------------------- the db -- */
const db = { beauticians: [] };
function makeBuilder(table) {
  const preds = [];
  let pending = null;
  const rows = () => (db[table] || []).filter(r => preds.every(p => p(r)));
  const settle = () => {
    if (pending) {
      const hit = rows();
      for (const r of hit) Object.assign(r, pending);
      return { data: hit, error: null };
    }
    return { data: rows(), error: null };
  };
  const b = {
    select() { return b; },
    update(p) { pending = p; return b; },
    insert(p) { db[table].push({ ...p }); return b; },
    eq(c, v) { preds.push(r => r[c] === v); return b; },
    maybeSingle() { const s = settle(); return Promise.resolve({ data: s.data?.[0] || null, error: s.error }); },
    then(res) { return Promise.resolve(settle()).then(res); },
  };
  return b;
}
const checkoutDb = await artistCheckoutDb();
const supabase = { rpc:checkoutDb.rpc, from: t => t === 'artist_checkout_claims' ? checkoutDb.from() : makeBuilder(t) };

// The account the request is made by. Swapped per test.
let currentBeautician = null;

vi.mock('../../src/config.js', () => ({ supabase, supabaseAnon: supabase, supabaseAdmin: supabase }));
vi.mock('../../src/lib/logger.js', () => ({
  default: { info() {}, warn() {}, error() {}, debug() {}, fatal() {} },
}));
vi.mock('../../src/middleware/auth.js', () => ({
  requireAuth: (req, _res, next) => { req.beautician = currentBeautician; next(); },
}));

const { default: billingRouter, remainingTrialDays, TRIAL_DAYS } =
  await import('../../src/routes/billing.js');

/* ------------------------------------------------------------- the server -- */
const app = express();
app.use(express.json());
app.use('/api/billing', billingRouter);
const server = createServer(app);
await new Promise(r => server.listen(0, r));
const PORT = server.address().port;

const post = (path, body) => fetch(`http://127.0.0.1:${PORT}${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', authorization: 'Bearer ellie' },
  body: JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

/** An account that signed up `daysAgo` days ago, still on its 14 day trial. */
function onTrial(daysAgo) {
  return {
    id: 'b61134a9-718e-4117-a3f9-85a199339ad3',
    email: 'ellie@example.com',
    stripe_customer_id: 'cus_ellie',
    subscription_plan: 'trial',
    subscription_status: null,
    trial_ends_at: new Date(Date.now() + (TRIAL_DAYS - daysAgo) * DAY).toISOString(),
  };
}

beforeEach(async () => {
  await checkoutDb.reset();
  vi.clearAllMocks();
  stripeState.subscriptionsCreated = [];
  stripeState.checkoutSessions = [];
  db.beauticians = [{ id: 'b61134a9-718e-4117-a3f9-85a199339ad3' }];
  currentBeautician = onTrial(3);
  fakeStripe.checkout.sessions.retrieve.mockImplementation(async id => ({
    id, status:'open',customer:currentBeautician.stripe_customer_id, metadata:stripeState.checkoutSessions[0]?.metadata,
    url:'https://checkout.example/cs_1',
  }));
});

/* ================================================ upgrading from /pricing = */
describe('upgrading from the pricing page on day 3 of the trial', () => {
  it('carries the remaining 11 days onto the subscription', async () => {
    const r = await post('/api/billing/create-subscription-intent', { plan: 'florrie', interval: 'monthly' });

    expect(r.status).toBe(200);
    const [params] = stripeState.subscriptionsCreated;
    // The bug: this key was absent, so the card was charged £29 immediately.
    expect(params.trial_period_days).toBe(11);
    expect(r.body.trialDays).toBe(11);
  });

  it('hands the card form a SetupIntent, because a trial has nothing to pay yet', async () => {
    const r = await post('/api/billing/create-subscription-intent', { plan: 'florrie', interval: 'monthly' });

    expect(r.body.mode).toBe('setup');
    expect(r.body.clientSecret).toBe('seti_1_secret');
    expect(r.body.trialEndsAt).toBeTruthy();
  });

  it('cancels rather than going past_due if no card is on file when the trial ends', async () => {
    await post('/api/billing/create-subscription-intent', { plan: 'florrie', interval: 'monthly' });

    const [params] = stripeState.subscriptionsCreated;
    expect(params.trial_settings?.end_behavior?.missing_payment_method).toBe('cancel');
  });

  it('tags the subscription with the plan under the canonical key', async () => {
    await post('/api/billing/create-subscription-intent', { plan: 'florrie_team', interval: 'monthly' });

    const [params] = stripeState.subscriptionsCreated;
    expect(params.metadata.plan).toBe('florrie_team');
    expect(params.metadata.beautician_id).toBe('b61134a9-718e-4117-a3f9-85a199339ad3');
  });
});

describe('upgrading when there is no trial left to honour', () => {
  it('charges now for an expired trial, and confirms a PaymentIntent', async () => {
    currentBeautician = { ...onTrial(3), trial_ends_at: new Date(Date.now() - 2 * DAY).toISOString() };

    const r = await post('/api/billing/create-subscription-intent', { plan: 'florrie', interval: 'monthly' });

    expect(stripeState.subscriptionsCreated[0].trial_period_days).toBeUndefined();
    expect(r.body.mode).toBe('payment');
    expect(r.body.clientSecret).toBe('pi_1_secret');
    expect(r.body.trialDays).toBe(0);
  });

  it('gives no second trial to somebody already paying who moves up to Team', async () => {
    currentBeautician = {
      id: 'b61134a9-718e-4117-a3f9-85a199339ad3',
      email: 'ellie@example.com',
      stripe_customer_id: 'cus_ellie',
      subscription_plan: 'florrie',
      subscription_status: 'active',
      // A stale trial date left over from signup must not buy a free fortnight.
      trial_ends_at: new Date(Date.now() + 9 * DAY).toISOString(),
    };

    const result = await post('/api/billing/create-subscription-intent', { plan: 'florrie_team', interval: 'monthly' });
    expect(result.status).toBe(503);
    expect(stripeState.subscriptionsCreated).toHaveLength(0);
  });
});

/* ============================================== the onboarding door agrees = */
describe('the onboarding checkout uses the same trial', () => {
  it('gives a fresh account the full 14 days', async () => {
    currentBeautician = onTrial(0);

    const r = await post('/api/billing/create-checkout', { plan: 'florrie', trial: true, embedded: true });

    expect(r.status).toBe(200);
    expect(stripeState.checkoutSessions[0].subscription_data.trial_period_days).toBe(TRIAL_DAYS);
  });

  it('does not hand out a second fortnight to somebody who comes back on day 5', async () => {
    currentBeautician = onTrial(5);

    await post('/api/billing/create-checkout', { plan: 'florrie', trial: true, embedded: true });

    // Was a flat 14 regardless of how much of the trial had already been used.
    expect(stripeState.checkoutSessions[0].subscription_data.trial_period_days).toBe(9);
  });

  it('writes the plan under the same key on the session and the subscription', async () => {
    currentBeautician = onTrial(0);

    await post('/api/billing/create-checkout', { plan: 'florrie_team', trial: true, embedded: true });

    const s = stripeState.checkoutSessions[0];
    expect(s.metadata.plan).toBe('florrie_team');
    expect(s.subscription_data.metadata.plan).toBe('florrie_team');
  });
});

/* ==================================================== the days arithmetic = */
describe('remainingTrialDays', () => {
  const now = new Date('2026-08-23T12:00:00Z');

  it('rounds a part day up, so nobody loses an afternoon they were promised', () => {
    const beautician = { subscription_plan: 'trial', trial_ends_at: '2026-08-26T09:00:00Z' };
    expect(remainingTrialDays(beautician, now)).toBe(3); // 2 days 21 hours
  });

  it('is 0 for a trial that has run out', () => {
    expect(remainingTrialDays({ subscription_plan: 'trial', trial_ends_at: '2026-08-22T12:00:00Z' }, now)).toBe(0);
  });

  it('is 0 when no trial was ever recorded', () => {
    expect(remainingTrialDays({ subscription_plan: 'trial' }, now)).toBe(0);
    expect(remainingTrialDays({ subscription_plan: 'trial', trial_ends_at: 'not a date' }, now)).toBe(0);
    expect(remainingTrialDays(null, now)).toBe(0);
  });

  it('never exceeds the trial length, whatever the column says', () => {
    const beautician = { subscription_plan: 'trial', trial_ends_at: '2027-08-23T12:00:00Z' };
    expect(remainingTrialDays(beautician, now)).toBe(TRIAL_DAYS);
  });
});

const checkoutPaths = ['create-checkout', 'create-subscription-intent'];
const attempt = 'fd78e39b-cf47-415c-bf47-b3f90be12264';

describe.each(checkoutPaths)('%s billing safeguards', path => {
  const request = (interval = 'monthly') => post('/api/billing/' + path, { plan: 'florrie', interval, checkoutAttemptId: attempt });
  const creations = () => [...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated];

  it.each(['monthly', 'annual'])('keeps trial credit and uses the %s price', async interval => {
    const result = await request(interval);
    expect(result.status).toBe(200);
    const [params] = creations();
    expect((params.subscription_data || params).trial_period_days).toBe(11);
    expect((params.line_items || params.items)[0].price).toBe('price_florrie_' + interval);
    expect(stripeState.lastCreateOptions?.idempotencyKey).toContain('billing:' + currentBeautician.id + ':');
  });

  it('does not start new billing when a failed renewal has no linked subscription ID', async () => {
    currentBeautician.subscription_status = 'past_due';
    expect((await request()).status).toBe(503);
    expect(creations()).toHaveLength(0);
  });

  it.each(['active', 'past_due', 'unpaid', 'paused'])('keeps the existing %s subscription', async status => {
    currentBeautician.subscription_stripe_id = 'sub_linked';
    fakeStripe.subscriptions.retrieve.mockResolvedValue({ id:'sub_linked', status, customer:'cus_ellie', items:{ data:[{price:{id:'price_florrie_monthly'}}] } });
    expect([200,409]).toContain((await request()).status);
    expect(creations()).toHaveLength(0);
  });

  it('allows an ended subscriber to return at the annual price without a fresh trial', async () => {
    currentBeautician = { ...onTrial(20), subscription_status:'cancelled', subscription_stripe_id:'sub_ended' };
    fakeStripe.subscriptions.retrieve.mockResolvedValue({ id:'sub_ended', status:'canceled' });
    expect((await request('annual')).status).toBe(200);
    const [params] = creations();
    expect((params.subscription_data || params).trial_period_days).toBeUndefined();
    expect((params.line_items || params.items)[0].price).toBe('price_florrie_annual');
  });
});

it('leaves an untracked card form intact until its provider state can be reconciled', async () => {
  fakeStripe.subscriptions.list.mockResolvedValueOnce({data:[{id:'sub_pending',status:'incomplete', metadata:{beautician_id:'b61134a9-718e-4117-a3f9-85a199339ad3',checkout_attempt_id:attempt}}]});
  const result = await post('/api/billing/create-subscription-intent', { plan:'florrie',checkoutAttemptId:attempt });
  expect(result.status).toBe(503);
  expect(stripeState.subscriptionsCreated).toHaveLength(0);
  expect(fakeStripe.subscriptions.cancel).not.toHaveBeenCalled();
});

describe.each(checkoutPaths)('%s protects existing billing', path => {
  it('refuses to start another subscription for an active paid account with a missing ID', async () => {
    currentBeautician = { ...onTrial(20), subscription_plan:'florrie', subscription_status:'active' };
    const result = await post('/api/billing/' + path, { plan:'florrie' });
    expect(result.status).toBe(503);
    expect([...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated]).toEqual([]);
  });

  it('does not change an annual price while a failed renewal is unresolved locally', async () => {
    currentBeautician = { ...onTrial(20), subscription_status:'past_due', subscription_stripe_id:'sub_linked' };
    fakeStripe.subscriptions.retrieve.mockResolvedValue({id:'sub_linked',status:'active',customer:'cus_ellie',items:{data:[{id:'si_linked',price:{id:'price_florrie_monthly'}}]}});
    const result = await post('/api/billing/' + path, { plan:'florrie',interval:'annual' });
    expect([200,409]).toContain(result.status);
    expect(fakeStripe.subscriptions.update).not.toHaveBeenCalled();
    expect([...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated]).toEqual([]);
  });
});

it('does not restart an old trial with a missing recorded end', async () => {
  currentBeautician = { ...onTrial(20), trial_ends_at:null,created_at:new Date(Date.now()-20*DAY).toISOString() };
  await post('/api/billing/create-checkout', { plan:'florrie',trial:true });
  expect(stripeState.checkoutSessions[0].subscription_data.trial_period_days).toBeUndefined();
});

describe.each(checkoutPaths)('%s before the first payment webhook lands', path => {
  it.each(['active','past_due','trialing'])('holds checkout if Stripe already has a %s subscription for this customer', async status => {
    fakeStripe.subscriptions.list.mockResolvedValueOnce({data:[{
      id:'sub_just_paid',status,customer:currentBeautician.stripe_customer_id,default_payment_method:'pm_saved',
      metadata:{beautician_id:currentBeautician.id,plan:'florrie'}
    }]});
    const result = await post('/api/billing/' + path, { plan:'florrie',interval:'annual' });
    expect(result.status).toBe(503);
    expect([...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated]).toEqual([]);
  });

  it('checks older pages before clearing a customer with ended subscriptions', async () => {
    fakeStripe.subscriptions.list.mockResolvedValueOnce({data:[{id:'sub_old',status:'canceled'}],has_more:true});
    fakeStripe.subscriptions.list.mockResolvedValueOnce({data:[{id:'sub_unmapped',status:'active'}]});
    const result = await post('/api/billing/' + path, { plan:'florrie' });
    expect(result.status).toBe(503);
    expect(fakeStripe.subscriptions.list).toHaveBeenLastCalledWith(expect.objectContaining({starting_after:'sub_old'}));
    expect([...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated]).toEqual([]);
  });

  it('holds checkout if the customer subscription inventory cannot be read', async () => {
    fakeStripe.subscriptions.list.mockRejectedValueOnce(new Error('Provider unavailable'));
    const result = await post('/api/billing/' + path, { plan:'florrie' });
    expect(result.status).toBe(503);
    expect([...stripeState.checkoutSessions, ...stripeState.subscriptionsCreated]).toEqual([]);
  });
});

describe('one payable checkout per artist across independent requests', () => {
  it.each([
    ['create-checkout', 'monthly', 'create-checkout', 'monthly'],
    ['create-checkout', 'monthly', 'create-checkout', 'annual'],
    ['create-checkout', 'monthly', 'create-subscription-intent', 'annual'],
    ['create-subscription-intent', 'monthly', 'create-subscription-intent', 'annual'],
  ])('allows at most one of %s %s and %s %s', async (first, firstInterval, second, secondInterval) => {
    currentBeautician = onTrial(20);
    let arrived = 0;
    let release;
    const bothRead = new Promise(resolve => { release = resolve; });
    async function emptyInventory() {
      if (++arrived === 2) release();
      await bothRead;
      return { data: [], has_more: false };
    }
    fakeStripe.subscriptions.list.mockImplementationOnce(emptyInventory).mockImplementationOnce(emptyInventory);
    const results = await Promise.all([
      post('/api/billing/' + first, { plan:'florrie', interval:firstInterval, checkoutAttemptId:'2d780b23-068a-43f9-adb6-c6919269633b' }),
      post('/api/billing/' + second, { plan:'florrie', interval:secondInterval, checkoutAttemptId:'87d3864b-f547-4395-a546-0d27bd083bdd' }),
    ]);
    const created = stripeState.checkoutSessions.length + stripeState.subscriptionsCreated.length;
    expect({ statuses:results.map(result => result.status), created }).toMatchObject({ created:1 });
  });
});

describe('durable checkout ownership', () => {
  const hosted = interval => post('/api/billing/create-checkout', { plan:'florrie', interval });
  const card = interval => post('/api/billing/create-subscription-intent', { plan:'florrie', interval });
  const abandon = token => post('/api/billing/abandon-checkout', { checkoutAttemptId:token });
  it('resumes the same hosted checkout from a new tab without another create', async () => {
    const first = await hosted('monthly');
    const second = await hosted('monthly');
    expect(second.body.url).toBe(first.body.url);
    expect(stripeState.checkoutSessions).toHaveLength(1);
  });

  it('requires our artist and explicit closure before changing intervals', async () => {
    await hosted('monthly');
    const conflict = await card('annual');
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({code:'checkout_in_progress',interval:'monthly',checkoutKind:'hosted',canAbandon:true});
    currentBeautician.id = checkoutDb.other;
    await abandon(conflict.body.checkoutAttemptId);
    expect(fakeStripe.checkout.sessions.expire).not.toHaveBeenCalled();
    currentBeautician.id = checkoutDb.owner;
    fakeStripe.checkout.sessions.expire.mockResolvedValueOnce({status:'expired'});
    expect((await abandon(conflict.body.checkoutAttemptId)).status).toBe(200);
    expect((await card('annual')).status).toBe(200);
    expect(fakeStripe.checkout.sessions.expire).toHaveBeenCalledTimes(1);
  });

  it('releases an expired hosted checkout without a close button', async () => {
    await hosted('monthly');
    fakeStripe.checkout.sessions.retrieve.mockResolvedValueOnce({
      id:'cs_1',status:'expired',customer:'cus_ellie', metadata:stripeState.checkoutSessions[0].metadata,
    });
    expect((await hosted('annual')).status).toBe(200);
    expect(stripeState.checkoutSessions[1].line_items[0].price).toBe('price_florrie_annual');
  });

  it('never closes a session completed between displaying the button and clicking it', async () => {
    await hosted('monthly');
    const conflict = await card('annual');
    fakeStripe.checkout.sessions.retrieve.mockResolvedValueOnce({
      id:'cs_1',status:'complete',customer:'cus_ellie',subscription:'sub_paid', metadata:stripeState.checkoutSessions[0].metadata,
    });
    fakeStripe.subscriptions.retrieve.mockResolvedValueOnce({id:'sub_paid',status:'active'});
    expect((await abandon(conflict.body.checkoutAttemptId)).status).toBe(409);
    expect(fakeStripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(stripeState.subscriptionsCreated).toHaveLength(0);
  });

  it('recovers after a lost provider-id write before creating a second object', async () => {
    await hosted('monthly');
    await checkoutDb.db.exec('UPDATE artist_checkout_claims SET provider_id=NULL');
    fakeStripe.checkout.sessions.list.mockResolvedValueOnce({data:[{
      id:'cs_1',mode:'subscription',status:'open',customer:'cus_ellie',metadata:stripeState.checkoutSessions[0].metadata,
    }]});
    expect((await hosted('monthly')).status).toBe(200);
    expect(stripeState.checkoutSessions).toHaveLength(1);
  });

  it('holds an unconfirmed operation after provider idempotency expires', async () => {
    await hosted('monthly');
    await checkoutDb.db.exec("UPDATE artist_checkout_claims SET provider_id=NULL,created_at=now()-interval '2 days'");
    expect((await hosted('monthly')).status).toBe(503);
    expect(stripeState.checkoutSessions).toHaveLength(1);
  });

  it('does not reserve or replace an older hosted checkout that predates claims', async () => {
    fakeStripe.checkout.sessions.list.mockResolvedValueOnce({data:[{id:'cs_legacy',mode:'subscription',metadata:{}}]});
    expect((await card('monthly')).status).toBe(503);
    expect((await checkoutDb.db.query('SELECT * FROM artist_checkout_claims')).rows).toHaveLength(0);
  });

  it('isolates distinct artists and denies the public database roles', async () => {
    await hosted('monthly');
    currentBeautician = {...currentBeautician,id:checkoutDb.other,stripe_customer_id:'cus_other'};
    expect((await hosted('annual')).status).toBe(200);
    expect((await checkoutDb.db.query('SELECT DISTINCT beautician_id FROM artist_checkout_claims')).rows).toHaveLength(2);
    const {rows} = await checkoutDb.db.query(`SELECT
      has_table_privilege('authenticated','artist_checkout_claims','SELECT') AS readable,
      has_function_privilege('anon','claim_artist_checkout(uuid,text,text,jsonb,uuid)','EXECUTE') AS executable`);
    expect(rows[0]).toEqual({readable:false,executable:false});
  });
});

describe('abandoning a card form', () => {
  const open = () => post('/api/billing/create-subscription-intent',{plan:'florrie',interval:'monthly'});
  const change = () => post('/api/billing/create-checkout',{plan:'florrie',interval:'annual'});
  const abandon = token => post('/api/billing/abandon-checkout',{checkoutAttemptId:token});

  it.each([false,true])('verifies the card intent is retired before releasing a checkout with trial=%s', async trial => {
    currentBeautician = onTrial(trial ? 3 : 20);
    expect((await open()).status).toBe(200);
    const metadata = stripeState.subscriptionsCreated[0].metadata;
    const object = {id:trial?'sub_trialing':'sub_incomplete',customer:'cus_ellie',metadata,
      status:trial?'trialing':'incomplete',trial_settings:{end_behavior:{missing_payment_method:'cancel'}},
      ...(trial ? {pending_setup_intent:{id:'seti_test',status:'requires_payment_method'}}
        : {latest_invoice:{id:'in_test',payment_intent:{id:'pi_test',status:'requires_payment_method'}}})};
    fakeStripe.subscriptions.retrieve.mockImplementation(async () => object);
    fakeStripe.setupIntents = {retrieve:vi.fn(async()=>({status:'requires_payment_method'})),cancel:vi.fn(async()=>({status:'canceled'}))};
    fakeStripe.invoices = {retrieve:vi.fn(async()=>({status:'open'})),voidInvoice:vi.fn(async()=>({status:'void'}))};
    fakeStripe.paymentIntents = {retrieve:vi.fn(async()=>({status:'canceled'}))};
    fakeStripe.subscriptions.cancel.mockResolvedValueOnce({status:'canceled'});
    const conflict = await change();
    expect(conflict.body).toMatchObject({code:'checkout_in_progress',canAbandon:true,checkoutKind:'card',interval:'monthly'});
    expect((await abandon(conflict.body.checkoutAttemptId)).status).toBe(200);
    expect(trial ? fakeStripe.setupIntents.cancel : fakeStripe.invoices.voidInvoice).toHaveBeenCalledOnce();
    expect((await change()).status).toBe(200);
  });

  it('withholds a new form and the close action for an in-flight payment', async () => {
    currentBeautician = onTrial(20);
    await open();
    fakeStripe.subscriptions.retrieve.mockResolvedValue({id:'sub_incomplete',customer:'cus_ellie',
      metadata:stripeState.subscriptionsCreated[0].metadata,status:'incomplete',latest_invoice:{payment_intent:{status:'processing'}}});
    const conflict = await change();
    expect(conflict.status).toBe(409);
    expect(conflict.body.canAbandon).toBeUndefined();
    expect(stripeState.checkoutSessions).toHaveLength(0);
  });
});

it('uses the first frozen parameters and provider key after an interrupted create', async () => {
  const create = vi.spyOn(fakeStripe.checkout.sessions, 'create');
  create.mockRejectedValueOnce(new Error('Connection ended before a response'));
  const first = await post('/api/billing/create-checkout',{plan:'florrie',interval:'monthly'});
  expect(first.status).toBeGreaterThanOrEqual(500);
  const firstRequest = structuredClone(create.mock.calls[0]);
  expect((await post('/api/billing/create-checkout',{plan:'florrie',interval:'monthly'})).status).toBe(409);
  await checkoutDb.db.exec("UPDATE artist_checkout_claims SET issue_until=now()-interval '1 second'");
  currentBeautician.trial_ends_at = new Date(Date.now() + DAY).toISOString();
  const retry = await post('/api/billing/create-checkout',{plan:'florrie',interval:'monthly'});
  expect(retry.status).toBe(200);
  expect(create.mock.calls[1]).toEqual(firstRequest);
  create.mockRestore();
});
