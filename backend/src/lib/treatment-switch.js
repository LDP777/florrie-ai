import { matchTreatments } from './booking-rules.js';

// Only match the requested replacement against this salon's live menu. The
// original booking is deliberately absent from the public link, even in DMs.
const normal = s => String(s || '').toLowerCase().replace(/’/g, "'").trim();
const words = s => normal(s).replace(/\b(?:mainten[ae]nce|maintainance|maint)\b/g, 'maintenance')
  .replace(/\blami?\b/g, 'lamination').replace(/\b(lash)es\b/g, '$1').replace(/\bbrows\b/g, 'brow')
  .match(/[a-z0-9]+/g) || [];
const excluded = /\b(?:cancel\w*|reschedul\w*|rearrang\w*|course|training|refund\w*|complaint|reaction|allerg\w*|instead of changing|already changed|thanks? for (?:changing|switching)|(?:don't|do not|no need to|rather not) (?:want to |need to |wish to )?(?:change|switch|swap)|(?:add|include)|as well as)\b/;
const explicit = /\b(?:change|switch|swap|replace|amend) (?:my |the |this )?(?:treatment|service|procedure)\b|\b(?:different|another) (?:treatment|service) instead\b/;
const edit = /\b(?:swap|switch|replace|change|amend)\b/;
const visit = /\b(?:booked|appointment|appt|booking|slot|booked in)\b/;
const stopWords = new Set('the a an my for please just with and instead only to this that one some of do have need want get it i could can would like go new at on next xx xxx x'.split(' '));

function pick(phrase, menu) {
  const tokens = [...new Set(words(phrase).filter(w => !stopWords.has(w)))];
  if (!tokens.length || /\b(?:or|either|maybe|not|without|unsure)\b/.test(phrase)) return null;
  const named = menu.filter(t => tokens.every(w => words(t.name).includes(w)));
  if (named.length === 1) return named[0];
  if (named.length > 1 || tokens.includes('maintenance')) return null;
  const result = matchTreatments(phrase, menu);
  return !result.ambiguous && !result.extras.length ? result.treatment || null : null;
}

export function treatmentSwitchRequest(message, treatments = [], classification = null) {
  const text = normal(message).replace(/\s+/g, ' ');
  if (!text || excluded.test(text) || classification?.intent === 'cancellation' ||
      /\b(?:move|change|switch|swap) (?:my |the )?(?:time|date|day)\b/.test(text)) return null;
  // Broader phrasing is recognised in the normal service classification.
  // The model can point at words, never supply a URL, price or appointment.
  const quoted = normal(classification?.extracted?.replacement).replace(/\s+/g, ' ');
  const grounded = classification?.intent === 'reschedule' && classification.confidence >= 0.8 &&
    quoted && text.includes(quoted);
  const beforeInstead = text.match(/\b(?:have|get|do|need|want|like|book|go for)\s+(.{1,90}?)\s+instead\b/);
  const after = text.match(/\b(?:but (?:i )?(?:now )?(?:only |just )?(?:need|want|would like|fancy)|(?:only|just) (?:need|want)|(?:swap|switch|change|replace|amend)\b[^?!.,]{0,90}?\b(?:to|for|with)|instead (?:can|could) i (?:have|get))\s+(.+)/);
  const phrase = (beforeInstead?.[1] || after?.[1] || (grounded ? quoted : ''))
    .split(/\s+[-–—]|[?!.,;]|\s+(?:would|will|can|could|is it|at the same|and keep|on (?:my|the|friday|saturday|sunday|monday|tuesday|wednesday|thursday))\b/)[0];
  const menu = (treatments || []).filter(t => t.id && t.name && t.is_active !== false && t.booking_enabled !== false && t.price_cents !== 0);
  const literal = pick(phrase, menu);
  const modelPick = grounded ? pick(quoted, menu) : null;
  // Disagreement or a choice between services is a reason to show the list.
  const target = /\b(?:or|either|without)\b/.test(phrase) ||
    (literal && modelPick && literal.id !== modelPick.id) ? null : literal || modelPick;
  const knownService = words(phrase).some(w => !stopWords.has(w) && menu.some(t => words(t.name).includes(w)));
  if (!explicit.test(text) && !(knownService && (grounded || visit.test(text) || edit.test(text)))) return null;
  // Do not send a change link for a new slot choice or a question about timing.
  if (!explicit.test(text) && !grounded && !visit.test(text) &&
      (!edit.test(text) || /\b(?:time|date|day|slot|instead of booking)\b/.test(text))) return null;
  return { target };
}

export function treatmentSwitchPlan(request, beautician) {
  const owner = beautician.first_name || 'the salon';
  if (!beautician.booking_slug) return { intent: 'reschedule', appointmentId: null, needsOwner: true,
    reason: 'treatment_review', reply: `I’ve left this with ${owner} to check the new treatment and timing. Your booking is unchanged.` };
  const { target } = request;
  const url = 'https://florrie.ai/book/' + encodeURIComponent(beautician.booking_slug) +
    '/manage?change=' + encodeURIComponent(target?.id || 'choose');
  const next = target ? `I’ve selected ${target.name} for you.` : 'You can choose a different treatment here.';
  return { intent: 'reschedule', appointmentId: null, needsOwner: false,
    reason: target ? 'treatment_switch_link' : 'treatment_picker_link',
    reply: `Your start time stays the same if the new treatment fits. ${next}\n\n${url}\n\nUse your booking email to check the finish time and price. Nothing changes until you confirm. Let me know if you get stuck.` };
}

export function stuckWithLink(message) {
  const text = normal(message);
  return /\b(?:can'?t|cannot|couldn'?t|didn'?t|did not|haven'?t|not (?:got|received|working|letting)|won'?t|doesn'?t|no (?:email|code|link)|never (?:got|arrived)|wrong|expired|struggling|stuck|error|isn'?t working)\b/.test(text);
}

export function switchSuggestion(messages, menu, salon) {
  const [last, previous] = messages;
  if (!last?.content || !salon.booking_slug) return null;
  if (last.escalated_reason === 'booking_link_stuck') {
    return { id: 'check-booking', label: 'Help with booking', text: 'Sorry the link didn’t work. I’ll check the booking for you here. If you haven’t already, please send me the appointment date and time.' };
  }
  const age = Date.parse(last.created_at) - Date.parse(previous?.created_at);
  const recent = previous?.channel === last.channel && age >= 0 && age <= 86400000;
  const request = treatmentSwitchRequest(last.content, menu) ||
    (recent && stuckWithLink(last.content) && treatmentSwitchRequest(previous?.content, menu));
  if (!request) return null;
  const plan = treatmentSwitchPlan(request, salon);
  return { id: 'switch-treatment', label: 'Share treatment change link', text: plan.reply };
}
