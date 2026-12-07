import { keyFor } from '../lib/brief-send-key.js';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { checkedRead, openEnquiries } from '../lib/brief-opportunities.js';
import {
  PREPARATION_APPOINTMENT_SELECT,
  readBookingPreparation,
  salonWallInstant,
} from '../lib/booking-preparation.js';
import { managementLinkActive } from '../lib/booking-management-access.js';
import { PATCH_TEST_LEAD_HOURS } from '../lib/patch-test-policy.js';
import { deDash } from '../lib/text.js';
import { reminderReport } from './reminder-report.js';

const hour = 3600000;
const uuid = z.string().uuid();
const target = z.object({ id: uuid, client: uuid, kind: z.enum(['care', 'enquiry']) }).strict();
const dispatch = target.extend({ approval: z.string().length(64), text: z.string().trim().min(1).max(700) });
const checked = checkedRead;
const hold = (reason) => ({ reason });
const changed = 'Something changed. Refresh the brief before sending.';
const publicRow = ({ address, url, key, signature, source, ...row }) => row;
const firstName = (c) => c.first_name?.trim().split(/\s+/)[0] || 'there';
const stamp = (v) =>
  new Date(v.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }) +
  ' at ' +
  v.slice(11, 16);
const page = (slug) => 'https://florrie.ai/book/' + encodeURIComponent(slug);
const receiptText = {
  whatsapp: 'WhatsApp delivered',
  text: 'Text delivered',
  failed: 'Phone reminder failed',
  accepted: 'Text accepted, delivery unknown',
  unknown: 'Delivery unknown',
  waiting: 'Waiting for a receipt',
  stopped: 'Phone reminder stopped',
};

export function carePlan(prep, hours) {
  const patch = prep.patch;
  if (patch.state === 'review' || prep.forms.some((f) => f.review_required))
    return hold('Review the client record before contacting them.');
  if (patch.state === 'timing_review') return hold('Check the time between the test and the treatment.');
  if (patch.state === 'waiting')
    return hold('The waiting period is still running. Leave the form with the client for now.');
  if (patch.state === 'booked') return hold('The test is booked. Wait until the form is available.');
  if (['needed', 'check_record'].includes(patch.state))
    return hours > PATCH_TEST_LEAD_HOURS
      ? { purpose: 'patch' }
      : hold('Check the previous test or contact the client about the appointment time.');
  if (!patch.can_complete || prep.missing_template)
    return hold('Check the treatment and its consultation form.');
  const pending = prep.forms.filter((f) => f.status === 'pending');
  if (!pending.length) return hold('There are no open forms to chase for this visit.');
  if (pending.some((f) => !f.available)) return hold('Check the form in the client record first.');
  return { purpose: 'form', count: pending.length };
}

export async function checkedVisit(db, owner, input, now) {
  const a = await checked(
    db
      .from('appointments')
      .select(PREPARATION_APPOINTMENT_SELECT + ',confirmation_sent_at')
      .eq('beautician_id', owner.id)
      .eq('client_id', input.client)
      .eq('id', input.id)
      .eq('status', 'confirmed')
      .maybeSingle(),
  );
  if (!a) return null;
  const hours =
    (Date.parse(salonWallInstant(a.starts_at, owner.timezone || 'Europe/London')) - Number(now)) / hour;
  if (!(hours > 0 && hours <= 7 * 24 + 1)) return null;
  const prep = await readBookingPreparation(db, a, { now: +now, includeOutstandingReviews: true });
  return { a, hours, prep };
}

