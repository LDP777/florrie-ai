/**
 * Notification service — email (Resend), SMS (Bird), WhatsApp (Meta).
 *
 * Email defaults to ON for all notifications unless the beautician
 * explicitly disables it. SMS and WhatsApp are opt-in.
 */
import { serviceSmsConfigured } from '../lib/channel-rollout.js';
import { supabase } from '../config.js';
import { resolveWhatsAppCredentials, tenantWhatsAppEnabled } from '../lib/whatsapp-connection.js';
import logger from '../lib/logger.js';
import { isMarketingTemplate, isMarketingSmsType, canSendMarketing, findClientByPhone } from '../lib/marketing-guard.js';
import { guardedSend } from '../lib/outbound-guard.js';
import { trackSMSUsage } from './sms-metering.js';
import { checkWhatsAppQuota, trackWhatsAppMessage, trackSmsInMonthlyQuota } from './whatsapp-metering.js';
import { twilioConfigured, twilioSendText, twilioSendTemplate, twilioContentSid } from './whatsapp-twilio.js';
import {
  chooseTemplateVersion,
  renderTemplateBody,
  fieldsFromParams,
  fieldsWithoutSlots,
  paramFieldsFor,
  paramsFor,
  specFor,
} from '../lib/whatsapp-templates.js';
import { instagramBookingKey, receiptMessageId } from '../lib/instagram-booking-key.js';
import { authorship } from '../lib/authorship.js';
import { deDash } from '../lib/text.js';
import { appointmentIcs, googleCalendarUrl } from '../lib/ical.js';
import { apiPublicBase } from '../lib/public-url.js';
import { salonEmail } from './salon-email.js';
import { sendTrackedReminder, processReminderSmsFallbacks, isReminderSuppressed, canSendReminderEmail } from './reminder-sms-fallback.js';
import { applyWhatsAppStatuses } from './delivery-receipts.js';
import { sendTrackedSmsWorks, checkSmsDeliveries } from './sms-deliveries.js';
import { smsWorksTrialAllowed } from './sms-works.js';

/**
 * Where the booking pages live. Every other service in this directory falls
 * back to the production site when FRONTEND_URL is unset; this file did not,
 * so the one place a missing variable would have shown was the "Change or
 * cancel this booking" link quietly leaving the confirmation and the
 * reminder. The link is the thing the client acts on, so it never depends
 * on a variable being present.
 */
function frontendBase() {
  return (process.env.FRONTEND_URL || 'https://florrie.ai').replace(/\/$/, '');
}
import { hasColumn } from '../lib/schema-probe.js';
import { treatmentSetLabel } from '../lib/appointment-treatments.js';

/**
 * Every treatment on the booking, as one thing to name.
 *
 * A booking made for "Brow wax and Lip wax" is one appointment row whose
 * treatment_id is the brow wax and whose extra_treatment_ids holds the lip
 * wax. The confirmation and the reminder read only treatments(name), so the
 * client was told she was booked for a brow wax and nothing else, with the
 * duration of the brow wax alone. This reads the extras too and hands back
 * the joined name and the real length, so the email, the text and the
 * calendar file describe what was actually booked.
 */
async function wholeTreatment(appt) {
  const base = appt?.treatments || null;
  const extraIds = Array.isArray(appt?.extra_treatment_ids) ? appt.extra_treatment_ids.filter(Boolean) : [];
  if (!extraIds.length) return base;
  const { data, error } = await supabase.from('treatments').select('id, name, duration_minutes').in('id', extraIds);
  if (error || !data?.length) {
    if (error) logger.warn({ err: error, appointmentId: appt?.id }, 'Extra treatments could not be read for the confirmation; naming the first only');
    return base;
  }
  const byId = new Map(data.map(t => [t.id, t]));
  const extras = extraIds.map(id => byId.get(id)).filter(Boolean);
  const minutes = Number(appt?.duration_minutes) > 0
    ? Number(appt.duration_minutes)
    : (base?.duration_minutes || 0) + extras.reduce((sum, t) => sum + (t.duration_minutes || 0), 0);
  return {
    ...base,
    name: treatmentSetLabel(base?.name, extras.map(t => t.name)),
    duration_minutes: minutes,
  };
}
import { capSize } from '../lib/bounded-cache.js';

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = process.env.FROM_EMAIL || 'Florrie <noreply@florrie.ai>';

/** A reply-to worth sending: one address, with an @ and a dot after it. */
function usableReplyTo(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/**
 * `attachments`: [{ filename, content }] where content is a utf-8 string.
 * Resend has always taken them; this function simply never passed any, which
 * is why a booking confirmation could not carry a calendar invite.
 *
 * `replyTo`: the salon's own address. The From is Florrie's noreply and stays
 * that way (it is the domain Resend is verified for), but the confirmation
 * email ends "Just reply to this email and Ellie will sort it", and a reply
 * to noreply@florrie.ai reached nobody. Optional so the sends that have no
 * salon in hand keep working; skipped when it is not a plausible address so a
 * blank column cannot make Resend reject the whole send.
 *
 * `attemptDeadlineAt`: optional epoch milliseconds or ISO timestamp. No
 * provider attempt starts at or after it, including retries after a pause.
 */
export async function sendEmail({ to, subject, html, text, attachments, replyTo, idempotencyKey, timeoutMs, attemptDeadlineAt, headers: emailHeaders, salon }) {
  if (!RESEND_API_KEY) {
    logger.debug('Resend not configured, skipping email');
    return null;
  }
  const attemptDeadline = attemptDeadlineAt === undefined ? null
    : typeof attemptDeadlineAt === 'number' ? attemptDeadlineAt
      : typeof attemptDeadlineAt === 'string' ? Date.parse(attemptDeadlineAt) : NaN;
  if (attemptDeadline !== null && !Number.isFinite(attemptDeadline)) {
    logger.warn('Email attempt deadline is invalid');
    return null;
  }
  // Only a verified, active address belonging to this salon can replace From.
  // System codes, the launch mailing list and operator email keep their own sender.
  let identity=null;
  if(salon?.id) {
    try {identity=await salonEmail.identity(salon);}
    catch {logger.warn({owner:salon.id},'Salon email identity could not be checked'); return null;}
  }

  // House rule choke point: no em/en dashes in anything a human reads. Applied
  // here, at the last step before Resend, so every caller is covered whatever
  // wrote the copy. Deliberately NOT applied to `to`, `from` or attachments.
  subject = deDash(subject);
  html = deDash(html);
  text = deDash(text);

  const maxRetries = 2;
  const retryDelay = 1000; // 1 second

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attemptDeadline !== null && Date.now() >= attemptDeadline) {
        logger.warn('Email attempt deadline reached');
        return null;
      }
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
        body: JSON.stringify({
          from: identity?.from || FROM_EMAIL,
          to: [to],
          subject,
          html,
          text,
          ...(emailHeaders ? { headers: emailHeaders } : {}),
          ...(usableReplyTo(identity?.replyTo || replyTo) ? { reply_to: usableReplyTo(identity?.replyTo || replyTo) } : {}),
          ...(attachments?.length ? {
            attachments: attachments.map(a => ({
              filename: a.filename,
              // Resend wants base64. An .ics is plain text, so this is the
              // only encoding step between here and her calendar.
              content: Buffer.from(a.content, 'utf8').toString('base64'),
              ...(a.contentType ? { content_type: a.contentType } : {}),
            })),
          } : {}),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Resend error');
      logger.info({ to, subject }, 'Email sent');
      return data;
    } catch (err) {
      if (attempt < maxRetries) {
        logger.debug({ attempt: attempt + 1, err }, 'Email send failed, retrying...');
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      } else {
        logger.error({ err, attempts: maxRetries + 1 }, 'Email send failed after retries');
        return null;
      }
    }
  }
}

// SMS delivery via the Bird platform (app.bird.com) Channels API.
// NOTE: this account is on the NEW Bird platform — the legacy rest.messagebird.com
// endpoint + AccessKey no longer authenticate (returns 401). We send through a
// workspace channel instead. Default channel is the UK long-code +44 7418 313493,
// which needs no alphanumeric brand registration. Override per-env if needed.
const BIRD_API_KEY = process.env.BIRD_API_KEY;
const BIRD_WORKSPACE_ID = process.env.BIRD_WORKSPACE_ID || 'eb945934-eb5f-42af-954b-86be8f6381e9';
const BIRD_SMS_CHANNEL_ID = process.env.BIRD_SMS_CHANNEL_ID || '7e8e2014-98b9-508d-be22-6dde76d0dd0e';
const BIRD_API_BASE = process.env.BIRD_API_BASE || 'https://api.bird.com';

// Normalise a phone number to E.164 (+<digits>) for the Bird contact identifier.
function toE164(raw) {
  if (!raw) return raw;
  const s = String(raw).trim();
  // Already international: keep the +, strip any spaces/punctuation.
  if (s.startsWith('+')) return '+' + s.slice(1).replace(/[^0-9]/g, '');
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits) return raw;
  if (digits.startsWith('00')) return '+' + digits.slice(2);          // 0044... -> +44...
  if (digits.startsWith('0'))  return '+44' + digits.replace(/^0+/, ''); // UK national 07... -> +447...
  if (digits.startsWith('44')) return '+' + digits;                   // 447... -> +447...
  return '+' + digits;                                                // assume already E.164 digits
}

/* ------------------------------------------------------------------------- *
 * ONE COLUMN WAS BEING ASKED TO HOLD TWO INCOMPATIBLE THINGS.
 *
 * `beauticians.sms_originator` was read two ways that can never agree:
 *
 *   outbound  sendSMS() honoured it only if it was a Bird CHANNEL ID (a UUID).
 *             Anything else, a phone number included, was ignored and the text
 *             left from the shared platform long code.
 *   inbound   webhooks.js routed on `.eq('sms_originator', <number texted>)`.
 *             A UUID can never equal a phone number.
 *
 * So no single value made both directions work, and the onboarding default made
 * it worse than a per-tenant bug: the SMS fork pre-filled the SHARED long code,
 * so the second salon to accept it gave two rows the same value, the inbound
 * lookup went ambiguous, and EVERY inbound SMS was dropped for both of them.
 *
 * The split:
 *   sms_channel_id      outbound. A Bird channel id. NULL = shared platform channel.
 *   sms_inbound_number  inbound. The virtual number clients text. UNIQUE, and the
 *                       shared long code is never a legal value for it.
 *   sms_originator      display only now: the brand name that appears in copy.
 *                       No routing meaning whatsoever.
 *
 * The two new columns do not exist yet (the SQL is in the report and is applied
 * by hand here). Everything below therefore probes for them and falls back to
 * reading the single legacy column, so this ships correctly BEFORE the SQL runs
 * and picks the split up with no redeploy once it does.
 * ------------------------------------------------------------------------- */

/** A Bird channel id. The only thing the outbound API will accept as a sender. */
export const BIRD_CHANNEL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The SHARED platform long code. Every tenant's outbound SMS leaves from this
 * number unless they have bought their own, so it identifies Florrie and not
 * any one salon. It must never be stored as a salon's inbound routing number:
 * two salons holding it is precisely the outage described above.
 */
export const SHARED_SMS_NUMBERS = [
  process.env.BIRD_SHARED_SMS_NUMBER || '+447418313493',
  // BIRD_ORIGINATOR is the env-level default sender. When it is a number it is
  // the shared one, by definition, so it is disqualified the same way.
  process.env.BIRD_ORIGINATOR || '',
].filter(Boolean);

/** E.164 digits, or '' for anything that is not a phone number at all. */
function canonicalNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const e164 = toE164(raw);
  if (typeof e164 !== 'string' || !e164.startsWith('+')) return '';
  const digits = e164.slice(1);
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : '';
}

/** Same phone number, whatever spacing or national/international form it wears. */
export function sameSmsNumber(a, b) {
  const x = canonicalNumber(a);
  return !!x && x === canonicalNumber(b);
}

/** Is this the platform's shared long code (or the env default sender)? */
export function isSharedSmsNumber(value) {
  return SHARED_SMS_NUMBERS.some(n => sameSmsNumber(n, value));
}

/** A per-tenant inbound number: a real mobile, and not the shared long code. */
export function isRoutableInboundNumber(value) {
  return !!canonicalNumber(value) && !isSharedSmsNumber(value);
}

/** E.164 form of a number, or null if it is not one. */
export function toInboundNumber(value) {
  const digits = canonicalNumber(value);
  return digits ? `+${digits}` : null;
}

/**
 * Split ONE legacy `sms_originator` value into the two things it was being
 * asked to be. This is the exact logic the migration in the report uses, kept
 * here so the pre-migration code path and the migration cannot disagree.
 *
 * Every value that can plausibly be in that column today is handled:
 *   a UUID                  a Bird channel id       -> outbound
 *   a phone number          a virtual mobile        -> inbound, unless it is
 *                                                      the SHARED long code, in
 *                                                      which case it is dropped
 *   'Florrie' (the default) an alphanumeric sender  -> display name only
 *   anything else / empty                           -> display name only
 */
export function splitLegacySmsOriginator(value) {
  const raw = String(value ?? '').trim();
  const empty = { channelId: null, inboundNumber: null, senderName: null };
  if (!raw) return empty;
  if (BIRD_CHANNEL_ID_RE.test(raw)) return { ...empty, channelId: raw };
  const number = toInboundNumber(raw);
  if (number) {
    // The shared long code is deliberately dropped rather than migrated: it is
    // not this salon's number, and keeping it is what breaks every tenant.
    return isSharedSmsNumber(number) ? empty : { ...empty, inboundNumber: number };
  }
  return { ...empty, senderName: raw };
}

/**
 * Which of the split columns this database actually has. Probed, not assumed:
 * migrations here are applied by hand, so the code ships first.
 */
export async function smsSchema() {
  const [channel, inbound] = await Promise.all([
    hasColumn(supabase, 'beauticians', 'sms_channel_id'),
    hasColumn(supabase, 'beauticians', 'sms_inbound_number'),
  ]);
  return { channel, inbound, split: channel && inbound };
}

/**
 * A salon's SMS routing, read from whichever schema is live.
 * Returns { channelId, inboundNumber, senderName, split }.
 */
export async function readSmsRouting(beauticianId) {
  const empty = { channelId: null, inboundNumber: null, senderName: null, split: false };
  if (!beauticianId) return empty;

  const schema = await smsSchema();
  const cols = ['sms_originator'];
  if (schema.channel) cols.push('sms_channel_id');
  if (schema.inbound) cols.push('sms_inbound_number');

  const { data, error } = await supabase
    .from('beauticians')
    .select(cols.join(', '))
    .eq('id', beauticianId)
    .maybeSingle();

  if (error || !data) {
    if (error) logger.warn({ err: error, beauticianId }, 'SMS routing lookup failed');
    return empty;
  }

  const legacy = splitLegacySmsOriginator(data.sms_originator);
  return {
    // Before the split exists, the single column is the only source. After it
    // exists the new columns win, and the legacy value stays as a fallback for
    // rows the migration has not touched.
    channelId: (schema.channel ? data.sms_channel_id : null) || legacy.channelId,
    inboundNumber: (schema.inbound ? toInboundNumber(data.sms_inbound_number) : null) || legacy.inboundNumber,
    senderName: legacy.senderName,
    split: schema.split,
  };
}

