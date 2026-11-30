import { describe, expect, it, vi } from 'vitest';
import { createClientDataExportService } from '../../src/services/client-data-export.js';

const owner = { id: 'salon-one', auth_id: 'auth-one' };
const base = 'https://example.supabase.co';
const clientId = 'client-one';
const smsId = '11223344-5566-7788-9900-aabbccddeeff';
const row = (id, extra = {}) => ({ id, beautician_id: owner.id, client_id: clientId, ...extra });
const privateUrl = (key, token = 'SIGNATURE_SECRET') => `${base}/storage/v1/object/sign/florrie-private/${key}?token=${token}`;

// Match PostgREST's filtering, inclusive range, count before range and stable
// ordering. Hooks can model a failing later page or concurrent database writes.
function fixture(extra = {}, options = {}) {
  const tables = { clients: [row(clientId, { first_name: 'Fixture', notes: 'latex allergy' })], ...extra };
  const calls = [];
  let clientReads = 0;
  const db = { from(table) {
    const filters = [];
    let range = [0, Infinity], ordering, countRequested;
    const query = {
      select(_columns, opts) { countRequested = opts?.count; return query; },
      eq(key, value) { filters.push(['eq', key, value]); return query; },
      in(key, value) { filters.push(['in', key, value]); return query; },
      contains(key, value) { filters.push(['contains', key, value]); return query; },
      order(key) { ordering = key; return query; },
      range(start, end) { range = [start, end]; return query; },
      maybeSingle() { return settle(true); },
      then(resolve, reject) { return settle(false).then(resolve, reject); },
    };
    async function settle(single) {
      const call = { table, filters, range, ordering, single, countRequested };
      calls.push(call);
      if (table === 'clients') clientReads++;
      const override = await options.hook?.({ ...call, tables, clientReads });
      if (override) return override;
      const matching = (tables[table] || []).filter(item => filters.every(([op, key, value]) =>
        op === 'eq' ? item[key] === value : op === 'in' ? value.includes(item[key]) : value.every(v => item[key]?.includes(v))));
      const count = matching.length;
      if (ordering) matching.sort((a, b) => a[ordering] < b[ordering] ? -1 : a[ordering] > b[ordering] ? 1 : 0);
      const cap = options.serverCap || Infinity;
      const data = structuredClone(matching.slice(range[0], Math.min(range[1] + 1, range[0] + cap)));
      return { data: single ? data[0] || null : data, count, error: null };
    }
    return query;
  }, storage: { from: vi.fn(() => { throw new Error('Export must not sign or fetch files'); }) } };
  const service = createClientDataExportService({ db, base, ...options.service });
  return { read: () => service.read(owner, clientId), calls, tables, db, service };
}

