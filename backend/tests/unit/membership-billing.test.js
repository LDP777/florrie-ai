import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMembershipBillingService, membershipTokenHash, MEMBERSHIP_BILLING_KIND, membershipFeePercent } from '../../src/lib/membership-billing.js';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '11111111-1111-4111-8111-111111111112';
const planId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const token = 'a'.repeat(64);
const currentTime = new Date('2026-12-02T00:00:00Z');
const periodEnd = Math.floor(new Date('2027-01-02T00:00:00Z').getTime() / 1000);
const meta = { florrie_kind: MEMBERSHIP_BILLING_KIND, florrie_membership_enrolment: requestId,
  florrie_membership_owner: owner, florrie_membership_plan: planId };
const input = () => ({ request_id: requestId, management_token: token, name: 'A Client', email: 'client@example.test', agreed_amount_cents: 2500, accept_recurring: true });

function memoryDb() {
  const tables = { beauticians: [{ id: owner, business_name: 'Artist', stripe_account_id: 'acct_artist', stripe_onboarding_complete: true }],
    client_memberships: [{ id: planId, beautician_id: owner, name: 'Brow club', price_cents: 2500, benefits: [{ label: 'Member perk' }], billing_enabled: true, is_active: true }],
    membership_subscriptions: [{ id: 'manual', client_id: 'existing-client', status: 'active', membership_id: planId, next_billing_at: '2027-02-01' }],
    membership_billing_enrolments: [], membership_billing_invoices: [], transactions: [], account_deletions: [], clients: [{ id: 'existing-client', stripe_customer_id: 'cus_existing' }] };
  const writes = [];
  const db = { tables, writes, failRpc: null, failTable: null };
  db.from = table => {
    let action = 'read', payload, selected = '*', limit, orderBy, ascending = true;
    const filters = [];
    function execute() {
      if (db.failTable === table) return { data: null, error: { code: 'TEST_DATABASE_FAILURE' } };
      let matched = (tables[table] || []).filter(row => filters.every(fn => fn(row)));
      if (action === 'insert') {
        if (table === 'membership_billing_enrolments' && tables[table].some(row => row.id === payload.id || row.membership_id === payload.membership_id
          && row.purchaser_email.toLowerCase() === payload.purchaser_email.toLowerCase() && !['cancelled', 'expired'].includes(row.status))) {
          return { data: null, error: { code: '23505' } };
        }
        const row = { status: 'checkout_pending', currency: 'gbp', billing_interval: 'month', reconcile_pending: true, checked_at: null, created_at: currentTime.toISOString(), updated_at: currentTime.toISOString(), ...payload };
        tables[table].push(row); matched = [row]; writes.push({ table, action, row: structuredClone(row) });
      } else if (action === 'update') {
        matched.forEach(row => Object.assign(row, payload)); writes.push({ table, action, fields: structuredClone(payload) });
      }
      if (orderBy) matched.sort((a, b) => String(a[orderBy]).localeCompare(String(b[orderBy])) * (ascending ? 1 : -1));
      if (limit) matched = matched.slice(0, limit);
      const projected = matched.map(row => selected === '*' ? structuredClone(row)
        : Object.fromEntries(selected.split(',').filter(key => key in row).map(key => [key, structuredClone(row[key])])));
      return { data: projected, error: null };
    }
    const q = {
      select(fields = '*') { selected = fields; return q; },
      eq(key, val) { filters.push(row => row[key] === val); return q; },
      ilike(key, val) { filters.push(row => String(row[key] || '').toLowerCase() === val.replace(/\\([\\%_])/g, '$1').toLowerCase()); return q; },
      gt(key, val) { filters.push(row => row[key] > val); return q; },
      or(expression) {
        if (expression.startsWith('status.not.in')) filters.push(row => !['cancelled', 'expired'].includes(row.status) || row.reconcile_pending === true);
        else if (expression.startsWith('checked_at.is.null')) { const cutoff = expression.split('checked_at.lt.')[1]; filters.push(row => row.checked_at == null || row.checked_at < cutoff); }
        else throw new Error('Unexpected filter');
        return q;
      },
      order(key, opts = {}) { orderBy = key; ascending = opts.ascending !== false; return q; },
      limit(count) { limit = count; return q; },
      insert(value) { action = 'insert'; payload = value; return q; },
      update(value) { action = 'update'; payload = value; return q; },
      single() { const result = execute(); return Promise.resolve({ ...result, data: result.data?.[0] || null }); },
      maybeSingle() { return q.single(); },
      then(resolve, reject) { return Promise.resolve(execute()).then(resolve, reject); },
    };
    return q;
  };
  db.rpc = vi.fn(async (name, args) => {
    if (db.failRpc === name) return { data: null, error: { code: 'TEST_RPC_FAILURE' } };
    const row = tables.membership_billing_enrolments.find(r => r.id === args.p_id);
    if (name === 'sync_membership_billing_state') {
      const snapshot = args.p_snapshot;
      Object.assign(row, { stripe_subscription_id: snapshot.subscription_id, stripe_customer_id: snapshot.customer_id,
        status: snapshot.status, current_period_end: snapshot.current_period_end, cancel_at_period_end: snapshot.cancel_at_period_end, cancelled_at: snapshot.cancelled_at, reconcile_pending: true });
      return { data: [structuredClone(row)], error: null };
    }
    if (name === 'record_membership_billing_invoice') {
      const invoice = args.p_invoice;
      if (!tables.membership_billing_invoices.some(r => r.id === invoice.id)) {
        tables.membership_billing_invoices.push({ ...structuredClone(invoice), stripe_invoice_id: invoice.id,
          stripe_payment_intent_id: invoice.payment_intent_id, enrolment_id: row.id, beautician_id: row.beautician_id, refunded_cents: 0 });
        if (invoice.amount_cents) tables.transactions.push({ amount_cents: invoice.amount_cents });
        row.paid_through = invoice.period_end;
      }
      return { data: [invoice], error: null };
    }
    if (name === 'record_membership_billing_refund') {
      const receipt = tables.membership_billing_invoices.find(item => item.stripe_invoice_id === args.p_invoice_id);
      const delta = Math.max(0, args.p_total_cents - receipt.refunded_cents);
      if (delta) tables.transactions.push({ amount_cents: -delta });
      receipt.refunded_cents = Math.max(receipt.refunded_cents, args.p_total_cents);
      return { data: delta, error: null };
    }
    throw new Error('Unexpected RPC');
  });
  return db;
}

