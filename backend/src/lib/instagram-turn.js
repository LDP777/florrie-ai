// An owner reply can be visible in Instagram before its webhook reaches us.
// Read only message identifiers, authors and times. Fail closed on a stale,
// incomplete or unavailable thread. Never use a different salon's token.
export async function instagramTurnCurrent({ token, recipient, expected, seen, request = fetch }) {
  if (!token || !recipient || !expected) return false;
  const url = new URL('https://graph.instagram.com/v21.0/me/conversations');
  url.search = new URLSearchParams({
    platform: 'instagram',
    user_id: recipient,
    fields: 'messages.limit(6){id,from,created_time}',
    limit: '1',
  });
  try {
    const res = await request(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!res.ok) return false;
    const messages = (await res.json()).data?.[0]?.messages?.data;
    if (!Array.isArray(messages) || messages[0]?.id !== expected) return false;
    // A later client DM can put an unseen native owner reply second in the list.
    return messages
      .slice(1)
      .every(
        (m) =>
          m.from?.id === recipient || seen.has(m.id) || Date.parse(m.created_time) < Date.now() - 24 * 3600000,
      );
  } catch {
    return false;
  }
}
