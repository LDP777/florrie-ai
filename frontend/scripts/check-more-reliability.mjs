import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import http from 'node:http';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';
const dist = new URL('../dist', import.meta.url).pathname;
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  try { res.setHeader('content-type', mime[extname(file)] || 'application/octet-stream'); res.end(readFileSync(file)); }
  catch { res.statusCode = 404; res.end(); }
}).listen(0);
const browser = await launch();
try {
  for (const [route, table, message] of [
    ['/vouchers', 'gift_vouchers', 'Could not load vouchers.'],
    ['/memberships', 'client_memberships', 'Could not load memberships.'],
    ['/end-of-day', 'transactions', 'Could not load today’s cash-up.'],
    ['/rebook', 'clients', 'Could not load rebooking history.'],
    ['/analytics', 'appointments', 'Could not load your analytics.'],
    ['/expenses', 'expenses', 'Could not load expenses.'],
    ['/cancellations', 'appointments', 'Could not load cancellations.'],
    ['/campaigns', 'campaigns', 'Could not load campaigns.'],
    ['/reviews', 'reviews', 'Could not load feedback.'],
    ['/locations', 'locations', 'Could not load your location records.'],
    ['/loyalty', 'loyalty_config', 'Could not load your loyalty programme.'],
    ['/loyalty', 'loyalty_points', 'Could not load your loyalty programme.'],
    ['/addons', 'add_ons', 'Could not load add-ons and treatments.'],
    ['/treatments', 'treatments', 'Could not load treatments.'],
    ['/treatments', '/api/consultation-forms', 'Could not load consultation forms.'],
    ['/money', 'expenses', 'Something went wrong loading your money data'],
    ['/deposits', '/api/appointments/deposits', 'Could not load deposits.'],
    ['/waitlist', 'clients', 'Could not load the waitlist.'],
    ['/outbox', '/api/escalations', 'Could not load this section.'],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(fetchStubSource());
    await ctx.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await ctx.addInitScript(() => {
      const base = window.fetch;
      window.fetch = (url, opts) => String(url).includes('/api/features/waitlist')
        ? Promise.resolve(new Response(JSON.stringify({ waitlist: [] }), { headers: { 'Content-Type': 'application/json' } }))
        : base(url, opts);
    });
    await ctx.addInitScript(table => {
      const base = window.fetch;
      window.__failMoreRead = true;
      window.fetch = (url, opts) => {
        // The real Forms endpoint returns {forms}, while the generic fixture
        // returns an empty array. Exercise a successful retry with its real shape.
        if (!window.__failMoreRead && String(url).endsWith('/api/consultation-forms')) return Promise.resolve(Response.json({forms:[]}));
        if (table === 'locations' && String(url).includes('/rest/v1/beauticians')) return base(url, opts).then(async response => new Response(JSON.stringify({ ...await response.json(), subscription_plan: 'florrie_team' }), { headers: { 'Content-Type': 'application/json' } }));
        if (window.__failMoreRead && String(url).includes(table.startsWith('/api/') ? table : `/rest/v1/${table}?`)) {
          return Promise.resolve(new Response(JSON.stringify({ message: 'Synthetic read failure', code: 'XX000' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
        }
        return base(url, opts);
      };
    }, table);
    const page = await ctx.newPage(); page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${server.address().port}${route}`);
    await page.getByText(message, { exact: false }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Close day', exact: true }).count(), 0);
    if (route === '/loyalty') {
      assert.equal(await page.getByRole('button', { name: 'Dismiss error', exact: true }).count(), 0);
      // The navigation preference remains usable; the programme's activity
      // switch must stay absent until the loyalty records load successfully.
      assert.equal(await page.getByRole('switch').count(), 1);
      assert.equal(await page.getByRole('switch', { name: 'Keep Loyalty in my tools', exact: true }).count(), 1);
      assert.equal(await page.getByRole('button', { name: /mark.*used/i }).count(), 0);
    }
    await page.evaluate(() => { window.__failMoreRead = false; });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByText(message, { exact: false }).waitFor({ state: 'hidden' });
    await ctx.close();
    console.log(`✓ ${route}: read failure stays visible, retry recovers`);
  }
  for (const budgetMode of ['missing', 'stalled']) {
    const budgetContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await budgetContext.addInitScript(fetchStubSource());
    await budgetContext.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await budgetContext.addInitScript(mode => {
      const base = window.fetch;
      window.__budgetFailure = true;
      window.__expenseReads = 0;
      const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...(Array.isArray(data) ? { 'Content-Range': `0-${Math.max(0, data.length - 1)}/${data.length}` } : {}) } });
      window.fetch = (url, opts) => {
        if (String(url).includes('/rest/v1/expense_budgets')) {
          if (!window.__budgetFailure) return Promise.resolve(json([{ id: 'demo-budget', category: 'products', monthly_limit_cents: 10000 }]));
          const unavailable = () => json({ code: 'PGRST205', message: 'Synthetic missing budget storage' }, 404);
          if (mode === 'stalled') return new Promise(resolve => { window.__releaseBudget = () => resolve(unavailable()); });
          return Promise.resolve(unavailable());
        }
        if (String(url).includes('/rest/v1/expenses')) {
          window.__expenseReads++;
          return Promise.resolve(json([{ id: 'demo-expense', vendor: 'Fictional Supplies', amount_cents: 1899,
            category: 'products', date: new Date().toLocaleDateString('en-CA'), tax_deductible: true }]));
        }
        return base(url, opts);
      };
    }, budgetMode);
    const budgetPage = await budgetContext.newPage(); budgetPage.setDefaultTimeout(15000);
    await budgetPage.goto(`http://127.0.0.1:${server.address().port}/expenses`);
    await budgetPage.getByRole('button', { name: '+ Add', exact: true }).waitFor();
    await budgetPage.getByText('£18.99', { exact: true }).first().waitFor();
    await budgetPage.getByRole('button', { name: 'List', exact: true }).click();
    await budgetPage.getByText('Fictional Supplies', { exact: true }).waitFor();
    await budgetPage.getByRole('button', { name: 'Edit', exact: true }).click();
    assert.equal(await budgetPage.getByPlaceholder('e.g. Sally Beauty').inputValue(), 'Fictional Supplies');
    await budgetPage.getByRole('button', { name: 'Cancel', exact: true }).click();
    await budgetPage.getByRole('button', { name: 'Budgets', exact: true }).click();
    if (budgetMode === 'stalled') {
      await budgetPage.getByText('Loading your budgets…', { exact: true }).waitFor();
      await budgetPage.evaluate(() => window.__releaseBudget());
    }
    await budgetPage.getByText('Budget tracking is unavailable.', { exact: false }).waitFor();
    assert.equal(await budgetPage.getByText('Set Budget', { exact: true }).count(), 0);
    await budgetPage.evaluate(() => { window.__budgetFailure = false; });
    await budgetPage.getByRole('button', { name: 'Retry budgets', exact: true }).click();
    await budgetPage.getByText('Set Budget', { exact: true }).waitFor();
    assert.equal(await budgetPage.evaluate(() => window.__expenseReads), 1);
    await budgetPage.getByText('of £100.00', { exact: true }).waitFor();
    await budgetContext.close();
    console.log(`✓ /expenses: ${budgetMode} budgets do not block expense reads/edits; budget-only retry recovers`);
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(fetchStubSource());
  await ctx.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
  await ctx.addInitScript(() => {
    const base = window.fetch;
    window.fetch = (url, opts) => {
      if (String(url).includes('/api/features/gift-vouchers') && opts?.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Could not create this voucher. Your details are still here.' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
      }
      return base(url, opts);
    };
  });
  const page = await ctx.newPage(); page.setDefaultTimeout(15000);
  await page.goto(`http://127.0.0.1:${server.address().port}/vouchers`);
  await page.getByRole('button', { name: 'Create gift', exact: true }).click();
  await page.getByPlaceholder("Who's buying?").fill('Test buyer');
  await page.getByPlaceholder("Who's it for?").fill('Test recipient');
  await page.getByRole('dialog').getByRole('button', { name: 'Create gift', exact: true }).click();
  await page.getByText('Could not create this voucher.', { exact: false }).waitFor();
  assert.equal(await page.getByPlaceholder("Who's buying?").inputValue(), 'Test buyer');
  assert.equal(await page.getByRole('dialog').getByRole('button', { name: 'Create gift', exact: true }).isEnabled(), true);
  await ctx.close();
  console.log('✓ /vouchers: failed insert preserves form and does not show an active voucher');

  const locationContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await locationContext.addInitScript(fetchStubSource());
  await locationContext.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
  await locationContext.addInitScript(() => {
    const base = window.fetch;
    window.__locationWrites = [];
    window.__rejectLocation = true;
    window.fetch = (url, options) => {
      if (String(url).includes('/rest/v1/beauticians')) return base(url, options).then(async response => new Response(JSON.stringify({ ...await response.json(), subscription_plan: 'florrie_team' }), { headers: { 'Content-Type': 'application/json' } }));
      if (String(url).includes('/rest/v1/locations') && options?.method === 'POST') {
        const body = JSON.parse(options.body);
        window.__locationWrites.push(body);
        return Promise.resolve(new Response(JSON.stringify(window.__rejectLocation
          ? { message: 'Synthetic write failure' }
          : { ...body, id: 'fictional-new-location' }), {
          status: window.__rejectLocation ? 500 : 201, headers: { 'Content-Type': 'application/json' },
        }));
      }
      return base(url, options);
    };
  });
  const locationPage = await locationContext.newPage(); locationPage.setDefaultTimeout(15000);
  await locationPage.goto(`http://127.0.0.1:${server.address().port}/locations`);
  await locationPage.getByRole('button', { name: '+ Add location', exact: true }).click();
  await locationPage.getByLabel('Location name', { exact: true }).fill('Fictional studio');
  await locationPage.getByLabel('Location address', { exact: true }).fill('Demo address');
  await locationPage.getByRole('button', { name: 'Add location', exact: true }).click();
  await locationPage.getByText('Could not save this location. Your details are still here.', { exact: true }).waitFor();
  assert.equal(await locationPage.getByLabel('Location name', { exact: true }).inputValue(), 'Fictional studio');
  assert.equal(await locationPage.getByLabel('Location address', { exact: true }).inputValue(), 'Demo address');
  await locationPage.evaluate(() => { window.__rejectLocation = false; });
  await locationPage.getByRole('button', { name: 'Add location', exact: true }).click();
  await locationPage.getByText('Fictional studio', { exact: true }).waitFor();
  assert.equal(await locationPage.getByLabel('Location name', { exact: true }).count(), 0);
  await locationPage.getByRole('button', { name: 'Locations', exact: true }).click();
  const locationDetails = locationPage.getByRole('button', { name: /Fictional studio/ });
  await locationDetails.focus();
  await locationPage.keyboard.press('Enter');
  assert.equal(await locationDetails.getAttribute('aria-expanded'), 'true');
  await locationPage.getByText('Demo address', { exact: true }).waitFor();
  const locationWrites = await locationPage.evaluate(() => window.__locationWrites);
  assert.equal(locationWrites.length, 2);
  assert.equal(locationWrites[1].status, 'setup');
  assert.ok(locationWrites[1].beautician_id);
  await locationContext.close();
  console.log('✓ /locations: failed save retains input, retry creates a setup record, details open from the keyboard');
  // These bottom sheets used the same layer as the later-painted navigation,
  // which covered Save on a phone. Real clicks must reach the form controls.
  for (const width of [320, 390]) for (const route of ['/promos', '/tags']) {
    const modalContext = await browser.newContext({ viewport: { width, height: 844 } });
    await modalContext.addInitScript(fetchStubSource());
    await modalContext.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await modalContext.addInitScript(() => {
      const base = window.fetch;
      window.__toolSaves = [];
      window.fetch = (url, opts = {}) => {
        const path = String(url);
        if (opts.method === 'POST' && (path.includes('/api/promo-codes') || path.includes('/rest/v1/client_tags'))) {
          window.__toolSaves.push(JSON.parse(opts.body));
          return Promise.resolve(new Response(JSON.stringify({ error: 'Synthetic save blocked', message: 'Synthetic save blocked' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
        }
        return base(url, opts);
      };
    });
    const modalPage = await modalContext.newPage(); modalPage.setDefaultTimeout(10000);
    await modalPage.goto(`http://127.0.0.1:${server.address().port}${route}`);
    if (route === '/promos') {
      await modalPage.getByRole('button', { name: '+', exact: true }).click();
      await modalPage.getByPlaceholder('e.g. SUMMER25').fill('AUDIT20');
      await modalPage.getByRole('button', { name: '£ Fixed', exact: true }).click();
      await modalPage.getByPlaceholder('e.g. 20').fill('20');
      await modalPage.locator('input[type="date"]').nth(1).fill('2099-12-31');
      await modalPage.getByRole('button', { name: 'Create Code', exact: true }).click();
      await modalPage.getByRole('dialog').getByText('Synthetic save blocked', { exact: true }).waitFor();
      assert.equal((await modalPage.evaluate(() => window.__toolSaves))[0].discount_value, 2000);
    } else {
      await modalPage.getByRole('button', { name: 'Add tag', exact: true }).click();
      await modalPage.getByRole('textbox', { name: 'Tag name', exact: true }).fill('Fictional label');
      await modalPage.getByRole('button', { name: 'Save tag', exact: true }).click();
      await modalPage.getByRole('dialog').getByText('Could not save the tag.', { exact: false }).waitFor();
      assert.equal((await modalPage.evaluate(() => window.__toolSaves))[0].name, 'Fictional label');
    }
    assert.equal(await modalPage.getByRole('dialog').count(), 1);
    assert.equal(await modalPage.evaluate(() => window.__toolSaves.length), 1);
    assert.equal(await modalPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await modalContext.close();
    console.log(`✓ ${route} ${width}px: Save receives a real tap above navigation and failure preserves the form`);
  }
} finally { await browser.close(); server.close(); }
