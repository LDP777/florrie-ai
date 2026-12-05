import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto';
import { supabase } from '../config.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { createDeletionOperations, CleanupReviewRequired } from './account-deletion-operations.js';

export { CleanupReviewRequired };
const hashToken = token => createHash('sha256').update(token).digest('hex');
const LEASE_MS = 15 * 60 * 1000;

export function deletionView(row) {
  return { id: row.id, status: row.status, completed: row.status === 'completed',
    pending_step: row.pending_step, requested_at: row.requested_at,
    ...(row.pending_step === 'provider_apple' && row.status === 'needs_review' ? { provider_action: {
      provider: 'apple', title: 'Remove Florrie from Sign in with Apple',
      instructions: 'On your iPhone, open Settings, tap your name, then Sign in with Apple. Choose Florrie, tap Delete and confirm. Your Florrie data cleanup continues while we check this connection.',
      url: 'https://support.apple.com/102571',
    } } : {}),
    message: row.status === 'completed' ? 'Account deletion is complete.'
      : row.status === 'needs_review' ? 'Florrie is checking the remaining provider cleanup. Your deletion request is saved; you do not need to request it again.'
      : 'Your deletion request is saved. Cleanup is not complete yet and will be retried.' };
}

export function deletionReferenceHashes(profile) {
  const memberships = profile.connections?.memberships || [];
  const vouchers = profile.connections?.vouchers || [];
  return [...new Set([
    ...['stripe_customer_id','subscription_stripe_id','stripe_account_id'].map(key => profile[key]),
    ...memberships.flatMap(row => ['stripe_customer_id','stripe_subscription_id','stripe_account_id','stripe_checkout_id'].map(key => row[key])),
    ...vouchers.flatMap(row => ['checkout_session_id','stripe_payment_intent_id','stripe_charge_id','stripe_account_id','refund_id'].map(key => row[key])),
  ].filter(Boolean).map(hashToken))];
}

export function deletionSnapshot(profile, user, connections) {
  const credentials = Object.fromEntries(Object.entries(profile).filter(([key]) => /^(stripe_|subscription_stripe_id$|google_calendar_|instagram_|whatsapp_|xero_|quickbooks_|bird_|sms_(?:inbound_number|channel_id)$)/.test(key)));
  return { ...credentials, beautician_id: profile.id, auth_id: user.id,
    ...(connections ? { inventory_version: 2, connections } : {}),
    identity_providers: [...new Set([...(user.identities || []).map(identity => identity.provider), ...(user.app_metadata?.providers || [])])] };
}

