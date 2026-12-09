import { PATCH_TEST_LEAD_HOURS } from './patch-test-policy.js';
import { asksAboutAvailableTime, hasExplicitBookingRequest, isPassiveBookingInterest, declinesBookingNow } from './booking-request.js';
/**
 * The pure half of booking: money arithmetic, wall clock formatting, and the
 * language a client uses to pick a slot.
 *
 * WHY THIS MODULE EXISTS
 * routes/booking.js is the source of truth for what a correct booking does,
 * but its rules were welded into an 850 line Express handler, reachable only
 * by an HTTP request carrying a Turnstile token. Booking a client from an
 * inbound WhatsApp message needs the same deposit arithmetic and the same
 * duration arithmetic, and the one thing that must never happen is a second
 * implementation of them drifting away from the first. So the arithmetic moved
 * here and BOTH callers import it. Nothing in this file touches the database,
 * the network or the clock, which is also why every rule in it is testable.
 *
 * WALL TIME
 * appointments.starts_at holds SALON WALL TIME inside a UTC slot: an 11:00
 * salon booking is stored as ...T11:00:00Z. Everything here reads that with
 * string slices and getUTC*, never getHours() and never an Intl conversion.
 * An Intl conversion here reads an hour out in BST, which is a client turning
 * up to a locked door.
 */

// ---------------------------------------------------------------------------
// Money and length
// ---------------------------------------------------------------------------

/**
 * Combined duration, buffer and price for a multi treatment booking.
 * Durations add up; buffers do NOT, the longest one wins, because a buffer is
 * cleanup time after the whole visit rather than after each item.
 */
export function combineTreatments(treatments) {
  const list = (treatments || []).filter(Boolean);
  const durationMinutes = list.reduce((sum, t) => sum + (t.duration_minutes || 0), 0);
  const bufferMinutes = list.length ? Math.max(...list.map(t => t.buffer_minutes || 0)) : 0;
  const priceCents = list.reduce((sum, t) => sum + (t.price_cents || 0), 0);
  return {
    durationMinutes,
    bufferMinutes,
    totalMinutes: durationMinutes + bufferMinutes,
    priceCents,
  };
}

/**
 * Has the salon actually switched its own deposit on?
 *
 * THE £10 NOBODY ASKED FOR.
 *
 * migration 029 gives every beautician row payment_settings
 * '{"require_deposit": false, "deposit_amount": "£10", ...}'. Those two keys
 * are a switch and the amount the switch charges, and resolveDepositCents read
 * the amount without ever reading the switch. So a salon that has never opened
 * the payments page, never connected Stripe and never asked anybody for a
 * penny had a booking page charging £10, because £10 is what the DEFAULT says
 * and the default is off.
 *
 * The old comment claimed "a salon that genuinely wants no deposit sets it to
 * zero", which describes a setting no screen offers: nothing in the app writes
 * require_deposit or deposit_amount at all. The only deposit a salon can
 * actually configure today is the per-treatment one. So the flag is read the
 * way its name reads: off means off.
 *
 * Settings.jsx reads `require_deposit || deposit_required`, so both spellings
 * are honoured here rather than leaving one of them silently dead.
 * booking_policy.deposit_required (migration 030) is a THIRD copy of the same
 * idea and is deliberately not read: nothing writes it either, and guessing
 * which of three flags a salon meant is how you get back to charging money
 * nobody agreed to.
 */
export function salonRequiresDeposit(paymentSettings = {}) {
  const flag = paymentSettings?.require_deposit ?? paymentSettings?.deposit_required;
  return flag === true || flag === 'true';
}

/**
 * The salon-level deposit rule, parsed, or null when there isn't one.
 * '£15' and 15 both mean fifteen pounds; '50%' means half the price.
 * Anything blank, zero or unreadable is null, never a fallback figure: an
 * invented amount on a client's card is the bug, not the safe default.
 */
function parseConfiguredDeposit(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (text.endsWith('%')) {
    const pct = parseFloat(text);
    return Number.isFinite(pct) && pct > 0 ? { percent: pct } : null;
  }
  const pounds = parseFloat(text.replace(/[£$€,\s]/g, ''));
  return Number.isFinite(pounds) && pounds > 0 ? { cents: Math.round(pounds * 100) } : null;
}

/**
 * Would the salon-level switch, on its own, put a deposit on a booking?
 *
 * The Setup Hub checklist and the booking page have to answer this the same
 * way or the app tells her deposits are off while her page charges one. Both
 * call this.
 */
export function salonDepositIsConfigured(paymentSettings = {}) {
  if (!salonRequiresDeposit(paymentSettings)) return false;
  return parseConfiguredDeposit(paymentSettings?.deposit_amount) !== null;
}

/**
 * The deposit a booking must collect, in pence.
 *
 * Lifted verbatim out of POST /:slug/book so the booking page and the
 * conversational flow can never charge different amounts for the same
 * treatment. Rules, in order:
 *   1. Per treatment: a deposit_percent of the price beats a flat deposit_cents.
 *      This applies whatever the salon-level switch says. She typed that number
 *      against that treatment; it is the most specific thing anybody has said
 *      about it, and a global switch is not a reason to ignore it. The switch
 *      exists to add a deposit to treatments that carry none, not to suppress
 *      the ones that do.
 *   2. If no treatment carries a deposit, the salon's own configured deposit
 *      applies ONLY when require_deposit is on. Off, or on with no readable
 *      amount, means no deposit rather than the migration default.
 *   3. A deposit can never exceed the price, which guards a misconfigured
 *      flat amount or percentage.
 *
 * payment_settings is free-form JSON typed by a human, so the amount is
 * coerced through String() before it is parsed. The original read it as a
 * string without checking, which throws on a numeric value.
 */
