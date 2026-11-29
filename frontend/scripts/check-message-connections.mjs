import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import http from 'node:http';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';
const dist = new URL('../dist', import.meta.url).pathname;
const server = http.createServer((req, res) => {
  let file = join(dist, req.url.split('?')[0]); if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  res.setHeader('content-type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' })[extname(file)] || 'application/octet-stream'); res.end(readFileSync(file));
}).listen(0);
const browser = await launch(), origin = `http://127.0.0.1:${server.address().port}`;
try {
  for (const mode of ['unavailable','available','connected','reconnect','disconnect-failed','status-failed']) {
    const context = await browser.newContext({ viewport: { width: mode === 'connected' ? 320 : 390, height: 844 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(fetchStubSource()); await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await context.addInitScript(mode => {
      const base = window.fetch; window.__emailWrites = [];
      let c = ['connected','reconnect','disconnect-failed'].includes(mode) ? { email: 'long-business-address@example.test', provider: 'microsoft', status: mode === 'reconnect' ? 'reconnect' : 'connected', ai_drafts: false, client_emails_only: true, last_synced_at: null } : null;
      window.fetch = async (input, options = {}) => {
        const url = String(input), path = url.split('/api/email/')[1];
        if (!path) return base(input, options);
        if (path === 'salon/status') return Response.json({ available: false });
        if (path === 'status') return Response.json(mode === 'status-failed' ? { error: 'Connection unavailable. Try again.' } : { providers: [{ id: 'google', available: mode !== 'unavailable' }, { id: 'microsoft', available: mode !== 'unavailable' }], connection: c }, { status: mode === 'status-failed' ? 503 : 200 });
        window.__emailWrites.push({ path, body: JSON.parse(options.body || '{}') });
        if (path === 'start') return Response.json({ error: 'Sign-in could not start. Try again.' }, { status: 503 });
        if (path === 'disconnect') { if (mode === 'disconnect-failed') return Response.json({ error: 'Disconnect not confirmed. Try again.' }, { status: 503 }); c = null; return Response.json({ disconnected: true }); }
        if (path === 'check') { c.last_synced_at = new Date().toISOString(); return Response.json({ imported: 1, more: false }); }
        if (path === 'preferences') { c = { ...c, ...JSON.parse(options.body) }; return Response.json({ saved: true }); }
        return Response.json({});
      };
    }, mode);
    const page = await context.newPage(); await page.goto(`${origin}/connections`);
    await page.getByRole('heading', { name: 'Your messages, together' }).waitFor();
    if (['unavailable','available'].includes(mode)) await page.locator('summary').filter({hasText:'Use your existing business email'}).click();
    if (mode === 'status-failed') await page.getByRole('alert').filter({ hasText: 'Connection unavailable' }).waitFor();
    else if (mode === 'unavailable') { await page.getByText('Email sign-in is awaiting provider setup and approval.', { exact: false }).waitFor(); assert.equal(await page.getByRole('button', { name: 'Connect Gmail', exact: true }).isEnabled(), false); }
    else if (['available','reconnect'].includes(mode)) {
      await page.getByRole('button', { name: mode === 'available' ? 'Connect Gmail' : 'Reconnect Outlook / Hotmail', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Sign-in could not start' }).waitFor();
      assert.equal((await page.evaluate(() => window.__emailWrites))[0].body.ai_drafts, false);
    } else {
      await page.getByRole('button', { name: 'Check inbox now', exact: true }).click(); await page.getByRole('status').filter({ hasText: '1 new email added' }).waitFor();
      await page.getByLabel('Let Florrie prepare draft replies', { exact: false }).check(); await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
      await page.getByRole('status').filter({ hasText: 'preferences saved' }).waitFor();
      if (mode === 'connected' && process.env.CONNECTIONS_SCREENSHOT) await page.screenshot({ path: process.env.CONNECTIONS_SCREENSHOT, fullPage: true });
      await page.getByRole('button', { name: 'Disconnect email', exact: true }).click();
      assert.equal((await page.evaluate(() => window.__emailWrites.filter(w => w.path === 'disconnect'))).length, 0, 'first click only opens confirmation');
      await page.getByRole('button', { name: 'Disconnect email', exact: true }).click();
      if (mode === 'disconnect-failed') { await page.getByRole('alert').filter({ hasText: 'Disconnect not confirmed' }).waitFor(); assert.equal(await page.getByText('long-business-address@example.test', { exact: true }).count(), 1); }
      else await page.getByRole('status').filter({ hasText: 'Email disconnected' }).waitFor();
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, mode + ' fits the screen');
    assert.equal(await page.getByText('Something went wrong', { exact: true }).count(), 0);
    console.log('PASS message connections: ' + mode); await context.close();
  }
  for (const mode of ['verified', 'reconnect', 'partial', 'failed', 'malformed', 'unconnected', 'unsubscribed', 'repair-failed', 'new-profile', 'wa-start']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(fetchStubSource()); await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await context.addInitScript(mode => {
      const base = window.fetch; window.__socialWrites = [];
      const profile = {id:'b1',first_name:'Demo',business_name:'Demo salon',owner_access_approved:true,onboarding_completed_at:'2026-01-01',trial_ends_at:'2099-01-01'};
      let profileCreated = false;
      window.fetch = async (input, options = {}) => {
        const url = String(input);
        if (mode==='new-profile' && url.includes('/rest/v1/beauticians')) return Response.json(profileCreated ? {...profile,auth_id:'b1'} : null);
        if (mode==='new-profile' && url.includes('/api/auth/ensure-profile')) {profileCreated=true;return Response.json({beautician:profile});}
        if (options.method && options.method !== 'GET') window.__socialWrites.push(url);
        if (url.includes('/api/instagram/status')) return Response.json(mode === 'malformed' ? {} : { connected: !['unconnected','new-profile','wa-start'].includes(mode), token_valid: mode === 'reconnect' ? false : true, needs_reconnect: mode === 'reconnect', webhook_subscribed: ['partial', 'repair-failed'].includes(mode) ? null : mode !== 'unsubscribed', account_id: 'ig-fictional', page_name: 'fictional_salon' }, { status: mode === 'failed' ? 503 : 200 });
        if (url.includes('/api/instagram/message-setup')) return Response.json(mode === 'repair-failed' ? {error:'Try again shortly'} : {webhook_subscribed:true,account_id:'ig-fictional'}, {status:mode==='repair-failed'?503:200});
        if (url.includes('/api/setup/channel-proof')) return Response.json({received:true});
        if (url.includes('/api/instagram/connect-check')) return Response.json({signup:{available:!['unconnected','new-profile'].includes(mode),status:['unconnected','new-profile'].includes(mode)?'approval_pending':'available',message:'Connections for new salons are awaiting Meta approval. You can finish the rest of your setup.'}});
        if (url.includes('/api/notifications/sms/config')) return Response.json({provider:{available:false,status:'approval_pending',message:'SMS is awaiting sender approval. There is nothing you need to connect.'}});
        if (url.includes('/api/whatsapp/status')) return Response.json({ connected: mode !== 'wa-start' });
        if (url.includes('/api/whatsapp/embedded/availability')) return Response.json({ available: true, business_app_available: false });
        if (url.includes('/api/whatsapp/embedded/start')) return Response.json({error:'Setup is temporarily unavailable. Try again.'},{status:503});
        if (url.includes('/api/email/status')) return Response.json({ error: 'Email unavailable' }, { status: 503 });
        return base(input, options);
      };
    }, mode);
    const page = await context.newPage(); await page.goto(`${origin}/connections`);
    const ig = page.getByRole('region', { name: 'Instagram connection', exact: true });
    const wa = page.getByRole('region', { name: 'WhatsApp connection', exact: true });
    const label = { verified: 'Access verified', reconnect: 'Reconnect needed', partial: 'Account connected', unsubscribed: 'Account connected', 'repair-failed': 'Account connected', failed: 'Couldn’t check', malformed: 'Couldn’t check', unconnected: 'Not connected', 'new-profile': 'Not connected', 'wa-start':'Not connected' }[mode];
    await ig.getByText(label, { exact: true }).waitFor(); await wa.getByText(mode==='wa-start'?'Not connected':'Connection saved', { exact: true }).waitFor();
    if (mode === 'verified') await ig.getByRole('link', { name: 'Open Inbox', exact: false }).waitFor();
    else if (!['partial', 'unsubscribed', 'repair-failed'].includes(mode)) assert.equal(await ig.getByRole('button', { name: /Instagram$|Awaiting Meta approval/ }).isEnabled(), !['failed', 'malformed', 'unconnected', 'new-profile'].includes(mode));
    if (mode === 'unconnected') await ig.getByText('Connections for new salons are awaiting Meta approval.', { exact: false }).waitFor();
    await page.getByRole('region',{name:'SMS reminders',exact:true}).getByText('Approval in progress',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__socialWrites), [], 'Connection checks never change reply settings or send');
    if(mode==='wa-start'){
      await wa.getByRole('button',{name:'Connect WhatsApp',exact:true}).click();
      await wa.getByText('This option isn’t ready yet.',{exact:false}).waitFor();
      assert.equal(await wa.getByRole('button',{name:'Continue with Meta',exact:true}).count(),0);
      await wa.getByLabel('A separate business number',{exact:true}).check();
      await wa.getByRole('button',{name:'Continue with Meta',exact:true}).click();
      await wa.getByRole('alert').filter({hasText:'Setup is temporarily unavailable'}).waitFor();
      assert.equal(await wa.getByRole('button',{name:'Continue with Meta',exact:true}).isEnabled(),true);
      assert.match(page.url(),/\/connections$/,'number selection stays in the connection screen');
      assert.equal((await page.evaluate(()=>window.__socialWrites)).length,1);
    }
    if (['partial','unsubscribed','repair-failed'].includes(mode)) {
      assert.equal(await ig.getByRole('button', {name:'Reconnect Instagram',exact:true}).count(),0);
      await ig.getByRole('button',{name:'Finish message setup',exact:true}).click();
      if(mode==='repair-failed') await page.getByRole('alert').filter({hasText:'Try again shortly'}).waitFor();
      else {
        await ig.getByText('Access verified',{exact:true}).waitFor();
        await ig.getByRole('button',{name:'Start Instagram check',exact:true}).click();
        await ig.getByRole('button',{name:'Check it arrived',exact:true}).click();
        await ig.getByText('Test enquiry received',{exact:true}).waitFor();
      }
      assert.equal((await page.evaluate(()=>window.__socialWrites)).length,1,'only the requested subscription repair writes');
    }

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (mode === 'verified' && process.env.CONNECTIONS_SCREENSHOT) await page.screenshot({ path: process.env.CONNECTIONS_SCREENSHOT, fullPage: true });
    console.log('PASS social connections: ' + mode); await context.close();
  }
} finally { await browser.close(); server.close(); }