let db, stripe, service, sub, invoice, session, charge, clock;
beforeEach(() => {
  db = memoryDb(); clock = currentTime;
  sub = { id: 'sub_member', customer: 'cus_member', status: 'active', metadata: meta, transfer_data: { destination: 'acct_artist' },
    current_period_end: periodEnd, cancel_at_period_end: false, latest_invoice: 'in_member' };
  invoice = { id: 'in_member', subscription: 'sub_member', customer: 'cus_member', currency: 'gbp', paid: true, status: 'paid', amount_paid: 2500,
    payment_intent: 'pi_member', created: Math.floor(+currentTime / 1000), status_transitions: { paid_at: Math.floor(+currentTime / 1000) },
    lines: { data: [{ type: 'subscription', period: { end: periodEnd } }] }, subscription_details: { metadata: meta } };
  session = { id: 'cs_member', url: 'https://checkout.stripe.com/c/pay/test', status: 'open', customer: 'cus_member', metadata: meta };
  charge = { id: 'ch_member', invoice: invoice.id, payment_intent: 'pi_member', amount_refunded: 1000,
    refunds: { data: [{ id: 're_member', created: Math.floor(+currentTime / 1000) + 60 }] } };
  stripe = {
    customers: { create: vi.fn(async () => ({ id: 'cus_member' })) },
    checkout: { sessions: { create: vi.fn(async () => structuredClone(session)), retrieve: vi.fn(async () => structuredClone(session)),
      expire: vi.fn(async () => { session.status = 'expired'; return structuredClone(session); }), list: vi.fn(async () => ({ data: [structuredClone(session)], has_more: false })) } },
    subscriptions: { retrieve: vi.fn(async () => structuredClone(sub)), update: vi.fn(async (_id, change) => { Object.assign(sub, change); return structuredClone(sub); }),
      cancel: vi.fn(async () => { sub.status = 'canceled'; sub.cancel_at_period_end = false; sub.canceled_at = Math.floor(+clock / 1000); return structuredClone(sub); }),
      list: vi.fn(async () => ({ data: session.subscription ? [structuredClone(sub)] : [], has_more: false })) },
    invoices: { retrieve: vi.fn(async () => structuredClone(invoice)) },
    charges: { retrieve: vi.fn(async () => structuredClone(charge)) },
  };
  service = createMembershipBillingService({ db, stripe, frontendUrl: 'https://florrie.example.test/untrusted-path', now: () => clock });
});
async function purchased() {
  await service.checkout(planId, input());
  session.status = 'complete'; session.subscription = 'sub_member';
  await service.handleEvent({ type: 'checkout.session.completed', data: { object: session } });
}

