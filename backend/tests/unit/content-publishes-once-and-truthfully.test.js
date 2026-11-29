/**
 * WHAT THE CONTENT STUDIO IS ALLOWED TO PUT ON A PUBLIC INSTAGRAM GRID.
 *
 * 31 August 2026, the night @ellindigo connected Instagram for the first time.
 * Everything on this page stopped being a mock-up that evening. Three of these
 * defects publish something wrong or something twice, and none of them is
 * recoverable by us: she has to go to Instagram and delete it herself.
 *
 *   1. NOTHING STOPPED THE SAME POST PUBLISHING TWICE. publishPost never
 *      looked at post.status or post.external_post_id, and the update that
 *      marks a post 'posted' had its error unread. A failed update, a restart
 *      mid-publish or a double tap left the row on 'approved', which the
 *      Drafts tab renders with a live "Approve & Post" button under it.
 *
 *   2. A PRIVATE REVIEW COULD BE QUOTED AS A TESTIMONIAL. planWeek selected
 *      five star reviews with no is_public filter, and the column has existed
 *      since migration 007. A review a client left privately, or one Ellie had
 *      deliberately unpublished, could be quoted in a caption by a machine.
 *
 *   3. DEAD PROMOS WERE BROADCAST. The promo query filtered on is_active only:
 *      an offer that expired in June, one that does not start until October
 *      and one whose last use was claimed on Tuesday were all equally eligible
 *      to be posted to her whole following. lib/promos.js has had
 *      getActivePromos, which gets this right, since Wire 5.
 *
 * The fake Supabase resolves with { data: null, error } for an unknown column,
 * exactly as PostgREST does, because two of the columns this file touches
 * arrive in migrations applied by hand.
 */
process.env.TZ = 'UTC';
process.env.ANTHROPIC_API_KEY = 'sk-test';

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// The night in question. planWeek reads the wall clock to build its suggested
// slots and getActivePromos reads it to decide what is live, so it is fixed.
const NOW = new Date('2026-08-31T21:40:00.000Z');   // Monday, in BST (22:40 local)
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(NOW);

/* ------------------------------------------------------------------ schema --
 *   content_posts  001, 035_content_streams,
 *                  20260831_backend025 (media_kind, failure_reason,
 *                  publish_claimed_at), 20260831_backend026 (gallery pair)
 *   reviews        007_all_features (is_public)
 *   promo_codes    011_promo_codes
 */
const BASE_COLUMNS = {
  beauticians: [
    'id', 'first_name', 'business_name', 'timezone', 'booking_slug',
    'tone_model', 'voice_profile', 'brand_color',
    'instagram_page_id', 'instagram_page_token',
  ],
  content_posts: [
    'id', 'beautician_id', 'image_url', 'caption', 'hashtags', 'platform',
    'post_type', 'status', 'approved_at', 'scheduled_for', 'posted_at',
    'likes', 'comments', 'shares', 'bookings_attributed', 'external_post_id',
    'created_at', 'stream_id',
    'media_kind', 'failure_reason', 'publish_claimed_at',
    'before_url', 'after_url', 'treatment_name',
  ],
  reviews: ['id', 'beautician_id', 'client_id', 'rating', 'comment', 'is_public', 'created_at', 'platform'],
  review_post_permissions: ['post_id','review_id','beautician_id'],
  promo_codes: [
    'id', 'beautician_id', 'code', 'discount_type', 'discount_value',
    'max_uses', 'current_uses', 'valid_from', 'valid_until', 'is_active', 'created_at',
  ],
  treatments: ['id', 'beautician_id', 'name', 'description', 'is_active'],
  appointments: ['id', 'beautician_id', 'treatment_id', 'status', 'starts_at'],
  ai_actions: [
    'id', 'beautician_id', 'action_type', 'digital_employee', 'summary',
    'details', 'confidence', 'autonomous', 'client_id', 'outcome',
    'notification_sent', 'notification_text', 'created_at',
  ],
};

let COLUMNS = {};
const resetSchema = () => {
  COLUMNS = Object.fromEntries(Object.entries(BASE_COLUMNS).map(([t, c]) => [t, [...c]]));
};
resetSchema();

const db = { review_post_permissions: [], treatments: [], beauticians: [], content_posts: [], reviews: [], promo_codes: [], appointments: [], ai_actions: [] };
const queries = [];
let idCounter = 0;
let beforePostWrite = null;
const nextId = (p) => `${p}_${++idCounter}`;

const undefinedColumn = (t, c) => ({ code: '42703', message: `column ${t}.${c} does not exist` });
const unknownWriteColumn = (t, c) => ({ code: 'PGRST204', message: `Could not find the '${c}' column of '${t}' in the schema cache` });

function splitTop(spec) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(spec)) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}
function parseSelect(table, spec) {
  if (!spec || spec === '*') return null;
  const known = COLUMNS[table];
  if (!known) return null;
  for (const item of splitTop(spec)) {
    const col = item.includes(':') ? item.split(':').pop().trim() : item;
    if (col === '*' || col.includes('(')) continue;
    if (!known.includes(col)) return undefinedColumn(table, col);
  }
  return null;
}
function parseWrite(table, payload) {
  const known = COLUMNS[table];
  if (!known) return null;
  for (const row of (Array.isArray(payload) ? payload : [payload])) {
    for (const col of Object.keys(row || {})) {
      if (!known.includes(col)) return unknownWriteColumn(table, col);
    }
  }
  return null;
}

