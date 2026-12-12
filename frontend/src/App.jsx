import CheckoutProblem from './components/CheckoutProblem.jsx';
import UnavailableTool from './components/UnavailableTool.jsx';
import './styles/ai-permission.css';
import './styles/shared-salon.css';
import { AiPermissionProvider } from './contexts/AiPermissionContext.jsx';
import AiDataPermission from './components/AiDataPermission.jsx';
import './styles/client-privacy.css';
import './styles/liquid-glass.css';
import ControlGlass from './components/glass/ControlGlass';
import { ClientPrivacyProvider, ClientPrivacyToggle, ClientPrivacyStatus, useClientPrivacy } from './contexts/ClientPrivacyContext.jsx';
import { FlorrieOrb } from './components/ui/FlorrieEffects.jsx';
import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, matchPath } from 'react-router-dom';
import { supabase } from './lib/supabase.js';
import { API_BASE } from './lib/config.js';
import { useTheme } from './lib/theme.jsx';
import { useBeautician } from './lib/supabase.js';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import PlanGate from './components/PlanGate.jsx';
import InstallPrompt from './components/InstallPrompt.jsx';
import CoachNudge from './components/CoachNudge.jsx';
import FloatingMic from './components/FloatingMic.jsx';
import MoreSectionNav from './components/MoreSectionNav.jsx';
import AccountDeletionProgress from './components/AccountDeletionProgress.jsx';
import SalonAccessClosed from './components/SalonAccessClosed.jsx';
import { isVoiceEnabled } from './lib/voicePref.js';
import { CoachProvider } from './contexts/CoachContext.jsx';
import { isIOSNative } from './lib/platform.js';
import { hapticTap } from './lib/native.js';
import { startAuthStartup } from './lib/auth-startup.js';
import { readFounderReturn, takeFounderReturn } from './lib/founder-return.js';
import { salonInviteFromLocation, salonInvitePath, readSalonInvite } from './lib/salon-invite-return.js';
import Button from './components/ui/Button.jsx';
import Icon, { iconName } from './components/ui/Icon';

