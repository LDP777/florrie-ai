import { randomUUID } from 'node:crypto';
import { supabase } from '../config.js';

const BUCKETS = new Set(['florrie-private', 'content-images']);
const checked = async promise => { const result = await promise; if (result.error) throw result.error; return result.data; };
const one = value => Array.isArray(value) ? value[0] : value;

// References can be nested in before/after objects and saved Content revisions.
// Never fetch an attachment URL: only remove a validated key in our own Storage.
export function erasureAssets(job, base = process.env.SUPABASE_URL) {
  const strings = new Set(), objects = new Map(), review = [];
  const visit = value => {
    if (typeof value === 'string') { if (/^(?:https?:|data:|blob:)/i.test(value) || /^[a-z0-9_-]+\//i.test(value)) strings.add(value); }
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      // A caption can contain a link to an unrelated saved receipt. Inspect only
      // media-bearing fields; a text link is not proof that the file is attached.
      for(const key of ['url','path','image_url','before_url','after_url','before','after','media','photos','layout','alternatives','history','last_revision','reel','frames','thumbnail_url','video_url']) if(key in value) visit(value[key]);
    }
  };
  visit(job.assets);
  if (strings.size > 1000) throw new Error('Attachment inventory requires operator review');
  const origin = new URL(base).origin;
  for (const value of strings) {
    if (/^(?:data:|blob:)/i.test(value)) continue; // Cleared with the source row.
    try {
      if (value.length > 8192 || /[\\\u0000]/.test(value) || /%(?:2f|5c|2e|00)/i.test(value)) throw new Error();
      let bucket='florrie-private', key=value;
      if (/^https?:/i.test(value)) {
        const url=new URL(value);
        if (url.origin!==origin || url.username || url.password || url.hash) throw new Error();
        const match=/^\/storage\/v1\/object\/(?:public|authenticated|sign)\/(florrie-private|content-images)\/(.+)$/.exec(url.pathname);
        if (!match) throw new Error();
        [,bucket,key]=match;
        key=decodeURIComponent(key);
      }
      const parts=key.split('/');
      if (!BUCKETS.has(bucket) || ![job.beautician_id,job.auth_id].filter(Boolean).includes(parts[0])
        || parts.length<2 || parts.some(p=>!p||p==='.'||p==='..') || /[%\\\u0000]/.test(key)) throw new Error();
      objects.set(`${bucket}/${key}`,{bucket,key});
    } catch { review.push({type:'attachment',reference:value}); }
  }
  return {objects:[...objects.values()],review};
}

export function clientErasureStatus(job) {
  return {
    id:job.id, status:job.status,
    erased:job.status==='completed' && job.completion_result!=='completed_with_retained_records',
    request_completed:job.status==='completed',
    retained_records:job.completion_result==='completed_with_retained_records',
    client_record_anonymised:true, storage_verified:job.storage_verified===true,
    review_required:job.status==='needs_review',
    kept:['appointments','transactions','financial_payment_references'],
    client:{id:job.client_id,first_name:'Deleted client'}, deleted_at_recorded:true,
    ...(job.status==='needs_review'?{message:'Client details have been cleared. Linked records still need a separate review.'}:{}),
    ...(job.completion_result==='completed_with_retained_records'?{message:'The request is complete. Some records are retained under a documented exception.'}:{}),
    ...(job.status==='pending_storage'?{message:'Client details have been cleared. Attachment removal will retry until it is verified.'}:{}),
  };
}

export function createClientErasureService({db=supabase,base=process.env.SUPABASE_URL}={}) {
  async function process(id) {
    const lease=randomUUID();
    const job=one(await checked(db.rpc('claim_client_erasure',{p_id:id,p_lease:lease})));
    if (!job) return null;
    try {
      const {objects,review}=erasureAssets(job,base);
      for (const bucket of BUCKETS) {
        const keys=objects.filter(o=>o.bucket===bucket).map(o=>o.key);
        for(let offset=0;offset<keys.length;offset+=50) await checked(db.storage.from(bucket).remove(keys.slice(offset,offset+50)));
      }
      const done=one(await checked(db.rpc('finish_client_erasure_storage',{p_id:id,p_lease:lease,p_objects:objects,p_review:review})));
      if (!done || done.id!==id || !done.storage_verified) throw new Error('Client attachment removal was not confirmed');
      return done;
    } catch (error) {
      // Keep the original manifest for a restart. A failure here must never turn
      // a partially completed erase into a successful API response.
      await db.from('client_erasure_jobs').update({lease_token:null,lease_until:null}).eq('id',id).eq('lease_token',lease);
      throw error;
    }
  }
  return {
    async request(owner,client) {
      let job=one(await checked(db.rpc('begin_client_erasure',{p_owner:owner,p_client:client})));
      if (!job || job.beautician_id!==owner || job.client_id!==client) throw new Error('Client erasure was not confirmed');
      if (job.status==='pending_storage') {
        try { job=await process(job.id)||job; }
        catch { /* Manifest is durable; report pending, never erased:true. */ }
      }
      return clientErasureStatus(job);
    },
    process,
    async retryPending() {
      const jobs=await checked(db.from('client_erasure_jobs').select('id').eq('status','pending_storage').order('requested_at').limit(10));
      let completed=0, pending=0;
      for (const job of jobs||[]) {
        try { if ((await process(job.id))?.status==='completed') completed++; else pending++; }
        catch { pending++; }
      }
      return {attempted:jobs?.length||0,completed,pending};
    },
  };
}
export const clientErasure=createClientErasureService();
export const retryClientErasures=()=>clientErasure.retryPending();
