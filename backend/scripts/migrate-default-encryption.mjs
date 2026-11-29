// Dry run by default. This script prints counts and cursors, never credentials.
import { supabase } from '../src/config.js';
import { migrateDefaultEncryption } from '../src/lib/default-encryption-migration.js';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const table = option('--table'), after = option('--after');
if (!['beauticians', 'account_deletions'].includes(table)
  || (after && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(after))) {
  throw new Error('Usage: node backend/scripts/migrate-default-encryption.mjs --table beauticians|account_deletions [--limit 200] [--after UUID] [--apply]');
}
try {
  const result = await migrateDefaultEncryption(supabase, { table, after, limit: Number(option('--limit') || 200), apply: args.includes('--apply') });
  console.log(JSON.stringify(result));
  if (result.unreadable || result.conflicted || result.leased) process.exitCode = 2;
} catch {
  console.error('Encryption migration stopped. No credentials were printed. Check configuration and investigate before retrying.');
  process.exitCode = 1;
}
