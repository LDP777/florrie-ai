/**
 * Dunning: what happens when the salon's own Florrie payment fails.
 *
 * Until September 2026 neither Stripe webhook handled invoice.payment_failed
 * or invoice.paid. A declined renewal produced nothing at all: no email to
 * the owner, no banner, no Sentry. The subscription drifted to 'past_due' via
 * customer.subscription.updated (when that write did not fail on the CHECK
 * constraint, see lib/subscription-status.js), the diary locked, and the
 * first the owner heard of it was clients saying the booking page was down.
 *
 * ONE handler, called from BOTH webhook routes. /api/stripe/webhook and
 * /api/billing/webhook are both mounted in index.js and both dedupe on the
 * stripe_events table, so whichever one Stripe hits first processes the event
 * and the other skips it as a duplicate. If only one of them knew about
 * invoice events, an event landing on the other would be recorded and
 * silently dropped. Sharing the function is what stops that.
 *
 * payment_failed_at is a NEW column (migration 20260902_backend027). The
 * migrations are applied by hand, so the code must work whether or not the
 * column exists yet: the status update and the marker update are two separate
 * writes for failures; recovery writes both atomically with a status-only
 * fallback when the marker column is absent.
 */
import * as Sentry from '@sentry/node';
import Stripe from 'stripe';
import { supabase } from '../config.js';
import logger from '../lib/logger.js';
import { internalStatusFor, isCardlessDraft } from '../lib/subscription-status.js';
import { isMissingColumnError } from '../lib/junk-classifier.js';
import { prepareInvoicePaymentFailure, deliverBillingNotice } from './billing-notices.js';

export const BILLING_PAGE_PATH = '/pricing';
export const GRACE_DAYS = 7;
const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 1 }) : null;

function idOf(ref) {
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id || null;
}

/**
 * Find the beautician an invoice belongs to. Stripe copies the subscription's
 * metadata onto the invoice (subscription_details.metadata, or
 * parent.subscription_details.metadata on newer API versions), so the
 * beautician_id is usually right there. Failing that, match on the
 * subscription id, then on the customer id.
 *
 * Every read reports its error: a missing column here resolves with
 * { data: null, error } and must not be mistaken for "no such salon".
 */
export async function findBeauticianForInvoice(invoice, { strict = false } = {}) {
  const metaId = invoice?.subscription_details?.metadata?.beautician_id
    || invoice?.parent?.subscription_details?.metadata?.beautician_id
    || invoice?.metadata?.beautician_id
    || null;
  const subscriptionId = idOf(invoice?.subscription) || idOf(invoice?.parent?.subscription_details?.subscription);
  const customerId = idOf(invoice?.customer);

  const lookups = [];
  if (metaId) lookups.push(['id', metaId]);
  if (subscriptionId) lookups.push(['subscription_stripe_id', subscriptionId]);
  if (customerId) lookups.push(['stripe_customer_id', customerId]);

  for (const [column, value] of lookups) {
    const { data, error } = await supabase
      .from('beauticians')
      .select('id, email, first_name, business_name, subscription_status, subscription_plan, subscription_stripe_id, stripe_customer_id')
      .eq(column, value)
      .maybeSingle();
    if (error) {
      logger.error({ err: error, column, value, invoiceId: invoice?.id }, 'dunning: beautician lookup failed');
      if (strict) throw error;
      continue;
    }
    if (data) {
      if ((customerId && data.stripe_customer_id !== customerId)
        || (subscriptionId && data.subscription_stripe_id !== subscriptionId)) {
        logger.info({ beauticianId: data.id, invoiceId: invoice?.id }, 'dunning: invoice is not for the current billing connection');
        return null;
      }
      return data;
    }
  }
  return null;
}

async function writeStatus(beauticianId, stripeStatus, invoiceId, eventType) {
  const status = internalStatusFor(stripeStatus);
  const { error } = await supabase
    .from('beauticians')
    .update({ subscription_status: status })
    .eq('id', beauticianId);
  if (error) {
    logger.error({ err: error, beauticianId, status, invoiceId, eventType }, 'dunning: subscription_status update failed');
    Sentry.captureException(error, {
      tags: { area: 'billing', check: 'subscription_status_write' },
      extra: { beauticianId, status, invoiceId, eventType },
    });
    return { ok: false, status };
  }
  return { ok: true, status };
}

/**
 * The marker write is separate from the status write on purpose. PostgREST
 * rejects a whole UPDATE when one column in it is unknown, so bundling
 * payment_failed_at into the status update would mean an unapplied migration
 * silently blocks the status change, which is the exact class of failure this
 * file exists to end.
 */
async function writeMarker(beauticianId, value, eventType) {
  let query = supabase
    .from('beauticians')
    .update({ payment_failed_at: value })
    .eq('id', beauticianId);
  // Webhook and email retries must not restart the seven-day grace period.
  if (value !== null) query = query.is('payment_failed_at', null);
  const { error } = await query;
  if (!error) return { written: true };
  if (isMissingColumnError(error)) {
    logger.warn({ beauticianId, eventType }, 'dunning: beauticians.payment_failed_at is missing, skipping the marker (apply migration 20260902_backend027)');
    return { written: false, missing: true };
  }
  logger.error({ err: error, beauticianId, eventType }, 'dunning: payment_failed_at update failed');
  Sentry.captureException(error, {
    tags: { area: 'billing', check: 'payment_failed_at_write' },
    extra: { beauticianId, eventType },
  });
  return { written: false, missing: false };
}

/**
 * invoice.payment_failed
 * Marks the salon past_due, stamps payment_failed_at (if the column exists),
 * emails the owner, and tells Sentry so the failure count is visible.
 */
