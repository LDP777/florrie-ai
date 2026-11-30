import { encrypt, decrypt } from '../lib/crypto.js';
import { appleConsentConfig, appleClientSecret, appleHash, createAppleIdentityVerifier, AppleConsentError, APPLE_ISSUER } from '../lib/apple-sign-in.js';

const review = () => { throw new AppleConsentError('APPLE_REVIEW_REQUIRED', 409); };
const checked = async promise => {
  const result = await promise;
  if (result.error) throw new AppleConsentError();
  return result.data;
};

export function createAppleConsentStore(db) {
  return {
    async hasRecovery(authId) {
      const { data, error } = await db.from('apple_consent_tokens').select('id').eq('auth_id', authId).limit(1);
      // A pre-migration deployment cannot have saved these records. Other DB
      // failures are not proof that no Apple permission remains.
      if (error && ['42P01', 'PGRST205'].includes(error.code)) return false;
      if (error) throw new AppleConsentError();
      return !!data?.length;
    },
    context: (authId, sessionId) => checked(db.rpc('apple_consent_context', { p_auth_id: authId, p_session_id: sessionId })),
    async begin({ authId, sessionId, codeHash, subject }) {
      const { data, error } = await db.rpc('begin_apple_consent_exchange', {
        p_auth_id: authId, p_session_id: sessionId, p_code_hash: codeHash, p_verified_subject: subject,
      });
      if (error) throw new AppleConsentError(error.code === '23505' ? 'APPLE_CODE_REPLAYED' : 'APPLE_SESSION_INVALID', 409);
      return data;
    },
    finish: (id, authId, codeHash, encrypted) => checked(db.rpc('finish_apple_consent_exchange', {
      p_exchange_id: id, p_auth_id: authId, p_code_hash: codeHash, p_token_encrypted: encrypted,
    })),
    fail: (id, authId, state) => checked(db.from('apple_consent_tokens').update({ state, updated_at: new Date().toISOString() })
      .eq('id', id).eq('auth_id', authId).eq('state', 'exchanging')),
    // One SQL snapshot: an exchange cannot disappear between a ready-token
    // query and an unresolved-exchange query when its late response arrives.
    recovery: authId => checked(db.rpc('apple_consent_recovery', { p_auth_id: authId })),
    async revoked(row) {
      const rows = await checked(db.from('apple_consent_tokens').update({ state: 'revoked', token_encrypted: null, updated_at: new Date().toISOString() })
        .eq('id', row.id).eq('auth_id', row.auth_id).eq('state', 'ready').select('id'));
      if (!rows?.length) throw new AppleConsentError();
    },
  };
}

