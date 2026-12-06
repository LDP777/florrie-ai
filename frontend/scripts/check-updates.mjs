// Exercise the production bundle with a fictional signed-in owner.
// All provider calls stay stubbed. The only live-style request is the public notes file.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { bundleSupabaseUrl, fetchStubSource, sessionSeedSource } from './lib/fixtures.mjs';

const dist = new URL('../dist', import.meta.url).pathname;
const feed = JSON.parse(readFileSync(join(dist,'florrie-updates.json'),'utf8'));
const server = http.createServer((req,res) => {
  const path = new URL(req.url,'http://localhost').pathname;
  let file = join(dist,path);
  if (!extname(path) || !existsSync(file)) file = join(dist,'index.html');
  res.setHeader('Content-Type', ({'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'})[extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const output = process.env.VISUAL_OUTPUT_DIR;
if (output) mkdirSync(output,{recursive:true});

try {
  for (const engine of ['chromium','webkit']) {
    const browser = await (engine === 'webkit' ? webkit.launch() : launch());
    try {
      for (const width of [320,390]) {
        const context = await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce',serviceWorkers:'block'});
        let mode = 'normal';
        const requests = [];
        await context.route('**/*', route => {
          const req = route.request(), url = new URL(req.url());
          if (req.method() !== 'GET') return route.abort();
          if (url.pathname === '/florrie-updates.json') {
            requests.push({origin:url.origin,headers:req.headers()});
            const headers = {'access-control-allow-origin':'*'};
            if (mode === 'failed') return route.fulfill({status:503,headers});
            if (mode === 'invalid') return route.fulfill({json:{version:1,releases:[]},headers});
            if (mode === 'new') {
              const copy = structuredClone(feed);
              copy.releases[0].changes.unshift({id:'future-example',title:'A new salon tool',description:'A fictional update.',to:'/future',linkLabel:'Open future tool'});
              return route.fulfill({json:copy,headers});
            }
            if (url.origin !== origin) return route.fulfill({json:feed,headers});
          }
          return url.origin === origin ? route.continue() : route.abort();
        });
        const native = engine === 'webkit' && width === 390;
        if (native) await context.addInitScript(() => { window.CapacitorCustomPlatform = {name: 'ios'}; });
        await context.addInitScript(`(() => {
          const real=window.fetch.bind(window);
          ${fetchStubSource()}
          ${sessionSeedSource(bundleSupabaseUrl(dist))}
          const fake=window.fetch;
          window.fetch=(input,init)=>String(input).endsWith('/florrie-updates.json') ? real(input,init) : fake(input,init);
        })();`);
        const page = await context.newPage(), errors=[];
        page.setDefaultTimeout(9000);
        page.on('pageerror', e=>errors.push(e.message));
        const badge=page.locator('.more-updates-dot');
        const more=page.locator('.more-updates');
        const search=page.getByRole('searchbox',{name:'Search updates'});
        const refresh=page.getByRole('button',{name:'Check for new updates'});
        const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'phone width');
        await page.goto(origin+'/voice');
        await page.locator('.fl-release-dot').waitFor();
        assert.equal(await page.locator('#more-release-hint').isVisible(),false);
        assert.match(await page.getByRole('button',{name:'More features'}).ariaSnapshot(),/More features/);
        assert.equal(await page.getByRole('button',{name:'More features',description:'Open More to see new updates'}).count(),1);
        await page.getByRole('button',{name:'More features'}).click();
        await badge.waitFor();
        await more.click();
        await page.getByText('See Instagram usernames in your inbox',{exact:true}).waitFor();
        await page.waitForFunction(()=>localStorage.getItem('florrie.updates.v1'));
        assert.equal(await page.locator('.updates-fresh').count(),feed.releases[0].changes.length);
        for(const [q,id] of [['reminder delivery','phone-reminder-receipts'],['microphone','ask-florrie-keyboard'],['WhatsApp voice note','whatsapp-voice-notes'],['encrypted backup recovery','private-file-recovery']]){
          await search.fill(q);
          await page.locator('#'+id).waitFor();
        }
        await search.fill('');
        assert.equal(await page.locator('.updates-changes article').count(),feed.releases.flatMap(d=>d.changes).length);
        await fit();
        if (output) await page.screenshot({path:join(output,engine+'-'+width+'.png')});
        await search.fill('training dates');
        await page.locator('#training-dates').waitFor();
        await search.fill('no such tool zz');
        await page.getByText(/No matching updates/).waitFor();
        await page.getByRole('button',{name:'Clear search'}).click();
        await page.locator('#full-training-descriptions a').click();
        await page.waitForURL(origin+'/packages');
        await page.getByRole('heading',{name:'Courses',exact:true}).waitFor();
        assert.equal(await page.locator('.fl-release-dot').count(),0);
        await page.goto(origin+'/more');
        await more.waitFor();
        assert.equal(await badge.count(),0);
        mode='new';
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await badge.waitFor();
        await more.click();
        await page.getByText('A new salon tool').waitFor();
        await page.getByText(native ? /newer than your app/ : /newer than this tab/).waitFor();
        assert.equal(await page.locator('#future-example a').count(),0);
        assert.equal(await page.locator('.updates-fresh').count(),1);
        await page.locator('#future-example .updates-fresh').waitFor();
        await page.waitForFunction(()=>JSON.parse(localStorage.getItem('florrie.updates.v1')).feed.releases[0].changes[0].id==='future-example');
        mode='failed';
        await page.reload();
        await page.getByText(/Showing saved updates/).waitFor();
        await page.getByText('A new salon tool').waitFor();
        mode='normal';
        await refresh.click();
        await page.getByText('Checked just now.').waitFor();
        assert.equal(await page.locator('#future-example').count(),0);
        await page.evaluate(()=>localStorage.removeItem('florrie.updates.v1'));
        mode='invalid';
        await page.reload();
        await page.getByText(/Showing saved updates/).waitFor();
        await page.locator('#salon-check a').click();
        await page.waitForURL(origin+'/setup?check=1');
        await page.getByRole('heading',{name:'Salon check',exact:true}).waitFor();
        await fit();
        assert.ok(requests.length >= 5);
        assert.ok(requests.every(r=>r.origin===(native?'https://florrie.ai':origin) && !r.headers.authorization && !r.headers.cookie));
        for (const [path,selector] of [['/integrations','button[aria-pressed]'],['/rebook','button[aria-pressed]']]) {
          await page.goto(origin+path);
          const controls = page.locator('#app-scroll '+selector);
          await controls.first().waitFor();
          assert.ok(await controls.count()>=3, path+' filters render');
          assert.ok(await controls.evaluateAll(all=>all.every(el=>el.offsetWidth>=44 && el.offsetHeight>=44)),path+' tap targets');
          await fit();
        }
        assert.deepEqual(errors,[]);
        await context.close();
        console.log(engine,width,'passed live updates, offline history, same-day badge, search and links');
      }
    } finally { await browser.close(); }
  }
} finally { server.close(); }
