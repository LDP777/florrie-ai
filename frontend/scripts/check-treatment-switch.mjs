// Real public bundle, isolated fictional mailbox and diary. No external delivery.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const app = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
const output = process.env.VISUAL_OUTPUT_DIR;
if (output) mkdirSync(output, { recursive: true });
const email = 'visitor@example.test';
const user = { id: 'visitor', email, email_confirmed_at: '2025-01-01T00:00:00Z', user_metadata: { account_type: 'booking_client' } };
const visit = { token: 'private-fixture', startsAt: '2090-12-18T14:00:00Z', treatment: 'Brow lamination' };
const quote = { previous: visit.treatment, previousPrice: 4500, treatmentId: 'hybrid', name: 'Brow lamination maintenance - Hybrid dye',
  startsAt: visit.startsAt, finishesAt: '2090-12-18T14:45:00', duration: 45, price: 3500, paid: 900, remaining: 2600, patch: true, revision: 'version-one' };

async function check(browser, width, engine) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  let writes = 0, lookups = 0, previews = 0;
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const json = (data, status = 200) => route.fulfill({ status, json: data, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (req.method() === 'OPTIONS') return json({});
    if (path === '/api/booking/salon/page') return json({ salon: { business_name: 'The Studio' }, treatments: [{ id: 'hybrid', name: quote.name }] });
    if (path === '/auth/v1/otp') return json({});
    if (path === '/auth/v1/verify') return json({ user, access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'bearer' });
    if (path === '/auth/v1/user') return json(user);
    if (path === '/api/booking/salon/manage') {
      assert.equal(req.headers().authorization, 'Bearer fixture-access');
      lookups++;
      return json({ salon: 'The Studio', bookings: [visit, { ...visit, token: 'other', treatment: 'Lash lift' }] });
    }
    if (path === '/api/booking/salon/manage/private-fixture') {
      const treatment = { id: writes ? 'hybrid' : 'lam', name: writes ? quote.name : visit.treatment, price_cents: writes ? 3500 : 4500, duration_minutes: writes ? 45 : 60 };
      return json({ appointment: { id: 'appointment', status: 'confirmed', startsAt: visit.startsAt, endsAt: quote.finishesAt,
        treatment, treatments: [treatment], beautician: { name: 'The Studio', brandColor: '#92405e' }, client: { firstName: 'Fixture' } },
        policy: {}, payment: { depositPaidCents: 900, remainingCents: writes ? 2600 : 3600 }, patchTest: { required: false } });
    }
    if (path.endsWith('/treatment-quote')) {
      previews++;
      assert.equal(req.postDataJSON().treatment_id, 'hybrid');
      return json({ quote });
    }
    if (path.endsWith('/treatments')) return json({ current_treatment_id: 'lam', treatments: [{ id: 'hybrid', name: quote.name, duration_minutes: 45, price_cents: 3500 }] });
    if (path.endsWith('/change-treatment')) {
      assert.deepEqual(req.postDataJSON(), { treatment_id: 'hybrid', revision: quote.revision });
      writes++;
      return json({ success: true, message: 'Your start time is still 14:00.' });
    }
    if (url.origin === origin && req.method() === 'GET') return route.continue();
    return route.abort();
  });
  const button = name => page.getByRole('button', { name });
  const screen = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (output) await page.screenshot({ path: output + '/' + engine + width + '-' + name + '.png', fullPage: true });
  };
  try {
    await page.goto(origin + '/book/salon/manage?change=hybrid');
    await page.getByLabel('Email for your booking').fill(email);
    assert.equal(lookups, 0);
    await screen('email');
    await button('Get verification code').click();
    await page.getByLabel('Verification code', { exact: true }).fill('123456');
    await button('Verify email').click();
    await button(/Brow lamination/).waitFor();
    await screen('choose');
    assert.equal(previews, 0);
    await button(/Brow lamination/).click();
    await button('Confirm treatment change').waitFor();
    const text = await page.locator('body').innerText();
    for (const value of ['14:00', '14:45', '£35', '£9', '£26']) assert.ok(text.includes(value), value);
    assert.equal(writes, 0);
    await screen('review');
    await button('Choose a different treatment').click();
    await button(/Hybrid dye/).click();
    await button('Confirm treatment change').click();
    await button('View updated booking').click();
    await page.getByText(quote.name, { exact: true }).first().waitFor();
    assert.equal(writes, 1);
    assert.ok(!page.url().includes('change='));
    assert.deepEqual(errors, []);
    console.log(engine, width, 'verified lookup, choice, review, explicit confirmation and refreshed booking passed');
  } catch (error) {
    console.error(errors, (await page.locator('body').innerText()).slice(0, 500));
    throw error;
  } finally { await context.close(); }
}
try {
  for (const engine of ['chromium', 'webkit']) {
    const browser = engine === 'webkit' ? await webkit.launch() : await launch();
    try { for (const width of [320, 390]) await check(browser, width, engine); }
    finally { await browser.close(); }
  }
} finally { app.httpServer.closeAllConnections(); app.httpServer.close(); }
