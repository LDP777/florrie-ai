import { randomUUID } from 'node:crypto';
import { supabase } from '../config.js';
import { isCardlessDraft } from '../lib/subscription-status.js';

const TABLE = 'artist_checkout_claims';
const SAFE_REPLAY_MS = 23 * 60 * 60 * 1000;
const expansions = ['latest_invoice.payment_intent', 'pending_setup_intent'];

function hold(message, details = {}, status = 409) {
  return Object.assign(new Error(message), { billingResponse: { status, body: { error: message, ...details } } });
}
const uncertain = () => hold('We are checking your previous checkout. Try again shortly or contact support.', {}, 503);
function checked(result) {
  if (result.error) throw uncertain();
  return result.data;
}
function matches(query, row) {
  return query.eq('beautician_id', row.beautician_id).eq('attempt_id', row.attempt_id);
}
async function release(row) {
  checked(await matches(supabase.from(TABLE).delete(), row).select('attempt_id'));
}
function conflict(row, canAbandon = false) {
  const plan = row.params.metadata?.plan || row.params.subscription_data?.metadata?.plan_id;
  const interval = row.params.metadata?.interval || 'monthly';
  const method = row.kind === 'card' ? 'card form' : 'hosted checkout';
  return hold(`Your ${interval} ${method} is already in progress. Return to it to continue.`, {
    checkoutKind:row.kind, interval, plan,
    code: 'checkout_in_progress',
    ...(canAbandon ? { checkoutAttemptId: row.attempt_id, canAbandon: true } : {}),
  });
}

async function retrieve(stripe, row) {
  const object = row.kind === 'card'
    ? await stripe.subscriptions.retrieve(row.provider_id, {expand: expansions})
    : await stripe.checkout.sessions.retrieve(row.provider_id);
  if (object.id !== row.provider_id || object.customer !== row.params.customer ||
      object.metadata?.florrie_checkout_claim !== row.attempt_id) throw uncertain();
  return object;
}

async function disposition(stripe, row, object) {
  if (row.kind === 'card') {
    if (object.latest_invoice?.payment_intent?.status === 'processing' || object.pending_setup_intent?.status === 'processing') return 'hold';
    if (['canceled','incomplete_expired'].includes(object.status)) return 'ended';
    const intent = object.pending_setup_intent || object.latest_invoice?.payment_intent;
    if (!intent || !['requires_payment_method','requires_confirmation','requires_action'].includes(intent.status)) return 'hold';
    if (object.status === 'incomplete' || isCardlessDraft(object)) return 'resume';
    return 'hold';
  }
  if (object.status === 'expired') return 'ended';
  if (object.status === 'open') return 'resume';
  if (object.status === 'complete' && object.payment_status !== 'unpaid' && object.subscription) {
    const sub = await stripe.subscriptions.retrieve(object.subscription.id || object.subscription);
    if (['canceled','incomplete_expired'].includes(sub.status)) return 'ended';
  }
  return 'hold';
}

async function sessionsFor(stripe, customer, status) {
  const sessions = [];
  let cursor;
  for (;;) {
    const page = await stripe.checkout.sessions.list({customer, limit:100,
      ...(status ? {status} : {}), ...(cursor ? {starting_after:cursor} : {})});
    sessions.push(...page.data.filter(s => s.mode === 'subscription'));
    if (!page.has_more) return sessions;
    const next = page.data.at(-1)?.id;
    if (!next || next === cursor) throw uncertain();
    cursor = next;
  }
}

async function attach(row, object) {
  const saved = checked(await matches(supabase.from(TABLE).update({provider_id:object.id}),row).select('attempt_id'));
  if (!saved?.length) throw uncertain();
}

