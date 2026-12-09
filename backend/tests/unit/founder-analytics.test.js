import { afterEach, describe, expect, it, vi } from 'vitest';
import { founderRange, createFounderAnalyticsService, readFounderRevenue } from '../../src/services/founder-analytics.js';
const now = new Date('2026-12-02T12:00:00Z');
const auth='11111111-1111-4111-8111-111111111111',salon='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const range=founderRange({from:'2026-12-01',to:'2026-12-02'},now);
const references=[{auth_id:auth,salon_id:salon,customer_id:'cus_owner',subscription_id:'sub_owner'}];
const sec=value=>Date.parse(value)/1000;
const list=data=>({data,has_more:false});
function provider() {
  const customer={id:'cus_owner',livemode:true,metadata:{beautician_id:salon}};
  const subscription={id:'sub_owner',customer:'cus_owner',livemode:true,metadata:{beautician_id:salon,plan:'florrie'},status:'active',latest_invoice:'in_paid',
    items:list([{quantity:1,price:{currency:'gbp',unit_amount:3900,recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}}])};
  const invoice={id:'in_paid',livemode:true,customer:'cus_owner',subscription:'sub_owner',status:'paid',paid:true,currency:'gbp',amount_paid:4100,
    status_transitions:{paid_at:sec('2026-12-01T10:00:00Z')},payment_intent:'pi_paid'};
  const charge={id:'ch_paid',livemode:true,customer:'cus_owner',invoice:'in_paid',payment_intent:'pi_paid',currency:'gbp',amount_refunded:300};
  const refund={id:'re_paid',charge:'ch_paid',currency:'gbp',amount:300,status:'succeeded',created:sec('2026-12-02T10:00:00Z')};
  const stripe={balance:{retrieve:vi.fn(async()=>({livemode:true}))},customers:{retrieve:vi.fn(async()=>customer)},subscriptions:{list:vi.fn(async()=>list([subscription]))},
    invoices:{list:vi.fn(async()=>list([invoice]))},charges:{list:vi.fn(async()=>list([charge]))},refunds:{list:vi.fn(async()=>list([refund]))},invoicePayments:{list:vi.fn(async()=>list([]))}};
  return {stripe,customer,subscription,invoice,charge,refund};
}
const read=(stripe,options={})=>readFounderRevenue({stripe,references,range,checkedAt:now.toISOString(),...options});
const rawSnapshot=()=>({waitlist:{total:0,active:0,unsubscribed:0,no_consent:0,new:0,previous_new:0},accounts:{artists:1,booking_clients:0,incomplete:0,total:1,approved:1,unassigned:0,pending_approval:0,new:1,previous_new:0,recorded_active:0,previous_recorded_active:0,onboarded:0},
  excluded_internal:4,unlabelled:1,eligible_profiles:0,configuration:{},metrics:[],features:[],daily:[],cohorts:[],salon_volume:[],queues:[],jobs:[],billing_refs:[],activity:[]});
afterEach(()=>vi.useRealTimers());

describe('founder UTC comparison ranges',()=>{
  it('clips today to elapsed time and uses the identical elapsed duration before the start',()=>{
    expect(range).toEqual({from:'2026-12-01',to:'2026-12-02',start_at:'2026-12-01T00:00:00.000Z',end_at:'2026-12-02T12:00:00.000Z',previous_start_at:'2026-11-29T12:00:00.000Z',previous_end_at:'2026-12-01T00:00:00.000Z',timezone:'UTC'});
    expect(founderRange({},now).from).toBe('2026-11-03');
    expect(founderRange({from:'2026-12-01',to:'2026-12-01',days:999},now).end_at).toBe('2026-12-02T00:00:00.000Z');
  });
  it.each([{from:'2026-02-30'},{from:'2026-12-03'},{from:'2026-12-02',to:'2026-12-01'},{from:'2025-01-01',to:'2026-12-02'},{days:0},{from:'2026-1-01'},{from:'nonsense'}])('rejects invalid or unelapsed ranges %j',options=>{
    expect(()=>founderRange(options,now)).toThrow(expect.objectContaining({status:400,code:'invalid_range'}));
  });
  it('accepts a leap-year 366-date interval and preserves UTC across DST boundaries',()=>{
    expect(founderRange({from:'2024-01-01',to:'2024-12-31'},now).end_at).toBe('2025-01-01T00:00:00.000Z');
    const value=founderRange({from:'2026-03-28',to:'2026-03-30'},now);
    expect(Date.parse(value.end_at)-Date.parse(value.start_at)).toBe(3*86400000);
  });
});

