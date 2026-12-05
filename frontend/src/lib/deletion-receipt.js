const key = 'florrie_deletion_status_token';
const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function savedDeletionReceipt() {
  for (const store of ['sessionStorage', 'localStorage']) {
    try {
      const value = window[store].getItem(key);
      if (valid(value)) return value;
    } catch { /* Storage can be unavailable in a private window. */ }
  }
  return null;
}

export function rememberDeletionReceipt(value) {
  if (!valid(value)) throw new Error('Invalid deletion receipt');
  let saved = false;
  for (const store of ['localStorage', 'sessionStorage']) {
    try {
      window[store].setItem(key, value);
      saved ||= window[store].getItem(key) === value;
    } catch { /* Try the other store. */ }
  }
  return saved;
}

export function forgetDeletionReceipt(value) {
  for (const store of ['sessionStorage', 'localStorage']) {
    try {
      if (window[store].getItem(key) === value) window[store].removeItem(key);
    } catch { /* No storage access. */ }
  }
}
