import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '11111111-1111-4111-8111-111111111112';
const plan = '22222222-2222-4222-8222-222222222222';
const otherPlan = '22222222-2222-4222-8222-222222222223';
const enrolment = '33333333-3333-4333-8333-333333333333';
const otherEnrolment = '33333333-3333-4333-8333-333333333334';
let db;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE beauticians(id uuid PRIMARY KEY,stripe_account_id text);
    CREATE TABLE account_deletions(id uuid DEFAULT gen_random_uuid(),beautician_id uuid);
    CREATE TABLE client_memberships(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,name text,price_cents integer);
    CREATE TABLE membership_subscriptions(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,membership_id uuid,status text,next_billing_at timestamptz);
    CREATE TABLE transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,amount_cents integer,type text,status text,stripe_payment_intent_id text,stripe_charge_id text,payment_method text,description text,tax_year text,created_at timestamptz);
    GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
    GRANT ALL ON beauticians,client_memberships,transactions,account_deletions TO service_role;`);
  const sql = await readFile(new URL('../../../supabase/migrations/20261202005630_membership_recurring_billing.sql', import.meta.url), 'utf8');
  await db.exec(sql);
}, 30_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('RESET ROLE; TRUNCATE membership_billing_invoices,membership_billing_enrolments,transactions,client_memberships,beauticians,account_deletions,membership_subscriptions CASCADE;');
  await db.query('INSERT INTO beauticians(id) VALUES($1),($2)', [owner, other]);
  await db.query('INSERT INTO client_memberships(id,beautician_id,name,price_cents) VALUES($1,$2,\'Brow club\',2500),($3,$4,\'Other club\',2500)', [plan, owner, otherPlan, other]);
});
async function insert({ id = enrolment, artist = owner, membership = plan, email = 'client@example.test', token = 'a'.repeat(64) } = {}) {
  return db.query(`INSERT INTO membership_billing_enrolments(id,beautician_id,membership_id,purchaser_name,purchaser_email,management_token_hash,consent_at,plan_name,business_name,amount_cents,stripe_account_id,checkout_expires_at)
    VALUES($1,$2,$3,'Client',$4,$5,'2026-12-02','Brow club','Artist',2500,'acct_artist','2026-12-02T01:00:00Z') RETURNING *`, [id, artist, membership, email, token]);
}
const snapshot = (extra = {}) => ({ subscription_id: 'sub_one', customer_id: 'cus_one', beautician_id: owner,
  stripe_account_id: 'acct_artist', status: 'active', current_period_end: '2027-01-02T00:00:00Z', cancel_at_period_end: false, ...extra });
const sync = (extra = {}, observed = '2026-12-02T01:00:00Z', id = enrolment) => db.query('SELECT * FROM sync_membership_billing_state($1,$2::jsonb,$3)', [id, JSON.stringify(snapshot(extra)), observed]);
const invoice = (extra = {}) => ({ id: 'in_one', subscription_id: 'sub_one', payment_intent_id: 'pi_one', amount_cents: 2500,
  currency: 'gbp', paid_at: '2026-12-02T00:01:00Z', period_end: '2027-01-02T00:00:00Z', ...extra });
const record = (extra = {}, id = enrolment) => db.query('SELECT * FROM record_membership_billing_invoice($1,$2::jsonb)', [id, JSON.stringify(invoice(extra))]);
const rows = async table => (await db.query(`SELECT * FROM ${table}`)).rows;

describe('membership billing database boundary', () => {
  it('keeps legacy plans opt-in and manual records unchanged', async () => {
    await db.query('INSERT INTO membership_subscriptions VALUES($1,$2,$3,$4,\'active\',\'2027-01-01\')', [enrolment, owner, other, plan]);
    expect((await rows('client_memberships')).every(row => row.billing_enabled === false)).toBe(true);
    await insert(); await sync(); await record();
    expect((await rows('membership_subscriptions'))[0]).toMatchObject({ status: 'active', client_id: other });
  });
  it('rejects a cross-artist plan even through the service role', async () => {
    await expect(insert({ membership: otherPlan })).rejects.toThrow('Membership owner mismatch');
  });
  it('blocks public table reads and RPC calls', async () => {
    await insert();
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query('SELECT * FROM membership_billing_enrolments')).rejects.toThrow('permission denied');
      await expect(record()).rejects.toThrow('permission denied');
      await expect(sync()).rejects.toThrow('permission denied');
      await db.exec('RESET ROLE');
    }
  });
  it('permits only one open agreement per plan and email, without joining another artist', async () => {
    await insert();
    await expect(insert({ id: otherEnrolment, email: 'CLIENT@example.test', token: 'b'.repeat(64) })).rejects.toThrow('membership_billing_one_open_per_email');
    await insert({ id: otherEnrolment, artist: other, membership: otherPlan, token: 'b'.repeat(64) });
    expect(await rows('membership_billing_enrolments')).toHaveLength(2);
  });
  it('protects the agreed price and bound provider references', async () => {
    await insert(); await sync();
    await expect(db.query('UPDATE membership_billing_enrolments SET amount_cents=1 WHERE id=$1', [enrolment])).rejects.toThrow('immutable');
    await expect(db.query('UPDATE membership_billing_enrolments SET stripe_customer_id=\'cus_foreign\' WHERE id=$1', [enrolment])).rejects.toThrow('immutable');
    await expect(sync({ customer_id: 'cus_foreign' })).rejects.toThrow('connection mismatch');
  });
  it('does not grant paid access from subscription state alone', async () => {
    await insert(); await sync();
    expect((await rows('membership_billing_enrolments'))[0].paid_through).toBeNull();
  });
  it('ignores older observations and makes cancellation terminal', async () => {
    await insert(); await sync({ status: 'past_due' }, '2026-12-02T02:00:00Z');
    await sync({ status: 'active' });
    expect((await rows('membership_billing_enrolments'))[0].status).toBe('past_due');
    await sync({ status: 'cancelled' }, '2026-12-02T03:00:00Z');
    await sync({ status: 'active' }, '2026-12-02T04:00:00Z');
    expect((await rows('membership_billing_enrolments'))[0].status).toBe('cancelled');
  });
  it('commits one actual-money receipt for replayed or concurrent invoice events', async () => {
    await insert(); await sync();
    await Promise.all([record(), record(), record()]);
    expect(await rows('membership_billing_invoices')).toHaveLength(1);
    expect(await rows('transactions')).toHaveLength(1);
    expect((await rows('transactions'))[0]).toMatchObject({ beautician_id: owner, amount_cents: 2500, type: 'payment', tax_year: '2026-27', payment_method: 'card_online' });
    expect((await rows('membership_billing_enrolments'))[0].paid_through).not.toBeNull();
  });
  it('rejects changed amounts, currencies or subscription ownership on replay', async () => {
    await insert(); await sync(); await record();
    await expect(record({ amount_cents: 3000 })).rejects.toThrow('receipt changed');
    await expect(record({ currency: 'usd' })).rejects.toThrow('receipt mismatch');
    await expect(record({ subscription_id: 'sub_foreign' })).rejects.toThrow('receipt mismatch');
    expect(await rows('transactions')).toHaveLength(1);
  });
  it('records a zero-value paid invoice without inventing income', async () => {
    await insert(); await sync(); await record({ amount_cents: 0, payment_intent_id: null });
    expect(await rows('membership_billing_invoices')).toHaveLength(1);
    expect(await rows('transactions')).toHaveLength(0);
    expect((await rows('membership_billing_enrolments'))[0].paid_through).not.toBeNull();
  });
  it('rolls back invoice and entitlement when the money write fails, then recovers', async () => {
    await insert(); await sync();
    await db.exec('ALTER TABLE transactions ADD CONSTRAINT temporary_failure CHECK(amount_cents<2000)');
    await expect(record()).rejects.toThrow('temporary_failure');
    expect(await rows('membership_billing_invoices')).toHaveLength(0);
    expect((await rows('membership_billing_enrolments'))[0].paid_through).toBeNull();
    await db.exec('ALTER TABLE transactions DROP CONSTRAINT temporary_failure');
    await record(); expect(await rows('transactions')).toHaveLength(1);
  });
  it('uses the UK receipt date for the April tax-year boundary', async () => {
    await insert(); await sync(); await record({ paid_at: '2026-04-05T23:30:00Z' });
    expect((await rows('transactions'))[0].tax_year).toBe('2026-27');
  });
  it('posts only a refund delta across duplicate and out-of-order cumulative events', async () => {
    await insert(); await sync(); await record();
    const refund = total => db.query('SELECT record_membership_billing_refund($1,$2,$3,$4,$5,$6)', [enrolment, 'in_one', 'pi_one', 'ch_one', total, '2026-12-03T12:00:00Z']);
    await refund(1000); await refund(1000); await refund(500); await refund(2500); await refund(2500);
    expect((await rows('transactions')).map(row => row.amount_cents)).toEqual([2500, -1000, -1500]);
    expect((await rows('membership_billing_invoices'))[0].refunded_cents).toBe(2500);
    expect((await rows('membership_billing_enrolments'))[0].paid_through).toBeNull();
    await expect(refund(3000)).rejects.toThrow('refund mismatch');
  });
  it('retains chargeable references during account deletion and rejects new checkout intent', async () => {
    await insert();
    await expect(db.query('DELETE FROM beauticians WHERE id=$1', [owner])).rejects.toThrow('Cancel customer memberships');
    await db.query('INSERT INTO account_deletions(beautician_id) VALUES($1)', [owner]);
    await expect(insert({ id: otherEnrolment, email: 'another@example.test', token: 'b'.repeat(64) })).rejects.toThrow('deletion has been requested');
    await sync({ status: 'cancelled' });
    await db.query('DELETE FROM beauticians WHERE id=$1', [owner]);
    expect(await rows('membership_billing_enrolments')).toHaveLength(0);
  });
  it('blocks losing the Stripe account reference while a membership can still bill', async () => {
    await db.query('UPDATE beauticians SET stripe_account_id=\'acct_artist\' WHERE id=$1', [owner]);
    await insert();
    await expect(db.query('UPDATE beauticians SET stripe_account_id=NULL WHERE id=$1', [owner])).rejects.toThrow('Cancel customer memberships');
    await sync({ status: 'cancelled' });
    await db.query('UPDATE beauticians SET stripe_account_id=NULL WHERE id=$1', [owner]);
    expect((await rows('beauticians')).find(row => row.id === owner).stripe_account_id).toBeNull();
  });
});
