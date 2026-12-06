import { valueReceipt } from '../services/value-receipt.js';
/**
 * Usage routes, Day 5 of the 2026-05-28 refactor sprint.
 *
 *   GET /api/usage/messages
 *     -> { used, limit, month_start, month_end }
 *
 * Used drives the slim usage panel on Hub. limit defaults to 120, the
 * messaging cap baked into the GBP29 plan. We count outbound rows in
 * the `messages` table for this beautician, this calendar month.
 */
import { Router } from 'express';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import logger from '../lib/logger.js';

const router = Router();

const DEFAULT_LIMIT = 120;

function monthBounds(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0);
  return { start, end };
}

router.get('/messages', requireAuth, async (req, res) => {
  try {
    const { start, end } = monthBounds();

    // Read the BILLING meter (message_usage), not a raw messages count: the
    // number Ellie sees must be the number that bills. The old count included
    // free in-window replies, so the panel read 22 while billing metered 9.
    const monthKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
    const { data: usageRow } = await supabase
      .from('message_usage')
      .select('sms_sent, whatsapp_sent, free_limit')
      .eq('beautician_id', req.beautician.id)
      .eq('month', monthKey)
      .maybeSingle();

    // Instagram DMs cost nothing and are never billed, but they are real
    // work Florrie did: show them alongside the meter, clearly free.
    const { count: igCount } = await supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('beautician_id', req.beautician.id)
      .eq('channel', 'instagram')
      .eq('direction', 'outbound')
      .gte('created_at', start.toISOString())
      .lt('created_at', end.toISOString());

    if (usageRow) {
      return res.json({
        used: (usageRow.sms_sent || 0) + (usageRow.whatsapp_sent || 0),
        limit: usageRow.free_limit || DEFAULT_LIMIT,
        instagram_free: igCount || 0,
        month_start: start.toISOString(),
        month_end: end.toISOString(),
      });
    }

    // No metered row yet this month: fall back to the raw outbound count.
    const { count, error } = await supabase
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('beautician_id', req.beautician.id)
      .eq('direction', 'outbound')
      .gte('created_at', start.toISOString())
      .lt('created_at', end.toISOString());

    if (error) {
      logger.error({ err: error }, 'usage.messages count failed');
      // Fail soft, fresh tenant returns 0/120.
      return res.json({
        used: 0,
        limit: DEFAULT_LIMIT,
        month_start: start.toISOString(),
        month_end: end.toISOString(),
        error: true,
      });
    }

    res.json({
      used: count || 0,
      limit: req.beautician?.message_limit || DEFAULT_LIMIT,
      month_start: start.toISOString(),
      month_end: end.toISOString(),
    });
  } catch (err) {
    logger.error({ err }, 'usage.messages threw');
    res.status(500).json({ error: 'Failed to load usage' });
  }
});




/**
 * GET /api/usage/voice
 * Voice-moat headline: of the replies that started as Florrie drafts in the
 * last 30 days, how many went out untouched?
 */
router.get('/voice', requireAuth, async (req, res) => {
  try {
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const { data, error } = await supabase
      .from('voice_metrics')
      .select('untouched, similarity')
      .eq('beautician_id', req.beautician.id)
      .gte('created_at', since);
    if (error) throw error;
    const total = data?.length || 0;
    const untouched = (data || []).filter((r) => r.untouched).length;
    return res.json({
      total,
      untouched,
      pct: total ? Math.round((untouched / total) * 100) : null,
    });
  } catch (err) {
    logger.warn({ err }, 'voice stats failed');
    return res.json({ total: 0, untouched: 0, pct: null });
  }
});

router.get('/value-receipt', requireAuth, async (req, res) => {
  const owner = req.beautician.id;
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const month = new Date(start).toISOString();
  const fields = 'id,created_at,starts_at,clients(first_name,last_name),treatments(name),transactions(type,status,amount_cents,stripe_payment_intent_id)';
  try {
    const results = await Promise.all([
      supabase.from('appointments')
        .select(fields + ',client_id,status,price_cents,booked_via,ai_booked,payment_type,deposit_paid,deposit_status,deposit_cents')
        .eq('beautician_id', owner).gte('created_at', month).lte('created_at', now.toISOString()),
      supabase.from('ai_actions').select('action_type,client_id,created_at,outcome')
        .eq('beautician_id', owner).eq('outcome', 'success')
        .gte('created_at', new Date(start - 7 * 86400000).toISOString())
        .or('action_type.like.gap_fill%,action_type.eq.rebook_nudge'),
      supabase.from('appointments')
        .select(fields + ',policy_fee_charged_at,policy_fee_amount_cents,policy_fee_payment_intent_id')
        .eq('beautician_id', owner).gte('policy_fee_charged_at', month).lte('policy_fee_charged_at', now.toISOString()),
    ]);
    for (const result of results) if (result.error) throw result.error;
    return res.json(valueReceipt(month.slice(0,7), ...results.map(r => r.data)));
  } catch (err) {
    logger.warn({ err }, 'value receipt failed');
    return res.status(503).json({ error: 'Could not check booking totals.' });
  }
});

export default router;
