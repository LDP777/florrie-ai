import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { supabase } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { aftercareCardSchema } from '../lib/aftercare-cards.js';
import { readAllMoney } from '../lib/read-all-money.js';
import logger from '../lib/logger.js';

const router = Router();
router.use(requireAuth);
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const failure = (res, error) => {
  if (error?.code === '23505') return res.status(409).json({ error: 'This treatment already has an automatic care card. Edit that card or switch it off first.' });
  logger.warn({ code: error?.code }, 'Aftercare card request failed');
  return res.status(503).json({ error: 'Could not save your aftercare settings. Try again.' });
};
router.get('/', async (req, res) => {
  try {
    const cards = await readAllMoney(() => supabase.from('aftercare_cards').select('*', { count: 'exact' }).eq('beautician_id', req.beautician.id).order('created_at', { ascending: false }).order('id'));
    const result = await supabase.from('aftercare_card_deliveries').select('id,card_id,appointment_id,state,sent_at,last_error,created_at')
      .eq('beautician_id', req.beautician.id).order('created_at', { ascending: false }).limit(30);
    if (result.error) throw result.error;
    res.json({ cards, deliveries: result.data || [] });
  } catch (error) { failure(res, error); }
});

async function save(req, res, editing) {
  const parsed = aftercareCardSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check your care instructions.' });
  const values = { ...parsed.data, beautician_id: req.beautician.id };
  if (values.treatment_id) {
    const { data, error } = await supabase.from('treatments').select('id,name').eq('id', values.treatment_id).eq('beautician_id', req.beautician.id).maybeSingle();
    if (error) return failure(res, error);
    if (!data) return res.status(400).json({ error: 'Choose one of your treatments.' });
    values.treatment_name = data.name;
  }
  try {
    let result;
    if (editing) {
      delete values.id;
      result = await supabase.from('aftercare_cards').update(values).eq('id', req.params.id).eq('beautician_id', req.beautician.id).select('*').maybeSingle();
    } else {
      values.id ||= randomUUID();
      result = await supabase.from('aftercare_cards').insert(values).select('*').single();
      if (result.error?.code === '23505') {
        const prior = await supabase.from('aftercare_cards').select('*').eq('id', values.id).eq('beautician_id', req.beautician.id).maybeSingle();
        if (!prior.error && prior.data) {
          const same = Object.entries(values).every(([key, value]) => isDeepStrictEqual(prior.data[key], value));
          if (same) return res.json({ card: prior.data });
          return res.status(409).json({ error: 'This card was already saved. Refresh and edit it to keep your latest changes.' });
        }
      }
    }
    if (result.error) return failure(res, result.error);
    if (!result.data) return res.status(404).json({ error: 'This care card is no longer available.' });
    return res.status(editing ? 200 : 201).json({ card: result.data });
  } catch (error) { return failure(res, error); }
}
router.post('/', (req, res) => save(req, res, false));
router.patch('/:id', (req, res) => save(req, res, true));
router.delete('/:id', async (req, res) => {
  const { error } = await supabase.from('aftercare_cards').delete().eq('id', req.params.id).eq('beautician_id', req.beautician.id);
  if (error) return failure(res, error);
  return res.json({ deleted: true });
});
export default router;
