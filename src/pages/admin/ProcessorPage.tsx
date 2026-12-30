import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  BuildingStorefrontIcon,
  ChevronRightIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  BoltIcon,
  MoonIcon,
  NoSymbolIcon,
  StarIcon,
  Squares2X2Icon,
} from "@heroicons/react/24/outline";
import { StarIcon as StarSolid } from "@heroicons/react/24/solid";
import supabase from "@/supabase";
import { dateTimeET } from "@/utils/time";
import { useUserProfile } from "@/context/UserProfileContext";
import useIsProcessor from "@/hooks/useIsProcessor";
import TextMerchantPanel from "@/components/admin/TextMerchantPanel";
import StageHistogram, { type CountsState } from "@/components/admin/processor/StageHistogram";
import SchedulePicker from "@/components/admin/processor/SchedulePicker";
import ProcessorDetailDrawer from "@/components/admin/processor/ProcessorDetailDrawer";
import GateTracker from "@/components/admin/processor/GateTracker";
import QuickAppModal from "@/components/admin/processor/QuickAppModal";
import { ApplicationDoor } from "@/components/admin/application/ApplicationDoor";
import { useApplicationSendMode } from "@/hooks/useApplicationSendMode";
import ProcessorScoreboard from "@/components/admin/processor/ProcessorScoreboard";
import ApplicationChaseTab from "@/components/admin/processor/ApplicationChaseTab";
import FunderChaseTab from "@/components/admin/processor/FunderChaseTab";
import MerchantUpdatesTab from "@/components/admin/processor/MerchantUpdatesTab";
import useProcessorUpdatesBadge from "@/hooks/useProcessorUpdatesBadge";
import DialOriginsPanel from "@/components/admin/DialOriginsPanel";
import ApplicationSignatureBadge from "@/components/admin/ApplicationSignatureBadge";
import useApplicationSignatures from "@/hooks/useApplicationSignatures";
import UnderwritingLauncher from "@/components/shared/UnderwritingLauncher";
import useUnderwritingSummaries from "@/hooks/useUnderwritingSummaries";
import { MCA_PIPELINE, VCF_PIPELINE } from "@/data/pipelines";
import { DEAL_STATUS_CONFIG, PARKED_STATUSES, type DealStatus, type LostReason } from "@/types/deals";
import ParkReasonPicker from "@/components/shared/ParkReasonPicker";
import {
  closerLabel,
  hasReachedApplicationSent,
  hasStatements,
  isInterested,
  matchesSegment,
  merchantName,
  nextAction,
  prettyPhone,
  workBucket,
  type CallbackSegment,
  type Pipe,
  type PipelineRow,
  type Sort,
  type WorkBucket,
  isSubmittable,
} from "@/components/admin/processor/types";

const LIST_CAP = 500;

// Fixed 30-day window for the dial-origins panel. MODULE-LEVEL AND STABLE on
// purpose: DialOriginsPanel keys its fetch on the Date identities, so building
// these inside the component would hand it new objects every render and spin the
// RPC forever. Computed once at page load, which is the right granularity for a
// 30-day window anyway.
const ORIGINS_TO = new Date();
const ORIGINS_FROM = new Date(ORIGINS_TO.getTime() - 30 * 24 * 60 * 60 * 1000);

type ListState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: PipelineRow[] };

const SORTS: { key: Sort; label: string }[] = [
  { key: "recent", label: "Recent" },
  { key: "age", label: "Age" },
  { key: "callback", label: "Callback" },
  { key: "stage", label: "Stage" },
  { key: "amount", label: "Amount" },
  { key: "closer", label: "Closer" },
];

const SEGMENTS: { key: CallbackSegment; label: string }[] = [
  { key: "all", label: "All due" },
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Today" },
  { key: "next7", label: "Next 7 days" },
  { key: "fortnight", label: "This fortnight" },
];

// The workflow buckets — the primary navigation, in the natural order of the job.
type BucketKey = "all" | WorkBucket | "callbacks" | "stale";

const BUCKETS: {
  key: BucketKey;
  label: string;
  hint: string;
  ring: string; // active border + text
  dot: string; // count accent
}[] = [
  {
    key: "all",
    label: "All in play",
    hint: "Every interested lead",
    ring: "border-ocean-blue text-ocean-blue",
    dot: "text-ocean-blue",
  },
  {
    key: "needs_app",
    label: "Needs application",
    hint: "Interested — app not done",
    ring: "border-purple-500 text-purple-700 dark:text-purple-300",
    dot: "text-purple-600 dark:text-purple-400",
  },
  {
    key: "needs_stmts",
    label: "Needs bank statements",
    hint: "App done — no statements",
    ring: "border-sky-500 text-sky-700 dark:text-sky-300",
    dot: "text-sky-600 dark:text-sky-400",
  },
  {
    key: "ready_qa",
    label: "Ready for QA",
    hint: "App + statements in",
    ring: "border-amber-500 text-amber-700 dark:text-amber-300",
    dot: "text-amber-600 dark:text-amber-400",
  },
  {
    key: "ready_submit",
    label: "GO · run Product Fit",
    hint: "QA passed GO — owner runs Product Fit",
    ring: "border-emerald-500 text-emerald-700 dark:text-emerald-300",
    dot: "text-emerald-600 dark:text-emerald-400",
  },
  {
    key: "callbacks",
    label: "Callbacks due",
    hint: "Next two weeks",
    ring: "border-blue-500 text-blue-700 dark:text-blue-300",
    dot: "text-blue-600 dark:text-blue-400",
  },
  {
    key: "stale",
    label: "Stale ≥14d → Nurture",
    hint: "Two weeks, no traction",
    ring: "border-red-500 text-red-700 dark:text-red-300",
    dot: "text-red-600 dark:text-red-400",
  },
];

