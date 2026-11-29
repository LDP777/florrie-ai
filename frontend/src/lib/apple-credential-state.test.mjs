import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppleCredentialMonitor, nativeAppleSession, rememberNativeAppleSession } from './apple-credential-state.js';

const identity = (provider, sub) => ({ provider, identity_data: { sub } });
function session({ userId = 'owner', sessionId = 'session-one', identities = [identity('apple', 'apple-owner')], method = 'oauth' } = {}) {
  const payload = Buffer.from(JSON.stringify({ session_id: sessionId, amr: [{ method }] })).toString('base64url');
  return { user: { id: userId, identities }, access_token: `header.${payload}.signature`, refresh_token: 'never-store-this' };
}
function storage() {
  const values = new Map();
  return { values, getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
function fixture(initial = session()) {
  const saved = storage(), calls = [], notices = [];
  let current = initial, listener, state = 'authorized', signOutError = null;
  const auth = {
    getSession: async () => ({ data: { session: current } }),
    onAuthStateChange: fn => { listener = fn; return { data: { subscription: { unsubscribe: () => { listener = null; } } } }; },
    signOut: async options => {
      calls.push(options);
      if (signOutError) return { error: signOutError };
      current = null; listener?.('SIGNED_OUT', null); return { error: null };
    },
  };
  const checkCredential = async userId => { notices.push(userId); return { state }; };
  let revoked = 0;
  const monitor = createAppleCredentialMonitor({ auth, checkCredential: id => fixtureCheck(id), storage: saved, onRevoked: () => { revoked++; } });
  let fixtureCheck = checkCredential;
  return { saved, calls, notices, monitor, get revoked() { return revoked; },
    state(value) { state = value; }, check(fn) { fixtureCheck = fn; }, failSignOut(value) { signOutError = value; },
    switch(next, emit = true) { current = next; if (emit) listener?.('SIGNED_IN', current); },
  };
}

test('native login records only IDs, bound to the matching Apple identity and Supabase session', () => {
  const saved = storage(), linked = session({ identities: [identity('apple', 'apple-owner'), identity('google', 'google-owner')] });
  assert.equal(rememberNativeAppleSession(linked, 'someone-else', saved), false);
  assert.equal(saved.values.size, 0);
  assert.equal(rememberNativeAppleSession(linked, 'apple-owner', saved), true);
  assert.deepEqual(nativeAppleSession(linked, saved), { userId: 'owner', sessionId: 'session-one', appleUserId: 'apple-owner' });
  const stored = [...saved.values.values()].join('');
  assert.doesNotMatch(stored, /header|signature|refresh|never-store/);
  assert.equal(nativeAppleSession(session({ sessionId: 'password-session', method: 'password', identities: linked.user.identities }), saved), null);
  assert.equal(nativeAppleSession(session({ userId: 'another-owner', identities: linked.user.identities }), saved), null);
});

test('old Apple-only OAuth sessions can be checked without treating linked Google or password sign-ins as Apple', () => {
  const saved = storage();
  assert.equal(nativeAppleSession(session(), saved).appleUserId, 'apple-owner');
  assert.equal(nativeAppleSession(session({ method: 'password' }), saved), null);
  assert.equal(nativeAppleSession(session({ identities: [identity('apple', 'apple-owner'), identity('google', 'google-owner')] }), saved), null);
  assert.equal(nativeAppleSession({ user: { id: 'owner' }, access_token: 'malformed' }, saved), null);
});

test('restricted web storage and missing Apple identity do not break sign-in', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('Storage unavailable'); } });
  try {
    assert.equal(rememberNativeAppleSession(session(), 'apple-owner'), false);
    assert.equal(nativeAppleSession(session()).appleUserId, 'apple-owner');
    assert.equal(rememberNativeAppleSession(session({ identities: [identity('google', 'google-owner')] }), null, storage()), false);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('an old native shell with no credential-check method cannot crash or sign out the user', async () => {
  const f = fixture(), oldPlugin = {};
  f.check(id => oldPlugin.checkCredential({ userId: id }));
  await f.monitor.check();
  assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0);
  f.check(async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }); });
  await f.monitor.check();
  assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0); f.monitor.dispose();
});

