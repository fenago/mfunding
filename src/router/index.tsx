import { lazy, type ComponentType } from "react";
import { Navigate, type RouteObject } from "react-router-dom";
import HeroPreviewPage from "../pages/HeroPreviewPage.tsx";
import LandingOS from "../pages/LandingOS.tsx";
import { IS_PORTAL_HOST } from "../config.ts";

// After a new deploy, chunk filenames change. A tab opened before the deploy
// will request an old hashed chunk that no longer exists ("Failed to fetch
// dynamically imported module"). Reload once to pick up the fresh index.html;
// the timestamp guard prevents an infinite reload loop if it's a real failure.
function lazyWithReload<T extends { default: ComponentType<unknown> }>(
  factory: () => Promise<T>
) {
  return lazy(() =>
    factory().catch((err: unknown) => {
      const KEY = "mf_chunk_reload_ts";
      const last = Number(sessionStorage.getItem(KEY) || 0);
      if (Date.now() - last > 10000) {
        sessionStorage.setItem(KEY, String(Date.now()));
        window.location.reload();
        return new Promise<T>(() => {}); // never resolves; the page reloads
      }
      throw err;
    })
  );
}
import SignInPage from "../pages/auth/SignInPage.tsx";
import SignUpPage from "../pages/auth/SignUpPage.tsx";
import MerchantAuthPage from "../pages/auth/MerchantAuthPage.tsx";
import SetPasswordPage from "../pages/auth/SetPasswordPage.tsx";
import ProtectedPage from "../pages/ProtectedPage.tsx";
import NotFoundPage from "../pages/404Page.tsx";
import PrivacyPolicyPage from "../pages/PrivacyPolicyPage.tsx";
import TermsOfServicePage from "../pages/TermsOfServicePage.tsx";
import UnitEconomicsPage from "../pages/UnitEconomicsPage.tsx";
import RevenuePage from "../pages/admin/RevenuePage.tsx";
import BusinessLoansHubPage from "../pages/business-loans/BusinessLoansHubPage.tsx";
import ProductDetailPage from "../pages/business-loans/ProductDetailPage.tsx";
import RealEstateHubPage from "../pages/real-estate/RealEstateHubPage.tsx";
import RealEstateDetailPage from "../pages/real-estate/RealEstateDetailPage.tsx";
import AboutPage from "../pages/AboutPage.tsx";
import ContactPage from "../pages/ContactPage.tsx";
import OptinPage from "../pages/OptinPage.tsx";
import ApplyPage from "../pages/ApplyPage.tsx";
import SendAppPage from "../pages/SendAppPage.tsx";
import ConnectBankPage from "../pages/ConnectBankPage.tsx";
import ApplicationPage from "../pages/ApplicationPage.tsx";
import ApplicationSignedPage from "../pages/ApplicationSignedPage.tsx";
import StartPage from "../pages/StartPage.tsx";
import MCAFundingCalculatorPage from "../pages/calculators/MCAFundingCalculatorPage.tsx";
import MCACostCalculatorPage from "../pages/calculators/MCACostCalculatorPage.tsx";
import CloserEarningsCalculatorPage from "../pages/calculators/CloserEarningsCalculatorPage.tsx";
import FundingReadinessScorePage from "../pages/assessments/FundingReadinessScorePage.tsx";
import FundingMatcherPage from "../pages/assessments/FundingMatcherPage.tsx";
import FundingAffordabilityPage from "../pages/assessments/FundingAffordabilityPage.tsx";
import BusinessHealthScorecardPage from "../pages/assessments/BusinessHealthScorecardPage.tsx";
import CashFlowGapAnalyzerPage from "../pages/assessments/CashFlowGapAnalyzerPage.tsx";
import FreeToolsPage from "../pages/FreeToolsPage.tsx";
import PartnersPage from "../pages/PartnersPage.tsx";
import ResourcesPage from "../pages/ResourcesPage.tsx";
import ResourceDetailPage from "../pages/ResourceDetailPage.tsx";
import GlossaryPage from "../pages/GlossaryPage.tsx";
import AuthProtectedRoute from "./AuthProtectedRoute.tsx";
import AdminProtectedRoute from "./AdminProtectedRoute.tsx";
import SuperAdminProtectedRoute from "./SuperAdminProtectedRoute.tsx";
import AdminOnlyProtectedRoute from "./AdminOnlyProtectedRoute.tsx";
import RenewalsProtectedRoute from "./RenewalsProtectedRoute.tsx";
import Providers from "../Providers.tsx";

