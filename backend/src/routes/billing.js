import { billingAppUrl } from '../lib/billing-app-url.js';
import { artistCheckout, abandonArtistCheckout } from '../services/artist-checkout.js';
import { discardDeletedAccountEvent } from '../services/deleted-account-events.js';
import { Router } from 'express';
import Stripe from 'stripe';
import * as Sentry from '@sentry/node';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import logger from '../lib/logger.js';
import { verifyWebhook } from '../lib/stripe-webhook-secret.js';
import { handleMembershipBillingEvent } from './membership-billing.js';
import { internalStatusFor, isCardlessDraft } from '../lib/subscription-status.js';
import { teamSeatQuantity } from '../lib/team-seats.js';
import { handleDunningEvent } from '../services/dunning.js';
import { claimBillingEvent, completeBillingEvent, releaseBillingEvent } from '../services/billing-webhook-events.js';
import { notifySubscriptionBilling } from '../services/billing-notices.js';
import { subscriptionPeriodEnd } from '../lib/stripe-billing-period.js';

const router = Router();

export async function createBillingCustomer(owner) {
  // Only immutable fields belong to a create operation that may be replayed.
  const customer = await stripe.customers.create({ metadata: { beautician_id: owner.id } },
    { idempotencyKey: `billing:${owner.id}:customer` });
  await stripe.customers.update(customer.id, {
    email: owner.email,
    metadata: { business_name: owner.business_name || '' },
  });
  return customer;
}

function needsPaymentRecovery(owner, sub) {
  return owner.subscription_status === 'past_due' || ['past_due', 'unpaid', 'paused'].includes(sub.status);
}

/**
 * Save a freshly created Stripe customer id on the beautician row and READ
 * the result. Both checkout paths below used to fire this update and look
 * away. When it failed the customer still existed in Stripe, so the checkout
 * carried on and nobody noticed; the next checkout then created a SECOND
 * Stripe customer, and the monthly overage invoice items (services/
 * whatsapp-metering.js) attached to whichever one the row named, which could
 * be the orphan with no subscription to ride on. The checkout URL is still
 * returned when this fails, because the customer is real; the failure is
 * shouted so it is fixed before the next month's overage goes astray.
 */
async function persistStripeCustomerId(beauticianId, stripeCustomerId, where) {
  const { error } = await supabase
    .from('beauticians')
    .update({ stripe_customer_id: stripeCustomerId })
    .eq('id', beauticianId);
  if (error) {
    logger.error({ err: error, beauticianId, stripeCustomerId, where }, 'stripe_customer_id was created in Stripe but could not be saved on the beautician');
  }
  return { error: error || null };
}

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;

// Price IDs for each plan — set these in .env
// Monthly and annual variants (annual = 10 months, i.e. 2 months free)
// Price IDs — set these in .env when Stripe products are created
const PRICE_IDS = {
  florrie: process.env.STRIPE_PRICE_FLORRIE || '',
  florrie_team: process.env.STRIPE_PRICE_FLORRIE_TEAM || '',
  florrie_annual: process.env.STRIPE_PRICE_FLORRIE_ANNUAL || '',
  florrie_team_annual: process.env.STRIPE_PRICE_FLORRIE_TEAM_ANNUAL || '',
};

const APP_URL = billingAppUrl();

/**
 * Why a plan could not be sold, said to the right person.
 *
 * "Invalid plan selected" was returned both for a plan name that does not
 * exist AND for a server with no STRIPE_PRICE_* set, and the app showed it
 * verbatim on the expired-trial screen: a locked-out customer told she had
 * picked a bad plan, with no way to pay. A missing price id is our problem,
 * and the copy says so.
 */
function planProblem(plan, interval) {
  const priceKey = interval === 'annual' ? `${plan}_annual` : plan;
  if (!plan || !Object.prototype.hasOwnProperty.call(PRICE_IDS, priceKey)) {
    return { status: 400, error: 'Invalid plan selected', priceKey };
  }
  if (!PRICE_IDS[priceKey]) {
    logger.error({ plan, interval, priceKey }, `Stripe price id for ${priceKey} is not set (STRIPE_PRICE_*). Nobody can subscribe to this plan until it is.`);
    return { status: 503, error: 'Billing is not switched on for this plan yet. Email hello@florrie.ai and we will sort it straight away.', priceKey };
  }
  return { status: 0, error: null, priceKey };
}

