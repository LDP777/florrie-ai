import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOwnerAuth } from './owner-auth.js';

const session = id => ({ data: { session: { user: { id }, access_token: 'private-test-token' } } });
test('only the displayed salon owner can supply connection credentials', async () => {
  const auth = { getSession: async () => session('owner'), refreshSession: async () => session('other') };
  const checked = createOwnerAuth({ auth, authId: 'owner' });
  assert.equal((await checked.getSession()).data.session.user.id, 'owner');
  await assert.rejects(checked.refreshSession(), /signed-in salon/);
  await assert.rejects(createOwnerAuth({ auth }).getSession(), /signed-in salon/);
});
test('a late session cannot resume a closed or switched connection screen', async () => {
  let finish, current = true;
  const checked = createOwnerAuth({ authId: 'owner', isCurrent: () => current,
    auth: { getSession: () => new Promise(resolve => { finish = resolve; }) } });
  const pending = checked.getSession();
  current = false; finish(session('owner'));
  await assert.rejects(pending, /signed-in salon/);
  await assert.rejects(checked.getSession(), /signed-in salon/);
});
