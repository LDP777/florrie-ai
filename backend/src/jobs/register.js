import { runBookingFollowups } from '../services/booking-followup.js';
import { protectContentDrafts } from '../services/content-draft-privacy.js';
import { pruneFounderAccessEvents } from '../services/founder-audit.js';
import { processAftercareCards } from '../services/aftercare-cards.js';
import { processGiftVoucherCommerce } from '../services/voucher-commerce.js';
import { processMembershipBilling } from '../routes/membership-billing.js';
import { processReviewRequests, scheduleCompletedReviewVisits } from '../services/review-requests.js';
import { processWhatsAppBusinessApp } from '../services/whatsapp-business-app.js';
import { processConnectedEmails } from '../services/email-connections.js';
import { processSalonEmails } from '../services/salon-email.js';
import { retryCourseNotices } from '../services/course-notice-delivery.js';
import { processWaitlistWelcomes } from '../services/waitlist-welcome.js';
import { reconcileDueCourseHolds } from '../services/course-checkout.js';
import { runValueCoaching } from '../services/value-coaching.js';
import { runClientIntelligenceRefresh } from '../services/client-intelligence.js';
import { retryAccountDeletions } from '../services/account-deletion.js';
import { retryClientErasures } from '../services/client-erasure.js';
import { runDefaultEncryptionMigration } from '../services/default-encryption-migration.js';
import { reviewInstagramDataRequests } from '../services/instagram-privacy-review.js';
import { reviewWhatsAppDataRequests } from '../services/whatsapp-privacy-review.js';
import { retryReschedulePayments } from '../services/reschedule-payments.js';
import { retryBookingConfirmedAlerts } from '../services/booking-confirmed-alert.js';
import { retryClientCancellationAlerts } from '../services/booking-cancelled-alert.js';
import { retryClientCancellationFees } from '../services/client-cancellation-fee.js';
/**
 * Every background job, in one list.
 *
 * This replaces roughly fifteen `setInterval` calls and nine `setTimeout`
 * startup kicks that used to live inside `app.listen` in index.js. Nothing
 * about what the jobs DO has changed. What changed is when they are called and
 * how we know whether they ran. See lib/scheduler.js for the mechanism.
 *
 * READING THE TABLE
 *   intervalMs      how often the job should SUCCEED. Same cadence as before.
 *   startupDelayMs  do not run in the first N ms of process life. Only used
 *                   where the old code had a deliberate settle delay.
 *   leaseMs         how long a started run is presumed still alive before
 *                   another replica may retry it. Raise it for slow jobs.
 *
 * WHAT THE OLD STARTUP KICKS BECAME
 * Most jobs had a `setTimeout(fn, 30s..240s)` alongside the interval, for one
 * of two reasons:
 *   (a) "the container restarts too often for a 24h interval to mature" , this
 *       is now handled properly. A daily job runs on the first tick after 24h
 *       since its last SUCCESS, restarts included. The kick is not needed.
 *   (b) staggering, so a deploy did not fire everything at once , the
 *       scheduler caps starts per tick instead, which is the same intent
 *       expressed once rather than as a ladder of magic numbers.
 * Where a delay genuinely meant "let the database connections settle first",
 * it is kept as startupDelayMs.
 *
 * TWO JOBS THAT HAD NEVER RUN
 * `trial-expiry` and `surplus-billing` were daily setIntervals with no startup
 * kick, on a service that redeploys most days. setInterval does not fire until
 * a full interval has passed, so neither had any realistic chance of executing
 * in production, and nothing recorded that. Both are safe to run now: they are
 * idempotent, and the scheduler will not run them more than once a day across
 * all replicas. Watch job_runs after the first deploy.
 */
import { registerJob } from '../lib/scheduler.js';

