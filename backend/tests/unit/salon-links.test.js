import { randomUUID, createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { linkedProfile, invite, decide, requestLink } from '../../src/services/salon-links.js';

function fixture() {
  const owner = randomUUID(),
    thread = randomUUID(),
    client = randomUUID(),
    id = randomUUID();
  const person = { beautician_id: owner, deleted_at: null, blocked_at: null, archived_at: null };
  const tables = {
    clients: [
      { ...person, id: thread, instagram_id: 'ig' },
      { ...person, id: client, email: 'fiction@example.test', first_name: 'Sam' },
    ],
    salon_profile_links: [
      {
        id,
        beautician_id: owner,
        thread_id: thread,
        client_id: client,
        expires_at: '2099-01-01',
        approved_at: null,
      },
    ],
    appointments: ['2030-01-01', '2025-01-01', '2025-02-01'].map((day, i) => ({
      id: randomUUID(),
      beautician_id: owner,
      client_id: client,
      starts_at: day + 'T10:00:00Z',
      status: i ? 'completed' : 'confirmed',
      deposit_paid: true,
      treatments: { beautician_id: owner, name: 'Brows' },
    })),
  };
  const reads = [];
  const db = {
    from(table) {
      reads.push(table);
      const filters = [];
      let action,
        values,
        single = false;
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: () => {
          single = true;
          return q;
        },
        single: () => q.maybeSingle(),
        eq: (k, v) => {
          filters.push((r) => r[k] === v);
          return q;
        },
        is: (k, v) => q.eq(k, v),
        not: (k, op, v) => {
          filters.push((r) => r[k] !== v);
          return q;
        },
        in: (k, v) => {
          filters.push((r) => v.includes(r[k]));
          return q;
        },
        gt: (k, v) => {
          filters.push((r) => r[k] > v);
          return q;
        },
        gte: (k, v) => {
          filters.push((r) => r[k] >= v);
          return q;
        },
        lt: (k, v) => {
          filters.push((r) => r[k] < v);
          return q;
        },
        delete: () => {
          action = 'delete';
          return q;
        },
        update: (v) => {
          action = 'update';
          values = v;
          return q;
        },
        insert: (v) => {
          action = 'insert';
          values = v;
          return q;
        },
        then(resolve) {
          let rows = tables[table].filter((r) => filters.every((f) => f(r)));
          if (action === 'delete') tables[table] = tables[table].filter((r) => !rows.includes(r));
          if (action === 'update') rows.forEach((r) => Object.assign(r, values));
          if (action === 'insert') {
            rows = [{ id: randomUUID(), ...values }];
            tables[table].push(...rows);
          }
          resolve({ data: single ? rows[0] || null : rows });
        },
      };
      return q;
    },
  };
  return { db, tables, reads, owner, thread, client, id };
}
it('keeps the one-use invite out of query strings and stores only its hash', async () => {
  const { db, tables, owner, thread } = fixture();
  tables.salon_profile_links = [];
  const { url } = await invite(db, { id: owner, booking_slug: 'studio' }, thread);
  const link = new URL(url),
    token = new URLSearchParams(link.hash.slice(1)).get('fl_link');
  expect(link.search).toBe('');
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(tables)).not.toContain(token);
  const hash = createHash('sha256').update(token).digest('hex');
  expect(tables.salon_profile_links[0].invite_hash).toBe(hash);
  const rpc = async (fn, p) => ({
    data: fn === 'request_salon_profile_link' && p.p_hash === hash && p.p_email === 'verified@example.test',
  });
  expect(await requestLink({ rpc }, 'studio', token, 'verified@example.test')).toBe(true);
  expect(await requestLink({ rpc }, 'studio', token, null)).toBe(false);
});
it('requires approval before any history read, supports both directions and disconnects without merging', async () => {
  const { db, tables, reads, owner, thread, client, id } = fixture();
  expect((await linkedProfile(db, owner, thread)).state).toBe('review');
  expect(await linkedProfile(db, owner, client)).toBeNull();
  expect(reads).not.toContain('appointments');
  await expect(decide(db, randomUUID(), thread, id, 'approve')).rejects.toThrow();
  await decide(db, owner, thread, id, 'approve');
  expect(await linkedProfile(db, owner, thread)).toMatchObject({
    state: 'linked',
    usual: { treatment: 'Brows', count: 2 },
    next: { status: 'confirmed', payment: 'Deposit recorded' },
  });
  expect(await linkedProfile(db, owner, client)).toMatchObject({ state: 'thread', thread });
  await decide(db, owner, thread, id, 'remove');
  expect(await linkedProfile(db, owner, client)).toBeNull();
  expect(tables.clients).toHaveLength(2);
  expect(tables.appointments).toHaveLength(3);
});
it('refuses expired approvals and foreign or archived identities', async () => {
  const { db, tables, owner, thread, id } = fixture();
  tables.salon_profile_links[0].expires_at = '2000-01-01';
  await expect(decide(db, owner, thread, id, 'approve')).rejects.toThrow();
  expect(await linkedProfile(db, owner, thread)).toBeNull();
  await expect(linkedProfile(db, randomUUID(), thread)).rejects.toThrow();
  tables.clients[0].archived_at = '2025-01-01';
  await expect(invite(db, { id: owner, booking_slug: 'studio' }, thread)).rejects.toThrow();
});
