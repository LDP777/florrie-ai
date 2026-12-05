import express from 'express';
import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({}));
vi.mock('../../src/config.js', () => ({ supabase: { from: (table) => state.from(table), rpc: (...args) => state.rpc(...args) } }));
vi.mock('../../src/middleware/auth.js', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.sendStatus(401);
    req.beautician = state.owner;
    next();
  },
}));
vi.mock('../../src/middleware/require-plan.js', () => ({ paywall: (req, res, next) => next() }));
vi.mock('../../src/lib/gap-availability.js', async (original) => ({
  ...(await original()),
  currentGapCalendar: async () => state.calendar,
}));
vi.mock('../../src/lib/outbound-guard.js', () => ({
  GUARD: { FREQUENCY_MIN_DAYS: 7 },
  evaluateOutbound: async () => {
    state.duringGuard?.();
    return state.verdict;
  },
}));
vi.mock('../../src/services/notifications.js', () => ({
  sendEmail: (args) => state.send(args),
  sendInstagramDM: (args) => state.send(args),
  sendWhatsAppText: (args) => state.send(args),
  logOutboundToThread: vi.fn(),
}));
import router from '../../src/routes/gap-offers.js';

const server = express().use(express.json(), router).listen(0, '127.0.0.1');
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});
const url = (path) => 'http://127.0.0.1:' + server.address().port + path;
const post = (path, body) =>
  fetch(url('/' + path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'fixture' },
    body: JSON.stringify(body),
  });
const call = async (path, body) => {
  const res = await post(path, body);
  expect(res.status).toBe(200);
  return res.json();
};
const date = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
const time = { date, start_time: '11:00', end_time: '12:00' };
const input = () => ({ ...time, ids: [state.alice.id], message: 'A space for you?' });
async function approved() {
  const { rows } = await call('review', input());
  return { ...input(), approval: rows[0].approval };
}

beforeEach(() => {
  vi.stubEnv('RESEND_API_KEY', 'fixture');
  vi.stubEnv('SUPABASE_SERVICE_KEY', 'fixture');
  state.owner = {
    id: randomUUID(),
    booking_slug: 'studio',
    business_name: 'Studio',
    instagram_page_token: 'fixture',
  };
  state.calendar = {
    beautician: state.owner,
    gaps: [{ date, start: '11:00', end: '12:00', dayLabel: 'Monday', duration_minutes: 60 }],
  };
  state.alice = {
    id: randomUUID(),
    beautician_id: state.owner.id,
    first_name: 'Alice',
    marketing_consent: true,
    email: 'alice@example.org',
  };
  state.db = {
    clients: [state.alice],
    appointments: [],
    waitlist: [
      { beautician_id: state.owner.id, client_id: state.alice.id, treatment_id: 'brows', status: 'waiting' },
    ],
    messages: [],
    outbound_sends: [],
    treatments: [
      {
        beautician_id: state.owner.id,
        id: 'brows',
        name: 'Brows',
        is_active: true,
        booking_enabled: true,
        duration_minutes: 45,
        price_cents: 3000,
      },
    ],
  };
  state.duringGuard = null;
  state.verdict = { decision: 'approve' };
  state.send = vi.fn(async () => ({ id: 'accepted' }));
  state.from = (table) => {
    const records = state.db[table];
    let rows = records;
    const q = {
      select() {
        return q;
      },
      order() {
        return q;
      },
      eq(k, v) {
        rows = rows.filter((r) => r[k] === v);
        return q;
      },
      is(k, v) {
        rows = rows.filter((r) => (r[k] ?? null) === v);
        return q;
      },
      in(k, v) {
        rows = rows.filter((r) => v.includes(r[k]));
        return q;
      },
      gte(k, v) {
        rows = rows.filter((r) => r[k] >= v);
        return q;
      },
      range(a, b) {
        return { data: rows.slice(a, b + 1) };
      },
      insert(row) {
        if (records.some((r) => r.id === row.id)) return { error: { code: '23505' } };
        records.push({ ...row, created_at: new Date().toISOString() });
        return {};
      },
      update(patch) {
        q.patch = patch;
        return q;
      },
      maybeSingle() {
        rows.forEach((r) => Object.assign(r, q.patch));
        return { data: rows[0] };
      },
      then(resolve) {
        resolve(q.patch ? q.maybeSingle() : { data: rows, count: rows.length });
      },
    };
    return q;
  };
});

