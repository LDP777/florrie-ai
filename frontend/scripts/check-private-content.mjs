// Real React previews + resolveContentImage/storage helpers. Only the Supabase
// transport is fake; every image is generated locally and external traffic fails.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { webkit } from '@playwright/test';
import { launch } from './lib/browser.mjs';

const root = new URL('../', import.meta.url).pathname;
const bundle = await build({
  stdin: { resolveDir: root, loader: 'jsx', contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {ContentImage} from './src/components/content/ContentPostPreview.jsx';
    import {privateContentUrl} from './src/lib/storage.js';

    const key = 'private-content-fixture';
    const initial = ['a','b','c'].map(id => ({id, caption:'Fictional post '+id,
      image_url:privateContentUrl('demo-salon/gallery/client-'+id+'.png')}));
    const saved = localStorage.getItem(key) || JSON.stringify(initial);
    localStorage.setItem(key, saved);
    window.fixture = {
      posts:Object.freeze(JSON.parse(saved).map(Object.freeze)), requests:[],
      sign(bucket,path,expiresIn) {
        const id = Number(localStorage.getItem('private-content-counter') || 0) + 1;
        localStorage.setItem('private-content-counter', String(id));
        return new Promise(resolve => this.requests.push({id,bucket,path,expiresIn,resolve,settled:false}));
      },
      finish(id,fail=false) {
        const request = this.requests.find(item => item.id===id);
        if(!request || request.settled) throw Error('Unknown or already settled signing request');
        request.settled = true;
        request.url = location.origin+'/storage/v1/object/sign/'+request.bucket+'/'+request.path+'?token=fictional-'+id;
        request.resolve(fail
          ? {data:null,error:{message:'forbidden PRIVATE_PROVIDER_DETAIL fixture-secret'}}
          : {data:{signedUrl:request.url},error:null});
      },
    };
    function App() {
      const [selected,setSelected] = useState(localStorage.getItem('private-content-selected') || 'a');
      const [open,setOpen] = useState(true);
      const post = fixture.posts.find(item => item.id===selected);
      return <main>
        <h1>Private photo rehearsal</h1>
        <label>Fictional photo <select aria-label="Fictional photo" value={selected} onChange={event=>{
          localStorage.setItem('private-content-selected',event.target.value);setSelected(event.target.value);
        }}>{fixture.posts.map(item=><option key={item.id} value={item.id}>Photo {item.id}</option>)}</select></label>
        <button onClick={()=>setOpen(value=>!value)}>{open?'Close preview':'Open preview'}</button>
        <output aria-label="Selected photo">{selected}</output>
        <section aria-label="Photo preview">{open && <ContentImage post={post} alt={'Fictional photo '+selected}/>}</section>
      </main>;
    }
    createRoot(document.getElementById('root')).render(<App/>);
  ` },
  bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outfile:'fixture.js',
  define:{'process.env.NODE_ENV':'"development"','import.meta.env':'{}'},
  plugins:[{name:'private-storage-transport',setup(b){
    b.onResolve({filter:/\/supabase\.js$/},args=>({path:'supabase',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({loader:'js',contents:`
      export const supabase={storage:{from(bucket){return {
        getPublicUrl(path){return {data:{publicUrl:'https://fictional.supabase.invalid/storage/v1/object/public/'+bucket+'/'+path}};},
        createSignedUrl(path,expiresIn){return window.fixture.sign(bucket,path,expiresIn);},
      };}}};
    `}));
  }}],
});
const script = bundle.outputFiles.find(file=>file.path.endsWith('.js')).text;
const css = bundle.outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text).join('\n');
const requestedImages = [];
const server = http.createServer((req,res)=>{
  const path = new URL(req.url,'http://127.0.0.1').pathname;
  if(path==='/fixture.js') {res.setHeader('content-type','text/javascript');res.end(script);return;}
  if(path.startsWith('/storage/v1/object/sign/')) {
    requestedImages.push(req.url);
    const colour = path.includes('client-a')?'#92405e':path.includes('client-b')?'#285943':'#665599';
    res.setHeader('content-type','image/svg+xml');res.setHeader('cache-control','no-store');
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="64"><rect width="80" height="64" fill="'+colour+'"/></svg>');return;
  }
  if(path!=='/') {res.statusCode=404;res.end();return;}
  res.setHeader('content-type','text/html');
  res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+' img{width:80px;height:64px}</style><div id="root"></div><script src="/fixture.js"></script></html>');
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const origin = 'http://127.0.0.1:'+server.address().port;
const engine = process.env.PRIVATE_CONTENT_BROWSER || 'chromium';
let browser;
try {
  if (!['chromium','webkit'].includes(engine)) throw new Error('Choose chromium or webkit for PRIVATE_CONTENT_BROWSER');
  browser = engine === 'webkit' ? await webkit.launch() : await launch();
  const context = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  const external = [], errors = [];
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin) return route.continue();
    external.push(route.request().url());return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install({time:new Date('2026-11-29T12:00:00Z')});
  await page.goto(origin);
  const photo = () => page.getByRole('region',{name:'Photo preview'}).locator('img');
  async function pending(path,after=0) {
    await page.waitForFunction(({path,after})=>fixture.requests.some(request=>request.path===path && request.id>after && !request.settled),{path,after});
    return page.evaluate(({path,after})=>{
      const request=fixture.requests.find(request=>request.path===path && request.id>after && !request.settled);
      return {id:request.id,bucket:request.bucket,path:request.path,expiresIn:request.expiresIn};
    },{path,after});
  }
  const finish = (id,fail=false) => page.evaluate(({id,fail})=>fixture.finish(id,fail),{id,fail});
  async function rendered(id) {
    await page.waitForFunction(id=>{
      const image=document.querySelector('[aria-label="Photo preview"] img');
      return image?.getAttribute('src')?.endsWith('?token=fictional-'+id) && image.complete && image.naturalWidth===80;
    },id);
    assert.equal(await photo().getAttribute('referrerpolicy'),'no-referrer');
  }
  async function blank() {
    await page.waitForFunction(()=>{
      const image=document.querySelector('[aria-label="Photo preview"] img');
      return image && !image.getAttribute('src') && !image.currentSrc && image.naturalWidth===0;
    });
    assert.equal(await photo().getAttribute('aria-busy'),'true');
  }
  const source = id => 'demo-salon/gallery/client-'+id+'.png';
  let checks=0;
  const first = await pending(source('a'));
  const durable = await page.evaluate(()=>localStorage.getItem('private-content-fixture'));
  assert.match(durable,/\/object\/authenticated\/florrie-private\//);
  assert.equal(first.bucket,'florrie-private');assert.equal(first.expiresIn,3600);
  await blank();await finish(first.id);await rendered(first.id);checks++;

  // The same component receives a different src while the new signer is held.
  // Its old pixels/currentSrc must disappear before the new signer resolves.
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('b');
  const second = await pending(source('b'));
  await blank();await finish(second.id);await rendered(second.id);checks++;

  // Resolve an obsolete request before the currently selected photo's result.
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('a');
  const stale = await pending(source('a'),first.id);
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('c');
  const current = await pending(source('c'));
  await blank();await finish(stale.id);await blank();
  await finish(current.id);await rendered(current.id);
  assert.ok(!requestedImages.some(url=>url.endsWith('?token=fictional-'+stale.id)),'An obsolete result must never reach the image element');checks++;

  // A late failure from an earlier src must not blank the new successful image.
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('a');
  const obsoleteFailure = await pending(source('a'),stale.id);
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('b');
  const currentAgain = await pending(source('b'),second.id);
  await finish(currentAgain.id);await rendered(currentAgain.id);
  await finish(obsoleteFailure.id,true);await rendered(currentAgain.id);checks++;

  // Use the actual Content v2 wrapper's safe error, not an invented test error UI.
  await page.getByRole('combobox',{name:'Fictional photo'}).selectOption('c');
  const failed = await pending(source('c'),current.id);
  await finish(failed.id,true);
  await page.getByText('Image could not load',{exact:true}).waitFor();
  assert.equal(await photo().count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/PRIVATE_PROVIDER_DETAIL|fixture-secret|forbidden/);
  checks++;

  // Reopening uses the durable saved ref and obtains a fresh token after failure.
  await page.getByRole('button',{name:'Close preview',exact:true}).click();
  await page.getByRole('button',{name:'Open preview',exact:true}).click();
  const reopened = await pending(source('c'),failed.id);
  await finish(reopened.id);await rendered(reopened.id);checks++;

  // A long-lived open screen renews its bearer URL without changing the record.
  await page.clock.fastForward(45*60*1000);
  const renewed = await pending(source('c'),reopened.id);
  await rendered(reopened.id);
  await finish(renewed.id);await rendered(renewed.id);checks++;

  // A full reload reads the saved post, signs again and renders the same photo.
  await page.reload();
  const reloaded = await pending(source('c'),renewed.id);
  await blank();await finish(reloaded.id);await rendered(reloaded.id);
  assert.equal(await page.evaluate(()=>localStorage.getItem('private-content-fixture')),durable);
  assert.equal(await page.evaluate(()=>JSON.stringify(fixture.posts)),durable);
  assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem('private-content-fixture')),/token=|\/object\/sign\//);
  checks++;

  assert.deepEqual(external,[],'No provider or other external request may leave the local rehearsal');
  assert.deepEqual(errors,[]);
  console.log('PASS private Content ('+engine+'): '+checks+' browser scenarios; real signing helpers, no old-photo flash, stale-result isolation, safe error, reopen, timed renewal and durable reload; no external network');
  await context.close();
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
