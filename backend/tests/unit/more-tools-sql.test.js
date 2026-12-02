import { it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
it('protects More settings, gift credit, promo limits and loyalty rewards in PostgreSQL', () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('../more-tools-sql.mjs', import.meta.url))], { encoding: 'utf8', timeout: 30000 });
  expect(output).toContain('PASS:');
}, 35000);