function makeBuilder(table) {
  const queryRecord = { table, select: null, orders: [] };
  queries.push(queryRecord);
  const filters = [];
  let pending = null, selectError = null, writeError = null;
  const matching = () => (db[table] || []).filter(r => filters.every(f => f(r)));
  const settle = () => {
    if (writeError) return { data: null, error: writeError, count: null };
    if (selectError) return { data: null, error: selectError, count: null };
    if (pending?.op === 'insert') {
      const payload = Array.isArray(pending.payload) ? pending.payload : [pending.payload];
      const created = payload.map(p => ({ id: nextId(table), created_at: new Date().toISOString(), ...p }));
      db[table].push(...created);
      return { data: created, error: null, count: created.length };
    }
    if (pending?.op === 'update') {
      const rows = matching();
      for (const r of rows) {
        Object.assign(r, pending.payload);
        if (table === 'content_posts' && beforePostWrite) beforePostWrite(r, pending.payload);
      }
      return { data: rows.map(r => ({ ...r })), error: null, count: rows.length };
    }
    const rows = matching();
    return { data: rows.map(r => ({ ...r })), error: null, count: rows.length };
  };
  const b = {
    select(spec = '*') { queryRecord.select = spec; selectError = parseSelect(table, spec); return b; },
    insert(p) { pending = { op: 'insert', payload: p }; writeError = parseWrite(table, p); return b; },
    update(p) { pending = { op: 'update', payload: p }; writeError = parseWrite(table, p); return b; },
    eq(c, v) { filters.push(r => r[c] === v); return b; },
    neq(c, v) { filters.push(r => r[c] !== v); return b; },
    in(c, v) { filters.push(r => v.map(String).includes(String(r[c]))); return b; },
    is(c, v) { filters.push(r => (r[c] ?? null) === v); return b; },
    not(c) { filters.push(r => (r[c] ?? null) !== null); return b; },
    // PostgREST's `or(a.is.null,a.lt.X)`. Parsed rather than waved through,
    // because the publish claim IS an or() and a fake that ignores it would
    // report a claim working when it does not.
    or(expr) {
      const clauses = String(expr).split(',').map(part => {
        const [col, op, val] = part.split('.');
        if (op === 'is') return (r) => (r[col] ?? null) === (val === 'null' ? null : val);
        if (op === 'lt') return (r) => r[col] != null && String(r[col]) < val;
        if (op === 'gt') return (r) => r[col] != null && String(r[col]) > val;
        if (op === 'neq') return (r) => r[col] != null && String(r[col]) !== val;
        return () => false;
      });
      filters.push(r => clauses.some(fn => fn(r)));
      return b;
    },
    gte(c, v) { filters.push(r => String(r[c]) >= String(v)); return b; },
    lte(c, v) { filters.push(r => String(r[c]) <= String(v)); return b; },
    order(key, options) { queryRecord.orders.push({ key, ...options }); return b; },
    limit() { return b; },
    maybeSingle() { const o = settle(); return Promise.resolve(o.error ? o : { data: (o.data || [])[0] || null, error: null }); },
    single() { const o = settle(); return Promise.resolve(o.error ? o : { data: (o.data || [])[0] || null, error: null }); },
    then(res, rej) { return Promise.resolve(settle()).then(res, rej); },
    catch(rej) { return Promise.resolve(settle()).catch(rej); },
  };
  return b;
}

const sign = vi.hoisted(() => vi.fn());
vi.mock('../../src/config.js', () => ({ supabase: { from: (t) => makeBuilder(t), storage: { from: () => ({ createSignedUrl: sign }) } } }));

const logs = { warn: [], error: [], info: [] };
vi.mock('../../src/lib/logger.js', () => {
  const rec = (level) => (a, b) => { logs[level].push({ ctx: typeof a === 'object' ? a : {}, msg: typeof a === 'string' ? a : b }); };
  return { default: { warn: rec('warn'), error: rec('error'), info: rec('info'), debug: () => {} } };
});

/* ------------------------------------------------------------------ claude --
 * Every request is captured. What planWeek is ALLOWED TO SEE is the assertion
 * for two of the three defects here: a caption cannot quote a review the model
 * was never shown.
 */
const claudeCalls = [];
let claudeReply = '[]';
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() {
      this.messages = {
        create: async (req) => {
          claudeCalls.push(req);
          return { content: [{ text: typeof claudeReply === 'function' ? claudeReply(req) : claudeReply }] };
        },
      };
    }
  },
}));
vi.mock('../../src/lib/anti-slop.js', () => ({ ensureNoSlop: async (t) => t }));
vi.mock('../../src/services/voice-profile.js', () => ({ buildVoiceGuide: () => '' }));
vi.mock('../../src/services/content-v2/publish.js', () => ({ publishContentV2Post: vi.fn(async () => ({ published: false, needs_approval: true })) }));