async function care(db, owner, input, now, receipts) {
  const visit = await checkedVisit(db, owner, input, now);
  if (!visit) return hold('This visit has changed. Check the diary.');
  const { a, hours, prep } = visit;
  const ids = [...new Set([a.treatment_id, ...(a.extra_treatment_ids || [])].filter(Boolean))];
  const [c, treatments, history] = await Promise.all([
    checked(
      db
        .from('clients')
        .select('id,first_name,last_name,email,blocked_at,archived_at,deleted_at')
        .eq('beautician_id', owner.id)
        .eq('id', input.client)
        .maybeSingle(),
    ),
    ids.length
      ? checked(
          db
            .from('treatments')
            .select('id,name,requires_patch_test')
            .eq('beautician_id', owner.id)
            .in('id', ids),
        )
      : [],
    checked(
      db
        .from('patch_tests')
        .select('treatment_id,covered_treatment_ids,test_date,performed_at,result,status')
        .eq('beautician_id', owner.id)
        .eq('client_id', input.client)
        .order('test_date', { ascending: false, nullsFirst: false })
        .limit(24),
    ),
  ]);
  if (!c || c.archived_at || c.deleted_at || c.blocked_at)
    return hold('Check the client record before sending.');
  const last = receipts?.find((r) => r.appointment_id === a.id && !r.ended);
  const label =
    { patch_test: 'Patch test', consultation_form: 'Form', appointment_reminder: 'Appointment' }[
      last?.kind
    ] || 'Reminder';
  const attempted = last?.attempted_at
    ? new Date(last.attempted_at).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: owner.timezone || 'Europe/London',
      })
    : null;
  const record = {
    name: [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Client',
    when: a.starts_at.slice(0, 16),
    service: treatments.map((t) => t.name).join(' + '),
    phone: last
      ? [label, attempted ? 'attempted ' + attempted : null, receiptText[last.status]]
          .filter(Boolean)
          .join(' · ')
      : receipts
        ? 'No tracked phone reminder in the last seven days'
        : 'Phone receipts unavailable',
    patch: prep.patch.state,
    readyAt: prep.patch.ready_at || null,
    zone: owner.timezone || 'Europe/London',
    canArrange: hours > PATCH_TEST_LEAD_HOURS && ['needed', 'check_record'].includes(prep.patch.state),
    confirmation: !a.confirmation_sent_at,
    forms: prep.forms.map((f) => ({
      name: f.name, status: f.status, review: !!f.review_required, responseId: f.response?.id || null,
    })),
    tests: treatments
      .filter((t) => t.requires_patch_test)
      .map((t) => {
        const previous = history.find(
          (p) =>
            (p.treatment_id === t.id || p.covered_treatment_ids?.includes(t.id)) &&
            (p.performed_at ||
              p.status === 'recorded_by_owner' ||
              ['pass', 'fail', 'reaction'].includes(p.result)),
        );
        return {
          id: t.id,
          name: t.name,
          date: previous?.test_date || previous?.performed_at?.slice(0, 10) || null,
          result: previous?.result === 'pending' ? 'No outcome recorded' : previous?.result || null,
        };
      }),
  };
  if (record.tests.some((t) => ['fail', 'reaction'].includes(t.result)))
    return {
      ...record,
      tests: [],
      reviewTest: true,
      ...hold('Check the recorded reaction or failed test in the client record.'),
    };
  const plan = carePlan(prep, hours);
  if (!plan.purpose) return { ...record, ...plan };
  const link = a.beauticians?.booking_slug;
  if (!link || !a.management_token || !managementLinkActive(a, +now))
    return { ...record, ...hold('Check the private booking link in the diary.') };
  const address = c.email?.trim();
  if (
    !z.string().email().safeParse(address).success ||
    /\.(invalid|example|test)$/i.test(address) ||
    !process.env.RESEND_API_KEY
  )
    return {
      ...record,
      ...hold('Email is unavailable. Check the conversation for another way to reach them.'),
    };
  const patch = plan.purpose === 'patch';
  const url = page(link) + '/manage/' + encodeURIComponent(a.management_token) + (patch ? '?book=patch' : '');
  const name = owner.business_name || owner.first_name || 'Your salon';
  const text =
    'Hi ' +
    firstName(c) +
    ', ' +
    (patch
      ? 'have you already had a patch test with us for your appointment on ' +
        stamp(a.starts_at) +
        '? If so, please let me know when. Otherwise, please use your booking link to arrange one or contact me if the times don’t work.'
      : 'could you finish ' +
        (plan.count === 1 ? 'your consultation form' : 'your consultation forms') +
        ' before your appointment on ' +
        stamp(a.starts_at) +
        '? You can do this from your booking link.') +
    '\n\n' +
    name;
  return {
    ...record,
    channel: 'email',
    address,
    destination: address,
    url,
    text,
    purpose: plan.purpose,
    attachment: patch ? 'Private link to arrange a test' : 'Private link to this booking and its forms',
    source: [a.starts_at, ids, record.service, prep.forms.map((f) => [f.id, f.status]), prep.patch.state],
    key: keyFor(owner.id, input.id, input.client, plan.purpose),
  };
}

async function instagram(db, owner, input, now) {
  const q = (await openEnquiries(db, owner, now, input.client)).find((row) => row.id === input.id);
  if (!q) return hold('This enquiry has changed, has a booking or is outside the reply window. Check Inbox.');
  const url = !q.problem && !q.choice && !q.treatment && owner.booking_slug ? page(owner.booking_slug) : null;
  return {
    name: q.name,
    excerpt: q.excerpt,
    context: q.context,
    channel: 'instagram',
    destination: q.name,
    address: q.address,
    url,
    purpose: 'reply',
    source: [q.received, q.excerpt, q.context, owner.instagram_page_id || null],
    attachment: url ? 'Booking page · ' + url : null,
    key: keyFor(owner.id, input.client, input.id),
    text: q.treatment
      ? 'Thanks, I’ll check what’s free for that treatment and come back to you here.'
      : q.problem
        ? 'Sorry you’ve had trouble booking. I can help here. Which treatment and time would suit you?'
        : q.choice
          ? 'Thanks, I’ll check the diary for you. If that time has gone, is there another that would work?'
          : url
            ? 'You can see the times available and book below. If you can’t find a time that works, let me know and I’ll help here.'
            : 'I can help you book here. Which treatment and time would suit you?',
  };
}

