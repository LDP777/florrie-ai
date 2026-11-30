import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureNativeAppleToken } from './apple-token-capture.js';
const session = (owner = 'owner', id = 'session') => ({ user: { id: owner }, access_token: `x.${Buffer.from(JSON.stringify({ session_id: id })).toString('base64url')}.x` });
const current = session(), response = { authorizationCode: 'one-time-code', identityToken: 'id-token', user: 'do-not-forward' };
function setup() {
  const calls = [], auth = { getSession: async () => ({ data: { session: current } }) };
  const request = async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => url.endsWith('native-capability') ? { enabled: true } : { captured: true } }; };
  return { calls, auth, args: { auth, session: current, response, nonce: 'nonce', apiBase: 'https://api.example.test', request } };
}
test('native capture uses the authenticated owner session and exact plugin authorizationCode field', async () => {
  const { calls, args } = setup(); assert.equal(await captureNativeAppleToken(args), true);
  assert.equal(calls.length, 2); assert.equal(calls[1].options.headers.authorization, `Bearer ${current.access_token}`);
  assert.deepEqual(JSON.parse(calls[1].options.body), { authorizationCode: response.authorizationCode, identityToken: response.identityToken, nonce: 'nonce' });
  assert.equal(calls[1].url, 'https://api.example.test/api/auth/apple/native-token');
});
test('disabled configuration and old plugin responses preserve sign-in without sending secrets', async () => {
  const { calls, args } = setup(); assert.equal(await captureNativeAppleToken({ ...args, response: { identityToken: 'id' } }), false); assert.equal(calls.length, 0);
  args.request = async (...values) => { calls.push(values); return { ok: true, json: async () => ({ enabled: false }) }; };
  assert.equal(await captureNativeAppleToken(args), false); assert.equal(calls.length, 1); assert.equal(calls[0][1].body, undefined);
});
test('an account switch, sign-out, or replacement session prevents token submission', async () => {
  for (const changed of [null, session('different'), session('owner', 'new-session')]) {
    const { calls, args, auth } = setup(); auth.getSession = async () => ({ data: { session: changed } });
    assert.equal(await captureNativeAppleToken(args), false); assert.equal(calls.length, 1);
  }
});
test('provider and API failures neither throw into login nor log secrets', async () => {
  const { args } = setup(); args.request = async () => { throw new Error('private-token'); };
  assert.equal(await captureNativeAppleToken(args), false);
});
