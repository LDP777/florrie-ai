import assert from 'node:assert/strict';
import { join } from 'node:path';
import { seedSuggestions } from './compact-thoughts.mjs';

// One customer enquiry, one visit, one unpriced booking, one gap and two personal patterns.
// The first four also appear in the older mixed suggestion feed.
function seedFocus() {
  for (const key of Object.keys(localStorage))
    if (key.startsWith('florrie_catchup_')) localStorage.removeItem(key);
  const base = window.fetch;
  const date = '2026-12-08';
  const gap = { date, start: '12:15', end: '13:15', dayLabel: 'Today', duration_minutes: 60 };
  window.demoThoughts[0].action.message_id = 'msg1';
  window.demoThoughts.push(
    { type: 'gap', id: 'gap-1', headline: 'Duplicate gap', slot: { ...gap, start: '12:00' } },
    {
      type: 'personal_rhythm',
      id: 'rest',
      title: 'A regular break',
      summary: 'You kept this half hour free on four recent Tuesdays.',
      action_label: 'Review this time',
      action: { kind: 'protect_time', date, start_time: '12:30', end_time: '13:00' },
    },
    {
      type: 'holiday_habit',
      id: 'holiday',
      title: 'Holiday',
      summary: 'You took the last two off.',
      action_label: 'Review the day',
      action: { kind: 'protect_time', date: '2026-12-25', note: 'Christmas Day' },
    },
  );
  window.focusReads = [];
  window.newDraft = 'Hi Mia, what time would suit you?';
  window.fetch = async (input, options = {}) => {
    const url = new URL(String(input), location.origin),
      path = url.pathname;
    if (path.endsWith('/florrie-thinks')) window.focusReads.push(url.searchParams.get('surface'));
    if (path.endsWith('/gap-offers/brief'))
      return Response.json({
        actions: [
          {
            kind: 'check_record',
            id: 'near',
            client: 'ada',
            name: 'Ada',
            patch: 'check_record',
            service: 'Brow tint',
            when: date + 'T11:00',
            within72: true,
          },
        ],
      });
    if (path.endsWith('/gap-offers/opportunities'))
      return Response.json({
        enquiries: [
          {
            kind: 'enquiry',
            id: 'msg1',
            client: 'sample',
            name: '@mia_example',
            excerpt: 'Could I book on Friday?',
          },
        ],
      });
    if (path.endsWith('/gap-offers/openings'))
      return window.breakOpenings
        ? Response.json({ error: 'unavailable' }, { status: 503 })
        : Response.json({
            openings: [{ kind: 'gap', gap, matches: [], treatment: 'Brow tint', options: 1 }],
          });
    return base(input, options);
  };
}

export async function checkTodayFocus({ browser, origin, seed, width }) {
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    timezoneId: 'Europe/London',
    hasTouch: true,
  });
  try {
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await ctx.addInitScript(
      seed + '\n;(' + seedSuggestions.toString() + ')();\n;(' + seedFocus.toString() + ')();',
    );
    const page = await ctx.newPage(),
      errors = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-08T08:30:00Z'));
    await page.goto(origin + '/today');
    const region = (name) => page.getByRole('region', { name, exact: true });
    const brief = region('Today’s brief'),
      ideas = region('Florrie thinks');
    const tap = (name) => brief.getByRole('button', { name, exact: typeof name === 'string' }).click();
    const shot = async (node, name) => {
      await node.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      assert.ok(await node.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.VISUAL_OUTPUT_DIR)
        await node.screenshot({ path: join(process.env.VISUAL_OUTPUT_DIR, name + '-' + width + '.png') });
    };
    const morning = page.getByRole('dialog', { name: 'Morning catch-up' });
    await morning.getByText('1 appointment needs a check in the next three days.').waitFor();
    await morning.getByRole('button', { name: 'Got it' }).click();
    await ideas.getByText('Take Christmas Day off?').waitFor();
    assert.equal(await ideas.locator('article').count(), 1);
    assert.deepEqual(
      await page.evaluate(() => window.focusReads),
      ['today'],
      'one shared read, including morning',
    );
    assert.equal(await brief.getByText('Check Ada’s patch test').count(), 1);
    await shot(brief, 'today-brief');
    await shot(ideas, 'today-ideas');
    await tap(/Plan all visits on Tue 8 Dec/);
    await brief.getByText('Review today’s visits.').waitFor();
    await tap('Close suggestion preview');
    await tap('Openings');
    await brief.getByText('Keep your usual 12:30–13:00 free?').waitFor();
    assert.equal(await brief.getByText('Duplicate gap').count(), 0);
    await brief.getByRole('button', { name: 'Choose clients' }).waitFor();
    await shot(brief, 'today-options');
    await tap('Salon');
    await brief.getByText('Add a price for Lily').waitFor();
    await tap('Replies');
    await brief.getByText('Could I book on Friday?').waitFor();
    assert.equal(await brief.getByText('Reply to @mia_example').count(), 0);
    await tap('Handled elsewhere');
    await page.evaluate(() => {
      window.demoThoughts = window.demoThoughts.filter((c) => c.id !== 'holiday');
      window.breakOpenings = true;
    });
    await tap('Refresh today’s brief');
    await brief.getByText(/Couldn’t check diary openings/).waitFor();
    await ideas.waitFor({ state: 'detached' });
    assert.equal(await brief.getByRole('button', { name: 'Replies', exact: true }).count(), 0);
    await tap('Show handled enquiries');
    await brief.getByText('Could I book on Friday?').waitFor();
    const eye = page.getByRole('button', { name: 'Hide client details', exact: true });
    await eye.click();
    await brief.waitFor({ state: 'detached' });
    assert.equal(await page.getByText('Could I book on Friday?').count(), 0);
    await eye.click();
    await tap('Replies');
    await tap('Open chat');
    await page.waitForURL(/inbox\?client=sample/);
    await page.waitForFunction(
      () => document.querySelector('textarea')?.value === 'Hi Mia, what time would suit you?',
    );
    assert.equal(
      await page.evaluate(
        () => window.thoughtCalls.filter((c) => /\/(confirm|send|respond)$/.test(c.url)).length,
      ),
      0,
    );
    assert.deepEqual(errors, []);
    console.log('PASS Today separates jobs, plans, replies and ideas at ' + width);
  } finally {
    await ctx.close();
  }
}
