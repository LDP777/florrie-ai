import test from 'node:test';
import assert from 'node:assert/strict';
import { dateRange, validDateRange, formatCount, formatMoney, toCsv, readFounderJson } from './founder-dashboard.js';

test('UTC date presets include today and custom dates reject rollover or overlong ranges', () => {
  assert.deepEqual(dateRange(7, new Date('2026-12-02T23:59:00Z')), { from: '2026-11-26', to: '2026-12-02' });
  assert.equal(validDateRange('2026-02-30', '2026-03-02'), false);
  assert.equal(validDateRange('2026-12-03', '2026-12-02'), false);
  assert.equal(validDateRange('2025-01-01', '2026-12-02'), false);
  assert.equal(validDateRange('2026-12-02', '2026-12-02'), true);
});

test('unknown values stay distinct from measured zero and money keeps its currency', () => {
  for (const value of [null, undefined, NaN, '0']) assert.equal(formatCount(value), 'Unknown');
  assert.equal(formatCount(0), '0');
  assert.equal(formatMoney(null), 'Unknown');
  assert.equal(formatMoney(2900, 'GBP', { minor: true }), '£29.00');
  assert.equal(formatMoney(0, 'USD'), 'US$0.00');
});

test('CSV escapes quotes, commas and line breaks and neutralises spreadsheet formulas', () => {
  const csv = toCsv(['Name', 'Value'], [['Rose, "Studio"', '=HYPERLINK("bad")'], ['line\nbreak', ' +42'], ['plain', null]]);
  assert.ok(csv.startsWith('\uFEFF"Name","Value"\r\n'));
  assert.ok(csv.includes('"Rose, ""Studio""","\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('"line\nbreak","\' +42"'));
  assert.ok(csv.endsWith('"plain",""\r\n'));
});

test('absent session and mismatched account cannot fetch founder data', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw Error('must not fetch'); };
  await assert.rejects(readFounderJson('/dashboard', { fetchImpl }), { status: 401 });
  await assert.rejects(readFounderJson('/dashboard', { authId: 'a', auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'b' } } } }) }, fetchImpl }), { status: 401 });
  assert.equal(calls, 0);
});

test('account changes during a request discard its successful response', async () => {
  let reads = 0;
  const auth = { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: ++reads === 1 ? 'a' : 'b' } } } }) };
  await assert.rejects(readFounderJson('/dashboard', { authId: 'a', auth, fetchImpl: async () => new Response(JSON.stringify({ sensitive: 'discard' })) }), { status: 401 });
});

test('permission errors propagate their status without server detail disclosure', async () => {
  const auth = { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'a' } } } }) };
  await assert.rejects(readFounderJson('/dashboard', { authId: 'a', auth, fetchImpl: async () => new Response(JSON.stringify({ error: 'private database details' }), { status: 403 }) }), { status: 403, message: 'This account does not have founder access.' });
});

test('founder reads and CSV use authenticated no-store POST to bypass legacy GET caches', async () => {
  const auth = { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'a' } } } }) };
  for (const responseType of ['json', 'csv']) {
    const value = await readFounderJson('/accounts-export', { authId: 'a', auth, responseType, fetchImpl: async (_url, options) => {
      assert.equal(options.method, 'POST'); assert.equal(options.cache, 'no-store'); assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.Authorization, 'Bearer token');
      return new Response(responseType === 'csv' ? 'Account,Email\r\n' : JSON.stringify({ authorized: true }));
    } });
    assert.ok(value);
  }
});
