import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_NATIVE_CLIENT_ID = 'ai.florrie.app';
export const appleHash = value => createHash('sha256').update(value).digest('hex');
export class AppleConsentError extends Error {
  constructor(code = 'APPLE_UNAVAILABLE', status = 503) {
    super('Apple permission cleanup could not be confirmed.');
    this.name = 'AppleConsentError'; this.code = code; this.status = status;
  }
}
const reject = () => { throw new AppleConsentError('APPLE_IDENTITY_INVALID', 403); };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

export function appleConsentConfig(env = process.env) {
  if (env.APPLE_CONSENT_CLEANUP_ENABLED !== 'true'
    || env.APPLE_NATIVE_CLIENT_ID !== APPLE_NATIVE_CLIENT_ID
    || !/^[A-Z0-9]{10}$/.test(env.APPLE_SIGN_IN_TEAM_ID || '')
    || !/^[A-Z0-9]{10}$/.test(env.APPLE_SIGN_IN_KEY_ID || '')
    || !/^[a-f0-9]{64}$/i.test(env.ENCRYPTION_KEY || '')) return null;
  try {
    const key = createPrivateKey((env.APPLE_SIGN_IN_PRIVATE_KEY || '').replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return { clientId: APPLE_NATIVE_CLIENT_ID, teamId: env.APPLE_SIGN_IN_TEAM_ID,
      keyId: env.APPLE_SIGN_IN_KEY_ID, key, encryptionKey: env.ENCRYPTION_KEY };
  } catch { return null; }
}

export function appleClientSecret(config, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  const unsigned = `${encode({ alg: 'ES256', kid: config.keyId })}.${encode({
    iss: config.teamId, sub: config.clientId, aud: APPLE_ISSUER, iat: seconds - 30, exp: seconds + 300,
  })}`;
  try { return `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: config.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`; }
  catch { throw new AppleConsentError(); }
}

// Fixed Apple origin, bounded caching and an algorithm allowlist. A JWT header
// cannot choose a key URL or turn an RSA signature into an HMAC comparison.
export function createAppleIdentityVerifier({ request = (...args) => fetch(...args), now = Date.now } = {}) {
  let cached = [], fetchedAt = 0, inFlight;
  async function publicKey(kid) {
    let key = cached.find(item => item.kid === kid);
    if (now() - fetchedAt >= 3600000 || !key) {
      if (!inFlight && (now() - fetchedAt >= 30000 || !cached.length)) {
        inFlight = (async () => {
          try {
            const response = await request(`${APPLE_ISSUER}/auth/keys`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
            if (!response.ok) throw new AppleConsentError();
            const value = await response.json();
            if (!Array.isArray(value.keys) || !value.keys.length || value.keys.length > 10) throw new AppleConsentError();
            cached = value.keys.filter(item => item.kty === 'RSA' && item.alg === 'RS256' && item.use === 'sig'
              && typeof item.kid === 'string' && typeof item.n === 'string' && typeof item.e === 'string');
            fetchedAt = now();
          } catch { throw new AppleConsentError(); }
          finally { inFlight = null; }
        })();
      }
      if (inFlight) await inFlight;
      key = cached.find(item => item.kid === kid);
    }
    if (!key) reject();
    try { return createPublicKey({ key, format: 'jwk' }); } catch { reject(); }
  }
  return async (token, { audience = APPLE_NATIVE_CLIENT_ID, nonce, code, subject } = {}) => {
    if (typeof token !== 'string' || token.length > 16384 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) reject();
    const parts = token.split('.');
    let header, claims;
    try { header = JSON.parse(Buffer.from(parts[0], 'base64url')); claims = JSON.parse(Buffer.from(parts[1], 'base64url')); } catch { reject(); }
    if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string'
      || !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid) || header.crit || header.jku || header.jwk || header.x5u) reject();
    const key = await publicKey(header.kid);
    let valid = false;
    try { valid = verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url')); } catch { reject(); }
    const seconds = Math.floor(now() / 1000);
    if (!valid || claims.iss !== APPLE_ISSUER || claims.aud !== audience
      || !Number.isSafeInteger(claims.exp) || claims.exp <= seconds
      || !Number.isSafeInteger(claims.iat) || claims.iat > seconds + 60 || claims.iat < seconds - 600
      || claims.exp <= claims.iat || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds + 30))
      || typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 256
      || (subject !== undefined && claims.sub !== subject)
      || (nonce !== undefined && claims.nonce !== nonce)) reject();
    if (claims.c_hash !== undefined && (!code || claims.c_hash !== createHash('sha256').update(code).digest().subarray(0, 16).toString('base64url'))) reject();
    return claims;
  };
}

// Decode only after Supabase getUser has verified this exact bearer token.
// The database separately checks this session still exists for this user.
export function verifiedSupabaseSessionId(token, userId) {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    if (claims.sub === userId && claims.role === 'authenticated'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claims.session_id)) return claims.session_id;
  } catch { /* The route returns a generic authentication failure. */ }
  throw new AppleConsentError('APPLE_SESSION_INVALID', 401);
}
