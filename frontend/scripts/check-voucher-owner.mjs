import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';
const dist = new URL('../dist', import.meta.url).pathname;
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  try { res.setHeader('content-type', mime[extname(file)] || 'application/octet-stream'); res.end(readFileSync(file)); }
  catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = process.env.BROWSER === 'webkit' ? await webkit.launch() : await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', route => { const url = new URL(route.request().url()); return url.origin === origin || (process.env.VOUCHER_EXTERNAL_FONTS && ['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) ? route.continue() : route.abort(); });
  await context.addInitScript(fetchStubSource());
  await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
  await context.addInitScript(() => {
    const base = window.fetch;
    const seed = { type: 'amount', amount_cents: 5000, remaining_cents: 5000, status: 'active', created_at: '2026-12-03T10:00:00Z', expires_at: '2099-06-03T12:00:00Z', purchaser_name: 'Demo Alex', message: 'A little time for yourself.' };
    window.voucherFixture = { failCreate: true, failSend: true, failRedeem: true, failSettings: true, failRead: false, calls: [], enabled: true, deliveries: {}, vouchers: [
      { ...seed, id: 'manual', code: 'GIFT-FICTIONAL-1', recipient_name: 'Demo Maya', recipient_email: 'demo@example.test' },
      { ...seed, id: 'online', code: 'GIFT-FICTIONAL-2', recipient_name: 'Demo Rosa', remaining_cents: 2500, purchase_order_id: 'order' },
      { ...seed, id: 'past', code: 'GIFT-FICTIONAL-3', recipient_name: 'Demo Jules', remaining_cents: 0, status: 'redeemed' },
    ] };
    const f = window.voucherFixture;
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...(Array.isArray(data) ? { 'Content-Range': `0-${Math.max(0, data.length - 1)}/${data.length}` } : {}) } });
    const settings = () => ({ enabled: f.enabled, expires_months: 6, ready: true, stripe_ready: true, email_ready: true, url: origin + '/gift-vouchers/demo-salon' });
    const giftData = id => ({ gift_url: origin + '/gift-vouchers/demo-salon/gift#gift=private-' + id, email_ready: true, delivery: f.deliveries[id] || null, order_delivery: [{ kind: 'recipient', status: 'sent' }] });
    window.fetch = async (url, opts = {}) => {
      const path = new URL(String(url), location.href).pathname, method = opts.method || 'GET', body = opts.body ? JSON.parse(opts.body) : null;
      if (path.includes('voucher')) f.calls.push({ path, method, body });
      if (path === '/rest/v1/gift_vouchers') return f.failRead ? json({ message: 'Read failed' }, 503) : json(f.vouchers);
      if (path === '/rest/v1/treatments') return json([{ id: 'treatment', name: 'Demo brow treatment', price_cents: 6500, is_active: true }]);
      if (path.endsWith('/owner/settings')) {
        if (method === 'PUT') { if (f.failSettings) return json({ error: 'Settings save failed' }, 503); f.enabled = body.enabled; }
        return json({ settings: settings() });
      }
      if (path.endsWith('/owner/orders')) return json({ orders: [{ id: 'order', status: 'paid', amount_cents: 5000, voucher_id: 'online', recipient_name: 'Demo Rosa', purchaser_name: 'Demo Alex', created_at: seed.created_at, delivery: [{ kind: 'recipient', status: 'sent' }] }] });
      if (path.endsWith('/owner/orders/order/delivery')) return json({ pending: true });
      const delivery = path.match(/\/owner\/vouchers\/([^/]+)\/(gift|delivery)$/);
      if (delivery) {
        if (method === 'POST') {
          if (f.failSend) return json({ error: 'Delivery check unavailable. Retry this email.' }, 503);
          f.deliveries[delivery[1]] = { status: 'sent', delivery_email: body.email };
        }
        return json(giftData(delivery[1]));
      }
      if (path === '/api/features/gift-vouchers' && method === 'POST') {
        if (f.failCreate) return json({ error: 'Could not create this voucher. Your details are still here.' }, 503);
        const giftVoucher = { ...seed, ...body, amount_cents: body.type === 'treatment' ? 6500 : body.amount_cents, remaining_cents: body.type === 'treatment' ? 6500 : body.amount_cents, treatment_name: body.type === 'treatment' ? 'Demo brow treatment' : null, code: 'GIFT-CREATED' };
        f.vouchers = [giftVoucher, ...f.vouchers]; return json({ giftVoucher });
      }
      if (path.startsWith('/api/features/gift-vouchers/') && method === 'PATCH') {
        if (f.failRedeem) return json({ error: 'Could not confirm voucher use. Retry the same amount.' }, 503);
        const giftVoucher = f.vouchers.find(v => v.id === path.split('/').pop());
        giftVoucher.remaining_cents -= body.amount_cents;
        if (!giftVoucher.remaining_cents) giftVoucher.status = 'redeemed';
        return json({ giftVoucher });
      }
      return base(url, opts);
    };
  });
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(origin + '/vouchers');
  await page.getByRole('button', { name: /For Demo Maya/ }).waitFor();
  if (process.env.VOUCHER_EXTERNAL_FONTS) { await page.evaluate(() => document.fonts.ready); console.log('Fonts loaded:', await page.evaluate(() => ({ body: document.fonts.check('500 16px \"Plus Jakarta Sans\"'), title: document.fonts.check('500 24px \"Playfair Display\"') }))); }
  assert.equal(await page.getByRole('heading', { name: '2 ready to use' }).count(), 1);
  assert.equal(await page.getByText('£75 credit left to spend', { exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Create gift', exact: true }).count(), 1);
  assert.equal(await page.getByText('GIFT-FICTIONAL-1', { exact: true }).count(), 0);
  async function fits() {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    const modal = page.getByRole('dialog');
    if (await modal.count()) {
      assert.equal(await modal.locator('.voucher-sheet__body').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      const r = await modal.boundingBox(); assert.ok(r.x >= -1 && r.x + r.width <= await page.evaluate(() => innerWidth) + 1);
      for (const control of [modal.getByRole('button', { name: 'Close', exact: true }), modal.locator('.voucher-sheet__footer button')]) if (await control.count()) {
        const result = await control.evaluate(el => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { visible: r.top >= 0 && r.bottom <= innerHeight + 1 && el.contains(top), rect: r.toJSON(), hit: top?.outerHTML.slice(0, 150), height: innerHeight, label: el.textContent }; });
        if (!result.visible) { await shot('layout-failure'); console.log(result); }
        assert.equal(result.visible, true);
      }
    }
  }
  async function shot(name) { if (process.env.VOUCHER_SCREENSHOT_DIR) { mkdirSync(process.env.VOUCHER_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: join(process.env.VOUCHER_SCREENSHOT_DIR, name + '.png') }); } }
  for (const width of [320, 390, 900]) { await page.setViewportSize({ width, height: 844 }); await fits(); }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  async function accessible(selector) {
    const violations = await page.evaluate(async selector => (await axe.run({ include: [selector] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), selector);
    assert.deepEqual(violations, []);
  }
  await accessible('.voucher-workspace');
  await page.getByRole('tab', { name: 'Your vouchers', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('tabpanel', { name: 'Online sales' }).waitFor();
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('tabpanel', { name: 'Your vouchers' }).waitFor();
  await page.getByRole('heading', { name: 'Gift vouchers', exact: true }).click();
  await shot('owner-vouchers');
  await page.getByLabel('Search vouchers').fill('maya');
  assert.equal(await page.locator('.voucher-row').count(), 1);
  await page.getByLabel('Search vouchers').fill('not-present');
  await page.getByText('No matching vouchers', { exact: true }).waitFor();
  await page.getByLabel('Search vouchers').fill('');
  await page.getByRole('button', { name: 'Create gift', exact: true }).click();
  let sheet = page.getByRole('dialog');
  await sheet.getByLabel('Recipient name', { exact: true }).fill('Demo Taylor');
  await sheet.getByLabel('Buyer name', { exact: true }).fill('Demo Morgan');
  await sheet.getByRole('button', { name: 'Create gift', exact: true }).click();
  await sheet.getByRole('alert').filter({ hasText: 'Could not create' }).waitFor();
  assert.equal(await sheet.getByLabel('Recipient name', { exact: true }).inputValue(), 'Demo Taylor');
  await page.evaluate(() => voucherFixture.failCreate = false);
  for (const width of [320, 390, 900]) { await page.setViewportSize({ width, height: 844 }); await fits(); }
  // A short viewport approximates the space left by the phone keyboard.
  await page.setViewportSize({ width: 390, height: 420 }); await fits();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('owner-create');
  await sheet.getByRole('button', { name: 'Create gift', exact: true }).click();
  await sheet.getByRole('heading', { name: 'For Demo Taylor' }).waitFor();
  const createCalls = await page.evaluate(() => voucherFixture.calls.filter(c => c.path.endsWith('/features/gift-vouchers') && c.method === 'POST'));
  assert.deepEqual(createCalls[0].body, createCalls[1].body);
  await fits(); await accessible('dialog'); await shot('owner-gift-detail');
  await sheet.getByRole('button', { name: 'Send gift', exact: true }).click();
  await sheet.getByLabel('Send gift to').fill('buyer@example.test');
  await sheet.getByRole('button', { name: 'Send gift email', exact: true }).click();
  await sheet.getByRole('alert').filter({ hasText: 'Delivery check unavailable' }).waitFor();
  assert.equal(await sheet.getByLabel('Send gift to').isDisabled(), true);
  await page.evaluate(() => voucherFixture.failSend = false);
  await sheet.getByRole('button', { name: 'Send gift email', exact: true }).click();
  await sheet.getByText('Gift email sent.', { exact: true }).waitFor();
  const sends = await page.evaluate(() => voucherFixture.calls.filter(c => c.path.includes('/vouchers/') && c.path.endsWith('/delivery') && c.method === 'POST'));
  assert.equal(sends.length, 2); assert.deepEqual(sends[0].body, sends[1].body);
  await shot('owner-send');
  // Privacy changing in another tab must remove private links and values even in a modal.
  async function privacy(hidden) { await page.evaluate(hidden => { const key = 'florrie:hide-client-details:v1'; localStorage.setItem(key, String(hidden)); dispatchEvent(new StorageEvent('storage', { key, newValue: String(hidden) })); }, hidden); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  await privacy(true);
  await sheet.getByText('Email hidden', { exact: true }).waitFor();
  assert.equal(await sheet.locator('a[href*="#gift="]').count(), 0);
  assert.equal(await sheet.getByRole('button', { name: 'Send another copy', exact: true }).isDisabled(), true);
  assert.ok(!(await sheet.textContent()).includes('buyer@example.test'));
  await privacy(false);
  await sheet.getByRole('button', { name: 'Back', exact: true }).click();
  await sheet.getByRole('button', { name: 'Use credit', exact: true }).click();
  await sheet.getByLabel('Amount to use (£)').fill('15');
  await sheet.getByText('£35', { exact: true }).waitFor();
  await sheet.getByRole('button', { name: 'Confirm voucher use' }).click();
  await sheet.getByRole('alert').filter({ hasText: 'Could not confirm voucher use' }).waitFor();
  assert.equal(await sheet.getByLabel('Amount to use (£)').isDisabled(), true);
  await page.evaluate(() => voucherFixture.failRedeem = false);
  await sheet.getByRole('button', { name: 'Confirm voucher use' }).click();
  await sheet.getByRole('heading', { name: 'For Demo Taylor' }).waitFor();
  await sheet.getByText('Part used', { exact: true }).waitFor();
  const redeems = await page.evaluate(() => voucherFixture.calls.filter(c => c.method === 'PATCH'));
  assert.deepEqual(redeems[0].body, redeems[1].body);
  await sheet.getByRole('button', { name: 'Use credit', exact: true }).click();
  await sheet.getByRole('button', { name: 'Confirm voucher use' }).click();
  await sheet.getByText('Used', { exact: true }).waitFor();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByLabel('Show vouchers').selectOption('past');
  await page.getByRole('button', { name: /For Demo Taylor/ }).waitFor();
  await page.getByLabel('Show vouchers').selectOption('active');
  // Focus, Escape, privacy in details, long text, online resend and settings.
  const opener = page.getByRole('button', { name: /For Demo Maya/ });
  await opener.click();
  await sheet.getByText('Gift details & code', { exact: true }).click();
  await sheet.getByText('GIFT-FICTIONAL-1', { exact: true }).waitFor();
  await privacy(true);
  assert.ok(!(await sheet.textContent()).includes('GIFT-FICTIONAL-1'));
  await privacy(false);
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(await opener.evaluate(el => el === document.activeElement), true);
  await page.getByRole('button', { name: /For Demo Rosa/ }).click();
  await sheet.getByRole('button', { name: 'Send gift', exact: true }).click();
  await sheet.getByText('Gift emails sent.', { exact: true }).waitFor();
  await sheet.getByRole('button', { name: 'Send another copy', exact: true }).click();
  await sheet.getByText('Email delivery is queued for another attempt.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => voucherFixture.calls.filter(c => c.path.endsWith('/orders/order/delivery') && c.method === 'POST').length), 1);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Gift shop settings', exact: true }).click();
  await sheet.getByRole('switch', { name: 'Online voucher sales' }).locator('..').click();
  await sheet.getByRole('button', { name: 'Save online settings' }).click();
  await sheet.getByRole('alert').filter({ hasText: 'Settings save failed' }).waitFor();
  await page.evaluate(() => voucherFixture.failSettings = false);
  await sheet.getByRole('button', { name: 'Save online settings' }).click();
  await sheet.getByText('Gift shop settings saved.', { exact: true }).waitFor();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: /Set up your gift shop/ }).waitFor();
  await page.getByRole('tab', { name: 'Online sales', exact: true }).click();
  await page.getByText('For Demo Rosa', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save online settings' }).count(), 0);
  await page.locator('.voucher-order summary').click();
  await page.getByText('Gift emails sent', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Refund unused voucher' }).count(), 0); // Part used.
  await shot('owner-online-sales');
  await page.getByRole('tab', { name: 'Your vouchers', exact: true }).click();
  await page.getByRole('button', { name: 'Create gift', exact: true }).click();
  await sheet.getByLabel('Recipient name', { exact: true }).fill('Long fictional recipient '.repeat(8));
  await sheet.getByLabel('Buyer name', { exact: true }).fill('Long fictional buyer '.repeat(8));
  await page.evaluate(() => voucherFixture.failCreate = false);
  await sheet.getByRole('button', { name: 'Create gift', exact: true }).click();
  await sheet.getByRole('heading', { name: /For Long fictional recipient/ }).waitFor();
  for (const width of [320, 390, 900]) { await page.setViewportSize({ width, height: 844 }); await fits(); }
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 844 }); await fits();
  assert.deepEqual(errors, []);
  console.log('PASS: built owner page create/send/redeem retry protection, partial credit/history, search, privacy in dialogs, online resend, settings recovery, native modal focus/top layer and mobile/desktop layouts');
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