// Admin pages
const AdminLayout = lazyWithReload(() => import("../pages/admin/AdminLayout.tsx"));
const AdminIndexRoute = lazyWithReload(() => import("./AdminIndexRoute.tsx"));
const KanbanBoardPage = lazyWithReload(() => import("../pages/admin/KanbanBoardPage.tsx"));
const LendersListPage = lazyWithReload(() => import("../pages/admin/lenders/LendersListPage.tsx"));
const LenderDetailPage = lazyWithReload(() => import("../pages/admin/lenders/LenderDetailPage.tsx"));
const LenderResourcesPage = lazyWithReload(() => import("../pages/admin/lenders/LenderResourcesPage.tsx"));
const CustomersListPage = lazyWithReload(() => import("../pages/admin/customers/CustomersListPage.tsx"));
const CustomerDetailPage = lazyWithReload(() => import("../pages/admin/customers/CustomerDetailPage.tsx"));
const MarketingPage = lazyWithReload(() => import("../pages/admin/MarketingPage.tsx"));
const MarketingResourcesPage = lazyWithReload(() => import("../pages/admin/marketing/MarketingResourcesPage.tsx"));
const VendorDetailPage = lazyWithReload(() => import("../pages/admin/marketing/VendorDetailPage.tsx"));
const LiveTransferLeadsPage = lazyWithReload(() => import("../pages/admin/marketing/LiveTransferLeadsPage.tsx"));
const LeadListsPage = lazyWithReload(() => import("../pages/admin/marketing/LeadListsPage.tsx"));
const VendorScorecardPage = lazyWithReload(() => import("../pages/admin/marketing/VendorScorecardPage.tsx"));
const AnalyticsDashboardPage = lazyWithReload(() => import("../pages/admin/analytics/AnalyticsDashboardPage.tsx"));
const RealTimeDashboardPage = lazyWithReload(() => import("../pages/admin/analytics/RealTimeDashboardPage.tsx"));
const DealAnalyticsPage = lazyWithReload(() => import("../pages/admin/analytics/DealAnalyticsPage.tsx"));
const CloserPerformancePage = lazyWithReload(() => import("../pages/admin/analytics/CloserPerformancePage.tsx"));
const LenderPerformancePage = lazyWithReload(() => import("../pages/admin/analytics/LenderPerformancePage.tsx"));
const MarketPerformancePage = lazyWithReload(() => import("../pages/admin/analytics/MarketPerformancePage.tsx"));
const LeadSourceROIPage = lazyWithReload(() => import("../pages/admin/analytics/LeadSourceROIPage.tsx"));
const AdminSettingsPage = lazyWithReload(() => import("../pages/admin/AdminSettingsPage.tsx"));
const IntegrationsPage = lazyWithReload(() => import("../pages/admin/settings/IntegrationsPage.tsx"));
const BusinessModelCanvasPage = lazyWithReload(() => import("../pages/admin/BusinessModelCanvasPage.tsx"));
const CloserCompPage = lazyWithReload(() => import("../pages/admin/CloserCompPage.tsx"));
const PipelinePlaybookPage = lazyWithReload(() => import("../pages/admin/PipelinePlaybookPage.tsx"));
const PlaybooksPage = lazyWithReload(() => import("../pages/admin/PlaybooksPage.tsx"));
const PhSetterPlaybookPage = lazyWithReload(() => import("../pages/admin/PhSetterPlaybookPage.tsx"));
const PhUccMachinePage = lazyWithReload(() => import("../pages/admin/PhUccMachinePage.tsx"));
const LeadMachinePage = lazyWithReload(() => import("../pages/admin/LeadMachinePage.tsx"));
const DataHygienePage = lazyWithReload(() => import("../pages/admin/DataHygienePage.tsx"));
const SetterPerformancePage = lazyWithReload(() => import("../pages/admin/SetterPerformancePage.tsx"));
const TextMessagesPage = lazyWithReload(() => import("../pages/admin/TextMessagesPage.tsx"));
const TextMessagesAdminPage = lazyWithReload(() => import("../pages/admin/TextMessagesAdminPage.tsx"));
const DialingMachinePage = lazyWithReload(() => import("../pages/admin/DialingMachinePage.tsx"));
const UccMachineGuidePage = lazyWithReload(() => import("../pages/admin/UccMachineGuidePage.tsx"));
const SetterGuidePage = lazyWithReload(() => import("../pages/admin/SetterGuidePage.tsx"));
const CallScriptPage = lazyWithReload(() => import("../pages/admin/CallScriptPage.tsx"));
const CampaignsPage = lazyWithReload(() => import("../pages/admin/CampaignsPage.tsx"));
const CampaignScorecardPage = lazyWithReload(() => import("../pages/admin/CampaignScorecardPage.tsx"));
const LeadBudgetCalculatorPage = lazyWithReload(() => import("../pages/admin/LeadBudgetCalculatorPage.tsx"));
const FunderDirectoryPage = lazyWithReload(() => import("../pages/admin/FunderDirectoryPage.tsx"));
const FunderMatrixPage = lazyWithReload(() => import("../pages/admin/FunderMatrixPage.tsx"));
const LenderCatalogPage = lazyWithReload(() => import("../pages/admin/LenderCatalogPage.tsx"));
const FunderCheatSheetPage = lazyWithReload(() => import("../pages/admin/FunderCheatSheetPage.tsx"));
const ProductLinesPage = lazyWithReload(() => import("../pages/admin/ProductLinesPage.tsx"));
const ProductFitPage = lazyWithReload(() => import("../pages/admin/ProductFitPage.tsx"));
const ApplicationPreviewPage = lazyWithReload(() => import("../pages/admin/ApplicationPreviewPage.tsx"));
const AskPage = lazyWithReload(() => import("../pages/admin/AskPage.tsx"));
const EmailPage = lazyWithReload(() => import("../pages/admin/EmailPage.tsx"));
const ColdEmailPlannerPage = lazyWithReload(() => import("../pages/admin/ColdEmailPlannerPage.tsx"));
const UnitEconomicsVCFPage = lazyWithReload(() => import("../pages/admin/UnitEconomicsVCFPage.tsx"));
const LeadToolsPage = lazyWithReload(() => import("../pages/admin/LeadToolsPage.tsx"));
const LeadPartnerPage = lazyWithReload(() => import("../pages/admin/LeadPartnerPage.tsx"));
const LiveTransferROIPage = lazyWithReload(() => import("../pages/admin/LiveTransferROIPage.tsx"));
const CompliancePage = lazyWithReload(() => import("../pages/admin/CompliancePage.tsx"));
const RenewalsPage = lazyWithReload(() => import("../pages/admin/RenewalsPage.tsx"));
const DocumentReviewPage = lazyWithReload(() => import("../pages/admin/DocumentReviewPage.tsx"));
const LeadSourcesPage = lazyWithReload(() => import("../pages/admin/LeadSourcesPage.tsx"));
const LeadImportPage = lazyWithReload(() => import("../pages/admin/LeadImportPage.tsx"));
const ReferralPartnersPage = lazyWithReload(() => import("../pages/admin/ReferralPartnersPage.tsx"));
const SyncLogPage = lazyWithReload(() => import("../pages/admin/SyncLogPage.tsx"));
const ApplicationLinksPage = lazyWithReload(() => import("../pages/admin/ApplicationLinksPage.tsx"));
const FunderInstructionsPage = lazyWithReload(() => import("../pages/admin/FunderInstructionsPage.tsx"));
const SystemHealthPage = lazyWithReload(() => import("../pages/admin/SystemHealthPage.tsx"));
const SitePerformancePage = lazyWithReload(() => import("../pages/admin/SitePerformancePage.tsx"));
const KeywordsPage = lazyWithReload(() => import("../pages/admin/KeywordsPage.tsx"));
const PlaidPage = lazyWithReload(() => import("../pages/admin/PlaidPage.tsx"));
const FunderContactsPage = lazyWithReload(() => import("../pages/admin/FunderContactsPage.tsx"));
const PlatformConfigPage = lazyWithReload(() => import("../pages/admin/PlatformConfigPage.tsx"));
const UnderwritingSettingsPage = lazyWithReload(() => import("../pages/admin/UnderwritingSettingsPage.tsx"));
const UsersPage = lazyWithReload(() => import("../pages/admin/UsersPage.tsx"));
const SequencesPage = lazyWithReload(() => import("../pages/admin/SequencesPage.tsx"));
const ResourcesAdminPage = lazyWithReload(() => import("../pages/admin/ResourcesAdminPage.tsx"));
const FunderGuidePage = lazyWithReload(() => import("../pages/admin/FunderGuidePage.tsx"));
const StrategyPage = lazyWithReload(() => import("../pages/admin/StrategyPage.tsx"));
const RnDPage = lazyWithReload(() => import("../pages/admin/RnDPage.tsx"));
const CommsPage = lazyWithReload(() => import("../pages/admin/CommsPage.tsx"));
const CalendarPage = lazyWithReload(() => import("../pages/admin/CalendarPage.tsx"));
const ProcessorPage = lazyWithReload(() => import("../pages/admin/ProcessorPage.tsx"));
const DealListPage = lazyWithReload(() => import("../pages/admin/deals/DealListPage.tsx"));
const DealDetailPage = lazyWithReload(() => import("../pages/admin/deals/DealDetailPage.tsx"));