/**
 * The subscription this account already has, if it has one that counts.
 * Creating a second one is how "Add team features" charged £29 + £44.
 * @returns {Promise<object|null>} the Stripe subscription, or null
 */
export async function liveSubscriptionFor(beautician) {
  const id = beautician?.subscription_stripe_id;
  try {
    if (!id) {
      if (beautician?.subscription_status === 'past_due' ||
          (beautician?.subscription_status === 'active' && PAID_PLANS.includes(beautician.subscription_plan))) {
        throw new Error('Missing subscription ID for existing billing');
      }
      return null;
    }
    const sub = await stripe.subscriptions.retrieve(id);
    // An incomplete first payment is still a card form, not a failed renewal.
    if (sub.status === 'incomplete' && beautician.subscription_status !== 'past_due') return null;
    if (['canceled', 'incomplete_expired'].includes(sub.status)) {
      if (beautician.subscription_status === 'past_due') throw new Error('Conflicting renewal status');
      return null;
    }
    return sub;
  } catch (err) {
    logger.warn({ err, subscriptionId: id }, 'Could not verify the existing subscription; refusing to create another');
    const error = new Error('We could not check your current subscription. Please try again.');
    error.code = 'subscription_lookup_unavailable';
    throw error;
  }
}

/**
 * Move an existing subscription onto a different price instead of opening a
 * second one. Proration is Stripe's default; the customer pays the difference.
 */
async function switchPlan(sub, priceId, metadata, quantity = 1) {
  const item = sub.items?.data?.[0];
  return stripe.subscriptions.update(sub.id, {
    items: [{ id: item.id, price: priceId, quantity }],
    metadata,
    proration_behavior: 'create_prorations',
  });
}

/**
 * A paid subscription can reach Stripe before its webhook reaches our row.
 * Verify the customer's complete inventory before offering another checkout.
 * Return only first-payment drafts owned by this artist for the card form.
 */
