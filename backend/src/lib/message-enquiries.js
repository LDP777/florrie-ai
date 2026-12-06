import { asksForHuman } from './grounded-reply.js';
import { needsAPerson } from './needs-a-person.js';
import { isTrainingEnquiry } from './training-enquiry.js';
import { hasExplicitBookingRequest } from './booking-request.js';

export const scopedWhatsApp = (owner) => ['new', 'off'].includes(owner?.autonomy?.whatsapp_enquiries);

export const scopedInstagram = (owner) => owner?.autonomy?.instagram_enquiries === true;

export function enquiriesEnabled(owner, channel) {
  if (owner?.client_reminder_prefs?.paused) return false;
  if (channel === 'instagram')
    return (
      scopedInstagram(owner) && ['ai', 'reply'].includes(owner.instagram_dm_mode) && !!owner.instagram_page_token
    );
  return channel === 'whatsapp' && owner?.autonomy?.whatsapp_enquiries === 'new';
}

export function recipientId(client, channel) {
  return channel === 'instagram' ? client?.instagram_id : channel === 'whatsapp' ? client?.whatsapp_id : null;
}

export function identityQuestion(message, name) {
  const text = String(message)
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?!.,]/g, '')
    .trim()
    .replace(/^(?:hey|hi|hello|sorry|just wondering)\s+/, '')
    .replace(/\s+(?:please|lol|haha|x+)(?:\s+x+)?$/, '');
  return (
    /^(?:are you|is this|am i (?:talking|speaking) to) (?:really |actually )?(?:an? |the )?(?:ai(?: assistant)?|bot|robot|human|real person|assistant|automated(?: message)?)$/.test(
      text,
    ) ||
    (!!name &&
      [
        'is this ',
        'are you ',
        'is this really ',
        'is this actually ',
        'are you really ',
        'am i speaking to ',
        'am i talking to ',
      ].some((p) => text === p + name.trim().toLowerCase()))
  );
}