export async function handleInvoicePaymentFailed(invoice, { eventType = 'invoice.payment_failed', strict = false, occurredAt } = {}) {
  const beautician = await findBeauticianForInvoice(invoice, { strict });
  if (!beautician) {
    logger.warn({ invoiceId: invoice?.id, customer: idOf(invoice?.customer) }, 'dunning: payment failed for an invoice with no matching beautician');
    return { handled: false, reason: 'no_beautician' };
  }

  // Check current Stripe state before queuing or changing access. A late
  // failure for an already-paid invoice must not put the salon back in dunning.
  const notice = await prepareInvoicePaymentFailure(beautician.id, invoice, { occurredAt });
  if (!notice) return { handled: false, reason: 'invoice_changed' };

  const statusResult = await writeStatus(beautician.id, 'past_due', invoice?.id, eventType);
  if (strict && !statusResult.ok) throw new Error('Subscription status write failed');
  const marker = await writeMarker(beautician.id, notice.effective_at, eventType);
  if (strict && !marker.written && !marker.missing) throw new Error('Subscription failure marker write failed');

  Sentry.captureMessage('Florrie subscription payment failed', {
    level: 'warning',
    tags: { area: 'billing', check: 'invoice_payment_failed' },
    extra: {
      beauticianId: beautician.id,
      invoiceId: invoice?.id || null,
      attemptCount: invoice?.attempt_count ?? null,
      amountDue: invoice?.amount_due ?? null,
      statusWritten: statusResult.ok,
      markerWritten: marker.written,
    },
  });

  // Provider failures remain retryable in both the webhook and durable queue.
  const emailed = !!(await deliverBillingNotice(notice)).sent;
  logger.warn({ beauticianId: beautician.id, invoiceId: invoice?.id, emailed, marker }, 'dunning: subscription payment failed');
  return { handled: true, beauticianId: beautician.id, status: statusResult.status, statusWritten: statusResult.ok, marker, emailed };
}

/**
 * invoice.paid / invoice.payment_succeeded
 * Confirm the latest invoice is paid and the subscription is still active
 * before clearing the failure marker and restoring access.
 */
export async function handleInvoicePaid(invoice, { eventType = 'invoice.paid', strict = false } = {}) {
  const beautician = await findBeauticianForInvoice(invoice, { strict });
  if (!beautician) {
    logger.warn({ invoiceId: invoice?.id, customer: idOf(invoice?.customer) }, 'dunning: invoice paid for an invoice with no matching beautician');
    return { handled: false, reason: 'no_beautician' };
  }

  // Webhooks can arrive out of order. A paid invoice from a previous cycle
  // must not clear a newer failure or reopen a cancelled subscription.
  if (!stripe || !invoice?.id || !beautician.subscription_stripe_id) throw new Error('Could not verify subscription recovery');
  const [currentInvoice, subscription] = await Promise.all([
    stripe.invoices.retrieve(invoice.id),
    stripe.subscriptions.retrieve(beautician.subscription_stripe_id),
  ]);
  const invoiceSubscription = idOf(currentInvoice?.subscription) || idOf(currentInvoice?.parent?.subscription_details?.subscription);
  if (currentInvoice?.id !== invoice.id || invoiceSubscription !== beautician.subscription_stripe_id
    || idOf(currentInvoice?.customer) !== beautician.stripe_customer_id
    || subscription?.id !== beautician.subscription_stripe_id || idOf(subscription?.customer) !== beautician.stripe_customer_id) {
    throw new Error('Subscription recovery ownership could not be verified');
  }
  if (!['active', 'trialing'].includes(subscription.status) || isCardlessDraft(subscription)
    || idOf(subscription.latest_invoice) !== currentInvoice.id
    || currentInvoice.status !== 'paid' || currentInvoice.paid !== true || currentInvoice.amount_remaining !== 0) {
    return { handled: false, reason: 'subscription_not_recovered' };
  }

  // Clear status and grace together, only while the same billing connection
  // and local state are still on file. An in-flight cancellation wins.
  const recover = patch => supabase.from('beauticians').update(patch)
    .eq('id', beautician.id).eq('subscription_stripe_id', beautician.subscription_stripe_id)
    .eq('stripe_customer_id', beautician.stripe_customer_id)
    .eq('subscription_status', beautician.subscription_status).select('id');
  let result = await recover({ subscription_status: 'active', payment_failed_at: null });
  let marker = { written: true };
  if (isMissingColumnError(result.error)) {
    result = await recover({ subscription_status: 'active' });
    marker = { written: false, missing: true };
    logger.warn({ beauticianId: beautician.id, eventType }, 'dunning: beauticians.payment_failed_at is missing, skipping the marker (apply migration 20260902_backend027)');
  }
  if (result.error) throw new Error('Subscription recovery could not be saved');
  if (!result.data?.length) return { handled: false, reason: 'billing_state_changed' };

  logger.info({ beauticianId: beautician.id, invoiceId: invoice?.id, marker }, 'dunning: subscription invoice paid');
  return { handled: true, beauticianId: beautician.id, status: 'active', statusWritten: true, marker };
}

export const DUNNING_EVENT_TYPES = ['invoice.payment_failed', 'invoice.paid', 'invoice.payment_succeeded'];

/**
 * Route an invoice event to its handler. Returns null for anything that is
 * not a dunning event so the caller's switch can carry on.
 */
export async function handleDunningEvent(event, options = {}) {
  const invoice = event?.data?.object;
  switch (event?.type) {
    case 'invoice.payment_failed':
      return handleInvoicePaymentFailed(invoice, { ...options, eventType: event.type, occurredAt: event.created });
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      return handleInvoicePaid(invoice, { ...options, eventType: event.type });
    default:
      return null;
  }
}
