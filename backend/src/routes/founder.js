import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import Stripe from 'stripe';
import { supabase } from '../config.js';
import { requireFounder } from '../middleware/founder-auth.js';
import { normaliseIp } from '../middleware/rate-limit.js';
import { createFounderAnalyticsService } from '../services/founder-analytics.js';

const STATUSES = new Set(['all', 'artists', 'approved', 'pending', 'booking_clients', 'incomplete', 'unassigned', 'active', 'inactive', 'trial', 'past_due']);
function invalid(message) { return Object.assign(new Error(message), { status: 400, code: 'FOUNDER_INVALID_QUERY' }); }
function scalar(query, key) {
  if (query[key] === undefined) return undefined;
  if (typeof query[key] !== 'string') throw invalid(`Check ${key}.`);
  return query[key];
}
function integer(query, key, fallback, maximum) {
  const value = scalar(query, key);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > maximum) throw invalid(`Check ${key}.`);
  return Number(value);
}
export function founderOptions(query = {}, exporting = false, audience = 'accounts') {
  const from = scalar(query, 'from'), to = scalar(query, 'to');
  if (Boolean(from) !== Boolean(to)) throw invalid('Choose both a start and an end date.');
  if ([from, to].some(value => value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value))) throw invalid('Use valid dates.');
  const internal = scalar(query, 'include_internal');
  if (internal !== undefined && !['true', 'false'].includes(internal)) throw invalid('Check the internal-account filter.');
  const allowedStatuses = audience === 'waitlist' ? new Set(['all', 'active', 'unsubscribed', 'no_consent']) : STATUSES;
  const status = scalar(query, 'status') || (audience === 'waitlist' ? 'active' : 'artists');
  if (!allowedStatuses.has(status)) throw invalid('Choose a valid account filter.');
  const search = (scalar(query, 'search') || '').trim();
  if (search.length > 160 || /[\u0000-\u001f\u007f]/.test(search)) throw invalid('Use a shorter account search.');
  return { from, to, includeInternal: internal === 'true', status, search,
    page: exporting ? 1 : integer(query, 'page', 1, 100000),
    limit: exporting ? 10000 : integer(query, 'limit', 25, 100), export: exporting };
}

// Spreadsheet programs interpret leading symbols as formulas even inside
// quoted fields. Prefix text, then RFC 4180 quote every field.
export function founderCsvCell(input) {
  let value = input == null ? '' : String(input);
  value = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (/^[\s\uFEFF]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value)) value = `'${value}`;
  return `"${value.replaceAll('"', '""')}"`;
}
export function founderAccountsCsv(items) {
  const columns = [
    ['Account ID', row => row.auth_id], ['Business', row => row.business_name],
    ['Owner', row => row.owner_name], ['Email', row => row.email], ['Account type', row => row.account_type],
    ['Internal account', row => row.is_internal ? 'Yes' : 'No'], ['Created', row => row.created_at],
    ['Artist registration', row => row.artist_registered_at], ['Last sign-in', row => row.last_sign_in_at], ['Last recorded activity', row => row.last_recorded_activity_at],
    ['Subscription status', row => row.subscription_status], ['Plan', row => row.plan],
    ['Onboarding complete', row => row.onboarding_complete ? 'Yes' : 'No'],
    ['Bookings in period', row => row.counts?.bookings], ['Messages in period', row => row.counts?.messages],
    ['AI actions in period', row => row.counts?.ai_actions], ['Posts in period', row => row.counts?.content_posts],
    ['Client records', row => row.counts?.clients],
  ];
  return '\uFEFF' + [columns.map(([label]) => founderCsvCell(label)).join(','),
    ...items.map(row => columns.map(([, read]) => founderCsvCell(read(row))).join(','))].join('\r\n') + '\r\n';
}

export function founderWaitlistCsv(items) {
  const columns = ['Name', 'Email', 'Joined', 'Status', 'Source', 'Consent recorded', 'Unsubscribed', 'Test record'];
  return '\uFEFF' + [columns.map(founderCsvCell).join(','), ...items.map(row =>
    [row.name, row.email, row.signed_up_at, row.status, row.source, row.marketing_consent_at, row.unsubscribed_at, row.is_test ? 'Yes' : 'No'].map(founderCsvCell).join(','))].join('\r\n') + '\r\n';
}

