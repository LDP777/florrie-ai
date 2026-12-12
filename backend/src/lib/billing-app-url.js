export function billingAppUrl(configured = process.env.APP_URL) {
  const base = configured?.trim().replace(/\/+$/, '');
  if (!base || base === 'https://app.florrie.ai') return 'https://florrie.ai';
  return base;
}
