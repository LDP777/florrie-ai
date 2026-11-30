function sessionId(session) {
  try { return JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).session_id; }
  catch { return null; }
}

// Keep the one-time code in this call only. Older native builds, missing
// signing configuration and provider outages must still allow normal sign-in.
export async function captureNativeAppleToken({ auth, session, response, nonce, apiBase, request = fetch }) {
  if (!session?.user?.id || !sessionId(session) || !response?.authorizationCode || !response?.identityToken || !nonce) return false;
  try {
    const capability = await request(`${apiBase}/api/auth/apple/native-capability`, { signal: AbortSignal.timeout(2500), cache: 'no-store' });
    if (!capability.ok || (await capability.json()).enabled !== true) return false;
    const current = await auth.getSession();
    const active = current.data?.session;
    if (current.error || active?.user?.id !== session.user.id || sessionId(active) !== sessionId(session)) return false;
    const saved = await request(`${apiBase}/api/auth/apple/native-token`, { method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${active.access_token}` },
      body: JSON.stringify({ authorizationCode: response.authorizationCode, identityToken: response.identityToken, nonce }),
      signal: AbortSignal.timeout(25000),
    });
    return saved.ok && (await saved.json()).captured === true;
  } catch { return false; }
}
