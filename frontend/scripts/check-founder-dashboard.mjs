// Actual founder UI and request helper with fictional, intercepted account metadata.
// No production data, provider calls or client records.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { launch } from './lib/browser.mjs';

const root = new URL('..', import.meta.url).pathname;
const output = process.env.VISUAL_OUTPUT_DIR;
const ACTIVITY_NOTE = 'Recorded business activity includes automations. It does not measure app opens, time spent or whether an artist was online.';
if (output) mkdirSync(output, { recursive: true });
const bundle = await build({
  stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';
    import FounderDashboard from './src/pages/FounderDashboard.jsx';
    const mode=new URLSearchParams(location.search).get('mode');
    const session=id=>id?{access_token:'fixture-'+id,user:{id,email:id+'@example.com'}}:null;
    const now='2026-12-02T10:30:00Z';
    const accounts=Array.from({length:25},(_,i)=>({auth_id:'account-'+i,salon_id:i<12?'salon-'+i:null,business_name:i<12?'Studio '+String(i+1).padStart(2,'0'):null,owner_name:'Account owner '+(i+1),email:'owner'+(i+1)+'@example.com',created_at:'2026-11-20T10:00:00Z',last_sign_in_at:'2026-12-01T10:00:00Z',account_type:i<8?'artist':i<12?'pending':i<22?'booking_client':i===22?'incomplete':'unassigned',is_internal:i===24,subscription_status:i<4?'active':i<12?'trialing':null,plan:i<12?'Florrie':null,onboarding_complete:i<8,last_recorded_activity_at:i<6?now:null,counts:{bookings:12,messages:8,ai_actions:3,content_posts:2,clients:20}}));
    const daily=Array.from({length:14},(_,i)=>({date:'2026-11-'+String(i+17),signups:i%3,active_accounts:[1,2,2,3,1,3,4,2,4,4,5,3,6,4][i],appointments_created:i%4+2,messages_sent:i+4,ai_actions:i%3,content_published:i%2}));
    const coverage=[{key:'activity',label:'Recorded business activity',status:'available',detail:'Aggregate records include scheduled automations.'},{key:'tracking',label:'App opens and time spent',status:'unavailable',detail:'No session tracking is enabled.'}];
    const snapshot={generated_at:now,range:{from:'2026-11-03',to:'2026-12-02',timezone:'UTC'},scope:{include_internal:false,excluded_internal:1,note:'One explicitly labelled internal account excluded'},waitlist:{total:26,active:20,no_consent:5,unsubscribed:1,new:26,previous_new:4},accounts:{artists:12,booking_clients:10,incomplete:1,total:24,approved:8,unassigned:1,pending_approval:4,new:9,previous_new:6,recorded_active:6,previous_recorded_active:4,onboarded:8},metrics:[],daily,onboarding:[['business','Business name saved',8],['bookable','At least one bookable priced treatment',7],['hours','Valid working hours',6],['booking_link','Booking link configured',8],['clients','At least one retained client record',7],['stripe','Stripe setup marked complete',5],['forms','Consultation forms created',6],['ai_permission','AI data permission granted',7],['automatic_replies','Automatic replies enabled',4]].map(([key,label,count])=>({key,label,count,denominator:8,filter:{status:'approved'}})),features:[{key:'diary',label:'Diary',accounts:6,events:46,description:'Bookings created during the period.'},{key:'messages',label:'Messages',accounts:5,events:32,description:'Includes automated messages.'}],connections:[{key:'stripe',label:'Stripe payments',connected:5,attention:1,eligible:8,description:'Current connection status'},{key:'email',label:'Email',connected:4,attention:0,eligible:8,description:'Current connection status'}],cohorts:[{cohort:'November 2026',accounts:8,periods:[{period:'Week 0',eligible:8,active:6,percentage:75},{period:'Week 1',eligible:8,active:4,percentage:50},{period:'Week 2',eligible:2,active:1,percentage:50}]}],revenue:{status:'available',source:'Stripe subscriptions and paid invoices',checked_at:now,currency:'GBP',mrr_cents:23200,paid_accounts:8,trial_accounts:4,collected_cents:29000,refunded_cents:2900,net_collected_cents:26100},salon_volume:[{currency:'GBP',recorded_income_cents:146800,refund_cents:4500,net_cents:142300,description:'Recorded salon receipts in the selected period.'}],operations:{jobs:[{key:'aftercare',label:'Aftercare delivery',status:'healthy',last_started_at:now,last_success_at:now,consecutive_failures:0}],queues:[{key:'email',label:'Email delivery',count:2,oldest_at:'2026-12-02T10:20:00Z',status:'pending'}],issues:[{key:'approval',title:'Four salons await approval',detail:'Review the account types before inviting these artists to the platform.',severity:'info',count:4,account_filter:'pending'}]},coverage,definitions:[{key:'registrations',label:'Registrations',description:'Authentication accounts are separate from approved artist profiles.'}]};
    const subscribers=Array.from({length:27},(_,i)=>({id:'launch-'+i,name:'Interested artist '+(i+1),email:'waitlist'+(i+1)+'@example.test',status:i<20||i===26?'active':i<25?'no_consent':'unsubscribed',source:'landing_page',origin:i>=20&&i<25?'legacy':'launch',signed_up_at:now,is_test:i===26}));
    const f=window.fixture={session:session(mode==='signed-out'?null:mode==='denied'?'ordinary':'founder'),requests:[],listeners:new Set(),accounts,snapshot,failAccess:mode==='access-error',failWaitlist:false,failDashboard:false,denyDashboard:false,holdAccount:null,releases:{},exportCount:0,signoutFailure:false,
      change(id){this.session=session(id);this.renderSession(this.session);for(const listener of this.listeners)listener('SIGNED_OUT',this.session);},
    };
    const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
    window.fetch=async(input,options={})=>{
      const url=new URL(input,location.origin);f.requests.push({path:url.pathname,method:options.method,params:Object.fromEntries(url.searchParams),auth:new Headers(options.headers).get('authorization')});
      if(url.pathname==='/api/founder/access')return f.failAccess?json({error:'unavailable'},503):f.session?.user.id==='founder'?json({authorized:true,viewer:{email:'founder@example.com'}}):json({error:'denied'},403);
      if(url.pathname==='/api/founder/dashboard')return f.denyDashboard?json({error:'revoked'},403):f.failDashboard?json({error:'unavailable'},503):json({...f.snapshot,scope:{...f.snapshot.scope,include_internal:url.searchParams.get('include_internal')==='true',note:url.searchParams.get('include_internal')==='true'?'Internal accounts included':'One explicitly labelled internal account excluded'}});
      if(url.pathname==='/api/founder/waitlist-export')return new Response('Name,Email\\r\\nInterested artist 1,waitlist1@example.test\\r\\n',{headers:{'content-type':'text/csv'}});
      if(url.pathname==='/api/founder/waitlist'){
        if(f.failWaitlist)return json({error:'Waitlist unavailable'},503);
        const all=subscribers.filter(a=>url.searchParams.get('include_internal')==='true'||!a.is_test);
        const search=url.searchParams.get('search')||'',status=url.searchParams.get('status')||'active';
        const items=all.filter(a=>(status==='all'||a.status===status)&&(a.name+' '+a.email).toLowerCase().includes(search.toLowerCase()));
        const page=Number(url.searchParams.get('page'))||1,limit=Number(url.searchParams.get('limit'))||20;
        if(search==='slow')await new Promise(resolve=>f.releases.waitlistSlow=resolve);
        return json({generated_at:now,summary:{total:all.length,active:all.filter(a=>a.status==='active').length,no_consent:5,unsubscribed:1,new:all.length,previous_new:4},items:search==='slow'?[{...subscribers[0],name:'STALE WAITLIST RESPONSE'}]:items.slice((page-1)*limit,page*limit),total:items.length,page,limit});
      }
      if(url.pathname==='/api/founder/accounts-export'){f.exportCount++;return new Response('Account,Email\\r\\nStudio 01,owner1@example.com\\r\\n',{headers:{'content-type':'text/csv'}});}
      if(url.pathname==='/api/founder/accounts'){
        let items=accounts.filter(a=>url.searchParams.get('include_internal')==='true'||!a.is_internal);
        const search=url.searchParams.get('search')||'',status=url.searchParams.get('status');
        items=items.filter(a=>(a.business_name+' '+a.owner_name+' '+a.email).toLowerCase().includes(search.toLowerCase()));
        if(status==='artists')items=items.filter(a=>['artist','pending'].includes(a.account_type));if(status==='approved')items=items.filter(a=>a.account_type==='artist');if(status==='pending')items=items.filter(a=>a.account_type==='pending');if(status==='unassigned')items=items.filter(a=>a.account_type==='unassigned');if(status==='active')items=items.filter(a=>a.last_recorded_activity_at);if(status==='past_due')items=[];
        const page=Number(url.searchParams.get('page'))||1,limit=Number(url.searchParams.get('limit'))||20;
        if(search==='slow')await new Promise(resolve=>f.releases.slow=resolve);
        return json({generated_at:now,items:search==='slow'?[{...accounts[0],business_name:'STALE SEARCH RESPONSE'}]:items.slice((page-1)*limit,page*limit),total:items.length,page,limit});
      }
      if(url.pathname.startsWith('/api/founder/accounts/')){
        const id=url.pathname.split('/').pop();if(f.holdAccount===id)await new Promise(resolve=>f.releases[id]=resolve);
        const account=accounts.find(a=>a.auth_id===id);return account?json({generated_at:now,account,range:f.snapshot.range,metrics:[],features:[],connections:f.snapshot.connections,daily,activity:[{key:'bookings',label:'Bookings created',count:12,at:now}],issues:[],coverage}):json({error:'missing'},404);
      }
      throw Error('Unexpected request '+url.pathname);
    };
    function Harness(){const[s,setSession]=useState(f.session);f.renderSession=setSession;return <MemoryRouter initialEntries={['/founder']}><FounderDashboard session={s}/></MemoryRouter>;}
    createRoot(document.getElementById('root')).render(<Harness/>);
  ` },
  bundle: true, write: false, outfile: 'founder-fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' }, loader: { '.svg': 'dataurl' },
  plugins: [{ name: 'fictional-founder-session', setup(b) {
    b.onResolve({ filter: /\/lib\/(supabase|config)\.js$/ }, args => ({ path: basename(args.path), namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: path === 'config.js' ? 'export const API_BASE="";' : `export const supabase={auth:{getSession:async()=>({data:{session:fixture.session}}),onAuthStateChange:fn=>{fixture.listeners.add(fn);return{data:{subscription:{unsubscribe:()=>fixture.listeners.delete(fn)}}}},signOut:async()=>{if(fixture.signoutFailure)return{error:Error('failed')};fixture.change(null);return{error:null}}}};` }));
  } }],
});
const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
const tokens = [...readFileSync(join(root, 'index.html'), 'utf8').matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).join('\n');
const styles = readFileSync(join(root, 'src/index.css'), 'utf8').replace(/@import[^;]+;/g, '');
const axeScript = readFileSync(join(root, '../node_modules/axe-core/axe.min.js'), 'utf8');
const server = http.createServer((req, res) => {
  if (req.url === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); return res.end(js); }
  if (req.url === '/playfair.woff2') { res.setHeader('content-type', 'font/woff2'); return res.end(readFileSync(join(root, 'public/florrie-landing/fonts/playfair-display-latin-500-normal.woff2'))); }
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><html lang="en"><head><title>Founder dashboard test</title><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${tokens}\n${styles}\n${css}\n@font-face{font-family:'Playfair Display';font-weight:500;src:url('/playfair.woff2')}body{margin:0}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`, browser = await launch(), contexts = [], errors = [], external = [];
async function visit(mode = '', width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 1050 }, reducedMotion: 'reduce', acceptDownloads: true }); contexts.push(context);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : (external.push(route.request().url()), route.abort()));
  const page = await context.newPage(); page.setDefaultTimeout(10_000); page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/?mode=${mode}`); return page;
}
async function fits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page overflow at ${page.viewportSize().width}px`);
}
async function shot(page, name) { await fits(page); if (output) await page.screenshot({ path: join(output, `${name}.png`), fullPage: name !== 'account-drawer-mobile' }); }
async function accessible(page) {
  await page.addScriptTag({ content: axeScript });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } })).violations.map(item => ({ id: item.id, impact: item.impact, nodes: item.nodes.map(node => node.target) })));
  assert.deepEqual(violations, [], 'WCAG A/AA checks');
}
const nav = (page, name) => page.getByRole('navigation', { name: 'Founder sections' }).getByRole('button', { name, exact: true });
try {
  const out = await visit('signed-out', 390); await out.getByRole('heading', { name: 'Sign in to continue.' }).waitFor();
  assert.deepEqual(await out.evaluate(() => fixture.requests), []); assert.equal(await out.getByRole('link', { name: 'Sign in' }).getAttribute('href'), '/founder/login');
  const denied = await visit('denied'); await denied.getByRole('heading', { name: 'Founder access required.' }).waitFor();
  assert.deepEqual(await denied.evaluate(() => fixture.requests.map(r => r.path)), ['/api/founder/access']); assert.equal(await denied.locator('.founder-metric').count(), 0);
  await denied.getByRole('button', { name: 'Switch account' }).click(); await denied.getByRole('heading', { name: 'Sign in to continue.' }).waitFor();
  console.log('PASS signed-out performs no founder fetch, denied session checks access only, account switch clears identity');

  const failedAccess = await visit('access-error'); await failedAccess.getByRole('heading', { name: 'Access check unavailable.' }).waitFor();
  await failedAccess.evaluate(() => { fixture.failAccess = false; }); await failedAccess.getByRole('button', { name: 'Try again' }).click(); await failedAccess.getByText('Approved artists', { exact: true }).first().waitFor();
  console.log('PASS failed access check retries without fetching privileged data first');

  const page = await visit(); await page.getByRole('heading', { name: 'A clear view of Florrie.' }).waitFor(); await page.locator('.founder-metrics').waitFor();
  assert.match(await page.locator('.founder-metrics').innerText(), /Approved artists\s+8/); assert.match(await page.locator('.founder-population').innerText(), /12 artist accounts/);
  assert.equal(await page.evaluate(() => fixture.requests.every(request => request.method === 'POST')), true, 'Read POSTs bypass older GET-caching service workers');
  assert.match(await page.locator('.founder-metrics').innerText(), /£232.00/); assert.equal(await page.locator('.founder-setup-check:visible').count(), 3); await page.getByText('Show 6 more setup checks', { exact: true }).click(); assert.equal(await page.locator('.founder-setup-check:visible').count(), 9); await page.getByText('Show 6 more setup checks', { exact: true }).click(); await shot(page, 'overview-desktop'); await accessible(page);
  await page.getByRole('button', { name: '7 days', exact: true }).click(); await page.waitForFunction(() => fixture.requests.filter(r => r.path.endsWith('/dashboard')).length >= 2);
  const period = await page.evaluate(() => fixture.requests.filter(r => r.path.endsWith('/dashboard')).at(-1).params); assert.equal((Date.parse(period.to) - Date.parse(period.from)) / 86400000, 6);
  await page.getByRole('button', { name: 'Custom', exact: true }).click(); await page.getByLabel('From', { exact: true }).fill('2026-11-01'); await page.getByLabel('To', { exact: true }).fill('2026-11-14'); await page.getByRole('button', { name: 'Apply dates' }).click();
  await page.waitForFunction(() => fixture.requests.some(r => r.params.from === '2026-11-01' && r.params.to === '2026-11-14'));
  console.log('PASS category counts stay separate, revenue uses minor units, UTC preset and custom filters reach the API');

  await nav(page, 'Accounts').click(); await page.getByRole('button', { name: 'Studio 01', exact: false }).waitFor();
  assert.equal(await page.getByLabel('Account filter').inputValue(),'artists');
  assert.equal(await page.locator('.founder-directory-table tbody tr').count(),12);
  await page.getByLabel('Account filter').selectOption('all');
  await page.waitForFunction(()=>document.querySelectorAll('.founder-directory-table tbody tr').length===20);
  await page.getByRole('button', { name: 'Next', exact: true }).click(); await page.getByText('Page 2', { exact: true }).waitFor(); await page.getByRole('button', { name: 'Account owner 21', exact: false }).waitFor();
  assert.equal(await page.locator('.founder-directory-table tbody tr').count(), 4);
  await page.getByLabel('Include internal & test accounts').check(); await page.getByRole('button', { name: 'Next', exact: true }).click(); await page.getByRole('button', { name: 'Account owner 25', exact: false }).waitFor();
  await page.getByLabel('Search accounts').fill('Studio 02'); await page.getByRole('button', { name: 'Studio 02', exact: false }).waitFor(); assert.equal(await page.locator('.founder-directory-table tbody tr').count(), 1);
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export accounts' }).click(); const file = await download; assert.equal(file.suggestedFilename(), 'florrie-founder-accounts.csv');
  assert.deepEqual(await page.evaluate(() => fixture.requests.find(r => r.path.endsWith('/accounts-export')).params), { from: '2026-11-01', to: '2026-11-14', include_internal: 'true', search: 'Studio 02', status: 'all' });
  await page.getByLabel('Search accounts').fill('slow'); await page.waitForFunction(() => Boolean(fixture.releases.slow)); await page.getByLabel('Search accounts').fill('Studio 03'); await page.getByRole('button', { name: 'Studio 03', exact: false }).waitFor(); await page.evaluate(() => fixture.releases.slow());
  await page.waitForTimeout(50); assert.equal(await page.getByText('STALE SEARCH RESPONSE').count(), 0); assert.equal(await page.locator('.founder-directory-table tbody tr').count(), 1);
  console.log('PASS all-account pagination, internal toggle, search, audited filtered CSV and stale search response protection');

  await page.getByLabel('Search accounts').fill('Studio'); await page.getByRole('button', { name: 'Studio 01', exact: false }).waitFor();
  await page.evaluate(() => { fixture.holdAccount = 'account-0'; }); const first = page.getByRole('button', { name: 'Studio 01', exact: false }); await first.click(); await page.waitForFunction(() => Boolean(fixture.releases['account-0']));
  await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'hidden' }); assert.equal(await first.evaluate(el => el === document.activeElement), true);
  await page.getByRole('button', { name: 'Studio 02', exact: false }).click(); const dialog = page.getByRole('dialog'); await dialog.getByRole('heading', { name: 'Studio 02' }).waitFor(); await page.evaluate(() => fixture.releases['account-0']()); await page.waitForTimeout(50);
  assert.equal(await dialog.getByRole('heading', { name: 'Studio 01' }).count(), 0); await dialog.getByText('Authentication sign-ins are not a measure of app opens.').waitFor();
  for (let i = 0; i < 9; i++) await page.keyboard.press('Tab'); assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
  await page.setViewportSize({ width: 390, height: 844 }); await shot(page, 'account-drawer-mobile'); await accessible(page); await page.keyboard.press('Escape');
  await shot(page, 'accounts-mobile'); console.log('PASS stale account details discarded, native dialog traps keyboard, Escape restores row focus, 390px drawer and directory fit');

  await nav(page, 'Overview').click(); await page.locator('.founder-metrics').waitFor(); await shot(page, 'overview-mobile'); await accessible(page);
  assert.equal(await page.locator('.founder-refresh').getByText(/Updated/).isVisible(), true, 'Current data timestamp stays visible on mobile');
  for (const section of ['Activity', 'Revenue', 'Operations']) { await nav(page, section).click(); await shot(page, `${section.toLowerCase()}-mobile`); }
  await nav(page, 'Activity').click(); await page.getByText(ACTIVITY_NOTE, { exact: true }).waitFor(); await page.getByText('View daily figures', { exact: true }).click(); await page.getByRole('button', { name: 'View 2026-11-17', exact: true }).click(); await page.getByRole('heading', { name: 'The people behind the accounts.' }).waitFor(); assert.equal(await page.getByLabel('Account filter').inputValue(), 'active');
  await page.waitForFunction(() => fixture.requests.some(r => r.path.endsWith('/accounts') && r.params.from === '2026-11-17' && r.params.to === '2026-11-17' && r.params.status === 'active'));
  console.log('PASS all five sections fit mobile and keyboard-accessible daily figures drill into the same activity period');

  await nav(page, 'Revenue').click(); await page.evaluate(() => { fixture.snapshot.revenue = { status: 'unavailable', currency: 'GBP', mrr_cents: null, paid_accounts: null, trial_accounts: null, collected_cents: null, refunded_cents: null, net_collected_cents: null, reason: 'Stripe is unavailable.' }; });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await page.getByText('Stripe is unavailable.').waitFor(); assert.equal(await page.locator('.founder-revenue-metrics').getByText('Unknown', { exact: true }).count(), 3); assert.doesNotMatch(await page.locator('.founder-revenue-metrics').innerText(), /£0.00/);
  await page.evaluate(() => { fixture.failDashboard = true; }); await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await page.getByRole('alert').waitFor(); assert.equal(await page.getByRole('heading', { name: 'Florrie subscription revenue', exact: true }).count(), 0);
  await page.evaluate(() => { fixture.failDashboard = false; }); await page.getByRole('button', { name: 'Try again' }).click(); await page.getByText('Stripe is unavailable.').waitFor();
  await page.evaluate(() => { fixture.denyDashboard = true; }); await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await page.getByRole('heading', { name: 'Founder access required.' }).waitFor(); assert.equal(await page.locator('.founder-panel').count(), 0);
  console.log('PASS unknown revenue never becomes zero, source failure removes stale data, retry works, revoked access clears all data');

  const audience=await visit();await audience.locator('.founder-metrics').waitFor();
  assert.match(await audience.locator('.founder-metrics').innerText(),/New artist accounts\s+9/);
  assert.match(await audience.locator('.founder-metrics').innerText(),/Launch waitlist\s+20/);
  await nav(audience,'Waitlist').click();await audience.getByText('waitlist1@example.test',{exact:true}).waitFor();
  assert.equal(await audience.getByLabel('Subscriber filter').inputValue(),'active');assert.equal(await audience.locator('.founder-directory-table tbody tr').count(),20);
  await shot(audience,'waitlist-desktop');await accessible(audience);
  await audience.getByLabel('Subscriber filter').selectOption('all');await audience.getByRole('button',{name:'Next',exact:true}).click();await audience.getByText('waitlist26@example.test',{exact:true}).waitFor();
  await audience.getByLabel('Search waitlist').fill('waitlist1@');await audience.getByText('waitlist1@example.test',{exact:true}).waitFor();assert.equal(await audience.locator('.founder-directory-table tbody tr').count(),1);
  const listDownload=audience.waitForEvent('download');await audience.getByRole('button',{name:'Export list',exact:true}).click();assert.equal((await listDownload).suggestedFilename(),'florrie-launch-waitlist.csv');
  assert.match(await audience.locator('.founder-caption').last().innerText(),/not subscribed/);
  await audience.getByLabel('Search waitlist').fill('slow');await audience.waitForFunction(()=>Boolean(fixture.releases.waitlistSlow));
  await audience.getByLabel('Search waitlist').fill('waitlist2@');await audience.getByText('waitlist2@example.test',{exact:true}).waitFor();await audience.evaluate(()=>fixture.releases.waitlistSlow());await audience.waitForTimeout(50);assert.equal(await audience.getByText('STALE WAITLIST RESPONSE').count(),0);
  await audience.getByLabel('Search waitlist').fill('');await audience.getByLabel('Subscriber filter').selectOption('no_consent');await audience.getByText('waitlist21@example.test',{exact:true}).waitFor();assert.equal(await audience.locator('.founder-directory-table tbody tr').count(),5);
  await audience.setViewportSize({width:390,height:844});await shot(audience,'waitlist-mobile');await accessible(audience);
  await audience.evaluate(()=>{fixture.failWaitlist=true});await audience.getByRole('button',{name:'Refresh',exact:true}).click();await audience.getByRole('alert').waitFor();assert.equal(await audience.getByText('waitlist21@example.test').count(),0);
  await audience.evaluate(()=>{fixture.failWaitlist=false});await audience.getByRole('button',{name:'Try again',exact:true}).click();await audience.getByText('waitlist21@example.test',{exact:true}).waitFor();
  await audience.evaluate(()=>fixture.change('ordinary'));await audience.getByRole('heading',{name:'Founder access required.'}).waitFor();assert.equal(await audience.getByText('waitlist21@example.test').count(),0);
  console.log('PASS artist-only defaults, waitlist filters/pagination/export, mobile accessibility, failed source and account-change privacy');
  const changed = await visit(); await changed.locator('.founder-metrics').waitFor(); await changed.evaluate(() => fixture.change('ordinary')); await changed.getByRole('heading', { name: 'Founder access required.' }).waitFor(); assert.equal(await changed.locator('.founder-metric').count(), 0);
  const signingOut = await visit(); await signingOut.locator('.founder-metrics').waitFor(); await signingOut.evaluate(() => { fixture.signoutFailure = true; }); await signingOut.getByRole('button', { name: 'Sign out', exact: true }).click(); await signingOut.getByText('Could not sign out. Try again.').waitFor(); assert.equal(await signingOut.locator('.founder-panel').count(), 0); await signingOut.evaluate(() => { fixture.signoutFailure = false; }); await signingOut.getByRole('button', { name: 'Switch account' }).click(); await signingOut.getByRole('heading', { name: 'Sign in to continue.' }).waitFor();
  assert.deepEqual(errors, []); assert.deepEqual(external, []); console.log('PASS account change clears founder content, no browser errors or external requests');
} finally {
  for (const context of contexts) { await context.unrouteAll({ behavior: 'wait' }); await context.close(); }
  await browser.close(); await new Promise(resolve => server.close(resolve));
}
