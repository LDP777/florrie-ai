// Isolated mobile tests. No salon, provider or native share sheet is used.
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

try {
  for (const engine of ['chromium','webkit']) {
    const browser=await (engine==='webkit'?webkit.launch():launch());
    try {
      for (const width of [320,390]) {
        const ctx=await browser.newContext({viewport:{width,height:width===320?680:844},reducedMotion:'reduce',serviceWorkers:'block'});
        await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
        await ctx.addInitScript(`(() => {
          ${fetchStubSource()}
          ${sessionSeedSource(bundleSupabaseUrl(dist))}
          const fake=window.fetch;
          const client={id:'chat1',first_name:'Testperson',has_instagram:true,instagram_id:'testperson',messaging_autonomy:'just_me'};
          const handoff={client_id:client.id,message_id:'m1',reason:'owner_only',title:'Booking code hasn’t arrived',
            hint:'Check the diary and help them book here.',action:'book',action_label:'Write a reply',can_finish:true};
          window.writes=[];
          window.fetch=async(input,init)=>{
            const u=new URL(input.url||input,location.href), path=u.pathname;
            if (init?.method==='POST' && path.includes('/inbox/')) window.writes.push([path,JSON.parse(init.body)]);
            if(path.endsWith('/activity/week-review')){
              if(window.fail) return Response.json({}, {status:503});
              const result=await fake(input,init);
              if (!u.searchParams.has('end')) return result;
              if(u.searchParams.get('end')!=='2026-08-01') throw Error('wrong week');
              return Response.json({...await result.json(),from:'2026-07-26',to:'2026-08-01',ai_bookings:0,booked_value_pence:0});
            }
            if(path.endsWith('/inbox/waiting'))return Response.json({waiting:[{...handoff,name:client.first_name}],
              deposits:[{id:'a1',name:'Depositperson',starts_at:'2026-08-09T13:00:00Z'}]});
            if(path.endsWith('/inbox/threads'))return Response.json({threads:[]});
            if(path.endsWith('/inbox/thread/chat1'))return Response.json({client,default_channel:'instagram',handoff:window.done?null:handoff,
              messages:[{id:'m1',client_id:'chat1',direction:'inbound',channel:'instagram',body:'My booking code never arrived',message_type:'client',created_at:new Date().toISOString()}],
              drafts:[],appointments:[]});
            if(path.endsWith('/salon-links/chat1'))return Response.json({link:null});
            if(path.endsWith('/inbox/suggestions/chat1'))return Response.json({suggestions:[]});
            if(path.endsWith('/inbox/thread/chat1/handled')){
              if(!window.retry){window.retry=true;return Response.json({},{status:409});}
              window.done=true;
              return Response.json({handled:true});
            }
            return fake(input,init);
          };
          Object.defineProperty(navigator,'share',{value:async ({text})=>{window.shared=text;}});
        })();`);
        const p=await ctx.newPage(),errors=[];
        p.on('pageerror',e=>errors.push(e.message));
        p.setDefaultTimeout(8000);
        const button=name=>p.getByRole('button',{name,exact:typeof name==='string'});
        const shot=async name=>{if(output)await p.screenshot({path:join(output,engine+'-'+width+'-'+name+'.png'),fullPage:true});};
        const fit=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'phone width');
        try {
          await p.goto(origin+'/more');
          await p.getByLabel('Search More tools').fill('Your week');
          await p.locator('a[href="/week-review"]').first().click();
          await p.locator('.wr-hero').waitFor();
          await p.getByText('£95.25',{exact:true}).waitFor();
          assert.equal(await button('Next week').isDisabled(),true);
          await fit(); await shot('report');
          await button('Share highlights').click();
          const shared=await p.evaluate(()=>window.shared);
          assert.match(shared,/3 appointments booked by Florrie/);
          assert.doesNotMatch(shared,/£|Testperson|Depositperson|chat1|9525/);
          await button('Previous week').click();
          await p.getByText('0 confirmed bookings').waitFor();
          assert.equal(await p.locator('.wr-now').count(),0);
          await p.evaluate(()=>window.fail=true);
          await button('Next week').click();
          await p.getByText(/couldn’t load these figures/).waitFor();
          await p.evaluate(()=>window.fail=false);
          await button('Try again').click();
          await p.getByText(/recent chat to check/).click();
          await p.getByText(/booking awaiting a deposit/).click();
          assert.equal(await p.getByRole('link',{name:/Depositperson/}).getAttribute('href'),'/calendar/week?date=2026-08-09&appt=a1');
          await button('Hide client details').click();
          assert.doesNotMatch(await p.locator('.wr').innerText(),/£|Testperson|Depositperson|Share highlights/);
          await p.getByRole('button',{name:'Hide client details',pressed:true}).click();
          await p.getByRole('link',{name:/Testperson/}).click();
          await button('Mark handled').waitFor();
          await button('Help book').waitFor();
          await p.getByText('My booking code never arrived').waitFor();
          await fit(); await shot('handoff');
          await button('Mark handled').click();
          await button('Keep open').click();
          assert.deepEqual(await p.evaluate(()=>window.writes),[]);
          await button('Mark handled').click();
          await button('Yes, handled').click();
          await p.getByText(/conversation changed/).waitFor();
          await button('Mark handled').click();
          await button('Yes, handled').click();
          await p.getByText(/Nothing was sent/).waitFor();
          await button('Mark handled').waitFor({state:'detached'});
          const ack=['/api/inbox/thread/chat1/handled',{message_id:'m1',latest_id:'m1',reason:'owner_only'}];
          assert.deepEqual(await p.evaluate(()=>window.writes),[ack,ack]);
          // Reopen an independent fictional enquiry and follow the real booking shortcut.
          await p.reload();
          await button('Help book').click();
          await p.waitForURL(/calendar\/week/);
          assert.equal(await p.evaluate(()=>history.state.usr?.bookClient?.id),'chat1');
          assert.deepEqual(errors,[]);
          console.log(engine,width,'weekly report, privacy, sharing and handover passed');
        } catch(e){await shot('failure');console.error(p.url(),(await p.locator('body').innerText()).slice(0,700),errors);throw e;}
        finally {await ctx.close();}
      }
    } finally {await browser.close();}
  }
} finally {server.close();}
