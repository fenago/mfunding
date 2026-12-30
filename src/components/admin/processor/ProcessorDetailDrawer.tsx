import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowTopRightOnSquareIcon,
  ArrowDownTrayIcon,
  ArrowUturnLeftIcon,
  BoltIcon,
  CheckCircleIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  EyeSlashIcon,
  MoonIcon,
  PaperAirplaneIcon,
  XCircleIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { CheckIcon } from "@heroicons/react/24/solid";
import supabase from "@/supabase";
import {
  DEAL_STATUS_CONFIG,
  PARKED_STATUSES,
  type DealStatus,
  type DealWithCustomer,
} from "@/types/deals";
import ParkReasonPicker from "@/components/shared/ParkReasonPicker";
import BringBackButton from "@/components/shared/BringBackButton";
import { dateTimeET } from "@/utils/time";
import {
  openGhlUploadViaProxy,
  readDocsStatus,
  type DocsReadState,
  type GhlDocsStatus,
} from "@/lib/ghlDocs";
import {
  applicationCompleteness,
  SECTION_LABEL,
  type AppSection,
} from "@/lib/applicationCompleteness";
import SchedulePicker from "./SchedulePicker";
import GateTracker from "./GateTracker";
import QuickAppModal from "./QuickAppModal";
import { ApplicationDoor } from "../application/ApplicationDoor";
import { useApplicationSendMode } from "@/hooks/useApplicationSendMode";
import MerchantLinksMenu from "../MerchantLinksMenu";
import RequestBankStatements from "../RequestBankStatements";
import {
  appComplete,
  hasReachedApplicationSent,
  hasStatements,
  qaPassed,
  toDealArg,
  type Pipe,
  type PipelineRow,
} from "./types";
import ApplicationSignatureBadge from "@/components/admin/ApplicationSignatureBadge";
import UnderwritingLauncher, { type StatementEvidence } from "@/components/shared/UnderwritingLauncher";
import useUnderwritingSummaries from "@/hooks/useUnderwritingSummaries";
import FunderWorkspace from "@/components/admin/FunderWorkspace";
import FunderPicker from "@/components/admin/FunderPicker";
import type { SignatureState } from "@/lib/applicationSignature";
import type { LinkBoard } from "@/lib/applicationLinkBoard";

// ── The QA checklist — UI-owned, stable keys (persisted as jsonb via
// processor_save_qa). Every item must be ticked before QA can be marked passed.
// NOTE: a voided check NEVER blocks (house rule) — it is deliberately not here.
const QA_ITEMS: { key: string; label: string }[] = [
  { key: "app_accurate", label: "Application fields are accurate & complete" },
  {
    key: "statements_recent",
    label: "3 most-recent full months of statements — all pages, legible",
  },
  {
    key: "statements_match",
    label: "Statements match the business & bank account on the application",
  },
  {
    key: "amount_sensible",
    label: "Requested amount + use of funds set and sensible vs. revenue",
  },
  {
    key: "no_blocking_flags",
    label: "No blocking flags (DND handled · not a TCPA litigator)",
  },
];

/**
 * ProcessorDetailDrawer — the "processor sees everything" surface. An in-app
 * right-side slide-over (NOT a browser popup) that loads processor_deal_detail()
 * and shows the FULL merchant application (real values, sensitive ones behind a
 * Show toggle), the bank-statement documents with signed View / Download links,
 * and inline set-callback / set-appointment / log-contact / move-to-nurture.
 *
 * HONESTY: a failed read is a RED error with retry — never a blank drawer.
 */

interface DetailDoc {
  id: string;
  file_name: string | null;
  category: string | null;
  created_at: string | null;
  storage_path: string | null;
  is_bank_statement: boolean | null;
}

interface QaShape {
  checklist?: Record<string, boolean> | null;
  qa_passed?: boolean | null;
  qa_passed_at?: string | null;
  qa_passed_by_name?: string | null;
  submission_ready_at?: string | null;
  submission_ready_by_name?: string | null;
  decision?: "go" | "no_go" | null;
  decision_reason?: string | null;
  decision_at?: string | null;
  decision_by_name?: string | null;
  notes?: string | null;
}

interface Touch {
  touched_at: string;
  outcome?: string | null;
  note?: string | null;
  by_name?: string | null;
}

interface DetailShape {
  deal?: Record<string, unknown> | null;
  customer?: Record<string, unknown> | null;
  application?: Record<string, unknown> | null;
  documents?: DetailDoc[] | null;
  qa?: QaShape | null;
  touches?: Touch[] | null;
  touches_total?: number | null;
}

const DAY_MS = 86_400_000;

/** 14-day call tracker — one cell per day from the deal's creation (day it entered
 *  the pipeline). Green = called that day (count shown), light-red = an elapsed day
 *  with NO touch (a missed day), grey = a future day. Today is ringed. */
