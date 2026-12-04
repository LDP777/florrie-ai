import express from 'express';
import { randomUUID } from 'node:crypto';
import { beforeEach, afterAll, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({}));
vi.mock('../../src/config.js', () => ({ supabase: { from: (table) => state.from(table) } }));
vi.mock('../../src/middleware/auth.js', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.sendStatus(401);
    req.beautician = state.owner;
    next();
  },
}));
vi.mock('../../src/middleware/require-plan.js', () => ({ paywall: (req, res, next) => next() }));
vi.mock('../../src/services/gap-fill-engine.js', () => ({
  getGapFillSuggestions: async () => [
    {
      matches: [
        { type: 'waitlist', client: state.alice, treatment: { name: 'Brows' }, reason: 'Waiting for brows' },
      ],
    },
  ],
}));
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
    messages: [],
    outbound_sends: [],
    treatments: [
      {
        beautician_id: state.owner.id,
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
        resolve(q.patch ? q.maybeSingle() : { data: rows });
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
