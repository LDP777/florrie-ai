// Actual SharedSalon component, router and migration; fictional auth + disposable PostgreSQL.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { launch } from './lib/browser.mjs';
const root=new URL('../',import.meta.url).pathname,repo=new URL('../../',import.meta.url).pathname;
const output=process.env.VISUAL_OUTPUT_DIR;
if(output)mkdirSync(output,{recursive:true});
const ids={owner:'00000000-0000-4000-8000-000000000001',a:'00000000-0000-4000-8000-000000000002',b:'00000000-0000-4000-8000-000000000003',c:'00000000-0000-4000-8000-000000000004'};
const emails={owner:'coordinator@example.com',a:'artist-a@example.com',b:'artist-b@example.com',c:'artist-c@example.com'};
const future=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
const db=new PGlite({extensions:{btree_gist}});
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE TABLE beauticians(id uuid PRIMARY KEY,email text,timezone text,owner_access_approved boolean);
 CREATE TABLE account_deletions(id uuid DEFAULT gen_random_uuid(),beautician_id uuid);
 CREATE TABLE appointments(id uuid DEFAULT gen_random_uuid(),beautician_id uuid,starts_at timestamptz,ends_at timestamptz,status text,client_notes text);
 GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;`);
for(const [key,id]of Object.entries(ids))await db.query("INSERT INTO beauticians VALUES($1,$2,'Europe/London',true)",[id,emails[key]]);
await db.exec(readFileSync(join(repo,'supabase/migrations/20261202005325_independent_artist_salon.sql'),'utf8'));
for(const actor of ['a','b'])await db.query("INSERT INTO appointments(beautician_id,starts_at,ends_at,status,client_notes) VALUES($1,$2,$3,'confirmed','PRIVATE CLIENT HEALTH')",[ids[actor],`${future}T10:00:00Z`,`${future}T11:00:00Z`]);
let queue=Promise.resolve(),fail=false;
globalThis.salonBrowserFixture={ids,emails,rpc:async(name,args)=>{
 if(fail)return{error:{code:'TEST_FAILURE'}};
 const task=queue.then(async()=>{try{await db.exec('BEGIN; SET LOCAL ROLE service_role');const result=await db.query('SELECT public.salon_workspace_command($1,$2,$3,$4) AS result',[args.p_actor,args.p_operation,args.p_salon,args.p_input]);await db.exec('COMMIT');return{data:result.rows[0].result};}catch(error){await db.exec('ROLLBACK');return{error};}});
 queue=task.catch(()=>{});return task;
}};
const runtime=join(repo,'backend/.shared-salon-browser-runtime.mjs');
await build({entryPoints:[join(repo,'backend/src/routes/shared-salon.js')],outfile:runtime,bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fictional-auth-and-db',setup(b){
 b.onResolve({filter:/\/config\.js$/},()=>({path:'config',namespace:'fixture'}));
 b.onResolve({filter:/\/middleware\/auth\.js$/},()=>({path:'auth',namespace:'fixture'}));
 b.onResolve({filter:/\/lib\/logger\.js$/},()=>({path:'logger',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({loader:'js',contents:path==='config'?'export const supabase={rpc:(...args)=>globalThis.salonBrowserFixture.rpc(...args)};':path==='logger'?'export default {error(){}};':`export function requireAuth(req,res,next){const key=req.headers.authorization?.replace('Bearer fixture-',''),f=globalThis.salonBrowserFixture;if(!f.ids[key])return res.status(401).json({error:'Sign in'});req.beautician={id:f.ids[key]};req.user={email:f.emails[key],email_confirmed_at:'2026-01-01'};next();}`}));
 }}]});
const{default:router}=await import(pathToFileURL(runtime));
unlinkSync(runtime);
const bundle=await build({stdin:{resolveDir:root,loader:'jsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';import {MemoryRouter} from 'react-router-dom';import SharedSalon from './src/pages/SharedSalon.jsx';
 window.fixture={actor:new URLSearchParams(location.search).get('actor')||'owner',ids:${JSON.stringify(ids)}};
 window.fixture.owner=()=>({id:fixture.ids[fixture.actor],auth_id:'auth-'+fixture.actor,business_name:fixture.actor==='owner'?'Studio coordinator':'Artist '+fixture.actor.toUpperCase(),timezone:'Europe/London'});
 createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/salon'+location.hash]}><SharedSalon/></MemoryRouter>);
 `},outfile:'fixture.js',bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"','import.meta.env':'{}'},loader:{'.svg':'dataurl'},plugins:[{name:'fictional-session',setup(b){
 b.onResolve({filter:/(?:\/lib\/|^\.\/)(supabase|config)\.js$/},args=>({path:basename(args.path),namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({loader:'js',contents:path==='config.js'?'export const API_BASE="";':`export const useBeautician=()=>({beautician:fixture.owner(),loading:false});export const supabase={auth:{getSession:async()=>({data:{session:{access_token:'fixture-'+fixture.actor,user:{id:'auth-'+fixture.actor}}}})}};`}));
 }}]});
