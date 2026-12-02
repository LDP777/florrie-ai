import { randomUUID } from 'node:crypto';
import { supabase } from '../config.js';
import { sendEmail } from './notifications.js';
import { aftercareDue, careEmail } from '../lib/aftercare-cards.js';
import { readAllMoney } from '../lib/read-all-money.js';

const DAY = 86400000;
const checked = async query => { const { data, error } = await query; if (error) throw error; return data; };
export function createAftercareStore(db) {
  return {
    cards: () => readAllMoney(() => db.from('aftercare_cards').select('*', { count: 'exact' }).eq('auto_send', true).order('id')),
    card: id => checked(db.from('aftercare_cards').select('*').eq('id', id).maybeSingle()),
    owner: id => checked(db.from('beauticians').select('id,first_name,business_name,email,timezone,owner_access_approved').eq('id', id).maybeSingle()),
    deleting: async id => !!(await checked(db.from('account_deletions').select('id').eq('beautician_id', id).limit(1)))?.length,
    appointments: (card, from, to) => readAllMoney(() => db.from('appointments').select('id,beautician_id,client_id,treatment_id,extra_treatment_ids,ends_at,status', { count: 'exact' })
      .eq('beautician_id', card.beautician_id).eq('status', 'completed').gte('ends_at', from).lte('ends_at', to).order('id')),
    appointment: (id, owner) => checked(db.from('appointments').select('id,beautician_id,client_id,treatment_id,extra_treatment_ids,ends_at,status').eq('id', id).eq('beautician_id', owner).maybeSingle()),
    client: (id, owner) => checked(db.from('clients').select('id,beautician_id,first_name,email,deleted_at,blocked_at').eq('id', id).eq('beautician_id', owner).maybeSingle()),
    reserve: async (card, appointment, due) => (await checked(db.rpc('reserve_aftercare_card', { p_card: card.id, p_appointment: appointment.id, p_due: due })))?.[0] || null,
    pending: now => checked(db.from('aftercare_card_deliveries').select('id').in('state', ['pending', 'sending']).lte('next_attempt_at', now).order('next_attempt_at').order('id').limit(100)),
    claim: async id => (await checked(db.rpc('claim_aftercare_card', { p_id: id, p_lease: randomUUID() })))?.[0] || null,
    async begin(row, payload) {
      return (await checked(db.rpc('begin_aftercare_card', { p_id: row.id, p_lease: row.lease_token, p_payload: payload })))?.[0] || null;
    },
    async finish(row, patch) {
      const saved = await checked(db.from('aftercare_card_deliveries').update({ ...patch, lease_token: null, lease_until: null, updated_at: new Date().toISOString() })
        .eq('id', row.id).eq('lease_token', row.lease_token).eq('state', 'sending').select('id'));
      if (!saved?.length) throw new Error('Aftercare delivery claim changed');
    },
    // Keep the deduplication rows while their visit exists, but remove message
    // bodies and email addresses after the delivery review period.
    prune: before => checked(db.from('aftercare_card_deliveries').update({ payload: null }).in('state', ['sent', 'skipped', 'needs_review']).lt('created_at', before).not('payload', 'is', null)),
  };
}

export function createAftercareDelivery({ store, send = sendEmail, now = () => new Date() }) {
  async function deliver(id) {
    let row = await store.claim(id);
    if (!row) return { skipped: true };
    try {
      const [card, owner, appointment, client, deleting] = await Promise.all([
        store.card(row.card_id), store.owner(row.beautician_id), store.appointment(row.appointment_id, row.beautician_id),
        store.client(row.client_id, row.beautician_id), store.deleting(row.beautician_id),
      ]);
      const due = aftercareDue(card, appointment, owner, +now());
      const invalid = deleting || !due || appointment?.client_id !== row.client_id || client?.beautician_id !== row.beautician_id
        || client?.deleted_at || client?.blocked_at || Date.parse(appointment?.ends_at) !== Date.parse(row.appointment_ends_at);
      if (invalid || !client?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(client.email)) {
        await store.finish(row, { state: 'skipped', payload: null, last_error: invalid ? 'Visit or care settings changed' : 'No client email address' });
        return { skipped: true };
      }
      if (row.first_attempt_at && (!row.payload || row.payload.to !== client.email)) {
        await store.finish(row, { state: 'needs_review', last_error: 'Client email changed after an unconfirmed attempt' });
        return { needsReview: true };
      }
      // Freeze the first payload, so provider retries use the same key and body.
      const begun = await store.begin(row, row.payload || careEmail(card, client, owner), now().toISOString());
      if (!begun) return { skipped: true };
      row = begun;
      // The database may return after a stalled network response. Recheck at
      // the last await boundary; sendEmail makes at most three 8-second attempts.
      const sendAt = +now();
      const deadline = Date.parse(row.first_attempt_at) + 23 * 60 * 60000;
      const leaseUntil = Date.parse(row.lease_until);
      if (!Number.isFinite(deadline) || deadline <= sendAt + 30000) {
        await store.finish(row, { state: 'needs_review', last_error: 'Email acceptance could not be confirmed' });
        return { needsReview: true };
      }
      if (!Number.isFinite(leaseUntil) || leaseUntil <= sendAt + 30000) {
        await store.finish(row, { state: 'pending', next_attempt_at: now().toISOString(), last_error: 'Delivery lease expired before sending' });
        return { skipped: true };
      }
      const receipt = await send({ ...row.payload, idempotencyKey: `aftercare-card/v1/${row.id}`, timeoutMs: 8000, attemptDeadlineAt: deadline });
      if (!receipt?.id) throw new Error('Aftercare email was not accepted');
      await store.finish(row, { state: 'sent', provider_id: receipt.id, sent_at: now().toISOString(), last_error: null });
      return { sent: true };
    } catch (error) {
      await store.finish(row, { state: 'pending', next_attempt_at: new Date(+now() + 15 * 60000).toISOString(), last_error: 'Email awaiting retry' }).catch(() => {});
      throw error;
    }
  }

  async function process() {
    let queued = 0, sent = 0, errors = 0;
    for (const card of await store.cards()) {
      try {
        const owner = await store.owner(card.beautician_id);
        if (!owner || await store.deleting(card.beautician_id)) continue;
        // Read a broad wall-time window; aftercareDue resolves each visit in
        // the salon timezone and enforces the exact activation and due time.
        for (const appointment of await store.appointments(card, new Date(+now() - 12 * DAY).toISOString(), new Date(+now() + DAY).toISOString())) {
          const due = aftercareDue(card, appointment, owner, +now());
          if (due && await store.reserve(card, appointment, due)) queued++;
        }
      } catch { errors++; }
    }
    for (const item of await store.pending(now().toISOString()) || []) {
      try { if ((await deliver(item.id)).sent) sent++; } catch { errors++; }
    }
    await store.prune(new Date(+now() - 90 * DAY).toISOString());
    if (errors) throw new Error(`${errors} aftercare operations need retry`);
    return { queued, sent };
  }
  return { process, deliver };
}

const service = createAftercareDelivery({ store: createAftercareStore(supabase) });
export const processAftercareCards = () => service.process();
