// Presentation only. Keep booking names, delivery IDs and verified links separate.
export function instagramUsername(raw) {
  const value = typeof raw === 'string' ? raw.trim().replace(/^@+/, '') : '';
  return /^[a-z0-9._]{1,30}$/i.test(value) && !/^(__deleted__|instagram[._]?user$)/i.test(value)
    ? value : null;
}

export function isPlaceholderName(name) {
  return !name?.trim() || /^(?:instagram user|client|unknown)$/i.test(name.trim());
}

export function clientLabel(client, instagramFirst = false) {
  const first = String(client?.first_name ?? client?.client_first_name ?? '').trim();
  const last = String(client?.last_name ?? client?.client_last_name ?? '').trim();
  const legacy = first.startsWith('@') ? instagramUsername(first) : null;
  const username = instagramUsername(client?.instagram_username) || legacy;
  const handle = username ? '@' + username : null;
  const isInstagram = !!(handle || client?.instagram_id || client?.has_instagram ||
    client?.last_channel === 'instagram' || /^instagram user$/i.test(first));
  const rawName = [first, last].filter(Boolean).join(' ');
  if (!isInstagram) return { title: rawName || 'Client', detail: null };
  const name = [isPlaceholderName(first) || legacy ? '' : first, last].filter(Boolean).join(' ');
  const distinct = name && name.toLowerCase() !== username?.toLowerCase() && name.toLowerCase() !== handle?.toLowerCase();
  if (!handle) return { title: name || 'Username unavailable', detail: null };
  if (!distinct) return { title: handle, detail: null };
  return instagramFirst ? { title: handle, detail: name } : { title: name, detail: handle };
}

// Strip PostgREST delimiters and treat the underscore in a handle literally.
export function usernameSearch(raw) {
  const term = String(raw || '').trim().replace(/^@+/, '');
  return /^[a-z0-9._]{1,30}$/i.test(term)
    ? 'instagram_username.ilike.%' + term.replaceAll('_', '\\_') + '%'
    : null;
}
