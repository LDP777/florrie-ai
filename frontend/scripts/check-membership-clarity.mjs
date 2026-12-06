// Actual pages with synthetic records. No provider, payment or production access.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import { launch } from './lib/browser.mjs';
import { setupChecklist, replySettings } from '../../backend/src/lib/setup-readiness.js';
import { contrast } from '../src/lib/brand-colour.js';

const root = new URL('../', import.meta.url).pathname;
const store = `
const owner = {id:'fictional-salon',auth_id:'fictional-user'};
const initial = {
 plans:[{id:'basic',name:'Brow care',price_cents:3000,benefits:['Priority enquiries']},{id:'extra',name:'Extra care',price_cents:10000,benefits:[]}],
 members:[{id:'casey',membership_id:'basic',status:'active',clients:{first_name:'Casey',last_name:'Client'}},{id:'sam',membership_id:'extra',status:'paused',clients:{first_name:'Sam',last_name:'Client'}},{id:'unknown',membership_id:'extra',status:null,clients:{first_name:'Unknown',last_name:'Status'}}]
};
window.fixture={...JSON.parse(sessionStorage.getItem('membership-records')||JSON.stringify(initial)),writes:[],failRead:false,failCreate:false,failUpdate:false};
const persist=()=>sessionStorage.setItem('membership-records',JSON.stringify({plans:window.fixture.plans,members:window.fixture.members}));
export const useBeautician=()=>({beautician:owner,loading:false});
export const supabase={auth:{getSession:async()=>({data:{session:{access_token:'fixture',user:{id:'fictional-user'}}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};
export const fetchRowsStrict=async(table,ownerId)=>{if(ownerId!==owner.id)throw Error('Wrong owner');if(window.fixture.failRead)throw Error('Synthetic load failure');return table==='client_memberships'?window.fixture.plans:window.fixture.members;};
export const insertRow=async(table,input)=>{if(window.fixture.failCreate)throw Error('Synthetic create failure');if(table!=='client_memberships'||input.beautician_id!==owner.id)throw Error('Unexpected write');const row={id:'created-plan',...input};window.fixture.writes.push({table,input});window.fixture.plans.push(row);persist();return row;};
export const updateRow=async(table,id,changes)=>{if(window.fixture.failUpdate)throw Error('Synthetic update failure');if(table!=='membership_subscriptions')throw Error('Unexpected write');window.fixture.writes.push({table,id,changes});const row=window.fixture.members.find(m=>m.id===id);Object.assign(row,changes);persist();return row;};
`;
const entry = `
import React from 'react';import {createRoot} from 'react-dom/client';import {BrowserRouter,useLocation,Routes,Route} from 'react-router-dom';
import ClientMemberships from './src/pages/ClientMemberships.jsx';import PublicMembership from './src/pages/PublicMembership.jsx';import SetupHub from './src/pages/SetupHub.jsx';import {ThemeProvider} from './src/lib/theme.jsx';import './src/index.css';
function Harness(){const l=useLocation();return l.pathname==='/setup'?<SetupHub/>:l.pathname==='/memberships'?<ClientMemberships/>:l.pathname.startsWith('/memberships/')?<Routes><Route path='/memberships/manage' element={<PublicMembership/>}/><Route path='/memberships/:planId' element={<PublicMembership/>}/></Routes>:<div>Destination: {l.pathname}{l.search}</div>;}
createRoot(document.getElementById('root')).render(<ThemeProvider><BrowserRouter><Harness/></BrowserRouter></ThemeProvider>);
`;
const out = await build({
 stdin:{contents:entry,resolveDir:root,loader:'jsx'},bundle:true,write:false,outfile:'/tmp/florrie-membership-fixture/app.js',
 format:'iife',platform:'browser',jsx:'automatic',define:{'import.meta.env':JSON.stringify({DEV:false})},
 plugins:[{name:'fixtures',setup(b){
  b.onResolve({filter:/\/lib\/supabase\.js$/},()=>({path:'store',namespace:'fixture'}));
  b.onResolve({filter:/\/lib\/config\.js$/},()=>({path:'config',namespace:'fixture'}));
  b.onResolve({filter:/\/lib\/booking-auth\.js$/},()=>({path:'booking',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='store'?store:a.path==='booking'?'export const bookingHeaders=async()=>({});export const bookingAuth={auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};':'export const API_BASE="";',loader:'js'}));
 }}],
});
let channels = {};
const requests = [];
let subscriptions=[],failBillingCancel=false,failCheckout=false,publicMembership=null;
const server = http.createServer(async(req,res)=>{
 let body=null;if(req.method!=='GET'){let raw='';for await(const chunk of req)raw+=chunk;body=raw?JSON.parse(raw):{};}
 requests.push({url:req.url,method:req.method,body});
 const json=(data,status=200)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(data));};
 const origin=`http://${req.headers.host}`;
 if(req.url==='/api/membership-billing/owner')return json({subscriptions,signup_base_url:origin+'/memberships'});
 if(req.url.startsWith('/api/membership-billing/owner/plans/'))return json({billing_enabled:body.billing_enabled,signup_url:origin+'/memberships/basic'});
 if(req.url.startsWith('/api/membership-billing/owner/subscriptions/')){
  if(failBillingCancel)return json({error:'Cancellation could not be confirmed. Try again.'},503);
  subscriptions[0].cancel_at_period_end=true;return json(subscriptions[0]);
 }
 if(req.url==='/api/membership-billing/public/plans/basic')return json({id:'basic',name:'Brow care',business_name:'Fictional artist',amount_cents:3000,benefits:['Priority enquiries']});
 if(req.url==='/api/membership-billing/public/plans/basic/checkout'){
  if(failCheckout)return json({error:'Checkout could not be confirmed. Keep your link and try again.'},503);
  publicMembership={plan_name:'Brow care',business_name:'Fictional artist',amount_cents:3000,status:'active',can_cancel:true,cancel_at_period_end:false,current_period_end:'2027-01-02T00:00:00Z',benefits:['Priority enquiries']};
  return json({url:origin+'/memberships/manage#'+body.management_token});
 }
 if(req.url==='/api/membership-billing/public/manage')return json(publicMembership);
 if(req.url==='/api/membership-billing/public/cancel'){
  if(failBillingCancel)return json({error:'Cancellation could not be confirmed. Try again.'},503);
  publicMembership.cancel_at_period_end=true;return json(publicMembership);
 }
 if(req.url==='/api/setup/status'||req.url==='/api/whatsapp/meta-templates/starter-pack'){
  res.setHeader('content-type','application/json');
  const status={business:{},services:{},channels,clients:{},protection:{},money:{},replies:replySettings({})};status.readiness=setupChecklist(status,{});return res.end(JSON.stringify(status));
 }
 const file=out.outputFiles.find(f=>f.path.endsWith(req.url));
 if(file){res.setHeader('content-type',req.url.endsWith('.css')?'text/css':'text/javascript');return res.end(file.text);}
 res.setHeader('content-type','text/html');
 res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>');
}).listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const browser = await launch();
try {
 const origin=`http://127.0.0.1:${server.address().port}`;
 const ctx=await browser.newContext({viewport:{width:390,height:844}});
 await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const page=await ctx.newPage();const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(message.type()==='error'&&/cannot be a descendant|cannot contain a nested|hydration/i.test(message.text()))errors.push(message.text());});
 await page.goto(`${origin}/memberships`);
 await page.getByText('Active plan value',{exact:true}).waitFor();
 await page.getByText('Active plan value',{exact:true}).locator('..').getByText('£30.00',{exact:true}).waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/Monthly Recurring|plans bill monthly|steady income/);
 await page.getByText('Let clients join with monthly payments',{exact:true}).waitFor();
 await page.getByText(/Existing manual records keep their current payment arrangements/).waitFor();

 // Failure must retain owner input; success persists a plan without inventing a billing interval.
 await page.getByRole('button',{name:'+ Create New Plan',exact:true}).click();
 await page.getByLabel('Plan name',{exact:true}).fill('Fictional care plan');
 await page.getByLabel('Plan price in pounds',{exact:true}).fill('19.95');
 await page.getByLabel('Perks, one per line',{exact:true}).fill('A fictional perk');
 await page.evaluate(()=>{window.fixture.failCreate=true;});
 await page.getByRole('button',{name:'Create Plan',exact:true}).click();
 await page.getByText('Could not create this plan. Your details are still here.',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Plan name',{exact:true}).inputValue(),'Fictional care plan');
 assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
 await page.evaluate(()=>{window.fixture.failCreate=false;});
 await page.getByRole('button',{name:'Create Plan',exact:true}).click();
 await page.getByText('Fictional care plan',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.fixture.writes),[{
  table:'client_memberships',input:{beautician_id:'fictional-salon',name:'Fictional care plan',price_cents:1995,benefits:[{type:'perk',label:'A fictional perk'}],is_active:true},
 }]);
 await page.reload();
 await page.getByText('Fictional care plan',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.fixture.plans.length),3);
 console.log('PASS: failed plan save retains details; successful save/reload preserves the stored price and perks without a billing promise');

 await page.getByRole('button',{name:'Members',exact:true}).click();
 const casey=page.locator('article').filter({hasText:'Casey Client'});
 const unknown=page.locator('article').filter({hasText:'Unknown Status'});
 await unknown.getByText('unknown',{exact:true}).waitFor();
 await casey.getByRole('button',{expanded:false}).click();
 await casey.getByText('Recorded next payment',{exact:true}).waitFor();
 assert.equal(await page.locator('button button').count(),0);
 await page.evaluate(()=>{window.fixture.failUpdate=true;});
 await casey.getByRole('button',{name:'Mark paused',exact:true}).click();
 await page.getByText('Could not update this membership. Please try again.',{exact:true}).waitFor();
 await casey.getByText('active',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
 await page.evaluate(()=>{window.fixture.failUpdate=false;});
 await casey.getByRole('button',{name:'Mark paused',exact:true}).click();
 await casey.getByText('paused',{exact:true}).waitFor();
 await page.getByText('Active plan value',{exact:true}).locator('..').getByText('£0.00',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.fixture.writes),[{table:'membership_subscriptions',id:'casey',changes:{status:'paused'}}]);
 await page.reload();await page.getByRole('button',{name:'Members',exact:true}).click();
 await casey.getByRole('button',{expanded:false}).click();
 await casey.getByRole('button',{name:'Mark active',exact:true}).click();
 await casey.getByText('active',{exact:true}).waitFor();
 await casey.getByRole('button',{name:'Mark cancelled',exact:true}).click();
 await casey.getByText('cancelled',{exact:true}).waitFor();
 const writes=await page.evaluate(()=>window.fixture.writes);
 assert.deepEqual(writes[0],{table:'membership_subscriptions',id:'casey',changes:{status:'active'}});
 assert.equal(writes[1].changes.status,'cancelled');
 assert.ok(Number.isFinite(Date.parse(writes[1].changes.cancelled_at)));
 assert.equal(await page.evaluate(()=>window.fixture.members.length),3);
 assert.equal(await casey.getByRole('button',{name:'Mark cancelled',exact:true}).count(),0);
 await page.reload();await page.getByRole('button',{name:'Members',exact:true}).click();
 await casey.getByText('cancelled',{exact:true}).waitFor();
 console.log('PASS: missing status stays unknown; rejected status change stays active; pause/resume/cancel persist records without deleting them');

 await page.locator('article').filter({hasText:'Sam Client'}).getByRole('button',{expanded:false}).click();
 const goldText=await page.getByText('Extra care',{exact:true}).first().evaluate(el=>getComputedStyle(el).color);
 const goldHex='#'+goldText.match(/\d+/g).slice(0,3).map(v=>Number(v).toString(16).padStart(2,'0')).join('');
 assert.ok(contrast(goldHex,'#FFFCF9')>=4.5,'plan text must remain readable on its card');
 mkdirSync('/tmp/florrie-membership-check',{recursive:true});
 await page.screenshot({path:'/tmp/florrie-membership-check/phone.png',fullPage:true});
 for(const width of [320,390,820,1280]){
  await page.setViewportSize({width,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`membership overflow at ${width}`);
 }
 await page.getByRole('button',{name:'How it works',exact:true}).click();
 await page.getByRole('heading',{name:'Monthly memberships',exact:true}).waitFor();
 await page.getByText(/Manual records keep their separate payment arrangements/).waitFor();

 // Publishing is explicit and does not convert existing manual records.
 await page.getByRole('button',{name:'Plans',exact:true}).click();
 await page.getByRole('button',{name:'Enable monthly signup',exact:true}).first().click();
 await page.getByLabel('Signup link for Brow care',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Signup link for Brow care').inputValue(),origin+'/memberships/basic');
 assert.equal(requests.filter(r=>r.url.includes('/owner/plans/')&&r.method==='PATCH').at(-1).body.billing_enabled,true);
 assert.equal(await page.evaluate(()=>window.fixture.members.length),3);
 await page.getByRole('button',{name:'Close new signups',exact:true}).click();
 await page.getByRole('button',{name:'Enable monthly signup',exact:true}).first().waitFor();

 subscriptions=[{id:'recurring-casey',membership_id:'basic',name:'Recurring Client',amount_cents:3000,status:'active',current_period_end:'2027-01-02T00:00:00Z',cancel_at_period_end:false}];
 await page.reload();await page.getByRole('button',{name:'Members',exact:true}).click();
 const recurring=page.locator('article').filter({hasText:'Recurring Client'});
 await recurring.getByRole('button',{expanded:false}).click();
 assert.equal(await recurring.getByRole('button',{name:'Mark paused',exact:true}).count(),0);
 await recurring.getByRole('button',{name:'Stop renewals',exact:true}).click();
 failBillingCancel=true;await recurring.getByRole('button',{name:'Confirm stop renewals',exact:true}).click();
 await page.getByText('Cancellation could not be confirmed. Try again.',{exact:true}).waitFor();
 await recurring.getByText('active',{exact:true}).waitFor();
 failBillingCancel=false;await recurring.getByRole('button',{name:'Confirm stop renewals',exact:true}).click();
 await recurring.getByText('ending',{exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:'/tmp/florrie-membership-check/recurring-owner.png',fullPage:true});
 console.log('PASS: publishing requires an owner action; monthly cancellation retries preserve provider status and manual records');
 subscriptions=[];

 // A missing active plan must not contribute a fabricated zero to the total.
 await page.evaluate(()=>sessionStorage.setItem('membership-records',JSON.stringify({plans:[],members:[{id:'orphan',membership_id:'missing',status:'active',client_name:'Fictional missing plan'}]})));
 await page.reload();await page.getByText('Not available',{exact:true}).waitFor();
 await page.getByText('A plan or price is missing from an active record.',{exact:true}).waitFor();
 await page.evaluate(()=>sessionStorage.setItem('membership-records',JSON.stringify({plans:[],members:[]})));
 await page.reload();await page.getByRole('heading',{name:'No membership plans yet',exact:true}).waitFor();
 await page.getByRole('button',{name:'Members',exact:true}).click();
 await page.getByText('Share a plan’s signup link to let clients join. Your manual records also appear here.',{exact:true}).waitFor();
 console.log('PASS: empty and incomplete manual records show their limits');

 await page.goto(origin+'/memberships/basic');await page.getByRole('heading',{name:'Brow care',exact:true}).waitFor();
 await page.screenshot({path:'/tmp/florrie-membership-check/public-signup.png',fullPage:true});
 const checkoutButton=page.getByRole('button',{name:'Continue to secure checkout',exact:true});
 assert.equal(await checkoutButton.isDisabled(),true);
 await page.getByLabel('Your name',{exact:true}).fill('Fictional Purchaser');
 await page.getByLabel('Email for your membership',{exact:true}).fill('fictional@example.test');
 await page.getByRole('checkbox').check();failCheckout=true;await checkoutButton.click();
 await page.getByText('Checkout could not be confirmed. Keep your link and try again.',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Your name',{exact:true}).inputValue(),'Fictional Purchaser');
 const firstAttempt=requests.filter(r=>r.url.endsWith('/basic/checkout')).at(-1).body;
 assert.equal(firstAttempt.accept_recurring,true);assert.equal(firstAttempt.agreed_amount_cents,3000);
 failCheckout=false;await checkoutButton.click();
 await page.getByText('Membership active',{exact:true}).waitFor();
 const secondAttempt=requests.filter(r=>r.url.endsWith('/basic/checkout')).at(-1).body;
 assert.equal(secondAttempt.request_id,firstAttempt.request_id);assert.equal(secondAttempt.management_token,firstAttempt.management_token);
 assert.ok(new URL(page.url()).hash.match(/^#[a-f0-9]{64}$/));
 assert.ok(requests.every(r=>!r.url.includes(firstAttempt.management_token)),'management token must stay out of request URLs');
 await page.getByRole('button',{name:'Stop renewals',exact:true}).click();
 failBillingCancel=true;await page.getByRole('button',{name:'Confirm stop renewals',exact:true}).click();
 await page.getByText('Cancellation could not be confirmed. Try again.',{exact:true}).waitFor();
 failBillingCancel=false;await page.getByRole('button',{name:'Confirm stop renewals',exact:true}).click();
 await page.getByText('Renewals stopped',{exact:true}).waitFor();
 await page.screenshot({path:'/tmp/florrie-membership-check/public-membership.png',fullPage:true});
 for(const width of [320,390,820]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`public membership overflow at ${width}`);}
 assert.equal(requests.some(r=>r.url.includes('/auth/')),false,'buying must not require email OTP');
 console.log('PASS: consent, same-attempt retry, private fragment status and cancellation work without provider requests or mandatory email codes');

 // The checklist itself chooses the destination; root separately tests Settings sections.
 const links=[['Business details','/business'],['Working hours','/settings?section=hours'],['Booking link','/business?tab=booking'],['Cancellation terms','/settings?section=policy'],['Connect & check an enquiry','/connections'],['Choose how Florrie replies','/settings?section=ai'],['Card payments','/settings?section=payments']];
 for(const channelState of [{},{sms:true},{whatsapp:true,instagram:true}]){
  channels=channelState;
  for(const [label,section] of links){
   await page.goto(`${origin}/setup`);
   await page.getByText('All setup checks',{exact:true}).click();
   await page.locator('.su-list').getByRole('link').filter({hasText:label}).click();
   assert.equal(new URL(page.url()).pathname+new URL(page.url()).search,section);
  }
 }
 assert.deepEqual(errors,[]);
 console.log('PASS: seven setup tasks open their exact section for unconnected, SMS-only and WhatsApp/Instagram salons');
 await ctx.close();
} finally {await browser.close();server.close();}
