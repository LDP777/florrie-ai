import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/services/notifications.js', () => ({ sendEmail: vi.fn() }));
import { aftercareCardSchema, aftercareDue, careEmail } from '../../src/lib/aftercare-cards.js';
import { createAftercareDelivery } from '../../src/services/aftercare-cards.js';

const time = Date.parse('2026-12-02T15:00:00Z');
function fixture() {
  const owner = { id: 'owner', owner_access_approved: true, business_name: 'Demo Salon', email: 'salon@example.test', timezone: 'Europe/London', auto_reply_enabled: false, client_reminder_prefs: { paused: true } };
  const card = { id: 'card', beautician_id: owner.id, treatment_id: 'treatment', treatment_name: 'Brows', auto_send: true, enabled_at: '2026-12-01T10:00:00Z', send_after_hours: 1, instructions: [{ title: 'Care', text: 'Keep them dry.' }], products: [], personal_note: '' };
  const appointment = { id: 'visit', beautician_id: owner.id, client_id: 'client', treatment_id: card.treatment_id, status: 'completed', ends_at: '2026-12-02T12:00:00Z' };
  const client = { id: 'client', beautician_id: owner.id, email: 'client@example.test', first_name: 'Demo' };
  const rows = [], accepted = new Map();
  let failFinish = false, deleting = false, failBegin = false, clock = time;
  const send = vi.fn(async payload => {
    if (!accepted.has(payload.idempotencyKey)) accepted.set(payload.idempotencyKey, { id: `mail-${accepted.size + 1}` });
    return accepted.get(payload.idempotencyKey);
  });
  const store = {
    cards: async () => [structuredClone(card)], card: async () => structuredClone(card), owner: async () => structuredClone(owner),
    deleting: async () => deleting, appointments: async () => [structuredClone(appointment)], appointment: async () => structuredClone(appointment), client: async () => structuredClone(client),
    reserve: async () => {
      if (rows.length) return null;
      const r = { id: 'delivery', card_id: card.id, beautician_id: owner.id, appointment_id: appointment.id, client_id: client.id, appointment_ends_at: appointment.ends_at, state: 'pending', lease_token: null };
      rows.push(r); return structuredClone(r);
    },
    pending: async () => rows.filter(r => ['pending', 'sending'].includes(r.state)).map(r => ({ id: r.id })),
    claim: async id => { const r = rows.find(r => r.id === id); if (!r || !['pending', 'sending'].includes(r.state) || r.lease_token) return null; r.state = 'sending'; r.lease_token = 'lease'; r.lease_until = new Date(clock + 5 * 60000).toISOString(); return structuredClone(r); },
    begin: async (row, payload, at) => { if (failBegin) throw Error('Write failed'); const r = rows.find(r => r.id === row.id); Object.assign(r, { payload: structuredClone(payload), first_attempt_at: r.first_attempt_at || at }); return structuredClone(r); },
    finish: async (row, patch) => { if (failFinish && patch.state === 'sent') throw Error('Write after send failed'); const r = rows.find(r => r.id === row.id); Object.assign(r, patch, { lease_token: null }); },
    prune: vi.fn(async () => {}),
  };
  const service = createAftercareDelivery({ store, send, now: () => new Date(clock) });
  return { owner, card, appointment, client, rows, send, store, service, accepted,
    advance: ms => { clock += ms; },
    failFinish: v => { failFinish = v; }, deleting: v => { deleting = v; }, failBegin: v => { failBegin = v; } };
}