it('requires owner authentication and checks duration including buffers', async () => {
  expect((await fetch(url('/people'), { method: 'POST' })).status).toBe(401);
  expect((await call('times', { date })).gaps).toHaveLength(1);
  state.db.treatments[0].buffer_minutes = 16;
  expect((await call('times', { date })).gaps).toHaveLength(0);
});
it('limits suggestions to eligible salon clients and checks the chat window', async () => {
  state.alice.instagram_id = 'ig';
  for (const change of [
    { beautician_id: randomUUID() },
    { marketing_consent: false },
    { marketing_opted_out_at: 'yesterday' },
    { blocked_at: 'today' },
    { archived_at: 'today' },
    { email: null },
  ]) {
    state.db.clients.push({ ...state.alice, id: randomUUID(), ...change });
  }
  state.db.messages.push({
    beautician_id: state.owner.id,
    client_id: state.alice.id,
    direction: 'inbound',
    channel: 'instagram',
    created_at: '2020-01-01',
  });
  const { people } = await call('people', time);
  expect(people).toEqual([expect.objectContaining({ name: 'Alice', channel: 'email', waiting: true })]);
  state.db.messages[0].created_at = new Date().toISOString();
  expect((await call('people', time)).people[0].channel).toBe('instagram');
  expect(state.send).not.toHaveBeenCalled();
});
it('rejects changed copy, new contact details, withdrawn permission and a late diary conflict', async () => {
  const body = await approved();
  expect((await call('send', { ...body, message: 'Changed' })).status).toBe('skipped');
  state.alice.email = 'different@example.org';
  expect((await call('send', body)).status).toBe('skipped');
  state.alice.email = 'alice@example.org';
  state.verdict = { decision: 'block', reason: 'quiet_hours' };
  expect((await call('send', body)).status).toBe('skipped');
  state.verdict = { decision: 'approve' };
  state.alice.marketing_consent = false;
  expect((await call('send', body)).status).toBe('skipped');
  state.alice.marketing_consent = true;
  state.duringGuard = () => {
    state.calendar.gaps = [];
  };
  expect((await post('send', body)).status).toBe(409);
  expect(state.send).not.toHaveBeenCalled();
});
it('sends once, links to the offered day and only unsubscribes on a valid POST', async () => {
  const body = await approved();
  const results = await Promise.all([call('send', body), call('send', body)]);
  expect(results.map((r) => r.status).sort()).toEqual(['sent', 'skipped']);
  expect(state.send).toHaveBeenCalledTimes(1);
  const email = state.send.mock.calls[0][0];
  expect(email.text).toContain('/book/studio?opening=' + date);
  const path = new URL(email.headers['List-Unsubscribe'].slice(1, -1)).pathname.replace(
    '/api/gap-offers',
    '',
  );
  expect((await fetch(url(path))).status).toBe(200);
  expect((await fetch(url(path + '0'), { method: 'POST' })).status).toBe(404);
  expect(state.alice.marketing_consent).toBe(true);
  expect((await fetch(url(path), { method: 'POST' })).status).toBe(200);
  expect(state.alice.marketing_consent).toBe(false);
});
it('holds uncertain sends and never retries on another channel', async () => {
  const body = await approved();
  state.send.mockRejectedValueOnce(new Error('timeout'));
  expect((await call('send', body)).status).toBe('unknown');
  expect((await call('send', body)).status).toBe('skipped');
  expect(state.send).toHaveBeenCalledTimes(1);
});