export async function sendSMS({ to, body, beauticianId, originator, messageType = 'general', clientId = null, skipThreadLog = false, singleAttempt = false }) {
  if (process.env.SMS_PROVIDER === 'smsworks' || messageType === 'connection_test' && process.env.SMS_WORKS_JWT && smsWorksTrialAllowed(beauticianId, toE164(to))) {
    try {
      // An alpha sender cannot accept STOP replies. Marketing stays off on
      // this new route until a supported opt-out route is in place.
      if (isMarketingSmsType(messageType)) return null;
      const { data: salon, error } = await supabase.from('beauticians').select('business_name, first_name').eq('id', beauticianId).maybeSingle();
      if (error || !salon) throw new Error('Could not identify the salon for this text.');
      const name = salon.business_name || salon.first_name || 'Your salon';
      const text = messageType === 'connection_test' ? deDash(body)
        : `${name}: ${deDash(body)}\nNo SMS replies. Use your booking link or contact the salon.`;
      const result = await sendTrackedSmsWorks({ phone: toE164(to), body: text, owner: beauticianId, messageType });
      // Once accepted, failure in logging/metering must never repeat the POST.
      if (messageType !== 'ai_reply' && !skipThreadLog) await logOutboundToThread({ beauticianId, to, clientId, channel: 'sms', body: text, providerMessageId: result.id });
      try { await trackSMSUsage(beauticianId); await trackSmsInMonthlyQuota(beauticianId); }
      catch { logger.error({ beauticianId }, 'SMS metering failed after provider acceptance'); }
      return result;
    } catch (err) {
      if (singleAttempt) throw err;
      logger.warn({ beauticianId, deliveryUnknown: !!err.deliveryUnknown }, 'SMS Works did not confirm the send');
      await logSendFailure({ beauticianId, to, channel: 'text message', detail: err.message });
      return null;
    }
  }
  if (process.env.SMS_PROVIDER && process.env.SMS_PROVIDER !== 'bird') return null;
  if (!BIRD_API_KEY) {
    logger.debug('Bird not configured, skipping SMS');
    return null;
  }

  // House rule choke point: the text of the message only. `to` is a phone
  // number and is normalised separately by toE164 below.
  body = deDash(body);
  if (!BIRD_WORKSPACE_ID || !BIRD_SMS_CHANNEL_ID) {
    logger.error('Bird workspace/channel not configured, cannot send SMS');
    return null;
  }

  // PECR: marketing-class SMS respects opt-outs and quiet hours.
  if (isMarketingSmsType(messageType)) {
    const gate = await canSendMarketing(beauticianId, to);
    if (!gate.allowed) {
      logger.info({ messageType, reason: gate.reason, beauticianId }, 'Marketing SMS blocked by PECR guard');
      return null;
    }
  }

  // Usage is metered only AFTER a confirmed send (see the success branch below),
  // so failed/rejected messages never count against the allowance or get billed.
  let usageInfo = null;

  // On the new Bird platform the *channel* is the sender. An alphanumeric brand
  // sender ("Florrie") is registration-gated and currently rejected, so a name
  // can never be a sender here; only a channel id can. Default to the shared
  // platform channel, and let a salon that has bought its own Bird number
  // override it with that channel's id.
  let channelId = BIRD_SMS_CHANNEL_ID;
  if (originator && BIRD_CHANNEL_ID_RE.test(originator)) {
    channelId = originator;
  } else if (!originator && beauticianId) {
    const routing = await readSmsRouting(beauticianId);
    if (routing.channelId) {
      channelId = routing.channelId;
    } else if (routing.inboundNumber) {
      // Loud, because it is silently one-directional: she receives on her own
      // number but sends from the shared long code, so every reply a client
      // sends to the number she texted FROM lands on a number that identifies
      // nobody and is dropped. The fix is her Bird channel id, not a resend.
      logger.warn(
        { beauticianId, inboundNumber: routing.inboundNumber },
        'SMS half-configured: this salon has an inbound number but no Bird channel id, so outbound leaves from the shared long code and replies to it cannot be routed back. Set beauticians.sms_channel_id.'
      );
    }
  }

  // Validate the number before we bother Bird. A malformed/empty/landline value
  // is the usual cause of Bird's "one or more fields are invalid" 422, and the
  // comeback/nudge engines run over hundreds of clients, some with junk numbers.
  // Skip cleanly (and tell the beautician) instead of throwing a cryptic error.
  const e164 = toE164(to);
  if (!/^\+[1-9]\d{9,14}$/.test(e164)) {
    logger.warn({ beauticianId, last4: String(to || '').replace(/\D/g, '').slice(-4) }, 'SMS skipped: number is not a valid mobile');
    await logSendFailure({ beauticianId, to, channel: 'text message', detail: "that number doesn't look like a valid mobile" });
    return null;
  }

  const url = `${BIRD_API_BASE}/workspaces/${BIRD_WORKSPACE_ID}/channels/${channelId}/messages`;
  const payload = {
    receiver: {
      contacts: [{ identifierKey: 'phonenumber', identifierValue: e164 }],
    },
    body: {
      type: 'text',
      text: { text: body },
    },
  };

  const maxRetries = singleAttempt ? 0 : 2;
  const retryDelay = 1000;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let definitelyRejected = false;
    try {
      const res = await fetch(url, {
        method: 'POST',
        ...(singleAttempt ? { signal: AbortSignal.timeout(15000) } : {}),
        headers: {
          'Authorization': `AccessKey ${BIRD_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      definitelyRejected = !res.ok;
      const text = await res.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      if (!res.ok) {
        // Bird's useful detail lives in errors[].{parameter,description}; the
        // top-level message is just "one or more fields are invalid". Surface the
        // field(s) so a failure actually tells us what to fix.
        const fieldErrs = Array.isArray(data?.errors)
          ? data.errors.map(e => [e.parameter || e.key, e.description || e.message].filter(Boolean).join(' ')).filter(Boolean).join('; ')
          : '';
        const desc = fieldErrs || data?.message || data?.errors?.[0]?.description || data?.raw || `HTTP ${res.status}`;
        throw new Error(`Bird ${res.status}: ${desc}`);
      }
      logger.info({ to, channelId, id: data?.id }, 'SMS sent via Bird');
      // ai_reply texts are already written to the thread by the front desk;
      // everything else (reminders, confirmations, nudges) gets logged here.
      if (messageType !== 'ai_reply' && !skipThreadLog) await logOutboundToThread({ beauticianId, to, clientId, channel: 'sms', body, providerMessageId: data?.id });
      // Meter the confirmed send: weekly counter (legacy/display) + the monthly
      // combined quota (message_usage), which is the meter we actually bill from.
      if (beauticianId) {
        try {
          usageInfo = await trackSMSUsage(beauticianId);
          await trackSmsInMonthlyQuota(beauticianId);
        } catch (mErr) {
          logger.error({ err: mErr, beauticianId }, 'SMS metering failed (send already succeeded)');
        }
      }
      return { ...data, usageInfo };
    } catch (err) {
      if (singleAttempt) {
        // An ambiguous POST may already have sent the text. Never replay it.
        if (!definitelyRejected) err.deliveryUnknown = true;
        throw err;
      }
      if (attempt < maxRetries) {
        logger.debug({ attempt: attempt + 1, err }, 'SMS send failed, retrying...');
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      } else {
        logger.error({ err, attempts: maxRetries + 1 }, 'SMS send failed after retries');
        await logSendFailure({ beauticianId, to, channel: 'text message', detail: err?.message || err });
        return null;
      }
    }
  }
}

// Primary channel for clients with WhatsApp. Falls back to Bird SMS.
// Each beautician has their own phone_number_id registered to Florrie's WABA.
// Florrie pays Meta; usage is metered against the 120 msg/month plan limit.
const WA_TOKEN = process.env.WHATSAPP_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const WA_WABA_ID = process.env.WHATSAPP_WABA_ID || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
const WA_GRAPH = 'https://graph.facebook.com/v21.0';

// A WABA owns the approved templates AND the phone numbers that send them.
// The template lookup MUST happen on the SAME WABA the sending phone is parented
// to (not a central env WABA, which may differ, e.g. a sandbox WABA). So we
// resolve the phone's real parent WABA, then read that WABA's templates to find
// the exact approved language for the template. Both are cached.

// Both WABA caches hold one entry per tenant. A thousand is far above any
// population this process will see, and the cap is oldest-first so a tenant
// that sends often is never the one evicted.
const WA_CACHE_MAX = 1000;
const _phoneWabaCache = new Map(); // phoneNumberId -> { wabaId, at }
/** Test seam: sizes of the two WABA caches. */
export function _wabaCacheSizes() {
  return { phone: _phoneWabaCache.size, catalogue: _tplCatalogueCache.size };
}
export async function getPhoneParentWaba(phoneNumberId) {
  return (await explainPhoneParentWaba(phoneNumberId)).wabaId;
}

/**
 * The same lookup, keeping the reason it failed.
 *
 * 2 September 2026. /health reported waba_source 'env_phone_parent_unknown':
 * this lookup had returned null, so both the template audit and the SENDER's
 * own catalogue fell back to WHATSAPP_WABA_ID from the environment. That
 * account holds seven approved templates with no version suffix at all, while
 * Meta was accepting booking_confirmation_v2 sends from the phone number, so
 * the number's real parent is a different account with the suffixed templates
 * on it. The sender therefore never saw generic_message_v4 as approved, never
 * upgraded, and the booking link send was refused: 53 of 55 confirmations
 * with no link.
 *
 * All of that hinged on WHY this returned null, and the only record of why
 * was a warn line in Railway's logs. Now the reason travels with the answer
 * so /health can print it.
 *
 * @returns {Promise<{wabaId: string|null, reason: string|null, status?: number, error?: object}>}
 */
/**
 * Meta tells us the answer on every inbound message.
 *
 * A WhatsApp webhook delivery is shaped { entry: [{ id, changes: [{ value:
 * { metadata: { phone_number_id } } }] }] }, and entry.id IS the WhatsApp
 * Business Account that owns that phone. The server has been handed this
 * pair on every client message since the integration was written, and
 * never wrote it down, while a separate lookup tried three ways to ask Meta
 * for the same fact and was refused each time (nonexistent field, empty
 * target_ids, missing permission). Called from routes/webhooks.js on every
 * inbound message. Learned entries do not expire: an account does not
 * change under a phone number without somebody moving it on purpose.
 */
export function learnPhoneParentWaba(phoneNumberId, wabaId) {
  if (!phoneNumberId || !wabaId) return;
  const key = String(phoneNumberId);
  const known = _phoneWabaCache.get(key);
  if (known?.wabaId === String(wabaId) && known.learned) return;
  _phoneWabaCache.set(key, { wabaId: String(wabaId), at: Date.now(), learned: true, candidates: [] });
  capSize(_phoneWabaCache, WA_CACHE_MAX);
  logger.info({ phoneNumberId: key, wabaId: String(wabaId) }, 'WhatsApp: learned which account owns this phone from the webhook');
}

export async function explainPhoneParentWaba(phoneNumberId) {
  if (!WA_TOKEN) return { wabaId: null, reason: 'no_whatsapp_token' };
  if (!phoneNumberId) return { wabaId: null, reason: 'no_phone_number_id' };
  const hit = _phoneWabaCache.get(String(phoneNumberId));
  if (hit?.learned) return { wabaId: hit.wabaId, reason: null, candidates: hit.candidates, source: 'learned_from_webhook' };
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return { wabaId: hit.wabaId, reason: null, candidates: hit.candidates };

  // THE OLD LOOKUP NEVER WORKED, NOT ONCE.
  //
  // It asked GET /{phone-number-id}?fields=whatsapp_business_account, and on
  // 2 September /health finally printed Meta's answer to that:
  //
  //   (#100) Tried accessing nonexisting field (whatsapp_business_account)
  //
  // A phone-number node has no such field. So this returned null on every
  // call since it was written, the sender fell back to WHATSAPP_WABA_ID on
  // every call, and that env account turned out not to be the one that owns
  // the phone. The phone's real account had generic_message_v4 approved; the
  // env account did not; the sender never upgraded; the booking link was
  // refused on 53 of 55 confirmations.
  //
  // The way that does work: ask Meta what this token is scoped to
  // (debug_token, granular_scopes, target_ids under whatsapp_business_
  // management), then ask each of those accounts whether it owns this phone.
  // Needs nothing beyond the token's own permissions.
  try {
    const scoped = await wabaIdsThisTokenIsScopedTo();
    if (scoped.error) {
      logger.warn({ err: scoped.error, phoneNumberId }, 'getPhoneParentWaba: debug_token refused');
    }
    // The env account is always a candidate, and is checked FIRST. Two
    // reasons. A token with broad access lists no target_ids at all (that is
    // what production returned on 2 September: debug_token fine, targets
    // empty), so the scoped list can be legitimately empty and the env
    // account is then the only lead. And if the env account DOES own the
    // phone, that is the single most useful fact this function can return,
    // because it means the config is right and the problem is the templates.
    const ids = [...new Set([WA_WABA_ID, ...scoped.ids].filter(Boolean))];
    if (ids.length === 0) {
      return { wabaId: null, reason: 'token_scoped_to_no_waba_and_no_env_waba', candidates: [] };
    }
    const candidates = { ids };
    const ownership = [];
    for (const waba of candidates.ids) {
      const r = await fetch(`${WA_GRAPH}/${waba}/phone_numbers?fields=id&limit=100`, {
        headers: { Authorization: `Bearer ${WA_TOKEN}` },
      });
      const data = await r.json().catch(() => ({}));
      const phones = Array.isArray(data?.data) ? data.data.map((p) => String(p?.id)) : null;
      ownership.push({
        waba,
        phones,
        ...(r.ok ? {} : { error: data?.error?.message || `HTTP ${r.status}` }),
      });
      if (phones && phones.includes(String(phoneNumberId))) {
        _phoneWabaCache.set(phoneNumberId, { wabaId: waba, at: Date.now(), candidates: candidates.ids });
        capSize(_phoneWabaCache, WA_CACHE_MAX);
        return { wabaId: waba, reason: null, candidates: candidates.ids, ownership };
      }
    }
    logger.warn({ phoneNumberId, ownership }, 'getPhoneParentWaba: no candidate WABA owns this phone');
    return { wabaId: null, reason: 'no_candidate_waba_owns_phone', candidates: candidates.ids, ownership };
  } catch (err) {
    logger.warn({ err, phoneNumberId }, 'getPhoneParentWaba: lookup threw');
    return { wabaId: null, reason: 'fetch_threw', error: { message: String(err?.message || err).slice(0, 200) }, candidates: [] };
  }
}

/**
 * The WhatsApp Business Account ids this token has been granted. From Meta's
 * own debug_token, so it needs no permission the token does not already have.
 * Cached, because it is the same answer for the life of the token.
 */
let _scopedWabas = { at: 0, ids: null, error: null };
export async function wabaIdsThisTokenIsScopedTo() {
  if (_scopedWabas.ids && Date.now() - _scopedWabas.at < 60 * 60 * 1000) return { ids: _scopedWabas.ids, error: null };
  try {
    const r = await fetch(
      `${WA_GRAPH}/debug_token?input_token=${encodeURIComponent(WA_TOKEN)}`,
      { headers: { Authorization: `Bearer ${WA_TOKEN}` } },
    );
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data?.data) {
      const error = data?.error ? { code: data.error.code, message: String(data.error.message || '').slice(0, 200) } : { message: `HTTP ${r.status}` };
      return { ids: [], error };
    }
    const scopes = Array.isArray(data.data.granular_scopes) ? data.data.granular_scopes : [];
    const ids = new Set();
    for (const g of scopes) {
      if (g?.scope === 'whatsapp_business_management' || g?.scope === 'whatsapp_business_messaging') {
        for (const id of g.target_ids || []) ids.add(String(id));
      }
    }
    _scopedWabas = { at: Date.now(), ids: [...ids], error: null };
    return { ids: _scopedWabas.ids, error: null };
  } catch (err) {
    return { ids: [], error: { message: String(err?.message || err).slice(0, 200) } };
  }
}

// Cache of wabaId -> { map: templateName->language, approved: Set(names), at }
const _tplCatalogueCache = new Map();

/**
 * The template catalogue for one WABA: the language each template is
 * published in, and the set of names Meta has APPROVED. Cached for ten
 * minutes because every send needs it twice, once to pick the version and
 * once to pick the locale. A failed fetch keeps the previous catalogue
 * rather than blanking it, so a Graph blip never downgrades live sends.
 */
async function loadTemplateCatalogue(wabaId, token = WA_TOKEN, salonId = 'legacy') {
  const waba = wabaId || WA_WABA_ID;
  if (!token || !waba) return null;
  const cacheKey = `${salonId}:${waba}`;
  const hit = _tplCatalogueCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit;
  try {
    const r = await fetch(
      `${WA_GRAPH}/${waba}/message_templates?fields=name,language,status&limit=200`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const data = await r.json();
    if (r.ok && Array.isArray(data?.data)) {
      const map = {};
      const approved = new Set();
      for (const t of data.data) {
        if (!map[t.name] || t.status === 'APPROVED') map[t.name] = t.language;
        if (t.status === 'APPROVED') approved.add(t.name);
      }
      const entry = { map, approved, at: Date.now() };
      _tplCatalogueCache.set(cacheKey, entry);
      capSize(_tplCatalogueCache, WA_CACHE_MAX);
      logger.info(
        { waba, templates: data.data.map((t) => `${t.name}:${t.language}:${t.status}`) },
        'loadTemplateCatalogue: template list loaded'
      );
      return entry;
    }
    logger.warn({ waba, status: r.status, body: data }, 'loadTemplateCatalogue: template list fetch non-ok');
  } catch (err) {
    logger.warn({ err, waba }, 'loadTemplateCatalogue: template list fetch failed');
  }
  return _tplCatalogueCache.get(cacheKey) || null;
}

async function resolveTemplateLanguage(templateName, wabaId, token = WA_TOKEN, salonId = 'legacy') {
  const catalogue = await loadTemplateCatalogue(wabaId, token, salonId);
  return catalogue ? catalogue.map[templateName] || null : null;
}

/**
 * Pick the version of a template to send, work out its parameters, and REFUSE
 * when the version we can actually send has nowhere to put something the
 * caller said was essential.
 *
 * The version and the parameters CANNOT be decided separately. Every caller
 * describes the message in the _v2 shape, but _v4 carries the salon name as an
 * extra parameter (see lib/whatsapp-templates.js for why the name left the
 * body). Send a v4 body with v2 params and Meta rejects the whole message for
 * parameter count, so the client hears nothing at all.
 *
 * `isAvailable` is what makes the fallback safe: a version is only chosen when
 * it can actually be sent on this tenant's WABA (APPROVED on Meta, or mapped
 * to a ContentSid on Twilio). While _v4 sits in Meta review, everyone keeps
 * sending the version they already have.
 *
 * WHY THIS REFUSES INSTEAD OF TRIMMING, 27 August 2026
 * ---------------------------------------------------
 * The registry claimed generic_message_v2 took [first_name, message]; Meta's
 * approved body takes [first_name] and says "Hi {{1}}, hope to see you soon."
 * Correcting the registry alone would have converted a send Meta REFUSED into
 * a send Meta ACCEPTED with the booking link silently deleted from it. Sophie
 * would have received a cheerful message with no link, sendBookingLink would
 * have returned delivered:'whatsapp', and the SMS fallback that actually saves
 * her would never have run. That is strictly worse than the outage, because
 * the outage at least had a fallback.
 *
 * So a field the chosen body cannot carry is a REFUSAL, reported as `error`,
 * and the caller takes its own fallback. Three separate ways to say what a
 * message is, and only these two are load-bearing here:
 *   templateFields / templateParams  ESSENTIAL. Every one must reach the
 *                                    client or the send does not happen.
 *   templateExtras                   optional detail a richer version can
 *                                    show (the treatment name on _v4). Absent
 *                                    from an older body without complaint,
 *                                    because that body never promised it.
 *
 * Returns { name, params, fields, error }. `error` non-null means DO NOT SEND.
 */
function resolveTemplateForSend({
  templateName, templateParams, templateFields, templateExtras, businessName, isAvailable, beauticianId,
}) {
  const declared = paramFieldsFor(templateName);

  // What the caller means, by name. A positional array is only meaningful
  // against the shape it was written for, so a length that disagrees with the
  // registry is the caller and the registry believing different things about
  // Meta, and at most one of them can be right.
  let essential;
  if (templateFields && typeof templateFields === 'object') {
    essential = { ...templateFields };
  } else if (Array.isArray(templateParams)) {
    if (declared && templateParams.length !== declared.length) {
      return {
        name: templateName,
        params: templateParams,
        fields: fieldsFromParams(templateName, templateParams),
        error: `${templateName} takes ${declared.length} parameter(s) (${declared.join(', ')}) and the caller passed ${templateParams.length}`,
      };
    }
    essential = fieldsFromParams(templateName, templateParams);
  } else {
    essential = {};
  }

  const salon = String(businessName || '').trim();
  const all = { ...(templateExtras || {}), ...essential };
  // A v4 body needs the salon name and an empty WhatsApp parameter is rejected
  // outright, so fall back to a neutral word rather than sending "It's ."
  if (!all.business_name) all.business_name = salon || 'your salon';

  const attempt = (name) => {
    const order = paramFieldsFor(name);
    // A template the beautician wrote herself. We do not know its shape, so we
    // pass the caller's array through and judge nothing about it.
    if (!order) return { params: templateParams, problem: null };
    const dropped = fieldsWithoutSlots(name, essential);
    if (dropped.length) {
      return { problem: `${name} has no {{n}} slot for ${dropped.join(', ')}, and sending without it would leave the client the important half of the message missing` };
    }
    const blank = order.filter((f) => String(all[f] ?? '').trim() === '');
    if (blank.length) {
      return { problem: `${name} needs a value for ${blank.join(', ')} and none was supplied; Meta rejects an empty parameter` };
    }
    return { params: paramsFor(name, all), problem: null };
  };

  const sendAs = chooseTemplateVersion(templateName, isAvailable);
  if (sendAs !== templateName) {
    if (!salon && (paramFieldsFor(sendAs) || []).includes('business_name')) {
      logger.warn({ beauticianId, templateName, sendAs }, 'resolveTemplateForSend: no business name on the beautician record, her clients will read a neutral one');
    }
    const upgraded = attempt(sendAs);
    if (!upgraded.problem) {
      logger.info({ templateName, sendAs, paramCount: upgraded.params?.length ?? 0 }, 'resolveTemplateForSend: using shared template');
      return { name: sendAs, params: upgraded.params, fields: all, error: null };
    }
    // The newer body wants something this caller does not have (the treatment
    // name, say, which the two-slot v2 reminder never carried). Not a failure:
    // the version the caller asked for is still there and still correct.
    logger.info({ templateName, sendAs, problem: upgraded.problem }, 'resolveTemplateForSend: staying on the requested version');
  }

  const asked = attempt(templateName);
  if (asked.problem) {
    return { name: templateName, params: templateParams, fields: all, error: asked.problem };
  }
  return { name: templateName, params: asked.params, fields: all, error: null };
}

/**
 * Surface a permanent send failure in "What Florrie did" so the beautician
 * finds out from Florrie, in plain English, not from a confused client.
 *
 * THIS ROW HAS NEVER BEEN WRITTEN. `outcome` carries a CHECK constraint from
 * 001_initial_schema.sql:370 allowing exactly success | pending | failed |
 * escalated, and this insert said 'failure'. PostgREST rejected every one with
 * 23514 and the catch below turned that into a logger.warn nobody reads. So
 * the ONE place a permanent send failure was supposed to become visible to a
 * human has been silently discarding them for as long as it has existed, on
 * every channel, which is the largest single reason a dead WhatsApp template
 * could run for fourteen days without anybody knowing.
 *
 * The same typo is still live in services/policy-fees.js (four inserts).
 */
async function logSendFailure({ beauticianId, to, channel, detail }) {
  try {
    if (!beauticianId) return;
    const client = await findClientByPhone(beauticianId, to);
    const who = client?.first_name || `the number ending ${String(to || '').replace(/\D/g, '').slice(-4)}`;
    await supabase.from('ai_actions').insert({
      beautician_id: beauticianId,
      client_id: client?.id || null,
      action_type: 'send_failed',
      digital_employee: 'front_desk',
      summary: `I couldn't reach ${who} on ${channel}, the message didn't go through`,
      details: { channel, to_last4: String(to || '').replace(/\D/g, '').slice(-4), detail: String(detail || '').slice(0, 300) },
      confidence: 1.0,
      autonomous: true,
      outcome: 'failed',
      notification_sent: false,
    });
  } catch (err) {
    logger.warn({ err }, 'logSendFailure insert failed');
  }
}

/**
 * The worst outcome this file can produce, recorded where a person will see it.
 *
 * A confirmation that went out with no link is not a failed send: the client
 * got a message, so nothing else in the system considers anything wrong. She
 * simply has no way to add the booking to a calendar, add a treatment, move it
 * or cancel it, and the first anyone hears of it is her asking. Lucy Walker on
 * 21 August, Sophie on 26 August. That deserves its own row rather than being
 * folded into the generic send_failed one, because the send that failed is not
 * the one the beautician will be asked about.
 */
async function logBookingLinkFailure({ beauticianId, clientId, appointmentId, firstName, reason }) {
  try {
    if (!beauticianId) return;
    await supabase.from('ai_actions').insert({
      beautician_id: beauticianId,
      client_id: clientId || null,
      appointment_id: appointmentId || null,
      action_type: 'booking_link_not_delivered',
      digital_employee: 'front_desk',
      summary: `${firstName || 'A client'} got her confirmation but not her booking link, so she can't add it to her calendar, change it or cancel it herself`,
      details: { reason: String(reason || '').slice(0, 300), channels_tried: ['whatsapp', 'sms'] },
      confidence: 1.0,
      autonomous: true,
      // success | pending | failed | escalated. See logSendFailure above.
      outcome: 'failed',
      notification_sent: false,
    });
  } catch (err) {
    logger.warn({ err, beauticianId, appointmentId }, 'logBookingLinkFailure insert failed');
  }
}

/**
 * One inbox means ONE inbox: automated sends (confirmations, reminders,
 * nudges) are written into the messages table so the client's thread shows
 * the whole conversation, not just the chatty parts. Fail-soft.
 */
export async function logOutboundToThread({ beauticianId, to, clientId, channel, templateName, templateParams, body, providerMessageId = null }) {
  try {
    if (!beauticianId) return;
    // The email/SMS callers can hand us the client id directly; otherwise match on phone.
    let resolvedClientId = clientId || null;
    if (!resolvedClientId) {
      const client = await findClientByPhone(beauticianId, to);
      if (!client) {
        // The message WAS sent but we cannot place it in a thread. This was a
        // silent return: sends vanished from the feed and Ellie stopped
        // trusting the log. Now it screams in the logs so drops are visible.
        logger.warn({ beauticianId, to: String(to).slice(-4), channel }, 'OUTBOUND SENT BUT NOT THREADED: no client matched this number');
        return;
      }
      resolvedClientId = client.id;
    }
    let content = body;
    if (!content && templateName) {
      const base = String(templateName).replace(/_v\d+$/, '');
      const params = (templateParams || []).map(String);
      // Prefer the REAL message the client received, rendered from the same
      // registry the Meta template body is generated from, so the thread reads
      // like a conversation rather than a terse "Reminder · Korean lash lift
      // · 12:20" system stub.
      if (specFor(templateName)) {
        // _v4 carries the salon name as a parameter, older versions bake it
        // into the body, so only pay for the lookup when the params did not
        // already tell us who sent it.
        const fields = fieldsFromParams(templateName, params);
        if (!fields.business_name) {
          const { data: biz, error: bizErr } = await supabase
            .from('beauticians').select('business_name, first_name').eq('id', beauticianId).maybeSingle();
          if (bizErr) logger.warn({ err: bizErr, beauticianId }, 'logOutboundToThread: business name lookup failed, using a neutral one');
          fields.business_name = biz?.business_name || biz?.first_name || 'us';
        }
        content = renderTemplateBody(templateName, fields);
      } else {
        // A template the beautician wrote herself: we do not know its wording,
        // so say what it was rather than inventing words she never approved.
        content = `Automated message (${base.replace(/_/g, ' ')})`;
      }
    }
    if (!content) return;
    await supabase.from('messages').insert({
      beautician_id: beauticianId,
      client_id: resolvedClientId,
      direction: 'outbound',
      channel,
      content,
      ai_handled: true,
      // The provider's id for this message, which is the ONLY thing a delivery
      // receipt can be matched against. Without it every automated send was
      // recorded with send_status null and delivered_at null for ever, so the
      // app could never tell a delivered confirmation from one Meta dropped —
      // which is precisely the question nobody could answer when Lucy Walker
      // said she had never received a link.
      ...(channel === 'whatsapp' && providerMessageId ? { whatsapp_message_id: providerMessageId } : {}),
      ...(['sms', 'instagram'].includes(channel) && providerMessageId ? { external_message_id: providerMessageId } : {}),
      ...(templateName ? { template_name: templateName } : {}),
      send_status: 'sent',
      // An approved WhatsApp template when we sent one, otherwise product
      // prose. Either way it is not her writing and must never train her voice.
      ...authorship(templateName ? 'template' : 'system'),
    });
    if (channel === 'whatsapp' && providerMessageId) {
      // The webhook can beat this insert. Reconcile its durable receipt once
      // the thread row exists; receipts arriving later use the normal webhook.
      const { data: early } = await supabase.from('whatsapp_delivery_receipts')
        .select('status, provider_at').eq('message_id', providerMessageId).maybeSingle();
      if (early) await applyWhatsAppStatuses([{ id: providerMessageId, status: early.status,
        timestamp: String(Date.parse(early.provider_at) / 1000) }]);
    }
  } catch (err) {
    logger.warn({ err }, 'logOutboundToThread failed (send already succeeded)');
  }
}

/**
 * Twilio leg of sendWhatsApp. Quota + PECR are already checked by the caller;
 * this handles ContentSid resolution, the free-form fallback, then the same
 * post-send wrappers as the Meta path (trackWhatsAppMessage,
 * logOutboundToThread, logSendFailure).
 *
 * Twilio content variables are positional too ({"1": ..., "2": ...}), so the
 * ContentSid for each name MUST be built with the parameter order declared in
 * lib/whatsapp-templates.js. TWILIO_CONTENT_SIDS staying a single global JSON
 * map is fine now that the templates carry no salon name: the SIDs are per
 * template, not per tenant.
 */
async function sendWhatsAppTemplateViaTwilio({
  to, templateName, templateParams, templateFields, templateExtras, sender, beauticianId, bizName, clientId = null, skipThreadLog = false,
}) {
  // Same version pick as the Meta path, with "can we send it" meaning "is
  // there a ContentSid for it" rather than "has Meta approved it".
  const { name: sentAs, params, fields, error } = resolveTemplateForSend({
    templateName,
    templateParams,
    templateFields,
    templateExtras,
    businessName: bizName,
    isAvailable: (n) => !!twilioContentSid(n),
    beauticianId,
  });
  const contentSid = twilioContentSid(sentAs);

  // The refusal applies to a TEMPLATE send only. The free-form branch below is
  // not bound by an approved body at all, so it can carry the whole message
  // and there is nothing for it to drop. Refusing there would delete a path
  // that works.
  if (error && contentSid) {
    logger.error({ beauticianId, templateName, sentAs, error }, 'WhatsApp template send refused before it left: the approved body cannot carry this message');
    await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: error });
    return null;
  }

  let result = null;
  let freeFormBody = null;
  if (contentSid) {
    result = await twilioSendTemplate({ to, contentSid, variables: params || [], sender });
  } else {
    // No SID mapped for anything: render the same copy locally and send it
    // free-form. Note this only reaches the client inside the 24-hour customer
    // service window (Twilio error 63016 outside it), so proactive sends still
    // NEED the ContentSid mapping. See docs/TWILIO_GO_LIVE_CHECKLIST.md.
    //
    // Rendered from the NAMED fields rather than the positional array, so a
    // field the approved body has no slot for (the link on generic_message_v2)
    // still reaches her here, where the 160-character body has room for it.
    freeFormBody = renderTemplateBody(sentAs, { ...fields, business_name: fields?.business_name || bizName || 'your salon' });
    if (!freeFormBody) {
      logger.warn({ templateName }, 'Twilio WhatsApp: no ContentSid mapped and no local fallback body');
      await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: `No Twilio content template for ${templateName}` });
      return null;
    }
    logger.info({ templateName }, 'Twilio WhatsApp: no ContentSid mapped, sending free-form fallback (24h window only)');
    result = await twilioSendText({ to, body: freeFormBody, sender });
  }

  if (result) {
    logger.info({ to, templateName: sentAs, provider: 'twilio', contentSid: contentSid || null }, 'WhatsApp template sent');
    if (beauticianId) await trackWhatsAppMessage(beauticianId);
    if (!skipThreadLog) logOutboundToThread({
      beauticianId, to, clientId, channel: 'whatsapp', templateName: sentAs, templateParams: params,
      // The free-form branch sent words of its own, so log those rather than
      // re-deriving the template wording it did not use.
      body: freeFormBody,
      // Twilio calls it sid; it is the same thing to a receipt.
      providerMessageId: result?.sid || null,
    });
    return result;
  }
  await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: `Twilio send failed (${sentAs})` });
  return null;
}