describe('verified read-only Stripe revenue',()=>{
  it('separates current recurring run rate from invoice cash, extras and actual refunds',async()=>{
    const {stripe}=provider();const result=await read(stripe);
    expect(result).toMatchObject({status:'available',mrr_cents:3900,paid_accounts:1,trial_accounts:0,collected_cents:4100,refunded_cents:300,net_collected_cents:3800});
    expect(result.reason).toContain('overages or one-off items');
    expect(stripe.subscriptions.list).toHaveBeenCalledWith({customer:'cus_owner',status:'all',limit:100});
    expect(stripe.invoices.list.mock.calls[0][0]).not.toHaveProperty('created'); // Old invoices can be paid in this interval.
    expect(JSON.stringify(result)).not.toMatch(/cus_owner|sub_owner|pi_paid|ch_paid/);
  });
  it('paginates all subscriptions and invoices and normalizes annual quantity without double-counting artists',async()=>{
    const {stripe,subscription,invoice}=provider();
    subscription.items.data[0]={quantity:2,price:{currency:'gbp',unit_amount:36000,recurring:{interval:'year',interval_count:1}}};
    const trial={...subscription,id:'sub_trial',status:'trialing',latest_invoice:null};
    stripe.subscriptions.list.mockImplementation(async args=>args.starting_after?list([trial]):{data:[subscription],has_more:true});
    stripe.invoices.list.mockImplementation(async args=>args.starting_after?list([{...invoice,id:'in_old',amount_paid:200,status_transitions:{paid_at:sec(range.start_at)-1},payment_intent:'pi_old'}]):{data:[invoice],has_more:true});
    expect(await read(stripe)).toMatchObject({status:'available',mrr_cents:6000,paid_accounts:1,trial_accounts:1,collected_cents:4100});
    expect(stripe.invoices.list).toHaveBeenCalledTimes(2);
  });
  it('resolves modern invoice payments so refunds without charge.invoice stay attributed',async()=>{
    const {stripe,invoice,charge}=provider();
    delete invoice.subscription;invoice.parent={subscription_details:{subscription:'sub_owner'}};delete invoice.payment_intent;delete charge.invoice;
    stripe.invoicePayments.list.mockResolvedValue(list([{id:'inpay_paid',invoice:'in_paid',livemode:true,status:'paid',payment:{type:'payment_intent',payment_intent:'pi_paid'}}]));
    expect(await read(stripe)).toMatchObject({status:'available',refunded_cents:300});
    expect(stripe.invoicePayments.list).toHaveBeenCalledWith({invoice:'in_paid',status:'paid',limit:100});
  });
  it('uses paid/refund timestamps with an exclusive end, and excludes connected membership invoices',async()=>{
    const {stripe,subscription,invoice,refund}=provider();
    invoice.status_transitions.paid_at=sec(range.end_at);refund.created=sec(range.start_at)-1;
    const membership={...subscription,id:'sub_client',metadata:{florrie_kind:'client_membership_v1'},transfer_data:{destination:'acct_owner'}};
    stripe.subscriptions.list.mockResolvedValue(list([subscription,membership]));
    stripe.invoices.list.mockResolvedValue(list([invoice,{...invoice,id:'in_client',subscription:'sub_client',amount_paid:9000000,status_transitions:{paid_at:sec(range.start_at)}}]));
    expect(await read(stripe)).toMatchObject({status:'available',mrr_cents:3900,collected_cents:0,refunded_cents:0});
  });
  it.each(['trialing','past_due','unpaid','canceled','incomplete','paused'])('does not infer paid MRR from %s status',async status=>{
    const {stripe,subscription}=provider();subscription.status=status;
    expect(await read(stripe)).toMatchObject({status:'available',mrr_cents:0,paid_accounts:0,trial_accounts:status==='trialing'?1:0});
  });
  it.each(['unpaid_invoice','discount','metered','missing_items','unsupported_interval','paused_collection'])('withholds unsupported MRR while preserving verified period cash: %s',async condition=>{
    const {stripe,subscription,invoice}=provider();
    if(condition==='unpaid_invoice')subscription.latest_invoice='in_not_paid';
    if(condition==='discount')subscription.discounts=['di_unknown'];
    if(condition==='metered')subscription.items.data[0].price.recurring.usage_type='metered';
    if(condition==='missing_items')subscription.items.data=[];
    if(condition==='unsupported_interval')subscription.items.data[0].price.recurring.interval='week';
    if(condition==='paused_collection')subscription.pause_collection={behavior:'keep_as_draft'};
    expect(await read(stripe)).toMatchObject({status:'partial',mrr_cents:null,collected_cents:invoice.amount_paid,refunded_cents:300});
  });
  it.each(['test_mode','wrong_customer','wrong_subscription','missing_metadata','missing_payments','foreign_currency','out_of_band','bad_timestamp','request_limit','duplicate_customer'])('never turns incomplete financial coverage into zero: %s',async condition=>{
    const {stripe,customer,subscription,invoice,refund}=provider();const options={};
    if(condition==='test_mode')stripe.balance.retrieve.mockResolvedValue({livemode:false});
    if(condition==='wrong_customer')customer.metadata.beautician_id='someone_else';
    if(condition==='wrong_subscription')subscription.customer='cus_other';
    if(condition==='missing_metadata')subscription.metadata={};
    if(condition==='missing_payments')delete invoice.payment_intent;
    if(condition==='foreign_currency')invoice.currency='usd';
    if(condition==='out_of_band')invoice.paid_out_of_band=true;
    if(condition==='bad_timestamp')refund.created=null;
    if(condition==='request_limit')options.maxRequests=2;
    if(condition==='duplicate_customer')options.references=[...references,...references];
    const result=await read(stripe,options);
    expect(['partial','unavailable']).toContain(result.status);expect(result.mrr_cents).toBeNull();expect(result.collected_cents).toBeNull();expect(result.paid_accounts).toBeNull();
    if(condition==='test_mode')expect(stripe.customers.retrieve).not.toHaveBeenCalled();
  });
  it('withholds missing reference coverage and a provider outage without exposing upstream details',async()=>{
    const {stripe}=provider();expect((await read(stripe,{references:[{...references[0],customer_id:null}]})).collected_cents).toBeNull();
    stripe.balance.retrieve.mockRejectedValue(new Error('PRIVATE_KEY_OR_PROVIDER_ERROR'));
    const result=await read(stripe);expect(result.status).toBe('unavailable');expect(JSON.stringify(result)).not.toContain('PRIVATE_KEY_OR_PROVIDER_ERROR');
    expect((await read(null)).mrr_cents).toBeNull();
  });
  it('enforces one total eight-second provider budget, rather than eight seconds per call',async()=>{
    vi.useFakeTimers();const {stripe,customer}=provider();
    const delay=value=>new Promise(resolve=>setTimeout(()=>resolve(value),3000));
    stripe.balance.retrieve.mockImplementation(()=>delay({livemode:true}));stripe.customers.retrieve.mockImplementation(()=>delay(customer));
    stripe.subscriptions.list.mockImplementation(()=>delay(list([])));
    const pending=read(stripe);await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toMatchObject({status:'partial',mrr_cents:null,collected_cents:null});
    expect(stripe.invoices.list).not.toHaveBeenCalled();
  });
});