export function resolveDepositCents({ treatments, paymentSettings = {}, combinedPriceCents = null }) {
  const list = (treatments || []).filter(Boolean);
  const price = combinedPriceCents === null
    ? list.reduce((sum, t) => sum + (t.price_cents || 0), 0)
    : combinedPriceCents;

  let depositCents = list.reduce((sum, t) => {
    if (t.deposit_percent > 0 && t.price_cents > 0) {
      return sum + Math.round(t.price_cents * t.deposit_percent / 100);
    }
    return sum + (t.deposit_cents || 0);
  }, 0);

  if (depositCents === 0 && price > 0 && salonRequiresDeposit(paymentSettings)) {
    const rule = parseConfiguredDeposit(paymentSettings?.deposit_amount);
    if (rule?.percent) depositCents = Math.round(price * rule.percent / 100);
    else if (rule?.cents) depositCents = rule.cents;
  }

  if (price > 0) depositCents = Math.min(depositCents, price);
  return Math.max(0, depositCents);
}

// ---------------------------------------------------------------------------
// Wall clock rendering
// ---------------------------------------------------------------------------

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * '15:30' becomes '3.30pm', '16:00' becomes '4pm', '09:15' becomes '9.15am'.
 * Written so the reply claims guard can normalise it straight back to the
 * original 24h string: that round trip is what proves a spoken time came off
 * the verified list rather than out of the model.
 */
export function formatWallTime(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return '';
  const hour24 = Number(m[1]);
  const minute = Number(m[2]);
  const suffix = hour24 >= 12 ? 'pm' : 'am';
  let hour12 = hour24 % 12;
  if (hour12 === 0) hour12 = 12;
  return minute === 0 ? `${hour12}${suffix}` : `${hour12}.${m[2]}${suffix}`;
}

/**
 * 'Friday 7 August', or 'today' / 'tomorrow' when that reads more naturally.
 * todayWallDate is the salon's own 'YYYY-MM-DD', never the server's.
 */
