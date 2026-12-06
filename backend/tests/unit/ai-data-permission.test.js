import { beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
vi.unmock('../../src/lib/ai-permission.js');
const fixture = vi.hoisted(() => ({ rows: new Map(), dbError: null, calls: [], writes: [], failWrite: false, permissionReads: 0, failAtRead: 0, failureCode: null, providerReply: null }));
vi.mock('../../src/config.js', () => {
  const db = { from(table) { let id; const q = { update:values=>{fixture.writes.push({table,values});return q;},then:resolve=>Promise.resolve({error:null}).then(resolve),select:()=>q,eq:(_key,value)=>{id=value;return q;},abortSignal:()=>q,maybeSingle:()=>({abortSignal:async()=>{
      if(table==='ai_data_permissions' && ++fixture.permissionReads===fixture.failAtRead) {
        if(fixture.failureCode==='AI_PERMISSION_UNAVAILABLE') fixture.dbError={message:'permission store unavailable'};
        else fixture.rows.get(id).granted=false;
      }
      return {data:fixture.rows.get(id)||null,error:fixture.dbError};
    }}) };return q; },
    rpc:async(name,args)=>{fixture.writes.push({name,args});if(fixture.failWrite)return {error:{message:'write failed'}};fixture.rows.set(args.p_beautician_id,{granted:args.p_granted,version:args.p_version,provider:'Anthropic',source:args.p_source,decided_at:'2026-09-16T12:00:00Z'});return {error:null};} };
  return {supabase:db,supabaseAnon:db};
});
vi.mock('@anthropic-ai/sdk', () => ({ default: class { constructor(options){fixture.clientOptions=options;this.messages={create:async(...args)=>{fixture.calls.push(args);return fixture.providerReply || {content:[{text:'fixture reply'}]};}};} } }));
vi.mock('../../src/services/email-sequences.js',()=>({triggerSequence:async()=>{}}));
vi.mock('../../src/services/account-deletion.js',()=>({accountDeletion:{}}));
vi.mock('../../src/middleware/auth.js',()=>({sanitizeBeautician:b=>b,requireAuth:(req,res,next)=>{if(req.get('authorization')!=='Bearer owner')return res.status(401).json({error:'Sign in'});req.user={id:'owner-1'};req.beautician={id:'salon-1'};next();}}));
import AiClient from '../../src/lib/ai-client.js';
import { assertAiPermission, requireAiPermission, AI_PERMISSION_VERSION } from '../../src/lib/ai-permission.js';
import authRoutes from '../../src/routes/auth.js';
import voiceRoutes from '../../src/routes/voice.js';
import { ensureNoSlop } from '../../src/lib/anti-slop.js';
import { processInboundMessage } from '../../src/services/ai-front-desk.js';
const app=express();app.use(express.json());app.use('/api/auth',authRoutes);app.use('/api/voice',voiceRoutes);
app.post('/manual-ai', (req,_res,next)=>{req.beautician={id:'salon-1'};next();},requireAiPermission,(_req,res)=>res.json({ok:true}));
const server=createServer(app);await new Promise(resolve=>server.listen(0,resolve));
afterAll(()=>new Promise(resolve=>server.close(resolve)));
const origin=`http://127.0.0.1:${server.address().port}`;
const request=async(path,body,token='owner')=>{const res=await fetch(origin+path,{method:body?'PUT':'GET',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,body:await res.json()};};
const allow=()=>fixture.rows.set('salon-1',{granted:true,version:AI_PERMISSION_VERSION,provider:'Anthropic',source:'settings',decided_at:'2026-09-16T12:00:00Z'});
beforeEach(()=>{fixture.rows.clear();fixture.dbError=null;fixture.calls=[];fixture.writes=[];fixture.failWrite=false;fixture.permissionReads=0;fixture.failAtRead=0;fixture.failureCode=null;fixture.providerReply=null;});
describe('real AI request boundary',()=>{
 it.each(['missing','withdrawn','old-version','foreign-provider','read-error','missing-owner'])('does not send for %s',async state=>{
  if(state==='withdrawn')fixture.rows.set('salon-1',{granted:false,version:AI_PERMISSION_VERSION,provider:'Anthropic'});
  if(state==='old-version')fixture.rows.set('salon-1',{granted:true,version:'old',provider:'Anthropic'});
  if(state==='foreign-provider')fixture.rows.set('salon-1',{granted:true,version:AI_PERMISSION_VERSION,provider:'Other'});
  if(state==='read-error')fixture.dbError={message:'offline'};
  const client=new AiClient();
  await expect(client.messages.create({messages:[{role:'user',content:'private'}]}, {beauticianId:state==='missing-owner'?null:'salon-1'})).rejects.toThrow();
  expect(fixture.calls).toHaveLength(0);
 });
 it('checks every request, strips internal ownership options and stops after withdrawal',async()=>{
  allow();const client=new AiClient({maxRetries:4});
  await client.messages.create({messages:[]},{beauticianId:'salon-1'});
  expect(fixture.calls).toHaveLength(1);
  expect(fixture.clientOptions.maxRetries).toBe(0);
  expect(fixture.calls[0][1]).toEqual({maxRetries:0});
  fixture.rows.get('salon-1').granted=false;
  await expect(client.messages.create({messages:[]},{beauticianId:'salon-1'})).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});
  expect(fixture.calls).toHaveLength(1);
 });
 it('does not use another salon’s permission',async()=>{allow();await expect(assertAiPermission('salon-2')).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});});
 it('returns a useful manual-call response and settings fallback for older native builds',async()=>{
  const res=await fetch(origin+'/manual-ai',{method:'POST'});expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({code:'AI_PERMISSION_REQUIRED',settings_url:'https://florrie.ai/settings?section=ai'});
 });
});
it('holds an inbound enquiry for the owner without generating or sending a fallback reply',async()=>{
 const result=await processInboundMessage('message-1',{id:'salon-1'},{id:'client-1'},'How much is a brow treatment?','whatsapp');
 expect(result.handled).toBe(false);expect(fixture.calls).toHaveLength(0);
 expect(fixture.writes).toEqual([expect.objectContaining({table:'messages',values:expect.objectContaining({escalated:true,escalated_reason:expect.stringContaining('permission')})})]);
});
describe('owner decision API',()=>{
 it('shows off without creating permission for an existing owner',async()=>{expect((await request('/api/auth/ai-permission')).body.permission.granted).toBe(false);expect(fixture.writes).toHaveLength(0);});
 it('requires login and exact version/source/boolean',async()=>{
  expect((await request('/api/auth/ai-permission',null,'other')).status).toBe(401);
  for(const body of [{granted:'yes',version:AI_PERMISSION_VERSION,source:'settings'},{granted:true,version:'old',source:'settings'},{granted:true,version:AI_PERMISSION_VERSION,source:'migration'}]) expect((await request('/api/auth/ai-permission',body)).status).toBe(400);
  expect(fixture.writes).toHaveLength(0);
 });
 it('records only the authenticated owner and permits withdrawal',async()=>{
  const choice={granted:true,version:AI_PERMISSION_VERSION,source:'settings',beautician_id:'foreign',auth_user_id:'foreign'};
  expect((await request('/api/auth/ai-permission',choice)).body.permission.granted).toBe(true);
  expect(fixture.writes[0].args).toMatchObject({p_beautician_id:'salon-1',p_auth_user_id:'owner-1'});
  expect((await request('/api/auth/ai-permission',{...choice,granted:false})).body.permission.granted).toBe(false);
 });
 it('never claims a failed save succeeded',async()=>{fixture.failWrite=true;expect((await request('/api/auth/ai-permission',{granted:true,version:AI_PERMISSION_VERSION,source:'settings'})).status).toBe(503);expect(fixture.rows.size).toBe(0);});
});
it('keeps all backend provider imports behind the permission wrapper',()=>{
 const root=new URL('../../src/',import.meta.url).pathname;
 const walk=dir=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]);
 const bypasses=walk(root).filter(p=>p.endsWith('.js')&&!p.endsWith('/lib/ai-client.js')).filter(p=>/from ['"]@anthropic-ai\/sdk['"]|api\.anthropic\.com/.test(readFileSync(p,'utf8')));
 expect(bypasses).toEqual([]);
});