test('password, Google and signed-out sessions never request an Apple lookup', async () => {
  for (const initial of [null, session({ method: 'password' }), session({ identities: [identity('google', 'google-owner')] })]) {
    const f = fixture(initial); f.state('revoked'); await f.monitor.check();
    assert.deepEqual(f.notices, []); assert.deepEqual(f.calls, []); f.monitor.dispose();
  }
});

for (const state of ['revoked', 'not_found']) test(`${state} signs out the matching native Apple session and removes its marker`, async () => {
  const f = fixture();
  rememberNativeAppleSession(session(), 'apple-owner', f.saved);
  f.state(state); await f.monitor.check();
  assert.deepEqual(f.notices, ['apple-owner']);
  assert.deepEqual(f.calls, [{ scope: 'local' }]);
  assert.equal(f.revoked, 1); assert.equal(f.saved.values.size, 0);
  f.monitor.dispose();
});

for (const state of ['authorized', 'transferred', 'unknown']) test(`${state} never gets treated as revocation`, async () => {
  const f = fixture(); f.state(state); await f.monitor.check();
  assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0); f.monitor.dispose();
});

test('a failed Apple lookup preserves the session and can retry on the next check', async () => {
  const f = fixture();
  f.check(async () => { throw new Error('Apple unavailable'); }); await f.monitor.check();
  assert.deepEqual(f.calls, []);
  f.check(async () => ({ state: 'revoked' })); await f.monitor.check();
  assert.equal(f.calls.length, 1); f.monitor.dispose();
});

test('revocation is not claimed when local sign-out fails', async () => {
  const f = fixture(); rememberNativeAppleSession(session(), 'apple-owner', f.saved);
  f.state('revoked'); f.failSignOut(new Error('Session storage unavailable'));
  await f.monitor.check(); assert.equal(f.revoked, 0); assert.equal(f.saved.values.size, 1);
  f.failSignOut(null); await f.monitor.check(); assert.equal(f.revoked, 1); f.monitor.dispose();
});

test('a late Apple response cannot sign out a newer account or same-user password session', async () => {
  for (const next of [session({ userId: 'another-owner', method: 'password' }), session({ sessionId: 'new-password-session', method: 'password' })]) {
    const f = fixture(); let reply;
    f.check(() => new Promise(resolve => { reply = resolve; }));
    const checking = f.monitor.check();
    await new Promise(resolve => setImmediate(resolve));
    f.switch(next); reply({ state: 'revoked' }); await checking;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0); f.monitor.dispose();
  }
});

test('the final session check catches changes even without an auth event', async () => {
  const f = fixture();
  f.check(async () => { f.switch(session({ sessionId: 'password-session', method: 'password' }), false); return { state: 'revoked' }; });
  await f.monitor.check(); assert.deepEqual(f.calls, []); f.monitor.dispose();
});

test('an old revoked response cannot remove a fresh Apple sign-in for the same owner', async () => {
  const f = fixture(); let reply;
  f.check(() => new Promise(resolve => { reply = resolve; }));
  const checking = f.monitor.check();
  await new Promise(resolve => setImmediate(resolve));
  f.check(async () => ({ state: 'authorized' }));
  f.switch(session({ sessionId: 'fresh-apple-session' }));
  reply({ state: 'revoked' }); await checking;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0); f.monitor.dispose();
});

test('disposal and simultaneous resume checks cannot apply stale logout work', async () => {
  const f = fixture(); let reply, requests = 0;
  f.check(() => { requests++; return new Promise(resolve => { reply = resolve; }); });
  const first = f.monitor.check(); await f.monitor.check();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1); f.monitor.dispose(); reply({ state: 'revoked' }); await first;
  assert.deepEqual(f.calls, []); assert.equal(f.revoked, 0);
});
