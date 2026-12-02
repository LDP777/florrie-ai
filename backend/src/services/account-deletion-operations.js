import Stripe from 'stripe';
import { createHash } from 'node:crypto';
import { decrypt, isEncrypted } from '../lib/crypto.js';
import { createAppleConsentService } from './apple-consent.js';
import { createMembershipBillingService } from '../lib/membership-billing.js';
export class CleanupReviewRequired extends Error {
  constructor(message) { super(message); this.name = 'CleanupReviewRequired'; }
}
export class DeletionActionRequired extends Error {
  constructor(message, code) { super(message); this.name = 'DeletionActionRequired'; this.code = code; this.status = 409; }
}

const missingStripe = err => err?.code === 'resource_missing' && err?.statusCode === 404;
const checked = async promise => { const result = await promise; if (result.error) throw result.error; return result.data; };
const credentialObject = (value, key) => typeof value === 'string' && isEncrypted(value) ? decrypt(value, key) : value;
const missingAuth = error => error?.status === 404 && ['user_not_found', 'not_found'].includes(error.code);

async function revokeGoogle(value, { request, key, connected = false }) {
  const tokens = credentialObject(value, key);
  const token = tokens?.refresh_token || tokens?.access_token;
  if (!token) {
    if (value || connected) throw new CleanupReviewRequired('Google connection has no revocable token');
    return;
  }
  const response = await request('https://oauth2.googleapis.com/revoke', { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString(),
    signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (response.status === 200) return;
  // Revoking one Google grant can invalidate another token from the same
  // project. Accept only Google's explicit invalid-token result on a retry.
  const error = await response.json().catch(() => ({}));
  if (response.status === 400 && error?.error === 'invalid_token') return;
  if (response.status >= 500 || response.status === 429) throw new Error('Google revocation will be retried');
  throw new CleanupReviewRequired('Google revocation was not confirmed');
}

export async function deleteBilling(snapshot, stripe) {
  const customerId = snapshot.stripe_customer_id;
  const subscriptionId = snapshot.subscription_stripe_id;
  if (!customerId && !subscriptionId) return;
  if (!stripe) throw new Error('Billing cleanup is not configured');
  if (customerId) {
    let customer;
    try { customer = await stripe.customers.retrieve(customerId); }
    catch (err) { if (!missingStripe(err)) throw err; return; }
    if (customer.deleted) return; // Stripe customer deletion cancels subscriptions.
    if (customer.metadata?.beautician_id !== snapshot.beautician_id) throw new CleanupReviewRequired('Billing ownership needs review');
    // Customer deletion cancels every active subscription, including duplicates
    // not reflected by the single subscription ID on the profile.
    const deleted = await stripe.customers.del(customerId);
    if (!deleted?.deleted) throw new Error('Customer deletion was not confirmed');
  } else {
    let sub;
    try { sub = await stripe.subscriptions.retrieve(subscriptionId); }
    catch (err) { if (!missingStripe(err)) throw err; return; }
    if (sub.metadata?.beautician_id !== snapshot.beautician_id) throw new CleanupReviewRequired('Subscription ownership needs review');
    if (sub.status !== 'canceled') {
      const canceled = await stripe.subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false });
      if (canceled.status !== 'canceled') throw new Error('Subscription cancellation was not confirmed');
    }
  }
}

export async function deleteStoredObjects(snapshot, db) {
  // A bounded batch leaves large accounts pending rather than monopolising a worker.
  for (let batch=0; batch<10; batch+=1) {
    const objects = await checked(db.rpc('account_deletion_storage_objects', { p_auth_id: snapshot.auth_id, p_beautician_id: snapshot.beautician_id }));
    if (!Array.isArray(objects)) throw new Error('Storage inventory was not confirmed');
    if (!objects.length) return;
    const buckets = new Map();
    for (const object of objects) {
      if (!object.bucket_id || !object.name) throw new Error('Invalid storage inventory');
      const paths = buckets.get(object.bucket_id) || []; paths.push(object.name); buckets.set(object.bucket_id, paths);
    }
    for (const [bucket, paths] of buckets) await checked(db.storage.from(bucket).remove(paths));
  }
  throw new Error('Storage cleanup has more batches to process');
}

