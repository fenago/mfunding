import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProductFitQuickCheck from "@/components/admin/productFit/ProductFitQuickCheck";
import { normalizePhoneForStorage } from "@/lib/phone";
import useApplicationSignatures from "@/hooks/useApplicationSignatures";
import useIsProcessor from "@/hooks/useIsProcessor";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  MapIcon,
  ArrowRightIcon,
  ChatBubbleLeftRightIcon,
  ClockIcon,
  DocumentCheckIcon,
  ExclamationTriangleIcon,
  TrophyIcon,
  BoltIcon,
  ArrowsRightLeftIcon,
  Squares2X2Icon,
  SparklesIcon,
  ComputerDesktopIcon,
  CheckCircleIcon,
  UserCircleIcon,
  UserIcon,
  UserPlusIcon,
  XMarkIcon,
  LockClosedIcon,
  PencilSquareIcon,
  DocumentArrowUpIcon,
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  ChevronUpIcon,
  ChevronDownIcon,
  MegaphoneIcon,
  PlusIcon,
  EnvelopeIcon,
  PhoneIcon,
  MapPinIcon,
  BuildingOfficeIcon,
  BanknotesIcon,
} from "@heroicons/react/24/outline";
import { PLAYBOOKS, stepsForMode, playbookIdForLeadSource, FALLBACK_PLAYBOOK_ID, coldDialOpener, COLD_DIAL_VARIANT_LABEL, type ColdDialVariant, type Playbook, type PlaybookStep, type StepField } from "../../data/playbooks";
import { sourceMeta, SOURCE_TONE_CLASS, leadSourceOptionsFor } from "../../lib/sourceLabel";
import { MCA_PIPELINE, VCF_PIPELINE, PIPELINES } from "../../data/pipelines";
import PlaybookCapture from "../../components/admin/PlaybookCapture";
import BusinessPicker, { type PlaybookBusiness } from "../../components/admin/BusinessPicker";
import MerchantApplicationModal from "../../components/admin/MerchantApplicationModal";
import FunderPicker from "../../components/admin/FunderPicker";
import FunderResponsesBoard from "../../components/admin/FunderResponsesBoard";
import FunderWorkspace from "../../components/admin/FunderWorkspace";
import FunderAvailabilityChecklist from "../../components/admin/FunderAvailabilityChecklist";
import DocumentChecklist from "../../components/admin/DocumentChecklist";
import AIUnderwritingPanel from "../../components/shared/AIUnderwritingPanel";
import MyDayQueue from "../../components/admin/MyDayQueue";
import CompleteProfileNudge from "../../components/admin/CompleteProfileNudge";
import VendorEmailBanner from "../../components/admin/VendorEmailBanner";
import DealAssistant from "../../components/admin/DealAssistant";
import PipelineFlow from "../../components/shared/PipelineFlow";
import PortalAccessChip from "../../components/admin/PortalAccessChip";
import PortalInviteButton from "../../components/admin/PortalInviteButton";
import { DealDocumentsButton } from "../../components/admin/DealDocumentsModal";
import TextMerchantPanel from "../../components/admin/TextMerchantPanel";
import { SMS_AVAILABLE } from "../../lib/smsAvailability";
import PlaybookTextSend from "../../components/admin/PlaybookTextSend";
import AdHocSendMenu from "../../components/admin/AdHocSendMenu";
import MerchantLinks from "../../components/admin/MerchantLinksMenu";
import { mintAndCopyConnectBankLink } from "../../lib/connectBank";
import { dateTimeET } from "../../utils/time";
import { openGhlUploadViaProxy, readDocsStatus, duplicateContactNote, type GhlDocsStatus } from "../../lib/ghlDocs";
import type { Readable } from "@/lib/readable";
import EmailHealthChip from "../../components/admin/EmailHealthChip";
import EmailMerchantPanel from "../../components/admin/EmailMerchantPanel";
import RequestBankStatements from "../../components/admin/RequestBankStatements";
import CallHistoryPanel from "../../components/admin/CallHistoryPanel";
import LeadGradeChip from "../../components/admin/LeadGradeChip";
import EnrichmentCard from "../../components/admin/EnrichmentCard";
import AppSendButtons from "../../components/admin/AppSendButtons";
import { ApplicationButton, ApplicationDoor, OldSendOptions } from "../../components/admin/application/ApplicationDoor";
import { useApplicationSendMode } from "../../hooks/useApplicationSendMode";
import { OLD_SENDER_RETIRED, sendModeUnreadableLine } from "../../lib/applicationSendMode";
import { readLinkStatus, type StatusRead } from "../../lib/applicationLinkClient";
import { hasLinkEvidence, linkEvidenceFrom, linkReadProvesNoLink, linkReceipt } from "../../lib/applicationLinkEvidence";
import BookAppointmentControl from "../../components/admin/BookAppointmentControl";
import { getDealStats, getAllDeals, getDealById, updateDealStatus, updateCustomerAdditionalEmails, updateCustomerAdditionalPhones, addDealNote, syncDealNoteToGhl, isHumanNoteSubject, CLOSER_NOTE_SUBJECT, listActiveCloserOptions, reassignDealCloser, updateDealProducts, fetchHandoffStates, setHandoffDropFlag, updateExistingPositions, resyncDealPositions, setContactDnd, type CloserOption } from "../../services/dealService";
import { useLeadAlerts } from "../../context/LeadAlertContext";
import { useDealPlaidItem } from "../../hooks/useDealPlaidItem";
import supabase from "../../supabase";
import { mustWrite } from "@/supabase/writes";
import { useSession } from "../../context/SessionContext";
import { hasSignedApplicationOnFile, uploadSignedApplication } from "../../services/signedApplication";
import type { DealWithCustomer, DealStatus, Deal, Market, ProductInterest, ParkedStatus, LostReason } from "../../types/deals";
import { DEAL_STATUS_CONFIG, MARKET_CONFIG, PRODUCT_INTEREST_OPTIONS, isParkedStatus } from "../../types/deals";
import ParkReasonPicker from "../../components/shared/ParkReasonPicker";
import { listCampaigns, campaignLabel, type Campaign } from "../../services/campaignService";
import { expectedCommissionInPlay, COMMISSION_DEFAULTS } from "../../types/commissions";
import { useCloserSplits, type CloserSplits } from "../../hooks/useCloserSplits";
import { useUserProfile } from "../../context/UserProfileContext";
import { CalculatorIcon } from "@heroicons/react/24/outline";
import { isApplicationDoc } from "../../utils/signing";
import {
  useApplicationDocState, resendableCopy, resendLabel, deliveryResultText, CORRECTED_LABEL, fmtSentDay,
  type ApplicationDocCurrent,
} from "../../hooks/useApplicationDocState";
import ApplicationRetireNote from "../../components/admin/ApplicationRetireNote";

// The NEW lead-path playbooks (Synergy imports/email + cold email). Only these
// fold their shared close steps when browsing; the original flows are untouched.
const NEW_LEAD_PLAYBOOKS = new Set(["web-lead", "aged-transfer", "realtime", "cold-email", "cold-dial"]);

const STAGE_LABELS: Record<"mca" | "vcf", Record<string, string>> = {
  mca: Object.fromEntries(MCA_PIPELINE.stages.map((s) => [s.key, s.label])),
  vcf: Object.fromEntries(VCF_PIPELINE.stages.map((s) => [s.key, s.label])),
};

