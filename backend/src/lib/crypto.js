import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const CURRENT_VERSION = 'v2';
const VERSION_AAD = Buffer.from('florrie.default-encryption.v2');

function hexKey(value, name = 'Encryption key') {
  if (!/^[a-f0-9]{64}$/i.test(value || '')) throw new Error(`${name} must be 64 hex chars`);
  return Buffer.from(value, 'hex');
}

function configuredKey() {
  return process.env.ENCRYPTION_KEY ? hexKey(process.env.ENCRYPTION_KEY, 'ENCRYPTION_KEY') : null;
}

// Temporary compatibility with records written before a dedicated key existed.
// ENCRYPTION_LEGACY_KEY can pin that key before rotating the Supabase credential.
// Disable this reader after migrate-default-encryption.mjs verifies zero legacy
// records. Versioned ciphertext never uses this fallback.
function legacyKey() {
  if (process.env.ENCRYPTION_LEGACY_KEY) return hexKey(process.env.ENCRYPTION_LEGACY_KEY, 'ENCRYPTION_LEGACY_KEY');
  if (process.env.NODE_ENV === 'production' && !process.env.SUPABASE_SERVICE_KEY) throw new Error('Legacy encryption key is unavailable');
  return createHash('sha256')
    .update(process.env.SUPABASE_SERVICE_KEY || 'dev-fallback-key')
    .digest();
}

/**
 * Explicit provider keys retain their existing format. Default writes use v2
 * after ENCRYPTION_KEY is configured; the rollout can deploy the reader first.
 */
export function encrypt(obj, key) {
  const plaintext = JSON.stringify(obj);
  const current = key === undefined ? configuredKey() : null;
  const versioned = key === undefined && !!current;
  if (key === undefined && !current && process.env.ENCRYPTION_LEGACY_READ_ENABLED === 'false') {
    throw new Error('ENCRYPTION_KEY is required after the legacy transition');
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key === undefined ? current || legacyKey() : hexKey(key), iv);
  if (versioned) cipher.setAAD(VERSION_AAD);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const parts = [
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ];
  return (versioned ? [CURRENT_VERSION, ...parts] : parts).join(':');
}

function envelope(encoded) {
  if (typeof encoded !== 'string') throw new Error('Invalid encrypted format');
  const parts = encoded.split(':');
  if (parts.length === 4 && parts[0] !== CURRENT_VERSION) throw new Error('Unknown encryption version');
  const versioned = parts.length === 4;
  if (versioned) parts.shift();
  if (parts.length !== 3 || !parts.every(part => /^[A-Za-z0-9+/]+={0,2}$/.test(part))) throw new Error('Invalid encrypted format');
  const [iv, tag, data] = parts.map(part => Buffer.from(part, 'base64'));
  if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH || !data.length
    || [iv, tag, data].some((part, i) => part.toString('base64') !== parts[i])) throw new Error('Invalid encrypted format');
  return { iv, tag, data, versioned };
}

function open({ iv, tag, data, versioned }, key) {
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  if (versioned) decipher.setAAD(VERSION_AAD);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

export function decrypt(encoded, key) {
  const value = envelope(encoded);
  if (key !== undefined) return open(value, hexKey(key));
  const current = configuredKey();
  if (value.versioned) {
    if (!current) throw new Error('ENCRYPTION_KEY is required for versioned data');
    return open(value, current);
  }
  if (process.env.ENCRYPTION_LEGACY_READ_ENABLED === 'false') throw new Error('Legacy encrypted data needs migration');
  const candidates = current ? [current, legacyKey()] : [legacyKey()];
  for (const candidate of candidates) {
    try { return open(value, candidate); } catch { /* Try only the configured legacy key. */ }
  }
  throw new Error('Encrypted data could not be opened');
}

export function isEncrypted(val) {
  try { envelope(val); return true; } catch { return false; }
}
