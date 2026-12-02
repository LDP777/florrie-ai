// Real owner shell, fictional records and intercepted writes. No customer traffic.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, extname } from 'node:path';
import http from 'node:http';
import { webkit, expect } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';

const dist = new URL('../dist/', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const screenshots = process.env.GLASS_SCREENSHOTS;
if (screenshots) mkdirSync(screenshots, { recursive: true });
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  res.setHeader('content-type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' })[extname(file)] || 'application/octet-stream');
  try { res.end(readFileSync(file)); } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const engine = process.env.GLASS_BROWSER || 'chromium';
const browser = engine === 'webkit' ? await webkit.launch() : await launch();
const errors = [];
async function waitForDockLens(page, label) {
  try {
    await page.waitForFunction(() => {
      const lens = document.querySelector('.fl-dock-lens').getBoundingClientRect();
      const selected = document.querySelector('.fl-app-dock [aria-current="page"]').getBoundingClientRect();
      return Math.abs(lens.x + lens.width / 2 - selected.x - selected.width / 2) < 1.5;
    });
  } catch (error) {
    const geometry = await page.evaluate(() => {
      const dock = document.querySelector('.fl-app-dock');
      return {
        index: dock.style.getPropertyValue('--dock-index'),
        elements: [dock, dock.querySelector('.fl-dock-lens'), ...dock.querySelectorAll('button')].map(el => ({
          name: el.getAttribute('aria-label') || el.className,
          bounds: el.getBoundingClientRect().toJSON(),
          width: getComputedStyle(el).width,
          transform: getComputedStyle(el).transform,
          boxSizing: getComputedStyle(el).boxSizing,
        })),
      };
    });
    console.error(`Dock alignment failed: ${label}`, JSON.stringify(geometry));
    throw error;
  }
}
try {
  for (const width of [320, 390, 1024]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(fetchStubSource());
    await context.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await context.addInitScript(() => {
      // Observe the real renderer, including context loss and its idle cost.
      window.glassGpu = { contexts: [], draws: 0 };
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        const result = getContext.call(this, type, ...args);
        if (type === 'webgl2' && result && !glassGpu.contexts.includes(result)) glassGpu.contexts.push(result);
        return result;
      };
      if (window.WebGL2RenderingContext) {
        const draw = WebGL2RenderingContext.prototype.drawArrays;
        WebGL2RenderingContext.prototype.drawArrays = function(...args) { glassGpu.draws++; return draw.apply(this, args); };
      }
      const base = window.fetch;
      window.glassFixture = { hidden: [], writes: [], mode: 'normal' };
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      window.fetch = async (input, options = {}) => {
        const url = String(input);
        if (url.includes('/api/agents/counts')) return json({ inbox: 12, approvals: 3 });
        if (url.includes('/rest/v1/more_tool_preferences')) {
          if ((options.method || 'GET').toUpperCase() === 'POST') {
            const body = JSON.parse(options.body);
            glassFixture.writes.push(body);
            const respond = () => {
              if (glassFixture.mode === 'fail') return json({ message: 'Synthetic save failure' }, 500);
              glassFixture.hidden = body.hidden_tools;
              return json({ hidden_tools: glassFixture.hidden });
            };
            if (glassFixture.mode === 'hold') return new Promise(resolve => { glassFixture.release = () => resolve(respond()); });
            return respond();
          }
          return json({ hidden_tools: glassFixture.hidden });
        }
        return base(input, options);
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(`${origin}/more`);
    const dock = page.getByRole('navigation', { name: 'Main navigation' });
    await dock.waitFor();
    await page.getByRole('button', { name: 'Tool switches', exact: true }).click();
    const toggle = page.getByRole('switch', { name: 'Keep Vouchers in my tools', exact: true });
    await toggle.waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Keep Vouchers in my tools"]').disabled);
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await dock.getAttribute('data-active'), 'false', 'More does not pretend a main destination is selected');
    assert.equal(await dock.locator('button').count(), 5);
    for (const target of [toggle, ...await dock.locator('button').all()]) {
      const box = await target.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, `Touch target below 44px at ${width}`);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    if (screenshots) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(screenshots, `more-${engine}-${width}.png`) });
    }

    // A pending save keeps the server-confirmed position and blocks extra writes.
    await page.evaluate(() => { glassFixture.mode = 'hold'; });
    await toggle.click();
    await page.waitForFunction(() => Boolean(glassFixture.release));
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await toggle.isDisabled(), true);
    assert.equal(await page.getByRole('switch').evaluateAll(nodes => nodes.every(node => node.disabled)), true);
    assert.equal(await page.evaluate(() => glassFixture.writes.length), 1);
    await page.evaluate(() => glassFixture.release());
    await page.waitForFunction(() => !document.querySelector('[aria-label="Keep Vouchers in my tools"]').checked);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('.more-other > summary').click();
    await page.locator('.more-other').getByRole('link', { name: /Vouchers/ }).waitFor();
    assert.equal(await page.evaluate(() => glassFixture.writes[0].hidden_tools.includes('/vouchers')), true);

    // A rejected update cannot leave a decorative knob in a false saved state.
    await page.getByRole('button', { name: 'Tool switches', exact: true }).click();
    await page.evaluate(() => { glassFixture.mode = 'fail'; });
    await toggle.focus();
    await toggle.press('Space');
    await page.getByRole('alert').filter({ hasText: 'Could not save that choice' }).waitFor();
    assert.equal(await toggle.isChecked(), false);
    await page.waitForFunction(() => !document.querySelector('[aria-label="Keep Vouchers in my tools"]').disabled);
    await page.evaluate(() => { glassFixture.mode = 'normal'; });
    await toggle.press('Space');
    await page.waitForFunction(() => document.querySelector('[aria-label="Keep Vouchers in my tools"]').checked);
    assert.equal(await page.evaluate(() => glassFixture.writes.length), 3);
    assert.equal(await page.evaluate(() => glassFixture.hidden.length), 0);
    const switchControl = toggle.locator('..');
    await expect(switchControl).toHaveAttribute('data-glass-ready', '');
    await toggle.dispatchEvent('pointerdown', { pointerId: 26, pointerType: 'touch', button: 0 });
    await expect(switchControl).toHaveAttribute('data-glass-moving', '');
    if (screenshots && width === 390) {
      await page.waitForTimeout(350); // Capture the fully open lens, not its first animation frame.
      await page.screenshot({ path: join(screenshots, `switch-held-${engine}.png`) });
    }
    await toggle.dispatchEvent('pointercancel', { pointerId: 26, pointerType: 'touch' });
    await page.waitForFunction(() => !document.querySelector('[aria-label="Keep Vouchers in my tools"]').parentElement.hasAttribute('data-glass-moving'));
    assert.equal(await page.evaluate(() => glassFixture.writes.length), 3, 'The glass itself never writes a preference');

    // The same preference is reachable at the top of its page, including when off.
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search More tools' }).fill('vouchers');
    await page.locator('.more-tool[href="/vouchers"]').click();
    const pageToggle = page.getByRole('switch', { name: 'Keep Vouchers in my tools', exact: true });
    await expect(pageToggle).toBeEnabled();
    const switchBox = await pageToggle.boundingBox();
    assert.ok(switchBox.y < 250, 'Tool switch is at the top of the page');
    await pageToggle.click();
    await expect(pageToggle).not.toBeChecked();
    await page.getByText('In Other tools. Activity stays on.', { exact: true }).waitFor();
    assert.ok(page.url().endsWith('/vouchers'), 'Switching off keeps the tool open');
    await page.getByRole('link', { name: 'All tools', exact: true }).click();
    await page.locator('.more-other>summary').click();
    await page.locator('.more-other .more-tool[href="/vouchers"]').click();
    await expect(pageToggle).toBeEnabled();
    await expect(pageToggle).not.toBeChecked();
    await page.evaluate(() => { glassFixture.mode = 'fail'; });
    await pageToggle.click();
    await page.getByRole('alert').filter({ hasText: 'Could not save that choice' }).waitFor();
    await expect(pageToggle).not.toBeChecked();
    await page.evaluate(() => { glassFixture.mode = 'normal'; });
    await expect(pageToggle).toBeEnabled();
    await pageToggle.click();
    await expect(pageToggle).toBeChecked();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page switch overflow at ${width}`);
    await page.getByRole('link', { name: 'All tools', exact: true }).click();
    await page.getByRole('button', { name: 'Tool switches', exact: true }).click();
    await expect(toggle).toBeChecked();

    // Cancelling a touch must not commit an unrelated preference.
    const writes = await page.evaluate(() => glassFixture.writes.length);
    await toggle.dispatchEvent('pointerdown', { pointerId: 25, pointerType: 'touch', isPrimary: true, button: 0 });
    await toggle.dispatchEvent('pointercancel', { pointerId: 25, pointerType: 'touch', isPrimary: true, button: 0 });
    assert.equal(await page.evaluate(() => glassFixture.writes.length), writes);

    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const axe = await page.evaluate(async () => (await axe.run({ include: ['.fl-app-dock', '.more-personalise'] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
    assert.deepEqual(axe, [], `Accessibility at ${width}`);

    for (const [name, path] of [['Inbox', '/inbox'], ['Money', '/money'], ['Content', '/content'], ['Today', '/today']]) {
      await dock.getByRole('button', { name, exact: true }).click();
      await page.waitForURL(`**${path}`);
      const selected = dock.getByRole('button', { name, exact: true });
      await expect(selected).toHaveAttribute('aria-current', 'page');
      await waitForDockLens(page, `${engine} ${width}px ${name}`);
    }
    await page.goBack();
    await page.waitForURL('**/content');
    await expect(dock.getByRole('button', { name: 'Content', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.waitForFunction(() => !document.querySelector('.fl-app-dock').hasAttribute('data-glass-moving'));
    // A real refracting frame must render in both engines; a CSS-only fallback
    // cannot silently pass as the requested glass effect.
    await expect(dock).toHaveAttribute('data-glass-ready', '');
    assert.equal(await page.evaluate(() => glassGpu.contexts.length), 1, 'All controls share one WebGL context');
    assert.ok(await page.evaluate(() => glassGpu.draws > 0), 'The optical engine rendered');
    const contentButton = dock.getByRole('button', { name: 'Content', exact: true });
    const heldBox = await contentButton.boundingBox();
    await contentButton.dispatchEvent('pointerdown', { pointerId: 77, pointerType: 'touch', button: 0, clientX: heldBox.x + heldBox.width / 2, clientY: heldBox.y + heldBox.height / 2 });
    await expect(dock).toHaveAttribute('data-glass-moving', '');
    assert.ok(await dock.locator('canvas').evaluate(el => el.getContext('2d').getImageData(0, 0, el.width, el.height).data.some((value, index) => index % 4 === 3 && value > 0)), 'The lens contains rendered pixels');
    if (screenshots && width === 390) {
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(screenshots, `lens-held-${engine}.png`) });
    }
    await contentButton.dispatchEvent('pointercancel', { pointerId: 77, pointerType: 'touch' });
    await page.waitForFunction(() => !document.querySelector('.fl-app-dock').hasAttribute('data-glass-moving'));
    assert.ok(page.url().endsWith('/content'), 'A cancelled lens press never navigates');
    await page.waitForTimeout(600);
    const settledDraws = await page.evaluate(() => glassGpu.draws);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => glassGpu.draws), settledDraws, 'The GPU sleeps when the glass settles');
    if (screenshots) {
      await waitForDockLens(page, `${engine} ${width}px Back to Content`);
      await dock.screenshot({ path: join(screenshots, `dock-${engine}-${width}.png`) });
      await page.screenshot({ path: join(screenshots, `content-${engine}-${width}.png`) });
    }
    await page.getByRole('button', { name: 'Hide client details', exact: true }).click();
    await expect(dock).toHaveAttribute('data-private', 'true');
    assert.equal(await dock.evaluate(el => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter), 'none');
    assert.equal(await dock.locator('canvas').count(), 0, 'Privacy removes the dock texture entirely');
    await page.getByRole('button', { name: 'Hide client details', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await dock.locator('.fl-dock-lens').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await dock.getByRole('button', { name: 'Inbox', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/inbox');
    await expect(dock.getByRole('button', { name: 'Inbox', exact: true })).toHaveAttribute('aria-current', 'page');
    if (engine === 'chromium') {
      await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
      assert.equal(await dock.evaluate(el => getComputedStyle(el).backdropFilter), 'none');
      assert.ok(await dock.getByRole('button', { name: 'Inbox', exact: true }).isVisible());
    }
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
    await expect(dock).toHaveAttribute('data-glass-ready', '');
    await page.evaluate(() => glassGpu.contexts[0].getExtension('WEBGL_lose_context').loseContext());
    await page.waitForFunction(() => !document.querySelector('.fl-app-dock').hasAttribute('data-glass-ready'));
    await dock.getByRole('button', { name: 'Money', exact: true }).click();
    await page.waitForURL('**/money');
    await expect(dock.getByRole('button', { name: 'Money', exact: true })).toHaveAttribute('aria-current', 'page');
    await waitForDockLens(page, `${engine} context loss fallback`);
    assert.equal(await page.evaluate(() => glassFixture.writes.length), writes, 'Navigation and privacy never change tool preferences');
    console.log(`✓ ${engine} ${width}px: real refraction, shared GPU, idle, context loss, navigation, confirmed saves, keyboard, cancelled touch, privacy, reduced motion and accessibility`);
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