const toneStyles: Record<string, { ring: string; chip: string; label: string; icon: React.ComponentType<{ className?: string }> }> = {
  leak: { ring: "border-red-300 dark:border-red-800", chip: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300", label: "Biggest leak", icon: ExclamationTriangleIcon },
  win: { ring: "border-emerald-300 dark:border-emerald-800", chip: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300", label: "Win", icon: TrophyIcon },
  branch: { ring: "border-amber-300 dark:border-amber-800", chip: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300", label: "Decision point", icon: ArrowsRightLeftIcon },
  speed: { ring: "border-blue-300 dark:border-blue-800", chip: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300", label: "Speed", icon: BoltIcon },
};

const TERMINAL = ["nurture", "declined", "dead"];

// Stage → the deal timestamp column stamped when the deal reached that stage
// (written by updateDealStatus). Lets each step show WHEN it was completed —
// e.g. step 4's "Done · Jul 1, 10:47 PM" is the moment the docs went out.
const STAGE_DONE_AT: Record<string, keyof Deal> = {
  contacted: "contacted_at",
  qualifying: "qualified_at",
  application_sent: "application_sent_at",
  docs_collected: "docs_collected_at",
  bank_statements: "bank_statements_at",
  submitted_to_funder: "submitted_at",
  offer_received: "offer_received_at",
  offer_presented: "offer_presented_at",
  offer_accepted: "offer_accepted_at",
  funded: "funded_at",
};
const GHL_LOCATION = "t7NmVR4WCy927j4Zon4b";
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
// Date-only formatter for UCC filing dates (no time component). Falls back to the
// raw string if it isn't parseable.
const fmtDealDate = (d: string): string => {
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? d : dt.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
};
const pipelineOf = (dealType: string): "mca" | "vcf" => (dealType === "vcf" ? "vcf" : "mca");
const dealName = (d: DealWithCustomer) =>
  d.customer?.business_name ||
  [d.customer?.first_name, d.customer?.last_name].filter(Boolean).join(" ") ||
  d.deal_number ||
  "Lead";

// Single source of truth for the "money in play + where in the pipeline" numbers
// so the green context bar, the sticky money bar, and the momentum toasts all
// show the SAME figures. Company-lead split is the assumed default here.
function dealMoneyStats(deal: DealWithCustomer, pipeline: "mca" | "vcf", splits: CloserSplits) {
  const stages = PIPELINES[pipeline].stages.filter((s) => !TERMINAL.includes(s.key));
  const idx = stages.findIndex((s) => s.key === deal.status);
  const cfg = DEAL_STATUS_CONFIG[deal.status];
  const inPlay = expectedCommissionInPlay(deal.amount_requested, deal.is_renewal);
  const myCut = inPlay * (splits.company_lead_split / 100);
  return { stages, stageCount: stages.length, idx, cfg, inPlay, myCut };
}
const money0 = (n: number) => `$${Math.round(n).toLocaleString()}`;

// supabase.functions.invoke stashes a non-2xx response's JSON body in
// error.context (a Response) — which no caller reads, so the closer sees the
// generic "Edge Function returned a non-2xx status code" instead of the server's
// hand-written message (the 422 no-email block, the 502 "the document was NOT
// sent"). This pulls the server's { error } out of that body (falling back to the
// raw message) and throws it, so the real reason reaches the closer verbatim.
// Call it on any functions.invoke error path: `if (err) await invokeThrow(err)`.
async function invokeThrow(error: unknown): Promise<never> {
  const ctx = (error as { context?: { json?: () => Promise<unknown> } } | null)?.context;
  if (ctx && typeof ctx.json === "function") {
    const body = (await ctx.json().catch(() => null)) as { error?: string } | null;
    if (body?.error) throw new Error(body.error);
  }
  throw new Error((error as { message?: string } | null)?.message ?? "Request failed.");
}

// A setter pastes whatever the dialer shows — "(305) 555-0134", "+1 305-555-0134",
// "13055550134". Phone IDENTITY is the digits, so strip everything else and drop
// the US country code; anything that isn't a 10/11-digit NANP number passes
// through as bare digits (empty = nothing to look up).
function dialDigits(raw: string): string {
  const d = raw.replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

export default function PlaybooksPage() {
  // Live Transfer is the DEFAULT flow — the merchant is on the line the instant
  // the page opens, so it must be pre-selected with zero clicks. Speed > all.
  const [active, setActive] = useState<Playbook>(
    PLAYBOOKS.find((p) => p.id === "live-transfer") ?? PLAYBOOKS[0],
  );
  // Which application process the team is on — the one read the send buttons
  // use. "checking" / "unreadable" are NOT legacy: the old senders stay closed
  // and the step wording is the one application's.
  const pageSendMode = useApplicationSendMode();
  const [deal, setDeal] = useState<DealWithCustomer | null>(null);
  // Does the merchant already hold a live application link? Drives the send
  // dialogs' "Resend application (same link, first sent …)" wording + the
  // "old links still signable" note. Unreadable → today's plain wording.
  const { state: appDocState, refetch: refetchAppDocState } = useApplicationDocState(deal?.id);
  // The flow's step list is an accordion, DEFAULT CLOSED (My Day above stays
  // open). It auto-opens when a deal is loaded — you're here to work it.
  const [flowOpen, setFlowOpen] = useState(false);
  // Flow picker (the grid of flow cards) is an accordion, DEFAULT CLOSED.
  const [pickerOpen, setPickerOpen] = useState(false);
  // ── "+ New Lead" (header button) ──────────────────────────────────────────
  // An inbound caller is ON THE PHONE. One click has to land the closer on the
  // live-transfer intake form with the cursor ready — never "go to the Live
  // Transfer tab first, then switch to + New lead". The counter is the signal
  // PlaybookCapture watches (it re-fires even when we're already on the
  // live-transfer tab, which a boolean couldn't do); captureRef scrolls the
  // form into view past My Day.
  const [newLeadSignal, setNewLeadSignal] = useState(0);
  const captureRef = useRef<HTMLDivElement>(null);
  const [busyStep, setBusyStep] = useState<number | null>(null);
  // Bottom-right status notifications (deal closed, errors). Replaces the native
  // alert() calls this page used to fire.
  // "warn" = it worked, but not completely — the setter must not read it as clean.
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "warn" | "error" } | null>(null);
  const notify = (text: string, tone: "ok" | "warn" | "error" = "ok") => setToast({ text, tone });
  // Bottom-center momentum toast + confetti for a stage advance / funding.
  const [celebrate, setCelebrate] = useState<string | null>(null);
  const [confetti, setConfetti] = useState(false);
  // Promise-free confirm dialog (replaces window.confirm) — the action lives in
  // onConfirm; the dialog closes itself once it resolves.
  const [confirmState, setConfirmState] = useState<
    | {
        title: string;
        body?: string;
        confirmLabel: string;
        /** Set when the move parks the deal: the dialog then demands a reason. */
        parkTarget?: ParkedStatus;
        onConfirm: (lostReason?: LostReason) => void | Promise<void>;
        /** Extra inline control under the body (e.g. "Send corrected version"). */
        extra?: React.ReactNode;
      }
    | null
  >(null);
  // Focus mode: when a deal is loaded, only the active step is expanded. A closer
  // can flip to the old "everything expanded" view; the preference persists.
  const [expandAll, setExpandAll] = useState<boolean>(() => {
    try {
      return localStorage.getItem("playbooks:expandAll") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("playbooks:expandAll", expandAll ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [expandAll]);
  // Sticky money bar visibility — driven by an IntersectionObserver on the green
  // context bar (below).
  const [showSticky, setShowSticky] = useState(false);
  const contextBarRef = useRef<HTMLDivElement>(null);
  // The close-deal modal is lifted to the page so BOTH the top context bar and
  // every playbook step can open the SAME flow. Rendered once at the bottom.
  const [showCloseDeal, setShowCloseDeal] = useState(false);
  // Edit-lead + fill-application modals are lifted to the page so the top context
  // bar AND the "Send the application" step can both open them.
  const [showEditLead, setShowEditLead] = useState(false);
  const [showApplication, setShowApplication] = useState(false);
  // Campaigns — loaded once so the context bar can show the loaded deal's
  // campaign code (or the loud "no campaign" prompt when it's missing).
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  useEffect(() => {
    listCampaigns().then(setCampaigns).catch(() => setCampaigns([]));
  }, []);
  // ── Deep link: open a merchant straight from their contact ────────────────
  // A setter clicks ONE link on the VibeReach (GHL) contact card and lands here
  // with that merchant's deal ALREADY loaded on the right flow tab — no hunting
  // through My Day, no typing. Forms supported:
  //   /admin/playbooks?deal=<dealId>          → load that deal directly
  //   /admin/playbooks?contact=<ghlContactId> → resolve via playbook-open-contact.
  //     THIS is the link written onto the contact (Additional Info → "Revenue
  //     Playbook") by playbook-link-sweep / lead-enrich-ghl — the normal path a
  //     setter takes off the WAVV contact card.
  //   /admin/playbooks?phone=<phone>          → resolve via playbook-open-contact.
  //     The fallback form lead-push-ghl writes for leads pushed BEFORE they had a
  //     GHL contact id: with no id to embed, the phone is the only identifier on
  //     screen. Same fn, same response shape.
  //   Legacy: the retired HotProspector integration force-appended
  //     /v2/location/{loc}/contacts/detail/{id} to the base link, so the contact
  //     id landed in ?x= (or on the path). Kept for back-compat so old links still
  //     resolve — same recovery SendAppPage uses.
  // Runs once PER LINK, then strips the params so a refresh can't re-fire it.
  // Not once per mount: the app-wide new-lead toast navigates here with ?deal=,
  // and a closer already sitting on the playbook doesn't remount — so this has to
  // react to the search string changing, not just to mounting.
  const handledDeepLink = useRef<string | null>(null);
  const navigate = useNavigate();
  const { search: deepLinkSearch } = useLocation();
  const [deepLink, setDeepLink] = useState<{ phase: "loading" | "error"; message?: string } | null>(null);

  // ── One owner → many businesses ───────────────────────────────────────────
  // A person (one GHL contact) can own several businesses; each is its own
  // customer row with its own deal. `bizCtx` is "which contact are we working,
  // and what does he/she own" — it drives the BusinessPicker at the top of the
  // playbook. `key` is the contact identity (GHL id, else phone digits): the
  // list is refetched when the KEY changes, not when the deal changes, so
  // hopping between an owner's businesses costs nothing.
  type BizCtx = {
    key: string;
    ghlContactId: string | null;
    phone: string | null;
    ownerLabel: string;
    businesses: PlaybookBusiness[];
    listState: "idle" | "loading" | "error";
    listError: string | null;
  };
  const [bizCtx, setBizCtx] = useState<BizCtx | null>(null);
  const [bizBusy, setBizBusy] = useState<string | null>(null);
  // customer_id → why the CRM refused that business its own opportunity. The
  // backend returns `opportunity_warning` whenever it created the business but
  // GHL would not mint the opportunity (routine on this location — duplicate
  // opportunities are off). The business IS real and workable here, it just
  // isn't in the CRM pipeline yet, and the setter has to be told that instead
  // of getting a clean "added" toast. Session-local: it's what we learned at
  // add time, and it clears with the workspace.
  const [bizNoOpp, setBizNoOpp] = useState<Record<string, string>>({});

  // Ask the backend for every business behind this contact. Failure is shown on
  // the card (with a retry) — never swallowed into "this owner has one business".
  const loadBusinesses = useCallback(
    async (key: string, ghlContactId: string | null, phone: string | null) => {
      setBizCtx((c) => (c && c.key === key ? { ...c, listState: "loading", listError: null } : c));
      try {
        const body = ghlContactId
          ? { action: "list_businesses", ghl_contact_id: ghlContactId }
          : { action: "list_businesses", phone };
        const { data, error } = await supabase.functions.invoke("playbook-open-contact", { body });
        if (error) await invokeThrow(error);
        const res = data as { businesses?: PlaybookBusiness[]; ghl_contact_id?: string | null; error?: string } | null;
        if (res?.error) throw new Error(res.error);
        const list = Array.isArray(res?.businesses) ? res.businesses : [];
        setBizCtx((c) =>
          c && c.key === key
            ? {
                ...c,
                // Phone path: the list tells us the owner's contact id — hold it
                // so a later "+ Add a business" goes by id, not by number.
                ghlContactId: c.ghlContactId ?? res?.ghl_contact_id ?? null,
                businesses: list.length ? list : c.businesses,
                listState: "idle",
                listError: null,
              }
            : c,
        );
      } catch (e) {
        setBizCtx((c) =>
          c && c.key === key
            ? { ...c, listState: "error", listError: e instanceof Error ? e.message : null }
            : c,
        );
      }
    },
    [],
  );

  // Resolve → load a merchant into the playbook. ONE path for both deep links
  // (?contact= contact id and ?phone=), so they get the same spinner, the same error
  // banner, and the same "lands on the right flow tab" behavior.
  // Never throws — it reports through setDeepLink/notify and returns ok/not-ok.
  async function openMerchant(
    lookup: { dealId?: string; ghlContactId?: string; phone?: string },
  ): Promise<boolean> {
    setDeepLink({ phase: "loading" });
    try {
      let targetDealId = lookup.dealId ?? "";
      if (!targetDealId) {
        const body = lookup.ghlContactId
          ? { ghl_contact_id: lookup.ghlContactId }
          : { phone: lookup.phone };
        const { data, error } = await supabase.functions.invoke("playbook-open-contact", { body });
        if (error) await invokeThrow(error);
        const res = data as {
          ok?: boolean;
          deal_id?: string;
          error?: string;
          multiple_businesses?: boolean;
          businesses?: PlaybookBusiness[];
          ghl_contact_id?: string | null;
        } | null;
        // The owner owns more than one business → DON'T silently land on #1.
        // Show the picker and let the setter choose which one they're working.
        // This response carries NO deal_id, so it has to be handled before the
        // deal_id guard below. The ?phone= path learns the owner's contact id
        // here, which is what a later "+ Add a business" is keyed on.
        if (res?.multiple_businesses && res.businesses?.length) {
          const contactId = lookup.ghlContactId || res.ghl_contact_id || "";
          setBizCtx({
            key: contactId || dialDigits(lookup.phone ?? ""),
            ghlContactId: contactId || null,
            phone: lookup.phone ?? null,
            ownerLabel: lookup.phone || "this contact",
            businesses: res.businesses,
            listState: "idle",
            listError: null,
          });
          setDeal(null);
          window.scrollTo({ top: 0 });
          setDeepLink(null);
          return true;
        }
        if (!res?.ok || !res.deal_id) throw new Error(res?.error || "Couldn't open that merchant.");
        targetDealId = res.deal_id;
      }
      const found = await getDealById(targetDealId);
      if (!found) throw new Error("Couldn't load that merchant's deal — find it in My Day.");
      pickFromQueue(found.deal); // loads the deal AND switches to the right flow tab
      window.scrollTo({ top: 0 });
      setDeepLink(null);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Couldn't open that merchant.";
      setDeepLink({ phase: "error", message: msg });
      notify(msg, "error");
      return false;
    }
  }

  useEffect(() => {
    const sp = new URLSearchParams(deepLinkSearch);
    const dealParam = sp.get("deal")?.trim() ?? "";
    const phoneParam = dialDigits(sp.get("phone") ?? "");
    let contactParam = sp.get("contact")?.trim() ?? "";
    if (!contactParam) {
      const hay = `${sp.get("x") ?? ""} ${window.location.pathname}`;
      contactParam = hay.match(/\/contacts\/detail\/([^/?#\s]+)/)?.[1] ?? "";
    }
    // The normal case — nothing to open. Clearing the guard here is what lets the
    // SAME lead be opened from a toast twice (the URL is stripped in between).
    if (!dealParam && !contactParam && !phoneParam) {
      handledDeepLink.current = null;
      return;
    }
    // Guards React's double-invoke in StrictMode without blocking the next link.
    const key = `${dealParam}|${contactParam}|${phoneParam}`;
    if (handledDeepLink.current === key) return;
    handledDeepLink.current = key;
    void (async () => {
      try {
        await openMerchant(
          dealParam
            ? { dealId: dealParam }
            : contactParam
              ? { ghlContactId: contactParam }
              : { phone: phoneParam },
        );
      } finally {
        // Clean URL: a refresh reopens the playbook, not the deep link. Routed
        // through navigate (not history.replaceState) so react-router's own
        // location clears too — otherwise a second toast for the same deal would
        // look like "no change" and never re-run this effect.
        navigate("/admin/playbooks", { replace: true });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkSearch]);

  // (The visible "open by phone" box was removed — the "Revenue Playbook" link
  // custom field on the VibeReach contact card opens the merchant directly, and
  // the header search covers name/business/phone lookups. The silent ?phone= deep
  // link above remains as a backstop for bookmarklets/automation.)

  const dealCampaign = deal ? campaigns.find((c) => c.id === deal.campaign_id) ?? null : null;

  /* The campaigns list is loaded once at mount, but a deal can carry a campaign
     that list has never seen: dial campaigns are minted from the Lead Machine
     mid-session, and playbook-open-contact STAMPS one onto the deal at the moment
     a setter opens it from the dialer. Without this refetch the header would show
     the loud "No campaign — attach one" prompt over a deal that is, in fact,
     attributed — telling a setter to fix something that isn't broken. Guarded per
     campaign id so a genuinely deleted campaign can't spin a refetch loop. */
  const refetchedCampaigns = useRef(new Set<string>());
  useEffect(() => {
    const id = deal?.campaign_id;
    if (!id || dealCampaign || refetchedCampaigns.current.has(id)) return;
    refetchedCampaigns.current.add(id);
    listCampaigns().then(setCampaigns).catch(() => {});
  }, [deal?.campaign_id, dealCampaign]);
  const { splits, hasCloser, renewalsEnabled, unreadable: splitsUnreadable } = useCloserSplits();
  const { isAdmin, isSuperAdmin, profile, effectiveUserId } = useUserProfile();
  // Renewals are gated per closer: super_admin always, a closer by their flag,
  // anyone without a closer row keeps default access. An UNREADABLE closers row
  // fails CLOSED — `!hasCloser` is the plain-admin allowance and a failed read
  // must not borrow it to widen access. (Mirrors useRenewalsAccess.)
  const canRenew = isSuperAdmin || (splitsUnreadable ? false : (!hasCloser || renewalsEnabled));
  // Setters (role=closer) must never see their own cut or split % in the
  // playbook — only management does. The DEAL's size ("$ in play", funding
  // amount) stays visible to everyone; this hides the personal payout math.
  const showEconomics = isAdmin || isSuperAdmin;

  // Realtime lead alerts. The CORNER stack (new live-transfer / real-time lead,
  // assignment-filtered) is mounted app-wide by AdminLayout — a closer must hear
  // it on any screen, so it deliberately no longer lives here. What stays here is
  // the SPECIAL in-playbook banner: a Synergy vendor email deduping into the deal
  // currently on screen shows the mid-call strip and auto-refreshes the deal.
  // We register that open deal with the shared stream rather than opening a
  // second subscription, which would double every toast and chime.
  const { matchBanner, dismissBanner, setOpenDeal } = useLeadAlerts();
  useEffect(() => {
    setOpenDeal(deal?.id ?? null, refreshDeal);
    return () => setOpenDeal(null);
    // refreshDeal is re-created each render and is held by ref inside the
    // provider, so only the deal id belongs in the dependency list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal?.id, setOpenDeal]);

  // Auto-dismiss the "deal closed" toast. A warning is longer and carries a
  // consequence, so it stays up long enough to actually be read.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === "warn" ? 10000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // Momentum toast (bottom-center) auto-clears; confetti self-removes sooner.
  useEffect(() => {
    if (!celebrate) return;
    const t = setTimeout(() => setCelebrate(null), 3500);
    return () => clearTimeout(t);
  }, [celebrate]);
  useEffect(() => {
    if (!confetti) return;
    const t = setTimeout(() => setConfetti(false), 2500);
    return () => clearTimeout(t);
  }, [confetti]);

  // Only render the renewal picker card for users allowed to work renewals.
  // Tab order: Live Transfer first, then Website — the speed-critical flows lead
  // so a closer never burns a click to reach them. The rest keep array order
  // (V8 sort is stable, so unlisted flows stay in place).
  const PLAYBOOK_TAB_ORDER = ["live-transfer", "website"];
  const visiblePlaybooks = PLAYBOOKS
    .filter((p) => p.id !== "renewal" || canRenew)
    .slice()
    .sort((a, b) => {
      const ai = PLAYBOOK_TAB_ORDER.indexOf(a.id);
      const bi = PLAYBOOK_TAB_ORDER.indexOf(b.id);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });

  // One click from anywhere on this page → a blank live-transfer intake.
  // Deselects the loaded deal (it is NOT deleted — it's still in My Day / the
  // Resume picker, same as the "⇄ Switch lead" button), switches to the Live
  // Transfer flow, and signals the capture card to open on "+ New lead".
  function startNewLead() {
    const lt = visiblePlaybooks.find((p) => p.id === "live-transfer");
    if (lt) setActive(lt);
    setDeal(null);
    setBizCtx(null);
    setPickerOpen(false);
    setNewLeadSignal((n) => n + 1);
  }

  // Bring the capture form into view after it renders (My Day sits above it and
  // can be tall). Two frames: one for the state flush, one for the remount that
  // a playbook switch causes.
  useEffect(() => {
    if (!newLeadSignal) return;
    const t = setTimeout(() => {
      captureRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    return () => clearTimeout(t);
  }, [newLeadSignal]);

  // Live Transfer: the greeting already happens IN the intake capture when the
  // closer creates the lead, so its step is removed from the data entirely — here
  // we just renumber so the guided steps read 1..n starting at Qualify.
  //
  // The step TEXT follows the application process that is live — the same
  // `application_send_mode` the send buttons read. Legacy returns the steps
  // exactly as written; otherwise the one-application wording and its Sign step.
  const modeSteps = stepsForMode(active.steps, pageSendMode);
  const flowSteps =
    active.id === "live-transfer"
      ? modeSteps.map((s, idx) => ({ ...s, n: idx + 1 }))
      : modeSteps;

  // The deal is "live" in this playbook only when its pipeline matches the open tab.
  const dealMatchesPlaybook = !!deal && pipelineOf(deal.deal_type) === active.pipeline;
  const order = PIPELINES[active.pipeline].stages.map((s) => s.key);

  // Auto-open the flow accordion when a deal is loaded (you're here to work it);
  // it defaults closed when just browsing.
  useEffect(() => {
    if (deal) setFlowOpen(true);
  }, [deal?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Show the slim sticky money bar once the green context bar scrolls out of view.
  useEffect(() => {
    const el = contextBarRef.current;
    if (!el || !dealMatchesPlaybook) {
      setShowSticky(false);
      return;
    }
    const obs = new IntersectionObserver(([entry]) => setShowSticky(!entry.isIntersecting), {
      threshold: 0,
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [deal?.id, dealMatchesPlaybook]);

  const currentIdx = deal ? order.indexOf(deal.status) : -1;

  // The step a closer should be working (the one focus mode expands): the FIRST
  // step whose stage comes AFTER the deal's current status — being AT a stage
  // means that stage's step is finished, so the work is the step that ADVANCES
  // the deal. This is NOT simply "current stage + 1": a pipeline stage can have
  // no dedicated step (MCA's docs_collected sits between application_sent and the
  // bank_statements step), so +1 would land on a stageless gap and nothing would
  // expand. If the deal is at/after the final stage, focus the last stage-bearing
  // step. Steps with no stageKey are never auto-focused (they stay teasers).
  const activeStepN: number | null = (() => {
    if (!dealMatchesPlaybook || currentIdx < 0) return null;
    const next = flowSteps.find((s) => s.stageKey && order.indexOf(s.stageKey) > currentIdx);
    if (next) return next.n;
    const staged = flowSteps.filter((s) => s.stageKey);
    if (staged.length) return staged[staged.length - 1].n;
    return flowSteps.length ? flowSteps[flowSteps.length - 1].n : null;
  })();

  async function refreshDeal(id: string) {
    const res = await getDealById(id);
    if (res) setDeal(res.deal);
  }

  // ── Attribution from the closer's ONLY screen ──────────────────────────
  // An unassigned deal pays nobody. Rather than send the closer to another page
  // to fix it, the context bar claims it inline. A closer may ONLY claim an
  // unassigned deal for themselves; handing a deal to a DIFFERENT closer is an
  // admin/super_admin action. (Render-gate — see the RLS note in the report.)
  const canReassignDeal = profile?.role === "admin" || profile?.role === "super_admin";
  const isCloserRole = profile?.role === "closer";
  const [closerOptions, setCloserOptions] = useState<CloserOption[]>([]);

  useEffect(() => {
    if (!canReassignDeal) return;
    listActiveCloserOptions().then(setCloserOptions).catch(() => setCloserOptions([]));
  }, [canReassignDeal]);

  async function assignCloser(dealId: string, closerProfileId: string | null) {
    try {
      await reassignDealCloser(dealId, closerProfileId);
      await refreshDeal(dealId);
      notify(closerProfileId ? "Closer assigned — this deal is attributed." : "Closer cleared.");
    } catch (e) {
      notify(e instanceof Error ? e.message : "Couldn't assign the closer.", "error");
    }
  }

  // The DocumentChecklist persists doc_checklist itself; this just mirrors the
  // change into the loaded deal so FunderAvailabilityChecklist recomputes live.
  function onDocChecklistChange(next: Record<string, boolean>) {
    setDeal((d) => (d ? { ...d, doc_checklist: next } : d));
  }

  // Click a pipeline stage to move the lead there — updates the deal + syncs GHL.
  // FORWARD keeps the existing celebratory flow. BACKWARD (admin/super_admin
  // only, enforced in updateDealStatus) is a pipeline correction: nothing is
  // sent to the merchant (no email, no docs, no notification — doc sends are
  // enrollment-only), stage timestamps are preserved, the GHL opportunity is
  // synced to the earlier stage, and the rewind is written to the activity log.
  function advanceDeal(stageKey: string) {
    if (!deal || stageKey === deal.status) return;
    const label = STAGE_LABELS[active.pipeline][stageKey] ?? stageKey;
    const prevIdx = currentIdx;
    const targetIdx = order.indexOf(stageKey);
    const isBackward = targetIdx !== -1 && prevIdx !== -1 && targetIdx < prevIdx;
    setConfirmState({
      title: isBackward ? `Move ${dealName(deal)} BACK to "${label}"?` : `Move ${dealName(deal)} to "${label}"?`,
      body: isBackward
        ? "This rewinds the pipeline stage. Nothing is sent to the merchant — no email, no docs, no notification. GHL moves to the earlier stage too, and the rewind is logged."
        : "This updates the deal and fires the GoHighLevel automation for that stage.",
      confirmLabel: isBackward ? "Move it back" : "Move the deal",
      parkTarget: isParkedStatus(stageKey as DealStatus) ? (stageKey as ParkedStatus) : undefined,
      onConfirm: async (lostReason?: LostReason) => {
        try {
          if (isParkedStatus(stageKey as DealStatus)) {
            if (!lostReason) return;
            await updateDealStatus(deal.id, stageKey as ParkedStatus, lostReason);
          } else {
            await updateDealStatus(deal.id, stageKey as Exclude<DealStatus, ParkedStatus>);
          }
          await refreshDeal(deal.id);
          if (isBackward) {
            notify(`Moved back to ${label} — nothing was sent to the merchant.`);
          } else {
            celebrateAdvance(stageKey, prevIdx);
          }
        } catch (e) {
          notify(e instanceof Error ? e.message : "Could not move the deal. Please try again.", "error");
        }
      },
    });
  }

  // Fire the momentum toast (+ confetti on funding) for a forward stage move.
  // Shared by the pipeline stepper (advanceDeal) and the step buttons (completeStep).
  function celebrateAdvance(stageKey: string, prevIdx: number) {
    const core = PIPELINES[active.pipeline].stages.filter((s) => !TERMINAL.includes(s.key));
    const newNum = core.findIndex((s) => s.key === stageKey) + 1;
    if (newNum <= 0) return; // terminal / off-pipeline move — no momentum toast
    const prevKey = order[prevIdx];
    const prevNum = prevKey ? core.findIndex((s) => s.key === prevKey) + 1 : 0;
    const label = STAGE_LABELS[active.pipeline][stageKey] ?? stageKey;
    // Cut only for management — a setter gets the same toast without the money.
    const cut = showEconomics && deal ? expectedCommissionInPlay(deal.amount_requested, deal.is_renewal) * (splits.company_lead_split / 100) : 0;
    if (stageKey === "funded") {
      setCelebrate(`FUNDED 🎉${cut > 0 ? ` your cut ≈ ${money0(cut)}` : ""}`);
      setConfetti(true);
      return;
    }
    const from = prevNum > 0 ? `Stage ${prevNum} → ${newNum}` : `Stage ${newNum}`;
    setCelebrate(`${from} · ${label} ✓${cut > 0 ? ` · closer to your ≈ ${money0(cut)}` : ""}`);
  }

  // "Send the ORIGINAL docs" path — no prefill. The merchant gets the blank
  // application + disclosure + upload link and fills it themselves (the way it
  // worked before the in-app fill flow). resend=true re-fires MCA 04 even if the
  // deal is already at Application Sent. Either way the email guard runs server
  // side (push-application-to-ghl blocks + heals an emailless/mismatched contact).
  function sendDocs(resend: boolean) {
    if (!deal) return;
    // Old senders. Only a setting READ as legacy or both may reach them — the
    // buttons are already hidden otherwise; this is for a stale screen.
    if (pageSendMode !== "legacy" && pageSendMode !== "both") {
      notify(pageSendMode === "universal" ? OLD_SENDER_RETIRED : sendModeUnreadableLine(), "error");
      return;
    }
    const copy = resendableCopy(appDocState, "blank");
    const verb = resend ? "Resend the original application + docs (no prefill)" : "Send the application + docs now — the merchant fills it out";
    setConfirmState({
      title: copy ? `${resendLabel(copy)} to ${dealName(deal)}?` : `${verb} to ${dealName(deal)}?`,
      body: copy ? RESEND_SAME_LINK_BODY : "Sending enrolls the merchant in MCA 04 right now, which emails the application to e-sign plus the secure upload link.",
      confirmLabel: copy ? "Resend (same link)" : resend ? "Resend the docs" : "Send the docs",
      onConfirm: () => runBlankSend(resend),
      extra: copy ? (
        <CorrectedSendOption copy={copy} onFire={() => { setConfirmState(null); notify("Sending a corrected copy…", "warn"); void runBlankSend(resend, "corrected"); }} />
      ) : undefined,
    });
  }

  async function runBlankSend(resend: boolean, intent?: "corrected") {
    if (!deal) return;
    const prevIdx = currentIdx;
    try {
      const { data, error } = await supabase.functions.invoke("push-application-to-ghl", {
        body: { dealId: deal.id, blank: true, resend, ...(intent ? { send_intent: intent } : {}) },
      });
      if (error) await invokeThrow(error);
      const res = data as { error?: string; reenrolled?: boolean };
      if (res?.error) throw new Error(res.error);
      // The server's direct enrollment in MCA 04 IS the send (first send and resend
      // alike). The stage move below only records Application Sent — stage moves
      // never send documents. Resend: already at the stage, so don't move it.
      if (!resend) await updateDealStatus(deal.id, "application_sent");
      await refreshDeal(deal.id);
      refetchAppDocState();
      // What the server ACTUALLY did (same document re-sent vs new copy minted).
      const happened = deliveryResultText(data);
      if (resend && res?.reenrolled === false) {
        notify(
          "Contact is ready, but GHL rejected the MCA 04 re-enrollment, so the docs did NOT re-send. Re-send the document manually from GHL → Documents & Contracts (move the old doc to Draft first).",
          "error",
        );
      } else if (happened) {
        notify(`${happened}. The merchant fills it out and e-signs.`);
        if (!resend) celebrateAdvance("application_sent", prevIdx);
      } else if (resend) {
        notify("Original docs re-sent — the merchant will get the application to fill + e-sign.");
      } else {
        notify("Docs sent — the merchant will fill and e-sign.");
        celebrateAdvance("application_sent", prevIdx);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not send the docs.", "error");
    }
  }

  // "Send PARTIAL" (04C) — the fastest path and the default for a normal lead.
  // We push the ~14 values the LEAD already gave us (straight from lead_qual, no
  // application form involved) and the merchant completes the rest — EIN, SSN,
  // addresses, banking — as fillable fields on the document itself, then signs.
  // The closer types NOTHING. Same confirm dialog as the other two paths.
  function sendPartialDocs(resendArg: boolean) {
    if (!deal) return;
    // Old senders. Only a setting READ as legacy or both may reach them — the
    // buttons are already hidden otherwise; this is for a stale screen.
    if (pageSendMode !== "legacy" && pageSendMode !== "both") {
      notify(pageSendMode === "universal" ? OLD_SENDER_RETIRED : sendModeUnreadableLine(), "error");
      return;
    }
    // A deal already at Application Sent means the contact may still be sitting in
    // the 04C workflow — a plain re-enroll silently no-ops there. Treat any send on
    // an already-sent deal as a resend so the server removes + re-enrolls.
    const resend = resendArg || deal.status === "application_sent" || !!deal.application_sent_at;
    const copy = resendableCopy(appDocState, "partial");
    setConfirmState({
      title: copy ? `${resendLabel(copy)} to ${dealName(deal)}?` : `Send the PARTIAL application to ${dealName(deal)}?`,
      body: copy
        ? RESEND_SAME_LINK_BODY
        : "We prefill what the lead already told us (name, business, amounts). The merchant completes the rest — EIN, SSN, address, banking — right on the document, then signs. You type nothing.",
      confirmLabel: copy ? "Resend (same link)" : resend ? "Resend partial" : "Send partial",
      onConfirm: () => runPartialSend(resend),
      extra: copy ? (
        <CorrectedSendOption copy={copy} onFire={() => { setConfirmState(null); notify("Sending a corrected copy…", "warn"); void runPartialSend(resend, "corrected"); }} />
      ) : undefined,
    });
  }

  async function runPartialSend(resend: boolean, intent?: "corrected") {
    if (!deal) return;
    const prevIdx = currentIdx;
    try {
      const { data, error } = await supabase.functions.invoke("push-application-to-ghl", {
        body: { dealId: deal.id, partial: true, resend, ...(intent ? { send_intent: intent } : {}) },
      });
      if (error) await invokeThrow(error);
      const res = data as { error?: string; verification?: string; verified_template?: string | null };
      if (res?.error) throw new Error(res.error);
      if (!resend) await updateDealStatus(deal.id, "application_sent");
      await refreshDeal(deal.id);
      refetchAppDocState();
      const happened = deliveryResultText(data);
      notify(
        happened
          ? `${happened}. The merchant completes the rest and signs.`
          : res?.verification === "confirmed"
          ? `Partial application sent — GHL confirmed "${res.verified_template}". The merchant completes the rest and signs.`
          : "Partial application sent — awaiting GHL confirmation. The merchant completes the rest and signs.",
      );
      if (!resend) celebrateAdvance("application_sent", prevIdx);
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not send the partial application.", "error");
    }
  }

  // Persist a step's structured fields + checklist + note, log it, and advance
  // the stage — everything in one click, without leaving the page.
  async function completeStep(
    step: PlaybookStep,
    values: Record<string, string>,
    note: string,
    outcome: string,
    checked: string[],
    advance = true, // false = "Save note" only: log the touch, DON'T move the stage
  ) {
    if (!deal) return;
    setBusyStep(step.n);
    try {
      const custUpdates: Record<string, unknown> = {};
      const dealUpdates: Record<string, unknown> = {};
      for (const f of step.fields ?? []) {
        const raw = (values[f.key] ?? "").trim();
        if (raw === "") continue;
        const v = f.kind === "number" || f.kind === "money" ? Number(raw) : raw;
        (f.target === "customer" ? custUpdates : dealUpdates)[f.column] = v;
      }
      // Persist the "collected" chips so they stay checked when the closer
      // comes back to this deal (they used to reset after every save).
      if (step.collect?.length) {
        dealUpdates.playbook_checklist = {
          ...(deal.playbook_checklist ?? {}),
          [`${active.id}:${step.n}`]: checked,
        };
      }
      if (Object.keys(custUpdates).length) {
        await mustWrite(
          "Couldn't save merchant fields",
          supabase.from("customers").update(custUpdates).eq("id", deal.customer_id),
        );
      }
      if (Object.keys(dealUpdates).length) {
        await mustWrite("Couldn't save the step", supabase.from("deals").update(dealUpdates).eq("id", deal.id));
      }

      // Log it to the deal's activity feed (the same feed the deal page + the
      // Notes panel show), author-stamped. When the closer typed a freeform note
      // it ALSO mirrors to the GHL contact; a pure field/checklist touch logs
      // locally but doesn't spam GHL with structured captures.
      const parts: string[] = [];
      if (note.trim()) parts.push(note.trim());
      if (checked.length) parts.push(`Collected: ${checked.join(", ")}`);
      const changed = (step.fields ?? [])
        .filter((f) => (values[f.key] ?? "").trim() !== "")
        .map((f) => `${f.label}: ${values[f.key]}`);
      if (changed.length) parts.push(changed.join(" · "));
      if (parts.length) {
        await addDealNote({
          dealId: deal.id,
          customerId: deal.customer_id,
          interactionType: outcome || "note",
          subject: `Playbook · ${step.title}`,
          content: parts.join("\n"),
          syncToGhl: note.trim().length > 0,
        });
      }

      // Advance the stage (forward only) — this also syncs GHL and, on Funded,
      // auto-creates the commission. Skipped for "Save note"-only touches.
      const prevIdx = currentIdx;
      let didAdvance = false;
      if (advance && step.stageKey) {
        const tgt = order.indexOf(step.stageKey);
        // Forward only — and never into a park. The MCA stage list ends with
        // nurture, so "tgt > currentIdx" alone would let a playbook step shelve
        // the merchant as a side effect of advancing them.
        if (tgt > currentIdx && !isParkedStatus(step.stageKey as DealStatus)) {
          await updateDealStatus(deal.id, step.stageKey as Exclude<DealStatus, ParkedStatus>);
          didAdvance = true;
        }
      }

      await refreshDeal(deal.id);
      if (didAdvance && step.stageKey) celebrateAdvance(step.stageKey, prevIdx);

      // ── STEP-vs-REALITY GUARD (Colorful Garden, 2026-07-23): completing the
      // "send the application" step advances the stage even when the actual doc
      // send 502'd seconds earlier — the deal then LOOKS sent with nothing out.
      // The stage move stands (it's a pipeline update), but the closer gets a
      // loud, honest warning when GHL shows no application awaiting signature.
      // Best-effort: a status-check failure must never break step completion.
      if (didAdvance && step.stageKey === "application_sent" && deal.ghl_contact_id) {
        supabase.functions
          // refresh: true — MANDATORY here (the rule for when: see the
          // "adding a caller of ghl-docs-status" note in src/lib/ghlDocs.ts).
          // ghl-docs-status caches the
          // location-wide document list for 60s, and this fires SECONDS after a
          // send. A cached pre-send list has no application in it, so the guard
          // would announce "the send may have failed" about a send that just
          // succeeded — an accusation manufactured out of a stale read. The
          // cache is right for the mount-time readers; it is wrong for a check
          // whose whole job is to observe something that just changed.
          // discover: true — before accusing anyone, look for a DUPLICATE
          // VibeReach contact the application may have landed on. Merchants with
          // two email addresses have several contacts, and the document goes to
          // whichever one the send resolved (see _shared/merchantIdentity.ts).
          .invoke("ghl-docs-status", {
            body: { ghl_contact_id: deal.ghl_contact_id, refresh: true, discover: true },
          })
          .then(({ data, error }) => {
            const state = readDocsStatus(data as GhlDocsStatus, error);
            // UNREADABLE MAY NOT ACCUSE. An empty list we never earned would
            // announce "the send may have failed" about a send that worked —
            // and the obvious response is to send the merchant a second copy.
            if (state.kind === "unreadable") {
              notify(
                `Stage moved to App Sent. Couldn't verify it in VibeReach (${state.why}) — this is NOT a sign the send failed; check VibeReach before re-sending.`,
                "warn",
              );
              return;
            }
            // isApplicationDoc, not a local regex: this decides whether to accuse
            // a closer of a failed send, and a matcher that drifted onto the
            // broker disclosure would call a real send a failure (or miss a real
            // failure by matching the disclosure that IS out).
            const appOut = state.docs.some((d) => isApplicationDoc(d.name ?? ""));
            if (!appOut) {
              notify(
                "⚠️ Stage moved to App Sent, but GHL shows NO application out for signature — the send may have failed. Use Send docs to actually send it." +
                  (state.contactCount > 1
                    ? ` (Searched all ${state.contactCount} VibeReach contacts for this merchant.)`
                    : ""),
                "error",
              );
            }
          })
          .catch(() => { /* chips + Docs-back panel still tell the truth */ });
      }
    } catch (e) {
      console.error("completeStep failed:", e);
      notify(e instanceof Error ? e.message : "Could not save this step. Please try again.", "error");
    } finally {
      setBusyStep(null);
    }
  }

  // Load a deal picked from the "My Day" queue: switch to the playbook tab that
  // matches its pipeline (preferring the Renewal flow for renewal deals when the
  // user may work them), then load the deal into the workspace.
  // Used by BOTH My Day and the ResumePicker so loading a deal ALWAYS lands on
  // the flow matching how the lead arrived (a website lead must never render
  // under the Live Transfer tab's step numbering just because that tab is the
  // default).
  function pickFromQueue(d: DealWithCustomer) {
    const pipe = pipelineOf(d.deal_type);
    // Fallback for an UNMAPPED lead source must be deliberate — NOT "the first
    // tab in the sorted list". (When Live Transfer became the first/default tab,
    // the old first-tab fallback silently rendered unmapped website_apply deals
    // as live transfers.) It also must not be "website": an unknown source is by
    // definition one we can make NO claim about, and the website opener asserts
    // "you just requested working capital" — which is how the whole ucc_list
    // book ended up being read a false script. Cold Dial's opener asks how they
    // came in instead of telling them. See FALLBACK_PLAYBOOK_ID.
    let target =
      (pipe === "mca" ? visiblePlaybooks.find((p) => p.id === FALLBACK_PLAYBOOK_ID) : undefined) ??
      visiblePlaybooks.find((p) => p.pipeline === pipe) ??
      active;
    // Prefer the playbook that matches the deal's lead_source (real-time, web
    // lead, aged transfer, cold outreach/email, live transfer…), so the closer
    // lands on the RIGHT intake for how this lead arrived — not just any MCA tab.
    const bySource = playbookIdForLeadSource(d.lead_source);
    const sourceMatch = bySource && visiblePlaybooks.find((p) => p.id === bySource);
    if (sourceMatch && sourceMatch.pipeline === pipe) target = sourceMatch;
    if (d.is_renewal && canRenew) {
      const renewal = visiblePlaybooks.find((p) => p.id === "renewal");
      if (renewal) target = renewal;
    }
    setActive(target);
    refreshDeal(d.id);
  }

  // Whenever a deal lands in the workspace by ANY path (deep link, My Day, the
  // resume picker, a fresh capture), figure out whose contact it belongs to and
  // pull that owner's business list. Seeded with the loaded deal so the card is
  // never empty while the list is in flight. Keyed on the CONTACT, so switching
  // between an owner's businesses doesn't refetch.
  useEffect(() => {
    if (!deal) return;
    const contactId = deal.ghl_contact_id ?? "";
    const phone = deal.customer?.phone ?? "";
    const key = contactId || dialDigits(phone);
    if (!key || bizCtx?.key === key) return;
    const label =
      [deal.customer?.first_name, deal.customer?.last_name].filter(Boolean).join(" ") ||
      phone ||
      "this contact";
    setBizCtx({
      key,
      ghlContactId: contactId || null,
      phone: phone || null,
      ownerLabel: label,
      businesses: [
        {
          customer_id: deal.customer_id,
          business_name: deal.customer?.business_name ?? null,
          deal_id: deal.id,
          status: deal.status,
          amount_requested: deal.amount_requested,
        },
      ],
      listState: "loading",
      listError: null,
    });
    void loadBusinesses(key, contactId || null, phone || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deal?.id]);

  // Record (or clear) "this business has no GHL opportunity" for one business.
  // Called on every add/open response so a warning that goes away is dropped.
  function noteOppWarning(customerId: string | undefined, warning: string | undefined) {
    if (!customerId) return;
    setBizNoOpp((prev) => {
      const has = customerId in prev;
      if (warning) return { ...prev, [customerId]: warning };
      if (!has) return prev;
      const next = { ...prev };
      delete next[customerId];
      return next;
    });
  }

  // Open one of the owner's businesses — resolve its deal, then load it into the
  // SAME playbook workspace any other deal uses.
  async function openBusiness(customerId: string) {
    setBizBusy(customerId);
    try {
      const { data, error } = await supabase.functions.invoke("playbook-open-contact", {
        body: { action: "open_business", customer_id: customerId },
      });
      if (error) await invokeThrow(error);
      const res = data as {
        deal_id?: string; customer_id?: string; opportunity_warning?: string; error?: string;
      } | null;
      if (res?.error) throw new Error(res.error);
      if (!res?.deal_id) throw new Error("Couldn't open that business — no deal came back.");
      const found = await getDealById(res.deal_id);
      if (!found) throw new Error("Couldn't load that business's deal — find it in My Day.");
      pickFromQueue(found.deal);
      window.scrollTo({ top: 0 });
      // Same honesty as add_business: if opening it couldn't get it a CRM
      // opportunity either, flag the row rather than looking clean.
      noteOppWarning(res.customer_id ?? customerId, res.opportunity_warning);
    } catch (e) {
      notify(e instanceof Error ? e.message : "Couldn't open that business.", "error");
    } finally {
      setBizBusy(null);
    }
  }

  // Add a SECOND (third, fourth…) business for the person already on screen and
  // drop straight into it, so the setter can work/submit it without leaving this
  // page. Throws on failure — BusinessPicker shows the reason inline.
  async function addBusiness(businessName: string) {
    const ctx = bizCtx;
    if (!ctx || (!ctx.ghlContactId && !ctx.phone)) {
      throw new Error("No contact loaded — open the merchant first.");
    }
    const body: Record<string, unknown> = {
      action: "add_business",
      business_name: businessName,
      ...(ctx.ghlContactId ? { ghl_contact_id: ctx.ghlContactId } : { phone: ctx.phone }),
      ...(deal?.lead_source ? { lead_source: deal.lead_source } : {}),
    };
    const { data, error } = await supabase.functions.invoke("playbook-open-contact", { body });
    if (error) await invokeThrow(error);
    const res = data as {
      customer_id?: string; deal_id?: string; opportunity_warning?: string; error?: string;
    } | null;
    if (res?.error) throw new Error(res.error);
    if (!res?.deal_id) throw new Error("The business was created but no deal came back — find it in My Day.");
    const found = await getDealById(res.deal_id);
    if (!found) throw new Error(`${businessName} was added, but its deal wouldn't load — find it in My Day.`);
    pickFromQueue(found.deal);
    window.scrollTo({ top: 0 });
    // The CRM refusing the opportunity is a PARTIAL success, not a success —
    // say so, and keep saying so on the business card. Silence here told the
    // setter the business was fully in the CRM when it wasn't.
    noteOppWarning(res.customer_id, res.opportunity_warning);
    if (res.opportunity_warning) {
      notify(
        `${businessName} added and loaded — but it has NO CRM opportunity yet: ${res.opportunity_warning}. It's tracked here; the CRM opportunity is pending.`,
        "warn",
      );
    } else {
      notify(`${businessName} added — you're working it now.`);
    }
    void loadBusinesses(ctx.key, ctx.ghlContactId, ctx.phone);
  }

  // Clearing the workspace ("⇄ Switch lead", ✕, + New Lead, closing a deal) also
  // drops the owner context — the next lead brings its own.
  function clearWorkspace() {
    setDeal(null);
    setBizCtx(null);
    setBizNoOpp({});
  }

  // Close a deal to a terminal state from the green context bar. updateDealStatus
  // allows terminal moves (backward-lock exempts declined/dead/nurture) and fires
  // the C/D GHL sequences; we then persist the reason/note, log it, and clear the
  // workspace with a confirmation toast.
  async function closeDeal(outcome: DealStatus, reason: string, note: string) {
    if (!deal) return;
    const label = DEAL_STATUS_CONFIG[outcome]?.label ?? outcome;
    const name = dealName(deal);
    try {
      // This dialog has always asked WHY, and wrote the answer to closed_reason —
      // a nine-value vocabulary parallel to lost_reason's fifteen. Rather than
      // ask twice, the answer is mapped onto the coded column the analytics read.
      if (isParkedStatus(outcome)) {
        await updateDealStatus(deal.id, outcome, closeReasonToLostReason(reason));
      } else {
        await updateDealStatus(deal.id, outcome as Exclude<DealStatus, ParkedStatus>);
      }
      await mustWrite(
        "save deal close reason",
        supabase
          .from("deals")
          .update({ closed_reason: reason, closed_note: note.trim() || null })
          .eq("id", deal.id),
      );
      await addDealNote({
        dealId: deal.id,
        customerId: deal.customer_id,
        interactionType: "note",
        subject: `Deal closed · ${label}`,
        content: [`Outcome: ${label}`, `Reason: ${reason.replace(/_/g, " ")}`, note.trim()]
          .filter(Boolean)
          .join("\n"),
      });
      clearWorkspace();
      notify(
        outcome === "nurture"
          ? `${name} moved to Nurture — the re-engage drip will keep working it.`
          : `${name} closed as ${label}.`,
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : "Could not close the deal. Please try again.", "error");
    }
  }

  return (
    <div className="p-6 space-y-6">
      {/* Nudge setters/staff to complete their profile so payroll can pay them */}
      <CompleteProfileNudge />

      {/* Deep-link status — only while resolving ?contact= / ?deal=, or if it failed. */}
      {deepLink && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-sm ${
            deepLink.phase === "loading"
              ? "border-ocean-blue/30 bg-ocean-blue/10 text-ocean-blue"
              : "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300"
          }`}
        >
          {deepLink.phase === "loading" ? (
            <>
              <span className="loading loading-spinner loading-xs" />
              <span className="font-semibold">Opening merchant…</span>
            </>
          ) : (
            <>
              <span className="font-bold">⚠</span>
              <span>{deepLink.message}</span>
              <button
                type="button"
                onClick={() => setDeepLink(null)}
                className="ml-auto text-xs font-semibold underline"
              >
                dismiss
              </button>
            </>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <MapIcon className="w-6 h-6 text-ocean-blue" /> Revenue Playbooks
          </h1>
          {!deal && (
            <p className="text-gray-500 dark:text-gray-400 mt-1">
              Work each deal step-by-step — it saves, logs, advances the stage, and syncs GoHighLevel.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* Someone just called in — start typing immediately. Opens the
              live-transfer intake form in one click, from any flow, deal loaded
              or not. */}
          <button
            type="button"
            onClick={startNewLead}
            title="Someone's on the phone — open a blank live-transfer intake"
            className="shrink-0 inline-flex items-center gap-2 rounded-lg bg-mint-green px-4 py-2.5 text-sm font-bold text-midnight-blue shadow-sm hover:brightness-95 focus:outline-none focus:ring-2 focus:ring-mint-green/50"
          >
            <UserPlusIcon className="w-5 h-5" />
            New Lead
          </button>
          {/* The Pipeline Playbook is the stage-by-stage reference/onboarding map
              (MCA web, MCA live-transfer, VCF) — kept as a companion to this
              action console rather than duplicated here. */}
          <Link
            to="/admin/pipeline-playbook"
            className="shrink-0 inline-flex items-center gap-1.5 text-sm font-medium text-ocean-blue hover:underline whitespace-nowrap"
          >
            Reference: full pipeline guide
            <ArrowRightIcon className="w-4 h-4" />
          </Link>
        </div>
      </div>

      {/* My Day — ranked work queue; a card loads that deal + switches the flow tab */}
      <MyDayQueue onPick={pickFromQueue} />

      {/* Flow selector — accordion, DEFAULT CLOSED. Collapsed it shows the active
          flow; expand to pick a different one. */}
      <button
        type="button"
        onClick={() => setPickerOpen((o) => !o)}
        className="w-full flex items-center gap-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-3 text-left"
      >
        <ArrowRightIcon className={`w-4 h-4 text-gray-400 transition-transform ${pickerOpen ? "rotate-90" : ""}`} />
        <span className="text-xs text-gray-500 dark:text-gray-400">Flow:</span>
        <span className="font-semibold text-gray-900 dark:text-white">{active.name}</span>
        <span className="ml-auto text-xs text-gray-400">{pickerOpen ? "hide" : "change"}</span>
      </button>

      {pickerOpen && (
      <div className="grid gap-4 sm:grid-cols-3">
        {visiblePlaybooks.map((p) => {
          const on = p.id === active.id;
          return (
            <button
              key={p.id}
              onClick={() => { setActive(p); setPickerOpen(false); }}
              className={`text-left rounded-xl border p-4 transition-shadow ${
                on
                  ? "border-ocean-blue ring-2 ring-ocean-blue/30 bg-white dark:bg-gray-800"
                  : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:shadow-md"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-gray-900 dark:text-white">{p.name}</span>
                <span className={`text-[10px] uppercase px-2 py-0.5 rounded-full ${p.pipeline === "vcf" ? "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300" : "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"}`}>
                  {p.pipeline.toUpperCase()}
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{p.tagline}</p>
              <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 mt-2">{p.revenue}</p>
            </button>
          );
        })}
      </div>
      )}

      {/* My commission calculator — management only (it reveals the split math) */}
      {showEconomics && <CommissionCalculator splits={splits} hasCloser={hasCloser} canRenew={canRenew} splitsUnreadable={splitsUnreadable} />}

      {/* Steps */}
      <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5">
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-4">
          <span className="font-semibold text-gray-700 dark:text-gray-200">{active.name}</span>
          <ArrowRightIcon className="w-4 h-4" />
          <span>{active.entry}</span>
        </div>

        {/* One owner → many businesses. Sits ABOVE the deal so the setter picks
            which business they're working instead of silently landing on #1 —
            and can add a new one for the same person right here. */}
        {bizCtx && bizCtx.businesses.length > 0 && (
          <BusinessPicker
            businesses={bizCtx.businesses}
            activeCustomerId={deal?.customer_id ?? null}
            ownerLabel={bizCtx.ownerLabel}
            listState={bizCtx.listState}
            listError={bizCtx.listError}
            onRetryList={() => void loadBusinesses(bizCtx.key, bizCtx.ghlContactId, bizCtx.phone)}
            onOpen={(customerId) => void openBusiness(customerId)}
            onAdd={addBusiness}
            busyCustomerId={bizBusy}
            noOpportunity={bizNoOpp}
          />
        )}

        {/* Who you're working — capture a new lead, load one, or the pinned context */}
        {dealMatchesPlaybook && deal ? (<>
          {/* Floating escape hatch — deep in the steps there was no way to switch
              leads without a page refresh (the ✕ lives in the non-sticky context
              bar at the top). Fixed bottom-right: jump to top, or clear the deal
              and land back on the picker. z-40 so modals (z-50) stay above. */}
          <div className="fixed bottom-6 right-6 z-40 flex flex-col items-end gap-2">
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
              title="Scroll to the top"
              className="rounded-full shadow-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              ↑ Top
            </button>
            <button
              type="button"
              onClick={() => { clearWorkspace(); window.scrollTo({ top: 0, behavior: "smooth" }); }}
              title="Clear this lead and pick another"
              className="rounded-full shadow-lg bg-ocean-blue px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
            >
              ⇄ Switch lead
            </button>
          </div>
          {/* SPECIAL: the vendor email for the deal on screen just landed + merged.
              Shown only for the deal currently loaded (the hook gates on openDealId,
              and we double-check the id in case the closer switched deals mid-fire). */}
          {matchBanner && matchBanner.dealId === deal.id && (
            <VendorEmailBanner banner={matchBanner} onDismiss={dismissBanner} />
          )}
          {showSticky && <StickyMoneyBar deal={deal} pipeline={active.pipeline} splits={splits} campaign={dealCampaign} showEconomics={showEconomics} />}
          <div ref={contextBarRef}>
            <DealContextBar
              deal={deal}
              pipeline={active.pipeline}
              campaign={dealCampaign}
              onClear={clearWorkspace}
              onAdvance={advanceDeal}
              onRefresh={() => refreshDeal(deal.id)}
              openCloseDeal={() => setShowCloseDeal(true)}
              openEditLead={() => setShowEditLead(true)}
              splits={splits}
              hasCloser={hasCloser}
              splitsUnreadable={splitsUnreadable}
              showEconomics={showEconomics}
              canReassign={canReassignDeal}
              closerOptions={closerOptions}
              canClaim={isCloserRole && !!effectiveUserId}
              onAssignCloser={(profileId) => assignCloser(deal.id, profileId)}
              myProfileId={effectiveUserId}
              onSendPartial={() => sendPartialDocs(false)}
              onSendDocs={() => sendDocs(false)}
              onFillApplication={() => setShowApplication(true)}
              onNotify={notify}
            />
            <ApplicationRetireNote state={appDocState} className="mt-1.5" />
          </div>
          {/* PRODUCT FIT — inline on the closer's only screen: type what the merchant
              says, see the line that fits and the reality check on the ask, Save
              writes the stated facts back onto this deal. Collapsed by default. */}
          <div className="mt-3">
            <ProductFitQuickCheck deal={deal} onSaved={() => refreshDeal(deal.id)} />
          </div>
          {/* Opening script — auto-selected from the merchant's lead type (Aged /
              UCC / Trigger) so a setter reads the right cold-dial pitch the moment
              the merchant answers. Renders only for cold-dial list leads; inbound /
              live-transfer deals keep their own scripted step 1. */}
          <OpeningScriptCard deal={deal} />
          {/* Deal-desk AI — scoped to THIS deal. The closer is often on the phone
              with a funder who's asking for things; this answers instantly from
              the deal's full record (stips, funders + what they said, pipeline). */}
          <DealAssistant dealId={deal.id} merchantLabel={deal.customer?.business_name || deal.deal_number} />
          {deal.merchant_reply_at && Date.now() - Date.parse(deal.merchant_reply_at) < 3 * 24 * 60 * 60 * 1000 && (
            <div className="mt-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 text-[12px] text-emerald-800 dark:text-emerald-200 flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">💬 Merchant replied {(() => { const m = Math.round((Date.now() - Date.parse(deal.merchant_reply_at!)) / 60000); return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; })()}</span>
              {deal.merchant_reply_summary && <span>— {deal.merchant_reply_summary}</span>}
              <Link to="/admin/comms" className="underline font-medium ml-auto">read the thread in Comms →</Link>
            </div>
          )}
        </>) : (
          <div className="mb-6 space-y-3">
            {deal && !dealMatchesPlaybook && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-sm text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3">
                <span>
                  You're working <b>{dealName(deal)}</b> (a {pipelineOf(deal.deal_type).toUpperCase()} deal) — switch to
                  the {pipelineOf(deal.deal_type).toUpperCase()} playbook to log against it.
                </span>
                <button onClick={clearWorkspace} className="shrink-0 underline">Clear</button>
              </div>
            )}
            <div ref={captureRef} className="scroll-mt-4">
              <PlaybookCapture
                key={active.id}
                playbook={active}
                onCreated={(d: Deal) => refreshDeal(d.id)}
                newLeadSignal={newLeadSignal}
              />
            </div>
            <ResumePicker pipeline={active.pipeline} onPick={pickFromQueue} />
          </div>
        )}

        {/* Grounding note (reference) — onboarding text, so it only shows while
            browsing. Once a deal is loaded the closer is working, not reading. */}
        {!deal && (
          <div className="mb-6 rounded-xl border border-ocean-blue/30 bg-ocean-blue/5 dark:bg-ocean-blue/10 p-4">
            <div className="flex items-center gap-2">
              <ComputerDesktopIcon className="w-5 h-5 text-ocean-blue" />
              <span className="text-sm font-semibold text-gray-900 dark:text-white">{active.workFrom.screen}</span>
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-300 mt-2">{active.workFrom.appNote}</p>
          </div>
        )}

        {/* The step-by-step flow is an accordion — DEFAULT CLOSED so the page
            leads with My Day + the flow picker; expand (or load a deal) to work. */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFlowOpen((o) => !o)}
            className="flex-1 flex items-center gap-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 px-4 py-3 text-left"
          >
            <ArrowRightIcon className={`w-4 h-4 text-gray-400 transition-transform ${flowOpen ? "rotate-90" : ""}`} />
            <span className="font-semibold text-gray-900 dark:text-white">
              {flowOpen ? "Hide" : "View"} the {active.name} flow
            </span>
            <span className="text-xs text-gray-400">{flowSteps.length} steps</span>
          </button>
          {/* Focus mode shows only the live step; a closer can flip to the old
              "everything expanded" view. Only relevant while working a deal. */}
          {dealMatchesPlaybook && flowOpen && (
            <button
              type="button"
              onClick={() => setExpandAll((v) => !v)}
              title={expandAll ? "Focus on just the current step" : "Show every step expanded"}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-3 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
            >
              {expandAll ? "Focus mode" : "Expand all"}
            </button>
          )}
        </div>

        {flowOpen && (
        <ol className="relative space-y-4 mt-4">
          {flowSteps.map((s, i) => {
            const stageIdx = s.stageKey ? order.indexOf(s.stageKey) : -1;
            const done = dealMatchesPlaybook && stageIdx >= 0 && stageIdx <= currentIdx;
            // The active step = the next actionable one (computed above), so the
            // "You're here" highlight and focus-mode expansion land on the step
            // that advances the deal — not on a stageless gap after the current one.
            const current = dealMatchesPlaybook && s.n === activeStepN;
            return (
              <StepCard
                key={s.n}
                step={s}
                last={i === flowSteps.length - 1}
                stageLabel={s.stageKey ? STAGE_LABELS[active.pipeline][s.stageKey] : undefined}
                stageNum={s.stageKey ? order.indexOf(s.stageKey) + 1 : undefined}
                interactive={dealMatchesPlaybook}
                focus={dealMatchesPlaybook && !expandAll}
                deal={dealMatchesPlaybook ? deal : null}
                checklistKey={`${active.id}:${s.n}`}
                done={done}
                current={current}
                foldCloseOnBrowse={NEW_LEAD_PLAYBOOKS.has(active.id)}
                busy={busyStep === s.n}
                onComplete={completeStep}
                onDocChecklistChange={onDocChecklistChange}
                onCloseDeal={() => setShowCloseDeal(true)}
                onFillApplication={() => setShowApplication(true)}
                onSendDocs={sendDocs}
                onSendPartial={sendPartialDocs}
              />
            );
          })}
        </ol>
        )}
      </div>

      {/* Live funnel */}
      <FunnelBoard />

      {/* Shared close-deal modal — opened from the top context bar OR from any
          playbook step. Single instance, single close flow. */}
      {showCloseDeal && deal && (
        <CloseDealModal
          dealName={dealName(deal)}
          onCancel={() => setShowCloseDeal(false)}
          onConfirm={async (outcome, reason, note) => {
            await closeDeal(outcome, reason, note);
            setShowCloseDeal(false);
          }}
        />
      )}

      {/* Edit lead info — a LIGHTWEIGHT modal that edits exactly the intake fields
          (name / business / email / cell), mirroring the live-transfer capture.
          NOT the heavy CustomerEditModal: closers just need to fix or add the same
          fields they'd type when starting a lead. Refreshes the deal on save. */}
      {showEditLead && deal && (
        <LeadQuickEditModal
          deal={deal}
          onClose={() => setShowEditLead(false)}
          onSaved={() => { setShowEditLead(false); refreshDeal(deal.id); }}
        />
      )}

      {/* Fill the MCA application in-app (pre-filled from the customer + deal),
          then send it to the merchant to e-sign — replaces the old "open the GHL
          contact" busywork on the Send-the-application step. */}
      {showApplication && deal && (
        <ApplicationDoor
          dealId={deal.id}
          onClose={() => setShowApplication(false)}
          onSent={() => { setShowApplication(false); refreshDeal(deal.id); }}
          onSaved={() => refreshDeal(deal.id)}
          legacy={
        <MerchantApplicationModal
          deal={deal}
          onClose={() => setShowApplication(false)}
          onSent={() => { setShowApplication(false); refreshDeal(deal.id); }}
          /* A saved application can change the ASK (deals.amount_requested) — re-read
             the deal WITHOUT closing the modal so the header behind it stops showing
             the old number the moment the closer saves the new one. */
          onSaved={() => refreshDeal(deal.id)}
        />
          }
        />
      )}

      {/* Status toast (deal closed, errors) — bottom-right */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 max-w-sm rounded-lg bg-gray-900 dark:bg-gray-700 text-white shadow-xl px-4 py-3 flex items-start gap-3">
          {toast.tone === "error" ? (
            <ExclamationTriangleIcon className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          ) : toast.tone === "warn" ? (
            <ExclamationTriangleIcon className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          )}
          <p className="text-sm">{toast.text}</p>
          <button onClick={() => setToast(null)} className="shrink-0 text-gray-400 hover:text-white">
            <XMarkIcon className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Momentum toast — bottom-center, celebrates a stage advance / funding */}
      {celebrate && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-full bg-emerald-600 text-white shadow-2xl px-5 py-2.5 text-sm font-semibold flex items-center gap-2">
          {celebrate}
        </div>
      )}

      {/* Confetti burst on funding — no dependency, self-removes */}
      {confetti && <Confetti />}

      {/* The realtime new-lead alert stack is mounted app-wide in AdminLayout —
          it must fire on every screen, not only here. */}

      {/* Confirm dialog — replaces window.confirm for stage moves / doc sends */}
      {confirmState && (
        confirmState.parkTarget ? (
          // Parking asks WHY instead of just "are you sure". The confirmation
          // and the reason are the same decision, so they are the same step.
          <ConfirmDialog
            title={confirmState.title}
            body={confirmState.body}
            confirmLabel={confirmState.confirmLabel}
            onCancel={() => setConfirmState(null)}
            onConfirm={() => {}}
            hideConfirm
          >
            <ParkReasonPicker
              label="Why is this being shelved?"
              confirmLabel={confirmState.confirmLabel}
              onCancel={() => setConfirmState(null)}
              onConfirm={(reason) => {
                void (async () => {
                  await confirmState.onConfirm(reason);
                  setConfirmState(null);
                })();
              }}
            />
          </ConfirmDialog>
        ) : (
          <ConfirmDialog
            title={confirmState.title}
            body={confirmState.body}
            confirmLabel={confirmState.confirmLabel}
            onCancel={() => setConfirmState(null)}
            onConfirm={async () => {
              await confirmState.onConfirm();
              setConfirmState(null);
            }}
          >
            {confirmState.extra}
          </ConfirmDialog>
        )
      )}
    </div>
  );
}

// ───────────────────────── Confetti + momentum ─────────────────────────
// ~36 absolutely-positioned pieces animated by an inline keyframe — no library.
// The parent unmounts it after ~2.5s.
function Confetti() {
  const pieces = useMemo(() => {
    const colors = ["#059669", "#0ea5e9", "#f59e0b", "#ef4444", "#8b5cf6", "#10b981"];
    return Array.from({ length: 36 }, (_, i) => ({
      left: Math.random() * 100,
      delay: Math.random() * 0.35,
      dur: 1.8 + Math.random() * 0.9,
      rot: Math.random() * 360,
      bg: colors[i % colors.length],
      w: 6 + Math.round(Math.random() * 6),
    }));
  }, []);
  return (
    <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden">
      <style>{`@keyframes confetti-fall{0%{transform:translateY(-12vh) rotate(0);opacity:1}100%{transform:translateY(112vh) rotate(720deg);opacity:.9}}`}</style>
      {pieces.map((p, i) => (
        <span
          key={i}
          style={{
            position: "absolute",
            top: 0,
            left: `${p.left}%`,
            width: p.w,
            height: p.w * 1.6,
            background: p.bg,
            borderRadius: 1,
            transform: `rotate(${p.rot}deg)`,
            animation: `confetti-fall ${p.dur}s ${p.delay}s ease-in forwards`,
          }}
        />
      ))}
    </div>
  );
}

// ───────────────────────── Sticky money bar ─────────────────────────
// Appears when the green context bar scrolls out of view — keeps the deal name,
// where it is in the pipeline, and (for management only) the cut in front of
// them. Sticks to the top of the content scroll area; z below modals (z-50) and
// floating buttons. showEconomics comes from the parent — never derived here.
function StickyMoneyBar({ deal, pipeline, splits, campaign, showEconomics }: { deal: DealWithCustomer; pipeline: "mca" | "vcf"; splits: CloserSplits; campaign: Campaign | null; showEconomics: boolean }) {
  const { idx, stageCount, cfg, myCut } = dealMoneyStats(deal, pipeline, splits);
  return (
    <div className="sticky top-0 z-30 -mx-5 mb-4 flex items-center gap-2 border-b border-emerald-300 dark:border-emerald-800 bg-emerald-50/95 dark:bg-emerald-900/40 px-5 py-2 backdrop-blur">
      <span className="truncate text-sm font-semibold text-gray-900 dark:text-white">{dealName(deal)}</span>
      {/* Tiny attribution marker — mirrors the context-bar chip so a scrolled
          closer still sees when a deal is untracked. */}
      {campaign ? (
        <span className="shrink-0 text-[11px] font-medium text-gray-500 dark:text-gray-400" title={campaign.name}>
          · {campaignLabel(campaign)}
        </span>
      ) : (
        <span className="shrink-0 text-[11px] font-semibold text-amber-700 dark:text-amber-300" title="No campaign attached — this deal isn't tracked">
          · ⚠ no campaign
        </span>
      )}
      {idx >= 0 && (
        <span className="shrink-0 text-xs text-gray-600 dark:text-gray-300">
          · Stage {idx + 1} of {stageCount} — {cfg?.label ?? deal.status}
        </span>
      )}
      {showEconomics && myCut > 0 && (
        <span className="shrink-0 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          · your cut ≈ {money0(myCut)}
        </span>
      )}
      <button
        type="button"
        onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        title="Jump to the top"
        className="ml-auto shrink-0 rounded-md border border-emerald-300 dark:border-emerald-700 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-white dark:hover:bg-gray-800"
      >
        ▲
      </button>
    </div>
  );
}

// ───────────────────────── Confirm dialog ─────────────────────────
// The send dialogs' body when the merchant already holds a live copy of the
// template being sent — says what the default button actually does.
const RESEND_SAME_LINK_BODY =
  "No new document — GHL re-emails the one they already have, so they keep exactly one live link. " +
  "If the application data changed since it went out, a new copy goes out instead and the old link is queued to retire.";

// The explicit "mint a new copy" secondary inside a send dialog. Inline
// two-step (first tap arms, second fires; disarms after 5s) — no popups.
function CorrectedSendOption({ copy, onFire }: { copy: ApplicationDocCurrent; onFire: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2">
      <button
        type="button"
        onClick={() => { if (armed) { setArmed(false); onFire(); } else setArmed(true); }}
        className={`text-left text-xs font-semibold hover:underline ${armed ? "text-amber-700 dark:text-amber-300" : "text-ocean-blue"}`}
        title="Mints a NEW copy with the current data. The old link is queued to retire (someone moves it to draft in VibeReach)."
      >
        {armed ? "⚠️ Tap again — send a new copy, the old link retires →" : `✎ ${CORRECTED_LABEL}`}
      </button>
      <p className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">
        Use this only if something on the application was wrong. The copy sent{" "}
        {fmtSentDay(copy.first_sent_at) ? <b>{fmtSentDay(copy.first_sent_at)}</b> : "earlier"}{" "}
        gets queued to retire.
      </p>
    </div>
  );
}

function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onCancel,
  onConfirm,
  hideConfirm = false,
  children,
}: {
  title: string;
  body?: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  /** The caller supplies its own confirm control (e.g. the park reason picker,
   *  where the reason IS the confirmation and a bare "Yes" would skip it). */
  hideConfirm?: boolean;
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCancel}>
      <div
        className="w-full max-w-sm rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-bold text-gray-900 dark:text-white">{title}</h3>
        {body && <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{body}</p>}
        {children && <div className="mt-4">{children}</div>}
        <div className={`mt-5 flex items-center justify-end gap-2${hideConfirm ? " hidden" : ""}`}>
          <button
            onClick={onCancel}
            disabled={busy}
            className="text-sm px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
            disabled={busy}
            className="text-sm font-semibold px-4 py-2 rounded-lg bg-ocean-blue text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────── Docs back from the merchant ─────────────────────
// Live e-sign + upload status pulled from GHL (ghl-docs-status function):
// what's signed (with view links + timestamps) and what files they uploaded.
type GhlDoc = { name: string; status: string; signed: boolean; updatedAt: string | null; url: string | null };
type DocGroup = { key: string; latest: GhlDoc; older: GhlDoc[]; count: number };

// GHL re-sends the same document when a closer edits/re-issues it (e.g. fields
// were filled in late), so the raw list can carry several copies of the same
// doc — some stale, some signed. Collapse copies of the SAME document into one
// group so the closer sees a single, unambiguous "latest" status instead of a
// flat pile with no hierarchy.
const normalizeDocName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
const docTs = (d: GhlDoc) => (d.updatedAt ? new Date(d.updatedAt).getTime() : 0);
function groupDocs(docs: GhlDoc[]): DocGroup[] {
  const map = new Map<string, GhlDoc[]>(); // insertion order = first-appearance order (stable)
  for (const d of docs) {
    const key = normalizeDocName(d.name);
    (map.get(key) ?? map.set(key, []).get(key)!).push(d);
  }
  return [...map.entries()].map(([key, arr]) => {
    const sorted = [...arr].sort((a, b) => docTs(b) - docTs(a)); // newest first
    return { key, latest: sorted[0], older: sorted.slice(1), count: sorted.length };
  });
}

const ghlDocsUrl = `https://app.vibereach.io/v2/location/${GHL_LOCATION}/payments/proposals-estimates`;

// One document group: the latest copy up top, older copies collapsed underneath.
// The loud case is an amber warning — the newest copy is unsigned but an older
// copy WAS signed, so it's ambiguous whether anything still needs a signature.
function DocGroupRow({ group }: { group: DocGroup }) {
  const [open, setOpen] = useState(false);
  const { latest, older, count } = group;
  const olderSigned = older.some((o) => o.signed);
  const warn = !latest.signed && olderSigned; // newest unsigned, an older one signed
  return (
    <div className="text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span>{latest.signed ? "✅" : warn ? "⚠️" : "⏳"}</span>
        <span className="font-medium text-gray-800 dark:text-gray-100">{latest.name}</span>
        {count > 1 && (
          <span className="rounded bg-gray-100 dark:bg-gray-700 px-1.5 py-0.5 text-[10px] text-gray-500 dark:text-gray-300">
            sent {count}×
          </span>
        )}
        <span className={latest.signed ? "text-emerald-600 font-semibold" : warn ? "text-amber-700 font-semibold" : "text-amber-600"}>
          {latest.signed ? "Signed" : latest.status}
        </span>
        {latest.updatedAt && <span className="text-gray-400">· {fmtWhen(latest.updatedAt)}</span>}
        {/* The doc's own link is the SIGNER's (permission-bound to the merchant) —
            staff view the signed copy in the GHL dashboard instead. */}
        <a
          href={ghlDocsUrl}
          target="_blank" rel="noreferrer" className="text-ocean-blue hover:underline"
          title={latest.signed ? "Opens GHL → Documents & Contracts → Completed tab" : "Opens GHL → Documents & Contracts"}
        >
          View in GHL{latest.signed ? " (Completed tab)" : ""} ↗
        </a>
      </div>
      {warn && (
        <div className="mt-1 flex items-start gap-1.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
          <span>⚠</span>
          <span>Newest copy is unsigned — the merchant signed an older version. Confirm which copy is valid before advancing.</span>
        </div>
      )}
      {older.length > 0 && (
        <div className="mt-1 ml-6">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="text-[11px] text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:underline"
          >
            {open ? "Hide earlier copies ▲" : `${older.length} earlier ${older.length === 1 ? "copy" : "copies"} ▼`}
          </button>
          {open && (
            <div className="mt-1 space-y-1 border-l-2 border-gray-200 dark:border-gray-700 pl-2">
              {older.map((o, i) => (
                <div key={i} className="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-400">
                  <span className="rounded bg-gray-100 dark:bg-gray-700 px-1 py-0.5 text-[9px] uppercase tracking-wide text-gray-500 dark:text-gray-400">
                    Superseded
                  </span>
                  <span>{o.signed ? "Signed" : o.status}</span>
                  {o.updatedAt && <span>· {fmtWhen(o.updatedAt)}</span>}
                  <a href={ghlDocsUrl} target="_blank" rel="noreferrer" className="text-ocean-blue/70 hover:underline">
                    View in GHL ↗
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Step 5's UNMISSABLE step: the merchant e-signs the application in GHL, but that
// signed PDF lives ONLY in GHL and the API can't fetch it — so a human must
// download it and re-upload it here, or submit-to-funders HARD-BLOCKS the fan-out
// (funder emails attach docs from OUR storage, not GHL). Loud amber until it's on
// file; flips green once it is. Renders directly under the application doc's row.
function SignedAppActionBanner({ customerId, attached, onUploaded }: { customerId: string; attached: Readable<boolean>; onUploaded: () => void }) {
  const { session } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function doUpload() {
    if (!file) return;
    setBusy(true);
    setErr(null);
    try {
      await uploadSignedApplication({ file, customerId, uploadedBy: session?.user?.id });
      setFile(null);
      onUploaded();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  // THREE states, never two. "We couldn't check" is not "he didn't do it" —
  // rendering the amber BLOCKED banner off a failed read accuses the closer of
  // skipping a step and sends them into GHL to re-download a file that is
  // already attached. Loud, not quiet: the reader is told the check failed.
  if (attached.kind === "unreadable") {
    return (
      <div className="mt-1.5 ml-6 rounded-md border-2 border-slate-400 dark:border-slate-500 bg-slate-100 dark:bg-slate-800/60 px-3 py-2.5 text-[12px] text-slate-800 dark:text-slate-200">
        <p className="font-semibold flex items-start gap-1.5">
          <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
          Couldn't check whether the signed application is attached — {attached.why}
        </p>
        <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
          This is <span className="font-semibold">not</span> "it's missing". Reload before you go re-download it from GHL.
          If it really isn't attached, submissions will still be blocked at send time.
        </p>
      </div>
    );
  }

  if (attached.kind === "loading") {
    return (
      <div className="mt-1.5 ml-6 px-3 py-2 text-[12px] text-slate-500 dark:text-slate-400">
        Checking whether the signed application is attached…
      </div>
    );
  }

  if (attached.value) {
    return (
      <div className="mt-1.5 ml-6 flex items-center gap-1.5 rounded-md border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 text-[12px] font-medium text-emerald-800 dark:text-emerald-200">
        <CheckCircleIcon className="w-4 h-4 shrink-0" />
        Signed application attached — it now goes out with every funder submission.
      </div>
    );
  }

  return (
    <div className="mt-1.5 ml-6 rounded-md border-2 border-amber-400 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/25 px-3 py-2.5 space-y-2">
      <p className="text-[12px] font-semibold text-amber-900 dark:text-amber-200 flex items-start gap-1.5">
        <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
        Signed application is in GHL but NOT attached in the system — funder submissions are BLOCKED until it's uploaded.
      </p>
      <ol className="list-decimal pl-5 text-[11px] text-amber-800 dark:text-amber-300 space-y-0.5">
        <li>Open in GHL → Completed</li>
        <li>Download the signed PDF</li>
        <li>Upload it here</li>
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={ghlDocsUrl}
          target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded border border-ocean-blue/50 text-ocean-blue hover:bg-ocean-blue/5"
        >
          Open in GHL (Completed tab) <ArrowTopRightOnSquareIcon className="w-3 h-3" />
        </a>
        <input
          type="file"
          accept="application/pdf"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }}
          className="text-[11px] text-gray-600 dark:text-gray-300 file:mr-2 file:rounded file:border-0 file:bg-ocean-blue/10 file:px-2 file:py-1 file:text-ocean-blue"
        />
        <button
          type="button"
          disabled={!file || busy}
          onClick={doUpload}
          className="text-[11px] font-semibold px-2 py-1 rounded bg-ocean-blue text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1"
        >
          {busy ? <ArrowPathIcon className="w-3 h-3 animate-spin" /> : <DocumentArrowUpIcon className="w-3 h-3" />}
          {busy ? "Uploading…" : "Upload signed PDF"}
        </button>
      </div>
      {err && <p className="text-[11px] text-red-600 dark:text-red-400">{err}</p>}
    </div>
  );
}

// Compact e-sign status for the CONTEXT BAR — the answer to "did they sign the
// disclosure and the application?" without scrolling to the full panel below.
// The `groups` come from the context bar's SINGLE ghl-docs-status fetch (shared
// with the Documents button), rendered as one chip per document group:
// ✓ signed (emerald) / ⏳ current status (amber).
function DocsBackChips({ groups }: { groups: DocGroup[] | null }) {
  if (!groups || groups.length === 0) return null;
  // The APPLICATION branch is isApplicationDoc, not a local regex — the same
  // classifier the chips beside it, the send paths and the SQL all use. This one
  // only picks a LABEL rather than gating anything, but "Application" on a chip
  // is read as a statement about which document is out for signature, and a
  // matcher that drifted onto a disclosure would put that word on the wrong row.
  // Falling through to the truncated real name is the safe failure here.
  const short = (name: string) =>
    /broker\s*compensation|broker\s*agreement/i.test(name) ? "Broker agmt"
    : isApplicationDoc(name) ? "Application"
    : /tcpa|consent/i.test(name) ? "Consent"
    : name.length > 16 ? `${name.slice(0, 14)}…` : name;
  return (
    <>
      {groups.map((g) => (
        <span
          key={g.key}
          title={`${g.latest.name} — ${g.latest.signed ? "signed" : g.latest.status}${g.latest.updatedAt ? ` · ${dateTimeET(g.latest.updatedAt)}` : ""}`}
          className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border ${
            g.latest.signed
              ? "bg-emerald-50 dark:bg-emerald-900/30 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300"
              : "bg-amber-50 dark:bg-amber-900/30 border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300"
          }`}
        >
          {g.latest.signed ? "✍️" : "⏳"} {short(g.latest.name)} {g.latest.signed ? "✓ signed" : `· ${g.latest.status}`}
          {/* THIS merchant's signing link — copy it to text them ("just tap this
              and sign"). Bearer link straight from the GHL doc record. */}
          {!g.latest.signed && g.latest.url && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void navigator.clipboard.writeText(g.latest.url!);
                const el = e.currentTarget;
                el.textContent = "✓";
                setTimeout(() => { el.textContent = "📋"; }, 1500);
              }}
              title={`Copy ${short(g.latest.name)}'s signing link for this merchant — paste it into a text`}
              className="ml-0.5 hover:opacity-70"
            >
              📋
            </button>
          )}
        </span>
      ))}
    </>
  );
}

/**
 * DID A DOCUMENT ACTUALLY GO OUT TO THIS MERCHANT?
 *
 * Four states, and "checking" and "unreadable" are NOT "none". `deals.
 * application_sent_at` cannot answer this: a GHL pipeline stage move stamps it
 * with nobody attached, so the stamp proves a stage changed, not that anything
 * was sent. Joyce Derian / MF-2026-0363 is the case — Kristine opened the
 * application draft at 3:14:20 and 27 seconds later a stage move stamped the
 * deal. The draft is still a draft (`sent_to_merchant_at` NULL, `sent_by` NULL)
 * and the merchant has ZERO documents in GHL. The receipt below told the owner
 * she had been sent "app + disclosure + upload link".
 *
 * DocsBackPanel already fetches the real answer, one element up the page, and
 * already refuses to turn a failed read into an empty list. This carries that
 * answer to the receipt rather than computing a second, weaker one.
 */
/** ghl-docs-status serves an isolate-local cache of this age, so any answer may
 *  describe the world up to this long ago. A claim of ABSENCE has to subtract it
 *  before it can be trusted. */
const DOC_READ_CACHE_MS = 60_000;

type DocEvidence =
  | { kind: "checking" }
  /** VERIFIED SENT. We read the merchant's documents back out of GHL and these
   *  are the names it returned. The receipt prints them rather than classifying
   *  them — naming what the system of record actually holds is the claim; a
   *  fourth client-side copy of the "which name is the application" rule is how
   *  that claim would go wrong (the rule is SQL's `is_application_doc_name`,
   *  deliberately not mirrored here). */
  | { kind: "sent"; names: string[] }
  /** NEVER SENT — reachable only from a read that was COMPLETE, scoped to the
   *  merchant's whole contact SET, and NEWER THAN ANY SEND IT WOULD DENY.
   *  `asOf` is when the answer arrived; ghl-docs-status serves a ≤60s cache, so
   *  the real knowledge cutoff is `asOf - DOC_READ_CACHE_MS`. */
  | { kind: "none"; asOf: number }
  /** CANNOT VERIFY. A failed crawl, a truncated one, an unidentifiable
   *  merchant, or a read that could only see ONE of several contacts. A zero we
   *  cannot prove is unknown, never zero. */
  | { kind: "cannot_verify"; why: string };

function DocsBackPanel({ dealId, ghlContactId, customerId, onDocEvidence }: { dealId: string; ghlContactId: string; customerId: string; onDocEvidence?: (e: DocEvidence) => void }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [docs, setDocs] = useState<GhlDoc[]>([]);
  const [uploads, setUploads] = useState<{ field: string; files: { name: string; url: string | null }[] }[]>([]);
  // An upload list that is short because a GHL call FAILED must not read as "they
  // uploaded nothing" — that is how a merchant who sent their statements gets
  // chased for them.
  const [uploadsError, setUploadsError] = useState<string | null>(null);
  // How many VibeReach contacts this merchant is known by. >1 means the CRM holds
  // duplicates and a document could be filed against any of them — a setter needs
  // to SEE that rather than trust a tidy-looking single record.
  const [contactCount, setContactCount] = useState(1);
  // Set when only ONE contact could be searched because it couldn't be tied to
  // exactly one merchant. The documents shown are real; an empty list under this
  // caveat proves nothing about what the merchant did.
  const [scopeCaveat, setScopeCaveat] = useState<string | null>(null);
  // Whether the signed application is attached APP-SIDE (customer_documents) —
  // ground truth for the action banner. Null until the first check resolves, so
  // the LOUD banner never flashes before we know.
  // Readable, not boolean|null: `null` conflated "haven't asked" with "asked
  // and couldn't find out", and the second one must reach the banner.
  const [appAttached, setAppAttached] = useState<Readable<boolean>>({ kind: "loading" });
  // APP-SIDE documents (email-scraped, portal uploads, manual drops). The owner
  // couldn't find a merchant's emailed bank statements because this panel only
  // showed GHL e-sign docs — one question ("what came back?") must have ONE
  // answer, so everything on file renders here too.
  const [appDocs, setAppDocs] = useState<Array<{ id: string; filename: string; document_type: string; status: string; storage_path: string; created_at: string }>>([]);
  // Bank connection (Plaid) — Playbooks is the owner's cockpit, so "did the bank
  // connect?" has to be answerable HERE, not only on the deal-detail Documents
  // tab. Shared query; a line renders when there's a connection.
  const { item: bank } = useDealPlaidItem(dealId, customerId);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      // discover: true — this panel answers "what came back from the merchant?",
      // so it is worth one bounded VibeReach lookup to find a DUPLICATE contact
      // their documents may have been filed against. (Miami Concierge Network,
      // 2026-09-18: three contacts for one company, eight documents on the one
      // nobody was reading, two of them signed, panel said "No documents sent yet".)
      const { data, error } = await supabase.functions.invoke("ghl-docs-status", {
        body: { ghl_contact_id: ghlContactId, discover: true },
      });
      if (error) await invokeThrow(error);
      const state = readDocsStatus(data as GhlDocsStatus, null);
      if (state.kind === "unreadable") {
        // Unreadable is an ERROR state here, deliberately — never an empty list.
        // An empty list under this heading is a claim about the merchant.
        setDocs([]);
        setUploads([]);
        setContactCount(1);
        setScopeCaveat(null);
        onDocEvidence?.({ kind: "cannot_verify", why: state.why });
        throw new Error(state.why);
      }
      // ── THE THREE-RUNG LADDER, AND THE RUNG THAT IS EASY TO GET WRONG ───
      // `readDocsStatus` already refuses a failed OR TRUNCATED crawl and an
      // unidentifiable merchant. What it still returns as `ok` is a PARTIAL
      // IDENTITY read — only one contact searched because the merchant could not
      // be tied to exactly one. An empty list under that caveat proves nothing:
      // Miami Concierge Network's eight documents all sit on his SECOND contact,
      // so a single-pointer read reports him never-sent. Absence is only
      // "never sent" when the read was complete AND covered the whole set.
      onDocEvidence?.(
        state.docs.length > 0
          ? { kind: "sent", names: state.docs.map((d) => d.name) }
          : state.caveat
            ? { kind: "cannot_verify", why: state.caveat }
            : { kind: "none", asOf: Date.now() },
      );
      setDocs(state.docs);
      setUploads((data as GhlDocsStatus)?.uploads ?? []);
      setUploadsError((data as GhlDocsStatus)?.uploads_error ?? null);
      setContactCount(state.contactCount);
      setScopeCaveat(state.caveat);
    } catch (e) {
      const why = e instanceof Error ? e.message : "Could not load doc status";
      setError(why);
      // A THROWN read is unreadable too. Without this the receipt would sit on
      // "checking" forever and silently fall back to its old confident sentence.
      onDocEvidence?.({ kind: "cannot_verify", why });
    }
    setLoading(false);
  }
  // App-side attachment is checked independently of the GHL peek so a GHL error
  // never hides the banner (and vice-versa).
  async function checkAttached() {
    try {
      setAppAttached(await hasSignedApplicationOnFile(customerId));
    } catch (e) {
      // A THROWN read is unreadable too — it must not leave a stale `true`, and
      // it must never decay into the amber "NOT attached" accusation.
      setAppAttached({ kind: "unreadable", why: e instanceof Error ? e.message : "the check failed" });
    }
  }
  async function loadAppDocs() {
    const { data } = await supabase
      .from("customer_documents")
      .select("id, filename, document_type, status, storage_path, created_at")
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false });
    setAppDocs((data as typeof appDocs) ?? []);
  }
  const viewAppDoc = async (path: string) => {
    const { data } = await supabase.storage.from("customer-documents").createSignedUrl(path, 600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noreferrer");
  };
  // Uploaded VibeReach files need the API bearer — a raw link 401s for staff, so
  // they open through the download proxy (which returns GHL's signed URL).
  const [uploadBusy, setUploadBusy] = useState<string | null>(null);
  const viewGhlUpload = async (url: string) => {
    setUploadBusy(url);
    try {
      await openGhlUploadViaProxy(supabase, ghlContactId, url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't open that file.");
    } finally {
      setUploadBusy(null);
    }
  };
  useEffect(() => { load(); checkAttached(); loadAppDocs(); }, [ghlContactId, customerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileCount = uploads.reduce((n, u) => n + u.files.length, 0);

  return (
    <div className="mt-3 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
          <DocumentCheckIcon className="w-4 h-4 text-ocean-blue" /> Docs back from the merchant
        </span>
        <button type="button" onClick={load} className="text-[11px] text-ocean-blue hover:underline">↻ Refresh</button>
      </div>
      {/* Bank connection — an active Plaid link means statements stop being a
          chase; the full panel (Pull now, per-account detail) lives on the deal
          Documents tab, one click away. */}
      {bank && bank.status === "active" && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-900/20 px-2.5 py-1.5">
          <span className="text-[11px] text-emerald-800 dark:text-emerald-200 min-w-0">
            🏦 <span className="font-semibold">Bank connected</span>
            {bank.institution_name ? ` — ${bank.institution_name}` : ""} ·{" "}
            <span className="font-semibold">{(bank.transactions_count ?? 0).toLocaleString()}</span> transactions
            {bank.last_pull_at ? ` · last pull ${dateTimeET(bank.last_pull_at)}` : ""}
          </span>
          <Link
            to={`/admin/deals/${dealId}#documents`}
            className="text-[11px] text-ocean-blue hover:underline shrink-0"
            title="Open the deal's Documents tab for the full bank panel (Pull now, per-account detail)"
          >
            full panel →
          </Link>
        </div>
      )}
      {/* THE CRM HOLDS MORE THAN ONE CONTACT FOR THIS MERCHANT. Say it out loud:
          a confident blank is what put a furious signed-and-ignored customer on
          the owner's phone. All of them ARE searched — this is disclosure, not a
          warning to act on. */}
      {contactCount > 1 && !loading && !error && (
        <p className="mb-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-900/20 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
          {duplicateContactNote(contactCount)}
        </p>
      )}
      {loading ? (
        <p className="text-xs text-gray-400">Checking GHL…</p>
      ) : error ? (
        <p className="text-xs text-red-500">
          Couldn't read VibeReach — {error}. This does <strong>not</strong> mean nothing was sent or signed.
        </p>
      ) : (
        <div className="space-y-2">
          {scopeCaveat && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              Only part of VibeReach was searched — {scopeCaveat}. An empty list here is not proof.
            </p>
          )}
          {docs.length === 0 && (
            <p className="text-xs text-gray-400">
              {scopeCaveat ? "No documents on the contact we could search." : "No documents sent yet."}
            </p>
          )}
          {uploadsError && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              Their uploaded files couldn't be read ({uploadsError}) — the list below may be incomplete.
            </p>
          )}
          {groupDocs(docs).map((g) => {
            // The application group's LATEST copy signed in GHL is the trigger for
            // the unmissable "upload it here" banner (only once the check resolves,
            // so the LOUD state never flashes). Not-signed-yet shows no banner — the
            // doc-chase sequence handles that.
            const isAppGroup = /application/i.test(g.latest.name);
            return (
              <div key={g.key} className="space-y-1">
                <DocGroupRow group={g} />
                {isAppGroup && g.latest.signed && (
                  <SignedAppActionBanner customerId={customerId} attached={appAttached} onUploaded={checkAttached} />
                )}
              </div>
            );
          })}
          {uploads.length > 0 && (
            <div className="pt-2 border-t border-gray-100 dark:border-gray-700">
              <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 mb-1">
                📎 Uploaded files ({fileCount})
              </p>
              {uploads.map((u, i) => (
                <div key={i} className="text-xs mb-1">
                  <span className="text-gray-500">{u.field}:</span>{" "}
                  {u.files.map((f, j) => (
                    <span key={j}>
                      {j > 0 && " · "}
                      {f.url ? (
                        <button
                          type="button"
                          disabled={uploadBusy === f.url}
                          onClick={() => void viewGhlUpload(f.url!)}
                          className="text-ocean-blue hover:underline disabled:opacity-50"
                        >
                          {uploadBusy === f.url ? "Opening…" : f.name}
                        </button>
                      ) : (
                        <span className="text-gray-700 dark:text-gray-200">{f.name}</span>
                      )}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )}
          {/* APP-SIDE files — email-scraped attachments, portal uploads, manual
              drops. Grouped by type so "did his statements come back?" reads in
              one glance, right here, without opening the Documents modal. */}
          {appDocs.length > 0 && (
            <div className="pt-2 border-t border-gray-100 dark:border-gray-700">
              <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 mb-1">
                📥 Received into the app ({appDocs.length}) — emailed / portal / uploaded
              </p>
              {Object.entries(
                appDocs.reduce<Record<string, typeof appDocs>>((acc, d) => {
                  (acc[d.document_type] ??= []).push(d);
                  return acc;
                }, {}),
              ).map(([type, rows]) => (
                <div key={type} className="text-xs mb-1 flex items-start gap-1.5">
                  <span className="font-medium text-gray-700 dark:text-gray-200 shrink-0">
                    {type === "bank_statement" ? "Bank statements" : type.replace(/_/g, " ")} ({rows.length}):
                  </span>
                  <span className="min-w-0">
                    {rows.map((d, j) => (
                      <span key={d.id}>
                        {j > 0 && " · "}
                        <button
                          type="button"
                          onClick={() => void viewAppDoc(d.storage_path)}
                          className="text-ocean-blue hover:underline"
                          title={`${d.filename} — ${d.status} · opens in a new tab`}
                        >
                          {dateTimeET(d.created_at)}
                        </button>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Intake script ─────────────────────────
// On a live-transfer intake the merchant is ALREADY on the phone, so the
// opening greeting has to sit right next to the capture fields — the closer
// reads it while typing name + phone, not after the record exists. Pulls the
// words straight from the playbook's first step (say + its do bullets) so
// playbooks.ts stays the single source of truth. Renders nothing for a step
// with no script (so it's safe to pass for any flow).

// ───────────────────────── Additional-emails editor ─────────────────────────
// Extra addresses that ride along as CC on every merchant email + the application
// cover note (the primary stays customers.email, always the To:). Inline chip UI —
// the closer never leaves the playbook to add the owner's bookkeeper or a partner.

const emailShape = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function AdditionalEmailsEditor({
  customerId,
  primaryEmail,
  emails,
  onRefresh,
}: {
  customerId: string;
  primaryEmail: string | null;
  emails: string[];
  onRefresh: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const persist = async (next: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await updateCustomerAdditionalEmails(customerId, next);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const e = value.trim().toLowerCase();
    if (!emailShape(e)) { setError("Enter a valid email."); return; }
    if (e === (primaryEmail ?? "").trim().toLowerCase()) { setError("That's already the primary email."); return; }
    if (emails.some((x) => x.toLowerCase() === e)) { setError("Already added."); return; }
    setValue("");
    setAdding(false);
    await persist([...emails, e]);
  };

  const remove = (e: string) => persist(emails.filter((x) => x !== e));

  return (
    <>
      {emails.map((e) => (
        <span
          key={e}
          className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-ocean-blue/10 text-ocean-blue dark:text-blue-300 border border-ocean-blue/30"
          title={`Also CC'd on merchant email: ${e}`}
        >
          <EnvelopeIcon className="w-3 h-3" />
          {e}
          <button
            type="button"
            onClick={() => remove(e)}
            disabled={busy}
            title="Remove this address"
            className="ml-0.5 hover:text-red-600 disabled:opacity-50"
          >
            <XMarkIcon className="w-3 h-3" />
          </button>
        </span>
      ))}

      {adding ? (
        <span className="inline-flex items-center gap-1">
          <input
            autoFocus
            type="email"
            value={value}
            onChange={(e) => { setValue(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } if (e.key === "Escape") { setAdding(false); setValue(""); setError(null); } }}
            placeholder="bookkeeper@acme.com"
            className="text-[11px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 px-2 py-0.5 w-44"
          />
          <button
            type="button"
            onClick={() => void add()}
            disabled={busy}
            className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-ocean-blue text-white hover:bg-deep-sea disabled:opacity-50"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => { setAdding(false); setValue(""); setError(null); }}
            className="text-[11px] text-gray-400 hover:text-gray-600"
          >
            cancel
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          title="Add another address that gets CC'd on merchant email"
          className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border border-dashed border-ocean-blue/50 text-ocean-blue dark:text-blue-300 hover:bg-ocean-blue/10"
        >
          <PlusIcon className="w-3 h-3" /> email
        </button>
      )}

      {error && <span className="text-[11px] text-red-600 dark:text-red-400">{error}</span>}
    </>
  );
}

// ─────────────────────── Additional-phones editor ───────────────────────
// Extra cell numbers a merchant can be reached on (a second cell, a partner's
// line). The primary stays customers.phone (the canonical dial + identity key);
// these ride alongside as dialable chips. Same inline chip UI as the additional-
// emails editor — the closer never leaves the playbook to add a number. Stored
// canonical (+1XXXXXXXXXX) so it dedupes cleanly against the primary.

function AdditionalPhonesEditor({
  customerId,
  primaryPhone,
  phones,
  ghlContactId,
  onRefresh,
}: {
  customerId: string;
  primaryPhone: string | null;
  phones: string[];
  ghlContactId: string | null;
  onRefresh: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const persist = async (next: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await updateCustomerAdditionalPhones(customerId, next);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const digits = value.replace(/\D/g, "");
    if (!(digits.length === 10 || (digits.length === 11 && digits.startsWith("1")))) {
      setError("Enter a 10-digit US number.");
      return;
    }
    const normalized = normalizePhoneForStorage(value);
    if (normalized === normalizePhoneForStorage(primaryPhone ?? "")) { setError("That's already the primary number."); return; }
    if (phones.some((p) => normalizePhoneForStorage(p) === normalized)) { setError("Already added."); return; }
    setValue("");
    setAdding(false);
    await persist([...phones, normalized]);
  };

  const remove = (p: string) => persist(phones.filter((x) => x !== p));

  return (
    <>
      {phones.map((p) => {
        const tel = p.replace(/[^+\d]/g, "");
        return (
          <span
            key={p}
            className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-ocean-blue/10 text-ocean-blue dark:text-blue-300 border border-ocean-blue/30"
            title={`Additional cell for this merchant: ${p}`}
          >
            {/* Dials via VibeReach (records + auto-logs) when the contact exists,
                like the header number; a plain tel: link otherwise. */}
            {ghlContactId ? (
              <a
                href={`https://app.vibereach.io/v2/location/${GHL_LOCATION}/contacts/detail/${ghlContactId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
                title="Open in VibeReach — its call button dials, records, and auto-logs"
              >
                <PhoneIcon className="w-3 h-3" /> {p}
              </a>
            ) : (
              <a href={`tel:${tel}`} className="inline-flex items-center gap-1 hover:underline" title="Dial this number">
                <PhoneIcon className="w-3 h-3" /> {p}
              </a>
            )}
            <button
              type="button"
              onClick={() => remove(p)}
              disabled={busy}
              title="Remove this number"
              className="ml-0.5 hover:text-red-600 disabled:opacity-50"
            >
              <XMarkIcon className="w-3 h-3" />
            </button>
          </span>
        );
      })}

      {adding ? (
        <span className="inline-flex items-center gap-1">
          <input
            autoFocus
            type="tel"
            value={value}
            onChange={(e) => { setValue(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } if (e.key === "Escape") { setAdding(false); setValue(""); setError(null); } }}
            placeholder="(555) 123-4567"
            className="text-[11px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 px-2 py-0.5 w-36"
          />
          <button
            type="button"
            onClick={() => void add()}
            disabled={busy}
            className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-ocean-blue text-white hover:bg-deep-sea disabled:opacity-50"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => { setAdding(false); setValue(""); setError(null); }}
            className="text-[11px] text-gray-400 hover:text-gray-600"
          >
            cancel
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          title="Add another cell number this merchant can be reached on"
          className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border border-dashed border-ocean-blue/50 text-ocean-blue dark:text-blue-300 hover:bg-ocean-blue/10"
        >
          <PlusIcon className="w-3 h-3" /> cell
        </button>
      )}

      {error && <span className="text-[11px] text-red-600 dark:text-red-400">{error}</span>}
    </>
  );
}

// ─────────────────────── Deal notes (history + add + GHL sync) ───────────────
// Closer notes were effectively vanishing — logged to activity_log but shown
// NOWHERE in the playbook, and never reaching GHL. This chip opens an inline
// panel with the full HUMAN note history (newest first, author + ET time), an
// add box that saves locally AND mirrors the note to the deal's GHL contact, and
// a per-note sync indicator with a quiet retry. Human notes are told apart from
// the system's machine notes by subject (isHumanNoteSubject): 'closer-note',
// 'Playbook · …', 'Deal closed · …'.

interface DealNoteRow {
  id: string;
  subject: string | null;
  content: string | null;
  interaction_type: string;
  created_at: string;
  author: string | null;
}

// A short label for where a note came from (the plain add box has none).
function noteKind(subject: string | null): string | null {
  if (!subject || subject === CLOSER_NOTE_SUBJECT) return null;
  if (subject.startsWith("Playbook · ")) return `Step: ${subject.slice("Playbook · ".length)}`;
  return subject; // 'Deal closed · …'
}

function DealNotesButton({ dealId, customerId }: { dealId: string; customerId: string }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<DealNoteRow[] | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // GHL sync state for notes touched THIS session, keyed by note id.
  const [sync, setSync] = useState<Record<string, { synced: boolean; noContact?: boolean; retrying?: boolean; error?: string }>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from("activity_log")
      .select("id, subject, content, interaction_type, created_at, profiles:logged_by(first_name,last_name)")
      .eq("entity_type", "customer")
      .eq("entity_id", customerId)
      .order("created_at", { ascending: false });
    const rows = ((data ?? []) as unknown as Array<Record<string, any>>) // eslint-disable-line @typescript-eslint/no-explicit-any
      .filter((r) => isHumanNoteSubject(r.subject))
      .map((r) => ({
        id: r.id as string,
        subject: r.subject as string | null,
        content: r.content as string | null,
        interaction_type: r.interaction_type as string,
        created_at: r.created_at as string,
        author: r.profiles
          ? `${r.profiles.first_name ?? ""} ${r.profiles.last_name ?? ""}`.trim() || null
          : null,
      }));
    setNotes(rows);
  }, [customerId]);

  useEffect(() => { void load(); }, [load]);
  // Reload on open so a note added elsewhere (a step or the close-deal box) is
  // always reflected when the closer opens the history.
  useEffect(() => { if (open) void load(); }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const save = async () => {
    const content = text.trim();
    if (!content) return;
    setSaving(true);
    setError(null);
    try {
      const res = await addDealNote({ dealId, customerId, content });
      setSync((m) => ({ ...m, [res.noteId]: { synced: res.synced, noContact: res.noContact, error: res.syncError } }));
      setText("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the note.");
    } finally {
      setSaving(false);
    }
  };

  const retry = async (n: DealNoteRow) => {
    setSync((m) => ({ ...m, [n.id]: { ...(m[n.id] ?? { synced: false }), retrying: true, error: undefined } }));
    const s = await syncDealNoteToGhl(dealId, n.content ?? "", n.subject ?? CLOSER_NOTE_SUBJECT);
    setSync((m) => ({ ...m, [n.id]: { synced: s.synced, noContact: s.noContact, error: s.syncError, retrying: false } }));
  };

  const count = notes?.length ?? 0;

  return (
    <div ref={rootRef} className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Every note on this deal — read the history and add a note; new notes also post to the GHL contact"
        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-200 dark:hover:bg-amber-900/60 transition-colors"
      >
        🗒 Notes{notes !== null ? ` (${count})` : ""}
      </button>

      {open && (
        <div className="absolute left-0 top-full z-30 mt-1.5 w-96 max-w-[92vw] rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-xl p-3">
          {/* Add a note */}
          <p className="text-[10px] uppercase tracking-wide text-gray-400 mb-1">Add a note</p>
          <textarea
            value={text}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}
            rows={2}
            placeholder="What happened on this deal…"
            className="w-full text-[12px] rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-100 px-2 py-1.5 resize-y"
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="text-[10px] text-gray-400">Saved here + posted to the GHL contact · ⌘/Ctrl+Enter</span>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !text.trim()}
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-ocean-blue text-white hover:bg-deep-sea disabled:opacity-50 flex-shrink-0"
            >
              {saving ? "Saving…" : "Save note"}
            </button>
          </div>
          {error && <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{error}</p>}

          {/* History */}
          <div className="mt-3 border-t border-gray-100 dark:border-gray-700 pt-2">
            <p className="text-[10px] uppercase tracking-wide text-gray-400 mb-1.5">History ({count})</p>
            {notes === null ? (
              <p className="text-[11px] text-gray-400 py-2">Loading…</p>
            ) : count === 0 ? (
              <p className="text-[11px] text-gray-400 py-2">No notes yet. Add the first one above.</p>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {notes.map((n) => {
                  const kind = noteKind(n.subject);
                  const s = sync[n.id];
                  return (
                    <div key={n.id} className="rounded-lg border border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40 px-2.5 py-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap text-[10px] text-gray-500 dark:text-gray-400">
                        <span className="font-semibold text-gray-700 dark:text-gray-200">{n.author || "Unknown"}</span>
                        <span>· {dateTimeET(n.created_at)}</span>
                        {kind && <span className="px-1.5 py-0.5 rounded-full bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300">{kind}</span>}
                        {s?.retrying ? (
                          <span className="text-gray-400">· syncing…</span>
                        ) : s?.synced ? (
                          <span className="text-emerald-600 dark:text-emerald-400">· synced to GHL ✓</span>
                        ) : s?.noContact ? (
                          <span className="text-gray-400" title="This deal has no linked GHL contact yet">· no GHL contact yet</span>
                        ) : s && !s.synced ? (
                          <button
                            type="button"
                            onClick={() => void retry(n)}
                            className="text-amber-600 dark:text-amber-400 hover:underline"
                            title={s.error || "Retry posting this note to the GHL contact"}
                          >
                            · not synced to GHL — retry
                          </button>
                        ) : null}
                      </div>
                      {n.content && (
                        <p className="mt-0.5 text-[12px] text-gray-800 dark:text-gray-100 whitespace-pre-line">{n.content}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Deal context bar ─────────────────────────

/**
 * Compact multi-select for the products a merchant is shopping for. The chips are
 * both the control and the display: filled = selected. At least one product must
 * stay on (the last active chip locks). Each toggle persists to
 * deals.products_interested and reconciles the product-* tags on the GHL contact
 * (via updateDealProducts → sync-deal-product-tags). Optimistic, inline, no popup.
 */
function ProductsChips({ deal, onRefresh }: { deal: DealWithCustomer; onRefresh: () => void }) {
  const fromDeal = (d: DealWithCustomer): ProductInterest[] =>
    d.products_interested && d.products_interested.length > 0
      ? d.products_interested
      : (["mca"] as ProductInterest[]);
  const [products, setProducts] = useState<ProductInterest[]>(fromDeal(deal));
  const [saving, setSaving] = useState<ProductInterest | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  // Re-seed when the deal (or its products) changes underneath us.
  useEffect(() => {
    setProducts(fromDeal(deal));
    setWarning(null);
  }, [deal.id, deal.products_interested]);

  async function toggle(value: ProductInterest) {
    const on = products.includes(value);
    if (on && products.length === 1) return; // keep at least one
    const next = on ? products.filter((p) => p !== value) : [...products, value];
    const prev = products;
    setProducts(next); // optimistic
    setWarning(null);
    setSaving(value);
    try {
      const res = await updateDealProducts(deal.id, next);
      setProducts(res.products);
      if (res.ghlWarning) setWarning(res.ghlWarning);
      onRefresh();
    } catch (e) {
      setProducts(prev); // revert
      setWarning(e instanceof Error ? e.message : "Could not save products.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">Products:</span>
      {PRODUCT_INTEREST_OPTIONS.map((opt) => {
        const active = products.includes(opt.value);
        const busy = saving === opt.value;
        const lockLast = active && products.length === 1;
        return (
          <button
            key={opt.value}
            onClick={() => toggle(opt.value)}
            disabled={busy || lockLast}
            title={
              lockLast
                ? `${opt.full} — at least one product must stay selected`
                : `${active ? "Remove" : "Add"} ${opt.full}`
            }
            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border transition-colors ${
              active
                ? "bg-emerald-600 text-white border-emerald-600 dark:bg-emerald-500 dark:border-emerald-500"
                : "bg-white text-gray-600 border-gray-300 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-700"
            } ${busy ? "opacity-60" : ""} ${lockLast ? "cursor-not-allowed" : ""}`}
          >
            {opt.label}
          </button>
        );
      })}
      {warning && (
        <span
          className="text-[11px] text-amber-600 dark:text-amber-400"
          title={warning}
        >
          ⚠ saved; GHL tags: {warning.length > 40 ? warning.slice(0, 40) + "…" : warning}
        </span>
      )}
    </div>
  );
}

// ── One-tap dropped-handoff flag for the sticky deal bar ──
// The same fast path as the My Day card, at the top of the open deal. Two visually
// UNMISTAKABLE states so the action never reads as a status claim:
//   · UNFLAGGED = a dashed-outline QUESTION, "⚡ Call dropped? Tap to flag", asking
//     the closer to grade. Muted to a ghost when a real inbound call already ran
//     ≥90s (a conversation happened; a 6-min call rarely dropped) — reachable, quiet.
//   · FLAGGED  = a solid-red STATUS pill "⚡ Dropped at handoff", tap to undo.
// Self-contained: reads its own state (flagged + long-inbound) through the closer-safe
// RPC (ghl_call_log RLS is ops-only), toggles via the shared setHandoffDropFlag helper
// (mirror inbound calls → grade the real transfer call, or a deal-level fallback).
// Optimistic + "✓" flash, no popups. Same disposition as the card + CallHistoryPanel,
// so the audit integration is unchanged.
function HandoffDropBarChip({ deal }: { deal: DealWithCustomer }) {
  const [flagged, setFlagged] = useState(false);
  const [longInbound, setLongInbound] = useState(false);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchHandoffStates([deal.id]).then((m) => {
      if (cancelled) return;
      const st = m.get(deal.id);
      setFlagged(st?.flagged ?? false);
      setLongInbound(st?.longInbound ?? false);
    });
    return () => { cancelled = true; };
  }, [deal.id]);

  const toggle = async () => {
    if (busy) return;
    const next = !flagged;
    setErr(false);
    setBusy(true);
    setFlagged(next); // optimistic
    try {
      await setHandoffDropFlag(deal.id, deal.ghl_contact_id ?? null, next);
      if (next) { setFlash(true); setTimeout(() => setFlash(false), 1500); }
    } catch {
      setFlagged(!next); // revert on failure
      setErr(true);
      setTimeout(() => setErr(false), 2500);
    } finally {
      setBusy(false);
    }
  };

  if (flagged) {
    return (
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        title="Closer-flagged: the line dropped at the warm handoff. Tap to undo."
        className="inline-flex items-center gap-1 text-[12px] font-bold px-2 py-0.5 rounded-full bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
      >
        ⚡ Dropped at handoff{flash ? " ✓" : ""}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      title="Did the line drop at the warm handoff? Tap to flag it — grades the inbound transfer call disconnected-at-handoff for the audit."
      className={`inline-flex items-center gap-1 text-[12px] px-2 py-0.5 rounded-full border border-dashed transition-colors disabled:opacity-50 ${
        err
          ? "border-red-400 text-red-600 dark:text-red-400 font-medium"
          : longInbound
            ? "border-gray-200 text-gray-400 hover:border-red-200 hover:text-red-500 dark:border-gray-700 dark:text-gray-500"
            : "border-red-200 text-red-500 hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-900/20"
      }`}
    >
      {err ? "⚡ couldn't flag — retry" : busy ? "⚡ …" : "⚡ Call dropped? Tap to flag"}
    </button>
  );
}

// ── "🏦 Connect bank" / "🏦 {bank} ✓" for the sticky deal bar ──
// Two states in one chip. NOT connected: the Connect-Bank link used to hide
// inside the Send-docs dropdown; the owner couldn't find it, so this surfaces it
// as a first-class action — one tap mints the tokenized /connect-bank link
// (shared helper, same path the menu uses) and copies it, with an inline "link
// copied ✓" flash (non-destructive copy → no armed two-step, no popups). The
// label says "+ statements" because that connect also pulls ~6 months of bank
// statement PDFs (Plaid Statements consent), not just a revenue check.
// CONNECTED: a compact green chip naming the institution, linking to the deal's
// Documents tab for the full Plaid panel — so the owner sees the bank right on
// his cockpit, not only on deal detail.
function ConnectBankBarChip({ dealId, customerId }: { dealId: string; customerId: string | null }) {
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [err, setErr] = useState(false);
  const { item: bank } = useDealPlaidItem(dealId, customerId);

  if (bank && bank.status === "active") {
    return (
      <Link
        to={`/admin/deals/${dealId}#documents`}
        title={`Bank connected via Plaid${bank.institution_name ? ` — ${bank.institution_name}` : ""} · ${(bank.transactions_count ?? 0).toLocaleString()} transactions. Opens the full bank panel.`}
        className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-full border border-emerald-300 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:border-emerald-800 dark:text-emerald-300 dark:bg-emerald-900/20 dark:hover:bg-emerald-900/40"
      >
        🏦 {bank.institution_name || "Bank"} ✓
      </Link>
    );
  }

  const copy = async () => {
    if (busy) return;
    setErr(false);
    setBusy(true);
    try {
      await mintAndCopyConnectBankLink(dealId);
      setFlash(true);
      setTimeout(() => setFlash(false), 2000);
    } catch {
      setErr(true);
      setTimeout(() => setErr(false), 2500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      disabled={busy}
      title={`Mint a secure Connect-Bank link and copy it — ${
        SMS_AVAILABLE ? "text it to the merchant" : "paste it into an email to the merchant"
      }. One ~60-second connect verifies revenue AND pulls their last ~6 months of bank statements straight from the bank (where the bank supports it), so there are no statement PDFs to chase.`}
      className={`inline-flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-full border transition-colors disabled:opacity-60 ${
        err
          ? "border-red-400 text-red-600 dark:text-red-400"
          : flash
          ? "border-emerald-300 text-emerald-700 bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:bg-emerald-900/20"
          : "border-emerald-200 text-emerald-600 hover:bg-emerald-50 dark:border-emerald-900/50 dark:text-emerald-400 dark:hover:bg-emerald-900/20"
      }`}
    >
      {err
        ? "🏦 couldn't mint — retry"
        : busy
        ? "🏦 …"
        : flash
        ? "🏦 link copied ✓"
        : "🏦 Connect bank + statements"}
    </button>
  );
}

// ── "🚫 Add to DND" for the sticky deal bar ──
// The merchant says "take me off your list" MID-CALL. This is the one press that
// honors it: set-contact-dnd flips `dnd` on the GHL contact, which is the durable
// suppression the dialer actually enforces (WAVV/LeadConnector will not place a
// call or send a text to a DND contact) — so we can no longer reach them, by
// accident or otherwise. It does NOT close the deal; suppressing the contact and
// dispositioning the opportunity are separate decisions.
//
// Two-step confirm INLINE (no browser popups — owner rule): first tap arms, second
// tap fires, and an armed chip disarms itself after DISARM_MS so a stray tap can't
// be completed by an unrelated one later.
//
// `alreadyDnd` is tri-state on purpose: `undefined` means the projection didn't
// read the flag (UNREAD ≠ "not suppressed"), so we show the actionable button
// rather than claiming they're callable. Firing on an already-DND contact is a
// harmless no-op.
const DND_DISARM_MS = 5000;

function AddToDndChip({
  dealId,
  ghlContactId,
  alreadyDnd,
  onNotify,
  onRefresh,
}: {
  dealId: string;
  ghlContactId: string | null;
  alreadyDnd: boolean | null | undefined;
  onNotify: (text: string, tone?: "ok" | "error") => void;
  onRefresh: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), DND_DISARM_MS);
    return () => clearTimeout(t);
  }, [armed]);

  // Suppressed already (locally mirrored, or we just did it) — a muted, inert chip.
  if (done || alreadyDnd === true) {
    return (
      <span
        title="This contact is on DND — the dialer will not call or text them. Lift it in GHL if they ask back in."
        className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-full border border-gray-300 text-gray-500 bg-gray-100 dark:border-gray-600 dark:text-gray-400 dark:bg-gray-800"
      >
        🚫 On DND
      </span>
    );
  }

  const fire = async () => {
    if (busy) return;
    if (!armed) { setArmed(true); return; }
    setBusy(true);
    try {
      const { mirrored } = await setContactDnd({ dealId, ghlContactId, reason: "Merchant asked not to be contacted" });
      if (!alive.current) return;
      setDone(true);
      // The GHL flag is what stops the dialer, so that's the promise we make. A
      // failed LOCAL mirror is still said out loud — it's the only reason this
      // chip might not read "On DND" on the next open.
      onNotify(
        mirrored
          ? "Added to DND — they won't be called"
          : "Added to DND in GHL — they won't be called (local record didn't update)",
        mirrored ? "ok" : "error",
      );
      onRefresh();
    } catch (e) {
      if (!alive.current) return;
      onNotify(e instanceof Error ? e.message : "Could not add this contact to DND.", "error");
    } finally {
      if (alive.current) { setBusy(false); setArmed(false); }
    }
  };

  return (
    <button
      type="button"
      onClick={fire}
      disabled={busy || !ghlContactId}
      title={
        ghlContactId
          ? "Stop all calls and texts to this contact. Sets Do-Not-Contact on their CRM record — the dialer will refuse to reach them. Does not close the deal."
          : "No linked contact — nothing for the dialer to suppress yet"
      }
      className={`inline-flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-full border transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        armed
          ? "border-red-500 text-white bg-red-600 hover:bg-red-700 dark:border-red-500 dark:bg-red-600"
          : "border-gray-300 text-gray-600 hover:bg-red-50 hover:text-red-700 hover:border-red-300 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-red-900/25 dark:hover:text-red-300 dark:hover:border-red-800"
      }`}
    >
      {busy ? "🚫 …" : armed ? "🚫 Tap again to add to DND" : "🚫 Add to DND"}
    </button>
  );
}

// ─────────────────── Existing MCA positions (display + manual edit + re-sync) ───────────────────
// The merchant's current open advances. Seeded from UCC for UCC-sourced leads, but
// non-UCC leads (Google Ads, live transfers) arrive with nothing — so staff can enter
// them by hand here, and re-pull from UCC where a backing lead exists. A manual edit is
// the HUMAN override: highest source precedence (manual/application > bank_statements >
// ucc), stamped by updateExistingPositions. Read-only until you press Edit; never a
// browser popup (inline editor only).

const POSITION_SOURCE_META: Record<string, { label: string; cls: string; title: string }> = {
  manual: {
    label: "entered manually",
    cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
    title: "A human entered these positions — the highest-trust source.",
  },
  application: {
    label: "from application",
    cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
    title: "Captured from the merchant's application — a human-stated source.",
  },
  bank_statements: {
    label: "verified (bank statements)",
    cls: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
    title: "Verified from the merchant's bank statements.",
  },
  ucc: {
    label: "from UCC",
    cls: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
    title: "Estimated from the UCC filing that sourced this lead — a starting point, not verified.",
  },
};

interface LienRowDraft { funder: string; filed_date: string }

function ExistingPositionsCard({ deal, onRefresh }: { deal: DealWithCustomer; onRefresh: () => void }) {
  const existingPositions = deal.existing_positions ?? null;
  const existingFunders = (deal.existing_funders ?? []).filter(Boolean);
  const existingDetail = deal.existing_positions_detail ?? [];
  const hasPositionData = existingPositions != null || existingFunders.length > 0 || existingDetail.length > 0;
  const source = deal.existing_positions_source ?? null;
  const sourceMeta = source ? POSITION_SOURCE_META[source] ?? null : null;
  const syncedAt = deal.existing_positions_synced_at ?? null;
  const mcaScore = deal.mca_score ?? null;

  const [editing, setEditing] = useState(false);
  const [count, setCount] = useState("");
  const [fundersInput, setFundersInput] = useState("");
  const [liens, setLiens] = useState<LienRowDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resyncing, setResyncing] = useState(false);
  const [resyncMsg, setResyncMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const openEditor = () => {
    setCount(existingPositions != null ? String(existingPositions) : "");
    setFundersInput(existingFunders.join(", "));
    setLiens(existingDetail.map((p) => ({ funder: p.funder?.trim() || "", filed_date: (p.filed_date ?? "").slice(0, 10) })));
    setError(null);
    setResyncMsg(null);
    setEditing(true);
  };

  const save = async () => {
    const funders = fundersInput.split(",").map((s) => s.trim()).filter(Boolean);
    const detail = liens
      .map((l) => ({ funder: l.funder.trim(), filed_date: l.filed_date.trim() }))
      .filter((l) => l.funder || l.filed_date)
      .map((l) => ({ funder: l.funder || null, filed_date: l.filed_date || null }));
    const countTrim = count.trim();
    let positions: number | null;
    if (countTrim === "") {
      // Left blank → infer from the detail rows / funder chips, else "unknown".
      positions = detail.length || funders.length || null;
    } else {
      const n = Number(countTrim);
      if (!Number.isFinite(n) || n < 0) { setError("Count must be a number (0 or more)."); return; }
      positions = Math.round(n);
    }
    setBusy(true);
    setError(null);
    try {
      await updateExistingPositions(deal.id, {
        existing_positions: positions,
        existing_funders: funders,
        existing_positions_detail: detail,
      });
      setEditing(false);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const resync = async () => {
    if (resyncing) return;
    setResyncing(true);
    setResyncMsg(null);
    try {
      const r = await resyncDealPositions(deal.id);
      if (r.updated) {
        const n = r.existing_positions ?? 0;
        setResyncMsg({ ok: true, text: `Pulled ${n} position${n === 1 ? "" : "s"} from UCC.` });
        onRefresh();
      } else {
        setResyncMsg({ ok: false, text: r.reason || "No change — nothing to pull." });
      }
    } finally {
      setResyncing(false);
    }
  };

  const addLien = () => setLiens((rows) => [...rows, { funder: "", filed_date: "" }]);
  const setLien = (i: number, patch: Partial<LienRowDraft>) =>
    setLiens((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const removeLien = (i: number) => setLiens((rows) => rows.filter((_, idx) => idx !== i));

  const inputCls =
    "text-xs rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 px-2 py-1";

  return (
    <div className="mt-2 rounded-lg border border-emerald-200 dark:border-emerald-800/60 bg-white/60 dark:bg-gray-800/40 px-2.5 py-2">
      {/* Header row: label + count + source/freshness/score badges + actions */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          <BanknotesIcon className="w-3.5 h-3.5 text-gray-400" /> Existing MCA positions
        </span>
        {hasPositionData ? (
          <span className="text-sm font-bold text-gray-900 dark:text-white">
            {existingPositions != null ? existingPositions : existingDetail.length || existingFunders.length}
            {existingPositions === 1 || (existingPositions == null && (existingDetail.length || existingFunders.length) === 1)
              ? " open advance"
              : " open advances"}
          </span>
        ) : (
          <span className="text-xs text-gray-400 dark:text-gray-500">not on file</span>
        )}

        {/* Source + freshness — where these numbers came from, and how fresh. */}
        {sourceMeta && (
          <span
            className={`inline-flex items-center text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${sourceMeta.cls}`}
            title={sourceMeta.title}
          >
            {sourceMeta.label}
          </span>
        )}
        {syncedAt && (
          <span className="text-[10px] text-gray-400 dark:text-gray-500" title="When this position snapshot was last set or synced">
            as of {fmtDealDate(syncedAt)}
          </span>
        )}
        {mcaScore != null && (
          <span
            className="text-[10px] text-gray-500 dark:text-gray-400"
            title="Likelihood this merchant is a live MCA prospect (0–1), scored on the backing UCC lead"
          >
            MCA score {Number(mcaScore).toFixed(2)}
          </span>
        )}

        {/* Actions — stay inline, no navigation. */}
        {!editing && (
          <span className="ml-auto inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={openEditor}
              title="Enter or correct the merchant's existing positions by hand (your entry overrides UCC)"
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-white dark:hover:bg-gray-700"
            >
              <PencilSquareIcon className="w-3 h-3" /> {hasPositionData ? "Edit positions" : "Add positions"}
            </button>
            <button
              type="button"
              onClick={() => void resync()}
              disabled={resyncing}
              title="Re-pull positions from the backing UCC lead. Won't overwrite a manual or bank-statement entry."
              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-700 disabled:opacity-60"
            >
              <ArrowPathIcon className={`w-3 h-3 ${resyncing ? "animate-spin" : ""}`} /> {resyncing ? "Syncing…" : "Re-sync from UCC"}
            </button>
          </span>
        )}
      </div>

      {/* Re-sync result — inline, no popup. */}
      {resyncMsg && !editing && (
        <p
          className={`mt-1 text-[11px] ${
            resyncMsg.ok ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
          }`}
        >
          {resyncMsg.ok ? "✓ " : "· "}
          {resyncMsg.text}
        </p>
      )}

      {/* Read-only display of funders + per-lien rows (when not editing). */}
      {!editing && (
        <>
          {existingFunders.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {existingFunders.map((f, i) => (
                <span
                  key={i}
                  className="text-[11px] px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300"
                >
                  {f}
                </span>
              ))}
            </div>
          )}
          {existingDetail.length > 0 && (
            <ul className="mt-1.5 space-y-0.5">
              {existingDetail.map((p, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-gray-600 dark:text-gray-300">
                  <span className="font-medium text-gray-800 dark:text-gray-100">{p.funder?.trim() || "Funder unknown"}</span>
                  {p.filed_date && <span className="text-gray-400">· filed {fmtDealDate(p.filed_date)}</span>}
                  {p.state && <span className="text-gray-400">· {p.state}</span>}
                  {p.filing_no && <span className="text-gray-400">· #{p.filing_no}</span>}
                </li>
              ))}
            </ul>
          )}
          {/* Inviting empty state for a non-UCC lead with nothing on file. */}
          {!hasPositionData && (
            <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
              No positions on file —{" "}
              <button type="button" onClick={openEditor} className="font-medium text-emerald-700 dark:text-emerald-300 hover:underline">
                add them
              </button>{" "}
              so the funder shortlist knows the merchant's stack.
            </p>
          )}
        </>
      )}

      {/* Inline editor. */}
      {editing && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-[11px] font-medium text-gray-600 dark:text-gray-300">
              Open advances
              <input
                type="number"
                min={0}
                value={count}
                onChange={(e) => { setCount(e.target.value); setError(null); }}
                placeholder="e.g. 2"
                className={`${inputCls} ml-1.5 w-16`}
              />
            </label>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-gray-600 dark:text-gray-300 mb-0.5">
              Funders <span className="text-gray-400">(comma-separated)</span>
            </label>
            <input
              type="text"
              value={fundersInput}
              onChange={(e) => setFundersInput(e.target.value)}
              placeholder="Rapid Finance, Kapitus"
              className={`${inputCls} w-full`}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-0.5">
              <span className="text-[11px] font-medium text-gray-600 dark:text-gray-300">
                Per-lien detail <span className="text-gray-400">(optional)</span>
              </span>
              <button
                type="button"
                onClick={addLien}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:underline"
              >
                <PlusIcon className="w-3 h-3" /> add lien
              </button>
            </div>
            {liens.length > 0 && (
              <div className="space-y-1">
                {liens.map((l, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={l.funder}
                      onChange={(e) => setLien(i, { funder: e.target.value })}
                      placeholder="Funder"
                      className={`${inputCls} flex-1 min-w-[8rem]`}
                    />
                    <input
                      type="date"
                      value={l.filed_date}
                      onChange={(e) => setLien(i, { filed_date: e.target.value })}
                      title="Filing date (optional)"
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={() => removeLien(i)}
                      title="Remove this lien"
                      className="text-gray-400 hover:text-red-600"
                    >
                      <XMarkIcon className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {error && <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy}
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {busy ? "Saving…" : "Save positions"}
            </button>
            <button
              type="button"
              onClick={() => { setEditing(false); setError(null); }}
              disabled={busy}
              className="text-[11px] text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            >
              cancel
            </button>
            <span className="text-[10px] text-gray-400 dark:text-gray-500">Saving marks these as manually entered.</span>
          </div>
        </div>
      )}
    </div>
  );
}

/* The campaign this deal is attributed to. Always the STAMPED one — it reads
   deal.campaign_id, which is what every KPI join uses, so the chip can never
   claim an attribution the deal doesn't actually carry.

   Dial campaigns also show their tag: for a setter working a lead the dialer just
   handed them, "which list did this come from" is the useful half, and the tag is
   the only thing that answers it. The link gates on the SAME flag the
   /admin/campaigns route does (isAdmin) — a setter sees the chip, just not a door
   they can't open. If that route's guard ever changes, this must move with it. */
function CampaignChip({ campaign }: { campaign: Campaign }) {
  const { isAdmin } = useUserProfile();
  const isDial = campaign.channel === "outbound_dial";
  const body = (
    <>
      <MegaphoneIcon className="w-3 h-3" /> {campaignLabel(campaign)}
      {isDial && campaign.dial_tag && (
        <span className="font-mono text-[10px] opacity-70">{campaign.dial_tag}</span>
      )}
    </>
  );
  const cls =
    "inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full " +
    (isDial
      ? "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300"
      : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300");
  const title = `Attributed to ${campaign.name}${isDial && campaign.dial_tag ? ` — dialed on ${campaign.dial_tag}` : ""}`;

  return isAdmin ? (
    <Link to="/admin/campaigns" className={`${cls} hover:underline`} title={title}>
      {body}
    </Link>
  ) : (
    <span className={cls} title={title}>
      {body}
    </span>
  );
}

/* What the purchased list already knew about the business. Read-only, one grey
   line under the address, matching the address line's weight — this is context a
   closer glances at, not something they act on.

   Piecewise by necessity, not fastidiousness: measured on the live book, only ONE
   customer has employees/owner_title/sic_code, and NOT ONE has entity_type or
   website. A fixed grid would be a row of em-dashes on every deal. */
function MerchantFirmographics({ customer }: { customer: DealWithCustomer["customer"] }) {
  if (!customer) return null;
  const bits: React.ReactNode[] = [];

  // SIC descriptions arrive abbreviated from the list ("LCL TRCKG W/O STRGE") —
  // shown as-is because inventing an expansion would be fabricating data.
  if (customer.industry) bits.push(<span key="ind">{customer.industry}</span>);
  if (customer.sic_code) bits.push(<span key="sic" className="text-gray-400">SIC {customer.sic_code}</span>);
  if (customer.employees != null) bits.push(<span key="emp">{customer.employees.toLocaleString()} employees</span>);
  if (customer.entity_type) bits.push(<span key="ent">{customer.entity_type}</span>);
  if (customer.owner_title) bits.push(<span key="tit" className="capitalize">{customer.owner_title.toLowerCase()}</span>);
  if (customer.annual_revenue != null && Number(customer.annual_revenue) > 0) {
    bits.push(
      <span key="ann">
        ${Math.round(Number(customer.annual_revenue) / 1000).toLocaleString()}K/yr
      </span>,
    );
  }
  if (customer.website) {
    const href = /^https?:\/\//i.test(customer.website) ? customer.website : `https://${customer.website}`;
    bits.push(
      <a key="web" href={href} target="_blank" rel="noreferrer" className="text-ocean-blue hover:underline">
        {customer.website.replace(/^https?:\/\//i, "")}
      </a>,
    );
  }
  if (bits.length === 0) return null;

  return (
    <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-1.5">
      <BuildingOfficeIcon className="w-3.5 h-3.5 text-gray-400 shrink-0" />
      {bits.map((b, i) => (
        <span key={i} className="flex items-center gap-1.5">
          {i > 0 && <span className="text-gray-300 dark:text-gray-600">·</span>}
          {b}
        </span>
      ))}
    </p>
  );
}

// ───────────────────────── Opening script (setter cold-dial) ─────────────────
// Setters dial cold LIST leads (Aged / UCC / Trigger) from the New-Lead pipeline,
// answer, then open the merchant here. Those sources now DO map to a playbook —
// the Cold Dial flow — and this card is the same opener in quick-toggle form,
// interpolated with the real merchant's name: it reads the deal's lead_source,
// auto-selects the matching variant, and still lets the setter flip by hand.
//
// The opener copy itself lives in src/data/playbooks.ts (coldDialOpener) so this
// card and the Cold Dial playbook's step 2 can never drift into two different
// scripts for the same call. Edit it THERE, and read the compliance rules baked
// into that block before you do.
type LeadType = ColdDialVariant;

/** Which cold-dial script a deal's lead_source calls for — null for inbound /
 * live-transfer sources that carry their OWN step-1 opener (we never double up,
 * and never assert cold outreach on an inbound lead). */
function coldDialLeadType(src: string | null | undefined): LeadType | null {
  const s = (src ?? "").trim().toLowerCase();
  if (!s) return null;
  if (s.endsWith("_list")) {
    if (s.startsWith("ucc")) return "ucc";
    if (s.startsWith("aged")) return "aged";
    if (s.startsWith("trigger")) return "trigger";
  }
  if (s === "ucc_lead") return "ucc";
  if (s === "ph_setter" || s === "cold_call") return "ucc"; // generic cold dial → UCC opener
  // Origin unknown (GHL-created contact). We can't claim a filing we don't have,
  // so this gets the opener that ASKS how they came in.
  if (s === "ghl_other") return "neutral";
  return null;
}

interface ScriptCopy { label: string; opener: string; qualify: string[]; transition: string; }

/** STARTER copy — a starting point, not final. [YOU] = the setter's name. */
function buildScripts(firstName: string, business: string): Record<LeadType, ScriptCopy> {
  const you = "[YOU]";
  const opener = (v: ColdDialVariant) => coldDialOpener(v, firstName, business, you);
  return {
    aged: {
      label: COLD_DIAL_VARIANT_LABEL.aged,
      opener: opener("aged"),
      qualify: [
        `Is the business still looking for additional working capital?`,
        `Roughly what are the monthly deposits running these days?`,
        `And how much capital would actually move the needle for you?`,
      ],
      transition:
        `Great — based on that, I think we can help. The next step is a quick application and your last 4 `
        + `months of bank statements; it takes about ten minutes, and there's no impact to your credit just `
        + `to see what you qualify for.`,
    },
    ucc: {
      label: COLD_DIAL_VARIANT_LABEL.ucc,
      opener: opener("ucc"),
      qualify: [
        `Are you open to additional working capital right now?`,
        `About how many advances or positions are you carrying at the moment?`,
        `What are the monthly deposits running — and how much are you looking for?`,
      ],
      transition:
        `Based on that you may qualify for more, and in a lot of cases we can improve on the terms you already `
        + `have. Next step is a short application and your recent bank statements — no impact to your credit just `
        + `to see the offers.`,
    },
    trigger: {
      label: COLD_DIAL_VARIANT_LABEL.trigger,
      opener: opener("trigger"),
      qualify: [
        `What would the capital be for — growth, equipment, payroll, covering a gap?`,
        `What are the monthly deposits running right now?`,
        `And how much are you looking to get?`,
      ],
      transition:
        `Perfect — that's exactly what we do. The fastest path is a quick application plus your last 4 months `
        + `of bank statements; most owners see options within 24–48 hours, and checking has no impact on your credit.`,
    },
    neutral: {
      label: COLD_DIAL_VARIANT_LABEL.neutral,
      opener: opener("neutral"),
      qualify: [
        `Are you looking for working capital for the business right now?`,
        `How long has it been running, and roughly what are the monthly deposits?`,
        `Are you carrying any advances at the moment — anybody pulling daily or weekly?`,
      ],
      transition:
        `Got it — that's exactly what we do. The next step is a short application and your last 4 months of `
        + `bank statements; there's no impact to your credit just to see what you qualify for.`,
    },
  };
}

function OpeningScriptCard({ deal }: { deal: DealWithCustomer }) {
  const auto = coldDialLeadType(deal.lead_source);
  // Manual override — reset whenever the loaded deal changes so a new merchant
  // never inherits the last one's toggle. Falls back to UCC (the generic opener).
  const [pick, setPick] = useState<LeadType | null>(null);
  useEffect(() => { setPick(null); }, [deal.id]);
  const [open, setOpen] = useState(true);
  useEffect(() => { setOpen(true); }, [deal.id]);

  // Only for cold-dial list leads — inbound / live-transfer deals carry their own
  // scripted step 1, so this card stays out of their way entirely.
  if (!auto) return null;

  const selected: LeadType = pick ?? auto;
  const firstName = deal.customer?.first_name?.trim() || "there";
  const business = deal.customer?.business_name?.trim() || "your business";
  const scripts = buildScripts(firstName, business);
  const s = scripts[selected];
  const isAuto = pick === null || pick === auto;

  return (
    <div className="mt-3 rounded-xl border border-ocean-blue/40 bg-ocean-blue/5 dark:bg-ocean-blue/10 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-ocean-blue/20 dark:border-ocean-blue/30">
        <PhoneIcon className="w-4 h-4 text-ocean-blue shrink-0" />
        <span className="font-semibold text-sm text-gray-900 dark:text-white">Opening script</span>
        <span
          className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
          title="Auto-selected from this lead's type (deals.lead_source). Toggle below to override."
        >
          {isAuto ? `Auto: ${scripts[auto].label}` : `Manual: ${s.label}`}
        </span>
        {/* Variant toggle — auto-selected, but the setter always drives. */}
        <div className="flex items-center gap-1 ml-auto">
          {(Object.keys(scripts) as LeadType[]).map((t) => {
            const on = t === selected;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setPick(t)}
                title={`Read the ${scripts[t].label} opener`}
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition-colors ${
                  on
                    ? "bg-ocean-blue text-white border-ocean-blue"
                    : "bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-ocean-blue/10"
                }`}
              >
                {t === auto && <span className="mr-0.5">★</span>}{scripts[t].label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            title={open ? "Hide the script" : "Show the script"}
            className="text-[11px] font-medium px-2 py-1 rounded-full text-gray-500 dark:text-gray-400 hover:bg-white dark:hover:bg-gray-700"
          >
            {open ? "hide" : "show"}
          </button>
        </div>
      </div>

      {open && (
        <div className="px-4 py-3 space-y-3">
          {/* OPENER */}
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wide text-ocean-blue mb-1">Opener</div>
            <div className="flex gap-2 rounded-md bg-white/70 dark:bg-gray-800/60 border-l-4 border-ocean-blue px-3 py-2">
              <ChatBubbleLeftRightIcon className="w-4 h-4 text-ocean-blue shrink-0 mt-0.5" />
              <p className="text-sm italic text-gray-800 dark:text-gray-100">"{s.opener}"</p>
            </div>
          </div>

          {/* QUALIFY */}
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wide text-ocean-blue mb-1">Qualify</div>
            <ul className="space-y-1 text-sm text-gray-700 dark:text-gray-300 list-disc pl-5">
              {s.qualify.map((q, i) => (
                <li key={i} className="italic">"{q}"</li>
              ))}
            </ul>
          </div>

          {/* TRANSITION */}
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wide text-ocean-blue mb-1">Transition to next step</div>
            <div className="flex gap-2 rounded-md bg-white/70 dark:bg-gray-800/60 border-l-4 border-emerald-500 px-3 py-2">
              <ChatBubbleLeftRightIcon className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <p className="text-sm italic text-gray-800 dark:text-gray-100">"{s.transition}"</p>
            </div>
          </div>

          <p className="text-[11px] text-gray-500 dark:text-gray-400">
            Starting-point copy — read it your own way. <b>[YOU]</b> = your name. An MCA is a purchase of future
            receivables, not a loan; never call it one on the call.
          </p>
        </div>
      )}
    </div>
  );
}

function DealContextBar({ deal, pipeline, campaign, onClear, onAdvance, onRefresh, openCloseDeal, openEditLead, splits, hasCloser, splitsUnreadable, showEconomics, canReassign, closerOptions, canClaim, onAssignCloser, myProfileId, onSendPartial, onSendDocs, onFillApplication, onNotify }: { deal: DealWithCustomer; pipeline: "mca" | "vcf"; campaign: Campaign | null; onClear: () => void; onAdvance: (stageKey: string) => void; onRefresh: () => void; openCloseDeal: () => void; openEditLead: () => void; splits: CloserSplits; hasCloser: boolean; splitsUnreadable: string | null; showEconomics: boolean; canReassign: boolean; closerOptions: CloserOption[]; canClaim: boolean; onAssignCloser: (profileId: string | null) => void; myProfileId: string | null; onSendPartial: () => void; onSendDocs: () => void; onFillApplication: () => void; onNotify: (text: string, tone?: "ok" | "error") => void }) {
  const { stages, stageCount, idx, cfg, inPlay, myCut } = dealMoneyStats(deal, pipeline, splits);
  const terminal = TERMINAL.includes(deal.status);
  const closerName = deal.closer
    ? `${deal.closer.first_name || ""} ${deal.closer.last_name || ""}`.trim()
    : null;
  const isMine = !!myProfileId && deal.assigned_closer_id === myProfileId;

  // ONE ghl-docs-status fetch for the whole bar — feeds both the e-sign chips and
  // the Documents button's "· N out / N signed" suffix, so a doc out for signature
  // is never invisible behind "Documents (0)". (The full DocsBack panel below keeps
  // its own fetch; it also pulls uploads + the signed-app banner.)
  const ghlContactId = deal.ghl_contact_id;
  const [docGroups, setDocGroups] = useState<DocGroup[] | null>(null);
  useEffect(() => {
    if (!ghlContactId) { setDocGroups(null); return; }
    let cancelled = false;
    setDocGroups(null);
    supabase.functions.invoke("ghl-docs-status", { body: { ghl_contact_id: ghlContactId } })
      .then(({ data }) => {
        if (cancelled || data?.error) return;
        setDocGroups(groupDocs((data?.documents ?? []) as GhlDoc[]));
      })
      .catch(() => { /* the full panel below surfaces errors; the bar stays quiet */ });
    return () => { cancelled = true; };
  }, [ghlContactId]);
  const esign = docGroups
    ? {
        out: docGroups.filter((g) => !g.latest.signed).length,
        signed: docGroups.filter((g) => g.latest.signed).length,
      }
    : null;

  // The PERSON on the call — shown alongside the business name only when we have a
  // name AND it isn't already what the header title is showing (dealName prefers
  // the business name, so this fills in "who am I talking to" without duplicating).
  const personName = [deal.customer?.first_name, deal.customer?.last_name].filter(Boolean).join(" ").trim();
  const showPerson = !!personName && personName !== dealName(deal);

  // ── Merchant reference (prefilled from the UCC-sourced record) ──
  // Full mailing address + the merchant's existing open MCA positions, so a setter
  // opens the deal already seeing who they're calling and what stack they carry.
  const addrLine1 = deal.customer?.address_street?.trim() || "";
  const addrLine2 = [deal.customer?.address_city, deal.customer?.address_state, deal.customer?.address_zip]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join(", ");
  const fullAddress = [addrLine1, addrLine2].filter(Boolean).join(", ");

  return (
    <div className="mb-6 rounded-xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-900/15 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <UserCircleIcon className="w-9 h-9 text-emerald-600 dark:text-emerald-400" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold text-gray-900 dark:text-white">{dealName(deal)}</p>
              {/* WHO you're talking to — the contact's name next to the business,
                  same spirit as the My Day card line. Only when it adds something
                  the title isn't already showing. */}
              {showPerson && (
                <span
                  className="inline-flex items-center gap-1 text-[13px] font-medium text-gray-600 dark:text-gray-300"
                  title="The contact on this deal"
                >
                  <UserIcon className="w-3.5 h-3.5 text-gray-400" /> {personName}
                </span>
              )}
              {/* THE GLANCEABLE VERDICT: has anyone ACTUALLY had a conversation with
                  this merchant? spoke_at is the honest signal (a human call
                  disposition or a ≥120s call), not contacted_at (any ≥30s pickup).
                  Emerald ✓ with the first-conversation timestamp when we've talked;
                  a subdued "never spoken to — N attempts" once we've TRIED and
                  haven't; nothing on an untouched deal (not worked yet ≠ never spoken). */}
              {(() => {
                const attempts = deal.contact_attempts ?? 0;
                const attempted = attempts > 0 || !!deal.first_attempt_at;
                if (deal.spoke_at) {
                  return (
                    <span
                      className="inline-flex items-center gap-1 text-[12px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                      title="A human confirmed a conversation, or a call ran 2+ minutes. This is the truthful 'we've talked to them' signal — stronger than 'contacted'."
                    >
                      🗣 Spoke ✓ (first conversation {dateTimeET(deal.spoke_at)})
                    </span>
                  );
                }
                if (attempted) {
                  return (
                    <span
                      className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400"
                      title="We've tried, but no confirmed conversation yet — no human disposition and no call over 2 minutes."
                    >
                      🔇 Never spoken to{attempts > 0 ? ` — ${attempts} attempt${attempts === 1 ? "" : "s"}` : ""}
                    </span>
                  );
                }
                return null;
              })()}
              {/* One-tap dropped-handoff flag — the fast path at the top of the deal,
                  next to the spoke verdict. Live transfers only. */}
              {deal.lead_source === "live_transfer" && <HandoffDropBarChip deal={deal} />}
              <button
                onClick={openEditLead}
                title="Fix or add the lead's info — name, business name, email, phone"
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-white dark:hover:bg-gray-700"
              >
                <PencilSquareIcon className="w-3.5 h-3.5" /> Edit lead info
              </button>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1.5 flex-wrap">
              {/* The number DIALS — same VibeReach-first link as the My Day cards
                  (its call button records + auto-audits), tiny tel: fallback for a
                  real softphone. Clicking also arms the delayed call-sync so the
                  attempt logs without waiting for the 5-minute sweep. */}
              {deal.customer?.phone ? (
                deal.ghl_contact_id ? (
                  <>
                    <a
                      href={`https://app.vibereach.io/v2/location/t7NmVR4WCy927j4Zon4b/contacts/detail/${deal.ghl_contact_id}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => {
                        const gid = deal.ghl_contact_id, did = deal.id;
                        [30_000, 150_000].forEach((delay) =>
                          setTimeout(() => {
                            supabase.functions
                              .invoke("ghl-call-history", { body: { ghl_contact_id: gid, deal_id: did } })
                              .catch(() => { /* sweep will catch it */ });
                          }, delay),
                        );
                      }}
                      className="inline-flex items-center gap-1 font-semibold text-ocean-blue hover:underline"
                      title="Open in VibeReach — its call button dials, records, and auto-logs"
                    >
                      <PhoneIcon className="w-3.5 h-3.5" />
                      {deal.customer.phone}
                    </a>
                    <a
                      href={`tel:${deal.customer.phone.replace(/[^+\d]/g, "")}`}
                      className="text-[10px] text-gray-400 hover:text-ocean-blue"
                      title="Dial with this device's phone app instead"
                    >
                      ☎ device
                    </a>
                  </>
                ) : (
                  <span>{deal.customer.phone}</span>
                )
              ) : null}
              {deal.customer?.phone && deal.customer?.email && <span>·</span>}
              {deal.customer?.email && <span>{deal.customer.email}</span>}
              {!deal.customer?.phone && !deal.customer?.email && <span>No contact info yet</span>}
              {/* PRIMARY **OR** ADDITIONAL. A merchant with an address only in
                  additional_emails is reachable, and the banner used to tell the
                  closer to go find an email that was already on the record. */}
              {!deal.customer?.email && (deal.customer?.additional_emails?.length ?? 0) > 0 && (
                <span className="text-gray-500 dark:text-gray-400">
                  {deal.customer?.additional_emails?.[0]}{" "}
                  <span className="text-[10px]">(additional — set a primary to send the application)</span>
                </span>
              )}
              {!deal.customer?.email && (deal.customer?.additional_emails?.length ?? 0) === 0 && (
                <span className="text-amber-600 dark:text-amber-400">— add an email so you can send the application</span>
              )}
            </p>

            {/* Address — prefilled from the UCC-sourced record. Subtle, read-only. */}
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
              <MapPinIcon className="w-3.5 h-3.5 text-gray-400 shrink-0" />
              {fullAddress ? <span>{fullAddress}</span> : <span className="text-gray-400 dark:text-gray-500">No address on file</span>}
            </p>

            {/* Firmographics — what the list already knew about the business, so the
                closer isn't asking questions the record answers. Every field is
                independently optional (entity_type and website are null on the whole
                book today, industry/employees only on Lead Machine deals), so this
                renders piecewise and disappears entirely when nothing is known
                rather than showing a row of dashes. */}
            <MerchantFirmographics customer={deal.customer} />

            {/* Existing MCA positions — the merchant's current open advances. Seeded
                from UCC for UCC-sourced leads; non-UCC leads (Google Ads, live
                transfers) start empty. Staff can enter/correct by hand or re-pull
                from UCC right here. */}
            <ExistingPositionsCard deal={deal} onRefresh={onRefresh} />

            {/* Who gets paid for this deal. Unassigned = nobody, so it's a red
                chip with the fix RIGHT HERE — a closer never leaves this screen. */}
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {/* WHERE THIS LEAD CAME FROM — first chip in the row, because it
                  decides which script is truthful. A UCC lead is a cold dial
                  (they never contacted us); a website lead did request funding.
                  Reading the wrong one at a merchant is a compliance problem, so
                  the setter can always see which they're holding. One canonical
                  map (src/lib/sourceLabel.ts) so this can't drift from My Day. */}
              {(() => {
                const src = sourceMeta(deal.lead_source);
                return (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${SOURCE_TONE_CLASS[src.tone]}`}
                    title={`Lead source: ${deal.lead_source || "not set"} — it decides which opening script is truthful for this merchant`}
                  >
                    {src.label}
                  </span>
                );
              })()}

              {deal.assigned_closer_id ? (
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                  title="The closer this deal is attributed to — drives commission and analytics"
                >
                  🧑‍💼 {`Closer: ${closerName || "Assigned"}`}{isMine ? " · you" : ""}
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
                  title="No closer owns this deal — it can't pay a commission and won't show in closer analytics"
                >
                  ⚠ Unassigned
                </span>
              )}

              {/* A closer may CLAIM an unassigned deal — never take someone else's. */}
              {!deal.assigned_closer_id && canClaim && (
                <button
                  onClick={() => onAssignCloser(myProfileId)}
                  title="Attribute this deal to you — your commission and your numbers"
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full border border-emerald-400 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-white dark:hover:bg-gray-700"
                >
                  This is mine
                </button>
              )}

              {/* Admin/super: hand the deal to any active closer. */}
              {canReassign && (
                <select
                  value={deal.assigned_closer_id ?? ""}
                  onChange={(e) => onAssignCloser(e.target.value || null)}
                  title="Assign or reassign the owning closer"
                  className="text-[11px] rounded-full border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 px-2 py-0.5"
                >
                  <option value="">Unassigned</option>
                  {closerOptions.map((c) => (
                    <option key={c.closerId} value={c.profileId}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}

              {/* Portal access — a merchant with no portal account can't sign in,
                  can't upload, can't e-sign. The state AND the one-click fix live
                  here so the closer never leaves the playbook to grant access. */}
              {deal.customer?.id && <PortalAccessChip customerId={deal.customer.id} />}
              {/* Send portal invite as a FIRST-CLASS button (not just buried in the
                  chip popover) — the one press that grants portal access, right on
                  the bar. The chip above still shows/repairs the access STATE. */}
              {deal.customer?.id && <PortalInviteButton customerId={deal.customer.id} compact />}
              {/* Every document on the deal — view, upload, and "what is this?" per
                  file — without leaving the playbook. */}
              {deal.customer?.id && (
                <DealDocumentsButton customerId={deal.customer.id} merchantName={dealName(deal)} esign={esign} />
              )}
              {/* Send any document RIGHT NOW, at any stage — the application paths
                  plus the registered agreements (broker/TCPA consent). */}
              <AdHocSendMenu dealId={deal.id} merchantEmail={deal.customer?.email} ghlContactId={deal.ghl_contact_id} />
              {/* The two links people actually ask for, BESIDE the full menu and
                  not inside it. Send docs stays because the playbook is where
                  someone decides what to send; these are for when they already
                  know, which is most of the time. */}
              <MerchantLinks
                ghlContactId={deal.ghl_contact_id}
                customerId={deal.customer_id}
                merchantEmail={deal.customer?.email}
                // MCA-family deals ask for statements with the Plaid-first
                // request beside it — one way. VCF keeps its own flow.
                hideUpload={deal.deal_type !== "vcf"}
              />
              {deal.deal_type !== "vcf" && (
                <RequestBankStatements
                  presentation="modal"
                  dealId={deal.id}
                  customerId={deal.customer_id}
                  merchantFirstName={deal.customer?.first_name}
                  merchantEmail={deal.customer?.email}
                  businessName={deal.customer?.business_name}
                  doNotContact={deal.customer?.do_not_contact}
                />
              )}
              {/* Connect-Bank link as a FIRST-CLASS chip (it also lives in Send
                  docs, but was too buried to find) — one tap mints + copies the
                  link to text; verifies revenue in ~60s. */}
              <ConnectBankBarChip dealId={deal.id} customerId={deal.customer_id} />
              {/* "Take me off your list" — one press honors it. Flips DND on the
                  GHL contact so the dialer can't call or text them again. Inline
                  two-step confirm; does NOT close the deal. */}
              <AddToDndChip
                dealId={deal.id}
                ghlContactId={deal.ghl_contact_id}
                alreadyDnd={deal.customer?.do_not_contact}
                onNotify={onNotify}
                onRefresh={onRefresh}
              />
              {/* Signature status at a glance — did they sign the disclosure + the
                  application? Fed by the bar's single ghl-docs-status fetch above. */}
              {deal.ghl_contact_id && <DocsBackChips groups={docGroups} />}

              {/* TEXT the merchant without leaving the deal — inline compose that
                  sends through our real JMP path (sms-send), with the connect-bank
                  / upload / signing links one tap from the message body (same
                  builders the email and copy paths use). */}
              <TextMerchantPanel
                dealId={deal.id}
                customerId={deal.customer?.id}
                merchantPhone={deal.customer?.phone}
                additionalPhones={deal.customer?.additional_phones ?? []}
                merchantEmail={deal.customer?.email}
                merchantFirstName={deal.customer?.first_name}
                businessName={deal.customer?.business_name}
                ghlContactId={deal.ghl_contact_id}
                onSent={onRefresh}
              />
              {/* Every note on the deal — full history + add box, and new notes
                  post to the GHL contact. Notes used to log invisibly and never
                  reach GHL; this is where they live now. */}
              {deal.customer?.id && <DealNotesButton dealId={deal.id} customerId={deal.customer.id} />}
              <LeadGradeChip grade={deal.lead_grade} expectedValue={deal.expected_value} reasons={deal.score_reasons} />
              {/* A DEAD merchant email is worth more than a warning — it's the whole
                  deal. A vendor-supplied mailbox that never existed (or that already
                  hard-bounced) will reject the application, the docs and every e-sign.
                  Verified at intake; silent unless the address is actually a problem;
                  and the fix — a new address — is one input box away, right here. */}
              {deal.customer?.id && <EmailHealthChip customerId={deal.customer.id} />}
              {/* Email the merchant WITHOUT leaving the playbook. This is the 5-minute
                  speed-to-lead touch on a real-time lead — if it lives three screens
                  away in Comms, it doesn't get sent inside the window. */}
              <EmailMerchantPanel
                dealId={deal.id}
                merchantEmail={deal.customer?.email}
                additionalEmails={deal.customer?.additional_emails ?? []}
                merchantFirstName={deal.customer?.first_name}
                businessName={deal.customer?.business_name}
                leadSource={deal.lead_source}
                bestTime={
                  (deal as unknown as { lead_qual?: Record<string, unknown> | null }).lead_qual?.[
                    "best_time"
                  ] as string | undefined
                }
              />

              {/* Add/remove extra addresses that ride along as CC on every
                  merchant email + the application cover note — the owner's
                  bookkeeper, a second partner. Primary stays deal.customer.email. */}
              {deal.customer?.id && (
                <AdditionalEmailsEditor
                  customerId={deal.customer.id}
                  primaryEmail={deal.customer.email}
                  emails={deal.customer.additional_emails ?? []}
                  onRefresh={onRefresh}
                />
              )}

              {/* Extra cell numbers the merchant can be reached on — a second
                  cell, a partner's line. Primary stays deal.customer.phone. */}
              {deal.customer?.id && (
                <AdditionalPhonesEditor
                  customerId={deal.customer.id}
                  primaryPhone={deal.customer.phone}
                  phones={deal.customer.additional_phones ?? []}
                  ghlContactId={deal.ghl_contact_id}
                  onRefresh={onRefresh}
                />
              )}

              {/* Campaign attribution — a subtle chip with the code when it's
                  attached, a loud amber prompt (opens Edit lead → campaign picker)
                  when it isn't, so no deal quietly goes untracked. */}
              {campaign ? (
                <CampaignChip campaign={campaign} />
              ) : (
                <button
                  onClick={openEditLead}
                  title="This deal isn't attributed to any campaign — attach one so it's tracked"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-900/60"
                >
                  <ExclamationTriangleIcon className="w-3 h-3" /> No campaign — attach one
                </button>
              )}
            </div>

            {/* Which product(s) the merchant is shopping for — multi-select, at
                least one always on. Toggling a chip persists to the deal AND
                reconciles the product-* tags on the GHL contact. The chips ARE
                the display. */}
            <ProductsChips deal={deal} onRefresh={onRefresh} />

            {/* Send the application from the top of the deal too — the same three
                paths that live in the Application-Sent step, so a closer who's ready
                to send doesn't have to scroll down to the step to do it. */}
            <AppSendButtons
              size="sm"
              className="mt-2.5"
              onSendPartial={onSendPartial}
              onSendDocs={onSendDocs}
              onFillApplication={onFillApplication}
              doNotContact={deal.customer?.do_not_contact}
            />

            {/* The merchant said "call me Thursday at 3" — book it HERE, on the
                closer's only screen, rather than sending them to the Calendar to
                type it again. Booked state (and Reschedule / Cancel) replaces the
                button in place, so the agreed time is visible on every open. */}
            <BookAppointmentControl
              className="mt-2"
              dealId={deal.id}
              appointmentAt={deal.appointment_at}
              appointmentSyncedAt={deal.appointment_synced_at}
              appointmentSyncError={deal.appointment_sync_error}
              ownerUserId={myProfileId}
              onRefresh={onRefresh}
              onNotify={onNotify}
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          {/* The two numbers a closer sizes every call with — monthly revenue and the
              ask — plus the MULTIPLE between them (an advance sizes off ~70-120% of
              monthly revenue, so ≤1.2× is in range, ≤1.5× a stretch, beyond that the
              first job is resetting the ask). Mirrors the My Day card line + thresholds. */}
          {(() => {
            const rev = Number(deal.customer?.monthly_revenue ?? 0);
            const ask = Number(deal.amount_requested ?? 0);
            if (!rev && !ask) return null;
            /* DERIVED, not measured: UCC-sourced records carry an annual figure and
               monthly is annual/12. Detected arithmetically rather than by a flag,
               because the 158 customers who have monthly WITHOUT an annual got
               theirs from a real qualification — labelling those "estimated" would
               be its own lie. Only the both-present-and-consistent case is marked. */
            const annual = Number(deal.customer?.annual_revenue ?? 0);
            const derivedMonthly = annual > 0 && rev > 0 && Math.abs(rev - annual / 12) < 1;
            const mult = rev > 0 && ask > 0 ? ask / rev : null;
            const tone =
              mult === null ? "text-gray-500 dark:text-gray-400"
              : mult <= 1.2 ? "text-emerald-600 dark:text-emerald-400"
              : mult <= 1.5 ? "text-amber-600 dark:text-amber-400"
              : "text-red-600 dark:text-red-400";
            return (
              <span
                className="text-xs font-semibold px-2.5 py-1 rounded-full bg-gray-100 text-gray-700 dark:bg-gray-700/60 dark:text-gray-200"
                title="Monthly revenue vs. the ask — an advance sizes off ~70-120% of monthly revenue"
              >
                {rev > 0 && (
                  <>
                    <b>${Math.round(rev / 1000)}K</b>/mo
                    {/* When monthly is annual/12 rather than a measured figure, say
                        so HERE — this chip is what a closer sizes the advance off,
                        so an estimate presented as measured is the one place the
                        distinction actually costs money. */}
                    {derivedMonthly && <span className="ml-0.5 font-normal opacity-70">(est.)</span>}
                  </>
                )}
                {rev > 0 && ask > 0 && " · "}
                {ask > 0 && <>asking <b>${Math.round(ask / 1000)}K</b></>}
                {mult !== null && (
                  <span className={`ml-1 ${tone}`}>
                    ({mult.toFixed(1)}×{mult > 1.5 ? " — reset the ask" : ""})
                  </span>
                )}
              </span>
            );
          })()}
          {deal.amount_requested ? (
            <>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                title="Potential gross commission at the requested amount (amount × points)">
                ≈ ${Math.round(inPlay).toLocaleString()} in play
              </span>
              {/* Personal cut + split % — management only. The "$ in play" chip
                  above is the DEAL's size and stays visible to setters. */}
              {showEconomics && (
                <span className={`text-xs font-semibold px-2.5 py-1 rounded-full text-white ${splitsUnreadable ? "bg-slate-500 dark:bg-slate-600" : "bg-emerald-600 dark:bg-emerald-600"}`}
                  title={splitsUnreadable
                    ? `We couldn't read your commission split (${splitsUnreadable}), so this is the ${splits.company_lead_split}% DEFAULT, not your rate. Don't quote this figure.`
                    : `Your cut at your ${splits.company_lead_split}% company-lead split${hasCloser ? "" : " (default rate)"}`}>
                  your cut ≈ ${Math.round(myCut).toLocaleString()}
                  <span className="ml-1 font-normal opacity-90">
                    {splitsUnreadable
                      ? `· ⚠ split unreadable — ${splits.company_lead_split}% default shown`
                      : `· ${splits.company_lead_split}% company-lead split`}
                  </span>
                </span>
              )}
            </>
          ) : null}
          <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${cfg?.bgColor} ${cfg?.color}`}>
            {idx >= 0 ? `Stage ${idx + 1} of ${stageCount} — ` : ""}
            {cfg?.label ?? deal.status}
          </span>
          <Link
            to={`/admin/deals/${deal.id}`}
            className="text-xs px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-gray-700"
          >
            Full deal page
          </Link>
          {!terminal && (
            <button
              onClick={openCloseDeal}
              title="Close this deal — nurture, declined, or dead"
              className="text-xs px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-gray-700"
            >
              Close deal…
            </button>
          )}
          <button
            onClick={onClear}
            title="Work a different lead"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-white dark:hover:bg-gray-700"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Animated pipeline — shows where the lead is; click any stage to move it there.
          Forward fires that stage's automation; backward (admins) rewinds silently. */}
      <div className="mt-4 rounded-lg bg-white/70 dark:bg-gray-800/60 border border-emerald-200 dark:border-emerald-800 px-3 py-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Where this lead is in the pipeline</span>
          <span className="text-[11px] text-gray-400">Click any stage — forward fires its automation; an earlier stage moves the lead back (admins, sends nothing)</span>
        </div>
        {/* Use the SAME terminal-filtered stages as the badge (no "Nurture" node —
            that's a close-deal off-ramp, not a forward step), so the stepper count
            matches the "N/12" badge instead of showing a phantom 13th stage. */}
        <PipelineFlow pipeline={{ ...PIPELINES[pipeline], stages }} currentKey={deal.status} onStageClick={onAdvance} terminal={terminal} />
      </div>
      <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
        You're working this lead. Fill in each step below — it saves to the deal, logs the call, and advances the stage. Or
        click a stage above to jump the lead there.
      </p>

      {/* Business research (Firecrawl). VERIFY & SAVE enabled here: the closer can
          confirm a found value onto the merchant record (customers + GHL contact)
          right from the playbook — per-field "✓ Use this" or "Confirm all". The
          application modal keeps its own side-by-side draft-fill flow. */}
      <div className="mt-3">
        <EnrichmentCard
          dealId={deal.id}
          customerId={deal.customer_id}
          enableConfirm
          onSendPartial={onSendPartial}
          onSendDocs={onSendDocs}
          onFillApplication={onFillApplication}
          doNotContact={deal.customer?.do_not_contact}
        />
      </div>
    </div>
  );
}

// ───────────────────────── Lead quick-edit modal ─────────────────────────
// The live-transfer intake captures the bare minimum (first name + cell), so a
// closer often needs to fix a wrong business name or add the email that later
// steps require. This edits EXACTLY those intake fields — the same ones on
// PlaybookCapture (name / business / business email / cell) — nothing else. The
// deal already carries the slim customer projection with all five, so no extra
// fetch is needed; we write straight to the customers table and refresh the deal.
function LeadQuickEditModal({ deal, onClose, onSaved }: { deal: DealWithCustomer; onClose: () => void; onSaved: () => void }) {
  const c = deal.customer;
  const [firstName, setFirstName] = useState(c?.first_name ?? "");
  const [lastName, setLastName] = useState(c?.last_name ?? "");
  const [businessName, setBusinessName] = useState(c?.business_name ?? "");
  const [email, setEmail] = useState(c?.email ?? "");
  /* The other addresses on the record. Editable only by promotion (below) — a
     promoted address leaves this list and the displaced primary joins it, so no
     address the merchant gave us is ever silently dropped. */
  const [extraEmails, setExtraEmails] = useState<string[]>(c?.additional_emails ?? []);
  const [phone, setPhone] = useState(c?.phone ?? "");
  /* THE ASK. One field, one column: deals.amount_requested — the same number the
     header chip ("asking $75K"), the "$ in play" commission estimate, the funder
     matcher, the underwriter and the merchant's application all read. It was
     previously editable ONLY inside the application modal, so an owner who fixed
     the ask anywhere else fixed nothing. Seeded from the deal, so a blank box is a
     deliberate clear ("we don't know yet") and is saved as such. */
  const [amountRequested, setAmountRequested] = useState(
    deal.amount_requested != null ? String(deal.amount_requested) : "",
  );
  // Advanced (deal) fields — these live on the DEAL, not the customer.
  const [market, setMarket] = useState<Market | "">((deal.market as Market | null) ?? "");
  const [leadSource, setLeadSource] = useState(deal.lead_source ?? "");
  const [campaignId, setCampaignId] = useState(deal.campaign_id ?? "");
  const [closerId, setCloserId] = useState(deal.assigned_closer_id ?? "");
  const [moreOpen, setMoreOpen] = useState(false);
  // Option sources for the advanced selects (loaded on open, mirroring the intake).
  const [closers, setClosers] = useState<{ id: string; user_id: string | null; first_name: string | null; last_name: string | null }[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load closers + campaigns the same way PlaybookCapture does.
  useEffect(() => {
    listCampaigns().then(setCampaigns).catch(() => setCampaigns([]));
    supabase
      .from("closers")
      .select("id, user_id, first_name, last_name")
      .eq("status", "active")
      .order("first_name", { ascending: true })
      .then(({ data }) => setClosers(data || []));
  }, []);

  /* Attachable = OPEN, which is `active` OR `planned` — not `active` alone.
     `planned` is what every dial campaign is created as and nothing server-side
     ever flips it, so an active-only list omits exactly the campaigns the Lead
     Machine is minting. That's the bug the owner hit: the deal WAS attributed and
     campaignId below held the right id, but the <select> had no <option> matching
     it, so the browser fell back to "Select a campaign…" and the screen claimed
     the lead was untracked. */
  const attachableCampaigns = useMemo(
    () => campaigns.filter((cp) => cp.status === "active" || cp.status === "planned"),
    [campaigns],
  );

  /* Whatever this deal ALREADY carries must be renderable regardless of status —
     a campaign since paused or completed is still the deal's truth, and a select
     that can't show its own value is how attribution gets silently re-pointed. */
  const currentCampaign = useMemo(
    () => (campaignId ? (campaigns.find((cp) => cp.id === campaignId) ?? null) : null),
    [campaigns, campaignId],
  );
  const campaignOptions = useMemo(
    () =>
      currentCampaign && !attachableCampaigns.some((cp) => cp.id === currentCampaign.id)
        ? [currentCampaign, ...attachableCampaigns]
        : attachableCampaigns,
    [currentCampaign, attachableCampaigns],
  );
  const campaignRequired = attachableCampaigns.length > 0;

  // Same required set as the intake — plus last name (confirmed required to save)
  // and the campaign when there's an active one to attach.
  const canSave =
    firstName.trim() !== "" && lastName.trim() !== "" && email.trim() !== "" && phone.trim() !== "" &&
    (!campaignRequired || campaignId !== "");

  async function save() {
    if (!canSave) {
      setError(
        campaignRequired && campaignId === ""
          ? "Attach a campaign — every lead must be tracked. Pick one below, or create it under Campaigns."
          : "First name, last name, business email, and cell phone are all required.",
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Customer identity → customers table.
      await mustWrite(
        "update lead",
        supabase
          .from("customers")
          .update({
            first_name: firstName.trim(),
            last_name: lastName.trim(),
            business_name: businessName.trim() || null,
            email: email.trim(),
            // Written so a promotion actually persists; unchanged when nobody promoted.
            additional_emails: extraEmails.filter((a) => a && a !== email.trim()),
            phone: normalizePhoneForStorage(phone.trim()),
          })
          .eq("id", deal.customer_id),
      );
      // Attribution / routing + THE ASK → the DEAL.
      const askRaw = amountRequested.replace(/[$,\s]/g, "").trim();
      const askNum = askRaw === "" ? null : Number(askRaw);
      if (askNum !== null && (!Number.isFinite(askNum) || askNum < 0)) {
        setError("Requested amount must be a number (or blank).");
        setSaving(false);
        return;
      }
      await mustWrite(
        "update deal routing",
        supabase
          .from("deals")
          .update({
            market: market || null,
            lead_source: leadSource || null,
            campaign_id: campaignId || null,
            assigned_closer_id: closerId || null,
            amount_requested: askNum,
          })
          .eq("id", deal.id),
      );

      // Push the edited identity to the deal's EXISTING GHL contact so delivery
      // (the MCA 04 e-sign automation, cover notes) follows the fix — GHL is the
      // delivery system. This UPDATES the linked contact by id (never upsert-by-
      // email, which forks a second contact). If GHL rejects the email because
      // another contact already holds it, we surface that clearly WITHOUT rolling
      // back the DB save (the local record is correct; only GHL couldn't follow).
      try {
        const { data: sync, error: syncErr } = await supabase.functions.invoke("sync-lead-to-ghl", {
          body: { customerId: deal.customer_id, dealId: deal.id },
        });
        if (syncErr) await invokeThrow(syncErr);
        const sres = sync as { error?: string; warning?: string } | null;
        if (sres?.error) throw new Error(sres.error);
        if (sres?.warning) {
          // Saved, but GHL couldn't take one field (e.g. a phone another contact
          // squats on). Keep the modal open so the closer sees it.
          setError(`Saved. Heads up: ${sres.warning}`);
          setSaving(false);
          return;
        }
      } catch (ge) {
        // DB save already landed — do NOT roll back. Tell the closer GHL didn't
        // follow so they know delivery may still go to the old contact/email.
        setError(
          `Saved locally, but the change didn't sync to GoHighLevel: ${ge instanceof Error ? ge.message : String(ge)} — GHL delivery (e-sign docs, emails) may still use the old info until this is resolved.`,
        );
        setSaving(false);
        return;
      }

      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the lead. Please try again.");
      setSaving(false);
    }
  }

  const Req = () => <span className="text-red-500">*</span>;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <PencilSquareIcon className="w-5 h-5 text-emerald-600" /> Edit lead info
          </h3>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          Fix or add what you captured at intake. <Req /> = required to save; the email is how you send the application.
        </p>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-gray-600 dark:text-gray-400">First name <Req /></span>
              <input className="input-field w-full mt-1" value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Jane" autoFocus />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Last name <Req /></span>
              <input className="input-field w-full mt-1" value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Doe" />
            </label>
          </div>
          <label className="block">
            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Business name <span className="text-gray-400">(optional)</span></span>
            <input className="input-field w-full mt-1" value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder="Acme Co." />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Business email <Req /></span>
            <input className="input-field w-full mt-1" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jane@acme.com" />
            {/* The other addresses already on the record. The modal bound the
                primary only, so a closer staring at "no email" had no way to see
                — let alone use — an address the customer row already held. One
                click promotes; the displaced primary is kept, never dropped. */}
            {(c?.additional_emails ?? []).filter((a) => a && a !== email).length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-gray-500 dark:text-gray-400">Also on file:</span>
                {(c?.additional_emails ?? [])
                  .filter((a) => a && a !== email)
                  .map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => {
                        const displaced = email.trim();
                        setEmail(a);
                        setExtraEmails((prev) => {
                          const next = prev.filter((x) => x !== a);
                          return displaced && !next.includes(displaced) ? [...next, displaced] : next;
                        });
                      }}
                      title={`Use ${a} as the primary email`}
                      className="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-ocean-blue/10 hover:text-ocean-blue"
                    >
                      {a} <span className="text-gray-400">· use</span>
                    </button>
                  ))}
              </div>
            )}
          </label>
          <label className="block">
            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Cell phone <Req /></span>
            <input className="input-field w-full mt-1" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 123-4567" />
          </label>

          {/* THE ASK — the one place to change what the merchant is asking for.
              Saves to deals.amount_requested, which every other surface reads. */}
          <label className="block">
            <span className="text-xs font-medium text-gray-600 dark:text-gray-400">
              Requested amount ($) <span className="text-gray-400">(optional)</span>
            </span>
            <input
              className="input-field w-full mt-1"
              type="number"
              min="0"
              step="1000"
              value={amountRequested}
              onChange={(e) => setAmountRequested(e.target.value)}
              placeholder="50000"
            />
            <span className="mt-1 block text-[11px] text-gray-500 dark:text-gray-400">
              {(() => {
                const ask = Number(amountRequested.replace(/[$,\s]/g, "")) || 0;
                const rev = Number(c?.monthly_revenue ?? 0);
                if (ask > 0 && rev > 0) {
                  const mult = ask / rev;
                  const tone = mult <= 1.2 ? "text-emerald-600 dark:text-emerald-400"
                    : mult <= 1.5 ? "text-amber-600 dark:text-amber-400"
                    : "text-red-600 dark:text-red-400";
                  return (
                    <>
                      <span className={tone}>{mult.toFixed(1)}× the ${Math.round(rev / 1000)}K/mo revenue{mult > 1.5 ? " — reset the ask" : ""}</span>
                      {" · "}
                    </>
                  );
                }
                return null;
              })()}
              This is <b>the ask</b> — it drives "asking $X", the $-in-play estimate, the funder match and the application.
            </span>
          </label>

          {/* Campaign — promoted OUT of "More details" so a deal that arrived
              untracked is fixed right here. Required when an active campaign
              exists; we keep whatever's already attached (no smart re-derive). */}
          <div className="rounded-lg border-2 border-ocean-blue/40 dark:border-ocean-blue/50 bg-ocean-blue/5 dark:bg-ocean-blue/10 p-3">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-900 dark:text-white">
                <MegaphoneIcon className="w-4 h-4 text-ocean-blue" /> Campaign {campaignRequired && <Req />}
              </span>
              <Link to="/admin/campaigns" className="text-[11px] font-medium text-ocean-blue hover:underline">
                Manage campaigns ↗
              </Link>
            </div>
            {campaignOptions.length > 0 ? (
              <select className="input-field w-full" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                <option value="">Select a campaign…</option>
                {campaignOptions.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {cp.code ? `${cp.code} — ${cp.name}` : cp.name}
                    {/* Says why a closed campaign is in the list, so it reads as
                        this deal's history rather than something newly pickable. */}
                    {cp.status !== "active" && cp.status !== "planned" ? ` (current — ${cp.status})` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex items-start gap-1.5 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  No campaigns to attach — this lead won't be tracked.{" "}
                  <Link to="/admin/campaigns" className="underline font-medium">Create one in Campaigns</Link>.
                </span>
              </div>
            )}
          </div>

          {/* Advanced routing/attribution — these save to the DEAL, not the
              customer. Collapsed by default so identity stays the fast path. */}
          <button
            type="button"
            onClick={() => setMoreOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
          >
            {moreOpen ? <ChevronUpIcon className="w-4 h-4" /> : <ChevronDownIcon className="w-4 h-4" />}
            More details (closer, market, source) — optional
          </button>

          {moreOpen && (
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Assigned closer</span>
                <select className="input-field w-full mt-1" value={closerId} onChange={(e) => setCloserId(e.target.value)}>
                  <option value="">Unassigned</option>
                  {closers.filter((cl) => cl.user_id).map((cl) => (
                    // value MUST be the profile id (deals.assigned_closer_id → profiles.id).
                    <option key={cl.id} value={cl.user_id!}>{cl.first_name} {cl.last_name}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Market</span>
                <select className="input-field w-full mt-1" value={market} onChange={(e) => setMarket(e.target.value as Market | "")}>
                  <option value="">Select market</option>
                  {Object.entries(MARKET_CONFIG).map(([v, cfg]) => (
                    <option key={v} value={v}>{cfg.label}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Lead source</span>
                {/* Options come from SOURCE_MAP (src/lib/sourceLabel.ts), never a list
                    typed here. The hand-written list this replaced omitted realtime_appt,
                    ghl_other, ucc_list, ph_setter and aged_list — 76% of the book — so
                    those deals rendered BLANK and invited a "repair" to the nearest
                    option, Live Transfer. leadSourceOptionsFor() always carries the row's
                    current value, so a real value can never present as unset again. */}
                <select className="input-field w-full mt-1" value={leadSource} onChange={(e) => setLeadSource(e.target.value)}>
                  <option value="">Select source</option>
                  {leadSourceOptionsFor(leadSource).map((o) => (
                    <option
                      key={o.value}
                      value={o.value}
                      title={o.isCurrent ? "This deal's current value — not a standard choice" : undefined}
                    >
                      {o.label}{o.isCurrent ? " (current)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            disabled={saving}
            className="text-sm px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving || !canSave}
            className="text-sm font-semibold px-4 py-2 rounded-lg bg-ocean-blue text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? "Saving…" : "Save lead info"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Close-deal modal ─────────────────────────
// A dignified exit: move the deal to a terminal state, capture WHY, and
// (for nurture/declined) let the GHL C/D sequences take over.

const CLOSE_OUTCOMES: { value: DealStatus; label: string; hint: string }[] = [
  { value: "nurture", label: "Nurture — long-term drip", hint: "Stays in the funnel; the re-engage sequence keeps checking in." },
  { value: "declined", label: "Declined by funders", hint: "Funders passed — the declined sequence works alternatives." },
  { value: "dead", label: "Dead — do not contact", hint: "Closes the file. No further automated outreach." },
];

// closed_reason (this dialog's own list) → lost_reason (the coded column that
// analyticsService and campaignAuditService count). Two vocabularies for one
// question is a merge nobody has done yet; until then this keeps the coded
// column populated without a second prompt. Anything unmapped falls to "other"
// rather than guessing.
// Mirrors public.closed_reason_to_lost_reason (20260930d) exactly. The database
// holds the same table so the 57-row recovery and this dialog cannot drift into
// two different answers for the same input — keep both in step.
function closeReasonToLostReason(reason: string): LostReason {
  switch (reason) {
    case "unresponsive": return "no_contact";
    case "docs_never_arrived": return "docs_not_provided";
    case "went_with_competitor": return "went_to_competitor";
    case "rate_too_high": return "rate_too_high";
    case "not_qualified": return "disqualified";
    // Stacking has no value of its own yet — promote it the moment a real row
    // picks it (see 20260930d). Until then this is the honest nearest fit.
    case "too_many_positions": return "disqualified";
    case "funders_declined": return "funders_declined_all";
    case "bogus_never_requested": return "bogus_lead";
    case "no_contact": return "no_contact";
    default: return "other";
  }
}

const CLOSE_REASONS: { value: string; label: string }[] = [
  { value: "unresponsive", label: "Unresponsive" },
  { value: "rate_too_high", label: "Rate too high" },
  { value: "went_with_competitor", label: "Went with competitor" },
  { value: "not_qualified", label: "Not qualified" },
  { value: "too_many_positions", label: "Too many positions" },
  { value: "docs_never_arrived", label: "Docs never arrived" },
  { value: "funders_declined", label: "Funders declined" },
  // Vendor-junk signal: the merchant denies ever asking for funding info. Counted
  // per campaign in the Campaign Audit to prove a lead source is selling garbage.
  { value: "bogus_never_requested", label: "Bogus — says they never requested info" },
  { value: "other", label: "Other" },
];

function CloseDealModal({
  dealName,
  onCancel,
  onConfirm,
}: {
  dealName: string;
  onCancel: () => void;
  onConfirm: (outcome: DealStatus, reason: string, note: string) => Promise<void>;
}) {
  const [outcome, setOutcome] = useState<DealStatus>("nurture");
  const [reason, setReason] = useState<string>(CLOSE_REASONS[0].value);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const active = CLOSE_OUTCOMES.find((o) => o.value === outcome);

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm(outcome, reason, note);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCancel}>
      <div
        className="w-full max-w-md rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-lg font-bold text-gray-900 dark:text-white">Close deal</h3>
          <button onClick={onCancel} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          Give <b className="text-gray-700 dark:text-gray-200">{dealName}</b> a dignified exit and record why.
        </p>

        <label className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1.5">Outcome</label>
        <div className="space-y-2 mb-4">
          {CLOSE_OUTCOMES.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => setOutcome(o.value)}
              className={`w-full text-left rounded-lg border px-3 py-2 transition ${
                outcome === o.value
                  ? "border-ocean-blue ring-1 ring-ocean-blue/30 bg-ocean-blue/5"
                  : "border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50"
              }`}
            >
              <p className="text-sm font-medium text-gray-900 dark:text-white">{o.label}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400">{o.hint}</p>
            </button>
          ))}
        </div>

        <label className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1.5">Reason</label>
        <select className="input-field w-full mb-4" value={reason} onChange={(e) => setReason(e.target.value)}>
          {CLOSE_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>

        <label className="block text-xs font-semibold text-gray-600 dark:text-gray-400 mb-1.5">Note (optional)</label>
        <textarea
          className="input-field w-full h-20 mb-5"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Anything worth remembering when we re-engage…"
        />

        <div className="flex items-center justify-end gap-2">
          <button
            onClick={onCancel}
            disabled={busy}
            className="text-sm px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={confirm}
            disabled={busy}
            className="text-sm font-semibold px-4 py-2 rounded-lg bg-ocean-blue text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Closing…" : `Close as ${active?.label.split(" —")[0] ?? "…"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Commission calculator ─────────────────────────
// Compact "what do I make on this deal?" calculator for the signed-in closer.
// Uses their own splits (or default 35/65/30 when they have no closers row).
// Points are an ESTIMATE (8 new / 6 renewal) — the real figure is the funder's own terms.

function CommissionCalculator({ splits, hasCloser, canRenew, splitsUnreadable }: { splits: CloserSplits; hasCloser: boolean; canRenew: boolean; splitsUnreadable: string | null }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<number>(COMMISSION_DEFAULTS.AVERAGE_DEAL_SIZE);
  const [isRenewal, setIsRenewal] = useState(false);
  const [selfGen, setSelfGen] = useState(false);

  // Closers without the renewals flag never work renewals — force New and hide
  // the Renewal option entirely.
  useEffect(() => {
    if (!canRenew && isRenewal) setIsRenewal(false);
  }, [canRenew, isRenewal]);

  const points = isRenewal ? COMMISSION_DEFAULTS.RENEWAL_POINTS : COMMISSION_DEFAULTS.NEW_DEAL_POINTS;
  const gross = expectedCommissionInPlay(amount, isRenewal);
  // Renewals always use the renewal split; new deals use company vs. self-gen.
  const splitPct = isRenewal
    ? splits.renewal_split
    : selfGen
      ? splits.self_gen_split
      : splits.company_lead_split;
  const myCut = gross * (splitPct / 100);
  const house = gross - myCut;

  const money = (n: number) => `$${Math.round(n).toLocaleString()}`;

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full px-5 py-3 flex items-center justify-between text-left"
      >
        <span className="flex items-center gap-2 font-semibold text-gray-900 dark:text-white">
          <CalculatorIcon className="w-5 h-5 text-emerald-600" /> 💰 My commission calculator
        </span>
        <span className="flex items-center gap-2">
          {/* "default rates" is a claim that this person HAS no negotiated
              split. When the read failed we don't know that, and saying it
              about someone's pay is the wrong way round. */}
          {splitsUnreadable ? (
            <span className="text-[10px] uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
              ⚠ split unreadable
            </span>
          ) : !hasCloser ? (
            <span className="text-[10px] uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-300">
              default rates
            </span>
          ) : null}
          <ArrowRightIcon className={`w-4 h-4 text-gray-400 transition-transform ${open ? "rotate-90" : ""}`} />
        </span>
      </button>

      {open && (
        <div className="px-5 pb-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            {/* Funded amount */}
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Funded amount</label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                <input
                  type="number"
                  min={0}
                  value={amount}
                  onChange={(e) => setAmount(Math.max(0, Number(e.target.value)))}
                  className="input-field w-full pl-6"
                />
              </div>
            </div>

            {/* Deal kind — Renewal option hidden for closers without the renewals flag */}
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Deal kind</label>
              <div className="inline-flex w-full rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm">
                <button
                  type="button"
                  onClick={() => setIsRenewal(false)}
                  className={`flex-1 px-3 py-2 ${!isRenewal ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                >
                  New · est. {COMMISSION_DEFAULTS.NEW_DEAL_POINTS} pts
                </button>
                {canRenew && (
                  <button
                    type="button"
                    onClick={() => setIsRenewal(true)}
                    className={`flex-1 px-3 py-2 ${isRenewal ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                  >
                    Renewal · est. {COMMISSION_DEFAULTS.RENEWAL_POINTS} pts
                  </button>
                )}
              </div>
            </div>

            {/* Lead type */}
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                Lead type {isRenewal && <span className="text-gray-400">(renewal split)</span>}
              </label>
              <div className={`inline-flex w-full rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm ${isRenewal ? "opacity-50 pointer-events-none" : ""}`}>
                <button
                  type="button"
                  onClick={() => setSelfGen(false)}
                  className={`flex-1 px-3 py-2 ${!selfGen ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                >
                  Company lead
                </button>
                <button
                  type="button"
                  onClick={() => setSelfGen(true)}
                  className={`flex-1 px-3 py-2 ${selfGen ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                >
                  Self-generated
                </button>
              </div>
            </div>
          </div>

          {/* Output */}
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-900/15 p-4">
            <div className="grid gap-4 sm:grid-cols-3 items-end">
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Gross commission</p>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">{money(gross)}</p>
                <p className="text-[11px] text-gray-400">{money(amount)} × est. {points} pts — funder terms set the real figure</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">My cut</p>
                <p className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">{money(myCut)}</p>
                <p className="text-[11px] text-gray-400">at your {splitPct}% split{hasCloser ? "" : " (default)"}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">House keeps</p>
                <p className="text-lg font-semibold text-gray-700 dark:text-gray-200">{money(house)}</p>
                <p className="text-[11px] text-gray-400">{100 - splitPct}% of gross</p>
              </div>
            </div>
          </div>
          <p className={`text-[11px] ${splitsUnreadable ? "font-semibold text-amber-700 dark:text-amber-300" : "text-gray-400"}`}>
            {splitsUnreadable
              ? `⚠ We couldn't read your commission profile — ${splitsUnreadable}. These are the DEFAULT rates (35% company-lead, 65% self-gen, 30% renewal), NOT confirmation that yours are the defaults. Reload before you quote any of these figures.`
              : hasCloser
                ? "Uses your personal splits from Admin → Closers."
                : "You have no closer profile yet — showing default rates (35% company-lead, 65% self-gen, 30% renewal)."}
          </p>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Resume picker ─────────────────────────

function ResumePicker({ pipeline, onPick }: { pipeline: "mca" | "vcf"; onPick: (d: DealWithCustomer) => void }) {
  const [deals, setDeals] = useState<DealWithCustomer[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  // A PROCESSOR WORKS ANY MERCHANT, INCLUDING A PARKED ONE.
  //
  // This list used to drop nurture / declined / dead / funded for everybody, so
  // the only merchants reachable from the Revenue Playbook were the in-progress
  // ones. For a closer that is right — it is a work queue. For a processor it is
  // the whole point of the role: chasing an application on a merchant somebody
  // parked is exactly their job, and those deals were unreachable here even
  // though RLS has granted processors the whole board since 20260830z.
  // Owner, 9/21: "The processor role should have access to every merchant in the
  // revenue playbook… They should be able to go into the revenue playbook and
  // access any merchant."
  const { isProcessor } = useIsProcessor();

  useEffect(() => {
    if (!open || deals.length) return;
    setLoading(true);
    getAllDeals({ deal_type: pipeline === "vcf" ? "vcf" : "mca" })
      .then((d) => setDeals(isProcessor
        ? d
        : d.filter((x) => !TERMINAL.includes(x.status) && x.status !== "funded" && x.status !== "restructure_executed")))
      .catch(() => setDeals([]))
      .finally(() => setLoading(false));
  }, [open, pipeline, deals.length, isProcessor]);

  // Re-fetch if the capability resolves after the list loaded — otherwise a
  // processor who opened the picker fast keeps the narrowed list and has no way
  // to tell that it is narrowed.
  useEffect(() => { if (isProcessor) setDeals([]); }, [isProcessor]);

  // Searching matters more than scrolling once the parked merchants are in:
  // "access any merchant" means being able to FIND one, and the whole book is
  // several hundred rows. Matches business name, contact name and deal number.
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const matched = needle
      ? deals.filter((d) =>
          `${d.customer?.business_name ?? ""} ${d.customer?.first_name ?? ""} ${d.customer?.last_name ?? ""} ${d.deal_number ?? ""}`
            .toLowerCase().includes(needle))
      : deals;
    return { rows: matched.slice(0, 200), total: matched.length };
  }, [deals, q]);

  // refetch when the pipeline changes
  useEffect(() => {
    setDeals([]);
    setOpen(false);
  }, [pipeline]);

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-200 flex items-center justify-between"
      >
        <span>
          {isProcessor
            ? `…or open ANY ${pipeline.toUpperCase()} merchant`
            : `…or resume an in-progress ${pipeline.toUpperCase()} lead`}
        </span>
        <ArrowRightIcon className={`w-4 h-4 text-gray-400 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="px-4 pb-4">
          {/* The search IS the access. With parked merchants included this is the
              whole book, and scrolling several hundred rows is not "being able to
              open any merchant". */}
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search business, contact or deal number…"
            className="mb-3 w-full rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-700 dark:text-gray-200 placeholder:text-gray-400"
          />
          {isProcessor && (
            <p className="mb-2 text-[11px] text-gray-500 dark:text-gray-400">
              Processor access: this lists <b>every</b> {pipeline.toUpperCase()} merchant, including ones parked in
              nurture, dead or already funded — not just in-progress work.
            </p>
          )}
          {loading ? (
            <p className="text-sm text-gray-400">Loading…</p>
          ) : deals.length === 0 ? (
            <p className="text-sm text-gray-400">
              {isProcessor ? `No ${pipeline.toUpperCase()} merchants found.` : `No in-progress ${pipeline.toUpperCase()} leads right now.`}
            </p>
          ) : shown.rows.length === 0 ? (
            <p className="text-sm text-gray-400">
              Nothing matches “{q.trim()}” in {deals.length} {pipeline.toUpperCase()} merchant{deals.length === 1 ? "" : "s"}.
            </p>
          ) : (
            <>
            {/* A truncated list must SAY it is truncated — a merchant missing from
                a silently-capped list reads exactly like a merchant you cannot
                reach, which is the complaint this change exists to answer. */}
            {shown.total > shown.rows.length && (
              <p className="mb-2 text-[11px] text-amber-700 dark:text-amber-400">
                Showing the first {shown.rows.length} of {shown.total} matches — keep typing to narrow it.
              </p>
            )}
            <ul className="max-h-64 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
              {shown.rows.map((d) => {
                const cfg = DEAL_STATUS_CONFIG[d.status];
                return (
                  <li key={d.id}>
                    <button
                      onClick={() => onPick(d)}
                      className="w-full flex items-center justify-between gap-2 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 rounded px-2"
                    >
                      <span className="text-sm text-gray-700 dark:text-gray-200 truncate">{dealName(d)}</span>
                      <span className={`text-[11px] shrink-0 px-2 py-0.5 rounded-full ${cfg?.bgColor} ${cfg?.color}`}>{cfg?.label ?? d.status}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Step card (interactive) ─────────────────────────

function fieldInitial(f: StepField, deal: DealWithCustomer | null): string {
  if (!deal) return "";
  const src: Record<string, unknown> =
    f.target === "customer" ? ((deal.customer ?? {}) as Record<string, unknown>) : (deal as unknown as Record<string, unknown>);
  const v = src[f.column];
  return v === null || v === undefined ? "" : String(v);
}

function StepCard({
  step,
  last,
  stageLabel,
  stageNum,
  interactive,
  focus,
  deal,
  checklistKey,
  done,
  current,
  foldCloseOnBrowse,
  busy,
  onComplete,
  onDocChecklistChange,
  onCloseDeal,
  onFillApplication,
  onSendDocs,
  onSendPartial,
}: {
  step: PlaybookStep;
  last: boolean;
  stageLabel?: string;
  stageNum?: number;
  interactive: boolean;
  focus: boolean;
  deal: DealWithCustomer | null;
  checklistKey: string;
  done: boolean;
  current: boolean;
  foldCloseOnBrowse: boolean;
  busy: boolean;
  onComplete: (step: PlaybookStep, values: Record<string, string>, note: string, outcome: string, checked: string[], advance?: boolean) => void;
  onDocChecklistChange: (next: Record<string, boolean>) => void;
  onCloseDeal: () => void;
  onFillApplication: () => void;
  onSendDocs: (resend: boolean) => void;
  onSendPartial: (resend: boolean) => void;
}) {
  const tone = step.tone ? toneStyles[step.tone] : null;
  // application_send_mode: "legacy" = today's send buttons, untouched. Otherwise the
  // one "Application" button leads and the old ones fold under "Old send options".
  const sendMode = useApplicationSendMode();

  // When did the deal reach this step's stage? (e.g. when the docs were sent)
  const tsCol = step.stageKey ? STAGE_DONE_AT[step.stageKey] : undefined;
  const doneAt = deal && tsCol ? (deal[tsCol] as string | null) : null;

  // What DocsBackPanel found when it looked. "checking" until it reports, and
  // it stays "checking" when the panel isn't rendered at all — which the receipt
  // treats as "we don't know", never as a send.
  const [docEvidence, setDocEvidence] = useState<DocEvidence>({ kind: "checking" });

  // ── THE SQL VERDICT, FOR THE ONE CLAIM ONLY IT CAN LICENSE ────────────────
  // `deal_send_evidence` filters on `is_application_doc_name`, so `has_evidence`
  // means the FUNDING APPLICATION specifically — not a disclosure that happens
  // to be on the contact. That is the difference this receipt could not make on
  // its own: two merchants in this book signed ONLY the Broker Compensation
  // Disclosure, and a tired reader seeing documents listed under a green receipt
  // moves on. The SQL already knows; making the human re-derive it by scanning
  // names is the same mistake as making the browser re-derive it, one layer up.
  //
  // SCOPED TO THIS STEP. The ids array is empty on every other step, and the
  // hook does no RPC for an empty array — so one card in the playbook asks, not
  // all of them.
  const wantsVerdict = step.stageKey === "application_sent" && !!deal?.id;
  const verdictIds = useMemo(() => (wantsVerdict && deal ? [deal.id] : []), [wantsVerdict, deal]);
  const { statusFor: sendStatusFor, signatureFor } = useApplicationSignatures(verdictIds);

  // ── THE ONE-LINK APPLICATION IS EVIDENCE TOO ──────────────────────────────
  // A universal send emails a LINK; the GoHighLevel document is only made when
  // the merchant finishes the questions. Until then the document read above
  // finds nothing — correctly — and on its own would print "no document was
  // ever sent" over an application that went out a minute ago. So this step
  // also asks `application-link status` (the same read the Application screen
  // uses: our link record + GoHighLevel's delivery read-back).
  //
  // Asked in EVERY mode: a link can exist while the team setting says legacy
  // ("try it on this browser"), and the claim below must be true either way.
  // null = still asking. A failed read is "unreadable" and is shown as that —
  // it never licenses "nothing sent". Only this step asks; the read costs
  // GoHighLevel calls only when a link was actually emailed.
  const wantsLink = step.stageKey === "application_sent" && interactive && !!deal?.id;
  const linkDealId = wantsLink ? deal!.id : null;
  const [linkRead, setLinkRead] = useState<StatusRead | null>(null);
  const [linkTick, setLinkTick] = useState(0);
  useEffect(() => {
    setLinkRead(null);
    if (!linkDealId) return;
    let alive = true;
    void readLinkStatus(linkDealId).then((r) => {
      if (alive) setLinkRead(r);
    });
    return () => {
      alive = false;
    };
    // doneAt / status: a send moves the deal, so the answer is asked again then.
  }, [linkDealId, doneAt, deal?.status, linkTick]);
  const linkEv = linkEvidenceFrom(linkRead);
  /** 'has_evidence' is the ONLY verdict that licenses the strong headline.
   *  Everything else — including both unknowns and a read that never ran —
   *  leaves the receipt exactly as it shipped: the names, and the reader
   *  judging. An upgrade on the good path, never a new failure mode. */
  const appVerdict = wantsVerdict ? sendStatusFor(deal!.id)?.send_evidence ?? null : null;
  // "never_sent" is a verdict about DOCUMENTS. It may be said out loud as "the
  // application was NOT sent" only when the link read also came back and says
  // there is no link; otherwise the document names are shown without it.
  const docVerdict = appVerdict === "never_sent" && !linkReadProvesNoLink(linkEv) ? null : appVerdict;

  const [values, setValues] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState("call");
  const [checked, setChecked] = useState<string[]>([]);

  // Tiny jargon popovers ("What's BANT-F?", sizing rules) — toggled from the
  // title row; a step can carry several.
  const explains = step.explain ? (Array.isArray(step.explain) ? step.explain : [step.explain]) : [];
  const [showExplain, setShowExplain] = useState<number | null>(null);

  // The step-level `note` (onboarding prose) hides behind a per-step toggle so it
  // doesn't wall off the happy path. Closed by default; open state is local only.
  const [showNote, setShowNote] = useState(false);

  // Accordion. FOCUS MODE (working a deal, focus on): only the ACTIVE step is
  // expanded — completed steps collapse to a receipt, future steps to a teaser.
  // Expand-all (interactive, focus off): completed fold, everything else open —
  // the previous working view. Browsing: ORIGINAL flows stay fully expanded; the
  // NEW lead paths fold the SHARED close (4–9) and keep the unique intake (1–3).
  const [openCard, setOpenCard] = useState(true);
  useEffect(() => {
    setOpenCard(
      focus
        ? current
        : interactive
          ? !done || current
          : foldCloseOnBrowse
            ? step.n <= 3
            : true,
    );
  }, [interactive, focus, done, current, deal?.id, step.n, foldCloseOnBrowse]); // eslint-disable-line react-hooks/exhaustive-deps

  // When a step becomes the active one (auto-advance), scroll it into view. Skips
  // the initial mount so loading a deal doesn't yank the page around.
  const liRef = useRef<HTMLLIElement>(null);
  const wasCurrent = useRef(current);
  useEffect(() => {
    if (focus && current && !wasCurrent.current) {
      liRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    wasCurrent.current = current;
  }, [current, focus]);

  // Prefill structured fields + the saved "collected" chips from the loaded
  // deal so captured data shows through. The note clears after each save (it's
  // a per-touch log); the checklist persists (it's collected-state, not a log).
  useEffect(() => {
    if (deal && step.fields) {
      setValues(Object.fromEntries(step.fields.map((f) => [f.key, fieldInitial(f, deal)])));
    }
    setNote("");
    setChecked(deal?.playbook_checklist?.[checklistKey] ?? []);
  }, [deal?.id, deal?.updated_at, step.fields, checklistKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Show the capture fields whenever the step HAS them — even before a lead is
  // started — so the closer can see where each answer goes. The box also appears
  // for stage-only steps once a lead is live (so they can advance the stage).
  const hasCapture = !!step.fields?.length || !!step.collect?.length;
  const showBox = hasCapture || (interactive && !!step.stageKey);

  const circle = done
    ? "bg-emerald-500"
    : current
      ? "bg-ocean-blue ring-4 ring-ocean-blue/20"
      : "bg-ocean-blue";

  // In focus mode a collapsed, not-yet-reached step is a muted teaser; a collapsed
  // completed step stays full-strength (it's a green-check receipt).
  const teaser = focus && !openCard && !done && !current;

  return (
    <li ref={liRef} className={`relative pl-12 ${teaser ? "opacity-60 hover:opacity-100 transition-opacity" : ""}`}>
      {!last && <span className="absolute left-[18px] top-9 bottom-[-16px] w-px bg-gray-200 dark:bg-gray-700" />}
      <span className={`absolute left-0 top-0 flex items-center justify-center w-9 h-9 rounded-full text-white text-sm font-bold ${circle}`}>
        {done ? <CheckCircleIcon className="w-5 h-5" /> : step.n}
      </span>
      <div
        className={`rounded-lg border ${
          current ? "border-ocean-blue ring-1 ring-ocean-blue/30" : tone ? tone.ring : "border-gray-200 dark:border-gray-700"
        } bg-gray-50 dark:bg-gray-900 p-4`}
      >
        <div
          className="flex flex-wrap items-center gap-2 cursor-pointer select-none"
          onClick={() => setOpenCard((o) => !o)}
          title={openCard ? "Collapse this step" : "Expand this step"}
        >
          <ArrowRightIcon className={`w-3.5 h-3.5 text-gray-400 transition-transform ${openCard ? "rotate-90" : ""}`} />
          <h3 className="font-semibold text-gray-900 dark:text-white">{step.title}</h3>
          {explains.map((ex, i) => (
            <button
              key={i}
              type="button"
              onClick={(e) => { e.stopPropagation(); setShowExplain((s) => (s === i ? null : i)); }}
              className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${showExplain === i ? "bg-ocean-blue text-white border-ocean-blue" : "border-ocean-blue/40 text-ocean-blue hover:bg-ocean-blue/10"}`}
              title={ex.label}
            >
              ⓘ {ex.label}
            </button>
          ))}
          {done && (
            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
              <CheckCircleIcon className="w-3 h-3" /> Done{doneAt ? ` · ${fmtWhen(doneAt)}` : ""}
            </span>
          )}
          {current && !done && (
            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-ocean-blue/10 text-ocean-blue">
              You're here
            </span>
          )}
          {tone && (
            <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full ${tone.chip}`}>
              <tone.icon className="w-3 h-3" /> {tone.label}
            </span>
          )}
          {step.sla && (
            <span className="inline-flex items-center gap-1 text-[11px] text-gray-500 dark:text-gray-400">
              <ClockIcon className="w-3.5 h-3.5" /> {step.sla}
            </span>
          )}
          {/* Panic button. Once the application-send step is done it collapses and
              the resend receipt (below, inside the openCard body) disappears — a
              closer whose send just FAILED had no way to re-fire it without hunting.
              This always-visible affordance on the collapsed header expands the step
              straight to the resend options. Only this step, only when folded. */}
          {step.stageKey === "application_sent" && done && !openCard && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setOpenCard(true); }}
              title="Re-send the application + e-sign docs — opens the send options below"
              className="ml-auto inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full border border-ocean-blue/60 text-ocean-blue font-semibold hover:bg-ocean-blue/10"
            >
              ↻ Resend docs
            </button>
          )}
        </div>

        {/* Jargon popover — renders even when the card is folded */}
        {showExplain !== null && explains[showExplain] && (
          <div className="mt-3 rounded-lg border border-ocean-blue/30 bg-ocean-blue/5 dark:bg-ocean-blue/10 p-3">
            {explains[showExplain].intro && (
              <p className="text-xs font-medium text-gray-700 dark:text-gray-200 mb-2">{explains[showExplain].intro}</p>
            )}
            <table className="w-full text-xs">
              <tbody>
                {explains[showExplain].rows.map(([term, means, q], i) => (
                  <tr key={i} className="align-top border-t border-ocean-blue/10 first:border-t-0">
                    <td className="py-1.5 pr-3 font-semibold text-ocean-blue whitespace-nowrap">{term}</td>
                    <td className="py-1.5 pr-3 text-gray-700 dark:text-gray-200">{means}</td>
                    <td className="py-1.5 text-gray-500 dark:text-gray-400 italic">{q}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {openCard && (<>
        {(stageLabel || step.automation) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {stageLabel && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-ocean-blue/10 text-ocean-blue" title="Where this step sits in the pipeline stepper above">
                <Squares2X2Icon className="w-3 h-3" /> {stageNum ? `Pipeline stage ${stageNum} · ` : "Stage: "}{stageLabel}
              </span>
            )}
            {step.automation && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-teal/10 text-teal dark:text-teal-300">
                <SparklesIcon className="w-3 h-3" /> {step.automation}
              </span>
            )}
          </div>
        )}

        <ul className="mt-2 space-y-1 text-sm text-gray-700 dark:text-gray-300 list-disc pl-5">
          {step.do.map((d, idx) => (
            <li key={idx}>{d}</li>
          ))}
        </ul>

        {/* The verbatim script. The read-aloud box always renders. On steps
            flagged step.smsSend (stips/link requests, appointment & referral
            texts) a "Send as a text" affordance fires the same words to the
            merchant through sms-send (DND / suppression / E.164 / "loan" all
            gated there). On live phone-opener / talk-track steps the flag is
            off, so it stays a plain read-aloud card with NO composer. */}
        {step.say && (
          <PlaybookTextSend
            script={step.say}
            merchantPhone={deal?.customer?.phone}
            additionalPhones={deal?.customer?.additional_phones ?? []}
            customerId={deal?.customer_id}
            interactive={interactive && !!deal}
            sendable={!!step.smsSend}
          />
        )}

        {step.note && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowNote((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
            >
              ⓘ why this matters {showNote ? "▲" : "▼"}
            </button>
            {showNote && <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">{step.note}</p>}
          </div>
        )}

        {/* Fold-out how-to for rare-but-important maneuvers */}
        {step.howto && (
          <details className="mt-3 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2">
            <summary className="cursor-pointer text-xs font-semibold text-gray-700 dark:text-gray-200">
              🛠 {step.howto.title}
            </summary>
            <ol className="mt-2 list-decimal pl-5 space-y-1 text-xs text-gray-600 dark:text-gray-300">
              {step.howto.steps.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ol>
            {step.howto.warn && (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">⚠ {step.howto.warn}</p>
            )}
          </details>
        )}

        {/* Fill the application IN-APP, then send it to e-sign. This is the real
            work of this step — the closer fills as much as they can while the
            merchant is on the phone (pre-filled from what we know), saves it to
            our own system, and one click sends it out (and moves the deal to
            Application Sent). Replaces the old "open the GHL contact" busywork. */}
        {step.stageKey === "application_sent" && interactive && !done && (
          <div className="mt-3 rounded-md bg-ocean-blue/5 dark:bg-ocean-blue/10 border border-ocean-blue/30 px-3 py-3 text-xs text-gray-700 dark:text-gray-200">
            {sendMode === "legacy" ? (
            <p>
              <span className="font-semibold text-ocean-blue">Do it here:</span> fill the merchant's application while
              they're on the phone — it comes pre-filled with everything we already know, so you're just confirming and
              adding SSN, DOB, driver's license, and address as they read them to you. Then send it and all they do is{" "}
              <b>tap to sign</b>.
            </p>
            ) : (
            <p>
              <span className="font-semibold text-ocean-blue">Do it here:</span> open the application while the merchant
              is on the phone — it comes filled in with everything we already know, so you're confirming and adding what
              is missing. <b>Do not ask for the Social Security number</b>: the owner types it on the signing page.
              Then send — they get <b>one link</b>, answer only what is still missing, and sign.
            </p>
            )}
            <AppSendButtons
              className="mt-2"
              onSendPartial={() => onSendPartial(false)}
              onSendDocs={() => onSendDocs(false)}
              onFillApplication={onFillApplication}
              doNotContact={deal?.customer?.do_not_contact}
            />
            {sendMode === "legacy" ? (
            <p className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">
              Three ways to send: <b>Send partial</b> prefills what the lead told us and the merchant completes the
              rest — the fastest path, use it by default. <b>Send blank</b> emails the empty application for them to
              fill entirely. <b>Fill it in for them first</b> is white-glove — you type everything, they just sign.
            </p>
            ) : (
            <p className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">
              One way to send: <b>Application</b> opens the form — fill in what you know, then <b>Send application</b>{" "}
              emails the merchant <b>one link</b>. They are asked only what is still missing, then they sign.
            </p>
            )}
          </div>
        )}

        {/* Live doc status — what's signed + what they uploaded, straight from GHL */}
        {(step.stageKey === "application_sent" || step.stageKey === "bank_statements") && interactive && deal?.ghl_contact_id && (
          <DocsBackPanel dealId={deal.id} ghlContactId={deal.ghl_contact_id} customerId={deal.customer_id} onDocEvidence={setDocEvidence} />
        )}

        {/* Real dials through GHL/VibeReach — audited call history. Shown on the
            contact step (where the board asks "did anyone call?") and alongside
            the docs panel. Loading it also SYNCS: outbound calls the system
            hasn't seen stamp the deal's timeline + call telemetry, record-once. */}
        {/* Every FIRST-TOUCH and chase stage — a call can happen at any of them, and
            "logged only where we happened to mount the panel" is how the owner's PRB
            dial went invisible. (The 5-min cron sweep is the real net; this poll is
            just the instant path while someone is looking.) */}
        {["new", "contacted", "qualifying", "application_sent", "bank_statements", "docs_collected"].includes(step.stageKey ?? "") &&
          interactive && deal?.ghl_contact_id && (
          <CallHistoryPanel ghlContactId={deal.ghl_contact_id} dealId={deal.id} />
        )}

        {/* ── THE ONE-LINK APPLICATION'S OWN RECEIPT ───────────────────────
            Shown whenever this deal has an application link, in any mode and
            whether or not the stage moved. Each line names whose record it is:
            the send time is OURS; delivery is GoHighLevel's email record, read
            back; opened / questions finished are what our merchant page
            recorded; signed is GoHighLevel's completed documents. A status
            that could not be read says so. */}
        {step.stageKey === "application_sent" && interactive && hasLinkEvidence(linkEv) && (() => {
          const receipt = linkReceipt(linkEv, fmtWhen);
          const sig = deal ? signatureFor(deal.id) : null;
          const box =
            receipt.tone === "bad"
              ? "bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-800"
              : receipt.tone === "good"
                ? "bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800"
                : "bg-sky-50 dark:bg-sky-900/20 border-sky-200 dark:border-sky-800";
          return (
            <div className={`mt-3 rounded-md border px-3 py-2 text-xs space-y-1.5 ${box}`}>
              <div className="font-semibold text-gray-800 dark:text-gray-100">📨 {receipt.headline}</div>
              <ul className="list-disc pl-5 space-y-0.5 text-gray-700 dark:text-gray-300">
                {receipt.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
                <li>
                  {sig?.kind === "signed"
                    ? `Signed${sig.signedAt ? ` ${fmtWhen(sig.signedAt)}` : ""} — read back from GoHighLevel's completed documents.`
                    : sig?.kind === "unsigned"
                      ? "Signed: not yet, as of the last read of GoHighLevel's completed documents."
                      : `Signed: could not be read${sig?.kind === "unknown" && sig.message ? ` (${sig.message})` : ""}. That is not “unsigned”.`}
                </li>
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <ApplicationButton onClick={onFillApplication} size="sm" title="Open the application — see its full status, correct an answer, or send the same link again" />
                <button
                  type="button"
                  onClick={() => setLinkTick((t) => t + 1)}
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 px-2.5 py-1 font-semibold hover:bg-gray-50 dark:hover:bg-gray-800"
                >
                  ↻ Check again
                </button>
              </div>
            </div>
          );
        })()}

        {/* ── DOCS RECEIPT — IT MAY ONLY CLAIM WHAT WAS LOOKED UP ──────────
            This block used to read "📨 Application sent to e-sign {date} — app
            + disclosure + upload link" off `doneAt`, which is just the stage
            timestamp. It named three specific documents on the strength of a
            stage having moved. For Joyce Derian / MF-2026-0363 a GHL stage move
            stamped the deal 27 seconds after Kristine opened the draft; the
            draft never left, the merchant has zero documents, and the owner was
            told all three had been sent to her.

            The caveat under it was false in the same way — "'Sent' means it left
            our system" is a claim, and here nothing left our system.

            So the receipt now renders off `docEvidence`, which comes from the
            read that actually looked at the merchant's documents. Four states,
            and three of them are not "sent". */}
        {/* ── A STALE COMPLETE READ IS STILL A WRONG PRESENT-TENSE ANSWER ──
            ghl-docs-status serves a ≤60s cache, so an answer that found nothing
            may simply predate the send it is about to deny. This panel is a
            mount-time reader and deliberately keeps that cache (the crawl is
            expensive and the account is capped) — but the moment its output
            started feeding "no document was ever sent", the cache became an
            accusation risk, which is exactly the test src/lib/ghlDocs.ts sets.
            So rather than pay for a fresh crawl on every mount, a send that
            could have happened INSIDE the cache window demotes the claim to
            "cannot verify". Joyce's stamp is hours old and still reads "never
            sent"; a send from thirty seconds ago does not. */}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "none" && !hasLinkEvidence(linkEv) &&
          doneAt !== null && Date.parse(doneAt) > docEvidence.asOf - DOC_READ_CACHE_MS && (
          <div className="mt-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs">
            <b className="text-amber-700 dark:text-amber-300">Sent moments ago — we cannot confirm it yet.</b>{" "}
            <span className="text-amber-700/90 dark:text-amber-300/90">
              The document list we hold may be up to a minute old, which is older than this send, so its silence
              proves nothing. <b>Refresh the live status above</b> in a moment. This is <b>not</b> a claim that
              nothing was sent.
            </span>
          </div>
        )}
        {/* ── NO DOCUMENT, AND THE LINK QUESTION IS UNANSWERED ─────────────
            The document read is complete and found nothing. That used to be
            enough for the red box below. It is not: a one-link application
            leaves no document until the merchant finishes it, so "no document"
            only means "nothing sent" when the link read ALSO came back and
            says there is no link. While that read is in flight or failed, the
            honest answer is "could not be read". */}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "none" &&
          !(doneAt !== null && Date.parse(doneAt) > docEvidence.asOf - DOC_READ_CACHE_MS) &&
          (linkEv.kind === "checking" || linkEv.kind === "unreadable") && (
          <div className="mt-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs space-y-1.5">
            <b className="text-amber-700 dark:text-amber-300">
              The stage says sent{doneAt ? ` ${fmtWhen(doneAt)}` : ""}. There is no e-sign document on this merchant —
              {linkEv.kind === "checking" ? " checking for an application link…" : " and the application link could not be read."}
            </b>
            {linkEv.kind === "unreadable" && (
              <p className="text-amber-700/90 dark:text-amber-300/90">
                We could not read whether a one-link application was sent ({linkEv.why}). That is <b>unknown</b> — it
                is <b>not</b> a finding that nothing was sent. Check again before sending another.
              </p>
            )}
            {linkEv.kind === "unreadable" && (
              <button
                type="button"
                onClick={() => setLinkTick((t) => t + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-800 dark:text-amber-200 px-2.5 py-1 font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                ↻ Check again
              </button>
            )}
          </div>
        )}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "none" &&
          !(doneAt !== null && Date.parse(doneAt) > docEvidence.asOf - DOC_READ_CACHE_MS) &&
          linkReadProvesNoLink(linkEv) && (
          <div className="mt-3 rounded-md bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-800 px-3 py-2 text-xs space-y-1.5">
            <div className="font-semibold text-red-700 dark:text-red-300">
              ⚠ The stage was moved{doneAt ? ` ${fmtWhen(doneAt)}` : ""} — but <u>no document was ever sent</u>.
            </div>
            <p className="text-red-700/90 dark:text-red-300/90">
              We looked at this merchant's e-sign documents and there are <b>none</b>, and this deal has <b>no
              application link</b> either. Moving the pipeline stage stamps the deal; it does not send anything.
              Nothing is waiting for their signature because nothing reached them — <b>send it below</b>.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <OldSendOptions mode={sendMode} primary={<ApplicationButton onClick={onFillApplication} size="sm" title="Open the application — check what is filled in, then send or resend the one link" />}>
              <button
                type="button"
                onClick={() => onSendDocs(true)}
                title="Re-send the ORIGINAL application + disclosure + upload link, no prefill (e.g. it never arrived, or you fixed their email)"
                className="inline-flex items-center gap-1 rounded-lg border border-ocean-blue/50 text-ocean-blue px-2.5 py-1 font-semibold hover:bg-ocean-blue/5"
              >
                ↻ Resend original docs
              </button>
              {sendMode === "legacy" && (
              <button
                type="button"
                onClick={onFillApplication}
                title="Edit / pre-fill the application, then re-send it to sign"
                className="inline-flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 px-2.5 py-1 font-semibold hover:bg-gray-50 dark:hover:bg-gray-800"
              >
                ✍️ Fill &amp; resend
              </button>
              )}
              </OldSendOptions>
              {deal?.ghl_contact_id ? (
                <a
                  href={`https://app.vibereach.io/v2/location/${GHL_LOCATION}/contacts/detail/${deal.ghl_contact_id}`}
                  target="_blank" rel="noreferrer"
                  className="text-ocean-blue hover:underline font-medium"
                >
                  View the docs on their GHL contact ↗
                </a>
              ) : (
                <a
                  href={`https://app.vibereach.io/v2/location/${GHL_LOCATION}/payments/proposals-estimates`}
                  target="_blank" rel="noreferrer"
                  className="text-ocean-blue hover:underline font-medium"
                >
                  View in GHL → Documents &amp; Contracts ↗
                </a>
              )}
            </div>
            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              ⚠ If they already hold a live copy, resending re-delivers <b>that same document</b> (same link) — no
              second link is created. Safe to hit again if the first send failed.
            </p>
          </div>
        )}

        {/* ── A SEND WE CAN ACTUALLY EVIDENCE ──────────────────────────────
            Documents exist on this merchant, so something did go out. It still
            does not name WHICH documents unless it counted them — the old line
            asserted "app + disclosure + upload link" on every deal regardless of
            what was really there. */}
        {/* ── DOCUMENTS WENT OUT, BUT NONE OF THEM IS THE APPLICATION ──────
            The combination `docEvidence.kind === "sent"` AND
            `appVerdict === "never_sent"` is the one this panel does the most
            damage on, because it looks like the success case: a green box, a
            date, and a list of real document names. It is exactly the
            "signed only the Broker Compensation Disclosure" shape — two
            merchants in this book have done precisely that — and it used to
            fall into the neutral branch, leaving a tired reader to notice by
            scanning names that the one document that matters is missing.

            never_sent is the most-guarded verdict there is (a COMPLETE read,
            scoped to the merchant's whole contact set, fresher than the send
            signal, with is_application_doc_name applied in SQL), so when it
            says the application is absent it has earned the right to say so
            out loud rather than hint. Amber, not red: documents really did go
            out and the merchant really did receive something. */}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "sent" && (
          <div className={`mt-3 rounded-md border px-3 py-2 text-xs space-y-1.5 ${
            docVerdict === "never_sent"
              ? "bg-amber-50 dark:bg-amber-900/20 border-amber-300 dark:border-amber-700"
              : "bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800"
          }`}>
            <div className="flex flex-wrap items-center gap-3">
              <span className={`font-medium ${
                docVerdict === "never_sent"
                  ? "text-amber-700 dark:text-amber-300"
                  : "text-emerald-700 dark:text-emerald-300"
              }`}>
                {/* NAMES, NOT A TEMPLATE. The old line said "app + disclosure +
                    upload link" on every deal. This prints what GHL actually
                    handed back, which is the same standard the send modal holds
                    itself to ("Read back from GHL after the send") — and it is
                    why a disclosure-only send can no longer read as an
                    application. Classifying the names is NOT done here: that
                    rule is SQL's is_application_doc_name and a client copy of it
                    has already been wrong once. */}
                {/* ── THE ONE CLAIM THE SQL CAN LICENSE AND THIS PANEL CANNOT ──
                    On `has_evidence` the verdict has already applied
                    is_application_doc_name across the merchant's whole contact
                    set, so the headline may name the APPLICATION rather than
                    leaving the reader to scan for it. Every other verdict —
                    both unknowns, never_sent, and a read that never ran — gets
                    exactly what shipped before: the names, and the reader
                    judging. The strong claim is an upgrade on the good path and
                    is never allowed to become a new failure mode on a bad one. */}
                {docVerdict === "has_evidence"
                  ? <>✅ <b>Application sent</b> to e-sign{doneAt ? ` ${fmtWhen(doneAt)}` : ""} — confirmed against GHL:{" "}</>
                  : docVerdict === "never_sent"
                  ? <>⚠ <b>The funding application was NOT sent.</b> Documents did go out{doneAt ? ` ${fmtWhen(doneAt)}` : ""}, but the application is not among them:{" "}</>
                  : <>📨 Sent to e-sign{doneAt ? ` ${fmtWhen(doneAt)}` : ""} — read back from GHL:{" "}</>}
                <b>{docEvidence.names.join(", ")}</b>
              </span>
              <OldSendOptions mode={sendMode} primary={<ApplicationButton onClick={onFillApplication} size="sm" title="Open the application — check what is filled in, then send or resend the one link" />}>
              <button
                type="button"
                onClick={() => onSendDocs(true)}
                title="Re-send the ORIGINAL application + disclosure + upload link, no prefill (e.g. it never arrived, or you fixed their email)"
                className="inline-flex items-center gap-1 rounded-lg border border-ocean-blue/50 text-ocean-blue px-2.5 py-1 font-semibold hover:bg-ocean-blue/5"
              >
                ↻ Resend original docs
              </button>
              {sendMode === "legacy" && (
              <button
                type="button"
                onClick={onFillApplication}
                title="Edit / pre-fill the application, then re-send it to sign"
                className="inline-flex items-center gap-1 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 px-2.5 py-1 font-semibold hover:bg-gray-50 dark:hover:bg-gray-800"
              >
                ✍️ Fill &amp; resend
              </button>
              )}
              </OldSendOptions>
            </div>
            <p className="text-[11px] text-gray-500 dark:text-gray-400">
              Those are the documents VibeReach holds for this merchant, read back after the fact —{" "}
              <b>not a list of what we meant to send</b>.{" "}
              {docVerdict === "has_evidence" ? (
                <>
                  The funding application <b>is</b> among them — checked by name across every contact this merchant
                  is known by, not by eye.
                </>
              ) : docVerdict === "never_sent" ? (
                <>
                  Checked by name across every contact this merchant is known by: <b>no funding application</b>. A
                  disclosure or upload link on its own is not the application and cannot be signed in its place —{" "}
                  <b>send the application before chasing a signature</b>.
                </>
              ) : (
                hasLinkEvidence(linkEv) ? (
                  <>
                    None of these may be the application itself: this merchant also has a <b>one-link application</b>{" "}
                    (its record is shown above), and its document is only made when they finish the questions.
                  </>
                ) : (
                  <>
                    Check the names: if the funding application is not among them, it was not sent
                    {linkEv.kind === "checking" || linkEv.kind === "unreadable"
                      ? " as a document — whether a one-link application was sent could not be read"
                      : ""}.
                  </>
                )
              )}{" "}
              The live status above says which are signed. <b>Sent is not signed.</b>
            </p>
          </div>
        )}

        {/* ── WE COULD NOT LOOK, OR HAVE NOT LOOKED YET ────────────────────
            Neither of these may fall through to the confident receipt. The
            "checking" branch also covers the case where DocsBackPanel is not
            mounted at all (a deal with no VibeReach contact id), which is
            precisely when a stage stamp is least trustworthy. */}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "cannot_verify" && (
          <div className="mt-3 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs">
            <b className="text-amber-700 dark:text-amber-300">The stage says sent{doneAt ? ` ${fmtWhen(doneAt)}` : ""}, and we could not verify it.</b>{" "}
            <span className="text-amber-700/90 dark:text-amber-300/90">
              We could not read this merchant's documents back ({docEvidence.why}), so we cannot tell you whether
              anything actually went out. That is <b>unknown</b> — not sent, and not missing either. A zero we
              cannot prove is not a zero. Retry the live status above before acting on this.
            </span>
          </div>
        )}
        {step.stageKey === "application_sent" && done && docEvidence.kind === "checking" && (
          <div className="mt-3 rounded-md border border-gray-200 dark:border-gray-700 px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
            The stage says sent{doneAt ? ` ${fmtWhen(doneAt)}` : ""}. Checking whether a document actually went out…{" "}
            <span className="text-gray-400">A stage move alone does not send anything.</span>
          </div>
        )}

        {/* Request bank statements — copy a ready-to-send text / email (Plaid
            first, then upload, then email) or send the email, right at the step
            where statements are asked for. The closer never leaves the playbook. */}
        {(step.stageKey === "application_sent" ||
          step.stageKey === "docs_collected" ||
          step.stageKey === "bank_statements") &&
          interactive &&
          deal &&
          deal.deal_type !== "vcf" && (
            <div className="mt-3">
              <RequestBankStatements
                dealId={deal.id}
                customerId={deal.customer_id}
                merchantFirstName={deal.customer?.first_name}
                merchantEmail={deal.customer?.email}
                businessName={deal.customer?.business_name}
                doNotContact={deal.customer?.do_not_contact}
              />
            </div>
          )}

        {/* Manual doc checklist — closer ticks what they've collected; this is the
            SOURCE OF TRUTH for funder availability. Shown on the doc-collection
            steps, above the availability panel it feeds. MCA deals only. */}
        {(step.stageKey === "docs_collected" || step.stageKey === "bank_statements") &&
          interactive &&
          deal &&
          deal.deal_type === "mca" && (
            <DocumentChecklist deal={deal} onChange={onDocChecklistChange} />
          )}

        {/* Internal AI underwriter — right where it matters: statements are in,
            and the NEXT step is submitting to funders. Run it here to get the
            affordability verdict + red flags + funder fit BEFORE burning
            submissions. Collapsible so the step stays scannable. */}
        {step.stageKey === "bank_statements" && interactive && deal && deal.deal_type === "mca" && (
          <details className="mt-4 rounded-lg border border-ocean-blue/40 bg-white dark:bg-gray-800">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              🧠 Product Fit — run BEFORE you submit
              <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
                reads the statements → which product fits, affordability, padding, red flags, funder fit
              </span>
            </summary>
            <div className="px-4 pb-4">
              <AIUnderwritingPanel dealId={deal.id} />
            </div>
          </details>
        )}

        {/* Funder availability — as docs come in and at the submission step, show
            which live MCA funders are READY to submit vs NEED which docs, from the
            structured lender_programs requirements. Advisory only; doesn't gate. */}
        {(step.stageKey === "docs_collected" ||
          step.stageKey === "bank_statements" ||
          step.stageKey === "submitted_to_funder") &&
          interactive &&
          deal &&
          deal.deal_type === "mca" && <FunderAvailabilityChecklist deal={deal} />}

        {/* Funder fan-out — check the funders, hit Submit, each gets your package
            in their own recipe format. Stage advance stays on the step button. */}
        {step.stageKey === "submitted_to_funder" && interactive && deal && (
          <FunderPicker deal={deal} />
        )}

        {/* Funder responses — one card per funder the deal went to, moving through
            ⏳ Awaiting → ✉ Replied → 💰 Offer → ✅ Accepted / 🙅 Merchant declined /
            ❌ Funder declined. Log offers/declines inline; the stage move stays on
            the step button. Rendered on both offer steps that exist in the flow. */}
        {(step.stageKey === "offer_received" || step.stageKey === "offer_presented") && interactive && deal && (
          <FunderWorkspace deal={deal} />
        )}

        {/* Accepted-offer summary as context for the Accept + e-sign step. */}
        {step.stageKey === "offer_accepted" && interactive && deal && (
          <FunderResponsesBoard deal={deal} mode="accepted" />
        )}

        {/* ───── Capture area — the fields live HERE, at the step where you ask ───── */}
        {showBox ? (
          <div className={`mt-4 rounded-lg border border-dashed p-3 space-y-3 ${interactive ? "border-ocean-blue/40 bg-white dark:bg-gray-800" : "border-gray-300 dark:border-gray-700 bg-gray-100/70 dark:bg-gray-800/40"}`}>
            {!interactive && (
              <p className="text-[11px] text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                <LockClosedIcon className="w-3.5 h-3.5 shrink-0" />
                Start the lead at the top (name + phone) — then type each answer right here as you ask, and saving logs the call and advances the stage.
              </p>
            )}

            {/* Structured fields — visible always; editable once a lead is live */}
            {step.fields?.length ? (
              <div className="grid sm:grid-cols-2 gap-3">
                {step.fields.map((f) => (
                  <div key={f.key}>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">
                      {f.label}
                    </label>
                    <input
                      className="input-field w-full disabled:opacity-60 disabled:cursor-not-allowed"
                      type={f.kind === "number" || f.kind === "money" ? "number" : f.kind === "date" ? "date" : "text"}
                      value={values[f.key] ?? ""}
                      onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={f.placeholder}
                      disabled={!interactive}
                    />
                    {f.hint && <p className="mt-1 text-[11px] text-gray-400">{f.hint}</p>}
                  </div>
                ))}
              </div>
            ) : null}

            {/* Stips / info checklist */}
            {step.collect?.length ? (
              <div>
                <p className="text-xs font-medium text-gray-600 dark:text-gray-400 mb-1 flex items-center gap-1">
                  <DocumentCheckIcon className="w-4 h-4 text-gray-400" /> Check off what you collected
                </p>
                <div className="flex flex-wrap gap-2">
                  {step.collect.map((c) => {
                    const on = checked.includes(c);
                    return (
                      <button
                        key={c}
                        type="button"
                        disabled={!interactive}
                        onClick={() => setChecked((arr) => (on ? arr.filter((x) => x !== c) : [...arr, c]))}
                        className={`text-[11px] px-2 py-1 rounded-full border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                          on
                            ? "bg-emerald-100 border-emerald-300 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                            : "bg-gray-100 dark:bg-gray-700 border-transparent text-gray-700 dark:text-gray-200"
                        }`}
                      >
                        {on ? "✓ " : ""}
                        {c}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Log + save — only once a live lead is loaded */}
            {interactive && (
              <>
                <div className="grid sm:grid-cols-[1fr_auto] gap-2 items-end">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Log the call / note</label>
                    <textarea
                      className="input-field w-full h-16"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="What happened on this touch? (optional)"
                    />
                  </div>
                  <select
                    className="input-field"
                    value={outcome}
                    onChange={(e) => setOutcome(e.target.value)}
                    title="Touch type"
                  >
                    <option value="call">Call</option>
                    <option value="email">Email</option>
                    <option value="note">Note</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-gray-400">
                    {step.stageKey === "application_sent" && !done
                      ? `Save note = log only. “Mark ${stageLabel} done” only moves the stage — it sends NOTHING to the merchant. Send with the buttons above.`
                      : step.stageKey && !done
                        ? `Save note = log only. “${step.cta ? step.cta : `Mark ${stageLabel} done`}” moves the deal + fires the automation.`
                        : "Saves the info and logs it to the deal."}
                  </p>
                  <div className="flex items-center gap-2">
                    {/* Log-only save — for touches that shouldn't move the deal */}
                    {step.stageKey && !done && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onComplete(step, values, note, outcome, checked, false)}
                        className="text-sm font-semibold px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {busy ? "Saving…" : "Save note"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onComplete(step, values, note, outcome, checked, !done)}
                      className={`text-sm font-semibold px-4 py-2 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed ${
                        done ? "border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200" : "bg-ocean-blue text-white hover:opacity-90"
                      }`}
                    >
                      {busy ? "Saving…" : done ? "Update this step" : step.cta ?? (step.stageKey ? `Mark ${stageLabel} done` : "Save & log")}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}

        {/* Reference link to the screen for this step — always available */}
        {step.route && (
          <Link to={step.route.to} className="mt-3 inline-flex items-center gap-1 text-sm text-ocean-blue hover:underline">
            {step.route.label} <ArrowRightIcon className="w-3.5 h-3.5" />
          </Link>
        )}

        {/* A deal can die at ANY step — let the closer close it from right here.
            Opens the SAME shared close-deal flow the top context bar uses. Live
            deals only (hidden in reference/browse mode). */}
        {interactive && (
          <div className="mt-4 pt-3 border-t border-gray-200 dark:border-gray-700 flex justify-end">
            <button
              type="button"
              onClick={onCloseDeal}
              title="Deal died here? Close it — nurture, declined, or dead"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
            >
              <XMarkIcon className="w-3.5 h-3.5" /> Close deal
            </button>
          </div>
        )}
        </>)}
      </div>
    </li>
  );
}

// ───────────────────────── Live funnel (real deals) ─────────────────────────

function FunnelBoard() {
  const [pipe, setPipe] = useState<"mca" | "vcf">("mca");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openStage, setOpenStage] = useState<string | null>(null);
  const [stageDeals, setStageDeals] = useState<DealWithCustomer[]>([]);
  const [dealsLoading, setDealsLoading] = useState(false);

  useEffect(() => {
    const load = () =>
      getDealStats()
        .then((s) => setCounts(s.byStatus))
        .catch((e) => setError(e instanceof Error ? e.message : "Failed to load funnel"))
        .finally(() => setLoading(false));
    load();
    // Live-ish: stage moves show up without a manual refresh.
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  const def = pipe === "mca" ? MCA_PIPELINE : VCF_PIPELINE;
  const coreStages = def.stages.filter((s) => !TERMINAL.includes(s.key));
  const max = useMemo(() => Math.max(1, ...coreStages.map((s) => counts[s.key] ?? 0)), [counts, pipe]);

  async function openStageDeals(stageKey: string) {
    if (openStage === stageKey) {
      setOpenStage(null);
      return;
    }
    setOpenStage(stageKey);
    setDealsLoading(true);
    try {
      const deals = await getAllDeals({ status: stageKey as DealStatus, deal_type: pipe });
      setStageDeals(deals);
    } catch {
      setStageDeals([]);
    } finally {
      setDealsLoading(false);
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">Where every lead is right now</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">Live deal counts by stage. Click a stage to see the leads and jump into one.</p>
        </div>
        <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm">
          {(["mca", "vcf"] as const).map((p) => (
            <button
              key={p}
              onClick={() => {
                setPipe(p);
                setOpenStage(null);
              }}
              className={`px-3 py-1.5 ${pipe === p ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
            >
              {p.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="text-sm text-gray-400">Loading funnel…</p>
      ) : (
        <>
        {/* Bars never reflow — the clicked stage's deals render in a single fixed
            area BELOW the chart (see below), not inserted between the bars. */}
        <div className="space-y-1.5">
          {coreStages.map((s) => {
            const c = counts[s.key] ?? 0;
            const pct = Math.round((c / max) * 100);
            const open = openStage === s.key;
            return (
              <button
                key={s.key}
                onClick={() => openStageDeals(s.key)}
                className={`w-full group flex items-center gap-3 text-left rounded ${open ? "ring-1 ring-ocean-blue/40 bg-ocean-blue/5" : ""}`}
              >
                <span className={`w-36 shrink-0 text-sm truncate ${open ? "font-semibold text-ocean-blue" : "text-gray-700 dark:text-gray-200"}`}>{s.label}</span>
                <span className="flex-1 h-7 rounded bg-gray-100 dark:bg-gray-900 overflow-hidden relative">
                  <span
                    className={`absolute inset-y-0 left-0 rounded ${open ? "bg-ocean-blue" : "bg-ocean-blue/70 group-hover:bg-ocean-blue"}`}
                    style={{ width: `${Math.max(pct, c > 0 ? 8 : 0)}%` }}
                  />
                </span>
                <span className="w-10 shrink-0 text-right text-sm font-semibold text-gray-900 dark:text-white">{c}</span>
              </button>
            );
          })}
        </div>

        {/* Single expansion area below the whole chart — appears/disappears here so
            the bars above stay put. Empty stages get a subtle note, not a panel. */}
        {openStage && (() => {
          const label = coreStages.find((s) => s.key === openStage)?.label ?? openStage;
          return (
            <div className="mt-3 rounded-lg border border-ocean-blue/30 bg-gray-50 dark:bg-gray-900 p-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                  Leads in <span className="text-ocean-blue">{label}</span>
                </span>
                <button
                  onClick={() => setOpenStage(null)}
                  className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                  title="Close"
                >
                  <XMarkIcon className="w-4 h-4" />
                </button>
              </div>
              {dealsLoading ? (
                <p className="text-xs text-gray-400 px-1 py-1">Loading…</p>
              ) : stageDeals.length === 0 ? (
                <p className="text-xs text-gray-400 italic px-1 py-1">No leads in this stage right now.</p>
              ) : (
                <ul className="max-h-64 overflow-y-auto divide-y divide-gray-200 dark:divide-gray-700">
                  {stageDeals.map((d) => (
                    <li key={d.id}>
                      <Link to={`/admin/deals/${d.id}`} className="flex items-center justify-between gap-2 px-2 py-1.5 text-sm hover:bg-white dark:hover:bg-gray-800 rounded">
                        <span className="text-gray-700 dark:text-gray-200 truncate">
                          {d.customer?.business_name || [d.customer?.first_name, d.customer?.last_name].filter(Boolean).join(" ") || d.deal_number}
                        </span>
                        <span className="text-xs text-gray-400 shrink-0">
                          {d.amount_requested ? `$${Math.round(d.amount_requested).toLocaleString()}` : ""} →
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })()}
        </>
      )}
      <p className="mt-4 text-xs text-gray-400">
        Stages shown exclude Nurture / Declined / Dead. Open a deal to see its full pipeline and next action.
      </p>
    </div>
  );
}
