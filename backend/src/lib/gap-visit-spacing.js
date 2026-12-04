// Outreach defaults, measured in salon calendar days up to the offered
// appointment. A client seen today may still suit an opening next month.
export const BROW_OFFER_DAYS = 21;
const repeatOfferDays = 7;
const dayMs = 86400000;

function isBrow(treatment) {
  if (!treatment || /patch test/i.test(treatment.name)) return false;
  return (
    /\b(?:eye)?brows?\b/i.test([treatment.category, treatment.name].join(' ')) ||
    (/\bhybrid (?:stain|dye)\b/i.test(treatment.name) && !/lash/i.test(treatment.name))
  );
}

export function latestVisits(appointments, treatments) {
  const browIds = new Set(treatments.filter(isBrow).map((t) => t.id));
  const visits = new Map();
  for (const row of appointments) {
    if (row.status !== 'completed' || !row.starts_at || !row.client_id) continue;
    const date = row.starts_at.slice(0, 10);
    const last = visits.get(row.client_id) || { visit: '', brows: '' };
    if (date > last.visit) last.visit = date;
    const extras = Array.isArray(row.extra_treatment_ids) ? row.extra_treatment_ids : [];
    if (date > last.brows && (browIds.has(row.treatment_id) || extras.some((id) => browIds.has(id)))) {
      last.brows = date;
    }
    visits.set(row.client_id, last);
  }
  return visits;
}

function within(date, previous, days) {
  return Boolean(previous) && Date.parse(date) - Date.parse(previous) < days * dayMs;
}

export function recentVisitNote(last, date) {
  if (!last) return null;
  const label = (value) =>
    new Date(value).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  if (within(date, last.brows, BROW_OFFER_DAYS)) {
    return 'Brows on ' + label(last.brows) + ' · Under 3 weeks before this gap';
  }
  if (within(date, last.visit, repeatOfferDays))
    return 'Seen on ' + label(last.visit) + ' · Under a week before this gap';
  return null;
}

// An explicit request for a different service can still be useful, e.g.
// someone who just had brows done and is waiting for a lash appointment.
export function tooSoonForOffer(last, date, requestedTreatment = null) {
  if (!last) return false;
  const recentBrows = within(date, last.brows, BROW_OFFER_DAYS);
  if (isBrow(requestedTreatment)) return recentBrows;
  if (requestedTreatment?.name && requestedTreatment.name !== 'Treatment') return false;
  return recentBrows || within(date, last.visit, repeatOfferDays);
}