describe('client controller review export', () => {
  it('preserves existing pack keys and includes derived health, consent, intelligence, messages and financial records', async () => {
    const f = fixture({
      appointments: [row('appointment-one', { client_notes: 'Treatment note' })],
      messages: [row('message-one', { content: 'Client words' })],
      consultation_responses: [row('response-one', { answers: { allergy: 'latex' }, signature_data: 'data:image/png;base64,signature', token: 'FORM_SECRET' })],
      consultations: [row('consultation-one', { medical_notes: 'Pregnancy recorded' })],
      patch_tests: [row('patch-one', { result: 'reaction', reaction_notes: 'Redness' })],
      photo_consents: [row('consent-one', { granted: true })],
      client_intelligence: [row('intelligence-one', { is_pregnant: true })],
      transactions: [row('transaction-one', { client_id: null, appointment_id: 'appointment-one', amount_cents: 7500 })],
      payment_links: [row('link-one', { amount_cents: 1500, checkout_url: 'https://checkout.stripe.com/secret' })],
      knowledge_suggestions: [row('suggestion-one', { source_message_id: 'message-one', content: 'Saved answer', knowledge_entry_id: 'knowledge-one' })],
      knowledge_entries: [row('knowledge-one', { content: 'Approved saved answer' })],
      client_tag_assignments: [{ id: 'assignment-one', client_id: clientId, tag_id: 'tag-one' }],
      client_tags: [row('tag-one', { name: 'Patch follow-up' })],
      client_packages: [row('package-one', { sessions_total: 6, sessions_used: 2 })],
      membership_subscriptions: [row('membership-one', { status: 'active' })],
      loyalty_points: [row('points-one', { points: 20 })],
    });
    const pack = await f.read();
    expect(pack).toMatchObject({ client: { first_name: 'Fixture' }, transactions: [{ amount_cents: 7500 }],
      consultation_responses: [{ answers: { allergy: 'latex' }, signature_data: 'data:image/png;base64,signature' }],
      consultations: [{ medical_notes: 'Pregnancy recorded' }], client_intelligence: [{ is_pregnant: true }],
      knowledge_entries: [{ content: 'Approved saved answer' }], client_tags: [{ name: 'Patch follow-up' }] });
    expect(pack.coverage).toMatchObject({ version: 2, controller_review_required: true, atomic_database_snapshot: false, file_bytes_included: false });
    expect(JSON.stringify(pack)).not.toContain('FORM_SECRET');
    expect(JSON.stringify(pack)).not.toContain('checkout.stripe.com');
    expect(f.db.storage.from).not.toHaveBeenCalled();
  });

  it('rejects a different salon before reading client material', async () => {
    const f = fixture({ clients: [row(clientId, { beautician_id: 'salon-two', first_name: 'Private other salon' })] });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_NOT_FOUND' });
    expect(f.calls.map(c => c.table)).toEqual(['clients']);
  });

  it('protects another client in the same salon and cross-salon links even with a matching appointment or source message', async () => {
    const f = fixture({
      appointments: [row('appointment-one'), row('appointment-two', { client_id: 'client-two' })],
      messages: [row('message-one'), row('message-two', { client_id: 'client-two', content: 'SAME_SALON_PRIVATE' }), row('message-three', { beautician_id: 'salon-two', content: 'OTHER_SALON_PRIVATE' })],
      transactions: [row('safe-transaction', { appointment_id: 'appointment-one' }), row('bad-transaction', { client_id: 'client-two', appointment_id: 'appointment-one', description: 'CONFLICTING_CLIENT_PRIVATE' })],
      ai_actions: [row('bad-action', { client_id: 'client-two', message_id: 'message-one', summary: 'OTHER_CLIENT_AI' })],
      knowledge_suggestions: [row('bad-suggestion', { beautician_id: 'salon-two', source_message_id: 'message-one', content: 'OTHER_SALON_LEARNING' })],
      client_tag_assignments: [{ id: 'tag-link', client_id: clientId, tag_id: 'foreign-tag' }],
      client_tags: [row('foreign-tag', { beautician_id: 'salon-two', name: 'FOREIGN_TAG' })],
    });
    const text = JSON.stringify(await f.read());
    for (const secret of ['SAME_SALON_PRIVATE', 'OTHER_SALON_PRIVATE', 'CONFLICTING_CLIENT_PRIVATE', 'OTHER_CLIENT_AI', 'OTHER_SALON_LEARNING', 'FOREIGN_TAG']) expect(text).not.toContain(secret);
    for (const call of f.calls.filter(call => !['client_tag_assignments', 'whatsapp_delivery_receipts', '_backup_client_notes_20260803'].includes(call.table))) {
      expect(call.filters).toContainEqual(['eq', 'beautician_id', owner.id]);
    }
  });

  it('withholds learned entries shared with another source client while retaining the target client’s suggestion', async () => {
    const f = fixture({ messages: [row('message-one')], knowledge_suggestions: [
      row('suggestion-one', { source_message_id: 'message-one', knowledge_entry_id: 'shared-entry', content: 'Target suggestion' }),
      row('suggestion-two', { source_message_id: 'another-client-message', knowledge_entry_id: 'shared-entry', content: 'OTHER_SUGGESTION' }),
    ], knowledge_entries: [row('shared-entry', { content: 'MIXED_LEARNED_ENTRY', title: 'MIXED_TITLE', is_active: true })] });
    const pack = await f.read();
    expect(pack.knowledge_suggestions[0].content).toBe('Target suggestion');
    expect(pack.knowledge_entries).toEqual([{ id: 'shared-entry', is_active: true, controller_review_required: true }]);
    expect(pack.coverage.mixed_knowledge_entries_withheld).toBe(1);
    expect(JSON.stringify(pack)).not.toMatch(/OTHER_SUGGESTION|MIXED_LEARNED_ENTRY|MIXED_TITLE/);
  });

  it('does not use names, email addresses or phone numbers to infer training and imported matches', async () => {
    const f = fixture({ course_enrollments: [row('student-one', { email: 'same@example.com', answers: 'OTHER_PERSON_TRAINING' })] });
    const pack = await f.read();
    expect(f.calls.some(call => call.table === 'course_enrollments')).toBe(false);
    expect(f.calls.flatMap(call => call.filters).some(([, key]) => ['email', 'phone', 'first_name', 'last_name'].includes(key))).toBe(false);
    expect(JSON.stringify(pack)).not.toContain('OTHER_PERSON_TRAINING');
    expect(pack.coverage.manual_review.join(' ')).toMatch(/training enrolments/i);
  });

  it('reads beyond 1000 rows and continues after a server cap below the requested page size', async () => {
    const f = fixture({ messages: Array.from({ length: 1327 }, (_, i) => row(`message-${String(i).padStart(5, '0')}`, { content: `Message ${i}` })) }, { serverCap: 137 });
    const pack = await f.read();
    expect(pack.messages).toHaveLength(1327);
    expect(new Set(pack.messages.map(message => message.id)).size).toBe(1327);
    const calls = f.calls.filter(call => call.table === 'messages');
    expect(calls).toHaveLength(10);
    expect(calls.every(call => call.ordering === 'id' && call.countRequested === 'exact')).toBe(true);
    expect(calls.at(-1).range[0]).toBe(1233);
    expect(f.calls.filter(call => call.table === 'knowledge_suggestions').every(call => call.filters.find(([op]) => op === 'in')[2].length <= 100)).toBe(true);
  });

  it('merges appointment-linked records without duplicates and follows archived appointments', async () => {
    const f = fixture({ appointments: [row('appointment-one')], deleted_appointments: [row('archive-one', { row_snapshot: { id: 'archive-one', client_id: clientId, beautician_id: owner.id, client_notes: 'Archived notes', management_token: 'ARCHIVE_SECRET' } })],
      transactions: [row('both-links', { appointment_id: 'appointment-one' }), row('archive-payment', { client_id: null, appointment_id: 'archive-one', amount_cents: 9000 })] });
    const pack = await f.read();
    expect(pack.transactions.map(item => item.id)).toEqual(['both-links', 'archive-payment']);
    expect(pack.deleted_appointments[0].row_snapshot.client_notes).toBe('Archived notes');
    expect(JSON.stringify(pack)).not.toContain('ARCHIVE_SECRET');
  });

  it('includes legacy note repairs only through verified current or archived appointment IDs', async () => {
    const f = fixture({ appointments: [row('appointment-one')], deleted_appointments: [row('archive-one')],
      _backup_client_notes_20260803: [{ id: 'appointment-one', client_notes: 'Current repair' }, { id: 'archive-one', client_notes: 'Archived repair' }, { id: 'other-appointment', client_notes: 'OTHER_REPAIR' }] });
    const pack = await f.read();
    expect(pack._backup_client_notes_20260803.map(item => item.client_notes).sort()).toEqual(['Archived repair', 'Current repair']);
    expect(JSON.stringify(pack)).not.toContain('OTHER_REPAIR');
  });

  it('keeps receipt history useful while withholding nested credentials and conflicting snapshots', async () => {
    const f = fixture({ appointments: [row('appointment-one')], transactions: [row('transaction-one')],
      completion_receipt_events: [row(1, { appointment_id: 'appointment-one', transaction_id: 'transaction-one', original_transaction: { id: 'transaction-one', amount_cents: 8000, description: 'Deposit', checkout_url: 'RECEIPT_SECRET' } })],
      money_receipt_confirmations: [row('irrelevant-id', { transaction_id: 'transaction-one', original_transaction: { client_id: 'client-two', description: 'OTHER_RECEIPT' } })] });
    const pack = await f.read();
    expect(pack.completion_receipt_events[0].original_transaction).toEqual({ id: 'transaction-one', amount_cents: 8000, description: 'Deposit' });
    expect(pack.money_receipt_confirmations[0].original_transaction).toEqual({ controller_review_required: true });
    expect(JSON.stringify(pack)).not.toMatch(/RECEIPT_SECRET|OTHER_RECEIPT/);
  });

  it('allowlists columns, removes nested credentials and replaces all URLs including embedded access links', async () => {
    const f = fixture({ clients: [row(clientId, { first_name: 'Fixture', future_secret: 'NEW_COLUMN_SECRET', stripe_customer_id: 'STRIPE_REFERENCE', preferences: { favourite: 'Brows', access_token: 'NESTED_SECRET', other: { client_id: 'client-two', note: 'FOREIGN_NESTED' } } })],
      messages: [row('message-one', { content: 'Your booking: https://florrie.ai/manage/TOKEN_SECRET and https://external.test/path?key=URL_SECRET', provider_payload: { secret: 'RAW_PROVIDER' } })],
      consultation_responses: [row('response-one', { token: 'FORM_SECRET', answers: { note: 'normal', oauthToken: 'OAUTH_SECRET', nested: [{ password: 'PASSWORD_SECRET', symptom: 'redness' }] } })] });
    const pack = await f.read();
    const text = JSON.stringify(pack);
    for (const secret of ['NEW_COLUMN_SECRET', 'STRIPE_REFERENCE', 'NESTED_SECRET', 'FOREIGN_NESTED', 'TOKEN_SECRET', 'URL_SECRET', 'RAW_PROVIDER', 'FORM_SECRET', 'OAUTH_SECRET', 'PASSWORD_SECRET']) expect(text).not.toContain(secret);
    expect(pack.consultation_responses[0].answers.nested).toEqual([{ symptom: 'redness' }]);
    expect(pack.messages[0].content).toContain('[link withheld for controller review]');
  });

  it('exports a private-file manifest with row provenance and no signed URLs, query strings or downloaded bytes', async () => {
    const url = privateUrl('salon-one/photos/photo.jpg');
    const f = fixture({ messages: [row('message-one', { media_url: url })], consultations: [row('consultation-one', { photos: [url, { url: privateUrl('auth-one/photos/other.jpg') }, 'https://outside.test/private?token=EXTERNAL_SECRET', privateUrl('salon-two/private.jpg'), 'data:image/png;base64,IMAGE_BYTES'] })] });
    const pack = await f.read();
    expect(pack.attachments).toHaveLength(5);
    expect(pack.attachments.filter(item => item.kind === 'stored_file')).toHaveLength(2);
    expect(pack.attachments.find(item => item.key === 'salon-one/photos/photo.jpg').sources).toHaveLength(2);
    expect(pack.attachments.every(item => item.file_bytes_included === false && item.availability_verified === false)).toBe(true);
    expect(JSON.stringify(pack)).not.toMatch(/SIGNATURE_SECRET|EXTERNAL_SECRET|IMAGE_BYTES|salon-two\/private/);
    expect(f.db.storage.from).not.toHaveBeenCalled();
  });

  it('rejects traversal, encoded path escapes and a foreign storage origin as unverified references', async () => {
    const f = fixture({ consultations: [row('consultation-one', { photos: [
      privateUrl('salon-one/../salon-two/private.jpg'), privateUrl('salon-one/%2e%2e/private.jpg'),
      'https://foreign.supabase.co/storage/v1/object/public/florrie-private/salon-one/private.jpg',
    ] })] });
    const pack = await f.read();
    expect(pack.attachments.every(item => item.kind === 'external_or_unverified' && !item.key)).toBe(true);
  });

  it('follows consent, review, source-photo, saved revision and image-reuse provenance to Content descendants', async () => {
    const image = privateUrl('salon-one/source.jpg');
    const f = fixture({ photo_consents: [row('consent-one')], reviews: [row('review-one')],
      review_post_permissions: [row('ignored-id', { post_id: 'review-post', review_id: 'review-one' })],
      content_posts: [row('source', { image_url: image, caption: 'Source caption' }), row('consent-post', { client_id: null, consent_id: 'consent-one', caption: 'Consented' }),
        row('review-post', { client_id: null, caption: 'Review caption' }), row('derived', { client_id: null, media: { layout: { source_post_id: 'source', image_url: image } }, caption: 'Derived caption' }),
        row('revision', { client_id: null, last_revision: { media: { source_post_id: 'derived' } }, caption: 'Saved revision' }), row('reused-image', { client_id: null, image_url: image }),
        row('unrelated', { client_id: null, caption: 'UNRELATED_CAPTION' }), row('foreign-source', { beautician_id: 'salon-two', media: { source_post_id: 'source' }, caption: 'FOREIGN_POST' })],
      content_voice_rules: [row('rule-one', { source_post_id: 'derived', from_text: 'cheery', to_text: 'warm' })] });
    const pack = await f.read();
    expect(pack.content_posts.map(post => post.id).sort()).toEqual(['consent-post', 'derived', 'reused-image', 'review-post', 'revision', 'source']);
    expect(pack.content_voice_rules[0].to_text).toBe('warm');
    expect(JSON.stringify(pack)).not.toMatch(/UNRELATED_CAPTION|FOREIGN_POST|SIGNATURE_SECRET/);
    expect(pack.attachments[0].key).toBe('salon-one/source.jpg');
  });

  it('withholds mixed-client Content and its descendants, including image-only descendants', async () => {
    const mixedImage = privateUrl('salon-one/mixed.jpg');
    const f = fixture({ content_posts: [row('source', { caption: 'Own source' }), row('other-source', { client_id: 'client-two', caption: 'OTHER_PERSON' }),
      row('mixed', { client_id: null, media: { sources: ['source', 'other-source'] }, image_url: mixedImage, caption: 'MIXED_CAPTION' }),
      row('descendant', { client_id: null, history: [{ source_post_id: 'mixed' }], caption: 'MIXED_DESCENDANT' }),
      row('image-descendant', { client_id: null, image_url: mixedImage, caption: 'MIXED_IMAGE_DESCENDANT' }),
      row('conflicting-client', { client_id: 'client-two', media: { source_post_id: 'source' }, caption: 'CONFLICTING_PERSON' })] });
    const pack = await f.read();
    expect(pack.content_posts.map(post => post.id)).toEqual(['source']);
    expect(pack.coverage.mixed_content_posts_withheld).toBe(4);
    expect(pack.attachments).toEqual([]);
    expect(JSON.stringify(pack)).not.toMatch(/OTHER_PERSON|MIXED_CAPTION|MIXED_DESCENDANT|MIXED_IMAGE_DESCENDANT|CONFLICTING_PERSON/);
  });

  it('traverses a paginated Content chain and cycles without dropping descendants', async () => {
    const posts = Array.from({ length: 1205 }, (_, i) => row(`post-${i}`, {
      client_id: i === 0 ? clientId : null, media: { photo_id: i === 0 ? 'post-1204' : `post-${i - 1}` },
    }));
    const f = fixture({ content_posts: posts });
    const pack = await f.read();
    expect(pack.content_posts).toHaveLength(1205);
    expect(pack.coverage.mixed_content_posts_withheld).toBe(0);
    expect(f.calls.filter(call => call.table === 'content_posts')).toHaveLength(3);
  });

  it('does not disclose the other referral party, voucher purchaser or campaign recipients', async () => {
    const f = fixture({ referrals: [row('referral-one', { referrer_id: clientId, referred_id: 'client-two', referred_name: 'OTHER_REFERRAL_PERSON', referred_email: 'other@example.com', referrer_reward_cents: 500 })],
      gift_vouchers: [row('voucher-one', { redeemed_by: clientId, purchaser_name: 'PURCHASER_PERSON', recipient_email: 'voucher@example.com', message: 'PRIVATE_GREETING', code: 'REDEEM_SECRET', amount_cents: 2500 })],
      campaigns: [row('campaign-one', { target_client_ids: [clientId, 'client-two'], message_template: 'MIXED_CAMPAIGN', name: 'Rebook', status: 'sent' })] });
    const pack = await f.read();
    expect(pack.referrals[0]).toMatchObject({ role: 'referrer', referrer_reward_cents: 500 });
    expect(pack.gift_vouchers[0]).toMatchObject({ relationship: 'redeemed_by_client', amount_cents: 2500 });
    expect(pack.campaigns[0]).toMatchObject({ client_was_targeted: true, status: 'sent' });
    expect(JSON.stringify(pack)).not.toMatch(/OTHER_REFERRAL_PERSON|other@example|PURCHASER_PERSON|voucher@example|PRIVATE_GREETING|REDEEM_SECRET|MIXED_CAMPAIGN|client-two/);
  });

  it('includes delivery outcomes solely through the proven reminder record', async () => {
    const f = fixture({ appointment_reminder_deliveries: [row('reminder-one', { whatsapp_message_id: 'wa-one', sms_message_id: `smsworks:${smsId}` })],
      whatsapp_delivery_receipts: [{ message_id: 'wa-one', status: 'read' }, { message_id: 'wa-two', status: 'failed', error_code: 'FOREIGN_WA' }],
      sms_provider_deliveries: [row(smsId, { provider_message_id: 'sms-one', state: 'delivered', recipient_hash: 'HASH_SECRET' }), row(smsId, { beautician_id: 'salon-two', provider_message_id: 'sms-one', state: 'FOREIGN_SMS' })] });
    const pack = await f.read();
    expect(pack.whatsapp_delivery_receipts).toMatchObject([{ status: 'read', reminder_ids: ['reminder-one'] }]);
    expect(pack.sms_provider_deliveries).toMatchObject([{ state: 'delivered' }]);
    expect(JSON.stringify(pack)).not.toMatch(/HASH_SECRET|FOREIGN_WA|FOREIGN_SMS|wa-one|sms-one/);
  });

  it('finds tracked delivery receipts through a client message without a reminder', async () => {
    const f = fixture({ messages: [row('sms-message', { channel: 'sms', direction: 'outbound', external_message_id: `smsworks:${smsId}` }),
      row('wa-message', { channel: 'whatsapp', direction: 'outbound', external_message_id: 'provider-wa-one' })],
      sms_provider_deliveries: [row(smsId, { state: 'delivered' })], whatsapp_delivery_receipts: [{ message_id: 'provider-wa-one', status: 'read' }] });
    const pack = await f.read();
    expect(pack.sms_provider_deliveries[0].state).toBe('delivered');
    expect(pack.whatsapp_delivery_receipts[0].message_ids).toEqual(['wa-message']);
  });

  it.each(['transactions', 'photo_consents', 'knowledge_suggestions', 'content_posts', 'sms_provider_deliveries'])('fails the whole export if %s cannot be read', async table => {
    const f = fixture({ messages: [row('message-one')], appointment_reminder_deliveries: [row('reminder-one', { sms_message_id: `smsworks:${smsId}` })] }, { hook: call => call.table === table ? { data: null, error: { code: '42P01', message: 'PRIVATE_ERROR' } } : undefined });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_READ_FAILED', section: table });
    await expect(f.read()).rejects.not.toHaveProperty('message', 'PRIVATE_ERROR');
  });

  it('fails on a later page instead of handing over the first page', async () => {
    const f = fixture({ messages: Array.from({ length: 501 }, (_, i) => row(`message-${i}`)) }, { hook: call => call.table === 'messages' && call.range[0] > 0 ? { data: null, error: { message: 'PRIVATE_LATER_PAGE_ERROR' } } : undefined });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_READ_FAILED', section: 'messages' });
  });

  it.each([
    ['count missing', { data: [], count: null, error: null }, 'EXPORT_READ_FAILED'],
    ['null data', { data: null, count: 0, error: null }, 'EXPORT_READ_FAILED'],
    ['empty truncated page', { data: [], count: 2, error: null }, 'EXPORT_CHANGED'],
    ['duplicate primary key', { data: [row('duplicate'), row('duplicate')], count: 2, error: null }, 'EXPORT_CHANGED'],
    ['scope mismatch', { data: [row('foreign', { beautician_id: 'salon-two' })], count: 1, error: null }, 'EXPORT_SCOPE_FAILED'],
  ])('rejects a malformed or inconsistent read: %s', async (_name, result, code) => {
    const f = fixture({}, { hook: call => call.table === 'messages' ? result : undefined });
    await expect(f.read()).rejects.toMatchObject({ code, section: 'messages' });
  });

  it('detects count changes between pages', async () => {
    const f = fixture({ messages: [row('one'), row('two'), row('three')] }, { service: { pageSize: 2 }, hook: call => call.table === 'messages' && call.range[0] === 2 ? { data: [row('three')], count: 4, error: null } : undefined });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_CHANGED', section: 'messages' });
  });

  it('rejects concurrent client erasure after the initial owner check', async () => {
    const f = fixture({}, { hook: call => {
      if (call.table === 'clients' && call.clientReads === 2) call.tables.clients[0] = row(clientId, { first_name: 'Deleted client', deleted_at: '2026-11-30T00:00:00Z' });
    } });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_CHANGED', section: 'client' });
  });

  it.each([{ maxRows: 1 }, { maxBytes: 20 }])('requires a managed export if its resource budget is exceeded (%j)', async limits => {
    const f = fixture({ messages: [row('one', { content: 'A'.repeat(50) }), row('two')] }, { service: limits });
    await expect(f.read()).rejects.toMatchObject({ code: 'EXPORT_REVIEW_REQUIRED' });
  });
});
