import { founderRange, FounderAnalyticsError, FOUNDER_METRICS, FOUNDER_DEFINITIONS, founderIssues } from '../lib/founder-metrics.js';
export { founderRange, FounderAnalyticsError } from '../lib/founder-metrics.js';
const idOf = value => typeof value === 'string' ? value : value?.id;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const array = value => Array.isArray(value) ? value : [];
const unavailableRevenue = (reason, checkedAt, status = 'unavailable') => ({ status, source: 'Stripe subscription verification', checked_at: checkedAt,
  currency: 'GBP', mrr_cents: null, paid_accounts: null, trial_accounts: null, collected_cents: null, refunded_cents: null, net_collected_cents: null, reason });
const invoiceSubscription = invoice => idOf(invoice.parent?.subscription_details?.subscription) || idOf(invoice.subscription);

/** Read-only and bounded. Never substitutes local plan/status labels for payment evidence. */
export async function readFounderRevenue({ stripe, references, range, checkedAt, maxRequests = 100, maxCustomers = 100, timeoutMs = 8000 }) {
  if (!stripe) return unavailableRevenue('Stripe verification is not configured. Local plan labels are not payment evidence.', checkedAt);
  if (references.length > maxCustomers) return unavailableRevenue('Billing coverage exceeds the verification limit; totals are withheld.', checkedAt, 'partial');
  let requests = 0;
  const deadline = Date.now() + timeoutMs;
  const call = async fn => {
    if (++requests > maxRequests) throw new Error('verification_limit');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('provider_timeout');
    let timer;
    try { return await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('provider_timeout')), remaining); })]); }
    finally { clearTimeout(timer); }
  };
  const list = async (method, params) => {
    const rows = []; let after;
    for (let page = 0; page < 20; page++) {
      const result = await call(() => method({ ...params, limit: 100, ...(after ? { starting_after: after } : {}) }));
      if (!Array.isArray(result.data)) throw new Error('invalid_provider_response');
      rows.push(...result.data);
      if (!result.has_more) return rows;
      const next = result.data.at(-1)?.id;
      if (!next || next === after) throw new Error('incomplete_provider_page');
      after = next;
    }
    throw new Error('verification_limit');
  };
  const live = object => { if (object?.livemode !== true) throw new Error('not_live_billing'); return object; };
  const inRange = seconds => Number.isSafeInteger(seconds) && seconds * 1000 >= Date.parse(range.start_at) && seconds * 1000 < Date.parse(range.end_at);
  let collected = 0, refunded = 0, mrr = 0, mrrComplete = true;
  const paid = new Set(), trials = new Set(), issues = new Set(), seenCustomers = new Set();
  try {
    live(await call(() => stripe.balance.retrieve()));
    for (const ref of references) {
      if (!UUID.test(ref.salon_id || '') || !UUID.test(ref.auth_id || '') || !/^cus_/.test(ref.customer_id || '') || seenCustomers.has(ref.customer_id)) throw new Error('billing_identity_ambiguous');
      seenCustomers.add(ref.customer_id);
      const customer = live(await call(() => stripe.customers.retrieve(ref.customer_id)));
      if (customer.deleted || customer.metadata?.beautician_id !== ref.salon_id) throw new Error('billing_identity_unverified');
      const subscriptions = await list(params => stripe.subscriptions.list(params), { customer: ref.customer_id, status: 'all' });
      const verified = subscriptions.filter(sub => {
        live(sub);
        if (sub.metadata?.florrie_kind || sub.transfer_data) return false;
        if (sub.metadata?.beautician_id !== ref.salon_id || !['florrie','florrie_team'].includes(sub.metadata?.plan || sub.metadata?.plan_id)
          || idOf(sub.customer) !== ref.customer_id) throw new Error('billing_subscription_unverified');
        return true;
      });
      if (ref.subscription_id && !verified.some(sub => sub.id === ref.subscription_id)) throw new Error('billing_subscription_unverified');
      const subscriptionIds = new Set(verified.map(sub => sub.id));
      const invoices = await list(params => stripe.invoices.list(params), { customer: ref.customer_id });
      const ownedInvoices = invoices.filter(invoice => { live(invoice); return subscriptionIds.has(invoiceSubscription(invoice)) && idOf(invoice.customer) === ref.customer_id; });
      const invoiceIds = new Set(ownedInvoices.map(invoice => invoice.id));
      const paymentInvoices = new Map();
      for (const invoice of ownedInvoices) {
        if (invoice.status !== 'paid' || invoice.paid === false) continue;
        if (invoice.currency !== 'gbp' || !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid < 0 || invoice.paid_out_of_band || Number(invoice.amount_paid_off_stripe) > 0) throw new Error('unsupported_billing_currency_or_payment');
        const paidAt = invoice.status_transitions?.paid_at;
        if (!Number.isSafeInteger(paidAt)) throw new Error('missing_payment_timestamp');
        if (inRange(paidAt)) collected += invoice.amount_paid;
        let payments = idOf(invoice.payment_intent) ? [{ payment: { type: 'payment_intent', payment_intent: idOf(invoice.payment_intent) } }] : array(invoice.payments?.data);
        if (invoice.amount_paid > 0 && !idOf(invoice.payment_intent) && (!payments.length || invoice.payments?.has_more)) {
          payments = await list(params => stripe.invoicePayments?.list ? stripe.invoicePayments.list(params)
            : stripe.rawRequest('GET','/v1/invoice_payments',params,{ apiVersion: '2025-03-31.basil' }), { invoice: invoice.id, status: 'paid' });
        }
        if (invoice.amount_paid > 0 && !payments.length) throw new Error('unverified_invoice_payment');
        for (const payment of payments) {
          if (!idOf(invoice.payment_intent) && (payment.livemode !== true || idOf(payment.invoice) !== invoice.id || payment.status !== 'paid')) throw new Error('unverified_invoice_payment');
          if (payment.payment?.type !== 'payment_intent' || !idOf(payment.payment.payment_intent)) throw new Error('unverified_invoice_payment');
          paymentInvoices.set(idOf(payment.payment.payment_intent), invoice.id);
        }
      }
      for (const sub of verified) {
        if (sub.status === 'trialing') { trials.add(ref.auth_id); continue; }
        if (sub.status !== 'active') continue;
        const latest = ownedInvoices.find(invoice => invoice.id === idOf(sub.latest_invoice));
        if (!latest || latest.status !== 'paid' || latest.amount_paid <= 0) { mrrComplete = false; issues.add('Some active subscriptions have no positive paid latest invoice; their MRR is unverified.'); continue; }
        paid.add(ref.auth_id);
        if (sub.discount || array(sub.discounts).length || sub.pause_collection || sub.items?.has_more) { mrrComplete = false; issues.add('Discounted, paused or incompletely expanded subscriptions need a separate MRR calculation.'); continue; }
        if (!array(sub.items?.data).length) { mrrComplete = false; continue; }
        for (const item of sub.items.data) {
          const price = item.price;
          const quantity = item.quantity ?? 1;
          const unit = price?.unit_amount ?? Number(price?.unit_amount_decimal);
          const count = price?.recurring?.interval_count;
          if (price?.currency !== 'gbp' || price?.recurring?.usage_type === 'metered' || price?.billing_scheme === 'tiered'
            || !Number.isFinite(unit) || unit < 0 || !Number.isInteger(quantity) || quantity < 0 || !Number.isInteger(count) || count <= 0) {
            mrrComplete = false; issues.add('A recurring price is not a supported fixed GBP price.'); continue;
          }
          const divisor = ({ month: count, year: 12 * count })[price.recurring.interval];
          if (!divisor) { mrrComplete = false; issues.add('Only monthly and yearly recurring prices are normalized in this report.'); continue; }
          mrr += unit * quantity / divisor;
        }
      }
      const charges = await list(params => stripe.charges.list(params), { customer: ref.customer_id });
      for (const charge of charges) {
        live(charge);
        if (!invoiceIds.has(idOf(charge.invoice)) && !paymentInvoices.has(idOf(charge.payment_intent))) continue;
        if (charge.currency !== 'gbp' || idOf(charge.customer) !== ref.customer_id) throw new Error('unverified_refund_currency');
        if (!charge.amount_refunded) continue;
        const refunds = await list(params => stripe.refunds.list(params), { charge: charge.id });
        for (const refund of refunds) {
          // Refund has no livemode attribute; its verified live Charge fixes the mode.
          if (idOf(refund.charge) !== charge.id || refund.currency !== 'gbp' || !Number.isSafeInteger(refund.amount) || refund.amount < 0 || !Number.isSafeInteger(refund.created)) throw new Error('unverified_refund');
          if (refund.status === 'succeeded' && inRange(refund.created)) refunded += refund.amount;
        }
      }
    }
    if (![collected,refunded,Math.round(mrr)].every(Number.isSafeInteger)) throw new Error('unsafe_financial_total');
    return { status: mrrComplete ? 'available' : 'partial', source: 'Stripe live Florrie subscriptions and paid invoice/refund records', checked_at: checkedAt, currency: 'GBP',
      mrr_cents: mrrComplete ? Math.round(mrr) : null, paid_accounts: paid.size, trial_accounts: trials.size,
      collected_cents: collected, refunded_cents: refunded, net_collected_cents: collected - refunded,
      reason: issues.size ? [...issues].join(' ') : 'Current MRR is verified recurring list-price run rate. Period cash uses paid/refund timestamps for Florrie subscription invoices, including any overages or one-off items on those invoices. Salon payments are excluded.' };
  } catch (error) {
    const reason = error.message === 'not_live_billing' ? 'The configured Stripe source is not verified live billing; test-mode values are withheld.'
      : 'Stripe billing coverage could not be verified completely within the bounded read. Totals are withheld rather than estimated.';
    return unavailableRevenue(reason, checkedAt, requests > 1 ? 'partial' : 'unavailable');
  }
}