// Lazy-loaded pages (code splitting , each becomes its own chunk)
const CalendarView = lazy(() => import('./pages/CalendarView.jsx'));
const CalendarFull = lazy(() => import('./pages/CalendarFull.jsx'));
const ValueBreakdown = lazy(() => import('./pages/ValueBreakdown.jsx'));
const Escalations = lazy(() => import('./pages/Escalations.jsx'));
const UpdatesDot = lazy(() => import('./components/UpdatesDot.jsx'));
const ContentAutopilot = lazy(() => import('./pages/ContentAutopilot.jsx'));
const Content = lazy(() => import('./pages/Content.jsx'));
const MoneyTracker = lazy(() => import('./pages/MoneyTracker.jsx'));
const BookingPage = lazy(() => import('./pages/BookingPage.jsx'));
const TrainingCatalogue = lazy(() => import('./pages/TrainingCatalogue.jsx'));
const TrainingBooking = lazy(() => import('./pages/TrainingBooking.jsx'));
const ConsultationFormPublic = lazy(() => import('./pages/ConsultationFormPublic.jsx'));
const ConsultationFormBuilder = lazy(() => import('./pages/ConsultationFormBuilder.jsx'));
const Onboarding = lazy(() => import('./pages/Onboarding.jsx'));
const Login = lazy(() => import('./pages/Login.jsx'));
const FounderDashboard = lazy(() => import('./pages/FounderDashboard.jsx'));
const Clients = lazy(() => import('./pages/Clients.jsx'));
const Treatments = lazy(() => import('./pages/Treatments.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const SetupHub = lazy(() => import('./pages/SetupHub.jsx'));
const Team = lazy(() => import('./pages/Team.jsx'));
const SharedSalon = lazy(() => import('./pages/SharedSalon.jsx'));
const PublicMembership = lazy(() => import('./pages/PublicMembership.jsx'));
const GiftVoucherShop = lazy(() => import('./pages/GiftVoucherShop.jsx'));
const GiftVoucherCard = lazy(() => import('./pages/GiftVoucherCard.jsx'));
const Insights = lazy(() => import('./pages/Insights.jsx'));
const Analytics = lazy(() => import('./pages/Analytics.jsx'));
// Waitlist removed , use WaitlistPro (/waitlist-pro) instead
const Campaigns = lazy(() => import('./pages/Campaigns.jsx'));
const VoiceCommander = lazy(() => import('./pages/VoiceCommander.jsx'));
const Reviews = lazy(() => import('./pages/Reviews.jsx'));
const ClientImport = lazy(() => import('./pages/ClientImport.jsx'));
const Loyalty = lazy(() => import('./pages/Loyalty.jsx'));
const Aftercare = lazy(() => import('./pages/Aftercare.jsx'));
const SmartSchedule = lazy(() => import('./pages/SmartSchedule.jsx'));
const GiftVouchers = lazy(() => import('./pages/GiftVouchers.jsx'));
const Notifications = lazy(() => import('./pages/Notifications.jsx'));
const HoursExceptions = lazy(() => import('./pages/HoursExceptions.jsx'));
const Knowledge = lazy(() => import('./pages/Knowledge.jsx'));
const PatchTests = lazy(() => import('./pages/PatchTests.jsx'));
// IntakeForms removed , duplicate of ConsultationFormBuilder (/consultation-forms)
// Reports removed , merged into Analytics (/analytics → Export tab)
// Policies page retired (redirects to Settings > Policy). Import removed.
const BusinessProfile = lazy(() => import('./pages/BusinessProfile.jsx'));
const RebookReminders = lazy(() => import('./pages/RebookReminders.jsx'));
const Inbox = lazy(() => import('./pages/Inbox.jsx'));
const Packages = lazy(() => import('./pages/Packages.jsx'));
const MessageTemplates = lazy(() => import('./pages/MessageTemplates.jsx'));
const Referrals = lazy(() => import('./pages/Referrals.jsx'));
const Portfolio = lazy(() => import('./pages/Portfolio.jsx'));
const AppointmentNotes = lazy(() => import('./pages/AppointmentNotes.jsx'));
const ExpensesPage = lazy(() => import('./pages/Expenses.jsx'));
const PhotoConsent = lazy(() => import('./pages/PhotoConsent.jsx'));
const WaitlistPro = lazy(() => import('./pages/WaitlistPro.jsx'));
const ClientTimeline = lazy(() => import('./pages/ClientTimeline.jsx'));
const StaffRota = lazy(() => import('./pages/StaffRota.jsx'));
const DepositTracker = lazy(() => import('./pages/DepositTracker.jsx'));
const WeekReview = lazy(() => import('./pages/WeekReview.jsx'));
const Milestones = lazy(() => import('./pages/Milestones.jsx'));
const AddOns = lazy(() => import('./pages/AddOns.jsx'));
const CancellationLog = lazy(() => import('./pages/CancellationLog.jsx'));
const ClientTags = lazy(() => import('./pages/ClientTags.jsx'));
const PromoCodes = lazy(() => import('./pages/PromoCodes.jsx'));
const DailyChecklist = lazy(() => import('./pages/DailyChecklist.jsx'));
const ProductInventory = lazy(() => import('./pages/ProductInventory.jsx'));
const PriceList = lazy(() => import('./pages/PriceList.jsx'));
// TreatmentStats removed , merged into Analytics (/analytics → Treatments tab)
const StaffPerformance = lazy(() => import('./pages/StaffPerformance.jsx'));

const ClientMemberships = lazy(() => import('./pages/ClientMemberships.jsx'));
const EndOfDay = lazy(() => import('./pages/EndOfDay.jsx'));
const AutomationRules = lazy(() => import('./pages/AutomationRules.jsx'));
const WhatsAppConfig = lazy(() => import('./pages/WhatsAppConfig.jsx'));
const WhatsAppTemplates = lazy(() => import('./pages/WhatsAppTemplates.jsx'));
const ClientPortal = lazy(() => import('./pages/ClientPortal.jsx'));
const Compliance = lazy(() => import('./pages/Compliance.jsx'));
const MultiLocation = lazy(() => import('./pages/MultiLocation.jsx'));
const MessageConnections = lazy(() => import('./pages/MessageConnections.jsx'));
const Integrations = lazy(() => import('./pages/Integrations.jsx'));
const SMSConfig = lazy(() => import('./pages/SMSConfig.jsx'));
const Messaging = lazy(() => import('./pages/Messaging.jsx'));
const APISettings = lazy(() => import('./pages/APISettings.jsx'));
const Pricing = lazy(() => import('./pages/Pricing.jsx'));
const Hub = lazy(() => import('./pages/Hub.jsx'));
const More = lazy(() => import('./pages/More.jsx'));
const Updates = lazy(() => import('./pages/Updates.jsx'));
const Outbox = lazy(() => import('./pages/Outbox.jsx'));
const FindBookingPage = lazy(() => import('./pages/FindBookingPage.jsx'));
const ClientManagePage = lazy(() => import('./pages/ClientManagePage.jsx'));
// LandingPage.jsx removed , landing.html (in public/) is the single source of truth.
// All unauthenticated visitors are redirected to /landing.html below.
const TermsPage = lazy(() => import('./pages/TermsPage.jsx'));
const DataDeletionPage = lazy(() => import('./pages/DataDeletionPage.jsx'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy.jsx'));
const Support = lazy(() => import('./pages/Support.jsx'));
const NotFound = lazy(() => import('./pages/NotFound.jsx'));
const StatusPage = lazy(() => import('./pages/StatusPage.jsx'));
const UpdatePassword = lazy(() => import('./pages/UpdatePassword.jsx'));

function PageLoader() {
  return <div className="fl-route-loader" role="status"><FlorrieOrb state="searching" size={64} /><span>Opening your workspace…</span></div>;
}

/** Length of the free trial, in days. Matches the backend TIERS.trial. */
const TRIAL_DAYS = 14;

/**
 * Work out when this account's trial ends.
 *
 * New accounts get trial_ends_at written at signup. Older rows were created
 * without it, and a null used to read as "this trial never ends", which is why
 * nobody was ever asked to pay. If the column is empty we fall back to the
 * account's creation date plus the trial length, exactly as the backend does
 * in middleware/auth.js withTrialWindow. Keep the two in step.
 *
 * Returns a Date, or null when there is nothing sensible to anchor to. Null
 * means we do not lock anyone out, because a wrong lockout costs a customer.
 */
function resolveTrialEndsAt(beautician) {
  if (!beautician) return null;
  if (beautician.trial_ends_at) return new Date(beautician.trial_ends_at);
  if (!beautician.created_at) return null;
  const createdAt = new Date(beautician.created_at);
  if (Number.isNaN(createdAt.getTime())) return null;
  return new Date(createdAt.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * The screen a beautician sees once the trial is over and there is no active
 * subscription.
 *
 * On native iOS there is deliberately NO purchase CTA and no link out to a
 * payment page: App Store Guideline 3.1.3(b) forbids steering to an external
 * purchase from inside the app. That branch is unchanged, it just explains the
 * state and offers sign out.
 *
 * On the web she can pay right here. It used to be a mailto to hello@, which
 * meant the only way to give us money was to write us an email and wait.
 */
/**
 * Three reasons the door is shut, and they must not share a headline.
 *
 * Until 3 September 2026 every one of them said "Your free trial has ended":
 * a paying customer whose card bounced that morning, an ex-subscriber, and a
 * trialist who never paid. The first of those had an email in her inbox
 * saying "nothing changes for 7 days" while the app said her trial was over.
 */
const DOOR = {
  trial: {
    title: 'Your free trial has ended',
    body: 'Your diary, your clients and your messages are all still here. Start your plan and pick up where you left off.',
    cta: 'Continue for £29 a month',
    busy: 'Opening checkout...',
  },
  past_due: {
    title: 'Your payment has not gone through',
    body: 'We have tried your card for a week without luck. Nothing has been deleted: update your card and Florrie carries on exactly where she was. Your clients have not been affected.',
    cta: 'Update my card',
    busy: 'Opening billing...',
  },
  cancelled: {
    title: 'Your plan has ended',
    body: 'Your diary, your clients and your settings are all still here. Subscribe again and pick up where you left off.',
    cta: 'Restart for £29 a month',
    busy: 'Opening checkout...',
  },
};

function TrialExpiredScreen({ onSignOut, variant = 'trial' }) {
  const navigate = useNavigate();
  const iosNative = isIOSNative();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(null);
  const copy = DOOR[variant] || DOOR.trial;

  async function startCheckout() {
    setError(null);
    setStarting(true);
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      if (!token) {
        setError('Your session has expired. Refresh the page and try again.');
        return;
      }
      // A failed card is fixed in the Stripe portal, not by buying again.
      const endpoint = variant === 'past_due' ? '/api/billing/portal' : '/api/billing/create-checkout';
      const res = await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: variant === 'past_due' ? undefined : JSON.stringify({ plan: 'florrie', interval: 'monthly' }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      setError(data?.error ? data : 'Could not open checkout. Try again in a moment.');
    } catch {
      setError('Could not reach billing. Check your connection and try again.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #FBF6F1)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ maxWidth: 440, width: '100%', background: '#fff', borderRadius: 22, padding: '48px 40px', textAlign: 'center', boxShadow: 'var(--elev-3)' }}>
        <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'center', color: 'var(--accent, #92405E)' }}>
          <Icon name="flower" size={44} strokeWidth={1.3} />
        </div>
        <h1 style={{ fontFamily: "'Playfair Display', serif", fontSize: 26, fontWeight: 700, color: 'var(--text-primary, #241B17)', marginBottom: 8 }}>
          {copy.title}
        </h1>
        <p style={{ color: 'var(--text-secondary, #574A42)', fontSize: 15, lineHeight: 1.6, marginBottom: 32 }}>
          {iosNative
            ? (variant === 'past_due' ? 'Your subscription is waiting on a payment. Account access is currently limited.' : 'Your plan is no longer active on this account.')
            : copy.body}
        </p>
        {!iosNative && (
          <>
            <button
              onClick={startCheckout}
              disabled={starting}
              style={{ display: 'block', width: '100%', background: 'var(--accent, #92405e)', color: '#fff', border: 'none', borderRadius: 10, padding: '14px 24px', fontSize: 15, fontWeight: 600, cursor: starting ? 'default' : 'pointer', opacity: starting ? 0.7 : 1, marginBottom: 12 }}
            >
              {starting ? copy.busy : copy.cta}
            </button>
            {error && (
              <div style={{ color: 'var(--danger, #9E2B32)', fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}>
                <CheckoutProblem problem={error} onClosed={() => setError(null)} />
              </div>
            )}
            {variant !== 'past_due' && <a href="/pricing" style={{ display: 'block', color: 'var(--text-secondary, #574A42)', fontSize: 13, textDecoration: 'underline', marginBottom: 12 }}>
              See all plans
            </a>}
          </>
        )}
        <Button variant="quiet" fullWidth onClick={() => navigate('/settings?section=ai')}>AI permission</Button>
        <button className="fl-tap"
          onClick={onSignOut}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted, #6B5D54)', fontSize: 13, cursor: 'pointer', padding: 8 }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

// One route list controls both matching and rendering. Public visitors never
// mount owner auth/profile hooks, even if they already have an Auth session.
const PUBLIC_ROUTES = [
  ['/book/:slug', BookingPage],
  ['/book/:slug/confirmed', BookingPage],
  ['/book/:slug/manage', FindBookingPage],
  ['/book/:slug/manage/:token', ClientManagePage],
  ['/training/:slug', TrainingCatalogue],
  ['/training/:slug/:courseId', TrainingBooking],
  ['/form/:token', ConsultationFormPublic],
  ['/memberships/manage', PublicMembership],
  ['/memberships/:planId', PublicMembership],
  ['/gift-vouchers/:slug', GiftVoucherShop],
  ['/gift-vouchers/:slug/gift', GiftVoucherCard],
  ['/privacy', PrivacyPolicy],
  ['/support', Support],
  ['/terms', TermsPage],
  ['/data-deletion', DataDeletionPage],
  ['/help/data-deletion', DataDeletionPage],
];

export default function App() {
  const { pathname } = useLocation();
  // Reading this constant-only hint is synchronous and does not consume it.
  // A temporary loader here would unmount OwnerApp on a normal trip to Today,
  // resetting its auth/profile state and interrupting sign-in recovery.
  if ((pathname === '/' || pathname === '/today') && readFounderReturn()) {
    return <Navigate to="/founder" replace />;
  }
  // Founder access is a separate server-verified role. This shell must never
  // create a salon, start onboarding, or mount the salon's data hooks.
  if (/^\/founder(?:\/|$)/.test(pathname)) {
    return <FounderWorkspace />;
  }
  if (PUBLIC_ROUTES.some(([path]) => matchPath({ path, end: true }, pathname))) {
    return <Suspense fallback={<PageLoader />}><Routes>
      {PUBLIC_ROUTES.map(([path, Page]) => <Route key={path} path={path} element={<Page />} />)}
    </Routes></Suspense>;
  }
  return <OwnerApp />;
}

function FounderWorkspace() {
  const [authState, setAuthState] = useState({ status: 'loading', session: null, error: null });
  const startupRef = useRef(null);
  const { pathname } = useLocation();
  useEffect(() => {
    takeFounderReturn();
    const startup = startAuthStartup({ auth: supabase?.auth, onChange: setAuthState });
    startupRef.current = startup;
    return () => { startup.dispose(); startupRef.current = null; };
  }, []);
  const canonical = pathname.replace(/\/+$/, '');
  if (canonical !== '/founder' && canonical !== '/founder/login') return <Navigate to="/founder" replace />;
  if (canonical !== pathname) return <Navigate to={canonical} replace />;
  if (authState.status === 'loading') return <PageLoader />;
  if (authState.error) return <div style={styles.loadingScreen}>
    <h1>Couldn’t open your dashboard</h1>
    <p role="alert">Sign-in could not be checked. Please try again.</p>
    <Button onClick={() => startupRef.current?.retry()}>Try again</Button>
  </div>;
  if (pathname === '/founder/login') {
    if (authState.session) return <Navigate to="/founder" replace />;
    return <Suspense fallback={<PageLoader />}><Login supabase={supabase} returnTo="/founder" /></Suspense>;
  }
  return <ErrorBoundary><Suspense fallback={<PageLoader />}>
    <FounderDashboard session={authState.session} />
  </Suspense></ErrorBoundary>;
}

function OwnerApp() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(null);
  const authStartup = useRef(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { beautician, loading: profileLoading, error: profileError, refresh: retryProfile } = useBeautician({ authUserId: session?.user?.id || null });

  useEffect(() => {
    const startup = startAuthStartup({
      auth: supabase?.auth,
      onChange: ({ status, session: currentSession, error }) => {
        setSession(currentSession);
        setLoading(status === 'loading');
        setAuthError(error);
      },
    });
    authStartup.current = startup;
    return () => {
      startup.dispose();
      if (authStartup.current === startup) authStartup.current = null;
    };
  }, []);

  // Monzo-style launch feel: a single gentle haptic the moment the app
  // finishes loading and the home is about to show (native only; no-ops on web).
  const launchBuzzed = useRef(false);
  useEffect(() => {
    if (loading || authError || launchBuzzed.current) return;
    launchBuzzed.current = true;
    hapticTap();
  }, [loading, authError]);

  // Check onboarding status when session is established and beautician data is available
  useEffect(() => {
    if (session && beautician && !beautician.account_deletion) {
      if (!beautician.onboarding_completed_at) {
        setNeedsOnboarding(true);
      } else {
        setNeedsOnboarding(false);
      }
    }
  }, [session, beautician]);

  // Native app (iOS): register for real APNs push once signed in, and send
  // the device token to the backend. Web push stays on its existing
  // onboarding flow; this only runs inside the Capacitor shell.
  useEffect(() => {
    if (!session || beautician?.owner_access_approved !== true) return;
    import('./lib/platform.js').then(({ isNativeApp }) => {
      if (!isNativeApp()) return;
      import('./lib/push.js')
        .then(({ registerNativePushToken }) => registerNativePushToken())
        .catch(() => {});
    }).catch(() => {});
  }, [session, beautician?.owner_access_approved]);

  // Native app (iOS): start the "Florrie on the desk" Live Activity once signed
  // in, so the lock-screen / Dynamic Island strip is live through the day.
  useEffect(() => {
    if (!session || beautician?.owner_access_approved !== true || beautician.account_deletion) return;
    import('./lib/platform.js').then(({ isNativeApp }) => {
      if (!isNativeApp()) return;
      import('./lib/liveActivity.js')
        .then(({ startDeskActivity }) => startDeskActivity(beautician.business_name || beautician.first_name || 'Florrie'))
        .catch(() => {});
    }).catch(() => {});
  }, [session, beautician]);

  // Warm the main route chunks in the background once signed in, so tapping a
  // tab navigates instantly instead of showing the lazy-load spinner each time.
  useEffect(() => {
    if (!session || beautician?.owner_access_approved !== true) return;
    const warm = () => {
      import('./pages/Hub.jsx');
      import('./pages/CalendarView.jsx');
      import('./pages/SmartSchedule.jsx');
      import('./pages/Inbox.jsx');
      import('./pages/MoneyTracker.jsx');
      import('./pages/VoiceCommander.jsx');
      import('./pages/Clients.jsx');
      import('./pages/Settings.jsx');
      import('./pages/Escalations.jsx');
    };
    const ric = typeof window !== 'undefined' ? window.requestIdleCallback : null;
    const id = ric ? ric(warm, { timeout: 2500 }) : setTimeout(warm, 1500);
    return () => {
      if (ric && window.cancelIdleCallback) window.cancelIdleCallback(id);
      else clearTimeout(id);
    };
  }, [session, beautician?.owner_access_approved]);

  // Reset scroll to the top on every route change - otherwise the document keeps
  // the previous page's scroll position, so pages like Inbox/Money open part-way down.
  useEffect(() => {
    window.scrollTo(0, 0);
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    // The page now scrolls inside #app-scroll (not the body), so reset that too.
    const sc = document.getElementById('app-scroll');
    if (sc) sc.scrollTop = 0;
  }, [location.pathname]);

  const isAuthRoute = location.pathname === '/login' || location.pathname === '/update-password';
  const isLandingRoute = location.pathname === '/';

  if (loading || (session && profileLoading)) {
    return (
      <div style={styles.loadingScreen}>
        <img src="/florrie-petal.svg" alt="" style={{ width: 48, height: 48, animation: 'spin 2.5s ease-in-out infinite' }} />
        <span style={styles.loadingLogo}>florrie<span style={{ color: 'var(--gold, #79581C)', fontFamily: "'Plus Jakarta Sans', sans-serif", fontWeight: 500 }}>.ai</span></span>
        <span style={{ fontSize: 11, color: 'var(--text-muted, #6B5D54)', fontFamily: "'Plus Jakarta Sans', sans-serif", letterSpacing: '0.08em', textTransform: 'uppercase' }}>your AI team</span>
      </div>
    );
  }

  if (authError) {
    return (
      <div style={styles.loadingScreen}>
        <img src="/florrie-petal.svg" alt="" width="48" height="48" />
        <h1 style={{ fontFamily: "'Playfair Display', serif", fontSize: 26, color: 'var(--text-primary)' }}>Couldn’t open Florrie yet</h1>
        <p role="alert" style={{ maxWidth: 340, textAlign: 'center', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{authError}</p>
        <Button pill onClick={() => authStartup.current?.retry()}>Try again</Button>
        <Button variant="quiet" onClick={() => window.location.reload()}>Reload app</Button>
      </div>
    );
  }

  // Not logged in → static landing page or login
  if (location.pathname === '/account-deletion' || beautician?.account_deletion) {
    return <AccountDeletionProgress initial={beautician?.account_deletion} />;
  }

  if (!session) {
    const salonInvite = salonInviteFromLocation(location);
    if (salonInvite) return <Navigate to="/login" state={{ salonInvite }} replace />;
    // All unauthenticated root hits → static landing.html (faster load, better SEO, single source of truth)
    if (isLandingRoute) {
      // Native app has no marketing site bundled -> go straight to login.
      if (isIOSNative()) {
        return <Navigate to="/login" replace />;
      }
      const campaign = new URLSearchParams();
      const incoming = new URLSearchParams(window.location.search);
      for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
        if (incoming.get(key)) campaign.set(key, incoming.get(key).slice(0, 200));
      }
      const query = campaign.toString();
      window.location.replace(`/landing.html${query ? `?${query}` : ''}${window.location.hash === '#waitlist' ? '#waitlist' : ''}`);
      return null;
    }
    return (
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/login" element={<Login supabase={supabase} />} />
          <Route path="/signup" element={<SalonAccessClosed />} />
          <Route path="/update-password" element={<UpdatePassword supabase={supabase} />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/data-deletion" element={<DataDeletionPage />} />
          <Route path="/help/data-deletion" element={<DataDeletionPage />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    );
  }

  if (session && (profileError || !beautician) && location.pathname !== '/update-password') {
    return <div style={styles.loadingScreen}>
      <h1>Couldn’t load your salon</h1>
      <p role="alert">Check your connection, then try again.</p>
      <Button onClick={() => retryProfile()}>Try again</Button>
      <Button variant="quiet" onClick={() => supabase.auth.signOut()}>Sign out</Button>
    </div>;
  }

  if (beautician?.owner_access_approved !== true && location.pathname !== '/update-password') {
    return <SalonAccessClosed onSignOut={() => supabase.auth.signOut()} />;
  }

  // A new owner can need recovery before finishing setup. Let that route
  // complete and sign out; ordinary app routes still require onboarding.
  if (needsOnboarding && location.pathname !== '/update-password') {
    return (
      <Suspense fallback={<PageLoader />}>
        <Onboarding
          onComplete={(destination) => {
            setNeedsOnboarding(false);
            navigate(destination || '/');
          }}
        />
      </Suspense>
    );
  }

  // OAuth returns to the app root (or Today in the native shell). Restore only
  // an explicitly saved salon invitation after account/onboarding checks.
  const salonInviteReturn = salonInvitePath(location.state?.salonInvite) || readSalonInvite();
  if (salonInviteReturn && ['/', '/today', '/login'].includes(location.pathname)) {
    return <Navigate to={salonInviteReturn} replace />;
  }

  // Authenticated app
  const showNav = !isAuthRoute && !location.pathname.startsWith('/onboarding');
  // The owner chrome reserves a top row on all workspace pages. Secondary
  // pages also show Back at the left of that same row.
  const showBackPill = showNav
    && location.pathname !== '/calendar/full'
    && location.pathname !== '/updates' // This page has a direct Back to More link.
    && !ROOT_PATHS.has(location.pathname);

  const trialEndsAt = resolveTrialEndsAt(beautician);
  const now = new Date();
  const daysLeft = trialEndsAt ? Math.ceil((trialEndsAt - now) / (1000 * 60 * 60 * 24)) : null;
  const trialExpired = trialEndsAt ? now > trialEndsAt : false;
  // The account's standing, read the way middleware/require-plan.js reads it.
  // Every paying customer has a trial_ends_at in the past, so anything that
  // tests "trial expired" before it tests "is she paying" shows a subscriber
  // the trial screen. That is the bug this block replaces.
  const status = beautician?.subscription_status;
  const plan = beautician?.subscription_plan;
  const paidPlan = plan === 'florrie' || plan === 'florrie_team';
  const subActive = status === 'active';
  const pastDue = status === 'past_due' && paidPlan;
  const planEnded = status === 'cancelled' && paidPlan;
  const failedAt = beautician?.payment_failed_at ? new Date(beautician.payment_failed_at) : null;
  const graceEndsAt = failedAt && !Number.isNaN(failedAt.getTime()) ? new Date(failedAt.getTime() + 7 * 24 * 60 * 60 * 1000) : null;
  const pastDueLocked = pastDue && graceEndsAt && now > graceEndsAt;
  const onTrial = !subActive && !pastDue && !planEnded;
  const showTrialWarning = onTrial && daysLeft !== null && daysLeft <= 5 && daysLeft > 0;
  const showTrialExpired = onTrial && trialExpired;

  // The shut door, with the right words on it. On native iOS the screen has
  // no purchase CTA, per App Store Guideline 3.1.3(b) Multiplatform Services.
  const door = pastDueLocked ? 'past_due' : planEnded ? 'cancelled' : showTrialExpired ? 'trial' : null;
  // Account recovery must remain available after a plan ends. This does not
  // grant access to the diary or any other subscription-controlled route.
  if (door && location.pathname !== '/update-password') {
    if (door !== 'past_due' && !isIOSNative() && matchPath('/pricing', location.pathname)) {
      return <ErrorBoundary><Suspense fallback={<PageLoader />}>
        <main>
          <Button variant="quiet" onClick={() => navigate('/')}>Back to account</Button>
          <Pricing />
        </main>
      </Suspense></ErrorBoundary>;
    }
    if (location.pathname === '/settings' && new URLSearchParams(location.search).get('section') === 'ai') {
      return <ErrorBoundary><main style={{ maxWidth: 440, margin: '0 auto', padding: 'max(24px, env(safe-area-inset-top)) 18px 24px' }}>
        <Button variant="quiet" onClick={() => navigate('/')}>Back to account</Button>
        <AiPermissionProvider key={`${beautician.auth_id}:${beautician.id}`} owner={beautician}><AiDataPermission /></AiPermissionProvider>
        <Button variant="quiet" onClick={async () => { await supabase.auth.signOut(); setSession(null); }}>Sign out</Button>
      </main></ErrorBoundary>;
    }
    return (
      <TrialExpiredScreen
        variant={door}
        onSignOut={async () => { if (supabase) await supabase.auth.signOut(); setSession(null); }}
      />
    );
  }

  return (
    <ErrorBoundary>
      <ClientPrivacyProvider>
      <AiPermissionProvider key={`${beautician?.auth_id}:${beautician?.id}`} owner={beautician}>
      <CoachProvider>
      <div style={{ ...styles.appShell, '--client-privacy-toolbar-height': showNav ? '60px' : '0px' }} className={`app-shell${['/money', '/content', '/updates'].includes(location.pathname) ? ' has-workspace-header' : ''}`}>
        {pastDue && !pastDueLocked && !isIOSNative() && (
          <div style={{ background: 'var(--danger, #9E2B32)', color: '#fff', textAlign: 'center', padding: '8px 16px', fontSize: 13, fontWeight: 500 }}>
            Your last payment did not go through.{' '}
            {graceEndsAt ? `Update your card by ${graceEndsAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} to keep Florrie running.` : 'Update your card to keep Florrie running.'}{' '}
            <a href="/pricing" style={{ color: '#fff', fontWeight: 700, textDecoration: 'underline' }}>Update card</a>
          </div>
        )}
        {showTrialWarning && !isIOSNative() && (
          <div style={{ background: 'var(--gold, #79581C)', color: '#fff', textAlign: 'center', padding: '8px 16px', fontSize: 13, fontWeight: 500 }}>
            {<Icon name="clock" inline />} Your free trial ends in {daysLeft} day{daysLeft === 1 ? '' : 's'}.{' '}
            {/* Points at the real checkout, not a mailto. A beautician who
                wants to keep Florrie should be able to pay in two taps. */}
            <a href="/pricing" style={{ color: '#fff', fontWeight: 700, textDecoration: 'underline' }}>
              pick a plan to keep going
            </a>
          </div>
        )}
        <InstallPrompt />
        {/* Reserve what actually floats here. FloatingMic hides itself on the
            Inbox thread, so reserving its lane there left a band of dead cream
            under the composer. */}
        <div
          style={{ ...styles.pageContainer,
            // The eye and navigation pills share one reserved top row.
            paddingTop: showNav ? 'calc(var(--shell-top) + 60px)' : 'var(--shell-top)',
            paddingBottom: location.pathname === '/voice' || (location.pathname === '/inbox' && /[?&]client=/.test(location.search || ''))
              ? 'var(--shell-bottom-nav)'
              : 'var(--shell-bottom)',
          }}
          className={location.pathname === '/voice' ? 'voice-page-frame' : undefined}
          id="app-scroll"
        >
          {showNav && <ClientPrivacyStatus />}
          <MoreSectionNav />
          <Suspense fallback={<PageLoader />}>
            <Routes>
            <Route path="/" element={<Hub />} />
            <Route path="/calendar" element={<Hub />} />
            <Route path="/calendar/week" element={<Hub />} />
            <Route path="/calendar/full" element={<CalendarFull />} />
            <Route path="/value" element={<ValueBreakdown />} />
            <Route path="/today" element={<Hub />} />
            <Route path="/escalations" element={<Escalations />} />
            <Route path="/approval-queue" element={<Navigate to="/outbox" replace />} />
            <Route path="/content" element={<PlanGate feature="content_autopilot">{beautician?.content_v2 ? <Content owner={beautician} authId={session.user?.id} /> : <ContentAutopilot />}</PlanGate>} />
            <Route path="/money" element={<MoneyTracker />} />
            <Route path="/clients" element={<Clients />} />
            <Route path="/treatments" element={<Treatments />} />
            <Route path="/settings" element={<Settings supabase={supabase} onLogout={async () => { if (supabase) await supabase.auth.signOut(); setSession(null); }} />} />
            <Route path="/setup" element={<SetupHub />} />
            <Route path="/team" element={<PlanGate feature="team_management"><Team /></PlanGate>} />
            <Route path="/salon" element={<SharedSalon />} />
            <Route path="/insights" element={<Insights />} />
            <Route path="/analytics" element={<Analytics />} />
            <Route path="/waitlist" element={<Navigate to="/waitlist-pro" replace />} />
            <Route path="/digest" element={<Navigate to="/analytics" replace />} />
            <Route path="/campaigns" element={<PlanGate feature="campaigns"><Campaigns /></PlanGate>} />
            <Route path="/voice" element={<VoiceCommander />} />
            <Route path="/reviews" element={<Reviews />} />
            <Route path="/import" element={<ClientImport />} />
            <Route path="/loyalty" element={<PlanGate feature="loyalty"><Loyalty /></PlanGate>} />
            <Route path="/aftercare" element={<PlanGate feature="aftercare"><Aftercare /></PlanGate>} />
            <Route path="/smart-schedule" element={<PlanGate feature="smart_schedule"><Hub /></PlanGate>} />
            <Route path="/vouchers" element={<GiftVouchers />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/hours" element={<HoursExceptions />} />
            <Route path="/knowledge" element={<Knowledge />} />
            <Route path="/compliance" element={<Compliance />} />
            <Route path="/patch-tests" element={<PatchTests />} />
            {/* /forms removed , use /consultation-forms instead */}
            <Route path="/reports" element={<Navigate to="/analytics" replace />} />
            {/* Policies page retired: it wrote to a `policies` table the booking
                engine never read. Booking rules live in Settings (booking_policy). */}
            <Route path="/policies" element={<Navigate to="/settings?section=policy" replace />} />
            <Route path="/business" element={<BusinessProfile />} />
            <Route path="/rebook" element={<RebookReminders />} />
            <Route path="/inbox" element={<Inbox />} />
            <Route path="/packages" element={<Packages />} />
            <Route path="/templates" element={<MessageTemplates />} />
            <Route path="/referrals" element={<Referrals />} />
            <Route path="/portfolio" element={<Navigate to="/content?view=gallery" replace />} />
            <Route path="/notes" element={<Navigate to="/clients" replace />} />
            <Route path="/expenses" element={<ExpensesPage />} />
            <Route path="/consultation-forms" element={<ConsultationFormBuilder />} />
            <Route path="/consultation-forms/:id" element={<ConsultationFormBuilder />} />
            <Route path="/sequences" element={<Navigate to="/automations" replace />} />
            <Route path="/photo-consent" element={<PhotoConsent />} />
            <Route path="/waitlist-pro" element={<WaitlistPro />} />
            <Route path="/client-timeline" element={<Navigate to="/clients" replace />} />
            <Route path="/rota" element={<PlanGate feature="staff_rota"><StaffRota /></PlanGate>} />
            <Route path="/deposits" element={<DepositTracker />} />
            <Route path="/week-review" element={<WeekReview />} />
            <Route path="/milestones" element={<Milestones />} />
            <Route path="/addons" element={<AddOns />} />
            <Route path="/cancellations" element={<CancellationLog />} />
            <Route path="/tags" element={<ClientTags />} />
            <Route path="/promos" element={<PromoCodes />} />
            <Route path="/checklist" element={<DailyChecklist />} />
            <Route path="/inventory" element={<UnavailableTool title="Inventory" description="Stock tracking isn’t available yet. You can record product purchases in Expenses." to="/money?tab=expenses" linkLabel="Open expenses" />} />
            <Route path="/price-list" element={<PriceList />} />
            <Route path="/treatment-stats" element={<Navigate to="/analytics" replace />} />
            <Route path="/staff-performance" element={<StaffPerformance />} />

            <Route path="/memberships" element={<ClientMemberships />} />
            <Route path="/comms" element={<Navigate to="/inbox" replace />} />
            <Route path="/end-of-day" element={<EndOfDay />} />
            <Route path="/automations" element={<AutomationRules />} />
            <Route path="/whatsapp" element={<PlanGate feature="whatsapp"><WhatsAppConfig /></PlanGate>} />
            <Route path="/whatsapp/templates" element={<PlanGate feature="whatsapp"><WhatsAppTemplates /></PlanGate>} />
            <Route path="/portal" element={<ClientPortal />} />
            {/* Client-intelligence stack (ai-insights, client-intel, segments, churn, demand)
                hidden 2026-06-16: orphaned + mock-heavy. Files kept, restore routes to revive. */}
            <Route path="/locations" element={<PlanGate feature="multi_location"><MultiLocation /></PlanGate>} />
            <Route path="/connections" element={<MessageConnections />} />
            <Route path="/integrations" element={<Integrations />} />
            <Route path="/sms" element={<PlanGate feature="sms"><SMSConfig owner={beautician} /></PlanGate>} />
            {/* /messaging kept: it is the target of Clients "Message all" + Integrations, not a true orphan */}
            <Route path="/messaging" element={<Messaging />} />
            <Route path="/api-settings" element={<APISettings />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/hub" element={<Hub />} />
            <Route path="/more" element={<More />} />
            <Route path="/updates" element={<Updates />} />
            <Route path="/outbox" element={<Outbox />} />
            <Route path="/onboarding" element={
              <Onboarding onComplete={(destination) => navigate(destination || '/')} />
            } />
            <Route path="/login" element={<Navigate to="/" replace />} />
            {/* Already signed in and she taps the marketing CTA again. */}
            <Route path="/signup" element={<Navigate to="/" replace />} />
            <Route path="/update-password" element={<UpdatePassword supabase={supabase} />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/data-deletion" element={<DataDeletionPage />} />
            <Route path="/help/data-deletion" element={<DataDeletionPage />} />
            {/* Stripe redirect landings. These were handed to Stripe as return
                URLs but had no route, so a client who had just entered their
                card details was dropped on a Not Found page. */}
            <Route path="/card/saved" element={<StatusPage kind="card_saved" />} />
            <Route path="/card/cancelled" element={<StatusPage kind="card_cancelled" />} />
            <Route path="/pay/success" element={<StatusPage kind="pay_success" />} />
            <Route path="/pay/cancelled" element={<StatusPage kind="pay_cancelled" />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </div>

      {showNav && <BottomNav current={location.pathname} session={session} />}
      {showBackPill && <FloatingBack current={location.pathname} />}
      {showNav && <div className="client-privacy-controls">
        <ClientPrivacyToggle />
        {location.pathname !== '/calendar/full'
          && !(location.pathname === '/inbox' && location.search.includes('client='))
          && <FloatingMore current={location.pathname} owner={beautician?.id} />}
      </div>}
      {showNav && <FloatingMic />}
      <CoachNudge />
      </div>
      </CoachProvider>
      </AiPermissionProvider>
      </ClientPrivacyProvider>
    </ErrorBoundary>
  );
}

/** Main navigation; the centre flower opens Florrie and holds start voice. */
function BottomNav({ current, session }) {
  const navigate = useNavigate();
  const { hidden: privateDetails } = useClientPrivacy();
  const [inboxCount, setInboxCount] = useState(0);
  const [approvalsCount, setApprovalsCount] = useState(0);
  const intervalRef = useRef(null);
  // Hold-to-speak on the centre petal. A deliberate long press (~700ms) opens Florrie
  // already listening; a plain tap opens her quietly. The didHold ref stops
  // the click that fires after a long press from double-navigating.
  const holdTimerRef = useRef(null);
  const didHoldRef = useRef(false);
  const holdPointerRef = useRef(null);
  const holdMs = 700;

  function startHold(event) {
    if (!event.isPrimary || event.button !== 0) return;
    cancelHold();
    didHoldRef.current = false;
    if (!isVoiceEnabled()) return;
    // The browser URL changes before React finishes showing a lazy page.
    // A press that began on that new page belongs to it even while it loads.
    holdPointerRef.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      page: window.location.href, started: event.timeStamp,
    };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already released */ }
    holdTimerRef.current = setTimeout(completeHold, holdMs);
  }
  function completeHold() {
    const start = holdPointerRef.current;
    if (!start) return;
    cancelHold();
    didHoldRef.current = true;
    if (start.page !== window.location.href || document.hidden || !isVoiceEnabled()) return;
    try { hapticTap(); } catch {}
    navigate('/voice', { state: { autoListen: true } });
  }
  function releaseHold(event) {
    const start = holdPointerRef.current;
    if (!start || start.id !== event.pointerId) return;
    moveHold(event);
    // Loading the next page can delay the timer until after pointerup.
    if (event.timeStamp - start.started >= holdMs) completeHold();
    else cancelHold();
  }
  function cancelHold() {
    clearTimeout(holdTimerRef.current);
    holdTimerRef.current = null;
    holdPointerRef.current = null;
  }
  function moveHold(event) {
    const start = holdPointerRef.current;
    if (start && (event.pointerId !== start.id || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12)) {
      didHoldRef.current = true; // a drag must not become a tap after cancellation
      cancelHold();
    }
  }
  function handlePetalClick() {
    if (didHoldRef.current) {
      // The long press already navigated. Swallow this click and reset.
      didHoldRef.current = false;
      return;
    }
    navigate('/voice');
  }

  useEffect(() => {
    const start = holdPointerRef.current;
    if (start && start.page !== window.location.href) cancelHold();
  }, [current]);

  useEffect(() => {
    const onHidden = () => { if (document.hidden) cancelHold(); };
    window.addEventListener('blur', cancelHold);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      cancelHold();
      window.removeEventListener('blur', cancelHold);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    async function fetchCounts() {
      try {
        const key = Object.keys(localStorage).find(k => /^sb-.+-auth-token$/.test(k));
        let token = null;
        if (key) {
          const raw = localStorage.getItem(key);
          try { const p = JSON.parse(raw); token = p?.access_token || p?.session?.access_token || raw; } catch { token = raw; }
        }
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await fetch(`${API_BASE}/api/agents/counts`, { headers });
        if (!res.ok) return;
        const d = await res.json();
        setInboxCount(d.inbox || 0);
        setApprovalsCount(d.approvals || 0);
      } catch { /* silent , badges are non-critical */ }
    }
    fetchCounts();
    intervalRef.current = setInterval(fetchCounts, 60_000);
    // Refresh the badges the moment Ellie acts, so reviewing a message visibly
    // drops the Today count instead of waiting up to a minute for the next poll.
    const onFocus = () => { if (document.visibilityState !== 'hidden') fetchCounts(); };
    window.addEventListener('florrie:refresh-counts', fetchCounts);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(intervalRef.current);
      window.removeEventListener('florrie:refresh-counts', fetchCounts);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [session]);

  // Paths that count as the Today tab being active.
  const todayPaths = ['/', '/hub', '/today', '/calendar', '/calendar/week', '/smart-schedule'];
  const isTodayActive = todayPaths.includes(current);
  const isInboxActive = current === '/inbox';
  const isContentActive = current === '/content';
  const isMoneyActive = current === '/money';
  const activeIndex = isTodayActive ? 0 : isInboxActive ? 1 : current === '/voice' ? 2 : isContentActive ? 3 : isMoneyActive ? 4 : -1;

  const leftTabs = [
    { path: '/today', label: 'Today', icon: 'today', active: isTodayActive, badge: approvalsCount },
    { path: '/inbox', label: 'Inbox', icon: 'forum', active: isInboxActive, badge: inboxCount },
  ];
  const rightTabs = [
    { path: '/content', label: 'Content', icon: 'auto_fix_high', active: isContentActive, badge: 0 },
    { path: '/money',   label: 'Money',   icon: 'payments',      active: isMoneyActive,   badge: 0 },
  ];

  return (
    <nav className="fl-app-dock" aria-label="Main navigation" data-active={activeIndex >= 0} data-private={privateDetails} style={{ '--dock-index': Math.max(0, activeIndex) }}>
      <span className="fl-dock-lens" aria-hidden="true" />
      {leftTabs.map(tab => (
        <NavTab key={tab.path} tab={tab} onNav={() => navigate(tab.path)} />
      ))}

      {/* Centre petal: tap = open Florrie, hold = open her already listening.
          The brand mark itself is the way to reach Florrie; Today is the left tab. */}
      <button
        type="button"
        className="fl-voice-petal"
        aria-label="Talk to Florrie, hold to speak"
        aria-current={current === '/voice' ? 'page' : undefined}
        onClick={handlePetalClick}
        onPointerDown={startHold}
        onPointerUp={releaseHold}
        onPointerMove={moveHold}
        onPointerCancel={cancelHold}
        onLostPointerCapture={cancelHold}
        onContextMenu={event => event.preventDefault()}
        onDragStart={event => event.preventDefault()}
      >
        <div className="fl-dock-flower">
          <span aria-hidden="true" style={{ width: 24, height: 24, background: 'url(/florrie-petal.svg) center / contain no-repeat', filter: 'brightness(0) invert(1)' }} />
        </div>
        <span className="fl-dock-label">Florrie</span>
      </button>

      {rightTabs.map(tab => (
        <NavTab key={tab.path} tab={tab} onNav={() => navigate(tab.path)} />
      ))}
      {!privateDetails && <ControlGlass kind="dock" value={activeIndex} />}
    </nav>
  );
}

function NavTab({ tab, onNav }) {
  const showBadge = tab.badge > 0;
  return (
    <button type="button" className="fl-dock-item" onClick={onNav} aria-label={tab.label} aria-current={tab.active ? 'page' : undefined}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Icon
          name={iconName(tab.icon)}
          size={24}
          filled={tab.active}
          style={{ color: 'inherit' }}
        />
        {showBadge && (
          <span style={{ position: 'absolute', top: -4, right: -6,
            minWidth: 16, height: 16, borderRadius: 10,
            // #E85D75 with white on it is 3.36:1 — under AA, on the one number
            // Ellie glances at most. #C2374C is the same red a shade deeper and
            // measures 5.1:1.
            background: '#C2374C', color: '#fff',
            fontSize: 9, fontWeight: 700, lineHeight: '16px',
            textAlign: 'center', padding: '0 3px',
            border: '1.5px solid #FBF6F1', zIndex: 5,
            fontFamily: 'inherit',
          }}>
            {tab.badge > 99 ? '99+' : tab.badge}
          </span>
        )}
      </div>
      <span className="fl-dock-label">
        {tab.label}
      </span>
    </button>
  );
}

/**
 * FloatingBack , a consistent back affordance for every secondary page.
 *
 * Mirrors FloatingMore but sits top-left. Hidden on the primary tab/home
 * destinations (which are roots, nothing to go back to) and on /more. One
 * component covers every pushed page without touching 80 files.
 */
/**
 * Compact-on-scroll for the floating pills. The moment the page scrolls the
 * Back/More pills shrink to icon-only circles and go slightly translucent,
 * so they read as chrome instead of sitting on top of content. Expanded
 * again at the top of the page. The app scrolls inside #app-scroll (the
 * shell is fixed), so that's the element we watch; re-bound per route since
 * the scroller can remount.
 */
function useScrolledDown(current, threshold = 20) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const el = document.getElementById('app-scroll');
    if (!el) { setScrolled(false); return; }
    const onScroll = () => setScrolled(el.scrollTop > threshold);
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [current, threshold]);
  return scrolled;
}

const ROOT_PATHS = new Set([
  '/', '/hub', '/today', '/calendar', '/calendar/week', '/smart-schedule',
  '/inbox', '/money', '/content', '/voice', '/more',
]);
function FloatingBack({ current }) {
  const navigate = useNavigate();
  const compact = useScrolledDown(current);
  if (ROOT_PATHS.has(current)) return null;

  return (
    <button
      onClick={() => {
        // Go back if there's history, otherwise fall back to the home tab.
        if (window.history.length > 1) navigate(-1);
        else navigate('/');
      }}
      aria-label="Back"
      style={{ position: 'fixed',
        top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
        left: 14,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 0 : 4,
        height: 44,
        width: compact ? 44 : 'auto',
        padding: compact ? 0 : '0 12px 0 8px',
        borderRadius: 999,
        background: compact ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.98)',
        backdropFilter: compact ? 'blur(6px)' : 'none',
        WebkitBackdropFilter: compact ? 'blur(6px)' : 'none',
        border: '1px solid rgba(146,64,94,0.12)',
        boxShadow: compact ? '0 1px 5px rgba(146,64,94,0.08)' : '0 2px 8px rgba(146,64,94,0.1)',
        cursor: 'pointer',
        zIndex: 900,
        fontFamily: 'inherit',
        WebkitTapHighlightColor: 'transparent',
        transition: 'width 0.18s ease, padding 0.18s ease, background 0.18s ease, box-shadow 0.18s ease',
      }}
    >
      <Icon name={iconName('arrow_back_ios_new')} size={20} inline style={{ color: '#92405e' }} />
      {!compact && <span style={{ fontSize: 12, fontWeight: 600, color: '#92405e', letterSpacing: '0.01em' }}>Back</span>}
    </button>
  );
}

/**
 * FloatingMore , the discoverability backstop above the 3-tab nav.
 *
 * Small pill, top-right of the safe-area. Opens /more, where every
 * secondary page is indexed and searchable. Hidden when already on /more.
 */
function FloatingMore({ current, owner }) {
  const navigate = useNavigate();
  const compact = useScrolledDown(current);
  if (current === '/more') return null;

  return (
    <button
      onClick={() => navigate('/more')}
      aria-label="More features"
      aria-describedby={owner && current !== '/updates' ? 'more-release-hint' : undefined}
      style={{ position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: compact ? 0 : 6,
        height: 44,
        width: compact ? 44 : 'auto',
        padding: compact ? 0 : '0 12px 0 10px',
        borderRadius: 999,
        background: compact ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.98)',
        backdropFilter: compact ? 'blur(6px)' : 'none',
        WebkitBackdropFilter: compact ? 'blur(6px)' : 'none',
        border: '1px solid rgba(146,64,94,0.12)',
        boxShadow: compact ? '0 1px 5px rgba(146,64,94,0.08)' : '0 2px 8px rgba(146,64,94,0.1)',
        cursor: 'pointer',
        zIndex: 900,
        fontFamily: 'inherit',
        WebkitTapHighlightColor: 'transparent',
        transition: 'width 0.18s ease, padding 0.18s ease, background 0.18s ease, box-shadow 0.18s ease',
      }}
    >
      <Icon name={iconName('apps')} size={18} inline style={{ color: '#92405e' }} />
      {!compact && <span style={{ fontSize: 12, fontWeight: 600, color: '#92405e', letterSpacing: '0.01em' }}>More</span>}
      {owner && current !== '/updates' && <Suspense fallback={null}><UpdatesDot owner={owner} /></Suspense>}
    </button>
  );
}

const styles = {
  loadingScreen: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: '100vh',
    background: '#FBF6F1',
    gap: 8,
    animation: 'fadeIn 0.6s ease',
  },
  loadingLogo: {
    fontSize: 30,
    fontWeight: 600,
    color: '#92405e',
    fontFamily: "'Playfair Display', Georgia, serif",
    letterSpacing: '-0.03em',
  },
  appShell: {
    // Height lives in the .app-shell CSS class (100vh with a 100dvh override) so
    // the fallback cascade works - an inline height would block the dvh override.
    // overflow:hidden makes the SHELL the fixed frame and the page scroll inside
    // it, so the body itself never scrolls. That stops the fixed bottom nav and
    // mic drifting up the page on iOS (a body-scroll repaint bug in WKWebView).
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    background: 'var(--bg, #FBF6F1)',
  },
  pageContainer: {
    flex: 1,
    minHeight: 0, // let the flex child shrink so it scrolls instead of growing
    overflowY: 'auto',
    overflowX: 'hidden',
    WebkitOverflowScrolling: 'touch',
    // The shell owns the notch: with ios contentInset 'never', pages start
    // at y=0 and custom headers (Hub greeting) sat under the front camera.
    paddingTop: 'var(--shell-top)',
    // The shell also owns bottom clearance, for every page, in one place.
    // 80px cleared the nav but not the mic, which floats to safe+130 (and its
    // satellites to safe+194 when open), so the last row of a page sat under it.
    paddingBottom: 'var(--shell-bottom)',
  },

};
