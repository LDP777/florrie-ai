import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/services/notifications.js', () => ({ sendEmail: vi.fn() }));
import { voucherOrderSchema, voucherCheckoutPayload, verifyVoucherPayment, tokenHash, orderFingerprint, voucherDeliveryEmail } from '../../src/lib/voucher-commerce.js';
import { createVoucherCommerce } from '../../src/services/voucher-commerce.js';

const ownerId = '00000000-0000-4000-8000-000000000001';
const orderId = '00000000-0000-4000-8000-000000000002';
const treatmentId = '00000000-0000-4000-8000-000000000003';
const input = { request_id: orderId, token: 'a'.repeat(64), type: 'amount', amount_cents: 5000,
  purchaser_name: 'Fictional Buyer', purchaser_email: 'buyer@example.test', recipient_name: 'Fictional Recipient', recipient_email: 'recipient@example.test', message: 'Happy birthday' };
function fixture() {
  let time = Date.parse('2026-12-02T12:00:00Z'), order = null, failAttach = false, failFinish = false, failBegin = false, accepted = 0;
  const owner = { id: ownerId, booking_slug: 'fictional-salon', business_name: 'Fictional Salon', stripe_account_id: 'acct_artist', stripe_onboarding_complete: true };
  const shop = { enabled: true, expires_months: 6 };
  const treatment = { id: treatmentId, price_cents: 6500, name: 'Fictional treatment' };
  const charge = { id: 'ch_voucher', payment_intent: 'pi_voucher', amount: 5000, amount_refunded: 0, paid: true, currency: 'gbp', application_fee: 'fee_voucher', application_fee_amount: 170, created: Math.floor(time / 1000) };
  const intent = { id: 'pi_voucher', metadata: { type: 'gift_voucher', voucher_order_id: orderId, beautician_id: ownerId }, status: 'succeeded', amount_received: 5000, amount: 5000, currency: 'gbp', latest_charge: charge, transfer_data: { destination: 'acct_artist' } };
  const session = { id: 'cs_voucher', status: 'open', mode: 'payment', payment_status: 'unpaid', currency: 'gbp', amount_total: 5000, client_reference_id: orderId, metadata: { ...intent.metadata }, payment_intent: intent, url: 'https://checkout.stripe.com/fixture' };
  const deliveries = [], receipts = new Map();
  const voucher = { id: 'voucher', code: 'GIFT-FICTIONAL', remaining_cents: 5000, expires_at: '2027-06-02T12:00:00Z', status: 'active' };
  const clone = value => structuredClone(value);
  const store = {
    owner: vi.fn(async id => id === owner.id ? clone(owner) : null), bySlug: vi.fn(async slug => slug === owner.booking_slug ? clone(owner) : null), shop: vi.fn(async () => clone(shop)),
    deleting: vi.fn(async () => false), ownerOrders: vi.fn(async () => order ? [{ ...clone(order), voucher: order.voucher_id ? clone(voucher) : null }] : []),
    saveShop: vi.fn(async (id, value) => Object.assign(shop, value)), treatments: vi.fn(async () => [clone(treatment)]),
    order: vi.fn(async id => order?.id === id ? clone(order) : null), byIntent: vi.fn(async id => order?.stripe_payment_intent_id === id ? clone(order) : null),
    ensure: vi.fn(async row => { if (!order) order = { ...clone(row), status: 'pending', refunded_cents: 0 }; return clone(order); }),
    attach: vi.fn(async (id, result) => { if (failAttach) throw Error('lost save'); Object.assign(order, { checkout_session_id: result.id, checkout_url: result.url, checkout_payload: null }); return clone(order); }),
    settle: vi.fn(async (row, payment) => {
      if (!order.voucher_id) { deliveries.push({ id: 'delivery-1', order_id: orderId, kind: 'recipient', status: 'pending', generation: 0 }); }
      Object.assign(order, { voucher_id: voucher.id, stripe_payment_intent_id: payment.intent, refunded_cents: payment.refunded,
        status: payment.refunded === order.amount_cents ? 'refunded' : order.status === 'refund_pending' ? 'refund_pending' : payment.refunded ? 'partially_refunded' : 'paid' });
      voucher.remaining_cents = order.amount_cents - payment.refunded;
      return clone(order);
    }),
    patch: vi.fn(async (id, patch) => { Object.assign(order, patch); return clone(order); }), expire: vi.fn(async () => { order.status = 'expired'; }),
    voucher: vi.fn(async () => clone(voucher)), deliveries: vi.fn(async () => clone(deliveries)), dueOrders: vi.fn(async () => order ? [clone(order)] : []), dueDeliveries: vi.fn(async () => clone(deliveries)), needsReview: vi.fn(async () => false), pruneDeliveryPayloads: vi.fn(async () => {}),
    claimDelivery: vi.fn(async id => { const row = deliveries.find(d => d.id === id); if (!row || row.lease_token || !['pending', 'sending'].includes(row.status)) return null; Object.assign(row, { lease_token: 'lease', lease_until: new Date(time + 120000).toISOString(), status: 'sending' }); return clone(row); }),
    beginDelivery: vi.fn(async (row, payload, at) => { if (failBegin) throw Error('storage failed before send'); const saved = deliveries.find(d => d.id === row.id); Object.assign(saved, { payload: clone(payload), first_attempt_at: row.first_attempt_at || at, lease_until: new Date(time + 120000).toISOString() }); return clone(saved); }),
    finishDelivery: vi.fn(async (row, patch) => { if (failFinish && patch.status === 'sent') throw Error('lost send save'); const saved = deliveries.find(d => d.id === row.id); if (saved.lease_token !== row.lease_token) throw Error('lease lost'); Object.assign(saved, patch, { lease_token: null }); }),
    prepareRefund: vi.fn(async (id, requestedOwner) => { if (requestedOwner !== owner.id) throw Error('owner mismatch'); Object.assign(order, { status: 'refund_pending', refund_requested_at: new Date(time).toISOString() }); voucher.status = 'cancelled'; return clone(order); }),
  };
  const stripe = { accounts: { retrieve: vi.fn(async () => ({ charges_enabled: true, capabilities: { transfers: 'active' } })) },
    checkout: { sessions: { create: vi.fn(async () => clone(session)), retrieve: vi.fn(async () => clone(session)), expire: vi.fn(async () => { session.status = 'expired'; return clone(session); }) } },
    paymentIntents: { retrieve: vi.fn(async () => clone(intent)) }, charges: { retrieve: vi.fn(async () => clone(charge)) },
    refunds: { list: vi.fn(async () => ({ data: [] })), create: vi.fn(async () => { charge.amount_refunded = 5000; return { id: 're_voucher', payment_intent: 'pi_voucher', amount: 5000, status: 'succeeded' }; }), retrieve: vi.fn(async () => ({ id: 're_voucher', payment_intent: 'pi_voucher', amount: 5000, status: 'succeeded' })) },
    applicationFees: { retrieve: vi.fn(async () => ({ id: 'fee_voucher', amount: 170, amount_refunded: 0, currency: 'gbp', account: 'acct_artist' })),
      listRefunds: vi.fn(async () => ({ data: [] })), createRefund: vi.fn(async () => ({ id: 'fr_voucher', amount: 75, fee: 'fee_voucher', metadata: { voucher_order_id: orderId } })) } };
  const send = vi.fn(async mail => { if (!receipts.has(mail.idempotencyKey)) { accepted++; receipts.set(mail.idempotencyKey, { id: `email-${accepted}` }); } return receipts.get(mail.idempotencyKey); });
  const service = createVoucherCommerce({ store, stripe, send, now: () => new Date(time), appUrl: 'https://app.example.test', emailReady: () => true });
  return { service, store, stripe, send, owner, shop, treatment, voucher, session, intent, charge, deliveries,
    get order() { return order; }, get accepted() { return accepted; }, advance: ms => time += ms,
    failAttach: v => failAttach = v, failFinish: v => failFinish = v, failBegin: v => failBegin = v,
    pay: async () => { await service.purchase(owner.booking_slug, input); session.payment_status = 'paid'; session.status = 'complete'; return service.reconcile(order); } };
}

