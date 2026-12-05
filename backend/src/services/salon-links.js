import { salonWallNow } from '../lib/gap-availability.js';
import { createHash, randomBytes } from 'node:crypto';

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = (token) => createHash('sha256').update(token).digest('hex');
const validInvite = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
export const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export async function read(q) {
  const { data, error } = await (q.abortSignal ? q.abortSignal(AbortSignal.timeout(6500)) : q);
  if (error)
    throw fail(
      error.code === '23505' ? 409 : 503,
      error.code === '23505'
        ? 'This record is already linked. Refresh and check.'
        : 'Could not check the saved record. Please retry.',
    );
  return data;
}
const active = (q) => q.is('blocked_at', null).is('archived_at', null).is('deleted_at', null);
const name = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Client';
async function person(db, owner, id) {
  if (!uuid(id)) throw fail(400, 'Choose a client.');
  const c = await read(
    active(
      db
        .from('clients')
        .select('id,first_name,last_name,instagram_id,instagram_username,email')
        .eq('beautician_id', owner)
        .eq('id', id),
    ).maybeSingle(),
  );
  if (!c) throw fail(404, 'Active client not found.');
  return c;
}
export async function invite(db, owner, thread) {
  const c = await person(db, owner.id, thread);
  if (!c.instagram_id || !owner.booking_slug)
    throw fail(409, 'Choose an Instagram conversation and set up your booking page first.');
  const token = randomBytes(32).toString('hex');
  const url = new URL(
    '/book/' + encodeURIComponent(owner.booking_slug),
    process.env.FRONTEND_URL || 'https://florrie.ai',
  );
  // A fragment stays out of HTTP request URLs. An invite cannot sign anyone in.
  url.hash = 'fl_link=' + token;
  await read(
    db
      .from('salon_profile_links')
      .delete()
      .eq('beautician_id', owner.id)
      .eq('thread_id', thread)
      .is('approved_at', null)
      .lt('expires_at', new Date().toISOString()),
  );
  const row = await read(
    db
      .from('salon_profile_links')
      .insert({
        beautician_id: owner.id,
        thread_id: thread,
        invite_hash: hash(token),
        expires_at: new Date(Date.now() + 48 * 3600000).toISOString(),
      })
      .select('id')
      .single(),
  );
  return { id: row.id, url: url.href };
}
export async function requestLink(db, slug, token, email) {
  if (!validInvite(token) || !email) return false;
  return (
    (await read(
      db.rpc('request_salon_profile_link', { p_slug: slug, p_hash: hash(token), p_email: email }),
    )) === true
  );
}
export async function decide(db, owner, thread, id, decision) {
  if (!uuid(id) || !uuid(thread) || !['approve', 'remove'].includes(decision))
    throw fail(400, 'Choose a current request.');
  const approve = decision === 'approve';
  let q = approve
    ? db.from('salon_profile_links').update({ approved_at: new Date().toISOString() })
    : db.from('salon_profile_links').delete();
  q = q.eq('beautician_id', owner).eq('thread_id', thread).eq('id', id);
  if (approve)
    q = q.is('approved_at', null).not('client_id', 'is', null).gt('expires_at', new Date().toISOString());
  const row = await read(q.select('id').maybeSingle());
  if (!row) throw fail(409, 'This request has changed or expired. Refresh to check.');
  return { ok: true };
}
export async function linkedProfile(db, owner, id, timezone) {
  const source = await person(db, owner, id);
  const field = source.instagram_id ? 'thread_id' : 'client_id';
  let query = db
    .from('salon_profile_links')
    .select('id,thread_id,client_id,expires_at,approved_at')
    .eq('beautician_id', owner)
    .eq(field, id);
  if (field === 'client_id') query = query.not('approved_at', 'is', null);
  const link = await read(query.maybeSingle());
  if (!link || (!link.approved_at && Date.parse(link.expires_at) <= Date.now())) return null;
  if (!link.client_id) return { id: link.id, state: 'invited', expires: link.expires_at };
  if (field === 'client_id') {
    const thread = await person(db, owner, link.thread_id);
    return {
      id: link.id,
      state: 'thread',
      thread: thread.id,
      name: thread.instagram_username
        ? '@' + thread.instagram_username.replace(/^@+/, '')
        : /^instagram user$/i.test(name(thread)) ? 'Username unavailable' : name(thread),
    };
  }
  const target = await person(db, owner, link.client_id);
  if (!link.approved_at)
    return { id: link.id, state: 'review', name: name(target), email: target.email, client: target.id };
  const history = await read(
    db
      .from('appointments')
      .select('starts_at,treatment_id,treatments(beautician_id,name)')
      .eq('beautician_id', owner)
      .eq('client_id', target.id)
      .eq('status', 'completed')
      .order('starts_at', { ascending: false })
      .limit(8),
  );
  const upcoming = await read(
    db
      .from('appointments')
      .select('id,starts_at,status,deposit_cents,deposit_paid,payment_type,treatments(beautician_id,name)')
      .eq('beautician_id', owner)
      .eq('client_id', target.id)
      .in('status', ['confirmed', 'pending'])
      .gte('starts_at', salonWallNow(new Date(), timezone).toISOString())
      .order('starts_at')
      .limit(1)
      .maybeSingle(),
  );
  const next = upcoming
    ? {
        id: upcoming.id,
        when: upcoming.starts_at.slice(0, 16),
        status: upcoming.status,
        treatment: upcoming.treatments?.beautician_id === owner ? upcoming.treatments.name : null,
        payment: upcoming.deposit_paid
          ? upcoming.payment_type === 'full'
            ? 'Payment recorded'
            : 'Deposit recorded'
          : upcoming.deposit_cents > 0 && upcoming.payment_type !== 'full'
            ? 'No deposit recorded (£' + (upcoming.deposit_cents / 100).toFixed(2) + ')'
            : null,
      }
    : null;
  const recent = history.filter((a) => a.treatments?.beautician_id === owner && a.treatments.name);
  const counts = new Map();
  for (const row of recent) counts.set(row.treatments.name, (counts.get(row.treatments.name) || 0) + 1);
  const [top, second] = [...counts].sort((a, b) => b[1] - a[1]);
  const favourite = top?.[1] >= (second?.[1] || 0) + 1 ? top : null;
  return {
    id: link.id,
    state: 'linked',
    next,
    client: target.id,
    name: name(target),
    last: recent[0] ? { day: recent[0].starts_at.slice(0, 10), treatment: recent[0].treatments.name } : null,
    usual:
      favourite?.[1] >= 2 ? { treatment: favourite[0], count: favourite[1], sample: recent.length } : null,
  };
}
export async function pruneSalonSignals(db, now = new Date()) {
  await read(
    db.from('salon_profile_links').delete().is('approved_at', null).lt('expires_at', now.toISOString()),
  );
  const cutoff = new Date(+now - 91 * 86400000).toISOString();
  await read(db.from('content_link_days').delete().lt('day', cutoff.slice(0, 10)));
  await read(db.from('content_enquiries').delete().lt('created_at', cutoff));
}
