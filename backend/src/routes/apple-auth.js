import { Router } from 'express';
import { supabase, supabaseAnon } from '../config.js';
import { createAppleConsentService } from '../services/apple-consent.js';
import { AppleConsentError, verifiedSupabaseSessionId } from '../lib/apple-sign-in.js';

export function createAppleAuthRouter({ service = createAppleConsentService({ db: supabase }), auth = supabaseAnon.auth } = {}) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/native-capability', (_req, res) => res.json({ enabled: service.enabled() }));
  router.post('/native-token', async (req, res) => {
    if (!service.enabled()) return res.json({ enabled: false, captured: false });
    try {
      const token = /^Bearer ([^\s]+)$/.exec(req.get('authorization') || '')?.[1];
      if (!token) throw new AppleConsentError('APPLE_SESSION_INVALID', 401);
      const { data, error } = await auth.getUser(token);
      if (error || !data?.user?.id) throw new AppleConsentError('APPLE_SESSION_INVALID', 401);
      const sessionId = verifiedSupabaseSessionId(token, data.user.id);
      const body = req.body || {};
      if (Object.keys(body).some(key => !['authorizationCode', 'identityToken', 'nonce'].includes(key))) throw new AppleConsentError('APPLE_REQUEST_INVALID', 400);
      const result = await service.capture({ authId: data.user.id, sessionId,
        authorizationCode: body.authorizationCode, identityToken: body.identityToken, nonce: body.nonce });
      res.json(result);
    } catch (error) {
      // Never forward/log Apple responses, JWTs, authorization codes, Supabase
      // errors or fetch exceptions. Account sign-in remains usable on failure.
      const known = error instanceof AppleConsentError;
      res.status(known ? error.status : 503).json({ captured: false, code: known ? error.code : 'APPLE_UNAVAILABLE', error: 'Apple permission cleanup could not be prepared. Sign-in is still available.' });
    }
  });
  return router;
}

export default createAppleAuthRouter();
