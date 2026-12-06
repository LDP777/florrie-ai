import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { reminderDb } from '../helpers/reminder-db.js';
import { sendTrackedSmsWorks, checkSmsDeliveries, readSmsDelivery } from '../../src/services/sms-deliveries.js';

let pg, db, sent;
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const args = { phone: '+447951400000', body: 'Demo booking reminder', owner, messageType: 'appointment_reminder' };
const env = { SMS_WORKS_JWT: 'fake-token' };
const migration = readFileSync(new URL('../../../supabase/migrations/20261128233928_sms_provider_deliveries.sql', import.meta.url), 'utf8');
const rows = async () => (await pg.query('SELECT * FROM sms_provider_deliveries')).rows;
beforeAll(async () => {
  pg = new PGlite(); db = reminderDb(pg);
  await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE beauticians(id uuid PRIMARY KEY);
    CREATE TABLE messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), beautician_id uuid, channel text, direction text, external_message_id text, send_status text, delivered_at timestamptz);
    CREATE TABLE appointment_reminder_deliveries(id uuid PRIMARY KEY, beautician_id uuid, client_id uuid, appointment_id uuid, sms_message_id text);
    CREATE TABLE ai_actions(id uuid PRIMARY KEY, beautician_id uuid, client_id uuid, appointment_id uuid, action_type text, digital_employee text, outcome text, summary text, details jsonb);`);
  await pg.exec(migration); await pg.exec(migration);
}, 30000);
afterAll(async () => pg.close());
beforeEach(async () => {
  await pg.exec('TRUNCATE beauticians, sms_provider_deliveries, messages, appointment_reminder_deliveries, ai_actions CASCADE');
  await pg.query('INSERT INTO beauticians VALUES($1),($2)', [owner, other]);
  sent = vi.fn(async () => ({ providerId: 'remote-1', status: 'accepted' }));
});

const seed = async () => {
  const result = await sendTrackedSmsWorks(args, { db, send: sent });
  await pg.query("INSERT INTO messages(beautician_id,channel,direction,external_message_id,send_status) VALUES ($1,'sms','outbound',$2,'sent'),($3,'sms','outbound',$2,'sent')", [owner,result.id,other]);
  await pg.query('INSERT INTO appointment_reminder_deliveries(id,beautician_id,sms_message_id) VALUES(gen_random_uuid(),$1,$2)', [owner,result.id]);
  return result;
};
const report = (status='DELIVERED', overrides={}) => async () => ({ messageid: 'remote-1', status, destination: 447951400000, tag: `florrie:${(await rows())[0].id}`, ...overrides });

describe('durable SMS delivery tracking', () => {
  it('reserves before sending and does not store body or raw number', async () => {
    const send = vi.fn(async () => {
      const before = await rows(); expect(before[0].state).toBe('sending');
      return { providerId: 'remote-1', status: 'accepted' };
    });
    await sendTrackedSmsWorks(args, { db, send });
    const [row] = await rows(); expect(row.state).toBe('accepted');
    expect(JSON.stringify(row)).not.toContain(args.phone); expect(JSON.stringify(row)).not.toContain(args.body);
  });
  it('refuses to send if durable storage is unavailable', async () => {
    const broken = { from: () => ({ insert: async () => ({ error: new Error('DB unavailable') }) }) };
    await expect(sendTrackedSmsWorks(args, { db: broken, send: sent })).rejects.toThrow();
    expect(sent).not.toHaveBeenCalled();
  });
  it('never repeats an unknown send and leaves a trace for the reminder', async () => {
    const send = vi.fn(async () => { throw Object.assign(new Error('timeout'), { deliveryUnknown: true }); });
    await expect(sendTrackedSmsWorks(args, { db, send })).rejects.toMatchObject({ deliveryUnknown: true, smsMessageId: expect.stringMatching(/^smsworks:/) });
    await checkSmsDeliveries({ db, report: report(), env });
    expect(send).toHaveBeenCalledTimes(1); expect((await rows())[0].state).toBe('unknown');
  });
  it('updates only the owning salon, and repeat checks do not duplicate alerts', async () => {
    await seed();
    await checkSmsDeliveries({ db, report: report(), env });
    await checkSmsDeliveries({ db, report: report(), env });
    const messages = (await pg.query('SELECT * FROM messages ORDER BY beautician_id')).rows;
    expect(messages.map(m=>m.send_status)).toEqual(['delivered','sent']);
    const actions = (await pg.query('SELECT * FROM ai_actions')).rows;
    expect(actions).toHaveLength(1); expect(actions[0].outcome).toBe('success');
    expect(actions[0].summary).toContain('delivered');
  });
  it('revisits an early receipt when the thread exists but the diary link is still being saved', async () => {
    const sent = await seed();
    await pg.exec('DELETE FROM appointment_reminder_deliveries');
    await checkSmsDeliveries({ db, report: report(), env });
    expect((await rows())[0].projected).toBe(false);
    await pg.query('INSERT INTO appointment_reminder_deliveries(id,beautician_id,sms_message_id) VALUES(gen_random_uuid(),$1,$2)', [owner,sent.id]);
    await checkSmsDeliveries({ db, report: report(), env });
    expect((await rows())[0].projected).toBe(true);
    expect((await pg.query('SELECT outcome FROM ai_actions')).rows).toEqual([{ outcome: 'success' }]);
  });
  it('shows a failed network delivery in the thread and diary', async () => {
    await seed(); await checkSmsDeliveries({ db, report: report('REJECTED'), env });
    expect((await rows())[0].state).toBe('failed');
    expect((await pg.query('SELECT * FROM ai_actions')).rows[0].summary).toContain('could not be delivered');
  });
  it('keeps an accepted text pending instead of promising delivery', async () => {
    await seed(); await checkSmsDeliveries({ db, report: report('SENT'), env });
    expect((await rows())[0].state).toBe('accepted');
    expect((await pg.query('SELECT * FROM ai_actions')).rows).toHaveLength(0);
  });
  it.each([{ destination: '447951400001' }, { tag: 'florrie:another-row' }])('rejects a mismatched receipt %j', async overrides => {
    await seed(); await checkSmsDeliveries({ db, report: report('DELIVERED', overrides), env });
    expect((await rows())[0].state).toBe('accepted');
    expect((await pg.query('SELECT * FROM ai_actions')).rows).toHaveLength(0);
  });
  it('does not let a salon query another salon’s delivery or contact the provider for it', async () => {
    const result = await seed(); const lookup = vi.fn(report());
    expect(await readSmsDelivery(result.deliveryId, other, { db, report: lookup })).toBe(null);
    expect(lookup).not.toHaveBeenCalled();
    expect(await readSmsDelivery(result.deliveryId, owner, { db, report: lookup })).toMatchObject({ status: 'delivered' });
  });
  it('reports uncertainty after two hours without resending', async () => {
    await seed(); await pg.exec("UPDATE sms_provider_deliveries SET created_at=now()-interval '3 hours'");
    await checkSmsDeliveries({ db, report: report('SENT'), env });
    expect((await rows())[0].state).toBe('unknown');
    expect((await pg.query('SELECT * FROM ai_actions')).rows[0].summary).toContain('unconfirmed');
    expect(sent).toHaveBeenCalledTimes(1);
  });
  it('retries a thread-only confirmation if the receipt beats the thread insert', async () => {
    const result = await sendTrackedSmsWorks({ ...args, messageType: 'booking_confirmation' }, { db, send: sent });
    await checkSmsDeliveries({ db, report: report(), env });
    expect((await rows())[0].projected).toBe(false);
    await pg.query("INSERT INTO messages(beautician_id,channel,direction,external_message_id,send_status) VALUES($1,'sms','outbound',$2,'sent')", [owner,result.id]);
    await checkSmsDeliveries({ db, report: report(), env });
    expect((await rows())[0].projected).toBe(true);
    expect((await pg.query('SELECT * FROM messages')).rows[0].send_status).toBe('delivered');
  });
  it('keeps direct table access backend-only', async () => {
    expect((await pg.query("SELECT relrowsecurity FROM pg_class WHERE relname='sms_provider_deliveries'")).rows[0].relrowsecurity).toBe(true);
    for (const role of ['anon','authenticated']) {
      await pg.exec(`SET ROLE ${role}`);
      await expect(pg.query('SELECT * FROM sms_provider_deliveries')).rejects.toThrow('permission denied');
      await pg.exec('RESET ROLE');
    }
  });
});