// Bind the approval to the precise visit, open forms, original question,
// recipient and link. Only the greeting/body is editable. Never accept a
// destination or private management URL supplied by the browser.
export function createBriefActions({
  db,
  guard,
  deliver,
  clock = () => new Date(),
  secret = process.env.SUPABASE_SERVICE_KEY,
  readReceipts = reminderReport,
  resolveCare = care,
  resolveInstagram = instagram,
}) {
  async function resolve(owner, input, receipts) {
    const now = clock();
    const row =
      input.kind === 'care'
        ? await resolveCare(db, owner, input, now, receipts)
        : await resolveInstagram(db, owner, input, now);
    if (row.reason) return row;
    const blocked = (reason) => ({ ...publicRow(row), text: undefined, reason });
    if (owner.client_reminder_prefs?.paused)
      return blocked('Messages are paused. Check your settings first.');
    const verdict = await guard({
      beauticianId: owner.id,
      clientId: input.client,
      messageType:
        row.purpose === 'form' ? 'consultation_form' : row.purpose === 'patch' ? 'patch_test' : 'ai_reply',
      channel: row.channel,
    });
    if (!['approve', 'send'].includes(verdict.decision))
      return blocked('Sending is unavailable. Check the conversation.');
    const already = await checked(
      db
        .from('outbound_sends')
        .select('status')
        .eq('beautician_id', owner.id)
        .eq('id', row.key)
        .maybeSingle(),
    );
    if (already)
      return blocked(
        already.status === 'sent'
          ? 'Florrie already sent this message. Check Inbox before following up.'
          : 'Florrie tried to send this message. Check the conversation before trying again.',
      );
    if (input.kind === 'care') {
      const since = new Date(+now - 24 * hour).toISOString();
      const reminders = await checked(
        db
          .from('appointment_reminder_deliveries')
          .select('state')
          .eq('beautician_id', owner.id)
          .eq('appointment_id', input.id)
          .eq('message_type', row.purpose === 'patch' ? 'patch_test' : 'consultation_form')
          .gte('created_at', since)
          .limit(10),
      );
      if (reminders.some((r) => !['sms_failed', 'suppressed'].includes(r.state)))
        return blocked('A phone reminder for this was attempted in the last 24 hours. Check delivery first.');
      const recent = await checked(
        db
          .from('messages')
          .select('content')
          .eq('beautician_id', owner.id)
          .eq('client_id', input.client)
          .eq('direction', 'outbound')
          .gte('created_at', since)
          .limit(101),
      );
      if (
        recent.length > 100 ||
        recent.some((m) => m.content?.includes(row.url.split('?')[0].split('/').pop()))
      )
        return blocked(
          'Their booking link was already used in a message in the last 24 hours. Check Inbox first.',
        );
    }
    row.approval = createHmac('sha256', secret)
      .update(
        JSON.stringify([
          owner.id,
          input.kind,
          input.id,
          input.client,
          row.key,
          row.source,
          row.name,
          row.address,
          row.channel,
          row.text,
          row.url,
        ]),
      )
      .digest('hex');
    return row;
  }
  async function preview(owner, body) {
    const { items } = z
      .object({ items: z.array(target).min(1).max(8) })
      .strict()
      .parse(body);
    const receipts = items.some((i) => i.kind === 'care')
      ? await readReceipts(db, owner.id, clock(), owner.timezone, { includeAttemptTime: true }).catch(
          () => null,
        )
      : null;
    const rows = [];
    for (let i = 0; i < items.length; i += 3)
      rows.push(
        ...(await Promise.all(
          items.slice(i, i + 3).map(async (input) => {
            try {
              return { ...input, ...publicRow(await resolve(owner, input, receipts)) };
            } catch {
              return { ...input, ...hold('Couldn’t check this one. Open the record or try again.') };
            }
          }),
        )),
      );
    return { rows };
  }
  async function send(owner, body) {
    const input = dispatch.parse(body);
    const row = await resolve(owner, input, null);
    if (!row.approval || row.approval !== input.approval)
      return { status: 'skipped', detail: row.reason || changed };
    const text = deDash(input.text) + (row.url ? '\n\n' + row.url : '');
    // The primary key is shared across devices and workers. Do not retain a
    // second copy of a private management token or a client message here.
    const { error } = await db.from('outbound_sends').insert({
      id: row.key,
      beautician_id: owner.id,
      client_id: input.client,
      message_type:
        row.purpose === 'form' ? 'consultation_form' : row.purpose === 'patch' ? 'patch_test' : 'ai_reply',
      tier: 'transactional',
      channel: row.channel,
      status: 'approved',
      reason: 'artist_reviewed_brief',
      body: 'Reviewed in Today',
      decided_at: clock().toISOString(),
    });
    if (error?.code === '23505') return { status: 'skipped', detail: 'Already attempted. Check Inbox.' };
    if (error) throw error;
    const uncertain = { status: 'unknown', detail: 'Delivery is unconfirmed. Check before sending again.' };
    try {
      if (!(await deliver(owner, input.client, row, text))) return uncertain;
      const saved = await db
        .from('outbound_sends')
        .update({ status: 'sent' })
        .eq('beautician_id', owner.id)
        .eq('id', row.key);
      return {
        status: 'accepted',
        detail: saved.error
          ? 'Provider accepted it. Check Inbox before any further contact.'
          : 'Accepted by the provider. Delivery is unconfirmed.',
      };
    } catch {
      return uncertain;
    }
  }
  return { preview, send };
}
