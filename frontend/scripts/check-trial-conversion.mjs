// Boot the real app with a fictional salon. All provider traffic is intercepted.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';
import { expect } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { bodyFor, sessionSeedSource } from './lib/fixtures.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const provider = 'http://127.0.0.1:54321';
const app = await createServer({
  root, configFile: false, envDir: false, envPrefix: 'FLORRIE_REHEARSAL_',
  plugins: [react()],
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(provider),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('fixture'),
    'import.meta.env.VITE_API_URL': JSON.stringify(provider),
    'import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY': JSON.stringify('pk_test_fixture'),
  },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
await app.listen();
const origin = 'http://127.0.0.1:' + app.httpServer.address().port;
const browser = await launch();
const captures = process.env.VISUAL_OUTPUT_DIR;
const past = '2020-01-15T12:00:00Z';
const active = { subscription_plan: 'florrie', subscription_status: 'active' };

async function salon(overrides = {}, native = false) {
  const profile = { ...bodyFor('/rest/v1/beauticians'), first_name: 'Robin', business_name: 'Fixture Brow Studio',
    owner_access_approved: true, trial_ends_at: past, subscription_status: 'trial', subscription_plan: 'trial', ...overrides };
  const calls = [];
  const billing = { conflict: null };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.addInitScript({ content: sessionSeedSource(provider) });
  if (native) await context.addInitScript(() => { window.CapacitorCustomPlatform = { name: 'ios' }; });
  await context.addInitScript(() => {
    window.Stripe = () => ({
      elements: () => ({ create: () => ({ mount() {} }), getElement: () => ({ unmount() {} }) }),
      confirmPayment: async ({ confirmParams }) => {
        if (confirmParams.return_url !== window.location.origin + '/pricing?success=1') throw Error('Wrong checkout return URL');
        if (window.fixturePaymentResult === 'interrupted') throw new Error('Fixture network interruption');
        return { paymentIntent: { status: window.fixturePaymentResult || 'succeeded' } };
      },
    });
  });
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', route => {
    const req = route.request();
    const uri = new URL(req.url());
    if (uri.origin === origin) return route.continue();
    if (uri.origin !== provider) return route.abort();
    const json = (data, status = 200) => route.fulfill({ json: data, status, headers: {
      'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    } });
    if (req.method() === 'OPTIONS') return json({});
    if (uri.pathname === '/rest/v1/beauticians') return json(profile);
    if (uri.pathname.startsWith('/api/billing/')) {
      calls.push({ path: uri.pathname, body: req.postDataJSON() });
      if (uri.pathname.endsWith('/abandon-checkout')) {
        if (!billing.conflict?.canAbandon || req.postDataJSON().checkoutAttemptId !== billing.conflict.checkoutAttemptId) {
          return json({ error: 'Earlier checkout already changed' }, 409);
        }
        billing.conflict = null;
        return json({ closed: true });
      }
      if (billing.conflict) return json(billing.conflict, 409);
      if (uri.pathname.endsWith('create-subscription-intent')) return json({ clientSecret: 'fixture-secret', mode: 'payment' });
      return json({ error: 'Fixture reached payment provider' }, 503);
    }
    if (uri.pathname.includes('ai-permission')) return json({ permission: { granted: false, decided: true } });
    return json(bodyFor(uri.pathname) ?? {});
  });
  const page = await context.newPage();
  return { page, profile, calls, billing, close: () => context.close() };
}

async function screenshot(page, file) {
  if (captures) {
    await mkdir(captures, { recursive: true });
    await page.screenshot({ path: join(captures, file), fullPage: true });
  }
}

try {
  const trial = await salon({ created_at: '2027-01-05T10:00:00Z', trial_ends_at: '2027-01-19T10:00:00Z' });
  await trial.page.clock.setFixedTime(new Date('2027-01-05T10:00:00Z'));
  await trial.page.goto(origin + '/pricing');
  await expect(trial.page.getByText('14 days left on trial', { exact: true })).toBeVisible();
  await trial.page.clock.setFixedTime(new Date('2027-01-18T10:00:00Z'));
  await trial.page.reload();
  await expect(trial.page.getByText('1 day left on trial', { exact: true })).toBeVisible();
  await trial.page.clock.setFixedTime(new Date('2027-01-19T10:00:01Z'));
  await trial.page.goto(origin + '/more');
  await expect(trial.page.getByRole('heading', { name: 'Your free trial has ended' })).toBeVisible();
  await trial.close();
  console.log('Fourteen-day trial: first day, final day and closed diary after expiry');

  const expired = await salon();
  const { page } = expired;
  await page.goto(origin + '/today');
  await expect(page.getByRole('heading', { name: 'Your free trial has ended' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue for £29 a month' }).click();
  await expect(page.getByText('Fixture reached payment provider')).toBeVisible();
  assert.equal(expired.calls[0].path, '/api/billing/create-checkout');
  assert.equal(expired.calls[0].body.interval, 'monthly');
  console.log('Expired account: direct monthly checkout reached');
  await page.getByRole('link', { name: 'See all plans' }).click();
  const monthly = page.getByRole('button', { name: 'Monthly', exact: true });
  try {
    await expect(monthly).toBeVisible();
  } catch (error) {
    await screenshot(page, 'trial-plans-click.png');
    throw error;
  }
  await screenshot(page, 'trial-plans-click.png');
  await expect(page.getByText('£29/mo', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Annual/ }).click();
  await expect(page.getByText('£290/yr', { exact: true })).toBeVisible();
  await screenshot(page, 'annual-plan.png');
  await page.getByRole('button', { name: 'Subscribe now' }).click();
  await expect(page.getByRole('button', { name: 'Pay £290/year' })).toBeVisible();
  assert.deepEqual(expired.calls.slice(1).map(c => [c.path, c.body.interval]), [['/api/billing/create-subscription-intent', 'annual']]);
  Object.assign(expired.profile, active); // A verified provider event would update this server-owned row.
  await page.getByRole('button', { name: 'Pay £290/year' }).click();
  await expect(page.getByText('Active subscription', { exact: true })).toBeVisible();
  await page.goto(origin + '/more');
  await expect(page.getByRole('heading', { name: 'More', exact: true })).toBeVisible();
  await expired.close();
  console.log('Expired account: annual selection, single embedded attempt, paid access');

  for (const result of ['processing', 'interrupted']) {
    const pending = await salon();
    await pending.page.goto(origin + '/pricing');
    await pending.page.getByRole('button', { name: 'Subscribe now' }).click();
    await pending.page.evaluate(value => { window.fixturePaymentResult = value; }, result);
    await pending.page.getByRole('button', { name: 'Pay £29/month' }).click();
    await expect(pending.page.getByRole('button', { name: 'Check subscription status' })).toBeVisible();
    await expect(pending.page.getByText("You're subscribed!")).toHaveCount(0);
    Object.assign(pending.profile, active);
    await pending.page.getByRole('button', { name: 'Check subscription status' }).click();
    await expect(pending.page.getByText('Active subscription', { exact: true })).toBeVisible();
    assert.equal(pending.calls.filter(c => c.path.includes('create-')).length, 1);
    await pending.close();
  }

  const previous = await salon();
  previous.billing.conflict = {
    code: 'checkout_in_progress', error: 'An earlier checkout is still open.',
    canAbandon: true, checkoutAttemptId: '00000000-0000-4000-8000-000000000045',
  };
  await previous.page.goto(origin + '/pricing');
  await previous.page.getByRole('button', { name: 'Subscribe now' }).click();
  const closeEarlier = previous.page.getByRole('button', { name: 'Close earlier checkout' });
  await expect(closeEarlier).toBeVisible();
  assert.equal(previous.calls.length, 1);
  await closeEarlier.click();
  await expect(previous.page.getByRole('dialog')).toHaveCount(0);
  await previous.page.getByRole('button', { name: 'Subscribe now' }).click();
  await expect(previous.page.getByRole('button', { name: 'Pay £29/month' })).toBeVisible();
  assert.deepEqual(previous.calls.map(c => c.path.split('/').pop()), [
    'create-subscription-intent', 'abandon-checkout', 'create-subscription-intent',
  ]);
  assert.deepEqual(previous.calls[1].body, { checkoutAttemptId: '00000000-0000-4000-8000-000000000045' });
  await previous.close();

  const cancelled = await salon({ ...active, subscription_status: 'cancelled' });
  await cancelled.page.goto(origin + '/calendar');
  await expect(cancelled.page.getByRole('heading', { name: 'Your plan has ended' })).toBeVisible();
  await cancelled.page.getByRole('link', { name: 'See all plans' }).click();
  await expect(cancelled.page.getByRole('button', { name: 'Start subscription' })).toBeVisible();
  await cancelled.close();

  const failed = await salon({ ...active, payment_failed_at: past, subscription_status: 'past_due' });
  await failed.page.goto(origin + '/pricing');
  await expect(failed.page.getByRole('button', { name: 'Update my card' })).toBeVisible();
  await expect(failed.page.getByRole('link', { name: 'See all plans' })).toHaveCount(0);
  await failed.page.getByRole('button', { name: 'Update my card' }).click();
  await expect(failed.page.getByText('Fixture reached payment provider')).toBeVisible();
  assert.deepEqual(failed.calls.map(c => c.path), ['/api/billing/portal']);
  await failed.page.getByRole('button', { name: 'AI permission' }).click();
  await expect(failed.page.getByRole('heading', { name: 'Let Florrie help?' })).toBeVisible();
  await failed.page.goto(origin + '/update-password');
  await expect(failed.page.getByRole('heading', { name: /password/i }).last()).toBeVisible();
  await failed.close();

  const grace = await salon({ ...active, payment_failed_at: new Date().toISOString(), subscription_status: 'past_due' });
  await grace.page.goto(origin + '/pricing');
  await expect(grace.page.getByRole('button', { name: 'Update card' })).toBeVisible();
  await expect(grace.page.getByRole('button', { name: /Add team features|Start subscription|Subscribe now/ })).toHaveCount(0);
  await grace.close();

  const ios = await salon({}, true);
  await ios.page.goto(origin + '/pricing');
  await expect(ios.page.getByRole('heading', { name: 'Your free trial has ended' })).toBeVisible();
  await expect(ios.page.getByRole('link', { name: 'See all plans' })).toHaveCount(0);
  await expect(ios.page.getByRole('button', { name: /£29/ })).toHaveCount(0);
  await ios.close();
  const guest = await salon({ owner_access_approved: false });
  await guest.page.goto(origin + '/pricing');
  await expect(guest.page.getByRole('heading', { name: 'Salon access is invite only' })).toBeVisible();
  await guest.close();
  console.log('Processing, interrupted payment, explicit checkout closure, cancelled plan, failed renewal, recovery, AI permission, native billing and closed admission passed.');
} finally {
  await browser.close();
  await app.close();
}