import { processReminders, retryReminderSms } from '../services/notifications.js';
import { cleanupStaleBookings } from '../services/cleanup.js';
import { refreshInstagramTokens } from '../services/instagram-token-refresh.js';
import { expireStaleOutboundSends } from '../services/outbound-expiry.js';
import { expireStaleEscalations } from '../services/escalation-expiry.js';
import { runMoneyMoments } from '../services/money-moments.js';
import { runWeekInReview } from '../services/week-in-review.js';
import { publishScheduledPosts } from '../services/content-scheduler.js';
import { processContentTeamRuns } from '../services/content-team.js';
import { processContentPreparations, recheckDueContent, prepareContentOpportunities } from '../services/content-v2/index.js';
import { runVoiceProfileRefresh } from '../services/voice-profile.js';
import { runAutonomousCycle } from '../services/autonomous-scheduler.js';
import { autoCompletePastAppointments } from '../services/auto-complete.js';
import { runPredictiveNudges } from '../services/predictive-nudge.js';
import { runDailyHeartbeats } from '../services/florrie-heartbeat.js';
import { processEmailQueue, checkTrialExpiry } from '../services/email-sequences.js';
import { processBillingNotices } from '../services/billing-notices.js';
import { processRetryQueue as processWhatsAppRetryQueue } from '../services/whatsapp-retry.js';
import { supabase as signalDb } from '../config.js';
import { pruneSalonSignals } from '../services/salon-links.js';
import { runComeback } from './comeback.js';
import { purgeExpiredConsultationResponses } from './consultation-purge.js';
import { cleanupStripeEvents } from '../services/stripe-cleanup.js';
import { billMonthlySurplus } from '../services/whatsapp-metering.js';
import { runReconciliation } from '../services/reconciliation.js';
import { materialiseDueExpenses } from '../services/recurring-expenses.js';
import {
  processAftercareFollowups,
  processRebookNudges,
  processFollowUpSequences,
} from '../services/automations.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const JOBS = [
  // Preserve the existing scheduler lease across upgrades and both channels.
  { name: 'whatsapp-booking-followup', description: 'check unanswered Instagram and WhatsApp offers once during daytime', intervalMs: 10 * MINUTE, leaseMs: 15 * MINUTE, handler: runBookingFollowups },
  { name: 'founder-access-retention', description: 'remove founder access audit entries older than 90 days', intervalMs: DAY, startupDelayMs: 7 * MINUTE, handler: pruneFounderAccessEvents },
  { name: 'customer-membership-billing', description: 'reconcile customer membership payments and expired checkouts', intervalMs: 5 * MINUTE, leaseMs: 10 * MINUTE, handler: processMembershipBilling },
  { name: 'gift-voucher-commerce', description: 'confirm paid vouchers and retry their receipts', intervalMs: MINUTE, leaseMs: 5 * MINUTE, handler: processGiftVoucherCommerce },
  { name: 'aftercare-cards', description: 'email artist-approved care guidance after completed visits', intervalMs: 5 * MINUTE, handler: processAftercareCards },
  { name: 'content-draft-privacy', description: 'move unpublished Content images to verified private storage', intervalMs: HOUR, startupDelayMs: 3 * MINUTE, leaseMs: 10 * MINUTE, handler: protectContentDrafts },
  { name: 'billing-notices', description: 'check upcoming Stripe charges and retry billing notices', intervalMs: HOUR, startupDelayMs: 2 * MINUTE, leaseMs: 15 * MINUTE, handler: processBillingNotices },
  { name: 'salon-signal-retention', description: 'expire unclaimed links and old campaign signals', intervalMs: DAY, startupDelayMs: 8 * MINUTE, handler: () => pruneSalonSignals(signalDb) },
  { name: 'content-v2-opportunities', description: 'prepare the next week and new permitted opportunities after the owner has started Content', intervalMs: HOUR, leaseMs: 10 * MINUTE, startupDelayMs: 2 * MINUTE, handler: prepareContentOpportunities },
  { name: 'content-v2-preparations', description: 'resume requested posts from their last saved step', intervalMs: MINUTE, leaseMs: 10 * MINUTE, startupDelayMs: MINUTE, handler: processContentPreparations },
  { name: 'content-v2-facts', description: 'recheck prices, availability and permission before posts are due', intervalMs: 10 * MINUTE, leaseMs: 10 * MINUTE, startupDelayMs: MINUTE, handler: recheckDueContent },
  { name: 'whatsapp-business-app-sync', description: 'import owner replies and approved WhatsApp history', intervalMs: MINUTE, leaseMs: 10 * MINUTE, handler: processWhatsAppBusinessApp },
  { name: 'connected-email-inbox', description: 'check connected customer mailboxes', intervalMs: MINUTE, leaseMs: 15 * MINUTE, handler: processConnectedEmails },
  { name: 'salon-email-inbox', description: 'receive salon email and recover interrupted imports', intervalMs: MINUTE, leaseMs: 5 * MINUTE, handler: processSalonEmails },
  { name: 'waitlist-welcome-delivery', description: 'send queued launch waitlist welcome emails', intervalMs: MINUTE, leaseMs: 5 * MINUTE, handler: processWaitlistWelcomes },
  { name: 'value-coaching', description: 'derive weekly insights from completed bookings', intervalMs: HOUR, startupDelayMs: 4 * MINUTE, handler: runValueCoaching },
  { name: 'client-intelligence-refresh', description: 'refresh visit patterns from completed appointments', intervalMs: HOUR, startupDelayMs: 4 * MINUTE, leaseMs: 30 * MINUTE, handler: runClientIntelligenceRefresh },
  { name: 'client-erasure-cleanup', description: 'verify and retry attachment removal for client erasure requests', intervalMs: 5 * MINUTE, handler: retryClientErasures },
  { name: 'account-deletion-cleanup', description: 'resume incomplete account deletion requests', intervalMs: 5 * MINUTE, handler: retryAccountDeletions },
  { name: 'default-encryption-migration', description: 'rewrap existing default credentials after the dedicated key is configured', intervalMs: 5 * MINUTE, startupDelayMs: MINUTE, leaseMs: 10 * MINUTE, handler: runDefaultEncryptionMigration },
  { name: 'whatsapp-privacy-review', description: 'flag WhatsApp privacy requests requiring operator review', intervalMs: HOUR, startupDelayMs: 6 * MINUTE, handler: reviewWhatsAppDataRequests },
  { name: 'instagram-privacy-review', description: 'flag Instagram data requests requiring operator cleanup', intervalMs: HOUR, startupDelayMs: 5 * MINUTE, handler: reviewInstagramDataRequests },
  {
    name: 'reschedule-payment-recovery',
    description: 'return deposits for reschedules that could not be completed',
    intervalMs: 5 * MINUTE,
    handler: retryReschedulePayments,
  },
  {
    name: 'course-checkout-recovery',
    description: 'reconcile expired training checkouts even when new bookings are closed',
    intervalMs: 5 * MINUTE,
    handler: reconcileDueCourseHolds,
  },
  {
    name: 'course-confirmation-delivery',
    description: 'retry pending training student emails and trainer notifications',
    intervalMs: 5 * MINUTE,
    handler: retryCourseNotices,
  },
  {
    name: 'booking-confirmation-delivery',
    description: 'retry recent unsuccessful booking confirmation pushes',
    intervalMs: 5 * MINUTE,
    handler: retryBookingConfirmedAlerts,
  },
  {
    name: 'booking-cancellation-delivery',
    description: 'retry unsuccessful client cancellation notifications',
    intervalMs: 5 * MINUTE,
    handler: retryClientCancellationAlerts,
  },
  { name: 'client-cancellation-payments', description: 'reconcile newly requested cancellation payments', intervalMs: 5 * MINUTE, handler: retryClientCancellationFees },
  {
    name: 'reminders',
    description: '24h appointment reminders',
    intervalMs: HOUR,
    handler: processReminders,
    // The old code deliberately had NO startup kick: running on every boot
    // re-sent the same 24h reminder on every deploy. Due-based scheduling
    // gives the stronger version of that guarantee, at most one pass an hour
    // no matter how often the container restarts, so the intent survives while
    // the missed-hour problem goes away.
  },
  {
    name: 'reminder-sms-fallback',
    description: 'send SMS for failed WhatsApp appointment reminders',
    intervalMs: 2 * MINUTE,
    handler: () => retryReminderSms(),
  },
  {
    name: 'stale-booking-cleanup',
    description: 'auto-cancel unpaid deposit bookings after 15 minutes',
    intervalMs: 5 * MINUTE,
    handler: cleanupStaleBookings,
  },
  {
    name: 'instagram-token-refresh',
    description: 'refresh 60 day Instagram Business Login tokens',
    intervalMs: DAY,
    handler: refreshInstagramTokens,
    startupDelayMs: MINUTE,
  },
  {
    name: 'outbound-expiry',
    description: 'expire proactive sends nobody ever answered',
    intervalMs: 6 * HOUR,
    handler: expireStaleOutboundSends,
  },
  {
    // The same sweep, for the other queue that had never had one. Her inbox
    // escalations had reached 237 open, 107 of them over a month old, each
    // still carrying a draft and an approve button.
    name: 'escalation-expiry',
    description: 'close escalations the conversation has moved past',
    intervalMs: 6 * HOUR,
    handler: expireStaleEscalations,
  },
  {
    name: 'content-scheduler',
    description: 'publish scheduled posts whose time has arrived',
    intervalMs: 5 * MINUTE,
    handler: publishScheduledPosts,
  },
  {
    name: 'content-team',
    description: 'finish explicitly requested content plans, captions and filming scripts',
    intervalMs: MINUTE,
    handler: processContentTeamRuns,
    startupDelayMs: MINUTE,
    leaseMs: 10 * MINUTE,
  },
  {
    name: 'money-moments',
    description: 'evening money moment, fires in the salon local window',
    intervalMs: HOUR,
    handler: runMoneyMoments,
  },
  {
    // Shared one setInterval with money-moments before. Separate jobs now, so
    // one failing cannot silently take the other down with it.
    name: 'week-in-review',
    description: 'weekly review, fires in the salon local window',
    intervalMs: HOUR,
    handler: runWeekInReview,
  },
  {
    // Keep the durable job identity. Check hourly, rebuild only after new writing.
    name: 'voice-profile-refresh-v2',
    description: 'measure each beautician own writing style from her own messages',
    intervalMs: HOUR,
    handler: runVoiceProfileRefresh,
    startupDelayMs: 5 * MINUTE,
    leaseMs: 30 * MINUTE,
  },
  {
    name: 'review-requests-v2',
    description: 'review requests after owner-confirmed visits',
    intervalMs: 10 * MINUTE, startupDelayMs: 2 * MINUTE, leaseMs: 15 * MINUTE,
    handler: async () => { await scheduleCompletedReviewVisits(); return processReviewRequests(); },
  },
  {
    name: 'autonomous-cycle',
    description: 'rebook nudges, gap posts, unanswered messages',
    intervalMs: 2 * HOUR,
    handler: runAutonomousCycle,
    startupDelayMs: 30 * 1000,
    leaseMs: 30 * MINUTE,
  },
  {
    name: 'predictive-nudges',
    description: 'daily predictive nudge scan',
    intervalMs: DAY,
    handler: runPredictiveNudges,
    startupDelayMs: MINUTE,
  },
  {
    name: 'auto-complete',
    description: 'mark past appointments completed and log takings',
    intervalMs: 10 * MINUTE,
    handler: autoCompletePastAppointments,
    startupDelayMs: 45 * 1000,
  },
  {
    name: 'daily-heartbeat',
    description: 'once-daily passive checks that populate the Hub feed',
    intervalMs: DAY,
    handler: runDailyHeartbeats,
    startupDelayMs: 75 * 1000,
  },
  {
    name: 'email-queue',
    description: 'send due sequence emails',
    intervalMs: 15 * MINUTE,
    handler: processEmailQueue,
    startupDelayMs: 45 * 1000,
  },
  {
    // NEVER RAN IN PRODUCTION. Daily setInterval, no startup kick, on a
    // container that rarely lived 24 hours.
    name: 'trial-expiry',
    description: 'warn trials that are about to end',
    intervalMs: DAY,
    handler: checkTrialExpiry,
  },
  {
    name: 'whatsapp-retry',
    description: 'retry WhatsApp number registration once Meta releases cooldowns',
    intervalMs: 5 * MINUTE,
    handler: processWhatsAppRetryQueue,
    startupDelayMs: 90 * 1000,
  },
  {
    name: 'comeback',
    description: 're-engage lapsed clients',
    intervalMs: DAY,
    handler: runComeback,
    startupDelayMs: 2 * MINUTE,
    leaseMs: 30 * MINUTE,
  },
  {
    // NEVER RAN IN PRODUCTION, same reason as trial-expiry. Its own comment
    // even recorded that the per-boot run had been removed because frequent
    // deploys caused many billing passes a day. Once removed, the daily
    // interval was the only trigger left, and it never matured.
    //
    // Safe now: the rows are claimed optimistically (billed=true gated on
    // billed=false) so an overlap cannot double-bill, and this scheduler
    // guarantees one run a day across every replica rather than one a deploy.
    name: 'surplus-billing',
    description: 'bill completed months over the 120 message allowance',
    intervalMs: DAY,
    handler: billMonthlySurplus,
    leaseMs: 30 * MINUTE,
  },
  {
    name: 'stripe-events-cleanup',
    description: 'prune stripe_events rows past TTL',
    intervalMs: DAY,
    handler: cleanupStripeEvents,
    startupDelayMs: 3 * MINUTE,
  },
  {
    // Rent, insurance and the software subscription were being retyped every
    // month, or forgotten, which makes the profit figure wrong in her favour.
    // Check hourly so a cost due today appears today, without waiting for a
    // daily job's anniversary. Most passes have nothing to record.
    //
    // Safe to run on any schedule: the pass is idempotent (unique index on
    // expenses (recurring_expense_id, date), a read-before-write guard, and a
    // cursor that only advances once the row exists), and this scheduler
    // guarantees one replica at a time.
    name: 'recurring-expenses',
    description: 'turn due regular costs into real expense rows',
    intervalMs: HOUR,
    handler: materialiseDueExpenses,
    startupDelayMs: 2 * MINUTE,
    leaseMs: 15 * MINUTE,
  },
  {
    // THREE SETTINGS PAGES THAT DID NOTHING
    //
    // services/automations.js exported five processors and not one of them was
    // in this list. Nothing imported them except createBookingSuggestion, which
    // is a different function on a different path. So the Aftercare page, the
    // rebook button on a completed appointment, and the Sequences tab of
    // AutomationRules were all forms Ellie could fill in that no process ever
    // read back. Two of the five are now deleted rather than registered (an
    // ungated duplicate of review-requests.js, and a rules engine whose table
    // cannot hold a row); the file header explains both. These three are the
    // ones that are real.
    //
    // Hourly, all three. Each looks for work in a window ending now, on the
    // SALON's clock, and the window is deliberately wider than the cadence:
    // ends_at is wall time, so an hour-wide window loses an hour of finished
    // appointments every spring when the clocks go forward. Both passes dedupe
    // on a table, so the overlap costs nothing. A slower cadence would still
    // step over items that were due in between.
    name: 'aftercare-followups',
    description: 'send aftercare messages the configured hours after a visit',
    intervalMs: HOUR,
    handler: processAftercareFollowups,
    startupDelayMs: 2 * MINUTE,
  },
  {
    // The queue Ellie fills herself: "Send rebook reminder in 4 weeks" on a
    // completed appointment. reminder_date is a DATE, so a run any time that
    // day picks it up; hourly just means it goes out at a sensible hour rather
    // than whenever the container last booted.
    //
    // Nothing has ever read this table, so the first run after this deploy
    // meets every row the salon has ever written. The processor holds the
    // floor and the batch limit that keeps that from becoming hundreds of
    // stale drafts two minutes after boot; see REBOOK_MAX_AGE_DAYS in
    // services/automations.js. The startup delay below is not the protection
    // and was never enough to be.
    name: 'rebook-reminder-queue',
    description: 'send the rebook nudges Ellie scheduled from the diary',
    intervalMs: HOUR,
    handler: processRebookNudges,
    startupDelayMs: 2 * MINUTE,
  },
  {
    // Two phases in one pass: enrol appointments recently completed, then send
    // any enrolment whose next step is due. The enrolment window is three
    // hours of SALON WALL TIME against an hourly run, so a missed hour is
    // picked up on the next pass instead of being lost; the enrolment dedup on
    // (sequence_id, appointment_id) is what makes the overlap free. Slowing
    // this job past the window is what would start losing enrolments.
    name: 'follow-up-sequences',
    description: 'enrol completed appointments and send due sequence steps',
    intervalMs: HOUR,
    handler: processFollowUpSequences,
    startupDelayMs: 3 * MINUTE,
    leaseMs: 15 * MINUTE,
  },
  {
    // Health answers on forms nobody ever completed. expires_at had a comment
    // saying "auto-expire after 7 days" and no reader; see jobs/consultation-purge.js
    // for why only never-completed rows are swept.
    name: 'consultation-purge',
    description: 'clear answers off consultation forms whose link expired unanswered',
    intervalMs: DAY,
    handler: purgeExpiredConsultationResponses,
    startupDelayMs: 3 * MINUTE,
    leaseMs: 15 * MINUTE,
  },
  {
    // Reports, never repairs. Already wrapped in recordJobRun before this
    // scheduler existed; the wrapping now comes from the scheduler instead so
    // there is exactly one place that stamps job_runs.
    name: 'reconciliation',
    description: 'nightly Stripe versus ledger money reconciliation',
    intervalMs: DAY,
    handler: runReconciliation,
    startupDelayMs: 4 * MINUTE,
    leaseMs: 30 * MINUTE,
  },
];

/** Register the lot. Call once, before startScheduler(). */
export function registerAllJobs() {
  for (const job of JOBS) registerJob(job);
  return JOBS.length;
}
