import { it } from 'vitest';
it('rehearses voucher commerce in disposable PostgreSQL', async () => {
  await import('../voucher-commerce-sql.mjs');
}, 30_000);
