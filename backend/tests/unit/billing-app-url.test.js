import { expect, it } from 'vitest';
import { billingAppUrl } from '../../src/lib/billing-app-url.js';

it('sends artists to the published web app and preserves staging return URLs', () => {
  expect(billingAppUrl('')).toBe('https://florrie.ai');
  expect(billingAppUrl('https://app.florrie.ai/')).toBe('https://florrie.ai');
  expect(billingAppUrl('https://florrie.ai/')).toBe('https://florrie.ai');
  expect(billingAppUrl('http://127.0.0.1:4819/')).toBe('http://127.0.0.1:4819');
});
