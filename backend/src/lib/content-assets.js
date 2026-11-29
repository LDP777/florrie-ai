import { supabase } from '../config.js';

export const CONTENT_PRIVATE_BUCKET = 'florrie-private';
const problem = () => Object.assign(new Error('Choose a photo saved in this salon’s Content library.'), { status: 400 });

// A durable reference carries no credential. Only this salon's content folders
// may be read with the service key; receipts and consultation photos are excluded.
export function contentAsset(owner, value, base = process.env.SUPABASE_URL) {
  try {
    if (typeof owner !== 'string' || !/^[a-z0-9_-]+$/i.test(owner) || typeof value !== 'string') throw problem();
    if (/%(?:2f|5c|00|2e)/i.test(value) || /[\\\x00]/.test(value)) throw problem();
    const url = new URL(value), origin = new URL(base);
    if (url.origin !== origin.origin || url.username || url.password || url.hash) throw problem();
    const path = decodeURIComponent(url.pathname);
    const match = /^\/storage\/v1\/object\/(public|authenticated|sign)\/(content-images|florrie-private)\/(.+)$/.exec(path);
    if (!match || (match[2] === 'florrie-private' ? match[1] === 'public' : match[1] !== 'public')) throw problem();
    const key = match[3], parts = key.split('/');
    if (key.includes('%')) throw problem();
    if (parts[0] !== owner || parts.length < 2 || parts.some(p => !p || p === '.' || p === '..')) throw problem();
    if (match[2] === 'florrie-private' && parts.length < 3) throw problem();
    // Early public uploads used owner/file.jpg. Private assets always live in
    // a Content folder; never let a service-role signer expose another feature.
    if ((match[2] === 'florrie-private' || parts.length > 2) && !['gallery','content-v2','content-assistant'].includes(parts[1])) throw problem();
    return { bucket: match[2], key, private: match[2] === CONTENT_PRIVATE_BUCKET,
      reference: `${origin.origin}/storage/v1/object/${match[2] === CONTENT_PRIVATE_BUCKET ? 'authenticated' : 'public'}/${match[2]}/${key.split('/').map(encodeURIComponent).join('/')}` };
  } catch { throw problem(); }
}

export function privateContentReference(owner, key, base = process.env.SUPABASE_URL) {
  if (typeof key !== 'string') throw problem();
  return contentAsset(owner, `${new URL(base).origin}/storage/v1/object/authenticated/${CONTENT_PRIVATE_BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`, base).reference;
}

export function isStoredContentAsset(value) {
  return typeof value === 'string' && /(?:\/storage\/v1\/object\/|\/florrie-private\/)/.test(value);
}

// Legacy external public photos are still supported. Credential-bearing URLs
// must instead be resolved through the owner-scoped storage helper below.
export function contentImageUrlProblem(imageUrl) {
  const raw = String(imageUrl || '').trim();
  if (!raw) return 'This post has no photo attached, so Instagram has nothing to publish.';
  let url;
  try { url = new URL(raw); } catch { return 'The photo link on this post is not a valid web address.'; }
  if (!['https:', 'http:'].includes(url.protocol)) return 'The photo has not finished uploading yet. Re-attach it and try again.';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '::1' || host === '::' || /^0\./.test(host)
      || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^(fc|fd|fe80):/i.test(host))
    return 'The photo is on an address only this server can reach. Re-attach a saved Content photo.';
  if (url.username || url.password || /\/object\/sign\//.test(url.pathname) || url.searchParams.has('token'))
    return 'This photo uses a temporary access link. Choose its saved Content photo so Florrie can prepare a fresh link.';
  return null;
}

export function contentProviderError(value) {
  return String(value || 'Could not prepare this post. Try again.')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[photo link]')
    .replace(/(?:token|access_token)(?:=|%3[dD])[^\s&"'<>]+/gi, 'token=[redacted]');
}

// The caller must check the owner's approval/AI permission before sharing this
// URL. It is never persisted in the post, so expiry cannot break a saved draft.
export async function contentDeliveryUrl(owner, value, { db = supabase, base = process.env.SUPABASE_URL, expiresIn = 3600, allowExternal = false } = {}) {
  if (allowExternal && !isStoredContentAsset(value)) {
    const issue = contentImageUrlProblem(value);
    if (issue) throw Object.assign(new Error(issue), { status: 400 });
    return new URL(value).href;
  }
  const ref = contentAsset(owner, value, base);
  if (!ref.private) return ref.reference;
  if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 86400) throw problem();
  const { data, error } = await db.storage.from(ref.bucket).createSignedUrl(ref.key, expiresIn);
  if (error || !data?.signedUrl) throw Object.assign(new Error('Could not prepare this private photo. Try again.'), { status: 503 });
  try {
    const signed = new URL(data.signedUrl), expected = contentAsset(owner, data.signedUrl, base);
    if (!signed.searchParams.get('token') || expected.key !== ref.key || expected.bucket !== ref.bucket) throw problem();
    return signed.href;
  } catch { throw Object.assign(new Error('Could not prepare this private photo. Try again.'), { status: 503 }); }
}
