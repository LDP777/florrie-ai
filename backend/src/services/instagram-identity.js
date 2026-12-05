// Only resolve an Instagram-scoped ID with the receiving salon's token.
// A handle is a display label. It is never a key for merging or sending.
export const PLACEHOLDER_NAME = 'Instagram User';

export function instagramHandle(raw) {
  if (typeof raw !== 'string') return null;
  const handle = raw.trim().replace(/^@+/, '');
  if (!/^[a-z0-9._]{1,30}$/i.test(handle) || /^(__deleted__|instagram[._]?user$)/i.test(handle)) return null;
  return handle;
}

function profileName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  return name && name.length <= 100 && !/^instagram user$/i.test(name) ? name : null;
}

export async function fetchInstagramIdentity(userId, token) {
  const result = { name: null, username: null };
  if (!token || typeof userId !== 'string' || !/^[0-9]{1,40}$/.test(userId)) return result;
  const signal = AbortSignal.timeout(4000);
  let stop = false;
  async function get(path) {
    if (signal.aborted || stop) return null;
    try {
      const response = await fetch('https://graph.instagram.com/v21.0/' + path, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal,
      });
      const data = await response.json();
      if (!response.ok || data?.error) {
        stop = [401, 429].includes(response.status) || [4, 17, 32, 190, 613].includes(data?.error?.code);
        return null;
      }
      return data;
    } catch {
      // A failed profile lookup must never lose a message or expose a token.
      stop = true;
      return null;
    }
  }

  const profile = await get(userId + '?fields=name,username');
  if (profile?.id != null && profile.id !== userId) return result;
  result.name = profileName(profile?.name);
  result.username = instagramHandle(profile?.username);
  if (result.username || stop) return result;

  // An artist can start a chat before the profile endpoint grants access.
  // Ask for participants only. Never take the first participant, the salon,
  // another conversation or a similarly named account as a substitute.
  const thread = await get('me/conversations?platform=instagram&user_id=' + userId + '&fields=participants&limit=1');
  const matches = new Set();
  for (const conversation of Array.isArray(thread?.data) ? thread.data : []) {
    const people = conversation?.participants?.data;
    for (const person of Array.isArray(people) ? people : []) {
      if (person?.id !== userId) continue;
      const handle = instagramHandle(person.username);
      if (handle) matches.add(handle);
    }
  }
  if (matches.size === 1) result.username = [...matches][0];
  // Some profiles grant individual fields but reject a combined request.
  if (!stop && (!profile || !result.username)) {
    if (!result.username) {
      const single = await get(userId + '?fields=username');
      if (single && (single.id == null || single.id === userId)) result.username = instagramHandle(single.username);
    }
    if (!result.name) {
      const single = await get(userId + '?fields=name');
      if (single && (single.id == null || single.id === userId)) result.name = profileName(single.name);
    }
  }
  return result;
}

export async function fillInstagramIdentity(db, owner, client, { saveHandle = true } = {}) {
  const token = owner?.instagram_page_token;
  if (!token || !owner.id || !client?.id || !client.instagram_id) return {};
  const needsHandle = !client.instagram_username?.trim();
  const needsName = client.first_name?.trim().toLowerCase() === 'instagram user';
  if (!needsHandle && !needsName) return {};
  const found = await fetchInstagramIdentity(client.instagram_id, token);
  const patch = {};
  if (saveHandle && needsHandle && found.username) patch.instagram_username = found.username;
  if (needsName && found.name) patch.first_name = found.name;
  if (!Object.keys(patch).length) return {};

  // Recheck the connection after Meta responds. Respect edits or a changed
  // Instagram mapping made while the lookup was in flight.
  const current = await db.from('beauticians').select('instagram_page_id,instagram_page_token')
    .eq('id', owner.id).maybeSingle();
  if (current.error || !current.data?.instagram_page_id || current.data.instagram_page_token !== token ||
      (owner.instagram_page_id && current.data.instagram_page_id !== owner.instagram_page_id)) return {};
  let q = db.from('clients').update(patch).eq('beautician_id', owner.id)
    .eq('id', client.id).eq('instagram_id', client.instagram_id);
  if (patch.first_name) q = q.eq('first_name', client.first_name);
  if (patch.instagram_username) q = client.instagram_username == null
    ? q.is('instagram_username', null) : q.eq('instagram_username', client.instagram_username);
  const saved = await q.select('id').maybeSingle();
  if (saved.error) throw new Error('Could not save Instagram identity');
  return saved.data?.id ? patch : {};
}
