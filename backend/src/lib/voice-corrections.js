
// Learn the edit itself, never quote a different client's facts into a reply.
// A recent explicit change takes precedence over the older measured profile.
export function correctionVoiceHints(toneModel) {
  const hints = new Map();
  for (const item of (toneModel?.corrections || []).slice(-20)) {
    const before = String(item.original || '').trim();
    const after = String(item.corrected || '').trim();
    if (!before || !after || before === after) continue;
    // Extract only fixed style features. Even a correction containing a
    // private booking link can teach punctuation without quoting the link.
    const kiss = text => text.match(/(?:^|\s)(x{1,4})[.!]?$/i)?.[1]?.toLowerCase() || '';
    if (kiss(before) !== kiss(after)) hints.set('kiss', kiss(after) ? `For an ordinary casual reply, use her sign-off "${kiss(after)}".` : 'Do not add kisses to the sign-off.');
    const opening = text => text.match(/^(hi|hey|hiya|hello)\b/i)?.[1]?.toLowerCase();
    if (opening(before) && opening(after) && opening(before) !== opening(after)) hints.set('opening', `When a greeting is needed, she prefers "${opening(after)}".`);
    if (/^[A-Z]/.test(before) && /^[a-z]/.test(after)) hints.set('case', 'She changed the opening to lower case; use lower case for casual replies.');
    if (/^[a-z]/.test(before) && /^[A-Z]/.test(after)) hints.set('case', 'She changed the opening to a capital; capitalise the start of replies.');
    const emoji = /\p{Extended_Pictographic}/u;
    if (emoji.test(before) && !emoji.test(after)) hints.set('emoji', 'Do not add emoji; she removed them from her correction.');
    if (!emoji.test(before) && emoji.test(after)) hints.delete('emoji');
  }
  return hints.size ? `RECENT STYLE CORRECTIONS (override older style habits only; never override booking facts, policy or safety):\n${[...hints.values()].join('\n')}` : '';
}

// Booking copy contains verified facts. Learn only its greeting and sign-off.
// Two matching edits avoid changing every conversation after one unusual text.
export function adaptBookingStyle(body, tone) {
  const opening = text => String(text).trim().match(/^(hey|hi|hiya|hello)\b/i)?.[1]?.toLowerCase() || '';
  const ending = text => String(text).trim().match(/\s(x{1,4})[.!]?$/i)?.[1] || '';
  const edits = (Array.isArray(tone?.corrections) ? tone.corrections : []).slice(-20);
  function repeated(feature, allowEmpty) {
    const changes = edits.filter(e => e?.original && e?.corrected && feature(e.original) !== feature(e.corrected)
      && (allowEmpty || (feature(e.original) && feature(e.corrected)))).slice(-2);
    if (changes.length === 2 && feature(changes[0].corrected) === feature(changes[1].corrected)) return feature(changes[1].corrected);
    return null;
  }
  const greeting = repeated(opening, false);
  const kiss = repeated(ending, true);
  if (greeting) body = body.replace(/^Hey lovely\b/, greeting[0].toUpperCase() + greeting.slice(1) + ' lovely');
  if (kiss !== null) body = body.replace(/\sxx$/i, kiss ? ' ' + kiss : '');
  return body;
}
