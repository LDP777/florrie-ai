import { Router } from 'express';
import { opportunities } from '../lib/brief-opportunities.js';
import { createBriefActions } from '../services/brief-actions.js';
import { dailyDecisions, chooseOpenings } from '../lib/daily-decisions.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { supabase } from '../config.js';
import { paywall } from '../middleware/require-plan.js';
import { requireAuth } from '../middleware/auth.js';
import {
  currentGapCalendar,
  recentGapVisits,
  gapRequest,
  selectCurrentGaps,
  bookingStartRange,
  salonWallNow,
} from '../lib/gap-availability.js';
import { recentVisitNote } from '../lib/gap-visit-spacing.js';
import { matchGapClients } from '../lib/gap-offer-matches.js';
import { evaluateOutbound, GUARD } from '../lib/outbound-guard.js';
import { inMarketingQuietHours } from '../lib/marketing-guard.js';
import {
  logOutboundToThread,
  sendEmail,
  sendInstagramDM,
  sendWhatsAppText,
} from '../services/notifications.js';
import logger from '../lib/logger.js';

const router = Router();
const day = 86400000;
const type = 'gap_fill_offer';
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const message = z.string().trim().min(1).max(450);
const selection = z.object({
  date: z.string(),
  start_time: z.string(),
  end_time: z.string(),
  ids: z.array(z.string().uuid()).min(1).max(20),
  message,
  seenVisits: z.record(z.string().uuid(), z.string().max(120)).optional(),
});
const dispatch = selection.extend({
  ids: z.array(z.string().uuid()).length(1),
  approval: z.string().length(64),
});
const invalid = (text) => Object.assign(new Error(text), { publicError: true });
const checked = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
async function pages(query) {
  const rows = [];
  for (;;) {
    const batch = await checked(query().range(rows.length, rows.length + 499));
    rows.push(...batch);
    if (batch.length < 500) return rows;
  }
}
function route(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await handler(req.beautician, req.body || {}));
    } catch (err) {
      if (err.publicError || ['invalid_gap', 'gap_unavailable'].includes(err.code))
        return res.status(409).json({ error: err.message });
      if (err instanceof z.ZodError)
        return res.status(400).json({ error: req.path.startsWith('/brief/') ? 'Check the selection and message.' : 'Check the time, names and message.' });
      logger.warn({ code: err.code, owner: req.beautician.id }, 'Gap offer request failed');
      res.status(503).json({ error: 'Could not check this offer. Please try again.' });
    }
  };
}