export function formatWallDate(dateStr, todayWallDate = null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return '';
  if (todayWallDate) {
    if (dateStr === todayWallDate) return 'today';
    const t = new Date(`${todayWallDate}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() + 1);
    if (dateStr === t.toISOString().slice(0, 10)) return 'tomorrow';
  }
  const d = new Date(`${dateStr}T00:00:00Z`);
  const weekday = WEEKDAYS[d.getUTCDay()];
  return `${weekday[0].toUpperCase()}${weekday.slice(1)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** 'Friday 7 August at 3.30pm', the phrase a reply actually contains. */
export function describeSlot(slot, todayWallDate = null) {
  return `${formatWallDate(slot.date, todayWallDate)} at ${formatWallTime(slot.time)}`;
}

// ---------------------------------------------------------------------------
// Which treatment did she mean?
// ---------------------------------------------------------------------------

// Words that carry no signal about which treatment is meant. Kept short: the
// job of this list is to stop "and", "the" and "treatment" matching every row,
// not to be a linguistics project.
const TREATMENT_STOPWORDS = new Set([
  'and', 'the', 'a', 'an', 'with', 'for', 'of', 'treatment', 'appointment',
  'full', 'set', 'mini', 'plus', 'inc', 'including', 'only', 'just',
]);

// Two words for the same thing, on the client's side and the menu's. Ellie's
// menu says "Hybrid stain"; the client said "hybrid dye"; they are the same
// product. Tint is NOT in here: on the same menu tint and hybrid stain are two
// different treatments at two different prices.
const TREATMENT_SYNONYMS = {
  dye: 'stain',
  lami: 'lamination',
  lam: 'lamination',
  eyebrow: 'brow',
  eyelash: 'lash',
  // The returning-client words are one word to the matcher, so "top up" from
  // the client finds "maintenance" on the menu.
  infill: 'maintenance',
  refill: 'maintenance',
  topup: 'maintenance',
};

// The word that marks a treatment as the RETURNING-CLIENT version of another
// one (every synonym above folds into it). "Brow lamination maintenance" is
// what you have six weeks after "Brow lamination"; it is shorter, cheaper,
// and wrong for somebody who has never had the treatment. See matchTreatments
// for how it is handled.
const RETURNING_QUALIFIERS = new Set(['maintenance']);

// Where on the body. These say which treatment of a kind she means ("lip wax"
// against "brow wax") but never what kind: "brows please" is not a treatment.
const BODY_WORDS = new Set([
  'brow', 'lash', 'lip', 'eye', 'nail', 'hand', 'foot', 'feet', 'leg', 'arm',
  'bikini', 'back', 'chin', 'underarm', 'body', 'skin', 'hair', 'scalp', 'neck',
  'chest', 'shoulder', 'toe', 'finger', 'cheek', 'forehead', 'face',
]);

function treatmentTokens(text) {
  return String(text || '')
    .toLowerCase()
    // "top up" and "top-up" are one word for this purpose.
    .replace(/\btop[\s-]+ups?\b/g, 'topup')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    // Crude singularisation so "lashes" finds "Lash" and "brows" finds "Brow".
    // Deliberately crude: a beauty menu is a few dozen short names.
    .map(w => (w.length > 3 && w.endsWith('es') ? w.slice(0, -2) : w))
    .map(w => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
    .map(w => TREATMENT_SYNONYMS[w] || w)
    .filter(w => !TREATMENT_STOPWORDS.has(w));
}

/** A named service/product detail on this menu, not just a body area. */
export function hasNamedTreatmentDetail(text, treatments = []) {
  const details = new Set(treatments.flatMap(t => treatmentTokens(t.name))
    .filter(word => !BODY_WORDS.has(word)));
  return treatmentTokens(text).some(word => details.has(word));
}

/**
 * Is this the returning-client version of some other treatment? True for
 * "Brow lamination maintenance", "Lash infills", "Gel top up". Shared with the
 * front desk prompt so the model is told the same rule the matcher applies.
 */
export function isReturningVersion(name) {
  return treatmentTokens(name).some(w => RETURNING_QUALIFIERS.has(w));
}

const countOf = (words) => {
  const m = new Map();
  for (const w of words) m.set(w, (m.get(w) || 0) + 1);
  return m;
};

/**
 * Score every treatment against a list of the client's words.
 * `saidList` may carry a word twice ("brow wax and lip wax" says wax twice)
 * and that count is what lets two treatments share a word.
 */
function scoreRows(saidList, list) {
  const said = new Set(saidList);
  const clientSaidQualifier = saidList.some(w => RETURNING_QUALIFIERS.has(w));
  const saidBody = new Set(saidList.filter(w => BODY_WORDS.has(w)));
  const saidKey = new Set(saidList.filter(w => !BODY_WORDS.has(w) && !RETURNING_QUALIFIERS.has(w)));
  const rows = list.map(t => {
    const all = treatmentTokens(t.name);
    const qualified = all.some(w => RETURNING_QUALIFIERS.has(w));
    // A qualifier the client never said is not a word she can have hit, so
    // it neither scores nor dilutes coverage.
    const scoredOn = clientSaidQualifier ? all : all.filter(w => !RETURNING_QUALIFIERS.has(w));
    const key = scoredOn.filter(w => !BODY_WORDS.has(w));
    const body = scoredOn.filter(w => BODY_WORDS.has(w));
    const hitsKey = key.filter(w => said.has(w)).length;
    const hitsBody = body.filter(w => said.has(w)).length;
    // She said brow; this is a lash treatment. Not a candidate, whatever
    // else it shares.
    const conflict = saidBody.size > 0 && body.length > 0 && hitsBody === 0;
    const containsAll = saidKey.size > 0 && [...saidKey].every(w => key.includes(w));
    const unmatchedKey = key.filter(w => !said.has(w));
    return { treatment: t, all: scoredOn, key, body, qualified, hitsKey, hitsBody, hits: hitsKey + hitsBody, conflict, containsAll, unmatchedKey };
  });
  return { rows, said, saidBody, saidKey, clientSaidQualifier };
}

/**
 * The client named PART of a treatment. One answer, one question, or nothing.
 * Returns {treatment} resolved, {candidates, ambiguous: true} to ask, or null
 * for no match at all.
 */
function resolvePartial(saidList, list) {
  const { rows, saidKey, clientSaidQualifier } = scoreRows(saidList, list);
  let scored = rows.filter(r => r.hits > 0 && !r.conflict);
  if (!scored.length) return null;

  // Names that contain every product word she said, when any do.
  const containing = scored.filter(r => r.containsAll);
  let top = containing.length ? containing : scored;

  // She did not ask for maintenance, so between the treatment and its
  // maintenance twin the treatment wins. Only when there is an unqualified
  // name to prefer: a menu of nothing but infills stays as it is.
  if (!clientSaidQualifier && top.some(r => !r.qualified)) top = top.filter(r => !r.qualified);

  const bestKey = Math.max(...top.map(r => r.hitsKey));
  top = top.filter(r => r.hitsKey === bestKey);
  if (top.length > 1) {
    // Several names carry the same product words. A body word settles it
    // only when there are no product words at all: "lip wax" over "Brow
    // wax" is settled above by the conflict rule, and "hybrid brows"
    // between "Brow Lamination & Hybrid stain" and "Hybrid stain" is not
    // settled by the word brow. If more than one is left, ask.
    if (bestKey === 0) {
      const bestBody = Math.max(...top.map(r => r.hitsBody));
      top = top.filter(r => r.hitsBody === bestBody);
    }
    if (top.length > 1) return { candidates: top.slice(0, 5).map(r => r.treatment), ambiguous: true };
  }

  const only = top[0];
  if (only.unmatchedKey.length) {
    // The one survivor carries a product word she never said. If a word she
    // DID say names something else on the menu as well, her word alone did
    // not pick this treatment out, and it is a question: "Did you mean X?"
    const herWordsNameSomethingElse = rows.some(r => r !== only && r.key.some(w => saidKey.has(w)));
    if (herWordsNameSomethingElse) return { candidates: [only.treatment], ambiguous: true };
  }
  return { treatment: only.treatment };
}

/**
 * Resolve the treatment, or treatments, from what the client wrote.
 *
 * Every rule here is a rule about NOT GUESSING, because a wrong guess is a
 * wasted chair and a client who has to explain herself twice, and every one
 * of them was written from a message a real client sent:
 *
 *  - "I'd like to book for the lamination + hybrid dye" (4 September 2026)
 *    was offered "Brow lamination maintenance - Hybrid dye", because the
 *    maintenance name carried more of her words than "Brow Lamination &
 *    Hybrid stain". Maintenance is opt-in: unless SHE says maintenance (or
 *    infill, refill, top up) a maintenance name is scored as its unqualified
 *    twin, and when the two tie the treatment wins. Dye and stain are the
 *    same word.
 *  - "brow tint", on a menu with no plain brow tint, matched "Brow Lamination
 *    & tint" on two words out of three. That is a £40 lamination for
 *    somebody who asked for a tint. When the only survivor carries a product
 *    word she never said, and the word she DID say also names something else
 *    on the menu, Florrie asks "Did you mean X?" (candidates of one,
 *    ambiguous: true) instead of booking it.
 *  - "brow wax and lip wax" was answered "Did you mean Brow wax or Lip wax?".
 *    She meant both. Fully named treatments are taken longest first, each
 *    using up its words, so wax said twice is two treatments and "brow
 *    lamination with hybrid dye and a lip wax" is not lamination plus a brow
 *    wax. Whatever words are left over are read on their own, so "korean
 *    lash lift and lash tint" is both and "a lash lift and tint" is both.
 *  - "lip wax" must never match "Brow wax": a treatment for one part of the
 *    body is not a candidate for another.
 *
 * @returns {{treatment?: object, extras: object[], candidates: object[], ambiguous: boolean}}
 *   treatment set: resolved (extras are the second and third treatment when
 *   she named more than one). ambiguous with several candidates: ask which.
 *   ambiguous with ONE candidate: ask "did you mean X?". Neither: no match.
 */
export function matchTreatments(text, treatments) {
  const none = { extras: [], candidates: [], ambiguous: false };
  const saidList = treatmentTokens(text);
  const list = (treatments || []).filter(t => t && t.name);
  if (!saidList.length || !list.length) return none;

  const { rows, saidBody, clientSaidQualifier } = scoreRows(saidList, list);

  // ---- Fully named, possibly more than one. -------------------------------
  // Every product word of the name is in the message, and so is its body
  // word when she used body words at all ("lamination + hybrid dye" names
  // "Brow Lamination & Hybrid stain" without the word brow; "lip wax" does
  // not name "Brow wax").
  const remaining = countOf(saidList);
  const available = (w) => (remaining.get(w) || 0) > 0;
  // "tint" alone is not "Lash tint only" when "Brow Lamination & tint" is on
  // the same menu: a name whose body word she never said, and whose product
  // words another name carries too, has not been picked out by what she
  // wrote. It goes to the partial pass below, which asks.
  const bodyUnsaid = (r) => r.body.length > 0 && !r.body.some(w => remaining.has(w));
  const anotherCarriesItsWords = (r) => rows.some(o => o !== r && !picks.includes(o)
    && (clientSaidQualifier || !o.qualified)
    && r.key.every(w => o.key.includes(w)));
  const fullyNamed = (r) => r.key.length > 0
    && r.key.every(available)
    && (r.body.length === 0 || saidBody.size === 0 || r.body.every(available))
    && !(bodyUnsaid(r) && anotherCarriesItsWords(r));
  const picks = [];
  for (let round = 0; round < 3; round++) {
    let pool = rows.filter(r => !picks.includes(r) && fullyNamed(r));
    if (!pool.length) break;
    if (!clientSaidQualifier && pool.some(r => !r.qualified)) pool = pool.filter(r => !r.qualified);
    const most = Math.max(...pool.map(r => r.all.length));
    const pick = pool.find(r => r.all.length === most);
    picks.push(pick);
    for (const w of pick.all) if (available(w)) remaining.set(w, remaining.get(w) - 1);
  }

  // ---- Whatever she said that no full name used. --------------------------
  const leftover = [];
  for (const [w, n] of remaining) for (let i = 0; i < n; i++) leftover.push(w);
  const leftoverKey = leftover.filter(w => !BODY_WORDS.has(w) && !RETURNING_QUALIFIERS.has(w));
  const rest = list.filter(t => !picks.some(p => p.treatment === t));
  const partial = leftoverKey.length || !picks.length ? resolvePartial(leftover, rest) : null;

  if (picks.length) {
    const found = picks.map(r => r.treatment);
    // The leftover only counts when it settles on one thing ("and tint" after
    // "korean lash lift"). Leftover that merely resembles the menu is
    // chatter: "I've just booked in for a Korean lash lift, I've been a lash
    // extension girly for years" names one treatment, not three.
    if (partial?.treatment) found.push(partial.treatment);
    return { treatment: found[0], extras: found.slice(1, 3), candidates: found.slice(0, 3), ambiguous: false };
  }
  if (!partial) return none;
  if (partial.ambiguous) return { extras: [], candidates: partial.candidates, ambiguous: true };
  return { treatment: partial.treatment, extras: [], candidates: [partial.treatment], ambiguous: false };
}

/**
 * The single-treatment view of matchTreatments, for callers that only need
 * to know whether she named one thing and which.
 *
 * @returns {{treatment?: object, candidates: object[], ambiguous: boolean}}
 */
export function matchTreatment(text, treatments) {
  const m = matchTreatments(text, treatments);
  return { treatment: m.treatment, candidates: m.candidates, ambiguous: m.ambiguous };
}

// ---------------------------------------------------------------------------
// Which day did she ask for?
// ---------------------------------------------------------------------------

const DAY_WORDS = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tues: 2, tue: 2,
  wednesday: 3, weds: 3, wed: 3,
  thursday: 4, thurs: 4, thur: 4, thu: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

/**
 * The days the client asked about, as wall dates, or null for "no preference".
 * fromWall is a wall frame Date (a Date whose UTC fields ARE the salon clock).
 * A named weekday means the NEXT one, today included, because "any chance of
 * lashes friday?" sent on a Friday morning means this Friday.
 */
const MONTH_NUMBERS = Object.fromEntries(MONTHS.flatMap((month, index) => [
  [month.toLowerCase(), index], [month.slice(0, 3).toLowerCase(), index],
  ...(index === 8 ? [['sept', index]] : []),
]));
const MONTH_PATTERN = Object.keys(MONTH_NUMBERS).sort((a, b) => b.length - a.length).join('|');

// Clients often type "Wednesday23rdSeptember" or "Novemberat5pm".
// Keep the calendar numbers out of both clock and positional-choice parsing.
function calendarMentions(text) {
  const body = String(text || '').toLowerCase().replace(/([a-z])(?=\d)/g, '$1 ');
  const end = '(?=\\b|at(?=\\s*\\d))';
  const dayMonth = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:(?:of|in)\\s+)?(${MONTH_PATTERN})(?:\\s+(\\d{4}))?${end}`, 'g');
  const monthDay = new RegExp(`\\b(${MONTH_PATTERN}),?\\s*(?:the\\s+)?(\\d{1,2})(?![.:]\\d|\\s*(?:am|pm)\\b)(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?${end}`, 'g');
  const mentions = [];
  let remainder = body.replace(dayMonth, (raw, day, month, year) => {
    mentions.push({ day: Number(day), month: MONTH_NUMBERS[month], year: year ? Number(year) : null });
    return ' ';
  });
  remainder = remainder.replace(monthDay, (raw, month, day, year) => {
    mentions.push({ day: Number(day), month: MONTH_NUMBERS[month], year: year ? Number(year) : null });
    return ' ';
  });
  return { mentions, remainder };
}

const namedMonth = new RegExp('\\b(' + MONTH_PATTERN + ')\\b', 'gi');
const namedWeekday = new RegExp('\\b(' + Object.keys(DAY_WORDS).join('|') + ')\\b', 'gi');

// Keep this narrow. "Are you working on my refund?" and other questions
// that happen to mention a date must stay out of the booking conversation.
export function isWorkingDayQuestion(message) {
  const text = String(message || '').toLowerCase().replace(/[,.!?]/g, ' ').trim();
  const match = /^(?:(?:hi|hiya|hey|hello)(?:\s+lovely)?\s+)?(?:are you (?:working|open)|will you be (?:working|open)|is the salon open)\s+(?:on\s+)?(.+)$/.exec(text);
  if (!match) return false;
  const date = match[1].replace(/\s+(?:please\s+)?x+$/, '').trim();
  return !date.replace(namedWeekday, '').replace(namedMonth, '')
    .replace(/\b(?:the|of|this|next|month|today|tomorrow|please|20\d\d|\d{1,2}(?:st|nd|rd|th)?)\b|\s/g, '')
    && (!!date.match(namedWeekday) || /\b(?:today|tomorrow|\d{1,2}(?:st|nd|rd|th)?)\b/.test(date))
    && !/^(?:the\s+)?\d{1,2}$/.test(date);
}

// A bare day can mean two different months. Keep that distinction for a
// new enquiry, but never reinterpret the position of an existing offer.
export function otherMonthForDay(text, date) {
  const body = String(text || '').toLowerCase();
  if (body.match(/\b\d{1,2}(?:st|nd|rd|th)\b/g)?.length !== 1
      || body.match(namedMonth) || body.match(namedWeekday)
      || /\b(?:today|tomorrow|this|next|week|month|20\d\d)\b/.test(body)) return null;
  const next = new Date(date + 'T00:00:00Z');
  const day = next.getUTCDate();
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.getUTCDate() === day ? next.toISOString().slice(0, 10) : null;
}

// Only a named month can choose between two possible dates. In particular
// "yes", a treatment name and a clock time never choose the later one.
export function monthAnswer(text, dates) {
  const body = String(text || '').toLowerCase();
  const months = body.match(namedMonth) || [];
  if (months.length !== 1 || /\b(?:not|except|never|can't|cannot|don't|or|20\d\d)\b/.test(body)) return null;
  const matches = dates.filter(date => Number(date.slice(5, 7)) === MONTH_NUMBERS[months[0]] + 1);
  if (months[0] === 'may' && /\bmay (?:i|we|you|be|have|need)\b/.test(body)) return null;
  return matches.length === 1 ? matches[0] : null;
}

export function shortMonthAnswer(text) {
  const body = String(text || '').toLowerCase().replace(/[,.!?]/g, ' ').trim();
  return body.match(namedMonth)?.length === 1
    && !/\b(?:may i|i may)\b/.test(body)
    && !body.replace(namedMonth, '').replace(/\b(?:i|meant|mean|in|for|yes|yeah|sorry|please|pls|thanks|lovely|instead|the|one|x+)\b|\s/g, '');
}

export function withoutSingleMonth(message) {
  const body = String(message || '').toLowerCase();
  if (body.match(namedMonth)?.length !== 1) return '';
  return body.replace(namedMonth, '').replace(/^[\s,!]+/, '');
}

// Successive 31sts can be 61 days apart. A fortnight silently lost dates
// later this month and allowed an unrelated time to be offered instead.
export function dayPreferenceFrom(text, fromWall, horizonDays = 62, contextDates = []) {
  const body = String(text || '').toLowerCase();
  if (!fromWall) return null;
  const today = new Date(Date.UTC(fromWall.getUTCFullYear(), fromWall.getUTCMonth(), fromWall.getUTCDate()));
  const dates = new Set();

  const push = (d) => dates.add(d.toISOString().slice(0, 10));

  const { mentions } = calendarMentions(body);
  if (mentions.length) {
    for (const { day, month, year } of mentions) {
      let chosenYear = year ?? today.getUTCFullYear();
      let date = new Date(Date.UTC(chosenYear, month, day));
      if (!year && date < today) date = new Date(Date.UTC(++chosenYear, month, day));
      if (date.getUTCDate() !== day || date.getUTCMonth() !== month) return [];
      push(date);
    }
    return Array.from(dates).sort();
  }

  // A numbered calendar date is more specific than an accompanying weekday.
  // "Wednesday the 23rd" must not also include this Wednesday the 16th.
  const ordinals = [...body.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\b(?!\s+(?:one|option|slot|time)\b)/g)];
  const weekdays = body.match(namedWeekday) || [];
  const monthOffset = /\bnext month\b/.test(body) ? 1 : /\bthis month\b/.test(body) ? 0 : null;
  for (const m of ordinals) {
    const dom = Number(m[1]);
    if (dom < 1 || dom > 31) return [];
    // After "27 January at 11 or 2", "27th at 11" refers to the offer.
    // Never let today's nearer 27th move that answer into a different month.
    if (ordinals.length === 1 && !weekdays.length && !body.match(namedMonth) && !/\b(?:this|next|today|tomorrow)\b/.test(body)) {
      const matching = [...new Set(contextDates.filter(date => Number(date?.slice(8)) === dom))];
      if (matching.length) return matching.sort();
    }
    let found = false;
    for (let i = 0; i <= horizonDays; i++) {
      const d = new Date(today); d.setUTCDate(d.getUTCDate() + i);
      if (d.getUTCDate() !== dom) continue;
      if (monthOffset !== null && d.getUTCMonth() !== (today.getUTCMonth() + monthOffset) % 12) continue;
      if (ordinals.length === 1 && weekdays.length === 1 && d.getUTCDay() !== DAY_WORDS[weekdays[0]]) continue;
      push(d); found = true; break;
    }
    if (!found) return [];
  }
  if (dates.size) return Array.from(dates).sort();

  if (/\btoday\b|\btonight\b/.test(body)) push(today);
  if (/\btomorrow\b|\btomoz\b|\btmrw\b/.test(body)) {
    const d = new Date(today); d.setUTCDate(d.getUTCDate() + 1); push(d);
  }

  const nextWeek = /\bnext week\b/.test(body);
  for (const [word, dow] of Object.entries(DAY_WORDS)) {
    if (!new RegExp(`\\b${word}\\b`).test(body)) continue;
    const d = new Date(today);
    let delta = (dow - d.getUTCDay() + 7) % 7;
    // "next week" pushes past this coming one. Anything vaguer is left alone:
    // narrowing to the wrong week is worse than not narrowing at all.
    if (nextWeek) delta += 7;
    d.setUTCDate(d.getUTCDate() + delta);
    push(d);
  }

  return dates.size ? Array.from(dates).sort() : null;
}

// ---------------------------------------------------------------------------
// Choosing what to offer
// ---------------------------------------------------------------------------

function groupByDate(slots) {
  const groups = [];
  const index = new Map();
  for (const s of slots) {
    if (!index.has(s.date)) { index.set(s.date, []); groups.push({ date: s.date, slots: index.get(s.date) }); }
    index.get(s.date).push(s);
  }
  return groups;
}

/** First, last and evenly spaced in between, so one day still reads as a choice. */
function spreadWithin(daySlots, n) {
  if (daySlots.length <= n) return daySlots.slice();
  if (n <= 1) return [daySlots[0]];
  const out = [];
  for (let i = 0; i < n; i++) {
    const pick = daySlots[Math.round(i * (daySlots.length - 1) / (n - 1))];
    if (!out.includes(pick)) out.push(pick);
  }
  return out;
}

/**
 * Two to four genuinely free times, never the whole diary.
 *
 * A wall of times is not an offer, it is a menu, and it invites the client to
 * name a time that is not on it. Small and spread is easier to answer and
 * easier to verify. Every slot returned came from getFreeSlots, so every time
 * in the reply is one the claims guard will accept.
 *
 * @returns {{offers: object[], narrowedToRequestedDays: boolean}}
 */
export function chooseOffers(slots, { dates = null, max = 3 } = {}) {
  const all = (slots || []).filter(s => s && s.iso);
  if (!all.length) return { offers: [], narrowedToRequestedDays: false };

  const wanted = dates?.length ? all.filter(s => dates.includes(s.date)) : [];
  const pool = wanted.length ? wanted : all;
  const groups = groupByDate(pool);

  let picks;
  if (groups.length === 1) {
    picks = spreadWithin(groups[0].slots, max);
  } else {
    picks = [];
    for (const g of groups) { if (picks.length >= max) break; picks.push(g.slots[0]); }
    for (const g of groups) {
      if (picks.length >= max) break;
      const last = g.slots[g.slots.length - 1];
      if (!picks.includes(last)) picks.push(last);
    }
    picks.sort((a, b) => (a.iso < b.iso ? -1 : 1));
  }

  return {
    offers: picks.slice(0, max),
    narrowedToRequestedDays: Boolean(dates?.length) && wanted.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Which one did she pick?
// ---------------------------------------------------------------------------

const WORD_HOURS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

// A short, exact choice can answer a recent offer. Keep conditions, deadlines
// and alternatives on the clarification path. The original message still has
// to match a real slot. Only allow positive decoration after the clock.
const spokenClock = '(?:half(?: past)?|quarter (?:past|to)) (?:' + Object.keys(WORD_HOURS).join('|') + '|0?[1-9]|1[0-2])';
const spokenDay = '(?:on )?(?:' + WEEKDAYS.join('|') + '|today|tomorrow|tonight)';
const SPOKEN_SLOT_ANSWER = new RegExp(
  '^(?:' + spokenDay + '[, ]+(?:at )?' + spokenClock + '|(?:at )?' + spokenClock + '(?: ' + spokenDay + ')?)' +
  '(?:[, ]+(?:please|thanks|thank you|x+))*[.! ]*$',
);
export function isSpokenSlotAnswer(message) {
  const text = String(message || '').toLowerCase().trim().replace(/\s+/g, ' ').replace(/[❤♥💕💗💖🥰😊🙏👍✅\uFE0F .!]+$/u, '');
  return SPOKEN_SLOT_ANSWER.test(text);
}

// A salon does not open at four in the morning, so a bare hour under eight is
// the afternoon. Same assumption the reply claims guard makes, deliberately:
// the two must agree or a time Florrie offered could be refused on the way out.
function salonHour(h) {
  return h < 8 ? h + 12 : h;
}

const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/**
 * Every clock time a client's reply could plausibly mean.
 *
 * Deliberately different from the guard's extractor, which is greedy because a
 * false positive there only costs a holding reply. Here a false positive can
 * select the WRONG slot, so each pattern eats the text it matched before the
 * next one runs: "half 3" is consumed as 15:30 and never re-read as a bare 3.
 */
export function timeCandidates(text) {
  let body = ` ${calendarMentions(text).remainder.replace(/\s+/g, ' ')} `;
  const found = new Set();
  const eat = (re, fn) => {
    body = body.replace(re, (...args) => {
      const value = fn(...args);
      if (value) found.add(value);
      return ' ';
    });
  };

  const hourOf = (token) => {
    if (WORD_HOURS[token] !== undefined) return WORD_HOURS[token];
    const n = Number(token);
    return Number.isInteger(n) && n >= 1 && n <= 23 ? n : null;
  };

  // "half four", "half past 3", "quarter past four", "quarter to five".
  eat(/\b(half past|half|quarter past|quarter to)\s+([a-z]+|\d{1,2})\b/g, (_all, phrase, token) => {
    const base = hourOf(token);
    if (base === null) return null;
    const h = salonHour(base);
    if (phrase === 'quarter to') return hhmm(h - 1, 45);
    if (phrase === 'quarter past') return hhmm(h, 15);
    return hhmm(h, 30);
  });

  // A date ordinal is not a clock time. Eaten before bare numbers are read.
  eat(/\b\d{1,2}(?:st|nd|rd|th)\b/g, () => null);

  // "4.30", "4:30pm", "16:30".
  eat(/\b(\d{1,2})[.:](\d{2})\s*(am|pm)?\b/g, (_all, h, m, suffix) => {
    let hour = Number(h);
    const minute = Number(m);
    if (minute > 59) return null;
    if (suffix === 'pm' && hour < 12) hour += 12;
    else if (suffix === 'am' && hour === 12) hour = 0;
    else if (!suffix) hour = salonHour(hour);
    return hour > 23 ? null : hhmm(hour, minute);
  });

  // "4pm", "11 am".
  eat(/\b(\d{1,2})\s*(am|pm)\b/g, (_all, h, suffix) => {
    let hour = Number(h);
    if (hour > 12) return null;
    if (suffix === 'pm' && hour < 12) hour += 12;
    if (suffix === 'am' && hour === 12) hour = 0;
    return hhmm(hour, 0);
  });

  // Whatever bare number is left: "the 4 one", "make it 7".
  eat(/\b(\d{1,2})\b/g, (_all, h) => {
    const n = Number(h);
    if (n < 1 || n > 23) return null;
    return hhmm(salonHour(n), 0);
  });

  return Array.from(found);
}

const ORDINALS = {
  first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3,
  fourth: 4, '4th': 4, fifth: 5, '5th': 5,
};

const REJECTIONS = [
  /\bnone of (?:those|them|these)\b/i,
  /\bnothing (?:works|suits|there)\b/i,
  /\bcan(?:'|no)?t do (?:any|either|those|them)\b/i,
  /\bany(?:thing)? (?:else|other|later|earlier)\b/i,
  /\bno good\b/i,
  /\bdoesn'?t work\b/i,
  /\bdon'?t work\b/i,
];

export function looksLikeRejection(text) {
  const body = String(text || '');
  return REJECTIONS.some(p => p.test(body));
}

export function acceptsSingleOffer(text) {
  const clean = String(text || '').normalize('NFKC').replace(/[’‘]/g, "'")
    .replace(/[💕💗💖❤️🥰😊🙏🏻👍✅]/gu, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:yes|yeah|yep|yh|ok|okay|please|that one|perfect|lovely|great|sounds good|go on|do it|book it|sure|that works(?: for me)?|that'?s perfect|i can do that|i(?:'ll| will) take (?:it|that)(?: one)?)(?:[.,!\s]+(?:please|thanks|thank you|lovely|babe|darling|hun|x+))*[.! ,]*$/i.test(clean);
}

/**
 * Turn "the 4 one" into the slot Florrie actually offered.
 *
 * The whole design rests on this only ever returning a slot that is IN the
 * offered list. It never invents, never rounds to the nearest, and returns
 * ambiguous rather than guessing, because guessing books the wrong hour and
 * that is the same class of harm as the 28 Jul incident.
 *
 * @returns {{slot?: object, ambiguous?: boolean, rejected?: boolean,
 *            unclear?: boolean, candidates?: object[]}}
 */
export function matchSlotChoice(text, offered, { fromWall = null } = {}) {
  const list = (offered || []).filter(s => s && s.iso);
  if (!list.length) return { unclear: true };
  const body = String(text || '').toLowerCase();

  if (looksLikeRejection(body)) return { rejected: true };
  // Reject only a negated clock choice, not "I don't need a patch test".
  if (/\b(?:not|can(?:not|['’]t)|don['’]t)\s+(?:(?:do|make|want|at)\s+)?\d{1,2}\b/.test(calendarMentions(body).remainder.replace(/(\d)(am|pm)\b/g, '$1 $2'))) {
    return { rejected: true };
  }
  if (list.length === 1 && acceptsSingleOffer(body)) return { slot: list[0] };

  // "the last one" / "the second one". Position, not clock time, so it is read
  // before any number is treated as an hour.
  if (/^\s*(?:the\s+)?(?:last|final|latest)(?:\s+(?:one|slot|time))?(?:\s+please)?[\s!.x]*$/.test(body)) {
    return { slot: list[list.length - 1] };
  }
  for (const [word, position] of Object.entries(ORDINALS)) {
    if (!new RegExp(`^\\s*(?:the\\s+)?${word}(?:\\s+(?:one|slot|time))?(?:\\s+please)?[\\s!.x]*$`).test(body)) continue;
    if (position <= list.length) return { slot: list[position - 1] };
    return { ambiguous: true, candidates: list };
  }

  let pool = list;

  const days = dayPreferenceFrom(body, fromWall, undefined, list.map(s => s.date));
  if (days && !days.length) return { unclear: true, invalidDate: true };
  if (days?.length) {
    const byDay = pool.filter(s => days.includes(s.date));
    // A day she never offered is not a pick, it is a new request.
    if (!byDay.length) return { unclear: true, wantedDates: days };
    pool = byDay;
  }

  const times = timeCandidates(body);
  if (times.length) {
    let byTime = pool.filter(s => times.includes(s.time));
    // A long day can contain both 08:30 and 20:30. Ask which one the
    // client means before putting anything in the diary.
    if (byTime.length && times.length === 1 && isSpokenSlotAnswer(body)) {
      const [hour, minute] = times[0].split(':').map(Number);
      const other = hhmm((hour + 12) % 24, minute);
      if (pool.some(s => s.time === other)) {
        return { ambiguous: true, candidates: pool.filter(s => s.time === times[0] || s.time === other) };
      }
    }

    // "the 3 one" when the offer was 3.30pm. A bare hour reads as o'clock, so
    // an exact match finds nothing, and Florrie used to ask again. She is not
    // wrong to be careful, but a person offered "3.30pm, 4pm or 7pm" who says
    // "the 3 one" means the 3.30, and being asked twice reads as not listening.
    //
    // Only when the hour lands on exactly ONE offered slot. Offer both 3pm and
    // 3.30pm and this stays ambiguous, because at that point "the 3 one"
    // genuinely is, and booking the wrong half hour and taking a deposit for it
    // is the same class of harm as naming a time that was never free.
    const bareHourReference = /^\s*(?:the\s+)?\d{1,2}\s+one(?:\s+please)?[\s!.x]*$/.test(body);
    if (!byTime.length && bareHourReference) {
      const hours = new Set(times.map(t => t.slice(0, 2)));
      const withinHour = pool.filter(s => hours.has(s.time.slice(0, 2)));
      if (withinHour.length === 1) byTime = withinHour;
    }

    if (!byTime.length) return { unclear: true, wantedTimes: times };
    pool = byTime;
  } else if (!days?.length) {
    return { unclear: true };
  }

  if (pool.length === 1) return { slot: pool[0] };
  return { ambiguous: true, candidates: pool };
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

/**
 * Is this stored negotiation still the one we are having?
 *
 * An offer nobody answered is dead within a day: the diary has moved on, and a
 * week old "the 4 one" landing on a fresh "hi" would book a slot nobody asked
 * for. Expiry is checked here as well as in the query so the rule is testable
 * without a database and cannot be lost to a filter being dropped.
 */
export function isLive(row, now = new Date()) {
  if (!row?.expires_at) return false;
  return new Date(row.expires_at).getTime() > now.getTime();
}

// ---------------------------------------------------------------------------
// Is this really somebody asking to book?
// ---------------------------------------------------------------------------

/**
 * The classifier's confidence is NOT evidence that a message is about booking.
 *
 * Checked against Ellie's real inbound history, and this is the finding that
 * matters. `booking_request` at 0.95 includes "Amazing!x". At 0.85 it includes
 * "Yes that's perfect thank you!xx" and "If that works? X".
 * `availability_check` at 0.85 includes "Round about 515 xx". They are
 * mid-conversation fragments, and the model is confidently wrong about them,
 * because confidence measures how sure it is of the LABEL, not whether the
 * label is the right question to be asking.
 *
 * Left alone, opening the booking machine on "Amazing!x" auto-sends "is it
 * Classic Lash Extensions or Lash Lift?" into the middle of a warm exchange.
 * That is the same failure as a client knowing it was not Ellie writing, only
 * louder.
 *
 * So OPENING a booking conversation needs evidence in the words themselves.
 * Continuing one does not: once an offer is on the table, "the 4 one" is a
 * perfectly good answer and the state is the context.
 */

/**
 * About a booking they ALREADY have. "What time is my appointment on Friday"
 * contains the word appointment and is not a request for a new one.
 */
const ABOUT_AN_EXISTING_BOOKING = new RegExp([
  String.raw`\b(?:my|our)\s+(?:appointment|appt|booking|slot)\b`,
  String.raw`\bwhat time (?:is|am|are)\b`,
  String.raw`\bi'?m\s+booked\b`,
  String.raw`\balready booked\b`,
  // 1 September 2026. "I've just booked in for a Korean lash lift on the 9th
  // Sept at 11am" matched none of the four above, so a client announcing a
  // booking she had already made was read as asking to make one, and was
  // offered different times on the same day. Past tense, first person, any of
  // the ordinary ways somebody says they have done it.
  String.raw`\bi(?:'| ha)?ve (?:just )?booked\b`,
  String.raw`\bi (?:just )?booked\b`,
  String.raw`\bjust booked in\b`,
  String.raw`\bgot (?:myself )?booked in\b`,
  // And the question that was actually asked, which is about the appointment
  // BEFORE the appointment, never a request for the treatment itself.
  String.raw`\bpatch test\b`,
].join('|'), 'i');

/**
 * Should a brand new booking conversation start from this message?
 *
 * @param {string} text the client's message
 * @param {Array<{name?: string}>} treatments her real treatment list
 * @returns {boolean}
 */
export function looksLikeABookingOpening(text, treatments = []) {
  const body = String(text || '').trim();
  if (body.length < 3 || isPassiveBookingInterest(body) || declinesBookingNow(body)) return false;
  const withoutPatchClaim = body.replace(/(?:i\s+(?:do\s+not|don['’]t)\s+need|i(?:['’]ve| have)\s+(?:already\s+)?had)\s+(?:a\s+)?patch test[^.!?]*/ig, '');
  if (ABOUT_AN_EXISTING_BOOKING.test(withoutPatchClaim)) return false;
  // A secondary claim about a patch test does not erase an explicit treatment
  // booking request. It never supplies evidence that the patch requirement is met.
  if (withoutPatchClaim !== body) return hasExplicitBookingRequest(withoutPatchClaim) && Boolean(matchTreatment(withoutPatchClaim, treatments)?.treatment);
  if (hasExplicitBookingRequest(body) || isWorkingDayQuestion(body)) return true;

  // No booking words, but she named something on the menu: "oh and waxing".
  // matchTreatment already knows how to read her list, so the naming rule lives
  // in one place rather than two that can drift.
  const m = matchTreatment(body, treatments);
  const requestCue = /\b(?:please|can i|could i|i(?:'d| would) like|i want|i need|do you do|do you have|have you got|oh and|add|any chance)\b/i;
  // A bare menu order ("korean lash lift and lash tint") is a request too.
  // Other prose about that treatment needs an actual request cue; its name
  // appearing in a compliment or story comment must not start a negotiation.
  const menuWords = new Set(treatments.flatMap(t => treatmentTokens(t.name)));
  const bareOrder = treatmentTokens(body).every(word => menuWords.has(word)
    || /^(?:x{1,3}|today|tomorrow|next|this|week|on|at|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d+(?:am|pm)?)$/.test(word));
  return Boolean(m?.treatment || m?.ambiguous)
    && (requestCue.test(body) || bareOrder || asksAboutAvailableTime(body, { namedTreatment: true }));
}

/**
 * The patch test sentence, which used to assert that money was owed.
 *
 * It read, in every branch, unconditionally:
 *
 *   "There's a quick patch test to do at least 24 hours before, I'll sort that
 *    with you once the deposit is in."
 *
 * Three problems, in rising order of seriousness.
 *
 * It was SPECULATIVE at the offer stage, where nothing is held and no deposit
 * has been asked for. It was REDUNDANT on the held branch, where the sentence
 * beside it already carries the deposit link, so the client is told about the
 * deposit twice in four lines. And it was FALSE on the no-deposit branch: that
 * branch exists precisely because this salon takes no deposit for this
 * treatment, and it still told the client to pay one.
 *
 * On 1 September it reached a client who had already booked and already paid,
 * as part of a reply she should never have received, and what she read was
 * that she owed money. A sentence about a patch test does not need to make a
 * claim about somebody's bank account, so it only makes one when a deposit is
 * genuinely still to come.
 *
 * @param {object} a
 * @param {boolean} a.patchTest does this treatment need one
 * @param {boolean} a.depositDue is there really a deposit still outstanding
 * @param {boolean} [a.depositAlreadyMentioned] the surrounding copy says it
 * @returns {string} leading space included, or '' for nothing to say
 */
export function patchTestLine({ patchTest, depositDue, depositAlreadyMentioned = false }) {
  if (!patchTest) return '';
  const base = ` There's a quick patch test to do at least ${PATCH_TEST_LEAD_HOURS} hours before, I'll sort that with you`;
  if (depositDue && !depositAlreadyMentioned) return `${base} once the deposit is in.`;
  return `${base}.`;
}
