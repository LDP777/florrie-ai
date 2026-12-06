import { reminderReport } from '../services/reminder-report.js';
import { Router } from 'express';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import {
  processReminders, sendSMS, sendEmail,
  readSmsRouting, smsSchema, splitLegacySmsOriginator,
  toInboundNumber, SHARED_SMS_NUMBERS,
} from '../services/notifications.js';
import { getSMSUsage } from '../services/sms-metering.js';
import logger from '../lib/logger.js';
import { authorship } from '../lib/authorship.js';
import { requireCronKey } from '../middleware/security.js';
import rateLimit from 'express-rate-limit';
import { smsProviderReadiness } from '../lib/channel-rollout.js';
import { readSmsDelivery } from '../services/sms-deliveries.js';
import { smsWorksTrialAllowed } from '../services/sms-works.js';

const router = Router();

/**
 * POST /api/notifications/process-reminders
 * Trigger the 24h reminder cron job.
 * Called by: Supabase Edge Function, external cron, or admin endpoint.
 * Protected by a simple API key (not user auth).
 *
 * requireCronKey fails CLOSED. The inline check it replaced was
 * `cronKey !== process.env.CRON_SECRET`, and with CRON_SECRET unset on the
 * server that is `undefined !== undefined`, so a request with no header at all
 * ran the reminder pass for every tenant. Anyone who knew the path could burn
 * the SMS allowance and re-text clients on demand.
 */