describe('automatic care-card delivery', () => {
  it('sends selected aftercare while AI replies and conversation nudges are paused', async () => {
    const f = fixture(); await f.service.process(); await f.service.process();
    expect(f.send).toHaveBeenCalledTimes(1); expect(f.rows[0].state).toBe('sent');
    expect(f.send.mock.calls[0][0].text).toContain('Keep them dry.');
    expect(f.send.mock.calls[0][0].attemptDeadlineAt).toBe(Date.parse(f.rows[0].first_attempt_at) + 23 * 60 * 60000);
  });
  it.each(['cancelled', 'no_show', 'confirmed'])('does not queue a %s visit', async status => {
    const f = fixture(); f.appointment.status = status; await f.service.process(); expect(f.send).not.toHaveBeenCalled(); expect(f.rows).toEqual([]);
  });
  it('excludes historical appointments when automatic care is switched on', async () => {
    const f = fixture(); f.card.enabled_at = '2026-12-02T14:00:00Z'; await f.service.process(); expect(f.rows).toEqual([]);
  });
  it('does not send when salon access has been withdrawn', async () => {
    const f = fixture(); f.owner.owner_access_approved = false;
    await f.service.process(); expect(f.send).not.toHaveBeenCalled(); expect(f.rows).toEqual([]);
  });
  it('includes an explicitly matching extra treatment, but never a different artist', () => {
    const f = fixture(); f.appointment.treatment_id = 'other'; f.appointment.extra_treatment_ids = ['treatment'];
    expect(aftercareDue(f.card, f.appointment, f.owner, time)).toBe('2026-12-02T13:00:00.000Z');
    f.appointment.beautician_id = 'other-artist'; expect(aftercareDue(f.card, f.appointment, f.owner, time)).toBeNull();
  });
  it('uses the salon instant during summer time and waits for the configured delay', () => {
    const f = fixture(); f.card.enabled_at = '2026-07-01T09:00:00Z'; f.appointment.ends_at = '2026-07-02T13:00:00Z';
    expect(aftercareDue(f.card, f.appointment, f.owner, Date.parse('2026-07-02T12:59:00Z'))).toBeNull();
    expect(aftercareDue(f.card, f.appointment, f.owner, Date.parse('2026-07-02T13:00:00Z'))).toBe('2026-07-02T13:00:00.000Z');
  });
  it.each(['disabled', 'deleted', 'blocked', 'no-email', 'new-end', 'new-client', 'account-deleting', 'access-withdrawn'])('rechecks %s before sending an already queued message', async change => {
    const f = fixture(); await f.store.reserve();
    if (change === 'disabled') f.card.auto_send = false;
    if (change === 'deleted') f.client.deleted_at = new Date(time).toISOString();
    if (change === 'blocked') f.client.blocked_at = new Date(time).toISOString();
    if (change === 'no-email') f.client.email = null;
    if (change === 'new-end') f.appointment.ends_at = '2026-12-02T13:30:00Z';
    if (change === 'new-client') f.appointment.client_id = 'someone-else';
    if (change === 'account-deleting') f.deleting(true);
    if (change === 'access-withdrawn') f.owner.owner_access_approved = false;
    await f.service.deliver('delivery'); expect(f.send).not.toHaveBeenCalled(); expect(f.rows[0].state).toBe('skipped');
  });
  it('retries a lost success record with the same frozen email and provider key', async () => {
    const f = fixture(); f.failFinish(true); await expect(f.service.process()).rejects.toThrow('retry');
    f.failFinish(false); f.card.instructions[0].text = 'New instructions'; await f.service.process();
    expect(f.send).toHaveBeenCalledTimes(2); expect(f.accepted.size).toBe(1);
    expect(f.send.mock.calls[1][0]).toEqual(f.send.mock.calls[0][0]); expect(f.rows[0].state).toBe('sent');
  });
  it('does not send if the frozen payload cannot first be stored', async () => {
    const f = fixture(); f.failBegin(true); await expect(f.service.process()).rejects.toThrow('retry'); expect(f.send).not.toHaveBeenCalled();
  });
  it('does not send when the database refuses to begin a stale claim', async () => {
    const f = fixture(); f.store.begin = async () => null;
    await f.service.process(); expect(f.send).not.toHaveBeenCalled();
  });
  it.each([0, 29_000, 30_000])('does not retry with %i milliseconds left in the send deadline after a delayed database response', async left => {
    const f = fixture(); await f.store.reserve();
    f.rows[0].first_attempt_at = new Date(time - 22 * 60 * 60000).toISOString();
    f.rows[0].payload = careEmail(f.card, f.client, f.owner);
    const begin = f.store.begin;
    f.store.begin = async (...args) => {
      const begun = await begin(...args);
      f.advance(60 * 60000 - left);
      return begun;
    };
    await f.service.deliver('delivery');
    expect(f.send).not.toHaveBeenCalled(); expect(f.rows[0].state).toBe('needs_review');
  });
  it.each([0, 30_000])('does not send with %i milliseconds left in the lease after a delayed database response', async left => {
    const f = fixture(); const begin = f.store.begin;
    f.store.begin = async (...args) => {
      const begun = await begin(...args);
      f.advance(5 * 60000 - left);
      return begun;
    };
    await f.service.process();
    expect(f.send).not.toHaveBeenCalled(); expect(f.rows[0].state).toBe('pending');
  });
  it('holds a changed email address after an uncertain first attempt', async () => {
    const f = fixture(); f.failFinish(true); await expect(f.service.process()).rejects.toThrow(); f.failFinish(false);
    f.client.email = 'different@example.test'; await f.service.process(); expect(f.send).toHaveBeenCalledTimes(1); expect(f.rows[0].state).toBe('needs_review');
  });
  it('allows only one concurrent sender to claim the message', async () => {
    const f = fixture(); await f.store.reserve(); await Promise.all([f.service.deliver('delivery'), f.service.deliver('delivery')]); expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('does not mark provider rejection as sent', async () => {
    const f = fixture(); f.send.mockResolvedValue(null); await expect(f.service.process()).rejects.toThrow(); expect(f.rows[0].state).toBe('pending');
  });
  it('escapes edited care guidance in HTML and adds no marketing or booking CTA', () => {
    const f = fixture(); f.card.instructions[0].text = '<img src=x onerror=alert(1)>'; const email = careEmail(f.card, f.client, f.owner);
    expect(email.html).not.toContain('<img'); expect(email.html).toContain('&lt;img'); expect(email.text).not.toContain('Book again');
  });
  it('requires a treatment for automatic email and limits oversized guidance', () => {
    const base = { treatment_name: 'Brows', instructions: [{ title: 'Care', text: 'Keep dry.' }] };
    expect(aftercareCardSchema.safeParse(base).success).toBe(true);
    expect(aftercareCardSchema.safeParse({ ...base, auto_send: true }).success).toBe(false);
    expect(aftercareCardSchema.safeParse({ ...base, personal_note: 'a'.repeat(3001) }).success).toBe(false);
  });
});
