import { contentAsset } from '../lib/content-assets.js';
import { requireAiPermission, sendAiPermissionError } from '../lib/ai-permission.js';
import { contentPlanOptions } from '../lib/content-plan.js';
import { Router } from 'express';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { createPostFromPhoto, publishPost, draftAvailabilityPost, generateCaption, planWeek, imageUrlProblem } from '../services/content-autopilot.js';
import logger from '../lib/logger.js';
import assistantRoutes from './content-assistant.js';
import teamRoutes from './content-team.js';
import contentV2Routes from './content-v2.js';

const router = Router();
router.use('/v2', contentV2Routes);
router.use(requireAuth, (req, res, next) => {
  if (req.beautician.content_v2 && !['GET','HEAD'].includes(req.method)) {
    return res.status(409).json({ error: 'Open the updated Content page to change or approve this post.' });
  }
  next();
});
router.use('/team', teamRoutes);
router.use('/assistant', assistantRoutes);

/**
 * GET /api/content
 * List content posts. Paging leaves older drafts reachable as the salon grows.
 * ?bucket=pending returns unfinished work first; ?post_id=uuid opens one owned post.
 * The response keeps posts for older app versions and adds has_more/next_offset
 * so Content Studio can continue loading an owner-scoped history.
 */
router.get('/', requireAuth, async (req, res) => {
  const integer = (value, fallback, min, max) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
  };
  const offset = integer(req.query.offset, 0, 0, 100000);
  const limit = integer(req.query.limit, 30, 1, 100);
  if (offset === null || limit === null) return res.status(400).json({ error: 'Choose an offset from 0 to 100000 and a limit from 1 to 100.' });
  if (req.query.bucket !== undefined && req.query.bucket !== 'pending') return res.status(400).json({ error: 'Unknown content bucket. Use pending for unfinished posts.' });
  if (req.query.bucket && req.query.status) return res.status(400).json({ error: 'Choose a content bucket or a status, not both.' });
  if (req.query.post_id !== undefined && (typeof req.query.post_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.query.post_id))) {
    return res.status(400).json({ error: 'Choose a saved post.' });
  }
  const pending = req.query.bucket === 'pending';
  let query = supabase
    .from('content_posts')
    .select('*')
    .eq('beautician_id', req.beautician.id)
    .or('post_type.neq.gallery,post_type.is.null')
    .order('created_at', { ascending: pending })
    .order('id', { ascending: pending });

  if (pending) query = query.in('status', ['draft', 'approved', 'failed', 'scheduled']);
  if (req.query.post_id) query = query.eq('id', req.query.post_id);

  if (req.query.status) {
    // THE REAL FIVE, from the CHECK on content_posts.status in migration 001:
    //   draft, approved, scheduled, posted, failed
    //
    // 31 August 2026. This list said 'published' and 'rejected', neither of
    // which any row can ever hold, and omitted 'posted' and 'failed', which
    // are the two most worth filtering on. So ?status=posted was silently
    // ignored and returned every post of every status, and ?status=published
    // was silently ignored and looked like it worked. Silently, because an
    // unrecognised value falls through without applying a filter at all.
    const validStatuses = ['draft', 'approved', 'scheduled', 'posted', 'failed'];
    if (validStatuses.includes(req.query.status)) {
      query = query.eq('status', req.query.status);
    } else {
      return res.status(400).json({ error: `Unknown status filter. Use one of: ${validStatuses.join(', ')}` });
    }
  }

  if (req.query.stream_id) {
    query = query.eq('stream_id', req.query.stream_id);
  }

  // One extra row tells the UI when more posts exist without treating a
  // partial list as the salon's entire queue or fetching an unbounded history.
  const { data, error } = await query.range(offset, offset + limit);
  if (error) {
    logger.error({ err: error }, 'Failed to fetch content posts');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  const hasMore = (data || []).length > limit;
  res.json({ posts: (data || []).slice(0, limit), has_more: hasMore, next_offset: hasMore ? offset + limit : null });
});

