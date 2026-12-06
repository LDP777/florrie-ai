import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { appointmentMoneyReport } from '../../../backend/src/lib/appointment-money.js';
/**
 * Plausible API responses, so a screen can be checked in the state Ellie sees.
 *
 * Every visual check so far renders through react-dom/server, which runs one
 * pass and never runs an effect — so every data-driven screen is measured in
 * its LOADING state. That hole is not theoretical. The booking page's prices
 * were rendering in Playfair with old-style figures, on the public page Ellie's
 * clients pay through, and check-numerals reported all 79 pages clean: the
 * price list only exists after a fetch resolves, so the check never saw a
 * single price. Levi found it by looking at his phone.
 *
 * These are matched to the real response shapes, read off the routes in
 * backend/src/routes and the setState calls that consume them. Deliberately
 * awkward data — a long treatment name, a £1,225.30, a zero — because the
 * defects worth catching live in the awkward cases, not the tidy ones.
 */

const NOW = new Date('2026-08-08T09:00:00Z');
const at = (h, m = 0) => new Date(Date.UTC(2026, 7, 8, h, m)).toISOString();

export const SALON = {
  id: 'b1', slug: 'ellindigo', business_name: 'Ellindigo', first_name: 'Ellie',
  brand_colour: '#92405e', deposit_percent: 30, currency: 'GBP',
};

export const TREATMENTS = [
  { id: 't1', name: 'Signature brows', duration_minutes: 30, price_cents: 3000, category: 'Brows' },
  { id: 't2', name: 'Brow wax', duration_minutes: 20, price_cents: 1250, category: 'Brows' },
  // The long one. A name that wraps is where a price ends up misaligned.
  { id: 't3', name: 'Brow lamination maintenance – Hybrid dye', duration_minutes: 45, price_cents: 3500, category: 'Brows' },
  { id: 't4', name: 'Lash lift & tint', duration_minutes: 60, price_cents: 4500, category: 'Lashes' },
  // The four-figure one. Thousands separators and tabular alignment only go
  // wrong once a figure is wide enough to disagree with its neighbours.
  { id: 't5', name: 'Full set + aftercare bundle', duration_minutes: 120, price_cents: 122530, category: 'Lashes' },
  { id: 't6', name: 'Consultation', duration_minutes: 15, price_cents: 0, category: 'Lashes' },
];

const CLIENTS = [
  { first_name: 'Sarah', last_name: 'M', phone: '07700900001' },
  { first_name: 'Priya', last_name: 'K', phone: '07700900002' },
  { first_name: 'Jo', last_name: 'Whitfield-Barrowman', phone: '07700900003' },   // the long one
];

export const APPOINTMENTS = [
  { id: 'a1', starts_at: at(9, 30), status: 'completed', price_cents: 3000, clients: CLIENTS[0], treatments: TREATMENTS[0] },
  { id: 'a2', starts_at: at(11, 0), status: 'confirmed', price_cents: 4500, clients: CLIENTS[1], treatments: TREATMENTS[3] },
  { id: 'a3', starts_at: at(14, 30), status: 'confirmed', price_cents: 122530, clients: CLIENTS[2], treatments: TREATMENTS[4] },
];

const ROWS = [
  { id: 'r1', created_at: at(8, 10), kind: 'rebook_nudge', summary: 'Nudged Priya to rebook', client_name: 'Priya K' },
  { id: 'r2', created_at: at(8, 40), kind: 'gap_fill', summary: 'Offered Tuesday 2pm to 3 clients', client_name: null },
];

/**
 * URL -> body. Matched loosely on path so query strings and slugs do not have
 * to be spelled out. Anything unmatched returns {} rather than 404, because a
 * page should be checkable even when a fixture for one of its calls is missing.
 */