// Commission & Financial Engine pages
const CloserListPage = lazyWithReload(() => import("../pages/admin/closers/CloserListPage.tsx"));
const MyEarningsPage = lazyWithReload(() => import("../pages/admin/closers/MyEarningsPage.tsx"));
const MyProfilePage = lazyWithReload(() => import("../pages/admin/MyProfilePage.tsx"));
const TimePayPage = lazyWithReload(() => import("../pages/admin/TimePayPage.tsx"));
const CloserDetailPage = lazyWithReload(() => import("../pages/admin/closers/CloserDetailPage.tsx"));
const DocsIndexPage = lazyWithReload(() => import("../pages/admin/docs/DocsIndexPage.tsx"));
const DocViewerPage = lazyWithReload(() => import("../pages/admin/docs/DocViewerPage.tsx"));
const CloserDocsPage = lazyWithReload(() => import("../pages/admin/closers/CloserDocsPage.tsx"));
const CloserDocViewerPage = lazyWithReload(() => import("../pages/admin/closers/CloserDocViewerPage.tsx"));
const SubISOListPage = lazyWithReload(() => import("../pages/admin/sub-isos/SubISOListPage.tsx"));
const CommissionDashboardPage = lazyWithReload(() => import("../pages/admin/commissions/CommissionDashboardPage.tsx"));

