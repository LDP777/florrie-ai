import assert from 'node:assert/strict';

// Fictional seven-day diary. No messages leave the browser in this rehearsal.
export async function checkVisits({ page, brief, dialog, shot, fits }) {
  await page.evaluate(() => {
    const original = window.fetch;
    const json = (body) =>
      Promise.resolve(
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
      );
    const visit = {
      kind: 'check_record',
      patch: 'check_record',
      id: 'near',
      client: 'sample',
      name: 'Mia',
      when: '2026-12-07T11:00',
      service: 'Brow tint',
      within72: true,
      forms: 1,
      canArrange: false,
    };
    const flag = {
      ...visit,
      id: 'flag',
      name: 'Ada',
      client: 'review',
      when: '2026-12-10T14:30',
      kind: 'forms',
      patch: 'ready',
      forms: 0,
      within72: false,
      reviewForm: true,
    };
    const waiting = {
      ...visit,
      id: 'waiting',
      name: 'Lily',
      client: 'form',
      when: '2026-12-08T10:30',
      kind: 'forms',
      patch: 'ready',
      forms: 1,
    };
    window.writes = [];
    window.fetch = (url, opts = {}) => {
      const path = String(url).split('?')[0];
      if (path.endsWith('/brief'))
        return json({ actions: [waiting, visit, flag], missing: [], blocked72: 1 });
      if (path.endsWith('/opportunities')) return json({ enquiries: [], missing: [] });
      if (path.endsWith('/brief/preview')) {
        const { id } = JSON.parse(opts.body).items[0];
        if (window.visitGone)
          return json({
            rows: [
              { id, kind: 'care', client: 'sample', reason: 'This visit has changed. Check the diary.' },
            ],
          });
        const row =
          id === 'near'
            ? {
                ...visit,
                name: 'Mia Bell',
                zone: 'Europe/London',
                tests: [{ id: 'b', name: 'Brow tint' }],
                forms: [{ name: 'Consultation', status: 'pending' }],
                reason: 'Check timing.',
              }
            : id === 'flag'
              ? {
                  ...flag,
                  name: 'Ada Green',
                  forms: [
                    { name: 'Brow consultation', responseId: 'exact', status: 'received', review: true },
                  ],
                  reason: 'Read the answers.',
                }
              : {
                  ...waiting,
                  name: 'Lily Reed',
                  forms: [{ name: 'Brow consultation', status: 'pending' }],
                  purpose: 'form',
                  approval: 'sample',
                  attachment: 'Private link to the form',
                  destination: 'lily@example.invalid',
                  text: 'Hi Lily, could you fill in your form before your visit?',
                };
        return json({ rows: [{ ...row, kind: 'care' }] });
      }
      if (
        opts.method === 'POST' &&
        (path.endsWith('/brief/send') || path.endsWith('/patch-test-records') || path.endsWith('/review'))
      ) {
        if (path.endsWith('/responses/exact/review')) {
          window.writes.push(JSON.parse(opts.body));
          return json({ reviewed: true });
        }
        window.writes.push(path);
        return json({ error: 'Unexpected write' });
      }
      if (path.endsWith('/clients/review'))
        return json({ client: { id: 'review', first_name: 'Ada', last_name: 'Green' } });
      if (path.endsWith('/responses/list'))
        return json({
          templates: [],
          requests: [],
          responses: [
            {
              id: 'older',
              form_name: 'Older form',
              completed_at: '2026-07-02',
              pairs: [{ question: 'Earlier answer', answer: 'Unrelated answer', answered: true }],
            },
            {
              id: 'exact',
              form_name: 'Brow consultation',
              completed_at: '2026-12-06',
              has_signature: true,
              booking_care: {
                review_required: true,
                revision: 3,
                reviewed_at: window.writes.length ? '2026-12-07' : null,
              },
              pairs: [
                {
                  field_id: 'q',
                  question: 'Anything to discuss before your appointment?',
                  answer: 'I’d like to talk about my last patch test.',
                  answered: true,
                },
              ],
            },
          ],
        });
      return original(url, opts);
    };
  });
  const close = () => dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await brief.getByRole('button', { name: 'Refresh today’s brief' }).click();
  await brief.getByText('Check Mia’s patch test').waitFor();
  assert.equal(await brief.getByText('Waiting for Lily’s form').count(), 0);
  await fits();
  await shot('today');
  await brief.getByText('Check Mia’s patch test').click();
  await dialog.getByText('Open appointment', { exact: true }).first().waitFor();
  assert.equal(await dialog.locator('textarea').count(), 0);
  assert.equal(await dialog.getByText(/Draft a test booking link/).count(), 0);
  await shot('short-notice', dialog);
  await close();
  await brief.getByRole('button', { name: 'See all 3' }).click();
  await brief.getByText('Waiting', { exact: true }).waitFor();
  await brief.getByText('Waiting for Lily’s form').click();
  await dialog.getByText('Review reminder').waitFor();
  await shot('waiting', dialog);
  await dialog.getByText('Review reminder').click();
  await dialog.getByText('Send email').waitFor();
  await shot('reminder', dialog);
  await close();
  await page.evaluate(() => {
    window.visitGone = true;
  });
  await brief.getByText('Check Mia’s patch test').click();
  await dialog.getByText(/visit has changed/).waitFor();
  assert.equal(await dialog.getByText(/Add an earlier result|Send email/).count(), 0);
  await close();
  await page.evaluate(() => {
    window.visitGone = false;
  });
  await brief.getByText('Read Ada’s answers').click();
  await page.getByText('I’d like to talk about my last patch test.').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('response'), 'exact');
  assert.equal(await page.getByText('Unrelated answer').count(), 0);
  await page.getByRole('button', { name: 'Mark as reviewed' }).waitFor();
  await fits();
  await shot('answers', page.locator('.care-hub'));
  await page.locator('.client-privacy-toggle:visible').first().click();
  await page.getByText('I’d like to talk about my last patch test.').waitFor({ state: 'detached' });
  assert.equal(await page.getByText('Ada Green').count(), 0);
  await page.locator('.client-privacy-toggle:visible').first().click();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.getByRole('button', { name: 'Mark as reviewed' }).click();
  await page.getByText('Review saved.').waitFor();
  await page.getByRole('button', { name: 'Mark as reviewed' }).waitFor({ state: 'detached' });
  await page.getByText('All client records').click();
  await page.getByText('Older form').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [{ revision: 3 }]);
}
