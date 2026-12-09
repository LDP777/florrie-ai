import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ db: {}, writes: [], modelCalls: [], delivered: [], confirmed: [], slots: [], override: 'florrie', intent: 'general_question', reads: [] }));
function builder(table) {
  fixture.reads.push(table);
  let action; let payload; let fields; let head = false; let order; let limit = Infinity;
  const filters = [];
  const settle = () => {
    let rows = (fixture.db[table] || []).filter(row => filters.every(filter => filter(row)));
    if (action) fixture.writes.push({ table, action, payload });
    if (action === 'update') rows.forEach(row => Object.assign(row, payload));
    if (action === 'delete') fixture.db[table] = (fixture.db[table] || []).filter(row => !rows.includes(row));
    if (action === 'insert') {
      rows = (Array.isArray(payload) ? payload : [payload]).map((row, i) => ({ id: `${table}-${fixture.db[table]?.length || 0}-${i}`, created_at: new Date().toISOString(), ...row }));
      (fixture.db[table] ||= []).push(...rows);
    }
    if (action === 'upsert') {
      let saved = (fixture.db[table] || []).find(row => row.beautician_id === payload.beautician_id && row.client_id === payload.client_id);
      if (saved) Object.assign(saved, payload);
      else { saved = { id: `${table}-state`, ...payload }; (fixture.db[table] ||= []).push(saved); }
      rows = [saved];
    }
    if (order) rows = [...rows].sort((a, b) => String(a[order.key]).localeCompare(String(b[order.key])) * (order.asc ? 1 : -1));
    rows = rows.slice(0, limit);
    if (fields && fields !== '*' && !fields.includes('(')) rows = rows.map(row => Object.fromEntries(fields.split(',').map(key => key.trim()).filter(key => key in row).map(key => [key, row[key]])));
    return { data: head ? null : rows, count: rows.length, error: null };
  };
  const q = {
    select(value, options) { fields = value; head = options?.head === true; return q; },
    insert(value) { action = 'insert'; payload = value; return q; },
    upsert(value) { action = 'upsert'; payload = value; return q; },
    update(value) { action = 'update'; payload = value; return q; },
    delete() { action = 'delete'; return q; },
    eq(key, value) { filters.push(row => row[key] === value); return q; },
    neq(key, value) { filters.push(row => row[key] !== value); return q; },
    in(key, values) { filters.push(row => values.includes(row[key])); return q; },
    gte() { return q; }, lte() { return q; }, gt() { return q; }, lt() { return q; },
    is() { return q; }, not() { return q; }, or() { return q; },
    order(key, options) { order = { key, asc: options?.ascending !== false }; return q; },
    limit(value) { limit = value; return q; },
    single() { const result = settle(); return Promise.resolve({ ...result, data: result.data?.[0] || null }); },
    maybeSingle() { return q.single(); },
    then(resolve, reject) { return Promise.resolve(settle()).then(resolve, reject); },
  };
  return q;
}
vi.mock('../../src/lib/instagram-turn.js', () => ({ instagramTurnCurrent: async () => true }));
vi.mock('../../src/config.js', () => ({ supabase: { from: builder } }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {
  constructor() { this.messages = { create: async request => {
    fixture.modelCalls.push(request);
    if (request.output_config && !/intent classifier/i.test(request.system)) {
      if (fixture.onInterpret) fixture.onInterpret();
      return {stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(fixture.interpretation)}]};
    }
    if (/intent classifier/i.test(request.system)) return { content: [{ text: JSON.stringify({ intent: fixture.intent, confidence: 0.99, extracted: {}, participation: { decision: 'service', evidence: '#1' } }) }] };
    return { content: [{ type: 'text', text: 'Amazing, which treatment you thinking xxx' }] };
  } }; }
} }));
vi.mock('stripe', () => ({ default: class {
  customers = { create: async () => ({ id: 'cus_new' }) };
  checkout = { sessions: { create: async params => {
    if (!fixture.checkouts) throw new Error('No payment session should be created');
    fixture.checkouts.push(params);
    return { url: fixture.url };
  } } };
} }));
vi.mock('../../src/lib/knowledge.js', () => ({ retrieveKnowledge: async () => [], renderKnowledgeBlock: () => '', arrivalNoteFrom: () => '', writtenNotesFrom: () => '' }));
vi.mock('../../src/lib/free-slots.js', async importOriginal => {
  const real = await importOriginal();
  return {
    ...real,
    getFreeSlots: (...args) => fixture.realDiary ? real.getFreeSlots(...args) : Promise.resolve(fixture.slots),
    bookingDayStatuses: (...args) => fixture.realDiary ? real.bookingDayStatuses(...args) : Promise.resolve(['working']),
    nowInSalonWall: (...args) => fixture.realDiary ? real.nowInSalonWall(...args) : new Date('2026-10-01T11:00:00Z'),
  };
});
vi.mock('../../src/lib/schema-probe.js', () => ({ hasColumn: async () => true }));
vi.mock('../../src/lib/inbound-budget.js', () => ({ inboundBudget: () => ({ allowed: true }) }));
vi.mock('../../src/lib/outbound-guard.js', () => ({ clientAutonomyOverride: async () => fixture.override, guardedSend: async ({ send }) => { if (send) await send(); return { decision: 'allow', sent: true }; }, classifyTier: () => 'service' }));
vi.mock('../../src/services/notifications.js', () => {
  const send = async args => { fixture.delivered.push(args); vi.setSystemTime(Date.now() + 100); return args.singleAttempt ? {message_id:'ig-'+fixture.delivered.length} : true; };
  return { notifyBookingConfirmed: async id => { fixture.confirmed.push(id); }, sendMessage: send, sendInstagramDM: send, sendWhatsAppText: send, sendSMS: send };
});
vi.mock('../../src/services/push-notifications.js', () => ({ pushEscalation: async () => true, pushTeamUpdate: async () => true, pushAtTheDoor: async () => true }));
vi.mock('../../src/services/booking-confirmed-alert.js', () => ({ announceBookingConfirmed: async () => true, claimConfirmed: async () => ({ won: false }), BOOKING_CONFIRMED_ACTION: 'booking_confirmed' }));
vi.mock('../../src/services/live-activity.js', () => ({ refreshLiveActivity: async () => true }));
vi.mock('../../src/services/automations.js', () => ({ createBookingSuggestion: async () => { throw new Error('No booking suggestion allowed'); } }));
vi.mock('../../src/services/loyalty.js', () => ({ getLoyaltyConfig: async () => null, getClientPoints: async () => 0, loyaltyProximity: () => null }));
vi.mock('../../src/lib/promos.js', () => ({ getActivePromos: async () => [], describePromo: () => '' }));