// A scanner following the email link can only open the confirmation page.
// Bind the signature to the salon and client, independent of message retention.
function signature(owner, id) {
  return createHmac('sha256', process.env.SUPABASE_SERVICE_KEY)
    .update('gap-opt-out/v1/' + owner + '/' + id)
    .digest('hex');
}
router.all('/stop/:owner/:id/:key', async (req, res) => {
  const { owner, id, key } = req.params;
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  if (
    !['GET', 'HEAD', 'POST'].includes(req.method) ||
    !z.string().uuid().safeParse(owner).success ||
    !z.string().uuid().safeParse(id).success ||
    !/^[a-f0-9]{64}$/.test(key) ||
    !timingSafeEqual(Buffer.from(key), Buffer.from(signature(owner, id)))
  )
    return res.sendStatus(404);
  const stop = req.method === 'POST';
  if (stop) {
    const { data, error } = await supabase
      .from('clients')
      .update({ marketing_consent: false, marketing_opted_out_at: new Date().toISOString() })
      .eq('beautician_id', owner)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error || !data)
      return res.status(503).send('Could not update your preferences. Please contact the salon.');
  }
  res.type('html')
    .send(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Salon offers</title>
    <main style="max-width:26rem;margin:12vh auto;padding:24px;font:17px/1.5 system-ui">
    <h1>${stop ? 'You’ve stopped salon offers' : 'Stop offers from this salon?'}</h1>
    <p>You’ll still get appointment messages.</p>
    ${stop ? '' : '<form method="post"><button style="padding:15px;background:#873d59;color:white;border:0;border-radius:12px;font:inherit">Stop promotional messages</button></form>'}</main></html>`);
});

router.use(requireAuth, paywall);

function today(owner, now) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: owner.timezone || 'Europe/London' }).format(now);
}
async function availability(owner, input, exact = true) {
  const target = gapRequest(input);
  if (!target.date || (exact && !target.start)) throw invalid('Choose a date and time.');
  const now = new Date();
  const first = today(owner, now);
  const [calendar, menu] = await Promise.all([
    currentGapCalendar(owner.id, now, target.date < first ? first : target.date),
    pages(() =>
      supabase
        .from('treatments')
        .select('id,name,category,duration_minutes,buffer_minutes,price_cents,booking_enabled,is_active')
        .eq('beautician_id', owner.id)
        .order('id'),
    ),
  ]);
  const bookable = menu.filter((t) => t.is_active && t.booking_enabled);
  const gaps = exact
    ? selectCurrentGaps(calendar.gaps, target)
    : calendar.gaps
        .map((gap) => {
          // Leave time to choose clients when an opening has already begun.
          if (gap.date !== first) return gap;
          const [h, m] = gap.start.split(':').map(Number);
          const next = Math.ceil((h * 60 + m) / 15) * 15;
          const start =
            String(Math.floor(next / 60)).padStart(2, '0') + ':' + String(next % 60).padStart(2, '0');
          return { ...gap, start, duration_minutes: gap.duration_minutes - (next - h * 60 - m) };
        })
        .filter((g) => g.duration_minutes > 0);
  const available = gaps
    .map((gap) => {
      const fits = bookable.flatMap((t) => {
        const range = bookingStartRange(t, calendar.beautician, gap, now);
        return range ? [{ id: t.id, name: t.name, category: t.category, ...range }] : [];
      });
      const horizon = Number(calendar.beautician.booking_policy?.max_advance_days) || 365;
      const manual =
        gap.date === first || !owner.booking_slug || Date.parse(gap.date) > Date.parse(first) + horizon * day;
      return { ...gap, fits, manual };
    })
    .filter((g) => g.fits.length);
  if (exact && !available.length)
    throw invalid('This opening no longer fits a bookable treatment. Choose another time.');
  return { available, menu, now: salonWallNow(now, calendar.beautician.timezone) };
}
router.post(
  '/times',
  route(async (owner, input) => ({
    first: today(owner, new Date()),
    gaps: (await availability(owner, input, false)).available.map((g) => ({
      ...g,
      fits: g.fits.map((t) => t.name),
    })),
  })),
);

const clientFields =
  'id,first_name,last_name,email,preferred_channel,instagram_id,whatsapp_id,marketing_consent,marketing_opted_out_at,messaging_autonomy';
async function audience(owner, ids) {
  const since = new Date(Date.now() - day).toISOString();
  const forSelection = (q) => (ids ? q.in('client_id', ids) : q);
  const [clients, inbound, recent] = await Promise.all([
    pages(() => {
      const q = supabase
        .from('clients')
        .select(clientFields)
        .eq('beautician_id', owner.id)
        .eq('marketing_consent', true)
        .is('marketing_opted_out_at', null)
        .is('blocked_at', null)
        .is('archived_at', null)
        .order('id');
      return ids ? q.in('id', ids) : q;
    }),
    pages(() =>
      forSelection(
        supabase
          .from('messages')
          .select('client_id,channel')
          .eq('beautician_id', owner.id)
          .eq('direction', 'inbound')
          .in('channel', ['instagram', 'whatsapp'])
          .gte('created_at', since)
          .order('id'),
      ),
    ),
    pages(() =>
      forSelection(
        supabase
          .from('outbound_sends')
          .select('client_id')
          .eq('beautician_id', owner.id)
          .eq('tier', 'proactive')
          .in('status', ['sent', 'approved', 'pending_approval'])
          .gte('created_at', new Date(Date.now() - GUARD.FREQUENCY_MIN_DAYS * day).toISOString())
          .order('id'),
      ),
    ),
  ]);
  const windows = new Set(inbound.map((m) => m.client_id + '/' + m.channel));
  const contacted = new Set(recent.map((m) => m.client_id));
  return clients.flatMap((client) => {
    if (contacted.has(client.id)) return [];
    const destinations = {
      instagram: owner.instagram_page_token && windows.has(client.id + '/instagram') && client.instagram_id,
      whatsapp:
        (owner.whatsapp_phone_id || (owner.wa_provider === 'twilio' && owner.twilio_wa_sender)) &&
        windows.has(client.id + '/whatsapp') &&
        client.whatsapp_id?.replace(/\D/g, ''),
      email:
        process.env.RESEND_API_KEY &&
        z.string().email().safeParse(client.email?.trim()).success &&
        client.email.trim(),
    };
    const channel = [client.preferred_channel, 'whatsapp', 'instagram', 'email'].find(
      (c) => Object.hasOwn(destinations, c) && destinations[c],
    );
    if (!channel) return [];
    return [
      {
        client,
        channel,
        address: destinations[channel],
        id: client.id,
        name: [client.first_name, client.last_name].filter(Boolean).join(' ') || 'Client',
      },
    ];
  });
}
function booking(owner, gap) {
  return gap.manual
    ? 'Contact me in the usual way to check it’s still free.'
    : 'See what’s still free and book here: https://florrie.ai/book/' +
        encodeURIComponent(owner.booking_slug) +
        '?opening=' +
        gap.date;
}
function business(owner) {
  return owner.business_name || owner.first_name || 'Your salon';
}
async function matchHistory(owner, people, now) {
  if (!people.length) return { requests: [], appointments: [] };
  const since = new Date(+now - 365 * day).toISOString();
  const requests = await pages(() =>
    supabase
      .from('waitlist')
      .select(
        'client_id,treatment_id,preferred_days,preferred_time,preferred_time_start,preferred_time_end,created_at,expires_at,max_wait_days',
      )
      .eq('beautician_id', owner.id)
      .in('status', ['active', 'waiting'])
      .is('notified_at', null)
      .order('created_at')
      .order('id'),
  );
  const appointments = [];
  // Limit URL length and only read booking history for contactable clients.
  for (let offset = 0; offset < people.length; offset += 75) {
    const ids = people.slice(offset, offset + 75).map((p) => p.id);
    const visits = await pages(() =>
      supabase
        .from('appointments')
        .select('client_id,treatment_id,extra_treatment_ids,starts_at,ends_at,status')
        .eq('beautician_id', owner.id)
        .in('client_id', ids)
        .gte('starts_at', since)
        .in('status', ['completed', 'confirmed', 'pending'])
        .order('id'),
    );
    appointments.push(...visits);
  }
  return { requests, appointments };
}

async function rankedPeople(owner, people, gap, now, menu) {
  const { requests, appointments } = await matchHistory(owner, people, now);
  return matchGapClients(people, gap, requests, appointments, now, menu);
}

// Ledger keeps historical issues visible. Today and older builds retain their
// rolling 30-day view. Resolve the owner only from the authenticated session.
router.get('/receipts/history', async (req,res) => {
  res.set('Cache-Control','no-store');
  const raw = req.query.offset ?? '0';
  if (typeof raw !== 'string' || !/^\d{1,8}$/.test(raw)) {
    return res.status(400).json({error:'Choose a valid receipt page.'});
  }
  const offset = Number(raw), size = 10;
  try {
    const history = supabase.rpc('salon_card_receipt_issues',
      {p_owner:req.beautician.id, p_since:null}, {count:'exact'});
    const group = req.query.group === 'deleted'
      ? history.eq('issue','deleted') : history.neq('issue','deleted');
    const {data,error,count} = await group.order('row_index').range(offset,offset+size-1);
    if (error || !Array.isArray(data) || !Number.isSafeInteger(count)) throw error || new Error();
    return res.json({receipts:data,total:count,pageSize:size});
  } catch (error) {
    logger.warn({code:error?.code,owner:req.beautician.id},'Card receipt history unavailable');
    return res.status(503).json({error:'Could not check card receipts. Please try again.'});
  }
});
router.get('/receipts',route(async owner=>({
  receipts:await checked(supabase.rpc('salon_receipt_checks',{p_owner:owner.id})),
})));
router.get('/brief', route(owner => dailyDecisions(supabase, owner.id)));
// Keep lookups independent so a failed trend never hides client care.
router.get('/opportunities',route(owner=>opportunities(supabase,owner)));
const briefActions=createBriefActions({
  db:supabase,guard:evaluateOutbound,
  async deliver(owner,clientId,row,body){
    if(row.channel==='instagram' && !owner.instagram_page_token)return false;
    const result=row.channel==='instagram'
      ?await sendInstagramDM({recipientId:row.address,text:body,pageToken:owner.instagram_page_token,singleAttempt:true})
      :await sendEmail({salon:owner,to:row.address,subject:'Your appointment with '+(owner.business_name||owner.first_name||'the salon'),
        text:body,html:'<div style="white-space:pre-wrap">'+escape(body.slice(0,-row.url.length))+'<a href="'+escape(row.url)+'">Open my booking</a></div>',
        idempotencyKey:'brief/'+row.key,timeoutMs:8000});
    const id=result?.message_id||result?.id;
    if(!id)return false;
    await logOutboundToThread({beauticianId:owner.id,clientId,channel:row.channel,body,providerMessageId:id});
    return true;
  },
});
router.post('/brief/preview',route(briefActions.preview));
router.post('/brief/send',route(briefActions.send));

// Load opportunities independently. A slow audience lookup must never delay
// the care checks or imply that no client needs attention.
export async function briefOpenings(owner) {
  const {available,menu,now} = await availability(owner,{date:today(owner,new Date())},false);
  if (!available.length) return {openings:[]};
  const people = await audience(owner);
  const {requests,appointments} = await matchHistory(owner,people,now);
  let cancelled=[];
  try{
    const days=available.map(i=>i.date).sort();
    cancelled=await checked(supabase.from('appointments').select('starts_at,ends_at')
      .eq('beautician_id',owner.id).in('status',['cancelled','cancelled_by_client','cancelled_by_beautician'])
      .gte('starts_at',days[0]+'T00:00:00Z').lte('starts_at',days.at(-1)+'T23:59:59Z')
      .gte('cancelled_at',new Date(Date.now()-7*86400000).toISOString()).limit(200));
  }catch{/* A missing cancellation label must not hide a verified opening. */}
  return {openings:chooseOpenings(available,menu,now,people,requests,appointments,cancelled)};
}
router.get('/openings', route(briefOpenings));

router.post(
  '/people',
  route(async (owner, input) => {
    const {
      available: [gap],
      now,
      menu,
    } = await availability(owner, input);
    const people = await audience(owner);
    let rows;
    let suggestionsUnavailable = false;
    try {
      rows = await rankedPeople(owner, people, gap, now, menu);
    } catch (error) {
      logger.warn({ owner: owner.id, code: error.code }, 'Gap recommendations unavailable');
      suggestionsUnavailable = true;
      rows = people
        .map(({ id, name, channel }) => ({ id, name, channel }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    return {
      people: rows,
      suggestionsUnavailable,
      message:
        'I have some space on ' +
        gap.dayLabel +
        ' between ' +
        gap.start +
        ' and ' +
        gap.end +
        '. Would you like to come in?',
      booking: booking(owner, gap),
      business: business(owner),
      quiet: inMarketingQuietHours(new Date(), owner.timezone || 'Europe/London'),
    };
  }),
);

const reasons = {
  quiet_hours: 'Offers can go out from 8am to 9pm salon time.',
  frequency_cap: 'Already contacted recently.',
  monthly_cap: 'Monthly limit reached.',
  allowance_reserved: 'Message allowance reserved for reminders.',
  autonomy_off: 'Gap offers are off in Settings.',
};
async function prepare(owner, input) {
  const people = await audience(owner, input.ids);
  // Bound simultaneous guard reads when previewing a group. Every send runs
  // this again for one person, with the final diary read after the guard.
  const verdicts = new Map();
  for (let offset = 0; offset < people.length; offset += 4) {
    await Promise.all(
      people.slice(offset, offset + 4).map(async ({ id, channel, client }) => {
        verdicts.set(
          id,
          await evaluateOutbound({
            beauticianId: owner.id,
            clientId: id,
            messageType: type,
            channel,
            client,
          }),
        );
      }),
    );
  }
  const {
    available: [gap],
  } = await availability(owner, input);
  const last = await recentGapVisits(owner.id, gap.date, input.ids);
  const used = new Set();
  const rows = [];
  for (const id of new Set(input.ids)) {
    const person = people.find((p) => p.id === id);
    if (!person) {
      rows.push({ id, error: 'No longer eligible or already contacted. Check their thread.' });
      continue;
    }
    const { client, channel, address, name } = person;
    const recentVisit = recentVisitNote(last.get(id), gap.date);
    if (recentVisit && input.seenVisits?.[id] !== recentVisit) {
      rows.push({ id, error: recentVisit + '. Reopen the gap to choose this client individually.' });
      continue;
    }
    const destination = channel + '/' + address.toLowerCase();
    if (used.has(destination)) {
      rows.push({ id, error: 'Same destination as another selected client.' });
      continue;
    }
    const verdict = verdicts.get(id);
    if (
      !['send', 'approve'].includes(verdict.decision) ||
      (owner.autonomy?.[type] || owner.autonomy?.proactive) === 'off' ||
      owner.autonomy?.gap_fill === 'off'
    ) {
      rows.push({ id, error: reasons[verdict.reason] || 'Sending is unavailable for this client.' });
      continue;
    }
    used.add(destination);
    const body = [
      'Hi ' + (client.first_name?.trim() || 'there') + ',',
      input.message,
      booking(owner, gap),
      business(owner),
    ].join('\n\n');
    const footer = channel === 'email' ? 'Stop salon offers' : 'Reply STOP to stop offers.';
    const approval = createHmac('sha256', process.env.SUPABASE_SERVICE_KEY)
      .update(
        JSON.stringify([
          'gap-review/v1',
          owner.id,
          id,
          gap.date,
          gap.start,
          gap.end,
          destination,
          recentVisit,
          body,
          footer,
        ]),
      )
      .digest('hex');
    rows.push({ id, name, channel, body, footer, approval, address, recentVisit });
  }
  return rows;
}
router.post(
  '/review',
  route(async (owner, input) => {
    const rows = await prepare(owner, selection.parse(input));
    return { rows: rows.map(({ address, ...row }) => row) };
  }),
);

async function deliver(owner, row, key) {
  const { channel, address, body, footer, id } = row;
  const text = body + '\n\n' + footer;
  if (channel === 'whatsapp')
    return sendWhatsAppText({ to: address, body: text, beauticianId: owner.id, deliveryTracking: true });
  if (channel === 'instagram')
    return sendInstagramDM({
      recipientId: address,
      text,
      pageToken: owner.instagram_page_token,
      singleAttempt: true,
    });
  const stop =
    'https://api.florrie.ai/api/gap-offers/stop/' + owner.id + '/' + id + '/' + signature(owner.id, id);
  const html =
    '<div style="max-width:460px;margin:auto;padding:28px;font:17px/1.6 Arial;color:#302626;white-space:pre-wrap">' +
    escape(body).replace(
      /https:\/\/florrie\.ai\/book\/[a-z0-9%_-]+\?opening=[0-9-]+/i,
      (url) => '<a href="' + url + '">View available times</a>',
    ) +
    '<p><a href="' +
    stop +
    '">' +
    footer +
    '</a></p></div>';
  return sendEmail({
    salon: owner,
    to: address,
    subject: 'An opening at ' + business(owner),
    text: text + ': ' + stop,
    html,
    idempotencyKey: 'gap/' + key,
    timeoutMs: 8000,
    headers: { 'List-Unsubscribe': '<' + stop + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  });
}

// Each reviewed message has a separate request. A unique database claim precedes
// provider contact, so a lost response or double tap cannot repeat the same offer.
router.post(
  '/send',
  route(async (owner, body) => {
    const input = dispatch.parse(body);
    const [row] = await prepare(owner, input);
    if (row.error || row.approval !== input.approval)
      return { status: 'skipped', detail: row.error || 'Details changed. Review this person again.' };
    const hash = digest([
      type,
      owner.id,
      input.date,
      input.start_time,
      input.end_time,
      row.channel,
      row.address.toLowerCase(),
    ]);
    const key = [
      hash.slice(0, 8),
      hash.slice(8, 12),
      '5' + hash.slice(13, 16),
      'a' + hash.slice(17, 20),
      hash.slice(20, 32),
    ].join('-');
    const { error } = await supabase.from('outbound_sends').insert({
      id: key,
      beautician_id: owner.id,
      client_id: row.id,
      message_type: type,
      tier: 'proactive',
      channel: row.channel,
      status: 'approved',
      reason: 'artist_reviewed_gap',
      body: row.body,
      decided_at: new Date().toISOString(),
    });
    if (error?.code === '23505')
      return { status: 'skipped', detail: 'Already attempted. Check their thread.' };
    if (error) throw error;
    let result;
    try {
      result = await deliver(owner, row, key);
    } catch {
      return { status: 'unknown', detail: 'Delivery unconfirmed. Check before contacting again.' };
    }
    if (!result)
      return { status: 'unknown', detail: 'Provider did not confirm. Check before contacting again.' };
    const [record] = await Promise.allSettled([
      supabase.from('outbound_sends').update({ status: 'sent' }).eq('id', key).eq('beautician_id', owner.id),
      logOutboundToThread({
        beauticianId: owner.id,
        clientId: row.id,
        channel: row.channel,
        body: row.body,
        // Keep the actual invitation window even when the artist edits the copy.
        templateName: "gap_offer/" + input.date + "/" + input.start_time + "/" + input.end_time,
        providerMessageId: result.messages?.[0]?.id || result.message_id || result.id,
      }),
    ]);
    if (record.status === 'rejected' || record.value.error)
      logger.warn({ key }, 'Gap offer accepted but audit update failed');
    return {
      status: 'sent',
      detail: 'Sent by ' + { email: 'email', whatsapp: 'WhatsApp', instagram: 'Instagram' }[row.channel],
    };
  }),
);
export default router;
