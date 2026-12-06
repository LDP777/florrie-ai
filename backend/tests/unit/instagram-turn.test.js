import { it, expect, vi } from 'vitest';
import { instagramTurnCurrent } from '../../src/lib/instagram-turn.js';

const client = { id: 'inbound', from: { id: 'client' } };
const owner = { id: 'native', from: { id: 'owner' }, created_time: new Date().toISOString() };
const args = { token: 'salon', recipient: 'client', expected: client.id, seen: new Set([client.id]) };
function check(messages, extra = {}) {
  const request = vi.fn(async () => ({
    ok: true,
    json: async () => ({ data: [{ messages: { data: messages } }] }),
  }));
  return instagramTurnCurrent({ ...args, request, ...extra });
}

it('requires the exact original message and checks earlier native replies for sync gaps', async () => {
  expect(await check([client])).toBe(true);
  expect(await check([owner, client])).toBe(false);
  expect(await check([client, owner])).toBe(false);
  expect(await check([client, owner], { seen: new Set([client.id, owner.id]) })).toBe(true);
  expect(await check([{ ...client, id: 'later' }, client])).toBe(false);
});
it('stays silent on missing credentials, missing receipts and failed reads', async () => {
  expect(await check([])).toBe(false);
  expect(await check([client], { token: null })).toBe(false);
  expect(await check([client], { expected: null })).toBe(false);
  expect(
    await check([client], {
      request: async () => {
        throw new Error('offline');
      },
    }),
  ).toBe(false);
});
