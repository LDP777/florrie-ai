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
  for (const width of [320, 390, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const origin = `http://127.0.0.1:${server.address().port}`;
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(fetchStubSource());
    await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await context.addInitScript(() => {
      const base = window.fetch;
      const client = { first_name: 'Alexandra', last_name: 'Sample-Worthington' };
      const treatments = { name: 'Lash lift and tint' };
      const now = new Date().toISOString();
      window.fetch = (input, options) => {
        const path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
        if (path === '/rest/v1/appointments') return Promise.resolve(Response.json([
          {id:'demo', clients:client, treatments, starts_at:now, status:'no_show', price_cents:3000},
        ]));
        if (path === '/api/features/waitlist') return Promise.resolve(Response.json({waitlist:[
          {id:'demo', clients:client, treatments, priority:'vip', status:'waiting', created_at:now},
        ]}));
        if (path === '/api/appointments/deposits') return Promise.resolve(Response.json({deposits:[
          {id:'demo', client:'Alexandra Sample-Worthington', amount:1200, treatment:treatments.name, status:'held', takenDate:now},
        ]}));
        return base(input, options);
      };
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const checkWidth = async () => assert.ok(await page.evaluate(() => {
      const frame = document.getElementById('app-scroll');
      return frame.scrollWidth <= frame.clientWidth + 1;
    }), `Content fits at ${width}px`);
    await page.goto(origin + '/cancellations');
    const diary = page.getByRole('button', {name:'Open diary'});
    await diary.waitFor();
    await checkWidth();
    assert.ok(await diary.evaluate(el => el.getBoundingClientRect().bottom < innerHeight - 110), 'First record action clears navigation');
    if (width === 390 && process.env.BOOKING_TOOL_SHOTS) await page.screenshot({path:join(process.env.BOOKING_TOOL_SHOTS,'cancellations.png')});
    await page.getByLabel('Reporting period').selectOption('7d');
    await page.getByLabel('Cancellation type').selectOption('unpaid');
    await page.getByText('No cancellations for this filter.').waitFor();
    await page.getByRole('button',{name:'Insights',exact:true}).click();
    await page.getByText('No-show booking value',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Log',exact:true}).click();
    await page.getByLabel('Cancellation type').selectOption('no-show');
    await diary.click();
    assert.equal(new URL(page.url()).searchParams.get('appt'), 'demo');
    for (const route of ['deposits','waitlist-pro']) {
      await page.goto(origin + '/' + route);
      const trigger = page.locator('.booking-record-trigger');
      await trigger.waitFor();
      await checkWidth();
      if (width === 390 && process.env.BOOKING_TOOL_SHOTS) await page.screenshot({path:join(process.env.BOOKING_TOOL_SHOTS,route+'.png')});
      await trigger.focus();
      await page.keyboard.press('Enter');
      assert.equal(await trigger.getAttribute('aria-expanded'),'true');
      await page.keyboard.press('Space');
      assert.equal(await trigger.getAttribute('aria-expanded'),'false');
    }
    assert.deepEqual(errors, []);
    console.log('Passed cancellation filters, diary link and keyboard disclosures at', width);
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
