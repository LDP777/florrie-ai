import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { launch } from './lib/browser.mjs';
import { webkit } from '@playwright/test';
const root = new URL('../', import.meta.url).pathname;
const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{BrowserRouter,Routes,Route}from'react-router-dom';
import GiftVoucherShop from './src/pages/GiftVoucherShop.jsx';import GiftVoucherCard from './src/pages/GiftVoucherCard.jsx';import VoucherGiftActions from './src/components/VoucherGiftActions.jsx';import VoucherOnlineSales from './src/components/VoucherOnlineSales.jsx';
import{ClientPrivacyProvider}from'./src/contexts/ClientPrivacyContext.jsx';
window.fixture={failCheckout:true,failSettings:true,enabled:false,failStatus:false,status:'paid',giftStatus:'active',manualSent:false,calls:[]};
const id='00000000-0000-4000-8000-000000000002';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const paid=()=>({purchase_id:id,status:fixture.status,business_name:'Fictional Salon',amount_cents:5000,refunded_cents:0,voucher:fixture.status==='paid'?{code:'GIFT-TEST-ONLY',remaining_cents:5000,status:'active',expires_at:'2027-06-02T12:00:00Z'}:null,delivery:[{kind:'recipient',status:'sent'}],checkout_url:'https://checkout.stripe.com/fixture'});
window.fetch=async(url,opts={})=>{const p=new URL(url,location.href).pathname,method=opts.method||'GET',body=opts.body?JSON.parse(opts.body):null;
 const call={p,method,body};fixture.calls.push(call);if(window.recordVoucherRequest)await window.recordVoucherRequest(call);
 if(p.endsWith('/owner/settings')){if(method==='PUT'){if(fixture.failSettings)return json({error:'Settings save failed'},503);fixture.enabled=body.enabled;}return json({settings:{enabled:fixture.enabled,expires_months:6,ready:true,stripe_ready:true,email_ready:true,url:'https://app.example.test/gift-vouchers/fictional-salon'}});}
 if(p.endsWith('/owner/vouchers/manual/gift')) return json({gift_url:location.origin+'/gift-vouchers/fictional-salon/gift#gift='+id,email_ready:true,delivery:fixture.manualSent?{status:'sent',delivery_email:'recipient@example.test'}:null});
 if(p.endsWith('/owner/vouchers/manual/delivery')){fixture.manualSent=true;return json({gift_url:location.origin+'/gift-vouchers/fictional-salon/gift#gift='+id,email_ready:true,delivery:{status:'sent',delivery_email:body.email}});}
 if(p.endsWith('/public/fictional-salon/gift'))return json({business_name:'Fictional Salon',recipient_name:'Fictional Recipient',purchaser_name:'Fictional Buyer',message:'Happy birthday! A little time just for you.',amount_cents:5000,remaining_cents:3000,code:fixture.giftStatus==='active'?'GIFT-TEST-ONLY':null,status:fixture.giftStatus,expires_at:fixture.giftStatus==='active'?'2027-06-02T12:00:00Z':null,gift_url:location.href});
 if(p.endsWith('/owner/orders'))return json({orders:[{id,status:'paid',amount_cents:5000,voucher_id:'voucher',purchaser_name:'Fictional Buyer',recipient_name:'Fictional Recipient',created_at:'2026-12-02T12:00:00Z',delivery:[{kind:'recipient',status:'sent'}]}]});
 if(p.endsWith('/delivery'))return json({pending:false});if(p.endsWith('/refund'))return json({status:'refunded'});
 if(p.endsWith('/status'))return fixture.failStatus?json({error:'Payment check unavailable'},503):json(paid());
 if(p.endsWith('/cancel')){fixture.status='expired';return json(paid());}
 if(p.endsWith('/orders')){if(fixture.failCheckout)return json({error:'Connection lost. Retry the same checkout.'},503);return json({purchase_id:body.request_id,status:'paid'});}
 return json({available:true,business_name:'Fictional Salon',expires_months:6,amounts:[2000,2500,3000,5000,7500,10000],treatments:[{id:'00000000-0000-4000-8000-000000000003',name:'Fictional treatment',price_cents:6500}]});
};
createRoot(document.getElementById('root')).render(<BrowserRouter><Routes><Route path="/gift-vouchers/:slug" element={<GiftVoucherShop/>}/><Route path="/gift-vouchers/:slug/gift" element={<GiftVoucherCard/>}/><Route path="/owner" element={<ClientPrivacyProvider><main style={{maxWidth:440,padding:20,margin:'auto'}}><VoucherGiftActions voucher={{id:"manual",recipient_email:"recipient@example.test"}}/><VoucherOnlineSales vouchers={[{id:'voucher',amount_cents:5000,remaining_cents:5000,status:'active'}]}/></main></ClientPrivacyProvider>}/></Routes></BrowserRouter>);
` }, bundle: true, write: false, external:['/florrie-landing/fonts/*'], outfile:'voucher-fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
plugins: [{ name: 'synthetic-api', setup(b) {
  b.onResolve({ filter: /\/lib\/(supabase|config)\.js$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'fixture' }));
  b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: path === 'config.js' ? 'export const API_BASE="https://api.example.test";'
    : 'export const supabase={auth:{async getSession(){return{data:{session:{access_token:"fictional-owner"}}};},async refreshSession(){return this.getSession();}}};' }));
} }] });
const css = `:root{--accent:#92405e;--bg-hover:#f3ede9;--text-primary:#241b17}*{box-sizing:border-box}body{margin:0;background:#fbf6f1;font-family:'Plus Jakarta Sans',sans-serif;color:#241b17}button:disabled{opacity:.55}a{color:#92405e}.fl-btn{min-height:44px}.fl-btn--quiet{background:transparent;color:#92405e}input,textarea,select{font:inherit}`;
const server = http.createServer(async (req, res) => { if (/^\/florrie-landing\/fonts\/[a-z0-9-]+\.woff2$/.test(req.url)) { res.setHeader('content-type','font/woff2'); res.end(await readFile(root+'public'+req.url)); return; } res.setHeader('content-type', req.url === '/fixture.js' ? 'text/javascript' : 'text/html'); res.end(req.url === '/fixture.js' ? bundle.outputFiles.find(f=>f.path.endsWith('.js')).text : `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Voucher rehearsal</title><style>${css}${bundle.outputFiles.find(f=>f.path.endsWith('.css'))?.text||''}</style><div id="root"></div><script src="/fixture.js"></script>`); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = process.env.BROWSER === 'webkit' ? await webkit.launch() : await launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage(); page.setDefaultTimeout(10000); const errors = [], calls = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.exposeFunction('recordVoucherRequest', call => calls.push(call));
  await page.goto(origin + '/gift-vouchers/fictional-salon');
  await page.getByRole('button',{name:'Continue',exact:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.fonts.check('500 16px "Florrie Gift Sans"')),true);
  for (const width of [320,390,900]) { await page.setViewportSize({width,height:844}); assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false); }
  await page.setViewportSize({width:390,height:844});
  if (process.env.VOUCHER_SCREENSHOT_DIR) { await mkdir(process.env.VOUCHER_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: process.env.VOUCHER_SCREENSHOT_DIR + '/voucher-shop-value.png', fullPage: true }); }
  await page.getByRole('button',{name:'A favourite treatment',exact:true}).click();
  await page.getByLabel('Treatment',{exact:true}).selectOption('00000000-0000-4000-8000-000000000003');
  assert.equal(await page.locator('.gift-card__value').textContent(),'£65');
  await page.getByRole('button',{name:'Let them choose',exact:true}).click();
  await page.getByRole('button', { name: 'Continue', exact:true }).click();
  await page.getByLabel('Your name', { exact: true }).fill('Fictional Buyer');
  await page.getByLabel('Recipient name', { exact: true }).fill('Fictional Recipient');
  const previewToggle=page.getByRole('button',{name:/Preview your gift/});
  assert.equal(await previewToggle.getAttribute('aria-expanded'),'false');
  await page.getByLabel('Recipient name',{exact:true}).fill('A'.repeat(150));
  await page.getByLabel('A personal message',{exact:false}).fill('A lovely gift for you. '.repeat(45).slice(0,1000));
  await previewToggle.click();
  assert.equal(await page.getByRole('article',{name:'Gift card preview'}).isVisible(),true);
  for(const width of [320,390]) { await page.setViewportSize({width,height:844}); assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false); }
  await page.getByLabel('Recipient name',{exact:true}).fill('Fictional Recipient');
  await page.getByLabel('A personal message',{exact:false}).fill('');
  await page.getByRole('button',{name:/Close preview/}).click();
  assert.equal(await page.getByRole('article',{name:'Gift card preview'}).isVisible(),false);
  if (process.env.VOUCHER_SCREENSHOT_DIR) await page.screenshot({path:process.env.VOUCHER_SCREENSHOT_DIR+'/voucher-personalise-mobile.png',fullPage:true});
  await page.getByRole('button', { name: 'Continue', exact:true }).click();
  await page.getByLabel('Your email', { exact: true }).fill('buyer@example.test');
  await page.getByRole('radio', { name: /Me, so I can give it later/ }).check();
  assert.equal(await page.getByLabel('Recipient email', { exact: true }).count(), 0);
  for (const width of [320, 390, 900]) { await page.setViewportSize({ width, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false); }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.VOUCHER_SCREENSHOT_DIR) { await mkdir(process.env.VOUCHER_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: process.env.VOUCHER_SCREENSHOT_DIR + '/voucher-shop-mobile.png', fullPage: true }); }
  await page.getByRole('button', { name: 'Continue to pay £50.00' }).click();
  await page.getByRole('alert').filter({ hasText: 'Connection lost' }).waitFor();
  assert.equal(await page.getByLabel('Your email', { exact: true }).isDisabled(), true);
  const first = calls.find(c => c.p.endsWith('/orders') && c.method === 'POST');
  assert.equal(first.body.recipient_email, 'buyer@example.test');
  await page.evaluate(() => fixture.failCheckout = false);
  await page.getByRole('button', { name: 'Continue to pay £50.00' }).click();
  await page.getByRole('heading', { name: 'Your voucher is ready' }).waitFor();
  const writes = calls.filter(c => c.p.endsWith('/orders') && c.method === 'POST');
  assert.equal(writes.length, 2); assert.deepEqual(writes[0].body, writes[1].body);
  await page.getByText('GIFT-TEST-ONLY', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('florrie-voucher-checkout:fictional-salon')), null);
  await page.evaluate(() => { fixture.failStatus = true; });
  await page.getByRole('button', { name: 'Refresh payment and delivery' }).click();
  await page.getByRole('alert').filter({ hasText: 'Payment check unavailable' }).waitFor();
  await page.evaluate(() => { fixture.failStatus = false; fixture.status = 'pending'; });
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByRole('heading', { name: 'Payment not completed' }).waitFor();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Cancel this checkout' }).click();
  await page.getByRole('heading', { name: 'Checkout expired' }).waitFor();
  await page.goto(origin + '/gift-vouchers/fictional-salon/gift#gift=00000000-0000-4000-8000-000000000002');
  await page.getByRole('link',{name:'Book with my gift'}).waitFor();
  await page.getByText('Credit left to enjoy').waitFor();
  await page.emulateMedia({media:'print'});
  assert.equal(await page.getByText('£30 remaining',{exact:true}).isVisible(),true);
  await page.emulateMedia({media:'screen'});
  assert.equal(await page.getByText('buyer@example.test').count(),0);
  for(const width of [320,390,900]) { await page.setViewportSize({width,height:844}); assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false); }
  await page.setViewportSize({width:390,height:844});
  if(process.env.VOUCHER_SCREENSHOT_DIR) await page.screenshot({path:process.env.VOUCHER_SCREENSHOT_DIR+'/voucher-recipient.png',fullPage:true});
  await page.getByRole('link',{name:'Book with my gift'}).click();
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('florrie-booking-gift:fictional-salon')).code),'GIFT-TEST-ONLY');
  assert.equal(new URL(page.url()).pathname,'/book/fictional-salon');
  assert.equal(page.url().includes('GIFT-TEST-ONLY'),false);
  await page.goto(origin + '/gift-vouchers/fictional-salon/gift#gift=00000000-0000-4000-8000-000000000002');
  await page.getByRole('link',{name:'Book with my gift'}).waitFor();
  await page.evaluate(()=>fixture.giftStatus='cancelled');
  await page.getByRole('button',{name:'Refresh balance'}).click();
  await page.getByText('This gift is no longer available.').waitFor();
  assert.equal(await page.getByRole('link',{name:'Book with my gift'}).count(),0);
  await page.emulateMedia({media:'print'});
  assert.equal(await page.getByText('This gift is no longer available to use.',{exact:true}).isVisible(),true);
  await page.emulateMedia({media:'screen'});
  await page.goto(origin + '/owner');
  await page.getByRole('heading', { name: 'Sell vouchers online' }).waitFor();
  assert.equal(await page.getByRole('switch', { name: 'Online voucher sales' }).isChecked(), false);
  await page.getByRole('switch', { name: 'Online voucher sales' }).locator('..').click();
  await page.getByRole('button', { name: 'Save online settings' }).click();
  await page.getByRole('alert').filter({ hasText: 'Settings save failed' }).waitFor();
  assert.equal(await page.getByText('Online voucher settings saved.', { exact: true }).count(), 0);
  await page.evaluate(() => fixture.failSettings = false);
  await page.getByRole('button', { name: 'Save online settings' }).click();
  await page.getByText('Online voucher settings saved.', { exact: true }).waitFor();
  for (const width of [320, 390, 900]) { await page.setViewportSize({ width, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false); }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.VOUCHER_SCREENSHOT_DIR) await page.screenshot({ path: process.env.VOUCHER_SCREENSHOT_DIR + '/voucher-owner-mobile.png', fullPage: true });
  await page.getByText('Share or send gift',{exact:true}).click();
  await page.getByRole('button',{name:'Send gift email',exact:true}).click();
  await page.getByText('Gift email sent.',{exact:true}).waitFor();
  assert.equal(calls.filter(call=>call.p.endsWith('/owner/vouchers/manual/delivery')).length,1);
  await page.evaluate(() => { const key = 'florrie:hide-client-details:v1'; localStorage.setItem(key, 'true'); dispatchEvent(new StorageEvent('storage', { key, newValue: 'true' })); });
  await page.getByText('Fictional Buyer', { exact: false }).waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('button', { name: 'Refund unused voucher' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Send another copy', exact:true }).isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log('PASS: buyer/recipient delivery choice, stable checkout retry, payment status recovery, unpaid cancellation, owner opt-in/save recovery, privacy, and 320/390/900px layouts');
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