const { processInboundMessage } = await import('../../src/services/ai-front-desk.js');
const { __setAuthorshipAvailable } = await import('../../src/lib/authorship.js');

const NOW = new Date('2026-10-01T21:00:00Z');
const REQUEST = 'Hey, hope you’re well! I’m struggling to get onto your website for some reason and just wondered if you have any availability this month for after 4/4:30? I assume not as you’re always pretty booked but I’m unable to see, sorry!x';
const ANSWER = 'A brow lamination if possible x';
const owner = { id: 'fictional-salon', first_name: 'Mara', business_name: 'Fictional Salon', timezone: 'Europe/London', booking_slug: 'fictional-salon', confidence_threshold: 0.9, booking_policy: {}, autonomy: { grounded_replies: false }, tone_model: {}, client_reminder_prefs: {} };
const client = { id: 'fictional-client', beautician_id: owner.id, first_name: 'Client', instagram_id: 'fictional-ig', preferred_channel: 'instagram', email: 'fictional@example.test', blocked_at: null };
const treatments = [{ id: 'lamination', beautician_id: owner.id, name: 'Brow lamination', is_active: true, booking_enabled: true, duration_minutes: 45, price_cents: 3500, deposit_cents: 0, requires_patch_test: false, requires_consultation: false }];
const row = (id, content, extra = {}) => ({ id, beautician_id: owner.id, client_id: client.id, channel: 'instagram', direction: 'inbound', content, created_at: NOW.toISOString(), ...extra });
const bookingWrites = () => fixture.writes.filter(write => ['appointments', 'booking_conversations'].includes(write.table));
function seedQuestion() {
  fixture.db.messages.push(
    row('request', REQUEST, { created_at: '2026-10-01T20:50:00Z' }),
    row('question', 'Hey girl! Which treatment are you after, xx', { direction: 'outbound', authored_by: 'ai', ai_handled: true, digital_employee: 'front_desk', created_at: '2026-10-01T20:50:05Z' }),
  );
}
async function receive(text = ANSWER, salon = owner) {
  const id = `answer-${fixture.db.messages.length}`;
  fixture.db.messages.push(row(id, text, { created_at: new Date().toISOString() }));
  return processInboundMessage(id, salon, fixture.db.clients[0], text, 'instagram');
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  __setAuthorshipAvailable(true);
  fixture.db = { clients: [{ ...client }], treatments: structuredClone(treatments), messages: [], booking_conversations: [] };
  fixture.writes = []; fixture.delivered = []; fixture.confirmed = []; fixture.modelCalls = []; fixture.reads = [];
  fixture.realDiary = false; fixture.checkouts = null; fixture.interpretation = null; fixture.onInterpret = null;
  fixture.override = 'florrie'; fixture.intent = 'general_question';
  fixture.slots = ['14:00', '16:30', '17:30'].map(time => ({ date: '2026-10-05', time, iso: `2026-10-05T${time}:00.000Z` }));
});
afterEach(() => { __setAuthorshipAvailable(false); vi.useRealTimers(); });