/**
 * Send a WhatsApp template message (for booking confirmations, reminders etc.)
 * beauticianId is required — used to look up per-beautician provider config
 * (wa_provider: meta | twilio), phone_number_id / twilio_wa_sender, and quota.
 */
export async function sendWhatsApp({
  to, templateName, templateParams, templateFields, templateExtras,
  beauticianId, clientId = null, skipThreadLog = false, transactional = false, deliveryTracking = false,
}) {
  // Resolve provider + sender config from the beautician record. Twilio
  // tenants don't need the Meta token at all, so this runs before the
  // WA_TOKEN gate.
  let phoneNumberId = null;
  let useTwilio = false;
  let twilioSender = null;
  let bizName = null;
  if (beauticianId) {
    const { data: b } = await supabase
      .from('beauticians')
      .select('whatsapp_phone_id, wa_provider, twilio_wa_sender, business_name, first_name')
      .eq('id', beauticianId)
      .single();
    phoneNumberId = b?.whatsapp_phone_id;
    twilioSender = b?.twilio_wa_sender || null;
    bizName = b?.business_name || b?.first_name || null;
    useTwilio = b?.wa_provider === 'twilio' && !!twilioSender && twilioConfigured();

    const quota = await checkWhatsAppQuota(beauticianId);
    // checkWhatsAppQuota doubles as a Meta config check: it returns
    // 'no_whatsapp_number' when whatsapp_phone_id/whatsapp_connected are
    // unset. Twilio tenants legitimately have no Meta phone id, so that one
    // reason is waived for them (wa_provider + twilio_wa_sender are the
    // explicit opt-in). The allowance itself never hard-blocks — overage is
    // billed — so all other behaviour is identical across providers.
    if (!quota.allowed && !(useTwilio && quota.reason === 'no_whatsapp_number')) {
      logger.warn({ beauticianId, reason: quota.reason }, 'WhatsApp send blocked — quota or config issue');
      return null;
    }
  }

  // PECR: marketing-class templates respect opt-outs and quiet hours.
  // Provider-agnostic — guards BOTH the Meta and Twilio paths.
  //
  // `transactional` opts a send OUT of this gate. PECR reg 22 restricts direct
  // MARKETING only; a service message about the client's own booking (their
  // manage link, their patch test) is not marketing and must not be held back
  // by marketing quiet hours. This matters: generic_message_v2 is the only
  // template with a free-text body, so a service message that needs to carry a
  // URL has to use it, and was being silently binned after 21:00.
  if (!transactional && isMarketingTemplate(templateName)) {
    const gate = await canSendMarketing(beauticianId, to);
    if (!gate.allowed) {
      logger.info({ templateName, reason: gate.reason, beauticianId }, 'Marketing WhatsApp blocked by PECR guard');
      return null;
    }
  }

  if (useTwilio) {
    return sendWhatsAppTemplateViaTwilio({
      to, templateName, templateParams, templateFields, templateExtras,
      sender: twilioSender, beauticianId, bizName, clientId, skipThreadLog,
    });
  }

  let credentials;
  try { credentials = await resolveWhatsAppCredentials(beauticianId, phoneNumberId); } catch {
    logger.warn({ beauticianId }, 'WhatsApp credential lookup failed; refusing shared-token fallback');
    return null;
  }
  if (!credentials?.token) {
    logger.debug('WhatsApp token not configured, skipping');
    return null;
  }

  if (!phoneNumberId) {
    logger.debug({ beauticianId }, 'No WhatsApp phone_number_id, skipping');
    return null;
  }

  // Resolve the language from the WABA that actually owns this sending phone.
  const sendingWaba = credentials.mode === 'embedded' ? credentials.wabaId : await getPhoneParentWaba(phoneNumberId);
  // Prefer approved _v4 templates on this sending account, with the salon
  // name passed as a parameter. Otherwise use its existing approved version.
  // Each customer connection has its own account and catalogue.
  const catalogue = await loadTemplateCatalogue(sendingWaba, credentials.token, beauticianId);
  const approved = catalogue?.approved || new Set();
  const resolved = resolveTemplateForSend({
    templateName,
    templateParams,
    templateFields,
    templateExtras,
    businessName: bizName,
    isAvailable: (n) => approved.has(n),
    beauticianId,
  });
  if (resolved.error) {
    // Nothing on this path can carry the message intact, so do not send a
    // truncated one. The caller gets null and takes its own fallback, which
    // for a booking link is the SMS that actually reaches her.
    logger.error(
      { beauticianId, templateName, sendAs: resolved.name, error: resolved.error },
      'WhatsApp template send refused before it left: the approved body cannot carry this message',
    );
    await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: resolved.error });
    return null;
  }
  templateName = resolved.name;
  templateParams = resolved.params;
  const resolvedLang = await resolveTemplateLanguage(templateName, sendingWaba, credentials.token, beauticianId);
  const languages = [...new Set([resolvedLang, 'en_GB', 'en', 'en_US'].filter(Boolean))];
  logger.info({ templateName, phoneNumberId, sendingWaba, resolvedLang, languages }, 'sendWhatsApp: locale candidates');
  let lastErr = null;
  for (const lang of languages) {
    let definitelyRejected = false;
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
        {
          method: 'POST',
          ...(deliveryTracking ? { signal: AbortSignal.timeout(15000) } : {}),
          headers: {
            'Authorization': `Bearer ${credentials.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to.replace(/[^0-9]/g, ''),
            type: 'template',
            template: {
              name: templateName,
              language: { code: lang },
              components: templateParams ? [{
                type: 'body',
                parameters: templateParams.map(p => ({ type: 'text', text: String(p) })),
              }] : undefined,
            },
          }),
        }
      );

      definitelyRejected = !res.ok;
      const data = await res.json();
      if (res.ok) {
        logger.info({ to, templateName, lang }, 'WhatsApp template sent');
        try { if (beauticianId) await trackWhatsAppMessage(beauticianId); }
        catch (err) { logger.warn({ code: err.code, beauticianId }, 'WhatsApp metering failed after acceptance'); }
        if (!skipThreadLog) await logOutboundToThread({
          beauticianId, to, clientId, channel: 'whatsapp', templateName, templateParams,
          providerMessageId: data?.messages?.[0]?.id || null,
        });
        return data;
      }
      lastErr = data?.error || data;
      // 132001 = template/locale mismatch -> try next locale; any other error -> stop.
      if (data?.error?.code !== 132001) break;
    } catch (err) {
      if (deliveryTracking && !definitelyRejected) { err.deliveryUnknown = true; throw err; }
      lastErr = err;
      break;
    }
  }
  logger.error({ err: lastErr, templateName, phoneNumberId, languagesTried: languages }, 'WhatsApp template send failed (all locales)');
  await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: lastErr?.message || JSON.stringify(lastErr || {}).slice(0, 200) });
  // Diagnostic: is the sending phone number actually on the env WABA whose templates we read?
  if (credentials.mode === 'legacy' && WA_WABA_ID) {
    try {
      const pr = await fetch(
        `${WA_GRAPH}/${WA_WABA_ID}/phone_numbers?fields=id,display_phone_number,verified_name&limit=50`,
        { headers: { Authorization: `Bearer ${credentials.token}` } }
      );
      const pj = await pr.json();
      const ids = Array.isArray(pj?.data) ? pj.data.map((p) => `${p.id}:${p.display_phone_number}`) : pj;
      const onEnvWaba = Array.isArray(pj?.data) && pj.data.some((p) => p.id === phoneNumberId);
      logger.warn({ envWaba: WA_WABA_ID, phoneNumberId, onEnvWaba, envWabaPhones: ids }, 'WhatsApp diag: phone vs env WABA');
    } catch (e) {
      logger.warn({ e }, 'WhatsApp diag: phone_numbers fetch failed');
    }
  }
  return null;
}

/**
 * Send a freeform WhatsApp text message.
 * Used for AI-generated replies, nudges, and non-template messages.
 * Note: freeform messages can only be sent within the 24-hour conversation window.
 */
export async function sendWhatsAppText({ to, body, beauticianId, deliveryTracking = false }) {
  // House rule choke point for free-form WhatsApp, before either provider
  // branch. Only the body: `to` is a phone number, template sends go via
  // sendWhatsApp() and are not touched here.
  body = deDash(body);

  // Resolve provider + sender config from the beautician record (Twilio
  // tenants don't need the Meta token, so this runs before the WA_TOKEN gate).
  let phoneNumberId = null;
  if (beauticianId) {
    const { data: b } = await supabase
      .from('beauticians')
      .select('whatsapp_phone_id, wa_provider, twilio_wa_sender')
      .eq('id', beauticianId)
      .single();
    phoneNumberId = b?.whatsapp_phone_id;
    const twilioSender = b?.twilio_wa_sender || null;
    const useTwilio = b?.wa_provider === 'twilio' && !!twilioSender && twilioConfigured();

    const quota = await checkWhatsAppQuota(beauticianId);
    // Twilio tenants have no Meta phone id, so the 'no_whatsapp_number'
    // config half of the quota check is waived for them (see sendWhatsApp).
    if (!quota.allowed && !(useTwilio && quota.reason === 'no_whatsapp_number')) {
      logger.warn({ beauticianId, reason: quota.reason }, 'WhatsApp text blocked — quota or config issue');
      return null;
    }

    if (useTwilio) {
      // Free-form is only deliverable inside the 24h window on Twilio too —
      // same constraint as the Meta path below, same callers, same semantics.
      const result = await twilioSendText({ to, body, sender: twilioSender });
      if (result) {
        logger.info({ to, provider: 'twilio' }, 'WhatsApp text sent');
        await trackWhatsAppMessage(beauticianId);
        return result;
      }
      logger.error({ to, beauticianId }, 'WhatsApp text send failed (twilio)');
      await logSendFailure({ beauticianId, to, channel: 'WhatsApp', detail: 'Twilio free-form send failed' });
      return null;
    }
  }

  let credentials;
  try { credentials = await resolveWhatsAppCredentials(beauticianId, phoneNumberId); } catch {
    logger.warn({ beauticianId }, 'WhatsApp credential lookup failed; refusing shared-token fallback');
    return null;
  }
  if (!credentials?.token) {
    logger.debug('WhatsApp token not configured, skipping freeform');
    return null;
  }

  if (!phoneNumberId) {
    logger.debug({ beauticianId }, 'No WhatsApp phone_number_id, skipping text');
    return null;
  }

  const maxRetries = deliveryTracking ? 0 : 2;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let definitelyRejected = false;
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
        {
          method: 'POST',
          ...(deliveryTracking ? { signal: AbortSignal.timeout(15000) } : {}),
          headers: {
            'Authorization': `Bearer ${credentials.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to.replace(/[^0-9]/g, ''),
            type: 'text',
            text: { body },
          }),
        }
      );

      definitelyRejected = !res.ok;
      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data.error || data));
      logger.info({ to }, 'WhatsApp text sent');
      try { if (beauticianId) await trackWhatsAppMessage(beauticianId); }
      catch (err) { logger.warn({ code: err.code, beauticianId }, 'WhatsApp metering failed after acceptance'); }
      return data;
    } catch (err) {
      if (deliveryTracking && !definitelyRejected) { err.deliveryUnknown = true; throw err; }
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 1000));
      } else {
        logger.error({ err, attempts: maxRetries + 1 }, 'WhatsApp text send failed');
        return null;
      }
    }
  }
}

