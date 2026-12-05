import { createHash } from 'node:crypto';
import { supabase } from '../config.js';
import { erasureAssets } from './client-erasure.js';

// This is a controller review pack. Keep its existing top-level client,
// appointments, messages, transactions and consultation_responses keys.
// New columns are private until someone adds them to this reviewed allowlist.
const FIELDS = Object.fromEntries(Object.entries({
  clients: 'id beautician_id first_name last_name email phone whatsapp_id instagram_id instagram_username instagram_redirect_sent_at preferred_channel marketing_consent marketing_consent_at marketing_opted_out_at health_data_consent health_data_consent_at preferences life_events communication_patterns avg_rebooking_days lateness_score lateness_count no_show_count total_spend_cents total_visits status last_visit_at next_expected_visit dormant_since notes imported_from external_id tags date_of_birth messaging_autonomy archived_at blocked_at deleted_at created_at updated_at',
  appointments: 'id beautician_id client_id treatment_id extra_treatment_ids starts_at ends_at duration_minutes buffer_minutes extra_padding_minutes status price_cents deposit_cents deposit_amount_cents deposit_status deposit_paid no_show_fee_cents no_show_fee_charged no_showed_at booked_via ai_booked cancelled_at cancellation_reason client_notes beautician_notes client_email completed_at payment_type payment_method payment_expires_at policy_snapshot late_cancel_charged photo_consent discount_cents package_redemption policy_fee_charged_at policy_fee_amount_cents rescheduled_at confirmation_sent_at rescheduled_from late_reschedule_charged reschedule_count completion_payment_unpaid created_at updated_at',
  salon_profile_links: 'created_at expires_at requested_at approved_at',
  content_enquiries: 'created_at message_id campaign_id',
  messages: 'id client_id channel direction content media_type ai_handled ai_confidence ai_intent ai_response tone_match_score escalated escalated_reason resolved resolved_at digital_employee authored_by send_status delivered_at read_at is_junk junk_reason template_name created_at',
  transactions: 'id client_id appointment_id amount_cents type description payment_method status tax_year created_at',
  consultation_responses: 'id client_id appointment_id form_id answers signature_data form_snapshot booking_care status completed_at expires_at purged_at created_at',
  consultations: 'id client_id appointment_id treatment_id status notes medical_notes consent_given consent_at scheduled_at completed_at created_at updated_at',
  patch_tests: 'id client_id appointment_id parent_appointment_id treatment_id treatment_category covered_treatment_ids product_used test_date result reaction_notes expires_at status suggested_slot confirmed_at auto_booked performed_at created_at updated_at',
  photo_consents: 'id client_id consent_type granted granted_at revoked_at signature_data notes status permitted_uses method expires_at created_at updated_at',
  form_submissions: 'id client_id appointment_id form_id responses submitted_at created_at',
  client_intelligence: 'id client_id rebooking_rhythm_days rebooking_consistency next_predicted_visit preferred_days preferred_times favourite_treatments treatment_combos avg_spend_cents price_sensitivity avg_response_time_minutes preferred_contact_time reactivation_responsiveness is_pregnant wedding_date birthday contraindications updated_at',
  voice_metrics: 'id client_id draft_text sent_text similarity untouched created_at',
  outbound_sends: 'id client_id message_type tier channel status reason body created_at decided_at',
  appointment_reminder_deliveries: 'id client_id appointment_id message_type appointment_starts_at phone body state expires_at created_at updated_at',
  aftercare_card_deliveries: 'id client_id appointment_id card_id appointment_ends_at due_at state sent_at last_error created_at',
  booking_conversations: 'id client_id appointment_id step treatment_id extra_treatment_ids offered asked_count expires_at created_at updated_at',
  booking_suggestions: 'id client_id message_id treatment_name suggested_date suggested_time source status reviewed_at created_at',
  client_portal_tokens: 'id client_id email expires_at used_at created_at',
  rebook_reminders: 'id client_id appointment_id treatment_id remind_after_days reminder_date message message_template channel sent is_active created_at updated_at',
  follow_up_enrollments: 'id client_id appointment_id sequence_id enrolled_at current_step next_send_at status',
  waitlist: 'id client_id treatment_id preferred_days preferred_time_start preferred_time_end preferred_time status offered_at responded_at priority_score priority notes notify_count notified_at last_notified_at deposit_held deposit_amount_cents max_wait_days offer_expires_at created_at expires_at',
  reviews: 'id client_id appointment_id platform rating comment response responded_at is_public created_at',
  payment_links: 'id client_id appointment_id amount_cents description status paid_at expires_at created_at',
  reschedule_payment_operations: 'id client_id appointment_id old_starts_at old_ends_at new_starts_at new_ends_at amount_cents status created_at updated_at',
  client_packages: 'id client_id package_id sessions_used sessions_total purchased_at expires_at status created_at',
  membership_subscriptions: 'id client_id membership_id status started_at next_billing_at cancelled_at created_at',
  loyalty_points: 'id client_id appointment_id points reason balance_after created_at',
  _backup_client_notes_20260803: 'id client_notes backed_up_at',
  deleted_appointments: 'id client_id starts_at status price_cents deposit_paid deleted_at',
  ai_actions: 'id client_id appointment_id message_id action_type digital_employee summary confidence autonomous outcome status notification_sent notification_text created_at',
  knowledge_suggestions: 'id source_message_id status category title content evidence knowledge_entry_id created_at updated_at',
  knowledge_entries: 'id category title content is_active created_at updated_at',
  client_tags: 'id name color created_at',
  completion_receipt_events: 'id appointment_id transaction_id action recorded_at',
  money_receipt_confirmations: 'transaction_id payment_method received_on amount_cents recorded_at',
  content_posts: 'id client_id consent_id treatment_id caption prepared_caption hashtags prepared_hashtags platform post_type kind status approved_at scheduled_for posted_at permission_status format created_at updated_at deleted_at',
  content_voice_rules: 'id kind from_text to_text value source_post_id learned_at forgotten_at',
  review_post_permissions: 'post_id review_id approved_at',
  referrals: 'id status referrer_reward_cents referred_reward_cents created_at completed_at',
  gift_voucher_redemptions: 'id appointment_id amount_cents restored_cents created_at',
  gift_vouchers: 'id amount_cents remaining_cents status purchased_at expires_at redeemed_at created_at',
  campaigns: 'id type name status approved_at sent_at created_at',
  client_erasure_jobs: 'id client_id status storage_verified requested_at completed_at',
  whatsapp_delivery_receipts: 'message_id status provider_at error_code updated_at',
  sms_provider_deliveries: 'id message_type state created_at checked_at',
}).map(([key, value]) => [key, value.split(' ')]));

