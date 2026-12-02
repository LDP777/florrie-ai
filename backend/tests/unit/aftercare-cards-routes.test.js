import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

const state = vi.hoisted(() => ({ db: null, queries: 0 }));
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const treatment = '00000000-0000-4000-8000-000000000003';
const otherTreatment = '00000000-0000-4000-8000-000000000004';
const id = '00000000-0000-4000-8000-000000000005';

// Only the PostgREST transport is replaced. The production router and auth
// middleware run over HTTP; inserts, unique conflicts and JSONB reads are SQL.
vi.mock('../../src/config.js', () => ({
  supabaseAnon: { auth: { getUser: async token => {
    const users = { 'artist-one': '00000000-0000-4000-8000-000000000001', 'artist-two': '00000000-0000-4000-8000-000000000002' };
    return users[token] ? { data: { user: { id: users[token] } } } : { data: {}, error: { message: 'Invalid token' } };
  } } },
  supabase: { from(table) {
    if (!['beauticians', 'treatments', 'aftercare_cards'].includes(table)) throw Error(`Unexpected table ${table}`);
    const filters = []; let inserted, columns = '*';
    const identifier = value => {
      if (!/^[a-z_]+$/.test(value)) throw Error('Invalid SQL fixture identifier');
      return `"${value}"`;
    };
    const run = async () => {
      state.queries++;
      try {
        let sql, params;
        if (inserted) {
          const keys = Object.keys(inserted);
          params = keys.map(key => ['instructions', 'products'].includes(key) ? JSON.stringify(inserted[key]) : inserted[key]);
          sql = `INSERT INTO ${identifier(table)} (${keys.map(identifier).join(',')}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')}) RETURNING *`;
        } else {
          params = filters.map(([, value]) => value);
          const selected = columns === '*' ? '*' : columns.split(',').map(value => identifier(value.trim())).join(',');
          sql = `SELECT ${selected} FROM ${identifier(table)}${filters.length ? ` WHERE ${filters.map(([column], index) => `${identifier(column)}=$${index + 1}`).join(' AND ')}` : ''}`;
        }
        const { rows } = await state.db.query(sql, params);
        return { data: rows[0] || null, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    };
    const query = {
      select(value) { columns = value; return query; },
      insert(value) { inserted = value; return query; },
      eq(column, value) { filters.push([column, value]); return query; },
      single: run, maybeSingle: run,
    };
    return query;
  } },
}));
const { default: router } = await import('../../src/routes/aftercare-cards.js');
let server, base;
beforeAll(async () => {
  state.db = new PGlite();
  await state.db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE beauticians(id uuid PRIMARY KEY,auth_id uuid UNIQUE,timezone text,owner_access_approved boolean DEFAULT true,subscription_status text DEFAULT 'active',subscription_plan text DEFAULT 'florrie');
    CREATE TABLE treatments(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),name text);
    CREATE TABLE clients(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),email text,deleted_at timestamptz,blocked_at timestamptz);
    CREATE TABLE appointments(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),client_id uuid REFERENCES clients(id),treatment_id uuid,extra_treatment_ids jsonb,status text,ends_at timestamptz);
    CREATE TABLE account_deletions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid);
    CREATE TABLE aftercare_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid,treatment_id uuid,is_active boolean DEFAULT true);
    CREATE TABLE aftercare_cards(id uuid PRIMARY KEY,beautician_id uuid NOT NULL REFERENCES beauticians(id),treatment_name text NOT NULL,icon text NOT NULL DEFAULT 'sparkles',
      instructions jsonb NOT NULL,products jsonb NOT NULL DEFAULT '[]',personal_note text NOT NULL DEFAULT '',send_after_hours integer NOT NULL DEFAULT 1,
      auto_send boolean NOT NULL DEFAULT false CHECK(NOT auto_send),created_at timestamptz NOT NULL DEFAULT now());`);
  await state.db.exec(await readFile(new URL('../../../supabase/migrations/20261202005455_automatic_aftercare_cards.sql', import.meta.url), 'utf8'));
  await state.db.query("INSERT INTO beauticians(id,auth_id,timezone) VALUES($1,$1,'Europe/London'),($2,$2,'Europe/London')", [owner, other]);
  await state.db.query('INSERT INTO treatments VALUES($1,$2,$3),($4,$5,$6)', [treatment, owner, 'Brows', otherTreatment, other, 'Other artist brows']);
  const app = express(); app.use(express.json()); app.use('/api/aftercare-cards', router);
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}/api/aftercare-cards`;
}, 30000);
afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); await state.db?.close(); });
beforeEach(async () => { await state.db.exec('TRUNCATE aftercare_cards CASCADE'); state.queries = 0; });
const body = () => ({ id, treatment_name: 'Brows', treatment_id: treatment, icon: 'sparkles',
  instructions: [{ title: 'First evening', text: 'Private artist guidance: keep dry.' }], products: ['Gentle cleanser'], personal_note: 'Private contact note', send_after_hours: 1, auto_send: true });
const post = (value = body(), token = 'artist-one') => fetch(base, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(value),
});
const cards = async () => (await state.db.query('SELECT * FROM aftercare_cards ORDER BY id')).rows;

describe('aftercare save retry over HTTP and PostgreSQL JSONB', () => {
  it('returns 200 and one unchanged card on an identical retry despite JSONB key reordering', async () => {
    const input = body();
    const created = await post(input); expect(created.status).toBe(201);
    const before = await cards(); expect(before).toHaveLength(1);
    expect(before[0].instructions).toEqual(input.instructions);
    expect(JSON.stringify(before[0].instructions)).not.toBe(JSON.stringify(input.instructions));
    const retried = await post(input); expect(retried.status).toBe(200);
    expect(retried.headers.get('cache-control')).toBe('no-store');
    expect((await retried.json()).card.id).toBe(id); expect(await cards()).toEqual(before);
  });

  it('returns 409 for changed guidance under the same request ID and preserves the saved instructions', async () => {
    expect((await post()).status).toBe(201); const before = await cards();
    const changed = body(); changed.instructions[0].text = 'Different guidance';
    const response = await post(changed); expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This card was already saved. Refresh and edit it to keep your latest changes.' });
    expect(await cards()).toEqual(before);
  });

  it('does not disclose or replace another artist’s card when the request ID is reused', async () => {
    expect((await post()).status).toBe(201); const before = await cards();
    const attempted = { ...body(), treatment_id: otherTreatment, treatment_name: 'Other artist brows', instructions: [{ title: 'Other care', text: 'Other guidance' }], personal_note: '' };
    const response = await post(attempted, 'artist-two'); expect(response.status).toBe(409);
    const data = await response.json(); expect(data).not.toHaveProperty('card');
    expect(JSON.stringify(data)).not.toContain('Private'); expect(JSON.stringify(data)).not.toContain(owner);
    expect(await cards()).toEqual(before);
  });

  it.each([null, 'invalid-session'])('rejects an unauthenticated request (%s) before querying card data', async token => {
    const response = await post(body(), token); expect(response.status).toBe(401);
    expect(state.queries).toBe(0); expect(await cards()).toEqual([]);
  });
});