export function createDeletionOperations(db, { stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null, request = (...args) => fetch(...args), env = process.env,
  appleConsent = createAppleConsentService({ db, env, request }),
  membershipBilling = createMembershipBillingService({ db, stripe, frontendUrl: env.FRONTEND_URL }),
  voucherInventory = async ownerId => (await import('./voucher-commerce.js')).voucherDeletionInventory(ownerId, { db }),
  closeVouchers = async (ownerId, references) => (await import('./voucher-commerce.js')).closeOwnerVoucherCheckouts(ownerId, references),
} = {}) {
  const manual = (provider, present) => async snapshot => { if (present(snapshot)) throw new CleanupReviewRequired(`${provider} access must be revoked and confirmed`); };
  return {
    preflight: async profile => {
      const vouchers = await voucherInventory(profile.id);
      if (!Array.isArray(vouchers) || vouchers.some(row => row.beautician_id !== profile.id)) throw new Error('Voucher deletion preflight is incomplete');
      if (vouchers.some(row => row.outstanding_cents > 0)) {
        throw new DeletionActionRequired('Refund or resolve your remaining online vouchers before deleting your account.', 'voucher_credit_outstanding');
      }
    },
    access: async snapshot => {
      const { data, error } = await db.auth.admin.updateUserById(snapshot.auth_id, { ban_duration: '876000h' });
      if (missingAuth(error)) return;
      if (error) throw error;
      if (data?.user?.id !== snapshot.auth_id || !(Date.parse(data.user.banned_until) > Date.now())) throw new Error('Account access freeze was not confirmed');
    },
    business: async (_snapshot, job) => { await checked(db.rpc('erase_deletion_business',{ p_deletion_id: job.id })); },
    billing: snapshot => deleteBilling(snapshot,stripe),
    customerMemberships: snapshot => membershipBilling.cancelOwnerImmediately(snapshot.beautician_id, snapshot.connections?.memberships || []),
    customerVouchers: async snapshot => {
      try { return await closeVouchers(snapshot.beautician_id, snapshot.connections?.vouchers || []); }
      catch (error) {
        if (error?.code === 'voucher_credit_outstanding') throw new CleanupReviewRequired('Online voucher credit needs resolution before deletion');
        throw error;
      }
    },
    storage: snapshot => deleteStoredObjects(snapshot,db),
    providers: {
      google: snapshot => revokeGoogle(snapshot.google_calendar_tokens, { request, connected: snapshot.google_calendar_connected }),
      google_reviews: async snapshot => {
        const connection = snapshot.connections?.google_reviews;
        if (!connection?.tokens && !connection?.location_name) return;
        if (!env.OAUTH_STATE_SECRET) throw new Error('Google review credential key is unavailable');
        const key = createHash('sha256').update(`florrie.google-reviews.tokens:${env.OAUTH_STATE_SECRET}`).digest('hex');
        return revokeGoogle(connection.tokens, { request, key, connected: !!connection.location_name });
      },
      email_google: async snapshot => {
        const connection = snapshot.connections?.email;
        if (connection?.provider !== 'google') return;
        const key = env.EMAIL_CONNECTIONS_KEY || env.WHATSAPP_CREDENTIALS_KEY;
        if (connection.credentials && !/^[a-f0-9]{64}$/i.test(key || '')) throw new Error('Email credential key is unavailable');
        return revokeGoogle(connection.credentials, { request, key, connected: connection.status !== 'disconnected' });
      },
      // Our mailbox scopes cannot delete Microsoft permission grants. In
      // particular, the Graph grant API does not support personal accounts.
      email_microsoft: manual('Microsoft mailbox', s => s.connections?.email?.provider === 'microsoft' && (s.connections.email.credentials || s.connections.email.status !== 'disconnected')),
      // These connections need provider-specific, verified revocation support.
      // Clearing a local token or deleting a Supabase user does not revoke them.
      instagram: manual('Instagram', s => !!(s.instagram_page_token || s.instagram_token || s.instagram_page_id)),
      whatsapp: manual('WhatsApp', s => !!(s.whatsapp_token || s.whatsapp_phone_id || s.connections?.whatsapp?.phone_id || s.connections?.whatsapp?.credentials)),
      accounting: manual('Accounting provider', s => !!(s.xero_tokens || s.xero_tenant_id || s.quickbooks_tokens || s.quickbooks_realm_id)),
      stripe_connect: manual('Stripe Connect', s => !!s.stripe_account_id),
      apple: async snapshot => {
        try { await appleConsent.revokeForDeletion(snapshot); }
        catch (error) {
          if (error?.code === 'APPLE_REVIEW_REQUIRED') throw new CleanupReviewRequired('Apple permission cleanup requires review');
          throw error;
        }
      },
      other_identity: manual('Sign-in provider', s => s.identity_providers?.some(provider => !['apple','email','phone'].includes(provider))),
      sms: manual('SMS channel', s => !!(s.bird_channel_id || s.sms_channel_id || s.sms_inbound_number)),
    },
    auth: async snapshot => {
      const { data, error } = await db.auth.admin.deleteUser(snapshot.auth_id);
      if (missingAuth(error)) return;
      if (error) throw error;
      if (data?.user?.id === snapshot.auth_id) return;
      if (data?.user?.id) throw new Error('Authentication deletion returned an unexpected user');
      // Auth can return 200 with an empty user after deleting it. Confirm the
      // requested account is absent instead of leaving a completed delete pending.
      const verification = await db.auth.admin.getUserById(snapshot.auth_id);
      if (missingAuth(verification.error)) return;
      if (verification.error) throw verification.error;
      throw new Error('Authentication deletion was not confirmed');
    },
  };
}