describe('a date before a treatment on Instagram', () => {
  const salon = { ...owner, instagram_page_token: 'fixture', instagram_dm_mode: 'ai',
    autonomy: { instagram_enquiries: true, whatsapp_enquiries: 'off' }, confidence_threshold: 0.8,
    stripe_account_id: 'acct_salon', stripe_onboarding_complete: true,
    working_hours: { sun: null, wed: { start: '11:00', end: '18:00' } }, booking_policy: { max_advance_days: 60 } };
  const ask = 'Hiya, do you have any availability on the 27th xx';
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-12-09T17:49:00Z'));
    fixture.realDiary = true;
    fixture.db.beauticians = [salon];
    fixture.checkouts = [];
    fixture.url = 'https://checkout.stripe.com/c/pay/cs_test_date';
    fixture.override = null;
    fixture.intent = 'availability_check';
    fixture.db.treatments = [
      { ...treatments[0], id: 'tint', name: 'Brow Lamination & tint' },
      { ...treatments[0], id: 'stain', name: 'Brow Lamination & Hybrid stain', duration_minutes: 60, deposit_percent: 20, requires_patch_test: true },
      { ...treatments[0], id: 'only-stain', name: 'Hybrid stain' },
    ];
  });
  it('sends an unlinked Instagram client the requested replacement without exposing a private booking or writing one', async () => {
    fixture.intent = 'reschedule';
    fixture.db.clients[0].email = null;
    fixture.db.treatments.push(
      { ...treatments[0], id: 'maint-tint', name: 'Brow lamination maintenance - Tint' },
      { ...treatments[0], id: 'maint-hybrid', name: 'Brow lamination maintenance - Hybrid dye' },
    );
    const result = await receive('Hey lovely hope you’re well. I realised I booked for lamination next Friday but only need the maintenance & hybrid - is it ok to change this? Would the start time still be the same? Xx', salon);
    expect(result).toMatchObject({ handled: true, escalated: false, scenario: 'treatment_switch_link' });
    expect(fixture.delivered).toHaveLength(1);
    const sent = JSON.stringify(fixture.delivered);
    expect(sent).toContain('/book/fictional-salon/manage?change=maint-hybrid');
    expect(sent).toMatch(/start time stays the same if/i);
    expect(sent).toMatch(/until you confirm/i);
    expect(sent).not.toMatch(/cancel|manage\/|maint-tint|checkout|confirmation email/i);
    expect(bookingWrites()).toEqual([]);
  });

  it('hands a failed link to the artist instead of looping or starting a second booking', async () => {
    fixture.db.messages.push(row('out', 'Use https://florrie.ai/book/studio/manage?change=choose', {
      direction: 'outbound', authored_by: 'ai', digital_employee: 'front_desk', ai_handled: true,
      send_status: 'sent', created_at: new Date(Date.now() - 60000).toISOString(),
    }));
    const result = await receive('I can’t get the code to work xx', salon);
    expect(result.escalated).toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
    expect(fixture.db.messages.at(-1).escalated_reason).toBe('booking_link_stuck');
  });

  it('keeps a treatment switch quiet when the artist has reserved the thread', async () => {
    fixture.override = 'just_me';
    await receive('Can I change my treatment to brow lamination?', salon);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });

  it('answers the actual date question first, remembers a service-only answer and offers January only after clarification', async () => {
    const first = await receive(ask, salon);
    expect(first.handled).toBe(true);
    expect(first.response).toMatch(/not working on Sunday 27 December.*working on Wednesday 27 January.*which date/i);
    expect(first.response).not.toMatch(/treatment|book in for|available at/i);
    expect(fixture.db.messages.at(-1).template_name).toMatch(/^booking_date\//);
    expect(fixture.db.ai_actions.at(-1).details.booking_step).toBe('awaiting_date');
    vi.setSystemTime(Date.now() + 2000);
    const service = await receive('For a brow lam and hybrid stain xx', salon);
    expect(service.response).toMatch(/check Wednesday 27 January for Brow Lamination & Hybrid stain/i);
    expect(service.response).not.toContain('December');
    vi.setSystemTime(Date.now() + 2000);
    const jan = await receive('January please xx', salon);
    expect(jan.response).toMatch(/27 January/i);
    expect(jan.response).toMatch(/Brow Lamination & Hybrid stain/i);
    const state = fixture.db.booking_conversations[0];
    expect(state.step).toBe('awaiting_pick');
    expect(state.offered.map(s => s.date)).toEqual(Array(state.offered.length).fill('2027-01-27'));
    expect(fixture.delivered).toHaveLength(3);
    expect(fixture.writes.some(w => w.table === 'appointments')).toBe(false);
    expect(fixture.checkouts).toEqual([]);
    vi.setSystemTime(Date.now() + 2000);
    await receive('27th at 11am please xx', salon);
    expect(fixture.db.appointments).toMatchObject([{ treatment_id: 'stain', starts_at: '2027-01-27T11:00:00.000Z', status: 'pending' }]);
    expect(fixture.checkouts).toHaveLength(1);
    expect(fixture.delivered.at(-1).text).toContain(fixture.url);
  });
  it('understands the month first and checks the day again before asking for a treatment', async () => {
    await receive(ask, salon);
    vi.setSystemTime(Date.now() + 2000);
    expect((await receive('Jan xx', salon)).response).toMatch(/working on Wednesday 27 January.*what would you like to book/i);
    vi.setSystemTime(Date.now() + 2000);
    expect((await receive('Brow lam and hybrid stain please', salon)).response).toMatch(/27 January/);
  });
  it('treats yes to checking January as permission to offer times only', async () => {
    await receive(ask, salon);
    vi.setSystemTime(Date.now() + 2000);
    await receive('For a brow lam and hybrid stain xx', salon);
    vi.setSystemTime(Date.now() + 2000);
    const result = await receive('Yes please xx', salon);
    expect(result.response).toMatch(/27 January/);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_pick');
    expect(fixture.writes.some(w => w.table === 'appointments')).toBe(false);
    expect(fixture.checkouts).toEqual([]);
  });
  it('will not attach a short month to a different or expired question', async () => {
    await receive(ask, salon);
    fixture.db.booking_conversations[0].expires_at = '2026-12-09T17:00:00Z';
    vi.setSystemTime(Date.now() + 2000);
    await receive('January', salon);
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.writes.some(w => w.table === 'appointments')).toBe(false);
  });
  it('can take the month and service together without relying on the next model label', async () => {
    await receive(ask, salon);
    vi.setSystemTime(Date.now() + 2000);
    fixture.intent = 'general_question';
    const result = await receive('January for a brow lam and hybrid stain xx', salon);
    expect(result.response).toMatch(/27 January/);
    expect(fixture.db.booking_conversations[0]).toMatchObject({ step: 'awaiting_pick', treatment_id: 'stain' });
    expect(fixture.checkouts).toEqual([]);
  });
  it('answers a plain working-day question from the diary even when classified as general', async () => {
    fixture.intent = 'general_question';
    const result = await receive('Are you working on the 27th? xx', salon);
    expect(result.response).toMatch(/not working on Sunday 27 December.*working on Wednesday 27 January/i);
  });
  it.each(['paused', 'owner', 'failed'])('leaves the reply alone after a %s interruption', async kind => {
    await receive(ask, salon);
    vi.setSystemTime(Date.now() + 2000);
    if (kind === 'owner') fixture.db.messages.push(row('human', 'I’ll help you with that', {
      created_at: new Date().toISOString(), direction: 'outbound', authored_by: 'human', send_status: 'sent',
    }));
    if (kind === 'failed') fixture.db.messages.at(-1).send_status = 'failed';
    vi.setSystemTime(Date.now() + 2000);
    await receive('January', kind === 'paused' ? { ...salon, client_reminder_prefs: { paused: true } } : salon);
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.checkouts).toEqual([]);
  });
});

