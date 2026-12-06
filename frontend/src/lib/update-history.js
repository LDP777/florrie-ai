// The website and the offline copy use the same public text. Keep commit evidence
// out of the feed. A downloaded note can only open a destination in this build.
export function publicHistory(releases) {
  return {
    version: 1,
    releases: releases.map(({ date, changes }) => ({
      date,
      changes: changes.map(({ id, title, description, to, linkLabel }) => ({
        id, title, description, ...(to ? { to, linkLabel } : {}),
      })),
    })),
  };
}

const short = (value, max) => typeof value === 'string' && !!value.trim() && value.length <= max;
function validDate(date) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return false;
  const time = Date.parse(date + 'T12:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

export function readHistory(feed, bundled) {
  if (feed?.version !== 1 || !Array.isArray(feed.releases) || !feed.releases.length ||
      feed.releases[0]?.date < bundled[0].date) return null;
  const allowed = new Set(bundled.flatMap(day => day.changes.map(c => c.to)).filter(Boolean));
  const seen = new Set();
  const releases = [];
  for (const day of feed.releases) {
    if (!short(day?.date, 10) || !validDate(day.date) || (releases.length && day.date >= releases.at(-1).date) ||
        !Array.isArray(day.changes) || !day.changes.length) return null;
    const changes = [];
    for (const item of day.changes) {
      if (!short(item?.id, 100) || !/^[a-z0-9-]+$/.test(item.id) || seen.has(item.id) ||
          !short(item.title, 120) || !short(item.description, 480)) return null;
      seen.add(item.id);
      const change = { id: item.id, title: item.title, description: item.description };
      if (allowed.has(item.to) && short(item.linkLabel, 64)) {
        change.to = item.to;
        change.linkLabel = item.linkLabel;
      }
      changes.push(change);
    }
    releases.push({ date: day.date, changes });
  }
  return releases;
}

export const releaseDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});
export const formatDate = date => releaseDate.format(new Date(date + 'T12:00:00Z'));

const words = text => text.toLowerCase().normalize('NFKD').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
export function findUpdates(releases, query) {
  const term = words(query);
  if (!term) return releases;
  const tokens = term.split(' ');
  return releases.flatMap(({ date, changes }) => {
    const when = formatDate(date);
    const matches = changes.filter(c => {
      const haystack = words([date, when, c.id, c.title, c.description, c.linkLabel, c.to].join(' '));
      return tokens.every(token => haystack.includes(token));
    });
    return matches.length ? [{ date, changes: matches }] : [];
  });
}

export function historyKey(releases) {
  return releases[0].date + '/' + releases[0].changes.map(c => c.id).join('/');
}

// An older app already stores the last date and the IDs visible that day.
// Show only the latest group on a first visit. Keep same-day additions distinct.
export function changesSince(releases, seen) {
  const [date, ...ids] = (seen || '').split('/');
  const known = new Set(ids);
  const since = date || releases[0]?.date;
  return new Set(releases.flatMap(day => day.date < since ? [] :
    day.changes.filter(c => day.date > since || !known.has(c.id)).map(c => c.id)));
}