const DIRECT_TABLES = [
  'appointments', 'messages', 'transactions', 'consultation_responses', 'consultations',
  'patch_tests', 'photo_consents', 'form_submissions', 'client_intelligence', 'voice_metrics',
  'outbound_sends', 'appointment_reminder_deliveries', 'aftercare_card_deliveries', 'booking_conversations', 'booking_suggestions',
  'client_portal_tokens', 'rebook_reminders', 'follow_up_enrollments', 'waitlist', 'reviews',
  'payment_links', 'reschedule_payment_operations', 'client_packages', 'membership_subscriptions',
  'loyalty_points', 'deleted_appointments', 'ai_actions', 'client_erasure_jobs',
];
const APPOINTMENT_TABLES = ['transactions', 'consultation_responses', 'reviews', 'payment_links',
  'reschedule_payment_operations', 'ai_actions'];
const MEDIA_FIELDS = {
  messages: ['media_url'], consultations: ['photos'], patch_tests: ['photo_url'],
  content_posts: ['image_url', 'before_url', 'after_url', 'media', 'history', 'alternatives', 'last_revision', 'reel'],
};
const MEDIA_KEYS = new Set(['url', 'path', 'image_url', 'before_url', 'after_url', 'before', 'after', 'media', 'photos', 'layout', 'alternatives', 'history', 'last_revision', 'reel', 'scenes', 'frames', 'thumbnail_url', 'video_url']);
const SECRET_KEY = /(?:token|secret|password|authorization|api_?key|publish_?key|lease|checkout|management|payment_method_id|recipient_hash)/i;
const LINK = /https?:\/\/[^\s<>"']+/gi;
const LINK_NOTICE = '[link withheld for controller review]';

export class ClientExportError extends Error {
  constructor(code, section) {
    super('Could not prepare the client review export.');
    this.code = code;
    this.section = section;
  }
}
const fail = (code, section) => { throw new ClientExportError(code, section); };
const unique = rows => [...new Map(rows.map(row => [row.id, row])).values()];
const ids = rows => rows.map(row => row.id).filter(Boolean);
const values = (rows, key) => [...new Set(rows.map(row => row[key]).filter(Boolean))];

// User-entered form JSON stays useful, but embedded credentials, foreign-client
// objects and URLs must not turn an export into an access-link distribution API.
function clean(value, context, key = '', depth = 0) {
  if (depth > 40) fail('EXPORT_REVIEW_REQUIRED', 'nested_data');
  if (typeof value === 'string') {
    if (/^(?:data:|blob:)/i.test(value) && key !== 'signature_data') return '[embedded file: controller review]';
    return value.replace(LINK, LINK_NOTICE);
  }
  if (Array.isArray(value)) return value.map(item => clean(item, context, key, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (value.client_id && value.client_id !== context.clientId
      || value.beautician_id && value.beautician_id !== context.ownerId) return '[other person’s record withheld]';
  return Object.fromEntries(Object.entries(value)
    .filter(([name]) => !SECRET_KEY.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name))
    .map(([name, item]) => [name, clean(item, context, name, depth + 1)]));
}
function project(table, row, context) {
  return clean(Object.fromEntries(FIELDS[table].filter(key => key in row
    && (!context.references?.[key] || row[key] == null || context.references[key].has(row[key])))
    .map(key => [key, row[key]])), context);
}

function mediaStrings(value, result = new Set(), depth = 0) {
  if (depth > 40) fail('EXPORT_REVIEW_REQUIRED', 'attachments');
  if (typeof value === 'string') {
    if (/^(?:https?:|data:|blob:)/i.test(value) || /^[a-z0-9_-]+\//i.test(value)) result.add(value);
  } else if (Array.isArray(value)) value.forEach(item => mediaStrings(item, result, depth + 1));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
    if (MEDIA_KEYS.has(key)) mediaStrings(item, result, depth + 1);
  }
  return result;
}

// Only exact scalar references in saved media can establish a graph edge. A
// person's name, email, caption or a substring match cannot establish identity.
function scalarStrings(value, found = new Set(), depth = 0) {
  if (depth > 40) fail('EXPORT_REVIEW_REQUIRED', 'content_posts');
  if (typeof value === 'string') found.add(value);
  else if (Array.isArray(value)) value.forEach(item => scalarStrings(item, found, depth + 1));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => scalarStrings(item, found, depth + 1));
  return found;
}

export function createClientDataExportService({ db = supabase, base = process.env.SUPABASE_URL,
  pageSize = 500, maxRows = 100_000, maxBytes = 32 * 1024 * 1024, now = () => new Date() } = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('Invalid export page size');
  return {
    async read(owner, clientId) {
      const ownerId = owner?.id;
      if (!ownerId || !clientId) fail('EXPORT_NOT_FOUND', 'client');
      const context = { ownerId, clientId };
      const startedAt = now().toISOString();
      let readRows = 0, readBytes = 0;
      const checked = async (query, section) => {
        let result;
        try { result = await query; } catch { fail('EXPORT_READ_FAILED', section); }
        if (!result || result.error) fail('EXPORT_READ_FAILED', section);
        return result;
      };
      const getClient = async () => {
        const { data } = await checked(db.from('clients').select('*').eq('beautician_id', ownerId).eq('id', clientId).maybeSingle(), 'client');
        if (!data) fail('EXPORT_NOT_FOUND', 'client');
        if (data.id !== clientId || data.beautician_id !== ownerId) fail('EXPORT_SCOPE_FAILED', 'client');
        return data;
      };
      const client = await getClient();
      readBytes += Buffer.byteLength(JSON.stringify(client));
      if (readBytes > maxBytes) fail('EXPORT_REVIEW_REQUIRED', 'client');

      async function readAll(table, configure = query => query, { ownerScoped = true, key = 'id' } = {}) {
        const rows = [], seen = new Set();
        let expected;
        for (let offset = 0; ; ) {
          let query = db.from(table).select('*', { count: 'exact' });
          if (ownerScoped) query = query.eq('beautician_id', ownerId);
          query = configure(query).order(key, { ascending: true }).range(offset, offset + pageSize - 1);
          const { data, count } = await checked(query, table);
          if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) fail('EXPORT_READ_FAILED', table);
          if (expected === undefined) expected = count;
          if (count !== expected) fail('EXPORT_CHANGED', table);
          if (expected > maxRows || readRows + data.length > maxRows) fail('EXPORT_REVIEW_REQUIRED', table);
          readRows += data.length;
          readBytes += Buffer.byteLength(JSON.stringify(data));
          if (readBytes > maxBytes) fail('EXPORT_REVIEW_REQUIRED', table);
          for (const row of data) {
            if (row[key] === undefined || row[key] === null || seen.has(row[key])) fail('EXPORT_CHANGED', table);
            if (ownerScoped && row.beautician_id !== ownerId) fail('EXPORT_SCOPE_FAILED', table);
            seen.add(row[key]);
            rows.push(row);
          }
          offset += data.length;
          if (offset === expected) return rows;
          if (!data.length || offset > expected) fail('EXPORT_CHANGED', table);
          // Continue after a short page: a project's API row cap can be smaller
          // than our requested range. Exact counts prevent silent truncation.
        }
      }
      async function byIds(table, column, references, options) {
        const rows = [];
        const referencesSet = [...new Set(references)];
        for (let start = 0; start < referencesSet.length; start += 100) {
          const batch = referencesSet.slice(start, start + 100);
          const page = await readAll(table, query => query.in(column, batch), options);
          if (page.some(row => !batch.includes(row[column]))) fail('EXPORT_SCOPE_FAILED', table);
          rows.push(...page);
        }
        return rows;
      }
      const raw = {};
      // Bound concurrent reads so a large client cannot monopolise the pool.
      for (let start = 0; start < DIRECT_TABLES.length; start += 6) {
        await Promise.all(DIRECT_TABLES.slice(start, start + 6).map(async table => {
          raw[table] = await readAll(table, query => query.eq('client_id', clientId));
          if (raw[table].some(row => row.client_id !== clientId)) fail('EXPORT_SCOPE_FAILED', table);
        }));
      }
      // Include the association for either side, never the other identity or invite.
      raw.salon_profile_links = unique([
        ...await byIds('salon_profile_links','thread_id',[clientId]),
        ...await byIds('salon_profile_links','client_id',[clientId]),
      ]);
      raw.content_enquiries = await byIds('content_enquiries','client_id',[clientId],{key:'message_id'});
      const appointmentIds = [...ids(raw.appointments), ...ids(raw.deleted_appointments)];
      const appointmentSet = new Set(appointmentIds);
      raw._backup_client_notes_20260803 = await byIds('_backup_client_notes_20260803', 'id', appointmentIds, { ownerScoped: false });
      for (const table of APPOINTMENT_TABLES) {
        const linked = await byIds(table, 'appointment_id', appointmentIds);
        raw[table] = unique([...raw[table], ...linked.filter(row => !row.client_id || row.client_id === clientId)]);
      }
      const messageIds = ids(raw.messages);
      for (const table of ['ai_actions', 'booking_suggestions']) {
        const linked = await byIds(table, 'message_id', messageIds);
        raw[table] = unique([...raw[table], ...linked.filter(row => !row.client_id || row.client_id === clientId)]);
      }
      raw.knowledge_suggestions = await byIds('knowledge_suggestions', 'source_message_id', messageIds);
      raw.knowledge_entries = await byIds('knowledge_entries', 'id', values(raw.knowledge_suggestions, 'knowledge_entry_id'));
      const learnedSources = await byIds('knowledge_suggestions', 'knowledge_entry_id', ids(raw.knowledge_entries));
      const messageSet = new Set(messageIds);
      const mixedKnowledge = new Set(learnedSources.filter(row => !messageSet.has(row.source_message_id)).map(row => row.knowledge_entry_id));
      const assignments = await readAll('client_tag_assignments', query => query.eq('client_id', clientId), { ownerScoped: false });
      if (assignments.some(row => row.client_id !== clientId)) fail('EXPORT_SCOPE_FAILED', 'client_tag_assignments');
      raw.client_tags = await byIds('client_tags', 'id', values(assignments, 'tag_id'));
      raw.completion_receipt_events = await byIds('completion_receipt_events', 'appointment_id', appointmentIds);
      raw.money_receipt_confirmations = await byIds('money_receipt_confirmations', 'transaction_id', ids(raw.transactions), { key: 'transaction_id' });
      raw.review_post_permissions = await byIds('review_post_permissions', 'review_id', ids(raw.reviews), { key: 'post_id' });
      raw.referrals = unique([
        ...await readAll('referrals', query => query.eq('referrer_id', clientId)),
        ...await readAll('referrals', query => query.eq('referred_id', clientId)),
      ]);
      raw.gift_voucher_redemptions = await byIds('gift_voucher_redemptions', 'appointment_id', appointmentIds);
      raw.gift_vouchers = await readAll('gift_vouchers', query => query.eq('redeemed_by', clientId));
      raw.campaigns = await readAll('campaigns', query => query.contains('target_client_ids', [clientId]));

      const allPosts = await readAll('content_posts');
      const postIds = new Set(ids(allPosts));
      const consentIds = new Set(ids(raw.photo_consents));
      const reviewPostIds = new Set(raw.review_post_permissions.map(row => row.post_id));
      const sourceRefs = new Map(allPosts.map(row => [row.id,
        new Set([...scalarStrings([row.media, row.history, row.alternatives, row.last_revision, row.reel, row.claims])].filter(value => postIds.has(value)))]));
      const postsById = new Map(allPosts.map(row => [row.id, row]));
      const descendants = new Map(), imagePosts = new Map();
      for (const row of allPosts) {
        for (const source of sourceRefs.get(row.id)) {
          if (!descendants.has(source)) descendants.set(source, new Set());
          descendants.get(source).add(row.id);
        }
        if (row.image_url) {
          if (!imagePosts.has(row.image_url)) imagePosts.set(row.image_url, new Set());
          imagePosts.get(row.image_url).add(row.id);
        }
      }
      // Visit each source edge and image group once. Long chains and cycles
      // must not turn an export into repeated whole-salon scans.
      const walk = (seeds, within) => {
        const found = new Set(seeds), queue = [...found], seenImages = new Set();
        const add = id => { if (!found.has(id) && (!within || within.has(id))) { found.add(id); queue.push(id); } };
        for (let i = 0; i < queue.length; i++) {
          const id = queue[i], image = postsById.get(id)?.image_url;
          for (const child of descendants.get(id) || []) add(child);
          if (image && !seenImages.has(image)) {
            seenImages.add(image);
            for (const sibling of imagePosts.get(image) || []) add(sibling);
          }
        }
        return found;
      };
      const selected = walk(allPosts.filter(row => row.client_id === clientId || consentIds.has(row.consent_id) || reviewPostIds.has(row.id)).map(row => row.id));

      // A derived post may combine several people's photos. Its metadata helps
      // the controller locate it, but the caption and media need human review.
      const mixedPosts = walk(allPosts.filter(row => selected.has(row.id) && (
        row.client_id && row.client_id !== clientId
        || row.consent_id && !consentIds.has(row.consent_id)
        || [...sourceRefs.get(row.id)].some(id => !selected.has(id))
      )).map(row => row.id), selected);
      raw.content_posts = allPosts.filter(row => selected.has(row.id) && !mixedPosts.has(row.id));
      raw.content_voice_rules = await byIds('content_voice_rules', 'source_post_id', ids(raw.content_posts));

      const whatsappMessages = raw.messages.filter(row => row.channel === 'whatsapp' && row.direction === 'outbound');
      const whatsappIds = [...values(raw.appointment_reminder_deliveries, 'whatsapp_message_id'),
        ...values(whatsappMessages, 'external_message_id'), ...values(whatsappMessages, 'whatsapp_message_id')];
      raw.whatsapp_delivery_receipts = await byIds('whatsapp_delivery_receipts', 'message_id', whatsappIds, { ownerScoped: false, key: 'message_id' });
      // sms-deliveries.js stores smsworks:<local ledger UUID> on messages and
      // reminders, not the upstream provider_message_id. Do not match by phone.
      const smsReferences = [...values(raw.appointment_reminder_deliveries, 'sms_message_id'),
        ...values(raw.messages.filter(row => row.channel === 'sms' && row.direction === 'outbound'), 'external_message_id')];
      const smsIds = smsReferences.map(value => /^smsworks:([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.exec(value)?.[1]).filter(Boolean);
      raw.sms_provider_deliveries = await byIds('sms_provider_deliveries', 'id', smsIds);

      context.references = {
        appointment_id: appointmentSet, parent_appointment_id: appointmentSet,
        message_id: new Set(messageIds), source_message_id: new Set(messageIds),
        consent_id: consentIds, transaction_id: new Set(ids(raw.transactions)),
        post_id: new Set(ids(raw.content_posts)), source_post_id: new Set(ids(raw.content_posts)),
        review_id: new Set(ids(raw.reviews)), knowledge_entry_id: new Set(ids(raw.knowledge_entries)),
      };

      const pack = Object.fromEntries(Object.entries(raw).map(([table, rows]) => [table, rows.map(row => project(table, row, context))]));
      pack.knowledge_entries = pack.knowledge_entries.map(row => mixedKnowledge.has(row.id)
        ? { id: row.id, is_active: row.is_active, controller_review_required: true } : row);
      // Provider message IDs locate a delivery, but are not needed in the pack.
      pack.whatsapp_delivery_receipts = raw.whatsapp_delivery_receipts.map(row => ({ ...project('whatsapp_delivery_receipts', row, context), message_id: undefined,
        reminder_ids: raw.appointment_reminder_deliveries.filter(reminder => reminder.whatsapp_message_id === row.message_id).map(reminder => reminder.id),
        message_ids: whatsappMessages.filter(message => [message.external_message_id, message.whatsapp_message_id].includes(row.message_id)).map(message => message.id) }));
      pack.referrals = raw.referrals.map(row => ({ ...project('referrals', row, context), role: row.referrer_id === clientId ? 'referrer' : 'referred' }));
      pack.gift_vouchers = pack.gift_vouchers.map(row => ({ ...row, relationship: 'redeemed_by_client', third_party_details_withheld: true }));
      pack.campaigns = pack.campaigns.map(row => ({ ...row, client_was_targeted: true, other_recipients_withheld: true }));

      const financialSnapshot = (snapshot, transactionId) => {
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
        if (snapshot.client_id && snapshot.client_id !== clientId || snapshot.beautician_id && snapshot.beautician_id !== ownerId
          || snapshot.appointment_id && !appointmentSet.has(snapshot.appointment_id)
          || snapshot.id && snapshot.id !== transactionId) return { controller_review_required: true };
        return project('transactions', snapshot, context);
      };
      for (const table of ['completion_receipt_events', 'money_receipt_confirmations']) pack[table] = raw[table].map((row, index) => ({
        ...pack[table][index], original_transaction: financialSnapshot(row.original_transaction, row.transaction_id),
      }));
      pack.deleted_appointments = raw.deleted_appointments.map((row, index) => ({ ...pack.deleted_appointments[index],
        row_snapshot: row.row_snapshot?.client_id && row.row_snapshot.client_id !== clientId
          || row.row_snapshot?.beautician_id && row.row_snapshot.beautician_id !== ownerId
          || row.row_snapshot?.id && row.row_snapshot.id !== row.id
          ? { controller_review_required: true } : project('appointments', row.row_snapshot || {}, context),
      }));

      const attachments = new Map();
      for (const [table, fields] of Object.entries(MEDIA_FIELDS)) for (const row of raw[table]) for (const field of fields) {
        for (const reference of mediaStrings(row[field])) {
          const id = createHash('sha256').update(reference).digest('hex');
          if (!attachments.has(id)) {
            const { objects } = erasureAssets({ beautician_id: ownerId, auth_id: owner.auth_id, assets: [reference] }, base);
            attachments.set(id, { id, kind: objects.length ? 'stored_file' : /^(?:data:|blob:)/i.test(reference) ? 'embedded_file' : 'external_or_unverified',
              ...(objects.length ? objects[0] : {}), file_bytes_included: false, availability_verified: false, sources: [] });
          }
          attachments.get(id).sources.push({ table, record_id: row.id, field });
        }
      }
      // Compare again after the reads so deletion or profile changes during the
      // export cannot produce a stale pack. Other tables are not an SQL snapshot.
      if (JSON.stringify(await getClient()) !== JSON.stringify(client)) fail('EXPORT_CHANGED', 'client');
      return {
        exported_at: now().toISOString(), client: project('clients', client, context), ...pack,
        attachments: [...attachments.values()],
        coverage: {
          version: 2, purpose: 'salon_controller_review', read_started_at: startedAt,
          association: 'Exact client IDs and owner-scoped appointment, message, consent, review and saved media references. No name, email or phone matching.',
          row_counts: Object.fromEntries(Object.entries(pack).map(([table, rows]) => [table, rows.length])),
          mixed_content_posts_withheld: mixedPosts.size,
          mixed_knowledge_entries_withheld: mixedKnowledge.size,
          file_bytes_included: false, atomic_database_snapshot: false,
          controller_review_required: true,
          manual_review: [
            'Review free text, health data and mixed-person records before disclosing this pack.',
            'Retrieve and review the listed files through authorised storage access; this export contains a manifest, not file bytes or access links.',
            'Review provider-held data, published content, backups and logs through their separate processes. The known appointment-note repair table is included when linked to this client.',
            'Review training enrolments, imported records and manually copied text that have no proven client link. Names, emails and phone numbers may be shared.',
            'Review standalone membership purchases and voucher buyer or recipient records separately. Confirm identity before disclosure, cancellation or erasure; a matching email is not proof of identity.',
            'Review salon-wide voice profiles, Content preparation/team snapshots, voice notes and mixed-source Content revisions; this pack does not disclose their shared payloads.',
            'Credentials, URLs, provider transport and payment identifiers, unreviewed columns and other recipients’ details are withheld. The pack is input to the salon’s access-response review.',
          ],
        },
      };
    },
  };
}

export const clientDataExport = createClientDataExportService();
