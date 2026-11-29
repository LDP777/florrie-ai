export function isPrivateContentUrl(value) {
  try { return /\/storage\/v1\/object\/(authenticated|sign)\/florrie-private\//.test(new URL(value).pathname); }
  catch { return false; }
}

export async function resolveContentImage(value, { sign } = {}) {
  if (!isPrivateContentUrl(value)) return value;
  const signer = sign || (await import('./storage.js')).signedUrl;
  const url = await signer(value);
  if (!url) throw new Error('Could not open this private photo. Refresh and try again.');
  return url;
}