describe('the front desk finishes the treatment question it actually asked', () => {
  it('continues an actual two-choice question when the client says the second one', async () => {
    fixture.db.treatments = [
      { ...treatments[0], id: 'tint', name: 'Brow Lamination & tint' },
      { ...treatments[0], id: 'hybrid', name: 'Brow Lamination & Hybrid stain' },
    ];
    fixture.intent = 'booking_request';
    const opening = await receive('Can I book brow lamination this month after 4:30 please?');
    expect(opening.handled).toBe(true);
    expect(opening.response).toMatch(/did you mean/i);
    const expectedTreatment = fixture.db.booking_conversations[0].offered[1].treatment_id;
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    // A short answer need not be correctly labelled by the language model.
    fixture.intent = 'general_question';
    const answer = await receive('The second one');
    expect(answer.handled).toBe(true);
    expect(fixture.delivered).toHaveLength(2);
    expect(fixture.db.booking_conversations[0]).toMatchObject({ step: 'awaiting_pick', treatment_id: expectedTreatment });
    expect(fixture.db.booking_conversations[0].offered.every(slot => slot.date.startsWith('2026-10-') && slot.time >= '16:30')).toBe(true);
    expect(fixture.modelCalls).toHaveLength(1);
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
  });
  it('accepts yes after the actual single-treatment clarification', async () => {
    fixture.db.treatments = [
      { ...treatments[0], name: 'Brow Lamination & tint' },
      { ...treatments[0], id: 'lash-tint', name: 'Lash tint only' },
    ];
    fixture.intent = 'booking_request';
    const opening = await receive('Could I book a brow tint please?');
    expect(opening.handled).toBe(true);
    expect(opening.response).toMatch(/did you mean/i);
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    fixture.intent = 'general_question';
    const answer = await receive('yes please x');
    expect(answer.handled).toBe(true);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_pick');
    expect(fixture.delivered).toHaveLength(2);
    expect(fixture.modelCalls).toHaveLength(1);
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
  });
  it.each([[true,false],[false,false],[true,true],[false,true]])('puts the chosen time in the diary and sends the deposit in Instagram (new client %s, shared rules %s)', async (fresh, shared) => {
    const salon = { ...owner, autonomy: {}, confidence_threshold: 0.8, stripe_account_id: 'acct_salon', stripe_onboarding_complete: true,
      instagram_page_token: 'fixture', payment_settings: { require_deposit: false } };
    if (shared) {
      salon.autonomy = {instagram_enquiries:true,whatsapp_enquiries:'off'};
      salon.instagram_dm_mode = 'ai';
      fixture.db.beauticians = [salon];
      fixture.db.clients[0].total_visits = fresh ? 0 : 4;
    }
    fixture.override = null;
    fixture.checkouts = [];
    fixture.url = 'https://checkout.stripe.com/c/pay/cs_test_abc#' + 'Ab123'.repeat(75);
    Object.assign(fixture.db.clients[0], fresh ? { email: null, phone: null } : { stripe_customer_id: 'cus_returning' });
    Object.assign(fixture.db.treatments[0], { deposit_percent: 20, requires_patch_test: true });
    fixture.intent = 'booking_request';
    const offer = await receive('Can I book brow lamination please?', salon);
    expect(offer.handled).toBe(true);
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    fixture.intent = 'general_question';
    const answer = await receive('16:30', salon);
    expect(answer.handled).toBe(true);
    expect(fixture.db.appointments).toHaveLength(1);
    const appt = fixture.db.appointments[0];
    expect(appt).toMatchObject({ status: 'pending', booked_via: 'ai_front_desk', deposit_cents: 700, starts_at: fixture.slots[1].iso });
    expect(fixture.checkouts).toHaveLength(1);
    const session = fixture.checkouts[0];
    expect(session.customer).toBe(fresh ? 'cus_new' : 'cus_returning');
    expect(session.line_items[0].price_data.unit_amount).toBe(700);
    expect(session.metadata.appointment_id).toBe(appt.id);
    expect(session.payment_intent_data.transfer_data.destination).toBe(salon.stripe_account_id);
    expect(session.metadata.instagram_booking).toMatch(/^[a-f0-9]{64}$/);
    const dm = fixture.delivered.at(-1);
    expect(dm.recipientId).toBe(client.instagram_id);
    expect(dm.text).toContain(fixture.url);
    expect(dm.text).toContain('£7');
    expect(fixture.confirmed).toEqual([]);
  });

  it('leaves a spoken time for the artist when there is no offer', async () => {
    fixture.intent = 'booking_request';
    const result = await receive('Friday at half five please xx');
    expect(result.handled).not.toBe(true);
    expect(fixture.db.messages[0]).toMatchObject({ escalated: true, escalated_reason: 'participation:answer_context_unverified' });
    expect(fixture.delivered).toEqual([]);
    expect(fixture.db.appointments || []).toEqual([]);
  });
  it('matches a spoken time against the offered day and checks the diary', async () => {
    fixture.slots = fixture.slots.map(s => ({ ...s, date: '2026-10-02', iso: '2026-10-02T' + s.time + ':00.000Z' }));
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    vi.setSystemTime(+NOW + 1000);
    expect((await receive('Friday at half five please xx')).handled).toBe(true);
    expect(fixture.db.appointments).toMatchObject([{ starts_at: fixture.slots[2].iso, status: 'confirmed' }]);
    expect(fixture.modelCalls).toHaveLength(1);
  });
  it('does not reserve the same clock time on a different day', async () => {
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    vi.setSystemTime(+NOW + 1000);
    await receive('Friday at half five please xx'); // Only Monday was offered.
    expect(fixture.db.appointments || []).toEqual([]);
    expect(fixture.confirmed).toEqual([]);
  });
  it('finishes a time choice through the actual front desk and booking engine', async () => {
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    const choice = fixture.db.booking_conversations[0].offered[1];
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    fixture.intent = 'general_question';
    const answer = await receive('16:30');
    expect(answer.handled).toBe(true);
    expect(fixture.db.appointments).toHaveLength(1);
    expect(fixture.db.appointments[0]).toMatchObject({ starts_at: choice.iso, treatment_id: 'lamination', status: 'confirmed' });
    expect(fixture.confirmed).toEqual([fixture.db.appointments[0].id]);
    expect(fixture.modelCalls).toHaveLength(1);
    // A confirmation is not another outstanding booking question.
    expect(fixture.db.messages.filter(message => message.direction === 'outbound').at(-1).ai_intent).toBeUndefined();
  });
  it('continues after rejecting the first offers and receiving new ones', async () => {
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    fixture.slots.push(...['15:00', '16:00', '17:00'].map(time => ({ date: '2026-10-05', time, iso: `2026-10-05T${time}:00.000Z` })));
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    const alternatives = await receive('None of those work');
    expect(alternatives.handled).toBe(true);
    expect(alternatives.response).toMatch(/any good/i);
    const choice = fixture.db.booking_conversations[0].offered[1];
    vi.setSystemTime(new Date(NOW.getTime() + 2000));
    fixture.intent = 'general_question';
    const answer = await receive('The second one');
    expect(answer.handled).toBe(true);
    expect(fixture.db.appointments).toHaveLength(1);
    expect(fixture.db.appointments[0]).toMatchObject({ starts_at: choice.iso, status: 'confirmed' });
    expect(fixture.modelCalls).toHaveLength(2);
  });
  it.each(['just_me', 'drafts', 'paused', 'human', 'lost-state', 'slot-taken'])('does not book a short choice when %s intervenes', async blocker => {
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    const writesBefore = fixture.writes.length;
    if (['just_me', 'drafts'].includes(blocker)) fixture.override = blocker;
    if (blocker === 'human') fixture.db.messages.push(row('owner-reply', 'I will check that for you', {
      direction: 'outbound', authored_by: 'human', created_at: new Date(NOW.getTime() + 500).toISOString(),
    }));
    if (blocker === 'lost-state') fixture.db.booking_conversations = [];
    if (blocker === 'slot-taken') fixture.slots = [];
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    fixture.intent = 'general_question';
    const answer = await receive('16:30', blocker === 'paused' ? { ...owner, client_reminder_prefs: { paused: true } } : owner);
    expect(answer.handled).not.toBe(true);
    expect(fixture.writes.slice(writesBefore).some(write => write.table === 'appointments')).toBe(false);
    expect(fixture.confirmed).toEqual([]);
    expect(fixture.delivered).toHaveLength(1);
  });
  it('does not mark a guarded holding reply as a booking question', async () => {
    fixture.db.treatments = [
      { ...treatments[0], id: 'standard', name: 'Brow Tint 11:17' },
      { ...treatments[0], id: 'deluxe', name: 'Brow Tint deluxe' },
    ];
    fixture.intent = 'booking_request';
    const opening = await receive('Could I book a brow tint please?');
    expect(opening.handled).toBe(true);
    expect(opening.response).not.toContain('?');
    expect(fixture.db.messages.filter(message => message.direction === 'outbound').at(-1).ai_intent).toBeUndefined();
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    expect((await receive('The second one')).handled).not.toBe(true);
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
  });
  it('recovers the exact two-turn exchange without a guessed classifier or a booking write', async () => {
    seedQuestion();
    const result = await receive();
    expect(result.error).toBeUndefined();
    expect(result.handled).toBe(true);
    expect(fixture.modelCalls).toEqual([]);
    expect(fixture.delivered).toHaveLength(1);
    const state = fixture.db.booking_conversations[0];
    expect(state.step).toBe('awaiting_pick');
    expect(state.offered.length).toBeGreaterThan(0);
    expect(state.offered.every(slot => slot.date.startsWith('2026-10-') && slot.time >= '16:30')).toBe(true);
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
    expect(result.response).not.toMatch(/confirmed|booked you|booking is booked/i);
  });
  it('asks which lamination version when the actual menu leaves a choice', async () => {
    fixture.db.treatments = [
      { ...treatments[0], id: 'tint', name: 'Brow Lamination & tint' },
      { ...treatments[0], id: 'hybrid', name: 'Brow Lamination & Hybrid stain' },
    ];
    seedQuestion();
    const result = await receive();
    expect(result.handled).toBe(true);
    expect(result.response).toMatch(/tint/);
    expect(result.response).toMatch(/Hybrid stain/);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_treatment');
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
  });
  it.each(['just_me', 'drafts'])('honours the owner’s %s setting on a proven answer', async override => {
    seedQuestion(); fixture.override = override;
    const result = await receive();
    expect(result.handled).not.toBe(true);
    expect(result.escalated).toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });
  it('honours paused messaging', async () => {
    seedQuestion();
    const result = await receive(ANSWER, { ...owner, client_reminder_prefs: { paused: true } });
    expect(result.handled).not.toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });
  it('does not take over from an intervening human answer', async () => {
    seedQuestion();
    fixture.db.messages.push(row('human', 'I will check this for you', { direction: 'outbound', authored_by: 'human', created_at: '2026-10-01T20:59:00Z' }));
    const result = await receive();
    expect(result.handled).not.toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });
  it('does not revive the earlier erroneous story/diary treatment question', async () => {
    seedQuestion();
    fixture.db.messages[0].content = 'When is December dates out!! Need to book in asap xx';
    fixture.intent = 'booking_request';
    const result = await receive();
    expect(result.handled).not.toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });
  it('does not suppress a question about safety in order to continue booking', async () => {
    seedQuestion();
    const result = await receive('Is brow lamination safe while pregnant?');
    expect(result.handled).not.toBe(true);
    expect(fixture.delivered).toEqual([]);
    expect(bookingWrites()).toEqual([]);
  });
  it('starts a remembered treatment question for a new availability request', async () => {
    fixture.intent = 'availability_check';
    const result = await receive(REQUEST);
    expect(result.handled).toBe(true);
    expect(fixture.db.booking_conversations[0]?.step).toBe('awaiting_treatment');
    expect(fixture.db.ai_actions.at(-1).summary).toBe('Asked which treatment the client wants');
    expect(fixture.db.ai_actions.at(-1).details.booking_step).toBe('awaiting_treatment');
    expect(fixture.modelCalls).toHaveLength(1);
    expect(fixture.modelCalls[0].system).toMatch(/intent classifier/);
    expect(fixture.writes.some(write => write.table === 'appointments')).toBe(false);
  });
  it.each([true, false])('takes a weekday enquiry through a treatment and time to one deposit link (new client %s)', async fresh => {
    const salon = { ...owner, autonomy: {}, confidence_threshold: 0.8, stripe_account_id: 'acct_salon',
      stripe_onboarding_complete: true, instagram_page_token: 'fixture', payment_settings: { require_deposit: false } };
    fixture.override = null;
    fixture.checkouts = [];
    fixture.url = 'https://checkout.stripe.com/c/pay/cs_test_example';
    Object.assign(fixture.db.clients[0], fresh ? { email: null, phone: null } : { stripe_customer_id: 'cus_returning' });
    Object.assign(fixture.db.treatments[0], { deposit_percent: 20, requires_patch_test: true });
    fixture.slots.push({ date: '2026-10-10', time: '17:30', iso: '2026-10-10T17:30:00.000Z' });
    fixture.intent = 'availability_check';
    const first = await receive('Hello! Your website won’t open for me. Is there anything this month after 4.30pm on a weekday? I can come after work.', salon);
    expect(first.handled).toBe(true);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_treatment');
    vi.setSystemTime(+NOW + 1000);
    await receive('Brow lamination please if possible x', salon);
    expect(fixture.db.booking_conversations[0].offered.map(s => [s.date, s.time])).toEqual([['2026-10-05', '17:30']]);
    expect(fixture.checkouts).toEqual([]);
    vi.setSystemTime(+NOW + 2000);
    await receive('Monday at half five please xx', salon);
    expect(fixture.db.appointments).toMatchObject([{ status: 'pending', starts_at: fixture.slots[2].iso, deposit_cents: 700 }]);
    expect(fixture.checkouts).toHaveLength(1);
    expect(fixture.delivered.at(-1)).toMatchObject({ recipientId: client.instagram_id });
    expect(fixture.delivered.at(-1).text).toContain(fixture.url);
    expect(fixture.confirmed).toEqual([]);
  });
});