// These checks precede booking continuation. A time choice in the same
// message as a complaint must never reserve a slot or open checkout.
export function privateRequest(message, name, { allowBookingLink = false } = {}) {
  const s = String(message).replace(/[’]/g, "'").replace(/\s+/g, ' ');
  if (identityQuestion(s, name)) return null;
  if (asksForHuman(s, name)) return 'person_requested';
  if (isTrainingEnquiry(s).yes) return 'training';
  if (needsAPerson(s).yes) return 'personal_advice';
  if (
    /\b(?:refund\w*|money back|overcharged|charged twice|discount\w*|cheaper|for less|(?:knock|take) (?:\w+ |£\d+ )?off|mates'? rates?|(?:better|lower|special|cash|best|reduced) price|price match|(?:any|do (?:me )?a) deal|reduce (?:the |your )?price|waive|exception|wait ?list|waiting list)\b/i.test(
      s,
    )
  )
    return 'exception';
  if (
    /\b(?:complain\w*|unhappy|not (?:very |really |too )?(?:happy|pleased|keen)|don'?t (?:like|love)|disappointed|uneven|too dark|went wrong|fix (?:my|them|this)|awful|upset)\b/i.test(
      s,
    )
  )
    return 'complaint';
  if (
    /\b(?:reaction\w*|allerg\w*|swoll\w*|swell\w*|rash|burn\w*|itch\w*|sore|blister\w*|pain\w*|redness|irritat\w*|pregnan\w*|breastfeed\w*|medication|retinol|accutane|safe for me|suitable for me|contraindication\w*)\b/i.test(
      s,
    )
  )
    return 'suitability_or_reaction';
  if (!allowBookingLink) {
    if (/\b(?:can'?t make it|cannot make it)\b/i.test(s) && !/\b(?:move|reschedule|rearrange|change)\b/i.test(s))
      return 'cancellation';
    if (
      /\b(?:cancel(?:led|ling|lation|lations)?|call (?:it|this) off)\b/i.test(s) &&
      !/\b(?:cancellation policy|cancellation terms)\b/i.test(s)
    )
      return 'cancellation';
  }
  return null;
}

export function ownerStillHandling({ conversation, messageId, message, now = Date.now() }) {
  const prior = conversation.filter((m) => m.id !== messageId);
  const human = prior
    .filter(
      (m) =>
        m.direction === 'outbound' &&
        ['human', 'ai_edited'].includes(m.authored_by) &&
        (!m.send_status || ['sent', 'delivered', 'read'].includes(m.send_status)),
    )
    .at(-1);
  if (!human) return false;
  // Once a separate enquiry has started, allow its short answers to finish.
  if (
    prior
      .slice(prior.indexOf(human) + 1)
      .some(
        (m) =>
          m.direction === 'outbound' &&
          m.authored_by === 'ai' &&
          m.digital_employee === 'front_desk' &&
          m.ai_handled &&
          m.ai_intent === 'booking_request' &&
          m.send_status !== 'failed',
      )
  )
    return false;
  const age = now - Date.parse(human.created_at);
  if (!Number.isFinite(age) || age < 15 * 60000) return true;
  // A time alone, “yes please” or a change to the same booking belongs
  // to the owner. A separate request needs evidence the exchange ended.
  const closed = prior
    .slice(prior.indexOf(human))
    .some((m) =>
      /^(?:thank(?:s| you)|perfect|all sorted|see you then|no problem|lovely thanks|you'?re welcome)(?:[\s!.,❤️♥🙏🥰]|x)*$/iu.test(
        m.content || '',
      ),
    );
  const fresh =
    hasExplicitBookingRequest(message) &&
    !/\b(?:instead|that one|as discussed|as above|same one|move|change|cancel|reschedule)\b/i.test(message);
  return !(fresh && (closed || age >= 6 * 3600000)) && age < 7 * 86400000;
}

export function unsuitableReply(text, tone) {
  const words =
    String(text || '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
  const normal = ' ' + words.join(' ') + ' ';
  return (
    !words.length ||
    /\b(?:waitlist|waiting list|come straight back to you|i am (?:the )?beautician)\b/.test(normal) ||
    (Array.isArray(tone?.avoid) &&
      tone.avoid.some(
        (p) => typeof p === 'string' && p.trim() && normal.includes(' ' + p.trim().toLowerCase() + ' '),
      ))
  );
}

// The two variants must be distinct, active menu entries. Never borrow the
// example prices, maintenance services, or a previous customer's quote.
export function laminationPrice(message, treatments, opening) {
  const text = message
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/[?!.,]/g, '')
    .trim();
  if (
    !/^(?:(?:hi|hey|hiya|hello)(?: lovely)? )?(?:how much (?:is|for|would) (?:a |the |your )?|(?:what'?s the )?price (?:of|for) (?:a |the |your )?)(?:brow |eyebrow )?lam(?:ination|i)(?: be)?(?: please)?(?: x+)?$/.test(
      text,
    )
  )
    return null;
  const pick = (pattern) =>
    treatments.filter((t) => pattern.test(t.name) && Number.isInteger(t.price_cents) && t.price_cents > 0);
  const tint = pick(/^brow lamination (?:&|with|and) (?:normal )?tint$/i);
  const dye = pick(/^brow lamination (?:&|with|and) hybrid (?:stain|dye)$/i);
  if (tint.length !== 1 || dye.length !== 1) return null;
  const money = (t) => '£' + (t.price_cents / 100).toFixed(2).replace(/\.00$/, '');
  return (
    (opening ? 'Hey lovely, it' : 'It') +
    ' depends if you want it with normal tint which is ' +
    money(tint[0]) +
    ' or hybrid dye which is ' +
    money(dye[0]) +
    ', but if you are not sure then let me know xx'
  );
}