/* ------------------------------------------------------------------- fetch -- */
const graphCalls = [];
let graph = {};
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
vi.stubGlobal('fetch', async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  graphCalls.push({ url, method: init?.method || 'GET', body: init?.body });
  for (const pattern of Object.keys(graph).sort((a, b) => b.length - a.length)) {
    if (url.includes(pattern)) { const r = await graph[pattern](url, init); return { ok: r.ok !== false, status: r.status || 200, json: async () => r.json ? r.json() : r.body }; }
  }
  return { ok: false, status: 404, json: async () => ({ error: { message: `no stub for ${url}` } }) };
});

const { publishPost, planWeek, generateCaption, createPostFromPhoto } = await import('../../src/services/content-autopilot.js');
const { assertAiPermission } = await import('../../src/lib/ai-permission.js');
const { publishContentV2Post } = await import('../../src/services/content-v2/publish.js');

afterAll(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const IG_ID = '17841426032033812';
const PUBLIC_IMG = 'https://xyz.supabase.co/storage/v1/object/public/content-images/b-ellie/1.jpg';
const PRIVATE_IMG = 'https://xyz.supabase.co/storage/v1/object/authenticated/florrie-private/b-ellie/gallery/photo.jpg';
const SIGNED_IMG = PRIVATE_IMG.replace('/authenticated/', '/sign/') + '?token=fictional-temporary-token';

function seedSalon(over = {}) {
  db.beauticians = [{
    id: 'b-ellie',
    first_name: 'Ellie',
    business_name: 'Ellindigo',
    timezone: 'Europe/London',
    booking_slug: 'ellindigo',
    instagram_page_id: IG_ID,
    instagram_page_token: 'IGQVJ-long-lived',
    ...over,
  }];
}
function seedPost(over = {}) {
  db.content_posts = [{
    id: 'post-1',
    beautician_id: 'b-ellie',
    caption: 'Fresh set of lashes on Sophie today.',
    hashtags: ['#lashlift'],
    image_url: PUBLIC_IMG,
    platform: 'instagram',
    post_type: 'before_after',
    status: 'draft',
    media_kind: 'feed',
    publish_claimed_at: null,
    external_post_id: null,
    ...over,
  }];
  return db.content_posts[0];
}
function stubHappyPublish(containerId = 'container-1', postId = 'ig-post-77') {
  graph[`${IG_ID}/media`] = () => ok({ id: containerId });
  graph[`graph.instagram.com/v21.0/${containerId}`] = () => ok({ status_code: 'FINISHED' });
  graph[`${IG_ID}/media_publish`] = () => ok({ id: postId });
}

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://xyz.supabase.co');
  sign.mockReset().mockResolvedValue({ data: { signedUrl: SIGNED_IMG } });
  assertAiPermission.mockReset().mockResolvedValue({ granted: true });
  resetSchema();
  for (const k of Object.keys(db)) db[k] = [];
  logs.warn.length = 0; logs.error.length = 0; logs.info.length = 0;
  claudeCalls.length = 0;
  graphCalls.length = 0;
  queries.length = 0;
  graph = {};
  claudeReply = '[]';
  idCounter = 0;
  beforePostWrite = null;
  vi.setSystemTime(NOW);
  publishContentV2Post.mockClear();
});