describe('replies to a real opening', () => {
  const earlier = (id, text, minutes, outbound = false, extra = {}) =>
    row(id, text, {
      created_at: new Date(+NOW - minutes * 60000).toISOString(),
      ...(outbound ? { direction: 'outbound', authored_by: 'human', send_status: 'sent' } : {}),
      ...extra,
    });
  function artistOffer() {
    fixture.db.messages.push(
      earlier('ask', 'Are you fully booked?', 80),
      earlier('day', 'I have one space on Monday 5th October', 70, true),
      earlier('when', 'What time is that?', 60),
      earlier('offer', 'I can do 4.30pm or 5.30pm? Xxx', 1, true),
    );
  }
  it('carries the artist’s date and the chosen time through treatment selection and a real confirmation', async () => {
    artistOffer();
    expect((await receive('4.30 please x')).handled).toBe(true);
    vi.setSystemTime(+NOW + 1000);
    expect((await receive('Brow lamination please xx')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((o) => o.time)).toEqual(['16:30']);
    expect(fixture.db.appointments || []).toHaveLength(0);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('Yeah please x')).handled).toBe(true);
    expect(fixture.db.appointments).toMatchObject([
      { starts_at: '2026-10-05T16:30:00.000Z', status: 'confirmed' },
    ]);
  });
  it('recovers when the artist checked the service herself after a client picked a time', async () => {
    artistOffer();
    fixture.db.messages.push(
      earlier('choice', '4.30 please x', 0.6),
      earlier('check', 'Amazing, is that for brow lamination? Xx', 0.3, true),
    );
    expect((await receive('Yeah please x')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((o) => o.time)).toEqual(['16:30']);
    expect(fixture.db.appointments || []).toHaveLength(0);
  });
  it('remembers the actual gap window after an edited invitation and only offers times that fit', async () => {
    fixture.db.messages.push(
      earlier('gap', 'A space just opened up. Interested?', 10, true, {
        authored_by: 'template',
        ai_handled: true,
        template_name: 'gap_offer/2026-10-05/16:00/17:30',
      }),
    );
    expect((await receive('Yes please xx')).handled).toBe(true);
    vi.setSystemTime(+NOW + 1000);
    expect((await receive('Brow lamination')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((o) => o.time)).toEqual(['16:30']);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('Monday 5th October at 4.30pm would be perfect xx')).handled).toBe(true);
    expect(fixture.db.appointments).toHaveLength(1);
  });
  it('answers a time question after the artist gave a day and checks the treatment first', async () => {
    fixture.db.messages.push(
      earlier('ask', 'Are you fully booked until Christmas?', 45),
      earlier('day', 'I have one space on Monday 5th October', 30, true),
    );
    expect((await receive('What time is that? I’m off work so could probably make it? xx')).handled).toBe(
      true,
    );
    expect(fixture.db.booking_conversations[0].offered[0].booking_preferences.dates).toEqual(['2026-10-05']);
    expect(fixture.db.appointments || []).toHaveLength(0);
  });
  it('asks for another date when an invitation no longer fits and can finish on the new date', async () => {
    fixture.db.messages.push(
      earlier('gap', 'A gap', 10, true, {
        authored_by: 'template',
        ai_handled: true,
        template_name: 'gap_offer/2026-10-05/16:30/17:00',
      }),
    );
    const response = await receive('Brow lamination please');
    expect(response.handled).toBe(true);
    expect(response.response).toMatch(/another day/i);
    expect(fixture.db.booking_conversations[0].offered).toEqual([]);
    fixture.slots = [{ date: '2026-10-06', time: '16:30', iso: '2026-10-06T16:30:00.000Z' }];
    vi.setSystemTime(+NOW + 1000);
    expect((await receive('Tuesday please x')).handled).toBe(true);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('That works for me thanks xx')).handled).toBe(true);
    expect(fixture.db.appointments).toMatchObject([{ starts_at: fixture.slots[0].iso, status: 'confirmed' }]);
  });
  it('keeps noon when two times were offered and clarifies an ambiguous hybrid service', async () => {
    fixture.db.treatments = ['Hybrid stain', 'Brow Lamination & Hybrid stain', 'Signature brows'].map(
      (name, i) => ({ ...treatments[0], id: 't' + i, name }),
    );
    fixture.slots = ['12:00', '13:30'].map((time) => ({
      date: '2026-10-05',
      time,
      iso: '2026-10-05T' + time + ':00.000Z',
    }));
    fixture.db.messages.push(
      earlier(
        'day',
        'Hey girl, I think I have one space on Monday 5th October but apart from that yes I’m full xxx',
        970,
        true,
      ),
      earlier('what', 'What time is that? I’m off work so could probably make it? xx', 969),
      earlier('offer', 'I can do 12pm or 1.30pm? Xxx', 4, true, { send_status: null }),
      earlier('choice', '12 please x', 3),
      earlier('check', 'Amazing, Is that for hybrid brows? Xx', 2, true, { send_status: null }),
    );
    expect((await receive('Yeah please x')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_treatment');
    vi.setSystemTime(+NOW + 1000);
    expect((await receive('Hybrid stain please')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((o) => o.time)).toEqual(['12:00']);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('Yes please xx')).handled).toBe(true);
    expect(fixture.db.appointments).toMatchObject([{ starts_at: fixture.slots[0].iso, treatment_id: 't0' }]);
  });
  it('checks a date and time supplied by the client and never treats a request as a confirmed reservation', async () => {
    fixture.db.messages.push(
      earlier('ask', 'Can I book brow lamination?', 10),
      earlier('offer', 'I have a space next week, what day works for you?', 5, true),
    );
    expect((await receive('Monday 5th October at 4.30pm please xx')).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((o) => o.time)).toEqual(['16:30']);
    expect(fixture.db.appointments || []).toHaveLength(0);
  });
  it('recognises a direct request with informal word order', async () => {
    fixture.intent = 'booking_request';
    expect(
      (await receive('Hi lovely any chance I can book appointment with you for Friday 🙏🏻')).handled,
    ).toBe(true);
    expect(fixture.db.booking_conversations[0].step).toBe('awaiting_treatment');
  });
  it.each(['just_me', 'drafts', 'paused', 'failed', 'stale', 'social', 'move', 'ambiguous'])(
    'leaves %s with the artist',
    async (reason) => {
      artistOffer();
      const offer = fixture.db.messages.at(-1);
      if (['just_me', 'drafts'].includes(reason)) fixture.override = reason;
      if (reason === 'failed') offer.send_status = 'failed';
      if (reason === 'stale') fixture.db.messages[1].created_at = new Date(+NOW - 90000000).toISOString();
      if (reason === 'social') offer.content = 'I can do coffee at 4.30pm';
      if (reason === 'move') offer.content = 'I can move your appointment to 4.30pm';
      const salon = reason === 'paused' ? { ...owner, client_reminder_prefs: { paused: true } } : owner;
      await receive(reason === 'ambiguous' ? 'Yes please xx' : '4.30 please x', salon);
      expect(fixture.delivered).toHaveLength(0);
      expect(bookingWrites()).toEqual([]);
    },
  );
});