describe('membership checkout consent and isolation', () => {
  it('requires explicit recurring consent and the current server price before provider work', async () => {
    await expect(service.checkout(planId, { ...input(), accept_recurring: false })).rejects.toThrow('Agree');
    await expect(service.checkout(planId, { ...input(), agreed_amount_cents: 1 })).rejects.toThrow('price changed');
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(db.tables.membership_billing_enrolments).toHaveLength(0);
  });
  it('creates an isolated customer and destination subscription without altering manual records or saved cards', async () => {
    const manual = structuredClone(db.tables.membership_subscriptions);
    await service.checkout(planId, { ...input(), beautician_id: other, amount_cents: 1, return_url: 'https://attacker.test' });
    const [request, options] = stripe.checkout.sessions.create.mock.calls[0];
    expect(request).toMatchObject({ mode: 'subscription', customer: 'cus_member', subscription_data: { transfer_data: { destination: 'acct_artist' }, metadata: meta },
      line_items: [{ price_data: { unit_amount: 2500, recurring: { interval: 'month' } } }] });
    expect(request.subscription_data.application_fee_percent).toBe(membershipFeePercent(2500));
    expect(options.idempotencyKey).toBe(`membership-checkout:${requestId}`);
    expect(request.success_url).toBe(`https://florrie.example.test/memberships/manage#${token}`);
    expect(request.cancel_url).toBe(request.success_url);
    expect(db.tables.membership_subscriptions).toEqual(manual);
    expect(db.tables.clients[0].stripe_customer_id).toBe('cus_existing');
    expect(db.tables.membership_billing_enrolments[0].management_token_hash).toBe(membershipTokenHash(token));
    expect(JSON.stringify(db.tables.membership_billing_enrolments)).not.toContain(token);
  });
  it('reuses a successful checkout after a lost response and refuses a second live enrolment', async () => {
    const first = await service.checkout(planId, input());
    expect(await service.checkout(planId, input())).toEqual(first);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    await expect(service.checkout(planId, { ...input(), request_id: '33333333-3333-4333-8333-333333333334', management_token: 'b'.repeat(64) })).rejects.toMatchObject({ code: 'membership_recovery_required' });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });
  it('uses the same provider key after an uncertain create and leaves the intent for retry', async () => {
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error('Transport failed'));
    await expect(service.checkout(planId, input())).rejects.toThrow('Transport failed');
    await service.checkout(planId, input());
    expect(stripe.checkout.sessions.create.mock.calls.map(call => call[1].idempotencyKey)).toEqual([`membership-checkout:${requestId}`, `membership-checkout:${requestId}`]);
    expect(stripe.customers.create).toHaveBeenCalledTimes(1);
  });
  it('refuses an ancient unconfirmed create instead of reusing an expired idempotency key', async () => {
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error('Transport failed'));
    await expect(service.checkout(planId, input())).rejects.toThrow();
    clock = new Date('2026-12-03T01:00:00Z');
    await expect(service.checkout(planId, input())).rejects.toThrow('needs a check');
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });
  it('blocks deletion-intent checkouts and unavailable plans', async () => {
    db.tables.account_deletions.push({ id: 'deletion', beautician_id: owner });
    await expect(service.checkout(planId, input())).rejects.toThrow('no longer accepting');
    expect(stripe.customers.create).not.toHaveBeenCalled();
    db.tables.account_deletions = []; db.tables.client_memberships[0].billing_enabled = false;
    await expect(service.publicPlan(planId)).rejects.toMatchObject({ status: 404 });
  });
});