it('checks the salon’s permission even on an old audio request',async()=>{
 const res=await fetch(origin+'/api/voice/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer owner'},body:JSON.stringify({audio_base64:'test-audio'})});
 expect(res.status).toBe(403);
 expect(await res.json()).toMatchObject({code:'AI_PERMISSION_REQUIRED'});
 expect(fixture.calls).toHaveLength(0);
});

it.each([{audio_base64:'test-audio'}, {audio_base64:'test-audio',text:'Book a client'}, {audio_base64:'test-audio',task_id:'anything'}])('rejects legacy recordings before any provider or tool call',async body=>{
 allow();
 const res=await fetch(origin+'/api/voice/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer owner'},body:JSON.stringify(body)});
 expect(res.status).toBe(422);
 expect(await res.json()).toMatchObject({code:'VOICE_TEXT_REQUIRED',error:expect.stringContaining('keyboard')});
 expect(fixture.calls).toHaveLength(0);
});

describe.each(['AI_PERMISSION_REQUIRED', 'AI_PERMISSION_UNAVAILABLE'])('%s reaches the owner after a mid-command permission change', code => {
 it.each([
  ['first command call', {text:'Check my diary'}, 2, 0],
  ['next tool round', {text:'Change my settings'}, 3, 1],
 ])('preserves the permission response during %s', async (stage, body, failAtRead, providerCalls) => {
  allow();fixture.failAtRead=failAtRead;fixture.failureCode=code;
  if(stage==='next tool round')fixture.providerReply={content:[{type:'tool_use',id:'proposal-1',name:'change_setting',input:{setting_id:'florrie_answers_easy_ones',value:false}}],stop_reason:'tool_use'};
  const res=await fetch(origin+'/api/voice/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer owner'},body:JSON.stringify(body)});
  expect(res.status).toBe(code==='AI_PERMISSION_REQUIRED'?403:503);
  const json=await res.json();
  expect(json).toMatchObject({code,settings_url:'https://florrie.ai/settings?section=ai'});
  expect(json).not.toHaveProperty('reply');
  expect(fixture.calls).toHaveLength(providerCalls);
  expect(fixture.writes).toHaveLength(0);
 });
 it('does not return an apparently successful caption when the wording rewrite is denied',async()=>{
  if(code==='AI_PERMISSION_UNAVAILABLE')fixture.dbError={message:'offline'};
  await expect(ensureNoSlop('Elevate your look', {beauticianId:'salon-1'})).rejects.toMatchObject({code});
  expect(fixture.calls).toHaveLength(0);
 });
});