describe('founder service contract and source completeness',()=>{
  it('shows ranked reply patterns without returning any raw fields and distinguishes unavailable from zero', async () => {
    let signals = { booking_link: { current: 3, previous: 0, content: 'PRIVATE' }, delivery: { current: 5, previous: 1 } };
    const db = { rpc: vi.fn(async name => name === 'founder_reply_signals' ? { data: signals } : { data: rawSnapshot() }) };
    const svc = createFounderAnalyticsService({ db, now: () => now });
    const report = await svc.snapshot({ includeInternal: true });
    expect(db.rpc).toHaveBeenCalledWith('founder_reply_signals', expect.objectContaining({ p_include_internal: true, p_start: report.range.start_at, p_end: report.range.end_at }));
    expect(report.operations.replySignals.map(r => r.key)).toEqual(['delivery', 'booking_link']);
    expect(JSON.stringify(report)).not.toContain('PRIVATE');
    signals = {};
    expect((await svc.snapshot()).operations.replySignals).toEqual([]);
    signals = null;
    expect((await svc.snapshot()).operations.replySignals).toBeNull();
  });
  it('normalizes genuine empty aggregate sources but never leaks internal billing references',async()=>{
    const raw=rawSnapshot();const db={rpc:vi.fn(async()=>({data:raw}))};const svc=createFounderAnalyticsService({db,now:()=>now});
    const result=await svc.snapshot();expect(result.accounts.total).toBe(1);expect(result.metrics.every(m=>m.value===0&&m.previous===0)).toBe(true);
    expect(result.revenue.status).toBe('unavailable');expect(result).not.toHaveProperty('billing_refs');expect(result.coverage.find(c=>c.key==='app_usage').status).toBe('unavailable');
    expect((await svc.snapshot({includeInternal:true})).scope.note).toContain('Internal and test records are included.');
  });
  it.each(['billing_refs','configuration','queues','features','activity','eligible_profiles','accounts'])('rejects a missing required aggregate source: %s',async key=>{
    const raw=rawSnapshot();delete raw[key];const {stripe}=provider();
    const svc=createFounderAnalyticsService({db:{rpc:async()=>({data:raw})},stripe,now:()=>now});
    await expect(svc.snapshot()).rejects.toMatchObject({status:503,code:'analytics_unavailable'});expect(stripe.balance.retrieve).not.toHaveBeenCalled();
  });
  it('withholds an incomplete configuration rather than showing zero connected artists',async()=>{
    const raw=rawSnapshot();raw.eligible_profiles=1;
    const svc=createFounderAnalyticsService({db:{rpc:async()=>({data:raw})},now:()=>now});
    await expect(svc.snapshot()).rejects.toMatchObject({status:503});
  });
  it('caches current-date Stripe checks for one minute and shares concurrent reads',async()=>{
    const raw=rawSnapshot();raw.billing_refs=references;const {stripe}=provider();let clock=now;
    let release;stripe.balance.retrieve.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const svc=createFounderAnalyticsService({db:{rpc:async()=>({data:raw})},stripe,now:()=>clock});
    const first=svc.snapshot(),second=svc.snapshot();
    await new Promise(resolve=>setImmediate(resolve));expect(stripe.balance.retrieve).toHaveBeenCalledTimes(1);release({livemode:true});
    const [a,b]=await Promise.all([first,second]);expect(a.revenue.checked_at).toBe(b.revenue.checked_at);
    clock=new Date(+now+10000);const cached=await svc.snapshot();expect(stripe.balance.retrieve).toHaveBeenCalledTimes(1);expect(cached.revenue.checked_at).toBe(now.toISOString());
    await svc.snapshot({includeInternal:true});expect(stripe.balance.retrieve).toHaveBeenCalledTimes(2);
    clock=new Date(+now+61000);await svc.snapshot();expect(stripe.balance.retrieve).toHaveBeenCalledTimes(3);
  });
  it('validates filters, pagination and exports above 10,000 without silent truncation',async()=>{
    const db={rpc:vi.fn(async()=>({data:{items:[],total:10001}}))};const svc=createFounderAnalyticsService({db,now:()=>now});
    await expect(svc.accounts({export:true})).rejects.toMatchObject({status:413,code:'export_too_large'});
    expect(db.rpc.mock.calls[0][1]).toMatchObject({p_page:1,p_limit:10000});
    for(const options of [{page:0},{limit:101},{status:'paid'},{search:'x'.repeat(201)},{includeInternal:'true'}])await expect(svc.accounts(options)).rejects.toMatchObject({status:400});
    db.rpc.mockResolvedValue({data:{items:[{auth_id:auth}],total:1}});expect(await svc.accounts({page:2,limit:10,search:' owner '})).toMatchObject({page:2,limit:10,total:1});
    expect(db.rpc.mock.calls.at(-1)[1].p_search).toBe('owner');
  });
  it('keeps account lookup scoped, returns 404, and masks database errors',async()=>{
    const db={rpc:vi.fn(async()=>({data:{items:[],total:0}}))};const svc=createFounderAnalyticsService({db,now:()=>now});
    await expect(svc.account('not-id')).rejects.toMatchObject({status:400});await expect(svc.account(auth)).rejects.toMatchObject({status:404});
    expect(db.rpc.mock.calls[0][1].p_auth_id).toBe(auth);
    db.rpc.mockResolvedValue({error:{message:'PRIVATE_DATABASE_VALUE'}});await expect(svc.snapshot()).rejects.toMatchObject({status:503,message:'Founder analytics could not be loaded. Please try again.'});
  });
});