const js=bundle.outputFiles.find(f=>f.path.endsWith('.js')).text,css=bundle.outputFiles.filter(f=>f.path.endsWith('.css')).map(f=>f.text).join('\n');
const tokens=[...readFileSync(join(root,'index.html'),'utf8').matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('\n');
const styles=readFileSync(join(root,'src/index.css'),'utf8').replace(/@import\s+url\([^;]+;/g,'')+readFileSync(join(root,'src/styles/shared-salon.css'),'utf8');
const app=express();app.use(express.json());app.use('/api/salon',router);
app.get('/fixture.js',(_req,res)=>res.type('text/javascript').send(js));app.get('*',(_req,res)=>res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${tokens}\n${styles}\n${css}\nbody{margin:0}</style><div id="root"></div><script src="/fixture.js"></script></html>`));
const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
const browser=await launch(),origin=`http://127.0.0.1:${server.address().port}`;
const contexts=[],errors=[],external=[];
async function pageFor(actor,hash='',width=390){const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});contexts.push(context);await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(external.push(route.request().url()),route.abort()));const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));await page.goto(`${origin}/?actor=${actor}${hash}`);return page;}
async function fits(page){const sizes=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth}));assert.ok(sizes.scroll<=sizes.width,JSON.stringify(sizes));}
async function shot(page,name){await fits(page);if(output)await page.screenshot({path:join(output,name+'.png'),fullPage:true});}
async function invitation(owner,email){await owner.getByRole('button',{name:'Artists',exact:true}).click();await owner.getByRole('textbox',{name:'Artist’s Florrie email'}).fill(email);await owner.getByRole('button',{name:'Create invitation link'}).click();await owner.getByText('Invitation link created. Copy it below.').waitFor();const link=await owner.getByRole('textbox',{name:'Invitation link',exact:true}).inputValue();return new URL(link).hash;}
async function acceptInvite(page,share){await page.getByRole('heading',{name:'Salon invitation'}).waitFor();await page.getByLabel('I agree to share my chosen name and resource reservations with this salon’s members.').check();if(share)await page.getByLabel('Share busy times from my Florrie diary').check();await page.getByRole('button',{name:'Join salon',exact:true}).click();await page.getByText('You have joined the shared salon.').waitFor();}
async function date(page){await page.getByLabel('Date',{exact:true}).fill(future);await page.getByRole('heading',{name:/Reserve space for/}).waitFor();}
try{
 const owner=await pageFor('owner');await owner.getByRole('textbox',{name:'Salon name',exact:true}).fill('Fictional shared studio');await owner.getByRole('textbox',{name:'Salon address'}).fill('Fictional Henley address');await owner.getByRole('button',{name:'Create shared salon'}).click();await owner.getByRole('button',{name:'Settings',exact:true}).click();await owner.getByRole('textbox',{name:'Resource name'}).fill('Treatment room');await owner.getByRole('button',{name:'Add resource',exact:true}).click();await owner.getByText('Resource saved.',{exact:true}).waitFor();
 const linkA=await invitation(owner,emails.a),a=await pageFor('a',linkA);await acceptInvite(a,true);
 const linkB=await invitation(owner,emails.b),b=await pageFor('b',linkB);await acceptInvite(b,false);
 const replay=await pageFor('a',linkA);await replay.getByText('This invitation has expired, was used or belongs to another email. Ask the salon coordinator for a new link.').waitFor();
 await a.getByRole('button',{name:'Space & times',exact:true}).click();await date(a);await a.getByLabel('Start',{exact:true}).fill('10:00');await a.getByLabel('End',{exact:true}).fill('11:00');await a.getByRole('button',{name:'Reserve resource'}).click();await a.getByText('Resource reserved. Manage the client appointment in your diary.').waitFor();
 await date(b);await b.getByLabel('Start',{exact:true}).fill('10:30');await b.getByLabel('End',{exact:true}).fill('11:30');await b.getByRole('button',{name:'Reserve resource'}).click();await b.getByText('Someone has reserved this resource for that time. Refresh and choose another slot.').waitFor();assert.equal(await b.getByLabel('Start',{exact:true}).inputValue(),'10:30');assert.equal(await b.getByLabel('End',{exact:true}).inputValue(),'11:30');
 await owner.getByRole('button',{name:'Space & times',exact:true}).click();await date(owner);await owner.getByRole('button',{name:'Refresh',exact:true}).click();await owner.getByText('10:00–11:00 · Busy').waitFor();assert.doesNotMatch(await owner.locator('body').innerText(),/PRIVATE CLIENT HEALTH/);assert.equal(await owner.getByText('10:00–11:00 · Busy',{exact:true}).count(),1);
 for(const width of [320,390,1100]){await owner.setViewportSize({width,height:900});await shot(owner,`shared-salon-${width}`);}console.log('PASS real page + API + SQL: create, resources, two invitations, explicit opt-in, token replay, busy privacy, conflict and retained form');
 await owner.setViewportSize({width:390,height:900});await owner.getByRole('button',{name:'Artists',exact:true}).click();owner.on('dialog',dialog=>dialog.accept());const artistA=owner.locator('.salon-person').filter({hasText:'Artist A'});await artistA.getByRole('button',{name:'Remove',exact:true}).click();await owner.getByText('Artist removed from this shared salon.').waitFor();await a.getByRole('button',{name:'Refresh',exact:true}).click();await a.getByText('Your access to this shared salon has ended.').waitFor();assert.equal(await a.locator('.salon-resource').count(),0);
 await b.getByRole('button',{name:'Refresh',exact:true}).click();await b.getByLabel('Start',{exact:true}).fill('10:00');await b.getByLabel('End',{exact:true}).fill('11:00');await b.getByRole('button',{name:'Reserve resource'}).click();await b.getByText('Resource reserved. Manage the client appointment in your diary.').waitFor();
 await b.getByRole('button',{name:'Settings',exact:true}).click();await b.getByRole('textbox',{name:'Your name in this salon'}).fill('New shared name');fail=true;await b.getByRole('button',{name:'Save sharing'}).click();await b.getByText('Could not complete this shared salon request. Your unsaved details are still here.').waitFor();assert.equal(await b.getByRole('textbox',{name:'Your name in this salon'}).inputValue(),'New shared name');fail=false;await b.getByRole('button',{name:'Save sharing'}).click();await b.getByText('Your sharing settings are saved.').waitFor();b.on('dialog',dialog=>dialog.accept());await b.getByRole('button',{name:'Leave salon',exact:true}).click();await b.getByText('You have left the shared salon.').waitFor();
 assert.equal((await db.query("SELECT count(*)::int n FROM salon_reservations WHERE status='reserved'")).rows[0].n,0);assert.equal((await db.query('SELECT count(*)::int n FROM appointments')).rows[0].n,2);console.log('PASS removal revokes reads, frees resource, failed save retains inputs, leave preserves artist diaries');
 const expired=await invitation(owner,emails.c);await db.exec("UPDATE salon_invitations SET expires_at=now()-interval '1 second' WHERE invitee_email='artist-c@example.com'");const c=await pageFor('c',expired);await c.getByText('This invitation has expired, was used or belongs to another email. Ask the salon coordinator for a new link.').waitFor();
 await db.query('INSERT INTO account_deletions(beautician_id) VALUES($1)',[ids.owner]);await owner.getByRole('button',{name:'Refresh',exact:true}).click();await owner.getByText('Your access to this shared salon has ended.').waitFor();console.log('PASS expired link and account-deletion freeze through actual API');
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS no browser errors, external requests or narrow-screen overflow');
}finally{for(const context of contexts)await context.close();await browser.close();await new Promise(resolve=>server.close(resolve));await db.close();delete globalThis.salonBrowserFixture;}
