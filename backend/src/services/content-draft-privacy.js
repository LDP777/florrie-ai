import { createHash } from 'node:crypto';
import { supabase } from '../config.js';
import { contentAsset, privateContentReference } from '../lib/content-assets.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const checked = async promise => { const { data,error } = await promise; if(error) throw new Error('Draft storage migration needs retry.'); return data; };
const bytes = async blob => {
  if (!blob || !blob.size || blob.size > 20 * 1024 * 1024) throw new Error('Draft image could not be verified.');
  return Buffer.from(await blob.arrayBuffer());
};

export async function protectContentDrafts({ db = supabase, base = process.env.SUPABASE_URL, env = process.env } = {}) {
  // Existing iPhone builds cannot resolve private Content references. Retire
  // their public images only after the compatible native build is verified.
  if (env.CONTENT_DRAFT_PRIVACY_ENABLED !== 'true') return { status: 'awaiting_client_update', checked: 0, protected: 0 };
  const inventory = await checked(db.rpc('content_draft_assets_to_protect'));
  if (!Array.isArray(inventory)) throw new Error('Draft storage inventory unavailable.');
  let protectedCount = 0;
  for (const item of inventory) {
    const encodedPath = item.object_name.split('/').map(encodeURIComponent).join('/');
    const oldUrl = `${new URL(base).origin}/storage/v1/object/public/content-images/${encodedPath}`;
    const source = contentAsset(item.beautician_id,oldUrl,base);
    const targetKey = source.key.split('/').length===2
      ? `${item.beautician_id}/gallery/legacy-public/${source.key.split('/')[1]}` : source.key;
    const reference = privateContentReference(item.beautician_id,targetKey,base);
    const original = await checked(db.storage.from('content-images').download(source.key));
    const buffer = await bytes(original);
    const target = db.storage.from('florrie-private');
    const upload = await target.upload(targetKey,buffer,{contentType:original.type || 'image/jpeg',upsert:false,cacheControl:'3600'});
    if(upload.error && String(upload.error.statusCode || upload.error.status)!=='409' && upload.error.error!=='Duplicate' && upload.error.code!=='Duplicate') throw new Error('Private draft copy failed.');
    const copy = await checked(target.download(targetKey));
    if(hash(await bytes(copy))!==hash(buffer)) throw new Error('Private draft copy did not match.');
    const repointed = await checked(db.rpc('repoint_private_content_asset',{p_owner:item.beautician_id,p_old:source.reference,p_new:reference,p_object_name:source.key}));
    if(repointed!==true) continue;
    // Copy is verified and references have moved. Repeating after interruption
    // is safe: the inventory also recognises the new private reference.
    await checked(db.storage.from('content-images').remove([source.key]));
    protectedCount++;
  }
  return { checked:inventory.length, protected:protectedCount };
}