describe('private photos reach providers only for their owning salon and an allowed action', () => {
  it('checks AI permission before signing, gives vision a fresh link and keeps only the durable reference in the saved draft', async () => {
    seedSalon();
    const order = [];
    assertAiPermission.mockImplementation(async () => { order.push('permission'); return { granted: true }; });
    sign.mockImplementation(async () => { order.push('sign'); return { data: { signedUrl: SIGNED_IMG } }; });
    claudeReply = req => { order.push('model'); return req.model.includes('sonnet') ? 'A fresh set of lashes.' : '#lashes'; };
    const draft = await createPostFromPhoto('b-ellie', PRIVATE_IMG, 'lash lift');
    expect(order.indexOf('permission')).toBeLessThan(order.indexOf('sign'));
    expect(order.indexOf('sign')).toBeLessThan(order.indexOf('model'));
    expect(claudeCalls[0].messages[0].content.find(item => item.type === 'image').source.url).toBe(SIGNED_IMG);
    expect(sign).toHaveBeenCalledWith('b-ellie/gallery/photo.jpg', 3600);
    expect(draft.image_url).toBe(PRIVATE_IMG);
    expect(JSON.stringify({ db, logs })).not.toContain('fictional-temporary-token');
  });
  it('canonicalizes an old signed input and obtains a new signature instead of saving the supplied token', async () => {
    seedSalon();
    claudeReply = 'A fresh set of lashes.';
    const draft = await createPostFromPhoto('b-ellie', SIGNED_IMG.replace('fictional-temporary-token', 'expired-input'), 'lashes');
    expect(draft.image_url).toBe(PRIVATE_IMG);
    expect(claudeCalls[0].messages[0].content.find(item => item.type === 'image').source.url).toBe(SIGNED_IMG);
    expect(JSON.stringify(db)).not.toMatch(/expired-input|fictional-temporary-token/);
  });
  it('does not create a signed URL or call AI after permission is withheld', async () => {
    seedSalon();
    assertAiPermission.mockRejectedValue(Object.assign(new Error('Allow AI first'), { code: 'AI_PERMISSION_REQUIRED' }));
    await expect(generateCaption('b-ellie', PRIVATE_IMG, 'lashes')).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
    expect(sign).not.toHaveBeenCalled(); expect(claudeCalls).toHaveLength(0);
  });
  it('does not send an image or generate a draft when private signing fails', async () => {
    seedSalon();
    sign.mockResolvedValue({ error: { message: 'Storage unavailable' } });
    await expect(createPostFromPhoto('b-ellie', PRIVATE_IMG, 'lashes')).rejects.toThrow('Could not prepare');
    expect(claudeCalls).toHaveLength(0); expect(db.content_posts).toHaveLength(0);
  });
  it.each([
    PRIVATE_IMG.replace('b-ellie/', 'another-salon/'),
    PRIVATE_IMG.replace('/gallery/', '/receipts/'),
    SIGNED_IMG.replace('b-ellie/', 'another-salon/'),
    SIGNED_IMG.replace('/gallery/', '/receipts/'),
    SIGNED_IMG.replace('xyz.supabase.co', 'foreign.example'),
    PUBLIC_IMG.replace('b-ellie/', 'another-salon/'),
  ])('rejects an unowned or non-Content input before vision or publishing: %s', async imageUrl => {
    seedSalon(); seedPost({ image_url: imageUrl }); stubHappyPublish();
    await expect(generateCaption('b-ellie', imageUrl, 'lashes')).rejects.toThrow('salon');
    const result = await publishPost('b-ellie', 'post-1', { v2: true, claimTaken: true, beforePrepareMedia: vi.fn(), beforePublish: vi.fn() });
    expect(result.published).toBe(false);
    expect(sign).not.toHaveBeenCalled(); expect(claudeCalls).toHaveLength(0); expect(graphCalls).toHaveLength(0);
    expect(JSON.stringify(logs)).not.toContain('fictional-temporary-token');
  });
  it('checks approval before signing for Instagram and publishes the same saved private draft', async () => {
    seedSalon(); const post = seedPost({ image_url: PRIVATE_IMG }); stubHappyPublish();
    const order = [];
    sign.mockImplementation(async () => { order.push('sign'); return { data: { signedUrl: SIGNED_IMG } }; });
    const result = await publishPost('b-ellie', 'post-1', { v2: true, claimTaken: true,
      beforePrepareMedia: async () => order.push('approval'), beforePublish: async () => order.push('dispatch') });
    expect(result.published).toBe(true); expect(order).toEqual(['approval', 'sign', 'dispatch']);
    expect(JSON.parse(graphCalls.find(call => call.url.endsWith('/media')).body).image_url).toBe(SIGNED_IMG);
    expect(post.image_url).toBe(PRIVATE_IMG); expect(JSON.stringify({ db, logs })).not.toContain('fictional-temporary-token');
  });
  it('stops before signing when the final preparation check revokes approval', async () => {
    seedSalon(); seedPost({ image_url: PRIVATE_IMG }); stubHappyPublish();
    const result = await publishPost('b-ellie', 'post-1', { v2: true, claimTaken: true,
      beforePrepareMedia: async () => { throw Object.assign(new Error('Approval changed'), { needs_approval: true }); } });
    expect(result.needs_approval).toBe(true); expect(sign).not.toHaveBeenCalled(); expect(graphCalls).toHaveLength(0);
  });
  it('does not create an Instagram container when signing fails and does not claim an uncertain dispatch', async () => {
    seedSalon(); seedPost({ image_url: PRIVATE_IMG }); stubHappyPublish();
    sign.mockResolvedValue({ error: { message: 'Unavailable' } });
    const result = await publishPost('b-ellie', 'post-1', { v2: true, claimTaken: true, beforePrepareMedia: vi.fn(), beforePublish: vi.fn() });
    expect(result).toMatchObject({ published: false, uncertain: false }); expect(graphCalls).toHaveLength(0);
  });
  it('publishes the private image returned by its claim if retirement happened after the initial read', async () => {
    seedSalon(); seedPost({ image_url: PRIVATE_IMG.replace('/authenticated/florrie-private/', '/public/content-images/') }); stubHappyPublish();
    beforePostWrite = (row, patch) => { if (patch.publish_claimed_at) row.image_url = PRIVATE_IMG; };
    const result = await publishPost('b-ellie', 'post-1');
    expect(result.published).toBe(true);
    expect(JSON.parse(graphCalls.find(call => call.url.endsWith('/media')).body).image_url).toBe(SIGNED_IMG);
    expect(db.content_posts[0].image_url).toBe(PRIVATE_IMG);
  });
  it('fails closed before sharing private media if the atomic publishing claim cannot be stored', async () => {
    seedSalon(); seedPost({ image_url: PRIVATE_IMG }); stubHappyPublish();
    COLUMNS.content_posts = COLUMNS.content_posts.filter(column => column !== 'publish_claimed_at');
    const result = await publishPost('b-ellie', 'post-1');
    expect(result).toMatchObject({ published: false, reason: 'Could not reserve this post for publishing. Try again.' });
    expect(sign).not.toHaveBeenCalled(); expect(graphCalls).toHaveLength(0);
  });
  it('redacts a media URL echoed by Instagram before saving or logging the refusal', async () => {
    seedSalon(); const post = seedPost({ image_url: PRIVATE_IMG });
    const refusal = () => ({ ok: false, status: 400, body: { error: { message: `Could not fetch ${SIGNED_IMG}` } } });
    graph[`${IG_ID}/media`] = refusal; graph['me/media'] = refusal;
    const result = await publishPost('b-ellie', 'post-1');
    expect(result.published).toBe(false); expect(post.status).toBe('failed');
    expect(JSON.stringify({ db, logs, result })).not.toContain('fictional-temporary-token');
  });
  it('does not disclose a signed media URL echoed by a failed vision call', async () => {
    seedSalon();
    claudeReply = req => {
      if (req.messages[0].content?.some?.(item => item.type === 'image')) throw new Error(`Photo failed: ${SIGNED_IMG}`);
      return 'A fresh set of lashes.';
    };
    expect((await generateCaption('b-ellie', PRIVATE_IMG, 'lashes')).caption).toBe('A fresh set of lashes.');
    expect(JSON.stringify(logs)).not.toContain('fictional-temporary-token');
  });
});

