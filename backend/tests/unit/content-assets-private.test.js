import { describe,it,expect,vi } from 'vitest';
vi.mock('../../src/config.js',()=>({supabase:{}}));
import { contentAsset,contentDeliveryUrl,privateContentReference } from '../../src/lib/content-assets.js';
import { protectContentDrafts } from '../../src/services/content-draft-privacy.js';

const owner='fictional-salon',base='https://fictional.supabase.co',key=`${owner}/content-v2/post.jpg`;
const publicUrl=`${base}/storage/v1/object/public/content-images/${key}`;
const enabled={CONTENT_DRAFT_PRIVACY_ENABLED:'true'};
const privateUrl=`${base}/storage/v1/object/authenticated/florrie-private/${key}`;
describe('private Content assets',()=>{
 it('stores a durable auth-only reference and signs a fresh provider URL only when requested',async()=>{
   const sign=vi.fn(async(path,expiry)=>({data:{signedUrl:`${base}/storage/v1/object/sign/florrie-private/${path}?token=temporary-${expiry}`}}));
   const db={storage:{from:vi.fn(()=>({createSignedUrl:sign}))}};
   expect(privateContentReference(owner,key,base)).toBe(privateUrl);
   expect(sign).not.toHaveBeenCalled();
   expect(await contentDeliveryUrl(owner,privateUrl,{db,base,expiresIn:86400})).toContain('?token=temporary-86400');
   expect(sign).toHaveBeenCalledWith(key,86400);
   expect(contentAsset(owner,`${base}/storage/v1/object/sign/florrie-private/${key}?token=old`,base).reference).toBe(privateUrl);
 });
 it.each([
   `${base}/storage/v1/object/authenticated/florrie-private/another-salon/gallery/photo.jpg`,
   `${base}/storage/v1/object/authenticated/florrie-private/${owner}/receipts/private.jpg`,
   `${base}/storage/v1/object/authenticated/florrie-private/${owner}/gallery/%2e%2e/receipts/private.jpg`,
   `${base}/storage/v1/object/authenticated/florrie-private/${owner}/gallery/%252fsecret.jpg`,
   `https://elsewhere.example/storage/v1/object/authenticated/florrie-private/${key}`,
   `${base}/storage/v1/object/public/florrie-private/${key}`,
 ])('refuses an unsafe or unrelated private object: %s',async url=>{
   const db={storage:{from:vi.fn()}};
   await expect(contentDeliveryUrl(owner,url,{db,base})).rejects.toThrow('salon');
   expect(db.storage.from).not.toHaveBeenCalled();
 });
 it('fails when signing fails or points at another object',async()=>{
   for(const result of [{error:{message:'unavailable'}},{data:{signedUrl:`${base}/storage/v1/object/sign/florrie-private/${owner}/gallery/wrong.jpg?token=x`}}]){
     const db={storage:{from:()=>({createSignedUrl:async()=>result})}};
     await expect(contentDeliveryUrl(owner,privateUrl,{db,base})).rejects.toThrow();
   }
 });
});

function migrationFixture({badCopy=false,repoint=true,failRemove=false,objectName=key}={}) {
 const calls=[];let privateBytes=null,removed=false;
 const privateKey=objectName.split('/').length===2?`${owner}/gallery/legacy-public/${objectName.split('/')[1]}`:objectName;
 const encode=value=>value.split('/').map(encodeURIComponent).join('/');
 const previous=`${base}/storage/v1/object/public/content-images/${encode(objectName)}`;
 const replacement=`${base}/storage/v1/object/authenticated/florrie-private/${encode(privateKey)}`;
 const original=new Blob(['fictional-image'],{type:'image/jpeg'});
 const db={rpc:vi.fn(async(name,args)=>{
   calls.push(name);
   if(name==='content_draft_assets_to_protect')return{data:removed?[]:[{beautician_id:owner,object_name:objectName}]};
   expect(args).toEqual({p_owner:owner,p_old:previous,p_new:replacement,p_object_name:objectName});return{data:repoint};
 }),storage:{from:bucket=>({
   download:async path=>{expect(path).toBe(bucket==='content-images'?objectName:privateKey);return{data:bucket==='content-images'?original:new Blob([badCopy?'different':privateBytes])};},
   upload:async(path,buffer)=>{expect(path).toBe(privateKey);calls.push('copy');if(privateBytes)return{error:{statusCode:409}};privateBytes=buffer;return{};},
   remove:async paths=>{expect(paths).toEqual([objectName]);calls.push('remove');if(failRemove)return{error:{message:'retry'}};removed=true;return{data:[]};},
 })}};
 return{db,calls};
}
describe('legacy public draft cleanup',()=>{
 it.each([undefined,'false','TRUE','1',true])('does no inventory or storage work until explicitly enabled: %s',async value=>{
   const db={rpc:vi.fn(),storage:{from:vi.fn()}};
   expect(await protectContentDrafts({db,base,env:{CONTENT_DRAFT_PRIVACY_ENABLED:value}}))
     .toEqual({status:'awaiting_client_update',checked:0,protected:0});
   expect(db.rpc).not.toHaveBeenCalled();expect(db.storage.from).not.toHaveBeenCalled();
 });
 it('copies, verifies, repoints then retires the public object, and repeats safely',async()=>{
   const {db,calls}=migrationFixture();
   expect(await protectContentDrafts({db,base,env:enabled})).toEqual({checked:1,protected:1});
   expect(calls).toEqual(['content_draft_assets_to_protect','copy','repoint_private_content_asset','remove']);
   expect(await protectContentDrafts({db,base,env:enabled})).toEqual({checked:0,protected:0});
 });
 it('keeps the original if the private copy differs or a post is being published',async()=>{
   const mismatch=migrationFixture({badCopy:true});
   await expect(protectContentDrafts({db:mismatch.db,base,env:enabled})).rejects.toThrow('did not match');
   expect(mismatch.calls).not.toContain('repoint_private_content_asset');expect(mismatch.calls).not.toContain('remove');
   const publishing=migrationFixture({repoint:false});
   expect(await protectContentDrafts({db:publishing.db,base,env:enabled})).toEqual({checked:1,protected:0});expect(publishing.calls).not.toContain('remove');
 });
 it('reports failed removal for retry instead of claiming the draft is private',async()=>{
   const {db}=migrationFixture({failRemove:true});await expect(protectContentDrafts({db,base,env:enabled})).rejects.toThrow('retry');
 });
 it.each([`${owner}/gallery/Éllie #1?.jpg`,`${owner}/early-photo.jpg`])('protects exact object bytes for legacy or URL-encoded paths: %s',async objectName=>{
   const {db,calls}=migrationFixture({objectName});
   expect(await protectContentDrafts({db,base,env:enabled})).toEqual({checked:1,protected:1});
   expect(calls).toEqual(['content_draft_assets_to_protect','copy','repoint_private_content_asset','remove']);
 });
});
