import { billabilityEnforced, isBillable } from '../lib/billable.js';
import { unsuitableReply } from '../lib/whatsapp-enquiries.js';
import { adaptBookingStyle } from '../lib/voice-corrections.js';
import { supabase } from '../config.js';
import { assertAiPermission } from '../lib/ai-permission.js';
import { offerKey } from '../lib/booking-interpretation.js';
import { nowInSalonWall } from '../lib/free-slots.js';
import { refreshUnansweredOffer } from './conversational-booking.js';
import { sendWhatsAppText } from './notifications.js';
import { pushEscalation } from './push-notifications.js';
import logger from '../lib/logger.js';

const hour = 3600000;
const checked = ({ data, error }) => {
  if (error || data == null) throw new Error('Could not verify booking follow-up');
  return data;
};
const enabled = (b) =>
  b?.autonomy?.whatsapp_enquiries === 'new' &&
  b.autonomy.whatsapp_followup === true &&
  !b.client_reminder_prefs?.paused;
const thread = (q, s) => q.eq('beautician_id', s.beautician_id).eq('client_id', s.client_id);

export function dueOffer(state, messages, now, localHour) {
  if (
    localHour < 9 ||
    localHour >= 18 ||
    state.step !== 'awaiting_pick' ||
    state.appointment_id ||
    !state.offered?.length ||
    state.offered[0].followed_up ||
    !(Date.parse(state.expires_at) > now)
  )
    return false;
  const [last] = messages;
  const inbound = messages.find((m) => m.direction === 'inbound' && m.channel === 'whatsapp');
  return (
    last?.channel === 'whatsapp' &&
    last.direction === 'outbound' &&
    last.authored_by === 'ai' &&
    last.ai_handled === true &&
    last.digital_employee === 'front_desk' &&
    last.template_name === offerKey(state) &&
    (!last.send_status || ['sent', 'delivered', 'read'].includes(last.send_status)) &&
    now - Date.parse(last.created_at) >= 18 * hour &&
    now - Date.parse(inbound?.created_at) < 24 * hour &&
    !messages.some(
      (m) =>
        m.escalated_reason === 'booking_followup' ||
        (m.escalated && !m.resolved) ||
        ['human', 'ai_edited'].includes(m.authored_by),
    )
  );
}

async function eligible(s, db) {
  const now = Date.now();
  const [owner, recipient, messages, bookings] = (
    await Promise.all([
      db
        .from('beauticians')
        .select(
          'id,subscription_status,trial_ends_at,autonomy,client_reminder_prefs,tone_model,working_hours,timezone,booking_policy',
        )
        .eq('id', s.beautician_id)
        .single(),
      db
        .from('clients')
        .select('first_name,whatsapp_id,blocked_at,messaging_autonomy,marketing_opted_out_at')
        .eq('id', s.client_id)
        .eq('beautician_id', s.beautician_id)
        .single(),
      thread(
        db
          .from('messages')
          .select(
            'id,channel,direction,authored_by,ai_handled,digital_employee,template_name,send_status,created_at,escalated,resolved,escalated_reason',
          ),
        s,
      )
        .gte('created_at', new Date(now - 24 * hour).toISOString())
        .order('created_at', { ascending: false })
        .limit(100),
      thread(db.from('appointments').select('id'), s)
        .in('status', ['pending', 'confirmed'])
        .gte('starts_at', new Date(now - 24 * hour).toISOString())
        .limit(1),
    ])
  ).map(checked);
  if (
    !enabled(owner) ||
    (billabilityEnforced() && !isBillable(owner)) ||
    !recipient.whatsapp_id ||
    recipient.blocked_at ||
    recipient.marketing_opted_out_at ||
    ['just_me', 'drafts'].includes(recipient.messaging_autonomy) ||
    bookings.length ||
    messages.length >= 100
  )
    return null;
  // One per negotiation, even when the client asks for another set of
  // times after the first follow-up has fallen outside the 24-hour window.
  const previous = checked(
    await thread(db.from('messages').select('id'), s)
      .eq('channel', 'whatsapp')
      .eq('escalated_reason', 'booking_followup')
      .gte('created_at', s.created_at)
      .limit(1),
  );
  if (previous.length) return null;
  const wall = nowInSalonWall(owner.timezone || 'Europe/London');
  return dueOffer(s, messages, now, wall.getUTCHours()) ? { owner, recipient, wall, last: messages[0].id } : null;
}

