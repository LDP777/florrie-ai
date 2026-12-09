import { INSTAGRAM_STORY_UNAVAILABLE_MARKER } from './instagram-story-context.js';
const WINDOW = 7 * 24 * 60 * 60 * 1000;

// Presentation only. A client who cannot receive their booking code can still
// be helped by the artist. Never change their verification or reply settings.
function missingBookingCode(text) {
  const words = text.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
  if (!/\b(?:code|otp)\b/.test(words) || !/\b(?:book\w*|appointment|verification|verify|portal)\b/.test(words)) return false;
  if (/\b(?:discount|voucher|promo|gift)\s+code\b|\b(?:found it|all sorted|got (?:it|the code) now|code (?:finally )?(?:arrived|came through))\b/.test(words)) return false;
  return /\b(?:no (?:email |verification |booking )?code|missing (?:the )?code|code (?:is )?missing|(?:never|not|isnt|wasnt|havent|hasnt|didnt|doesnt|wont|cant|cannot)(?: been| getting| being| seem to| able to| yet| ever| actually| sending| come){0,3} (?:receive\w*|get\w*|got|arriv\w*|come|coming|came|send\w*|sent|find|through|turn\w* up)|nothing (?:has |is )?(?:arriv\w*|coming|come|came|through))\b/.test(words);
}

export function describeHandoff(reason = '', hasDraft = false) {
  if (reason.startsWith('appointment_change:')) return {title:'Booking change needs you',action:'diary',action_label:'Check diary'};
  if (reason.startsWith('story_context:')) return {title:'Story context is missing',action:'reply',action_label:'Read and reply'};
  if (reason.startsWith('diary_release:')) return {title:'Confirm when dates open',action:'reply',action_label:'Write a reply'};
  if (reason.startsWith('client_is_at_the_door')) return {title:'Client has arrived',action:'reply',action_label:'Write a reply'};
  if (reason.startsWith('confirmation_resend:')) return {title:'Confirmation needs checking',action:'diary',action_label:'Check diary'};
  if (/delivery_failed|Processing error|thread_unreadable|thread_refresh_unavailable/.test(reason)) return {title:'Reply needs checking',action:'reply',action_label:'Read and reply'};
  if (/client_set_to|owner_is_in_this_thread|thread_is_hers/.test(reason)) return {title:'This conversation is yours',action:'reply',action_label:'Write a reply'};
  if (reason === 'florrie_paused') return {title:'Florrie is paused',action:'reply',action_label:'Write a reply'};
  if (reason === 'owner_only') return {title:'This reply is yours', action:'reply', action_label:'Write a reply', hint:'Florrie held this message. Your reply settings still apply.'};
  if (reason === 'open_handoff') return {title:'Still with you', action:'reply', action_label:'Write a reply', hint:'An earlier message needed you, so Florrie left this follow-up for you too.'};
  if (reason === 'owner_in_conversation') return {title:'You were already replying', action:'reply', action_label:'Write a reply', hint:'Florrie stepped back when you joined the conversation.'};
  if (reason === 'training') return {title:'Training message', action:'reply', action_label:'Read and reply', hint:'Florrie leaves training enquiries with you.'};
  if (['needs_person','instagram_needs_owner'].includes(reason)) return {title:'Check the conversation', action:'reply', action_label:'Read and reply', hint:'Florrie left this with you. Check the latest message before replying.'};
  if (hasDraft) return {title:'Florrie held a reply',action:'reply',action_label:'Read and reply'};
  return {title:reason ? 'Florrie needs your help' : 'Waiting for a reply',action:'reply',action_label:'Write a reply'};
}

// A previous hold is context only while its inbound turn is unanswered. An
// unresolved booking decision survives an acknowledgement until marked resolved.
export function inboxHandoff(messages, { now = Date.now(), replyOwed = () => true } = {}) {
  const rows = [...messages].filter(m => Number.isFinite(Date.parse(m.created_at)))
    .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const inbound = rows.find(m => m.direction === 'inbound');
  const sent = rows.find(m => m.direction === 'outbound' && (!m.send_status || ['sent','delivered','read'].includes(m.send_status)));
  const recent = m => now - Date.parse(m.created_at) <= WINDOW && Date.parse(m.created_at) <= now;
  const decision = rows.find(m => m.direction === 'inbound' && m.escalated && !m.resolved
    && String(m.escalated_reason || '').startsWith('appointment_change:') && recent(m));
  const codeHelp = missingBookingCode(String(inbound?.content || '').split(INSTAGRAM_STORY_UNAVAILABLE_MARKER)[0]);
  const unanswered = inbound && !inbound.resolved && recent(inbound)
    && (!sent || Date.parse(inbound.created_at) > Date.parse(sent.created_at))
    && (codeHelp || replyOwed(String(inbound.content || '').split(INSTAGRAM_STORY_UNAVAILABLE_MARKER)[0].trim(), {intent:inbound.ai_intent})
      || (inbound.escalated && /^(story_context:|diary_release:)/.test(inbound.escalated_reason || '')));
  if (!decision && !unanswered) return null;
  const hold = unanswered ? rows.find(m => m.direction === 'inbound' && m.escalated && !m.resolved
    && recent(m) && (!sent || Date.parse(m.created_at) > Date.parse(sent.created_at))) : null;
  const source = decision || hold || inbound;
  const reason = source.escalated_reason || '';
  // Only acknowledge ordinary handovers here. Sensitive holds keep their
  // existing review path. An earlier draft or a decision must stay open.
  const ordinary = ['owner_only','owner_in_conversation','open_handoff','regular_non_booking'].includes(reason);
  const display = !decision && codeHelp
    ? {title:'Booking code hasn’t arrived', action:'book', action_label:'Write a reply',
       hint:'Check the diary and help them book here. They can keep their code private.'}
    : describeHandoff(reason,!!source.ai_response);
  return { ...display, reason, message_id:source.id, client_id:source.client_id,
    can_finish: ordinary && !!source.escalated && source.resolved === false && !decision &&
      source.id === inbound.id && !rows.some(m => m.direction === 'inbound' && !m.resolved && m.ai_response != null),
    waiting_since:unanswered ? inbound.created_at : source.created_at,
    appointment_decision:!!decision, has_draft:!!source.ai_response };
}