router.post('/process-reminders', requireCronKey, async (req, res) => {
  try {
    const result = await processReminders();
    res.json({ success: true, ...result });
  } catch (err) {
    logger.error({ err }, 'Reminder processing error');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/notifications/send-reminder
 * Generic reminder endpoint — used by Consultations (appointment reminders),
 * PatchTests (patch test reminders), and any future reminder types.
 * Looks up the salon-owned client by ID and sends via SMS or email.
 * Body: { type, client_id, message? }
 */
router.post('/send-reminder', requireAuth, async (req, res) => {
  try {
    const { type, client_id, message } = req.body;
    if (!type || !client_id) return res.status(400).json({ error: 'type and client_id are required' });
    const { data: client, error: clientError } = await supabase.from('clients')
      .select('id, phone, email, first_name').eq('id', client_id)
      .eq('beautician_id', req.beautician.id).maybeSingle();
    if (clientError) {
      logger.error({ err: clientError }, 'Could not resolve reminder recipient');
      return res.status(503).json({ error: 'Could not check the client. Try again.' });
    }
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Build a default message if none provided
    const body = message || `Hi${client?.first_name ? ` ${client.first_name}` : ''}, this is a reminder from your beautician. Please get in touch to book in!`;

    // Each accepted reminder gets one thread record. A logging failure cannot
    // turn an accepted send into a retry that would message the client twice.
    async function logReminder(channel) {
      try {
        const { error } = await supabase.from('messages').insert({
          beautician_id: req.beautician.id,
          client_id: client.id,
          direction: 'outbound',
          channel,
          content: body,
          ...authorship('template'),
        });
        if (error) logger.warn({ err: error, clientId: client.id }, 'Reminder sent but not logged to the thread');
      } catch (err) {
        logger.warn({ err, clientId: client.id }, 'Reminder sent but not logged to the thread');
      }
    }

    if (client.phone) {
      const result = await sendSMS({ to: client.phone, body, beauticianId: req.beautician.id, clientId: client.id, skipThreadLog: true });
      if (!result) return res.status(502).json({ success: false, error: 'The SMS provider did not accept the reminder. Try again.' });
      await logReminder('sms');
      return res.json({ success: true, channel: 'sms' });
    }
    if (client.email) {
      const result = await sendEmail({ to: client.email, subject: 'Reminder from your beautician', text: body });
      if (!result) return res.status(502).json({ success: false, error: 'The email provider did not accept the reminder. Try again.' });
      await logReminder('email');
      return res.json({ success: true, channel: 'email' });
    }

    return res.status(422).json({ success: false, error: 'This client has no phone number or email address. Add one to their profile before sending a reminder.' });
  } catch (err) {
    logger.error({ err }, 'Unexpected error sending reminder');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/notifications/send-sms
 * Send a manual SMS to a client. Used by campaign and rebook features.
 */
router.post('/send-sms', requireAuth, async (req, res) => {
  try {
    const { client_id, message } = req.body;

    if (!client_id || !message) {
      return res.status(400).json({ error: 'client_id and message required' });
    }

    // Get client phone
    const { data: client, error: clientError } = await supabase
      .from('clients')
      .select('phone, first_name')
      .eq('id', client_id)
      .eq('beautician_id', req.beautician.id)
      .single();

    if (clientError) {
      logger.error({ err: clientError }, 'Failed to fetch client for SMS');
      return res.status(500).json({ error: 'Something went wrong' });
    }

    if (!client?.phone) {
      return res.status(400).json({ error: 'Client has no phone number' });
    }

    const result = await sendSMS({ to: client.phone, body: message, beauticianId: req.beautician.id });

    // Log the message
    const { error: logError } = await supabase.from('messages').insert({
      beautician_id: req.beautician.id,
      client_id,
      direction: 'outbound',
      channel: 'sms',
      content: message,
      // She typed this into the app and pressed send. Training data.
      ...authorship('human'),
    });

    if (logError) {
      logger.warn({ err: logError }, 'Failed to log SMS message');
    }

    res.json({ success: !!result, sid: result?.sid, usageInfo: result?.usageInfo });
  } catch (err) {
    logger.error({ err }, 'Unexpected error sending SMS');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/notifications/send-email
 * Send a manual email to a client.
 */
router.post('/send-email', requireAuth, async (req, res) => {
  try {
    const { client_id, subject, html, text } = req.body;

    if (!client_id || !subject) {
      return res.status(400).json({ error: 'client_id and subject required' });
    }

    const { data: client, error: clientError } = await supabase
      .from('clients')
      .select('email, first_name')
      .eq('id', client_id)
      .eq('beautician_id', req.beautician.id)
      .single();

    if (clientError) {
      logger.error({ err: clientError }, 'Failed to fetch client for email');
      return res.status(500).json({ error: 'Something went wrong' });
    }

    if (!client?.email) {
      return res.status(400).json({ error: 'Client has no email' });
    }

    const result = await sendEmail({ to: client.email, subject, html, text });

    const { error: logError } = await supabase.from('messages').insert({
      beautician_id: req.beautician.id,
      client_id,
      direction: 'outbound',
      channel: 'email',
      content: text || subject,
      // Hers, but email is a different register from a text: lib/idiolect.js
      // measures length and sign off across everything she writes, so this is
      // recorded honestly and the channel mix is a known limitation.
      ...authorship('human'),
    });

    if (logError) {
      logger.warn({ err: logError }, 'Failed to log email message');
    }

    res.json({ success: !!result });
  } catch (err) {
    logger.error({ err }, 'Unexpected error sending email');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * GET /api/notifications/preferences
 * Get the beautician's notification preferences.
 */
router.get('/preferences', requireAuth, (req, res) => {
  res.json({
    notification_prefs: req.beautician.notification_prefs || {},
    client_reminder_prefs: req.beautician.client_reminder_prefs || {},
  });
});

/**
 * PATCH /api/notifications/preferences
 * Update notification preferences.
 */
router.patch('/preferences', requireAuth, async (req, res) => {
  const updates = {};
  if (req.body.notification_prefs) updates.notification_prefs = req.body.notification_prefs;
  if (req.body.client_reminder_prefs) updates.client_reminder_prefs = req.body.client_reminder_prefs;

  const { data, error } = await supabase
    .from('beauticians')
    .update(updates)
    .eq('id', req.beautician.id)
    .select('notification_prefs, client_reminder_prefs')
    .single();

  if (error) {
    logger.error({ err: error }, 'Failed to update notification preferences');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.json(data);
});

/**
 * GET /api/sms/usage
 * Get current week's SMS usage stats for the authenticated beautician.
 */
router.get('/sms/usage', requireAuth, async (req, res) => {
  try {
    const usage = await getSMSUsage(req.beautician.id);
    if (!usage) {
      return res.status(500).json({ error: 'Failed to fetch SMS usage' });
    }
    res.json(usage);
  } catch (err) {
    logger.error({ err }, 'SMS usage fetch error');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Operator-only inventory. A valid sending key may lack permission to list
// workspaces; neither this inventory nor a Live channel proves delivery.
router.get('/sms/bird-debug', requireCronKey, async (req, res) => {
  const key = process.env.BIRD_API_KEY;
  if (!key) {
    return res.status(503).json({
      error: 'BIRD_API_KEY is not set, so there is nothing to ask Bird with.',
      set_these: ['BIRD_API_KEY', 'BIRD_WORKSPACE_ID', 'BIRD_SMS_CHANNEL_ID'],
    });
  }

  const base = process.env.BIRD_API_BASE || 'https://api.bird.com';
  const headers = { Authorization: `AccessKey ${key}`, 'Content-Type': 'application/json' };
  const out = {
    already_set: {
      BIRD_API_KEY: true,
      BIRD_WORKSPACE_ID: !!process.env.BIRD_WORKSPACE_ID,
      BIRD_SMS_CHANNEL_ID: !!process.env.BIRD_SMS_CHANNEL_ID,
    },
    workspaces: [],
    sms_channels: [],
    errors: [],
  };

  try {
    const wr = await fetch(`${base}/workspaces`, { headers, signal: AbortSignal.timeout(5000) });
    const wj = await wr.json().catch(() => ({}));
    if (!wr.ok) {
      out.errors.push({ step: 'list workspaces', status: wr.status, detail: wj?.message || wj?.error || null });
      return res.json(out);
    }
    const workspaces = Array.isArray(wj?.results) ? wj.results : (Array.isArray(wj) ? wj : []);
    out.workspaces = workspaces.map(w => ({ id: w.id, name: w.name || null }));

    // Channels are per workspace, and the SMS one is what sendSMS puts in the
    // url. Listed with their platform so the right one is obvious rather than
    // guessed: a WhatsApp channel id in BIRD_SMS_CHANNEL_ID would fail in a way
    // that looks exactly like this bug.
    for (const w of out.workspaces) {
      const cr = await fetch(`${base}/workspaces/${w.id}/channels`, { headers, signal: AbortSignal.timeout(5000) });
      const cj = await cr.json().catch(() => ({}));
      if (!cr.ok) {
        out.errors.push({ step: `list channels for ${w.id}`, status: cr.status, detail: cj?.message || null });
        continue;
      }
      const channels = Array.isArray(cj?.results) ? cj.results : (Array.isArray(cj) ? cj : []);
      for (const c of channels) {
        out.sms_channels.push({
          workspace_id: w.id,
          channel_id: c.id,
          name: c.name || null,
          platform: c.platform || c.channelType || null,
          status: c.status || null,
          // The number or sender this channel presents as, which is what a
          // client sees. Not a secret; it is printed on every text.
          identifier: c.connectorAttributes?.phoneNumber || c.identifier || null,
        });
      }
    }

    out.next_step = out.sms_channels.length
      ? 'Verify the selected SMS channel, sender registration and a handset delivery receipt before enabling new salons.'
      : 'Bird answered but this key can see no channels. Either the key belongs to a workspace with no sms channel bought, or it lacks channel scope.';
  } catch (err) {
    logger.error({ err }, 'bird-debug failed');
    out.errors.push({ step: 'unhandled', detail: err.message });
  }

  return res.json(out);
});

router.get('/sms/reminders', requireAuth, async (req, res) => {
  res.set('Cache-Control','private, no-store');
  try {
    res.json({ reminders: await reminderReport(supabase, req.beautician.id, new Date(), req.beautician.timezone || undefined) });
  } catch (error) {
    logger.warn({ code:error?.code }, 'reminder report unavailable');
    res.status(503).json({error:'Couldn’t check reminder delivery. Please try again.'});
  }
});

router.get('/sms/config', requireAuth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('beauticians')
      .select('sms_originator, sms_enabled, client_reminder_prefs')
      .eq('id', req.beautician.id)
      .maybeSingle();

    if (error) {
      logger.error({ err: error }, 'Failed to fetch SMS config');
      return res.status(500).json({ error: 'Something went wrong' });
    }

    const routing = await readSmsRouting(req.beautician.id);

    const readiness = smsProviderReadiness(process.env, req.beautician.id);

    // The display sender: the brand name that appears in copy. It is NOT what
    // Bird puts in the From field (that is the channel), and it is no longer
    // what inbound routes on.
    const displayName = routing.senderName || process.env.BIRD_ORIGINATOR || 'Florrie';
    const displaySource = routing.senderName
      ? 'beautician'
      : process.env.BIRD_ORIGINATOR ? 'platform' : 'default';

    res.json({
      // Kept under the old key: Settings, Messaging and Integrations all read
      // it as the sender name to show, and that is now all it means.
      sms_originator: displayName,
      sms_originator_source: displaySource,
      sms_channel_id: routing.channelId,
      sms_inbound_number: routing.inboundNumber,
      // The one thing the UI actually needs: can her clients reply to her?
      two_way: readiness.name !== 'smsworks' && !!routing.inboundNumber && !!routing.channelId,
      shared_sms_number: readiness.name === 'smsworks' ? null : SHARED_SMS_NUMBERS[0] || null,
      sender_type: readiness.name === 'smsworks' ? 'name' : 'number',
      schema_split: routing.split,
      sms_enabled: data?.sms_enabled || false,
      bird_configured: !!process.env.BIRD_API_KEY,
      provider: readiness,
      channel: data?.client_reminder_prefs?.channel || 'whatsapp',
    });
  } catch (err) {
    logger.error({ err }, 'SMS config fetch error');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/** Salon preferences only. Provider routes are assigned by Florrie, never
 * claimed by supplying a phone number or another salon's channel identifier. */
router.put('/sms/config', requireAuth, async (req, res) => {
  try {
    const { sms_originator, sms_inbound_number, sms_channel_id, sms_enabled, channel } = req.body;
    const { data: current, error: readError } = await supabase.from('beauticians')
      .select('sms_originator, sms_enabled, client_reminder_prefs').eq('id', req.beautician.id).maybeSingle();
    if (readError || !current) return res.status(503).json({ error: 'Could not read your SMS settings. Nothing was changed.' });
    const routing = await readSmsRouting(req.beautician.id);
    const unchangedRoute = (value, saved) => value === undefined || (value || null) === (saved || null);
    if (!unchangedRoute(sms_inbound_number, routing.inboundNumber) || !unchangedRoute(sms_channel_id, routing.channelId)) {
      return res.status(403).json({ error: 'Sending numbers are managed by Florrie. You do not need a provider account or channel ID.' });
    }
    const updates = {};
    if (sms_originator !== undefined) {
      if (typeof sms_originator !== 'string' || !sms_originator.trim() || sms_originator.trim().length > 50 || /[\r\n\x00-\x1f]/.test(sms_originator)) {
        return res.status(400).json({ error: 'Use a business name of 1 to 50 characters.' });
      }
      const parts = splitLegacySmsOriginator(sms_originator.trim());
      if (!parts.senderName || !/\p{L}/u.test(parts.senderName)) {
        return res.status(400).json({ error: 'Enter your business name, not a phone number or provider ID.' });
      }
      // An old installation may still hold a dedicated route in this column.
      // A cosmetic name change must never overwrite that route.
      const schema = await smsSchema();
      const legacy = splitLegacySmsOriginator(current.sms_originator);
      if ((!schema.channel && legacy.channelId) || (!schema.inbound && legacy.inboundNumber)) {
        return res.status(409).json({ error: 'Your existing sending number needs an update before its display name can change. Your messages are unchanged.' });
      }
      updates.sms_originator = parts.senderName;
    }
    if (sms_enabled !== undefined) {
      if (typeof sms_enabled !== 'boolean') return res.status(400).json({ error: 'SMS preference must be on or off.' });
      updates.sms_enabled = sms_enabled;
    }
    if (channel !== undefined && !['sms', 'whatsapp', 'email'].includes(channel)) {
      return res.status(400).json({ error: 'Choose SMS, WhatsApp or email for reminders.' });
    }
    const enabling = (sms_enabled === true && current.sms_enabled !== true)
      || (channel === 'sms' && current.client_reminder_prefs?.channel !== 'sms');
    const provider = smsProviderReadiness();
    if (enabling && !provider.available) return res.status(409).json({ error: provider.message, code: provider.status });
    if (channel !== undefined) updates.client_reminder_prefs = { ...(current.client_reminder_prefs || {}), channel };
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'Nothing to update' });
    const { error } = await supabase.from('beauticians').update(updates).eq('id', req.beautician.id);
    if (error) {
      logger.error({ err: error }, 'Failed to update SMS preferences');
      return res.status(500).json({ error: 'Could not confirm the save. Check your settings before trying again.' });
    }
    res.json({ success: true, ...updates });
  } catch (err) {
    logger.error({ err }, 'SMS preferences update error');
    res.status(500).json({ error: 'Could not confirm the save. Check your settings before trying again.' });
  }
});

const smsTestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 3, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => String(req.beautician.id),
  message: { error: 'You have sent three test requests this hour. Check your phone before trying again later.' },
});

/**
 * POST /api/sms/test
 * Send a test SMS to the beautician's own phone to verify Bird is working.
 * Body: { phone: string }
 */
router.post('/sms/test', requireAuth, smsTestLimiter, async (req, res) => {
  try {
    const { phone } = req.body;
    const recipient = typeof phone === 'string' && toInboundNumber(phone);
    if (!recipient) return res.status(400).json({ error: 'Enter a valid mobile number, including its country code.' });

    const provider = smsProviderReadiness(process.env, req.beautician.id);
    if (!provider.test_available) return res.status(409).json({ error: provider.message, code: provider.status });
    if (provider.name === 'smsworks' && !provider.available && !smsWorksTrialAllowed(req.beautician.id, recipient)) {
      return res.status(409).json({ error: 'During setup, texts can only go to Florrie’s approved test phone.' });
    }

    const result = await sendSMS({
      to: recipient,
      body: 'This is your Florrie SMS connection test. If you can read this on your phone, it arrived.',
      singleAttempt: true,
      messageType: 'connection_test',
      beauticianId: req.beautician.id,
    });

    if (!result) {
      return res.status(502).json({ error: 'We could not confirm whether the test was sent. Check your phone before trying again.' });
    }

    res.json({ success: true, status: result.status || 'accepted', messageId: result.id, deliveryId: result.deliveryId || null });
  } catch (err) {
    logger.error({ err }, 'SMS test error');
    if (err.safeSmsError && !err.deliveryUnknown) return res.status(422).json({ error: err.message });
    res.status(502).json({ error: 'We could not confirm whether the test was sent. Check your phone before trying again.' });
  }
});

const smsReceiptLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => String(req.beautician.id) });
router.get('/sms/delivery/:id', requireAuth, smsReceiptLimiter, async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) return res.status(404).json({ error: 'Text not found.' });
  try {
    const delivery = await readSmsDelivery(req.params.id, req.beautician.id);
    if (!delivery) return res.status(404).json({ error: 'Text not found.' });
    res.json(delivery);
  } catch { res.status(503).json({ error: 'Delivery could not be checked. Please check your phone before sending again.' }); }
});

export default router;

// touch: redeploy to refresh DB schema cache after sms_originator/sms_enabled column add (2026-06-02)