it('unlocks the actual Commander route after Allow, then blocks it again after withdrawal',async()=>{
 const command=()=>fetch(origin+'/api/voice/command',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer owner'},body:JSON.stringify({text:'Hello Florrie'})});
 expect((await command()).status).toBe(403);expect(fixture.calls).toHaveLength(0);
 await request('/api/auth/ai-permission',{granted:true,version:AI_PERMISSION_VERSION,source:'prompt'});
 fixture.providerReply={stop_reason:'end_turn',content:[{type:'text',text:'Hello, how can I help?'}]};
 const allowed=await command();expect(allowed.status).toBe(200);expect((await allowed.json()).reply).toContain('Hello');expect(fixture.calls).toHaveLength(1);
 await request('/api/auth/ai-permission',{granted:false,version:AI_PERMISSION_VERSION,source:'settings'});
 expect((await command()).status).toBe(403);expect(fixture.calls).toHaveLength(1);
});

import {createWriter} from '../../src/services/content-v2/writer.js';
import {extractReplyLesson} from '../../src/services/reply-learning.js';
import {createThoughtReasoner} from '../../src/services/thought-reasoner.js';
it('Content writing works after Allow and refuses a revoked review stage without claiming success',async()=>{
 const writer=createWriter();const post={caption:'A day at the salon.',hashtags:[],claims:[],purpose:{}};
 const context={profile:{id:'salon-1'},rules:[],posts:[],treatments:[]};
 await expect(writer.write(post,context)).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});expect(fixture.calls).toHaveLength(0);
 allow();fixture.providerReply={stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({caption:post.caption,hashtags:[],supported:true})}]};
 expect((await writer.write(post,context)).caption).toBe(post.caption);expect(fixture.calls).toHaveLength(2);
 fixture.permissionReads=0;fixture.failAtRead=2;
 await expect(writer.write(post,context)).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});expect(fixture.calls).toHaveLength(3);
});
it('reply learning uses the same owner permission, including background invocations',async()=>{
 const input={beauticianId:'salon-1',reply:'Please bring your consultation form with you to the salon.'};
 await expect(extractReplyLesson(input)).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});expect(fixture.calls).toHaveLength(0);
 allow();fixture.providerReply={content:[{type:'text',text:'{"reusable":false}'}]};await extractReplyLesson(input);expect(fixture.calls).toHaveLength(1);
 await expect(extractReplyLesson({...input,beauticianId:'salon-2'})).rejects.toMatchObject({code:'AI_PERMISSION_REQUIRED'});expect(fixture.calls).toHaveLength(1);
});
it('background thoughts retain ordinary facts without AI permission and can reason after Allow',async()=>{
 const reasoner=createThoughtReasoner({enabled:()=>true});const cards=[{id:'fact-1',type:'gap',summary:'A diary gap',evidence:{facts:['A diary gap is visible.']},action_label:'View diary'}];
 reasoner({id:'salon-1'},cards);await reasoner.wait('salon-1');expect(fixture.calls).toHaveLength(0);expect(reasoner({id:'salon-1'},cards).cards[0]).not.toHaveProperty('consideration');
 allow();reasoner.clear('salon-1');fixture.providerReply={stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({thoughts:[{id:'fact-1',reason:'Check the diary before offering this time.',related_ids:[]}],supported:true})}]};
 reasoner({id:'salon-1'},cards);await reasoner.wait('salon-1');expect(fixture.calls).toHaveLength(2);expect(reasoner({id:'salon-1'},cards).cards[0].consideration).toContain('Check the diary');
});
