import { acceptsSingleOffer, dayPreferenceFrom, timeCandidates, hasNamedTreatmentDetail, looksLikeABookingOpening, matchTreatments, shortMonthAnswer, withoutSingleMonth } from './booking-rules.js';
import { hasExplicitBookingRequest, isPassiveBookingInterest, declinesBookingNow } from './booking-request.js';
import { salonWallNow, clientQuestionScenario } from './client-question.js';
import { appointmentChangeIntent } from './appointment-message-scenario.js';
import { asksForHuman } from './grounded-reply.js';
import { needsAPerson } from './needs-a-person.js';
import { isShortServiceAnswer, recentFrontDeskReply } from './conversation-participation.js';

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const normalise = value => String(value || '').replace(/[’‘]/g, "'").trim();
const TREATMENT_QUESTION = /\b(?:(?:which|what)\s+treatments?\b|what\s+would\s+you\s+like\b|did\s+you\s+mean\b|just\s+so\s+i\s+book\s+the\s+right\s+thing\b)/i;

function needsOtherHandling(message, ownerName) {
  return declinesBookingNow(message) || isPassiveBookingInterest(message)
    || asksForHuman(message, ownerName) || needsAPerson(message).yes
    || appointmentChangeIntent(message) || clientQuestionScenario(message);
}

/**
 * Only the booking engine's delivered questions carry this outbound intent.
 * A short choice can therefore return to the saved booking step without a
 * classifier guessing what "yes" means. The booking engine still requires
 * live state, resolves the choice and rechecks availability before any write.
 */
export function bookingChoiceContinuation(input) {
  if (needsOtherHandling(input.message, input.ownerName)) return null;
  const question = recentFrontDeskReply(input);
  if (question?.ai_intent !== 'booking_request') return null;
  if (question.template_name?.startsWith('booking_date/') && (shortMonthAnswer(input.message)
    || isTreatmentAnswer(withoutSingleMonth(input.message), input.treatments || []))) {
    return { questionMessageId: question.id };
  }
  if (!isShortServiceAnswer(input.message) && !positiveChoice(input.message)
    && !isTreatmentAnswer(input.message, input.treatments || [])) return null;
  return { questionMessageId: question.id };
}

/** A menu choice after a question, not praise, a symptom or a policy question. */
export function isTreatmentAnswer(message, treatments) {
  const text = normalise(message);
  if (!text || text.length > 240 || needsOtherHandling(text)
    || /\b(?:when|where|why|how|what|which|safe|suitable|recommend|allerg\w*|reaction|rash|pain|redness|swelling|pregnan\w*|had|was|were|last|loved|love|liked|thank\w*|already|booked|not|don't|can't|won't|instead|refund|receipt|charged|payment|deposit|confirmation|verification|email|code)\b/i.test(text)) return false;
  const choice = text.replace(/\bif\s+(?:possible|that'?s\s+(?:okay|ok)|that\s+is\s+(?:okay|ok))\b/gi, '').trim();
  const match = matchTreatments(choice, treatments);
  return hasNamedTreatmentDetail(choice, treatments)
    && !!(match.treatment || match.ambiguous) && looksLikeABookingOpening(choice, treatments);
}

/**
 * Recover a treatment question actually sent by Florrie before older code saved
 * booking state. The evidence permits another booking step, never a reservation.
 * All rows are supplied by the tenant/client-scoped conversation read.
 */
export function treatmentBookingContinuation({ message, messageId, channel, conversation = [], treatments = [], ownerName, now = Date.now() }) {
  if (!channel || !isTreatmentAnswer(message, treatments) || needsOtherHandling(message, ownerName)) return null;
  let rows = conversation.slice();
  const currentIndex = messageId ? rows.findIndex(row => row.id === messageId) : -1;
  if (messageId && currentIndex < 0) return null;
  const current = currentIndex >= 0 ? rows[currentIndex] : null;
  if (current && (current.direction !== 'inbound' || current.channel !== channel
    || normalise(current.content) !== normalise(message))) return null;
  const currentAt = current ? Date.parse(current.created_at || '') : Number(now);
  if (!Number.isFinite(currentAt) || currentAt > Number(now)) return null;
  if (currentIndex >= 0) rows = rows.slice(0, currentIndex);
  else if (rows.at(-1)?.direction === 'inbound' && normalise(rows.at(-1)?.content) === normalise(message)) rows.pop();
  const recent = row => {
    const at = Date.parse(row?.created_at || '');
    return row?.channel === channel && Number.isFinite(at) && at <= Number(now) && Number(now) - at <= MAX_AGE_MS;
  };
  // Require alternating questions and answers; an unrelated turn ends recovery.
  let questionId = null;
  let nextAnswerAt = currentAt;
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6); i -= 2) {
    const question = rows[i];
    const request = rows[i - 1];
    if (!recent(question) || !recent(request)
      || question.direction !== 'outbound' || question.authored_by !== 'ai'
      || question.ai_handled !== true || question.digital_employee !== 'front_desk'
      || question.escalated === true
      || (question.send_status && !['sent', 'delivered', 'read'].includes(String(question.send_status).toLowerCase()))
      || !TREATMENT_QUESTION.test(question.content || '')
      || request.direction !== 'inbound'
      || Date.parse(question.created_at) > nextAnswerAt
      || Date.parse(request.created_at) > Date.parse(question.created_at)
      || needsOtherHandling(request.content, ownerName)) return null;
    questionId ||= question.id;
    if (hasExplicitBookingRequest(request.content) && looksLikeABookingOpening(request.content, treatments)) {
      return { request: request.content, requestedAt: request.created_at, questionMessageId: questionId };
    }
    if (!isTreatmentAnswer(request.content, treatments)) return null;
    nextAnswerAt = Date.parse(request.created_at);
  }
  return null;
}

// A conversational choice may include a day, time and a polite ending.
// Keep questions, conditions and negations out of this fast path.
function positiveChoice(message) {
  if (acceptsSingleOffer(message)) return true;
  const text = normalise(message)
    .toLowerCase()
    .replace(/[💕💗💖❤️🥰😊🙏🏻!,]/gu, ' ')
    .trim();
  if (
    !timeCandidates(text).length &&
    !/\b(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}(?:st|nd|rd|th))\b/.test(
      text,
    )
  )
    return false;
  return !text
    .replace(
      /\b(?:i can do|i'll take|can i have|could i have|can i do|book me in|would be|works for me|works|is|that's|sounds|perfect|great|fine|lovely|yes|yeah|please|thanks|thank you|babe|darling|hun|x+|on|at|the|one|today|tomorrow|next|this|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,4}(?:[.:]\d\d)?(?:st|nd|rd|th|am|pm)?|am|pm)\b/g,
      '',
    )
    .replace(/[\s.]+/g, '');
}

