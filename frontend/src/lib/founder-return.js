// A short-lived destination hint, never an access grant or an arbitrary URL.
const KEY = 'florrie_founder_signin_return';
export function rememberFounderReturn() {
  try { sessionStorage.setItem(KEY, String(Date.now() + 15 * 60_000)); } catch { /* Email sign-in still returns directly. */ }
}
export function readFounderReturn() {
  try {
    const value = sessionStorage.getItem(KEY);
    const expires = Number(value);
    return value && Number.isSafeInteger(expires) && expires > Date.now() && expires <= Date.now() + 15 * 60_000 ? '/founder' : null;
  } catch { return null; }
}
export function takeFounderReturn() {
  const target = readFounderReturn();
  try { sessionStorage.removeItem(KEY); } catch { /* Storage is optional. */ }
  return target;
}
