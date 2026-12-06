// Exercise the built phone UI without touching a real salon or opening a real share sheet.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';
import { bundleSupabaseUrl, fetchStubSource, sessionSeedSource } from './lib/fixtures.mjs';

const dist = new URL('../dist', import.meta.url).pathname;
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
const today='2026-12-06';
const data={today,unavailable:[],goals:[{kind:'clients',value:193,target:200},{kind:'visits',value:427,target:450,possibleDate:'2026-12-15'},{kind:'returning',value:116,target:150}],
  busiest:{id:'day',kind:'busiest',date:today,value:12},best:{id:'best',kind:'bestWeek',date:today,start:'2026-11-30',value:178965},
  week:{value:83400},history:[{id:'week',kind:'income',value:100000,start:'2026-11-30',date:'2026-12-01'},
    ...[400,350,300,250,200,150].map(value=>({id:'visit'+value,kind:'visits',value,date:'2026-11-20'})),
    {id:'old',kind:'busy',date:today}]};
try {
  for (const engine of ['chromium','webkit']) {
    const browser=await (engine==='webkit'?webkit.launch():launch());
    try {
      for (const width of [320,390]) {
        const ctx=await browser.newContext({viewport:{width,height:width===320?680:844},reducedMotion:'reduce',serviceWorkers:'block'});
        await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
        await ctx.addInitScript(`(() => {
          window.readBlob=window.fetch.bind(window);
          ${fetchStubSource()}
          ${sessionSeedSource(bundleSupabaseUrl(dist))}
          const fake=window.fetch;
          const example=${JSON.stringify(data)};
          window.fetch=async(input,init)=>{
            if(!String(input).includes('/api/activity/milestones'))return fake(input,init);
            const mode=localStorage.getItem('ms-test');
            if(mode==='failed')return new Response('{}',{status:503});
            if(mode==='empty')return Response.json({today:example.today,history:[],goals:[],unavailable:[]});
            if(mode==='partial')return Response.json({...example,week:null,best:null,unavailable:['income'],history:[]});
            return Response.json(example);
          };
          Object.defineProperty(navigator,'canShare',{value:()=>true});
          Object.defineProperty(navigator,'share',{value:async ({files})=>{ window.testShare=files[0]; }});
        })();`);
        const p=await ctx.newPage(), errors=[];
        p.on('pageerror',e=>errors.push(e.message));
        p.setDefaultTimeout(10000);
        const button=name=>p.getByRole('button',{name});
        const shot=async name=>{ if (output) await p.screenshot({path:join(output,engine+'-'+width+'-'+name+'.png')}); };
        const fit=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'phone width');
        await p.goto(origin+'/more');
        await p.getByLabel('Search More tools').fill('milestones');
        await p.getByRole('link',{name:/Milestones/}).first().click();
        await p.locator('.ms-hero').waitFor();
        await fit(); await shot('page');
        assert.equal(await p.getByRole('progressbar').count(),3);
        assert.equal(await p.locator('.ms-forecast').getAttribute('href'),'/calendar/week?view=day&date=2026-12-15');
        await p.locator('.ms-forecast').click();
        await p.waitForURL(/calendar\/week\?view=day&date=2026-12-15/);
        await p.getByText(/15 December/).first().waitFor();
        await p.goBack();
        await button('Make a card').first().click();
        const img=p.locator('dialog img');
        await img.waitFor(); await img.evaluate(i=>i.decode());
        assert.deepEqual(await img.evaluate(i=>[i.naturalWidth,i.naturalHeight]),[1080,1350]);
        await fit(); await shot('preview');
        await button('Save or share').click();
        assert.equal(await p.evaluate(async()=>window.testShare?.size===(await (await window.readBlob(document.querySelector('dialog img').src)).blob()).size),true);
        await p.keyboard.press('Escape');
        await button(/Make a card for Highest weekly income/).click();
        await img.waitFor();
        assert.ok(!(await img.getAttribute('alt')).includes('£'));
        await p.getByLabel('Show the amount').check();
        await img.waitFor();
        assert.ok((await img.getAttribute('alt')).includes('£1,789.65'));
        await p.evaluate(()=>{const key='florrie:hide-client-details:v1';localStorage.setItem(key,'true');window.dispatchEvent(new StorageEvent('storage',{key}));});
        await p.locator('dialog').waitFor({state:'detached'});
        assert.ok(!(await p.locator('.ms-page').evaluate(el=>el.outerHTML)).includes('£'));
        assert.equal(await button(/Make a card/).count(),0);
        await button('Hide client details').click();
        await button(/Show more \(/).click();
        await p.getByText('150 appointments completed',{exact:true}).waitFor();
        await button(/^Diary$/).click();
        await p.locator('.ms-archive summary').click();
        await p.getByText('Busy diary',{exact:true}).waitFor();
        await fit();
        const mode=async name=>p.evaluate(n=>localStorage.setItem('ms-test',n),name);
        await mode('failed'); await p.reload();
        await button('Try again').waitFor();
        await mode('partial'); await button('Try again').click();
        await p.locator('.ms-issue').waitFor();
        assert.equal(await p.getByText(/£0/).count(),0);
        await mode('empty'); await button('Try again').click();
        await p.getByText('Your first visit starts here').waitFor();
        await fit(); await shot('empty');
        await p.getByRole('link',{name:'Milestone notification settings'}).click();
        await p.getByText('Your notifications',{exact:true}).first().waitFor();
        assert.deepEqual(errors,[]);
        console.log(engine,width,'passed');
        await ctx.close();
      }
    } finally { await browser.close(); }
  }
} finally { server.close(); }
