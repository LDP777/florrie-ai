import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  openQuestion,
  matchingMonths,
  compareVisits,
  openEnquiries,
} from '../../src/lib/brief-opportunities.js';
import { createBriefActions, carePlan } from '../../src/services/brief-actions.js';
import { missingSetupForms } from '../../src/lib/setup-readiness.js';

const now = new Date('2026-12-06T14:00:00Z');
const owner = { id: randomUUID(), instagram_page_token: 'connection' };
const input = { kind: 'care', id: randomUUID(), client: randomUUID() };
const msg = (content, minutes = 35, direction = 'inbound') => ({
  id: randomUUID(),
  client_id: input.client,
  content,
  direction,
  created_at: new Date(+now - minutes * 60000).toISOString(),
  channel: 'instagram',
  beautician_id: owner.id,
});
describe('unanswered conversations', () => {
  it('recognises a treatment reply after a booking question and a choice split across bubbles', () => {
    expect(
      openQuestion(
        [msg('A brow lamination if possible x'), msg('Which treatment are you after, xx', 36, 'outbound')],
        now,
      )?.treatment,
    ).toBe(true);
    const q = openQuestion(
      [msg('please xx'), msg('Thursday at 4:30', 36), msg('What times work?', 40, 'outbound')],
      now,
    );
    expect(q).toMatchObject({ choice: true, excerpt: 'Thursday at 4:30 please xx' });
    expect(openQuestion([msg('Can I book an appointment?')], now)).toBeTruthy();
  });
  it('leaves social chat, settled threads, opt-outs, recent turns and expired windows alone', () => {
    for (const rows of [
      [msg('Thank you gorg ❤️❤️')],
      [msg('Keeping an eye out on December 7th 😂 xx')],
      [msg('Stop, no longer need to book')],
      [msg('Can I book?', 1)],
      [msg('Can I book?', 1440)],
      [msg('All sorted', 1, 'outbound'), msg('Can I book?')],
      [msg('Friday'), msg('Happy birthday', 60, 'outbound')],
    ])
      expect(openQuestion(rows, now)).toBeNull();
  });
  it('checks linked bookings, last reply and salon boundaries again', async () => {
    const store = {
      messages: [msg('Can I book a brow appointment?')],
      clients: [
        { beautician_id: owner.id, id: input.client, instagram_id: 'private', instagram_username: 'demo' },
      ],
      salon_profile_links: [],
      appointments: [],
    };
    const read = () => openEnquiries(mock(store), owner, now);
    expect(await read()).toMatchObject([{ name: '@demo' }]);
    const id = randomUUID();
    store.salon_profile_links.push({
      beautician_id: owner.id,
      thread_id: input.client,
      client_id: id,
      approved_at: '2026-01-01',
    });
    store.appointments.push({
      beautician_id: randomUUID(),
      client_id: id,
      status: 'confirmed',
      starts_at: '2026-12-10',
    });
    expect(await read()).toHaveLength(1);
    store.appointments[0].beautician_id = owner.id;
    expect(await read()).toEqual([]);
    store.appointments = [];
    store.messages.unshift(msg('I’ll check', 2, 'outbound'));
    expect(await read()).toEqual([]);
  });
});
describe('diary context', () => {
  it('compares equal numbers of local dates through leap days and year changes', () => {
    expect(matchingMonths(new Date('2024-03-31T14:00Z'), 'Europe/London').days).toBe(29);
    expect(matchingMonths(new Date('2026-12-31T20:00Z'), 'Asia/Tokyo').previous.from).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    const a = { treatment_id: 'b' },
      b = { treatment_id: 'l' };
    expect(compareVisits(matchingMonths(now), [a, a, a], [b], new Map([['b', 'Brows']]))).toMatchObject({
      days: 6,
      current: 3,
      previous: 1,
      changes: [
        { name: 'Brows', current: 3, previous: 0 },
        { current: 0, previous: 1 },
      ],
    });
  });
  it('uses the active default only when there is no explicit assignment', () => {
    const forms = [{ id: 'active', is_default: true }];
    expect(
      missingSetupForms(
        [
          { requires_patch_test: true },
          { requires_consultation: true },
          { consultation_form_id: 'inactive' },
        ],
        forms,
      ),
    ).toBe(1);
    expect(missingSetupForms([{ requires_patch_test: true }], [])).toBe(1);
    expect(missingSetupForms([{ requires_patch_test: true }], null)).toBeNull();
    expect(missingSetupForms([{}], null)).toBe(0);
  });
  it('never chases a locked or completed form, a reaction or a test too close to the visit', () => {
    const ready = {
      forms: [{ status: 'pending', available: true }],
      patch: { state: 'ready', can_complete: true },
    };
    expect(carePlan(ready, 50)).toEqual({ purpose: 'form', count: 1 });
    for (const state of ['waiting', 'booked', 'review', 'timing_review'])
      expect(carePlan({ ...ready, patch: { state } }, 65).reason).toBeTruthy();
    expect(carePlan({ ...ready, patch: { state: 'needed' } }, 49).purpose).toBe('patch');
    expect(carePlan({ ...ready, patch: { state: 'needed' } }, 48).reason).toBeTruthy();
    for (const forms of [
      [{ status: 'received' }],
      [{ status: 'pending', available: false }],
      [{ review_required: true }],
      [],
    ])
      expect(carePlan({ ...ready, forms }, 60).reason).toBeTruthy();
  });
});