export async function checkoutDraftsFor(customer, ownerId) {
  const drafts = [];
  let startingAfter;
  try {
    for (;;) {
      const page = await stripe.subscriptions.list({
        customer, status: 'all', limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const sub of page.data) {
        if (['canceled', 'incomplete_expired'].includes(sub.status)) continue;
        if (sub.metadata?.beautician_id === ownerId && (sub.status === 'incomplete' || isCardlessDraft(sub))) {
          drafts.push(sub);
          continue;
        }
        throw new Error('Existing customer subscription awaiting reconciliation');
      }
      if (!page.has_more) return drafts;
      const lastId = page.data.at(-1)?.id;
      if (!lastId || lastId === startingAfter) throw new Error('Incomplete customer subscription inventory');
      startingAfter = lastId;
    }
  } catch (err) {
    logger.warn({ err, ownerId }, 'Could not clear customer for a new subscription');
    const error = new Error('We are checking your existing billing. Please try again shortly.');
    error.code = 'subscription_lookup_unavailable';
    throw error;
  }
}

/**
 * WHERE THE PLAN NAME LIVES.
 *
 * A Stripe subscription is the only record of which plan somebody bought, and
 * it carries that name in metadata. This file wrote it under `plan`. The
 * webhook in routes/stripe.js read `plan_id`, got undefined every single time,
 * and fell back to `subscription_plan: 'florrie'`. So a Team subscriber was
 * downgraded out of /team, /rota, /locations and /staff-performance the next
 * time Stripe sent customer.subscription.updated, which it does for renewals,
 * card updates and trial endings. Nobody typed a downgrade. It just happened.
 *
 * The key is now a constant that both the writer and the reader import, and
 * the reader below refuses to guess. If the plan cannot be read, the webhook
 * leaves subscription_plan alone and shouts, because "I do not know what they
 * bought" must never resolve to "the cheaper one".
 */
export const PLAN_METADATA_KEY = 'plan';

/** Plan ids that may be written to beauticians.subscription_plan by billing. */
export const PAID_PLANS = ['florrie', 'florrie_team'];

/** Trial length for a fresh account, matching TIERS.trial.trial_days. */
export const TRIAL_DAYS = 14;

/**
 * The metadata blob that goes on both the Checkout Session and the
 * Subscription. One builder, so the two can never disagree.
 */
export function subscriptionMetadata({ beauticianId, plan, interval }) {
  return {
    beautician_id: beauticianId,
    [PLAN_METADATA_KEY]: plan,
    interval: interval || 'monthly',
  };
}

/**
 * Read the plan a subscription was sold under.
 *
 * @param {object} metadata subscription.metadata straight off the Stripe event
 * @returns {{plan: string|null, problem: string|null, found: string|null}}
 *   plan is non-null ONLY when the metadata names a plan we recognise.
 *   problem names what went wrong so the caller can log it loudly.
 */
export function readPlanFromMetadata(metadata) {
  const canonical = metadata?.[PLAN_METADATA_KEY];
  // plan_id is not a key this codebase has ever written. Accepting it costs
  // nothing and covers a subscription hand-made in the Stripe dashboard, but
  // it is still reported as drift rather than treated as normal.
  const legacy = metadata?.plan_id;
  const found = canonical ?? legacy ?? null;

  if (found == null || String(found).trim() === '') {
    return { plan: null, problem: 'missing', found: null };
  }
  const plan = String(found).trim();
  if (!PAID_PLANS.includes(plan)) {
    return { plan: null, problem: 'unknown_plan', found: plan };
  }
  if (canonical == null) {
    return { plan, problem: 'legacy_key', found: plan };
  }
  return { plan, problem: null, found: plan };
}

/**
 * Whole days left on this account's free trial.
 *
 * Upgrading early must never be a punishment. Tapping "upgrade" on day 3 of a
 * 14 day trial used to create a subscription with no trial at all, taking £29
 * on the spot and throwing away the 11 days already promised. Whatever is left
 * of trial_ends_at carries over, rounded UP so a part day is never confiscated.
 *
 * Returns 0 for an account that is already paying, has no trial recorded, or
 * whose trial has run out. 0 means "charge now", which is correct in all three.
 *
 * @param {object} beautician row with subscription_plan and trial_ends_at
 * @param {Date} [now]
 * @returns {number} 0..TRIAL_DAYS
 */
export function remainingTrialDays(beautician, now = new Date()) {
  if (!beautician) return 0;
  // Somebody on a live paid subscription is not on a trial, whatever the date
  // column says.
  const plan = beautician.subscription_plan;
  if (PAID_PLANS.includes(plan) && beautician.subscription_status === 'active') return 0;

  const endsAt = beautician.trial_ends_at ? new Date(beautician.trial_ends_at) : null;
  if (!endsAt || Number.isNaN(endsAt.getTime())) return 0;

  const msLeft = endsAt.getTime() - now.getTime();
  if (msLeft <= 0) return 0;
  return Math.min(TRIAL_DAYS, Math.ceil(msLeft / 86400000));
}

/**
 * POST /api/billing/create-checkout
 * Creates a Stripe Checkout Session for the given plan.
 */
router.post('/create-checkout', requireAuth, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Billing is not configured yet. Please contact support.' });
    }

    const { plan, interval, embedded, trial } = req.body;
    // Support both monthly and annual: plan='florrie', interval='annual' → key='florrie_annual'
    const problem = planProblem(plan, interval);
    if (problem.status) return res.status(problem.status).json({ error: problem.error });
    const { priceKey } = problem;

    const beautician = req.beautician;
    let stripeCustomerId = beautician.stripe_customer_id;

    // Already subscribed: change the plan on the subscription that exists, or
    // send her to the portal if it is the same one. Never a second checkout.
    const live = await liveSubscriptionFor(beautician);
    if (live) {
      const currentPrice = live.items?.data?.[0]?.price?.id;
      if (needsPaymentRecovery(beautician, live) || currentPrice === PRICE_IDS[priceKey]) {
        const portal = await stripe.billingPortal.sessions.create({ customer: live.customer, return_url: `${APP_URL}/pricing` });
        return res.json({ alreadySubscribed: true, url: portal.url });
      }
      const metadata = subscriptionMetadata({ beauticianId: beautician.id, plan, interval });
      const quantity = await teamSeatQuantity(supabase, beautician.id, plan);
      await switchPlan(live, PRICE_IDS[priceKey], metadata, quantity);
      return res.json({ switched: true, url: `${APP_URL}/pricing?switched=1` });
    }

    // Create Stripe customer if needed
    if (!stripeCustomerId) {
      const customer = await createBillingCustomer(beautician);
      stripeCustomerId = customer.id;
      await persistStripeCustomerId(beautician.id, stripeCustomerId, 'create-checkout');
    }

    const drafts = await checkoutDraftsFor(stripeCustomerId, beautician.id);

    // Auth supplies the original trial end, including for legacy accounts.
    const trialDays = remainingTrialDays(beautician);

    // Build session params — embedded mode uses client_secret + return_url,
    // redirect mode uses success_url + cancel_url
    const metadata = subscriptionMetadata({ beauticianId: beautician.id, plan, interval });
    // One seat per active staff member on the team plan. This has no effect
    // on the amount charged until the Stripe price is per-seat: the 'Florrie
    // Team' price created by backend/scripts/stripe-setup.js (around line 36)
    // is a flat £44, and Stripe multiplies a flat price by the quantity, so
    // lib/team-seats.js answers 1 until STRIPE_TEAM_PRICE_PER_SEAT is set
    // against a per-seat price. Set the flag and the staff count goes through.
    const quantity = await teamSeatQuantity(supabase, beautician.id, plan);
    const sessionParams = {
      customer: stripeCustomerId,
      mode: 'subscription',
      line_items: [{ price: PRICE_IDS[priceKey], quantity }],
      metadata,
      subscription_data: {
        // Card is captured now; the first charge is deferred until the trial
        // she already has runs out.
        ...(trialDays > 0 ? { trial_period_days: trialDays } : {}),
        metadata,
      },
      // Force Stripe to collect a card even when the first invoice is 0 (trial),
      // so we have a payment method on file the moment the trial ends.
      ...(trialDays > 0 ? { payment_method_collection: 'always' } : {}),
      allow_promotion_codes: true,
    };

    // Onboarding card capture returns to the app home; pricing-page upgrades
    // return to the pricing page as before.
    const successPath = trial ? '/?billing=success' : '/pricing?session_id={CHECKOUT_SESSION_ID}&success=1';
    const cancelPath = trial ? '/?billing=cancelled' : '/pricing?cancelled=1';
    if (embedded) {
      sessionParams.ui_mode = 'embedded';
      sessionParams.return_url = `${APP_URL}${successPath}`;
    } else {
      sessionParams.success_url = `${APP_URL}${successPath}`;
      sessionParams.cancel_url = `${APP_URL}${cancelPath}`;
    }

    const { object:session } = await artistCheckout(stripe, beautician.id, embedded ? 'hosted_embedded' : 'hosted', PRICE_IDS[priceKey], sessionParams, drafts);

    if (embedded) {
      res.json({ clientSecret: session.client_secret });
    } else {
      res.json({ url: session.url });
    }
  } catch (error) {
    if (error.billingResponse) return res.status(error.billingResponse.status).json(error.billingResponse.body);
    if (error.code === 'subscription_lookup_unavailable') return res.status(503).json({ error: error.message });
    logger.error({ err: error }, 'Failed to create checkout session');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/billing/create-subscription-intent
 * Creates a Stripe Subscription in incomplete state and returns the
 * PaymentIntent clientSecret for use with Stripe Payment Element.
 *
 * Flow:
 *   1. Create/get Stripe customer
 *   2. Create subscription with payment_behavior='default_incomplete'
 *   3. Return clientSecret + the mode the frontend must confirm in
 *   4. Frontend confirms with stripe.confirmPayment() (mode 'payment') or
 *      stripe.confirmSetup() (mode 'setup', i.e. there is a trial to honour)
 *   5. On success, subscription becomes active/trialing (webhook updates DB)
 *
 * THE TRIAL. This endpoint used to create the subscription with no trial at
 * all, while the onboarding checkout path passed one. So tapping upgrade on
 * the pricing page on day 3 charged £29 that minute and binned the 11 free
 * days she had been promised. The trial belongs to the account, so it is read
 * off the account here and carried onto the subscription. When there is a
 * trial, Stripe raises no invoice to pay, so there is no PaymentIntent: the
 * card is collected against the subscription's pending SetupIntent instead,
 * which is why the response says which one it is.
 */
router.post('/create-subscription-intent', requireAuth, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Billing is not configured yet. Please contact support.' });
    }

    const { plan, interval } = req.body;
    const problem = planProblem(plan, interval);
    if (problem.status) return res.status(problem.status).json({ error: problem.error });
    const { priceKey } = problem;

    const beautician = req.beautician;
    let stripeCustomerId = beautician.stripe_customer_id;

    // Already paying: switch the plan on the subscription that exists rather
    // than opening a card form for a second one.
    const live = await liveSubscriptionFor(beautician);
    if (live) {
      if (needsPaymentRecovery(beautician, live)) {
        return res.status(409).json({ error: 'Open billing settings to resolve the payment on your existing subscription.', alreadySubscribed: true });
      }
      const currentPrice = live.items?.data?.[0]?.price?.id;
      if (currentPrice === PRICE_IDS[priceKey]) {
        return res.status(409).json({ error: 'You are already on this plan.', alreadySubscribed: true });
      }
      const metadata = subscriptionMetadata({ beauticianId: beautician.id, plan, interval });
      const quantity = await teamSeatQuantity(supabase, beautician.id, plan);
      await switchPlan(live, PRICE_IDS[priceKey], metadata, quantity);
      return res.json({ switched: true });
    }

    // Create Stripe customer if needed
    if (!stripeCustomerId) {
      const customer = await createBillingCustomer(beautician);
      stripeCustomerId = customer.id;
      await persistStripeCustomerId(beautician.id, stripeCustomerId, 'create-subscription-intent');
    }

    const trialDays = remainingTrialDays(beautician);

    const drafts = await checkoutDraftsFor(stripeCustomerId, beautician.id);
    const subscriptionParams = {
      customer: stripeCustomerId,
      items: [{ price: PRICE_IDS[priceKey] }],
      payment_behavior: 'default_incomplete',
      payment_settings: {
        payment_method_types: ['card'],
        save_default_payment_method: 'on_subscription',
      },
      ...(trialDays > 0
        ? {
            trial_period_days: trialDays,
            // No card by the time the trial ends means no subscription, rather
            // than a subscription that quietly goes past_due.
            trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
          }
        : {}),
      expand: ['latest_invoice.payment_intent', 'pending_setup_intent'],
      metadata: subscriptionMetadata({ beauticianId: beautician.id, plan, interval }),
    };
    const {object:subscription, params:savedParams} = await artistCheckout(stripe, beautician.id, 'card', PRICE_IDS[priceKey], subscriptionParams, drafts);

    const paymentIntent = subscription.latest_invoice?.payment_intent || null;
    const setupIntent = subscription.pending_setup_intent || null;
    // With a trial the intent is a SetupIntent; without one it is a
    // PaymentIntent. Prefer whichever Stripe actually made rather than
    // assuming, so a price with a trial configured on it lands here too.
    const intent = paymentIntent
      ? { mode: 'payment', clientSecret: paymentIntent.client_secret }
      : setupIntent
        ? { mode: 'setup', clientSecret: setupIntent.client_secret }
        : null;

    if (!intent?.clientSecret) {
      logger.error(
        { subscriptionId: subscription.id, trialDays, beauticianId: beautician.id },
        'Subscription created with neither a PaymentIntent nor a SetupIntent to confirm'
      );
      return res.status(502).json({ error: 'Could not start the card form. Please try again.' });
    }

    res.json({
      clientSecret: intent.clientSecret,
      mode: intent.mode,
      subscriptionId: subscription.id,
      trialDays:savedParams.trial_period_days || 0,
      trialEndsAt: subscription.trial_end
        ? new Date(subscription.trial_end * 1000).toISOString()
        : null,
    });
  } catch (error) {
    if (error.billingResponse) return res.status(error.billingResponse.status).json(error.billingResponse.body);
    if (error.code === 'subscription_lookup_unavailable') return res.status(503).json({ error: error.message });
    logger.error({ err: error }, 'Failed to create subscription intent');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.post('/abandon-checkout', requireAuth, async (req, res) => {
  const attempt = req.body?.checkoutAttemptId;
  if (typeof attempt !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attempt)) {
    return res.status(400).json({error:'Invalid checkout reference.'});
  }
  try {
    await abandonArtistCheckout(stripe, req.beautician.id, attempt);
    return res.json({closed:true});
  } catch (error) {
    if (error.billingResponse) return res.status(error.billingResponse.status).json(error.billingResponse.body);
    return res.status(503).json({error:'We could not confirm that checkout closed. Please try again.'});
  }
});

