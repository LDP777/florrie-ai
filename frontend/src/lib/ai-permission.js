import { createOwnerAuth } from './owner-auth.js';
export const AI_PERMISSION_VERSION = 'anthropic-2026-11-29';

export function createAiPermissionClient({ auth, authId, isCurrent, url, request = fetch, timeoutMs = 12000 }) {
  return async (method = 'GET', granted, source = 'prompt') => {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(new Error('Could not confirm AI permission. Check your connection and try again.'));
    }, timeoutMs); });
    const current = () => !controller.signal.aborted && isCurrent();
    const ownerAuth = createOwnerAuth({ auth, authId, isCurrent: current });
    const task = async () => {
      let session = await ownerAuth.getSession();
      const send = token => {
        if (!current()) throw new Error('Your sign-in changed. Reopen Florrie.');
        return request(url, {
          method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: controller.signal,
          ...(method === 'PUT' ? { body: JSON.stringify({ granted, version: AI_PERMISSION_VERSION, source }) } : {}),
        });
      };
      let response = await send(session.data.session.access_token);
      if (response.status === 401) { session = await ownerAuth.refreshSession(); response = await send(session.data.session.access_token); }
      const body = await response.json();
      if (!current()) throw new Error('Your sign-in changed. Reopen Florrie.');
      if (!response.ok || typeof body.permission?.granted !== 'boolean') throw new Error(body.error || 'Could not check your choice. Try again.');
      if (body.permission.version !== AI_PERMISSION_VERSION) throw new Error('Update Florrie to review the latest AI permission.');
      return body.permission;
    };
    try { return await Promise.race([task(), deadline]); }
    finally { clearTimeout(timer); controller.abort(); }
  };
}