export function createDeletionStore(db) {
  const checked = async promise => { const { data, error } = await promise; if (error) throw error; return data; };
  return {
    findByToken: token => checked(db.from('account_deletions').select('*').eq('status_token_hash', hashToken(token)).maybeSingle()),
    find: authId => checked(db.from('account_deletions').select('*').eq('auth_id', authId).maybeSingle()),
    get: id => checked(db.from('account_deletions').select('*').eq('id', id).single()),
    create: row => checked(db.from('account_deletions').insert(row).select().single()),
    profile: authId => checked(db.from('beauticians').select('*').eq('auth_id', authId).maybeSingle()),
    inventory: id => checked(db.rpc('account_deletion_connection_inventory', { p_deletion_id: id })),
    membershipInventory: async ownerId => {
      const rows = await checked(db.from('membership_billing_enrolments')
        .select('id,beautician_id,membership_id,stripe_account_id,stripe_checkout_id,stripe_subscription_id,stripe_customer_id,status,created_at,updated_at')
        .eq('beautician_id', ownerId).order('created_at'));
      if (!Array.isArray(rows) || rows.length >= 1000) throw new Error('Membership recovery inventory is incomplete');
      return rows;
    },
    voucherInventory: async ownerId => {
      const { voucherDeletionInventory } = await import('./voucher-commerce.js');
      return voucherDeletionInventory(ownerId, { db });
    },
    clearExpiredSecrets: () => checked(db.rpc('clear_expired_connection_secrets')),
    pending: () => checked(db.from('account_deletions').select('id').neq('status','completed').order('updated_at').limit(10)),
    async claim(id, token) {
      const now = new Date();
      const rows = await checked(db.from('account_deletions').update({ lease_token: token, lease_until: new Date(+now + LEASE_MS).toISOString(), updated_at: now.toISOString() })
        .eq('id', id).neq('status','completed').or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`).select());
      return rows?.[0] || null;
    },
    async save(id, token, patch) {
      const rows = await checked(db.from('account_deletions').update({ ...patch, updated_at: new Date().toISOString() }).eq('id',id).eq('lease_token',token).select());
      if (!rows?.length) throw new Error('Deletion lease changed');
      return rows[0];
    },
  };
}

// Each operation must be safe to repeat if it succeeds but its checkpoint fails.
export async function processDeletion(id, { store, operations, decode = decrypt, encode = encrypt }) {
  const token = randomUUID();
  let row = await store.claim(id, token);
  if (!row) return deletionView(await store.get(id));
  let step = 'snapshot';
  try {
    let snapshot = decode(row.snapshot_encrypted);
    // Supports an interrupted rollout that saved intent before hash tombstones.
    if (!row.billing_reference_hashes?.length) row = await store.save(id,token,{ billing_reference_hashes: deletionReferenceHashes(snapshot) });
    const run = async (name, operation, repeat = false) => {
      if (row.completed_steps?.[name] && !repeat) return;
      step = name;
      row = await store.save(id,token,{ pending_step: name });
      await operation(snapshot, row);
      row = await store.save(id,token,{ completed_steps: { ...row.completed_steps, [name]: true }, last_error: null });
    };
    // The intent insert freezes owner access and sessions atomically. Banning
    // sign-in also prevents new Auth sessions while a provider needs review.
    await run('access', operations.access);
    if (!row.completed_steps?.inventory_v2) {
      step = 'inventory_v2';
      const inventory = await store.inventory(row.id);
      if (!inventory?.profile || inventory.profile.id !== snapshot.beautician_id || inventory.profile.auth_id !== snapshot.auth_id
        || !inventory.connections || !['email','google_reviews','whatsapp'].every(name => Object.hasOwn(inventory.connections, name))) {
        throw new CleanupReviewRequired('Connection recovery inventory is unavailable');
      }
      snapshot = { ...deletionSnapshot(inventory.profile, { id: snapshot.auth_id, app_metadata: { providers: snapshot.identity_providers } }, inventory.connections), status_token: snapshot.status_token };
      row = await store.save(id, token, { snapshot_encrypted: encode(snapshot),
        billing_reference_hashes: deletionReferenceHashes(snapshot), completed_steps: { ...row.completed_steps, inventory_v2: true } });
    }
    if (!row.completed_steps?.membership_inventory_v1 || !row.completed_steps?.customer_memberships) {
      step = 'membership_inventory_v1';
      const memberships = await store.membershipInventory(snapshot.beautician_id);
      if (!Array.isArray(memberships) || memberships.some(member => member.beautician_id !== snapshot.beautician_id)) {
        throw new CleanupReviewRequired('Membership recovery inventory is unavailable');
      }
      // A bounded checkout request may have acquired its provider references
      // after the first snapshot. Seal those before retrying cancellation.
      const merged = [...new Map([...(snapshot.connections?.memberships || []), ...memberships].map(member => [member.id, member])).values()];
      snapshot = { ...snapshot, connections: { ...snapshot.connections, memberships: merged } };
      row = await store.save(id, token, { snapshot_encrypted: encode(snapshot),
        billing_reference_hashes: [...new Set([...(row.billing_reference_hashes || []), ...deletionReferenceHashes(snapshot)])],
        completed_steps: { ...row.completed_steps, membership_inventory_v1: true } });
    }
    if (!row.completed_steps?.voucher_inventory_v1 || !row.completed_steps?.customer_vouchers) {
      step = 'voucher_inventory_v1';
      const vouchers = await store.voucherInventory(snapshot.beautician_id);
      if (!Array.isArray(vouchers) || vouchers.some(voucher => voucher.beautician_id !== snapshot.beautician_id)) {
        throw new CleanupReviewRequired('Voucher recovery inventory is unavailable');
      }
      const merged = [...new Map([...(snapshot.connections?.vouchers || []), ...vouchers].map(voucher => [voucher.id, voucher])).values()];
      snapshot = { ...snapshot, connections: { ...snapshot.connections, vouchers: merged } };
      row = await store.save(id, token, { snapshot_encrypted: encode(snapshot),
        billing_reference_hashes: [...new Set([...(row.billing_reference_hashes || []), ...deletionReferenceHashes(snapshot)])],
        completed_steps: { ...row.completed_steps, voucher_inventory_v1: true } });
    }
    // Customer subscriptions must stop before the business row can cascade.
    // The encrypted snapshot retains provider references if cancellation fails.
    await run('customer_memberships', operations.customerMemberships);
    await run('customer_vouchers', operations.customerVouchers);
    const providerFailures = [];
    try { await run('billing', operations.billing); }
    catch (error) { providerFailures.push({ step: 'billing', error }); }
    await run('business', operations.business);
    // Auth can refuse deletion if an object appeared after the last inventory.
    // Re-scan until auth removal is confirmed rather than trusting an old pass.
    await run('storage', operations.storage, !row.completed_steps?.auth);
    for (const [provider, operation] of Object.entries(operations.providers)) {
      try {
        await run(`provider_${provider}`, async (snapshot, job) => {
          if (job.manual_confirmations?.[provider]?.reference) return;
          await operation(snapshot, job);
        });
      } catch (error) { providerFailures.push({ step: `provider_${provider}`, error }); }
    }
    // A provider's manual review must not leave the deleted account able to
    // sign in or delay removal of the independent Auth record.
    await run('auth', operations.auth);
    if (providerFailures.length) {
      const failure = providerFailures.find(f => !(f.error instanceof CleanupReviewRequired)) || providerFailures[0];
      step = failure.step;
      throw failure.error;
    }
    row = await store.save(id,token,{ status: 'completed', pending_step: null, last_error: null,
      snapshot_encrypted: null, manual_confirmations: {}, completed_at: new Date().toISOString(), lease_token: null, lease_until: null });
  } catch (err) {
    // Do not persist raw provider errors: they can contain access tokens or PII.
    row = await store.save(id,token,{ status: err instanceof CleanupReviewRequired ? 'needs_review' : 'pending', pending_step: step,
      last_error: err instanceof CleanupReviewRequired ? 'Provider cleanup requires operator confirmation.' : 'Cleanup failed and remains retryable.', lease_token: null, lease_until: null });
  }
  return deletionView(row);
}

// Issue the same unguessable receipt on either API replica *before* the
// deletion transaction invalidates the session. Knowing a receipt only lets
// someone check or retry an existing request. It cannot start one.
function receiptFor(authId, secret = process.env.ENCRYPTION_KEY) {
  if (!/^[a-f0-9]{64}$/i.test(secret || '')) return null;
  return createHmac('sha256', Buffer.from(secret, 'hex'))
    .update('florrie/account-deletion/receipt/v1\0').update(authId).digest('base64url');
}

export function createAccountDeletionService({ store, operations, encode = encrypt, decode = decrypt, receiptSecret }) {
  return {
    async prepareReceipt(user) {
      const row = await store.find(user.id);
      if (row?.snapshot_encrypted) return decode(row.snapshot_encrypted).status_token;
      const receipt = receiptFor(user.id, receiptSecret);
      if (!receipt || (row && row.status_token_hash !== hashToken(receipt))) throw new Error('Receipt unavailable');
      return receipt;
    },
    status: async user => { const row = await store.find(user.id); return row ? deletionView(row) : null; },
    publicStatus: async token => { const row = await store.findByToken(token); return row ? deletionView(row) : null; },
    async retryByToken(token) {
      const row = await store.findByToken(token);
      if (!row) return null;
      return row.status === 'completed' ? deletionView(row) : processDeletion(row.id,{store,operations,decode,encode});
    },
    async request(user, preparedReceipt) {
      let row = await store.find(user.id);
      const issued = receiptFor(user.id, receiptSecret);
      if (preparedReceipt !== undefined && (typeof preparedReceipt !== 'string' ||
        !(row ? row.status_token_hash === hashToken(preparedReceipt) : issued && issued === preparedReceipt))) {
        throw Object.assign(new Error('Refresh the deletion receipt'), { code: 'deletion_receipt_changed' });
      }
      if (!row) {
        const profile = await store.profile(user.id);
        if (!profile) throw new Error('Account profile is unavailable');
        // Leave the artist signed in if an obligation needs their attention.
        // This check precedes the durable intent, whose trigger freezes access.
        await operations.preflight(profile);
        const statusToken = issued || randomBytes(32).toString('base64url');
        const payload = { auth_id: user.id, beautician_id: profile.id, status_token_hash: hashToken(statusToken), billing_reference_hashes: deletionReferenceHashes(profile), snapshot_encrypted: encode({ ...deletionSnapshot(profile,user), status_token: statusToken }) };
        try { row = await store.create(payload); }
        catch (err) { if (err.code !== '23505') throw err; row = await store.find(user.id); if (!row) throw err; }
      }
      if (row.status === 'completed') return deletionView(row);
      const statusToken = decode(row.snapshot_encrypted).status_token;
      return { ...await processDeletion(row.id,{ store,operations,decode,encode }), status_token: statusToken };
    },
    async retryPending() {
      await store.clearExpiredSecrets();
      const rows = await store.pending();
      let completed = 0;
      for (const row of rows) {
        const result = await processDeletion(row.id,{ store,operations,decode,encode });
        if (result.completed) completed += 1;
      }
      return { attempted: rows.length, completed };
    },
  };
}

const store = createDeletionStore(supabase);
export const accountDeletion = createAccountDeletionService({ store, operations: createDeletionOperations(supabase),
  encode: snapshot => {
    if (process.env.NODE_ENV === 'production' && !process.env.ENCRYPTION_KEY) throw new Error('Account deletion encryption is not configured');
    return encrypt(snapshot);
  },
});
export const retryAccountDeletions = () => accountDeletion.retryPending();
