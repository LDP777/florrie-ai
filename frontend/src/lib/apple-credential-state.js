const STORAGE_KEY = 'florrie.nativeAppleSession.v1';
export const APPLE_SESSION_CHANGED = 'florrie:apple-session-changed';

function claims(session) {
  try {
    const part = session?.access_token?.split('.')[1];
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
  } catch { return null; }
}
function subject(identity) {
  const value = identity?.provider === 'apple' && identity.identity_data?.sub;
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}
function sessionId(session) {
  const value = claims(session)?.session_id;
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;
}
function browserStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}
function read(storage) {
  try { return JSON.parse(storage?.getItem(STORAGE_KEY) || 'null'); } catch { return null; }
}
function clear(storage) { try { storage?.removeItem(STORAGE_KEY); } catch { /* Storage may be unavailable. */ } }

// Store only identifiers linking the native Apple login to this Supabase
// session. Apple identity tokens and authorization codes are never persisted.
export function rememberNativeAppleSession(session, appleUserId, storage = browserStorage()) {
  const id = sessionId(session);
  if (!id || !session?.user?.id || typeof appleUserId !== 'string' || !appleUserId || !storage?.setItem
    || !session.user.identities?.some(identity => subject(identity) === appleUserId)) return false;
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify({ userId: session.user.id, sessionId: id, appleUserId }));
    return true;
  } catch { return false; }
}

export function nativeAppleSession(session, storage = browserStorage()) {
  const id = sessionId(session), user = session?.user;
  if (!id || !user?.id) return null;
  const saved = read(storage);
  if (saved?.userId === user.id && saved.sessionId === id
    && user.identities?.some(identity => subject(identity) === saved.appleUserId)) return saved;
  // Existing builds did not record the native login. Recognise only an
  // Apple-only OAuth account; a linked Apple identity does not make a password
  // or Google session an Apple session. JWT claims here correlate local state,
  // never authorise server access or confirm account-deletion completion.
  const identities = user.identities || [];
  const methods = claims(session)?.amr?.map(item => item.method) || [];
  if (identities.length === 1 && subject(identities[0]) && methods.includes('oauth')
    && !methods.some(method => ['password', 'otp', 'magiclink', 'recovery', 'invite', 'sso/saml'].includes(method))) {
    return { userId: user.id, sessionId: id, appleUserId: subject(identities[0]) };
  }
  return null;
}

export function createAppleCredentialMonitor({ auth, checkCredential, storage = browserStorage(), onRevoked = () => {} }) {
  let disposed = false, generation = 0, running = false, repeat = false;
  const schedule = () => { queueMicrotask(() => { void check(); }); };
  const subscription = auth.onAuthStateChange?.((event) => {
    generation++;
    if (event === 'SIGNED_OUT') clear(storage);
    else schedule(); // Never await Supabase calls inside its auth callback.
  })?.data?.subscription;

  async function check() {
    if (disposed) return;
    if (running) { repeat = true; return; }
    running = true;
    const run = generation;
    try {
      const current = await auth.getSession();
      if (disposed || run !== generation || current.error) return;
      const identity = nativeAppleSession(current.data?.session, storage);
      if (!identity) return;
      const result = await checkCredential(identity.appleUserId);
      // An outage or transferred credential is not proof of revocation.
      if (disposed || run !== generation || !['revoked', 'not_found'].includes(result?.state)) return;
      const latest = await auth.getSession();
      const still = nativeAppleSession(latest.data?.session, storage);
      if (disposed || run !== generation || latest.error || still?.userId !== identity.userId
        || still.sessionId !== identity.sessionId || still.appleUserId !== identity.appleUserId) return;
      const signedOut = await auth.signOut({ scope: 'local' });
      if (signedOut?.error || disposed) return;
      clear(storage);
      onRevoked();
    } catch { /* Try again on resume; never treat a failed check as revocation. */ }
    finally { running = false; if (repeat && !disposed) { repeat = false; schedule(); } }
  }
  return { check, dispose() { disposed = true; generation++; subscription?.unsubscribe(); } };
}