const moveOrSocial =
  /\b(?:cancel\w*|reschedul\w*|mov(?:e|ing)|swap|instead|earlier|later|already booked|your appointment|your booking|running late|birthday|lunch|coffee|dinner|drinks|training|course|model|voucher|patch test|can't|cannot|won't|don't|not available)\b/i;
const offerWords =
  /\b(?:i (?:can do|have|could do|can fit)|i've got|would .{1,64} work|free|available|space|slot|appointment|fit you in|book you in)\b/i;
const owner = (row) => row?.direction === 'outbound' && ['human', 'ai_edited'].includes(row.authored_by);
const dateOf = (row, timezone) =>
  dayPreferenceFrom(row.content, salonWallNow(timezone, new Date(row.created_at)), 31);

// The artist's offer can start a new diary check. It can never reserve a
// time by itself. Florrie must present a fresh, priced slot for confirmation.
export function invitationContinuation({
  message,
  messageId,
  channel,
  conversation = [],
  treatments = [],
  ownerName,
  timezone,
  now = Date.now(),
}) {
  const end = conversation.findIndex((row) => row.id === messageId);
  const current = conversation[end];
  if (
    end < 1 ||
    end !== conversation.length - 1 ||
    current.direction !== 'inbound' ||
    normalise(current.content) !== normalise(message) ||
    needsOtherHandling(message, ownerName) ||
    moveOrSocial.test(normalise(message))
  )
    return null;
  const recent = (row) =>
    !!channel &&
    row?.channel === channel &&
    Date.parse(row.created_at) <= now &&
    now - Date.parse(row.created_at) <= MAX_AGE_MS &&
    (!row.send_status ||
      row.direction === 'inbound' ||
      ['sent', 'read', 'delivered'].includes(row.send_status));
  if (
    !recent(current) ||
    !recent(conversation[end - 1]) ||
    Date.parse(current.created_at) <= Date.parse(conversation[end - 1].created_at)
  )
    return null;
  let i = end - 1,
    answer = message,
    service = '';
  const last = conversation[i];
  const gap = /^gap_offer\/(\d{4}-\d\d-\d\d)\/(\d\d:\d\d)\/(\d\d:\d\d)$/.exec(last.template_name || '');
  if (gap && last.direction === 'outbound' && last.authored_by === 'template' && last.ai_handled === true) {
    if (!positiveChoice(answer) && !isTreatmentAnswer(answer, treatments)) return null;
    const [, date, start, finish] = gap;
    const days = dateOf(current, timezone);
    if (days && (days.length !== 1 || days[0] !== date)) return null;
    return {
      service: answer,
      preferences: { dates: [date], invitation: { date, start, finish }, times: timeCandidates(answer) },
    };
  }
  if (!owner(last)) return null;
  // The artist has given a day but the client still needs the times.
  // Check the duration before quoting availability.
  if (
    /\b(?:space|slot|appointment)\b/i.test(last.content) &&
    offerWords.test(normalise(last.content)) &&
    !moveOrSocial.test(normalise(last.content)) &&
    /^(?:what|which) time(?:s)?\b/i.test(message) &&
    !/\b(?:but|instead|change|move|cancel|cost|price|how long)\b/i.test(message)
  ) {
    const days = dateOf(last, timezone);
    const previous = conversation[end - 2];
    if (
      days?.length === 1 &&
      recent(previous) &&
      previous.direction === 'inbound' &&
      !moveOrSocial.test(normalise(previous.content)) &&
      !appointmentChangeIntent(previous.content) &&
      /\b(?:book(?:ed|ing)?|appointment|availability|slot|space)\b/i.test(previous.content)
    ) {
      return {
        service: hasNamedTreatmentDetail(last.content, treatments) ? last.content : previous.content,
        preferences: { dates: days, times: timeCandidates(last.content), artistOffer: true },
      };
    }
  }
  // The artist may have checked the treatment after the client chose a time.
  if (
    /\b(?:is that for|did you want|was that for|is it for|which treatment|what treatment)\b/i.test(
      last.content,
    )
  ) {
    if (acceptsSingleOffer(message) && hasNamedTreatmentDetail(last.content, treatments))
      service = last.content;
    else if (isTreatmentAnswer(message, treatments)) service = message;
    else return null;
    if (conversation[i - 1]?.direction !== 'inbound') return null;
    answer = conversation[i - 1].content;
    i -= 2;
  }
  const answerRow = conversation[i + 1];
  const offer = conversation[i];
  if (
    !owner(offer) ||
    !recent(offer) ||
    !offerWords.test(normalise(offer.content)) ||
    !positiveChoice(answer)
  )
    return null;
  let dateRow = offer;
  let days = dateOf(offer, timezone);
  if (
    !days &&
    conversation[i - 1]?.direction === 'inbound' &&
    owner(conversation[i - 2]) &&
    recent(conversation[i - 2]) &&
    offerWords.test(normalise(conversation[i - 2].content))
  ) {
    dateRow = conversation[i - 2];
    days = dateOf(dateRow, timezone);
    i -= 2;
  }
  const selectedDays = dateOf(answerRow, timezone);
  if (!days && selectedDays?.length === 1) days = selectedDays;
  if (days?.length !== 1) return null;
  const rows = conversation.slice(i, end + 1);
  if (
    !rows.every(
      (r, n) =>
        recent(r) &&
        !moveOrSocial.test(normalise(r.content)) &&
        (!n || Date.parse(r.created_at) > Date.parse(rows[n - 1].created_at)),
    )
  )
    return null;
  const previous = conversation[i - 1];
  const enquiry = recent(previous) && previous.direction === 'inbound' ? normalise(previous.content) : '';
  if (moveOrSocial.test(enquiry) || appointmentChangeIntent(enquiry)) return null;
  const salonContext = [offer.content, dateRow.content, service, enquiry].join(' ');
  if (
    !hasNamedTreatmentDetail(salonContext, treatments) &&
    !/\b(?:book(?:ed|ing)?|appointment|slot|space|treatment)\b/i.test(salonContext)
  )
    return null;
  const times = timeCandidates(offer.content);
  const selected = timeCandidates(answer);
  if (selectedDays && (selectedDays.length !== 1 || selectedDays[0] !== days[0])) return null;
  // A client may suggest the time after the artist only gave a date.
  // It still goes back to the client for confirmation after a diary check.
  const matches = !times.length
    ? selected
    : selected.length
      ? times.filter((t) => selected.includes(t))
      : times;
  if (matches.length !== 1 || selected.length > 1) return null;
  return {
    service: service || (hasNamedTreatmentDetail(offer.content, treatments) ? offer.content : enquiry),
    preferences: { dates: days, times: matches, artistOffer: true },
  };
}