/* =========================================================================== */
describe('a post reaches the grid once, or not at all', () => {
  it.each(['removed','private','google'])('does not publish a saved testimonial whose source is %s', async kind => {
    seedSalon();seedPost({post_type:'testimonial'});stubHappyPublish();
    db.review_post_permissions.push({post_id:'post-1',review_id:kind==='removed'?null:'review-1',beautician_id:'b-ellie'});
    if(kind!=='removed')db.reviews.push({id:'review-1',beautician_id:'b-ellie',is_public:kind!=='private',platform:kind==='google'?'google':'florrie'});
    const result=await publishPost('b-ellie','post-1');expect(result.published).toBe(false);expect(result.reason).toMatch(/no longer available/);expect(graphCalls).toHaveLength(0);
  });

  it('does not call Meta at all for a post that is already posted', async () => {
    seedSalon();
    seedPost({ status: 'posted', external_post_id: 'ig-post-77', posted_at: '2026-08-30T18:30:00.000Z' });
    stubHappyPublish();

    const result = await publishPost('b-ellie', 'post-1');

    // Not one request. Not a container, not a status poll, not a publish.
    expect(graphCalls).toHaveLength(0);
    expect(result.already_posted).toBe(true);
    expect(result.instagramId).toBe('ig-post-77');
    // And the row is untouched: no second posted_at, no second approval.
    expect(db.content_posts[0].posted_at).toBe('2026-08-30T18:30:00.000Z');
  });

  it('refuses a post that carries an external id even when the status lagged', async () => {
    // The exact shape the unread error left behind: media_publish succeeded,
    // the status update did not, so the row says 'approved' and the Drafts tab
    // shows a live "Approve & Post" button over a post that is already live.
    seedSalon();
    seedPost({ status: 'approved', external_post_id: 'ig-post-88' });
    stubHappyPublish();

    const result = await publishPost('b-ellie', 'post-1');

    expect(graphCalls).toHaveLength(0);
    expect(result.published).toBe(true);
    expect(result.already_posted).toBe(true);
  });

  it('claims the post before it touches Meta, so a second run publishes nothing', async () => {
    seedSalon();
    seedPost();
    stubHappyPublish();

    const [first, second] = await Promise.all([
      publishPost('b-ellie', 'post-1'),
      publishPost('b-ellie', 'post-1'),
    ]);

    const publishes = graphCalls.filter(c => c.url.includes('media_publish'));
    expect(publishes).toHaveLength(1);
    expect([first.published, second.published].filter(Boolean)).toHaveLength(1);
    expect(db.content_posts[0].status).toBe('posted');
    expect(db.content_posts[0].external_post_id).toBe('ig-post-77');
  });

  it('shouts when the post is live and the row could not be told', async () => {
    // The one unread error on this page that leaves a duplicate waiting to
    // happen. The claim is deliberately NOT released here.
    seedSalon();
    const post = seedPost();
    stubHappyPublish();
    graph[`${IG_ID}/media_publish`] = () => {
      // Drop the column the success update needs, at the moment it is needed.
      COLUMNS.content_posts = COLUMNS.content_posts.filter(c => c !== 'external_post_id');
      return ok({ id: 'ig-post-99' });
    };

    const result = await publishPost('b-ellie', 'post-1');

    expect(result.published).toBe(true);
    expect(logs.error.some(l => /PUBLISHED TO INSTAGRAM BUT COULD NOT MARK THE POST POSTED/i.test(l.msg || ''))).toBe(true);
    expect(post.publish_claimed_at).not.toBeNull();
  });

  it('hands the claim back when the publish fails, so a fixed post can be retried', async () => {
    seedSalon();
    seedPost();
    graph[`${IG_ID}/media`] = () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Media could not be fetched' } }) });
    graph['me/media'] = () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Media could not be fetched' } }) });

    const result = await publishPost('b-ellie', 'post-1');

    expect(result.published).toBe(false);
    expect(db.content_posts[0].status).toBe('failed');
    expect(db.content_posts[0].failure_reason).toMatch(/could not be fetched/i);
    expect(db.content_posts[0].publish_claimed_at).toBeNull();
  });
});

