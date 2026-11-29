// Recheck after each await: a token request can complete after sign-out or a
// salon switch. Never use the new account's token for an old account's screen.
export function createOwnerAuth({ auth, authId, isCurrent = () => true }) {
  return Object.fromEntries(['getSession', 'refreshSession'].map(method => [method, async () => {
    if (!authId || !isCurrent()) throw new Error('Reopen connections for your signed-in salon.');
    const result = await auth[method]();
    if (!isCurrent() || result.data?.session?.user?.id !== authId) {
      throw new Error('Reopen connections for your signed-in salon.');
    }
    return result;
  }]));
}