function addClient(name) {
  const client = { ...state.alice, id: randomUUID(), first_name: name, email: name + '@example.org' };
  state.db.clients.push(client);
  return client.id;
}

function visit(id, daysBeforeGap, hour = 11, overrides = {}) {
  const start = new Date(Date.parse(date) - daysBeforeGap * 86400000 + hour * 3600000);
  state.db.appointments.push({
    beautician_id: state.owner.id,
    client_id: id,
    treatment_id: 'brows',
    status: 'completed',
    starts_at: start.toISOString(),
    ends_at: new Date(+start + 2700000).toISOString(),
    ...overrides,
  });
}

it('ranks an explicit request first, then regulars due for this treatment by day and time fit', async () => {
  const zoe = addClient('Zoe'),
    amy = addClient('Amy');
  for (const days of [28, 56, 84]) {
    visit(zoe, days);
    visit(amy, days, 17);
  }
  const { people } = await call('people', time);
  expect(people.map((p) => p.name)).toEqual(['Alice', 'Zoe', 'Amy']);
  expect(people[1].reason).toMatch(/Brows about every 4 weeks/);
  expect(people[1].reason).toContain(
    new Date(date).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
  );
});

it('keeps weak, mismatched and already booked names searchable without suggesting them', async () => {
  state.db.waitlist = [];
  const once = addClient('Once'),
    booked = addClient('Booked'),
    different = addClient('Different'),
    early = addClient('Early');
  visit(once, 28);
  visit(once, 28);
  visit(once, 56);
  for (const days of [28, 56, 84]) {
    visit(booked, days);
    visit(different, days, 11, { treatment_id: 'other' });
    visit(early, days - 16);
    visit(once, days, 11, { beautician_id: randomUUID() });
  }
  visit(booked, -3, 11, { status: 'confirmed' });
  const { people } = await call('people', time);
  expect(people).toHaveLength(5);
  expect(people.find((p) => p.id === booked).alreadyBooked).toBe(true);
  expect(people.filter((p) => p.reason)).toEqual([]);
});

it('tests actual treatment starts across noon, including buffers and explicit waitlist preferences', async () => {
  state.db.waitlist[0].preferred_time = 'afternoon';
  for (const days of [28, 56, 84]) visit(state.alice.id, days);
  expect((await call('people', time)).people[0].reason).toBeUndefined();
  state.calendar.gaps[0].end = '13:00';
  const longer = { ...time, end_time: '13:00' };
  expect((await call('people', longer)).people[0].waiting).toBe(true);
  state.db.treatments[0].buffer_minutes = 20;
  expect((await call('people', longer)).people[0].reason).toBeUndefined();
});

it('caps the shortlist and offers manual selection when the history lookup fails', async () => {
  for (let i = 0; i < 7; i++) {
    const id = addClient('Regular' + i);
    for (const days of [28, 56, 84]) visit(id, days);
  }
  const { people } = await call('people', time);
  expect(people.filter((p) => p.reason)).toHaveLength(5);
  expect(people).toHaveLength(8);
  const from = state.from;
  state.from = (table) => {
    if (table === 'appointments') throw Error('Unavailable');
    return from(table);
  };
  const fallback = await call('people', time);
  expect(fallback.suggestionsUnavailable).toBe(true);
  expect(fallback.people).toHaveLength(8);
  expect(fallback.people.some((p) => p.reason)).toBe(false);
  expect(state.send).not.toHaveBeenCalled();
});

it('respects explicit start windows and how long the client wants to wait', async () => {
  const request = state.db.waitlist[0];
  request.preferred_time_start = '11:16:00';
  expect((await call('people', time)).people[0].reason).toBeUndefined();
  request.preferred_time_start = '11:15:00';
  expect((await call('people', time)).people[0].waiting).toBe(true);
  request.created_at = new Date().toISOString();
  request.max_wait_days = 2;
  expect((await call('people', time)).people[0].reason).toBeUndefined();
});

