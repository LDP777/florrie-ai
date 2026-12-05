import { supabase } from '../../config.js';
import { contentAsset, CONTENT_PRIVATE_BUCKET } from '../../lib/content-assets.js';

// Older apps render image_url directly. Give only the signed-in owner a
// short preview on read. Keep durable references in the database, artwork,
// approval hashes and publishing jobs. A missing preview must never turn a
// successful edit into a failed response that the app might submit twice.
const fields = new Set(['image_url', 'before_url', 'after_url']);
export async function legacyPreviews(owner, result, { db = supabase, base = process.env.SUPABASE_URL } = {}) {
  if (!result || typeof result !== 'object') return result;
  const output = structuredClone(result);
  const targets = new Map();
  const queue = [output];
  while (queue.length) {
    const row = queue.pop();
    for (const [name, value] of Object.entries(row)) {
      if (value && typeof value === 'object') {
        queue.push(value);
        continue;
      }
      if (!fields.has(name) || typeof value !== 'string' || !value.includes('/florrie-private/')) continue;
      row[name] = null;
      try {
        const ref = contentAsset(owner, value, base);
        if (!ref.private) continue;
        // A newer installed app can still open the durable reference if signing fails.
        row[name] = ref.reference;
        if (!targets.has(ref.key)) targets.set(ref.key, []);
        targets.get(ref.key).push({ row, name });
      } catch {
        /* Never sign paths outside this salon's Content folders. */
      }
    }
  }
  const keys = [...targets.keys()];
  for (let i = 0; i < keys.length; i += 100) {
    const batch = keys.slice(i, i + 100);
    try {
      const { data, error } = await db.storage.from(CONTENT_PRIVATE_BUCKET).createSignedUrls(batch, 900);
      if (error || !Array.isArray(data)) continue;
      for (const item of data) {
        if (!item?.signedUrl || item.error || !batch.includes(item.path)) continue;
        try {
          const url = new URL(item.signedUrl),
            ref = contentAsset(owner, item.signedUrl, base);
          if (
            !ref.private ||
            ref.key !== item.path ||
            !url.pathname.includes('/object/sign/') ||
            !url.searchParams.get('token')
          )
            continue;
          for (const { row, name } of targets.get(ref.key)) row[name] = url.href;
        } catch {
          /* A bad result cannot grant access to another file. */
        }
      }
    } catch {
      /* Leave the durable reference. No public fallback. */
    }
  }
  return output;
}