/**
 * POST /api/content/generate
 * Upload a photo → get a draft post with caption + hashtags.
 * Body: { image_url, treatment_type?, context? }
 */
/**
 * POST /api/content/plan-week
 * One tap: Florrie drafts a week of posts in her voice from real salon
 * data. Drafts carry a suggested day (scheduled_for) but stay 'draft'
 * until each one is approved.
 */
router.post('/plan-week', requireAuth, requireAiPermission, async (req, res) => {
  let options;
  try { options = contentPlanOptions(req.body); } catch (err) {
    if (sendAiPermissionError(res, err)) return; return res.status(400).json({ error: err.message }); }
  try {
    // Don't pile plans on plans: if she still has 10+ untouched drafts,
    // nudge her to clear those first.
    const { count, error: countError } = await supabase
      .from('content_posts')
      .select('id', { count: 'exact', head: true })
      .eq('beautician_id', req.beautician.id)
      .eq('status', 'draft')
      .or('post_type.neq.gallery,post_type.is.null');
    if (countError || !Number.isFinite(count)) return res.status(503).json({ error: 'Could not check existing drafts. Try again before making another plan.' });
    if ((count || 0) >= 10) {
      return res.status(409).json({ error: 'You already have a stack of drafts. Approve or bin some first, then plan again.' });
    }
    const posts = await planWeek(req.beautician.id, options);
    res.status(201).json({ posts });
  } catch (err) {
    if (sendAiPermissionError(res, err)) return;
    logger.error({ err }, 'plan-week failed');
    res.status(500).json({ error: err.message || 'Could not draft the week' });
  }
});