function TouchTracker({ createdAt, touches }: { createdAt: string | null; touches: Touch[] }) {
  if (!createdAt) return null;
  const created = new Date(createdAt).getTime();
  const now = Date.now();
  const elapsed = Math.floor((now - created) / DAY_MS); // today's day index (0-based)
  const counts = new Array(14).fill(0) as number[];
  for (const t of touches) {
    let idx = Math.floor((new Date(t.touched_at).getTime() - created) / DAY_MS);
    // The call that BIRTHED the deal precedes the deal row by minutes (a WAVV
    // "Appointment Set" creates the opportunity after the call ends), which lands
    // at idx -1. That call is day 1's touch — Glass Glow showed "day 1 missed"
    // over the very call that created it. Older history (a re-dialed aged lead's
    // calls from a prior campaign) stays out of this deal's 14 days.
    if (idx === -1) idx = 0;
    if (idx >= 0 && idx < 14) counts[idx] += 1;
  }
  const total = counts.reduce((a, b) => a + b, 0);
  const missed = counts.filter((c, i) => i <= Math.min(elapsed, 13) && c === 0).length;
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
          14-day call tracker
        </h3>
        <span className="text-[10px] text-gray-500 dark:text-gray-400">
          {total} call{total === 1 ? "" : "s"}
          {missed > 0 && elapsed < 14 ? ` · ${missed} day${missed === 1 ? "" : "s"} missed` : ""}
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        {counts.map((c, i) => {
          const future = i > elapsed;
          const today = i === elapsed && elapsed < 14;
          const cls = future
            ? "bg-gray-100 text-gray-300 dark:bg-gray-800 dark:text-gray-600"
            : c > 0
              ? "bg-emerald-500 text-white"
              : "bg-red-100 text-red-500 dark:bg-red-900/30 dark:text-red-400";
          return (
            <div
              key={i}
              title={`Day ${i + 1}${today ? " (today)" : ""} — ${future ? "upcoming" : c > 0 ? `${c} call${c === 1 ? "" : "s"}` : "no calls"}`}
              className={`w-6 h-7 rounded flex flex-col items-center justify-center text-[9px] font-bold ${cls} ${
                today ? "ring-2 ring-ocean-blue" : ""
              }`}
            >
              <span className="opacity-60 leading-none">{i + 1}</span>
              <span className="leading-none">{future ? "" : c > 0 ? c : "·"}</span>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-[10px] text-gray-400">
        Day 1 = entered the pipeline. Aim for a touch every day through day 14.
      </p>
    </div>
  );
}

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: DetailShape };

const SENSITIVE_KEYS = new Set([
  "ein",
  "owner_ssn",
  "ssn",
  "owner_dob",
  "date_of_birth",
  "bank_account_number",
  "bank_routing_number",
  "account_number",
  "routing_number",
]);

// Keys that are plumbing, not application data — hidden from the field dump.
const HIDDEN_KEYS = new Set(["id", "deal_id", "customer_id", "created_at", "updated_at"]);

function humanize(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bEin\b/, "EIN")
    .replace(/\bSsn\b/, "SSN")
    .replace(/\bDob\b/, "DOB")
    .replace(/\bId\b/, "ID");
}

function renderVal(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function stageChip(status: string | null | undefined) {
  const cfg = status ? DEAL_STATUS_CONFIG[status as DealStatus] : undefined;
  const cls = cfg
    ? `${cfg.bgColor} ${cfg.color}`
    : "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300";
  return { label: cfg?.label ?? status ?? "—", cls };
}

const CONTACT_OUTCOMES: { key: string; label: string }[] = [
  { key: "reached", label: "Reached" },
  { key: "no_answer", label: "No answer" },
  { key: "left_voicemail", label: "Left VM" },
  { key: "bad_number", label: "Bad number" },
  { key: "not_interested", label: "Not interested" },
];

export default function ProcessorDetailDrawer({
  dealId,
  row,
  pipe,
  signature,
  signatureSentAt,
  signatureSendEvidence,
  signatureLink,
  signatureEvidenceAgeSeconds,
  onClose,
  onChanged,
  focus = null,
}: {
  dealId: string | null;
  /** The list row for this deal — the single source of truth for the gates so the
   *  drawer and the list can never disagree. */
  row: PipelineRow | null;
  pipe: Pipe;
  /** Resolved ONCE on the page (deal_application_status) and handed down, for
   *  the same reason `row` is: the drawer and the list behind it must not be
   *  able to disagree about whether the merchant signed. */
  signature: SignatureState;
  /** The send date, or null when there is no send to date — never sent, or a
   *  phantom stamp the VibeReach mirror wrote at deal creation. */
  signatureSentAt: string | null;
  /** The send verdict, resolved once on the page and handed down with the
   *  signature so the drawer and the row can never disagree about whether a
   *  document exists. Both unknowns must render as unknown, never UNSIGNED. */
  signatureSendEvidence?: "confirmed" | "none" | "unknown";
  /** The deal's application link, read once on the page with the rest of the verdict. */
  signatureLink?: LinkBoard;
  /** Age of the evidence behind a negative verdict. */
  signatureEvidenceAgeSeconds?: number | null;
  onClose: () => void;
  onChanged: () => void;
  /** "funders" scrolls the funder section into view once the deal has loaded.
   *  Set by the list's "Submit →", so one click lands her on the picker rather
   *  than at the top of a long drawer hunting for it. */
  focus?: "funders" | null;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [showSensitive, setShowSensitive] = useState(false);
  const [note, setNote] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  // Move-to-nurture is destructive-ish (soft-closes the deal) → armed two-step.
  const [nurtureArmed, setNurtureArmed] = useState(false);
  const [dndArmed, setDndArmed] = useState(false);
  // Files living in VibeReach (GHL uploads + e-sign docs) — merchants' emailed /
  // uploaded files often land THERE, not in customer_documents, so the drawer
  // must show both stores or the processor "can't see the files".
  //
  // ⚠ TWO INDEPENDENT READS, TWO INDEPENDENT VERDICTS. ghl-docs-status reads the
  // e-sign documents and the contact's FILE_UPLOAD custom fields separately and
  // can fail at either half on its own. `docs` is readDocsStatus's verdict,
  // consumed verbatim (src/lib/ghlDocs.ts is the ONE definition of
  // unreadable-vs-empty); `uploadsError` is the function's own uploads_error.
  // Collapsing them would either hide real files behind a document-crawl hiccup
  // or, worse, print an upload list shortened by a failed call as "nothing
  // uploaded" — which is how a merchant who sent his statements gets chased.
  const [ghlFiles, setGhlFiles] = useState<
    | { kind: "idle" | "loading" }
    | { kind: "error"; message: string }
    | {
        kind: "ready";
        /** One entry per populated FILE_UPLOAD field, each holding its files. */
        uploads: NonNullable<GhlDocsStatus["uploads"]>;
        /** Non-null = the upload read failed or was short. NOT "none uploaded". */
        uploadsError: string | null;
        docs: DocsReadState;
      }
  >({ kind: "idle" });
  // QA checklist working state (seeded from the loaded detail's qa.checklist).
  const [qaChecks, setQaChecks] = useState<Record<string, boolean>>({});
  const [qaNotes, setQaNotes] = useState("");
  // Go/No-Go verdict working state.
  const [noGoOpen, setNoGoOpen] = useState(false);
  const [noGoReason, setNoGoReason] = useState("");
  const [quickApp, setQuickApp] = useState(false);
  // application_send_mode: anything but "legacy" → the button opens the one application.
  const sendMode = useApplicationSendMode();
  const fundersRef = useRef<HTMLDivElement | null>(null);
  // Has this deal gone out to any funder? Gates the funder workspace below.
  //
  // Deliberately gated on the EXISTENCE OF A deal_submissions ROW, never on
  // deals.status / deals.submitted_at: a submission currently writes the
  // submission row without advancing the stage, so a status gate would hide
  // this panel on exactly the deals that need it.
  //
  // "unreadable" is its own state. A failed count must never collapse into
  // "no submissions" — that reads as "no funder has responded", which is the
  // most expensive wrong answer this screen can give.
  const [subs, setSubs] = useState<
    { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; count: number }
  >({ kind: "loading" });

  const loadSubs = useCallback(async () => {
    if (!dealId) return;
    setSubs({ kind: "loading" });
    const { count, error } = await supabase
      .from("deal_submissions")
      .select("id", { count: "exact", head: true })
      .eq("deal_id", dealId);
    if (error) {
      setSubs({ kind: "error", message: error.message });
      return;
    }
    // A null count with no error is still not a readable zero.
    if (count == null) {
      setSubs({ kind: "error", message: "The submissions count came back empty." });
      return;
    }
    setSubs({ kind: "ready", count });
  }, [dealId]);

  const load = useCallback(async () => {
    if (!dealId) return;
    setState({ kind: "loading" });
    try {
      const { data, error } = await supabase.rpc("processor_deal_detail", { p_deal_id: dealId });
      if (error) throw new Error(error.message);
      if (!data) throw new Error("The detail read returned nothing.");
      const detail = data as DetailShape;
      // Seed the QA checklist / notes from what's already persisted.
      const savedChecks = (detail.qa?.checklist ?? {}) as Record<string, boolean>;
      const seeded: Record<string, boolean> = {};
      for (const item of QA_ITEMS) seeded[item.key] = !!savedChecks[item.key];
      setQaChecks(seeded);
      setQaNotes(detail.qa?.notes ?? "");
      setState({ kind: "ready", detail });
      // VibeReach files (uploads on the contact + e-sign docs) — best-effort,
      // loaded after the main read so a GHL hiccup never blanks the drawer.
      const ghlContactId = (detail.deal?.ghl_contact_id as string | null) ?? null;
      if (ghlContactId) {
        setGhlFiles({ kind: "loading" });
        supabase.functions
          .invoke("ghl-docs-status", { body: { ghl_contact_id: ghlContactId } })
          .then(({ data: gd, error: gerr }) => {
            const g = (gd ?? null) as GhlDocsStatus | null;
            // readDocsStatus owns the docs verdict AND the "nothing usable came
            // back at all" message — no second definition of unreadable here.
            const read = readDocsStatus(g, gerr);
            if (gerr || !g) {
              setGhlFiles({ kind: "error", message: read.kind === "unreadable" ? read.why : "couldn't read VibeReach files" });
              return;
            }
            setGhlFiles({
              kind: "ready",
              uploads: g.uploads ?? [],
              uploadsError: g.uploads_error ?? null,
              docs: read,
            });
          })
          .catch((e) => setGhlFiles({ kind: "error", message: e instanceof Error ? e.message : "couldn't read VibeReach files" }));
      } else {
        setGhlFiles({ kind: "idle" });
      }
    } catch (e) {
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : "Failed to load this deal.",
      });
    }
  }, [dealId]);

  useEffect(() => {
    setShowSensitive(false);
    setNote("");
    setActionErr(null);
    setNurtureArmed(false);
    setDndArmed(false);
    setNoGoOpen(false);
    setNoGoReason("");
    if (dealId) {
      void load();
      void loadSubs();
    }
  }, [dealId, load, loadSubs]);

  // Scroll to the funders section when the list sent her here to submit.
  // Waits for BOTH reads: the section is not in the DOM until the deal has
  // loaded and the submissions count has resolved, so scrolling earlier
  // silently does nothing and she lands at the top wondering where it went.
  useEffect(() => {
    if (focus !== "funders") return;
    if (state.kind !== "ready" || subs.kind === "loading") return;
    const el = fundersRef.current;
    if (!el) return;
    const t = setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    return () => clearTimeout(t);
  }, [focus, state.kind, subs.kind]);

  // Esc closes the drawer.
  useEffect(() => {
    if (!dealId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dealId, onClose]);

  const runRpc = useCallback(
    async (name: string, args: Record<string, unknown>, busyKey: string) => {
      setActionBusy(busyKey);
      setActionErr(null);
      try {
        const { error } = await supabase.rpc(name, args);
        if (error) throw new Error(error.message);
        onChanged();
        await load();
      } catch (e) {
        setActionErr(e instanceof Error ? e.message : "That action failed.");
      } finally {
        setActionBusy(null);
      }
    },
    [load, onChanged],
  );

  // VibeReach UPLOADED files live behind GHL's bearer-only download endpoint —
  // a bare link 401s in the browser. Proxy the bytes through ghl-docs-status
  // (which validates the file belongs to this contact) and open the blob.
  const [ghlFileBusy, setGhlFileBusy] = useState<string | null>(null);
  const openGhlUpload = useCallback(async (url: string) => {
    const ghlContactId = (state.kind === "ready" ? (state.detail.deal?.ghl_contact_id as string | null) : null) ?? null;
    if (!ghlContactId) return;
    setGhlFileBusy(url);
    setActionErr(null);
    try {
      await openGhlUploadViaProxy(supabase, ghlContactId, url);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Couldn't open that file.");
    } finally {
      setGhlFileBusy(null);
    }
  }, [state]);

  const openDoc = useCallback(async (documentId: string, download: boolean) => {
    setActionErr(null);
    try {
      // Signing needs the service role (customer-documents storage RLS walls a
      // processor-closer to their own book), so this is an edge fn, not an RPC.
      const { data, error } = await supabase.functions.invoke("processor-document-url", {
        body: { document_id: documentId },
      });
      if (error) throw new Error(error.message);
      const err = (data as { error?: string } | null)?.error;
      if (err) throw new Error(err);
      const url = (data as { url?: string } | null)?.url;
      const fileName = (data as { file_name?: string } | null)?.file_name;
      if (!url) throw new Error("No signed URL returned.");
      if (download) {
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName || "document";
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Couldn't open that document.");
    }
  }, []);

  // Persist the QA checklist + notes. p_passed carries whether QA is marked passed
  // (keep the current value on a plain "Save", flip it on the pass / reopen buttons).
  const saveQa = useCallback(
    (passed: boolean, busyKey: string) =>
      runRpc(
        "processor_save_qa",
        {
          p_deal_id: dealId,
          p_checklist: qaChecks,
          p_passed: passed,
          ...(qaNotes.trim() ? { p_notes: qaNotes.trim() } : {}),
        },
        busyKey,
      ),
    [runRpc, dealId, qaChecks, qaNotes],
  );

  // GO verdict — persist the ticks/notes, then record the go decision (server
  // requires bank statements + flips qa_passed + submission_ready).
  const submitGo = useCallback(async () => {
    setActionBusy("go");
    setActionErr(null);
    try {
      const save = await supabase.rpc("processor_save_qa", {
        p_deal_id: dealId,
        p_checklist: qaChecks,
        p_passed: true,
        ...(qaNotes.trim() ? { p_notes: qaNotes.trim() } : {}),
      });
      if (save.error) throw new Error(save.error.message);
      const { error } = await supabase.rpc("processor_qa_decision", {
        p_deal_id: dealId,
        p_decision: "go",
      });
      if (error) throw new Error(error.message);
      onChanged();
      await load();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Couldn't record GO.");
    } finally {
      setActionBusy(null);
    }
  }, [dealId, qaChecks, qaNotes, onChanged, load]);

  // NO-GO verdict — persist any ticks/notes, then record the no-go + reason.
  const submitNoGo = useCallback(async () => {
    const reason = noGoReason.trim();
    if (!reason) return;
    setActionBusy("nogo");
    setActionErr(null);
    try {
      const save = await supabase.rpc("processor_save_qa", {
        p_deal_id: dealId,
        p_checklist: qaChecks,
        p_passed: false,
        ...(qaNotes.trim() ? { p_notes: qaNotes.trim() } : {}),
      });
      if (save.error) throw new Error(save.error.message);
      const { error } = await supabase.rpc("processor_qa_decision", {
        p_deal_id: dealId,
        p_decision: "no_go",
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
      setNoGoOpen(false);
      setNoGoReason("");
      onChanged();
      await load();
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : "Couldn't record NO-GO.");
    } finally {
      setActionBusy(null);
    }
  }, [dealId, qaChecks, qaNotes, noGoReason, onChanged, load]);

  // Completeness for the missing-field list — computed off the ROW so the drawer's
  // gate ② matches the list exactly (single source of truth).
  const completeness = useMemo(
    () => (row ? applicationCompleteness(toDealArg(row), row.application ?? null) : null),
    [row],
  );

  // Has this file already been underwritten? One lean row read (no jsonb), so the
  // control can say "View" instead of inviting a second paid run — the exact bug
  // migration 20260921a was written for. ABOVE the early return: hooks run
  // unconditionally, and an empty id list is a no-op read.
  const uwIds = useMemo(() => (dealId ? [dealId] : []), [dealId]);
  const { verdictFor: uwVerdictFor, reload: reloadUnderwriting } = useUnderwritingSummaries(uwIds);

  if (!dealId) return null;

  const detail = state.kind === "ready" ? state.detail : null;
  const deal = detail?.deal ?? {};
  const customer = detail?.customer ?? {};
  const application = detail?.application ?? null;
  const documents = detail?.documents ?? [];
  const qa = detail?.qa ?? null;

  // ── THE APP STORE IS NOT THE ONLY STORE ───────────────────────────────────
  // customer_documents holds what was uploaded THROUGH THIS APP. A merchant who
  // uploads through the VibeReach form — which is most of them — never touches
  // it: Hair Science Systems (MF-2026-0425) had his PNC statement and his
  // driver's licence sitting on his GHL contact while this panel printed
  // "Documents (0) — No documents on file yet, chase the bank statements", with
  // "couldn't read VibeReach files" on the very next line. A zero from ONE
  // store, on top of a read that admitted it failed, is not a zero.
  //
  // So the count below is scoped to the store it counts, and the empty state may
  // only say "chase him" when BOTH stores were read and both came back empty.
  //
  // Only UPLOADS count as "they sent something". The e-sign documents in the same
  // panel are what WE sent them (disclosures, the application) — counting those
  // would answer "don't chase, they sent files" with our own outbound paperwork.
  const vrUploadCount =
    ghlFiles.kind === "ready" ? ghlFiles.uploads.reduce((n, f) => n + f.files.length, 0) : 0;
  /** Non-null = VibeReach could not be read. Never render this as a zero. */
  const vrUnreadable =
    ghlFiles.kind === "error"
      ? ghlFiles.message
      : ghlFiles.kind === "ready"
        ? (ghlFiles.uploadsError ?? (ghlFiles.docs.kind === "unreadable" ? ghlFiles.docs.why : null))
        : null;
  // ── What this drawer can honestly say about bank statements ───────────────
  // It is the only client surface that reads BOTH document stores, so it is the
  // only one that can narrow the hint past "unknown". It still cannot say
  // "there are none": underwrite-deal also treats a connected Plaid feed as
  // first-class evidence and synthesises months from plaid_transactions, and
  // nothing here reads plaid_items. Hence `none_in_docs` — "the stores I can see
  // are empty" — which changes the wording and never hides the control.
  const localStatements = documents.filter((d) => d.is_bank_statement).length;
  const uwStatements: StatementEvidence =
    localStatements > 0
      ? { kind: "present", count: localStatements, where: "this app" }
      : vrUnreadable
        ? { kind: "unknown", why: `VibeReach couldn't be read — ${vrUnreadable}` }
        : vrUploadCount > 0
          // Files ARE on the contact. We don't know which of them are statements
          // (the uploads carry field names, not document types) — the underwriter
          // classifies them when it ingests. "Unknown", not "none".
          ? {
              kind: "unknown",
              why: `${vrUploadCount} uploaded file${vrUploadCount === 1 ? "" : "s"} on the merchant's VibeReach contact`,
            }
          : ghlFiles.kind === "ready"
            ? { kind: "none_in_docs", where: "this app or the merchant's VibeReach contact" }
            : { kind: "unknown", why: "VibeReach hasn't been read for this merchant yet" };
  const uwVerdict = uwVerdictFor(dealId);

  const chip = stageChip(deal?.status as string | undefined);
  const title =
    (customer?.business_name as string) ||
    [customer?.first_name, customer?.last_name].filter(Boolean).join(" ") ||
    (deal?.deal_number as string) ||
    "Merchant";

  const appEntries = application
    ? Object.entries(application).filter(([k]) => !HIDDEN_KEYS.has(k))
    : [];

  // ── Gate readouts (all off the row — the same source the list uses) ──
  const gateApp = row ? appComplete(row) : false;
  const gateStmts = row ? hasStatements(row) : false;
  const gateQa = !!qa?.qa_passed || (row ? qaPassed(row) : false);
  const allQaTicked = QA_ITEMS.every((i) => qaChecks[i.key]);
  // Go / No-Go verdict state.
  const decision: "go" | "no_go" | null =
    (qa?.decision as "go" | "no_go" | null) ?? (row?.qa_decision ?? null);
  const canGo = gateApp && gateStmts && allQaTicked;

  // ── Can this deal go out to funders? ──
  // Gated on SUBMITTABILITY, not on having already been submitted. The previous
  // `subs.count > 0` meant the picker appeared only after someone had already
  // submitted somewhere else, so there was no way to make the FIRST submission
  // from this page — exactly the two states the owner named (Statements In,
  // GO/NO-GO) showed nothing at all.
  //
  // Statements in, or a GO/NO-GO recorded, or already out to someone. Parked
  // deals are excluded: a nurture/declined/dead deal is not being submitted.
  // FunderPicker still enforces its own hard gate (no send without the signed
  // application), so showing it early informs rather than misleads — the
  // package-on-file ticks are the clearest statement of what is still missing.
  const parked = !!deal?.status && (PARKED_STATUSES as readonly string[]).includes(deal.status as string);
  const submittable =
    !parked && (gateStmts || decision != null || (subs.kind === "ready" && subs.count > 0));

  // The REAL deal for the funder panels. processor_deal_detail returns the whole
  // deals row + the whole customers row, so this carries deals.id, customer_id,
  // deal_type, amount_requested, ghl_contact_id and ai_lender_recommendations —
  // everything FunderResponsesBoard / FunderPicker read.
  //
  // NOT toDealArg(row): that builds a deliberately narrow completeness-only
  // shape with NO id, and the funder panels key every read and write on deal.id.
  const dealForFunders = detail?.deal
    ? ({ ...(detail.deal as Record<string, unknown>), customer: detail.customer } as unknown as DealWithCustomer)
    : null;
  const missingBySection = completeness
    ? (Object.entries(completeness.missingBySection) as [AppSection, number][]).filter(
        ([, n]) => n > 0,
      )
    : [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      {/* Scrim */}
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      {/* Panel */}
      <div className="relative w-full max-w-xl bg-white dark:bg-gray-900 h-full shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white truncate">{title}</h2>
              <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${chip.cls}`}>
                {chip.label}
              </span>
              {/* "Application Sent" in the stage chip says nothing about whether
                  the merchant actually signed it — 49 of 63 sent applications
                  were unsigned when the owner raised this. The badge sits right
                  next to the chip so the two are read together. */}
              {/* The verdict is resolved ONCE on the page (deal_application_status)
                  and handed down, so the drawer and the row behind it can never
                  disagree about whether a merchant signed. */}
              <ApplicationSignatureBadge
                signature={signature}
                sentAt={
                  signatureSentAt ??
                  (row ? hasReachedApplicationSent(row) || null : null)
                }
                sendEvidence={signatureSendEvidence}
                link={signatureLink}
                evidenceAgeSeconds={signatureEvidenceAgeSeconds ?? null}
                size="sm"
              />
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2 flex-wrap">
              {typeof deal?.deal_number === "string" && <span>#{deal.deal_number}</span>}
              <Link
                to={`/admin/setter-performance?deal=${dealId}`}
                className="inline-flex items-center gap-1 font-semibold text-ocean-blue hover:underline"
              >
                <ArrowTopRightOnSquareIcon className="w-3 h-3" /> Open in Operations console
              </Link>
              <Link
                to={`/admin/deals/${dealId}`}
                className="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400 hover:underline"
              >
                Full deal record
              </Link>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
            title="Close (Esc)"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Quick App — the fast mandatory-only application (live-transfer script,
              auto-fill, safe defaults). The processor's first move on a live call. */}
          {state.kind === "ready" && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setQuickApp(true)}
                className="flex-1 inline-flex items-center justify-center gap-2 text-sm font-bold px-3 py-2.5 rounded-lg bg-amber-500 text-white hover:bg-amber-600"
              >
                <BoltIcon className="w-4 h-4" /> {sendMode !== "legacy" ? "Application — fill in, then send one link" : "Quick App — fast fill + send"}
              </button>
              {/* The two links the processor texts a merchant: their application
                  (the per-recipient signing link — opens and signs with no
                  login) and their email-prefilled upload link. Owner request:
                  he had to ask for one of these by hand. Self-contained — it
                  reads the documents itself through readDocsStatus so an
                  unreadable answer can never render as "nothing sent". */}
              <MerchantLinksMenu
                merchantEmail={(customer?.email as string | null) ?? null}
                ghlContactId={(deal?.ghl_contact_id as string | null) ?? null}
                compact
                // The drawer is pinned to the right edge, so a left-anchored
                // panel would run off the screen.
                align="right"
                // Statements: the Request bank statements section below.
                hideUpload
              />
            </div>
          )}
          {state.kind === "loading" && (
            <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 py-10">
              <span className="loading loading-spinner loading-sm" /> Loading the deal…
            </div>
          )}

          {state.kind === "error" && (
            <div className="flex items-start gap-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-3 text-xs text-red-700 dark:text-red-300">
              <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Couldn't load this deal.</div>
                <div className="mt-0.5">This is not an empty deal — it's an unreadable one.</div>
                <div className="mt-0.5 font-mono opacity-80">{state.message}</div>
                <button
                  type="button"
                  onClick={() => void load()}
                  className="mt-1.5 font-semibold text-ocean-blue hover:underline"
                >
                  Try again →
                </button>
              </div>
            </div>
          )}

          {state.kind === "ready" && (
            <>
              {/* Readiness — the spine. Where this lead sits on the 4 gates, and
                  exactly what's missing. */}
              <section className="rounded-lg border border-ocean-blue/30 dark:border-ocean-blue/40 bg-ocean-blue/5 dark:bg-ocean-blue/10 p-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">
                  Readiness — drive to submission-ready
                </h3>
                {row ? (
                  <GateTracker row={row} pipe={pipe} />
                ) : (
                  <p className="text-xs text-gray-400">Gate readout unavailable for this lead.</p>
                )}
                {/* Gate ② — the exact fields still missing on the application. */}
                {!gateApp && completeness && (
                  <div className="mt-2 text-[11px] text-gray-600 dark:text-gray-300">
                    <span className="font-semibold text-purple-600 dark:text-purple-400">
                      Application {completeness.pct}%
                    </span>{" "}
                    — {completeness.missing.length} field
                    {completeness.missing.length === 1 ? "" : "s"} left
                    {missingBySection.length > 0 && (
                      <span className="text-gray-400">
                        {" ("}
                        {missingBySection
                          .map(([s, n]) => `${SECTION_LABEL[s]}: ${n}`)
                          .join(" · ")}
                        {")"}
                      </span>
                    )}
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {completeness.missing.map((f) => (
                        <li
                          key={f.key}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300"
                        >
                          {f.label}
                        </li>
                      ))}
                    </ul>
                    {/* An App-Sent deal with an incomplete INTERNAL record is normal on
                        the fillable path (MCA 04): the merchant fills these fields on
                        the document itself. Without this line the drawer reads as a
                        contradiction — "App Sent" next to "19 fields left". */}
                    {(deal?.status as string) === "application_sent" && (
                      <p className="mt-1.5 text-[11px] text-sky-700 dark:text-sky-300">
                        The application document <span className="font-semibold">was sent</span> to the merchant to
                        complete + e-sign — these are the fields <span className="font-semibold">our record</span> is
                        still missing. They come back with the signed document, or you can fill them from the call.
                      </p>
                    )}
                  </div>
                )}
                {gateApp && !gateStmts && (
                  <p className="mt-2 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                    Application done — now get the bank statements in (chase below).
                  </p>
                )}
              </section>

              {/* Request bank statements — Plaid first, then upload, then email.
                  Copy the text/email or send the email without leaving the drawer. */}
              <section>
                <RequestBankStatements
                  dealId={dealId}
                  customerId={(deal.customer_id as string | null) ?? null}
                  merchantFirstName={(customer.first_name as string | null) ?? null}
                  merchantEmail={(customer.email as string | null) ?? null}
                  businessName={(customer.business_name as string | null) ?? null}
                  doNotContact={(customer.do_not_contact as boolean | null) ?? null}
                  doNotContactReason={(customer.do_not_contact_reason as string | null) ?? null}
                />
              </section>

              {/* Schedule actions */}
              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">
                  Schedule
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <SchedulePicker
                    kind="callback"
                    value={(deal?.callback_at as string) ?? null}
                    onSave={(iso) =>
                      runRpc("processor_set_callback", { p_deal_id: dealId, p_callback_at: iso }, "cb")
                    }
                  />
                  <SchedulePicker
                    kind="appointment"
                    value={(deal?.appointment_at as string) ?? null}
                    onSave={(iso) =>
                      runRpc(
                        "processor_set_appointment",
                        { p_deal_id: dealId, p_appointment_at: iso },
                        "appt",
                      )
                    }
                  />
                </div>
              </section>

              {/* Log contact */}
              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">
                  Log a contact attempt
                </h3>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional note (what happened on the call)…"
                  rows={2}
                  className="w-full text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2.5 py-2 text-gray-900 dark:text-white"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {CONTACT_OUTCOMES.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      disabled={actionBusy === `log-${o.key}`}
                      onClick={() =>
                        void runRpc(
                          // The ONE contact-logging path (20260916c) — the same
                          // function the setter console's "Log the call" panel
                          // calls. processor_log_contact still exists as a
                          // deprecated shim over it; nothing should call that.
                          "log_contact_attempt",
                          {
                            p_deal_id: dealId,
                            p_outcome: o.key,
                            p_channel: "call",
                            ...(note.trim() ? { p_note: note.trim() } : {}),
                          },
                          `log-${o.key}`,
                        )
                      }
                      className="text-[11px] font-semibold px-2.5 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue disabled:opacity-50"
                    >
                      {actionBusy === `log-${o.key}` ? "…" : o.label}
                    </button>
                  ))}
                </div>
                {typeof deal?.last_contact_at === "string" && (
                  <p className="mt-1.5 text-[11px] text-gray-400">
                    Last contact {dateTimeET(deal.last_contact_at)} ET
                  </p>
                )}
              </section>

              {/* 14-day call tracker */}
              <section>
                <TouchTracker
                  createdAt={(deal?.created_at as string) ?? null}
                  touches={detail?.touches ?? []}
                />
              </section>

              {/* Bank statements + documents */}
              <section>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                    Documents in this app ({documents.length})
                  </h3>
                  {/* ── The AI underwriter, next to the statements themselves ──
                      Owner, 10/1: the button belongs wherever a file has bank
                      statements. This drawer is the processor's main screen and
                      the only surface that reads BOTH document stores, so it is
                      the one place that can describe the evidence honestly.

                      It never suppresses itself on an empty store: `none_in_docs`
                      means "the two stores I can see are empty", and
                      underwrite-deal also reads any connected Plaid feed, which
                      nothing on the client does. The run happens on click, in a
                      modal — never on render. */}
                  <UnderwritingLauncher
                    dealId={dealId}
                    verdict={uwVerdict}
                    statements={uwStatements}
                    merchantName={title}
                    onRan={reloadUnderwriting}
                  />
                </div>
                {documents.length === 0 ? (
                  vrUploadCount > 0 ? (
                    // They did send files — the files just landed in the other store.
                    <p className="text-xs text-amber-700 dark:text-amber-300 font-semibold">
                      <span className="font-bold">
                        Nothing in this app — but {vrUploadCount} uploaded file{vrUploadCount === 1 ? "" : "s"}{" "}
                        {vrUploadCount === 1 ? "is" : "are"} on their VibeReach contact
                      </span>{" "}
                      (listed below). <span className="font-bold">Don't chase</span> — open them there.
                    </p>
                  ) : vrUnreadable ? (
                    // The loud line used to be built on this exact failed read.
                    <p className="text-xs text-amber-700 dark:text-amber-300 font-semibold">
                      <span className="font-bold">Can't say whether they've sent anything.</span> Nothing in this
                      app, and VibeReach couldn't be read — {vrUnreadable}.{" "}
                      <span className="underline decoration-2">
                        Not proof they sent nothing. Check before you chase.
                      </span>
                    </p>
                  ) : ghlFiles.kind === "loading" ? (
                    <p className="text-xs text-gray-500 dark:text-gray-400 font-semibold">
                      Nothing in this app — still checking VibeReach…
                    </p>
                  ) : ghlFiles.kind === "idle" ? (
                    <p className="text-xs text-amber-700 dark:text-amber-300 font-semibold">
                      <span className="font-bold">Nothing in this app</span>, and there's no VibeReach contact
                      linked — so the other store was never looked in.
                    </p>
                  ) : (
                    // Both stores read, neither holds an upload. Now the chase is earned.
                    <p className="text-xs text-red-600 dark:text-red-400 font-semibold">
                      No uploaded documents in either store — chase the bank statements.
                    </p>
                  )
                ) : (
                  <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800">
                    {documents.map((d) => (
                      <div key={d.id} className="flex items-center gap-2 px-3 py-2">
                        <DocumentTextIcon className="w-4 h-4 shrink-0 text-gray-400" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                            {d.file_name || "Document"}
                            {d.is_bank_statement && (
                              <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300">
                                bank statement
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-gray-400">
                            {d.category || "uncategorized"}
                            {d.created_at ? ` · ${dateTimeET(d.created_at)}` : ""}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void openDoc(d.id, false)}
                          className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue"
                          title="View"
                        >
                          <EyeIcon className="w-3 h-3" /> View
                        </button>
                        <button
                          type="button"
                          onClick={() => void openDoc(d.id, true)}
                          className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue"
                          title="Download"
                        >
                          <ArrowDownTrayIcon className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Files in VibeReach — merchant uploads on the contact + e-sign docs.
                  Emailed/uploaded files often land HERE, not in the app store. */}
              <section>
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">
                  Files in VibeReach
                </h3>
                {ghlFiles.kind === "loading" && (
                  <p className="text-xs text-gray-400">Checking VibeReach…</p>
                )}
                {ghlFiles.kind === "idle" && (
                  <p className="text-xs text-gray-400">No VibeReach contact linked — nothing was checked here.</p>
                )}
                {ghlFiles.kind === "error" && (
                  <p className="text-xs text-red-600 dark:text-red-400">
                    Couldn't read VibeReach files — {ghlFiles.message} (not proof there are none)
                  </p>
                )}
                {ghlFiles.kind === "ready" && (
                  <div className="space-y-2">
                    {/* The two halves report separately — see the state comment above. */}
                    {ghlFiles.uploadsError && (
                      <p className="text-xs text-red-600 dark:text-red-400">
                        Couldn't read their uploaded files — {ghlFiles.uploadsError} (not proof there are none)
                      </p>
                    )}
                    {ghlFiles.docs.kind === "unreadable" && (
                      <p className="text-xs text-red-600 dark:text-red-400">
                        Couldn't read the e-sign documents — {ghlFiles.docs.why} (not proof there are none)
                      </p>
                    )}
                    {ghlFiles.docs.kind === "ok" && ghlFiles.docs.caveat && (
                      <p className="text-xs text-amber-700 dark:text-amber-300">⚠ {ghlFiles.docs.caveat}</p>
                    )}
                    {vrUploadCount + (ghlFiles.docs.kind === "ok" ? ghlFiles.docs.docs.length : 0) === 0 ? (
                      !ghlFiles.uploadsError && ghlFiles.docs.kind === "ok" ? (
                        <p className="text-xs text-gray-400">No files on the VibeReach contact.</p>
                      ) : null
                    ) : (
                      <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-100 dark:divide-gray-800">
                        {/* uploads is one entry PER FIELD, each holding its files —
                            reading it as a flat {name,url}[] is what rendered two real
                            PDFs as two nameless "Uploaded file" rows with dead View
                            buttons. Flatten, and label each row with its field. */}
                        {ghlFiles.uploads.flatMap((u, fi) =>
                          u.files.map((f, i) => (
                            <div key={`u${fi}-${i}`} className="flex items-center gap-2 px-3 py-2">
                              <DocumentTextIcon className="w-4 h-4 shrink-0 text-violet-400" />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                                  {f.name || "Uploaded file"}
                                  <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300">
                                    upload
                                  </span>
                                </div>
                                <div className="text-[10px] text-gray-400 truncate">{u.field}</div>
                              </div>
                              <button
                                type="button"
                                disabled={!f.url || ghlFileBusy === f.url}
                                onClick={() => f.url && void openGhlUpload(f.url)}
                                title={f.url ? "Open through the download proxy" : "VibeReach gave no link for this file"}
                                className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue disabled:opacity-50"
                              >
                                <EyeIcon className="w-3 h-3" /> {ghlFileBusy === f.url ? "Opening…" : "View"}
                              </button>
                            </div>
                          )),
                        )}
                        {ghlFiles.docs.kind === "ok" &&
                          ghlFiles.docs.docs.map((d2, i) => (
                            <div key={`d${i}`} className="flex items-center gap-2 px-3 py-2">
                              <DocumentTextIcon className="w-4 h-4 shrink-0 text-gray-400" />
                              <div className="min-w-0 flex-1 text-xs font-semibold text-gray-900 dark:text-white truncate">
                                {d2.name}
                                <span
                                  className={`ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                                    d2.signed
                                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                                      : "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                                  }`}
                                >
                                  {d2.signed ? "signed ✓" : "awaiting signature"}
                                </span>
                              </div>
                              {d2.url && (
                                <a
                                  href={d2.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue"
                                >
                                  <EyeIcon className="w-3 h-3" /> View
                                </a>
                              )}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* QA step — gate ④. Tick every item, then mark QA passed. */}
              <section className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                    QA — quality check before submission
                  </h3>
                  {gateQa && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                      <CheckIcon className="w-3 h-3" /> QA passed
                    </span>
                  )}
                </div>
                {gateQa && qa?.qa_passed_by_name && (
                  <p className="mb-2 text-[11px] text-gray-500 dark:text-gray-400">
                    Passed by {qa.qa_passed_by_name}
                    {qa.qa_passed_at ? ` · ${dateTimeET(qa.qa_passed_at)} ET` : ""}
                  </p>
                )}
                <ul className="space-y-1.5">
                  {QA_ITEMS.map((item) => (
                    <li key={item.key}>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!!qaChecks[item.key]}
                          onChange={(e) =>
                            setQaChecks((prev) => ({ ...prev, [item.key]: e.target.checked }))
                          }
                          className="mt-0.5 checkbox checkbox-xs checkbox-primary"
                        />
                        <span className="text-xs text-gray-700 dark:text-gray-200">
                          {item.label}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[10px] text-gray-400">
                  A voided check never blocks — a bank-portal screenshot satisfies it.
                </p>
                <textarea
                  value={qaNotes}
                  onChange={(e) => setQaNotes(e.target.value)}
                  placeholder="QA notes (optional)…"
                  rows={2}
                  className="mt-2 w-full text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-2.5 py-2 text-gray-900 dark:text-white"
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy === "qa-save"}
                    onClick={() => void saveQa(gateQa, "qa-save")}
                    className="text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue disabled:opacity-50"
                  >
                    {actionBusy === "qa-save" ? "Saving…" : "Save QA progress"}
                  </button>
                  {!gateQa ? (
                    <button
                      type="button"
                      disabled={!allQaTicked || actionBusy === "qa-pass"}
                      onClick={() => void saveQa(true, "qa-pass")}
                      title={allQaTicked ? "Mark QA passed" : "Tick every item first"}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <CheckIcon className="w-3.5 h-3.5" />
                      {actionBusy === "qa-pass" ? "Passing…" : "Mark QA passed"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={actionBusy === "qa-reopen"}
                      onClick={() => void saveQa(false, "qa-reopen")}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-amber-500 hover:text-amber-600 disabled:opacity-50"
                    >
                      <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                      {actionBusy === "qa-reopen" ? "Reopening…" : "Reopen QA"}
                    </button>
                  )}
                </div>
              </section>

              {/* The verdict — GO / NO-GO (submit / don't submit). Server enforces
                  bank statements on a GO; the UI also requires app + statements +
                  all QA items ticked. A GO is the owner's "run the AI Underwriter"
                  signal; a NO-GO records a reason and sends it back for rework. */}
              <section
                className={`rounded-lg border p-3 ${
                  decision === "go"
                    ? "border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20"
                    : decision === "no_go"
                      ? "border-red-400 dark:border-red-700 bg-red-50 dark:bg-red-900/20"
                      : "border-gray-200 dark:border-gray-700"
                }`}
              >
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400 mb-2">
                  Verdict — submit or don&apos;t
                </h3>

                {decision === "go" ? (
                  <>
                    <div className="flex items-center gap-2">
                      <CheckCircleIcon className="w-5 h-5 text-emerald-500 shrink-0" />
                      <div>
                        <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
                          GO — ready for Product Fit
                        </div>
                        {(qa?.submission_ready_by_name || qa?.decision_by_name) && (
                          <div className="text-[11px] text-gray-500 dark:text-gray-400">
                            by {qa?.submission_ready_by_name || qa?.decision_by_name}
                            {qa?.submission_ready_at
                              ? ` · ${dateTimeET(qa.submission_ready_at)} ET`
                              : ""}
                          </div>
                        )}
                      </div>
                    </div>
                    <Link
                      to={`/admin/deals/${dealId}#underwriting`}
                      className="mt-2 w-full inline-flex items-center justify-center gap-1.5 text-sm font-bold px-3 py-2.5 rounded-lg bg-ocean-blue text-white hover:bg-deep-sea"
                    >
                      <PaperAirplaneIcon className="w-4 h-4" /> Run Product Fit →
                    </Link>
                    <button
                      type="button"
                      disabled={actionBusy === "unready"}
                      onClick={() =>
                        void runRpc("processor_unmark_ready", { p_deal_id: dealId }, "unready")
                      }
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-red-500 hover:text-red-600 disabled:opacity-50"
                    >
                      <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                      {actionBusy === "unready" ? "Clearing…" : "Pull back / change verdict"}
                    </button>
                  </>
                ) : decision === "no_go" ? (
                  <>
                    <div className="flex items-center gap-2">
                      <XCircleIcon className="w-5 h-5 text-red-500 shrink-0" />
                      <div className="text-sm font-bold text-red-700 dark:text-red-300">
                        NO-GO — do not submit
                      </div>
                    </div>
                    {qa?.decision_reason && (
                      <p className="mt-1 text-xs text-gray-700 dark:text-gray-200">
                        <span className="font-semibold">Reason:</span> {qa.decision_reason}
                      </p>
                    )}
                    {qa?.decision_by_name && (
                      <p className="text-[11px] text-gray-500 dark:text-gray-400">
                        by {qa.decision_by_name}
                        {qa.decision_at ? ` · ${dateTimeET(qa.decision_at)} ET` : ""}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={actionBusy === "unready"}
                      onClick={() =>
                        void runRpc("processor_unmark_ready", { p_deal_id: dealId }, "unready")
                      }
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-ocean-blue hover:text-ocean-blue disabled:opacity-50"
                    >
                      <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                      {actionBusy === "unready" ? "Clearing…" : "Clear / re-open verdict"}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!canGo || actionBusy === "go"}
                        onClick={() => void submitGo()}
                        title={
                          canGo
                            ? "GO — ready for Product Fit"
                            : "Finish the application, get statements in, and tick every QA item first"
                        }
                        className="inline-flex items-center gap-1.5 text-sm font-bold px-3 py-2.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <PaperAirplaneIcon className="w-4 h-4" />
                        {actionBusy === "go" ? "Recording…" : "GO — Submit"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setNoGoOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-sm font-bold px-3 py-2.5 rounded-lg border border-red-400 text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-900/20"
                      >
                        <XCircleIcon className="w-4 h-4" /> NO-GO — Don&apos;t submit
                      </button>
                    </div>
                    {!canGo && (
                      <p className="mt-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                        GO unlocks once{" "}
                        <span className={gateApp ? "text-emerald-600 dark:text-emerald-400" : ""}>
                          application
                        </span>
                        ,{" "}
                        <span className={gateStmts ? "text-emerald-600 dark:text-emerald-400" : ""}>
                          statements
                        </span>{" "}
                        and{" "}
                        <span className={allQaTicked ? "text-emerald-600 dark:text-emerald-400" : ""}>
                          every QA item
                        </span>{" "}
                        are green.
                      </p>
                    )}
                    {noGoOpen && (
                      <div className="mt-2 space-y-2">
                        <textarea
                          value={noGoReason}
                          onChange={(e) => setNoGoReason(e.target.value)}
                          placeholder="Why not? What has to be fixed before this can be submitted? (required)"
                          rows={2}
                          className="w-full text-sm rounded-lg border border-red-300 dark:border-red-700 bg-white dark:bg-gray-800 px-2.5 py-2 text-gray-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={!noGoReason.trim() || actionBusy === "nogo"}
                          onClick={() => void submitNoGo()}
                          className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {actionBusy === "nogo" ? "Recording…" : "Record NO-GO"}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </section>

              {/* ── Funders — what went out, and what came back ──
                  The same two panels the Revenue Playbook runs on Step 7, one
                  implementation (FunderWorkspace), mounted here for submitted
                  deals. Shown once a deal_submissions row exists — NOT on the
                  deal's stage, which lags the submission. */}
              {subs.kind === "error" ? (
                <section className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-3">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-red-600 dark:text-red-400 mb-1">
                    Funders — unreadable
                  </h3>
                  <p className="text-xs text-red-700 dark:text-red-300">
                    <span className="font-bold">Couldn&apos;t check whether this deal went out to any funder.</span>{" "}
                    This is <span className="font-bold">not</span> &ldquo;no funders&rdquo; — it is an unread check.
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-red-700/80 dark:text-red-300/80">{subs.message}</p>
                  <button
                    type="button"
                    onClick={() => void loadSubs()}
                    className="mt-1.5 text-xs font-semibold text-ocean-blue hover:underline"
                  >
                    Try again →
                  </button>
                </section>
              ) : subs.kind === "loading" ? (
                <p className="text-xs text-gray-400">Checking for funder submissions…</p>
              ) : !dealForFunders || !submittable ? null : (
                <div ref={fundersRef}>
                {subs.count === 0 ? (
                /* NOTHING HAS GONE OUT YET — the picker is the primary action,
                   mounted directly rather than through FunderWorkspace, whose
                   picker is folded into an accordion headed "Submit to MORE
                   funders". That heading is wrong when the answer is none, and
                   a collapsed accordion is the wrong weight for the main thing
                   she came here to do. */
                <section>
                  {/* The underwriter's verdict IS the input to "who do I send
                      this to" — affordability, true revenue after padding, and
                      the gated funder shortlist. So it sits on the heading of
                      the panel where that decision gets made, not two screens
                      away. */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                      Funders — nothing has gone out yet
                    </h3>
                    <UnderwritingLauncher
                      dealId={dealId}
                      verdict={uwVerdict}
                      statements={uwStatements}
                      merchantName={title}
                      size="xs"
                      initialTab="funders"
                      onRan={reloadUnderwriting}
                    />
                  </div>
                  <FunderPicker deal={dealForFunders} />
                </section>
              ) : (
                <section>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                      Funders — {subs.count} submission{subs.count === 1 ? "" : "s"} out
                    </h3>
                    <UnderwritingLauncher
                      dealId={dealId}
                      verdict={uwVerdict}
                      statements={uwStatements}
                      merchantName={title}
                      size="xs"
                      initialTab="funders"
                      onRan={reloadUnderwriting}
                    />
                  </div>
                  {/* The close-out says "every funder declined", which cannot be
                      true of a deal nobody has submitted — so it rides with the
                      responses, never with the first-submission picker. */}
                  <FunderWorkspace deal={dealForFunders} onChanged={onChanged} />
                </section>
                )}
                </div>
              )}

              {/* Full application */}
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                    Full application
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowSensitive((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-500 dark:text-gray-400 hover:text-ocean-blue"
                  >
                    {showSensitive ? (
                      <>
                        <EyeSlashIcon className="w-3.5 h-3.5" /> Hide sensitive
                      </>
                    ) : (
                      <>
                        <EyeIcon className="w-3.5 h-3.5" /> Show sensitive
                      </>
                    )}
                  </button>
                </div>
                {appEntries.length === 0 ? (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    No saved application yet for this deal.
                  </p>
                ) : (
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
                    {appEntries.map(([k, v]) => {
                      const sensitive = SENSITIVE_KEYS.has(k);
                      const shown = !sensitive || showSensitive;
                      return (
                        <div key={k} className="min-w-0">
                          <dt className="text-[10px] uppercase tracking-wide text-gray-400">
                            {humanize(k)}
                          </dt>
                          <dd className="text-xs text-gray-900 dark:text-gray-100 break-words">
                            {shown ? renderVal(v) : "••••••"}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                )}
              </section>

              {actionErr && (
                <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                  {actionErr}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer — "take them off the list" (DND) + move to nurture. Both armed
            two-step, no popup. */}
        {state.kind === "ready" && (
          <div className="border-t border-gray-200 dark:border-gray-700 px-5 py-3 space-y-2">
            {/* DND — mark / clear do-not-contact for the merchant. */}
            {customer?.do_not_contact ? (
              <button
                type="button"
                disabled={actionBusy === "dnd"}
                onClick={() => void runRpc("processor_set_dnd", { p_deal_id: dealId, p_on: false }, "dnd")}
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-red-400 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 hover:bg-red-100"
              >
                <XCircleIcon className="w-4 h-4" />
                {actionBusy === "dnd" ? "Updating…" : "Do-Not-Contact is ON — click to clear"}
              </button>
            ) : (
              <button
                type="button"
                disabled={actionBusy === "dnd"}
                onClick={() => {
                  if (dndArmed) {
                    void runRpc("processor_set_dnd", { p_deal_id: dealId, p_on: true }, "dnd");
                    setDndArmed(false);
                  } else {
                    setDndArmed(true);
                    window.setTimeout(() => setDndArmed(false), 4000);
                  }
                }}
                className={`w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border transition-colors ${
                  dndArmed
                    ? "border-red-500 bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200"
                    : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-red-500 hover:text-red-600 dark:hover:text-red-300"
                }`}
              >
                <XCircleIcon className="w-4 h-4" />
                {actionBusy === "dnd"
                  ? "Updating…"
                  : dndArmed
                    ? "Click again to confirm — Do Not Contact (take off the list)"
                    : "Do Not Contact — take them off the list"}
              </button>
            )}
            {/* Parked → the way back, in place of "move to nurture" (which
                means nothing on a deal that is already on the bench). */}
            {parked ? (
              <BringBackButton
                variant="block"
                dealId={dealId}
                status={deal.status as string}
                previousStatus={(deal.previous_status as string | null) ?? null}
                dealType={(deal.deal_type as string | null) ?? null}
                customerDnd={(customer.do_not_contact as boolean | null | undefined) ?? null}
                onRevived={() => {
                  onChanged();
                  void load();
                }}
              />
            ) : nurtureArmed ? (
              <ParkReasonPicker
                label="Why is this being shelved?"
                confirmLabel="Move to nurture"
                busy={actionBusy === "nurture"}
                onCancel={() => setNurtureArmed(false)}
                onConfirm={(reason) => {
                  // p_reason is the CODED reason (what analytics counts); the
                  // typed note rides alongside as p_note. These used to be the
                  // same field, which is why the coded column stayed empty
                  // while free text piled up in the activity log.
                  void runRpc(
                    "processor_move_to_nurture",
                    {
                      p_deal_id: dealId,
                      p_reason: reason,
                      ...(note.trim() ? { p_note: note.trim() } : {}),
                    },
                    "nurture",
                  );
                  setNurtureArmed(false);
                }}
              />
            ) : (
              <button
                type="button"
                disabled={actionBusy === "nurture"}
                onClick={() => setNurtureArmed(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border transition-colors border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:border-violet-500 hover:text-violet-600 dark:hover:text-violet-300"
              >
                <MoonIcon className="w-4 h-4" />
                {actionBusy === "nurture" ? "Moving…" : "Move to long-term nurture"}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Quick App — mandatory-only fast application. Re-reads the deal on save. */}
      {quickApp && dealId && (
        <ApplicationDoor
          dealId={dealId}
          legacyLabel="Old quick application"
          onClose={() => setQuickApp(false)}
          onSaved={() => { onChanged(); void load(); }}
          onSent={() => { onChanged(); void load(); }}
          legacy={
        <QuickAppModal
          dealId={dealId}
          onClose={() => setQuickApp(false)}
          onSaved={() => { onChanged(); void load(); }}
        />
          }
        />
      )}
    </div>
  );
}