describe('membership event reconciliation', () => {
  it('owns a refund arriving before invoice paid and posts its cumulative delta once', async () => {
    await service.checkout(planId, input());
    const event = { id: 'evt_refund', type: 'charge.refunded', created: Math.floor(+currentTime / 1000) + 60, data: { object: charge } };
    expect(await service.handleEvent(event)).toBe(true);
    expect(db.tables.transactions).toEqual([{ amount_cents: 2500 }, { amount_cents: -1000 }]);
    expect(await service.handleEvent(event)).toBe(true);
    expect(db.tables.transactions).toHaveLength(2);
    charge.amount_refunded = 1500;
    await service.handleEvent({ ...event, id: 'evt_refund_later' });
    expect(db.tables.transactions.at(-1)).toEqual({ amount_cents: -500 });
  });
  it('releases a membership refund claim on ledger failure instead of acknowledging it', async () => {
    await purchased();
    const events = { claim: vi.fn(async () => ({ token: 'lease' })), complete: vi.fn(), release: vi.fn() };
    service = createMembershipBillingService({ db, stripe, frontendUrl: 'https://florrie.example.test', now: () => clock, events });
    db.failRpc = 'record_membership_billing_refund';
    await expect(service.handleEvent({ id: 'evt_refund', type: 'charge.refunded', created: Math.floor(+currentTime / 1000), data: { object: charge } })).rejects.toThrow();
    expect(events.release).toHaveBeenCalledTimes(1); expect(events.complete).not.toHaveBeenCalled();
  });
  it('claims only its own events, redacts return secrets, releases failures and completes retries', async () => {
    await service.checkout(planId, input()); session.status = 'complete'; session.subscription = sub.id;
    session.success_url = `https://florrie.example.test/memberships/manage#${token}`;
    const events = { claim: vi.fn(async () => ({ token: 'lease' })), complete: vi.fn(async () => {}), release: vi.fn(async () => {}) };
    service = createMembershipBillingService({ db, stripe, frontendUrl: 'https://florrie.example.test', now: () => clock, events });
    expect(await service.handleEvent({ id: 'evt_unrelated', type: 'invoice.paid', data: { object: { subscription: 'sub_platform' } } })).toBe(false);
    expect(events.claim).not.toHaveBeenCalled();
    db.failRpc = 'record_membership_billing_invoice';
    const event = { id: 'evt_member', type: 'checkout.session.completed', data: { object: session } };
    await expect(service.handleEvent(event)).rejects.toThrow();
    expect(events.release).toHaveBeenCalledTimes(1); expect(events.complete).not.toHaveBeenCalled();
    expect(JSON.stringify(events.claim.mock.calls)).not.toContain(token);
    expect(JSON.stringify(events.release.mock.calls)).not.toContain(token);
    db.failRpc = null; await service.handleEvent(event);
    expect(events.complete).toHaveBeenCalledTimes(1);
    events.claim.mockResolvedValueOnce({ duplicate: true }); stripe.subscriptions.retrieve.mockClear();
    expect(await service.handleEvent(event)).toBe(true);
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });
  it('records only verified paid invoices and deduplicates invoice event aliases', async () => {
    await purchased();
    for (const type of ['invoice.paid', 'invoice.payment_succeeded']) expect(await service.handleEvent({ type, data: { object: invoice } })).toBe(true);
    expect(db.tables.membership_billing_invoices).toHaveLength(1);
    expect(db.tables.transactions).toEqual([{ amount_cents: 2500 }]);
    expect(db.tables.membership_billing_enrolments[0]).toMatchObject({ status: 'active', paid_through: '2027-01-02T00:00:00.000Z' });
  });
  it('uses current provider state for a delayed payment failure and handles newer invoice shape', async () => {
    await purchased();
    const old = { ...invoice, status: 'open', paid: false, subscription: undefined, subscription_details: undefined,
      parent: { subscription_details: { subscription: 'sub_member', metadata: meta } } };
    await service.handleEvent({ type: 'invoice.payment_failed', data: { object: old } });
    expect(db.tables.membership_billing_enrolments[0].status).toBe('active');
    expect(db.tables.transactions).toHaveLength(1);
  });
  it('lists modern invoice payments when the legacy PI and paid flag are absent', async () => {
    delete invoice.payment_intent; delete invoice.paid;
    invoice.payments = { data: [], has_more: false };
    stripe.rawRequest = vi.fn(async () => ({ data: [{ id: 'inpay_one', invoice: 'in_member', currency: 'gbp', amount_paid: 2500,
      status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_modern' } }], has_more: false }));
    await purchased();
    expect(stripe.rawRequest).toHaveBeenCalledWith('GET', '/v1/invoice_payments', { invoice: 'in_member', status: 'paid', limit: 100 }, { apiVersion: '2025-03-31.basil' });
    expect(db.tables.membership_billing_invoices[0].payment_intent_id).toBe('pi_modern');
  });
  it('refuses to post card income without an attributable invoice payment', async () => {
    delete invoice.payment_intent;
    invoice.payments = { data: [{ status: 'paid', invoice: invoice.id, currency: 'gbp', amount_paid: 2500, payment: { type: 'payment_record' } }], has_more: false };
    await expect(purchased()).rejects.toThrow('allocation needs review');
    expect(db.tables.transactions).toHaveLength(0);
  });
  it('records past_due and cancelled provider states without granting unpaid access', async () => {
    await service.checkout(planId, input()); session.status = 'complete'; session.subscription = sub.id;
    sub.status = 'past_due'; invoice.status = 'open'; invoice.paid = false;
    await service.handleEvent({ type: 'invoice.payment_failed', data: { object: invoice } });
    expect(db.tables.membership_billing_enrolments[0].status).toBe('past_due');
    expect(await service.findVerifiedBillingMembership({ beauticianId: owner, email: input().email })).toBeNull();
    sub.status = 'canceled'; await service.handleEvent({ type: 'customer.subscription.deleted', data: { object: sub } });
    expect(db.tables.membership_billing_enrolments[0].status).toBe('cancelled');
    expect(db.tables.transactions).toHaveLength(0);
  });
  it('finds an untagged invoice only through the saved subscription, leaving platform billing alone', async () => {
    await purchased();
    expect(await service.handleEvent({ type: 'invoice.paid', data: { object: { ...invoice, subscription_details: undefined } } })).toBe(true);
    expect(await service.handleEvent({ type: 'invoice.paid', data: { object: { id: 'in_artist', subscription: 'sub_artist' } } })).toBe(false);
  });
  it.each(['account', 'destination', 'customer', 'subscription'])('rejects wrong provider %s ownership', async kind => {
    await purchased();
    const event = { type: 'customer.subscription.updated', data: { object: { ...sub } } };
    if (kind === 'account') event.account = 'acct_other';
    if (kind === 'destination') sub.transfer_data.destination = 'acct_other';
    if (kind === 'customer') sub.customer = 'cus_other';
    if (kind === 'subscription') sub.id = 'sub_other';
    db.rpc.mockClear();
    await expect(service.handleEvent(event)).rejects.toThrow(/wrong Stripe account|ownership mismatch/);
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('propagates receipt failures so the signed webhook can retry', async () => {
    await service.checkout(planId, input()); session.status = 'complete'; session.subscription = sub.id;
    db.failRpc = 'record_membership_billing_invoice';
    await expect(service.handleEvent({ type: 'checkout.session.completed', data: { object: session } })).rejects.toThrow('could not be saved');
    expect(db.tables.transactions).toHaveLength(0);
    db.failRpc = null; await service.handleEvent({ type: 'checkout.session.completed', data: { object: session } });
    expect(db.tables.transactions).toHaveLength(1);
  });
  it('rejects manual out-of-band invoice marks as a card payment', async () => {
    await purchased(); invoice.id = 'in_external'; invoice.paid_out_of_band = true;
    await expect(service.handleEvent({ type: 'invoice.paid', data: { object: invoice } })).rejects.toThrow('does not match');
    expect(db.tables.transactions).toHaveLength(1);
  });
});

describe('membership customer and owner management', () => {
  it('returns a scoped status with no contact data, provider references or token hashes', async () => {
    await purchased();
    const view = await service.manage(token);
    expect(view).toMatchObject({ plan_name: 'Brow club', status: 'active', amount_cents: 2500 });
    expect(JSON.stringify(view)).not.toMatch(/client@example|cus_member|sub_member|acct_artist|management_token|purchaser/);
    await expect(service.manage('b'.repeat(64))).rejects.toMatchObject({ status: 404 });
  });
  it('schedules an active cancellation without refunding or immediate new payment', async () => {
    await purchased(); const view = await service.cancel(token);
    expect(view).toMatchObject({ status: 'active', cancel_at_period_end: true });
    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_member', { cancel_at_period_end: true, proration_behavior: 'none' }, expect.any(Object));
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });
  it('cancels a failed membership immediately to stop dunning attempts', async () => {
    await purchased(); sub.status = 'past_due'; invoice.status = 'open'; invoice.paid = false;
    expect((await service.cancel(token)).status).toBe('cancelled');
    expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_member', { invoice_now: false, prorate: false }, expect.any(Object));
  });
  it('handles checkout completing between status read and cancellation', async () => {
    await service.checkout(planId, input());
    stripe.checkout.sessions.expire.mockImplementationOnce(async () => { session.status = 'complete'; session.subscription = sub.id; throw new Error('Already complete'); });
    const result = await service.cancel(token);
    expect(result.cancel_at_period_end).toBe(true);
  });
  it('checks owner tenancy before looking at Stripe and rotates recovery links only for the verified address', async () => {
    await purchased(); stripe.subscriptions.retrieve.mockClear();
    await expect(service.cancelOwner(other, requestId)).rejects.toMatchObject({ status: 404 });
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    await expect(service.recover(planId, 'other@example.test')).rejects.toMatchObject({ status: 404 });
    const recovery = await service.recover(planId, input().email);
    expect(recovery.url).toMatch(/\/memberships\/manage#[a-f0-9]{64}$/);
    await expect(service.manage(token)).rejects.toMatchObject({ status: 404 });
  });
  it('recognises benefits only for the matching artist and a paid verified email', async () => {
    await purchased();
    expect(await service.findVerifiedBillingMembership({ beauticianId: owner, email: input().email })).toMatchObject({ id: planId, name: 'Brow club' });
    expect(await service.findVerifiedBillingMembership({ beauticianId: other, email: input().email })).toBeNull();
    expect(await service.findVerifiedBillingMembership({ beauticianId: owner, email: '%' })).toBeNull();
  });
});

describe('membership account cleanup', () => {
  it('handles verified Connect deauthorization by cancelling before clearing the account reference', async () => {
    await purchased();
    expect(await service.handleEvent({ id: 'evt_disconnect', type: 'account.application.deauthorized', account: 'acct_artist', data: { object: { id: 'ca_platform' } } })).toBe(true);
    expect(db.tables.membership_billing_enrolments[0].status).toBe('cancelled');
    expect(db.tables.beauticians[0]).toMatchObject({ stripe_account_id: null, stripe_onboarding_complete: false });
    expect(db.tables.client_memberships[0].billing_enabled).toBe(false);
  });
  it('stops new signups and waits for an in-flight checkout to settle', async () => {
    await service.checkout(planId, input());
    const snapshot = await service.ownerInventory(owner);
    expect(JSON.stringify(snapshot)).not.toMatch(/management_token|client@example|A Client/);
    await expect(service.cancelOwnerImmediately(owner, snapshot)).rejects.toThrow('settling');
    expect(db.tables.client_memberships[0].billing_enabled).toBe(false);
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
  });
  it('cancels paid subscriptions immediately and can verify again from encrypted snapshot after cascade', async () => {
    await purchased(); const snapshot = await service.ownerInventory(owner);
    expect(await service.cancelOwnerImmediately(owner, snapshot)).toEqual({ cancelled: 1, reviewed: 1 });
    expect(db.tables.membership_billing_enrolments[0].status).toBe('cancelled');
    expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(1);
    db.tables.membership_billing_enrolments = [];
    await service.cancelOwnerImmediately(owner, snapshot);
    expect(stripe.subscriptions.cancel).toHaveBeenCalledTimes(1);
  });
  it('expires old pending checkouts and refuses to lose references on provider failure', async () => {
    await service.checkout(planId, input()); clock = new Date(+currentTime + 180_000);
    stripe.checkout.sessions.expire.mockRejectedValueOnce(new Error('Provider unavailable'));
    await expect(service.cancelOwnerImmediately(owner)).rejects.toThrow('expiry was not confirmed');
    expect(db.tables.membership_billing_enrolments[0].stripe_checkout_id).toBe('cs_member');
    expect(db.tables.membership_billing_enrolments[0].status).toBe('checkout_pending');
    await service.cancelOwnerImmediately(owner);
    expect(db.tables.membership_billing_enrolments[0].status).toBe('expired');
  });
  it('excludes credentials and hashes from the owner export', async () => {
    await purchased();
    const exported = await service.ownerExport(owner);
    expect(exported.memberships[0]).toMatchObject({ purchaser_email: input().email, consent_at: currentTime.toISOString() });
    expect(JSON.stringify(exported)).not.toMatch(/management_token|cus_member|sub_member|acct_artist|cs_member/);
  });
});

describe('membership background reconciliation', () => {
  it('recovers a completed checkout whose webhook and session attachment were missed', async () => {
    await service.checkout(planId, input());
    db.tables.membership_billing_enrolments[0].stripe_checkout_id = null;
    session.status = 'complete'; session.subscription = sub.id;
    expect(await service.process()).toEqual({ checked: 1, errors: 0 });
    expect(db.tables.membership_billing_enrolments[0]).toMatchObject({ stripe_checkout_id: session.id, stripe_subscription_id: sub.id, status: 'active', reconcile_pending: false });
    expect(db.tables.transactions).toHaveLength(1);
    expect(await service.process()).toEqual({ checked: 0, errors: 0 });
  });
  it('expires abandoned checkouts without creating or charging another one', async () => {
    await service.checkout(planId, input()); session.status = 'expired';
    await service.process();
    expect(db.tables.membership_billing_enrolments[0].status).toBe('expired');
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(db.tables.transactions).toHaveLength(0);
  });
  it('keeps a cancelled invoice with a failed ledger write in the retry queue', async () => {
    await purchased(); clock = new Date(+clock + 31 * 60_000); sub.status = 'canceled'; db.failRpc = 'record_membership_billing_invoice';
    await expect(service.process()).rejects.toThrow('need retry');
    expect(db.tables.membership_billing_enrolments[0]).toMatchObject({ status: 'cancelled', reconcile_pending: true });
    clock = new Date(+clock + 31 * 60_000); db.failRpc = null;
    expect(await service.process()).toEqual({ checked: 1, errors: 0 });
    expect(db.tables.membership_billing_enrolments[0].reconcile_pending).toBe(false);
  });
});