const ROUTES = [
  // These existing app journeys use a fictional owner who has chosen Allow.
  // check-ai-permission.mjs separately exercises undecided, declined and failed saves.
  [/\/api\/auth\/ai-permission(?:\?|$)/, () => ({ permission: { granted: true, decided: true, version: 'anthropic-2026-11-29', provider: 'Anthropic', source: 'settings' } })],
  [/\/api\/working-hours(?:\?|$)/, () => ({ dates: [] })],
  [/\/rest\/v1\/date_working_hours/, () => []],
  // The beautician profile does NOT come through /api — it is a direct
  // Supabase table read (lib/supabase.js:76, .maybeSingle()), so it hits
  // /rest/v1/beauticians and fell through to the empty fallback. That made the
  // app decide the account was not set up and bounce /money to onboarding,
  // which is how five "passing" screens turned out to be a setup wizard.
  //
  // maybeSingle() sends Accept: application/vnd.pgrst.object+json and expects
  // ONE object, not an array.
  [/\/rest\/v1\/beauticians/, () => ({
    id: 'b1', auth_id: 'b1', email: 'ellie@ellindigo.test',
    first_name: 'Ellie', last_name: 'Royden', business_name: 'Ellindigo',
    slug: 'ellindigo', brand_color: '#C76B8A',
    owner_access_approved: true, onboarding_completed_at: '2026-06-01T10:00:00Z',
    trial_ends_at: '2099-01-01T00:00:00Z', plan: 'pro',
    stripe_onboarding_complete: true, timezone: 'Europe/London',
  })],
  // Same trap as beauticians above, one table further on. MoneyTracker does
  // not fetch its own history through /api — loadData() reads
  // `expenses` and `transactions` straight off Supabase, so both hit
  // /rest/v1/ and fell through to the fallback, which is an OBJECT. PostgREST
  // answers a list read with an ARRAY, supabase-js hands whatever came back
  // straight over as `data`, and `transactions.filter is not a function` took
  // the entire Money page — Pulse, tax card, Ledger tab, all of it — to the
  // ErrorBoundary. check-live still called the screen populated, because an
  // error card is text on a page.
  //
  // Arrays, therefore, and shaped like the columns the page reads. One expense
  // and one payment is enough for every tab to have something in it.
  // The Clients page reads its list straight off Supabase, not through /api,
  // so without this it renders the empty state and the row design goes
  // unreviewed. Deliberately spread across all four buckets — booked, active,
  // cooling, dormant — because the row says something different in each, and
  // one with no spend at all, because that branch hides the money column.
  [/\/rest\/v1\/clients/, () => ([
    { id: 'c1', beautician_id: 'b1', first_name: 'Priya', last_name: 'K', phone: '07700900002',
      total_visits: 9, total_spend_cents: 36000, last_visit_at: at(9, 0), archived: false },
    { id: 'c2', beautician_id: 'b1', first_name: 'Sarah', last_name: 'M', phone: '07700900001',
      total_visits: 4, total_spend_cents: 12800, last_visit_at: '2026-07-28T10:00:00Z', archived: false },
    { id: 'c3', beautician_id: 'b1', first_name: 'Jo', last_name: 'Whitfield-Barrowman', phone: '07700900003',
      total_visits: 21, total_spend_cents: 94000, last_visit_at: '2026-03-02T10:00:00Z', archived: false },
    { id: 'c4', beautician_id: 'b1', first_name: 'Megan', last_name: 'S', phone: '07700900004',
      total_visits: 0, total_spend_cents: 0, last_visit_at: null, archived: false },
  ])],
  // Upcoming bookings keyed by client, for the Clients row's "booked" branch.
  // Without it that branch renders on nobody and the design goes out unseen —
  // which is the same blind spot that let eighteen error screens pass as
  // populated.
  [/\/rest\/v1\/appointments/, () => ([
    { id: 'a2', client_id: 'c1', beautician_id: 'b1', starts_at: at(11, 0),
      status: 'confirmed', treatments: { name: 'Lash lift & tint' } },
  ])],
  [/\/rest\/v1\/expenses/, () => ([
    { id: 'e1', beautician_id: 'b1', amount_cents: 1899, vendor: 'Salon Supplies Ltd',
      description: null, category: 'products', date: '2026-08-06', tax_deductible: true,
      recurring_expense_id: null, created_at: '2026-08-06T09:00:00Z' },
  ])],
  [/\/rest\/v1\/transactions/, () => ([
    { id: 'x1', beautician_id: 'b1', amount_cents: 3000, type: 'payment', status: 'completed',
      description: 'Signature brows', created_at: '2026-08-08T10:00:00Z',
      appointments: { id: 'a1', starts_at: at(9, 30), client_id: 'c0',
        clients: { first_name: 'Sarah', last_name: 'M' }, treatments: { name: 'Signature brows' } } },
  ])],
  [/\/api\/booking\/[^/]+\/page/, () => ({ salon: SALON, treatments: TREATMENTS, addOns: [] })],
  // The client's own booking page — where Lucy Walker would have added her
  // lash lift if she had been sent the link. Never graded before: it is behind
  // a management token, so the sweep could not reach it and every other check
  // renders it as a spinner. It is also the only screen in this app that a
  // paying client sees after they have paid.
  //
  // The treatments list has to come BEFORE the bare /manage/ pattern, or the
  // more general one swallows it.
  [/\/api\/booking\/[^/]+\/manage\/[^/]+\/treatments/, () => ({
    current_treatment_id: 't1',
    extra_treatment_ids: [],
    treatments: TREATMENTS,
  })],
  [/\/api\/booking\/[^/]+\/manage\/[^/]+$/, () => ({
    appointment: {
      id: 'a1',
      startsAt: at(24 * 14 + 10, 0),
      endsAt: at(24 * 14 + 11, 0),
      status: 'confirmed',
      depositPaid: true,
      treatment: TREATMENTS[0],
      treatments: [TREATMENTS[0]],
      totalDurationMinutes: 30,
      totalPriceCents: 3000,
      client: { name: 'Lucy Walker', email: 'lucy@example.com', phone: '07700 900123' },
      beautician: { name: SALON.business_name || 'Ellindigo', brandColor: '#C76B8A' },
    },
    policy: { cancellation_notice_hours: 48 },
    patchTests: [],
    needsPatchTest: false,
    pendingForms: [],
    payment: { depositPaidCents: 1000, remainingCents: 2000, bankDetails: null },
  })],
  [/\/api\/products\/public/, () => ({ products: [] })],
  [/\/api\/notifications\/sms\/reminders$/, () => ({ reminders: [
    { kind: 'appointment_reminder', starts_at: '2026-09-10T10:00:00Z', status: 'whatsapp', ended: true, appointment_id: null },
    { kind: 'patch_test', starts_at: '2026-09-11T11:00:00Z', status: 'accepted', ended: false, appointment_id: 'example' },
  ] })],
  // SMS uses the current shared monthly meter, not the old weekly SMS ledger.
  [/\/api\/notifications\/sms\/config$/, () => ({
    bird_configured: true, sms_originator: 'Demo Salon', sms_originator_source: 'beautician',
    sms_inbound_number: null, sms_channel_id: null, shared_sms_number: '+447700900000',
    two_way: false, schema_split: true, sms_enabled: false, channel: 'whatsapp',
    provider: { name: 'bird', configured: true, available: true, test_available: true, status: 'ready_for_test', message: 'SMS is provided by Florrie. Send a test to your phone before using it.' },
  })],
  [/\/api\/notifications\/preferences$/, () => ({
    notification_prefs: {}, client_reminder_prefs: { channel: 'whatsapp', reminder_1h: false, rebook_nudge: true },
  })],
  [/\/api\/whatsapp\/status$/, () => ({
    connected: false, phone: null, pending_activation: false, retry: null,
    usage: { sms_sent: 63, whatsapp_sent: 65, total_sent: 128, free_limit: 120, remaining: 0, overage_total_pence: 48, month: '2026-09-01' },
  })],
  [/\/api\/appointments/, () => ({ data: APPOINTMENTS, count: APPOINTMENTS.length })],
  [/\/api\/agents\/counts/, () => ({ approvals: 2, inbox: 1, handledToday: 4 })],
  [/\/api\/activity\/feed/, () => ({ rows: ROWS })],
  [/\/api\/activity\/stats/, () => ({ handled_total: 128, hours_saved: 9 })],
  // /week-review reads stats.from.slice(8) straight out of the response, so
  // the generic fallback took the page to the ErrorBoundary. It was the last
  // of the eighteen.
  [/\/api\/activity\/week-review/, () => ({
    from: '2026-08-02', to: '2026-08-08', total_handled: 37,
    messages_answered: 22, gaps_filled: 4, brought_back: 3, bookings_taken: 8,
    takings_pence: 122530, hours_saved: 6,
  })],
  [/\/api\/outbound\/pending/, () => ({ pending: [{ id: 'p1', body: 'Hi Sarah, fancy your usual Thursday?' }] })],
  [/\/api\/escalations/, () => ({ escalations: [] })],
  [/\/api\/florrie-thinks/, () => ({ cards: [] })],
  // The tax-year card. Deliberately wide values: a four-figure income against a
  // two-figure expense is the exact pair that collided on Ellie's screen, and a
  // six-figure income is what a fixed gap tuned to today's numbers would fail on.
  //
  // SHAPED LIKE THE ROUTE, current/previous and all. This was once a flat
  // { income_cents, tax_year, prior } object, which no version of
  // GET /api/money/year-to-date has ever returned — it answers
  // { current: {...}, previous: {...} } (backend/src/routes/money.js). The page
  // reads `data.current.tax_year` on load, so the flat fixture threw
  // "Cannot read properties of undefined (reading 'tax_year')" straight into
  // the ErrorBoundary and every /money shot was of the error card. A fixture
  // that does not match its route grades the error screen and calls it clean.
  [/\/api\/money\/year-to-date/, () => ({
    current: {
      tax_year: '2026-27', start: '2026-04-06', end: '2027-04-05', as_at: '2026-08-08',
      income_cents: 1000960, expenses_cents: 6571, profit_cents: 994389,
    },
    previous: {
      tax_year: '2025-26', start: '2025-04-06', end: '2026-04-05', as_at: '2025-08-08',
      income_cents: 412300, expenses_cents: 51120, profit_cents: 361180,
      full_year: { income_cents: 998400, expenses_cents: 132050, profit_cents: 866350 },
    },
  })],
  // Same story as year-to-date: { rows, totals } is not what this route has
  // ever answered. The Pulse tab reads reports.revenue.this_month_cents
  // unguarded, so the wrong envelope was an ErrorBoundary, not a blank card.
  [/\/api\/money\/reports/, () => ({
    appointments: appointmentMoneyReport(APPOINTMENTS, { now: NOW }),
    revenue: { this_month_cents: 1000960, last_month_cents: 812400, change_pct: 23 },
    rebooking_rate: { pct: 68, completed: 25, rebooked: 17 },
    no_show_rate: { pct: 4, total: 25, no_shows: 1 },
    insight: 'Rebooking is up on last month. Keep asking at the chair.',
  })],
  // Same rule as year-to-date: the whole envelope, not just the rows. The
  // Ledger tab reads summary, tax_years, page/page_size/total_rows and
  // truncated off the top level, and each row's running_total_cents. Expenses
  // come back NEGATIVE — that is the route's sign convention (see
  // backend/src/lib/ledger.js), and a fixture with a positive expense would
  // paint an outgoing 18.99 green.
  [/\/api\/money\/ledger/, () => ({
    rows: [
      { id: 'l1', kind: 'income', date: '2026-08-07', amount_cents: 3000, category: 'payment',
        vendor: null, description: 'Signature brows', recurring_expense_id: null,
        tax_deductible: true, running_total_cents: 1101 },
      { id: 'l2', kind: 'expense', date: '2026-08-06', amount_cents: -1899, category: 'products',
        vendor: 'Salon Supplies Ltd', description: null, recurring_expense_id: null,
        tax_deductible: true, running_total_cents: -1899 },
    ],
    page: 1, page_size: 50, total_rows: 2, has_more: false,
    summary: {
      income_cents: 3000, expenses_cents: 1899, net_cents: 1101, running_total_cents: 1101,
      row_count: 2,
      by_category: {
        payment: { kind: 'income', total_cents: 3000, count: 1 },
        products: { kind: 'expense', total_cents: 1899, count: 1 },
      },
    },
    filters: { from: '2026-04-06', to: '2027-04-05', category: null, type: 'all', tax_year: '2026-27' },
    tax_years: ['2026-27', '2025-26'],
    truncated: false,
  })],
  [/\/api\/money/, () => ({ takings_cents: 122530, expenses_cents: 1899, profit_cents: 120631 })],
  [/\/api\/treatments/, () => ({ data: TREATMENTS })],
  [/\/api\/clients/, () => ({ data: CLIENTS.map((c, i) => ({ id: `c${i}`, ...c, total_spend_cents: 12000 * (i + 1) })) })],
];

