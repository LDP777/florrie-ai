import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ events: [], writes: [], owner: null, providerObject:null, beforeWrite:null, deleted: false, deletionReadError: false, failWrite: false, failClaim: false, failCompletion: false,
  stripe: { subscriptions: { retrieve: vi.fn(), create: vi.fn() }, customers: { create: vi.fn() }, checkout: { sessions: { create: vi.fn() } }, webhooks: { constructEvent: p => JSON.parse(p) } },
  dunning: vi.fn(),notice: vi.fn(),
}));
vi.mock('stripe', () => ({ default: class { constructor() { return state.stripe; } } }));
vi.mock('../../src/config.js', () => ({ supabase: { rpc: async name => { if (name === 'is_deleted_account_event') return { data: state.deleted, error: state.deletionReadError ? { message: 'read unavailable' } : null }; throw new Error('Unexpected RPC: ' + name); }, from: table => {
  let op = 'read', value, filters = [];
  const field = (r, key) => key === 'data->billing_claim->>token' ? r.data?.billing_claim?.token : r[key];
  const finish = () => {
    if(table==='beauticians' && op==='update' && state.beforeWrite){const action=state.beforeWrite;state.beforeWrite=null;action();}
    const rows = table === 'stripe_events' ? state.events : state.owner ? [state.owner] : [];
    const matches = rows.filter(r => filters.every(([key,v]) => field(r,key) === v));
    if (op === 'upsert') {
      if (table !== 'stripe_events') throw new Error('Unexpected upsert');
      const prior = rows.find(row => row.id === value.id);
      if (prior) Object.assign(prior, structuredClone(value)); else rows.push(structuredClone(value));
      return { data: [value], error: null };
    }
    if (op === 'insert') {
      if (state.failClaim) return { error: { message: 'DB unavailable' } };
      if (rows.some(r => r.id === value.id)) return { error: { code: '23505' } };
      rows.push(structuredClone(value)); return { data: [value], error: null };
    }
    if (op === 'update') {
      if (table === 'stripe_events' && value.processed_at && state.failCompletion) return { error: { message: 'completion failed' } };
      if (table === 'beauticians') {
        if (state.failWrite) return { error: { message: 'update failed' } };
        if(matches.length)state.writes.push(value);
      }
      matches.forEach(r => Object.assign(r, structuredClone(value)));
    }
    return { data: matches, error: null };
  };
  const q = { upsert(v) { op='upsert'; value=v; return q; }, insert(v) { op='insert'; value=v; return q; }, update(v) { op='update'; value=v; return q; },
    select() { return q; }, eq(k,v) { filters.push([k,v]); return q; }, is(k,v) { filters.push([k,v]); return q; },
    async maybeSingle() { const result = finish(); return { ...result, data: structuredClone(result.data?.[0] || null) }; },
    then(resolve,reject) { return Promise.resolve().then(finish).then(resolve,reject); },
  }; return q;
} } }));
vi.mock('../../src/middleware/auth.js', () => ({ requireAuth: (req,res,next) => next() }));
vi.mock('../../src/lib/logger.js', () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../../src/services/dunning.js', () => ({ handleDunningEvent: (...args) => state.dunning(...args) }));
vi.mock('../../src/services/billing-notices.js',()=>({notifySubscriptionBilling:(...args)=>state.notice(...args)}));
vi.mock('../../src/lib/team-seats.js', () => ({ teamSeatQuantity: async () => 1 }));
let router, handleBillingEvent;
beforeEach(async () => {
  vi.stubEnv('STRIPE_SECRET_KEY','sk_test_fake'); vi.stubEnv('STRIPE_PRICE_FLORRIE','price_test'); vi.stubEnv('STRIPE_WEBHOOK_SECRET','whsec_test');
  ({ default: router, handleBillingEvent } = await import('../../src/routes/billing.js'));
  state.events=[]; state.writes=[]; state.deleted=false; state.deletionReadError=false; state.failWrite=false; state.failClaim=false; state.failCompletion=false; vi.clearAllMocks();
  state.owner={id:'owner',subscription_stripe_id:'sub_existing',stripe_customer_id:'cus_owner',subscription_status:'active'};state.beforeWrite=null;state.providerObject=null;
  state.stripe.subscriptions.retrieve.mockImplementation(async id=>({id,status:'active',created:100,customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'},...(state.providerObject?.id===id?state.providerObject:{})}));
  state.dunning.mockResolvedValue({ handled: true, statusWritten: true, marker: { written: true } });
  state.notice.mockResolvedValue({sent:true});
});
function response() {
  const result = { status: 200 };
  const res = { status(s) { result.status=s; return res; }, json(body) { result.body=body; return res; } };
  return { result,res };
}
const event = (type='customer.subscription.updated', object={ id: 'sub_existing', status: 'active', metadata: { beautician_id: 'owner', plan: 'florrie' } }) => ({ id:'evt_test', type, data:{ object } });
async function deliver(e) { if(e.type.startsWith('customer.subscription.'))state.providerObject=e.data.object;const {result,res}=response(); await handleBillingEvent(e,res); return result; }
async function route(path) {
  const {result,res}=response();
  const req={ body:{ plan:'florrie' }, beautician:{ id:'owner', subscription_stripe_id:'sub_existing' } };
  for (const layer of router.stack.find(l => l.route?.path === path).route.stack) {
    let next=false; await layer.handle(req,res,() => {next=true;}); if (!next) break;
  }
  return result;
}
describe('billing event ownership and recovery', () => {
  it.each([
    [{current_period_end:1800000000},'2027-01-15T08:00:00.000Z'],
    [{items:{data:[{current_period_end:1800000000},{current_period_end:1800000000}]}},'2027-01-15T08:00:00.000Z'],
    [{items:{data:[{current_period_end:1800000000},{current_period_end:1800000600}]}},null],
    [{items:{data:[{current_period_end:1800000000}],has_more:true}},null],
  ])('reads billing periods from the actual webhook API shape: %j',async(shape,expected)=>{
    await deliver(event('customer.subscription.updated',{id:'sub_existing',status:'active',metadata:{beautician_id:'owner',plan:'florrie'},...shape}));
    expect(state.writes[0].subscription_current_period_end).toBe(expected);
  });
  it('retries a trial warning webhook until its factual billing notice is saved',async()=>{
    state.notice.mockRejectedValueOnce(Error('Stripe unavailable'));
    const payload=event('customer.subscription.trial_will_end');
    expect((await deliver(payload)).status).toBe(503);expect(state.events[0].processed_at).toBeNull();
    expect((await deliver(payload)).status).toBe(200);expect(state.notice).toHaveBeenCalledTimes(2);
    expect((await deliver(payload)).body.duplicate).toBe(true);expect(state.notice).toHaveBeenCalledTimes(2);
  });
  it('acknowledges scheduled cancellation only after its notice is queued or accepted',async()=>{
    const payload=event('customer.subscription.updated',{id:'sub_existing',status:'active',cancel_at_period_end:true,metadata:{beautician_id:'owner',plan:'florrie'}});
    state.notice.mockRejectedValueOnce(Error('Queue unavailable'));
    expect((await deliver(payload)).status).toBe(503);expect(state.events[0].processed_at).toBeNull();
    expect((await deliver(payload)).status).toBe(200);expect(state.notice).toHaveBeenCalledWith(payload);
  });
  it.each(['payment','setup'])('does not consume %s checkout events', async mode => {
    expect((await deliver(event('checkout.session.completed',{ mode }))).body.ignored).toBe(true);
    expect(state.events).toEqual([]); expect(state.writes).toEqual([]);
  });
  it('does not consume unrelated events', async () => {
    await deliver(event('charge.refunded')); expect(state.events).toEqual([]);
  });
  it('retains a failed event unprocessed and applies a replay once', async () => {
    state.failWrite=true;
    expect((await deliver(event())).status).toBe(503);
    expect(state.events[0].processed_at).toBeNull(); expect(state.events[0].data.id).toBe('evt_test');
    state.failWrite=false;
    expect((await deliver(event())).status).toBe(200);
    expect(state.events[0].processed_at).toBeTruthy(); expect(state.writes).toHaveLength(1);
    expect((await deliver(event())).body.duplicate).toBe(true); expect(state.writes).toHaveLength(1);
  });
  it('refuses processing when its ledger cannot be written', async () => {
    state.failClaim=true; expect((await deliver(event())).status).toBe(503); expect(state.writes).toEqual([]);
  });
  it('does not acknowledge an in-flight claim and recovers a crashed claim after its lease', async () => {
    state.events.push({ id:'evt_test',processed_at:null,data:{ billing_claim:{ token:'old',claimed_at:new Date().toISOString() } } });
    expect((await deliver(event())).status).toBe(503); expect(state.writes).toEqual([]);
    state.events[0].data.billing_claim.claimed_at=new Date(Date.now()-11*60000).toISOString();
    expect((await deliver(event())).status).toBe(200); expect(state.writes).toHaveLength(1);
  });
  it('keeps an event retryable if the completion marker fails after its write', async () => {
    state.failCompletion=true;
    expect((await deliver(event())).status).toBe(503); expect(state.events[0].processed_at).toBeNull();
    state.failCompletion=false;
    expect((await deliver(event())).status).toBe(200);
    expect(state.events[0].processed_at).toBeTruthy();
    expect(state.writes[0]).toEqual(state.writes[1]); // subscription writes are idempotent
  });
  it('returns retryably when a handler throws', async () => {
    state.dunning.mockRejectedValue(new Error('Database unavailable'));
    expect((await deliver(event('invoice.paid'))).status).toBe(503);
    expect(state.events[0].processed_at).toBeNull();
  });
  it('preserves created-event subscription ID, tier and status', async () => {
    await deliver(event('customer.subscription.created'));
    expect(state.writes[0]).toMatchObject({ subscription_stripe_id:'sub_existing',subscription_plan:'florrie',subscription_status:'active' });
  });
  it.each([
    ['active','past_due','past_due'],
    ['past_due','active','active'],
    ['active','canceled','cancelled'],
  ])('uses current Stripe state instead of an old %s subscription snapshot',async(oldStatus,currentStatus,expected)=>{
    state.owner.subscription_status=expected;
    state.stripe.subscriptions.retrieve.mockResolvedValue({id:'sub_existing',customer:'cus_owner',status:currentStatus,metadata:{beautician_id:'owner',plan:'florrie'}});
    expect((await deliver(event('customer.subscription.updated',{id:'sub_existing',status:oldStatus,metadata:{beautician_id:'owner',plan:'florrie'}}))).status).toBe(200);
    expect(state.owner.subscription_status).toBe(expected);
  });
  it.each(['customer.subscription.created','customer.subscription.updated'])('does not let a stale %s replace the current subscription or announce its cancellation',async type=>{
    const payload=event(type,{id:'sub_old',status:'canceled',cancel_at_period_end:true,metadata:{beautician_id:'owner',plan:'florrie'}});
    expect((await deliver(payload)).status).toBe(200);
    expect(state.owner.subscription_stripe_id).toBe('sub_existing');expect(state.writes).toEqual([]);
    expect(state.notice).not.toHaveBeenCalled();expect(state.events[0].processed_at).toBeTruthy();
  });
  it('allows a new checkout and its later update, then ignores the old subscription event',async()=>{
    state.stripe.subscriptions.retrieve.mockImplementation(async id=>({id,status:id==='sub_new'?'active':'canceled',created:id==='sub_new'?200:100,customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'}}));
    await deliver(event('checkout.session.completed',{id:'cs_new',mode:'subscription',subscription:'sub_new',metadata:{beautician_id:'owner',plan:'florrie'}}));
    expect(state.owner.subscription_stripe_id).toBe('sub_new');
    await deliver({...event('customer.subscription.updated',{id:'sub_new',status:'active',metadata:{beautician_id:'owner',plan:'florrie'}}),id:'evt_new_update'});
    await deliver({...event('customer.subscription.updated',{id:'sub_existing',status:'canceled',metadata:{beautician_id:'owner',plan:'florrie'}}),id:'evt_old_update'});
    expect(state.owner.subscription_stripe_id).toBe('sub_new');expect(state.owner.subscription_status).toBe('active');
    expect(state.notice).not.toHaveBeenCalled();
  });
  it('does not reopen an ended subscription from a delayed checkout completion',async()=>{
    state.owner.subscription_stripe_id=null;state.owner.subscription_status='cancelled';
    state.stripe.subscriptions.retrieve.mockResolvedValue({id:'sub_existing',status:'canceled',customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'}});
    expect((await deliver(event('checkout.session.completed',{mode:'subscription',subscription:'sub_existing',metadata:{beautician_id:'owner',plan:'florrie'}}))).status).toBe(200);
    expect(state.owner.subscription_stripe_id).toBeNull();expect(state.owner.subscription_status).toBe('cancelled');expect(state.writes).toEqual([]);
  });
  it('does not overwrite a failure completed while checkout retrieves its subscription',async()=>{
    const payload=event('checkout.session.completed',{mode:'subscription',subscription:'sub_existing',metadata:{beautician_id:'owner',plan:'florrie'}});
    state.stripe.subscriptions.retrieve.mockImplementationOnce(async()=>{
      const snapshot={id:'sub_existing',status:'active',customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'}};
      state.owner.subscription_status='past_due';
      state.stripe.subscriptions.retrieve.mockResolvedValue({...snapshot,status:'past_due'});
      return snapshot;
    });
    expect((await deliver(payload)).status).toBe(503);
    expect(state.owner.subscription_status).toBe('past_due');expect(state.writes).toEqual([]);
    expect(state.events[0].processed_at).toBeNull();
    expect((await deliver(payload)).status).toBe(200);
    expect(state.owner.subscription_status).toBe('past_due');
  });
  it('retries a provider read failure during checkout without granting access',async()=>{
    state.owner.subscription_status='past_due';
    const payload=event('checkout.session.completed',{mode:'subscription',subscription:'sub_existing',metadata:{beautician_id:'owner',plan:'florrie'}});
    state.stripe.subscriptions.retrieve.mockRejectedValueOnce(new Error('Stripe unavailable'));
    expect((await deliver(payload)).status).toBe(503);
    expect(state.owner.subscription_status).toBe('past_due');expect(state.writes).toEqual([]);
    expect(state.events[0].processed_at).toBeNull();
    expect((await deliver(payload)).status).toBe(200);
    expect(state.owner.subscription_status).toBe('active');
  });
  it('retries when a newer event changes the row but leaves the same status',async()=>{
    state.owner.updated_at='2026-11-29T10:00:00.000Z';
    state.owner.subscription_plan='florrie_team';
    state.beforeWrite=()=>{state.owner.updated_at='2026-11-29T10:00:01.000Z';};
    expect((await deliver(event())).status).toBe(503);
    expect(state.owner.subscription_plan).toBe('florrie_team');expect(state.writes).toEqual([]);
    expect(state.events[0].processed_at).toBeNull();
  });
  it('does not replace an active subscription with a different checkout',async()=>{
    state.stripe.subscriptions.retrieve.mockImplementation(async id=>({id,status:'active',created:id==='sub_new'?200:100,customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'}}));
    await deliver(event('checkout.session.completed',{mode:'subscription',subscription:'sub_new',metadata:{beautician_id:'owner',plan:'florrie'}}));
    expect(state.owner.subscription_stripe_id).toBe('sub_existing');expect(state.writes).toEqual([]);
  });
  it('retries when a recovered payment wins the write race for the same subscription',async()=>{
    state.owner.subscription_status='past_due';
    state.beforeWrite=()=>{state.owner.subscription_status='active';};
    expect((await deliver(event('customer.subscription.updated',{id:'sub_existing',status:'past_due',metadata:{beautician_id:'owner',plan:'florrie'}}))).status).toBe(503);
    expect(state.owner.subscription_status).toBe('active');expect(state.events[0].processed_at).toBeNull();
  });
  it('rejects a provider subscription belonging to a different customer',async()=>{
    state.stripe.subscriptions.retrieve.mockResolvedValue({id:'sub_existing',status:'active',customer:'cus_other',metadata:{beautician_id:'owner',plan:'florrie'}});
    expect((await deliver(event())).status).toBe(503);expect(state.writes).toEqual([]);
  });
  it('allows a verified newer paid Payment Element subscription to replace a terminal one',async()=>{
    state.stripe.subscriptions.retrieve.mockImplementation(async id=>id==='sub_existing'
      ?{id,status:'canceled',created:100}
      :{id:'sub_new',status:'active',created:200,customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'},current_period_end:1800000000});
    await deliver(event('customer.subscription.created',{id:'sub_new',status:'active',metadata:{beautician_id:'owner',plan:'florrie'}}));
    expect(state.owner).toMatchObject({subscription_stripe_id:'sub_new',subscription_status:'active'});
  });
  it('does not reactivate an older subscription even when the current one has ended',async()=>{
    state.stripe.subscriptions.retrieve.mockImplementation(async id=>({id,status:id==='sub_existing'?'canceled':'active',created:id==='sub_existing'?200:100,customer:'cus_owner',metadata:{beautician_id:'owner',plan:'florrie'}}));
    await deliver(event('customer.subscription.updated',{id:'sub_old',status:'active',metadata:{beautician_id:'owner',plan:'florrie'}}));
    expect(state.writes).toEqual([]);expect(state.owner.subscription_stripe_id).toBe('sub_existing');
  });
  it.each(['customer.subscription.updated','customer.subscription.deleted'])('does not let %s overwrite a checkout between subscription read and write',async type=>{
    state.beforeWrite=()=>{state.owner.subscription_stripe_id='sub_new';state.owner.subscription_status='active';};
    await deliver(event(type,{id:'sub_existing',status:'canceled',metadata:{beautician_id:'owner',plan:'florrie'}}));
    expect(state.owner.subscription_stripe_id).toBe('sub_new');expect(state.writes).toEqual([]);expect(state.notice).not.toHaveBeenCalled();
  });
  it('retries returned invoice-write failures instead of marking complete', async () => {
    state.dunning.mockResolvedValue({ handled:true,statusWritten:false,marker:{ written:true } });
    expect((await deliver(event('invoice.paid'))).status).toBe(503); expect(state.events[0].processed_at).toBeNull();
    expect(state.dunning).toHaveBeenCalledWith(expect.anything(),{ strict:true });
  });
});
describe('signed billing webhook deletion boundary', () => {
  async function webhook(payload) {
    const {result,res}=response();
    const handler=router.stack.find(layer=>layer.route?.path==='/webhook').route.stack.at(-1).handle;
    await handler({body:Buffer.from(JSON.stringify(payload)),headers:{'stripe-signature':'fixture-signature'}},res);
    return result;
  }
  it('acknowledges late deleted-account events with only a redacted dedupe row', async () => {
    state.deleted=true;
    const payload=event('customer.subscription.updated',{id:'sub_existing',status:'active',customer:'cus_private',metadata:{beautician_id:'owner'},description:'private client details'});
    const result=await webhook(payload);
    expect(result.status).toBe(200); expect(result.body.account_deleted).toBe(true);
    expect(state.writes).toEqual([]); expect(state.dunning).not.toHaveBeenCalled();
    expect(state.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(state.events).toHaveLength(1);
    expect(state.events[0]).toEqual({id:payload.id,type:payload.type,data:{account_deleted:true},processed_at:expect.any(String)});
    expect(JSON.stringify(state.events)).not.toContain('private');
  });
  it('returns 503 before any write when deletion status cannot be checked', async () => {
    state.deletionReadError=true;
    expect((await webhook(event())).status).toBe(503);
    expect(state.events).toEqual([]);expect(state.writes).toEqual([]);expect(state.dunning).not.toHaveBeenCalled();
  });
});
describe('existing subscription lookup failures', () => {
  it.each(['/create-checkout','/create-subscription-intent'])('%s refuses a second subscription when Stripe lookup fails', async path => {
    state.stripe.subscriptions.retrieve.mockRejectedValue(new Error('Stripe timeout'));
    expect((await route(path)).status).toBe(503);
    expect(state.stripe.customers.create).not.toHaveBeenCalled();
    expect(state.stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(state.stripe.subscriptions.create).not.toHaveBeenCalled();
  });
});

describe('unconfirmed artist checkout webhooks', () => {
  it.each(['customer.subscription.created','customer.subscription.deleted'])('keeps the account trial for %s on a card form it never paid', async type => {
    state.owner.subscription_stripe_id = null;
    state.owner.subscription_status = 'trial';
    const object = {id:'sub_draft',customer:'cus_owner',status:type.endsWith('deleted')?'canceled':'incomplete',
      metadata:{beautician_id:'owner',plan:'florrie',florrie_checkout_claim:'pending-form'}};
    expect((await deliver(event(type,object))).status).toBe(200);
    expect(state.owner.subscription_status).toBe('trial');
    expect(state.owner.subscription_stripe_id).toBeNull();
    expect(state.notice).not.toHaveBeenCalled();
  });
});