describe('founder waitlist service boundary',()=>{
  const summary={total:1,active:1,no_consent:0,unsubscribed:0,new:1,previous_new:0};
  it('defaults to consented subscribers, returns no tokens, and preserves explicit zeroes',async()=>{
    const db={rpc:vi.fn(async()=>({data:{summary,total:1,items:[{id:'launch:one',email:'artist@example.test',status:'active',unsubscribe_token:'SECRET',welcome_claim:'SECRET'}]}}))};
    const result=await createFounderAnalyticsService({db,now:()=>now}).waitlist();
    expect(db.rpc).toHaveBeenCalledWith('founder_launch_waitlist',expect.objectContaining({p_status:'active',p_include_internal:false,p_page:1,p_limit:25}));
    expect(result.summary.active).toBe(1);expect(JSON.stringify(result)).not.toContain('SECRET');
  });
  it('does not turn unavailable or inconsistent waitlist data into zero subscribers',async()=>{
    for(const response of [{error:{message:'private SQL'}},{data:{summary:{...summary,active:2},items:[],total:0}},{data:{summary,items:[{}],total:1}}]){
      const svc=createFounderAnalyticsService({db:{rpc:async()=>response},now:()=>now});
      await expect(svc.waitlist()).rejects.toMatchObject({status:503});
    }
  });
});