router.post('/generate', requireAuth, requireAiPermission, async (req, res) => {
  const { image_url, treatment_type, context } = req.body;

  if (!image_url) {
    return res.status(400).json({ error: 'image_url is required' });
  }

  try {
    const post = await createPostFromPhoto(
      req.beautician.id, image_url, treatment_type, context
    );
    res.status(201).json({ post });
  } catch (err) {
    if (sendAiPermissionError(res, err)) return;
    logger.error({ err }, 'Content generation failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * GET /api/content/suggestions
 * Generate content suggestions based on recent appointments and treatments.
 * Returns a list of caption/post ideas ready to be created.
 */
router.get('/suggestions', requireAuth, requireAiPermission, async (req, res) => {
  try {
    // Get recent appointments (last 7 days)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const { data: recentAppointments, error: aptError } = await supabase
      .from('appointments')
      .select('id, ends_at, treatments(name, duration_minutes)')
      .eq('beautician_id', req.beautician.id)
      .eq('status', 'completed')
      .gte('ends_at', sevenDaysAgo.toISOString())
      .lte('ends_at', new Date().toISOString())
      .order('ends_at', { ascending: false })
      .limit(5);

    if (aptError) {
      logger.error({ err: aptError }, 'Failed to fetch recent appointments');
      return res.status(500).json({ error: 'Failed to fetch appointments' });
    }

    // Get beautician info for tone/brand context
    const { data: beautician, error: beautError } = await supabase
      .from('beauticians')
      .select('first_name, business_name, tone_model, brand_color')
      .eq('id', req.beautician.id)
      .single();

    if (beautError) {
      logger.error({ err: beautError }, 'Failed to fetch beautician');
      return res.status(500).json({ error: 'Failed to fetch profile' });
    }

    // Generate 3 content suggestions based on recent appointments
    const suggestions = [];

    if (!recentAppointments || recentAppointments.length === 0) {
      return res.json({
        suggestions: [],
        message: 'No recent appointments to suggest content from. Complete some appointments to get suggestions.'
      });
    }

    // Generate suggestions from top 3 most recent appointments
    for (let i = 0; i < Math.min(3, recentAppointments.length); i++) {
      const appt = recentAppointments[i];
      try {
        const treatmentName = appt.treatments?.name || 'treatment';
        const context = 'Based on a completed treatment. No photo has been supplied. Do not invent visual results or identify the client.';

        const { caption, hashtags } = await generateCaption(
          req.beautician.id,
          null, // no image for suggestions
          treatmentName,
          context
        );

        suggestions.push({
          id: `suggestion_${i}`,
          treatment_type: treatmentName,
          caption,
          hashtags,
          created_at: new Date().toISOString(),
          appointment_id: appt.id,
          ready_to_post: false,
        });
      } catch (err) {
    if (err?.code?.startsWith('AI_PERMISSION_')) throw err;
        logger.warn({ appointmentId: appt.id, err }, 'Failed to generate suggestion');
      }
    }

    res.json({
      suggestions,
      total: suggestions.length,
      message: suggestions.length === 0 ? 'Failed to generate suggestions. Try again later.' : undefined,
    });
  } catch (err) {
    if (sendAiPermissionError(res, err)) return;
    logger.error({ err }, 'Content suggestions failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * POST /api/content/caption
 * Caption generation from a brief and an optional saved photo.
 * Body: { post_type, treatment_type?, context?, image_url? }
 */
router.post('/caption', requireAuth, requireAiPermission, async (req, res) => {
  const { post_type, treatment_type, context, image_url } = req.body;

  if (!post_type) {
    return res.status(400).json({ error: 'post_type is required' });
  }

  if (image_url !== undefined && image_url !== null) {
    if (typeof image_url !== 'string') return res.status(400).json({error:'Choose a saved photo.'});
    let problem=imageUrlProblem(image_url);
    if (!problem && image_url.includes('/object/authenticated/florrie-private/')) { try { contentAsset(req.beautician.id,image_url); } catch (err) { problem=err.message; } }
    if(problem)return res.status(400).json({error:problem});
  }
  try {
    const additionalContext = [
      post_type !== 'before_after' ? `Post type: ${post_type}` : null,
      context || null,
    ].filter(Boolean).join('. ');

    const { caption, hashtags } = await generateCaption(
      req.beautician.id,
      image_url || null,
      treatment_type || null,
      additionalContext || null,
    );

    res.json({ caption, hashtags });
  } catch (err) {
    if (sendAiPermissionError(res, err)) return;
    logger.error({ err }, 'Caption generation failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * ─────────────────────────────────────────────────────────────────
 * STREAM ROUTES (must come before wildcard /:id routes)
 * ─────────────────────────────────────────────────────────────────
 */

/**
 * GET /api/content/streams
 * List all content streams for the authenticated beautician.
 */
router.get('/streams', requireAuth, async (req, res) => {
  const { data, error } = await supabase
    .from('content_streams')
    .select('*')
    .eq('beautician_id', req.beautician.id)
    .eq('active', true)
    .order('created_at', { ascending: false });

  if (error) {
    logger.error({ err: error }, 'Failed to fetch content streams');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.json({ streams: data });
});

/**
 * POST /api/content/streams
 * Create a new content stream.
 * Body: { name, type, monthly_target?, brand_notes? }
 */
router.post('/streams', requireAuth, async (req, res) => {
  const { name, type, monthly_target, brand_notes } = req.body;

  if (!name || !type) {
    return res.status(400).json({ error: 'name and type are required' });
  }

  const validTypes = ['personal', 'sponsor', 'campaign'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({ error: 'type must be personal, sponsor, or campaign' });
  }

  const { data, error } = await supabase
    .from('content_streams')
    .insert({
      beautician_id: req.beautician.id,
      name,
      type,
      monthly_target: monthly_target || null,
      brand_notes: brand_notes || {},
    })
    .select()
    .single();

  if (error) {
    logger.error({ err: error }, 'Failed to create content stream');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.status(201).json({ stream: data });
});

/**
 * GET /api/content/streams/:id/progress
 * Get monthly progress for a sponsored stream.
 * Returns: { stream_id, monthly_target, posted_this_month, remaining, posts_this_month }
 */
router.get('/streams/:id/progress', requireAuth, async (req, res) => {
  // Fetch the stream
  const { data: stream, error: streamErr } = await supabase
    .from('content_streams')
    .select('*')
    .eq('id', req.params.id)
    .eq('beautician_id', req.beautician.id)
    .single();

  if (streamErr || !stream) {
    logger.error({ err: streamErr }, 'Failed to fetch content stream');
    return res.status(404).json({ error: 'Stream not found' });
  }

  // Get current month boundaries
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const monthStart = new Date(currentYear, currentMonth, 1).toISOString();
  const monthEnd = new Date(currentYear, currentMonth + 1, 0, 23, 59, 59).toISOString();

  // Fetch posts published/scheduled this month
  const { data: posts, error: postsErr } = await supabase
    .from('content_posts')
    .select('*')
    .eq('stream_id', req.params.id)
    .eq('beautician_id', req.beautician.id)
    .in('status', ['scheduled', 'posted'])
    .gte('created_at', monthStart)
    .lte('created_at', monthEnd)
    .order('created_at', { ascending: false });

  if (postsErr) {
    logger.error({ err: postsErr }, 'Failed to fetch stream posts');
    return res.status(500).json({ error: 'Something went wrong' });
  }

  const postedThisMonth = posts?.length || 0;
  const remaining = stream.monthly_target ? Math.max(0, stream.monthly_target - postedThisMonth) : null;

  res.json({
    stream_id: stream.id,
    monthly_target: stream.monthly_target,
    posted_this_month: postedThisMonth,
    remaining,
    posts_this_month: posts || [],
  });
});

/**
 * PUT /api/content/streams/:id
 * Update a content stream.
 */
router.put('/streams/:id', requireAuth, async (req, res) => {
  const { name, type, monthly_target, brand_notes, active } = req.body;
  const updates = {};

  if (name !== undefined) updates.name = name;
  if (type !== undefined) updates.type = type;
  if (monthly_target !== undefined) updates.monthly_target = monthly_target;
  if (brand_notes !== undefined) updates.brand_notes = brand_notes;
  if (active !== undefined) updates.active = active;

  const { data, error } = await supabase
    .from('content_streams')
    .update(updates)
    .eq('id', req.params.id)
    .eq('beautician_id', req.beautician.id)
    .select()
    .single();

  if (error) {
    logger.error({ err: error }, 'Failed to update content stream');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.json({ stream: data });
});

/**
 * DELETE /api/content/streams/:id
 * Delete a content stream (soft delete: set active = false).
 */
router.delete('/streams/:id', requireAuth, async (req, res) => {
  const { error } = await supabase
    .from('content_streams')
    .update({ active: false })
    .eq('id', req.params.id)
    .eq('beautician_id', req.beautician.id);

  if (error) {
    logger.error({ err: error }, 'Failed to delete content stream');
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.json({ success: true });
});

/**
 * ─────────────────────────────────────────────────────────────────
 * POST ROUTES (wildcard routes come after specific stream routes)
 * ─────────────────────────────────────────────────────────────────
 */

/**
 * PATCH /api/content/:id
 * Edit a draft post's caption, hashtags or saved photo before publishing.
 */
function editablePostQuery(beauticianId, postId, updates, statuses) {
  return supabase.from('content_posts').update(updates)
    .eq('id', postId).eq('beautician_id', beauticianId)
    .in('status', statuses).or('post_type.neq.gallery,post_type.is.null')
    .is('external_post_id', null).is('publish_claimed_at', null);
}

router.patch('/:id', requireAuth, async (req, res) => {
  const { caption, hashtags, image_url } = req.body;
  const artworkOnly = req.body.artwork_only === true;
  if (artworkOnly && (typeof req.body.expected_caption !== 'string' || typeof image_url !== 'string' || caption !== undefined || hashtags !== undefined)) return res.status(400).json({error:'Refresh this draft before attaching its design.'});
  if (caption !== undefined && (typeof caption !== 'string' || !caption.trim())) return res.status(400).json({error:'Write a caption before saving.'});
  if (hashtags !== undefined && (!Array.isArray(hashtags) || hashtags.some(tag => typeof tag !== 'string'))) return res.status(400).json({error:'Hashtags must be a list of text tags.'});
  if (image_url !== undefined && image_url !== null) {
    if (typeof image_url !== 'string') return res.status(400).json({error:'Choose a saved photo.'});
    let problem = imageUrlProblem(image_url);
    if (!problem && image_url.includes('/object/authenticated/florrie-private/')) { try { contentAsset(req.beautician.id,image_url); } catch (err) { problem=err.message; } }
    if (problem) return res.status(400).json({error:problem});
  }
  const updates = {};
  if (caption !== undefined) updates.caption = caption.trim();
  if (hashtags !== undefined) updates.hashtags = hashtags;
  if (image_url !== undefined) updates.image_url = image_url;
  if (!Object.keys(updates).length) return res.status(400).json({error:'No draft changes supplied.'});
  let query = editablePostQuery(req.beautician.id, req.params.id, updates, artworkOnly ? ['draft'] : ['draft','failed','approved']);
  if (artworkOnly) query = query.is('image_url', null).eq('caption', req.body.expected_caption);
  const { data, error } = await query.select().maybeSingle();
  if (error) return res.status(503).json({error:'Could not save this draft. Your edits are still on screen.'});
  if (!data) return res.status(409).json({error:'This post has changed or is being published. Refresh it before editing.'});
  res.json({post:data});
});

// Scheduled posts are explicit publishing approvals, so require a saved photo
// and never move a published record or a post currently claimed by the worker.
router.post('/:id/schedule', requireAuth, async (req, res) => {
  const { scheduled_for } = req.body;
  const statuses = ['draft','failed','approved','scheduled'];
  if (scheduled_for === null) {
    const { data, error } = await editablePostQuery(req.beautician.id, req.params.id, {status:'draft',scheduled_for:null}, statuses).select().maybeSingle();
    if (error) return res.status(503).json({error:'Could not return this post to drafts.'});
    if (!data) return res.status(409).json({error:'This post has changed or is being published. Refresh its status.'});
    return res.json({post:data});
  }
  if (typeof scheduled_for !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/i.test(scheduled_for)) return res.status(400).json({error:'Choose a date and time with a timezone.'});
  const when = new Date(scheduled_for);
  if (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now()) return res.status(400).json({error:'Choose a time in the future.'});
  const {data: post, error: readError} = await supabase.from('content_posts').select('id,image_url').eq('id',req.params.id).eq('beautician_id',req.beautician.id).maybeSingle();
  if (readError) return res.status(503).json({error:'Could not check this post. Try again.'});
  if (!post) return res.status(404).json({error:'Post not found.'});
  const problem = imageUrlProblem(post.image_url);
  if (problem) return res.status(400).json({error:problem});
  const {data,error} = await editablePostQuery(req.beautician.id,req.params.id,{status:'scheduled',scheduled_for:when.toISOString()},statuses)
    .eq('image_url',post.image_url).select().maybeSingle();
  if (error) return res.status(503).json({error:'Could not schedule this post. Your chosen time is still on screen.'});
  if (!data) return res.status(409).json({error:'This post has changed or is being published. Refresh its status.'});
  res.json({post:data});
});

/**
 * POST /api/content/:id/publish
 * One-tap approve and publish to Instagram.
 */
router.post('/:id/publish', requireAuth, async (req, res) => {
  try {
    const result = await publishPost(req.beautician.id, req.params.id);
    res.json(result);
  } catch (err) {
    logger.error({ err }, 'Failed to publish content post');
    res.status(500).json({ error: 'Something went wrong' });
  }
});

/**
 * DELETE /api/content/:id
 * Discard a draft post.
 */
router.delete('/:id', requireAuth, async (req, res) => {
  const {data,error} = await supabase.from('content_posts').delete()
    .eq('id',req.params.id).eq('beautician_id',req.beautician.id)
    .in('status',['draft','failed','approved']).or('post_type.neq.gallery,post_type.is.null')
    .is('external_post_id',null).is('publish_claimed_at',null).select('id');
  if (error) return res.status(503).json({error:'Could not discard this draft. Try again.'});
  if (!data?.length) return res.status(409).json({error:'This post has changed or is being published. Refresh its status.'});
  res.json({success:true});
});

export default router;
