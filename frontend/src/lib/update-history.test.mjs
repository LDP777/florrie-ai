import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_UPDATES as notes } from '../pages/app-updates.js';
import { changesSince, publicHistory, readHistory, findUpdates, historyKey } from './update-history.js';

const feed = publicHistory(notes);
test('shipped notes have unique IDs, source evidence and destinations this app can open', () => {
  assert.deepEqual(readHistory(feed, notes), feed.releases);
  const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
  const paths = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].map(m => m[1]));
  for (const { changes } of notes) for (const c of changes) {
    assert.ok(c.commits?.length && c.commits.every(id => /^[0-9a-f]{7,40}$/.test(id)), c.id);
    if (!c.to) continue;
    assert.ok(c.linkLabel && paths.has(c.to.split('?')[0]), c.to);
    assert.doesNotMatch(c.to, /[\\#]|:\/\/|^\/\//);
  }
});
test('public history excludes private metadata and matches the built feed', () => {
  assert.ok(!JSON.stringify(feed).includes('commits'));
  const file = new URL('../../dist/florrie-updates.json', import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), feed);
  const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url)));
  const headers = config.headers.find(h => h.source === '/florrie-updates.json').headers;
  assert.ok(headers.some(h => h.key === 'Access-Control-Allow-Origin' && h.value === '*'));
  assert.ok(headers.some(h => h.key === 'Cache-Control' && h.value.includes('must-revalidate')));
});
test('future notes are readable but cannot open unknown routes, external links or new query actions', () => {
  for (const to of ['/future', 'https://example.org', 'javascript:alert(1)', '/inbox?send=1', '//example.org']) {
    const copy = structuredClone(feed);
    Object.assign(copy.releases[0].changes[0], { to, html: '<img>' });
    const item = readHistory(copy, notes)[0].changes[0];
    assert.equal(item.to, undefined);
    assert.equal(item.html, undefined);
    assert.ok(item.title);
  }
});
test('rejects stale, malformed, duplicated and empty histories', () => {
  const day = feed.releases[0];
  for (const releases of [null, [], feed.releases.slice(1), [day, day], [null], [{...day, date:'2099-02-31'}],
    [{...day, changes:[]}], [{...day, changes:[...day.changes, day.changes[0]]}],
    [{...day, changes:[{ ...day.changes[0], description: {} }]}]]) {
    assert.equal(readHistory({version:1, releases}, notes), null);
  }
  assert.equal(readHistory({...feed,version:2}, notes),null);
});
test('same-day additions count as new and search looks through the whole history', () => {
  assert.notEqual(historyKey(notes), historyKey([{...notes[0],changes:notes[0].changes.slice(1)}]));
  const ids = q => findUpdates(notes,q).flatMap(d => d.changes.map(c => c.id));
  assert.ok(ids('  Instagram   @username ').includes('instagram-handles'));
  assert.ok(ids('training').includes('training-dates'));
  assert.ok(ids('november 14').includes('privacy-eye'));
  assert.ok(ids('Salon check').includes('salon-check'));
  assert.deepEqual(ids('no such tool zz'), []);
  assert.deepEqual(findUpdates(notes,'   '),notes);
});

test('new labels cover missed releases and additions on the day already read', () => {
  const days = [{date:'2026-12-08',changes:[{id:'a'}]}, {date:'2026-12-07',changes:[{id:'b'},{id:'c'}]}];
  assert.deepEqual([...changesSince(days,null)],['a']);
  assert.deepEqual([...changesSince(days,'2026-12-07/c')],['a','b']);
  assert.deepEqual([...changesSince(days,historyKey(days))],[]);
});