const setup = [ ['business','Business name saved'],['bookable','At least one bookable priced treatment'],['hours','Valid working hours'],['booking_link','Booking link configured'],['clients','At least one retained client record'],['stripe','Stripe setup marked complete'],['forms','Consultation forms created'],['ai_permission','AI data permission granted'],['automatic_replies','Automatic replies enabled'] ];
const connections = [ ['stripe','Stripe payments','Stored connected-account ID and completed onboarding flag. This is not a live provider health check.'],
  ['whatsapp','WhatsApp','Stored connected flag and phone/sender configuration; pending activation or exhausted retries count as attention.'],
  ['instagram','Instagram','Stored page and credential presence, excluding known expired credentials. Credentials are never returned.'],
  ['email','Connected mailbox','Stored email connection status; a retained disconnected connection counts as attention.'],
  ['calendar','Google Calendar','Stored connected flag; not a live calendar API test.'],['reviews','Google reviews','Saved location and credential presence; not a live review API test.'],['sms','SMS','Artist has enabled SMS; delivery and balance are not verified by this flag.'] ];

export function createFounderAnalyticsService({ db, stripe = null, now = () => new Date() }) {
  const revenueCache = new Map();
  const revenueReads = new Map();
  async function rpc(name, args) {
    try {
      let query = db.rpc(name, args);
      if (query?.abortSignal) query = query.abortSignal(AbortSignal.timeout(20000));
      const result = await query;
      if (result.error || !result.data || typeof result.data !== 'object') throw new Error('aggregate_unavailable');
      return result.data;
    } catch { throw new FounderAnalyticsError('Founder analytics could not be loaded. Please try again.'); }
  }
  function context(options) {
    const current = now();
    if (options.includeInternal !== undefined && typeof options.includeInternal !== 'boolean') throw new FounderAnalyticsError('Choose whether internal accounts are included.',400,'invalid_filter');
    return { generated: current.toISOString(), range: founderRange(options,current), internal: options.includeInternal === true };
  }
  const params = (ctx, authId = null) => ({ p_start: ctx.range.start_at,p_end:ctx.range.end_at,p_now:ctx.generated,p_include_internal:ctx.internal,p_auth_id:authId });
  function waitlistSummary(value) {
    const keys = ['total','active','unsubscribed','no_consent','new','previous_new'];
    if (!value || keys.some(key => !Number.isSafeInteger(value[key]) || value[key] < 0)
      || value.total !== value.active + value.unsubscribed + value.no_consent) throw new FounderAnalyticsError('Waitlist counts could not be verified.');
    return Object.fromEntries(keys.map(key => [key,value[key]]));
  }
  async function waitlist(options={}) {
    const ctx=context(options), exporting=options.export===true;
    const page=exporting?1:Number(options.page??1), limit=exporting?10000:Number(options.limit??25);
    const status=options.status??'active', search=options.search??'';
    if (!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>(exporting?10000:100)
      ||typeof search!=='string'||search.length>160||!['all','active','unsubscribed','no_consent'].includes(status)) throw new FounderAnalyticsError('Choose valid waitlist filters.',400,'invalid_filter');
    const {p_auth_id,...args}=params(ctx);
    const result=await rpc('founder_launch_waitlist',{...args,p_search:search.trim(),p_status:status,p_page:page,p_limit:limit});
    if (!Array.isArray(result.items)||!Number.isSafeInteger(result.total)||result.total<0) throw new FounderAnalyticsError('The waitlist returned an incomplete result.');
    if (exporting&&result.total>10000) throw new FounderAnalyticsError('Narrow the export filters.',413,'export_too_large');
    const fields=['id','email','name','source','signed_up_at','marketing_consent_at','unsubscribed_at','is_test','welcome_status','welcome_sent_at','origin','status'];
    if(result.items.some(row=>!row||typeof row.email!=='string'||!['active','unsubscribed','no_consent'].includes(row.status))) throw new FounderAnalyticsError('The waitlist returned an incomplete row.');
    return {generated_at:ctx.generated,range:ctx.range,summary:waitlistSummary(result.summary),
      items:result.items.map(row=>Object.fromEntries(fields.map(key=>[key,row[key]??null]))),total:result.total,page,limit};
  }
  function presentation(raw,ctx) {
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const accountFields = ['artists','booking_clients','incomplete','total','approved','unassigned','pending_approval','new','previous_new','recorded_active','previous_recorded_active','onboarded'];
    const sourceArrays = ['metrics','features','daily','cohorts','salon_volume','queues','jobs','billing_refs','activity'];
    const configurationKeys = [...new Set([...setup.map(([key])=>key),...connections.flatMap(([key])=>[key,...['whatsapp','instagram','email'].includes(key)?[`${key}_attention`]:[]])])];
    if (!raw.accounts || accountFields.some(key=>!count(raw.accounts[key])) || sourceArrays.some(key=>!Array.isArray(raw[key]))
      || !raw.configuration || typeof raw.configuration!=='object' || Array.isArray(raw.configuration)
      || ['excluded_internal','unlabelled','eligible_profiles'].some(key=>!count(raw[key]))
      || (raw.eligible_profiles>0 && configurationKeys.some(key=>!count(raw.configuration[key]))))
      throw new FounderAnalyticsError('Founder analytics returned an incomplete snapshot.');
    const metrics = FOUNDER_METRICS.map(definition => { const value=raw.metrics.find(row=>row.key===definition.key); return {key:definition.key,label:definition.label,value:value?.value??0,previous:value?.previous??0,unit:'count',description:definition.description}; });
    const featureDefinitions=[...new Map(FOUNDER_METRICS.map(metric=>[metric.feature,{key:metric.feature,label:metric.featureLabel}])).values()];
    const result={generated_at:ctx.generated,range:ctx.range,waitlist:waitlistSummary(raw.waitlist),scope:{include_internal:ctx.internal,excluded_internal:ctx.internal?0:raw.excluded_internal,
      note:ctx.internal?'Internal and test records are included.':'Internal and test records are excluded.'},accounts:raw.accounts,metrics,daily:raw.daily,
      onboarding:setup.map(([key,label])=>({key,label,count:raw.configuration?.[key]??0,denominator:raw.eligible_profiles,filter:{status:'approved'}})),
      features:featureDefinitions.map(def=>{const value=array(raw.features).find(row=>row.key===def.key);return {...def,accounts:value?.accounts??0,events:value?.events??0,description:'Distinct profiles with recorded activity in this feature during the selected interval. Records may be automated or client initiated.'};}),
      connections:connections.map(([key,label,description])=>({key,label,connected:raw.configuration?.[key]??0,attention:raw.configuration?.[`${key}_attention`]??0,eligible:raw.eligible_profiles,description})),
      cohorts:array(raw.cohorts),salon_volume:array(raw.salon_volume).map(row=>({...row,description:'Recorded salon receipts after full-history Money reconciliation: assumed takings, conflicting payments and duplicate receipts are excluded; signed refund reversals are retained. Currency uses the current owner profile.'})),
      operations:{jobs:array(raw.jobs),queues:array(raw.queues),issues:[]},
      coverage:[{key:'operational_records',label:'Recorded operational activity',status:'available',detail:'Complete SQL aggregates across all matching rows; no 1,000-row sample cap. Current approved profiles only, except when inspecting an individual pending profile.'},
        {key:'app_usage',label:'App opens and time spent',status:'unavailable',detail:'No app-open, session duration, page-view or DAU instrumentation is enabled. Operational activity can be automated.'},
        {key:'connections',label:'Connection status',status:'partial',detail:'Stored configuration and known attention flags are available. Live provider health and expired encrypted credential contents are not inspected.'},
        {key:'history',label:'Historical completeness',status:'partial',detail:'Erased/deleted records and accounts are absent. Current configuration/status can change after an event. Cohorts are operational activity, not human retention.'},
        {key:'salon_currency',label:'Salon receipt currency',status:'partial',detail:'Transactions do not retain a currency column. Receipts are grouped using the current owner currency; UNKNOWN means no currency was configured.'}],
      definitions:FOUNDER_DEFINITIONS};
    result.operations.issues=founderIssues(result);
    return result;
  }
  async function revenue(raw,ctx) {
    const refs=array(raw.billing_refs);
    // Inclusive dates remain stable while today's elapsed end changes per request.
    // checked_at states the exact cached provider observation, including singleflight readers.
    const key=JSON.stringify([ctx.range.from,ctx.range.to,ctx.internal,[...refs].sort((a,b)=>String(a.auth_id).localeCompare(String(b.auth_id)))]);
    const cached=revenueCache.get(key);
    if(cached && Date.parse(ctx.generated)-cached.at<60000)return cached.value;
    if(revenueReads.has(key))return revenueReads.get(key);
    const pending=readFounderRevenue({stripe,references:refs,range:ctx.range,checkedAt:ctx.generated}).then(value=>{
      if(revenueCache.size>=20)revenueCache.delete(revenueCache.keys().next().value);
      revenueCache.set(key,{at:Date.parse(ctx.generated),value});return value;
    }).finally(()=>revenueReads.delete(key));
    revenueReads.set(key,pending);return pending;
  }
  // Only fixed labels and aggregate counts reach the founder. Missing RPC
  // coverage must never look like a clean run or break the rest of the page.
  async function replySignals(ctx) {
    const labels = {
      booking_link: ['Clients needed help finding a booking', 'Check whether clients can find the right appointment using their booking email.'],
      delivery: ['Replies failed or delivery was uncertain', 'Check channel delivery before retrying a message.'],
      booking_follow_up: ['Booking questions handed over after a reply', 'Check where a second question needed the artist to finish the booking.'],
      other_follow_up: ['Other questions handed over after a reply', 'Check whether the first answer left something unclear or the client needed an artist.'],
      artist_edit: ['Artists edited a draft before sending', 'Look for repeated corrections to wording or salon information.'],
    };
    try {
      const raw = await rpc('founder_reply_signals', {
        p_start: ctx.range.start_at, p_end: ctx.range.end_at, p_now: ctx.generated, p_include_internal: ctx.internal,
      });
      if (Array.isArray(raw) || Object.keys(raw).some(k => !Object.hasOwn(labels, k))) return null;
      return Object.entries(labels).map(([key, [label, hint]]) => {
        const { current, previous } = raw[key] ?? { current: 0, previous: 0 };
        if (![current, previous].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid counts');
        return { key, label, hint, current, previous };
      }).filter(row => row.current || row.previous).sort((a,b) => b.current - a.current);
    } catch { return null; }
  }
  async function snapshot(options={}) {
    const ctx=context(options);const raw=await rpc('founder_analytics_snapshot',params(ctx));const result=presentation(raw,ctx);
    const [billing, signals] = await Promise.all([revenue(raw,ctx), replySignals(ctx)]);
    result.revenue = billing;
    result.operations.replySignals = signals;
    result.coverage.push({key:'platform_revenue',label:'Florrie subscription revenue',status:result.revenue.status,detail:result.revenue.reason});
    return result;
  }
  async function directory(options,ctx,authId=null) {
    const exporting=options.export===true;const page=exporting?1:Number(options.page??1);const limit=exporting?10000:Number(options.limit??25);
    const status=options.status??'artists';const search=options.search??'';
    if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>(exporting?10000:100)||typeof search!=='string'||search.length>200||!['all','artists','approved','pending','booking_clients','incomplete','unassigned','active','inactive','trial','past_due'].includes(status))throw new FounderAnalyticsError('Choose valid account filters and pagination.',400,'invalid_filter');
    const result=await rpc('founder_analytics_accounts',{...params(ctx,authId),p_search:search.trim(),p_status:status,p_page:page,p_limit:limit});
    if(!Array.isArray(result.items)||!Number.isSafeInteger(result.total))throw new FounderAnalyticsError('The account directory returned an incomplete result.');
    if(exporting&&result.total>10000)throw new FounderAnalyticsError('This export exceeds 10,000 accounts. Narrow the filters before exporting.',413,'export_too_large');
    return {generated_at:ctx.generated,items:result.items,total:result.total,page,limit};
  }
  async function accounts(options={}) {return directory(options,context(options));}
  async function account(authId,options={}) {
    if(!UUID.test(authId||''))throw new FounderAnalyticsError('Use a valid account identifier.',400,'invalid_account');
    const ctx=context(options);const found=await directory({...options,search:'',status:'all',page:1,limit:1,export:false},ctx,authId);
    if(!found.items[0])throw new FounderAnalyticsError('Account not found in this scope.',404,'account_not_found');
    const raw=await rpc('founder_analytics_snapshot',params(ctx,authId));const result=presentation(raw,ctx);
    return {generated_at:ctx.generated,range:ctx.range,account:found.items[0],metrics:result.metrics,features:result.features,connections:result.connections,
      daily:result.daily,activity:array(raw.activity).slice(0,30).map(row=>({key:row.key,label:FOUNDER_METRICS.find(metric=>metric.key===row.key)?.label||'Recorded activity',count:row.count,at:row.at})),
      issues:result.operations.issues,coverage:result.coverage};
  }
  return {snapshot,accounts,account,waitlist};
}
