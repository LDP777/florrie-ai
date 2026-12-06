import { deDash } from '../lib/text.js';

// Instagram can echo an API send before the HTTP response arrives. Record
// authorship first so the echo cannot become a lesson or an owner takeover.
export async function sendTrackedInstagram({ db, owner, client, body, fields, send, canSend }) {
  if (!owner.instagram_page_token || !client.instagram_id) return false;
  const content = deDash(body);
  const pending = await db
    .from('messages')
    .insert({
      ...fields,
      beautician_id: owner.id,
      client_id: client.id,
      channel: 'instagram',
      direction: 'outbound',
      content,
      authored_by: 'ai',
      digital_employee: 'front_desk',
      send_status: 'sending',
      ai_handled: false,
    })
    .select('id')
    .single();
  if (pending.error || !pending.data?.id) return false;
  const id = pending.data.id;
  const markFailed = () =>
    db
      .from('messages')
      .update({ send_status: 'failed' })
      .eq('beautician_id', owner.id)
      .eq('id', id)
      .eq('send_status', 'sending');
  try {
    if (!(await canSend(id))) {
      await markFailed();
      return false;
    }
    const receipt = await send({
      recipientId: client.instagram_id,
      pageToken: owner.instagram_page_token,
      text: content,
      singleAttempt: true,
    });
    if (!receipt?.message_id) {
      await markFailed();
      return false;
    }
    const saved = await db
      .from('messages')
      .update({
        // Order the conversation by the accepted send, not the earlier echo reservation.
        created_at: new Date().toISOString(),
        external_message_id: receipt.message_id,
        send_status: 'sent',
        ai_handled: true,
      })
      .eq('beautician_id', owner.id)
      .eq('id', id)
      .select('id')
      .single();
    return !saved.error && !!saved.data?.id;
  } catch {
    // An uncertain delivery must go to the owner. Never try a second channel.
    await markFailed();
    return false;
  }
}