describe('interpreting a reply to verified times', () => {
  async function offer() {
    fixture.intent = 'booking_request';
    expect((await receive('Can I book brow lamination please?')).handled).toBe(true);
    expect(fixture.db.messages.at(-1).template_name).toMatch(/^booking_pick\//);
    vi.setSystemTime(+NOW + 1000);
  }
  function narrow(options, evidence) {
    fixture.interpretation = { kind: 'narrow', options, evidence };
  }
  it('turns a correction into a priced confirmation, then books only the confirmed option', async () => {
    await offer();
    const reply = 'Scrap the middle one, could I grab the last one instead please lovely xx';
    narrow([3], 'grab the last one');
    const result = await receive(reply);
    expect(result.handled).toBe(true);
    expect(result.response).toMatch(/5.30pm/);
    expect(result.response).toMatch(/6.15pm/);
    expect(result.response).toContain('£35');
    expect(fixture.db.appointments || []).toEqual([]);
    const request = fixture.modelCalls.find((r) => r.output_config && !/intent classifier/i.test(r.system));
    expect(request.model).toBe('claude-haiku-5-5');
    expect(JSON.stringify(request)).not.toContain(client.email);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('Yes please xx')).handled).toBe(true);
    expect(fixture.db.appointments).toMatchObject([{ starts_at: fixture.slots[2].iso, status: 'confirmed' }]);
  });
  it('filters finish deadlines in code and binds the next ordinal to the new list', async () => {
    await offer();
    const reply = 'Need to be out by 6, which would work?';
    narrow([1, 2, 3], 'out by 6');
    expect((await receive(reply)).handled).toBe(true);
    expect(fixture.db.booking_conversations[0].offered.map((s) => s.time)).toEqual(['14:00', '16:30']);
    vi.setSystemTime(+NOW + 2000);
    expect((await receive('The last one')).handled).toBe(true);
    expect(fixture.db.appointments[0].starts_at).toBe(fixture.slots[1].iso);
  });
  it('asks for a school run deadline and never books the deadline itself as a start', async () => {
    await offer();
    const question = await receive('Will I make the school run afterwards?');
    expect(question.response).toMatch(/leave the salon by/i);
    expect(fixture.db.messages.at(-1).template_name).toMatch(/^booking_finish\//);
    vi.setSystemTime(+NOW + 2000);
    const answer = await receive('4.30 please x');
    expect(answer.response).toMatch(/2pm/);
    expect(answer.response).toMatch(/2.45pm/);
    expect(fixture.db.appointments || []).toEqual([]);
    vi.setSystemTime(+NOW + 3000);
    expect((await receive('Yes please xx')).handled).toBe(true);
    expect(fixture.db.appointments[0].starts_at).toBe(fixture.slots[0].iso);
    expect(fixture.modelCalls).toHaveLength(1);
  });
  it('keeps multi-person requests for the artist', async () => {
    await offer();
    await receive('Can I have two of those for me and mum?');
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.db.messages.at(-1).escalated).toBe(true);
    expect(fixture.db.appointments || []).toEqual([]);
  });
  it('does not offer another time when the client will get back to us', async () => {
    await offer();
    await receive('I’ll get back to you when I know my shifts');
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.db.messages.at(-1).escalated).toBe(false);
  });
  it('checks the diary again before suggesting an interpreted choice', async () => {
    await offer();
    narrow([3], 'latest');
    fixture.slots.pop();
    const r = await receive('Could we do the latest of those please');
    expect(r.response).toMatch(/another day/i);
    expect(fixture.db.appointments || []).toEqual([]);
  });
  it.each([
    'made up evidence',
    'invalid option',
    'different menu',
    'owner intervened',
    'review',
    'malformed',
  ])('cannot act on %s', async (reason) => {
    await offer();
    narrow([3], 'latest');
    if (reason === 'made up evidence') narrow([2], 'not in the reply');
    if (reason === 'invalid option') narrow([4], 'latest');
    if (reason === 'different menu')
      fixture.onInterpret = () => fixture.db.booking_conversations[0].offered.reverse();
    if (reason === 'owner intervened')
      fixture.onInterpret = () =>
        fixture.db.messages.push(
          row('human', 'I will check', {
            direction: 'outbound',
            authored_by: 'human',
            created_at: new Date(+NOW + 1200).toISOString(),
          }),
        );
    if (reason === 'review') fixture.interpretation = { kind: 'review', options: [], evidence: '' };
    if (reason === 'malformed') fixture.interpretation = { book: true };
    await receive('Could we do the latest of those please');
    expect(fixture.delivered).toHaveLength(1);
    expect(fixture.db.appointments || []).toEqual([]);
  });
});

