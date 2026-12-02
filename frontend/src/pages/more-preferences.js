// These preferences organise navigation only. They never disable a feature.
export const ALWAYS_SHOWN = new Set(['/calendar/week', '/hours', '/notifications', '/clients', '/connections', '/money', '/updates', '/setup', '/settings', '/portal', '/pricing']);
export function optionalTools(categories) {
  return categories.flatMap(group => group.items).filter(item => !ALWAYS_SHOWN.has(item.path));
}
export function normaliseHiddenTools(value, categories) {
  const allowed = new Set(optionalTools(categories).map(item => item.path));
  return [...new Set((Array.isArray(value) ? value : []).filter(path => allowed.has(path)))];
}
export function splitTools(categories, hidden) {
  const off = new Set(hidden);
  const pick = show => categories.map(group => ({ ...group, items: group.items.filter(item => off.has(item.path) !== show) })).filter(group => group.items.length);
  return { main: pick(true), other: pick(false) };
}