export function bodyFor(url) {
  for (const [re, make] of ROUTES) if (re.test(url)) return make();
  return FALLBACK;
}

/**
 * The catch-all used to be `{}`, and that is worse than useless: a page that
 * does `data.rows.filter(...)` on it dies with "C.filter is not a function"
 * before it renders a pixel, so a missing fixture looks exactly like a broken
 * screen. Supabase REST returns an ARRAY, and most of this app's own routes
 * return { data } or { rows }. Answering with all three shapes at once means an
 * unmatched call renders empty rather than throwing.
 */
const FALLBACK = Object.assign([], { data: [], rows: [], items: [], count: 0 });

/** Installed inside the page, so the app's own fetch calls resolve. */
export function fetchStubSource() {
  return `
    const ROUTES = ${JSON.stringify(ROUTES.map(([re]) => re.source))};
    const BODIES = ${JSON.stringify(ROUTES.map(([, make]) => make()))};
    window.fetch = (input) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      // An unmatched call must render empty, not throw, or a missing fixture
      // is indistinguishable from a broken screen.
      //
      // It cannot be the one object FALLBACK is. FALLBACK is an ARRAY carrying
      // { data, rows, items } as properties, and that trick only survives
      // in-process: this body goes over a Response as JSON, and JSON.stringify
      // drops properties hung off an array. So the fallback here was a plain
      // OBJECT, a PostgREST call with no fixture got an object where
      // supabase-js hands back an array, and any page that filters its own
      // table read died before it painted.
      //
      // EIGHTEEN of eighty-one routes were rendering the ErrorBoundary that
      // way while check-live called them clean — a crash card is text on a
      // page, so nothing is low-contrast, nothing is past the edge and no
      // figure is in the wrong face. Every assertion sails through.
      //
      // The url says which convention the caller expects: PostgREST answers a
      // list read with an array, this app's own routes answer with { data } or
      // { rows }. That is the whole fix.
      const isRest = url.indexOf('/rest/v1/') !== -1;
      let body = isRest ? [] : { data: [], rows: [], items: [], count: 0 };
      for (let i = 0; i < ROUTES.length; i++) {
        if (new RegExp(ROUTES[i]).test(url)) { body = BODIES[i]; break; }
      }
      return Promise.resolve(new Response(JSON.stringify(body), {
        status: 200, headers: { 'content-type': 'application/json', ...(Array.isArray(body) ? { 'content-range': '0-' + Math.max(0, body.length - 1) + '/' + body.length } : {}) },
      }));
    };
  `;
}

