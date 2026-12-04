import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import http from 'node:http';
import { launch } from './lib/browser.mjs';
import { bundleSupabaseUrl } from './lib/fixtures.mjs';
import { calendarFixtureSource } from './lib/calendar-fixtures.mjs';

// Drive the real built routes; every API call is answered by fictional data.
// No booking, message or payment is sent to a live service.
const dist = new URL('../dist', import.meta.url).pathname;
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  res.setHeader('content-type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' })[extname(file)] || 'application/octet-stream');
  try { res.end(readFileSync(file)); } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await launch();
const screenshots = process.env.CALENDAR_SCREENSHOT_DIR;
if (screenshots) mkdirSync(screenshots, { recursive: true });
const origin = `http://127.0.0.1:${server.address().port}`;
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, timezoneId: 'UTC' });
  await context.addInitScript(calendarFixtureSource(bundleSupabaseUrl(dist), 'overlap') + `
    (() => {
      const base = window.fetch;
      window.calendarFixture = { hold: location.search.includes('hold=1'), fail: location.search.includes('fail=1'), reads: 0, release: [], writes: [] };
      Object.assign(window.calendarFixture, { blocks: [], failBlocks: location.search.includes('fail-blocks=1'), failSave: true, failDelete: true });
      window.fetch = async (input, options = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href);
        const state = window.calendarFixture;
        if (url.pathname === '/api/gap-offers/times') {
          const {date} = JSON.parse(options.body);
          return Response.json({first:date,gaps:[{date,start:'13:00',end:'14:00',duration_minutes:60}]});
        }
        if (url.pathname === '/api/gap-offers/people') return Response.json({people:[],message:'Opening'});
        const method = options.method || 'GET';
        if (['POST', 'PATCH', 'DELETE'].includes(method) && !url.pathname.startsWith('/auth/')) state.writes.push(url.pathname);
        if (url.pathname === '/rest/v1/appointments' && (url.searchParams.get('select') || '').includes('clients(')) {
          state.reads++;
          if (state.hold) await new Promise(resolve => state.release.push(resolve));
          if (state.fail) return new Response(JSON.stringify({ message: 'Synthetic diary outage' }), { status: 503 });
        }
        const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        if (url.pathname === '/api/hours-exceptions' && method === 'POST') {
          if (state.failSave) return json({ error: 'Synthetic block save failure' }, 500);
          state.blocks.push({ id: 'fictional-block', ...JSON.parse(options.body) });
          return json({ exception: state.blocks.at(-1) });
        }
        if (url.pathname === '/api/hours-exceptions/fictional-block' && method === 'DELETE') {
          if (state.failDelete) return json({ error: 'Synthetic block removal failure' }, 500);
          state.blocks = []; return json({ success: true });
        }
        if (url.pathname === '/api/hours-exceptions') return state.failBlocks ? json({}, 503) : json({ exceptions: state.blocks });
        const response = await base(input, options);
        if (url.pathname === '/rest/v1/appointments' && location.search.includes('new-booking=1') && !state.bookingCreated) {
          return new Response(JSON.stringify((await response.json()).filter(row => row.id !== 'a2')), { headers: { 'content-type': 'application/json' } });
        }
        return response;
      };
    })();
  `);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  const view = name => page.getByRole('group', { name: 'Calendar view', exact: true }).getByRole('button', { name, exact: true });
  const open = async search => {
    await page.goto(`${origin}/calendar/week?${search}`);
    await page.addStyleTag({ content: ':root { --safe-top:59px; --shell-top:59px; --safe-bottom:34px; --shell-bottom:180px; }' });
  };
  const waitForView = async name => {
    await page.waitForFunction(label => {
      const group = document.querySelector('[aria-label="Calendar view"]');
      return [...(group?.querySelectorAll('button') || [])].some(button => button.textContent === label && button.getAttribute('aria-pressed') === 'true');
    }, name);
    await page.waitForFunction(() => !document.querySelector('.calendar-day-summary')?.textContent.includes('Loading'));
  };

  await open('date=2026-08-08&appt=a2');
  const sheet = page.getByRole('dialog', { name: 'Booking details' });
  await sheet.waitFor();
  await sheet.getByText('Priya K', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('appt'), false, 'notification instruction is consumed');
  assert.equal(new URL(page.url()).searchParams.get('view'), 'day');
  const box = await sheet.boundingBox();
  assert.ok(box.y >= 59, 'booking sheet clears the status area');
  const focusWithin = await sheet.evaluate(el => el.contains(document.activeElement));
  assert.equal(focusWithin, true, 'dialog owns focus');
  if (screenshots) await page.screenshot({ path: join(screenshots, 'booking-details-393.png') });
  await sheet.getByRole('button', { name: 'Week view', exact: true }).click();
  await sheet.waitFor({ state: 'hidden' });
  await waitForView('Week');
  assert.equal(new URL(page.url()).searchParams.get('view'), 'week');
  await page.locator('.calendar-week-row').filter({ hasText: 'Priya K' }).click();
  await sheet.waitFor();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await waitForView('Week');
  await page.waitForFunction(() => document.activeElement?.classList.contains('calendar-week-row'));
  if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-week-393.png') });
  console.log('✓ Booking notification opens once; Week survives fetch; booking sheet closes to the same week');

  await view('Day').click();
  await waitForView('Day');
  if (screenshots) await page.screenshot({ path: join(screenshots, 'calendar-day-393.png') });
  const launchOffer = page.locator('.gap-launch');
  await launchOffer.scrollIntoViewIfNeeded();
  if (screenshots) await page.screenshot({path:join(screenshots,'offer-button.png')});
  await launchOffer.click();
  const offer = page.getByRole('dialog', {name:'Offer a gap'});
  await offer.getByRole('button',{name:/13:00/}).click();
  await page.getByText(/No one to message right now/).waitFor();
  await page.getByRole('button',{name:'Draft an availability post'}).waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Back'}).click();
  await offer.getByRole('button',{name:'Close'}).click();
  await waitForView('Day');
  await page.getByRole('button', { name: 'Next week', exact: true }).click();
  await waitForView('Day');
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-15');
  await page.reload();
  await waitForView('Day');
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-15');
  await page.getByRole('tab', { name: 'Schedule', exact: true }).click();
  await page.getByRole('heading', { name: 'Your schedule', exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
  await waitForView('Day');
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-15');
  await page.getByRole('tab', { name: 'Today', exact: true }).click();
  await page.getByRole('dialog', { name: 'Morning catch-up' }).getByRole('button', { name: 'Got it' }).click();
  await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
  await waitForView('Day');
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-15');
  console.log('✓ Date and view survive reload, Today and Schedule; no return to the notification date');

  await open('date=2026-08-08&view=week&new-booking=1');
  await page.locator('.calendar-week-row').first().waitFor();
  const readsBefore = await page.evaluate(() => calendarFixture.reads);
  await page.evaluate(() => {
    calendarFixture.bookingCreated = true;
    history.pushState({ key: 'new-booking-notification' }, '', '/calendar/week?date=2026-08-08&appt=a2&new-booking=1');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await sheet.waitFor();
  await sheet.getByText('Priya K', { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => calendarFixture.reads) > readsBefore, 'new notification rereads its already visible date');
  await sheet.getByRole('button', { name: 'Week view', exact: true }).click();
  await waitForView('Week');
  console.log('✓ New booking link on an already-open week refreshes before resolving its appointment');

  await open('date=2026-08-08&appt=missing-booking');
  await page.getByRole('status').filter({ hasText: 'This booking is no longer on this date.' }).waitFor();
  assert.equal(await sheet.count(), 0);
  await view('Week').click();
  await waitForView('Week');
  console.log('✓ Removed or moved notification target explains what happened and leaves the diary usable');

  await open('date=2026-08-08&view=day&appt=a2&hold=1');
  await view('Week').waitFor();
  await page.evaluate(() => {
    [...document.querySelectorAll('[aria-label="Calendar view"] button')].find(button => button.textContent === 'Week').click();
    calendarFixture.hold = false;
    calendarFixture.release.forEach(resolve => resolve());
  });
  await waitForView('Week');
  assert.equal(await sheet.count(), 0, 'late notification load cannot override manual navigation');
  assert.equal(new URL(page.url()).searchParams.has('appt'), false);
  console.log('✓ Switching to Week while a notification is still loading wins over its late response');

  await open('date=2026-08-08&appt=a2&fail=1');
  await page.getByRole('button', { name: /Could not load this week/ }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('appt'), 'a2', 'failed read retains the pending notification for retry');
  await page.evaluate(() => { calendarFixture.fail = false; });
  await page.getByRole('button', { name: /Could not load this week/ }).click();
  await sheet.waitFor();
  await sheet.getByRole('button', { name: 'Back to day', exact: true }).click();
  await waitForView('Day');
  await view('Week').click();
  await waitForView('Week');
  assert.deepEqual(await page.evaluate(() => calendarFixture.writes.filter(path => !path.includes('/push/') && !path.includes('/analytics/'))), []);
  console.log('✓ Notification read failure retries without losing its target; navigation performs no booking writes');

  for (const width of [320, 393, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.locator('.calendar-toolbar').evaluate(el => [...el.children].some(child => child.getBoundingClientRect().right > innerWidth));
    assert.equal(overflow, false, `calendar controls fit at ${width}px`);
    await view('Day').click();
    await waitForView('Day');
    if (screenshots) { await page.waitForTimeout(250); await page.screenshot({ path: join(screenshots, `calendar-day-${width}.png`) }); }
    await view('Week').click();
    await waitForView('Week');
  }
  await page.setViewportSize({ width: 393, height: 852 });
  await open('date=2026-08-08&view=day');
  await waitForView('Day');
  await page.getByLabel('Calendar tools', { exact: true }).click();
  await page.getByRole('button', { name: 'Open full calendar', exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-08');
  await page.getByRole('button', { name: 'Back to diary', exact: true }).click();
  await waitForView('Week');
  assert.equal(new URL(page.url()).searchParams.get('date'), '2026-08-08');
  await page.goto(`${origin}/calendar/full?date=2026-08-08&fail=1`);
  await page.getByRole('alert').filter({ hasText: 'Could not load your diary.' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Print or save PDF', exact: true }).isDisabled(), true);
  await page.evaluate(() => { calendarFixture.fail = false; });
  await page.getByRole('button', { name: 'Retry calendar', exact: true }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  await page.goto(`${origin}/calendar/full?date=2026-08-08&fail-blocks=1`);
  await page.getByRole('alert').filter({ hasText: 'Blocked time could not be loaded.' }).waitFor();
  await page.evaluate(() => { calendarFixture.failBlocks = false; });
  await page.getByRole('button', { name: 'Retry calendar', exact: true }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  console.log('✓ Full calendar preserves the selected date; diary and blocked-time failures explain and retry');

  await open('date=2026-08-08&view=day&fail-blocks=1');
  await page.getByRole('alert').filter({ hasText: 'Blocked time could not be checked.' }).waitFor();
  await page.evaluate(() => { calendarFixture.failBlocks = false; });
  await page.getByRole('button', { name: 'Retry blocked time', exact: true }).click();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  await page.getByLabel('Calendar tools', { exact: true }).click();
  await page.getByRole('button', { name: 'Block time', exact: true }).click();
  await page.getByRole('button', { name: 'Lunch (1hr)', exact: true }).click();
  const note = page.getByPlaceholder('e.g. School pickup, dentist...');
  await note.fill('Fictional test break');
  await page.getByRole('button', { name: 'Block this time', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Synthetic block save failure' }).waitFor();
  assert.equal(await note.inputValue(), 'Fictional test break');
  await page.evaluate(() => { calendarFixture.failSave = false; });
  await page.getByRole('button', { name: 'Block this time', exact: true }).click();
  await page.getByRole('button', { name: /^lunch, /i, exact: false }).click();
  await page.getByRole('button', { name: 'Remove this block', exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Synthetic block removal failure' }).waitFor();
  assert.equal(await page.evaluate(() => calendarFixture.blocks.length), 1);
  await page.evaluate(() => { calendarFixture.failDelete = false; });
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('heading', { name: 'Time block', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => calendarFixture.blocks.length), 0);
  console.log('✓ Block save failure keeps inputs; failed removal keeps the block; both recover on retry');
  assert.deepEqual(errors, []);
  console.log('✓ 320–1280px layouts fit; no uncaught page errors');
  await context.close();
} finally {
  await browser.close();
  server.close();
}