it('uses the latest brow visit across services and extras, even when the old treatment is archived', async () => {
  state.db.waitlist = [];
  for (const days of [28, 56, 84]) visit(state.alice.id, days);
  expect((await call('people', time)).people[0].reason).toMatch(/Brows/);
  state.db.treatments.push({
    id: 'old',
    beautician_id: state.owner.id,
    name: 'Hybrid stain',
    category: 'brows',
    is_active: false,
  });
  visit(state.alice.id, 9, 12, { treatment_id: 'lashes', extra_treatment_ids: ['old'] });
  const person = (await call('people', time)).people[0];
  expect(person.reason).toBeUndefined();
  expect(person.recentVisit).toMatch(/Brows on .*Under 3 weeks/);
  expect((await call('review', input())).rows[0].error).toMatch(/individually/);
  const manual = await call('review', { ...input(), seenVisits: { [person.id]: person.recentVisit } });
  expect(manual.rows[0].recentVisit).toBe(person.recentVisit);
  expect(manual.rows[0].approval).toBeTruthy();
});

it('rechecks a new brow visit before sending even when the client was on the waitlist', async () => {
  const body = await approved();
  visit(state.alice.id, 8);
  expect((await call('people', time)).people[0].reason).toBeUndefined();
  expect((await call('send', body)).status).toBe('skipped');
  expect(state.send).not.toHaveBeenCalled();
});

it('measures spacing to the offered date and ignores cancelled visits and patch tests', async () => {
  state.db.treatments.push({
    id: 'test',
    beautician_id: state.owner.id,
    name: 'Brow patch test',
    category: 'brows',
  });
  visit(state.alice.id, 21);
  visit(state.alice.id, 8, 12, { status: 'cancelled' });
  visit(state.alice.id, 9, 12, { treatment_id: 'test' });
  expect((await call('people', time)).people[0].waiting).toBe(true);
  visit(state.alice.id, 20);
  expect((await call('people', time)).people[0].reason).toBeUndefined();
});

it('allows an explicit lash request after a brow visit', async () => {
  visit(state.alice.id, 9);
  state.db.treatments.push({
    ...state.db.treatments[0],
    id: 'lashes',
    category: 'lashes',
    name: 'Lash tint',
  });
  state.db.waitlist[0].treatment_id = 'lashes';
  expect((await call('people', time)).people[0].reason).toMatch(/Lash tint/);
});

it('pages the complete receipt list only for the signed-in salon and fails visibly', async () => {
  const headers = { authorization: 'Bearer demo' };
  const range = vi.fn().mockResolvedValue({ data: [{ issue: 'unlinked' }], count: 11 });
  const order = vi.fn(() => ({ range }));
  const eq = vi.fn(() => ({ order })), neq = vi.fn(() => ({ order }));
  state.rpc = vi.fn(() => ({ eq, neq }));
  expect((await fetch(url('/receipts/history'))).status).toBe(401);
  expect((await fetch(url('/receipts/history?offset=-1'), { headers })).status).toBe(400);
  expect(state.rpc).not.toHaveBeenCalled();
  const res = await fetch(url('/receipts/history?offset=10&owner=another'), { headers });
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.json()).toEqual({ receipts: [{ issue: 'unlinked' }], total: 11, pageSize: 10 });
  expect(state.rpc).toHaveBeenCalledWith('salon_card_receipt_issues', { p_owner: state.owner.id, p_since: null }, { count: 'exact' });
  expect(order).toHaveBeenCalledWith('row_index');
  expect(range).toHaveBeenCalledWith(10,19);
  expect(neq).toHaveBeenCalledWith('issue','deleted');
  expect((await fetch(url('/receipts/history?group=deleted'), { headers })).status).toBe(200);
  expect(eq).toHaveBeenCalledWith('issue','deleted');
  range.mockResolvedValue({ data:null, error:{code:'offline'} });
  expect((await fetch(url('/receipts/history'), { headers })).status).toBe(503);
});