function mock(store) {
  return {
    from(table) {
      let rows = (store[table] ??= []),
        one = false,
        update;
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        eq(k, v) {
          rows = rows.filter((r) => r[k] === v);
          return q;
        },
        in(k, values) {
          rows = rows.filter((r) => values.includes(r[k]));
          return q;
        },
        not(k) {
          rows = rows.filter((r) => r[k] != null);
          return q;
        },
        gte(k, v) {
          rows = rows.filter((r) => r[k] >= v);
          return q;
        },
        maybeSingle() {
          one = true;
          return q;
        },
        abortSignal() {
          return q;
        },
        insert(r) {
          if (rows.some((x) => x.id === r.id)) return { error: { code: '23505' } };
          rows.push(r);
          return {};
        },
        update(v) {
          update = v;
          return q;
        },
        then(resolve) {
          if (update) rows.forEach((r) => Object.assign(r, update));
          resolve({ data: one ? (rows[0] ?? null) : rows });
        },
      };
      return q;
    },
  };
}
function fixture() {
  const store = { outbound_sends: [], messages: [], appointment_reminder_deliveries: [] };
  const row = {
    name: 'Demo',
    address: 'test@example.invalid',
    channel: 'email',
    url: 'https://example.invalid/manage/private',
    text: 'Please check your form',
    purpose: 'form',
    source: ['pending'],
    key: randomUUID(),
  };
  const deliver = vi.fn(async () => true),
    guard = vi.fn(async () => ({ decision: 'send' }));
  const service = createBriefActions({
    db: mock(store),
    deliver,
    guard,
    clock: () => now,
    secret: 'fictional',
    readReceipts: async () => [],
    resolveCare: async () => ({ ...row }),
  });
  const preview = async () => (await service.preview(owner, { items: [input] })).rows[0];
  const draft = async () => ({
    ...input,
    approval: (await preview()).approval,
    text: 'Edited by the artist',
  });
  return { store, row, deliver, guard, preview, draft, send: service.send };
}
describe('artist-reviewed messages', () => {
  it('keeps the management token server-side and sends only the reviewed recipient once across concurrent taps', async () => {
    const f = fixture(),
      d = await f.draft();
    expect(JSON.stringify(await f.preview())).not.toContain('manage/private');
    expect(f.deliver).not.toHaveBeenCalled();
    const results = await Promise.all([f.send(owner, d), f.send(owner, d)]);
    expect(results.map((r) => r.status).sort()).toEqual(['accepted', 'skipped']);
    expect(f.deliver).toHaveBeenCalledOnce();
    expect(f.deliver.mock.calls[0][3]).toBe(d.text + '\n\n' + f.row.url);
    expect(JSON.stringify(f.store.outbound_sends)).not.toContain('manage/private');
    expect((await f.preview()).approval).toBeUndefined();
  });
  it('rejects tampering, stale evidence, another salon, changed contact details and pauses', async () => {
    const f = fixture(),
      d = await f.draft();
    await expect(f.send(owner, { ...d, address: 'wrong@example.invalid' })).rejects.toThrow();
    for (const [o, v] of [
      [{ ...owner, id: randomUUID() }, d],
      [owner, { ...d, client: randomUUID() }],
      [{ ...owner, client_reminder_prefs: { paused: true } }, d],
    ])
      expect((await f.send(o, v)).status).toBe('skipped');
    f.guard.mockResolvedValueOnce({ decision: 'block' });
    expect((await f.send(owner, d)).status).toBe('skipped');
    f.row.address = 'changed@example.invalid';
    expect((await f.send(owner, d)).status).toBe('skipped');
    f.row.address = 'test@example.invalid';
    f.row.source = ['received'];
    expect((await f.send(owner, d)).status).toBe('skipped');
    expect(f.deliver).not.toHaveBeenCalled();
  });
  it('stops if a reminder arrived after preview or the link was recently sent', async () => {
    const f = fixture(),
      d = await f.draft();
    f.store.appointment_reminder_deliveries.push({
      beautician_id: owner.id,
      appointment_id: input.id,
      message_type: 'consultation_form',
      created_at: now.toISOString(),
      state: 'waiting',
    });
    expect((await f.send(owner, d)).status).toBe('skipped');
    f.store.appointment_reminder_deliveries = [];
    f.store.messages.push({ ...msg(f.row.url, 5, 'outbound'), channel: 'email' });
    expect((await f.send(owner, d)).status).toBe('skipped');
    expect(f.deliver).not.toHaveBeenCalled();
  });
  it('never retries an ambiguous provider result', async () => {
    const f = fixture(),
      d = await f.draft();
    f.deliver.mockRejectedValueOnce(Error('timeout'));
    expect((await f.send(owner, d)).status).toBe('unknown');
    expect((await f.send(owner, d)).status).toBe('skipped');
    expect(f.deliver).toHaveBeenCalledOnce();
  });
});
