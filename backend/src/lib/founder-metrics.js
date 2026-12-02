const DAY = 86_400_000;
export class FounderAnalyticsError extends Error {
  constructor(message, status = 503, code = 'analytics_unavailable') { super(message); this.name = 'FounderAnalyticsError'; this.status = status; this.code = code; }
}
const invalid = message => { throw new FounderAnalyticsError(message, 400, 'invalid_range'); };
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('Use dates in YYYY-MM-DD format.');
  const result = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(result) || new Date(result).toISOString().slice(0, 10) !== value) invalid('Choose valid calendar dates.');
  return result;
}
export function founderRange(options = {}, now = new Date()) {
  const time = +now;
  if (!Number.isFinite(time)) throw new FounderAnalyticsError('The reporting clock is unavailable.');
  const today = new Date(time).toISOString().slice(0, 10);
  const days = options.from !== undefined || options.days === undefined ? 30 : Number(options.days);
  if (!Number.isInteger(days) || days < 1 || days > 366) invalid('Choose between 1 and 366 dates.');
  const to = options.to ?? today;
  const toDate = date(to);
  const from = options.from ?? new Date(toDate - (days - 1) * DAY).toISOString().slice(0, 10);
  const start = date(from);
  if (start > toDate) invalid('The start date must be on or before the end date.');
  if ((toDate - start) / DAY + 1 > 366) invalid('Choose a range of at most 366 dates.');
  const end = Math.min(time, toDate + DAY);
  if (start >= end) invalid('Choose a range with elapsed time.');
  return { from, to, start_at: new Date(start).toISOString(), end_at: new Date(end).toISOString(),
    previous_start_at: new Date(start - (end - start)).toISOString(), previous_end_at: new Date(start).toISOString(), timezone: 'UTC' };
}

export const FOUNDER_METRICS = [
  ['appointments_created','Bookings created','Bookings','bookings','Appointment records created in the interval, including bookings later cancelled.'],
  ['appointments_completed','Completed scheduled bookings','Bookings','bookings','Appointments currently marked completed, grouped by their scheduled start. This is not the time their status changed.'],
  ['appointments_cancelled','Booking cancellations','Bookings','bookings','Currently cancelled appointments with a cancellation timestamp in the interval.'],
  ['messages_received','Client messages received','Messaging','messaging','Non-junk inbound message records created in the interval.'],
  ['messages_sent','Messages with confirmed send status','Messaging','messaging','Outbound records marked sent, delivered or read, grouped by creation time. May include automation.'],
  ['messages_failed','Failed outgoing messages','Messaging','messaging','Outbound records currently marked failed, grouped by creation time.'],
  ['messages_unconfirmed','Outgoing messages with unknown delivery','Messaging','messaging','Outbound records without a sent, delivered, read or failed status. These are not counted as confirmed sends.'],
  ['ai_actions','Recorded AI actions','AI assistance','ai','Action log records excluding heartbeat markers, including detections, proposals and automated work. This is not a count of successful actions or artist visits.'],
  ['content_created','Content drafts created','Content','content','Content records created in the interval that have not been soft-deleted.'],
  ['content_published','Content posts published','Content','content','Posts marked posted with an actual posted_at timestamp in the interval.'],
  ['content_runs','Content team runs started','Content','content','Content team run records created, including failed or unfinished runs.'],
  ['voice_training','Reply training examples','Voice training','voice','Stored reply comparison examples created in the interval. No draft or sent text is returned.'],
  ['courses_created','Training dates created','Training','training','Course/date records created in the interval.'],
  ['course_enrolments','Course reservations created','Training','training','Course enrollment records created, including unpaid or released reservations.'],
  ['vouchers_paid','Online vouchers paid','Gift vouchers','vouchers','Online voucher orders with a paid_at timestamp in the interval, including later refunds.'],
  ['memberships_paid','Membership invoices paid','Customer memberships','memberships','Verified customer-membership invoice receipts paid in the interval. This is salon income, not Florrie subscription revenue.'],
  ['aftercare_sent','Aftercare cards sent','Aftercare','aftercare','Aftercare deliveries with a recorded sent_at timestamp.'],
  ['clients_added','Client records added','Client records','clients','Client records created in the interval that have not been erased. Imports are included.'],
  ['knowledge_added','Knowledge entries added','Business knowledge','knowledge','Active business knowledge records created in the interval; entry contents are excluded.'],
  ['salon_reservations','Shared-space reservations created','Shared salon','salon','Shared salon reservation records created in the interval, including subsequently cancelled reservations.'],
].map(([key, label, featureLabel, feature, description]) => ({ key, label, featureLabel, feature, description }));

