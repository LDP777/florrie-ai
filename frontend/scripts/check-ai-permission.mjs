import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
const root = new URL('../', import.meta.url).pathname;
const bundle = await build({ stdin: { resolveDir: root, loader: 'jsx', contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{BrowserRouter,useNavigate,useLocation}from'react-router-dom';
import{AiPermissionProvider,useAiPermission}from'./src/contexts/AiPermissionContext.jsx';
import AiDataPermission from './src/components/AiDataPermission.jsx';
window.fixture={owner:'owner-a',rows:{},calls:[],failSave:false,failRead:false,aiCalls:0};
window.fetch=async(url,options={})=>{
 const owner=String(options.headers.Authorization).replace('Bearer ','');const method=options.method||'GET';
 fixture.calls.push({owner,method,body:options.body?JSON.parse(options.body):null});
 if((method==='PUT'&&fixture.failSave)||(method==='GET'&&fixture.failRead))return new Response(JSON.stringify({error:'Could not confirm your choice. Try again.'}),{status:503});
 if(method==='PUT')fixture.rows[owner]={granted:JSON.parse(options.body).granted,decided:true};
 return new Response(JSON.stringify({permission:{granted:false,decided:false,...fixture.rows[owner],version:'anthropic-2026-11-29',provider:'Anthropic'}}),{status:200});
};
function Workspace(){const ai=useAiPermission(),nav=useNavigate(),loc=useLocation();const[result,setResult]=useState('');return <main>
 <h1>Florrie Demo Salon</h1><p>Fictional permission rehearsal</p>
 <button onClick={()=>nav('/settings?section=ai')}>Open Settings</button><button onClick={()=>nav('/voice')}>Open Commander</button>
 <button onClick={()=>setResult('Your diary is available')}>Manual diary</button>
 <button onClick={async()=>{if(await ai.requirePermission()){fixture.aiCalls++;setResult('Florrie is ready to help');}}}>Ask Florrie</button>
 <p role="status">{result}</p>
 {loc.pathname==='/settings'&&<AiDataPermission/>}
 </main>}
function App(){const[owner,setOwner]=useState(fixture.owner);return <><AiPermissionProvider key={owner} owner={{id:owner,auth_id:owner}}><Workspace/></AiPermissionProvider>
 <aside><p>Test controls</p><button onClick={()=>{fixture.failSave=!fixture.failSave;}}>Toggle failed save</button><button onClick={()=>{fixture.owner=owner==='owner-a'?'owner-b':'owner-a';setOwner(fixture.owner);}}>Switch demo account</button></aside></>}
window.mount=()=>{fixture.reactRoot ||= createRoot(document.getElementById('root'));fixture.reactRoot.render(<React.StrictMode><BrowserRouter><App/></BrowserRouter></React.StrictMode>);};
` }, bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"','import.meta.env':'{}'},plugins:[{name:'synthetic-auth',setup(b){
 b.onResolve({filter:/\/lib\/(supabase|config)\.js$/},args=>({path:args.path.split('/').pop(),namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({loader:'js',contents:path==='config.js'?'export const API_BASE="https://api.florrie.test";':
 'export const supabase={auth:{async getSession(){return {data:{session:{user:{id:fixture.owner},access_token:fixture.owner}}};},async refreshSession(){return this.getSession();}}};'}));
}}]});
const css = await readFile(root+'src/styles/ai-permission.css','utf8');
const baseCss = `:root{--accent:#8d3f60;--text-primary:#282220;--text-secondary:#6f625e;--border:#e7ddd7;--bg-card:#fffaf6;--font-display:Georgia,serif;--danger-text:#9e2b32}*{box-sizing:border-box}body{margin:0;background:#faf6f1;color:var(--text-primary);font-family:Arial,sans-serif}main{max-width:430px;margin:70px auto;padding:20px}h1{font-family:var(--font-display);font-size:32px}button{min-height:44px;border:1px solid var(--border);border-radius:14px;background:var(--bg-card);color:var(--accent);padding:10px 16px;margin:3px;font:inherit;cursor:pointer}button:disabled{opacity:.55}.fl-btn--primary{background:var(--accent);color:white;border:0}.fl-btn--full{width:100%;margin:0}.fl-btn--quiet{background:transparent;border:0}aside{font-size:12px;padding:30px;color:var(--text-secondary)}a{color:var(--accent)}`;
const server=http.createServer((req,res)=>{res.setHeader('content-type',req.url==='/fixture.js'?'text/javascript':'text/html');res.end(req.url==='/fixture.js'?bundle.outputFiles[0].text:`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Florrie AI permission rehearsal</title><style>${baseCss}${css}</style><div id="root"></div><script src="/fixture.js"></script><script>mount()</script>`);});
await new Promise(resolve=>server.listen(process.argv.includes('--serve')?4324:0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
if(process.argv.includes('--serve')) {console.log(origin);await new Promise(()=>{});}
else {
 const {launch}=await import('./lib/browser.mjs');let browser;
 try {
  browser=await launch();const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);const modal=()=>page.getByRole('dialog');await modal().getByRole('button',{name:'Allow AI',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>fixture.calls.filter(c=>c.method==='PUT').length),0);
  assert.equal(await modal().locator('details').getAttribute('open'),null);
  await modal().getByRole('button',{name:'Not now',exact:true}).click();await modal().waitFor({state:'detached'});
  await page.getByRole('button',{name:'Manual diary',exact:true}).click();await page.getByText('Your diary is available',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Ask Florrie',exact:true}).click();await modal().getByRole('button',{name:'Allow AI',exact:true}).waitFor();
  await page.evaluate(()=>fixture.failSave=true);await modal().getByRole('button',{name:'Allow AI',exact:true}).click();await modal().getByRole('alert').waitFor();assert.equal(await page.evaluate(()=>fixture.aiCalls),0);
  await page.evaluate(()=>fixture.failSave=false);await modal().getByRole('button',{name:'Allow AI',exact:true}).click();await modal().waitFor({state:'detached'});
  await page.getByRole('button',{name:'Ask Florrie',exact:true}).click();await page.getByText('Florrie is ready to help',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>fixture.aiCalls),1);
  await page.getByRole('button',{name:'Open Settings',exact:true}).click();await page.getByRole('heading',{name:'AI is allowed',exact:true}).waitFor();
  await page.getByRole('button',{name:'Turn off AI sharing',exact:true}).click();await page.getByText('AI sharing is off.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Open Commander',exact:true}).click();await page.getByRole('button',{name:'Ask Florrie',exact:true}).click();await modal().waitFor();assert.equal(await page.evaluate(()=>fixture.aiCalls),1);
  await modal().getByRole('button',{name:'Allow AI',exact:true}).click();await modal().waitFor({state:'detached'});
  await page.getByRole('button',{name:'Switch demo account',exact:true}).click();await modal().getByRole('button',{name:'Allow AI',exact:true}).waitFor();assert.equal(await page.evaluate(()=>fixture.rows['owner-b']),undefined);
  for(const width of [320,390,900]){await page.setViewportSize({width,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await modal().getByText('What is shared?',{exact:true}).click();assert.ok(await modal().getByRole('link',{name:'Florrie privacy policy'}).isVisible());await modal().getByText('What is shared?',{exact:true}).click();}
  await page.keyboard.press('Escape');await modal().waitFor({state:'detached'});assert.equal(await page.evaluate(()=>fixture.rows['owner-b']),undefined,'Escape never grants permission');
  assert.deepEqual(errors,[]);console.log('PASS: simple permission flow, explicit choices, failed-save recovery, Allow then AI, withdrawal, account isolation, details, keyboard close and mobile widths');
 }finally{await browser?.close();await new Promise(r=>server.close(r));}
}
