import { supabaseAnon } from '../config.js';
import { createFounderAudit, FOUNDER_ENDPOINT_ACTIONS, isFounderUuid } from '../services/founder-audit.js';

const INVALID_AUTH_CODES = new Set(['bad_jwt', 'invalid_jwt', 'session_not_found', 'session_expired', 'user_not_found', 'user_banned', 'token_expired']);
const MAX_TOKEN_LIFETIME_SECONDS = 3600;

// This is decoded only after getUser verifies this exact bearer. Authorization
// then checks the current database grant/session, never JWT metadata.
function verifiedSession(token, userId, now) {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const seconds = Math.floor(now() / 1000);
    if (claims.sub !== userId || claims.role !== 'authenticated' || !isFounderUuid(claims.session_id)
      || !(claims.aud === 'authenticated' || Array.isArray(claims.aud) && claims.aud.includes('authenticated'))
      || !Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat)
      || claims.exp <= seconds || claims.iat > seconds + 60 || claims.exp <= claims.iat
      || claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SECONDS
      || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds + 30))) return null;
    return claims.session_id;
  } catch { return null; }
}

export function createFounderAuth({ auth = supabaseAnon.auth, audit = createFounderAudit(), now = Date.now } = {}) {
  return function requireFounder({ endpoint, action = 'read', subject = () => null } = {}) {
    if (FOUNDER_ENDPOINT_ACTIONS[endpoint] !== action || typeof subject !== 'function') throw new Error('Founder route needs a fixed audit endpoint/action');
    return async (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      const denied = () => res.status(401).json({ code: 'FOUNDER_SESSION_INVALID', error: 'Sign in again to open the founder dashboard.' });
      const unavailable = () => res.status(503).json({ code: 'FOUNDER_UNAVAILABLE', error: 'Founder access could not be verified. Try again.' });
      const header = req.headers.authorization;
      const token = typeof header === 'string' && header.length <= 16000 && /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(header)?.[1];
      if (!token) return denied();
      try {
        // Deliberately bypass req.user, salon middleware and every auth cache.
        const { data, error } = await auth.getUser(token);
        // Supabase also represents a revoked session as this SDK error with
        // status 400 and no code. It is a sign-in failure, not an Auth outage.
        if (error) return error.status === 401 || error.status === 403 || error.name === 'AuthSessionMissingError' || INVALID_AUTH_CODES.has(error.code) ? denied() : unavailable();
        const user = data?.user;
        if (!user || !isFounderUuid(user.id)) return denied();
        const sessionId = verifiedSession(token, user.id, now);
        if (!sessionId) return denied();
        const subjectId = subject(req);
        if (endpoint === 'account' ? !isFounderUuid(subjectId) : subjectId !== null) return res.status(400).json({ error: 'Invalid founder account identifier.' });
        const status = await audit({ authUserId: user.id, sessionId, action, endpoint, subjectId });
        if (status === 'invalid_session') return denied();
        if (status === 'forbidden') return res.status(403).json({ code: 'FOUNDER_ACCESS_REQUIRED', error: 'This account does not have founder access.' });
        if (status !== 'authorized') return unavailable();
        req.founder = Object.freeze({ auth_user_id: user.id, session_id: sessionId,
          email: user.email_confirmed_at && typeof user.email === 'string' ? user.email : null });
        return next();
      } catch { return unavailable(); }
    };
  };
}

export const requireFounder = createFounderAuth();
