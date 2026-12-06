import { describe, it, expect } from 'vitest';
import { reminderReport, reminderResult } from '../../src/services/reminder-report.js';

const now = new Date('2026-06-10T09:30:00Z');
const starts_at = '2026-06-11T12:30:00Z';
const id = '11111111-1111-4111-8111-111111111111';
const base = { id: 'one', beautician_id: 'a', appointment_id: 'booking', message_type: 'patch_test',
  created_at: '2026-06-09T12:00:00.000Z', appointment_starts_at: starts_at, state: 'sms_sent',
  whatsapp_message_id: 'wa', sms_message_id: 'smsworks:' + id, body: 'private', phone: 'private' };
const tables = () => ({
  appointment_reminder_deliveries: [base, { ...base, id:'other', beautician_id:'b' },
    { ...base, id:'old', created_at:'2026-05-01' }, { ...base, id:'later', created_at:'2026-07-01' }],
  appointments: [{ id:'booking', beautician_id:'a', starts_at, status:'confirmed' }],
  whatsapp_delivery_receipts: [{ message_id:'different', status:'read' }],
  sms_provider_deliveries: [{ id, beautician_id:'b', state:'delivered' }],
});

function database(data, incomplete) {
  return { from(table) {
    let rows = data[table];
    const run = () => ({ data: rows, count: rows.length + Number(incomplete === table) });
    return {
      select() { return this; }, order() { return this; },
      eq(k,v) { rows = rows.filter(r=>r[k]===v); return this; },
      gte(k,v) { rows = rows.filter(r=>r[k]>=v); return this; },
      lte(k,v) { rows = rows.filter(r=>r[k]<=v); return this; },
      in(k,v) { rows = rows.filter(r=>v.includes(r[k])); return this; },
      range: run, then: (resolve,reject) => Promise.resolve(run()).then(resolve,reject),
    };
  } };
}

describe('phone reminder report', () => {
  it('includes the attempt time only when the visit review asks for it', async () => {
    const [row] = await reminderReport(database(tables()), 'a', now, 'Europe/London', { includeAttemptTime: true });
    expect(row.attempted_at).toBe(base.created_at);
    expect(row).not.toHaveProperty('phone');
    expect(row).not.toHaveProperty('body');
  });
  it('only exposes this salon’s recent status and matching booking, without phone or provider data', async () => {
    expect(await reminderReport(database(tables()),'a',now)).toEqual([
      { kind:'patch_test', starts_at, appointment_id:'booking', ended:false, status:'accepted' },
    ]);
  });
  it('honours late receipts, even when the original fallback result was a failure', async () => {
    const data = tables();
    data.appointment_reminder_deliveries[0] = { ...base, state:'sms_failed' };
    const result = async () => (await reminderReport(database(data),'a',now))[0].status;
    expect(await result()).toBe('failed');
    data.sms_provider_deliveries[0].beautician_id = 'a';
    expect(await result()).toBe('text');
    data.whatsapp_delivery_receipts[0].message_id = 'wa';
    expect(await result()).toBe('whatsapp');
  });
  it('never links a moved or different owner’s appointment and accounts for summer diary time', async () => {
    const data = tables();
    const result = async () => (await reminderReport(database(data),'a',now))[0];
    data.appointments[0].beautician_id = 'b';
    expect(await result()).toMatchObject({ ended:true, appointment_id:null });
    data.appointments[0].beautician_id = 'a';
    data.appointments[0].starts_at = '2026-06-10T10:00:00Z';
    expect(await result()).toMatchObject({ ended:true, appointment_id:null });
    data.appointment_reminder_deliveries[0] = { ...base, appointment_starts_at:data.appointments[0].starts_at };
    expect(await result()).toMatchObject({ ended:true, appointment_id:'booking' });
  });
  it('shows incomplete reads as errors, never an empty or misleading report', async () => {
    await expect(reminderReport(database(tables(),'appointments'),'a',now)).rejects.toThrow('receipts');
  });
  it('keeps waiting, unknown and suppressed attempts distinct from delivery', () => {
    expect(reminderResult({ state:'awaiting_whatsapp' },'sent')).toBe('waiting');
    expect(reminderResult(base,'failed','unknown')).toBe('unknown');
    expect(reminderResult({ state:'suppressed' })).toBe('stopped');
    expect(reminderResult({ ...base, state:'suppressed' },'sent')).toBe('unknown');
    expect(reminderResult({ ...base, state:'sms_unknown' })).toBe('unknown');
  });
});
