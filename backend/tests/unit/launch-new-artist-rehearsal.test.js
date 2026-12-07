/**
 * One fictional artist and client crossing the real API boundaries.
 * Auth issuance, PostgREST/RPC transport, Stripe and delivery transports are
 * fakes. This proves application handoffs, not OAuth approval, card settlement,
 * handset delivery, browser layout or an independent artist's usability test.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';

vi.unmock('../../src/lib/ai-permission.js');
const state = vi.hoisted(() => ({ rows: {}, permissionEvents: [], sessions: [], confirmations: [], pushes: [], sends: [], aiCalls: [] }));
const OWNER_AUTH = '11111111-1111-4111-8111-111111111111';
const CLIENT_AUTH = '22222222-2222-4222-8222-222222222222';
const clone = value => structuredClone(value);
const valueAt = (row, key) => key.split(/->>?/).reduce((value, part) => value?.[part], row);

// A stateful transport fake: predicates, compare-and-swap updates, returned
// snapshots and unique keys are applied. Unknown methods/RPCs fail the test.
function from(table) {
  const rows = state.rows[table] ||= [];
  const predicates = [], order = [];
  let operation = 'select', payload, columns = '', one = false, start = 0, end = Infinity;
  const embed = row => {
    const result = clone(row);
    for (const [name, foreign] of Object.entries({ beauticians: 'beautician_id', clients: 'client_id', treatments: 'treatment_id' })) {
      if (new RegExp(`\\b${name}\\s*\\(`).test(columns)) result[name] = clone(state.rows[name]?.find(r => r.id === row[foreign]) || null);
    }
    return result;
  };
  const settle = async () => {
    let selected = rows.filter(row => predicates.every(predicate => predicate(row)));
    for (const [key, direction] of [...order].reverse()) selected.sort((a, b) => String(valueAt(a, key)).localeCompare(String(valueAt(b, key))) * direction);
    selected = selected.slice(start, end);
    if (operation === 'insert') {
      const incoming = (Array.isArray(payload) ? payload : [payload]).map(p => ({ id: randomUUID(), created_at: new Date().toISOString(),
        ...(table === 'appointments' ? { management_token: randomUUID(), deposit_paid: false } : {}), ...clone(p) }));
      if (incoming.some(p => rows.some(r => r.id === p.id || (table === 'transactions' && p.stripe_payment_intent_id && r.stripe_payment_intent_id === p.stripe_payment_intent_id)))) {
        return { data: null, error: { code: '23505' } };
      }
      if (table === 'transactions' && incoming.some(p => !p.beautician_id || !Number.isInteger(p.amount_cents))) throw new Error('Invalid receipt');
      rows.push(...incoming); selected = incoming;
    } else if (operation === 'update') {
      for (const row of selected) Object.assign(row, clone(payload));
    } else if (operation === 'delete') {
      for (const row of selected) rows.splice(rows.indexOf(row), 1);
    }
    return { data: one ? (selected[0] ? embed(selected[0]) : null) : selected.map(embed), error: null };
  };
  const q = {
    select(c = '') { columns = c; return q; }, insert(p) { operation = 'insert'; payload = p; return q; },
    update(p) { operation = 'update'; payload = p; return q; }, delete() { operation = 'delete'; return q; },
    eq(k, v) { predicates.push(r => k.includes('->>') ? String(valueAt(r, k)) === String(v) : typeof valueAt(r, k) === 'object' && typeof v === 'string' ? JSON.stringify(valueAt(r, k)) === v : valueAt(r, k) === v); return q; },
    neq(k, v) { predicates.push(r => valueAt(r, k) !== v); return q; },
    ilike(k, v) { predicates.push(r => String(r[k]).toLowerCase() === v.replace(/\\([\\%_])/g, '$1').toLowerCase()); return q; },
    is(k, v) { predicates.push(r => (valueAt(r, k) ?? null) === v); return q; },
    in(k, v) { predicates.push(r => v.includes(valueAt(r, k))); return q; },
    not(k, op, v) { if (op !== 'is') throw new Error(`Unsupported not ${op}`); predicates.push(r => (valueAt(r, k) ?? null) !== v); return q; },
    gt(k, v) { predicates.push(r => valueAt(r, k) > v); return q; },
    gte(k, v) { predicates.push(r => valueAt(r, k) >= v); return q; },
    lt(k, v) { predicates.push(r => valueAt(r, k) < v); return q; },
    lte(k, v) { predicates.push(r => valueAt(r, k) <= v); return q; },
    order(k, options = {}) { order.push([k, options.ascending === false ? -1 : 1]); return q; },
    range(a, b) { start = a; end = b + 1; return q; }, limit(n) { end = start + n; return q; },
    maybeSingle() { one = true; return q; }, single() { one = true; return q; }, abortSignal() { return q; },
    then(resolve, reject) { return settle().then(resolve, reject); },
  };
  return q;
}
async function rpc(name, args) {
  if (name === 'record_ai_data_permission') {
    expect(args.p_auth_user_id).toBe(OWNER_AUTH);
    state.permissionEvents.push(clone(args));
    const rows = state.rows.ai_data_permissions ||= [];
    const row = rows.find(r => r.beautician_id === args.p_beautician_id) || {};
    if (!rows.includes(row)) rows.push(row);
    Object.assign(row, { beautician_id: args.p_beautician_id, granted: args.p_granted, provider: 'Anthropic', version: args.p_version, source: args.p_source, decided_at: new Date().toISOString() });
    return { error: null };
  }
  if (name === 'cancel_client_booking') {
    const row = state.rows.appointments.find(r => r.id === args.p_appointment && r.beautician_id === args.p_owner && r.management_token === args.p_token);
    if (!row || row.starts_at !== args.p_starts_at || row.price_cents !== args.p_price) return { error: { code: '40001' } };
    if (row.status.startsWith('cancelled')) return { data: { already_cancelled: true }, error: null };
    row.status = 'cancelled_by_client'; row.cancelled_at = new Date().toISOString();
    for (const intent of args.p_intents) await from('ai_actions').insert({ ...intent, details: { ...intent.details, cancelled_at: row.cancelled_at } });
    return { data: { already_cancelled: false }, error: null };
  }
  if (name === 'increment_client_visit') {
    const client = state.rows.clients.find(r => r.id === args.p_client_id);
    client.total_visits = (client.total_visits || 0) + 1;
    return { error: null };
  }
  throw new Error(`Unexpected RPC: ${name}`);
}
vi.mock('../../src/config.js', () => ({ supabase: { from, rpc }, supabaseAnon: { auth: { getUser: async token => {
  const user = token === 'artist' ? { id: OWNER_AUTH, email: 'artist@rehearsal.invalid', app_metadata: { salon_access: 'approved' }, user_metadata: { first_name: 'Avery' } }
    : token === 'student' ? { id: CLIENT_AUTH, email: 'client@rehearsal.invalid', email_confirmed_at: '2026-11-29T09:00:00Z' } : null;
  return user ? { data: { user }, error: null } : { data: {}, error: { status: 401 } };
} } } }));
vi.mock('../../src/services/account-deletion.js', () => ({ accountDeletion: { status: async () => null } }));
vi.mock('../../src/services/email-sequences.js', () => ({ triggerSequence: async () => {} }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { constructor() { this.messages = { create: async args => { state.aiCalls.push(args); return { content: [{ type: 'text', text: 'Fictional response' }] }; } }; } } }));
vi.mock('stripe', () => ({ default: class { constructor() {
  this.customers = { create: async () => ({ id: 'cus_rehearsal' }) };
  this.checkout = { sessions: {
    create: async args => { const session = { ...clone(args), id: `cs_${state.sessions.length + 1}`, payment_intent: `pi_${state.sessions.length + 1}`, payment_status: 'unpaid', amount_total: args.line_items.reduce((sum, item) => sum + item.price_data.unit_amount * item.quantity, 0), url: 'https://checkout.stripe.test/fictional' }; state.sessions.push(session); return clone(session); },
    retrieve: async id => clone(state.sessions.find(s => s.id === id)),
  } };
  this.paymentIntents = { retrieve: async id => ({ id, status: 'succeeded', payment_method: 'pm_rehearsal' }), create: async () => { throw new Error('Rehearsal must not create a separate charge'); } };
} } }));
vi.mock('../../src/services/notifications.js', () => ({
  notifyBookingConfirmed: async id => { state.confirmations.push(id); return { sent: true }; },
  sendEmail: async () => true, sendSMS: async () => true, sendWhatsApp: async () => true, sendMessage: async () => ({ channel: 'sms' }), pickChannel: () => 'sms',
}));
vi.mock('../../src/services/apns.js', () => ({ isApnsConfigured: () => true, sendLiveActivityPush: async () => null,
  sendApnsToBeautician: async (owner, payload) => { state.pushes.push({ owner, payload }); return { sent: 1, removed: 0 }; },
}));
vi.mock('web-push', () => ({ default: { setVapidDetails() {}, sendNotification: async () => { throw new Error('No web push enrolled'); } } }));
vi.mock('../../src/services/live-activity.js', () => ({ refreshLiveActivity: async () => true }));
vi.mock('../../src/services/client-intelligence.js', () => ({ updateClientIntelligence: async () => true }));
vi.mock('../../src/services/loyalty.js', () => ({ awardLoyaltyPoints: async () => true }));
vi.mock('../../src/services/messaging.js', () => ({ sendOnChannel: async args => { state.sends.push(args); return { ok: true }; } }));
vi.mock('../../src/lib/outbound-guard.js', () => ({
  evaluateOutbound: async () => ({ decision: 'approve', reason: 'awaiting_approval' }),
  recordOutbound: async args => { const result = await from('outbound_sends').insert({ beautician_id: args.beauticianId, client_id: args.clientId, status: args.status, reason: args.reason }).select().single(); return result.data.id; },
  guardedSend: async () => { throw new Error('No unapproved outbound message expected'); },
}));

process.env.STRIPE_SECRET_KEY = 'sk_test_rehearsal_fake';
process.env.FRONTEND_URL = 'https://florrie.test';
process.env.TURNSTILE_ENFORCE = 'false';
const { default: authRoutes } = await import('../../src/routes/auth.js');
const { default: treatmentsRoutes } = await import('../../src/routes/treatments.js');
const { default: bookingRoutes } = await import('../../src/routes/booking.js');
const { default: appointmentRoutes } = await import('../../src/routes/appointments.js');
const { default: reviewRoutes } = await import('../../src/routes/google-reviews.js');
const { paywall } = await import('../../src/middleware/require-plan.js');
const { AI_PERMISSION_VERSION } = await import('../../src/lib/ai-permission.js');
const { default: AiClient } = await import('../../src/lib/ai-client.js');
const { processReviewRequests, scheduleCompletedReviewVisits } = await import('../../src/services/review-requests.js');
let server, origin;
const network = globalThis.fetch;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/treatments', paywall, treatmentsRoutes);
  app.use('/api/appointments', paywall, appointmentRoutes);
  app.use('/api/booking', bookingRoutes);
  app.use('/api/google-reviews', reviewRoutes);
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise(resolve => server.close(resolve)));
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-29T10:00:00Z'), toFake: ['Date'] });
  state.rows = {}; for (const key of ['permissionEvents', 'sessions', 'confirmations', 'pushes', 'sends', 'aiCalls']) state[key] = [];
  vi.stubGlobal('fetch', (url, options) => { if (!String(url).startsWith(`${origin}/`)) throw new Error(`External network forbidden: ${new URL(url).hostname}`); return network(url, options); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
async function call(path, { method = 'GET', body, token = 'artist' } = {}) {
  const response = await fetch(origin + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, location: response.headers.get('location'), body: await response.json().catch(() => null) };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

it('rehearses an admitted artist, explicit AI consent, deposit, cancellation receipt and a completed-visit review draft', async () => {
  // A booking client cannot become a salon. The artist has a server-issued invitation.
  expect((await call('/api/auth/ensure-profile', { method: 'POST', token: 'student' })).status).toBe(403);
  expect(state.rows.beauticians).toHaveLength(0);
  const signup = await call('/api/auth/ensure-profile', { method: 'POST' });
  expect(signup.status).toBe(201);
  const owner = state.rows.beauticians[0];
  expect(owner).toMatchObject({ owner_access_approved: true, subscription_plan: 'trial', trial_ends_at: '2026-12-13T10:00:00.000Z' });
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => [day, { start: '09:00', end: '18:00' }]));
  expect((await call('/api/auth/me', { method: 'PATCH', body: { business_name: 'Rehearsal Studio', booking_slug: 'rehearsal-studio', timezone: 'Europe/London', working_hours: hours, auto_reply_enabled: false } })).status).toBe(200);
  expect((await call('/api/auth/ai-permission')).body.permission.granted).toBe(false);
  const ai = new AiClient();
  await expect(ai.messages.create({ messages: [] }, { beauticianId: owner.id })).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  expect(state.aiCalls).toHaveLength(0);
  const decision = { granted: true, version: AI_PERMISSION_VERSION, source: 'onboarding', beautician_id: 'foreign-owner' };
  expect((await call('/api/auth/ai-permission', { method: 'PUT', body: decision })).body.permission.granted).toBe(true);
  expect(state.permissionEvents[0].p_beautician_id).toBe(owner.id);
  await ai.messages.create({ messages: [] }, { beauticianId: owner.id });
  expect(state.aiCalls).toHaveLength(1);
  expect((await call('/api/auth/ai-permission', { method: 'PUT', body: { ...decision, granted: false, source: 'settings' } })).status).toBe(200);
  await expect(ai.messages.create({ messages: [] }, { beauticianId: owner.id })).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });

  // Fake the completed provider onboarding result, not its real-world approval.
  Object.assign(owner, { stripe_account_id: 'acct_rehearsal', stripe_onboarding_complete: true, booking_policy: { cancellation_hours: 48, late_cancel_charge_percent: 100 }, google_review_link: 'https://g.page/r/rehearsal/review' });
  const treatment = await call('/api/treatments', { method: 'POST', body: { name: 'Brow shape', duration_minutes: 30, price_cents: 4000, deposit_cents: 1000, requires_patch_test: false, requires_consultation: false } });
  expect(treatment.status).toBe(201);
  expect((await call('/api/google-reviews/request-settings', { method: 'PUT', body: { mode: 'ask' } })).status).toBe(200);
  const book = async date => {
    const result = await call('/api/booking/rehearsal-studio/book', { method: 'POST', token: 'student', body: { treatment_id: treatment.body.treatment.id, starts_at: date, client_name: 'Morgan Example', client_email: 'forged@rehearsal.invalid', client_phone: '+447700900123', marketing_opt_in: true } });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    expect(result.body.booking.status).toBe('pending');
    return state.rows.appointments.find(a => a.id === result.body.booking.id);
  };
  const first = await book('2026-12-03T11:00:00');
  expect(state.rows.clients).toHaveLength(1);
  expect(state.rows.clients[0]).toMatchObject({ email: 'client@rehearsal.invalid', beautician_id: owner.id, marketing_consent: true });
  expect(state.confirmations).toHaveLength(0);
  const pay = async appointment => {
    const session = state.sessions.find(s => s.metadata.appointment_id === appointment.id);
    expect(session.amount_total).toBe(1000);
    expect(session.payment_intent_data.transfer_data.destination).toBe('acct_rehearsal');
    session.payment_status = 'paid';
    const path = `/api/booking/confirm/${session.id}?slug=rehearsal-studio&mt=${appointment.management_token}`;
    expect((await call(path, { token: 'student' })).status).toBe(302);
    await settle();
    expect(appointment).toMatchObject({ status: 'confirmed', deposit_paid: true, stripe_payment_method_id: 'pm_rehearsal' });
    await call(path, { token: 'student' }); await settle();
    expect(state.rows.transactions.filter(t => t.appointment_id === appointment.id)).toHaveLength(1);
    expect(state.rows.ai_actions.filter(a => a.appointment_id === appointment.id && a.action_type === 'booking_confirmed')).toEqual([expect.objectContaining({ outcome: 'success', notification_sent: true })]);
  };
  await pay(first);
  const managementPath = `/api/booking/rehearsal-studio/manage/${first.management_token}`;
  expect((await call(`/api/booking/wrong-salon/manage/${first.management_token}`, { token: 'student' })).status).toBe(404);
  const moved = await call(`${managementPath}/reschedule`, {
    method: 'POST', token: 'student', body: { new_starts_at: '2027-01-06T11:00:00' },
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  expect(first.starts_at).toBe('2027-01-06T11:00:00.000Z');
  expect(first.deposit_paid).toBe(true);
  expect(state.sessions).toHaveLength(1);
  expect(state.rows.transactions.filter(t => t.appointment_id === first.id)).toHaveLength(1);
  const cancelled = await call(`${managementPath}/cancel`, { method: 'POST', body: {}, token: 'student' });
  expect(cancelled).toMatchObject({ status: 200, body: { success: true, isLateCancel: false, feeCents: 0 } });
  await settle();
  expect((await call(managementPath, { token: 'student' })).body).toMatchObject({ readOnly: true, appointment: { status: 'cancelled' } });
  expect((await call(`${managementPath}/cancel`, { method: 'POST', body: {}, token: 'student' })).body.alreadyCancelled).toBe(true);
  expect((await call(`${managementPath}/reschedule`, { method: 'POST', body: {}, token: 'student' })).status).toBe(410);
  expect(state.rows.ai_actions.filter(a => a.appointment_id === first.id && a.action_type === 'booking_cancelled')).toEqual([expect.objectContaining({ outcome: 'success', notification_sent: true })]);

  // Same client books a replacement, attends, and the artist completes it.
  const attended = await book('2026-12-04T11:00:00');
  await pay(attended);
  expect(state.rows.clients).toHaveLength(1);
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  expect((await call(`/api/appointments/${attended.id}/complete`, { method: 'POST', body: {} })).status).toBe(200);
  await settle();
  expect((await call(`/api/appointments/${attended.id}/complete`, { method: 'POST', body: {} })).status).toBe(409);
  expect(state.rows.clients[0].total_visits).toBe(1);
  expect(state.rows.transactions.filter(t => t.appointment_id === attended.id).reduce((sum, row) => sum + row.amount_cents, 0)).toBe(4000);
  const requests = state.rows.ai_actions.filter(a => a.action_type === 'review_requested');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ appointment_id: attended.id, status: 'scheduled', details: { send_at: '2026-12-04T14:00:00.000Z' } });
  await scheduleCompletedReviewVisits();
  await processReviewRequests();
  expect(state.rows.outbound_sends || []).toHaveLength(0);
  vi.setSystemTime(new Date('2026-12-04T14:01:00Z'));
  await processReviewRequests(); await processReviewRequests();
  expect((await call('/api/google-reviews/requests')).body.requests).toEqual([expect.objectContaining({ state: 'approval' })]);
  expect(state.rows.outbound_sends).toHaveLength(1);
  expect(state.sends).toHaveLength(0);
  expect(state.aiCalls).toHaveLength(1); // AI remains withdrawn; ordinary booking/care work continues.
  expect(state.pushes.every(p => p.owner === owner.id)).toBe(true);
}, 15000);

it('rechecks the real visit after recording evidence and stops a stale reminder once the client replies', async () => {
  const { createBriefActions } = await import('../../src/services/brief-actions.js');
  expect((await call('/api/auth/ensure-profile', { method: 'POST' })).status).toBe(201);
  const owner = state.rows.beauticians[0];
  Object.assign(owner, { booking_slug: 'rehearsal-studio', timezone: 'Europe/London' });
  const client = randomUUID(), treatment = randomUUID(), form = randomUUID(), id = randomUUID();
  const own = { beautician_id: owner.id };
  state.rows.clients = [{ ...own, id: client, first_name: 'Alex', email: 'fictional@example.org', total_visits: 3 }];
  state.rows.treatments = [{ ...own, id: treatment, name: 'Brows', requires_patch_test: true, consultation_form_id: form }];
  state.rows.consultation_forms = [{ ...own, id: form, name: 'Visit form', is_active: true }];
  const when = '2026-11-30T12:00';
  state.rows.appointments = [{ ...own, id, client_id: client, treatment_id: treatment, status: 'confirmed',
    starts_at: when+':00Z', ends_at: '2026-11-30T13:00:00Z', management_token: randomUUID() }];
  const deliver = vi.fn(async () => true);
  vi.stubEnv('RESEND_API_KEY', 'fictional');
  try {
    const actions = createBriefActions({ db:{from}, guard:async()=>({decision:'send'}), deliver,
      secret:'fixture', readReceipts:async()=>[] });
    const item = { id, client, kind:'care' };
    const read = async () => (await actions.preview(owner, {items:[item]})).rows[0];
    const before = await read();
    expect(before.patch).toBe('check_record');
    expect(before.approval).toBeUndefined();
    const record = body => call('/api/appointments/patch-test-records', {method:'POST',body:{
      client_id:client, treatment_id:treatment, test_date:'2026-11-12', result:'pass',
      evidence_checked:true, brief_visit:{id,when}, ...body,
    }});
    expect((await record({ evidence_checked:false })).status).toBe(409);
    expect((await record({ brief_visit:{id,when:'2026-11-30T11:00'} })).status).toBe(409);
    expect(state.rows.patch_tests).toHaveLength(0);
    expect((await record({})).status).toBe(201);
    expect((await record({})).status).toBe(409);
    expect(state.rows.patch_tests).toHaveLength(1);
    // Even a retired form with an outstanding concern must block a reminder.
    const earlier=randomUUID();
    state.rows.consultation_responses=[{...own,id:earlier,client_id:client,appointment_id:id,form_id:randomUUID(),status:'completed',
      answers:[{private:'do not include'}],booking_care:{review_required:true}}];
    const held=await read();
    expect(held.approval).toBeUndefined();
    expect(held.forms).toContainEqual(expect.objectContaining({responseId:earlier,review:true}));
    expect(JSON.stringify(held)).not.toContain('do not include');
    state.rows.consultation_responses[0].booking_care.reviewed_at='2026-12-01';
    const after = await read();
    expect(after).toMatchObject({patch:'ready',purpose:'form'});
    expect(JSON.stringify(after)).not.toContain(state.rows.appointments[0].management_token);
    expect(after.approval).toHaveLength(64);
    state.rows.consultation_responses = [{...own,id:randomUUID(),client_id:client,appointment_id:id,form_id:form,status:'completed',answers:[]}];
    expect((await actions.send(owner,{...item,text:after.text,approval:after.approval})).status).toBe('skipped');
    expect(deliver).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
