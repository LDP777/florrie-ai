import { salonCheck } from '../lib/salon-check.js';
import { Router } from 'express';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { decide, invite, linkedProfile, read, uuid } from '../services/salon-links.js';

const router = Router();
router.use(requireAuth, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
const route = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, req.beautician.id, req.params.client));
  } catch (e) {
    res
      .status(e.status || 503)
      .json({ error: e.status ? e.message : 'Could not check this record. Refresh to try again.' });
  }
};
router.get(
  '/:client',
  route(async (req, owner, id) => ({
    link: await linkedProfile(supabase, owner, id, req.beautician.timezone),
  })),
);
router.post(
  '/:client/invite',
  route((req) => invite(supabase, req.beautician, req.params.client)),
);
router.post(
  '/:client/decision',
  route((req, owner, id) => decide(supabase, owner, id, req.body.id, req.body.decision)),
);

// Resolve a private management URL only when the artist asks for this draft.
router.get(
  '/:client/patch-draft/:appointment',
  route(async (req, owner, client) => {
    const appointment = req.params.appointment;
    const changed = () =>
      Object.assign(new Error('Check the appointment and patch-test record again before arranging a test.'), {
        status: 409,
      });
    if (!uuid(client) || !uuid(appointment)) throw changed();
    const { visits } = await salonCheck(supabase, owner, new Date(), { detailed: true });
    const visit = visits?.find((v) => v.id === appointment && v.client === client);
    if (!visit?.canArrange || visit.patch !== 'check_record') throw changed();
    const row = await read(
      supabase
        .from('appointments')
        .select('management_token,starts_at')
        .eq('id', appointment)
        .eq('client_id', client)
        .eq('beautician_id', owner)
        .eq('status', 'confirmed')
        .maybeSingle(),
    );
    const slug = req.beautician.booking_slug;
    if (!row?.management_token || !slug || row.starts_at.slice(0, 16) !== visit.when) throw changed();
    const url = new URL(
      '/book/' + encodeURIComponent(slug) + '/manage/' + encodeURIComponent(row.management_token),
      process.env.FRONTEND_URL || 'https://florrie.ai',
    );
    url.searchParams.set('book', 'patch');
    return {
      text:
        'Hi' +
        (visit.name ? ' ' + visit.name : '') +
        ', could you use your booking link to arrange a patch test before your treatment? If there isn’t a time that works or you’ve already had a test with us, please let me know. ' +
        url.href,
    };
  }),
);
router.get(
  '/:client/sources',
  route(async (req, owner, id) => {
    if (!uuid(id)) throw Object.assign(new Error('Choose a conversation.'), { status: 400 });
    const [campaigns, tags] = await Promise.all([
      read(
        supabase
          .from('content_campaigns')
          .select('id,content_posts(beautician_id,caption,purpose,posted_at,deleted_at,post_type)')
          .eq('beautician_id', owner)
          .order('created_at', { ascending: false })
          .limit(100),
      ),
      read(
        supabase
          .from('content_enquiries')
          .select('campaign_id')
          .eq('beautician_id', owner)
          .eq('client_id', id),
      ),
    ]);
    return {
      posts: campaigns
        .filter(
          (c) =>
            c.content_posts?.beautician_id === owner &&
            !c.content_posts.deleted_at &&
            c.content_posts.post_type !== 'gallery',
        )
        .map((c) => ({
          id: c.id,
          title: c.content_posts.purpose?.title || c.content_posts.caption?.slice(0, 74) || 'Untitled post',
          tagged: tags.some((t) => t.campaign_id === c.id),
        })),
    };
  }),
);
router.post(
  '/:client/source',
  route(async (req, owner, id) => {
    const { campaign, message, remove } = req.body;
    const invalid = () =>
      Object.assign(new Error('Choose an incoming message and a saved post from your salon.'), {
        status: 400,
      });
    if (!uuid(id) || !uuid(campaign)) throw invalid();
    if (remove === true) {
      await read(
        supabase
          .from('content_enquiries')
          .delete()
          .eq('beautician_id', owner)
          .eq('client_id', id)
          .eq('campaign_id', campaign),
      );
      return { ok: true };
    }
    if (!uuid(message)) throw invalid();
    const [post, inbound] = await Promise.all([
      read(
        supabase
          .from('content_campaigns')
          .select('id')
          .eq('id', campaign)
          .eq('beautician_id', owner)
          .maybeSingle(),
      ),
      read(
        supabase
          .from('messages')
          .select('id')
          .eq('id', message)
          .eq('beautician_id', owner)
          .eq('client_id', id)
          .eq('direction', 'inbound')
          .maybeSingle(),
      ),
    ]);
    if (!post || !inbound) throw invalid();
    await read(
      supabase
        .from('content_enquiries')
        .upsert(
          { beautician_id: owner, client_id: id, campaign_id: campaign, message_id: message },
          { onConflict: 'campaign_id,client_id', ignoreDuplicates: true },
        ),
    );
    return { ok: true };
  }),
);
export default router;
