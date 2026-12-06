import { createHash, randomUUID } from 'node:crypto';
import { supabase } from '../config.js';
import logger from '../lib/logger.js';
import { postSmsWorks, getSmsWorksReport, smsWorksStatus } from './sms-works.js';

const table = 'sms_provider_deliveries';
const now = () => new Date().toISOString();
const digest = text => createHash('sha256').update(String(text)).digest('hex');
const reference = row => `smsworks:${row.id}`;
const check = result => { if (result.error) throw result.error; return result.data; };

export async function sendTrackedSmsWorks(args, { db = supabase, send = postSmsWorks } = {}) {
  // Fail closed before sending if durable tracking is unavailable.
  const row = { id: randomUUID(), beautician_id: args.owner, recipient_hash: digest(args.phone),
    message_type: args.messageType, state: 'sending' };
  check(await db.from(table).insert(row));
  let result;
  try { result = await send({ ...args, reference: row.id }); }
  catch (error) {
    await db.from(table).update({ state: error.deliveryUnknown ? 'unknown' : 'failed', checked_at: now() }).eq('id', row.id);
    error.smsMessageId = reference(row);
    throw error;
  }
  const persisted = await db.from(table).update({ provider_message_id: result.providerId, state: result.status, checked_at: now() }).eq('id', row.id);
  if (persisted.error) throw Object.assign(new Error('The text was accepted but its receipt could not be saved. Do not resend.'), { deliveryUnknown: true, smsMessageId: reference(row) });
  return { id: reference(row), provider: 'smsworks', deliveryId: row.id, status: result.status };
}

async function projectReceipt(row, db) {
  if (!['delivered', 'failed', 'unknown'].includes(row.state)) return;
  const id = reference(row);
  // Only this salon's outbound SMS can match, even if a provider ID is reused.
  const patch = row.state === 'unknown' ? {} : { send_status: row.state,
    ...(row.state === 'delivered' ? { delivered_at: row.checked_at } : {}) };
  const messages = check(await db.from('messages').select('id, send_status').eq('beautician_id', row.beautician_id)
    .eq('channel', 'sms').eq('direction', 'outbound').eq('external_message_id', id));
  if (Object.keys(patch).length) for (const message of messages || []) {
    if (['delivered', 'read'].includes(message.send_status)) continue;
    check(await db.from('messages').update(patch).eq('id', message.id).eq('beautician_id', row.beautician_id)
      .in('send_status', ['sent', 'pending', 'failed']));
  }
  const reminders = check(await db.from('appointment_reminder_deliveries').select('*')
    .eq('beautician_id', row.beautician_id).eq('sms_message_id', id));
  for (const reminder of reminders || []) {
    const summary = row.state === 'delivered' ? 'Appointment reminder delivered by text.'
      : row.state === 'failed' ? 'The text reminder could not be delivered. Please contact the client.'
        : 'Text delivery is still unconfirmed. Please check with the client before sending again.';
    check(await db.from('ai_actions').upsert({ id: reminder.id, beautician_id: row.beautician_id,
      client_id: reminder.client_id, appointment_id: reminder.appointment_id, action_type: 'reminder_delivery',
      digital_employee: 'calendar', outcome: row.state === 'delivered' ? 'success' : row.state === 'unknown' ? 'pending' : 'failed', summary,
      details: { delivery_id: reminder.id, sms_message_id: id, delivery_status: row.state } }, { onConflict: 'id' }));
  }
  // A thread can exist before the sending worker links the reminder. Leave
  // time for that link so an early receipt also reaches the activity feed.
  if ((!reminders?.length || !messages?.length) && ['appointment_reminder','consultation_form','patch_test'].includes(row.message_type)
      && Date.now() - Date.parse(row.created_at) < 15 * 60000) return false;
  return row.message_type === 'connection_test' || !!messages?.length || !!reminders?.length;
}

export async function reconcileSmsDelivery(row, { db = supabase, report = getSmsWorksReport } = {}) {
  if (!row || !['sending', 'accepted'].includes(row.state)) return row;
  let state = row.state;
  if (row.provider_message_id) {
    const receipt = await report(row.provider_message_id);
    // A server-authenticated GET is our evidence; no unverified webhook payloads.
    if (receipt.tag !== `florrie:${row.id}`
      || digest(`+${String(receipt.destination).replace(/^\+/, '')}`) !== row.recipient_hash) throw new Error('SMS receipt did not match this delivery.');
    state = smsWorksStatus(receipt.status);
    if (state === 'unknown') state = 'accepted';
  }
  const age = Date.now() - Date.parse(row.created_at);
  if ((state === 'sending' && age > 5 * 60000) || (state === 'accepted' && age > 2 * 3600000)) state = 'unknown';
  const updated = check(await db.from(table).update({ state, checked_at: now(), projected: false }).eq('id', row.id).eq('state', row.state).select('*').maybeSingle());
  return updated || row;
}

/** Bounded round-robin checks, run with the existing two-minute reminder job.
 * No POST retries, no old-message backfill, no message bodies in this ledger. */
export async function checkSmsDeliveries({ db = supabase, report = getSmsWorksReport, env = process.env } = {}) {
  if (!env.SMS_WORKS_JWT) return { checked: 0 };
  const rows = check(await db.from(table).select('*').in('state', ['sending', 'accepted'])
    .order('checked_at').order('id').limit(20));
  for (const row of rows || []) {
    try { await reconcileSmsDelivery(row, { db, report }); }
    catch {
      const expired = Date.now() - Date.parse(row.created_at) > 2 * 3600000;
      await db.from(table).update({ checked_at: now(), ...(expired ? { state: 'unknown', projected: false } : {}) }).eq('id', row.id).eq('state', row.state);
      logger.warn({ deliveryId: row.id }, 'SMS delivery check could not confirm receipt');
    }
  }
  // Retry projections separately if the app DB was unavailable after the GET.
  const terminal = check(await db.from(table).select('*').eq('projected', false).in('state', ['delivered', 'failed', 'unknown']).order('checked_at').limit(50));
  for (const row of terminal || []) {
    try {
      const projected = await projectReceipt(row, db);
      check(await db.from(table).update({ projected, checked_at: now() }).eq('id', row.id).eq('state', row.state));
    }
    catch { logger.warn({ deliveryId: row.id }, 'SMS delivery result will be saved on the next check'); }
  }
  check(await db.from(table).delete().lt('created_at', new Date(Date.now() - 14 * 86400000).toISOString()));
  return { checked: rows?.length || 0 };
}

export async function readSmsDelivery(id, owner, { db = supabase, report = getSmsWorksReport } = {}) {
  const row = check(await db.from(table).select('*').eq('id', id).eq('beautician_id', owner).maybeSingle());
  if (!row) return null;
  const result = await reconcileSmsDelivery(row, { db, report });
  return { status: result.state, checked_at: result.checked_at };
}