/* =========================================================================== */
describe('automatic plans keep review permission separate and use real salon facts', () => {
  const PLAN = JSON.stringify([
    { day: 'tue', post_type: 'general', caption: 'A look inside the studio.', hashtags: ['#brows'] },
  ]);

  function seedReviews() {
    db.reviews = [
      { id: 'r-public', beautician_id: 'b-ellie', rating: 5, is_public: true,
        comment: 'Ellie is honestly the best brow tech in the city, I will never go anywhere else.' },
      { id: 'r-private', beautician_id: 'b-ellie', rating: 5, is_public: false,
        comment: 'I only came because my wedding is off and I needed cheering up, thank you so much.' },
    ];
  }

  it('prepares three drafts for the selected goal and the owner’s actual treatment', async () => {
    seedSalon();
    db.treatments = [{id:'t1',beautician_id:'b-ellie',name:'Signature brows',description:'A shaped and tinted brow treatment.',is_active:true}, {id:'t2',beautician_id:'other',name:'Private service',is_active:true}];
    claudeReply = JSON.stringify(['mon','wed','fri'].map(day => ({day,post_type:'general',caption:'Ask about Signature brows.',hashtags:[]})));
    const posts = await planWeek('b-ellie', {goal:'explain',treatment_id:'t1',post_count:3});
    expect(posts).toHaveLength(3);
    expect(posts.every(p => p.status === 'draft' && !p.approved_at && !p.image_url)).toBe(true);
    const prompt = JSON.stringify(claudeCalls[0]);
    expect(prompt).toContain('Signature brows');
    expect(prompt).toContain('answer a question');
    expect(prompt).toContain('No photos supplied');
    expect(prompt).toContain('No live availability');
    expect(prompt).not.toContain('Private service');
    expect(graphCalls).toHaveLength(0);
    await expect(planWeek('b-ellie', {goal:'explain',treatment_id:'t2',post_count:3})).rejects.toThrow(/no longer available/);
    expect(claudeCalls).toHaveLength(1);
  });

  it('rejects an invalid or incomplete three-post plan before saving any drafts', async () => {
    seedSalon();
    claudeReply = PLAN;
    await expect(planWeek('b-ellie', {goal:'trust',post_count:3})).rejects.toThrow(/Could not draft/);
    expect(db.content_posts).toHaveLength(0);
    await expect(planWeek('b-ellie', {goal:'invent',post_count:3})).rejects.toThrow(/valid content goal/);
    expect(claudeCalls).toHaveLength(1);
  });

  it('keeps public and private feedback out of automatic plans without a new marketing approval', async () => {
    seedSalon();
    seedReviews();
    claudeReply = PLAN;

    await planWeek('b-ellie');

    const prompt = JSON.stringify(claudeCalls[0]);
    expect(prompt).not.toContain('best brow tech in the city');
    expect(prompt).not.toContain('my wedding is off');
    expect(prompt).toContain('separate Reviews workflow');
    expect(queries.some(query => query.table === 'reviews')).toBe(false);
  });

  it('does not depend on review storage to prepare a plan without quotes', async () => {
    seedSalon();
    db.reviews = [{ id: 'r-private', beautician_id: 'b-ellie', rating: 5, is_public: false, comment: 'A long private note about a difficult week, thank you.' }];
    COLUMNS.reviews = [];
    claudeReply = PLAN;

    await planWeek('b-ellie');

    expect(JSON.stringify(claudeCalls[0])).toContain('Client feedback is not supplied for automatic plans');
    expect(queries.some(query => query.table === 'reviews')).toBe(false);
  });

  it('does not recycle a published testimonial or its per-post permission into a new trust plan', async () => {
    seedSalon();
    seedReviews();
    seedPost({status:'posted',post_type:'testimonial',caption:'Unapproved reuse of an earlier client quote.',posted_at:NOW.toISOString()});
    db.review_post_permissions.push({post_id:'post-1',review_id:'r-public',beautician_id:'b-ellie'});
    db.content_posts.push({id:'style-post',beautician_id:'b-ellie',post_type:'general',status:'posted',caption:'A quiet look around the studio.',posted_at:NOW.toISOString()});
    claudeReply = JSON.stringify(['mon','wed','fri'].map(day => ({day,post_type:'general',caption:'A look inside the studio.',hashtags:[]})));
    await planWeek('b-ellie', {goal:'trust',post_count:3});
    const prompt = JSON.stringify(claudeCalls[0]);
    expect(prompt).not.toContain('Unapproved reuse');
    expect(prompt).not.toContain('best brow tech in the city');
    expect(prompt).toContain('A quiet look around the studio');
    expect(prompt).toContain('Do not quote, paraphrase or invent client feedback');
    expect(prompt).not.toContain('share an available public review');
  });

  it('rejects a generated testimonial before saving any part of its plan', async () => {
    seedSalon();
    claudeReply = JSON.stringify([
      {day:'mon',post_type:'general',caption:'A look inside the studio.',hashtags:[]},
      {day:'wed',post_type:'testimonial',caption:'A client quote without approval.',hashtags:[]},
      {day:'fri',post_type:'general',caption:'Check the booking page.',hashtags:[]},
    ]);
    await expect(planWeek('b-ellie', {goal:'trust',post_count:3})).rejects.toThrow(/Could not draft/);
    expect(db.content_posts).toHaveLength(0);
    expect(db.ai_actions).toHaveLength(0);
    expect(graphCalls).toHaveLength(0);
  });

  it('never broadcasts an expired promo, one that has not started, or one that is used up', async () => {
    seedSalon();
    db.promo_codes = [
      { id: 'p-live', beautician_id: 'b-ellie', code: 'AUGUST20', discount_type: 'percentage', discount_value: 20,
        is_active: true, valid_from: '2026-08-01T00:00:00.000Z', valid_until: '2026-09-30T00:00:00.000Z',
        max_uses: 50, current_uses: 3 },
      { id: 'p-expired', beautician_id: 'b-ellie', code: 'JUNEFLASH', discount_type: 'percentage', discount_value: 30,
        is_active: true, valid_from: '2026-06-01T00:00:00.000Z', valid_until: '2026-06-30T00:00:00.000Z',
        max_uses: null, current_uses: 0 },
      { id: 'p-future', beautician_id: 'b-ellie', code: 'OCTOBER10', discount_type: 'percentage', discount_value: 10,
        is_active: true, valid_from: '2026-10-01T00:00:00.000Z', valid_until: '2026-10-31T00:00:00.000Z',
        max_uses: null, current_uses: 0 },
      { id: 'p-usedup', beautician_id: 'b-ellie', code: 'FIRSTTEN', discount_type: 'fixed', discount_value: 500,
        is_active: true, valid_from: '2026-08-01T00:00:00.000Z', valid_until: '2026-09-30T00:00:00.000Z',
        max_uses: 10, current_uses: 10 },
    ];
    claudeReply = PLAN;

    await planWeek('b-ellie');

    const prompt = JSON.stringify(claudeCalls[0]);
    expect(prompt).toContain('AUGUST20');
    expect(prompt).not.toContain('JUNEFLASH');
    expect(prompt).not.toContain('OCTOBER10');
    expect(prompt).not.toContain('FIRSTTEN');
  });

  it('suggests 18:30 in the salon clock, not 18:30 in the container', async () => {
    // 31 August 2026 is BST, one hour ahead of UTC. The old code called
    // setHours(18, 30) in container time, so every suggestion was really 19:30
    // to her, and between midnight and 01:00 local the weekday slipped a day.
    seedSalon();
    claudeReply = JSON.stringify([{ day: 'thu', post_type: 'general', caption: 'A tip.', hashtags: [] }]);

    const created = await planWeek('b-ellie');

    expect(created).toHaveLength(1);
    const when = new Date(created[0].scheduled_for);
    const wall = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(when);
    expect(wall).toContain('18:30');
    expect(wall).toContain('Thu');
  });

  it('fails loudly instead of reporting "0 posts drafted" as a success', async () => {
    seedSalon();
    claudeReply = PLAN;
    // What an unapplied migration looks like: the insert is rejected whole.
    COLUMNS.content_posts = COLUMNS.content_posts.filter(c => c !== 'scheduled_for');

    await expect(planWeek('b-ellie')).rejects.toThrow(/could not save/i);

    const action = db.ai_actions.find(a => a.action_type === 'content_drafted');
    expect(action.outcome).toBe('failed');
    expect(logs.error.some(l => /could not save a drafted post/i.test(l.msg || ''))).toBe(true);
  });
});

