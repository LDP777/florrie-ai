import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { launch } from './lib/browser.mjs';
import { webkit } from '@playwright/test';
import { fetchStubSource } from './lib/fixtures.mjs';
const dist=new URL('../dist',import.meta.url).pathname;
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=http.createServer((req,res)=>{let file=join(dist,(req.url||'/').split('?')[0]);if(!existsSync(file)||!extname(file))file=join(dist,'index.html');try{res.setHeader('content-type',mime[extname(file)]||'application/octet-stream');res.end(readFileSync(file));}catch{res.statusCode=404;res.end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=process.env.BROWSER==='webkit'?await webkit.launch():await launch();
try {
  for(const mode of ['amount','treatment','invalid','other-salon']) {
    const context=await browser.newContext({viewport:{width:390,height:844}});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin&&route.request().method()==='GET'?route.continue():route.abort());
    await context.addInitScript(fetchStubSource());
    await context.addInitScript(mode=>{
      sessionStorage.setItem(`florrie-booking-gift:${mode==='other-salon'?'other-salon':'ellindigo'}`,JSON.stringify({code:'GIFT-FICTIONAL',until:Date.now()+3600000}));
      const previous=window.fetch;window.giftChecks=0;
      window.fetch=async(url,opts={})=>{
        if(String(url).includes('/validate-code')) { window.giftChecks++; return new Response(JSON.stringify(mode==='invalid'?{valid:false,error:'This voucher has expired'}:{valid:true,type:'voucher',code:'GIFT-FICTIONAL',discount_type:'fixed',discount_value:5000,voucher_id:'fictional-voucher',treatment_id:mode==='treatment'?'t2':null,treatment_name:mode==='treatment'?'Brow wax':null}),{status:mode==='invalid'?400:200,headers:{'content-type':'application/json'}}); }
        if(String(url).includes('/api/voucher-commerce/public/')) return new Response(JSON.stringify({available:true}),{headers:{'content-type':'application/json'}});
        return previous(url,opts);
      };
    },mode);
    const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/book/ellindigo');
    await page.getByRole('heading',{name:'Ellindigo',exact:true}).waitFor();
    if(['amount','treatment'].includes(mode)) {
      await page.getByRole('status').filter({hasText:'gift is ready'}).waitFor();
      assert.equal(await page.evaluate(()=>giftChecks),1);
      if(mode==='treatment') { await page.getByRole('status').filter({hasText:'For Brow wax'}).waitFor(); await page.getByRole('button',{name:/✓ Brow wax/}).waitFor(); }
    } else assert.equal(await page.getByRole('status').filter({hasText:'gift is ready'}).count(),0);
    if(mode==='other-salon') assert.equal(await page.evaluate(()=>giftChecks),0);
    assert.equal(await page.getByText('Welcome to florrie.ai',{exact:true}).count(),0);
    await page.getByRole('link',{name:/Buy a gift voucher/}).waitFor();
    assert.deepEqual(errors,[]);
    await context.close();
  }
  // A gift link is a private capability. The hosted-checkout shop and gift
  // viewer must not initialise an unrelated payment SDK on their own pages.
  for(const routePath of ['/gift-vouchers/ellindigo','/gift-vouchers/ellindigo/gift#gift=00000000-0000-4000-8000-000000000004']) {
    const context=await browser.newContext(); const stripeRequests=[];
    await context.route('**/*',route=>{ const url=new URL(route.request().url()); if(/stripe\.com$/.test(url.hostname))stripeRequests.push(url.hostname); return url.origin===origin&&route.request().method()==='GET'?route.continue():route.abort(); });
    const page=await context.newPage(); await page.goto(origin+routePath); await page.getByRole('heading').first().waitFor();
    assert.equal(await page.locator('script[src*="js.stripe.com"]').count(),0);
    assert.deepEqual(stripeRequests,[]);
    assert.equal(await page.getByText('Welcome to florrie.ai',{exact:true}).count(),0);
    await context.close();
  }
  console.log('PASS: built public booking imports and validates gifts, selects the matching treatment, rejects invalid gifts, isolates salons, and stays outside artist setup');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
