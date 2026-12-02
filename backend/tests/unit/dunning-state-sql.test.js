import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const state = vi.hoisted(() => ({ store: null, beforeInvoice: null, beforeFailure: null, sent: 0 }));
vi.mock('../../src/config.js', () => ({ supabase: { from: table => state.store.from(table) } }));
vi.mock('../../src/services/billing-notices.js', () => ({
  prepareInvoicePaymentFailure: async () => {
    await state.beforeFailure?.();
    return { effective_at: '2026-11-29T12:00:00.000Z' };
  },
  deliverBillingNotice: async () => { state.sent++; return { sent: true }; },
}));
vi.mock('stripe', () => ({ default: class {
  invoices = { retrieve: async () => {
    await state.beforeInvoice?.();
    return { id: 'in_current', subscription: 'sub_current', customer: 'cus_owner', status: 'paid', paid: true, amount_remaining: 0 };
  } };
  subscriptions = { retrieve: async () => ({ id: 'sub_current', customer: 'cus_owner', status: 'active', latest_invoice: 'in_current' }) };
} }));
vi.mock('../../src/lib/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@sentry/node', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

import { handleInvoicePaid, handleInvoicePaymentFailed } from '../../src/services/dunning.js';

let pg;
const invoice = { id: 'in_current', subscription: 'sub_current', customer: 'cus_owner', subscription_details: { metadata: { beautician_id: 'owner' } } };
const quote = value => `"${String(value).replaceAll('"', '""')}"`;
// Real SQL provides atomic statements, column errors and trigger timestamps.
// JSON output preserves PostgreSQL's timestamp precision, as PostgREST does.
function localStore(database) {
  return { from(table) {
    let columns = '*', patch = null;
    const filters = [];
    const run = async single => {
      try {
        const params = [], bind = value => { params.push(value); return `$${params.length}`; };
        const fields = columns === '*' ? '*' : columns.split(',').map(field => quote(field.trim())).join(',');
        let sql = patch
          ? `UPDATE ${quote(table)} SET ${Object.entries(patch).map(([key, value]) => `${quote(key)}=${bind(value)}`).join(',')}`
          : `SELECT ${fields} FROM ${quote(table)}`;
        if (filters.length) sql += ' WHERE ' + filters.map(([key, value]) => value == null ? `${quote(key)} IS NULL` : `${quote(key)}=${bind(value)}`).join(' AND ');
        sql = patch ? `WITH saved AS (${sql} RETURNING ${fields}) SELECT row_to_json(saved) AS payload FROM saved`
          : `SELECT row_to_json(found) AS payload FROM (${sql}) AS found`;
        const rows = (await database.query(sql, params)).rows.map(row => row.payload);
        return { data: single ? rows[0] || null : rows, error: null };
      } catch (error) { return { data: null, error }; }
    };
    const q = {
      select(value = '*') { columns = value; return q; },
      update(value) { patch = value; return q; },
      eq(key, value) { filters.push([key, value]); return q; },
      is(key, value) { if (value !== null) throw Error('Expected a null filter'); filters.push([key, value]); return q; },
      maybeSingle() { return run(true); },
      then(resolve, reject) { return run(false).then(resolve, reject); },
    };
    return q;
  } };
}
async function owner() { return (await pg.query('SELECT row_to_json(b) AS payload FROM beauticians b')).rows[0].payload; }

beforeAll(async () => { pg = new PGlite(); state.store = localStore(pg); });
afterAll(async () => { await pg.close(); });
beforeEach(async () => {
  state.beforeInvoice = null; state.beforeFailure = null; state.sent = 0;
  await pg.exec(`DROP TABLE IF EXISTS beauticians;
    CREATE TABLE beauticians (
      id text PRIMARY KEY, email text, first_name text, business_name text,
      subscription_plan text, subscription_stripe_id text, stripe_customer_id text,
      subscription_status text, payment_failed_at timestamptz, updated_at timestamptz DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION update_updated_at() RETURNS trigger AS $$
      BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER set_updated_at BEFORE UPDATE ON beauticians FOR EACH ROW EXECUTE FUNCTION update_updated_at();
    INSERT INTO beauticians VALUES ('owner','demo@example.test','Demo','Demo salon','florrie','sub_current','cus_owner','active',NULL,'2026-11-29T10:00:00Z');`);
});

describe('dunning writes in PostgreSQL', () => {
  it('retains the first grace date across repeated failed events', async () => {
    await handleInvoicePaymentFailed(invoice, { strict: true });
    const first = await owner();
    await handleInvoicePaymentFailed(invoice, { strict: true });
    expect((await owner()).payment_failed_at).toBe(first.payment_failed_at);
    expect(first.subscription_status).toBe('past_due');
  });
  it('does not partially mark past_due when PostgreSQL rejects the grace marker', async () => {
    await pg.exec('ALTER TABLE beauticians ADD CONSTRAINT reject_marker CHECK (payment_failed_at IS NULL)');
    await expect(handleInvoicePaymentFailed(invoice, { strict: true })).rejects.toThrow('could not be saved');
    expect(await owner()).toMatchObject({ subscription_status: 'active', payment_failed_at: null });
    expect(state.sent).toBe(0);
  });
  it('preserves a newer same-status failure even with identical updated_at', async () => {
    // Two writes can share a transaction clock or timestamp precision. Fix the
    // trigger value so this regression never depends on test execution speed.
    await pg.exec(`CREATE OR REPLACE FUNCTION update_updated_at() RETURNS trigger AS $$
      BEGIN NEW.updated_at = '2026-11-29T10:00:00Z'; RETURN NEW; END;
    $$ LANGUAGE plpgsql;`);
    await pg.query("UPDATE beauticians SET subscription_status='past_due', payment_failed_at='2026-11-28T12:00:00Z'");
    const original = await owner();
    state.beforeInvoice = async () => {
      await pg.query("UPDATE beauticians SET payment_failed_at='2026-11-29T12:00:00Z'");
      expect((await owner()).updated_at).toBe(original.updated_at);
    };
    await expect(handleInvoicePaid(invoice, { strict: true })).rejects.toThrow('changed while processing');
    expect(await owner()).toMatchObject({ subscription_status: 'past_due', payment_failed_at: '2026-11-29T12:00:00+00:00', updated_at: original.updated_at });
  });
  it('does not overwrite a cancellation that commits while checking a failure', async () => {
    state.beforeFailure = () => pg.query("UPDATE beauticians SET subscription_status='cancelled', subscription_stripe_id=NULL");
    await expect(handleInvoicePaymentFailed(invoice, { strict: true })).rejects.toThrow('changed while processing');
    expect(await owner()).toMatchObject({ subscription_status: 'cancelled', subscription_stripe_id: null, payment_failed_at: null });
    expect(state.sent).toBe(0);
  });
  it('supports a database without the optional grace column on reads and writes', async () => {
    await pg.exec('ALTER TABLE beauticians DROP COLUMN payment_failed_at');
    await handleInvoicePaymentFailed(invoice, { strict: true });
    expect((await owner()).subscription_status).toBe('past_due');
    await handleInvoicePaid(invoice, { strict: true });
    expect((await owner()).subscription_status).toBe('active');
  });
  it.each(['failure', 'recovery'])('omits a grace-column comparison if the column disappears before the %s write', async kind => {
    await pg.query("UPDATE beauticians SET subscription_status='past_due', payment_failed_at='2026-11-28T12:00:00Z'");
    const dropMarker = () => pg.exec('ALTER TABLE beauticians DROP COLUMN payment_failed_at');
    if (kind === 'failure') state.beforeFailure = dropMarker;
    else state.beforeInvoice = dropMarker;
    const result = await (kind === 'failure' ? handleInvoicePaymentFailed : handleInvoicePaid)(invoice, { strict: true });
    expect(result.marker).toEqual({ written: false, missing: true });
    expect((await owner()).subscription_status).toBe(kind === 'failure' ? 'past_due' : 'active');
  });
});