/* =========================================================================== */
describe('a caption is written by something that has seen the photo', () => {
  it('uses recent posts for style without inventing performance or recycling testimonials', async () => {
    seedSalon();
    seedPost({status:'posted',post_type:'general',caption:'A closer look at today’s studio.',likes:4321,comments:987,posted_at:NOW.toISOString()});
    db.content_posts.push({id:'review-post',beautician_id:'b-ellie',post_type:'testimonial',status:'posted',caption:'Do not recycle this client quote.',likes:99999,posted_at:NOW.toISOString()});
    claudeReply = 'A caption about the studio.';
    await generateCaption('b-ellie', null, 'brows', null);
    const prompt = JSON.stringify(claudeCalls[0]);
    expect(prompt).toContain('writing style only (performance is not measured)');
    expect(prompt).toContain('A closer look at today’s studio');
    expect(prompt).not.toMatch(/Top-performing|4321|987|99999|Do not recycle this client quote/);
    const examples = queries.find(query => query.table === 'content_posts');
    expect(examples.select).not.toMatch(/likes|comments|bookings_attributed/);
    expect(examples.orders).toEqual([{key:'posted_at',ascending:false}]);
  });

  it('sends the image to the model when the url is one Anthropic can fetch', async () => {
    seedSalon();
    claudeReply = 'Crisp, fluffy and exactly what she asked for.';

    await generateCaption('b-ellie', PUBLIC_IMG, 'brow lamination', null);

    const content = claudeCalls[0].messages[0].content;
    expect(Array.isArray(content)).toBe(true);
    expect(content[0]).toEqual({ type: 'image', source: { type: 'url', url: PUBLIC_IMG } });
  });

  it('writes the caption anyway when the photo is a link nobody else can reach', async () => {
    // A blob: url only exists in her browser. Anthropic fetches the image from
    // its own servers, exactly as Meta does at publish time, so the same check
    // that guards publishing guards this.
    seedSalon();
    claudeReply = 'A caption written from the treatment name alone.';

    const out = await generateCaption('b-ellie', 'blob:https://app.florrie.ai/9c1', 'lash lift', null);

    const content = claudeCalls[0].messages[0].content;
    expect(content.some(part => part.type === 'image')).toBe(false);
    expect(out.caption).toBeTruthy();
  });

  it('removes visual claims from the instruction when a readable-looking photo fails at the model', async () => {
    seedSalon();
    claudeReply = request => {
      if (request.messages[0].content?.some?.(part => part.type === 'image')) throw new Error('Photo could not be fetched');
      return 'A caption from the saved facts.';
    };
    const out = await generateCaption('b-ellie', PUBLIC_IMG, 'lash lift', 'The owner offers a consultation.');
    const fallback = claudeCalls[1].messages[0].content;
    expect(fallback.some(part => part.type === 'image')).toBe(false);
    expect(fallback[0].text).toContain('The photo could not be read');
    expect(fallback[0].text).toContain('do not describe visible results');
    expect(fallback[0].text).toContain('The owner offers a consultation.');
    expect(fallback[0].text).not.toContain('Describe what you can actually see');
    expect(out.caption).toBeTruthy();
  });
});

