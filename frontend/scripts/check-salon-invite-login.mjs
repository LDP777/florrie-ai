// Real App and Login routing. Fictional auth only; no account creation or provider calls.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { launch } from './lib/browser.mjs';
const root=new URL('../',import.meta.url).pathname;
const entry=`import React from 'react';import {createRoot} from 'react-dom/client';import {BrowserRouter} from 'react-router-dom';import App from './src/App.jsx';
window.fixture={requests:0,profileReads:0,listeners:new Set(),session:sessionStorage.getItem('fixture-signed-in')?{user:{id:'fixture-owner'},access_token:'fixture-token'}:null,signIn(){this.session={user:{id:'fixture-owner'},access_token:'fixture-token'};sessionStorage.setItem('fixture-signed-in','1');for(const fn of this.listeners)fn('SIGNED_IN',this.session);}};
window.fetch=async()=>({ok:true,json:async()=>({inbox:0,approvals:0})});
createRoot(document.getElementById('root')).render(<React.StrictMode><BrowserRouter><App/></BrowserRouter></React.StrictMode>);`;
const stubs={
 supabase:`export const supabase={auth:{getSession:async()=>{fixture.requests++;return{data:{session:fixture.session}}},onAuthStateChange:fn=>{fixture.listeners.add(fn);return{data:{subscription:{unsubscribe:()=>fixture.listeners.delete(fn)}}}},signInWithPassword:async()=>{fixture.signIn();return{error:null,data:{session:fixture.session}}},signOut:async()=>{fixture.session=null;}}};export const useBeautician=()=>{fixture.profileReads++;return{beautician:{owner_access_approved:true,id:'fixture-owner',auth_id:'fixture-owner',onboarding_completed_at:'2026-09-01',subscription_status:'active',subscription_plan:'florrie'}}};`,
 config:'export const API_BASE="";',platform:'export const isIOSNative=()=>true;export const isNativeApp=()=>false;',native:'export const hapticTap=()=>{};',voicePref:'export const isVoiceEnabled=()=>true;',theme:'export const useTheme=()=>({});',
};
const bundle=await build({stdin:{contents:entry,resolveDir:root,loader:'jsx'},bundle:true,write:false,outfile:'fixture.js',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"','import.meta.env':'{}'},plugins:[{name:'auth-fixture',setup(b){
 b.onResolve({filter:/\/lib\/(supabase|config|platform|native|voicePref|theme)\.(js|jsx)$/},args=>({path:args.path.split('/').pop().replace(/\.jsx?$/,''),namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:stubs[args.path],loader:'js'}));
 b.onResolve({filter:/^\.\/pages\/.*\.jsx$/},args=>args.path.endsWith('/Login.jsx')?undefined:({path:args.path.split('/').pop().replace('.jsx',''),namespace:'page'}));
 b.onLoad({filter:/.*/,namespace:'page'},args=>({contents:`import React,{useEffect} from 'react';export default function Page(){useEffect(()=>{if(${JSON.stringify(args.path)}==='SharedSalon')sessionStorage.removeItem('florrie_pending_salon_invite');},[]);return React.createElement('h1',null,${JSON.stringify(args.path)});}`,loader:'js',resolveDir:root}));
 b.onResolve({filter:/FlorrieEffects\.jsx$/},args=>({path:args.path,namespace:'component'}));
 b.onResolve({filter:/^\.\/(components|contexts)\//},args=>['/Button.jsx','/ClientPrivacyContext.jsx'].some(path=>args.path.endsWith(path))?undefined:({path:args.path,namespace:'component'}));
 b.onLoad({filter:/.*/,namespace:'component'},()=>({contents:'export const FlorrieOrb=()=>null;export const iconName=x=>x;export const CoachProvider=({children})=>children;export const AiPermissionProvider=({children})=>children;export default ({children})=>children||null;',loader:'js'}));
}}]});
const assets=Object.fromEntries(bundle.outputFiles.map(f=>['/'+f.path.split('/').pop(),f.text]));
const server=http.createServer((req,res)=>{if(req.url in assets){res.setHeader('content-type',req.url.endsWith('.css')?'text/css':'text/javascript');res.end(assets[req.url]);}else{res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await launch(),origin=`http://127.0.0.1:${server.address().port}`,path='/salon#invite='+'a'.repeat(64),errors=[],external=[];
try{
 const context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(external.push(route.request().url()),route.abort()));
 await page.goto(origin+path);await page.getByRole('heading',{name:'Welcome back',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname,'/login');assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('florrie_pending_salon_invite')).path),path);
 await page.locator('input[type=email]').fill('fictional@example.com');await page.locator('input[type=password]').fill('fictional-password');await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.getByRole('heading',{name:'SharedSalon',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname+new URL(page.url()).hash,path);assert.equal(await page.evaluate(()=>sessionStorage.getItem('florrie_pending_salon_invite')),null);
 console.log('PASS actual App/Login preserve an invite through email sign-in and consume the saved return');
 for(const route of ['/','/today']){await page.evaluate(path=>sessionStorage.setItem('florrie_pending_salon_invite',JSON.stringify({path,expiresAt:Date.now()+3600000})),path);await page.goto(origin+route);await page.getByRole('heading',{name:'SharedSalon',exact:true}).waitFor();assert.equal(new URL(page.url()).hash,'#invite='+'a'.repeat(64));}
 console.log('PASS authenticated web OAuth root and native Today return restore only the saved invite');
 await page.evaluate(()=>sessionStorage.setItem('florrie_pending_salon_invite',JSON.stringify({path:'https://evil.invalid/steal',expiresAt:Date.now()+3600000})));await page.goto(origin+'/today');await page.getByRole('heading',{name:'Hub',exact:true}).waitFor();assert.equal(new URL(page.url()).origin,origin);
 for(const[route,name]of[['/memberships/manage','PublicMembership'],['/memberships/fictional-plan','PublicMembership'],['/gift-vouchers/fictional-salon','GiftVoucherShop']]){await page.goto(origin+route);await page.getByRole('heading',{name,exact:true}).waitFor();assert.equal(await page.evaluate(()=>fixture.requests),0,'Public pages never mount owner auth');}
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS tampered return cannot redirect; membership management/signup and voucher shops stay public');
 // Private founder routing must work even without any salon profile. This
 // exercises actual App/Login, while the dashboard permission tests separately
 // check every founder API call and its protected UI.
 await page.evaluate(()=>sessionStorage.clear());await page.goto(origin+'/founder/login');
 await page.getByRole('heading',{name:'Welcome back',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>fixture.profileReads),0);
 await page.locator('input[type=email]').fill('founder@example.com');await page.locator('input[type=password]').fill('fictional-password');
 await page.getByRole('button',{name:'Sign in',exact:true}).click();
 await page.getByRole('heading',{name:'FounderDashboard',exact:true}).waitFor();
 assert.equal(new URL(page.url()).pathname,'/founder');assert.equal(await page.evaluate(()=>fixture.profileReads),0);
 await page.goto(origin+'/founder/login');await page.getByRole('heading',{name:'FounderDashboard',exact:true}).waitFor();
 assert.equal(new URL(page.url()).pathname,'/founder');assert.equal(await page.evaluate(()=>fixture.profileReads),0);
 assert.deepEqual(errors,[]);console.log('PASS founder sign-in returns to the private workspace without salon onboarding or data hooks');
 for(const route of ['/founder/','/founder/login/','/founder/unknown']){await page.goto(origin+route);await page.getByRole('heading',{name:'FounderDashboard',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname,'/founder');assert.equal(await page.evaluate(()=>fixture.profileReads),0);}
 for(const route of ['/','/today']){await page.evaluate(()=>sessionStorage.setItem('florrie_founder_signin_return',String(Date.now()+60000)));await page.goto(origin+route);await page.getByRole('heading',{name:'FounderDashboard',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname,'/founder');assert.equal(await page.evaluate(()=>fixture.profileReads),0);assert.equal(await page.evaluate(()=>sessionStorage.getItem('florrie_founder_signin_return')),null);}
 await page.evaluate(()=>sessionStorage.setItem('florrie_founder_signin_return','https://evil.invalid'));await page.goto(origin+'/today');await page.getByRole('heading',{name:'Hub',exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS founder trailing paths and OAuth callback return avoid salon hooks; tampered return is inert');
 await context.close();
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
