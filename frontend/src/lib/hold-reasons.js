/**
 * Why Florrie held a message, said to the person who has to act on it.
 *
 * The backend records a code (ai-front-desk.js writes `escalated_reason`) and
 * the Outbox and Escalations pages were printing that code raw:
 * "client_expressed_apprehension" is true, and useless to somebody with a
 * client waiting. Each sentence here says what happened and what to do, in
 * the order the owner needs it. Unknown codes fall through untouched so a
 * new reason is never hidden, only unpolished.
 */
const EXACT = {
  'booking_choice:needs_review': 'Florrie needs your help with this booking. Check the latest reply and the diary before confirming a time.',
  'participation:answer_context_unverified': 'This looks like an answer to an earlier question, but Florrie could not verify a current conversation. Read the thread before booking anything.',
  'participation:thanks_without_request': 'This may just be a thank-you. Florrie has not sent another reply. Check whether the client needs anything.',
  thread_refresh_unavailable: 'Florrie could not check the latest messages, so she held the reply. Open the conversation before replying.',
  owner_replied_during_processing: 'You replied while Florrie was checking this request, so she stopped her reply. Check whether the booking change still needs handling.',
  newer_client_message: 'Another message arrived while Florrie was checking this request. Read the latest message before replying.',
  'booking_request:unclear': 'Florrie could not tell whether they want to book or are continuing another conversation. Read the thread before replying.',
  'story_context:unavailable': 'They asked about an Instagram story that Florrie cannot see. Check the story and reply to their question.',
  'diary_release:announcement_unconfirmed': 'They asked when dates will open. Florrie does not have a confirmed announcement. Confirm the release date before replying.',
  'appointment_change:short_notice': 'A short-notice booking change needs your decision. Check the diary and any fees before confirming it.',
  'appointment_change:booking_unclear': 'Florrie could not tell which booking they want to change. Check the date and treatment with them.',
  'appointment_change:booking_not_found': 'Florrie could not find the booking they want to change. Check their details before confirming anything.',
  'appointment_change:diary_unavailable': 'Florrie could not check the diary. This booking change still needs your attention.',
  'appointment_change:already_rescheduled': 'This booking has already been moved once. You need to decide whether to allow another change.',
  'appointment_change:booking_recovery': 'Florrie sent a link to find the booking. Check whether this client still needs help.',
  'appointment_change:treatment_switch_link': 'Review the suggested treatment link. Their appointment is unchanged.',
  'appointment_change:treatment_picker_link': 'Help this client choose a replacement treatment.',
  'appointment_change:treatment_review': 'Check the requested treatment and timing with this client.',
  'booking_link_stuck': 'This client had trouble using their booking link. Check the appointment with them directly.',
  'appointment_change:manage_link_unavailable': 'Florrie could not get a management link. Help this client change their booking.',
  'appointment_change:delivery_failed': 'The booking-change reply did not send. This client still needs an answer.',
  'appointment_change:booking_manage_link': 'Their booking-management link is ready for you to send.',
  client_expressed_apprehension: 'She sounds nervous. She wants you, not an answer. Florrie has drafted something, but this one reads better in your words.',
  training_enquiry: 'A training enquiry, not a treatment. Course sales are yours: Florrie has drafted the date, price and enrol link for you to send or change.',
  florrie_paused: 'Florrie is paused, so she drafted this and left it for you.',
  subscription_lapsed: 'Your Florrie plan is not active, so she drafted this rather than sending it. Start your plan and she replies herself again.',
  no_treatments_yet: 'You have no treatments or notes set up yet, so Florrie has nothing true to answer from. Add your treatments and she can reply herself.',
  owner_is_in_this_thread: 'You are already talking to this client, so Florrie stayed out and drafted this for you instead.',
  thread_is_hers: 'You replied in this thread recently, so it stays yours. Florrie drafted, you send.',
  thread_unreadable: 'Florrie could not read this conversation, so she would not reply into it blind.',
  inbound_budget_exhausted: 'This client has sent a lot of messages in the last hour. Florrie stopped replying to them automatically.',
  held_after_generation: 'Florrie wrote a reply but was not sure it was right, so she held it for you.',
  grounded_replies_switched_off: 'Auto-replies are off in your settings, so this is a draft.',
};

const PREFIXED = [
  [/:service_action_completed$/, 'Florrie completed a booking step or resent a confirmation before the conversation changed. Check the recorded result and latest messages before taking another action.'],
  [/^participation:/, 'Florrie could not tell whether this needs help from the salon. She has left it for you without sending or drafting a reply.'],
  [/^client_is_at_the_door/, 'This client is at your door now. Florrie has not replied.'],
  [/^confirmation_resend:no_upcoming_booking/, 'They asked for their confirmation, but Florrie could not find an upcoming booking for them.'],
  [/^confirmation_resend:/, 'They asked for their confirmation and Florrie could not resend it herself.'],
  [/^client_set_to:just_me/, 'You set this client to "just me", so Florrie drafts and you send.'],
  [/^client_set_to:drafts/, 'You set this client to "drafts first", so Florrie drafts and you send.'],
  [/^Low confidence/i, 'Florrie was not sure enough to send this herself.'],
  [/^Processing error/i, 'Something went wrong while Florrie was writing, so this needs you.'],
];

export function explainHold(code, fallback = 'Have a look before it goes.') {
  const c = String(code || '').trim();
  if (!c) return fallback;
  if (EXACT[c]) return EXACT[c];
  for (const [re, text] of PREFIXED) if (re.test(c)) return text;
  return c;
}
