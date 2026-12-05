import test from 'node:test';
import assert from 'node:assert/strict';
import { clientLabel, usernameSearch } from './client-label.js';

test('Instagram puts the handle first, other screens keep the saved name first', () => {
  const client = { first_name: 'Alice', last_name: 'May', instagram_username: ' @alice.m ' };
  assert.deepEqual(clientLabel(client, true), { title: '@alice.m', detail: 'Alice May' });
  assert.deepEqual(clientLabel(client), { title: 'Alice May', detail: '@alice.m' });
  assert.deepEqual(clientLabel({ client_first_name: 'Instagram User', instagram_username: 'alice.m' }, true),
    { title: '@alice.m', detail: null });
});
test('shows a handle once and never invents a missing one', () => {
  for (const first_name of ['Instagram User', '@Alice.m', 'alice.m', 'Client', 'Unknown', '']) {
    assert.deepEqual(clientLabel({ first_name, instagram_username: 'alice.m' }), { title: '@alice.m', detail: null });
  }
  assert.equal(clientLabel({ first_name: 'Instagram User', instagram_id: '1234567890' }).title, 'Username unavailable');
  assert.equal(clientLabel({ first_name: '@old_name' }).title, '@old_name');
  assert.equal(clientLabel({ first_name: 'Actual name' }).title, 'Actual name');
});
test('username search accepts dots, underscores and optional @ but rejects filter syntax', () => {
  assert.equal(usernameSearch(' @name.with_2 '), 'instagram_username.ilike.%name.with\\_2%');
  assert.equal(usernameSearch('name.with_2'), usernameSearch('@name.with_2'));
  assert.equal(usernameSearch('x),id.not.is.null'), null);
});