function stageChip(status: string | null) {
  const cfg = status ? DEAL_STATUS_CONFIG[status as DealStatus] : undefined;
  const cls = cfg
    ? `${cfg.bgColor} ${cfg.color}`
    : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300";
  return { label: cfg?.label ?? status ?? "—", cls };
}

/** Does a callback fall in the "due" window (overdue/today/fortnight), or the
 *  narrowed sub-segment when one is chosen? */
function matchesCallbackBucket(r: PipelineRow, seg: CallbackSegment): boolean {
  if (seg === "all") {
    return (
      matchesSegment(r, "overdue") || matchesSegment(r, "today") || matchesSegment(r, "fortnight")
    );
  }
  return matchesSegment(r, seg);
}

const NEXT_TONE: Record<string, string> = {
  app: "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300",
  stmts: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  qa: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  ready: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
};

export default function ProcessorPage() {
  const { isSuperAdmin } = useUserProfile();
  const { isProcessor, loading: procLoading, error: procError } = useIsProcessor();
  const authorized = isSuperAdmin || isProcessor;

  const [counts, setCounts] = useState<CountsState>({ kind: "loading" });
  const [list, setList] = useState<ListState>({ kind: "idle" });
  const [pipe, setPipe] = useState<Pipe>("mca");
  // APPLICATION CHASE IS THE DEFAULT VIEW. Owner, 9/21: "Application Chase is
  // buried in the UI... when it should be a main view for the processor... this
  // is her job!" It was third in a row of small text buttons below the
  // scoreboard and the bucket grid, so the page opened on a funnel overview
  // instead of the queue she actually works.
  const [view, setView] = useState<"funnel" | "board" | "chase" | "funders" | "updates">("chase");
  // The unread count on the Updates tab. Shares the hook the sidebar pill uses,
  // so the two can never disagree about how much is waiting.
  const updatesBadge = useProcessorUpdatesBadge();
  const [bucket, setBucket] = useState<BucketKey>("all");
  const [stage, setStage] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("recent");
  const [segment, setSegment] = useState<CallbackSegment>("all");
  const [search, setSearch] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  // Which part of the drawer to land on. "funders" comes from the row's
  // "Submit →" so one click reaches the picker instead of the top of a long
  // drawer. Cleared whenever the drawer closes, so a later open is neutral.
  const [drawerFocus, setDrawerFocus] = useState<"funders" | null>(null);
  const [quickAppDealId, setQuickAppDealId] = useState<string | null>(null);
  // application_send_mode: anything but "legacy" → the row button opens the one application.
  const sendMode = useApplicationSendMode();
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  // Per-row armed nurture (armOrFire) — houses the two-step confirm without a popup.
  const [nurtureArmed, setNurtureArmed] = useState<string | null>(null);
  const [dndArmed, setDndArmed] = useState<string | null>(null);
  const armTimer = useRef<number | null>(null);
  const dndTimer = useRef<number | null>(null);
  const [rowErr, setRowErr] = useState<string | null>(null);

  const loadCounts = useCallback(async () => {
    if (!authorized) return;
    setCounts({ kind: "loading" });
    try {
      const { data, error } = await supabase.rpc("processor_stage_counts");
      if (error) throw new Error(error.message);
      const map = (data ?? {}) as Record<string, number>;
      const total = Object.values(map).reduce((a, b) => a + (b || 0), 0);
      setCounts({ kind: "ready", counts: map, total });
    } catch (e) {
      setCounts({
        kind: "error",
        message: e instanceof Error ? e.message : "Failed to load the board counts.",
      });
    }
  }, [authorized]);

  const loadRows = useCallback(async () => {
    if (!authorized) return;
    setList({ kind: "loading" });
    try {
      const { data, error } = await supabase.rpc("processor_pipeline_rows", {
        p_pipe: pipe,
        p_sort: sort,
        p_limit: LIST_CAP,
      });
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as unknown as PipelineRow[];
      setList({ kind: "ready", rows });
    } catch (e) {
      // UNREADABLE ≠ empty.
      setList({
        kind: "error",
        message: e instanceof Error ? e.message : "Failed to load the pipeline.",
      });
    }
  }, [authorized, pipe, sort]);

  useEffect(() => {
    if (authorized) void loadCounts();
  }, [authorized, loadCounts]);

  useEffect(() => {
    if (authorized) void loadRows();
  }, [authorized, loadRows]);

  const reloadAll = useCallback(() => {
    void loadCounts();
    void loadRows();
  }, [loadCounts, loadRows]);

  const allRows = useMemo(() => (list.kind === "ready" ? list.rows : []), [list]);

  // WAS IT SIGNED? processor_pipeline_rows resolves a signature timestamp but
  // carries no "have we read this merchant's documents yet" channel, so on its
  // own this board could only ever say "unknown" for anything not positively
  // signed. deal_application_status() is local-tables-only, money-wall-aware and
  // safe on a list, and returns the real three-state verdict plus the phantom
  // flag — so the board says the same thing the Application chase tab says.
  const rowDealIds = useMemo(() => allRows.map((r) => r.id), [allRows]);
  const { signatureFor, sentAtFor, sendEvidenceFor, statusFor, linkFor } = useApplicationSignatures(rowDealIds);

  // HAS THIS FILE ALREADY BEEN UNDERWRITTEN? One lean read for the whole board
  // (ids + the two verdict ratings, no jsonb) so a row can offer "View
  // underwriting" on a deal somebody already paid to run, instead of "Run" —
  // which is how the same statements get underwritten twice. Nothing here
  // invokes the underwriter; that happens only on a click, in the modal.
  const { verdictFor: uwVerdictFor, reload: reloadUnderwriting } =
    useUnderwritingSummaries(rowDealIds);

  // The working funnel: interested-but-not-yet-submission-ready.
  const inScopeRows = useMemo(
    () => allRows.filter((r) => isInterested(pipe, r.status)),
    [allRows, pipe],
  );

  // Bucket counts (computed off the in-scope funnel, not the whole board).
  const bucketCounts = useMemo(() => {
    const c: Record<BucketKey, number> = {
      all: inScopeRows.length,
      needs_app: 0,
      needs_stmts: 0,
      ready_qa: 0,
      ready_submit: 0,
      callbacks: 0,
      stale: 0,
    };
    for (const r of inScopeRows) {
      c[workBucket(r)] += 1;
      if (matchesCallbackBucket(r, "all")) c.callbacks += 1;
      if (r.is_stale) c.stale += 1;
    }
    return c;
  }, [inScopeRows]);

  /** Dollars in play per bucket — Σ amount_requested over the bucket's members. */
  const bucketDollars = useMemo(() => {
    const d: Record<BucketKey, number> = {
      all: 0, needs_app: 0, needs_stmts: 0, ready_qa: 0, ready_submit: 0, callbacks: 0, stale: 0,
    };
    for (const r of inScopeRows) {
      const amt = Number(r.amount_requested ?? 0) || 0;
      if (!amt) continue;
      d.all += amt;
      d[workBucket(r)] += amt;
      if (matchesCallbackBucket(r, "all")) d.callbacks += amt;
      if (r.is_stale) d.stale += amt;
    }
    return d;
  }, [inScopeRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base = view === "board" ? allRows : inScopeRows;
    return base.filter((r) => {
      if (mineOnly && !r.working_is_mine) return false;
      if (q) {
        const hay = [r.business_name, r.contact_name, r.phone, r.email, r.deal_number]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (view === "board") {
        if (stage && r.status !== stage) return false;
        if (!matchesSegment(r, segment)) return false;
        return true;
      }
      // Funnel view — the bucket is the primary filter.
      switch (bucket) {
        case "all":
          return true;
        case "callbacks":
          return matchesCallbackBucket(r, segment);
        case "stale":
          return !!r.is_stale;
        default:
          return workBucket(r) === bucket;
      }
    });
  }, [allRows, inScopeRows, view, mineOnly, search, stage, segment, bucket]);

  const stageDefs = (pipe === "mca" ? MCA_PIPELINE : VCF_PIPELINE).stages;

  const setRowSchedule = useCallback(
    async (rpc: string, dealId: string, argKey: string, iso: string) => {
      const { error } = await supabase.rpc(rpc, { p_deal_id: dealId, [argKey]: iso });
      if (error) throw new Error(error.message);
      reloadAll();
    },
    [reloadAll],
  );

  const toggleWorking = useCallback(
    async (dealId: string) => {
      setRowBusy(dealId);
      setRowErr(null);
      try {
        const { error } = await supabase.rpc("processor_toggle_working", { p_deal_id: dealId });
        if (error) throw new Error(error.message);
        await loadRows();
      } catch (e) {
        setRowErr(e instanceof Error ? e.message : "Couldn't update the working claim.");
      } finally {
        setRowBusy(null);
      }
    },
    [loadRows],
  );

  // Arming reveals the reason picker; the reason IS the confirmation.
  const armOrFireNurture = useCallback(
    (dealId: string, reason?: LostReason) => {
      if (armTimer.current) window.clearTimeout(armTimer.current);
      if (nurtureArmed === dealId && reason) {
        setNurtureArmed(null);
        setRowBusy(dealId);
        setRowErr(null);
        void (async () => {
          try {
            const { error } = await supabase.rpc("processor_move_to_nurture", {
              p_deal_id: dealId,
              p_reason: reason,
            });
            if (error) throw new Error(error.message);
            // PUSH THE PARK TO GHL. processor_move_to_nurture only writes our own
            // deals row — unlike updateDealStatus it never syncs — so before this,
            // a "nurtured" merchant stayed OPEN in GHL at their old stage: still in
            // GHL workflows, still dialable in VibeReach, and still showing the old
            // stage on every GHL-fed surface. Verified 9/13: 14 of 14 sampled
            // nurture deals were status:"open" in GHL. ghl-sync maps
            // nurture → "Nurture / Re-engage" already, so one invoke closes the gap.
            // Best-effort by design: the local park already succeeded and must not
            // be rolled back over a sync hiccup — but the failure is SHOWN, never
            // swallowed, so a half-applied park is visible instead of silent.
            try {
              const { error: syncErr } = await supabase.functions.invoke("ghl-sync", {
                body: { entity: "deal", id: dealId },
              });
              if (syncErr) {
                setRowErr(`Moved to nurture here, but VibeReach did not update — they may still be dialed. (${syncErr.message})`);
              }
            } catch (e) {
              setRowErr(`Moved to nurture here, but VibeReach did not update — they may still be dialed. (${e instanceof Error ? e.message : "sync failed"})`);
            }
            reloadAll();
          } catch (e) {
            setRowErr(e instanceof Error ? e.message : "Couldn't move to nurture.");
          } finally {
            setRowBusy(null);
          }
        })();
      } else {
        setNurtureArmed(dealId);
        armTimer.current = window.setTimeout(() => setNurtureArmed(null), 4000);
      }
    },
    [nurtureArmed, reloadAll],
  );

  // Row-level DND: turning it ON is armed (two-step); turning it OFF (clearing a
  // mistaken flag) is immediate.
  const setDnd = useCallback(
    (dealId: string, on: boolean) => {
      setRowBusy(dealId);
      setRowErr(null);
      void (async () => {
        try {
          const { error } = await supabase.rpc("processor_set_dnd", { p_deal_id: dealId, p_on: on });
          if (error) throw new Error(error.message);
          reloadAll();
        } catch (e) {
          setRowErr(e instanceof Error ? e.message : "Couldn't update Do-Not-Contact.");
        } finally {
          setRowBusy(null);
        }
      })();
    },
    [reloadAll],
  );

  const armOrFireDnd = useCallback(
    (dealId: string) => {
      if (dndTimer.current) window.clearTimeout(dndTimer.current);
      if (dndArmed === dealId) {
        setDndArmed(null);
        setDnd(dealId, true);
      } else {
        setDndArmed(dealId);
        dndTimer.current = window.setTimeout(() => setDndArmed(null), 4000);
      }
    },
    [dndArmed, setDnd],
  );

  const selectedRow = useMemo(
    () => allRows.find((r) => r.id === selectedDealId) ?? null,
    [allRows, selectedDealId],
  );

  // ── Gating ──
  if (procLoading && !isSuperAdmin) {
    return (
      <div className="p-8 text-sm text-gray-500 dark:text-gray-400">
        <span className="loading loading-spinner loading-sm" /> Checking access…
      </div>
    );
  }
  if (!authorized) {
    return (
      <div className="max-w-lg mx-auto mt-16 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 p-6 text-center">
        <ExclamationTriangleIcon className="w-8 h-8 mx-auto text-amber-500" />
        <h1 className="mt-2 text-lg font-bold text-gray-900 dark:text-white">Not authorized</h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
          The Processor workspace is available to processors and super-admins only.
          {procError ? " (Your access check did not complete — try reloading.)" : ""}
        </p>
      </div>
    );
  }

  const loading = counts.kind === "loading" || list.kind === "loading";

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-3">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Squares2X2Icon className="w-6 h-6 text-ocean-blue" />
          Processor
        </h1>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-sm shadow-sm">
            {(["mca", "vcf"] as Pipe[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setPipe(p);
                  setStage(null);
                }}
                className={`px-3 py-1.5 font-semibold ${
                  pipe === p
                    ? "bg-ocean-blue text-white"
                    : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                }`}
              >
                {p.toUpperCase()}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={reloadAll}
            disabled={loading}
            className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 dark:text-gray-400 hover:text-ocean-blue disabled:opacity-50"
            title="Reload"
          >
            <ArrowPathIcon className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* 1. Mission banner — the job, in plain English, plus the 4-gate legend. */}
      <div className="rounded-xl border border-ocean-blue/30 dark:border-ocean-blue/40 bg-ocean-blue/5 dark:bg-ocean-blue/10 p-4 sm:p-5 mb-4">
        <h2 className="text-sm font-bold text-gray-900 dark:text-white">Your job, in one line</h2>
        <p className="mt-1 text-sm text-gray-700 dark:text-gray-200 leading-relaxed">
          Take every lead where the customer showed interest and drive it to{" "}
          <span className="font-bold text-ocean-blue">submission-ready</span>: complete the{" "}
          <span className="font-semibold">application</span>, collect{" "}
          <span className="font-semibold">bank statements</span>,{" "}
          <span className="font-semibold">QA</span> it, then mark it{" "}
          <span className="font-bold text-emerald-600 dark:text-emerald-400">ready to submit</span>.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-gray-600 dark:text-gray-300">
          <span className="uppercase tracking-wide text-gray-400 font-semibold">The 4 gates</span>
          {[
            { n: 1, t: "Interested" },
            { n: 2, t: "Application complete" },
            { n: 3, t: "Bank statements in" },
            { n: 4, t: "QA passed" },
          ].map((gate) => (
            <span key={gate.n} className="inline-flex items-center gap-1">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-gray-300 dark:bg-gray-600 text-gray-700 dark:text-gray-100 text-[9px] font-bold">
                {gate.n}
              </span>
              {gate.t}
            </span>
          ))}
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
            → ✅ READY TO SUBMIT
          </span>
        </div>
        <p className="mt-3 text-xs text-gray-600 dark:text-gray-300">
          📎 Merchants can always email their documents (bank statements, ID, etc.) to{" "}
          <a href="mailto:sales@send.mfunding.net" className="font-semibold text-ocean-blue">
            sales@send.mfunding.net
          </a>
          .
        </p>
      </div>

      {/* PRIMARY NAVIGATION, ABOVE EVERYTHING. The chase is the job, so the
          switch to it comes before the scoreboard rather than after it and
          the bucket grid (owner, 9/21: "buried in the UI"). */}
      {/* View switch + "By stage" board */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-xs">
          {(
            [
              // FIRST, because it is the job. partial → unsigned → signed →
              // statements → GO/NO-GO, each bucket naming what she has to chase.
              { key: "chase", label: "📋 Application chase" },
              // SECOND: what CHANGED. Not first — Application chase was moved to
              // first deliberately ("this is her job!") and displacing it would
              // undo that. The badge is what pulls her here, not the position.
              { key: "updates", label: "🔔 Updates" },
              // Chasing funders is the other half of the job and it was
              // invisible until now — one row per submission, not per deal.
              { key: "funders", label: "📨 Funder chase" },
              { key: "funnel", label: "Interested → Ready" },
              { key: "board", label: "Whole board (by stage)" },
            ] as const
          ).map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => {
                setView(v.key);
                setStage(null);
              }}
              className={`relative px-3 py-1.5 font-semibold ${
                view === v.key
                  ? "bg-ocean-blue text-white"
                  : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              }`}
            >
              {v.label}
              {/* The unread count, on the tab itself. Amber "?" when the count
                  could not be read — a tab that silently shows nothing is the
                  failure this whole feature exists to stop. */}
              {v.key === "updates" && updatesBadge.count === null && updatesBadge.error && (
                <span
                  title={`Unread merchant-file changes could not be counted (${updatesBadge.error}). This is NOT zero.`}
                  className="ml-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white"
                >
                  ?
                </span>
              )}
              {v.key === "updates" && (updatesBadge.count ?? 0) > 0 && (
                <span
                  title={`${updatesBadge.count} unread change${updatesBadge.count === 1 ? "" : "s"} on merchant files`}
                  className={`ml-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold tabular-nums text-white ${
                    view === v.key ? "bg-white/25" : "bg-violet-600"
                  }`}
                >
                  {(updatesBadge.count ?? 0) > 99 ? "99+" : updatesBadge.count}
                </span>
              )}
            </button>
          ))}
        </div>
        {view === "board" && stage && (
          <button
            type="button"
            onClick={() => setStage(null)}
            className="text-[11px] font-semibold text-ocean-blue hover:underline"
          >
            Clear stage filter ×
          </button>
        )}
      </div>

      {/* Processor scoreboard — what got DONE (today / 7d / 30d), per processor. */}
      <ProcessorScoreboard />

      {/* 2. Workflow buckets — the primary navigation (funnel view). */}
      {view === "funnel" && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2 mb-4">
          {BUCKETS.map((b) => {
            const active = bucket === b.key;
            const n = bucketCounts[b.key];
            return (
              <button
                key={b.key}
                type="button"
                onClick={() => setBucket(b.key)}
                aria-pressed={active}
                className={`text-left rounded-xl border bg-white dark:bg-gray-800 p-3 transition-colors ${
                  active
                    ? `${b.ring} ring-1 ring-current`
                    : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
                }`}
              >
                <div
                  className={`text-2xl font-bold tabular-nums ${active ? b.dot : "text-gray-900 dark:text-white"}`}
                >
                  {list.kind === "ready" ? n.toLocaleString() : "—"}
                </div>
                {/* Dollars in play in this bucket (Σ amount requested). */}
                {list.kind === "ready" && bucketDollars[b.key] > 0 && (
                  <div className="text-[11px] font-semibold tabular-nums text-emerald-600 dark:text-emerald-400 leading-tight">
                    ${Math.round(bucketDollars[b.key]).toLocaleString()}
                  </div>
                )}
                <div className="mt-0.5 text-[11px] font-semibold text-gray-700 dark:text-gray-200 leading-tight">
                  {b.label}
                </div>
                <div className="text-[10px] text-gray-400 leading-tight">{b.hint}</div>
              </button>
            );
          })}
        </div>
      )}


      {/* Board view — the full all-stages histogram (owner still wants it). */}
      {view === "board" && (
        <div className="rounded-xl border border-ocean-blue/30 dark:border-ocean-blue/40 bg-white dark:bg-gray-800 p-5 mb-4">
          <div className="flex items-center gap-2 mb-3">
            <h2 className="text-sm font-bold text-gray-900 dark:text-white">
              Where every lead is right now
              {counts.kind === "ready" && (
                <span className="ml-1 text-xs font-normal text-gray-400">
                  ({counts.total.toLocaleString()} deals)
                </span>
              )}
            </h2>
          </div>
          <StageHistogram
            state={counts}
            stages={stageDefs}
            activeStage={stage}
            onSelect={setStage}
            onRetry={() => void loadCounts()}
          />
        </div>
      )}

      {/* WHERE THE WORK CAME FROM (last 30 days, whole floor).
          A processor is deciding what to chase, and origin is the strongest
          prior available: over the 30 days to 2026-09-21, cold-list dials were
          97% of all dialling and produced ZERO positive dispositions, while
          live transfers, real-time appointments and existing pipeline produced
          every one. Fixed window on purpose — this page has no date picker, and
          a silently-scoped number is worse than an explicitly-scoped one. */}
      {view !== "chase" && view !== "funders" && view !== "updates" && (
        <DialOriginsPanel from={ORIGINS_FROM} to={ORIGINS_TO} rangeLabel="last 30 days · whole floor" />
      )}

      {/* 3a. THE APPLICATION CHASE — its own tab, its own queue RPC. */}
      {/* 3a-ii. THE FUNDER CHASE — flat queue, one row per submission. */}
      {view === "funders" && <FunderChaseTab />}

      {/* 3a-iii. WHAT CHANGED — the durable half of the merchant-update alert.
          The corner toast is for the processor who is looking; this is for the
          one who was not on the page when the merchant wrote in. */}
      {view === "updates" && <MerchantUpdatesTab />}

      {view === "chase" && (
        <ApplicationChaseTab
          onOpen={setSelectedDealId}
          onQuickApp={setQuickAppDealId}
          onChanged={reloadAll}
        />
      )}

      {/* 3b. The lead list */}
      {view !== "chase" && view !== "funders" && (
      <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative">
            <MagnifyingGlassIcon className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company, phone, email…"
              className="pl-8 pr-3 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white w-64"
            />
          </div>
          <button
            type="button"
            onClick={() => setMineOnly((v) => !v)}
            aria-pressed={mineOnly}
            className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-full border transition-colors ${
              mineOnly
                ? "border-amber-500 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200"
                : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-amber-500"
            }`}
          >
            <StarSolid className="w-3.5 h-3.5" /> My working set
          </button>

          <div className="ml-auto flex items-center gap-1">
            <span className="text-[10px] uppercase tracking-wide text-gray-400">Sort</span>
            {SORTS.map((o) => (
              <button
                key={o.key}
                type="button"
                onClick={() => setSort(o.key)}
                aria-pressed={sort === o.key}
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border transition-colors ${
                  sort === o.key
                    ? "border-ocean-blue bg-ocean-blue/10 text-ocean-blue"
                    : "border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:border-gray-300 dark:hover:border-gray-600"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        {/* Callback sub-segments — shown for the Callbacks bucket, and in board view. */}
        {(view === "board" || bucket === "callbacks") && (
          <div className="flex flex-wrap items-center gap-1.5 mb-3">
            <span className="text-[10px] uppercase tracking-wide text-gray-400 mr-1">Callbacks</span>
            {SEGMENTS.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setSegment(s.key)}
                aria-pressed={segment === s.key}
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition-colors ${
                  segment === s.key
                    ? "border-ocean-blue bg-ocean-blue/10 text-ocean-blue"
                    : "border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:border-gray-300 dark:hover:border-gray-600"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}

        {rowErr && (
          <div className="mb-3 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {rowErr}
          </div>
        )}

        {/* Table */}
        {list.kind === "loading" && (
          <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 py-10">
            <span className="loading loading-spinner loading-sm" /> Loading the pipeline…
          </div>
        )}

        {list.kind === "error" && (
          <div className="flex items-start gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-3 text-xs text-red-700 dark:text-red-300">
            <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Couldn't load the pipeline.</div>
              <div className="mt-0.5">This is not an empty pipeline — it's an unreadable one.</div>
              <div className="mt-0.5 font-mono opacity-80">{list.message}</div>
              <button
                type="button"
                onClick={() => void loadRows()}
                className="mt-1.5 font-semibold text-ocean-blue hover:underline"
              >
                Try again →
              </button>
            </div>
          </div>
        )}

        {list.kind === "ready" && (
          <>
            <div className="text-[11px] text-gray-400 mb-2">
              Showing {filteredRows.length.toLocaleString()} of{" "}
              {(view === "board" ? allRows.length : inScopeRows.length).toLocaleString()}
              {allRows.length >= LIST_CAP ? "+" : ""}{" "}
              {view === "board" ? "deals" : "interested leads"}
              {allRows.length >= LIST_CAP && " (first " + LIST_CAP + " — narrow with filters)"}
            </div>

            {filteredRows.length === 0 ? (
              <div className="py-12 text-center">
                <BuildingStorefrontIcon className="w-9 h-9 mx-auto text-gray-300 dark:text-gray-600" />
                <p className="mt-2 text-sm font-semibold text-gray-700 dark:text-gray-200">
                  Nothing in this bucket.
                </p>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  This read succeeded — nothing matches right now. Pick another bucket above.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
                {/* Legend for the numbered "Steps to submit-ready" pips. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-b border-gray-100 dark:border-gray-800 text-[10px] text-gray-500 dark:text-gray-400">
                  <span className="uppercase tracking-wide font-semibold text-gray-400">Steps to submit-ready</span>
                  <span>① Interested</span>
                  <span>② Application complete</span>
                  <span>③ Bank statements in</span>
                  <span>④ QA passed</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">→ ✅ READY</span>
                </div>
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 dark:bg-gray-900/50 text-[10px] uppercase tracking-wide text-gray-400">
                      <th className="px-2 py-2 text-center w-10">★</th>
                      <th className="px-3 py-2 text-left">Company</th>
                      <th
                        className="px-3 py-2 text-left"
                        title="Progress through the 4 steps to submit-ready: ① Interested  ② Application complete  ③ Bank statements in  ④ QA passed → ready to submit"
                      >
                        Steps to submit-ready
                      </th>
                      <th className="px-3 py-2 text-left">Next action</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2 text-left">Contact</th>
                      <th
                        className="px-3 py-2 text-left"
                        title="Who most recently WORKED this deal (any logged activity) — distinct from the assigned closer shown under Contact"
                      >
                        Last touched by
                      </th>
                      <th className="px-3 py-2 text-right">Age</th>
                      <th className="px-3 py-2 text-left">Callback</th>
                      <th className="px-3 py-2 text-left">Appt</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {filteredRows.map((r) => {
                      const chip = stageChip(r.status);
                      const stale = !!r.is_stale;
                      const na = nextAction(r);
                      const parkedRow =
                        !!r.status && (PARKED_STATUSES as readonly string[]).includes(r.status);
                      return (
                        <tr
                          key={r.id}
                          className={`transition-colors ${
                            stale
                              ? "bg-red-50 dark:bg-red-900/15 hover:bg-red-100/70 dark:hover:bg-red-900/25"
                              : "hover:bg-gray-50 dark:hover:bg-gray-900/40"
                          }`}
                        >
                          {/* Working toggle */}
                          <td className="px-2 py-2 text-center align-top">
                            <button
                              type="button"
                              disabled={rowBusy === r.id}
                              onClick={() => void toggleWorking(r.id)}
                              title={
                                r.working_is_mine
                                  ? "You're working this — click to release"
                                  : r.working_by
                                    ? `Working: ${r.working_by_name || "someone"}`
                                    : "Claim this deal"
                              }
                              className="disabled:opacity-50"
                            >
                              {r.working_is_mine ? (
                                <StarSolid className="w-5 h-5 text-amber-500" />
                              ) : (
                                <StarIcon
                                  className={`w-5 h-5 ${
                                    r.working_by
                                      ? "text-amber-300"
                                      : "text-gray-300 dark:text-gray-600 hover:text-amber-400"
                                  }`}
                                />
                              )}
                            </button>
                            {r.working_by && !r.working_is_mine && (
                              <div className="text-[9px] text-gray-400 mt-0.5 max-w-[3rem] truncate">
                                {r.working_by_name || "held"}
                              </div>
                            )}
                          </td>

                          {/* Company */}
                          <td className="px-3 py-2 align-top">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedDealId(r.id)}
                                className="font-semibold text-gray-900 dark:text-white hover:text-ocean-blue text-left truncate max-w-[15rem]"
                                title="Open the work cockpit"
                              >
                                {merchantName(r)}
                              </button>
                              <Link
                                to={`/admin/setter-performance?deal=${r.id}`}
                                className="shrink-0 text-gray-400 hover:text-ocean-blue"
                                title="Open in the Setter Operations console to work it"
                              >
                                <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
                              </Link>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${chip.cls}`}
                              >
                                {chip.label}
                              </span>
                              {r.deal_number && (
                                <span className="text-[10px] text-gray-400">#{r.deal_number}</span>
                              )}
                              {/* SIGNED **OR UNSIGNED** — this used to render a
                                  ✍️ Signed chip only when signed, which meant an
                                  unsigned application looked identical to one
                                  nobody had ever sent. That silence is exactly
                                  the owner's complaint (49 of 63 sent
                                  applications are unsigned), so the shared badge
                                  now speaks in every state. `sentAt` comes from
                                  the row's stage, the only send signal this RPC
                                  carries — see the prop comment below. */}
                              <ApplicationSignatureBadge
                                signature={signatureFor(r.id)}
                                // sentAtFor returns null for a phantom stamp —
                                // one the VibeReach mirror wrote at deal
                                // creation — so the badge never reports a send
                                // that never happened. Falling back to the stage
                                // keeps the badge alive for a row the status RPC
                                // didn't answer for.
                                sentAt={sentAtFor(r.id) ?? (hasReachedApplicationSent(r) || null)}
                                sendEvidence={sendEvidenceFor(r.id)}
                                link={linkFor(r.id)}
                                evidenceAgeSeconds={statusFor(r.id)?.send_evidence_age_seconds ?? null}
                                hideWhenNothingSent
                              />
                            </div>
                          </td>

                          {/* Readiness (the 4-gate tracker) */}
                          <td className="px-3 py-2 align-top">
                            <GateTracker row={r} pipe={pipe} compact />
                          </td>

                          {/* Next action */}
                          <td className="px-3 py-2 align-top">
                            <button
                              type="button"
                              onClick={() => { setDrawerFocus(null); setSelectedDealId(r.id); }}
                              className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full ${NEXT_TONE[na.tone]} hover:opacity-80`}
                              title="Open the cockpit to do this"
                            >
                              {na.label}
                            </button>
                            {/* Statements in, or a GO/NO-GO recorded → she can
                                start the FIRST submission from here. Opens the
                                drawer ON the picker rather than making her
                                find it. Deliberately a drawer-open and not an
                                inline picker: processor_pipeline_rows carries
                                none of what FunderPicker needs (no
                                customer_id, ghl_contact_id or
                                ai_lender_recommendations), and widening a
                                500-row list RPC with a heavy JSON column to
                                serve one row at a time is cost that scales
                                with the book instead of with what anyone
                                looks at. */}
                            {isSubmittable(r) && (
                              <button
                                type="button"
                                onClick={() => { setDrawerFocus("funders"); setSelectedDealId(r.id); }}
                                title="Open this deal on the funder picker"
                                className="mt-1 block text-[11px] font-semibold text-ocean-blue hover:underline"
                              >
                                Submit →
                              </button>
                            )}
                            {/* ── The AI underwriter, right on the row ──
                                Owner, 10/1: "anytime that we have a file where
                                we have bank statements, I'd love to have that
                                button where we have the AI underwriter right
                                there."

                                `has_bank_statements` on this RPC counts ONE
                                store — customer_documents where document_type =
                                'bank_statement'. Merchants who upload through
                                the VibeReach form never touch it, and
                                underwrite-deal ingests from the contact set (and
                                reads any connected Plaid feed) before it gives
                                up. So a false here means UNKNOWN, not absent:
                                gating the button on it would hide the
                                underwriter on exactly the merchants it works
                                for. Parked deals are the one exclusion — a
                                nurtured/declined file is not being underwritten. */}
                            {!parkedRow && (
                              <UnderwritingLauncher
                                dealId={r.id}
                                verdict={uwVerdictFor(r.id)}
                                statements={
                                  hasStatements(r)
                                    ? { kind: "present", count: r.bank_statement_count, where: "this app" }
                                    : { kind: "unknown", why: "only this app's uploads are counted on a list row" }
                                }
                                merchantName={merchantName(r)}
                                size="xs"
                                className="mt-1"
                                onRan={reloadUnderwriting}
                              />
                            )}
                          </td>

                          {/* Amount */}
                          <td className="px-3 py-2 text-right align-top tabular-nums text-gray-900 dark:text-gray-100">
                            {r.amount_requested != null && r.amount_requested > 0
                              ? `$${Math.round(r.amount_requested).toLocaleString()}`
                              : "—"}
                          </td>

                          {/* Contact */}
                          <td className="px-3 py-2 align-top">
                            <div className="text-xs text-gray-700 dark:text-gray-200">
                              {prettyPhone(r.phone) || "—"}
                              {r.do_not_contact && (
                                <span className="ml-1 text-[9px] font-bold px-1 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">
                                  DND
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-gray-400 truncate max-w-[11rem]">
                              {closerLabel(r)}
                            </div>
                          </td>

                          {/* Last touched by — who actually worked it (≠ assigned) */}
                          <td className="px-3 py-2 align-top">
                            {r.last_touched_by ? (
                              <div
                                title={
                                  r.last_activity_at
                                    ? `Last activity ${dateTimeET(r.last_activity_at)} ET`
                                    : undefined
                                }
                              >
                                <div className="text-xs text-gray-700 dark:text-gray-200 truncate max-w-[9rem]">
                                  {r.last_touched_by}
                                </div>
                                {r.last_activity_at && (
                                  <div className="text-[10px] text-gray-400">
                                    {dateTimeET(r.last_activity_at)}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[10px] text-gray-400">no activity yet</span>
                            )}
                          </td>

                          {/* Age + today's-touch dot */}
                          <td className="px-3 py-2 text-right align-top tabular-nums">
                            <div className="flex items-center justify-end gap-1.5">
                              <span
                                title={
                                  r.touched_today
                                    ? "Called today"
                                    : "Not called today" +
                                      (r.touches_total ? ` · ${r.touches_total} total` : "")
                                }
                                className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                                  r.touched_today
                                    ? "bg-emerald-500"
                                    : "bg-red-400 dark:bg-red-500"
                                }`}
                              />
                              <span
                                className={
                                  stale
                                    ? "text-red-600 dark:text-red-400 font-bold"
                                    : "text-gray-600 dark:text-gray-300"
                                }
                              >
                                {r.days_in_pipeline ?? "—"}d
                              </span>
                            </div>
                          </td>

                          {/* Callback */}
                          <td className="px-3 py-2 align-top">
                            <SchedulePicker
                              kind="callback"
                              value={r.callback_at}
                              compact
                              onSave={(iso) =>
                                setRowSchedule("processor_set_callback", r.id, "p_callback_at", iso)
                              }
                            />
                          </td>

                          {/* Appointment */}
                          <td className="px-3 py-2 align-top">
                            <SchedulePicker
                              kind="appointment"
                              value={r.appointment_at}
                              compact
                              onSave={(iso) =>
                                setRowSchedule(
                                  "processor_set_appointment",
                                  r.id,
                                  "p_appointment_at",
                                  iso,
                                )
                              }
                            />
                          </td>

                          {/* Actions */}
                          <td className="px-3 py-2 align-top">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setQuickAppDealId(r.id)}
                                title={sendMode !== "legacy" ? "Application — fill in what you know, then send the merchant one link" : "Quick App — fast mandatory-only application"}
                                className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-full bg-amber-500 text-white hover:bg-amber-600"
                              >
                                <BoltIcon className="w-3 h-3" /> {sendMode !== "legacy" ? "Application" : "Quick App"}
                              </button>
                              <TextMerchantPanel
                                merchantPhone={r.phone}
                                customerId={undefined}
                                dealId={r.id}
                                merchantEmail={r.email}
                                merchantFirstName={r.contact_name?.split(" ")[0]}
                                businessName={r.business_name}
                                buttonLabel="Text"
                                presentation="modal"
                              />
                              {/* DND — take them off the list. On = red, click clears; off = armed two-step. */}
                              {r.do_not_contact ? (
                                <button
                                  type="button"
                                  disabled={rowBusy === r.id}
                                  onClick={() => setDnd(r.id, false)}
                                  title="Do-Not-Contact is ON — click to clear"
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border border-red-400 bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300"
                                >
                                  <NoSymbolIcon className="w-3 h-3" /> DND
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={rowBusy === r.id}
                                  onClick={() => armOrFireDnd(r.id)}
                                  title="Do Not Contact — take them off the list"
                                  className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border transition-colors ${
                                    dndArmed === r.id
                                      ? "border-red-500 bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200"
                                      : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-red-500 hover:text-red-600 dark:hover:text-red-300"
                                  }`}
                                >
                                  <NoSymbolIcon className="w-3 h-3" />
                                  {dndArmed === r.id ? "Confirm?" : "DND"}
                                </button>
                              )}
                              {/* Nurture — always available; emphasized when stale (≥14d). */}
                              <button
                                type="button"
                                disabled={rowBusy === r.id}
                                onClick={() => setNurtureArmed(nurtureArmed === r.id ? null : r.id)}
                                title={
                                  stale
                                    ? "Two weeks up — move to long-term nurture"
                                    : "Move to long-term nurture"
                                }
                                className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border transition-colors ${
                                  nurtureArmed === r.id
                                    ? "border-violet-500 bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-200"
                                    : stale
                                      ? "border-violet-400 text-violet-600 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-900/20"
                                      : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-violet-500 hover:text-violet-600 dark:hover:text-violet-300"
                                }`}
                              >
                                <MoonIcon className="w-3 h-3" />
                                {nurtureArmed === r.id ? "Pick a reason ↓" : "Nurture"}
                              </button>
                              {nurtureArmed === r.id && (
                                <div className="mt-2 w-full">
                                  <ParkReasonPicker
                                    busy={rowBusy === r.id}
                                    onCancel={() => setNurtureArmed(null)}
                                    onConfirm={(reason) => armOrFireNurture(r.id, reason)}
                                  />
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      )}

      {/* Board view keeps a pointer back to the funnel for new processors. */}
      {view === "board" && (
        <button
          type="button"
          onClick={() => setView("funnel")}
          className="mt-3 inline-flex items-center gap-1 text-[11px] font-semibold text-gray-400 hover:text-ocean-blue"
        >
          <ChevronRightIcon className="w-3 h-3" />
          Back to the Interested → Ready funnel
        </button>
      )}

      {/* 4. The cockpit drawer */}
      <ProcessorDetailDrawer
        dealId={selectedDealId}
        focus={drawerFocus}
        row={selectedRow}
        pipe={pipe}
        signature={signatureFor(selectedDealId)}
        signatureSentAt={sentAtFor(selectedDealId)}
        signatureSendEvidence={sendEvidenceFor(selectedDealId)}
        signatureLink={linkFor(selectedDealId)}
        signatureEvidenceAgeSeconds={statusFor(selectedDealId)?.send_evidence_age_seconds ?? null}
        onClose={() => { setSelectedDealId(null); setDrawerFocus(null); }}
        onChanged={reloadAll}
      />

      {/* Quick App launched straight from a row (no drawer needed). */}
      {quickAppDealId && (
        <ApplicationDoor
          dealId={quickAppDealId}
          legacyLabel="Old quick application"
          onClose={() => setQuickAppDealId(null)}
          onSaved={reloadAll}
          onSent={reloadAll}
          legacy={
        <QuickAppModal
          dealId={quickAppDealId}
          onClose={() => setQuickAppDealId(null)}
          onSaved={reloadAll}
        />
          }
        />
      )}
    </div>
  );
}
