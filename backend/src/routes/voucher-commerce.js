import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { VoucherCommerceError, voucherOrderSchema, voucherShopSchema } from '../lib/voucher-commerce.js';
import { voucherCommerce } from '../services/voucher-commerce.js';
import logger from '../lib/logger.js';

export function createVoucherCommerceRouter(service = voucherCommerce, auth = requireAuth) {
  const router = Router();
  const publicLimit = rateLimit({ windowMs: 15 * 60000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Try again in a few minutes.' } });
  const checkoutLimit = rateLimit({ windowMs: 15 * 60000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many checkout attempts. Try again in a few minutes.' } });
  const run = handler => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { await handler(req, res); }
    catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues[0]?.message || 'Check the voucher details.', can_edit: true });
      if (error instanceof VoucherCommerceError) return res.status(error.status).json({ error: error.message, ...(error.status === 400 ? { can_edit: true } : {}) });
      if (error.code === 'P0001') return res.status(409).json({ error: error.message || 'This voucher changed. Refresh and try again.' });
      logger.warn({ code: error.code || error.name }, 'Voucher operation needs retry');
      return res.status(503).json({ error: 'Could not confirm this voucher update. Keep this page and try again.' });
    }
  };
  const id = value => z.uuid().parse(value);
  const slug = value => z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/).parse(value);
  router.get('/owner/settings', auth, run(async (req, res) => res.json({ settings: await service.settings(req.beautician.id) })));
  router.get('/owner/vouchers/:id/gift', auth, run(async (req, res) => res.json(await service.ownerGift(req.beautician.id, id(req.params.id)))));
  router.post('/owner/vouchers/:id/delivery', auth, run(async (req, res) => {
    const input = z.object({ email: z.email().max(254).transform(value => value.toLowerCase()), request_id: z.uuid(), confirm_another_copy: z.boolean().default(false) }).strict().parse(req.body);
    res.json(await service.sendManualGift(req.beautician.id, id(req.params.id), input));
  }));
  router.put('/owner/settings', auth, run(async (req, res) => res.json({ settings: await service.saveSettings(req.beautician.id, voucherShopSchema.parse(req.body)) })));
  router.get('/owner/orders', auth, run(async (req, res) => {
    const offset = z.coerce.number().int().min(0).max(100000).default(0).parse(req.query.offset);
    res.json({ orders: await service.orders(req.beautician.id, offset) });
  }));
  router.post('/owner/orders/:id/delivery', auth, run(async (req, res) => {
    const input = z.object({ confirm_another_copy: z.boolean().default(false) }).strict().parse(req.body);
    res.json(await service.retryDelivery(id(req.params.id), req.beautician.id, input.confirm_another_copy));
  }));
  router.post('/owner/orders/:id/refund', auth, run(async (req, res) => {
    z.object({ confirm: z.literal(true) }).strict().parse(req.body);
    res.json(await service.refund(id(req.params.id), req.beautician.id));
  }));
  router.use('/public', publicLimit);
  router.get('/public/:slug', run(async (req, res) => res.json(await service.catalogue(slug(req.params.slug)))));
  router.post('/public/:slug/gift', run(async (req, res) => {
    const input = z.object({ token: z.uuid() }).strict().parse(req.body);
    res.json(await service.gift(slug(req.params.slug), input.token));
  }));
  router.post('/public/:slug/orders', checkoutLimit, run(async (req, res) => {
    res.json(await service.purchase(slug(req.params.slug), voucherOrderSchema.parse(req.body)));
  }));
  router.post('/public/:slug/orders/:id/status', run(async (req, res) => {
    const input = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    res.json(await service.status(slug(req.params.slug), id(req.params.id), input.token));
  }));
  router.post('/public/:slug/orders/:id/cancel', run(async (req, res) => {
    const input = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true) }).strict().parse(req.body);
    res.json(await service.cancelCheckout(slug(req.params.slug), id(req.params.id), input.token));
  }));
  return router;
}
export default createVoucherCommerceRouter();
