const DAY = 86_400_000;

export function dateRange(days = 30, now = new Date()) {
  const to = now.toISOString().slice(0, 10);
  return { from: new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * DAY).toISOString().slice(0, 10), to };
}

export function validDateRange(from, to) {
  const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  return valid(from) && valid(to) && from <= to && (Date.parse(to) - Date.parse(from)) / DAY < 366;
}

export function founderQuery(values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== '' && value !== undefined && value !== null) params.set(key, String(value));
  }
  return params.toString();
}

export function formatCount(value) {
  return typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('en-GB').format(value) : 'Unknown';
}

export function formatMoney(value, currency = 'GBP', { minor = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unknown';
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 2 }).format(minor ? value / 100 : value); }
  catch { return 'Unknown'; }
}

export function formatDate(value, { time = false } = {}) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return 'Unknown';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone: 'UTC' }).format(new Date(value));
}

// Exports contain only fields the current view has authorised and displayed.
// Prefix formula-like values before quoting; CSV quoting alone is insufficient.
export function toCsv(headers, rows) {
  const cell = value => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function downloadCsv(filename, headers, rows) {
  downloadCsvText(filename, toCsv(headers, rows));
}

export function downloadCsvText(filename, csv) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function accessError(message, status = 401) {
  const error = new Error(message); error.status = status; return error;
}

export async function readFounderJson(path, { auth, authId, apiBase = '', fetchImpl = fetch, signal, timeoutMs = 20_000, responseType = 'json' } = {}) {
  if (!auth || !authId) throw accessError('Sign in to open the founder dashboard.');
  const readSession = async () => {
    let timer;
    try {
      return await Promise.race([
        auth.getSession(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Your sign-in check is taking too long. Try again.')), timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  };
  const result = await readSession();
  const session = result.data?.session;
  if (result.error || !session?.access_token || session.user?.id !== authId) throw accessError('Your sign-in changed. Sign in again to continue.');
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(`${apiBase}/api/founder${path}`, {
    // Bodyless read POST also bypasses older installed service workers that
    // cached all GET /api responses before the founder route existed.
    method: 'POST', cache: 'no-store', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Authorization: `Bearer ${session.access_token}`, Accept: responseType === 'csv' ? 'text/csv' : 'application/json' },
  });
  const payload = responseType === 'csv' ? await response.text() : await response.json().catch(() => null);
  const current = await readSession();
  if (current.error || current.data?.session?.user?.id !== authId) throw accessError('Your sign-in changed. Sign in again to continue.');
  if (!response.ok || !payload) {
    const message = ({
      400: 'Check the date range and account filters.',
      401: 'Sign in again to continue.',
      403: 'This account does not have founder access.',
      413: 'There are too many accounts to export at once. Narrow the filters.',
      429: 'Wait a minute before trying again.',
    })[response.status] || 'Could not load this data. Try again.';
    throw accessError(message, response.status || 500);
  }
  return payload;
}