// Sends replies to Instagram DMs using the page token stored per-beautician.
// Falls back to the global INSTAGRAM_PAGE_TOKEN env var for single-tenant setups.

/**
 * Send an Instagram DM reply.
 * Uses the Instagram Send API (same as Messenger platform).
 * The recipient must have messaged the page first (24-hour window).
 *
 * @param {string} recipientId - Instagram-scoped user ID (IGSID)
 * @param {string} text        - Message body
 * @param {string} [pageToken] - Per-beautician page token (falls back to env)
 */
export async function sendInstagramDM({ recipientId, text, pageToken, singleAttempt = false }) {
  // House rule choke point for Instagram. Body only; recipientId is an IGSID.
  text = deDash(text);
  const token = pageToken || process.env.INSTAGRAM_PAGE_TOKEN;
  if (!token) {
    logger.debug('Instagram page token not configured, skipping DM');
    return null;
  }

  const maxRetries = singleAttempt ? 0 : 2;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(
        `https://graph.instagram.com/v21.0/me/messages`,
        {
          method: 'POST',
          ...(singleAttempt ? { signal: AbortSignal.timeout(15000) } : {}),
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            recipient: { id: recipientId },
            message: { text },
          }),
        }
      );

      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data.error || data));
      logger.info({ recipientId }, 'Instagram DM sent');
      return data;
    } catch (err) {
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 1000));
      } else {
        logger.error({ err, attempts: maxRetries + 1 }, 'Instagram DM send failed');
        return null;
      }
    }
  }
}