/**
 * POST /api/billing/portal
 * Creates a Stripe Customer Portal session for managing subscription.
 */
router.post('/portal', requireAuth, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({ error: 'Billing is not configured yet.' });
    }

    const stripeCustomerId = req.beautician.stripe_customer_id;
    if (!stripeCustomerId) {
      return res.status(400).json({ error: 'No billing account found. Please subscribe to a plan first.' });
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: `${APP_URL}/pricing`,
    });

    res.json({ url: session.url });
  } catch (error) {
    logger.error({ err: error }, 'Failed to create portal session');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/billing/webhook
 * Stripe webhook handler — updates subscription status in Supabase.
 */
router.post('/webhook', async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).json({ error: 'Billing webhook is not configured' });

  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const verified = verifyWebhook({
    stripe, payload: req.rawBody || req.body, signature: sig, rawSecret: endpointSecret,
  });
  if (!verified.event) {
    logger.error({ reason: verified.reason, secretsTried: verified.secretsTried }, 'Billing webhook signature verification failed');
    return res.status(400).json({ error: 'Webhook signature invalid' });
  }
  const event = verified.event;

  return handleBillingEvent(event, res);
});

const BILLING_EVENT_TYPES = new Set([
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.trial_will_end',
  'invoice.payment_failed', 'invoice.paid', 'invoice.payment_succeeded',
]);

