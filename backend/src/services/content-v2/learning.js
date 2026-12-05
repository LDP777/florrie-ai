// Only direct booking-link matches influence future plans. Never learn from
// timing alone, assistant guesses, page opens or a cancelled appointment.
const kept = new Set(['confirmed', 'in_progress', 'completed']);
export function winningTreatment(sources, appointments, treatments) {
  const linked = new Set(sources.map((s) => s.appointment_id));
  const menu = new Map(
    treatments.filter((t) => t.is_active !== false && t.booking_enabled !== false).map((t) => [t.id, t.name]),
  );
  const counts = new Map();
  for (const a of appointments)
    if (linked.has(a.id) && kept.has(a.status) && menu.has(a.treatment_id)) {
      counts.set(a.treatment_id, (counts.get(a.treatment_id) || 0) + 1);
      linked.delete(a.id);
    }
  const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
  if (!first || first[1] < 2 || first[1] === second?.[1]) return null;
  return { id: first[0], name: menu.get(first[0]), count: first[1] };
}
export function preferTreatment(items, winner, field = 'id') {
  return winner
    ? [...items].sort((a, b) => Number(b[field] === winner.id) - Number(a[field] === winner.id))
    : items;
}
export function campaignNumbers(row) {
  if (!row) return null;
  const values = Object.fromEntries(
    ['opens', 'enquiries', 'deposits', 'card_pence'].map((k) => [k, Number(row[k])]),
  );
  return Object.values(values).every((v) => Number.isSafeInteger(v) && v >= 0) ? values : null;
}
