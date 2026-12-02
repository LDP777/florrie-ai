import test from 'node:test';
import assert from 'node:assert/strict';
import { getVisibleCategories, searchCategories } from './more-catalog.js';
import { normaliseHiddenTools, splitTools, optionalTools } from './more-preferences.js';
const paths = groups => groups.flatMap(g => g.items.map(i => i.path));
test('organising every optional tool preserves every destination and search result', () => {
  const all = getVisibleCategories();
  const hidden = optionalTools(all).map(i => i.path);
  const { main, other } = splitTools(all, hidden);
  assert.deepEqual([...paths(main), ...paths(other)].sort(), paths(all).sort());
  assert.ok(paths(main).includes('/settings'));
  assert.ok(paths(other).includes('/vouchers'));
  assert.ok(paths(searchCategories(all, 'vouchers')).includes('/vouchers'));
  assert.equal(new Set([...paths(main), ...paths(other)]).size, paths(all).length);
});
test('obsolete, duplicate and essential tool preferences cannot hide required controls', () => {
  assert.deepEqual(normaliseHiddenTools(['/retired', '/settings', '/vouchers', '/vouchers'], getVisibleCategories()), ['/vouchers']);
  for (const bad of [null, {}, 'bad']) assert.deepEqual(normaliseHiddenTools(bad, getVisibleCategories()), []);
  assert.deepEqual(normaliseHiddenTools(['/pricing'], getVisibleCategories(true)), []);
});
