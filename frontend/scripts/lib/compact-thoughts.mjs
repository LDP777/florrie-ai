import assert from 'node:assert/strict';

// Names and records here are fictional. Route every action to an in-memory response.
export function seedSuggestions() {
  const now = new Date();
  localStorage.setItem(
    'florrie_catchup_' +
      [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ].join('-'),
    '1',
  );
  const base = window.fetch;
  const json = (body) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  window.thoughtCalls = [];
  window.demoThoughts = [
    {
      id: 'lead-1',
      type: 'lead',
      person: '@mia_example',
      icon: 'message',
      priority_band: 0,
      headline: 'Reply to @mia_example',
      action_label: 'Open conversation',
      summary: 'Booking enquiry from @mia_example, received Fri 9:00am. Needs your reply.',
      detail: 'Booking enquiry received Fri 9:00am.',
      consideration:
        'Mia is waiting to hear back about booking. A quick reply between appointments could help her find a time that works.',
      evidence: { label: 'Message received Fri 9:00am', link_to: '/inbox?client=sample' },
      action: { kind: 'thread_draft', client_id: 'sample' },
      link_to: '/inbox?client=sample',
    },
    {
      id: 'patch-near',
      type: 'patch_test',
      person: 'Ada',
      icon: 'shield',
      priority_band: 0,
      headline: 'Check Ada’s patch test',
      time_label: '11am',
      visit: { id: 'near', client: 'ada', reviewForm: false },
      summary: 'Today at 11am. Check for an earlier test result. The consultation form is still outstanding.',
      consideration:
        'Ada is booked at 11am today, so patch-test timing and consultation prep need checking before she arrives. This is the most time-sensitive care item on your list right now.',
      evidence: { label: 'Brow tint today at 11am' },
      action_label: 'Check preparation',
      action: { kind: 'care_day', date: '2026-12-08' },
      link_to: '/calendar/week?date=2026-12-08&appt=near',
    },
    {
      id: 'price-2',
      type: 'set_price',
      person: 'Lily',
      icon: 'tag',
      headline: 'Add a price for Lily',
      time_label: '2pm',
      summary: 'The booking today at 2pm has no price yet.',
      consideration:
        'Adding the price now keeps the total for today up to date and makes checkout quicker after the visit.',
      evidence: { label: 'Booked for today at 2pm' },
      action_label: 'Open booking',
      link_to: '/calendar/week?date=2026-12-08&appt=price',
    },
  ];
  window.fetch = async (input, options = {}) => {
    const url = String(input).split('?')[0],
      body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (options.method === 'POST') window.thoughtCalls.push({ url, body });
    if (url.endsWith('/agents/brief'))
      return json({ activity: {}, learning: {}, permissions: {}, agents: [], insights: [] });
    if (url.endsWith('/florrie-thinks'))
      return json({ cards: window.demoThoughts, checked_at: '2026-12-08T08:15:00Z' });
    if (url.endsWith('/florrie-thinks/prepare')) {
      const card = window.demoThoughts.find((c) => c.id === body.id);
      if (card?.type === 'lead')
        return json({
          ...card,
          kind: 'drafts',
          drafts: window.newDraft ? [{ client_id: 'sample', text: window.newDraft }] : [],
        });
      if (card?.type === 'patch_test')
        return json({ ...card, kind: 'task', task: { intro: 'Review today’s visits.' } });
      return json({ ...card, kind: 'source' });
    }
    if (url.endsWith('/gap-offers/brief/preview'))
      return json({
        rows: [
          {
            id: 'near',
            client: 'ada',
            name: 'Ada Green',
            kind: 'care',
            when: '2026-12-08T11:00',
            service: 'Brow tint',
            patch: 'check_record',
            canArrange: false,
            tests: [{ id: 'b', name: 'Brow tint' }],
            forms: [{ name: 'Consultation', status: 'pending' }],
          },
        ],
      });
    if (url.endsWith('/inbox/thread/sample'))
      return json({
        client: { id: 'sample', first_name: 'Mia', has_email: true },
        messages: [],
        drafts: [],
        default_channel: 'email',
      });
    if (url.endsWith('/inbox/threads')) return json({ threads: [] });
    return base(input, options);
  };
}

