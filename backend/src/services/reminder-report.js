import { salonWallInstant } from '../lib/booking-preparation.js';
import { readAllMoney } from '../lib/read-all-money.js';

// These are phone attempts, independent of any separate email delivery.
// A provider accepting the request is not a handset delivery receipt.
export function reminderResult(row, whatsapp, sms) {
  if (row.state === 'whatsapp_delivered' || ['delivered','read'].includes(whatsapp)) return 'whatsapp';
  if (sms === 'delivered') return 'text';
  if (sms === 'failed' || row.state === 'sms_failed') return 'failed';
  if (sms === 'unknown' || ['sms_unknown','attention'].includes(row.state)) return 'unknown';
  if (row.state === 'sms_sent' || sms === 'accepted') return 'accepted';
  if (row.state === 'suppressed') return whatsapp === 'failed' ? 'failed' : row.whatsapp_message_id ? 'unknown' : 'stopped';
  return 'waiting';
}

async function lookup(ids, query, key) {
  const unique = [...new Set(ids.filter(Boolean))];
  const result = new Map();
  for (let i=0; i<unique.length; i+=24) {
    const { data,error,count } = await query(unique.slice(i,i+24));
    if (error || !Array.isArray(data) || count !== data.length) throw new Error('Could not check delivery receipts');
    for (const r of data) result.set(r[key],r);
  }
  return result;
}

export async function reminderReport(db, owner, now = new Date(), timezone = 'Europe/London', {includeAttemptTime=false}={}) {
  const since = new Date(now.getTime()-7*86400000).toISOString();
  const rows = await readAllMoney(() => db.from('appointment_reminder_deliveries')
    .select('id,state,message_type,appointment_id,appointment_starts_at,whatsapp_message_id,sms_message_id,created_at', { count:'exact' })
    .eq('beautician_id',owner).gte('created_at',since).lte('created_at',now.toISOString())
    .order('created_at',{ascending:false}).order('id'));
  const smsId = row => /^smsworks:[a-f0-9-]{36}$/i.test(row.sms_message_id) ? row.sms_message_id.slice(9) : null;
  const [bookings,wa,sms] = await Promise.all([
    lookup(rows.map(r=>r.appointment_id),ids=>db.from('appointments').select('id,starts_at,status',{count:'exact'})
      .eq('beautician_id',owner).in('id',ids),'id'),
    // The receipt table is keyed by the provider's unique message ID. Only
    // query IDs already on this owner's server-created reminder attempts.
    lookup(rows.map(r=>r.whatsapp_message_id),ids=>db.from('whatsapp_delivery_receipts')
      .select('message_id,status',{count:'exact'}).in('message_id',ids),'message_id'),
    lookup(rows.map(smsId),ids=>db.from('sms_provider_deliveries').select('id,state',{count:'exact'})
      .eq('beautician_id',owner).in('id',ids),'id'),
  ]);
  return rows.map(row=>{
    const current = bookings.get(row.appointment_id);
    const same = !!current && Date.parse(current.starts_at) === Date.parse(row.appointment_starts_at);
    const ended = !same || !['confirmed','pending','booked','in_progress'].includes(current.status)
      || Date.parse(salonWallInstant(current.starts_at, timezone)) <= now.getTime();
    return {
      kind:row.message_type, starts_at:row.appointment_starts_at,
      ...(includeAttemptTime?{attempted_at:row.created_at}:{}),
      status:reminderResult(row,wa.get(row.whatsapp_message_id)?.status,sms.get(smsId(row))?.state),
      appointment_id:same ? current.id : null, ended,
    };
  });
}