describe('online voucher purchase', () => {
  it('accepts only server catalogue values and valid recipient data', () => {
    expect(voucherOrderSchema.parse(input).amount_cents).toBe(5000);
    for (const bad of [{ amount_cents: 1 }, { amount_cents: 1.5 }, { recipient_email: '' }, { purchaser_name: '' }, { token: 'guess' }, { beautician_id: ownerId }]) {
      expect(voucherOrderSchema.safeParse({ ...input, ...bad }).success).toBe(false);
    }
  });
  it('prices treatment vouchers on the server and sends funds to the saved artist', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', { ...input, type: 'treatment', treatment_id: treatmentId, amount_cents: 1 });
    expect(f.order.amount_cents).toBe(6500);
    const payload = f.stripe.checkout.sessions.create.mock.calls[0][0];
    expect(payload.line_items[0].price_data.unit_amount).toBe(6500);
    expect(payload.payment_intent_data.transfer_data.destination).toBe('acct_artist');
    expect(payload.payment_intent_data.application_fee_amount).toBeGreaterThan(0);
    expect(payload.success_url).toContain('session_id={CHECKOUT_SESSION_ID}#token=');
    expect(payload).not.toHaveProperty('setup_future_usage');
    expect(f.order.token_hash).toBe(tokenHash(input.token));
  });
  it('rejects inactive or foreign treatments without making a checkout', async () => {
    const f = fixture(); await expect(f.service.purchase('fictional-salon', { ...input, type: 'treatment', treatment_id: ownerId })).rejects.toThrow('available treatment');
    expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('requires both owner opt-in and the artist payment capability', async () => {
    const f = fixture(); f.shop.enabled = false;
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow('not selling');
    f.shop.enabled = true; f.stripe.accounts.retrieve.mockResolvedValue({ charges_enabled: false });
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow('cannot take');
    expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('cannot enable sales using a stale payment setup flag', async () => {
    const f = fixture(); f.shop.enabled = false; f.stripe.accounts.retrieve.mockResolvedValue({ charges_enabled: false });
    await expect(f.service.saveSettings(ownerId, { enabled: true, expires_months: 6 })).rejects.toThrow('Finish payment setup');
    expect(f.store.saveShop).not.toHaveBeenCalled();
  });
  it('keeps one checkout request after a lost attach and preserves its payload and key', async () => {
    const f = fixture(); f.failAttach(true);
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow('lost save');
    f.failAttach(false); f.advance(300000);
    const result = await f.service.purchase('fictional-salon', input);
    expect(result.checkout_url).toBe('https://checkout.stripe.com/fixture');
    expect(f.stripe.checkout.sessions.create.mock.calls[0]).toEqual(f.stripe.checkout.sessions.create.mock.calls[1]);
    await f.service.purchase('fictional-salon', input);
    expect(f.stripe.checkout.sessions.create).toHaveBeenCalledTimes(2);
  });
  it('does not create again beyond the provider idempotency window', async () => {
    const f = fixture(); f.failAttach(true);
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow(); f.advance(24 * 3600000);
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow('needs checking');
    expect(f.stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });
  it('rejects another token, slug and edited repeat purchase', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    await expect(f.service.purchase('fictional-salon', { ...input, token: 'b'.repeat(64) })).rejects.toThrow('not found');
    await expect(f.service.purchase('another-salon', input)).rejects.toThrow('not found');
    await expect(f.service.purchase('fictional-salon', { ...input, amount_cents: 10000 })).rejects.toThrow('differ');
    await expect(f.service.status('fictional-salon', orderId, 'b'.repeat(64))).rejects.toThrow('not found');
  });
  it('returns masked delivery destinations only to the verified buyer', async () => {
    const f = fixture();
    Object.assign(f.owner, { email: 'private-owner@example.test', phone: 'private-phone', social_links: { instagram: '@fictional.artist' } });
    await f.pay();
    const result = await f.service.status('fictional-salon', orderId, input.token);
    expect(result).toMatchObject({ recipient_name: 'Fictional Recipient', delivery_mode: 'recipient', gift_destination: 'r***@example.test', receipt_destination: 'b***@example.test', presentation: { support_url: 'https://www.instagram.com/fictional.artist/' } });
    expect(JSON.stringify(result)).not.toContain('private-owner');
    expect(JSON.stringify(result)).not.toContain('private-phone');
    expect(JSON.stringify(result)).not.toContain(input.recipient_email);
    expect(JSON.stringify(result)).not.toContain(input.purchaser_email);
    f.store.owner.mockClear();
    await expect(f.service.status('fictional-salon', orderId, 'b'.repeat(64))).rejects.toThrow('not found');
    expect(f.store.owner).not.toHaveBeenCalled();
  });
  it('never issues an unpaid or cancelled checkout', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    expect((await f.service.status('fictional-salon', orderId, input.token)).voucher).toBe(null);
    f.session.status = 'expired';
    expect((await f.service.status('fictional-salon', orderId, input.token)).status).toBe('expired');
    expect(f.store.settle).not.toHaveBeenCalled(); expect(f.send).not.toHaveBeenCalled();
  });
  it('expires an unpaid checkout, but preserves a payment that wins the cancellation race', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    expect((await f.service.cancelCheckout('fictional-salon', orderId, input.token)).status).toBe('expired');
    const g = fixture(); await g.service.purchase('fictional-salon', input);
    g.stripe.checkout.sessions.expire.mockImplementation(async () => { g.session.payment_status = 'paid'; g.session.status = 'complete'; const error = new Error('completed'); error.code = 'checkout_session_not_expireable'; throw error; });
    expect((await g.service.cancelCheckout('fictional-salon', orderId, input.token)).status).toBe('paid');
    expect(g.store.settle).toHaveBeenCalledOnce();
  });
  it('ignores browser-shaped paid claims and uses provider state on webhook receipt', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    await f.service.handleEvent({ type: 'checkout.session.completed', data: { object: { ...f.session, payment_status: 'paid' } } });
    expect(f.store.settle).not.toHaveBeenCalled(); expect(f.stripe.checkout.sessions.retrieve).toHaveBeenCalled();
    f.session.payment_status = 'paid'; await f.service.handleEvent({ type: 'checkout.session.completed', data: { object: f.session } });
    expect(f.store.settle).toHaveBeenCalledOnce(); expect(f.order.status).toBe('paid');
    expect(f.send).not.toHaveBeenCalled(); // The transaction committed an outbox for the worker.
  });
  it('rejects a connected-account event for a platform destination charge', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    await expect(f.service.handleEvent({ type: 'checkout.session.completed', account: 'acct_other', data: { object: f.session } })).rejects.toThrow('account mismatch');
    expect(f.store.settle).not.toHaveBeenCalled();
  });
});

