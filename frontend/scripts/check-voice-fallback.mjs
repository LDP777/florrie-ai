// Real production bundle, fictional salon. No device input or external requests.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { bundleSupabaseUrl, fetchStubSource, sessionSeedSource } from './lib/fixtures.mjs';

const dist = new URL('../dist', import.meta.url).pathname;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  let file = join(dist, path);
  if (!extname(file) || !existsSync(file)) file = join(dist, 'index.html');
  res.setHeader('Content-Type', ({ '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml', '.json':'application/json' })[extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

async function exercise(browser, mode) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await ctx.addInitScript(fetchStubSource());
  await ctx.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
  await ctx.addInitScript(mode => {
    localStorage.setItem('florrie_voice_enabled', '1');
    const t = window.probe = { commands: [], captures: 0, starts: 0, stops: 0, aborts: 0 };
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { ++t.captures; throw Error('Unexpected raw recording'); };
    const Recognition = class {
      constructor() { if (mode === 'constructor') throw Error('Unsupported'); }
      start() {
        if (mode === 'start') throw Error('Unavailable');
        t.active = this;
        ++t.starts;
        this.onstart?.();
        if (mode === 'denied') this.onerror({ error: 'not-allowed' });
      }
      stop() { ++t.stops; }
      abort() { ++t.aborts; }
    };
    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
      Object.defineProperty(window, name, { value: ['missing', 'declined'].includes(mode) ? undefined : Recognition, configurable: true });
    }
    t.finish = (...words) => {
      const rec = t.active;
      rec.onresult?.({ resultIndex: 0, results: words.map(transcript => Object.assign([{ transcript }], { isFinal: true })) });
      rec.onend?.();
      rec.onend?.();
    };
    const fetch = window.fetch;
    window.fetch = (input, options = {}) => {
      if (mode === 'declined' && String(input).includes('/api/auth/ai-permission')) {
        return Promise.resolve(Response.json({ permission: { granted: false, decided: true, provider: 'Anthropic', version: 'anthropic-2026-11-29' } }));
      }
      if (String(input).includes('/api/voice/command') && options.method === 'POST') {
        t.commands.push(JSON.parse(options.body));
        return Promise.resolve(new Response(JSON.stringify({ reply: 'Fictional reply' }), { headers: { 'Content-Type': 'application/json' } }));
      }
      return fetch(input, options);
    };
  }, mode);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/more');
    const button = name => page.getByRole('button', { name, exact: true });
    const mic = button(['missing', 'declined'].includes(mode) ? 'Type or dictate a request' : 'Tap to speak, hold to dictate');
    const commands = () => page.evaluate(() => probe.commands);
    await mic.waitFor();
    if (mode === 'working') {
      await mic.tap();
      await page.waitForFunction(() => probe.starts === 1);
      await page.evaluate(() => probe.finish('Check today'));
      await page.getByRole('dialog', { name: 'Voice result' }).waitFor();
      await button('Dismiss').click();
      await mic.click({ delay: 500 });
      await page.waitForFunction(() => probe.starts === 2 && probe.stops === 2);
      assert.equal((await commands()).length, 1, 'Wait for the final words after release');
      await page.evaluate(() => probe.finish('Show me', 'tomorrow'));
      await page.getByRole('dialog', { name: 'Voice result' }).waitFor();
      await button('Dismiss').click();
      await mic.tap();
      await page.waitForFunction(() => probe.starts === 3);
      await button('Hide client details').click();
      await page.waitForFunction(() => probe.aborts === 1);
      await page.evaluate(() => probe.finish('Discard me'));
      assert.deepEqual(await commands(), [{ text: 'Check today' }, { text: 'Show me tomorrow' }], 'No duplicate, partial or private command');
    } else {
      if (mode === 'constructor') await mic.press('Enter');
      else await mic.tap();
      await page.waitForURL('**/voice');
      const input = page.getByRole('textbox', { name: 'Message Florrie' });
      await page.getByText(mode === 'denied' ? /Mic access is off.*keyboard mic/ : /use your keyboard mic, check/).waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Message Florrie');
      await input.fill('Editable request');
      if (mode === 'denied') await page.evaluate(() => probe.finish('Discard me'));
      assert.deepEqual(await commands(), [], 'Fallback waits for explicit send');
      await input.fill('Edited request');
      await button('Send message').click();
      if (mode === 'declined') {
        await page.locator('#ai-permission-heading').waitFor();
        assert.deepEqual(await commands(), [], 'Typing does not grant permission');
        assert.equal(await input.inputValue(), 'Edited request');
      } else {
        await page.waitForFunction(() => probe.commands.length > 0);
        assert.deepEqual(await commands(), [{ text: 'Edited request' }]);
      }
    }
    assert.equal(await page.evaluate(() => probe.captures), 0);
    assert.deepEqual(errors, []);
    console.log(browser.browserType().name(), mode, 'passed');
  } catch (error) {
    console.error(mode, page.url(), errors);
    throw error;
  } finally { await ctx.close(); }
}
try {
  for (const start of [launch, () => webkit.launch()]) {
    const browser = await start();
    try {
      for (const mode of ['missing', 'declined', 'constructor', 'start', 'denied', 'working']) await exercise(browser, mode);
    } finally { await browser.close(); }
  }
} finally { server.close(); }
