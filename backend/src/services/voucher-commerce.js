import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { supabase } from '../config.js';
import { sendEmail } from './notifications.js';
import { estimateStripeFee } from '../lib/platform-fees.js';
import { giftDeliveryMode, maskedGiftEmail, publicGiftPresentation } from '../lib/voucher-presentation.js';
import { VOUCHER_AMOUNTS, VoucherCommerceError, giftVoucherUrl, orderFingerprint, providerId, tokenHash, verifyVoucherPayment, voucherCheckoutPayload, voucherDeliveryEmail } from '../lib/voucher-commerce.js';

const checked = async query => { const { data, error } = await query; if (error) throw error; return data; };
const first = async query => (await checked(query))?.[0] || null;
const HOUR = 3600000;
const ownerFields = 'id,booking_slug,business_name,first_name,logo_url,social_links,stripe_account_id,stripe_onboarding_complete';

export function createVoucherCommerceStore(db) {
  return {
    owner: id => checked(db.from('beauticians').select(ownerFields).eq('id', id).maybeSingle()),
    bySlug: slug => checked(db.from('beauticians').select(ownerFields).eq('booking_slug', slug).maybeSingle()),
    deleting: async id => !!(await checked(db.from('account_deletions').select('id').eq('beautician_id', id).limit(1)))?.length,
    ownerOrders: (owner, offset) => checked(db.from('gift_voucher_orders').select('*,voucher:gift_vouchers!gift_voucher_orders_voucher_id_fkey(remaining_cents,status,expires_at)').eq('beautician_id', owner).order('id').range(offset, offset + 199)),
    shop: id => checked(db.from('gift_voucher_shops').select('*').eq('beautician_id', id).maybeSingle()),
    saveShop: (id, value) => checked(db.from('gift_voucher_shops').upsert({ ...value, beautician_id: id, updated_at: new Date().toISOString() }).select().single()),
    treatments: id => checked(db.from('treatments').select('id,name,price_cents').eq('beautician_id', id).eq('is_active', true).gt('price_cents', 0).order('name')),
    order: id => checked(db.from('gift_voucher_orders').select('*').eq('id', id).maybeSingle()),
    byIntent: id => checked(db.from('gift_voucher_orders').select('*').eq('stripe_payment_intent_id', id).maybeSingle()),
    async ensure(row) {
      const { data, error } = await db.from('gift_voucher_orders').insert(row).select().single();
      if (!error) return data;
      if (error.code !== '23505') throw error;
      return checked(db.from('gift_voucher_orders').select('*').eq('id', row.id).single());
    },
    attach: (id, session) => first(db.rpc('attach_gift_voucher_checkout', { p_id: id, p_session: session.id, p_url: session.url || null })),
    settle: (order, payment, paidAt) => first(db.rpc('settle_gift_voucher_order', { p_id: order.id, p_owner: order.beautician_id,
      p_session: order.checkout_session_id, p_intent: payment.intent, p_charge: payment.charge, p_amount: order.amount_cents, p_refunded: payment.refunded, p_paid_at: paidAt })),
    patch: (id, patch) => checked(db.from('gift_voucher_orders').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select().single()),
    expire: id => checked(db.from('gift_voucher_orders').update({ status: 'expired', checkout_payload: null, checkout_url: null, checked_at: new Date().toISOString() }).eq('id', id).eq('status', 'pending')),
    voucher: id => checked(db.from('gift_vouchers').select('*').eq('id', id).maybeSingle()),
    gift: (owner, token) => checked(db.from('gift_vouchers').select('*').eq('beautician_id', owner).eq('gift_token', token).maybeSingle()),
    manualDelivery: id => checked(db.from('gift_voucher_deliveries').select('status,sent_at,delivery_email').eq('voucher_id', id).maybeSingle()),
    queueManual: (owner, id, input) => first(db.rpc('queue_manual_gift_voucher', { p_owner: owner, p_voucher: id, p_email: input.email, p_request: input.request_id, p_confirm: input.confirm_another_copy })),
    list: (owner, offset = 0) => checked(db.from('gift_voucher_orders').select('id,status,amount_cents,refunded_cents,voucher_id,purchaser_name,recipient_name,created_at,paid_at,attention_reason,refund_fee_status,delivery:gift_voucher_deliveries(kind,status)').eq('beautician_id', owner).order('created_at', { ascending: false }).order('id').range(offset, offset + 99)),
    deliveries: id => checked(db.from('gift_voucher_deliveries').select('*').eq('order_id', id).order('kind')),
    dueOrders: () => checked(db.from('gift_voucher_orders').select('*').or('status.in.(pending,refund_pending),refund_fee_status.eq.pending').order('checked_at').limit(10)),
    dueDeliveries: now => checked(db.from('gift_voucher_deliveries').select('id,order_id').in('status', ['pending', 'sending']).lte('next_attempt_at', now).order('next_attempt_at').limit(20)),
    async needsReview() {
      const [mail, fees] = await Promise.all([
        checked(db.from('gift_voucher_deliveries').select('id').eq('status', 'needs_review').limit(1)),
        checked(db.from('gift_voucher_orders').select('id').eq('refund_fee_status', 'needs_review').limit(1)),
      ]);
      return !!(mail?.length || fees?.length);
    },
    claimDelivery: id => first(db.rpc('claim_gift_voucher_delivery', { p_id: id, p_lease: randomUUID() })),
    beginDelivery: (row, payload) => first(db.rpc('begin_gift_voucher_delivery', { p_id: row.id, p_lease: row.lease_token, p_payload: payload })),
    async finishDelivery(row, patch) {
      const rows = await checked(db.from('gift_voucher_deliveries').update({ ...patch, lease_token: null, lease_until: null })
        .eq('id', row.id).eq('status', 'sending').eq('lease_token', row.lease_token).select('id'));
      if (!rows?.length) throw new Error('Voucher delivery lease changed');
    },
    retryDelivery: (id, owner, confirm) => checked(db.rpc('retry_gift_voucher_delivery', { p_order: id, p_owner: owner, p_confirm: confirm })),
    prepareRefund: (id, owner) => first(db.rpc('prepare_gift_voucher_refund', { p_id: id, p_owner: owner })),
    pruneDeliveryPayloads: before => checked(db.from('gift_voucher_deliveries').update({ payload: null }).in('status', ['sent', 'skipped', 'needs_review']).lt('first_attempt_at', before).not('payload', 'is', null)),
  };
}

