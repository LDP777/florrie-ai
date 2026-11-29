import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import http from 'node:http';
import { launch } from './lib/browser.mjs';
import { fetchStubSource, sessionSeedSource, bundleSupabaseUrl } from './lib/fixtures.mjs';
const dist = new URL('../dist', import.meta.url).pathname;
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let file = join(dist, (req.url || '/').split('?')[0]);
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html');
  try { res.setHeader('content-type', mime[extname(file)] || 'application/octet-stream'); res.end(readFileSync(file)); }
  catch { res.statusCode = 404; res.end(); }
}).listen(0);
const browser = await launch();

try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const mode of ['whatsapp', 'onboarding']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await ctx.addInitScript(fetchStubSource());
    await ctx.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await ctx.addInitScript(mode => {
      const base = window.fetch;
      const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: {'Content-Type':'application/json'} });
      window.__connectionActions = [];
      window.__allowConnection = false;
      const profile = { id:'b1', auth_id:'b1', first_name:'Demo', business_name:'Demo salon', booking_slug:'demo-salon',
        owner_access_approved: true, onboarding_completed_at:mode === 'onboarding' ? null : '2026-01-01', trial_ends_at:'2099-01-01', timezone:'Europe/London' };
      window.fetch = async (input, opts = {}) => {
        const url = String(input);
        if (url.includes('/rest/v1/beauticians')) {
          if (opts.method === 'PATCH') {
            if (!window.__allowConnection) return json({ message:'Synthetic setup write rejected' }, 500);
            Object.assign(profile, JSON.parse(opts.body));
            window.__connectionActions.push('setup-saved');
          }
          return json(profile);
        }
        if (url.includes('/api/whatsapp/status')) return window.__allowConnection ? json({ connected:true, phone:'447700900001' }) : json({error:'Synthetic failed read'},500);
        if (url.includes('/api/whatsapp/') && opts.method && opts.method !== 'GET') {
          window.__connectionActions.push('unexpected-whatsapp-write'); return json({},500);
        }
        if (url.includes('/api/instagram/connect-check')) return json({ signup: {available:true} });
        if (url.includes('/api/instagram/connect')) {
          window.__connectionActions.push('instagram-connect');
          return json({ url:'https://www.instagram.com/oauth/authorize?client_id=test' });
        }
        return base(input,opts);
      };
    }, mode);
    const page = await ctx.newPage();
    if (mode === 'whatsapp') {
      await page.goto(`${origin}/whatsapp`);
      await page.getByRole('alert').filter({hasText:'Could not check your WhatsApp connection'}).waitFor();
      assert.equal(await page.getByText('Not connected',{exact:true}).count(),0);
      assert.equal(await page.getByRole('button',{name:'Send verification code'}).count(),0);
      await page.evaluate(()=>{window.__allowConnection = true;});
      await page.getByRole('button',{name:'Retry',exact:true}).click();
      await page.getByText('Connected',{exact:true}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.__connectionActions),[]);
      console.log('PASS: WhatsApp read failure does not claim disconnection or offer registration; retry restores existing connection');
    } else {
      await page.goto(`${origin}/today`);
      await page.getByRole('button',{name:'Skip for now',exact:true}).click();
      await page.getByRole('button',{name:'Connect Instagram',exact:true}).waitFor();
      let left = false;
      await page.route('https://www.instagram.com/**', route=>{left=true;return route.abort();});
      await page.getByRole('button',{name:'Connect Instagram',exact:true}).click();
      await page.getByText('Could not save your setup. Try again.',{exact:true}).waitFor();
      assert.equal(left,false);
      await page.evaluate(()=>{window.__allowConnection = true;});
      await page.getByRole('button',{name:'Connect Instagram',exact:true}).click();
      await page.waitForURL(/instagram.com|chrome-error:/).catch(()=>{});
      assert.equal(left,true);
      console.log('PASS: new salon stays in setup after rejected save and can retry the Instagram handoff');
    }
    await ctx.close();
  }
  for (const initial of ['available','unavailable','unknown','connected','instagram-pending']) {
    const ctx=await browser.newContext({viewport:{width:390,height:844}});
    await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await ctx.addInitScript(fetchStubSource());
    await ctx.addInitScript(sessionSeedSource(bundleSupabaseUrl(dist)));
    await ctx.addInitScript(initial=>{
      const base=window.fetch;
      window.__waChecks=0;window.__finishWrites=[];
      const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
      const profile={id:'b1',auth_id:'b1',first_name:'Demo',business_name:'Demo salon',booking_slug:'demo-salon',owner_access_approved: true, onboarding_completed_at:null,trial_ends_at:'2099-01-01',timezone:'Europe/London'};
      window.fetch=async(input,opts={})=>{
        const url=String(input);
        if(url.includes('/rest/v1/beauticians')){
          if(opts.method==='PATCH'){const patch=JSON.parse(opts.body||'{}');window.__finishWrites.push(patch);Object.assign(profile,patch);}
          return json(profile);
        }
        if(url.includes('/api/whatsapp/embedded/availability')){
          window.__waChecks++;
          if(initial==='unknown'&&window.__waChecks===1)return json({},503);
          return json({available:initial==='available'||initial==='unknown',connection_mode:initial==='connected'?'legacy':null});
        }
        if(url.includes('/api/instagram/connect-check'))return json({signup:{available:initial!=='instagram-pending',status:initial==='instagram-pending'?'approval_pending':'available',message:'Connections for new salons are awaiting Meta approval.'}});
        if(url.includes('/api/whatsapp/status'))return json({connected:initial==='connected'});
        if(url.includes('/api/email/status'))return json({providers:[],connection:null});
        return base(input,opts);
      };
    },initial);
    const page=await ctx.newPage();await page.goto(`${origin}/today`);
    await page.getByRole('button',{name:'Skip for now',exact:true}).click();
    await page.getByRole('button',{name:'Continue to Florrie',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Meet your Florrie.',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Add a card now',exact:true}).isVisible(),false,'billing stays optional and collapsed');
    assert.equal(await page.getByRole('button',{name:'Turn on notifications',exact:true}).isVisible(),false,'notification permission stays contextual');
    if(initial==='unavailable'){
      await page.getByText('WhatsApp connection is not available for this account yet.',{exact:false}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Connect WhatsApp →',exact:true}).count(),0);
    }else if(initial==='connected'){
      await page.getByRole('button',{name:'Review WhatsApp →',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Connect WhatsApp →',exact:true}).count(),0);
    }else if(initial==='unknown'){
      await page.getByRole('button',{name:'Retry WhatsApp check',exact:true}).click();
      await page.getByRole('button',{name:'Connect WhatsApp →',exact:true}).waitFor();
    }else if(initial==='instagram-pending'){
      assert.equal(await page.getByRole('button',{name:'Awaiting Meta approval',exact:true}).isEnabled(),false);
    }else await page.getByRole('button',{name:'Connect WhatsApp →',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.__finishWrites.length),0,'checking channel availability must not finish onboarding');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(initial==='available'){
      await page.getByRole('button',{name:'Connect WhatsApp →',exact:true}).click();
      await page.getByRole('group',{name:'Which number will you use?',exact:true}).waitFor();
      assert.match(page.url(),/\/connections\?connect=whatsapp/,'onboarding opens the number choice directly');
    }else await page.getByRole('button',{name:'Continue to Florrie',exact:true}).click();
    await page.waitForFunction(()=>window.__finishWrites.some(row=>row.onboarding_completed_at));
    console.log(`PASS onboarding WhatsApp ${initial}: accurate state, optional connection, completion available`);
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