export const FIXTURE_NOW = NOW;

/**
 * A shape-valid Supabase session, seeded into localStorage before the app boots.
 *
 * Without it check-live can only reach the three public routes, and the screens
 * Ellie actually lives on — Today, Money, Inbox, Clients — are checked by
 * nothing but the SSR pass, which sees a loading spinner. That is precisely the
 * blind spot that let "£10,009.60£65.71" reach her phone: the tax card is on
 * /money, behind this gate.
 *
 * The token is a syntactically valid unsigned JWT with a far-future expiry. It
 * authenticates nothing — every request is answered by the fetch stub above, so
 * it never leaves the browser — it exists only so `supabase.auth.getSession()`
 * returns a session and the app renders its signed-in tree.
 */
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * The Supabase URL this dist was actually built against, read out of the
 * bundle.
 *
 * The seed above keys localStorage on the project ref taken from the host, so
 * a caller that guesses the URL seeds a key nobody reads, the app decides
 * nobody is signed in, and every signed-in route quietly renders the LOGIN
 * page. check-live learned that the hard way — five "passing" screens turned
 * out to be a sign-in form — and shoot-live.mjs was still guessing from
 * process.env months later, so every screenshot taken of a signed-in screen
 * without VITE_SUPABASE_URL exported was a picture of the login page.
 *
 * Reading it out of the build is the only version that cannot drift.
 */