export function createFounderRouter({ analytics, authorize = requireFounder, limits = true } = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Pragma': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow' });
    res.vary('Authorization');
    next();
  });
  if (limits) router.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
    keyGenerator: req => normaliseIp(req.ip || req.socket?.remoteAddress || 'unknown'),
    message: { error: 'Too many dashboard requests. Try again in a minute.' } }));
  const exportLimit = limits ? rateLimit({ windowMs: 60_000, limit: 3, standardHeaders: true, legacyHeaders: false,
    keyGenerator: req => req.founder.auth_user_id, message: { error: 'Wait a minute before exporting again.' } }) : (_req, _res, next) => next();
  const handle = fn => async (req, res) => {
    try { await fn(req, res); } catch (error) {
      const status = [400, 404, 413].includes(error.status) ? error.status : 503;
      // Never expose SQL, provider errors, query fragments or tokens.
      const message = status === 400 ? 'Check the date range and filters.'
        : status === 404 ? 'That account is no longer available.'
          : status === 413 ? 'There are too many records to export at once. Narrow the filters.'
            : 'The dashboard could not load this data. Please try again.';
      res.status(status).json({ code: `FOUNDER_${status}`, error: message });
    }
  };
  // Older installed workers cache GET /api/* regardless of Cache-Control.
  // The founder UI uses bodyless POST reads so even those workers cannot store
  // or replay protected responses. GET remains available to trusted tooling.
  const read = (path, ...handlers) => router.route(path).get(...handlers).post(...handlers);
  read('/access', authorize({ endpoint: 'access' }), (_req, res) => res.json({ authorized: true, viewer: { email: _req.founder.email || null } }));
  read('/dashboard', authorize({ endpoint: 'dashboard' }), handle(async (req, res) => res.json(await analytics.snapshot(founderOptions(req.query)))));
  read('/accounts-export', authorize({ endpoint: 'accounts_export', action: 'export' }), exportLimit, handle(async (req, res) => {
    const result = await analytics.accounts(founderOptions(req.query, true));
    if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total !== result.items.length || result.total > 10000) {
      throw Object.assign(new Error('Incomplete export'), { status: result.total > 10000 ? 413 : 503 });
    }
    res.set('Content-Disposition', 'attachment; filename="florrie-accounts.csv"');
    res.type('text/csv; charset=utf-8').send(founderAccountsCsv(result.items));
  }));
  read('/accounts', authorize({ endpoint: 'accounts' }), handle(async (req, res) => res.json(await analytics.accounts(founderOptions(req.query)))));
  read('/waitlist', authorize({ endpoint: 'waitlist' }), handle(async (req, res) => res.json(await analytics.waitlist(founderOptions(req.query, false, 'waitlist')))));
  read('/waitlist-export', authorize({ endpoint: 'waitlist_export', action: 'export' }), exportLimit, handle(async (req, res) => {
    const result = await analytics.waitlist(founderOptions(req.query, true, 'waitlist'));
    if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total !== result.items.length || result.total > 10000) {
      throw Object.assign(new Error('Incomplete export'), { status: result.total > 10000 ? 413 : 503 });
    }
    res.set('Content-Disposition', 'attachment; filename="florrie-launch-waitlist.csv"');
    res.type('text/csv; charset=utf-8').send(founderWaitlistCsv(result.items));
  }));
  read('/accounts/:authId', authorize({ endpoint: 'account', subject: req => req.params.authId }), handle(async (req, res) => {
    const result = await analytics.account(req.params.authId, founderOptions(req.query));
    if (!result) throw Object.assign(new Error('Not found'), { status: 404 });
    res.json(result);
  }));
  return router;
}

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 15_000, maxNetworkRetries: 1 }) : null;
export default createFounderRouter({ analytics: createFounderAnalyticsService({ db: supabase, stripe }) });