export async function followUp(
  s,
  {
    db = supabase,
    prepare = refreshUnansweredOffer,
    send = sendWhatsAppText,
    permission = assertAiPermission,
    alert = pushEscalation,
  } = {},
) {
  const before = await eligible(s, db);
  if (!before) return false;
  await permission(s.beautician_id);
  const menu = checked(
    await db
      .from('treatments')
      .select('id,name,duration_minutes,buffer_minutes,requires_patch_test')
      .eq('beautician_id', s.beautician_id)
      .eq('is_active', true)
      .eq('booking_enabled', true),
  );
  const offer = await prepare(before.owner, s, menu, before.wall);
  if (!offer) return false;
  offer.body = adaptBookingStyle(offer.body, before.owner.tone_model);
  const current = await eligible(s, db);
  if (!current || current.last !== before.last || current.recipient.whatsapp_id !== before.recipient.whatsapp_id)
    return false;
  // Claim once before delivery, including ambiguous provider timeouts. Concurrent
  // workers and replies that changed the menu lose this conditional update.
  const stamp = new Date().toISOString();
  const won = checked(
    await thread(
      db
        .from('booking_conversations')
        .update({
          offered: offer.offered,
          updated_at: stamp,
          expires_at: new Date(Date.now() + 24 * hour).toISOString(),
        }),
      s,
    )
      .eq('id', s.id)
      .eq('step', 'awaiting_pick')
      .eq('updated_at', s.updated_at)
      .gt('expires_at', stamp)
      .select('id'),
  );
  if (!won.length) return false;
  try {
    const final = await eligible(s, db);
    if (
      !final ||
      final.last !== before.last ||
      final.recipient.whatsapp_id !== before.recipient.whatsapp_id ||
      unsuitableReply(offer.body, final.owner.tone_model)
    )
      return false;
    await permission(s.beautician_id);
    const receipt = await send({
      beauticianId: s.beautician_id,
      to: current.recipient.whatsapp_id,
      body: offer.body,
      deliveryTracking: true,
    });
    if (!receipt) throw new Error('Follow-up was not accepted');
    checked(
      await db
        .from('messages')
        .insert({
          beautician_id: s.beautician_id,
          client_id: s.client_id,
          channel: 'whatsapp',
          direction: 'outbound',
          content: offer.body,
          authored_by: 'ai',
          ai_handled: true,
          ai_intent: 'booking_request',
          digital_employee: 'front_desk',
          template_name: offerKey({ ...s, offered: offer.offered }),
          escalated_reason: 'booking_followup',
          whatsapp_message_id: receipt.messages?.[0]?.id || null,
          external_message_id: receipt.messages?.[0]?.id || null,
          send_status: 'sent',
        })
        .select('id'),
    );
    return true;
  } catch (error) {
    await alert(
      s.beautician_id,
      current.recipient.first_name || 'Client',
      'Please check this booking. I could not verify the WhatsApp follow-up.',
    );
    throw error;
  }
}

export async function runWhatsAppFollowups() {
  const now = Date.now();
  const owners = checked(
    await supabase
      .from('beauticians')
      .select('id')
      .contains('autonomy', { whatsapp_enquiries: 'new', whatsapp_followup: true }),
  );
  if (!owners.length) return { sent: 0 };
  const states = checked(
    await supabase
      .from('booking_conversations')
      .select('*')
      .in(
        'beautician_id',
        owners.map((o) => o.id),
      )
      .eq('step', 'awaiting_pick')
      .gt('expires_at', new Date(now).toISOString())
      .lte('updated_at', new Date(now - 18 * hour).toISOString()),
  );
  let sent = 0,
    failed = 0;
  for (const state of states) {
    try {
      if (await followUp(state)) sent++;
    } catch {
      failed++;
      logger.warn({ owner: state.beautician_id }, 'WhatsApp booking follow-up could not be verified');
    }
  }
  if (failed) throw new Error('Some WhatsApp booking follow-ups need review');
  return { sent };
}
