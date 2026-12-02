// Exercises the built page with fictional records. Every API request is local.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';

const dist = new URL('../dist', import.meta.url).pathname;
const evidence = process.env.FLORRIE_EVIDENCE || '/tmp/florrie-aftercare-check';
mkdirSync(evidence, { recursive: true });
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  try { res.setHeader('content-type', mime[extname(file)] || 'application/octet-stream'); res.end(readFileSync(file)); }
  catch { res.statusCode = 404; res.end(); }
}).listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(fetchStubSource());
  await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
  await context.addInitScript(() => {
    window.care = { cards: [], writes: [], fail: false, readFail: false };
    const original = window.fetch;
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Content-Range': '0-0/1' } });
    window.fetch = async (url, options = {}) => {
      const address = String(url);
      if (address.includes('/rest/v1/treatments')) return json([{ id: '00000000-0000-4000-8000-000000000001', name: 'Fictional lash lift', is_active: true }]);
      if (!address.includes('/api/aftercare-cards')) return original(url, options);
      const path = new URL(address, location.origin).pathname;
      const method = options.method || 'GET';
      if (window.care.fail && method !== 'GET') return json({ error: 'Care card could not be saved. Try again.' }, 503);
      if (method === 'GET') return window.care.readFail ? json({ error: 'Unavailable' }, 503) : json({ cards: window.care.cards, deliveries: [] });
      const body = options.body ? JSON.parse(options.body) : {};
      window.care.writes.push({ method, path, body });
      if (method === 'DELETE') { window.care.cards = []; return json({ deleted: true }); }
      const card = { ...body, id: body.id || path.split('/').at(-1), created_at: new Date().toISOString(), enabled_at: body.auto_send ? new Date().toISOString() : null };
      window.care.cards = [card]; return json({ card });
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/aftercare`);
  await page.getByRole('button', { name: '+ New Care Card', exact: true }).click();
  assert.equal(await page.getByRole('switch', { name: 'Email automatically', exact: true }).isEnabled(), false);
  await page.getByLabel('Treatment', { exact: true }).selectOption('00000000-0000-4000-8000-000000000001');
  await page.getByPlaceholder('e.g. First 24 hours').fill('For your first day');
  await page.getByPlaceholder('What the client should do...').fill('Follow your artist’s guidance and contact them if anything feels uncomfortable.');
  await page.getByRole('switch', { name: 'Email automatically', exact: true }).check();
  await page.getByLabel('Send after the appointment', { exact: true }).selectOption('24');
  await page.evaluate(() => { window.care.fail = true; });
  await page.getByRole('button', { name: 'Save Card', exact: true }).click();
  await page.getByText('Care card could not be saved. Try again.', { exact: true }).waitFor();
  assert.equal(await page.getByPlaceholder('e.g. First 24 hours').inputValue(), 'For your first day');
  assert.equal(await page.evaluate(() => window.care.writes.length), 0);
  await page.evaluate(() => { window.care.fail = false; });
  await page.getByRole('button', { name: 'Save Card', exact: true }).click();
  await page.getByText('1 step · 24h after a visit', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.care.cards[0].auto_send), true);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.getByText('Guidance preview', { exact: true }).waitFor();
  await page.getByText('For your first day', { exact: true }).last().waitFor();
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  await page.getByRole('switch', { name: 'Automatically email Fictional lash lift', exact: true }).click();
  await page.getByText('1 step · Saved guidance', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.care.writes.at(-1).body.auto_send), false);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await page.getByPlaceholder('e.g. First 24 hours').inputValue(), 'For your first day');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  for (const width of [320, 390, 1100]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.screenshot({ path: `${evidence}/aftercare-${width}.png`, fullPage: true });
  }
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('No care cards yet', { exact: false }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: treatment matching, explicit email switch, save recovery, preview, edits, pause, delete and responsive widths');
  await context.close();
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
