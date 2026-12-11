import { Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Skeleton, SkeletonList } from './components/ui/Skeleton';
import { lazyRoute } from './lib/prefetch';
import { useAuth } from './context/AuthContext';
import { AppLayout } from './components/layout/AppLayout';
import { ErrorBoundary } from './components/ErrorBoundary';
import { rememberReturnTo, takeReturnTo, hasReturnTo } from './lib/returnTo';

// Eagerly loaded — needed on every first paint
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/auth/LoginPage';
import { SignupPage } from './pages/auth/SignupPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';

/*
 * Lazy-loaded — each becomes its own JS chunk.
 *
 * The path is declared here as well as on the <Route> below, and that is
 * deliberate: it registers the chunk against the path so that hovering a
 * link to it starts the download (see lib/prefetch). The two have to agree
 * or the wrong screen gets warmed, so first-paint-check.mts compares them
 * and fails if any pair has drifted.
 */
const DashboardPage       = lazyRoute('/dashboard', () => import('./pages/dashboard/DashboardPage'), m => m.DashboardPage);
const FlowPage            = lazyRoute('/flow', () => import('./pages/flow/FlowPage'), m => m.FlowPage);
const CampaignRevenuePage  = lazyRoute('/analytics/revenue/:id', () => import('./pages/analytics/CampaignRevenuePage'), m => m.CampaignRevenuePage);
const PlacementPage        = lazyRoute('/placement', () => import('./pages/placement/PlacementPage'), m => m.PlacementPage);
const SystemStatusPage     = lazyRoute('/system', () => import('./pages/system/SystemStatusPage'), m => m.SystemStatusPage);
const StartPage            = lazyRoute('/start', () => import('./pages/start/StartPage'), m => m.StartPage);
const RepliesPage          = lazyRoute('/replies', () => import('./pages/replies/RepliesPage'), m => m.RepliesPage);
const SegmentsPage         = lazyRoute('/analytics/segments', () => import('./pages/analytics/SegmentsPage'), m => m.SegmentsPage);
const RevenuePage          = lazyRoute('/analytics/revenue', () => import('./pages/analytics/RevenuePage'), m => m.RevenuePage);
const MomentsPage          = lazyRoute('/moments', () => import('./pages/moments/MomentsPage'), m => m.MomentsPage);
const ResultsPage          = lazyRoute('/analytics/results', () => import('./pages/analytics/ResultsPage'), m => m.ResultsPage);
const SharedResultsPage    = lazyRoute('/r/:token', () => import('./pages/public/SharedResultsPage'), m => m.SharedResultsPage);
const ContactsListPage     = lazyRoute(['/leads', '/contacts'], () => import('./pages/contacts/ContactsListPage'), m => m.ContactsListPage);
const ContactDetailPage    = lazyRoute('/contacts/:id', () => import('./pages/contacts/ContactDetailPage'), m => m.ContactDetailPage);
const BulkImportPage       = lazyRoute('/contacts/import', () => import('./pages/contacts/BulkImportPage'), m => m.BulkImportPage);
const ImportHistoryPage    = lazyRoute('/contacts/imports', () => import('./pages/contacts/ImportHistoryPage'), m => m.ImportHistoryPage);
const DuplicatesPage       = lazyRoute('/contacts/duplicates', () => import('./pages/contacts/DuplicatesPage'), m => m.DuplicatesPage);
const CampaignsListPage    = lazyRoute('/campaigns', () => import('./pages/campaigns/CampaignsListPage'), m => m.CampaignsListPage);
const CampaignCreatePage   = lazyRoute(['/campaigns/new', '/campaigns/:id/edit'], () => import('./pages/campaigns/CampaignCreatePage'), m => m.CampaignCreatePage);
const CampaignDetailPage   = lazyRoute('/campaigns/:id', () => import('./pages/campaigns/CampaignDetailPage'), m => m.CampaignDetailPage);
const EmailAccountsPage    = lazyRoute('/email-accounts', () => import('./pages/smtp/EmailAccountsPage'), m => m.EmailAccountsPage);
const SmtpGuidePage        = lazyRoute('/smtp-accounts/guide', () => import('./pages/smtp/SmtpGuidePage'), m => m.SmtpGuidePage);
const AnalyticsDashboardPage = lazyRoute('/analytics', () => import('./pages/analytics/AnalyticsDashboardPage'), m => m.AnalyticsDashboardPage);
const InboxPage            = lazyRoute('/inbox', () => import('./pages/inbox/InboxPage'), m => m.InboxPage);
const DealsPage            = lazyRoute('/deals', () => import('./pages/crm/DealsPage'), m => m.DealsPage);
const LeadsPage            = lazyRoute('/leads/inbox', () => import('./pages/leads/LeadsPage'), m => m.LeadsPage);
const DealDetailPage       = lazyRoute('/deals/:id', () => import('./pages/crm/DealDetailPage'), m => m.DealDetailPage);
const DealInsightsPage     = lazyRoute('/deals/insights', () => import('./pages/crm/DealInsightsPage'), m => m.DealInsightsPage);
const CompaniesPage        = lazyRoute('/companies', () => import('./pages/companies/CompaniesPage'), m => m.CompaniesPage);
const LinkedinPage         = lazyRoute('/linkedin', () => import('./pages/linkedin/LinkedinPage'), m => m.LinkedinPage);
const CompanyDetailPage    = lazyRoute('/companies/:id', () => import('./pages/companies/CompanyDetailPage'), m => m.CompanyDetailPage);
const TasksPage            = lazyRoute('/tasks', () => import('./pages/crm/TasksPage'), m => m.TasksPage);
const AvailabilityPage     = lazyRoute('/calendar/availability', () => import('./pages/crm/AvailabilityPage'), m => m.AvailabilityPage);
const BookingLinksPage     = lazyRoute('/calendar/links', () => import('./pages/crm/BookingLinksPage'), m => m.BookingLinksPage);
const BookPage             = lazyRoute('/b/:slug', () => import('./pages/public/BookPage'), m => m.BookPage);
const ManageBookingPage    = lazyRoute('/booking/:token', () => import('./pages/public/ManageBookingPage'), m => m.ManageBookingPage);
const CalendarPage         = lazyRoute('/calendar', () => import('./pages/crm/CalendarPage'), m => m.CalendarPage);
const ProspectorPage       = lazyRoute('/prospector', () => import('./pages/prospector/ProspectorPage'), m => m.ProspectorPage);
const AdminPage            = lazyRoute(['/admin', '/admin/accounts', '/admin/accounts/:id', '/admin/insights', '/admin/billing', '/admin/sending', '/admin/settings', '/admin/activity', '/admin/costs', '/admin/system', '/admin/coupons', '/admin/broadcasts'], () => import('./pages/admin/AdminPage'), m => m.AdminPage);
const SettingsPage         = lazyRoute('/settings', () => import('./pages/settings/SettingsPage'), m => m.SettingsPage);
const SendingHealthPage    = lazyRoute('/email-accounts/health', () => import('./pages/smtp/SendingHealthPage'), m => m.SendingHealthPage);
const AssetBuilderPage     = lazyRoute('/assets', () => import('./pages/assets/AssetBuilderPage'), m => m.AssetBuilderPage);
const TemplatesPage        = lazyRoute('/templates', () => import('./pages/templates/TemplatesPage'), m => m.TemplatesPage);
const DeveloperPage        = lazyRoute('/developer', () => import('./pages/developer/DeveloperPage'), m => m.DeveloperPage);
const IntegrationsPage     = lazyRoute('/integrations', () => import('./pages/integrations/IntegrationsPage'), m => m.IntegrationsPage);
const CrmSyncPage          = lazyRoute('/integrations/:id/sync', () => import('./pages/integrations/CrmSyncPage'), m => m.CrmSyncPage);
const SuppressionPage      = lazyRoute('/suppression', () => import('./pages/suppression/SuppressionPage'), m => m.SuppressionPage);
const VerificationPage     = lazyRoute('/verification', () => import('./pages/verification/VerificationPage'), m => m.VerificationPage);
const TeamPage             = lazyRoute('/team', () => import('./pages/team/TeamPage'), m => m.TeamPage);
const SchedulesPage        = lazyRoute('/schedules', () => import('./pages/schedules/SchedulesPage'), m => m.SchedulesPage);
const InviteAcceptPage     = lazyRoute('/invite', () => import('./pages/team/InviteAcceptPage'), m => m.InviteAcceptPage);
const LandingPageV2        = lazyRoute('/lp2', () => import('./pages/LandingPageV2'), m => m.LandingPageV2);
const BillingPage          = lazyRoute('/billing', () => import('./pages/billing/BillingPage'), m => m.BillingPage);
const TermsPage            = lazyRoute('/terms', () => import('./pages/legal/TermsPage'), m => m.TermsPage);
const PrivacyPage          = lazyRoute('/privacy', () => import('./pages/legal/PrivacyPage'), m => m.PrivacyPage);
const StatusPage           = lazyRoute('/status', () => import('./pages/status/StatusPage'), m => m.StatusPage);