describe('provider proof, delivery and refunds', () => {
  it('checks amount, currency, ownership, intent, charge and transfer destination', async () => {
    const f = fixture(); await f.pay();
    expect(verifyVoucherPayment(f.order, f.session, f.intent, f.charge).intent).toBe('pi_voucher');
    for (const patch of [{ amount_total: 1 }, { currency: 'usd' }, { client_reference_id: ownerId }, { payment_status: 'unpaid' }, { metadata: { ...f.session.metadata, beautician_id: 'other' } }]) {
      expect(() => verifyVoucherPayment(f.order, { ...f.session, ...patch }, f.intent, f.charge)).toThrow('could not be verified');
    }
    for (const patch of [{ amount_received: 4999 }, { status: 'processing' }, { transfer_data: { destination: 'acct_other' } }, { metadata: {} }]) {
      expect(() => verifyVoucherPayment(f.order, f.session, { ...f.intent, ...patch }, f.charge)).toThrow('could not be verified');
    }
    expect(() => verifyVoucherPayment(f.order, f.session, f.intent, { ...f.charge, amount_refunded: 5001 })).toThrow();
  });
  it('reuses frozen email content and provider key after an accepted response cannot be saved', async () => {
    const f = fixture(); await f.pay(); f.failFinish(true);
    await expect(f.service.deliver('delivery-1')).rejects.toThrow('lost send save');
    f.order.message = 'A later edit'; f.failFinish(false); await f.service.deliver('delivery-1');
    expect(f.send.mock.calls[0]).toEqual(f.send.mock.calls[1]); expect(f.accepted).toBe(1);
    expect(f.send.mock.calls[0][0].attemptDeadlineAt).toBe(new Date(Date.parse(f.deliveries[0].first_attempt_at) + 23 * 3600000).toISOString());
    expect(f.deliveries[0].status).toBe('sent');
  });
  it('claims concurrent delivery once and refuses to send without a saved payload', async () => {
    const f = fixture(); await f.pay(); f.failBegin(true);
    await expect(f.service.deliver('delivery-1')).rejects.toThrow('before send'); expect(f.send).not.toHaveBeenCalled();
    f.failBegin(false); await Promise.all([f.service.deliver('delivery-1'), f.service.deliver('delivery-1')]);
    expect(f.send).toHaveBeenCalledOnce();
  });
  it('checks lease and provider retry age again after a stalled begin response', async () => {
    for (const delay of [3 * 60000, 24 * 3600000]) {
      const f = fixture(); await f.pay(); const begin = f.store.beginDelivery;
      f.store.beginDelivery = async (...args) => { const row = await begin(...args); f.advance(delay); return row; };
      await expect(f.service.deliver('delivery-1')).rejects.toThrow('window expired'); expect(f.send).not.toHaveBeenCalled();
    }
  });
  it('suppresses email when a refund cancels the voucher', async () => {
    const f = fixture(); await f.pay(); f.order.status = 'refund_pending'; f.voucher.status = 'cancelled';
    await f.service.deliver('delivery-1'); expect(f.send).not.toHaveBeenCalled();
  });
  it('does not resend stale balance information after an uncertain email and later partial refund', async () => {
    const f = fixture(); await f.pay(); f.failFinish(true); await expect(f.service.deliver('delivery-1')).rejects.toThrow();
    f.failFinish(false); f.voucher.remaining_cents = 4000;
    await f.service.deliver('delivery-1');
    expect(f.send).toHaveBeenCalledOnce(); expect(f.deliveries[0].status).toBe('needs_review');
  });
  it('records external partial refunds using the retrieved charge and handles replay', async () => {
    const f = fixture(); await f.pay(); f.charge.amount_refunded = 1200;
    const event = { type: 'charge.refunded', data: { object: { ...f.charge, metadata: { voucher_order_id: orderId } } } };
    await f.service.handleEvent(event); await f.service.handleEvent(event);
    expect(f.order.refunded_cents).toBe(1200); expect(f.order.status).toBe('partially_refunded');
  });
  it('requires owner scope and completes an unused refund through the artist destination', async () => {
    const f = fixture(); await f.pay();
    await expect(f.service.refund(orderId, 'other')).rejects.toThrow('not found');
    expect(f.stripe.refunds.create).not.toHaveBeenCalled();
    expect((await f.service.refund(orderId, ownerId)).status).toBe('refunded');
    expect(f.stripe.refunds.create.mock.calls[0][0]).toMatchObject({ payment_intent: 'pi_voucher', amount: 5000, reverse_transfer: true });
    expect(f.stripe.refunds.create.mock.calls[0][0]).not.toHaveProperty('refund_application_fee');
    expect(f.stripe.applicationFees.createRefund.mock.calls[0][1].amount).toBe(75);
    expect(f.order.refund_fee_status).toBe('complete');
    expect(f.voucher.status).toBe('cancelled');
  });
  it('recovers an accepted fee refund without reversing the transfer twice', async () => {
    const f = fixture(); await f.pay();
    const patch = f.store.patch;
    let failed = false;
    f.store.patch = async (id, update) => { if (update.refund_fee_status === 'complete' && !failed) { failed = true; throw Error('lost fee receipt'); } return patch(id, update); };
    await f.service.refund(orderId, ownerId);
    expect(f.order.status).toBe('refunded'); expect(f.order.refund_fee_status).toBe('pending');
    f.stripe.applicationFees.listRefunds.mockResolvedValue({ data: [{ id: 'fr_voucher', fee: 'fee_voucher', amount: 75, metadata: { voucher_order_id: orderId } }] });
    await f.service.process();
    expect(f.order.refund_fee_status).toBe('complete');
    expect(f.stripe.refunds.create).toHaveBeenCalledOnce(); expect(f.stripe.applicationFees.createRefund).toHaveBeenCalledOnce();
  });
  it('keeps an immediate refund pending while Stripe creates the expected fee, then reverses once', async () => {
    const f = fixture(); await f.pay(); f.charge.application_fee = null;
    expect((await f.service.refund(orderId, ownerId)).status).toBe('refund_pending');
    expect(f.voucher.status).toBe('cancelled'); expect(f.order.refund_fee_payload).toBeUndefined();
    expect(f.stripe.refunds.create).not.toHaveBeenCalled(); expect(f.stripe.applicationFees.retrieve).not.toHaveBeenCalled();
    await expect(f.service.process()).rejects.toThrow('need retry');
    expect(f.stripe.refunds.create).not.toHaveBeenCalled();
    f.charge.application_fee = 'fee_voucher';
    await f.service.process(); await f.service.process();
    expect(f.order.status).toBe('refunded'); expect(f.order.refund_fee_status).toBe('complete');
    expect(f.stripe.refunds.create).toHaveBeenCalledOnce(); expect(f.stripe.applicationFees.createRefund).toHaveBeenCalledOnce();
  });
  it.each([0, null])('preserves a provider-confirmed zero-fee refund when the requested fee is %s', async expectedFee => {
    const f = fixture(); await f.pay(); f.charge.application_fee = null; f.charge.application_fee_amount = expectedFee;
    expect((await f.service.refund(orderId, ownerId)).status).toBe('refunded');
    expect(f.order.refund_fee_payload).toEqual({ fee_id: null, amount: 0 }); expect(f.order.refund_fee_status).toBe('not_needed');
    expect(f.stripe.applicationFees.retrieve).not.toHaveBeenCalled(); expect(f.stripe.applicationFees.createRefund).not.toHaveBeenCalled();
    expect(f.stripe.refunds.create).toHaveBeenCalledOnce();
  });
  it('does not infer a zero fee from an omitted provider amount', async () => {
    const f = fixture(); await f.pay(); f.charge.application_fee = null; delete f.charge.application_fee_amount;
    expect((await f.service.refund(orderId, ownerId)).status).toBe('refund_pending');
    expect(f.stripe.refunds.create).not.toHaveBeenCalled(); expect(f.order.refund_fee_payload).toBeUndefined();
  });
  it('escapes recipient text and includes the booking link without buyer bearer tokens', async () => {
    const f = fixture(); await f.pay();
    const mail = voucherDeliveryEmail({ ...f.order, message: '<script>alert(1)</script>', recipient_name: '<img>' }, f.voucher, 'recipient', 'https://app.example.test');
    expect(mail.html).not.toContain('<script>'); expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.text).toContain('https://app.example.test/book/fictional-salon');
    expect(mail.text).not.toContain(input.token);
  });
  it('exports closure references without customer emails, names, codes or checkout bearer tokens', async () => {
    const f = fixture(); await f.pay(); const rows = await f.service.deletionInventory(ownerId);
    expect(rows[0]).toMatchObject({ outstanding_cents: 5000, beautician_id: ownerId, checkout_session_id: 'cs_voucher' });
    const text = JSON.stringify(rows); expect(text).not.toContain('Fictional'); expect(text).not.toContain('@'); expect(text).not.toContain(input.token); expect(text).not.toContain('GIFT-');
    f.store.ownerOrders.mockRejectedValue(new Error('Database unavailable'));
    await expect(f.service.deletionInventory(ownerId)).rejects.toThrow('Database unavailable');
  });
  it('blocks closure with outstanding credit, then reconciles an external refund before allowing it', async () => {
    const f = fixture(); await f.pay();
    await expect(f.service.closeOwnerCheckouts(ownerId)).rejects.toMatchObject({ code: 'voucher_credit_outstanding' });
    f.charge.amount_refunded = 5000;
    await expect(f.service.closeOwnerCheckouts(ownerId)).resolves.toEqual({ checked: 1 });
  });
  it('closes unpaid sessions and compensates a new payment racing account closure', async () => {
    const f = fixture(); await f.service.purchase('fictional-salon', input);
    await expect(f.service.closeOwnerCheckouts(ownerId)).resolves.toEqual({ checked: 1 }); expect(f.order.status).toBe('expired');
    const g = fixture(); await g.service.purchase('fictional-salon', input);
    g.stripe.checkout.sessions.expire.mockImplementation(async () => { g.session.payment_status = 'paid'; g.session.status = 'complete'; const error = new Error('completed'); error.code = 'checkout_session_not_expireable'; throw error; });
    await expect(g.service.closeOwnerCheckouts(ownerId)).resolves.toEqual({ checked: 1 });
    expect(g.order.status).toBe('refunded'); expect(g.send).not.toHaveBeenCalled();
  });
  it('blocks new orders and sends after account deletion intent', async () => {
    const f = fixture(); f.store.deleting.mockResolvedValue(true);
    await expect(f.service.purchase('fictional-salon', input)).rejects.toThrow('not selling');
    expect(f.stripe.checkout.sessions.create).not.toHaveBeenCalled();
    f.store.deleting.mockResolvedValue(false); await f.pay(); f.store.deleting.mockResolvedValue(true);
    await f.service.deliver('delivery-1'); expect(f.send).not.toHaveBeenCalled();
  });
});
