// Exercise the built app with fictional records. No external traffic or deliveries.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import http from 'node:http';
import { checkVisits } from './lib/brief-visits.mjs';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';
const dist = new URL('../dist', import.meta.url).pathname;
const server = http
  .createServer((req, res) => {
    let file = join(dist, (req.url || '/').split('?')[0]);
    if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
    res.setHeader(
      'content-type',
      { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }[
        extname(file)
      ] || 'application/octet-stream',
    );
    try {
      res.end(readFileSync(file));
    } catch {
      res.statusCode = 404;
      res.end();
    }
  })
  .listen(0);
const webkit = process.env.BRIEF_WEBKIT === '1';
const browser = webkit ? await (await import('@playwright/test')).webkit.launch() : await launch();
const origin = 'http://127.0.0.1:' + server.address().port;
try {
  for (const width of [320, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, isMobile:webkit,hasTouch:webkit, deviceScaleFactor:process.env.VISUAL_OUTPUT_DIR?2:1, reducedMotion: 'reduce' });
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await ctx.addInitScript(
      fetchStubSource() +
        '\n' +
        sessionSeedSource(bundleSupabaseUrl(dist)) +
        '\n;(' +
        function () {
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
          window.calls = [];
          const push = history.pushState.bind(history);
          history.pushState = (state, ...args) => {
            if (state?.usr?.bookClient) window.lastBooking = state.usr.bookClient;
            return push(state, ...args);
          };
          if (location.pathname.startsWith('/book/')) {
            const key = Object.keys(localStorage).find(
              (k) => k.startsWith('sb-') && k.endsWith('-auth-token'),
            );
            const session = JSON.parse(localStorage.getItem(key));
            session.user.email_confirmed_at = new Date().toISOString();
            localStorage.clear();
            localStorage.setItem('florrie-booking-auth', JSON.stringify(session));
          }
          const gap = {
            date: '2027-01-08',
            dayLabel: 'Fri 8 Jan',
            start: '11:00',
            end: '12:15',
            manual: false,
          };
          const next = {
            when: '2027-01-09T12:00',
            id: 'visit',
            status: 'confirmed',
            payment: 'Deposit recorded',
            treatment: 'Brows',
          };
          let linked = false,
            tagged = false;
          window.fetch = async (input, opts = {}) => {
            const path = new URL(input.url || input, location.href).pathname;
            const result = (val, status = 200) => Response.json(val, { status });
            if (!path.includes('/api/')) return base(input, opts);
            window.calls.push([path, opts.body]);
            if (path.endsWith('/post-open')) return result({});
            if (path.endsWith('/link-profile')) return result({ requested: !!opts.headers.Authorization });
            if(path.endsWith('/opportunities'))return result({
              enquiries:[{kind:'enquiry',id:'question',client:'social',name:'@example',excerpt:'Thursday at 4 please'}],
              trend:{kind:'trend',current:11,previous:8,month:'December',previousMonth:'November',days:6,changes:[{name:'Brow tint',current:5,previous:2}]}
            });
            if(path.endsWith('/brief/preview'))return result({rows:JSON.parse(opts.body).items.map(t=>({
              ...t,name:t.client==='social'?'@example':t.id==='visit'?'Grace':'Alex',when:t.kind==='care'?next.when:null,
              destination:t.kind==='care'?'example@example.invalid':'@example',approval:'fixture',text:'A private draft',
              ...(t.kind==='care'?{service:'Brow tint',zone:'Europe/London',forms:[{name:'Brow consultation',status:'pending'}]}:{}),
              ...(t.id==='visit'&&!window.recorded?{patch:'needed',canArrange:true,tests:[{id:'b',name:'Brows'}],purpose:'patch',attachment:'Private link to arrange a test'}:{purpose:t.kind==='care'?'form':'reply'})
            }))});
            if(path.endsWith('/patch-test-records')){window.recorded=true;return result({});}
            if(path.endsWith('/brief/send'))return result({status:'accepted',detail:'Accepted by provider'});
            if (path.endsWith('/gap-offers/brief'))
              return result({
                blocked72: 1,
                missing: [],
                actions: [
                  {
                    name: 'Grace',
                    client: 'customer',
                    kind: 'check_record', patch:'check_record', service:'Brow tint',
                    id: 'visit',
                    when: next.when,
                    canArrange: true,
                    forms: 1,
                  },
                  {kind:'forms',name:'Alex',client:'second',id:'other',when:next.when,forms:1,patch:'ready'},
                  { kind: 'link', thread: 'social' },
                  { kind: 'receipts', count: 1 },
                ],
              });
            if (path.endsWith('/gap-offers/openings'))
              return window.unavailable
                ? result({}, 503)
                : result({
                    openings: [
                      { kind: 'gap', gap, matches: [{ name: 'Holly', reason: 'On the waitlist for brows' }] },
                    ],
                  });
            if (path.endsWith('/gap-offers/receipts/history')) {
              const params = new URL(input.url || input, location.href).searchParams;
              if (params.get('group') === 'deleted') return result({
                total: 1, pageSize: 10,
                receipts: [{ reference:'deleted1', received:'2026-11-30', issue:'deleted', pence:900, visit_day:'2026-12-04' }],
              });
              const older = params.get('offset') === '10';
              if (older && window.failHistory) return result({},503);
              return result({
                total: 11, pageSize: 10,
                receipts: older ? [{ reference:'older123', received:'2025-05-14', issue:'unlinked', pence:1900 }]
                  : Array.from({length:10},(_,i)=>({reference:'example'+i,received:'2026-12-31',issue:'unlinked',pence:900})),
              });
            }
            if (path.endsWith('/gap-offers/people'))
              return result({
                people: [
                  { id: 'candidate', name: 'Holly', reason: 'On the waitlist for brows', channel: 'email' },
                ],
                message: 'A time is free.',
              });
            if (path.includes('/inbox/thread/')) {
              const id = path.split('/').pop(),
                ig = id === 'social';
              return result({
                client: { id, first_name: 'Grace', has_instagram: ig, has_email: !ig },
                meta: { visits: 2 },
                default_channel: ig ? 'instagram' : 'email',
                drafts: [],
                messages: [
                  {
                    id: 'incoming',
                    direction: 'inbound',
                    body: 'I saw your post',
                    created_at: new Date().toISOString(),
                    channel: ig ? 'instagram' : 'email',
                  },
                ],
              });
            }
            if (path.endsWith('/patch-draft/visit'))
              return result({ text: 'Check this fictional patch link ?book=patch' });
            if (path.endsWith('/salon-links/social') && window.linkFailure)
              return result({ error: 'Offline' }, 503);
            if (path.endsWith('/salon-links/social'))
              return result({
                link: linked
                  ? {
                      state: 'linked',
                      name: 'Grace Verified',
                      client: 'customer',
                      next: window.noNext ? null : next,
                    }
                  : {
                      id: 'request',
                      state: 'review',
                      name: 'Grace',
                      email: 'fiction@example.test',
                      client: 'customer',
                    },
              });
            if (path.endsWith('/social/decision')) {
              linked = true;
              return result({ ok: true });
            }
            if (path.endsWith('/sources'))
              return result({ posts: [{ id: 'post', title: 'Our lash post', tagged }] });
            if (path.endsWith('/social/source')) {
              tagged = true;
              return result({ ok: true });
            }
            return base(input, opts);
          };
        }.toString() +
        ')()',
    );
    const page = await ctx.newPage(),
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(6500);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const brief = page.getByRole('region', { name: 'Today’s brief' });
    const go = async (path) => page.goto(origin + path);
    const fits = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const shot = async (label, locator = brief) => {
      await locator.evaluate((n) => n.scrollIntoView({ block: 'center', behavior: 'instant' }));
      if (process.env.VISUAL_OUTPUT_DIR)
        await locator.screenshot({ path: join(process.env.VISUAL_OUTPUT_DIR, label + '-' + width + '.png') });
    };
    await go('/today');
    await brief.getByText('Check Grace’s patch test').waitFor();
    if(webkit){
      await checkVisits({page,brief,dialog:page.getByRole('dialog'),shot,fits});
      assert.deepEqual(errors,[]);
      await ctx.close();
      console.log('WebKit visit checks passed at '+width+'px');
      continue;
    }
    await fits();
    await shot('brief');
    const dialog=page.getByRole('dialog');
    await brief.getByRole('button',{name:/Check Grace’s patch test/}).click();
    await dialog.getByText('Has Grace had a patch test?').waitFor();
    assert.equal(await dialog.getByRole('button',{name:'Send email'}).count(),0);
    await shot('visit',dialog);
    await dialog.getByText('Ask Grace by email').click();
    await dialog.getByText(/Private link to arrange a test/).waitFor();
    await dialog.locator('textarea').fill('Keep my draft');
    await dialog.getByRole('button',{name:'Back',exact:true}).click();
    assert.equal(await dialog.getByRole('button',{name:'Send email'}).count(),0);
    await dialog.getByText('Ask Grace by email').click();
    assert.equal(await dialog.locator('textarea').inputValue(),'Keep my draft');
    await dialog.getByRole('button',{name:'Back',exact:true}).click();
    await dialog.getByText('Add an earlier result').click();
    await dialog.locator('[name="test_date"]').fill('2026-01-10');
    await dialog.getByRole('checkbox').check();
    await dialog.getByText('Save and check again').click();
    await dialog.getByText(/Record saved/).waitFor();
    const evidence=await page.evaluate(()=>JSON.parse(calls.find(c=>c[0].endsWith('/patch-test-records'))[1]));
    assert.equal(evidence.result,'');
    assert.equal(evidence.brief_visit.id,'visit');
    assert.equal(await page.evaluate(()=>calls.some(c=>c[0].endsWith('/brief/send'))),false);
    await dialog.getByText('Review reminder').click();
    await dialog.locator('textarea').fill('Checked the record. Here is your form.');
    await dialog.getByRole('button',{name:'Send email'}).click();
    await dialog.getByText('Accepted by provider').waitFor();
    const single=await page.evaluate(()=>calls.filter(c=>c[0].endsWith('/brief/send')).map(c=>JSON.parse(c[1])));
    assert.deepEqual(single,[{id:'visit',client:'customer',kind:'care',text:'Checked the record. Here is your form.',approval:'fixture'}]);
    await dialog.getByLabel('Close',{exact:true}).click();
    await brief.getByRole('button',{name:/See all 3/}).click();
    await brief.getByRole('button',{name:/Review visits together/}).click();
    assert.equal(await dialog.getByRole('button',{name:'Send separately (0)'}).isEnabled(),false);
    await dialog.locator('summary').filter({hasText:'Alex'}).click();
    await dialog.getByRole('checkbox',{name:'Send to Alex'}).check();
    await dialog.locator('textarea').last().fill('Only this edited reminder');
    await shot('review',dialog);
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await dialog.getByRole('button',{name:'Send separately (1)'}).click();
    await dialog.getByText(/1 of 1 accepted/).waitFor();
    const sends=await page.evaluate(()=>calls.filter(c=>c[0].endsWith('/brief/send')).map(c=>JSON.parse(c[1])));
    assert.deepEqual(sends,[...single,{id:'other',client:'second',kind:'care',text:'Only this edited reminder',approval:'fixture'}]);
    await dialog.getByLabel('Close',{exact:true}).click();
    await brief.getByRole('button',{name:'Replies',exact:true}).click();
    await button('Review reply').click();
    await dialog.getByText('Send Instagram reply').waitFor();
    await shot('reply',dialog);
    await dialog.getByLabel('Close',{exact:true}).click();
    await button('Handled elsewhere').click();
    await button('Show handled enquiries').click();
    await button('Review reply').waitFor();
    await page.locator('.client-privacy-toggle:visible').first().click();
    await brief.waitFor({ state: 'detached' });
    await page.locator('.client-privacy-toggle:visible').first().click();
    await brief.getByRole('button', { name: /Openings/ }).click();
    await brief.getByText(/Holly/).waitFor();
    await shot('opening');
    await button('Choose clients').click();
    await page.locator('.gap-flow').getByText('Holly').waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(calls.find((c) => c[0].endsWith('/people'))[1])), {
      date: '2027-01-08',
      start_time: '11:00',
      end_time: '12:15',
    });
    await go('/today');
    await brief.getByRole('button',{name:/Check Grace’s patch test/}).click();
    await dialog.getByText('Visit details').click();
    await button('Draft a test booking link').click();
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('textarea,input')).some((e) => e.value.includes('?book=patch')),
    );
    assert.ok(!(await page.evaluate(() => calls.some((c) => c[0].endsWith('/send')))));
    await go('/today');
    await brief.getByRole('button', { name: /See all 3/ }).click();
    await brief.getByRole('button',{name:/Compare profiles/}).click();
    await button('Approve match').click();
    await page.getByRole('link', { name: /Deposit recorded/ }).waitFor();
    assert.match(
      await page.getByRole('link', { name: /Deposit recorded/ }).getAttribute('href'),
      /calendar\/week.*appt=visit/,
    );
    await page.locator('.cc-body select').first().selectOption('post');
    await button('Count this enquiry').click();
    await button('Remove enquiry from Results').waitFor();
    await fits();
    assert.deepEqual(
      await page.evaluate(() => JSON.parse(calls.find((c) => c[0].endsWith('/social/source'))[1])),
      { campaign: 'post', message: 'incoming', remove: false },
    );
    await page.getByRole('button', { name: 'Links to client records and post enquiries' }).click();
    await page.evaluate(() => {
      window.linkFailure = true;
    });
    await button('Book her in').click();
    await page.getByText(/Couldn’t check the booking record/).waitFor();
    assert.equal(await page.evaluate(() => window.lastBooking), undefined);
    await page.evaluate((noNext) => {
      window.linkFailure = false;
      window.noNext = noNext;
    }, width === 320);
    await button('Book her in').click();
    if (width === 390) {
      await button('Book another visit').waitFor();
      assert.equal(await page.evaluate(() => window.lastBooking), undefined);
      await button('Book another visit').click();
    }
    await page.waitForFunction(() => window.lastBooking);
    assert.deepEqual(await page.evaluate(() => window.lastBooking), {
      id: 'customer',
      name: 'Grace Verified',
    });
    await go('/today');
    await brief.getByRole('button', { name: /Salon/ }).click();
    await brief.getByText('Compare monthly visits').click();
    await brief.getByText('2 → 5').waitFor();
    await shot('trend');
    assert.equal(await brief.getByRole('button',{name:/See all 2/}).count(),0,'a comparison is not a second job');
    await button('Check receipts').click();
    await page.getByText('Stripe reference ending example1',{exact:true}).waitFor();
    await page.getByText('Payments for deleted bookings (1)').click();
    await page.getByText('Original visit · 4 Dec 2026').waitFor();
    await page.locator('.client-privacy-toggle:visible').first().click();
    await page.getByText('Stripe reference ending deleted1').waitFor({state:'detached'});
    await page.locator('.client-privacy-toggle:visible').first().click();
    await page.evaluate(()=>{ window.failHistory=true; });
    await button('Older').click();
    await page.getByText(/Couldn’t check card receipts/).waitFor();
    await page.evaluate(()=>{ window.failHistory=false; });
    await button('Try again').click();
    await page.getByText('Stripe reference ending older123').waitFor();
    await page.getByText(/14 May 2025/).waitFor();
    await fits();
    await button('Newer').click();
    await page.getByText('Stripe reference ending example1',{exact:true}).waitFor();
    await go('/today');
    await page.evaluate(() => {
      window.unavailable = true;
    });
    await button('Refresh today’s brief').click();
    await brief.getByText(/Couldn’t check diary openings/).waitFor();
    await brief.getByText('Check Grace’s patch test').waitFor();
    await page.evaluate(()=>{window.unavailable=false;});
    await checkVisits({page,brief,dialog,shot,fits});
    await go('/book/ellindigo?fl_content=' + 'a'.repeat(32) + '#fl_link=' + 'b'.repeat(64));
    const choice = page.getByRole('checkbox', { name: /Link my Instagram chat/ });
    await choice.waitFor();
    assert.equal(await choice.isChecked(), false);
    assert.equal(await page.evaluate(() => calls.filter((c) => c[0].endsWith('/post-open')).length), 1);
    assert.equal(await page.evaluate(() => calls.filter((c) => c[0].endsWith('/link-profile')).length), 0);
    await choice.check();
    await button('Already a client? Request the link now').click();
    await page.getByText('Request sent. Your artist will check the match.').waitFor();
    assert.deepEqual(
      await page.evaluate(() => JSON.parse(calls.find((c) => c[0].endsWith('/link-profile'))[1])),
      { invite: 'b'.repeat(64) },
    );
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log(
      'Passed at ' +
        width +
        'px: privacy, care draft, gap selection, profile approval, booking link, enquiry attribution, receipt checks and partial failure.',
    );
  }
} finally {
  await browser.close();
  server.close();
}
