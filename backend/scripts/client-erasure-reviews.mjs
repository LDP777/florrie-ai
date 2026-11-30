// Operator-only. This records evidence AFTER cleanup; it performs no provider deletion.
// References must point to restricted case records, not tokens or signed URLs.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const usage = `Usage:
  node backend/scripts/client-erasure-reviews.mjs list --owner UUID
  node backend/scripts/client-erasure-reviews.mjs show --owner UUID --request UUID
  node backend/scripts/client-erasure-reviews.mjs due --owner UUID
  node backend/scripts/client-erasure-reviews.mjs resolve --owner UUID --request UUID
    --item-index N --item-hash SHA256 --action removed|not_subject|retained_with_lawful_basis
    --evidence CASE-REFERENCE --operator OPERATOR-REFERENCE --confirm-reviewed
    [--basis-file PRIVATE-FILE --review-due ISO-TIMESTAMP]

The show command supplies the exact item index/hash. Review the original item and
the restricted evidence before confirming. A retained item requires a documented
lawful basis and a future review date. Completion with retained records is not full
erasure. The script never removes a provider record or changes a retention policy.
Signed attachment URLs are omitted from show output. The service-only inventory
RPC remains the source for authorised review of those original references.`;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reference = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,199}$/;
const operator = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,119}$/;
const actions = new Set(['removed', 'not_subject', 'retained_with_lawful_basis']);

export function parseReviewArgs(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { command: 'help' };
  const [command, ...rest] = args;
  if (!['list', 'show', 'due', 'resolve'].includes(command)) throw new Error(usage);
  const values = {};
  const allowed = new Set(['--owner', ...(command === 'show' || command === 'resolve' ? ['--request'] : []),
    ...(command === 'resolve' ? ['--item-index', '--item-hash', '--action', '--evidence', '--operator', '--basis-file', '--review-due', '--confirm-reviewed'] : [])]);
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (!allowed.has(key) || Object.hasOwn(values, key)) throw new Error('Unknown or repeated argument. Use --help.');
    if (key === '--confirm-reviewed') { values[key] = true; continue; }
    if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('Missing argument value. Use --help.');
    values[key] = rest[++i];
  }
  if (!uuid.test(values['--owner'] || '')) throw new Error('A valid owner UUID is required.');
  const out = { command, owner: values['--owner'] };
  if (command === 'show' || command === 'resolve') {
    if (!uuid.test(values['--request'] || '')) throw new Error('A valid request UUID is required.');
    out.request = values['--request'];
  }
  if (command !== 'resolve') return out;
  if (values['--confirm-reviewed'] !== true) throw new Error('The --confirm-reviewed flag is required after checking the evidence.');
  if (!/^(0|[1-9][0-9]*)$/.test(values['--item-index'] || '') || Number(values['--item-index']) > 2147483647)
    throw new Error('A zero-based item index is required.');
  if (!/^[0-9a-f]{64}$/.test(values['--item-hash'] || '')) throw new Error('The exact item hash from show is required.');
  if (!actions.has(values['--action'])) throw new Error('Choose a supported review action.');
  if (!reference.test(values['--evidence'] || '') || !operator.test(values['--operator'] || ''))
    throw new Error('Use non-secret case and operator references without spaces or URL query strings.');
  Object.assign(out, { itemIndex: Number(values['--item-index']), itemHash: values['--item-hash'],
    action: values['--action'], evidence: values['--evidence'], operator: values['--operator'] });
  if (out.action === 'retained_with_lawful_basis') {
    const date = values['--review-due'];
    if (!values['--basis-file'] || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(date || '')
      || !Number.isFinite(Date.parse(date))) throw new Error('Retained records require --basis-file and a timezone-qualified --review-due.');
    out.basisFile = values['--basis-file']; out.reviewDue = new Date(date).toISOString();
  } else if (values['--basis-file'] || values['--review-due']) {
    throw new Error('Only retained records take a basis and review date.');
  }
  return out;
}

const safeIdentifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value) ? value : undefined;
function itemSummary(item = {}) {
  const result = { type: safeIdentifier(item.type) || 'unknown' };
  for (const field of ['provider', 'platform', 'id', 'external_id']) {
    const value = safeIdentifier(item[field]);
    if (value) result[field] = value;
  }
  if (typeof item.reference === 'string') {
    if (['provider_record', 'provider_review'].includes(item.type) && safeIdentifier(item.reference))
      result.reference = item.reference;
    else {
      result.reference_sha256 = createHash('sha256').update(item.reference).digest('hex');
      try { result.reference_host = new URL(item.reference).host; } catch { /* Do not print raw references. */ }
    }
  }
  return result;
}
export function safeInventory(inventory) {
  return { request_id: inventory.request_id, beautician_id: inventory.beautician_id, status: inventory.status,
    storage_verified: inventory.storage_verified, completion_result: inventory.completion_result,
    items: (inventory.items || []).map(({ item, ...entry }) => ({ ...entry, item: itemSummary(item) })),
    evidence: (inventory.evidence || []).map(({ item_index, item_hash, item_type, action, evidence_reference, operator_reference, review_due, recorded_at }) =>
      ({ item_index, item_hash, item_type, action, evidence_reference, operator_reference, review_due, recorded_at })) };
}

function readBasisFile(path) {
  if (statSync(path).size > 8000) throw new Error('The basis file is too large.');
  return readFileSync(path, 'utf8');
}
async function checked(query, message) {
  const { data, error } = await query;
  if (error) throw new Error(message);
  return data;
}
export async function runReviewCommand(input, { db, readBasis = readBasisFile, now = () => new Date() }) {
  if (input.command === 'list') return checked(db.from('client_erasure_jobs')
    .select('id,beautician_id,status,storage_verified,requested_at').eq('beautician_id', input.owner)
    .eq('status', 'needs_review').order('requested_at').limit(100), 'Client erasure review queue unavailable.');
  if (input.command === 'due') return checked(db.from('client_erasure_review_evidence')
    .select('request_id,item_index,item_hash,evidence_reference,operator_reference,review_due').eq('beautician_id', input.owner)
    .eq('action', 'retained_with_lawful_basis').lte('review_due', now().toISOString()).order('review_due').limit(100),
  'Retained-record review queue unavailable.');
  if (input.command === 'show') return safeInventory(await checked(db.rpc('client_erasure_review_inventory', {
    p_owner: input.owner, p_request: input.request,
  }), 'Client erasure inventory unavailable; check the owner and request.'));
  let basis = null;
  if (input.action === 'retained_with_lawful_basis') {
    basis = readBasis(input.basisFile).trim();
    if (basis.length < 10 || basis.length > 2000 || Date.parse(input.reviewDue) <= now().getTime())
      throw new Error('Retained records require a 10–2000 character basis and a future review date.');
  }
  return checked(db.rpc('confirm_client_erasure_review', {
    p_owner: input.owner, p_request: input.request, p_item_index: input.itemIndex, p_item_hash: input.itemHash,
    p_action: input.action, p_reference: input.evidence, p_operator: input.operator,
    p_basis: basis, p_review_due: input.reviewDue || null,
  }), 'Review evidence was not saved; verify the request state, original item and saved evidence before retrying.');
}

async function main() {
  const input = parseReviewArgs(process.argv.slice(2));
  if (input.command === 'help') { console.log(usage); return; }
  const { supabase } = await import('../src/config.js');
  const result = await runReviewCommand(input, { db: supabase });
  console.log(JSON.stringify(result, null, 2));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