export function createAppleConsentService({ db, env = process.env, request = (...args) => fetch(...args), now = Date.now,
  store = createAppleConsentStore(db), verifyIdentity = createAppleIdentityVerifier({ request, now }),
  encode = value => encrypt(value, env.ENCRYPTION_KEY), decode = value => decrypt(value, env.ENCRYPTION_KEY),
} = {}) {
  const config = () => appleConsentConfig(env);
  return {
    enabled: () => !!config(),
    async capture({ authId, sessionId, authorizationCode, identityToken, nonce }) {
      const settings = config();
      if (!settings) return { captured: false, enabled: false };
      if (typeof authorizationCode !== 'string' || !authorizationCode || authorizationCode.length > 2048 || /[\s\x00-\x1f\x7f]/.test(authorizationCode)
        || typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) throw new AppleConsentError('APPLE_REQUEST_INVALID', 400);
      const context = await store.context(authId, sessionId);
      if (!context?.subject) throw new AppleConsentError('APPLE_SESSION_INVALID', 401);
      const nonceHash = appleHash(nonce);
      await verifyIdentity(identityToken, { audience: settings.clientId, subject: context.subject, nonce: nonceHash, code: authorizationCode });
      const codeHash = appleHash(authorizationCode);
      // This reservation serializes with the account-deletion freeze. It also
      // survives Auth removal and prevents two replicas consuming one code.
      const record = await store.begin({ authId, sessionId, codeHash, subject: context.subject });
      if (!record?.id) throw new AppleConsentError();
      let response, values;
      try {
        response = await request(`${APPLE_ISSUER}/auth/token`, {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'error', signal: AbortSignal.timeout(15000),
          body: new URLSearchParams({ client_id: settings.clientId, client_secret: appleClientSecret(settings, now()),
            code: authorizationCode, grant_type: 'authorization_code' }).toString(),
        });
        // The native AuthenticationServices plugin sends no redirect URI.
        // Do not copy the unused JS redirectURI option into this exchange.
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          const definiteFailure = response.status === 400 && ['invalid_grant', 'invalid_client', 'invalid_request', 'unsupported_grant_type'].includes(result?.error);
          await store.fail(record.id, authId, definiteFailure ? 'failed' : 'needs_review');
          throw new AppleConsentError();
        }
        values = await response.json();
        await verifyIdentity(values.id_token, { audience: settings.clientId, subject: context.subject, nonce: nonceHash, code: authorizationCode });
        if (typeof values.refresh_token !== 'string' || !values.refresh_token || values.refresh_token.length > 8192) throw new AppleConsentError();
        const encrypted = encode({ authId, codeHash, clientId: settings.clientId, subjectHash: appleHash(context.subject), refreshToken: values.refresh_token });
        // Persist against the reserved identity even if deletion removed its
        // Auth session during Apple's response. The deletion job owns cleanup.
        await store.finish(record.id, authId, codeHash, encrypted);
        return { captured: true, enabled: true };
      } catch {
        // A lost response can consume a single-use code. Keep this uncertainty
        // durable instead of reporting provider cleanup complete on deletion.
        await store.fail(record.id, authId, 'needs_review').catch(() => {});
        throw new AppleConsentError();
      }
    },
    async revokeForDeletion(snapshot) {
      // Before activation no tables/keys are required by existing accounts.
      const settings = config();
      if (!settings) {
        if (snapshot.identity_providers?.includes('apple') || await store.hasRecovery(snapshot.auth_id)) review();
        return;
      }
      const recovery = await store.recovery(snapshot.auth_id);
      let confirmed = recovery.hasRevoked, unfinished = false;
      for (const row of recovery.rows) {
        if (row.auth_id !== snapshot.auth_id) review();
        if (row.state === 'exchanging') {
          if (now() - Date.parse(row.created_at) < 120000) throw new AppleConsentError();
          unfinished = true; continue;
        }
        if (row.state !== 'ready') { unfinished = true; continue; }
        let credentials;
        try { credentials = decode(row.token_encrypted); } catch { throw new AppleConsentError(); }
        if (credentials?.authId !== snapshot.auth_id || credentials.codeHash !== row.code_hash
          || credentials.subjectHash !== row.subject_hash || credentials.clientId !== settings.clientId
          || typeof credentials.refreshToken !== 'string' || !credentials.refreshToken) review();
        let response;
        try {
          response = await request(`${APPLE_ISSUER}/auth/revoke`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
            headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
              client_id: settings.clientId, client_secret: appleClientSecret(settings, now()), token: credentials.refreshToken, token_type_hint: 'refresh_token',
            }).toString() });
        } catch { throw new AppleConsentError(); }
        if (response.status !== 200) {
          if (response.status >= 500 || response.status === 429) throw new AppleConsentError();
          review(); // Apple documents 200 for an already-invalidated token.
        }
        await store.revoked(row);
        confirmed = true;
      }
      // A later sign-in may have created a fresh grant without returning a
      // token. Revocation of an earlier token cannot prove that grant closed.
      if (recovery.unconfirmed) {
        if (recovery.unconfirmed.state === 'exchanging' && now() - Date.parse(recovery.unconfirmed.created_at) < 120000) throw new AppleConsentError();
        unfinished = true;
      }
      if (unfinished) review();
      if (recovery.rows.length >= 25) throw new AppleConsentError();
      if (!confirmed && snapshot.identity_providers?.includes('apple')) review();
    },
  };
}
