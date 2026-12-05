import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchInstagramIdentity, fillInstagramIdentity } from '../../src/services/instagram-identity.js';

const id = '901234567890123456';
const token = 'fictional-salon-token';
const missing = { name: null, username: null };
const ok = data => ({ ok: true, status: 200, json: async () => data });
const denied = code => ({ ok: false, status: 400, json: async () => ({ error: { code } }) });
const conversation = (...people) => ok({ data: [{ participants: { data: people } }] });
const mock = (...answers) => {
  const get = vi.fn(async () => answers.shift() || denied(100));
  vi.stubGlobal('fetch', get);
  return get;
};
afterEach(() => vi.unstubAllGlobals());

describe('Instagram identity', () => {
  it('uses a direct profile once and keeps its real name separate', async () => {
    const get = mock(ok({ id, name: ' Alice ', username: ' @alice.brows ' }));
    expect(await fetchInstagramIdentity(id, token)).toEqual({ name: 'Alice', username: 'alice.brows' });
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('recovers the exact recipient from an owner-first conversation without requesting messages', async () => {
    const get = mock(denied(230), conversation({ id: '22', username: 'salon' }, { id, username: 'lily_2' }));
    expect(await fetchInstagramIdentity(id, token)).toEqual({ name: null, username: 'lily_2' });
    const [url, options] = get.mock.calls[1];
    const u = new URL(url);
    expect(u.pathname).toMatch(/\/me\/conversations$/);
    expect(Object.fromEntries(u.searchParams)).toEqual({ platform: 'instagram', user_id: id, fields: 'participants', limit: '1' });
    expect(options.headers.Authorization).toBe('Bearer ' + token);
    expect(options.redirect).toBe('error');
  });
  it('keeps a real name when the combined response omits the handle', async () => {
    mock(ok({ id, name: 'Alice' }), conversation({ id, username: 'alice.b' }));
    expect(await fetchInstagramIdentity(id, token)).toEqual({ name: 'Alice', username: 'alice.b' });
  });
  it('can read separately granted fields', async () => {
    mock(denied(100), conversation(), ok({ id, username: 'saved_handle' }), ok({ id, name: 'Real name' }));
    expect(await fetchInstagramIdentity(id, token)).toEqual({ name: 'Real name', username: 'saved_handle' });
  });
  it.each([
    [{ id: '901234567890123457', username: 'neighbour' }],
    [{ id, username: 'a' }, { id, username: 'b' }],
    [{ id, username: 'Instagram User' }],
    [{ id, username: '__deleted__abc' }],
    [{ id, username: 'bad/link' }],
  ])('never guesses from unavailable or conflicting participants %#', async (...people) => {
    mock(denied(100), conversation(...people));
    expect(await fetchInstagramIdentity(id, token)).toEqual(missing);
  });
  it('rejects another profile, expired credentials, and rate limits without further calls', async () => {
    for (const response of [ok({ id: '99', username: 'wrong' }), denied(190), denied(4)]) {
      const get = mock(response);
      expect(await fetchInstagramIdentity(id, token)).toEqual(missing);
      expect(get).toHaveBeenCalledTimes(1);
    }
  });
  it('requires the receiving salon’s own token and a scoped ID', async () => {
    const get = mock();
    await fetchInstagramIdentity(id, null);
    await fetchInstagramIdentity('../me', token);
    expect(get).not.toHaveBeenCalled();
  });
});

const owner = { id: 'salon', instagram_page_id: 'page', instagram_page_token: token };
const client = { id: 'person', beautician_id: owner.id, first_name: 'Instagram User', instagram_id: id, instagram_username: null };
function fixture(connection = owner, row = { ...client }) {
  return { row, from(table) {
    const filters = [];
    let patch;
    const q = {
      select: () => q, update: value => { patch = value; return q; },
      eq: (key, value) => { filters.push(r => r[key] === value); return q; },
      is: (key, value) => q.eq(key, value),
      maybeSingle: async () => {
        const data = table === 'beauticians' ? connection : row;
        if (!data || !filters.every(match => match(data))) return { data: null };
        if (patch) Object.assign(data, patch);
        return { data };
      },
    };
    return q;
  } };
}
it('preserves artist names and records only the matched handle', async () => {
  mock(ok({ id, name: 'Instagram name', username: 'one.two' }));
  const db = fixture(owner, { ...client, first_name: 'Saved name' });
  await fillInstagramIdentity(db, owner, db.row);
  expect(db.row).toMatchObject({ first_name: 'Saved name', instagram_username: 'one.two' });
});
it('never writes after disconnect, reassignment or concurrent edits', async () => {
  for (const db of [fixture(null), fixture({ ...owner, instagram_page_token: 'other' }),
    ...[{ first_name: 'Artist edit' }, { instagram_username: 'already_known' }, { beautician_id: 'other' }, { instagram_id: '123' }]
      .map(change => fixture(owner, { ...client, ...change }))]) {
    mock(ok({ id, name: 'New', username: 'new' }));
    const before = { ...db.row };
    expect(await fillInstagramIdentity(db, owner, client)).toEqual({});
    expect(db.row).toEqual(before);
  }
});