export function createVoucherCommerce({ store, stripe, send = sendEmail, now = () => new Date(), appUrl = process.env.FRONTEND_URL || 'https://app.florrie.ai', emailReady = () => !!process.env.RESEND_API_KEY }) {
  const ready = owner => !!stripe && emailReady() && !!owner?.booking_slug && !!owner.stripe_account_id && owner.stripe_onboarding_complete;
  function assertToken(order, slug, token) {
    if (!order || order.booking_slug !== slug || !/^[a-f0-9]{64}$/.test(token || '') || order.token_hash !== tokenHash(token)) throw new VoucherCommerceError('Voucher purchase not found.', 404);
  }
  async function settings(ownerId) {
    const owner = await store.owner(ownerId);
    if (!owner) throw new VoucherCommerceError('Business not found.', 404);
    const shop = await store.shop(ownerId);
    return { enabled: !!shop?.enabled, expires_months: shop?.expires_months || 6, ready: ready(owner),
      stripe_ready: !!owner.stripe_account_id && owner.stripe_onboarding_complete,
      email_ready: emailReady(), url: owner.booking_slug ? new URL(`/gift-vouchers/${encodeURIComponent(owner.booking_slug)}`, appUrl).href : null };
  }
  async function saveSettings(ownerId, input) {
    const current = await settings(ownerId);
    if (input.enabled && !current.ready) throw new VoucherCommerceError('Finish payment setup before turning on online vouchers.', 409);
    if (input.enabled) {
      const owner = await store.owner(ownerId), account = await stripe.accounts.retrieve(owner.stripe_account_id);
      if (!account.charges_enabled || account.capabilities?.transfers !== 'active') throw new VoucherCommerceError('Finish payment setup before turning on online vouchers.', 409);
    }
    await store.saveShop(ownerId, input); return settings(ownerId);
  }
  async function catalogue(slug) {
    const owner = await store.bySlug(slug);
    if (!owner) throw new VoucherCommerceError('Voucher page not found.', 404);
    const shop = await store.shop(owner.id);
    const available = ready(owner) && shop?.enabled === true && !await store.deleting(owner.id);
    return { business_name: owner.business_name || owner.first_name, available, presentation: publicGiftPresentation(owner),
      expires_months: shop?.expires_months || 6, amounts: available ? VOUCHER_AMOUNTS : [],
      treatments: available ? await store.treatments(owner.id) : [] };
  }
  async function ensureSession(order) {
    if (!stripe) throw new VoucherCommerceError('Payments are unavailable. Try again later.', 503);
    if (order.checkout_session_id) return { order, session: await stripe.checkout.sessions.retrieve(order.checkout_session_id, { expand: ['payment_intent.latest_charge'] }) };
    if (!order.checkout_payload || +now() - Date.parse(order.created_at) >= 23 * HOUR) {
      await store.patch(order.id, { attention_reason: 'checkout_lookup_required', checkout_payload: null, checked_at: now().toISOString() });
      throw new VoucherCommerceError('This checkout needs checking by the business. Please contact them before trying another payment.', 409);
    }
    const session = await stripe.checkout.sessions.create(order.checkout_payload, { idempotencyKey: `gift-voucher-checkout/v1/${order.id}`, timeout: 15000, maxNetworkRetries: 1 });
    if (session.metadata?.voucher_order_id !== order.id || session.metadata?.beautician_id !== order.beautician_id || session.client_reference_id !== order.id) throw new Error('Voucher checkout ownership mismatch');
    return { order: await store.attach(order.id, session), session };
  }
  async function purchase(slug, input) {
    let order = await store.order(input.request_id);
    if (order) {
      assertToken(order, slug, input.token);
      if (order.input_hash !== orderFingerprint(input)) throw new VoucherCommerceError('These details differ from your earlier checkout. Open that checkout before making another purchase.');
      if (order.status === 'pending' && await store.deleting(order.beautician_id)) throw new VoucherCommerceError('This business is closing its voucher checkout. Contact the business before making another payment.');
    } else {
      const owner = await store.bySlug(slug), shop = owner && await store.shop(owner.id);
      if (!ready(owner) || !shop?.enabled) throw new VoucherCommerceError('This business is not selling vouchers online at the moment.', 409);
      if (await store.deleting(owner.id)) throw new VoucherCommerceError('This business is not selling vouchers online at the moment.', 409);
      const account = await stripe.accounts.retrieve(owner.stripe_account_id);
      if (!account.charges_enabled || account.capabilities?.transfers !== 'active') throw new VoucherCommerceError('This business cannot take voucher payments at the moment.', 409);
      const treatment = input.type === 'treatment' ? (await store.treatments(owner.id)).find(t => t.id === input.treatment_id) : null;
      if (input.type === 'treatment' && (!treatment || !Number.isSafeInteger(treatment.price_cents) || treatment.price_cents <= 0 || treatment.price_cents > 1000000)) throw new VoucherCommerceError('Choose an available treatment with a price.', 400);
      const row = { id: input.request_id, beautician_id: owner.id, token_hash: tokenHash(input.token), input_hash: orderFingerprint(input),
        booking_slug: slug, business_name: owner.business_name || owner.first_name || 'Your artist', stripe_account_id: owner.stripe_account_id,
        type: input.type, treatment_id: treatment?.id || null, treatment_name: treatment?.name || null,
        amount_cents: treatment?.price_cents || input.amount_cents, expires_months: shop.expires_months,
        purchaser_name: input.purchaser_name, purchaser_email: input.purchaser_email, recipient_name: input.recipient_name, recipient_email: input.recipient_email,
        message: input.message, created_at: now().toISOString() };
      row.checkout_payload = voucherCheckoutPayload(row, input.token, appUrl, now());
      order = await store.ensure(row);
      assertToken(order, slug, input.token);
      if (order.input_hash !== row.input_hash) throw new VoucherCommerceError('The earlier checkout has different details.');
    }
    if (order.status !== 'pending') return { purchase_id: order.id, status: order.status };
    const result = await ensureSession(order);
    if (result.session.payment_status === 'paid' || result.session.status === 'expired') {
      const updated = await reconcile(result.order, result.session);
      return { purchase_id: updated.id, status: updated.status };
    }
    return { purchase_id: order.id, status: 'pending', checkout_url: result.session.url };
  }
  async function reconcile(order, knownSession = null) {
    const result = knownSession ? { order, session: knownSession } : await ensureSession(order);
    order = result.order; const session = result.session;
    if (session.id !== order.checkout_session_id || session.metadata?.voucher_order_id !== order.id || session.metadata?.beautician_id !== order.beautician_id) throw new Error('Voucher checkout mismatch');
    if (session.payment_status === 'paid') {
      const intent = typeof session.payment_intent === 'object' ? session.payment_intent : await stripe.paymentIntents.retrieve(session.payment_intent, { expand: ['latest_charge'] });
      const charge = typeof intent?.latest_charge === 'object' ? intent.latest_charge : await stripe.charges.retrieve(providerId(intent?.latest_charge));
      const payment = verifyVoucherPayment(order, session, intent, charge);
      const paidAt = Number.isSafeInteger(charge.created) && charge.created > 0 ? new Date(charge.created * 1000).toISOString() : now().toISOString();
      return store.settle(order, payment, paidAt);
    }
    if (session.status === 'expired') await store.expire(order.id);
    else await store.patch(order.id, { checked_at: now().toISOString() });
    return await store.order(order.id);
  }
  async function status(slug, id, token) {
    let order = await store.order(id); assertToken(order, slug, token);
    order = await reconcile(order);
    const voucher = order.voucher_id ? await store.voucher(order.voucher_id) : null;
    const delivery = await store.deliveries(order.id);
    const presentation = await store.owner(order.beautician_id).then(publicGiftPresentation).catch(() => null);
    return { purchase_id: order.id, status: order.status, business_name: order.business_name, amount_cents: order.amount_cents,
      recipient_name: order.recipient_name, delivery_mode: giftDeliveryMode(order), paid_at: order.paid_at || null, presentation,
      gift_destination: maskedGiftEmail(order.recipient_email), receipt_destination: maskedGiftEmail(order.purchaser_email),
      refunded_cents: order.refunded_cents, checkout_url: order.status === 'pending' && !await store.deleting(order.beautician_id) ? order.checkout_url : null,
      voucher: voucher ? { code: voucher.code, remaining_cents: voucher.remaining_cents, expires_at: voucher.expires_at, treatment_name: voucher.treatment_name, status: voucher.status, gift_url: giftVoucherUrl(slug, voucher, appUrl) } : null,
      delivery: delivery.map(d => ({ kind: d.kind, status: d.status })), attention: !!order.attention_reason };
  }
  async function gift(slug, token) {
    const owner = await store.bySlug(slug);
    if (!owner || await store.deleting(owner.id)) throw new VoucherCommerceError('This gift card is unavailable. Contact the business.', 404);
    const voucher = await store.gift(owner.id, token);
    if (!voucher) throw new VoucherCommerceError('Gift card not found. Open the full link you were sent.', 404);
    const active = voucher.status === 'active' && voucher.remaining_cents > 0 && (!voucher.expires_at || Date.parse(voucher.expires_at) > +now());
    return { business_name: owner.business_name || owner.first_name, presentation: publicGiftPresentation(owner), recipient_name: voucher.recipient_name, purchaser_name: voucher.purchaser_name,
      message: voucher.message, amount_cents: voucher.amount_cents, remaining_cents: voucher.remaining_cents, treatment_name: voucher.treatment_name,
      expires_at: voucher.expires_at, status: active ? 'active' : voucher.status === 'active' ? voucher.remaining_cents <= 0 ? 'redeemed' : 'expired' : voucher.status,
      code: active ? voucher.code : null, gift_url: giftVoucherUrl(slug, voucher, appUrl) };
  }
  async function ownerGift(ownerId, id) {
    const voucher = await store.voucher(id), owner = await store.owner(ownerId);
    if (!owner || !voucher || voucher.beautician_id !== ownerId || await store.deleting(ownerId)) throw new VoucherCommerceError('Gift card not found.', 404);
    return { gift_url: giftVoucherUrl(owner.booking_slug, voucher, appUrl), delivery: voucher.purchase_order_id ? null : await store.manualDelivery(id),
      order_delivery: voucher.purchase_order_id ? (await store.deliveries(voucher.purchase_order_id)).map(({ kind, status }) => ({ kind, status })) : [],
      email_ready: emailReady() };
  }
  async function sendManualGift(ownerId, id, input) {
    if (!emailReady()) throw new VoucherCommerceError('Email delivery is unavailable. You can still share the gift link.', 503);
    const row = await store.queueManual(ownerId, id, input);
    if (!row) throw new VoucherCommerceError('Gift delivery could not be queued. Try again.', 503);
    // Once queued, provider downtime is recoverable by the outbox scheduler.
    try { await deliver(row.id); } catch { /* The persisted status is shown below. */ }
    return ownerGift(ownerId, id);
  }
  async function cancelCheckout(slug, id, token) {
    const order = await store.order(id); assertToken(order, slug, token);
    const result = await ensureSession(order);
    if (result.session.status === 'open' && result.session.payment_status !== 'paid') {
      try { await stripe.checkout.sessions.expire(result.session.id, {}, { idempotencyKey: `gift-voucher-cancel/v1/${order.id}`, timeout: 15000, maxNetworkRetries: 1 }); }
      catch (error) { if (!['checkout_session_not_expireable', 'resource_missing'].includes(error.code)) throw error; }
    }
    // A concurrent payment takes precedence over the buyer's cancel request.
    return status(slug, id, token);
  }
  async function deliver(id) {
    let row = await store.claimDelivery(id);
    if (!row) return false;
    try {
      let order, voucher;
      if (row.order_id) {
        order = await store.order(row.order_id);
        voucher = order?.voucher_id ? await store.voucher(order.voucher_id) : null;
      } else {
        voucher = await store.voucher(row.voucher_id);
        const owner = voucher ? await store.owner(voucher.beautician_id) : null;
        if (owner && voucher && !voucher.purchase_order_id) order = { ...voucher, booking_slug: owner.booking_slug, business_name: owner.business_name || owner.first_name,
          status: 'paid', recipient_email: row.delivery_email, voucher_id: voucher.id };
      }
      if (!order || await store.deleting(order.beautician_id) || !['paid', 'partially_refunded'].includes(order.status) || !voucher || voucher.status !== 'active' || voucher.remaining_cents <= 0) {
        await store.finishDelivery(row, { status: 'skipped' }); return false;
      }
      if (row.payload && row.payload.balance_cents !== voucher.remaining_cents) {
        await store.finishDelivery(row, { status: 'needs_review', last_error: 'Voucher balance changed after an uncertain email delivery' }); return false;
      }
      const presentation = row.payload ? null : await store.owner(order.beautician_id).then(publicGiftPresentation).catch(() => null);
      const sending = await store.beginDelivery(row, row.payload || { mail: voucherDeliveryEmail(order, voucher, row.kind, appUrl, presentation), balance_cents: voucher.remaining_cents }, now().toISOString());
      if (!sending) throw new Error('Voucher delivery needs review');
      row = sending;
      // sendEmail has at most three 8-second attempts and two 1-second waits.
      // Re-check after the database response in case it stalled beyond the lease.
      const leaseUntil = Date.parse(row.lease_until), firstAttempt = Date.parse(row.first_attempt_at), currentTime = +now();
      if (!Number.isFinite(leaseUntil) || !Number.isFinite(firstAttempt) || leaseUntil - currentTime < 40000 || currentTime - firstAttempt >= 23 * HOUR) throw new Error('Voucher delivery window expired');
      const receipt = await send({ ...row.payload.mail, idempotencyKey: `gift-voucher-email/v1/${row.id}/${row.generation}`, timeoutMs: 8000,
        attemptDeadlineAt: new Date(firstAttempt + 23 * HOUR).toISOString() });
      if (!receipt?.id) throw new Error('Voucher email acceptance was not confirmed');
      await store.finishDelivery(row, { status: 'sent', provider_id: receipt.id, sent_at: now().toISOString(), last_error: null });
      return true;
    } catch (error) {
      await store.finishDelivery(row, { status: 'pending', next_attempt_at: new Date(+now() + 5 * 60000).toISOString(), last_error: 'Email delivery will retry' }).catch(() => {});
      throw error;
    }
  }
  async function deliverOrder(id) {
    let errors = 0;
    for (const row of await store.deliveries(id)) { try { await deliver(row.id); } catch { errors++; } }
    return { pending: errors > 0 };
  }
  async function retryDelivery(id, owner, confirm = false) {
    await store.retryDelivery(id, owner, confirm);
    return deliverOrder(id);
  }
  async function finishRefund(order) {
    order = await reconcile(order);
    if (order.status !== 'refund_pending') return finishFeeRefund(order);
    if (!order.refund_fee_payload) {
      const charge = await stripe.charges.retrieve(order.stripe_charge_id);
      const feeId = providerId(charge.application_fee);
      const expectedFee = charge.application_fee_amount;
      if (expectedFee !== null && (!Number.isSafeInteger(expectedFee) || expectedFee < 0 || expectedFee > order.amount_cents)) throw new Error('Voucher application fee amount is unavailable');
      // Stripe can expose the requested amount before creating the fee object.
      // Keep the saved refund pending until its fee return can also be planned.
      if (!feeId && expectedFee > 0) throw new Error('Voucher application fee is not ready');
      if (feeId) {
        const fee = await stripe.applicationFees.retrieve(feeId);
        if (providerId(fee.account) !== order.stripe_account_id || fee.currency !== 'gbp' || !Number.isSafeInteger(fee.amount)
          || !Number.isSafeInteger(fee.amount_refunded) || fee.amount_refunded < 0 || fee.amount_refunded > fee.amount) throw new Error('Voucher application fee mismatch');
        // Match the existing appointment policy: return Florrie's portion,
        // retaining the Stripe processing estimate, which Stripe does not return.
        const amount = Math.max(0, fee.amount - estimateStripeFee(order.amount_cents) - fee.amount_refunded);
        order = await store.patch(order.id, { refund_fee_payload: { fee_id: feeId, amount }, refund_fee_status: amount ? 'pending' : 'not_needed' });
      } else {
        order = await store.patch(order.id, { refund_fee_payload: { fee_id: null, amount: 0 }, refund_fee_status: 'not_needed' });
      }
    }
    let refund = order.refund_id ? await stripe.refunds.retrieve(order.refund_id) : null;
    if (!refund) {
      // Recover a provider success whose response was lost before considering
      // another create. The stable key remains bounded by Stripe's window.
      const refunds = await stripe.refunds.list({ payment_intent: order.stripe_payment_intent_id, limit: 100 });
      refund = refunds.data?.find(r => r.metadata?.voucher_order_id === order.id);
      if (!refund && +now() - Date.parse(order.refund_requested_at) >= 23 * HOUR) {
        return store.patch(order.id, { attention_reason: 'refund_lookup_required', checked_at: now().toISOString() });
      }
      if (!refund) refund = await stripe.refunds.create({ payment_intent: order.stripe_payment_intent_id, amount: order.amount_cents,
        reverse_transfer: true, metadata: { voucher_order_id: order.id, beautician_id: order.beautician_id } },
      { idempotencyKey: `gift-voucher-refund/v1/${order.id}`, timeout: 15000, maxNetworkRetries: 1 });
      await store.patch(order.id, { refund_id: refund.id });
    }
    if (providerId(refund.payment_intent) !== order.stripe_payment_intent_id || refund.amount !== order.amount_cents) throw new Error('Voucher refund mismatch');
    if (['failed', 'canceled'].includes(refund.status)) return store.patch(order.id, { attention_reason: 'refund_failed', checked_at: now().toISOString() });
    return finishFeeRefund(await reconcile(order));
  }
  async function finishFeeRefund(order) {
    if (order.status !== 'refunded' || order.refund_fee_status !== 'pending' || !order.refund_fee_payload?.amount) return order;
    const plan = order.refund_fee_payload;
    const previous = await stripe.applicationFees.listRefunds(plan.fee_id, { limit: 100 });
    let receipt = previous.data?.find(r => r.metadata?.voucher_order_id === order.id);
    if (!receipt && +now() - Date.parse(order.refund_requested_at) >= 23 * HOUR) {
      return store.patch(order.id, { refund_fee_status: 'needs_review', checked_at: now().toISOString() });
    }
    if (!receipt) receipt = await stripe.applicationFees.createRefund(plan.fee_id, { amount: plan.amount, metadata: { voucher_order_id: order.id } },
      { idempotencyKey: `gift-voucher-refund-fee/v1/${order.id}`, timeout: 15000, maxNetworkRetries: 1 });
    if (providerId(receipt.fee) !== plan.fee_id || receipt.amount !== plan.amount) throw new Error('Voucher fee refund mismatch');
    return store.patch(order.id, { refund_fee_id: receipt.id, refund_fee_status: 'complete', checked_at: now().toISOString() });
  }
  async function refund(id, owner) {
    let order = await store.order(id);
    if (!order || order.beautician_id !== owner) throw new VoucherCommerceError('Voucher purchase not found.', 404);
    order = await reconcile(order);
    order = await store.prepareRefund(order.id, owner);
    try { order = await finishRefund(order); }
    catch {
      const current = await store.order(order.id);
      order = await store.patch(order.id, { attention_reason: current?.status === 'refunded' ? null : 'refund_retry_pending', checked_at: now().toISOString() });
    }
    return { status: order.status, attention: order.attention_reason };
  }
  async function orders(owner, offset = 0) {
    return store.list(owner, offset);
  }
  async function handleEvent(event) {
    const object = event.data?.object, types = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired', 'charge.refunded'];
    if (!object || !types.includes(event.type)) return false;
    let order = object.metadata?.type === 'gift_voucher' || object.metadata?.voucher_order_id ? await store.order(object.metadata.voucher_order_id) : null;
    if (!order && event.type === 'charge.refunded' && providerId(object.payment_intent)) order = await store.byIntent(providerId(object.payment_intent));
    if (!order) return object.metadata?.type === 'gift_voucher';
    if (event.account) throw new Error('Voucher payment account mismatch');
    if (event.type.startsWith('checkout.')) {
      if (object.metadata?.beautician_id !== order.beautician_id || object.client_reference_id !== order.id) throw new Error('Voucher event ownership mismatch');
      if (!order.checkout_session_id) order = await store.attach(order.id, object);
      if (object.id !== order.checkout_session_id) throw new Error('Voucher event session mismatch');
    } else if (order.stripe_payment_intent_id && providerId(object.payment_intent) !== order.stripe_payment_intent_id) throw new Error('Voucher event intent mismatch');
    order = await reconcile(order);
    // Delivery is a durable outbox, independent of acknowledgement and retries.
    // The scheduler sends it; paid state never depends on email availability.
    return true;
  }
  async function ownerOrders(owner) {
    const result = [];
    for (let offset = 0; offset < 10000; offset += 200) {
      const page = await store.ownerOrders(owner, offset);
      if (!Array.isArray(page) || page.some(row => row.beautician_id !== owner)) throw new Error('Voucher closure inventory is incomplete');
      result.push(...page);
      if (page.length < 200) return result;
    }
    throw new Error('Voucher closure inventory needs review');
  }
  const outstanding = voucher => voucher?.status === 'active' && voucher.remaining_cents > 0 && (!voucher.expires_at || Date.parse(voucher.expires_at) > +now()) ? voucher.remaining_cents : 0;
  async function deletionInventory(owner) {
    return (await ownerOrders(owner)).map(row => ({
      ...Object.fromEntries(['id', 'beautician_id', 'status', 'checkout_session_id', 'stripe_payment_intent_id', 'stripe_charge_id', 'stripe_account_id', 'refund_id', 'refund_fee_status', 'amount_cents', 'refunded_cents', 'voucher_id'].map(key => [key, row[key] ?? null])),
      outstanding_cents: outstanding(row.voucher), expires_at: row.voucher?.expires_at || null,
    }));
  }
  function closureError(code, message) { const error = new VoucherCommerceError(message); error.code = code; return error; }
  async function closeOwnerCheckouts(owner, savedReferences = []) {
    const rows = await ownerOrders(owner), currentIds = new Set(rows.map(row => row.id));
    if (savedReferences.some(row => row.beautician_id !== owner || (!currentIds.has(row.id) && (row.outstanding_cents > 0 || ['pending', 'refund_pending'].includes(row.status) || ['pending', 'needs_review'].includes(row.refund_fee_status))))) {
      throw closureError('voucher_recovery_pending', 'Voucher payment recovery references need review before account deletion.');
    }
    for (let row of rows) {
      const wasPending = row.status === 'pending';
      if (wasPending) {
        const result = await ensureSession(row);
        if (result.session.status === 'open' && result.session.payment_status !== 'paid') {
          try { await stripe.checkout.sessions.expire(result.session.id, {}, { idempotencyKey: `gift-voucher-cancel/v1/${row.id}`, timeout: 15000, maxNetworkRetries: 1 }); }
          catch (error) { if (error.code !== 'checkout_session_not_expireable') throw error; }
        }
        row = await reconcile(result.order);
        // Compensate a purchase completing while its checkout is being closed.
        if (row.status === 'paid' && !row.refunded_cents) row = await store.prepareRefund(row.id, owner);
      } else if (outstanding(row.voucher)) row = await reconcile(row);
      if (row.status === 'refund_pending' || row.refund_fee_status === 'pending') row = await finishRefund(row);
      if (['pending', 'refund_pending'].includes(row.status) || ['pending', 'needs_review'].includes(row.refund_fee_status)) throw closureError('voucher_recovery_pending', 'A voucher checkout or refund still needs confirmation before account deletion.');
      const voucher = row.voucher_id ? await store.voucher(row.voucher_id) : null;
      if (outstanding(voucher)) throw closureError('voucher_credit_outstanding', 'Online gift voucher credit remains. Refund unused vouchers or settle the remaining credit with the buyer before deleting this account.');
    }
    return { checked: rows.length };
  }
  async function process() {
    let errors = 0, sent = 0, count = 0;
    const batch = async (rows, work) => { for (let i = 0; i < rows.length; i += 4) await Promise.all(rows.slice(i, i + 4).map(work)); };
    await batch(stripe ? await store.dueOrders() : [], async row => {
      try { if (row.status === 'refund_pending' || row.refund_fee_status === 'pending') await finishRefund(row); else await reconcile(row); count++; }
      catch { await store.patch(row.id, { checked_at: now().toISOString() }).catch(() => {}); errors++; }
    });
    await batch(await store.dueDeliveries(now().toISOString()), async row => {
      try { if (await deliver(row.id)) sent++; } catch { errors++; }
    });
    await store.pruneDeliveryPayloads(new Date(+now() - 90 * 24 * HOUR).toISOString());
    if (await store.needsReview()) throw new Error('Voucher delivery or fee recovery needs review');
    if (errors) throw new Error(`${errors} voucher operations need retry`);
    return { checked: count, sent };
  }
  return { settings, saveSettings, catalogue, purchase, status, gift, ownerGift, sendManualGift, cancelCheckout, reconcile, deliver, deliverOrder, retryDelivery, refund, orders, handleEvent, process, deletionInventory, closeOwnerCheckouts };
}

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 1 }) : null;
export const voucherCommerce = createVoucherCommerce({ store: createVoucherCommerceStore(supabase), stripe });
export const handleGiftVoucherEvent = event => voucherCommerce.handleEvent(event);
export const processGiftVoucherCommerce = () => voucherCommerce.process();
export const voucherDeletionInventory = (owner, { db } = {}) => (db ? createVoucherCommerce({ store: createVoucherCommerceStore(db), stripe }) : voucherCommerce).deletionInventory(owner);
export const closeOwnerVoucherCheckouts = (owner, references) => voucherCommerce.closeOwnerCheckouts(owner, references);
