import { describe,expect,it,vi } from 'vitest';
vi.mock('../../src/config.js',()=>({supabase:{}}));
const {createClientErasureService,erasureAssets,clientErasureStatus}=await import('../../src/services/client-erasure.js');
const base='https://fixture.supabase.co',owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const sample=()=>({id:'j1',beautician_id:owner,auth_id:'auth-owner',client_id:'c1',status:'pending_storage',storage_verified:false,assets:[`${owner}/before-after/photo.jpg`],review_items:[]});
function fixture(over={}) {
 let job={...sample(),...over};
 const remove=vi.fn(async()=>({data:[],error:null}));
 const calls=[];
 const rpc=vi.fn(async(name,args)=>{
  calls.push({name,args});
  if(name==='begin_client_erasure') return {data:structuredClone(job),error:null};
  if(name==='claim_client_erasure') {
   if(job.status!=='pending_storage'||job.lease_token) return {data:[],error:null};
   job.lease_token=args.p_lease;return {data:[structuredClone(job)],error:null};
  }
  if(name==='finish_client_erasure_storage') {
   job={...job,storage_verified:true,assets:[],review_items:[...job.review_items,...args.p_review],lease_token:null};
   job.status=job.review_items.length?'needs_review':'completed';return {data:structuredClone(job),error:null};
  }
  throw new Error('Unexpected RPC');
 });
 const db={rpc,storage:{from:()=>({remove})},from:()=>({update:()=>{const q={eq:()=>q,then:resolve=>{job.lease_token=null;resolve({data:null,error:null});}};return q;}})};
 return {service:createClientErasureService({db,base}),rpc,remove,calls,job:()=>job};
}
describe('owned attachment inventory',()=>{
 it('deduplicates owned public, private, signed and bare references without fetching them',()=>{
  const job=sample();job.assets=[`${owner}/before-after/photo.jpg`,{before_url:`${base}/storage/v1/object/sign/florrie-private/${owner}/before-after/photo.jpg?token=secret`,after_url:`${base}/storage/v1/object/public/content-images/${owner}/b.jpg`},[{media:{url:`auth-owner/gallery/c.jpg`}}]];
  expect(erasureAssets(job,base)).toEqual({objects:[{bucket:'florrie-private',key:`${owner}/before-after/photo.jpg`},{bucket:'content-images',key:`${owner}/b.jpg`},{bucket:'florrie-private',key:'auth-owner/gallery/c.jpg'}],review:[]});
 });
 it('ignores captions and unrelated links in saved history while keeping its actual media',()=>{
  const job=sample();job.assets=[[{caption:`${base}/storage/v1/object/authenticated/florrie-private/${owner}/receipts/unrelated.jpg`,link_url:`${base}/storage/v1/object/authenticated/florrie-private/${owner}/receipts/other.jpg`,media:{url:`${owner}/gallery/attached.jpg`}}]];
  expect(erasureAssets(job,base).objects).toEqual([{bucket:'florrie-private',key:`${owner}/gallery/attached.jpg`}]);
 });
 it('finds before/after layouts and alternative media without treating their labels as files',()=>{
  const job=sample();job.assets=[{media:{type:'layout',layout:{kind:'split',headline:'Beautiful brows',before_url:`${owner}/gallery/before.jpg`}},alternatives:[{type:'image',image_url:`${owner}/gallery/after.jpg`}]}];
  expect(erasureAssets(job,base)).toEqual({objects:[{bucket:'florrie-private',key:`${owner}/gallery/before.jpg`},{bucket:'florrie-private',key:`${owner}/gallery/after.jpg`}],review:[]});
 });
 it.each([
  `${other}/gallery/private.jpg`,`${base}/storage/v1/object/public/content-images/${other}/photo.jpg`,
  `${base}/storage/v1/object/public/logos/${owner}/logo.jpg`,
  `https://foreign.example/storage/v1/object/public/content-images/${owner}/photo.jpg`,
  `${base}/storage/v1/object/authenticated/florrie-private/${owner}/%2e%2e/secret.jpg`,
  `${base}/storage/v1/object/authenticated/florrie-private/${owner}/gallery/a%2fb.jpg`,
  `${owner}/../other/photo.jpg`,
 ])('flags an unsafe or external reference without treating it as an owned object: %s',ref=>{
  const job={...sample(),assets:[ref]};
  expect(erasureAssets(job,base)).toEqual({objects:[],review:[{type:'attachment',reference:ref}]});
 });
 it('includes revision and reel attachments while ignoring their text',()=>{
  const job={...sample(),assets:[{last_revision:{media:{image_url:`${owner}/gallery/revision.jpg`},note:'Private wording'},reel:{frames:[{video_url:`${owner}/gallery/reel.mp4`}]}}]};
  expect(erasureAssets(job,base).objects.map(o=>o.key)).toEqual([`${owner}/gallery/revision.jpg`,`${owner}/gallery/reel.mp4`]);
 });
 it('does not try to remove inline data already cleared in the transaction',()=>{
  expect(erasureAssets({...sample(),assets:['data:image/png;base64,AA','blob:local']},base)).toEqual({objects:[],review:[]});
 });
});
describe('durable client attachment cleanup',()=>{
 it('returns complete only after the database verifies removed storage objects',async()=>{
  const f=fixture();const result=await f.service.request(owner,'c1');
  expect(result).toMatchObject({erased:true,status:'completed',storage_verified:true});
  expect(f.remove).toHaveBeenCalledWith([`${owner}/before-after/photo.jpg`]);
  expect(f.calls.at(-1)).toMatchObject({name:'finish_client_erasure_storage',args:{p_objects:[{bucket:'florrie-private',key:`${owner}/before-after/photo.jpg`}]}});
  expect(f.job().assets).toEqual([]);
 });
 it('retains the manifest after a provider outage and resumes without repeating client erasure',async()=>{
  const f=fixture();f.remove.mockResolvedValueOnce({error:new Error('offline')});
  expect(await f.service.request(owner,'c1')).toMatchObject({erased:false,status:'pending_storage',storage_verified:false});
  expect(f.job().assets).toEqual(sample().assets);
  expect(f.calls.some(c=>c.name==='finish_client_erasure_storage')).toBe(false);
  expect(await f.service.request(owner,'c1')).toMatchObject({erased:true,status:'completed'});
  expect(f.remove).toHaveBeenCalledTimes(2);
 });
 it('keeps an ambiguous verification result pending and retryable',async()=>{
  const f=fixture();const original=f.rpc.getMockImplementation();f.rpc.mockImplementation(async(name,args)=>name==='finish_client_erasure_storage'?{error:new Error('object still exists')}:original(name,args));
  expect(await f.service.request(owner,'c1')).toMatchObject({erased:false,status:'pending_storage'});
  expect(f.job().assets).toEqual(sample().assets);expect(f.job().lease_token).toBeNull();
 });
 it('serialises concurrent recovery attempts using the saved lease',async()=>{
  const f=fixture();let release;f.remove.mockImplementation(()=>new Promise(resolve=>{release=()=>resolve({data:[],error:null});}));
  const first=f.service.process('j1');await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
  expect(await f.service.process('j1')).toBeNull();expect(f.remove).toHaveBeenCalledTimes(1);
  release();expect((await first).status).toBe('completed');
 });
 it('returns honest incomplete status for provider records without leaking their URLs or identifiers',async()=>{
  const f=fixture({assets:['https://provider.example/private.jpg'],review_items:[{type:'provider_record',provider:'stripe',reference:'cus_secret'}]});
  const result=await f.service.request(owner,'c1');
  expect(result).toMatchObject({erased:false,status:'needs_review',review_required:true,client_record_anonymised:true});
  expect(f.remove).not.toHaveBeenCalled();expect(f.job().review_items).toHaveLength(2);
  expect(JSON.stringify(result)).not.toMatch(/cus_secret|provider\.example/);
 });
 it('does not repeat Storage removal after completion',async()=>{
  const f=fixture({status:'completed',assets:[],storage_verified:true});
  expect((await f.service.request(owner,'c1')).erased).toBe(true);expect(f.remove).not.toHaveBeenCalled();
 });
 it('rejects a wrong-owner database result before touching storage',async()=>{
  const f=fixture({beautician_id:other});
  await expect(f.service.request(owner,'c1')).rejects.toThrow('not confirmed');expect(f.remove).not.toHaveBeenCalled();
 });
 it('does not expose manifest or review records in status',()=>{
  const status=clientErasureStatus({...sample(),status:'needs_review',review_items:[{reference:'secret'}]});
  expect(status.erased).toBe(false);expect(status).not.toHaveProperty('assets');expect(status).not.toHaveProperty('review_items');
 });
 it('distinguishes a completed request with retained records from full erasure',()=>{
  const status=clientErasureStatus({...sample(),status:'completed',storage_verified:true,completion_result:'completed_with_retained_records'});
  expect(status).toMatchObject({request_completed:true,erased:false,retained_records:true,review_required:false});
  expect(status.message).toContain('documented exception');
  expect(clientErasureStatus({...sample(),status:'completed',completion_result:'erased'}))
   .toMatchObject({request_completed:true,erased:true,retained_records:false});
 });
});