export const FOUNDER_DEFINITIONS = [
  { key: 'recorded_activity', label: 'Recorded business activity', description: 'Distinct approved artist profiles with a booking, message, AI, content, training, commerce, care or configuration record in the selected interval. Work can be automated or client initiated. This does not measure app opens, people online, DAU or time spent.' },
  { key: 'comparison', label: 'Equal UTC intervals', description: 'Dates are inclusive in UTC. The current interval ends at now or the end of the selected last date. The previous interval is exactly the same elapsed duration, immediately before the current start.' },
  { key: 'accounts', label: 'Account types', description: 'Artist registrations require an approved salon profile or a saved business name. They are dated by profile creation, not a prior booking login. Booking verification logins, empty setup profiles and unknown logins are separate and excluded from artist registration totals. Current profile status determines classification.' },
  { key: 'waitlist', label: 'Launch waitlist', description: 'Distinct launch email addresses, separate from appointment waiting lists and artist registrations. Active subscribers have recorded marketing consent and no unsubscribe. Older captures without consent stay separate. Normalised email duplicates count once, current captures take precedence, and an unsubscribe always wins. Test entries are excluded by default. Joined counts use the selected UTC interval; the directory and subscriber status are current, all-time.' },
  { key: 'internal', label: 'Internal accounts', description: 'Only accounts explicitly marked internal in the private founder labels table are excluded. No email or name heuristics are used; unlabeled accounts remain included.' },
  { key: 'cohorts', label: 'Activity cohorts', description: 'Approved artist profiles grouped by their profile creation week in UTC, over the last 12 weeks ending at the report end. Each period is a seven-day window relative to profile creation. Only artists old enough to finish that window enter its denominator. Activity may be automated; deleted profiles are absent.' },
  { key: 'current_state', label: 'Current configuration', description: 'Approval, onboarding, connections, queue state and subscription labels are current database snapshots. They are not reconstructed historical states for the selected interval.' },
  { key: 'salon_volume', label: 'Recorded salon receipts', description: 'Completed transaction-ledger receipts and refunds, grouped by owner currency and receipt timestamp. These are salon receipts, may include manually recorded payments, and are not Florrie platform revenue.' },
  { key: 'billing', label: 'Florrie subscription revenue', description: 'Provider-verified GBP Florrie subscriptions only. Current MRR is recurring list-price run rate for active subscriptions with paid billing evidence, normalized by interval; it is not period cash, tax, discounts, fees or guaranteed future receipts. Period cash uses paid invoice timestamps and succeeded refund timestamps.' },
];

export function founderIssues(data) {
  const issues = [];
  const add = (key, title, detail, severity, count, account_filter = null) => { if (count > 0) issues.push({ key, title, detail, severity, count, account_filter }); };
  add('pending_approval','Profiles awaiting approval','These profiles are excluded from approved-artist adoption counts.','info',data.accounts?.pending_approval,{status:'pending'});
  const failed = data.metrics?.find(metric => metric.key === 'messages_failed')?.value;
  add('failed_messages','Outgoing messages marked failed','Counted by message creation time; inspect delivery handling before assuming the client received them.','warning',failed);
  const unconfirmed = data.metrics?.find(metric => metric.key === 'messages_unconfirmed')?.value;
  add('unconfirmed_messages','Some outgoing delivery outcomes are unknown','These records are excluded from confirmed send counts.','info',unconfirmed);
  for (const queue of data.operations?.queues || []) add(queue.key,queue.label,
    queue.status === 'needs_review' ? 'Current records need an operational review; no private error text is included.' : 'Current pending work, which may include requests awaiting owner approval.',
    queue.status === 'needs_review' ? 'warning' : 'info',queue.count);
  const failedJobs = (data.operations?.jobs || []).filter(job => job.consecutive_failures > 0).length;
  add('failed_jobs','Background jobs report failures','This is the last recorded worker outcome, not a real-time worker-health probe.','warning',failedJobs);
  return issues;
}