/**
 * What a route looks like while its chunk downloads.
 *
 * This was a bare div spinning in `border-primary-600` - a colour with no
 * definition anywhere in the theme, so it rendered as the browser default
 * and was the sixth loading idiom in an app that only needed one. It
 * holds the shape of a page now rather than spinning in the middle of an
 * empty screen, which stops the layout jumping when the chunk lands.
 */
function PageSpinner() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-6" aria-busy data-route-loading>
      <Skeleton className="h-16 rounded-xl" />
      <SkeletonList rows={6} />
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <PageSpinner />;
  if (!user) {
    // Remember the way back, so signing in finishes the click that
    // brought them here rather than dropping them on the dashboard.
    rememberReturnTo(`${location.pathname}${location.search}${location.hash}`);
    return <Navigate to="/login" replace />;
  }
  // "Continue with Google" and the signup confirmation link both come back
  // to a fixed address rather than through the sign-in page, so the
  // destination they left for is picked up here instead.
  if (location.pathname === '/dashboard' && hasReturnTo()) {
    const next = takeReturnTo();
    if (next && next !== '/dashboard') return <Navigate to={next} replace />;
  }
  return <>{children}</>;
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <PageSpinner />;
  if (user) {
    // A pending team invite (stashed by InviteAcceptPage before sending an
    // unauthenticated visitor here to log in) needs to be resumed now —
    // otherwise it's silently dropped and the invite is never accepted.
    const inviteToken = sessionStorage.getItem('invite_token');
    if (inviteToken) {
      sessionStorage.removeItem('invite_token');
      return <Navigate to={`/invite?token=${encodeURIComponent(inviteToken)}`} replace />;
    }
    return <Navigate to={takeReturnTo() || '/dashboard'} replace />;
  }
  return <>{children}</>;
}