export function isBillingEvent(event) {
  return BILLING_EVENT_TYPES.has(event?.type)
    || (event?.type === 'checkout.session.completed' && event.data?.object?.mode === 'subscription');
}

// Both webhook URLs use this consumer, before either can claim a payment event.
export async function handleBillingEvent(event, res) {
  if (!isBillingEvent(event)) return res.json({ received: true, ignored: true });
  let claim;
  try {
    if (await discardDeletedAccountEvent(event)) return res.json({ received: true, account_deleted: true });
    if (await handleMembershipBillingEvent(event)) return res.json({ received: true });
    claim = await claimBillingEvent(event);
    if (claim.duplicate) return res.json({ received: true, duplicate: true });
  } catch (error) {
    logger.error({ err: error, eventId: event.id }, 'Billing webhook claim unavailable');
    return res.status(503).json({ error: 'Billing event is awaiting processing' });
  }

  try {
    let subscriptionNoticeRelevant = true;
    let checkoutSubscription = null;
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const id = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
      if (!id || !session.metadata?.beautician_id) throw new Error('Subscription checkout is incomplete');
      // Read the local comparison state before requesting Stripe's current
      // subscription. Otherwise a newer webhook could finish during that
      // request and become the baseline for an older provider snapshot.
      checkoutSubscription = { id, metadata: { beautician_id: session.metadata.beautician_id } };
    }
    switch (checkoutSubscription ? 'customer.subscription.created' : event.type) {
      case 'customer.subscription.trial_will_end':
        await notifySubscriptionBilling(event);
        break;
      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        let sub = checkoutSubscription || event.data.object;
        const beauticianId = sub.metadata?.beautician_id;
        let current;
        if (beauticianId) {
          const { data, error } = await supabase.from('beauticians')
            .select('subscription_stripe_id,stripe_customer_id,subscription_status,updated_at').eq('id', beauticianId).maybeSingle();
          if (error) throw error;
          current = data;
          if (!current) { subscriptionNoticeRelevant = false; break; }
          // Stripe can deliver an old active/past_due snapshot after recovery
          // or cancellation. Reconcile the provider's current object, not the
          // historical webhook payload. Checkout uses the same boundary.
          const latest = await stripe.subscriptions.retrieve(sub.id);
          const customerId = typeof latest.customer === 'string' ? latest.customer : latest.customer?.id;
          if (latest.id !== sub.id || latest.metadata?.beautician_id !== beauticianId
            || !current.stripe_customer_id || customerId !== current.stripe_customer_id) {
            throw new Error('Subscription ownership could not be verified');
          }
          sub = latest;
          if (!current.subscription_stripe_id && ['canceled','incomplete_expired'].includes(sub.status)) {
            subscriptionNoticeRelevant = false;
            break;
          }
          if (current.subscription_stripe_id && current.subscription_stripe_id !== sub.id) {
            // Stripe does not guarantee webhook order. Only a verified newer
            // subscription may replace a terminal one (including the Payment
            // Element flow, which has no checkout.session.completed event).
            const previous = await stripe.subscriptions.retrieve(current.subscription_stripe_id);
            let replacement = null;
            if (['canceled','incomplete_expired'].includes(previous.status)) {
              if (latest.id === sub.id && latest.metadata?.beautician_id === beauticianId
                && customerId === current.stripe_customer_id
                && Number.isSafeInteger(latest.created) && Number.isSafeInteger(previous.created)
                && latest.created > previous.created
                && ['active','trialing','past_due','unpaid'].includes(latest.status) && !isCardlessDraft(latest)) replacement = latest;
            }
            if (!replacement) {
              subscriptionNoticeRelevant = false;
              logger.info({ beauticianId, subscriptionId: sub.id, onFile: current.subscription_stripe_id }, 'Subscription event is not for the current subscription, ignoring');
              break;
            }
            sub = replacement;
          }
        }
        // Both webhook URLs delegate here, sharing the same claim and mapping.
        const { plan, problem, found } = readPlanFromMetadata(sub.metadata);
        if (problem) {
          logger.error(
            { beauticianId, subscriptionId: sub.id, problem, found },
            'Subscription webhook could not read the plan, leaving subscription_plan untouched'
          );
          Sentry.captureMessage('Subscription webhook could not read the plan', {
            level: 'error', tags: { area: 'billing', check: 'subscription_plan_metadata' },
            extra: { beauticianId, subscriptionId: sub.id, problem, found },
          });
        }
        if (beauticianId && (isCardlessDraft(sub) ||
          (sub.metadata?.florrie_checkout_claim && sub.status === 'incomplete' && !current?.subscription_stripe_id))) {
          subscriptionNoticeRelevant = false;
          logger.info({ beauticianId, subscriptionId: sub.id }, 'Cardless draft subscription, leaving the account untouched');
          break;
        }
        if (beauticianId) {
          // Through the translation table, never Stripe's own word: 'unpaid'
          // and 'canceled' violate the column's CHECK and the write failed
          // silently for months. See lib/subscription-status.js.
          const status = internalStatusFor(sub.status);
          const updates = {
            subscription_stripe_id: sub.id,
            subscription_status: status,
            subscription_current_period_end: subscriptionPeriodEnd(sub)
              ? new Date(subscriptionPeriodEnd(sub) * 1000).toISOString()
              : null,
          };
          if (plan) updates.subscription_plan = plan;
          let update = supabase
            .from('beauticians')
            .update(updates)
            .eq('id', beauticianId);
          update = current.subscription_stripe_id
            ? update.eq('subscription_stripe_id', current.subscription_stripe_id)
            : update.is('subscription_stripe_id', null);
          update = update.eq('stripe_customer_id', current.stripe_customer_id);
          update = current.subscription_status == null
            ? update.is('subscription_status', null)
            : update.eq('subscription_status', current.subscription_status);
          // The existing updated_at trigger also catches a newer billing
          // event that leaves the status unchanged (for example a new failure).
          if (Object.hasOwn(current, 'updated_at')) {
            update = current.updated_at == null ? update.is('updated_at', null) : update.eq('updated_at', current.updated_at);
          }
          const { data: updated, error: updErr } = await update.select('id');
          if (updErr) {
            logger.error({ err: updErr, beauticianId, subscriptionId: sub.id, stripeStatus: sub.status, updates }, 'Subscription status update failed');
            Sentry.captureException(updErr, {
              tags: { area: 'billing', check: 'subscription_status_write' },
              extra: { beauticianId, subscriptionId: sub.id, eventType: event.type },
            });
            throw updErr;
          } else if (!updated?.length) {
            // Retry against fresh Stripe state if another payment/cancellation
            // won the write race, including one for this same subscription.
            throw new Error('Subscription changed while processing its event');
          } else {
            logger.info({ beauticianId, plan, status }, 'Subscription updated');
          }
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const sub = event.data.object;
        const beauticianId = sub.metadata?.beautician_id;
        if (beauticianId) {
          const { data: current, error: readErr } = await supabase
            .from('beauticians')
            .select('subscription_stripe_id')
            .eq('id', beauticianId)
            .maybeSingle();
          if (readErr) throw readErr;
          if (!current) { subscriptionNoticeRelevant = false; break; }
          if ((!current.subscription_stripe_id && sub.metadata?.florrie_checkout_claim) ||
              (current.subscription_stripe_id && current.subscription_stripe_id !== sub.id)) {
            subscriptionNoticeRelevant = false;
            logger.info({ beauticianId, subscriptionId: sub.id, onFile: current.subscription_stripe_id }, 'Deleted subscription is not the one on file, ignoring');
            break;
          }
          // Plan left alone on purpose: see routes/stripe.js for why.
          let cancellation = supabase
            .from('beauticians')
            .update({
              subscription_status: internalStatusFor('canceled'),
              subscription_stripe_id: null,
            })
            .eq('id', beauticianId);
          cancellation = current.subscription_stripe_id
            ? cancellation.eq('subscription_stripe_id', current.subscription_stripe_id)
            : cancellation.is('subscription_stripe_id', null);
          const { data: cancelled, error: delErr } = await cancellation.select('id');
          if (delErr) {
            logger.error({ err: delErr, beauticianId, subscriptionId: sub.id }, 'Subscription cancellation could not be written');
            throw delErr;
          } else if (!cancelled?.length) {
            subscriptionNoticeRelevant = false;
          } else {
            logger.info({ beauticianId }, 'Subscription cancelled');
          }
        }
        break;
      }

      // Same shared handler as /api/stripe/webhook (services/dunning.js), so
      // an invoice event is handled whichever of the two URLs Stripe hits.
      case 'invoice.payment_failed':
      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        const result = await handleDunningEvent(event, { strict: true });
        if (result?.handled && (!result.statusWritten || (!result.marker?.written && !result.marker?.missing))) {
          throw new Error('Subscription invoice update incomplete');
        }
        break;
      }
    }
    if(subscriptionNoticeRelevant && ['customer.subscription.updated','customer.subscription.deleted'].includes(event.type)
      && (event.data.object.cancel_at_period_end || event.data.object.cancel_at || event.data.object.status==='canceled')) {
      await notifySubscriptionBilling(event);
    }
    await completeBillingEvent(event, claim);
  } catch (error) {
    logger.error({ err: error, eventId: event.id, eventType: event.type }, 'Billing event failed; awaiting retry');
    await releaseBillingEvent(event, claim).catch(releaseError => logger.error({ err: releaseError, eventId: event.id }, 'Billing claim release failed; lease will expire'));
    return res.status(503).json({ error: 'Billing event could not be processed' });
  }

  return res.json({ received: true });
}

export default router;
