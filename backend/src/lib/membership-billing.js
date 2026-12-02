import { createHash, randomBytes } from 'node:crypto';
import { totalApplicationFee } from './platform-fees.js';
import { subscriptionPeriodEnd } from './stripe-billing-period.js';

export const MEMBERSHIP_BILLING_KIND = 'client_membership_v1';
const TERMINAL = new Set(['cancelled', 'expired']);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TOKEN = /^[a-f0-9]{64}$/;
const idOf = value => typeof value === 'string' ? value : value?.id || null;
const iso = seconds => Number.isSafeInteger(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
const normalEmail = value => String(value || '').trim().toLowerCase();
const exactEmailPattern = email => normalEmail(email).replace(/[\\%_]/g, character => `\\${character}`);

export class MembershipBillingError extends Error {
  constructor(message, status = 400, code = 'membership_request_failed') { super(message); this.status = status; this.code = code; }
}
const fail = (message, status, code) => { throw new MembershipBillingError(message, status, code); };
const check = (result, message = 'Membership data could not be saved. Please try again.') => {
  if (result.error) throw new Error(message);
  return result.data;
};
export const membershipTokenHash = token => createHash('sha256').update(token).digest('hex');

export function membershipMetadata(object) {
  return object?.parent?.subscription_details?.metadata || object?.subscription_details?.metadata || object?.metadata || {};
}
export function membershipInvoiceSubscription(invoice) {
  return idOf(invoice?.parent?.subscription_details?.subscription) || idOf(invoice?.subscription);
}
export function membershipStatus(status) {
  return ({ canceled: 'cancelled', incomplete_expired: 'expired', trialing: 'incomplete' })[status]
    || (['incomplete', 'active', 'past_due', 'unpaid', 'paused'].includes(status) ? status : 'incomplete');
}
export function membershipFeePercent(amountCents) {
  return Number((totalApplicationFee(amountCents) * 100 / amountCents).toFixed(2));
}
export function membershipPublicView(row) {
  return {
    plan_name: row.plan_name, business_name: row.business_name, benefits: row.plan_benefits,
    amount_cents: row.amount_cents, currency: row.currency, interval: row.billing_interval,
    status: row.status, current_period_end: row.current_period_end, paid_through: row.paid_through,
    cancel_at_period_end: row.cancel_at_period_end, cancelled_at: row.cancelled_at,
    can_cancel: !TERMINAL.has(row.status),
  };
}

/** All prices, destinations and return paths come from server data. Customers
 * create a fresh payment agreement; no manual membership or saved card is used. */
export function createMembershipBillingService({ db, stripe, frontendUrl, now = () => new Date(), events = null }) {
  function provider() {
    if (!stripe) fail('Membership payments are unavailable. Please try again later.', 503);
    return stripe;
  }
  function origin() {
    const url = new URL(frontendUrl);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
      throw new Error('Membership return origin must use HTTPS');
    }
    return url.origin;
  }
  const manageUrl = token => `${origin()}/memberships/manage#${token}`;
  function validateId(id) { if (!UUID.test(id || '')) fail('Membership not found.', 404); }
  function validateToken(token) { if (!TOKEN.test(token || '')) fail('This membership link is invalid.', 404); }
  const getRow = async id => check(await db.from('membership_billing_enrolments').select('*').eq('id', id).maybeSingle());
  async function getPlan(id, ownerId) {
    validateId(id);
    let query = db.from('client_memberships').select('*').eq('id', id);
    if (ownerId) query = query.eq('beautician_id', ownerId);
    const plan = check(await query.maybeSingle());
    if (!plan) fail('Membership not found.', 404);
    return plan;
  }
  async function getArtist(id) {
    const artist = check(await db.from('beauticians')
      .select('id,business_name,booking_slug,stripe_account_id,stripe_onboarding_complete')
      .eq('id', id).maybeSingle());
    if (!artist) fail('Membership not found.', 404);
    return artist;
  }
  async function assertOwnerOpen(id) {
    const deletion = check(await db.from('account_deletions').select('id').eq('beautician_id', id).limit(1));
    if (deletion?.length) fail('This artist is no longer accepting membership payments.', 409);
  }
  function validPrice(plan) {
    return Number.isSafeInteger(plan.price_cents) && plan.price_cents >= 50 && plan.price_cents <= 1_000_000;
  }
  function paymentReady(artist) {
    if (!artist.stripe_account_id || !artist.stripe_onboarding_complete) fail('This artist needs to finish their payment setup.', 409);
  }
  async function save(row, fields) {
    const saved = check(await db.from('membership_billing_enrolments').update({ ...fields, updated_at: now().toISOString() })
      .eq('id', row.id).eq('beautician_id', row.beautician_id).select('*').single());
    if (!saved) throw new Error('Membership update was not recorded');
    return saved;
  }
  async function publicPlan(id) {
    const plan = await getPlan(id);
    if (!plan.is_active || !plan.billing_enabled || !validPrice(plan)) fail('This membership is not open for new signups.', 404);
    const artist = await getArtist(plan.beautician_id);
    await assertOwnerOpen(artist.id);
    paymentReady(artist);
    return { id: plan.id, name: plan.name, description: plan.description, benefits: plan.benefits,
      amount_cents: plan.price_cents, currency: 'gbp', interval: 'month', business_name: artist.business_name || 'Your artist' };
  }
  async function publishPlan(ownerId, id, enabled) {
    if (typeof enabled !== 'boolean') fail('Choose whether to accept new members.');
    const plan = await getPlan(id, ownerId);
    if (enabled) {
      provider(); paymentReady(await getArtist(ownerId));
      await assertOwnerOpen(ownerId);
      if (!plan.is_active || !validPrice(plan)) fail('Set an active plan with a monthly price between £0.50 and £10,000.');
    }
    check(await db.from('client_memberships').update({ billing_enabled: enabled }).eq('id', id).eq('beautician_id', ownerId));
    return { billing_enabled: enabled, signup_url: `${origin()}/memberships/${id}` };
  }
  async function listOwner(ownerId) {
    const rows = check(await db.from('membership_billing_enrolments').select('*').eq('beautician_id', ownerId).order('created_at', { ascending: false }));
    return { subscriptions: (rows || []).map(row => ({ ...membershipPublicView(row), id: row.id,
      membership_id: row.membership_id, name: row.purchaser_name, email: row.purchaser_email, started_at: row.consent_at })),
    signup_base_url: `${origin()}/memberships` };
  }
  function metadata(row) {
    return { florrie_kind: MEMBERSHIP_BILLING_KIND, florrie_membership_enrolment: row.id,
      florrie_membership_owner: row.beautician_id, florrie_membership_plan: row.membership_id };
  }
  async function checkout(planId, input) {
    provider(); validateId(planId); validateId(input.request_id); validateToken(input.management_token);
    const name = String(input.name || '').trim(); const email = normalEmail(input.email);
    if (!name || name.length > 160 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter your name and a valid email address.');
    if (input.accept_recurring !== true) fail('Agree to the monthly payment before continuing.');
    const hash = membershipTokenHash(input.management_token);
    let row = await getRow(input.request_id);
    if (row) {
      if (row.membership_id !== planId || row.management_token_hash !== hash || row.purchaser_email !== email
        || row.amount_cents !== input.agreed_amount_cents) fail('This checkout has changed. Start again with the current details.', 409);
      if (TERMINAL.has(row.status)) fail('This checkout has ended. Start a new checkout.', 409, 'membership_checkout_expired');
    } else {
      const plan = await getPlan(planId); const artist = await getArtist(plan.beautician_id);
      if (!plan.is_active || !plan.billing_enabled || !validPrice(plan)) fail('This plan is not open for new signups.', 409);
      if (input.agreed_amount_cents !== plan.price_cents) fail('The plan price changed. Reload the page before agreeing to it.', 409);
      paymentReady(artist);
      const acceptedAt = now();
      const result = await db.from('membership_billing_enrolments').insert({
        id: input.request_id, beautician_id: artist.id, membership_id: plan.id,
        purchaser_name: name, purchaser_email: email, management_token_hash: hash,
        consent_at: acceptedAt.toISOString(), plan_name: plan.name, plan_benefits: plan.benefits || [],
        business_name: artist.business_name || 'Your artist', amount_cents: plan.price_cents,
        stripe_account_id: artist.stripe_account_id, checkout_expires_at: new Date(acceptedAt.getTime() + 60 * 60_000).toISOString(),
      }).select('*').single();
      if (result.error?.code === '23505') {
        row = await getRow(input.request_id);
        if (!row || row.management_token_hash !== hash || row.membership_id !== planId || row.purchaser_email !== email || row.amount_cents !== input.agreed_amount_cents) {
          fail('We could not start another checkout with these details. Use your saved membership link, or recover it below.', 409, 'membership_recovery_required');
        }
      } else row = check(result);
    }
    if (row.stripe_subscription_id) return { url: manageUrl(input.management_token), completed: true };
    await assertOwnerOpen(row.beautician_id);
    if (!(await getPlan(row.membership_id)).billing_enabled) fail('This artist has closed new membership signups.', 409);
    if (row.stripe_checkout_id) {
      const session = await stripe.checkout.sessions.retrieve(row.stripe_checkout_id);
      if (session.status === 'complete') {
        await syncCheckout(row, session);
        return { url: manageUrl(input.management_token), completed: true };
      }
      if (session.status === 'expired') {
        await save(row, { status: 'expired' });
        fail('This checkout has ended. Start a new checkout.', 409, 'membership_checkout_expired');
      }
      return { url: session.url };
    }
    // Retrying a request after Stripe's idempotency retention could charge twice.
    // Keep uncertain attempts for review instead of creating another session.
    if (now().getTime() - new Date(row.consent_at).getTime() > 23 * 60 * 60_000) {
      fail('This payment setup needs a check by your artist. Please contact them before starting again.', 409);
    }
    if (!row.stripe_customer_id) {
      const customer = await stripe.customers.create({ name: row.purchaser_name, email: row.purchaser_email, metadata: metadata(row) },
        { idempotencyKey: `membership-customer:${row.id}` });
      row = await save(row, { stripe_customer_id: customer.id });
    }
    let session;
    try { session = await stripe.checkout.sessions.create({
      mode: 'subscription', customer: row.stripe_customer_id, payment_method_types: ['card'],
      line_items: [{ quantity: 1, price_data: { currency: 'gbp', unit_amount: row.amount_cents,
        recurring: { interval: 'month' }, product_data: { name: `${row.plan_name} · ${row.business_name}` } } }],
      subscription_data: { metadata: metadata(row), transfer_data: { destination: row.stripe_account_id },
        application_fee_percent: membershipFeePercent(row.amount_cents) },
      metadata: metadata(row), client_reference_id: row.id,
      expires_at: Math.floor(new Date(row.checkout_expires_at).getTime() / 1000),
      custom_text: { submit: { message: `£${(row.amount_cents / 100).toFixed(2)} each month until you cancel. Use your saved Florrie membership link to stop future renewals.` } },
      success_url: manageUrl(input.management_token), cancel_url: manageUrl(input.management_token),
    }, { idempotencyKey: `membership-checkout:${row.id}` }); }
    catch (error) {
      // Stripe returns a prior successful idempotent response before evaluating
      // expiry. This validation failure therefore proves no checkout was made.
      if (error.type === 'StripeInvalidRequestError' && error.param === 'expires_at'
        && new Date(row.checkout_expires_at).getTime() - now().getTime() < 30 * 60_000) {
        await save(row, { status: 'expired' });
        fail('This checkout has ended. Start a new checkout.', 409, 'membership_checkout_expired');
      }
      throw error;
    }
    await save(row, { stripe_checkout_id: session.id });
    return { url: session.url };
  }
  function verifySubscription(row, sub) {
    const meta = sub.metadata || {};
    if (meta.florrie_kind !== MEMBERSHIP_BILLING_KIND || meta.florrie_membership_enrolment !== row.id
      || meta.florrie_membership_owner !== row.beautician_id || meta.florrie_membership_plan !== row.membership_id
      || idOf(sub.transfer_data?.destination) !== row.stripe_account_id
      || (row.stripe_subscription_id && row.stripe_subscription_id !== sub.id)
      || (row.stripe_customer_id && row.stripe_customer_id !== idOf(sub.customer))) throw new Error('Membership provider ownership mismatch');
  }
  async function syncSubscription(row, sub, observedAt) {
    verifySubscription(row, sub);
    const rows = check(await db.rpc('sync_membership_billing_state', { p_id: row.id, p_observed_at: observedAt,
      p_snapshot: { subscription_id: sub.id, customer_id: idOf(sub.customer), stripe_account_id: row.stripe_account_id,
        beautician_id: row.beautician_id, status: membershipStatus(sub.status), current_period_end: iso(subscriptionPeriodEnd(sub)),
        cancel_at_period_end: sub.cancel_at_period_end === true, cancelled_at: sub.status === 'canceled' ? iso(sub.canceled_at) : null } }));
    if (!rows?.[0]) throw new Error('Membership state was not recorded');
    return rows[0];
  }
  async function recordInvoice(row, invoice, sub) {
    // Current invoice API versions use status; older versions also include paid.
    if (invoice.status !== 'paid' || invoice.paid === false) return;
    if (membershipInvoiceSubscription(invoice) !== sub.id || idOf(invoice.customer) !== idOf(sub.customer)
      || invoice.currency !== row.currency || !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid < 0
      || invoice.paid_out_of_band === true || Number(invoice.amount_paid_off_stripe) > 0) throw new Error('Membership invoice does not match its payment agreement');
    const lines = invoice.lines?.data || [];
    const periods = lines.filter(line => (line.type === 'subscription' || line.parent?.type === 'subscription_item_details')
      && line.proration !== true && line.parent?.subscription_item_details?.proration !== true)
      .map(line => line.period?.end).filter(value => Number.isSafeInteger(value) && value > 0);
    const periodEnd = periods.length ? Math.max(...periods)
      : idOf(sub.latest_invoice) === invoice.id ? subscriptionPeriodEnd(sub) : null;
    let paymentIntent = idOf(invoice.payment_intent);
    if (!paymentIntent && invoice.amount_paid > 0) {
      let payments = invoice.payments?.data?.filter(payment => payment.status === 'paid') || [];
      if (invoice.payments?.has_more || !payments.length) {
        payments = await listInvoicePayments({ invoice: invoice.id, status: 'paid' });
      }
      // This fixed-price card flow creates one payment per invoice. If someone
      // changes payment allocation in Stripe, keep the invoice retryable for
      // review instead of posting untraceable card income or losing refunds.
      if (payments.length !== 1 || payments[0].status !== 'paid' || idOf(payments[0].invoice) !== invoice.id
        || payments[0].currency !== invoice.currency || payments[0].amount_paid !== invoice.amount_paid
        || payments[0].payment?.type !== 'payment_intent') throw new Error('Membership invoice payment allocation needs review');
      paymentIntent = idOf(payments[0].payment.payment_intent);
      if (!paymentIntent) throw new Error('Membership invoice payment reference is missing');
    }
    check(await db.rpc('record_membership_billing_invoice', { p_id: row.id, p_invoice: {
      id: invoice.id, subscription_id: sub.id, payment_intent_id: paymentIntent, amount_cents: invoice.amount_paid,
      currency: invoice.currency, paid_at: iso(invoice.status_transitions?.paid_at) || iso(invoice.created), period_end: iso(periodEnd),
    } }));
  }
  async function listInvoicePayments(params) {
    const list = stripe.invoicePayments?.list
      ? query => stripe.invoicePayments.list(query)
      : query => stripe.rawRequest('GET', '/v1/invoice_payments', query, { apiVersion: '2025-03-31.basil' });
    return listProvider(list, params);
  }
  async function refreshSubscription(row, subscriptionId = row.stripe_subscription_id, invoiceId) {
    const observedAt = now().toISOString();
    const sub = await provider().subscriptions.retrieve(subscriptionId);
    let updated = await syncSubscription(row, sub, observedAt);
    const targetInvoice = invoiceId || idOf(sub.latest_invoice);
    let invoice;
    if (targetInvoice) {
      invoice = await stripe.invoices.retrieve(targetInvoice);
      await recordInvoice(updated, invoice, sub);
      updated = await getRow(row.id);
    }
    updated = await markChecked(updated, false);
    return { row: updated, invoice };
  }
  async function markChecked(row, pending) {
    const saved = check(await db.from('membership_billing_enrolments').update({ checked_at: now().toISOString(), reconcile_pending: pending })
      .eq('id', row.id).eq('beautician_id', row.beautician_id).select('*').single());
    if (!saved) throw new Error('Membership reconciliation checkpoint was not saved');
    return saved;
  }
  async function syncCheckout(row, session) {
    if (session.metadata?.florrie_kind !== MEMBERSHIP_BILLING_KIND || session.metadata.florrie_membership_enrolment !== row.id
      || session.metadata.florrie_membership_owner !== row.beautician_id
      || idOf(session.customer) !== row.stripe_customer_id || (row.stripe_checkout_id && row.stripe_checkout_id !== session.id)) {
      throw new Error('Membership checkout ownership mismatch');
    }
    if (!row.stripe_checkout_id) row = await save(row, { stripe_checkout_id: session.id });
    if (session.status === 'complete' && idOf(session.subscription)) return refreshSubscription(row, idOf(session.subscription));
    if (session.status === 'expired' && !row.stripe_subscription_id) row = await save(row, { status: 'expired' });
    return { row: await markChecked(row, false), session };
  }
  async function tokenRow(token) {
    validateToken(token);
    const row = check(await db.from('membership_billing_enrolments').select('*').eq('management_token_hash', membershipTokenHash(token)).maybeSingle());
    if (!row) fail('This membership link is invalid or has been replaced. Recover your link using your checkout email.', 404);
    return row;
  }
  async function refresh(row) {
    if (row.stripe_subscription_id) return refreshSubscription(row);
    if (row.stripe_checkout_id) return syncCheckout(row, await provider().checkout.sessions.retrieve(row.stripe_checkout_id));
    if (row.stripe_customer_id) {
      const sessions = await listProvider(params => provider().checkout.sessions.list(params), { customer: row.stripe_customer_id });
      if (sessions.length > 1) throw new Error('Membership has more than one checkout and needs review');
      if (sessions.length) return syncCheckout(row, sessions[0]);
    }
    if (row.status === 'checkout_pending' && new Date(row.checkout_expires_at) < now()
      && now() - new Date(row.updated_at || row.created_at) >= 120_000) {
      row = await save(row, { status: 'expired' });
    }
    row = await markChecked(row, false);
    return { row };
  }
  async function manage(token) {
    const result = await refresh(await tokenRow(token));
    const view = membershipPublicView(result.row);
    if (result.session?.status === 'open') view.checkout_url = result.session.url;
    if (result.invoice?.status === 'open' && /^https:\/\/(?:invoice|pay)\.stripe\.com\//.test(result.invoice.hosted_invoice_url || '')) {
      view.payment_url = result.invoice.hosted_invoice_url;
    }
    return view;
  }
  async function resume(token) {
    const row = await tokenRow(token);
    return checkout(row.membership_id, { request_id: row.id, management_token: token, name: row.purchaser_name,
      email: row.purchaser_email, agreed_amount_cents: row.amount_cents, accept_recurring: true });
  }
  async function cancelRow(row) {
    let result = await refresh(row); row = result.row;
    if (TERMINAL.has(row.status)) return membershipPublicView(row);
    if (!row.stripe_subscription_id) {
      if (!row.stripe_checkout_id) fail('Payment setup is still being confirmed. Try again before starting another checkout.', 409);
      try { await provider().checkout.sessions.expire(row.stripe_checkout_id); }
      catch (error) {
        // Checkout may have completed between the read and the expiry request.
        const latest = await refresh(row);
        if (!latest.row.stripe_subscription_id) throw error;
        return cancelRow(latest.row);
      }
      return membershipPublicView(await save(row, { status: 'expired' }));
    }
    const observedAt = now().toISOString();
    const sub = ['past_due', 'unpaid', 'incomplete', 'paused'].includes(row.status)
      ? await provider().subscriptions.cancel(row.stripe_subscription_id, { invoice_now: false, prorate: false }, { idempotencyKey: `membership-cancel-now:${row.id}` })
      : await provider().subscriptions.update(row.stripe_subscription_id, { cancel_at_period_end: true, proration_behavior: 'none' }, { idempotencyKey: `membership-cancel-period:${row.id}` });
    return membershipPublicView(await syncSubscription(row, sub, observedAt));
  }
  async function cancel(token) { return cancelRow(await tokenRow(token)); }
  async function cancelOwner(ownerId, id) {
    validateId(id);
    const row = await getRow(id);
    if (!row || row.beautician_id !== ownerId) fail('Membership not found.', 404);
    return cancelRow(row);
  }
  async function recover(planId, verifiedEmail) {
    validateId(planId);
    const rows = check(await db.from('membership_billing_enrolments').select('*').eq('membership_id', planId)
      .ilike('purchaser_email', exactEmailPattern(verifiedEmail)).order('created_at', { ascending: false }).limit(1));
    if (!rows?.[0]) fail('No membership found for this verified email.', 404);
    const token = randomBytes(32).toString('hex');
    await save(rows[0], { management_token_hash: membershipTokenHash(token) });
    return { url: manageUrl(token) };
  }
  async function ownerInventory(ownerId) {
    const rows = check(await db.from('membership_billing_enrolments')
      .select('id,beautician_id,membership_id,stripe_account_id,stripe_checkout_id,stripe_subscription_id,stripe_customer_id,status,created_at,updated_at')
      .eq('beautician_id', ownerId).order('created_at')) || [];
    if (rows.length >= 1000) throw new Error('Membership provider inventory needs a paginated review');
    return rows;
  }
  async function ownerExport(ownerId) {
    const memberships = check(await db.from('membership_billing_enrolments')
      .select('id,membership_id,purchaser_name,purchaser_email,consent_at,consent_version,plan_name,plan_benefits,business_name,amount_cents,currency,billing_interval,status,current_period_end,paid_through,cancel_at_period_end,cancelled_at,created_at')
      .eq('beautician_id', ownerId).order('created_at')) || [];
    const invoices = check(await db.from('membership_billing_invoices').select('enrolment_id,amount_cents,refunded_cents,currency,paid_at,period_end,transaction_id')
      .eq('beautician_id', ownerId).order('paid_at')) || [];
    return { memberships, invoices };
  }
  async function listProvider(method, params) {
    const all = []; let after;
    for (let page = 0; page < 20; page++) {
      const response = await method({ ...params, limit: 100, ...(after ? { starting_after: after } : {}) });
      all.push(...response.data);
      if (!response.has_more) return all;
      after = response.data.at(-1)?.id;
      if (!after) throw new Error('Membership provider inventory is incomplete');
    }
    throw new Error('Membership provider inventory needs another cleanup pass');
  }
  /** Persist ownerInventory in the encrypted account-deletion snapshot before
   * invoking this helper. It can safely verify/cancel from that snapshot after
   * a previous successful cleanup removed the live rows. */
  async function cancelOwnerImmediately(ownerId, inventory = []) {
    check(await db.from('client_memberships').update({ billing_enabled: false }).eq('beautician_id', ownerId));
    const live = await ownerInventory(ownerId);
    const rows = [...new Map([...inventory, ...live].map(row => [row.id, row])).values()];
    if (rows.length) provider();
    let cancelled = 0;
    for (const row of rows) {
      if (row.beautician_id !== ownerId) throw new Error('Membership cleanup owner mismatch');
      const liveRow = live.find(item => item.id === row.id);
      // A checkout request that passed the owner gate can still be in flight.
      // Wait for its bounded provider calls before asserting a clean inventory.
      if (row.status === 'checkout_pending' && now().getTime() - new Date(row.updated_at || row.created_at).getTime() < 120_000) {
        throw new Error('Membership checkout is settling; cleanup will retry');
      }
      const subscriptions = new Map();
      if (row.stripe_subscription_id) {
        const sub = await stripe.subscriptions.retrieve(row.stripe_subscription_id);
        subscriptions.set(sub.id, sub);
      }
      if (row.stripe_customer_id) {
        const sessions = await listProvider(params => stripe.checkout.sessions.list(params), { customer: row.stripe_customer_id });
        for (let session of sessions) {
          if (session.metadata?.florrie_kind !== MEMBERSHIP_BILLING_KIND || session.metadata.florrie_membership_enrolment !== row.id
            || session.metadata.florrie_membership_owner !== ownerId || idOf(session.customer) !== row.stripe_customer_id) {
            throw new Error('Membership checkout cleanup ownership mismatch');
          }
          if (session.status === 'open') {
            try { session = await stripe.checkout.sessions.expire(session.id); }
            catch { session = await stripe.checkout.sessions.retrieve(session.id); }
            if (session.status === 'open') throw new Error('Membership checkout expiry was not confirmed');
          }
          if (idOf(session.subscription) && !subscriptions.has(idOf(session.subscription))) {
            const sub = await stripe.subscriptions.retrieve(idOf(session.subscription)); subscriptions.set(sub.id, sub);
          }
        }
        const discovered = await listProvider(params => stripe.subscriptions.list(params), { customer: row.stripe_customer_id, status: 'all' });
        for (const sub of discovered) subscriptions.set(sub.id, sub);
      }
      for (let sub of subscriptions.values()) {
        verifySubscription(row, sub);
        const observedAt = now().toISOString();
        if (sub.status !== 'canceled') sub = await stripe.subscriptions.cancel(sub.id,
          { invoice_now: false, prorate: false }, { idempotencyKey: `membership-owner-cleanup:${sub.id}` });
        if (sub.status !== 'canceled') throw new Error('Membership cancellation was not confirmed');
        verifySubscription(row, sub);
        if (liveRow) await syncSubscription(row, sub, observedAt);
        cancelled++;
      }
      if (liveRow && !subscriptions.size && !TERMINAL.has(row.status)) await save(row, { status: 'expired' });
    }
    const remaining = (await ownerInventory(ownerId)).filter(row => !TERMINAL.has(row.status));
    if (remaining.length) throw new Error('Membership cleanup remains incomplete');
    return { cancelled, reviewed: rows.length };
  }
  async function process() {
    if (!stripe) return { checked: 0, errors: 0 };
    const due = new Date(now().getTime() - 30 * 60_000).toISOString();
    const rows = check(await db.from('membership_billing_enrolments').select('*')
      .or('status.not.in.(cancelled,expired),reconcile_pending.eq.true')
      .or(`checked_at.is.null,checked_at.lt.${due}`)
      .order('checked_at', { ascending: true, nullsFirst: true }).limit(25));
    let errors = 0;
    for (let i = 0; i < (rows || []).length; i += 3) {
      await Promise.all(rows.slice(i, i + 3).map(async row => {
        try { await refresh(row); }
        catch {
          errors++;
          // Do not stamp updated_at: it measures checkout work for the account
          // deletion race guard, not routine worker attempts.
          await markChecked(row, true).catch(() => {});
        }
      }));
    }
    if (errors) throw new Error(`${errors} membership reconciliations need retry`);
    return { checked: rows?.length || 0, errors: 0 };
  }
  /** Caller must derive email from requireBookingIdentity, never typed input. */
  async function findVerifiedBillingMembership({ beauticianId, email }) {
    const rows = check(await db.from('membership_billing_enrolments').select('membership_id,plan_name,plan_benefits,amount_cents')
      .eq('beautician_id', beauticianId).ilike('purchaser_email', exactEmailPattern(email)).eq('status', 'active')
      .gt('paid_through', now().toISOString()).order('created_at', { ascending: false }).limit(1));
    const row = rows?.[0];
    return row ? { id: row.membership_id, name: row.plan_name, benefits: row.plan_benefits, price_cents: row.amount_cents } : null;
  }
  async function handleEvent(event) {
    const object = event?.data?.object;
    if (event?.type === 'charge.refunded') return handleRefundEvent(event);
    if (event?.type === 'account.application.deauthorized' && event.account) {
      const artist = check(await db.from('beauticians').select('id').eq('stripe_account_id', event.account).maybeSingle());
      if (!artist) return false;
      const safeEvent = { id: event.id, type: event.type, account: event.account, created: event.created };
      const claim = events ? await events.claim(safeEvent) : null;
      if (claim?.duplicate) return true;
      try {
        await cancelOwnerImmediately(artist.id);
        check(await db.from('beauticians').update({ stripe_account_id: null, stripe_onboarding_complete: false })
          .eq('id', artist.id).eq('stripe_account_id', event.account));
        if (events) await events.complete(safeEvent, claim);
      } catch (error) {
        if (events) await events.release(safeEvent, claim);
        throw error;
      }
      return true;
    }
    if (!object || !/^(checkout\.session\.|customer\.subscription\.|invoice\.)/.test(event.type || '')) return false;
    const meta = membershipMetadata(object);
    const tagged = meta.florrie_kind === MEMBERSHIP_BILLING_KIND;
    let row;
    if (tagged) {
      if (!UUID.test(meta.florrie_membership_enrolment || '')) throw new Error('Membership event has no valid enrolment');
      row = await getRow(meta.florrie_membership_enrolment);
      if (!row) throw new Error('Membership event has no saved agreement');
    } else if (event.type.startsWith('invoice.') || event.type.startsWith('customer.subscription.')) {
      const subId = event.type.startsWith('invoice.') ? membershipInvoiceSubscription(object) : object.id;
      if (!subId) return false;
      row = check(await db.from('membership_billing_enrolments').select('*').eq('stripe_subscription_id', subId).maybeSingle());
      if (!row) return false;
    } else return false;
    // Destination charges are platform objects. A connected-account event with
    // copied metadata must never bind a different provider object to this row.
    if (event.account) throw new Error('Membership event came from the wrong Stripe account');
    // Stripe Checkout objects include the secret-bearing return URLs. The
    // durable claim needs only an event ID and diagnostic object reference.
    const claimEvent = { id: event.id, type: event.type, created: event.created,
      data: { object: { id: object.id, object: object.object } } };
    const claim = events ? await events.claim(claimEvent) : null;
    if (claim?.duplicate) return true;
    try {
      if (event.type.startsWith('checkout.session.')) {
        await syncCheckout(row, await provider().checkout.sessions.retrieve(object.id));
      } else if (event.type.startsWith('customer.subscription.')) {
        await refreshSubscription(row, object.id);
      } else {
        const subId = membershipInvoiceSubscription(object);
        if (!subId) throw new Error('Membership invoice is missing its subscription');
        await refreshSubscription(row, subId, object.id);
      }
      if (events) await events.complete(claimEvent, claim);
    } catch (error) {
      if (events) await events.release(claimEvent, claim);
      throw error;
    }
    return true;
  }
  async function handleRefundEvent(event) {
    if (event.account || !event.data?.object?.id) return false;
    const charge = await provider().charges.retrieve(event.data.object.id);
    const pi = idOf(charge.payment_intent);
    if (!pi) return false;
    const receipt = check(await db.from('membership_billing_invoices').select('enrolment_id,stripe_invoice_id')
      .eq('stripe_payment_intent_id', pi).maybeSingle());
    let invoiceId = receipt?.stripe_invoice_id || idOf(charge.invoice);
    if (!invoiceId) {
      const payments = await listInvoicePayments({ payment: { type: 'payment_intent', payment_intent: pi }, status: 'paid' });
      if (payments.length !== 1) return false;
      invoiceId = idOf(payments[0].invoice);
    }
    if (!invoiceId) return false;
    const paidInvoice = await stripe.invoices.retrieve(invoiceId);
    const meta = membershipMetadata(paidInvoice); const subId = membershipInvoiceSubscription(paidInvoice);
    let row = receipt ? await getRow(receipt.enrolment_id) : null;
    if (!row && meta.florrie_kind === MEMBERSHIP_BILLING_KIND) row = await getRow(meta.florrie_membership_enrolment);
    if (!row && subId) row = check(await db.from('membership_billing_enrolments').select('*').eq('stripe_subscription_id', subId).maybeSingle());
    if (!row) return false;
    const safeEvent = { id: event.id, type: event.type, created: event.created, data: { object: { id: charge.id } } };
    const claim = events ? await events.claim(safeEvent) : null;
    if (claim?.duplicate) return true;
    try {
      // Stripe can deliver the refund first. Commit the canonical invoice
      // receipt before its negative delta so the same money has one owner.
      await refreshSubscription(row, subId, invoiceId);
      const refundDates = (charge.refunds?.data || []).map(refund => refund.created).filter(Number.isSafeInteger);
      const refundedAt = refundDates.length ? iso(Math.max(...refundDates)) : iso(event.created);
      if (!refundedAt || !Number.isSafeInteger(charge.amount_refunded)) throw new Error('Membership refund data is incomplete');
      check(await db.rpc('record_membership_billing_refund', { p_id: row.id, p_invoice_id: invoiceId,
        p_payment_intent_id: pi, p_charge_id: charge.id, p_total_cents: charge.amount_refunded, p_refunded_at: refundedAt }));
      if (events) await events.complete(safeEvent, claim);
    } catch (error) {
      if (events) await events.release(safeEvent, claim);
      throw error;
    }
    return true;
  }
  return { publicPlan, publishPlan, listOwner, checkout, manage, resume, cancel, cancelOwner, recover, handleEvent,
    findVerifiedBillingMembership, ownerInventory, ownerExport, cancelOwnerImmediately, process };
}