export async function checkSuggestions(page, section) {
  const button = (name) => section.getByRole('button', { name });
  const lead = button(/Reply to @mia_example/),
    care = button(/Check Ada’s patch test/),
    price = button(/Add a price for Lily/);
  const eye = page.getByRole('button', { name: 'Hide client details', exact: true });
  const fits = async () =>
    assert(
      await section.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'suggestions must fit the available width',
    );
  await lead.waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.VISUAL_OUTPUT_DIR) await section.screenshot({path:process.env.VISUAL_OUTPUT_DIR+'/compact-'+page.viewportSize().width+'.png'});
  assert.ok(
    (await section.boundingBox()).height < 260,
    'three suggestions should stay compact',
  );
  for (const row of [lead, care, price]) {
    assert.equal(await row.getAttribute('aria-expanded'), 'false');
    assert.ok((await row.boundingBox()).height >= 44);
    assert.ok(await row.evaluate((el) => document.getElementById(el.getAttribute('aria-controls'))?.hidden));
  }
  assert.equal(await button('Open conversation').count(), 0);
  await lead.focus();
  await lead.press('Enter');
  assert.equal(await lead.getAttribute('aria-expanded'), 'true');
  await section.getByText('Booking enquiry received Fri 9:00am.', { exact: true }).waitFor();
  const reason = section.getByText(/Mia is waiting to hear back/);
  assert.equal(await reason.isVisible(), false);
  await section.getByText('Why this came up', { exact: true }).click();
  await reason.waitFor();
  await page.evaluate(() => {
    window.demoThoughts.reverse();
    window.dispatchEvent(new Event('florrie:refresh-counts'));
  });
  await section
    .locator('article')
    .first()
    .getByRole('button', { name: /Add a price for Lily/ })
    .waitFor();
  assert.equal(
    await lead.getAttribute('aria-expanded'),
    'true',
    'refresh follows the same client when the order changes',
  );
  await reason.waitFor();
  await care.click();
  assert.equal(await lead.getAttribute('aria-expanded'), 'false');
  assert.equal(await reason.isVisible(), false);
  assert.equal(
    await page.evaluate(() => window.thoughtCalls.filter((c) => c.url.includes('/florrie-thinks/')).length),
    0,
    'expanding never prepares or confirms an action',
  );
  await button('Check this visit').click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'Has Ada had a patch test?' });
  await sheet.waitFor();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  const visits = await page.evaluate(() =>
    window.thoughtCalls.filter((c) => c.url.includes('/brief/preview')),
  );
  assert.deepEqual(visits[0].body.items, [{ id: 'near', client: 'ada', kind: 'care' }]);
  await section.getByText('Why this came up', { exact: true }).click();
  await button('Plan the whole day').click();
  await section.getByText('Review today’s visits.', { exact: true }).waitFor();
  await button('Close suggestion preview').click();
  await button('Check this visit').waitFor();
  await care.press('Space');
  assert.equal(await care.getAttribute('aria-expanded'), 'false');
  await fits();
  const prior = await page.evaluate(() => {
    const s = document.documentElement.style;
    const old = s.fontSize;
    s.fontSize = '200%';
    return old;
  });
  await care.click();
  await fits();
  await page.evaluate((old) => (document.documentElement.style.fontSize = old), prior);
  await eye.click();
  await section.waitFor({ state: 'detached' });
  assert.equal(
    await page.locator('body').evaluate((el) => el.textContent.includes('@mia_example')),
    false,
    'privacy must remove the text from the DOM',
  );
  await eye.click();
  await lead.waitFor();
  assert.equal(await care.getAttribute('aria-expanded'), 'false');
  if (page.viewportSize().width === 320) {
    await price.click();
    await button('Open booking').click();
    await page.waitForURL(/calendar\/week.*appt=price/);
  } else {
    // A draft may become available between displaying the row and checking the conversation.
    if (page.viewportSize().width === 390)
      await page.evaluate(() => {
        window.newDraft = 'Hi Mia, what time would suit you?';
      });
    await lead.click();
    await button('Open conversation').click();
    await page.waitForURL(/inbox\?client=sample/);
    if (page.viewportSize().width === 390)
      await page.waitForFunction(
        () => document.querySelector('textarea')?.value === 'Hi Mia, what time would suit you?',
      );
  }
  assert.equal(
    await page.evaluate(
      () => window.thoughtCalls.filter((c) => /\/(confirm|send|respond)$/.test(c.url)).length,
    ),
    0,
    'opening a suggestion must not send, dismiss or change a booking',
  );
}