describe('v2 dispatch boundary in the existing Instagram pipeline', () => {
  function fictionalPost() {
    seedSalon({ id: 'fictional-salon', first_name: 'Mira', business_name: 'Cedar Beauty', booking_slug: 'cedar-beauty' });
    return seedPost({ beautician_id: 'fictional-salon', caption: 'Lash lift and tint is £50.', hashtags: [], image_url: 'https://fictional.example/lashes.jpg', status: 'scheduled', publish_claimed_at: NOW.toISOString() });
  }
  it('routes every flagged salon through v2 even when a legacy tool saved no material hash', async () => {
    const post = fictionalPost(); post.publish_claimed_at = null;
    COLUMNS.beauticians.push('content_v2');
    db.beauticians[0].content_v2 = true;
    expect(post.material_hash).toBeUndefined();
    expect(await publishPost('fictional-salon', post.id)).toEqual({ published: false, needs_approval: true });
    expect(publishContentV2Post).toHaveBeenCalledWith('fictional-salon', post.id);
    expect(graphCalls).toHaveLength(0);
  });
  it('preserves the claimed row when media_publish loses its answer', async () => {
    const post = fictionalPost(); stubHappyPublish();
    let boundarySaved = false;
    graph[`${IG_ID}/media_publish`] = () => { expect(boundarySaved).toBe(true); throw new Error('Fictional response lost'); };
    const result = await publishPost('fictional-salon', post.id, { v2: true, claimTaken: true, beforePublish: async () => { boundarySaved = true; } });
    expect(result.uncertain).toBe(true); expect(post.publish_claimed_at).toBe(NOW.toISOString());
    expect(post.status).toBe('scheduled'); expect(graphCalls.filter(call => call.url.includes('media_publish'))).toHaveLength(1);
  });
  it('distinguishes a provider refusal and reads the account publishing limit', async () => {
    const post = fictionalPost(); stubHappyPublish();
    graph[`${IG_ID}/media_publish`] = () => ({ ok: false, status: 400, body: { error: { message: 'Publishing limit reached' } } });
    graph[`${IG_ID}/content_publishing_limit`] = () => ({ body: { data: [{ quota_usage: 100, config: { quota_total: 100 } }] } });
    const result = await publishPost('fictional-salon', post.id, { v2: true, claimTaken: true, beforePublish: async () => {} });
    expect(result.uncertain).toBe(false); expect(result.reason).toContain('publishing limit');
    expect(graphCalls.some(call => call.url.includes('content_publishing_limit'))).toBe(true);
  });
  it('reports expired credentials as waiting without changing the approval', async () => {
    const post = fictionalPost();
    for (const target of [IG_ID, 'me']) graph[`${target}/media`] = () => ({ ok: false, status: 400, body: { error: { code: 190, message: 'Session expired' } } });
    const result = await publishPost('fictional-salon', post.id, { v2: true, claimTaken: true });
    expect(result.not_connected).toBe(true); expect(result.uncertain).toBe(false); expect(post.status).toBe('scheduled');
  });
});