it.each([0,8])('finishes the WhatsApp booking in the same chat after %i previous visits', async visits => {
  const salon = { ...owner, autonomy:{whatsapp_enquiries:'new'}, whatsapp_phone_id:'test', stripe_account_id:'acct_salon',
    stripe_onboarding_complete:true, payment_settings:{require_deposit:false} };
  fixture.db.beauticians=[salon];
  Object.assign(fixture.db.clients[0],{whatsapp_id:'fictional-wa',total_visits:visits});
  fixture.checkouts=[];
  fixture.url='https://checkout.stripe.com/c/pay/cs_test_example';
  Object.assign(fixture.db.treatments[0],{deposit_percent:20,requires_patch_test:true});
  fixture.override=null;
  async function ask(text,intent) {
    vi.setSystemTime(Date.now()+1000);
    fixture.intent=intent;
    const id='wa-'+fixture.db.messages.length;
    fixture.db.messages.push(row(id,text,{channel:'whatsapp',created_at:new Date().toISOString()}));
    return processInboundMessage(id,salon,fixture.db.clients[0],text,'whatsapp');
  }
  expect((await ask('Can I book this month after 4.30pm on a weekday?', 'booking_request')).handled).toBe(true);
  expect((await ask('Brow lamination please if possible x','booking_request')).handled).toBe(true);
  expect((await ask('Monday at half five please xx','booking_request')).handled).toBe(true);
  expect(fixture.db.appointments).toMatchObject([{status:'pending',starts_at:fixture.slots[2].iso,deposit_cents:700}]);
  expect(fixture.checkouts).toHaveLength(1);
  expect(fixture.delivered.at(-1).to).toBe('fictional-wa');
  expect(fixture.delivered.at(-1).body).toContain(fixture.url);
  expect(fixture.confirmed).toEqual([]);
});