export function bundleSupabaseUrl(distDir) {
  try {
    for (const f of readdirSync(join(distDir, 'assets'))) {
      if (!/^(supabase|index)-.*\.js$/.test(f)) continue;
      const m = /https:\/\/[a-z0-9-]+\.supabase\.co/.exec(readFileSync(join(distDir, 'assets', f), 'utf8'));
      if (m) return m[0];
    }
  } catch {}
  return 'https://placeholder.supabase.co';
}

/**
 * Did we end up on the screen we asked for, or on the sign-in form?
 * Returns a description of the wrong screen, or null when it is the right one.
 */
export const WRONG_SCREEN_PROBE = `() => {
  const t = document.body.innerText || '';
  if (/Welcome back|Continue with Apple|Forgot password/.test(t)) return 'the LOGIN page';
  if (/Welcome to florrie\\.ai|Step 1 of 6|Let's get your business set up/.test(t)) return 'the ONBOARDING wizard';
  // The third way to pass vacuously, and the one that hid the longest: the
  // page threw and React swapped in the ErrorBoundary. A crash card has no
  // low-contrast text, nothing past the edge and no figures in the wrong
  // face, so every assertion sails through and the route reports clean.
  // /clients was doing exactly this — "n.map is not a function" — while the
  // sweep counted it among 81 populated screens.
  if (/We hit an unexpected error|Something went wrong/.test(t)) return 'the ERROR BOUNDARY (the page threw)';
  return null;
}`;

export function sessionSeedSource(supabaseUrl = 'http://localhost/stub') {
  const exp = 4102444800;   // 2100-01-01, so it never expires mid-run
  const user = { id: 'b1', aud: 'authenticated', role: 'authenticated', email: 'ellie@ellindigo.test' };
  const token = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ ...user, sub: 'b1', exp })}.stub`;
  const session = {
    access_token: token, refresh_token: 'stub-refresh', token_type: 'bearer',
    expires_in: 3600, expires_at: exp, user,
  };
  // supabase-js keys its storage on the project ref taken from the URL host.
  const ref = (() => { try { return new URL(supabaseUrl).hostname.split('.')[0]; } catch { return 'stub'; } })();
  return `
    try {
      const s = ${JSON.stringify(session)};
      // Both the current key format and the legacy one, so this keeps working
      // across a supabase-js upgrade rather than silently falling back to the
      // logged-out tree and checking a login page by accident.
      localStorage.setItem('sb-${ref}-auth-token', JSON.stringify(s));
      localStorage.setItem('supabase.auth.token', JSON.stringify({ currentSession: s, expiresAt: ${exp} }));
    } catch {}
  `;
}
