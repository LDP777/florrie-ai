import { readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const owner = '00000000-0000-0000-0000-000000000001', other = '00000000-0000-0000-0000-000000000002';
const treatment = '00000000-0000-0000-0000-000000000003', client = '00000000-0000-0000-0000-000000000004';
const appointment = '00000000-0000-0000-0000-000000000005', lease = '00000000-0000-0000-0000-000000000006';
const secondTreatment = '00000000-0000-0000-0000-000000000007';
const payload = { to: 'client@example.test', subject: 'Your care', text: 'Keep dry.' };
let db, card, due;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE beauticians(id uuid PRIMARY KEY,timezone text,owner_access_approved boolean NOT NULL DEFAULT true);
    CREATE TABLE treatments(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id));
    CREATE TABLE clients(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),email text DEFAULT 'client@example.test',deleted_at timestamptz,blocked_at timestamptz);
    CREATE TABLE appointments(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),client_id uuid REFERENCES clients(id),treatment_id uuid,extra_treatment_ids jsonb,status text,ends_at timestamptz);
    CREATE TABLE account_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid);
    CREATE TABLE aftercare_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id),treatment_id uuid REFERENCES treatments(id),is_active boolean DEFAULT true);
    CREATE TABLE aftercare_cards(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,
     treatment_name text,instructions jsonb,send_after_hours int,auto_send boolean DEFAULT false CHECK(NOT auto_send));
    GRANT ALL ON beauticians,treatments,clients,appointments,account_deletions,aftercare_cards,aftercare_messages TO service_role;`);
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261202005455_automatic_aftercare_cards.sql', import.meta.url), 'utf8'));
}, 30000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('BEGIN');
  await db.query("INSERT INTO beauticians(id,timezone) VALUES ($1,'Europe/London'),($2,'Europe/London')", [owner, other]);
  await db.query('INSERT INTO treatments VALUES ($1,$2),($3,$2)', [treatment, owner, secondTreatment]);
  await db.query('INSERT INTO clients(id,beautician_id) VALUES ($1,$2)', [client, owner]);
  await db.query("INSERT INTO appointments VALUES($1,$2,$3,$4,'[]','completed',now()-interval '2 hours')", [appointment, owner, client, treatment]);
  await db.query('INSERT INTO aftercare_messages(beautician_id,treatment_id) VALUES($1,$2),($1,$3),($4,$2)', [owner, treatment, secondTreatment, other]);
  card = (await db.query('INSERT INTO aftercare_cards(beautician_id,treatment_id,send_after_hours,auto_send) VALUES ($1,$2,1,true) RETURNING *', [owner, treatment])).rows[0];
  // Rehearse a card enabled before the visit without waiting in real time.
  await db.exec('ALTER TABLE aftercare_cards DISABLE TRIGGER validate_aftercare_card');
  await db.query("UPDATE aftercare_cards SET enabled_at=now()-interval '1 day' WHERE id=$1", [card.id]);
  await db.exec('ALTER TABLE aftercare_cards ENABLE TRIGGER validate_aftercare_card');
  due = (await db.query("SELECT ends_at+interval '1 hour' due FROM appointments WHERE id=$1", [appointment])).rows[0].due;
});
afterEach(async () => { await db.exec('ROLLBACK'); });
const reserve = async () => (await db.query('SELECT * FROM reserve_aftercare_card($1,$2,$3)', [card.id, appointment, due])).rows;
const claim = async id => (await db.query('SELECT * FROM claim_aftercare_card($1,$2)', [id, lease])).rows;
const begin = async (id, body = payload, token = lease) => (await db.query('SELECT * FROM begin_aftercare_card($1,$2,$3)', [id, token, body])).rows;
const current = async id => (await db.query('SELECT * FROM aftercare_card_deliveries WHERE id=$1', [id])).rows[0];
const directInsert = async () => db.query(`INSERT INTO aftercare_card_deliveries(beautician_id,card_id,appointment_id,client_id,appointment_ends_at,due_at,expires_at,payload)
  SELECT $1,$2,$3,$4,ends_at,$5,$5::timestamptz+interval '3 days',$6 FROM appointments WHERE id=$3`, [owner, card.id, appointment, client, due, payload]);

describe('care delivery database boundaries', () => {
  it('does not grant delivery reads or RPCs to anonymous or signed-in browser clients', async () => {
    expect((await db.query("SELECT relrowsecurity FROM pg_class WHERE relname='aftercare_card_deliveries'")).rows[0].relrowsecurity).toBe(true);
    // Separate transactions keep expected permission errors from aborting the fixture.
    for (const role of ['anon', 'authenticated']) {
      for (const statement of ['SELECT * FROM aftercare_card_deliveries',
        `SELECT * FROM reserve_aftercare_card('${card.id}','${appointment}',now())`,
        `SELECT * FROM claim_aftercare_card('${owner}','${lease}')`,
        `SELECT * FROM begin_aftercare_card('${owner}','${lease}','{}')`]) {
        await db.exec(`SAVEPOINT permissions; SET LOCAL ROLE ${role}`);
        await expect(db.query(statement)).rejects.toThrow('permission denied');
        await db.exec('ROLLBACK TO SAVEPOINT permissions; RELEASE SAVEPOINT permissions');
      }
    }
    await db.exec('SET LOCAL ROLE service_role');
    expect(await reserve()).toHaveLength(1);
  });

  it('deduplicates reservations, requires the live lease and freezes the first payload', async () => {
    const [delivery] = await reserve(); expect(delivery.client_id).toBe(client); expect(await reserve()).toHaveLength(0);
    expect(await claim(delivery.id)).toHaveLength(1); expect(await claim(delivery.id)).toHaveLength(0);
    expect(await begin(delivery.id, payload, owner)).toHaveLength(0);
    const [started] = await begin(delivery.id); expect(started.payload).toEqual(payload); expect(started.first_attempt_at).toBeTruthy();
    const [retry] = await begin(delivery.id, { ...payload, text: 'Changed guidance' });
    expect(retry.payload).toEqual(payload); expect(retry.first_attempt_at).toEqual(started.first_attempt_at);
  });

  it('cannot backdate activation or queue visits completed before activation', async () => {
    await db.query('UPDATE aftercare_cards SET auto_send=false WHERE id=$1', [card.id]);
    const activated = (await db.query('UPDATE aftercare_cards SET auto_send=true WHERE id=$1 RETURNING enabled_at', [card.id])).rows[0].enabled_at;
    await db.query("UPDATE aftercare_cards SET enabled_at=now()-interval '1 year' WHERE id=$1", [card.id]);
    expect((await db.query('SELECT enabled_at FROM aftercare_cards WHERE id=$1', [card.id])).rows[0].enabled_at).toEqual(activated);
    expect(await reserve()).toHaveLength(0);
  });

  it('requires an owned treatment and explicit treatment selection', async () => {
    for (const values of [[other, treatment], [owner, null]]) {
      await db.exec('SAVEPOINT invalid_card');
      await expect(db.query('INSERT INTO aftercare_cards(beautician_id,treatment_id,auto_send) VALUES ($1,$2,true)', values)).rejects.toThrow();
      await db.exec('ROLLBACK TO SAVEPOINT invalid_card; RELEASE SAVEPOINT invalid_card');
    }
  });

  it('rejects reservations and begins after owner approval is withdrawn', async () => {
    const [delivery] = await reserve(); await claim(delivery.id);
    await db.query('UPDATE beauticians SET owner_access_approved=false WHERE id=$1', [owner]);
    expect(await reserve()).toHaveLength(0); expect(await begin(delivery.id)).toHaveLength(0);
    expect((await current(delivery.id)).payload).toBeNull();
  });

  it.each(['0 seconds', '30 seconds'])('does not begin with only %s left on the lease', async left => {
    const [delivery] = await reserve(); await claim(delivery.id);
    await db.query(`UPDATE aftercare_card_deliveries SET lease_until=clock_timestamp()+$2::interval WHERE id=$1`, [delivery.id, left]);
    expect(await begin(delivery.id)).toHaveLength(0); expect((await current(delivery.id)).first_attempt_at).toBeNull();
  });

  it.each(['0 seconds', '30 seconds'])('holds an uncertain attempt with only %s left inside the retry deadline even when its lease is current', async left => {
    const [delivery] = await reserve(); await claim(delivery.id);
    await db.query(`UPDATE aftercare_card_deliveries SET first_attempt_at=clock_timestamp()-interval '23 hours'+$2::interval,payload=$3 WHERE id=$1`, [delivery.id, left, payload]);
    expect(await begin(delivery.id)).toHaveLength(0);
    const held = await current(delivery.id); expect(held.state).toBe('needs_review'); expect(held.lease_token).toBeNull();
  });

  it('quarantines an uncertain retry at exactly 23 hours before claiming it again', async () => {
    const [delivery] = await reserve();
    await db.query("UPDATE aftercare_card_deliveries SET first_attempt_at=clock_timestamp()-interval '23 hours',payload=$2 WHERE id=$1", [delivery.id, payload]);
    expect(await claim(delivery.id)).toHaveLength(0); expect((await current(delivery.id)).state).toBe('needs_review');
  });

  it('uses the current clock after a long transaction instead of transaction start', async () => {
    const [delivery] = await reserve(); await claim(delivery.id);
    // now() stays frozen at BEGIN. Let the current clock cross the send
    // buffer while the transaction remains open; using now() would send.
    await db.query("UPDATE aftercare_card_deliveries SET first_attempt_at=clock_timestamp()-interval '23 hours'+interval '30.5 seconds',payload=$2 WHERE id=$1", [delivery.id, payload]);
    await new Promise(resolve => setTimeout(resolve, 650));
    expect(await begin(delivery.id)).toHaveLength(0);
    expect((await current(delivery.id)).state).toBe('needs_review');
  });

  it.each(['blocked_at', 'deleted_at'])('refuses a direct late insert after %s and does not reserve another row', async column => {
    const [delivery] = await reserve(); await claim(delivery.id); await begin(delivery.id);
    await db.query(`UPDATE clients SET ${column}=now() WHERE id=$1`, [client]);
    if (column === 'deleted_at') expect((await db.query('SELECT * FROM aftercare_card_deliveries')).rows).toHaveLength(0);
    expect(await reserve()).toHaveLength(0); expect(await begin(delivery.id)).toHaveLength(0);
    await db.exec('SAVEPOINT late_write');
    await expect(directInsert()).rejects.toThrow('erasure or blocking');
    await db.exec('ROLLBACK TO SAVEPOINT late_write; RELEASE SAVEPOINT late_write');
  });

  it('does not rewrite a payload after blocking and still permits privacy scrubbing', async () => {
    const [delivery] = await reserve(); await claim(delivery.id); await begin(delivery.id);
    await db.query('UPDATE clients SET blocked_at=now() WHERE id=$1', [client]);
    await db.exec('SAVEPOINT late_write');
    await expect(db.query('UPDATE aftercare_card_deliveries SET payload=$2 WHERE id=$1', [delivery.id, { ...payload, text: 'late copy' }])).rejects.toThrow('erasure or blocking');
    await db.exec('ROLLBACK TO SAVEPOINT late_write; RELEASE SAVEPOINT late_write');
    await db.query("UPDATE aftercare_card_deliveries SET state='skipped',payload=NULL WHERE id=$1", [delivery.id]);
    expect((await current(delivery.id)).payload).toBeNull();
  });

  it('retires a blocked client from the queue without endlessly retrying the write guard', async () => {
    const [delivery] = await reserve(); await claim(delivery.id); await begin(delivery.id);
    await db.query('UPDATE clients SET blocked_at=now() WHERE id=$1', [client]);
    expect(await claim(delivery.id)).toHaveLength(0);
    const stopped = await current(delivery.id); expect(stopped.state).toBe('skipped'); expect(stopped.payload).toBeNull();
  });

  it.each(['client', 'appointment', 'card'])('rechecks changed %s data at begin', async change => {
    const [delivery] = await reserve(); await claim(delivery.id);
    if (change === 'client') await db.query("UPDATE clients SET email='new@example.test' WHERE id=$1", [client]);
    if (change === 'appointment') await db.query("UPDATE appointments SET ends_at=ends_at+interval '10 minutes' WHERE id=$1", [appointment]);
    if (change === 'card') await db.query('UPDATE aftercare_cards SET auto_send=false WHERE id=$1', [card.id]);
    expect(await begin(delivery.id)).toHaveLength(0);
    const stopped = await current(delivery.id); expect(stopped.payload).toBeNull();
    expect(stopped.state).toBe(change === 'client' ? 'needs_review' : 'skipped');
  });

  it('disables and scrubs pending delivery on account deletion', async () => {
    const [delivery] = await reserve(); await claim(delivery.id); await begin(delivery.id);
    await db.query('INSERT INTO account_deletions(beautician_id) VALUES($1)', [owner]);
    expect((await db.query('SELECT auto_send FROM aftercare_cards WHERE id=$1', [card.id])).rows[0].auto_send).toBe(false);
    expect((await current(delivery.id)).state).toBe('skipped'); expect((await current(delivery.id)).payload).toBeNull();
    expect(await begin(delivery.id)).toHaveLength(0); expect(await claim(delivery.id)).toHaveLength(0);
  });

  it('retires only matching legacy templates permanently when a card is enabled', async () => {
    const templates = () => db.query('SELECT beautician_id,treatment_id,is_active FROM aftercare_messages ORDER BY beautician_id,treatment_id');
    const before = (await templates()).rows;
    expect(before.find(r => r.beautician_id === owner && r.treatment_id === treatment).is_active).toBe(false);
    expect(before.filter(r => r.beautician_id !== owner || r.treatment_id !== treatment).every(r => r.is_active)).toBe(true);
    await db.query('UPDATE aftercare_cards SET auto_send=false WHERE id=$1', [card.id]);
    expect((await templates()).rows).toEqual(before);
    await db.query('DELETE FROM aftercare_cards WHERE id=$1', [card.id]);
    expect((await templates()).rows).toEqual(before);
  });

  it('disables care when its treatment is deleted', async () => {
    await db.query('DELETE FROM aftercare_messages WHERE treatment_id=$1', [treatment]);
    await db.query('DELETE FROM treatments WHERE id=$1', [treatment]);
    const saved = (await db.query('SELECT treatment_id,auto_send FROM aftercare_cards WHERE id=$1', [card.id])).rows[0];
    expect(saved).toEqual({ treatment_id: null, auto_send: false });
  });
});
