import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import Stripe from 'stripe';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { requireBookingIdentity } from '../lib/booking-identity.js';
import { createMembershipBillingService, MembershipBillingError } from '../lib/membership-billing.js';
import logger from '../lib/logger.js';
import { claimPaymentEvent, completePaymentEvent, releasePaymentEvent } from '../services/payment-webhook-events.js';

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 1 }) : null;
const service = createMembershipBillingService({ db: supabase, stripe, frontendUrl: process.env.FRONTEND_URL,
  events: { claim: claimPaymentEvent, complete: completePaymentEvent, release: releasePaymentEvent } });

// Call only after the existing webhook verifies its raw-body signature. This
// handler claims identified membership events internally; true skips the
// artist's own Florrie billing. Unrelated events never acquire a claim here.
export const handleMembershipBillingEvent = event => service.handleEvent(event);
export const findVerifiedBillingMembership = args => service.findVerifiedBillingMembership(args);
export const membershipBillingOwnerInventory = ownerId => service.ownerInventory(ownerId);
export const membershipBillingOwnerExport = ownerId => service.ownerExport(ownerId);
export const cancelOwnerMembershipsImmediately = (ownerId, inventory) => service.cancelOwnerImmediately(ownerId, inventory);
export const processMembershipBilling = () => service.process();

export function createMembershipBillingRouter({ billing = service, ownerAuth = requireAuth, identityAuth = requireBookingIdentity } = {}) {
  const router = Router();
  const publicLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Please wait a moment before trying again.' } });
  const checkoutLimit = rateLimit({ windowMs: 15 * 60_000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Please wait before starting another checkout.' } });
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); next(); });
  const run = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (error) {
      if (error instanceof MembershipBillingError) return res.status(error.status).json({ error: error.message, code: error.code });
      // Provider and database errors can contain contact data or tokens.
      logger.error({ error_type: error?.name, provider_code: error?.code, route: req.route?.path }, 'Membership billing request failed');
      res.status(503).json({ error: 'We could not confirm the membership update. Keep your link and try again.' });
    }
  };
  router.get('/owner', ownerAuth, run(req => billing.listOwner(req.beautician.id)));
  router.get('/owner/export', ownerAuth, run(req => billing.ownerExport(req.beautician.id)));
  router.patch('/owner/plans/:id', ownerAuth, run(req => billing.publishPlan(req.beautician.id, req.params.id, req.body.billing_enabled)));
  router.post('/owner/subscriptions/:id/cancel', ownerAuth, run(req => {
    if (req.body.confirm !== true) throw new MembershipBillingError('Confirm that you want to stop renewals.');
    return billing.cancelOwner(req.beautician.id, req.params.id);
  }));
  router.use('/public', publicLimit);
  router.get('/public/plans/:id', run(req => billing.publicPlan(req.params.id)));
  router.post('/public/plans/:id/checkout', checkoutLimit, run(req => billing.checkout(req.params.id, req.body)));
  router.post('/public/manage', run(req => billing.manage(req.body.token)));
  router.post('/public/resume', checkoutLimit, run(req => billing.resume(req.body.token)));
  router.post('/public/cancel', run(req => {
    if (req.body.confirm !== true) throw new MembershipBillingError('Confirm that you want to stop renewals.');
    return billing.cancel(req.body.token);
  }));
  router.post('/public/plans/:id/recover', identityAuth, run(req => billing.recover(req.params.id, req.bookingIdentity.email)));
  return router;
}
export default createMembershipBillingRouter();