/**
 * Smart channel selector — picks the best channel for a given client.
 * Priority: Instagram (if DM thread exists) > WhatsApp > SMS > Email
 *
 * Returns: 'instagram' | 'whatsapp' | 'sms' | 'email' | null
 */
export function pickChannel(client, beauticianPrefs = {}) {
  const override = beauticianPrefs.channel;
  if (override && override !== 'auto') return override;

  // Instagram: client came via Instagram DM and THIS SALON's token is on file.
  //
  // The `|| process.env.INSTAGRAM_PAGE_TOKEN` that used to be here was a
  // multi-tenant leak: a global env token belongs to whichever account was
  // connected when it was set, so on a salon with no Instagram of its own this
  // returned 'instagram' and the message would go out from somebody else's
  // account, to somebody else's follower id. Removed 31 August 2026, the night
  // real Instagram accounts started arriving. A token per beautician or
  // nothing.
  if (client?.instagram_id && beauticianPrefs.instagram_page_token) {
    return 'instagram';
  }

  // WhatsApp: client has an active WhatsApp ID, a provider is configured
  // (Meta token or Twilio creds), and beautician has a registered number
  if (client?.whatsapp_id && (tenantWhatsAppEnabled() || WA_TOKEN || twilioConfigured()) && beauticianPrefs?.whatsapp_connected) return 'whatsapp';

  // Two-way conversations need a reply-capable sender.
  if (client?.phone && (!process.env.SMS_PROVIDER || process.env.SMS_PROVIDER === 'bird') && BIRD_API_KEY) return 'sms';

  // Email: last resort
  if (client?.email) return 'email';

  return null;
}

/**
 * Check whether we're inside the 24-hour WhatsApp free-form messaging window.
 * Meta only allows free-form text to a number that messaged us within the last 24h.
 *
 * This used to read `client.last_whatsapp_inbound_at`, a column that exists in
 * no migration and never has. `undefined` is falsy, so the function returned
 * false for every client who has ever lived, the free-form path below was
 * unreachable, and EVERY proactive WhatsApp went out as a billable template or
 * an SMS. A client who messaged five minutes ago still got a paid template, and
 * the 120/month allowance the transactional sends depend on paid for it.
 *
 * The real record of "when did this client last message us" is the messages
 * table: one row per message, with channel, direction and created_at. Same
 * shape sendOnPreferredChannel already uses for the Instagram 24h window, so
 * there is now one answer to that question rather than two.
 *
 * created_at on messages is a REAL INSTANT, not salon wall time, so ordinary
 * Date arithmetic is correct here.
 *
 * Fails CLOSED: any error means we cannot prove the window is open, so we do
 * not send free-form. The cost of that is a template we did not need to pay
 * for. The cost of the other direction is Meta rejecting the send outright and
 * the message never arriving.
 */
async function inWhatsAppSession(client) {
  if (!client?.id) return false;
  try {
    const { data, error } = await supabase
      .from('messages')
      .select('created_at')
      .eq('client_id', client.id)
      .eq('channel', 'whatsapp')
      .eq('direction', 'inbound')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data?.created_at) return false;
    const hoursSince = (Date.now() - new Date(data.created_at).getTime()) / (1000 * 60 * 60);
    return hoursSince < 24;
  } catch {
    return false;
  }
}

/**
 * Send a proactive nudge via the best available channel.
 *
 * Proactive outbound is different from reactive replies:
 *   - WhatsApp free-form only works within the 24h session window
 *   - Outside that window, WhatsApp requires a pre-approved template
 *   - If no template channel is available, fall back to SMS → Email
 *
 * @param {object} opts
 * @param {object} opts.client         - Client record (needs id, whatsapp_id, phone, email)
 * @param {string} opts.body           - Message text (used for SMS/email and in-session WhatsApp)
 * @param {string} [opts.templateName] - WhatsApp template name for out-of-session sends
 * @param {string[]} [opts.templateParams] - Template variable substitutions
 * @param {string} opts.beauticianId
 * @param {object} [opts.beauticianPrefs]
 * @param {string} [opts.messageType] - Appointment care can continue while AI replies are paused.
 */
export async function sendNudge({ client, body, templateName, templateParams, templateFields, templateExtras, beauticianId, beauticianPrefs = {}, messageType = 'ai_checkin', appointment = null }) {
  // Callers check the reminder preference and outbound rules before delivery.
  // Pausing conversations must not stop those selected care reminders.
  const appointmentCare = ['patch_test', 'consultation_form', 'patch_test_reminder'].includes(messageType);
  // A truthy skipped object could otherwise be logged as a successful send.
  if (beauticianPrefs?.paused && !appointmentCare) return null;
  // Booked appointment care gets the same durable SMS fallback as the 24h
  // reminder. Proactive marketing/expiry nudges retain their existing consent flow.
  const emailOnly = appointmentCare && beauticianPrefs.channel === 'email';
  const tracked = !emailOnly && appointment?.id && client?.phone && ['patch_test', 'consultation_form'].includes(messageType);
  if (tracked) {
    try {
      const delivered = await sendTrackedReminder({ appointment: { ...appointment, beautician_id: beauticianId },
        client, body, messageType, sendSms: sendSMS,
        sendWhatsApp: async () => {
          if (beauticianPrefs.channel === 'sms' || !client.whatsapp_id || !beauticianPrefs.whatsapp_connected) return null;
          let result;
          if (await inWhatsAppSession(client)) {
            result = await sendWhatsAppText({ to: client.whatsapp_id, body, beauticianId, deliveryTracking: true });
          } else if (templateName) {
            result = await sendWhatsApp({ to: client.whatsapp_id, templateName, templateParams, templateFields,
              templateExtras, beauticianId, clientId: client.id, skipThreadLog: true, deliveryTracking: true });
          }
          if (result) await logOutboundToThread({ beauticianId, clientId: client.id, channel: 'whatsapp', body,
            providerMessageId: result.messages?.[0]?.id || result.sid });
          return result;
        },
      });
      if (delivered) return delivered;
    } catch (err) {
      if (isReminderSuppressed(err)) return null;
      logger.warn({ appointmentId: appointment.id, code: err.code }, 'Phone care reminder could not be confirmed; checking email fallback');
    }
  }
  // Path 1: active WhatsApp session — send free-form, it'll land immediately
  if (!emailOnly && !tracked && client?.whatsapp_id && (tenantWhatsAppEnabled() || WA_TOKEN || twilioConfigured()) && beauticianPrefs?.whatsapp_connected && await inWhatsAppSession(client)) {
    const result = await sendWhatsAppText({ to: client.whatsapp_id, body, beauticianId });
    if (result) {
      await logComms(beauticianId, client.id, 'whatsapp', 'outbound', body);
      return { channel: 'whatsapp_freeform', result };
    }
  }

  // Path 2: WhatsApp template (client has opted in, we have a template, session not required)
  if (!emailOnly && !tracked && client?.whatsapp_id && (tenantWhatsAppEnabled() || WA_TOKEN || twilioConfigured()) && beauticianPrefs?.whatsapp_connected && templateName) {
    const result = await sendWhatsApp({ to: client.whatsapp_id, templateName, templateParams, templateFields, templateExtras, beauticianId, clientId: client.id, skipThreadLog: true });
    if (result) {
      await logComms(beauticianId, client.id, 'whatsapp', 'outbound', body);
      return { channel: 'whatsapp_template', result };
    }
  }

  // Path 3: SMS — universal fallback for proactive outbound
  if (!emailOnly && !tracked && client?.phone && serviceSmsConfigured()) {
    const result = await sendSMS({ to: client.phone, body, beauticianId, messageType, clientId: client.id, skipThreadLog: true });
    if (result) {
      await logComms(beauticianId, client.id, 'sms', 'outbound', body);
      return { channel: 'sms', result };
    }
  }

  // Path 4: Email — last resort
  if (client?.email) {
    if (appointment?.id && ['patch_test', 'consultation_form'].includes(messageType)
      && !await canSendReminderEmail({ appointment: { ...appointment, beautician_id: beauticianId }, client, messageType })) return null;
    const result = await sendEmail({
      to: client.email,
      subject: 'A message from your beautician',
      text: body,
      html: `<p>${body}</p>`,
    });
    if (result) {
      await logComms(beauticianId, client.id, 'email', 'outbound', body);
      return { channel: 'email', result };
    }
  }

  logger.warn({ clientId: client?.id }, 'sendNudge: no channel available');
  return null;
}

/**
 * Send a message via the best available channel.
 * Freeform text — used by AI Front Desk, nudges, etc.
 * Cascade: Instagram > WhatsApp > SMS > Email
 */
export async function sendMessage({ client, body, beauticianId, beauticianPrefs }) {
  const channel = pickChannel(client, beauticianPrefs);

  if (channel === 'instagram') {
    const result = await sendInstagramDM({
      recipientId: client.instagram_id,
      text: body,
      pageToken: beauticianPrefs?.instagram_page_token,
    });
    if (result) {
      await logComms(beauticianId, client.id, 'instagram', 'outbound', body);
      return { channel: 'instagram', result };
    }
    // Fall through to WhatsApp if Instagram fails
  }

  if (channel === 'whatsapp' || (channel === 'instagram')) {
    const result = await sendWhatsAppText({ to: client.whatsapp_id || client.phone, body, beauticianId });
    if (result) {
      await logComms(beauticianId, client.id, 'whatsapp', 'outbound', body);
      return { channel: 'whatsapp', result };
    }
    // Fall through to SMS
  }

  if (channel === 'sms' || ['whatsapp', 'instagram'].includes(channel)) {
    if (client?.phone) {
      const result = await sendSMS({ to: client.phone, body, beauticianId, messageType: 'ai_reply' });
      if (result) {
        await logComms(beauticianId, client.id, 'sms', 'outbound', body);
        return { channel: 'sms', result };
      }
    }
  }

  if (client?.email) {
    const result = await sendEmail({ to: client.email, subject: 'Message from your beautician', text: body, html: `<p>${body}</p>` });
    if (result) {
      await logComms(beauticianId, client.id, 'email', 'outbound', body);
      return { channel: 'email', result };
    }
  }

  logger.warn({ clientId: client?.id }, 'No channel available for client');
  return null;
}

/**
 * Log outbound communication to comms_log table.
 */
async function logComms(beauticianId, clientId, channel, direction, content) {
  try {
    await supabase.from('messages').insert({
      beautician_id: beauticianId,
      client_id: clientId,
      channel,
      direction,
      content,
      ai_handled: true,
      // Nudges and check-ins: composed by the product, not typed by her.
      ...authorship(direction === 'inbound' ? 'client' : 'system'),
    });
  } catch (err) {
    logger.warn({ err }, 'Failed to log comms');
  }
}