export async function artistCheckout(stripe, owner, kind, price, params, drafts) {
  // Re-enter acquisition after a confirmed terminal object. A concurrent
  // caller may have won the newly freed row in the meantime.
  // Before reserving the account, rule out payable objects created by older
  // deployments. Those objects predate our ownership and retirement protocol.
  const open = await sessionsFor(stripe,params.customer,'open');
  const earlier = [...drafts, ...open];
  if (earlier.some(o => !o.metadata?.florrie_checkout_claim)) throw uncertain();
  const requestId = randomUUID();
  for (let i = 0; i < 3; i++) {
    const raw = checked(await supabase.rpc('claim_artist_checkout', {
      p_owner:owner, p_kind:kind, p_price:price, p_params:params, p_request:requestId,
    }));
    const row = Array.isArray(raw) ? (raw.length === 1 && raw[0]) : raw;
    if (!row?.attempt_id || row.beautician_id !== owner) throw uncertain();
    const same = row.kind === kind && row.price_id === price;
    if (row.provider_id) {
      const object = await retrieve(stripe, row);
      const state = await disposition(stripe, row, object);
      if (state === 'ended') { await release(row); continue; }
      if (row.retirement) {
        const recoverable = !object.default_payment_method && (object.status === 'incomplete' || isCardlessDraft(object))
          && !['processing','succeeded'].includes((object.pending_setup_intent || object.latest_invoice?.payment_intent)?.status);
        throw conflict(row, recoverable);
      }
      if (state !== 'resume') throw conflict(row);
      if (!same) throw conflict(row, true);
      return {object, params:row.params};
    }
    // An interrupted creation has frozen parameters and a server-generated
    // key. Never replay after Stripe may have forgotten its idempotency key.
    const linked = earlier.find(o => o.metadata?.florrie_checkout_claim === row.attempt_id);
    if (linked) { await attach(row,linked); continue; }
    if (earlier.length) throw uncertain();
    if (Date.now() - Date.parse(row.created_at) >= SAFE_REPLAY_MS) {
      // Stripe may have pruned the key. A terminal hosted session or card
      // subscription can still identify the original create after a lost write.
      const found = row.kind === 'card'
        ? await stripe.subscriptions.search({query:`metadata['florrie_checkout_claim']:'${row.attempt_id}'`})
        : {data:await sessionsFor(stripe,row.params.customer)};
      const prior = found.data.filter(o => o.customer === row.params.customer && o.metadata?.florrie_checkout_claim === row.attempt_id);
      if (prior.length === 1) { await attach(row,prior[0]); continue; }
      throw uncertain();
    }
    if (!same || row.issuer_id !== requestId) throw conflict(row);
    const request = {...row.params, metadata:{...row.params.metadata, florrie_checkout_claim:row.attempt_id}};
    const options = {idempotencyKey:`billing:${owner}:${row.attempt_id}`};
    const object = kind === 'card'
      ? await stripe.subscriptions.create(request, options)
      : await stripe.checkout.sessions.create(request, options);
    await attach(row,object);
    return {object, params:row.params};
  }
  throw uncertain();
}

export async function abandonArtistCheckout(stripe, owner, attempt) {
  const row = checked(await supabase.from(TABLE).select('*').eq('beautician_id',owner)
    .eq('attempt_id',attempt).maybeSingle());
  if (!row) return;
  if (!row.provider_id) throw uncertain();
  const object = await retrieve(stripe,row);
  const state = await disposition(stripe,row,object);
  if (state !== 'ended') {
    if (state !== 'resume' && (!row.retirement || object.default_payment_method ||
      !['incomplete','trialing'].includes(object.status))) throw conflict(row);
    if (row.kind === 'card') {
      const target = row.retirement || (object.status === 'incomplete'
        ? {invoice:object.latest_invoice.id, intent:object.latest_invoice.payment_intent.id}
        : {setup:object.pending_setup_intent.id});
      if (!row.retirement) {
        const saved = checked(await matches(supabase.from(TABLE).update({retirement:target}),row).select('attempt_id'));
        if (!saved?.length) throw uncertain();
      }
      if (target.invoice) {
        const invoice = await stripe.invoices.retrieve(target.invoice);
        if (invoice.status === 'open') await stripe.invoices.voidInvoice(target.invoice);
        else if (invoice.status !== 'void') throw uncertain();
        if ((await stripe.paymentIntents.retrieve(target.intent)).status !== 'canceled') throw uncertain();
      } else {
        const setup = await stripe.setupIntents.retrieve(target.setup);
        if (setup.status !== 'canceled') {
          if (!['requires_payment_method','requires_confirmation','requires_action'].includes(setup.status)) throw uncertain();
          if ((await stripe.setupIntents.cancel(target.setup)).status !== 'canceled') throw uncertain();
        }
      }
      const current = await retrieve(stripe,row);
      if (!['canceled','incomplete_expired'].includes(current.status)) {
        if (current.default_payment_method || !['incomplete','trialing'].includes(current.status)) throw uncertain();
        const ended = await stripe.subscriptions.cancel(object.id,{prorate:false,invoice_now:false});
        if (ended.status !== 'canceled') throw uncertain();
      }
    } else {
      const closed = await stripe.checkout.sessions.expire(object.id);
      if (closed.status !== 'expired') throw uncertain();
    }
  }
  await release(row);
}