function LandingOrDashboard() {
  const { user, loading } = useAuth();
  if (loading) return <PageSpinner />;
  if (user) return <Navigate to="/dashboard" replace />;
  return <LandingPage />;
}

export default function App() {
  // Last line of defence for the screens outside the app shell (landing,
  // booking, shared results): without it a render error there unmounts the
  // whole tree and leaves a blank white page. The shell keeps its own
  // per-route boundary inside this one.
  return (
    <ErrorBoundary>
    <Suspense fallback={<PageSpinner />}>
      <Routes>
        {/* Public landing page */}
        <Route path="/" element={<LandingOrDashboard />} />

        {/* Auth routes */}
        <Route path="/login"           element={<PublicRoute><LoginPage /></PublicRoute>} />
        <Route path="/signup"          element={<PublicRoute><SignupPage /></PublicRoute>} />
        <Route path="/forgot-password" element={<PublicRoute><ForgotPasswordPage /></PublicRoute>} />
        {/* Reset password must be public — user arrives via email link without a session */}
        <Route path="/reset-password"  element={<ResetPasswordPage />} />

        {/*
          Booking pages. Public on purpose, and deliberately NOT wrapped in
          PublicRoute — that redirects anybody with a session to the app,
          which would stop an account ever opening its own link to check it.
          They sit outside AppLayout too: a stranger gets no sidebar.
        */}
        <Route path="/b/:slug"          element={<BookPage />} />
        <Route path="/booking/:token"   element={<ManageBookingPage />} />
        {/* Shared results: public and read-only, like the booking pages. */}
        <Route path="/r/:token"         element={<SharedResultsPage />} />

        {/* Protected app routes */}
        <Route
          element={
            <ProtectedRoute>
              <AppLayout />
            </ProtectedRoute>
          }
        >
          <Route path="/dashboard"          element={<DashboardPage />} />
          <Route path="/flow"               element={<FlowPage />} />
          <Route path="/moments"            element={<MomentsPage />} />
          {/* Today briefly lived here and the dashboard was pushed to /overview.
              Kept as a redirect so bookmarks and old links still land. */}
          <Route path="/dashboard/overview" element={<Navigate to="/dashboard" replace />} />
          {/* The six places by name (lib/sections), for links and typing. */}
          <Route path="/home"               element={<Navigate to="/dashboard" replace />} />
          <Route path="/people"             element={<Navigate to="/contacts" replace />} />
          <Route path="/pipeline"           element={<Navigate to="/deals" replace />} />
          <Route path="/insights"           element={<Navigate to="/analytics" replace />} />
          {/*
            Two pages over one table. /leads is the outbound side: leads only,
            lead lists, sequences. /contacts is the CRM: contacts and customers
            only, contact lists, deals. Nobody shows on both, and there is no
            toggle that turns one into the other (pages/contacts/ContactsListPage).
          */}
          <Route path="/leads"              element={<ContactsListPage key="lead" kind="lead" />} />
          <Route path="/contacts"           element={<ContactsListPage key="contact" kind="contact" />} />
          <Route path="/contacts/import"    element={<BulkImportPage />} />
          <Route path="/contacts/imports"   element={<ImportHistoryPage />} />
          <Route path="/contacts/duplicates" element={<DuplicatesPage />} />
          <Route path="/contacts/:id"       element={<ContactDetailPage />} />
          <Route path="/campaigns"          element={<CampaignsListPage />} />
          <Route path="/campaigns/new"      element={<CampaignCreatePage />} />
          <Route path="/campaigns/:id"      element={<CampaignDetailPage />} />
          <Route path="/campaigns/:id/edit" element={<CampaignCreatePage />} />
          <Route path="/email-accounts"     element={<EmailAccountsPage />} />
          <Route path="/email-accounts/health" element={<SendingHealthPage />} />
          <Route path="/smtp-accounts"      element={<Navigate to="/email-accounts" replace />} />
          <Route path="/smtp-accounts/guide" element={<SmtpGuidePage />} />
          <Route path="/placement"          element={<PlacementPage />} />
          <Route path="/system"             element={<SystemStatusPage />} />
          <Route path="/start"              element={<StartPage />} />
          <Route path="/replies"            element={<RepliesPage />} />
          <Route path="/domains"            element={<Navigate to="/email-accounts" replace />} />
          <Route path="/analytics"          element={<AnalyticsDashboardPage />} />
          <Route path="/analytics/results"   element={<ResultsPage />} />
          <Route path="/analytics/revenue"   element={<RevenuePage />} />
          <Route path="/analytics/revenue/:id" element={<CampaignRevenuePage />} />
          <Route path="/analytics/segments"   element={<SegmentsPage />} />
          <Route path="/inbox"              element={<InboxPage />} />
          <Route path="/leads/inbox"        element={<LeadsPage />} />
          <Route path="/deals"              element={<DealsPage />} />
          <Route path="/deals/insights"     element={<DealInsightsPage />} />
          <Route path="/deals/:id"          element={<DealDetailPage />} />
          <Route path="/companies"          element={<CompaniesPage />} />
          <Route path="/linkedin"           element={<LinkedinPage />} />
          <Route path="/companies/:id"      element={<CompanyDetailPage />} />
          <Route path="/tasks"              element={<TasksPage />} />
          <Route path="/calendar"           element={<CalendarPage />} />
          <Route path="/calendar/availability" element={<AvailabilityPage />} />
          <Route path="/calendar/links"        element={<BookingLinksPage />} />
          {/* CRM used to be one tabbed page; keep old links working. */}
          <Route path="/crm"                element={<Navigate to="/deals" replace />} />
          <Route path="/prospector"         element={<ProspectorPage />} />
          <Route path="/admin"              element={<AdminPage />} />
          <Route path="/admin/accounts"     element={<AdminPage />} />
          <Route path="/admin/accounts/:id" element={<AdminPage />} />
          <Route path="/admin/billing"      element={<AdminPage />} />
          <Route path="/admin/insights"     element={<AdminPage />} />
          <Route path="/admin/sending"      element={<AdminPage />} />
          <Route path="/admin/settings"     element={<AdminPage />} />
          <Route path="/admin/activity"     element={<AdminPage />} />
          <Route path="/admin/costs"        element={<AdminPage />} />
          <Route path="/admin/system"       element={<AdminPage />} />
          <Route path="/admin/coupons"      element={<AdminPage />} />
          <Route path="/admin/broadcasts"   element={<AdminPage />} />
          <Route path="/sara"               element={<Navigate to="/inbox" replace />} />
          {/* The old sender-health page; its job is now the sending health page. */}
          <Route path="/sse"                element={<Navigate to="/email-accounts/health" replace />} />
          <Route path="/templates"          element={<TemplatesPage />} />
          <Route path="/assets"             element={<AssetBuilderPage />} />
          <Route path="/developer"          element={<DeveloperPage />} />
          <Route path="/integrations"       element={<IntegrationsPage />} />
          <Route path="/integrations/:id/sync" element={<CrmSyncPage />} />
          <Route path="/settings"           element={<SettingsPage />} />
          <Route path="/billing"            element={<BillingPage />} />
          <Route path="/suppression"        element={<SuppressionPage />} />
          <Route path="/verification"       element={<VerificationPage />} />
          {/* The Toolkit was a page of links to pages that already have their own
              place in Settings; it now lands on the one with live numbers. */}
          <Route path="/toolkit"            element={<Navigate to="/email-accounts/health" replace />} />
          <Route path="/team"               element={<TeamPage />} />
          <Route path="/schedules"          element={<SchedulesPage />} />
        </Route>

        {/* Legal pages — public */}
        <Route path="/terms"   element={<TermsPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />

        {/* Self-diagnostics — public, used to debug connection problems */}
        <Route path="/status"  element={<StatusPage />} />

        {/* Landing page preview */}
        <Route path="/lp2"    element={<LandingPageV2 />} />

        {/* Invite accept — public, handles auth redirect internally */}
        <Route path="/invite" element={<InviteAcceptPage />} />

        {/* Catch-all */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
    </ErrorBoundary>
  );
}