function emailTemplate({ bizName, brandColor, tagline, content, logoUrl, signOff }) {
  const color = brandColor || '#C4A882';
  // Header: the beautician's own logo when she's uploaded one, otherwise the
  // flower mark. Either way the brand colour is the backdrop and her name shows.
  const header = logoUrl
    ? `<img src="${logoUrl}" alt="${bizName}" width="60" height="60" style="display:block;margin:0 auto 8px;border-radius:14px;object-fit:cover;background:#ffffff" />`
    : `<div style="font-size:24px;line-height:1;margin-bottom:6px">&#127800;</div>`;
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#fbf7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#fbf7f4;padding:28px 16px">
<tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fbf7f4;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(120,90,60,0.12)">
  <tr><td style="background:${color};padding:30px 32px 26px;text-align:center">
    ${header}
    <div style="font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:700;color:#ffffff;letter-spacing:0.3px">${bizName}</div>
    ${tagline ? `<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:rgba(255,255,255,0.85);margin-top:5px">${tagline}</div>` : ''}
  </td></tr>
  <tr><td style="padding:0">${content}</td></tr>
  <tr><td style="background:#f4eee4;padding:18px 32px;text-align:center">
    ${signOff ? `<div style="font-size:14px;color:#6b6560;font-style:italic;margin-bottom:8px">${signOff}</div>` : ''}
    <div style="font-size:12px;color:#8a7a5e;font-weight:600">${bizName}</div>
    <div style="font-size:10px;color:#cabfae;margin-top:6px">Powered by Florrie</div>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/* ------------------------------------------------------------------------- *
 * THE LINK, DELIVERED, AND THE RESULT READ.
 *
 * A Meta-approved template body cannot carry a url. booking_confirmation_v2
 * has three fixed parameters and no url button, and a body cannot be edited
 * after approval, so the link has to travel in a SECOND message on
 * generic_message, the only template in the registry with a free-text slot.
 *
 * That second send existed. Its result was never read: `await sendWhatsApp(...)`
 * with nothing on the left of it. sendWhatsApp returns null on a quota block
 * (warn), a missing token (debug), a missing phone_number_id (debug), a PECR
 * block (info) and on anything Meta rejects (error), so at the call site every
 * one of those is the same thing: nothing. In production that second message
 * has never been delivered once.
 *
 * WHY, ESTABLISHED 27 AUGUST 2026 BY READING THE LIVE WABA
 * -------------------------------------------------------
 * Parameter count. generic_message_v2's approved body is "Hi {{1}}, hope to
 * see you soon." ONE slot. This call passed two, the second being the link.
 * Meta rejects a send whose parameter count does not match the approved body,
 * every time, for everyone, silently as far as this code was concerned.
 *
 * WHAT THIS COMMENT USED TO SAY, AND WHY IT WAS WRONG
 * --------------------------------------------------
 * It reasoned, at length and with real evidence, that the cause must be Meta
 * refusing the template on CATEGORY grounds: our PECR flag opts a send out of
 * OUR marketing gate, Meta's gate is decided by the category baked into the
 * approved template, lib/whatsapp-templates.js declares generic_message as
 * MARKETING, and nothing we pass at send time can argue with that.
 *
 * Every sentence of that was true. The conclusion was still wrong, and it is
 * worth understanding why it was so convincing. It explained the whole
 * observation: only the second message fails, the two sends differ only in
 * template name, and the difference between the names really is a category.
 * It named a mechanism that really exists. And it was unfalsifiable from
 * inside the repository, because the one fact that separates the two theories
 * (how many {{n}} the approved body has) lives on Meta's servers and nothing
 * here had ever asked. So the theory that fitted the evidence became the
 * answer, a /template-debug endpoint was built around it, and a fortnight
 * passed.
 *
 * The lesson, which is the shape of most of this codebase's incidents: when
 * the repository asserts something about the outside world and nothing checks
 * the assertion, the failure looks exactly like silence. lib/health.js
 * `template_params` now reads the live bodies and compares them against the
 * registry, so the next time this claim goes stale a monitor says so instead
 * of a comment reasoning beautifully in the wrong direction.
 *
 * The link therefore travels as a NAMED field, `message`, which resolves
 * against whichever version can actually be sent. If none of them has a slot
 * for it, the send is refused outright rather than delivered with the link
 * quietly removed, and control reaches the SMS branch below.
 *
 * Somewhere else is SMS. She has a phone number, and a link that arrives by
 * text beats a link that arrives nowhere. It goes through guardedSend typed
 * `booking_confirmation`, which is in outbound-guard's TRANSACTIONAL set, so
 * it passes the gate rather than being held for approval or binned by
 * marketing quiet hours. Note that `transactional: true` is not what does that
 * work here: the outbound guard reads the messageType STRING and has never
 * seen the flag. Three separate vocabularies for one idea, and typing this
 * fallback anything else would put it straight back into the quiet-hours bin
 * the flag exists to escape.
 *
 * Returns { delivered, attempts, reason }. delivered is 'whatsapp', 'sms' or
 * null, and null is loud: an error log AND a row a human can find.
 * ------------------------------------------------------------------------- */
export async function sendBookingLink({
  beauticianId, clientId, appointmentId, firstName, phone, bizName, url, isCalendarLink = false, manageUrl = null, calendarUrl = null,
}) {
  const attempts = [];
  if (!url) return { delivered: null, attempts, reason: 'no_link' };
  if (!phone) return { delivered: null, attempts, reason: 'no_phone' };

  // Say what the page DOES. "Manage or reschedule" is the wording nobody
  // tapped, and it does not hint that adding a treatment is possible at all,
  // which is the exact thing Lucy wanted and messaged about instead.
  //
  // Shorter than it was, because it is no longer the whole message. This text
  // lands in the free-text slot of generic_message_v4, whose approved body
  // already ends by inviting her to reply if she wants to change or cancel
  // anything. Saying it here too gave her the same offer twice in four lines.
  // An approved body cannot be edited, so this is the half that moves.
  const bookingLinks = manageUrl
    ? `Manage your booking, patch test and consultation: ${manageUrl}${calendarUrl ? ` Add to your calendar: ${calendarUrl}` : ''}`
    : null;
  const blurb = `${bookingLinks || (isCalendarLink
    ? `Here is your appointment, ready to add to your calendar: ${url}`
    : `Here is everything about your appointment, including adding another treatment: ${url}`)} Keep this link for your appointment.`;

  const wa = await sendWhatsApp({
    to: phone,
    templateName: 'generic_message_v2',
    // Named, not positional, and both are ESSENTIAL: a version with no slot
    // for `message` refuses the send rather than posting a friendly hello with
    // the link deleted from it. See resolveTemplateForSend.
    templateFields: { first_name: firstName, message: blurb },
    beauticianId,
    clientId,
    // A client's own booking link is a service message, not marketing. Without
    // this the PECR quiet-hours gate silently binned it after 21:00, which is
    // precisely when somebody books an evening appointment.
    transactional: true,
  });
  attempts.push({ channel: 'whatsapp', ok: !!wa });
  if (wa) return { delivered: 'whatsapp', attempts, reason: null };

  logger.warn(
    { beauticianId, clientId, appointmentId, template: 'generic_message_v2' },
    'Booking link: the WhatsApp follow-up did not send, falling back to SMS',
  );

  const smsBody = bookingLinks ? `Hi ${firstName}, here's your booking with ${bizName || 'us'}. ${bookingLinks}` : isCalendarLink
    ? `Hi ${firstName}, here's your booking with ${bizName || 'us'}. Add it to your calendar, or change it if you need to: ${url}`
    : `Hi ${firstName}, here's your booking with ${bizName || 'us'}. You can view it, add another treatment, reschedule or cancel here: ${url}`;

  const verdict = await guardedSend({
    beauticianId,
    clientId,
    messageType: 'booking_confirmation',
    channel: 'sms',
    body: smsBody,
    send: () => sendSMS({
      to: phone,
      body: smsBody,
      beauticianId,
      clientId,
      // Not in MARKETING_SMS_TYPES, so sendSMS's own PECR gate lets a service
      // message through. See lib/marketing-guard.js.
      messageType: 'booking_confirmation',
    }),
  });
  attempts.push({ channel: 'sms', ok: !!verdict.delivered, reason: verdict.reason || null });
  if (verdict.delivered) return { delivered: 'sms', attempts, reason: null };

  const reason = verdict.decision === 'send' ? 'sms_send_failed' : (verdict.reason || 'sms_blocked');
  logger.error(
    { beauticianId, clientId, appointmentId, attempts, reason },
    'Booking link not delivered on any channel: this client has a confirmation she cannot act on',
  );
  await logBookingLinkFailure({ beauticianId, clientId, appointmentId, firstName, reason });
  return { delivered: null, attempts, reason };
}

/**
 * Send a booking confirmation to the client.
 * Email sends by default unless explicitly disabled.
 *
 * Returns { sent, channels, reason } rather than undefined, because the
 * caller has no other way to find out. This used to stamp
 * `confirmation_sent_at` unconditionally at the end — including on a client
 * with no phone and no email, where every delivery branch below is skipped
 * and nothing whatsoever goes out. The appointment detail then showed a
 * confirmation timestamp as dispute evidence for a message that was never
 * sent. A record of a thing that did not happen is worse than no record.
 *
 * reason, when nothing went: no_appointment | paused | no_contact_details |
 * all_channels_disabled.
 */
export async function notifyBookingConfirmed(appointmentId) {
  const channels = [];
  // What happened to the manage/calendar link on the WhatsApp path, reported
  // back rather than left in a log. { delivered, attempts, reason }, or null
  // when this run never had a link to send.
  let linkOutcome = null;
  const { data: appt } = await supabase
    .from('appointments')
    // `address` is read further down for the calendar file's LOCATION. It was
    // never in this list, so every .ics ever attached had no venue.
    .select('*, clients(first_name, phone, email, marketing_consent, marketing_opted_out_at, messaging_autonomy), treatments(name, duration_minutes), beauticians(business_name, first_name, email, address, whatsapp_phone_id, twilio_wa_sender, client_reminder_prefs, brand_color, booking_slug, tagline, logo_url)')
    .eq('id', appointmentId)
    .single();

  if (!appt) return { sent: false, channels, reason: 'no_appointment' };

  const client = appt.clients;
  const treatment = await wholeTreatment(appt);
  const biz = appt.beauticians;
  const prefs = biz?.client_reminder_prefs || {};
  // ALWAYS SENDS. There is no switch on this and there is not going to be one.
  //
  // 1 September 2026. Ellie went looking for a way to stop Florrie replying to
  // her clients, found "Messages paused", and read the words under it:
  // "Nothing is being sent to clients right now." It did not stop a single one
  // of Florrie's replies, which is what she wanted. It did stop this, which
  // nobody wanted: her clients quietly got no confirmation, no reminder and no
  // calendar link, and neither she nor they had any way to notice.
  //
  // A confirmation is not a message Florrie sends on her behalf. It is the
  // client's own record of a booking they made, with the calendar invite on
  // it. Owner's instruction, same day: these are always enabled. The switch
  // now points at Florrie's voice instead, which is the thing that needed one.

  // Nothing to send TO. Checked here rather than left to be discovered by
  // every branch below silently declining, because "she has no phone number
  // for this client" is much the most likely reason a manually-added booking
  // produces no confirmation, and it is worth being able to say so.
  if (!client?.phone && !client?.email) return { sent: false, channels, reason: 'no_contact_details' };
  const bizName = biz?.business_name || biz?.first_name;
  // timeZone UTC throughout: starts_at stores salon wall time in the UTC slot,
  // so local conversion told clients 11:30 for a 10:30 booking in BST.
  const dateStr = new Date(appt.starts_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const timeStr = new Date(appt.starts_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  const shortDate = new Date(appt.starts_at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  const manageUrl = (appt.management_token && biz?.booking_slug)
    ? `${frontendBase()}/book/${biz.booking_slug}/manage/${appt.management_token}`
    : null;

  // A calendar invite, because a text message is not a record of anything.
  //
  // A client messaged Ellie the day before her appointment: "I have an
  // appointment with you tomorrow at 6pm correct? I can't seem to find all my
  // bookings on the florrie app." Ellie's answer — "type florrie into WhatsApp
  // or your emails" — was true, and is the whole problem. She then said "all
  // my other booking dates show up but not tomorrow's", which is a second
  // thing entirely, but the first is fixable here.
  //
  // The .ics puts it in the calendar app she was going to check anyway, with
  // its own reminders. The Google link covers Android and webmail, where an
  // attachment is a download rather than a banner.
  const icsPayload = {
    id: appt.id,
    startsAt: appt.starts_at,
    endsAt: appt.ends_at,
    treatmentName: treatment?.name,
    businessName: bizName,
    location: biz?.address || null,
    manageUrl,
    // Bumped when the appointment moves, so a reschedule updates the event in
    // her calendar instead of leaving the old time sitting there beside it.
    sequence: appt.reschedule_count || 0,
  };
  const ics = appointmentIcs(icsPayload);
  const gcalUrl = googleCalendarUrl(icsPayload);
  // ONE link that does both. It lands on a page that offers Apple Calendar,
  // Google Calendar and "change or cancel", so a text message does not have to
  // carry two urls — and, crucially, it is an HTML page rather than a file, so
  // it still renders when WhatsApp opens it in its own webview.
  const apiBase = apiPublicBase();
  const calendarUrl = (appt.management_token && biz?.booking_slug && apiBase)
    ? `${apiBase}/api/booking/${biz.booking_slug}/manage/${appt.management_token}/calendar`
    : null;

  // Receipt line: exactly what was paid and what remains, stated on every
  // confirmation. Clients kept thinking the deposit was the full amount (or
  // the other way round), so the confirmation now says it in one plain line.
  // The figure comes from the logged transaction, which is what the card
  // statement shows. It is never recomputed from the treatment price, so the
  // two can never disagree. Historic bookings may have no transaction row
  // (the webhook gap), so the appointment's own deposit fields are the
  // fallback evidence.
  let receiptLine = '';
  try {
    const { data: txRows, error: txErr } = await supabase
      .from('transactions')
      .select('amount_cents, type')
      .eq('appointment_id', appointmentId)
      .eq('status', 'completed')
      .in('type', ['deposit', 'full_payment'])
      .limit(1);
    if (txErr) logger.warn({ err: txErr, appointmentId }, 'Receipt line: transaction lookup failed');
    const upfrontTx = (txRows || [])[0] || null;
    const paidEvidenced = !!(
      upfrontTx ||
      appt.deposit_paid ||
      (appt.stripe_payment_intent_id && appt.deposit_status === 'paid')
    );
    if (paidEvidenced) {
      const paidCents = upfrontTx?.amount_cents ?? appt.deposit_amount_cents ?? appt.deposit_cents ?? 0;
      const paidInFull = appt.payment_type === 'full' || upfrontTx?.type === 'full_payment';
      if (paidInFull && paidCents > 0) {
        receiptLine = `Paid in full: £${(paidCents / 100).toFixed(2)}.`;
      } else if (paidCents > 0) {
        // Add-ons are charged in full alongside the deposit, so the balance
        // is price plus add-ons minus what was charged (never below zero).
        const { data: aoRows, error: aoErr } = await supabase
          .from('appointment_add_ons')
          .select('price_cents')
          .eq('appointment_id', appointmentId);
        if (aoErr) logger.warn({ err: aoErr, appointmentId }, 'Receipt line: add-on lookup failed');
        const addOnCents = (aoRows || []).reduce((sum, r) => sum + (r.price_cents || 0), 0);
        const remainingCents = Math.max(0, (appt.price_cents || 0) + addOnCents - paidCents);
        receiptLine = remainingCents > 0
          ? `Deposit paid: £${(paidCents / 100).toFixed(2)}. Remaining £${(remainingCents / 100).toFixed(2)} due on the day.`
          : `Deposit paid: £${(paidCents / 100).toFixed(2)}.`;
      }
    }
  } catch (err) {
    // The receipt is a clarity bonus; a failure here must never block the confirmation itself.
    logger.warn({ err, appointmentId }, 'Receipt line build failed (non-fatal)');
  }

  // Give the client both destinations at confirmation, while changes are
  // still within the salon's notice period. A calendar invitation alone did
  // not make the management link discoverable until the 24-hour reminder.
  const linkLine = `${manageUrl ? ` Manage your booking, patch test and consultation: ${manageUrl}` : ''}${calendarUrl ? ` Add it to your calendar: ${calendarUrl}` : ''}`;
  const textMsg = `Hi ${client.first_name}, your ${treatment.name} with ${bizName} is confirmed for ${shortDate} at ${timeStr}.${receiptLine ? ` ${receiptLine}` : ''}${linkLine}`;

  // SMS/WhatsApp — only if beautician has opted in
  {   // unconditional: see the note at the top of this function
    const channel = prefs.channel || 'whatsapp';
    // A salon with no WhatsApp number (Meta or Twilio) goes straight to SMS
    // rather than attempting a channel it does not have on every send.
    // WhatsApp is still attempted first (sendWhatsApp answers null at once
    // for a salon with no number, and falls through to SMS below), because
    // the Twilio and Meta setups store their numbers in different columns and
    // the send itself is the one place that knows all of them.
    const hasWhatsApp = !!(biz?.whatsapp_phone_id || biz?.twilio_wa_sender);
    if (channel === 'whatsapp' && client.phone) {
      const waResult = await sendWhatsApp({ to: client.phone, templateName: 'booking_confirmation_v2', templateParams: [client.first_name, shortDate, timeStr], beauticianId: appt.beautician_id });
      if (waResult) channels.push('whatsapp');
      // A second, short message carrying the calendar link.
      //
      // It has to be separate. booking_confirmation_v2 is an APPROVED Meta
      // template with three fixed parameters and no url button, and its body
      // cannot be changed from here — that is a template edit and a
      // resubmission in the Meta dashboard. generic_message_v2 is the only
      // template with a free-text body, which is why every other link in this
      // app travels in one.
      //
      // Marked transactional: a client's own booking link is a service
      // message, not marketing, and without this the PECR quiet-hours gate
      // silently binned it after 21:00 — which is precisely when somebody
      // books an evening appointment.
      //
      // IT MUST NOT BE GATED ON THE NICE-TO-HAVE ONE. This said
      // `if (waResult && calendarUrl)`, and calendarUrl needs PUBLIC_API_URL,
      // which is not set. So on WhatsApp — the default channel, so nearly
      // every client — the second message never went at all and the client
      // got the approved template on its own, which carries no link.
      //
      // On 21 August Lucy Walker asked to add a lash lift to her booking.
      // Ellie replied "You should be able to add and adjust your booking. Did
      // you receive a link at all?" and Lucy said "No I didn't :/". She was
      // right: her confirmation had no link in it, and neither did anyone
      // else's on WhatsApp. Meanwhile the SMS path, which almost nobody is on,
      // had been carrying the manage link the whole time.
      //
      // So: prefer the calendar page, fall back to the manage page, and only
      // send nothing if there is genuinely nothing to send. An unset
      // environment variable may cost a nicety. It may not cost the link.
      //
      // AND ITS RESULT IS READ. That send was `await sendWhatsApp(...)` with
      // nothing on the left of it, so a template Meta has been refusing for a
      // fortnight looked exactly like a template Meta was accepting. See
      // sendBookingLink above: WhatsApp first, SMS with the same link if that
      // fails, and a loud, findable record if neither works.
      const waLink = calendarUrl || manageUrl;
      if (waResult && waLink) {
        linkOutcome = await sendBookingLink({
          beauticianId: appt.beautician_id,
          clientId: appt.client_id,
          appointmentId,
          firstName: client.first_name,
          phone: client.phone,
          bizName,
          url: waLink,
          isCalendarLink: !!calendarUrl,
          manageUrl,
          calendarUrl,
        });
        // A text really was sent to her, so say so. `channels` is what the
        // caller reports and what the app shows; leaving the SMS out of it
        // would be the same species of untruth as the unread return value.
        if (linkOutcome.delivered && !channels.includes(linkOutcome.delivered)) {
          channels.push(linkOutcome.delivered);
        }
      }
      // Fall through to SMS if WhatsApp not available
      if (!waResult && client.phone && serviceSmsConfigured()) {
        if (await sendSMS({ to: client.phone, body: textMsg, beauticianId: appt.beautician_id, messageType: 'booking_confirmation' })) channels.push('sms');
      }
    } else if ((channel === 'sms' || !hasWhatsApp) && client.phone) {
      if (await sendSMS({ to: client.phone, body: textMsg, beauticianId: appt.beautician_id, messageType: 'booking_confirmation' })) channels.push('sms');
    }
  }

  // Email carries the calendar invite as an attachment, so switching it off
  // takes the one-tap add with it. Unconditional for the same reason as above.
  if (client.email) {
    const accent = biz.brand_color || '#C4A882';
    // The row shows the receipt line built above (actual charge, not the
    // configured deposit), so the email can never claim a deposit that was
    // not paid, and a full payment reads as paid in full.
    const receiptRow = receiptLine
      ? `<tr><td style="padding:14px 20px">
            <div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#b3a890">Payment</div>
            <div style="font-size:16px;color:#2d2a26;font-weight:600;margin-top:3px">${receiptLine.replace(/£/g, '&pound;')}</div>
          </td></tr>`
      : '';
    const html = emailTemplate({
      bizName,
      brandColor: accent,
      tagline: biz.tagline,
      logoUrl: biz.logo_url,
      signOff: prefs.email_sign_off,
      content: `
        <div style="padding:30px 32px 4px;text-align:center">
          <div style="font-size:30px;line-height:1;margin-bottom:10px">&#9989;</div>
          <div style="font-family:Georgia,'Times New Roman',serif;font-size:22px;color:#2d2a26;margin-bottom:6px">You're booked in, ${client.first_name}</div>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#7a716a">Can't wait to see you. Here are your details.</p>
        </div>
        <div style="padding:22px 32px 6px">
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #efe7da;border-radius:14px">
            <tr><td style="padding:14px 20px;border-bottom:1px solid #f4eee4">
              <div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#b3a890">Treatment</div>
              <div style="font-size:16px;color:#2d2a26;font-weight:600;margin-top:3px">${treatment.name}</div>
            </td></tr>
            <tr><td style="padding:14px 20px;border-bottom:1px solid #f4eee4">
              <div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#b3a890">When</div>
              <div style="font-size:16px;color:#2d2a26;font-weight:600;margin-top:3px">${dateStr} &middot; ${timeStr}</div>
            </td></tr>
            <tr><td style="padding:14px 20px;${receiptRow ? 'border-bottom:1px solid #f4eee4' : ''}">
              <div style="font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#b3a890">Duration</div>
              <div style="font-size:16px;color:#2d2a26;font-weight:600;margin-top:3px">${treatment.duration_minutes} minutes</div>
            </td></tr>
            ${receiptRow}
          </table>
        </div>
        <div style="padding:18px 32px 4px;text-align:center">
          <a href="${calendarUrl || gcalUrl}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:13px 30px;border-radius:999px;letter-spacing:0.2px">Add to my calendar</a>
        </div>
        <div style="padding:8px 32px 0;text-align:center">
          <p style="margin:0;font-size:12px;line-height:1.6;color:#9c9388">On an iPhone, tap the <strong>booking.ics</strong> file attached to this email and it will drop straight into your calendar with a reminder.</p>
        </div>
        ${manageUrl ? `<div style="padding:14px 32px 4px;text-align:center">
          <a href="${manageUrl}" style="display:inline-block;color:${accent};text-decoration:underline;font-size:13px;font-weight:600">Manage booking &amp; preparation</a>
        </div>` : ''}
        <div style="padding:14px 32px 28px;text-align:center">
          <p style="margin:0;font-size:13px;line-height:1.6;color:#9c9388">Need to change something? Just reply to this email and ${biz.first_name || bizName} will sort it.</p>
        </div>
      `,
    });

    const emailResult = await sendEmail({
      salon: { ...biz, id: appt.beautician_id },
      to: client.email,
      subject: `Confirmed: ${treatment.name}, ${shortDate} at ${timeStr}`,
      text: textMsg,
      html,
      // The whole point of this change. iOS Mail and Gmail both surface an
      // .ics attachment as a one-tap "add to calendar" banner, so the booking
      // ends up where she was going to look for it anyway — instead of being
      // a text message she has to go and search her inbox for.
      attachments: [{ filename: 'booking.ics', content: ics, contentType: 'text/calendar; charset=utf-8; method=PUBLISH' }],
      // The copy above invites her to reply. Make the reply land with the
      // salon rather than with Florrie's noreply mailbox.
      replyTo: biz?.email,
    });
    // Provider acceptance is required before recording an outbound email.
    // sendEmail returns null for both missing configuration and failed sends.
    if (emailResult?.id) {
      channels.push('email');
      logOutboundToThread({ beauticianId: appt.beautician_id, clientId: appt.client_id, channel: 'email', body: textMsg });
    }
  }

  // Only stamp it if something actually left. The timestamp is shown on the
  // appointment as dispute evidence — "we confirmed this with you at 14:02" —
  // so stamping it after every branch declined turns the record into a lie.
  if (!channels.length) return { sent: false, channels, reason: 'all_channels_disabled' };

  try {
    await supabase
      .from('appointments')
      .update({ confirmation_sent_at: new Date().toISOString() })
      .eq('id', appointmentId);
  } catch (err) {
    logger.warn({ err, appointmentId }, 'Could not stamp confirmation_sent_at');
  }
  // `link` says whether she can actually act on this booking. null means the
  // WhatsApp path never ran (SMS or email only), where the link is already in
  // the body of the message she got.
  return {
    sent: true,
    channels,
    link: linkOutcome ? { channel: linkOutcome.delivered, reason: linkOutcome.reason } : null,
  };
}

/**
 * Send a 24-hour reminder.
 * Email sends by default unless explicitly disabled.
 */
export async function notifyReminder24h(appointmentId) {
  const { data: appt } = await supabase
    .from('appointments')
    .select('*, clients(first_name, phone, email, marketing_consent, marketing_opted_out_at, messaging_autonomy), treatments(name, duration_minutes), beauticians(business_name, first_name, email, whatsapp_phone_id, twilio_wa_sender, client_reminder_prefs, timezone, brand_color, logo_url, tagline, booking_slug)')
    .eq('id', appointmentId)
    .single();

  if (!appt || appt.status !== 'confirmed' || !appt.clients) return;

  const client = appt.clients;
  const treatment = await wholeTreatment(appt);
  const biz = appt.beauticians;
  const prefs = biz?.client_reminder_prefs || {};
  // The reminder used to say "Reply here if you need to change anything" and
  // carry no link. For a salon with no WhatsApp the text leaves from the
  // shared long code, and a reply to that reaches nobody. The link is the
  // thing that actually lets her change it, so the reminder carries it, and
  // only invites a reply on a number that can take one.
  const reminderManageUrl = (appt.management_token && biz?.booking_slug)
    ? `${frontendBase()}/book/${biz.booking_slug}/manage/${appt.management_token}`
    : null;
  // Master pause — when on, nothing automated goes out on the beautician's behalf.
  // ALWAYS SENDS, for the reason written out in full in notifyBookingConfirmed
  // above: a reminder is the client's own booking admin, not Florrie speaking
  // on Ellie's behalf, and the pause switch that used to stop it never stopped
  // the thing Ellie was actually trying to stop.

  // Idempotency: one reminder per appointment, ever. The reminder job runs hourly
  // AND on every startup, with a 1-hour window — so each deploy re-ran it and the
  // same client got the reminder several times. Claim the appointment by INSERTING
  // the ai_actions marker FIRST. A partial UNIQUE index (migration 065) is the real
  // guard: a concurrent/duplicate run hits a unique violation (23505), which we treat
  // as "already reminded" and bail out before sending. Insert-first beats the old
  // check-then-insert race where two overlapping runs could both pass the count check.
  //
  // CLAIMED AS 'pending', NOT 'success', AND THIS IS THE SECOND HALF OF THE FIX.
  // The row has to be written before the send, for the race above. But it used
  // to be written saying the send had already succeeded, and nothing ever went
  // back to correct it. So on 27 August 2026, when the reminder was found to
  // have been rejected by Meta for parameter count since the day it was
  // written, every one of those failures had left a row reading "Sent Sophie's
  // 24-hour reminder". The audit trail did not merely miss the outage, it
  // asserted the opposite of it, to the one person who could have noticed.
  //
  // 'pending' claims the appointment just as well, because the unique index
  // does not read this column. What actually happened is written below, once
  // it is known.
  const clientName = appt.clients?.first_name || 'the client';
  const { data: marker, error: markerError } = await supabase.from('ai_actions').insert({
    beautician_id: appt.beautician_id,
    action_type: 'appointment_reminder',
    digital_employee: 'calendar',
    outcome: 'pending',
    summary: `Sending ${clientName}'s 24-hour reminder`,
    client_id: appt.client_id,
    appointment_id: appointmentId,
  }).select('id').maybeSingle();
  if (markerError) {
    // 23505 = unique violation → another run already claimed this reminder. Skip silently.
    if (markerError.code === '23505') return;
    // Any other insert failure: log and bail rather than risk an unguarded duplicate send.
    logger.warn({ err: markerError, appointmentId }, 'Could not record reminder marker (skipping send)');
    return;
  }

  const bizName = biz?.business_name || biz?.first_name;
  // timeZone UTC: wall time lives in the UTC slot (see confirmation above)
  const timeStr = new Date(appt.starts_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  const dateStr = new Date(appt.starts_at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

  // Patch tests carry no treatment_id, so treatment is null here. Before this
  // guard the reminder CRASHED on treatment.name, and it crashed AFTER the
  // idempotency marker was written, so the one reminder the client would ever
  // get was burned silently. Patch-test clients heard nothing at all.
  const treatmentName = treatment?.name || 'patch test';

  const changeLine = reminderManageUrl
    ? ` View your booking and preparation: ${reminderManageUrl}`
    : '';
  const textMsg = `Hi ${client.first_name}, just a reminder your ${treatmentName} with ${bizName} is on ${dateStr} at ${timeStr}.${changeLine} See you then!`;

  // What actually reached her, filled in as each channel answers, and written
  // back to the claimed row at the end. `delivered` staying empty is the whole
  // point of this: it is the state that used to be indistinguishable from a
  // successful reminder.
  const delivered = [];
  let failure = null;
  let reminderSuppressed = false;

  try {
    // Each channel fails independently; a WhatsApp error cannot skip SMS or email.
    try {
      const channel = prefs.channel || 'whatsapp';
      if (client.phone && ['whatsapp', 'sms'].includes(channel)) {
        const phone = await sendTrackedReminder({ appointment: appt,
          client: { ...client, id: appt.client_id }, body: textMsg,
          messageType: 'appointment_reminder', sendSms: sendSMS,
          sendWhatsApp: channel === 'whatsapp' ? () => sendWhatsApp({
            to: client.phone, templateName: 'reminder_24h_v2',
            templateParams: [client.first_name, timeStr], templateExtras: { treatment: treatmentName },
            beauticianId: appt.beautician_id, clientId: appt.client_id, deliveryTracking: true,
          }) : null,
        });
        if (phone) delivered.push(phone.channel);
      }
    } catch (err) {
      reminderSuppressed = isReminderSuppressed(err);
      failure = 'Phone reminder could not be confirmed';
      if (!reminderSuppressed) logger.warn({ appointmentId, code: err.code }, failure);
    }

    // Email — always send unless explicitly disabled
    if (client.email && !reminderSuppressed && await canSendReminderEmail({
      appointment: appt, client: { ...client, id: appt.client_id }, messageType: 'appointment_reminder',
    })) {
      const html = emailTemplate({
        bizName,
        brandColor: biz.brand_color,
        tagline: biz.tagline,
        logoUrl: biz.logo_url,
        signOff: prefs.email_sign_off,
        content: `
        <h2 style="margin:0 0 8px;color:#2d2a26;font-size:18px;font-weight:600">Appointment Tomorrow</h2>
        <p style="margin:0 0 20px;color:#6b6560;font-size:14px">Hi ${client.first_name}, just a quick reminder about your appointment.</p>
        <table width="100%" cellpadding="0" cellspacing="0" style="background:#faf9f7;border-radius:8px;padding:20px">
          <tr><td>
            <p style="margin:0;color:#a09a93;font-size:12px;text-transform:uppercase;letter-spacing:0.5px">Treatment</p>
            <p style="margin:4px 0 16px;color:#2d2a26;font-size:16px;font-weight:600">${treatmentName}</p>
            <p style="margin:0;color:#a09a93;font-size:12px;text-transform:uppercase;letter-spacing:0.5px">When</p>
            <p style="margin:4px 0 16px;color:#2d2a26;font-size:16px;font-weight:600">${dateStr} at ${timeStr}</p>
            <p style="margin:0;color:#a09a93;font-size:12px;text-transform:uppercase;letter-spacing:0.5px">Duration</p>
            <p style="margin:4px 0 0;color:#2d2a26;font-size:16px;font-weight:600">${treatment?.duration_minutes || appt.duration_minutes || 30} minutes</p>
          </td></tr>
        </table>
        ${reminderManageUrl ? `<p style="margin:20px 0 0;font-size:14px"><a href="${reminderManageUrl}">View booking and preparation</a></p>` : ''}
        <p style="margin:20px 0 0;color:#6b6560;font-size:14px">If you can't make it, please let ${bizName} know as soon as possible.</p>
      `,
      });

      const email = await sendEmail({
        salon: { ...biz, id: appt.beautician_id },
        to: client.email,
        subject: `Reminder: ${treatmentName} tomorrow at ${timeStr}`,
        text: textMsg,
        html,
        idempotencyKey: `reminder-${marker.id}`,
        timeoutMs: 15000,
        // "Let ${bizName} know as soon as possible" is the last line of the
        // email; a reply has to reach the salon for that to be true.
        replyTo: biz?.email,
      });
      // Show the emailed reminder in the client's thread too, so the beautician
      // can see exactly what went out (email sends were previously invisible here).
      if (email) {
        await logOutboundToThread({ beauticianId: appt.beautician_id, clientId: appt.client_id, channel: 'email', body: textMsg });
        delivered.push('email');
      }
    }
  } catch (err) {
    failure = 'Email reminder could not be confirmed';
    logger.warn({ appointmentId, code: err.code }, failure);
  } finally {
    if (marker?.id) {
      const ok = delivered.length > 0;
      await supabase.from('ai_actions').update({
        // 'failed' and 'pending' are both legal here; the CHECK on this column
        // allows success, pending, failed and escalated, and nothing else.
        outcome: ok ? 'success' : 'failed',
        summary: ok
          ? `Sent ${clientName}'s 24-hour reminder by ${delivered.join(' and ')}`
          : `Could not send ${clientName}'s 24-hour reminder${failure ? `: ${failure}` : ', no channel accepted it'}`,
      }).eq('id', marker.id);
    }
  }
  return { sent: delivered.length > 0, channels: delivered };
}

export async function retryReminderSms(providerIds = null) {
  const result = await processReminderSmsFallbacks(sendSMS, providerIds);
  if (!providerIds) await checkSmsDeliveries();
  return result;
}

/**
 * Cron-compatible: find appointments 24h from now and send reminders.
 * Call this via Supabase Edge Function, external cron, or setInterval.
 */
export async function processReminders() {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const windowStart = new Date(in24h.getTime() - 30 * 60 * 1000); // 23.5h from now
  const windowEnd = new Date(in24h.getTime() + 30 * 60 * 1000);   // 24.5h from now

  const { data: appointments } = await supabase
    .from('appointments')
    .select('id, status')
    // Only confirmed bookings get a 24h reminder. A 'pending' unpaid-deposit
    // booking can still be auto-cancelled by the 15-minute cleanup, so reminding
    // about it is wrong.
    .eq('status', 'confirmed')
    .gte('starts_at', windowStart.toISOString())
    .lte('starts_at', windowEnd.toISOString());

  if (!appointments?.length) return { sent: 0 };

  let sent = 0;
  for (const appt of appointments) {
    try {
      const result = await notifyReminder24h(appt.id);
      if (result?.sent) sent++;
    } catch (err) {
      logger.error({ appointmentId: appt.id, err }, 'Reminder failed');
    }
  }

  return { sent, total: appointments.length };
}

/**
 * Send a message on the channel the client actually uses, mirroring the front
 * desk's escalation routing: Instagram for an IG regular, WhatsApp for a WA one,
 * SMS as the fallback. Returns { ok, channel } so callers can report what
 * happened. This is the SEND step only; consent, caps and the known-client hold
 * live in guardedSend and must wrap this, never the other way round.
 */
export async function sendOnPreferredChannel({ client, body, beautician, messageType = 'general' }) {
  // Ordered CASCADE, not a single pick. The old version tried exactly one
  // channel: if the client preferred WhatsApp and the send failed (dead
  // token, deregistered number, Meta hiccup) the message silently died even
  // when the client had a perfectly good phone number for SMS. Order is
  // preferred channel first, then cheapest to priciest: Instagram (free,
  // only inside its 24h reply window), WhatsApp (~2p), SMS (~4.5p) last.
  const order = [];
  const push = c => { if (c && !order.includes(c)) order.push(c); };
  push(client?.preferred_channel);
  push('instagram');
  push('whatsapp');
  push('sms');

  const attempts = [];

  for (const channel of order) {
    try {
      if (channel === 'instagram') {
        if (!client?.instagram_id || !beautician?.instagram_page_token) {
          attempts.push({ channel, skipped: 'not_connected' });
          continue;
        }
        // Instagram only allows replies within 24h of the client's last
        // inbound message. Outside that window, skip rather than 400.
        const { data: lastIn } = await supabase
          .from('messages')
          .select('created_at')
          .eq('client_id', client.id)
          .eq('channel', 'instagram')
          .eq('direction', 'inbound')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const windowOpen = lastIn?.created_at &&
          (Date.now() - new Date(lastIn.created_at).getTime()) < 24 * 60 * 60 * 1000;
        if (!windowOpen) {
          attempts.push({ channel, skipped: 'outside_24h_window' });
          continue;
        }
        const sent = await sendInstagramDM({
          recipientId: client.instagram_id,
          text: body,
          pageToken: beautician.instagram_page_token,
        });
        attempts.push({ channel, ok: !!sent });
        if (sent) return { ok: true, channel, attempts };
        // 31 August 2026, the night Instagram went live. This branch just
        // `continue`d, so an Instagram send that failed for a reachable client
        // (expired token, closed 24h window, Meta refusing the account) was
        // visible nowhere: not in the activity feed, not on her phone, not in
        // the thread. The WhatsApp branch below has logged its failovers since
        // June and there was never a reason for Instagram not to.
        logChannelFailover(beautician?.id, client, 'instagram', messageType).catch(() => {});
        continue;
      }

      if (channel === 'whatsapp') {
        if (!beautician?.whatsapp_phone_id || !client?.whatsapp_id) {
          attempts.push({ channel, skipped: 'not_connected' });
          continue;
        }
        const sent = await sendWhatsAppText({ to: client.whatsapp_id, body, beauticianId: beautician.id });
        attempts.push({ channel, ok: !!sent });
        if (sent) return { ok: true, channel, attempts };
        // WhatsApp failed for a reachable client: surface it instead of
        // failing silently, then fall through to SMS.
        logChannelFailover(beautician?.id, client, 'whatsapp', messageType).catch(() => {});
        continue;
      }

      if (channel === 'sms') {
        if (!client?.phone) {
          attempts.push({ channel, skipped: 'no_phone' });
          continue;
        }
        const sent = await sendSMS({ to: client.phone, body, beauticianId: beautician?.id, messageType });
        attempts.push({ channel, ok: !!sent });
        if (sent) return { ok: true, channel, attempts };
        continue;
      }

      attempts.push({ channel, skipped: 'unknown_channel' });
    } catch (err) {
      logger.error({ err, channel, clientId: client?.id }, 'sendOnPreferredChannel: channel attempt threw');
      attempts.push({ channel, ok: false, error: true });
    }
  }

  // Every channel refused. Until 31 August 2026 this was a logger.warn and
  // nothing else, so a message that reached the client on NO channel at all
  // looked, from inside the app, exactly like one that had been delivered. The
  // one case that most needs a human is the one that told nobody.
  logger.warn({ clientId: client?.id, attempts }, 'sendOnPreferredChannel: all channels exhausted');
  logChannelFailover(beautician?.id, client, order[0] || 'sms', messageType).catch(() => {});
  return { ok: false, channel: order[0] || 'sms', attempts };
}

/**
 * A reachable client's WhatsApp send failed and we fell back. Log it as an
 * ai_action so the failure is visible in the activity feed rather than
 * buried in server logs. No schema changes: ai_actions already exists.
 */
async function logChannelFailover(beauticianId, client, failedChannel, messageType) {
  if (!beauticianId) return;
  try {
    await supabase.from('ai_actions').insert({
      beautician_id: beauticianId,
      action_type: 'channel_failover',
      digital_employee: 'front_desk',
      summary: `${failedChannel} send failed for ${client?.first_name || 'a client'}, fell back to the next channel`,
      details: { client_id: client?.id, failed_channel: failedChannel, message_type: messageType },
      client_id: client?.id || null,
      confidence: 1.0,
      autonomous: true,
      outcome: 'success',
    });
  } catch (err) {
    logger.warn({ err }, 'channel failover log failed (non-fatal)');
  }
}


// Called only with a server-retrieved or signed Stripe session, after the diary
// transition. Instagram-only clients have no destination in the SMS/email path.
export async function confirmInstagramCheckout(session) {
  const meta = session?.metadata;
  if (!meta?.instagram_booking || session.mode !== 'payment' || session.payment_status !== 'paid'
    || session.currency !== 'gbp' || meta.payment_type !== 'deposit') return;
  const { appointment_id: appointmentId, beautician_id: salon, client_id: clientId } = meta;
  const { data: a, error } = await supabase.from('appointments')
    .select('id, starts_at, status, booked_via, deposit_paid, deposit_cents, management_token, duration_minutes, extra_treatment_ids, treatments(name), clients(first_name,instagram_id,blocked_at,marketing_consent,marketing_opted_out_at,messaging_autonomy), beauticians(booking_slug,instagram_page_token)')
    .eq('id', appointmentId).eq('beautician_id', salon).eq('client_id', clientId).maybeSingle();
  if (error) throw error;
  const client = a?.clients;
  const biz = a?.beauticians;
  if (a?.status !== 'confirmed' || a.booked_via !== 'ai_front_desk' || !a.deposit_paid
    || !(a.deposit_cents > 0) || a.deposit_cents !== session.amount_total || !a.management_token
    || !biz?.booking_slug || client?.blocked_at
    || instagramBookingKey(salon, clientId, client?.instagram_id) !== meta.instagram_booking) return;

  const { data: inbound, error: readError } = await supabase.from('messages').select('created_at')
    .eq('beautician_id', salon).eq('client_id', clientId).eq('channel', 'instagram')
    .eq('direction', 'inbound').order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (readError) throw readError;
  const age = Date.now() - Date.parse(inbound?.created_at);
  const canReply = age >= 0 && age < 86400000 && !!biz.instagram_page_token;
  const treatment = await wholeTreatment(a);
  const when = new Date(a.starts_at).toLocaleString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  });
  const path = '/' + biz.booking_slug + '/manage/' + a.management_token;
  const calendar = apiPublicBase();
  const content = [
    `You're booked for ${treatment?.name || 'your appointment'} on ${when}. Your £${(a.deposit_cents / 100).toFixed(2)} deposit is paid.`,
    'Manage your booking\n' + frontendBase() + '/book' + path,
    calendar && 'Add to calendar\n' + calendar + '/api/booking' + path + '/calendar',
  ].filter(Boolean).join('\n\n');

  const id = receiptMessageId(appointmentId);
  const { error: claim } = await supabase.from('messages').insert({
    id, beautician_id: salon, client_id: clientId, channel: 'instagram', direction: 'outbound',
    content, send_status: 'pending', digital_employee: 'calendar', ...authorship('system'),
  });
  if (claim?.code === '23505') return;
  if (claim) throw claim;
  const receipt = canReply && await sendInstagramDM({
    recipientId: client.instagram_id, text: content, pageToken: biz.instagram_page_token, singleAttempt: true,
  });
  const sent = !!receipt?.message_id;
  const { error: saved } = await supabase.from('messages').update(sent
    ? { send_status: 'sent', external_message_id: receipt.message_id }
    : { send_status: 'failed', escalated: true, escalated_reason: 'instagram_booking_confirmation_failed' })
    .eq('id', id).eq('beautician_id', salon);
  if (saved) throw saved;
  if (!sent) {
    const { pushEscalation } = await import('./push-notifications.js');
    await pushEscalation(salon, client.first_name || 'Booking', 'Deposit paid. Please check the Instagram confirmation.');
    return;
  }
  const { error: stamp } = await supabase.from('appointments')
    .update({ confirmation_sent_at: new Date().toISOString() })
    .eq('id', appointmentId).eq('beautician_id', salon).is('confirmation_sent_at', null);
  if (stamp) throw stamp;
}