// Portal pages
const PortalLayout = lazyWithReload(() => import("../pages/portal/PortalLayout.tsx"));
const PortalDashboardPage = lazyWithReload(() => import("../pages/portal/PortalDashboardPage.tsx"));
const PortalDocumentsPage = lazyWithReload(() => import("../pages/portal/PortalDocumentsPage.tsx"));
const PortalInboxPage = lazyWithReload(() => import("../pages/portal/PortalInboxPage.tsx"));
const PortalOffersPage = lazyWithReload(() => import("../pages/portal/PortalOffersPage.tsx"));
const PortalSignPage = lazyWithReload(() => import("../pages/portal/PortalSignPage.tsx"));
const PortalHowItWorksPage = lazyWithReload(() => import("../pages/portal/PortalHowItWorksPage.tsx"));

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Providers />,
    children: [
      // Public routes.
      // On the dedicated portal subdomain (my.mfunding.net) the root is the
      // merchant portal, not the marketing site. IS_PORTAL_HOST is a stable
      // runtime hostname check — same bundle serves either host.
      {
        path: "/",
        element: IS_PORTAL_HOST ? <Navigate to="/portal" replace /> : <LandingOS />,
      },
      {
        // Throwaway design preview of a new hero direction (compare vs the live "/").
        path: "/hero-preview",
        element: <HeroPreviewPage />,
      },
      {
        path: "/landing-os",
        element: <LandingOS />,
      },
      {
        path: "/auth/sign-in",
        element: <SignInPage />,
      },
      {
        path: "/auth/sign-up",
        element: <SignUpPage />,
      },
      {
        // Magic-link landing for merchants (Supabase OTP redirect → /portal).
        path: "/auth/merchant",
        element: <MerchantAuthPage />,
      },
      {
        // Recovery/invite landing for STAFF — where a new hire picks a password.
        // Also the "forgot password" self-serve entry point.
        path: "/auth/set-password",
        element: <SetPasswordPage />,
      },
      {
        path: "/privacy",
        element: <PrivacyPolicyPage />,
      },
      {
        path: "/terms",
        element: <TermsOfServicePage />,
      },
      // /unit-economics was PUBLIC and UNGUARDED — it printed cost per lead,
      // close rate and net revenue per funded deal for every channel, plus a
      // "VCF Debt Relief" line, to anyone who typed the URL. The identical page
      // is already served behind SuperAdminProtectedRoute at
      // /admin/unit-economics, so this route granted the public exactly what
      // the admin route exists to restrict. Removed 2026-09-16; use the admin
      // one. Do not re-add a public alias for a super-admin page.
      {
        path: "/business-loans",
        element: <BusinessLoansHubPage />,
      },
      {
        path: "/business-loans/:slug",
        element: <ProductDetailPage />,
      },
      {
        path: "/real-estate",
        element: <RealEstateHubPage />,
      },
      {
        path: "/real-estate/:slug",
        element: <RealEstateDetailPage />,
      },
      {
        path: "/about",
        element: <AboutPage />,
      },
      {
        path: "/contact",
        element: <ContactPage />,
      },
      {
        path: "/optin",
        element: <OptinPage />,
      },
      {
        path: "/apply",
        element: <ApplyPage />,
      },
      {
        // Public, embeddable: ONLY the short start form (no header or footer), for
        // an iframe on a GoHighLevel landing page. ?product= and ?campaign= set it up.
        path: "/start",
        element: <StartPage />,
      },
      {
        // Public, token-gated setter control: the one-press "Send Application"
        // confirm page. A setter opens this from a link on the contact; it peeks
        // the merchant name then, on an explicit click, has the server email the merchant their one application link (the pre-filled 04B it used to send is retired).
        // Auth is the SEND_APP_LINK_TOKEN carried in the URL (?k=), verified by the
        // send-app-link edge function — no login required.
        path: "/send-app",
        element: <SendAppPage />,
      },
      // ── /debt-relief and /calculators/mca-debt-relief are DELIBERATELY UNROUTED ──
      // Debt relief and debt consolidation are a PROHIBITED content category for
      // A2P 10DLC — not restricted, prohibited. A carrier reviewing this brand
      // opens mfunding.net, sees debt relief, and denies the registration, which
      // is very likely part of why registration has been refused repeatedly.
      // Texting is worth more to this business than these two public pages.
      //
      // The VCF pipeline itself is UNTOUCHED: deal_type 'vcf', the VCF stages,
      // the VCF GHL pipeline, the admin surfaces and every existing VCF deal all
      // still work. This removes PUBLIC marketing exposure only.
      //
      // VCFReliefPage.tsx and VCFSavingsCalculatorPage are kept on disk on
      // purpose — if this ever runs again it belongs on its own domain and
      // brand, away from the brand that needs A2P approval. Re-adding the route
      // here is not the fix; a separate site is.
      {
        // Public, tokenized bank-connect page (logged out) — a closer texts this
        // link; the merchant connects their bank via Plaid to verify revenue.
        path: "/connect-bank/:token",
        element: <ConnectBankPage />,
      },
      {
        // Token-less landing: GHL's post-signing redirect is a STATIC URL (it
        // cannot interpolate a merge tag), so it lands here. ConnectBankPage
        // shows the "thanks for signing" + email-only state without a token.
        path: "/connect-bank",
        element: <ConnectBankPage />,
      },
      {
        // The document's fixed "redirect after signing" address — one URL for every
        // merchant, so it cannot carry a link. Registered BEFORE the :token route;
        // a real token is `<uuid>.<signature>` and can never be the word "signed".
        path: "/application/signed",
        element: <ApplicationSignedPage />,
      },
      {
        // Public, tokenized application page (logged out) — the one link staff
        // send with "Send application". The merchant answers only what is still
        // missing, reviews, and goes on to sign.
        path: "/application/:token",
        element: <ApplicationPage />,
      },
      {
        path: "/calculators/how-much-can-i-get",
        element: <MCAFundingCalculatorPage />,
      },
      {
        path: "/calculators/advance-cost",
        element: <MCACostCalculatorPage />,
      },
      {
        path: "/careers/closer-earnings",
        element: <CloserEarningsCalculatorPage />,
      },
      {
        path: "/assessments/funding-readiness-score",
        element: <FundingReadinessScorePage />,
      },
      {
        path: "/assessments/find-your-funding",
        element: <FundingMatcherPage />,
      },
      {
        path: "/assessments/how-much-can-you-handle",
        element: <FundingAffordabilityPage />,
      },
      // Also unrouted, same reason: both are debt-relief funnels. The Relief
      // Qualifier asks "Do You Qualify for MCA Relief?" and routes to a
      // debt-relief partner; the Stress Test sells "a path to lower payments"
      // and files a hardship_reason. Under A2P that is the prohibited category
      // wearing a calculator's clothes, and a reviewer reads the page, not the
      // route name. Pages kept on disk for a separate domain.
      {
        path: "/assessments/business-health-scorecard",
        element: <BusinessHealthScorecardPage />,
      },
      {
        path: "/assessments/cash-flow-gap-analyzer",
        element: <CashFlowGapAnalyzerPage />,
      },
      {
        path: "/tools",
        element: <FreeToolsPage />,
      },
      {
        path: "/partners",
        element: <PartnersPage />,
      },
      {
        path: "/resources",
        element: <ResourcesPage />,
      },
      {
        path: "/resources/glossary",
        element: <GlossaryPage />,
      },
      {
        path: "/resources/:slug",
        element: <ResourceDetailPage />,
      },
      // Auth Protected routes
      {
        path: "/",
        element: <AuthProtectedRoute />,
        children: [
          {
            path: "/protected",
            element: <ProtectedPage />,
          },
        ],
      },
      // Customer Portal routes (for end users)
      {
        path: "/portal",
        element: <AuthProtectedRoute />,
        children: [
          {
            element: <PortalLayout />,
            children: [
              {
                index: true,
                element: <PortalDashboardPage />,
              },
              {
                path: "documents",
                element: <PortalDocumentsPage />,
              },
              {
                path: "offers",
                element: <PortalOffersPage />,
              },
              {
                path: "sign/:documentId",
                element: <PortalSignPage />,
              },
              {
                path: "how-it-works",
                element: <PortalHowItWorksPage />,
              },
              {
                path: "inbox",
                element: <PortalInboxPage />,
              },
            ],
          },
        ],
      },
      // Admin Protected routes (admin and super_admin only)
      {
        path: "/admin",
        element: <AdminProtectedRoute />,
        children: [
          {
            element: <AdminLayout />,
            children: [
              {
                index: true,
                element: <AdminIndexRoute />,
              },
              {
                path: "todos",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <KanbanBoardPage /> }],
              },
              // Lenders (admin + super_admin — admins manage the funder network)
              {
                path: "lenders",
                element: <AdminOnlyProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <LendersListPage />,
                  },
                  {
                    path: "resources",
                    element: <LenderResourcesPage />,
                  },
                  {
                    path: ":id",
                    element: <LenderDetailPage />,
                  },
                ],
              },
              // Deals (admin+ only — owner ruling 8/27: airtight, no setters).
              // DealListPage/DealDetailPage print GROSS commission ($ in play);
              // AdminOnlyProtectedRoute excludes role=closer even by direct URL
              // (nav already hides it). Commissioned closers are role=admin, kept.
              {
                path: "deals",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <DealListPage /> }],
              },
              {
                path: "deals/:id",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <DealDetailPage /> }],
              },
              // Closers (super_admin only)
              {
                path: "closers",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <CloserListPage />,
                  },
                  {
                    path: ":id",
                    element: <CloserDetailPage />,
                  },
                ],
              },
              // Closer onboarding documents.
              // NOT super-admin-gated: a closer has to be able to open and sign
              // their own paperwork. The page renders the manager view only for
              // admin/super_admin, and RLS means a closer can only ever read
              // their OWN tracker rows and signatures.
              {
                path: "closer-docs",
                children: [
                  { index: true, element: <CloserDocsPage /> },
                  { path: ":slug", element: <CloserDocViewerPage /> },
                ],
              },
              // Project documentation library (functional + technical).
              // Every STAFF role reads it — closer, employee, admin, super_admin —
              // so it carries no extra guard beyond AdminProtectedRoute, whose
              // isStaff check is exactly that set. Merchants (role `user`) fail
              // isStaff and are bounced to "/" before this renders.
              {
                path: "docs",
                children: [
                  { index: true, element: <DocsIndexPage /> },
                  { path: ":set/:slug", element: <DocViewerPage /> },
                ],
              },
              // Sales doctrine — training every closer needs. Same visibility as
              // docs: no extra guard, so AdminProtectedRoute's isStaff check
              // (closer + employee + admin + super_admin) gates it. Merchants fail
              // isStaff and never reach it.
              {
                path: "strategy",
                element: <StrategyPage />,
              },
              // R&D — the owner's strategic build-out. Admin + super_admin only
              // (not closers), so it carries an AdminOnlyProtectedRoute guard.
              {
                path: "rnd",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <RnDPage /> }],
              },
              // Sub-ISOs (super_admin only)
              {
                path: "sub-isos",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <SubISOListPage />,
                  },
                ],
              },
              // Commissions (super_admin only)
              {
                path: "commissions",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <CommissionDashboardPage />,
                  },
                ],
              },
              // Campaigns — spend & ROI tracking (admin + super_admin).
              // Admins were locked out while the dial-campaign function and the
              // campaigns RLS SELECT policy both admit them, so an admin could
              // mint a dial campaign from the Lead Machine and then had nowhere to
              // work its dial-campaign setup checklist.
              {
                path: "campaigns",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <CampaignsPage /> }],
              },
              // Campaign Scorecard — every campaign against ONE funnel with cost per
              // lead / profit per lead headline (admin + super_admin; the RPC gates
              // on is_admin_or_super in its body).
              {
                // Every staff role (owner 12/29) — same audience as Setter Guide.
                // Editing is super_admin-only in the page AND in RLS; the
                // RPCs are staff-gated and return campaign totals only.
                path: "scorecard",
                element: <CampaignScorecardPage />,
              },
              // Lead-buying budget calculator (super_admin only)
              {
                path: "lead-budget",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <LeadBudgetCalculatorPage /> }],
              },
              // Funder partnership directory (admin + super_admin — admins manage
              // the funder network, same as Lenders)
              {
                path: "funder-directory",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <FunderDirectoryPage /> }],
              },
              // Funder approval matrix — per-lender MCA criteria (admin + super_admin)
              {
                path: "funder-matrix",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <FunderMatrixPage /> }],
              },
              // Lender product catalog — read-only, data-driven view of the whole
              // funder network grouped by readiness (admin + super_admin, NOT closers)
              {
                path: "lender-catalog",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <LenderCatalogPage /> }],
              },
              // Funder Cheat Sheet — the deal-matching reference every closer
              // works off. NO extra guard on purpose: AdminProtectedRoute's
              // isStaff check (closer + employee + admin + super_admin) is
              // exactly the audience. Merchants (role `user`) fail isStaff and
              // are bounced to "/" before this renders.
              {
                path: "cheat-sheet",
                element: <FunderCheatSheetPage />,
              },
              // Momentum Product Lines — what WE sell, and the primary +
              // secondary funder behind each line. Same audience and the same
              // NO-extra-guard reasoning as the cheat sheet: a closer picks the
              // product before they pick the funder, so AdminProtectedRoute's
              // isStaff check is exactly right and merchants never reach it.
              {
                path: "products",
                element: <ProductLinesPage />,
              },
              // Product Fit deep analysis — runs the engine on VERIFIED underwriting
              // metrics, so it is admin-only (setters get the stated-only
              // pre-qualifier inside the Playbook / Operations console instead).
              {
                path: "product-fit",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <ProductFitPage /> }],
              },
              // Application preview — a click-through PREVIEW of the universal
              // application. Sends nothing, saves nothing to a deal. Admin +
              // super_admin only: AdminOnlyProtectedRoute bounces closers/setters,
              // and the page checks the exact role itself (the guard admits `employee`).
              {
                path: "application-preview",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <ApplicationPreviewPage /> }],
              },
              // Ask — the general read-only chat over the whole business. Owner
              // decision 2026-12-28: admin + super_admin only. AdminOnlyProtectedRoute
              // bounces closers/setters; it also admits `employee`, so AskPage
              // checks the exact role itself. /admin/ask is a new chat;
              // /admin/ask/:conversationId is a saved one.
              {
                path: "ask",
                element: <AdminOnlyProtectedRoute />,
                children: [
                  { index: true, element: <AskPage /> },
                  { path: ":conversationId", element: <AskPage /> },
                ],
              },
              // How the Dialing Machine Works — the Lists → VibeReach → WAVV →
              // Revenue Playbook one-pager. Setters (role `closer`) read it as
              // onboarding, so it takes the same NO-extra-guard treatment as the
              // cheat sheet: AdminProtectedRoute's isStaff check (closer +
              // employee + admin + super_admin) is exactly the audience, and
              // merchants (role `user`) are bounced to "/" before it renders.
              {
                path: "dialing-machine",
                element: <DialingMachinePage />,
              },
              // How the UCC Harvester Works — the Source → Match → Build →
              // Skip-Trace → Activate one-pager. This is the EXPLAINER; the
              // operational console is "ph-ucc" above. Same no-extra-guard
              // treatment as the dialing-machine page: every staff role reads it,
              // merchants (role `user`) are bounced by AdminProtectedRoute.
              {
                path: "ucc-machine-guide",
                element: <UccMachineGuidePage />,
              },
              // Setter Onboarding Guide — the day-one read for a brand-new setter
              // (Chrome + same-session login, both profiles, the dialer, the
              // on-call flow, compliance, troubleshooting). Deliberately NO extra
              // guard: setters carry role `closer`, and AdminProtectedRoute's
              // isStaff check (closer + employee + admin + super_admin) is exactly
              // the audience. Merchants (role `user`) are bounced to "/".
              {
                path: "setter-guide",
                element: <SetterGuidePage />,
              },
              // Call Script — the one setter call script (the outcome-ladder
              // scripts in src/data/setterCallScripts.tsx, the same source the
              // Setter Guide renders; the Easy Financing transcription was retired
              // 2026-12-29), read live on the phone. Same audience + same no-extra-guard treatment
              // as the Setter Guide above: AdminProtectedRoute's isStaff check
              // (closer + employee + admin + super_admin) is exactly the audience;
              // merchants (role `user`) are bounced to "/".
              {
                path: "call-script",
                element: <CallScriptPage />,
              },
              // Cold-email (Instantly) dashboard + strategy (admins + super_admin)
              {
                path: "email",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <EmailPage /> }],
              },
              // Cold email planner — capacity model + warmup tracker (admin+ only;
              // AdminOnlyProtectedRoute excludes role=closer even by direct URL)
              {
                path: "cold-email",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <ColdEmailPlannerPage /> }],
              },
              // Users & roles (super_admin only)
              {
                path: "users",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <UsersPage />,
                  },
                ],
              },
              // Customers (admin+ only; AdminOnlyProtectedRoute excludes role=closer
              // even by direct URL — setters work merchants via the Playbook, not here)
              {
                path: "customers",
                element: <AdminOnlyProtectedRoute />,
                children: [
                  { index: true, element: <CustomersListPage /> },
                  { path: ":id", element: <CustomerDetailPage /> },
                ],
              },
              // Marketing (super_admin only)
              {
                path: "marketing",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <MarketingPage />,
                  },
                  {
                    path: "resources",
                    element: <MarketingResourcesPage />,
                  },
                  {
                    path: "live-transfers",
                    element: <LiveTransferLeadsPage />,
                  },
                  {
                    path: "lead-lists",
                    element: <LeadListsPage />,
                  },
                  {
                    path: "scorecard",
                    element: <VendorScorecardPage />,
                  },
                  {
                    path: ":id",
                    element: <VendorDetailPage />,
                  },
                ],
              },
              // Analytics (super_admin only)
              {
                path: "analytics",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <AnalyticsDashboardPage />,
                  },
                  {
                    path: "realtime",
                    element: <RealTimeDashboardPage />,
                  },
                  {
                    path: "deals",
                    element: <DealAnalyticsPage />,
                  },
                  {
                    path: "closers",
                    element: <CloserPerformancePage />,
                  },
                  {
                    path: "lenders",
                    element: <LenderPerformancePage />,
                  },
                  {
                    path: "markets",
                    element: <MarketPerformancePage />,
                  },
                  {
                    path: "lead-sources",
                    element: <LeadSourceROIPage />,
                  },
                ],
              },
              // Revenue & Commission (super_admin only)
              {
                path: "revenue",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <RevenuePage /> }],
              },
              // Time & Pay — weekly payroll run: hours, rates, cost, mark paid
              // (super_admin only; it exposes every staff member's pay)
              {
                path: "time-pay",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <TimePayPage /> }],
              },
              // Unit Economics — MCA (super_admin only)
              {
                path: "unit-economics",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <UnitEconomicsPage />,
                  },
                ],
              },
              // Unit Economics — VCF (super_admin only)
              {
                path: "unit-economics-vcf",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <UnitEconomicsVCFPage /> }],
              },
              // Closer Comp Plan — admin + super_admin ONLY. It prints the whole
              // split ladder (30% → 35% → 40% company-lead, 65% self-gen) plus
              // the payout calculator, which is exactly what setters must not
              // see. The sidebar already excludes it from a setter's nav; this
              // closes the direct-URL path. Commissioned closers are role
              // 'admin' with a `closers` row, so they still reach it.
              {
                path: "closer-comp",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <CloserCompPage /> }],
              },
              // My Earnings — self-scoped by RLS to the signed-in closer, but
              // admin + super_admin ONLY at the route level. Setters (role
              // 'closer') must never see a commission split or a per-deal cut
              // anywhere in the app, and hiding the nav link is not a guard —
              // the URL was still directly navigable. Commissioned closers are
              // role 'admin' with a `closers` row, so they keep access.
              {
                path: "my-earnings",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <MyEarningsPage /> }],
              },
              // My Profile (all staff) — self-service edit of the signed-in
              // user's own profiles row. RLS ("Users can update own profile")
              // scopes writes to auth.uid(); no extra route guard beyond
              // AdminProtectedRoute's isStaff check.
              {
                path: "my-profile",
                element: <MyProfilePage />,
              },
              // Live Transfer ROI (super_admin only)
              {
                path: "live-transfer-roi",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <LiveTransferROIPage /> }],
              },
              // Pipeline Playbook (admin + super_admin) — onboarding
              {
                path: "pipeline-playbook",
                element: <PipelinePlaybookPage />,
              },
              // Revenue Playbooks (all staff) — the 3 money flows, step by step.
              {
                path: "playbooks",
                element: <PlaybooksPage />,
              },
              // Processor — the whole-pipeline daily workspace for a PROCESSOR (a
              // closer with closers.is_processor) + super-admins. NO extra route
              // guard on purpose: AdminOnlyProtectedRoute would exclude role=closer
              // and thus lock out processors (who ARE closers). The page gates
              // itself on useIsProcessor() OR isSuperAdmin (and every RPC is gated
              // server-side), so a non-processor closer lands on "Not authorized".
              {
                path: "processor",
                element: <ProcessorPage />,
              },
              // PH Setter Playbook — the outbound-setter console (a NEW playbook,
              // separate from the MCA/VCF flows). Admin + super_admin only, so it
              // carries the same AdminOnlyProtectedRoute guard as R&D; admins with
              // a closer row still reach it via the closer lens.
              {
                path: "ph-setters",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <PhSetterPlaybookPage /> }],
              },
              // PH — UCC Harvester — the outbound UCC lead engine dashboard. Same
              // admin-only guard + closer-lens treatment as PH Setters.
              {
                path: "ph-ucc",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <PhUccMachinePage /> }],
              },
              // Lead Machine — purchased-list pipeline (upload CSV → Supabase →
              // filter/tag → push into VibeReach for the dialer). Same admin-only
              // guard + closer-lens treatment as the UCC Harvester it sits beside.
              {
                path: "lead-machine",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <LeadMachinePage /> }],
              },
              // Data Hygiene — build saved audiences (smart lists) from the UCC /
              // purchased / CRM books, then clean them (skip-trace, enrich, phone
              // validation). Same admin-only guard + closer-lens treatment as the
              // Lead Machine it sits beside; pure closers excluded via ADMIN roles.
              {
                path: "data-hygiene",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <DataHygienePage /> }],
              },
              // Setter Performance — the WAVV per-rep scorecard. Owner ruling
              // 2026-08-26: "everybody in the company needs to see this page" — so
              // NO extra guard; AdminProtectedRoute's isStaff check (closer +
              // employee + admin + super_admin) is exactly the audience, merchants
              // (role `user`) are bounced. The wavv_calls RLS was widened to the
              // same staff set (migration 20260826c) so the data actually loads for
              // closers. The Numbers (attribution) tab stays admin/super-only inside
              // the page.
              {
                path: "setter-performance",
                element: <SetterPerformancePage />,
              },
              // Text Messages — the two-way SMS inbox on the shared company line
              // (JMP.chat). SAME AUDIENCE AS SETTER PERFORMANCE: every staff role
              // works this inbox, so no extra guard — AdminProtectedRoute's isStaff
              // check (closer + employee + admin + super_admin) is exactly right,
              // and merchants (role `user`) are bounced. sms_messages RLS is the
              // real gate on the data.
              //
              // The nested "admin" child is the OPS view (bridge health, full log,
              // opt-out audit) and is owner-only — SuperAdminProtectedRoute, so a
              // closer can't reach it even by typing the URL.
              {
                path: "text-messages",
                children: [
                  { index: true, element: <TextMessagesPage /> },
                  {
                    path: "admin",
                    element: <SuperAdminProtectedRoute />,
                    children: [{ index: true, element: <TextMessagesAdminPage /> }],
                  },
                ],
              },
              // Lead Tools management (operational — all staff)
              {
                path: "lead-tools",
                element: <LeadToolsPage />,
              },
              // Lead partners (admins + super_admin): Synergy (primary) at the index,
              // Lead Tycoons at /admin/lead-partner/lead-tycoons — one reusable page.
              {
                path: "lead-partner",
                element: <AdminOnlyProtectedRoute />,
                children: [
                  { index: true, element: <LeadPartnerPage /> },
                  { path: "lead-tycoons", element: <LeadPartnerPage /> }, // partner read from the URL
                ],
              },
              // Business Model Canvas (super_admin only)
              {
                path: "bmc",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <BusinessModelCanvasPage />,
                  },
                ],
              },
              // Renewals — staff, gated per closer by closers.renewals_enabled
              {
                path: "renewals",
                element: <RenewalsProtectedRoute />,
                children: [{ index: true, element: <RenewalsPage /> }],
              },
              // Funder instructions — replies where a funder told us to change HOW
              // WE SUBMIT (a new submissions inbox, a retired one, portal-only,
              // new required docs). Under AdminProtectedRoute, i.e. all staff
              // INCLUDING closers, deliberately: the person who sends
              // submissions is a `closer` (Kristine), there are no `admin`
              // profiles in this project, and a queue the submitter cannot open
              // is the same blind spot one layer out. Resolving is still gated —
              // the RLS write policy is ops-staff only.
              {
                path: "funder-instructions",
                element: <FunderInstructionsPage />,
              },
              // Document review (admin + super_admin)
              {
                path: "documents",
                element: <DocumentReviewPage />,
              },
              // Follow-up sequence tracking (admin + super_admin)
              {
                path: "sequences",
                element: <SequencesPage />,
              },
              // Funder submission guide (admin + super_admin)
              {
                path: "funder-guide",
                element: <FunderGuidePage />,
              },
              // Comms — contact search + email via GHL (all staff)
              {
                path: "comms",
                element: <CommsPage />,
              },
              // Calendar — callbacks, stips promises, SLA windows (all staff;
              // RLS scopes a closer to their own book, admins get Mine/All)
              {
                path: "calendar",
                element: <CalendarPage />,
              },
              // Resources / blog admin (super_admin only)
              {
                path: "resources",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <ResourcesAdminPage /> }],
              },
              // Lead sources (super_admin only)
              {
                path: "lead-sources",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <LeadSourcesPage /> }],
              },
              // Bulk CSV lead import (admin + super_admin / ops)
              {
                path: "lead-import",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <LeadImportPage /> }],
              },
              // Referral partners (admin + super_admin)
              {
                path: "referrals",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <ReferralPartnersPage /> }],
              },
              // Compliance disclosures (super_admin only)
              {
                path: "compliance",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <CompliancePage /> }],
              },
              // GHL sync log (super_admin only)
              {
                path: "sync-log",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <SyncLogPage /> }],
              },
              // Old application links still signable in VibeReach — retirement worklist (admin + super_admin)
              {
                path: "application-links",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <ApplicationLinksPage /> }],
              },
              // System health — live external-API/service monitoring (admin + super_admin)
              {
                path: "system",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <SystemHealthPage /> }],
              },
              // Site Performance — GA4 / Search Console / PostHog / Sentry / Lighthouse /
              // uptime / site checks in one place (admin + super_admin; the
              // site-performance edge function enforces the same audience)
              {
                path: "site-performance",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <SitePerformancePage /> }],
              },
              { path: "keywords", element: <AdminOnlyProtectedRoute />, children: [{ index: true, element: <KeywordsPage /> }] },
              // Plaid control room — credentials, product access, OAuth banks,
              // institution directory (super_admin only; reads the vault via an edge fn)
              {
                path: "plaid",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <PlaidPage /> }],
              },
              // Funder-reply reconciler — associate funder replies with lenders (admin + super_admin)
              {
                path: "funder-contacts",
                element: <AdminOnlyProtectedRoute />,
                children: [{ index: true, element: <FunderContactsPage /> }],
              },
              // Platform config (super_admin only)
              {
                path: "platform-config",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <PlatformConfigPage /> }],
              },
              // AI underwriter tuning knobs (super_admin only)
              {
                path: "underwriting-settings",
                element: <SuperAdminProtectedRoute />,
                children: [{ index: true, element: <UnderwritingSettingsPage /> }],
              },
              // Settings (super_admin only)
              {
                path: "settings",
                element: <SuperAdminProtectedRoute />,
                children: [
                  {
                    index: true,
                    element: <AdminSettingsPage />,
                  },
                  {
                    path: "integrations",
                    element: <IntegrationsPage />,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    path: "*",
    element: <NotFoundPage />,
  },
];
