// Setter Performance — the dial-floor scorecard, across BOTH dialers.
//
// The ONLY dial-floor scorecard: it replaced the HotProspector one that used to
// live at /admin/dialer, and that page has since been deleted with the rest of
// the HP teardown (the historical hotprospector_* tables are untouched in the
// DB — this page just never reads them).
//
// ── THE FLOOR DIALS FROM TWO PLACES, SO THIS PAGE COUNTS TWO PLACES ──────────
// Most dials come from WAVV embedded in VibeReach (WAVV Public API v3, mirrored
// into public.wavv_calls every 10 minutes by the `wavv-sync` edge function).
// But a setter ALSO click-to-calls straight out of the Revenue Playbook, and
// that call is logged by GHL/LeadConnector into public.ghl_call_log by the
// `ghl-event-hook` push. Until 2026-09-16 this page read only the first table,
// so a month of measured reality looked like this:
//
//   wavv_calls  outbound   34,716    ← all the page counted
//   ghl_call_log outbound     473    ← counted nowhere, 458 of them Kristine's
//
// Owner report, 9/16: "I want to make sure that dials include ALL of the dials,
// including dials from GHL, WAVV, everything." Both sources are now unioned and
// DEDUPED in public.v_setter_dial_calls — see the migration
// 20260916b_setter_dial_calls_union.sql for the dedupe rule and the measurements
// behind it. `source` on every row says which system wrote it.
//
// MANAGERS ONLY. Closers must not see each other's stats — the route is
// admin-gated. wavv_calls RLS grants select to closer/employee/admin/super_admin
// and ghl_call_log RLS to is_ops_staff (admin/super_admin/employee); the two
// roles that can open this page, admin and super_admin, satisfy BOTH, so nobody
// who reaches the page can read one source and silently miss the other.
// The Numbers tab (the attribution control surface) is additionally gated in
// the UI.
//
// ── READ PATH: THE VIEWS, NOT THE TABLES ─────────────────────────────────────
// Every call this page reads comes from public.v_setter_dial_calls, and the
// Numbers tab's worklist from public.v_wavv_outbound_caller_ids (WAVV-only, by
// design — it is the caller_id mapping surface). Both are security_invoker, so
// the underlying RLS still governs the rows. The views already do what this page
// must never redo by hand:
//   • filter direction = 'outbound' on both sources,
//   • join WAVV caller_id -> wavv_caller_setters -> profiles,
//   • join GHL ghl_user_id -> closers -> profiles,
//   • drop a GHL row that is the same physical call as a WAVV row.
// So there is NO client-side join here and NO read of either base table — a
// second implementation of the join is a second thing to drift.
//
// ── HONESTY RULES THIS PAGE OBEYS ────────────────────────────────────────────
// 1. UNREADABLE IS NOT ZERO. If the WAVV key is invalid the sync cannot pull, and
//    the page says so in a banner. It never renders an empty floor as "0 dials".
//    A failed page of the range read fails the WHOLE load rather than quietly
//    shrinking the funnel.
// 2. A missing metric renders as a dimmed "—", never 0. A metric with no value,
//    or no threshold to judge it against, renders GREY — never green.
// 3. ATTRIBUTION IS NEVER INVENTED, and the two sources earn it differently.
//    WAVV's call object carries NO usable per-user field (agent_name is null on
//    every row and team_id is one constant for the account), so the only
//    dial-side identifier is caller_id — the number we dialed FROM — and
//    per-setter attribution is an ADMIN-MAINTAINED MAP edited in the Numbers tab.
//    A WAVV number with no setter shows under its own caller_label, never as a
//    person. GHL needs none of that: it stamps the user on the call, resolved
//    through closers.ghl_user_id into the SAME profiles.id space, so a person's
//    click-to-calls land on their existing row. A GHL user with no closers row
//    keeps their name but stays is_attributed=false, so their pipeline columns
//    render "—" rather than an invented zero.
// 4. A GHL ROW IS A DIAL AND A CONNECT, AND NOTHING BELOW THAT. ghl_call_log has
//    no disposition on 519 of its 521 rows and no human/voicemail signal at all,
//    so those rows are EXCLUDED from Reached-a-human, Conversations, Positives
//    and Partial apps — numerator AND denominator — and the funnel says so on the
//    card. They are never scored as zeros, which would be the same lie in the
//    opposite direction.
// 5. INBOUND IS OUT OF SCOPE HERE. This is the OUTBOUND dial funnel; an inbound
//    call is not a dial, and folding it in would let a scorecard rise because
//    merchants called the setter. (This project does treat an answered inbound
//    call as a real conversation — see _shared/ghlCallSync.ts — but that belongs
//    on the deal timeline and in realtime_lead_call_history(), not in a count of
//    dials made.) Both source branches of the view filter direction='outbound'.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import DialOriginsPanel from "@/components/admin/DialOriginsPanel";
import useDialOrigins, { originBadgeClass } from "@/hooks/useDialOrigins";
import {
  PhoneIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  UserGroupIcon,
  ChatBubbleLeftRightIcon,
  PlayIcon,
  DocumentTextIcon,
  FunnelIcon,
  MapPinIcon,
  ShieldCheckIcon,
  ChartBarIcon,
  ArrowTrendingUpIcon,
  HashtagIcon,
  CheckCircleIcon,
  ArrowsRightLeftIcon,
  BoltIcon,
  BanknotesIcon,
  ClockIcon,
  ClipboardDocumentListIcon,
  ScaleIcon,
  PhoneArrowUpRightIcon,
  CalendarDaysIcon,
} from "@heroicons/react/24/outline";
import {
  BarChart, Bar, ComposedChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from "recharts";
import supabase from "@/supabase";
import { mustWrite } from "@/supabase/writes";
import { useUserProfile } from "@/context/UserProfileContext";
import { DEAL_STAGES, type DealStatus } from "@/types/deals";
import AssignmentsPanel from "@/components/admin/AssignmentsPanel";
import DialCeilingPanel, { type ProductiveSetterRow } from "@/components/admin/DialCeilingPanel";
import SetterOpsTab from "@/components/admin/setter/SetterOpsTab";
import CallAuditTab from "@/components/admin/setter/CallAuditTab";
import DayRangeCalendar from "@/components/admin/setter/DayRangeCalendar";
import TextMerchantPanel from "@/components/admin/TextMerchantPanel";
import MerchantLinks from "@/components/admin/MerchantLinksMenu";
import RequestBankStatements from "@/components/admin/RequestBankStatements";
import {
  BenchmarkChip, BenchmarkTile, BenchmarkLegend, IndustryComparisonCard,
  type BenchmarkValues,
} from "@/components/admin/IndustryBenchmarks";
import { INDUSTRY_BENCHMARKS, benchmarkRag, benchmarkVerdict, type BenchmarkId } from "@/data/industryBenchmarks";
import {
  signatureFromStatus,
  badgeSendEvidence,
  type DealApplicationStatus,
} from "@/hooks/useApplicationSignatures";
import ApplicationSignatureBadge from "@/components/admin/ApplicationSignatureBadge";
import useApplicationLinkBoards from "@/hooks/useApplicationLinkBoards";
import { signatureUnknown, type SignatureState } from "@/lib/applicationSignature";
import { isPhantomApplicationSend, checkPhantomMirror } from "@/lib/phantomApplicationSend";
import { loadCallHistory, type CallHistory } from "@/lib/callHistory";

// ── Types (mirror the live view contracts) ───────────────────────────────────
/** Which dialer wrote this row. Not cosmetic: it decides how far down the funnel
 *  the row is allowed to count (see DIAL_SOURCE_NOTE and reachedHuman). */
type DialSource = "wavv" | "ghl";

/** One row of public.v_setter_dial_calls — an OUTBOUND call from either dialer,
 *  already resolved to its setter. `setter_id` null = the call could not be tied
 *  to a person's profiles.id, which is missing attribution, not "no setter". */
interface SetterCall {
  wavv_call_id: string;
  /** "wavv" = the VibeReach dialer, "ghl" = a Playbook click-to-call. */
  source: DialSource;
  /** 'ghl' on a WAVV row that absorbed a GHL duplicate during dedupe, so the
   *  Call log can say a second copy existed instead of letting it vanish.
   *  ONLY selected by the Call log (LOG_COLS) — undefined on aggregate rows,
   *  which is why this is optional rather than `string | null`. */
  also_seen_in?: string | null;
  started_at: string | null;
  answered_at: string | null;
  ended_at: string | null;
  seconds: number | null;
  outcome: string | null;
  /** RAW. Exactly what the setter typed, WAVV's literal "None" included, and
   *  never a derived value. Use it to ask "did they disposition this call?";
   *  use `dispositionOf()` to ask "what happened on this call?". */
  disposition: string | null;
  /** What a COUNTER reads: the typed disposition, or one DERIVED from an
   *  artifact when the setter left the hole (20260918d). Always read through
   *  `dispositionOf()`, and never render it without the `derived` marker. */
  disposition_effective?: string | null;
  /** 'typed' | 'derived' | null. NULL means no disposition at all. */
  disposition_source?: string | null;
  /** Full sentence naming the artifact, the delay and the person. */
  disposition_derived_reason?: string | null;
  /** The moment of the EVIDENCE — when the application went out — NOT when the
   *  derivation was computed. Named `_from_at` because the short name read as
   *  the latter. */
  disposition_derived_from_at?: string | null;
  /** THE LINK, present even when NO derivation was allowed: an application or
   *  appointment followed this call inside the window. `outcome_followed_refusal`
   *  is NULL when the derivation stands, and otherwise says why it does not.
   *  This is what lets Disposition Review see a call that produced an
   *  application but earned no derivation — an unanswered one, for instance. */
  outcome_followed_at?: string | null;
  outcome_followed_kind?: string | null;
  outcome_followed_refusal?: string | null;
  human: boolean | null;
  recorded: boolean | null;
  phone: string | null;
  /** The GHL contact id. Drives the "Open →" deep link into the Revenue
   *  Playbook (/admin/playbooks?contact=…). Null on a dial WAVV never tied to a
   *  contact record — those rows render un-clickable rather than guessing. */
  contact_id: string | null;
  contact_name: string | null;
  caller_id: string | null;
  setter_id: string | null;
  setter_name: string | null;
  caller_label: string | null;
  is_attributed: boolean | null;
  note: string | null;
  summary: string | null;
}

// One unbroken string literal on purpose: the client is untyped, so supabase-js
// infers the row shape by parsing this literal. Splitting it across a `+`
// concatenation defeats that parse and the result degrades to GenericStringError.
const CALL_COLS = "wavv_call_id,source,started_at,answered_at,ended_at,seconds,outcome,disposition,disposition_effective,disposition_source,disposition_derived_reason,disposition_derived_from_at,outcome_followed_at,outcome_followed_kind,outcome_followed_refusal,human,recorded,phone,contact_id,contact_name,caller_id,setter_id,setter_name,caller_label,is_attributed,note,summary";

/** The Call log asks for ONE column the aggregate pass does not: `also_seen_in`,
 *  the dedupe audit trail. It is a correlated EXISTS in the view, so it costs a
 *  probe per row — and Postgres prunes it from the plan entirely when it is not
 *  selected (verified on the live plan: the CALL_COLS query shows no SubPlan,
 *  this one does). Hence two lists. The aggregate pass reads up to 20,000 rows
 *  across 18 parallel pages and must not pay for a column it never renders; the
 *  log reads 50.
 *
 *  Keep this a single unbroken literal for the same reason CALL_COLS is one —
 *  supabase-js infers the row shape by parsing the literal. */
const LOG_COLS = "wavv_call_id,source,also_seen_in,started_at,answered_at,ended_at,seconds,outcome,disposition,disposition_effective,disposition_source,disposition_derived_reason,disposition_derived_from_at,outcome_followed_at,outcome_followed_kind,outcome_followed_refusal,human,recorded,phone,contact_id,contact_name,caller_id,setter_id,setter_name,caller_label,is_attributed,note,summary";

/** BOTH dialers, deduped (20260916b_setter_dial_calls_union.sql). */
const CALLS_VIEW = "v_setter_dial_calls";
/** WAVV-only, deliberately: this is the caller_id→setter mapping worklist, and
 *  GHL calls are attributed by user, not by the number they were dialed from. */
const NUMBERS_VIEW = "v_wavv_outbound_caller_ids";

/** True when a row carries the evidence the lower funnel rungs are made of: a
 *  setter-typed disposition and WAVV's voicemail/no-answer outcome vocabulary.
 *  GHL click-to-calls carry neither — ghl_call_log has a disposition on 2 of 521
 *  rows and no human/machine signal whatsoever — so they count as a DIAL and a
 *  CONNECT and then stop, rather than being scored as failures they were never
 *  measured for. */
function isScored(r: Pick<SetterCall, "source">): boolean {
  return r.source !== "ghl";
}

/** The one sentence every surface uses to explain rule 4 in the file header, so
 *  the wording cannot drift between the funnel card, the scorecard and the log. */
const DIAL_SOURCE_NOTE =
  "Dials and Connects count both dialers — WAVV (VibeReach) and GHL/LeadConnector click-to-calls from the Playbook. " +
  "GHL calls carry no disposition and no voicemail signal, so they are excluded from Reached-a-human and every rung " +
  "below it, on BOTH sides of those rates — never counted as zeros.";

interface SyncState {
  watermark: string | null;
  last_sync_at: string | null;
  last_status: string;
  last_error: string | null;
  key_invalid: boolean;
  rows_upserted_last: number;
  truncated: boolean;
}

/** v_wavv_outbound_caller_ids — every outbound number seen on the wire, joined
 *  to its mapping state. `call_count` is all-time, not range-scoped. */
interface NumberRow {
  caller_id: string;
  call_count: number;
  first_seen: string | null;
  last_seen: string | null;
  setter_id: string | null;
  setter_name: string | null;
  setter_email: string | null;
  label: string | null;
  source: string | null;
  in_mapping_table: boolean;
  is_assigned: boolean;
}

interface DealRow {
  id: string;
  customer_id: string | null;
  assigned_closer_id: string | null;
  /** WHO SENT THE APPLICATION — not who the deal is assigned to. These are
   *  different people often enough to matter: see the "Apps sent" column note. */
  application_sent_by: string | null;
  /** 'recorded' | 'inferred' | 'unknown' | null (null = never sent). An INFERRED
   *  attribution was reconstructed from the activity log after the fact and is
   *  counted separately so a reconstruction never passes as a recorded fact. */
  application_sent_attribution: string | null;
  appointment_at: string | null;
  application_sent_at: string | null;
  funded_at: string | null;
  amount_funded: number | null;
  status: string | null;
}

interface SetterOption {
  id: string;      // profiles.id — what wavv_caller_setters.setter_id references
  name: string;
}

// ═════════════════════════════════════════════════════════════════════════════
// SYNERGY LEAD TABS — "Live Transfers" and "Real-Time"
// ═════════════════════════════════════════════════════════════════════════════
// These two tabs measure something DIFFERENT from every other tab on this page.
// Everything else is WAVV DIAL activity (v_wavv_outbound_setter_calls). These
// are PIPELINE OUTCOMES read from public.deals: of the leads Synergy delivered,
// how far did each setter carry them?
//
//   • LIVE TRANSFER (deals.lead_source = 'live_transfer') — the vendor warm-
//     transfers the merchant while they are on the phone.
//   • REAL-TIME   (deals.lead_source = 'realtime_appt')  — an email-delivered
//     lead the setter has to call themselves.
//
// Both flags are written by the `live-transfer-intake` edge function when the
// lead lands, so nothing here re-derives or re-tags anything.
//
// THE RANGE MEANS "RECEIVED", NOT "WORKED". These tabs filter deals.created_at,
// i.e. when the lead arrived — a cohort. That is deliberately NOT the filter the
// Setters tab's loadDeals() uses (it ORs three activity timestamps to answer
// "what moved in this window"), so the two queries are kept separate rather than
// one being bent into the other's shape.
// docs_collected_at / bank_statements_at ride along for the BANK STATEMENTS
// rung; customer_id is what a signature hangs off (ghl_doc_completions is keyed
// to the merchant, not the deal). Owner, 2026-09-29: "fine we get to
// application sent... what about signed? what about bank statements??? what
// about submitted? then funded."
const SOURCE_DEAL_COLS = "id,lead_source,status,previous_status,assigned_closer_id,created_at,contacted_at,spoke_at,qualified_at,application_sent_at,docs_collected_at,bank_statements_at,customer_id,funded_at,appointment_at,amount_funded";
/** Bounded like the WAVV aggregate pass. Hitting it is REPORTED in the UI. */
// Must not exceed the PostgREST max-rows (1,000) — a higher number here would
// be a lie: the server truncates at 1,000 regardless, and the `>= CAP` test that
// raises the "narrow the range" banner would then never fire, so the tab would
// under-report in silence. See the note on AGG_ROW_CAP.
const SOURCE_DEAL_CAP = 1000;

interface SourceDeal {
  id: string;
  lead_source: string | null;
  status: string | null;
  previous_status: string | null;
  assigned_closer_id: string | null;
  created_at: string | null;
  contacted_at: string | null;
  spoke_at: string | null;
  qualified_at: string | null;
  application_sent_at: string | null;
  docs_collected_at: string | null;
  bank_statements_at: string | null;
  /** The merchant. A signature is recorded against the CUSTOMER, not the deal,
   *  so the Signed rung cannot be read without it. */
  customer_id: string | null;
  funded_at: string | null;
  appointment_at: string | null;
  amount_funded: number | null;
}

/** The two facts the pipeline funnel cannot read off a `deals` row, loaded
 *  once alongside the cohort and handed to every fold.
 *
 *  A null SET is UNREADABLE — that rung draws "—" and says so. It is never an
 *  empty set, because "nobody signed" and "we could not find out" are different
 *  claims and only one of them is an accusation. */
interface PipeFacts {
  /** Deals whose merchant has a SIGNED APPLICATION on file. From
   *  deal_application_status(), which applies public.is_application_doc_name()
   *  in SQL — the Broker Compensation Disclosure is not the application, and
   *  this page holds no copy of that rule. */
  signed: Set<string> | null;
  /** Deals with at least one public.deal_submissions ROW. Never deals.status:
   *  a status can lag its own submission by hours, and did. */
  submitted: Set<string> | null;
}
const NO_PIPE_FACTS: PipeFacts = { signed: null, submitted: null };

// ═════════════════════════════════════════════════════════════════════════════
// PRODUCTIVE CONTACTS — the PIPELINE-side positive
// ═════════════════════════════════════════════════════════════════════════════
// THE PROBLEM THIS EXISTS TO FIX. Every dial-side number on this page is built
// out of DISPOSITIONS, so a setter who does the work and does not log it scores
// zero. That is not hypothetical: on 2026-08-28 a 7-minute live call to H&R
// Logistic Services was dispositioned "None", and the same setter then created
// the deal, qualified it and SENT THE APPLICATION. The dial side recorded a
// nothing; the pipeline recorded the best kind of day.
//
// So this reads the OTHER system of record — public.deals — and counts the
// stage stamps a setter actually put on merchants inside the range.
//
// ── FOUR RULES THIS DELIBERATELY OBEYS ──────────────────────────────────────
// 1. IT IS NEVER BLENDED INTO THE DIAL FUNNEL. Dial-side and pipeline-side are
//    two different measurements of two different things, and the GAP between
//    them is the finding — a setter with 4 positives and 12 productive contacts
//    is under-dispositioning, which is exactly what a manager must see. Adding
//    them together, or quietly substituting one for the other, would erase it.
// 2. NO lead_source FILTER. The two Synergy tabs deliberately scope to
//    live_transfer / realtime_appt; this must NOT, because the setters' main
//    book is `ucc_list` and every one of those merchants would vanish.
// 3. ATTRIBUTION IS coalesce(assigned_closer_id, created_by). A setter who
//    creates a deal off their own dial owns it even before assignment lands.
//    Neither → the deal belongs to nobody and is counted under "unattributed",
//    never folded into whoever is busiest.
// 4. IT IS A RANGE OF ACTIVITY, NOT A COHORT. Each timestamp is tested against
//    the range separately (the same shape loadDeals uses), so this answers
//    "what did this person MOVE in this window", not "what landed in it".
//
// ── WHY amount_requested AND THE CUSTOMER EMBED RIDE ALONG ──────────────────
// The Positive-dispositions list folds these same rows to show what the merchant
// ASKED FOR and what they DO a month (see positiveMoney). Both come off this one
// query rather than a per-row fetch.
//
// MONEY WALL (20260827_setter_deal_money_wall): the wall on `deals` is a ROW
// wall, not a column mask — a setter's SELECT policy returns only their own
// deals plus the unassigned pool. So amount_requested is safe to select here:
// another setter's deal is not in `data` at all, and the fold below therefore
// renders "—" for it. Ops staff read every row and see the real figure.
// customers is deliberately whole-book (qualification data a setter must see to
// qualify), so monthly_revenue embeds cleanly — but it still only surfaces for a
// deal row the caller could read.
const PRODUCTIVE_DEAL_COLS = "id,customer_id,deal_number,status,previous_status,lead_source,assigned_closer_id,created_at,created_by,ghl_contact_id,contacted_at,qualified_at,application_sent_at,docs_collected_at,bank_statements_at,appointment_at,appointment_promised_at,funded_at,amount_requested,customer:customers!customer_id(business_name,first_name,last_name,monthly_revenue,phone,email)";
/** Same reasoning as SOURCE_DEAL_CAP — must not exceed PostgREST max-rows, or
 *  the `>= CAP` truncation test can never fire and the tab under-reports in
 *  silence. */
const PRODUCTIVE_DEAL_CAP = 1000;

interface ProductiveDeal {
  id: string;
  /** For the bank-statement request's open-time DND / email re-read. */
  customer_id?: string | null;
  deal_number: string | null;
  status: string | null;
  /** Last active stage before the deal was parked (nurture / declined / dead),
   *  so a parked deal can still be read at the rung it actually reached. */
  previous_status: string | null;
  lead_source: string | null;
  assigned_closer_id: string | null;
  /** Creation facts, carried for ONE reason: isPhantomApplicationSend. A stamp
   *  laid down inside the creating transaction by a service_role writer is the
   *  GHL mirror's clock, not a send. */
  created_at: string | null;
  created_by: string | null;
  ghl_contact_id: string | null;
  contacted_at: string | null;
  qualified_at: string | null;
  application_sent_at: string | null;
  /** Stamped when documents / bank statements were collected — the "with
   *  statements" signal for the Applications funnel rung. */
  docs_collected_at: string | null;
  bank_statements_at: string | null;
  appointment_at: string | null;
  appointment_promised_at: string | null;
  funded_at: string | null;
  /** Masked to absent for a setter looking at someone else's deal — the row
   *  itself is not returned, so this is null/undefined rather than 0. */
  amount_requested: number | null;
  customer: {
    business_name: string | null;
    /** The person on the deal, for the Applications drill-down's Merchant
     *  column. The dial-side tables get this from the call row; a deal row has
     *  to carry it, or the list would name businesses and no people. */
    first_name: string | null;
    last_name: string | null;
    monthly_revenue: number | null;
    phone: string | null;
    /** Carried so the copy-links control can prefill the upload form with the
     *  merchant's own email — without it their files arrive attached to nobody. */
    email: string | null;
  } | null;
}

/** "First Last" off a deal's customer, or null when neither half is on file —
 *  never a half-name padded with whitespace, and never "Unknown". */
function customerPersonName(d: ProductiveDeal): string | null {
  const name = [d.customer?.first_name, d.customer?.last_name]
    .map((v) => (v ?? "").trim())
    .filter(Boolean)
    .join(" ");
  return name || null;
}

/** Deal statuses that must never be the one a merchant is represented by while a
 *  live cycle exists alongside them. A duplicate killed in favour of the real
 *  deal keeps its own (usually empty) amount, and picking it would render "—"
 *  next to a merchant who very much did state a number. */
const TERMINAL_DEAL_STATUSES = ["dead", "declined"];

/** The bucket for a deal with no assigned closer AND no creator. A real bucket,
 *  not a person: work nobody owns is shown as such rather than credited to
 *  whoever happens to be busiest. */
const UNATTRIBUTED_OWNER = "__no_owner__";

/** Who a deal's pipeline work belongs to. Null = nobody — an honest bucket. */
function productiveOwner(d: ProductiveDeal): string | null {
  return d.assigned_closer_id ?? d.created_by ?? null;
}

/** An appointment counts off the real booking when there is one, and off the
 *  PROMISE otherwise (wavv-disposition-sync raises appointment_promised_at when
 *  a disposition agrees to a meeting with no time attached). The promise is a
 *  weaker fact than a booking, so it is only ever the fallback. */
function productiveAppointmentAt(d: ProductiveDeal): string | null {
  return d.appointment_at ?? d.appointment_promised_at;
}

/** ── THE ONE GATE ON "AN APPLICATION WAS SENT IN THIS RANGE" ────────────────
 *  The Applications funnel rung, its drill-down list, the Productive-contacts
 *  "app sent" chip and the ask total all ask this ONE function, so the number
 *  and the list behind it cannot drift — not now, and not the next time
 *  somebody adds a fourth reader.
 *
 *  It is two tests, and the second one is the point: a stamp must be IN RANGE,
 *  and it must be a SEND. Four deals in the book carry an application_sent_at
 *  the GHL opportunity mirror wrote at deal creation (see
 *  isPhantomApplicationSend). Counting those made the funnel say 21 on Last 30
 *  Days while the per-setter "Apps sent" column on the same page said 17 — that
 *  column has excluded phantoms since it was keyed on the sender. Two numbers
 *  on one page that ought to agree is the exact complaint this whole task
 *  started from.
 *
 *  A phantom is NOT hidden: it is counted separately and said out loud. */
function countsAsApplicationSent(d: ProductiveDeal, from: Date, to: Date): boolean {
  return inRange(d.application_sent_at, from, to) && !isPhantomApplicationSend(d);
}

/** The other half of the same gate: an in-range stamp that is NOT a send. Kept
 *  beside it so the two can never be defined to overlap or to leave a gap. */
function isPhantomApplicationInRange(d: ProductiveDeal, from: Date, to: Date): boolean {
  return inRange(d.application_sent_at, from, to) && isPhantomApplicationSend(d);
}

interface ProductiveCounts {
  /** Distinct deals carrying at least one in-range stamp — the headline. */
  deals: number;
  contacted: number;
  qualified: number;
  appsSent: number;
  /** Of the in-range applications, how many ALSO reached bank statements — the
   *  hard, un-fakeable "App + statements" the funnel's Applications rung shows. */
  appsWithStatements: number;
  /** Σ amount_requested over the in-range applications (partials included) — the
   *  dollars ADDED TO THE PIPELINE by this range's applications. */
  appsAskTotal: number;
  /** In-range application_sent_at stamps that were NOT sends — the GHL mirror's
   *  own clock. Excluded from appsSent and REPORTED, never silently dropped: a
   *  count that falls with no explanation is its own mystery. */
  appsPhantom: number;
  /** Deals whose bank statements ARRIVED in range (bank_statements_at or
   *  docs_collected_at stamp) — the docs-chase payoff. */
  statementsIn: number;
  appointments: number;
  funded: number;
}

function computeProductive(deals: ProductiveDeal[], from: Date, to: Date): ProductiveCounts {
  const c: ProductiveCounts = { deals: 0, contacted: 0, qualified: 0, appsSent: 0, appsWithStatements: 0, appsAskTotal: 0, appsPhantom: 0, statementsIn: 0, appointments: 0, funded: 0 };
  for (const d of deals) {
    const contacted = inRange(d.contacted_at, from, to);
    const qualified = inRange(d.qualified_at, from, to);
    // ONE gate, shared with the drill-down list — a mirror stamp is not a send.
    const appSent = countsAsApplicationSent(d, from, to);
    if (isPhantomApplicationInRange(d, from, to)) c.appsPhantom++;
    const stmtsIn = inRange(d.bank_statements_at, from, to) || inRange(d.docs_collected_at, from, to);
    const appt = inRange(productiveAppointmentAt(d), from, to);
    const funded = inRange(d.funded_at, from, to);
    if (stmtsIn) c.statementsIn++;
    // A deal whose ONLY in-range stamp is a phantom send is not productive work
    // — nobody did anything, a mirror imported a row — so it no longer counts as
    // a productive contact either. Live today: all four phantoms also carry an
    // in-range contacted_at and qualified_at, so this changes no headline now;
    // it is here so a mirror import can never become somebody's "contact".
    if (!(contacted || qualified || appSent || appt || funded)) continue;
    c.deals++;
    if (contacted) c.contacted++;
    if (qualified) c.qualified++;
    // The application is attributed to the range by its application_sent_at
    // stamp; "with statements" is a property of that same applied-in-range deal
    // (of those apps, how many also got the docs in), so it is NOT range-gated
    // again on the statements stamp.
    if (appSent) {
      c.appsSent++;
      if (dealReachedStatements(d)) c.appsWithStatements++;
      c.appsAskTotal += Number(d.amount_requested ?? 0) || 0;
    }
    if (appt) c.appointments++;
    if (funded) c.funded++;
  }
  return c;
}

/** The MCA ladder in the app's OWN order — DEAL_STAGES from types/deals.ts, the
 *  same list the deal stepper renders. Index = depth. Parked statuses
 *  (nurture / declined / dead) are deliberately absent: they are not rungs, they
 *  are where a deal goes when it leaves the ladder, which is why a parked deal
 *  falls back to its `previous_status`. */
const MCA_LADDER: DealStatus[] = DEAL_STAGES.map((s) => s.key);
const LADDER_INDEX = new Map<string, number>(MCA_LADDER.map((k, i) => [k as string, i]));
const IDX = (k: DealStatus) => LADDER_INDEX.get(k)!;

/** Did this deal collect bank statements? The TRUEST signal available on the
 *  deal row this page already loads, without a second query: it reached the Bank
 *  Statements rung — a bank_statements_at (or docs_collected_at) stamp, or a
 *  current status (or, for a parked deal, its previous_status) at Bank
 *  Statements or deeper. This is the "prefer reached-bank-statements-stage"
 *  signal. A plaid_items / customer_documents / bank_analyses join would be
 *  truer for a deal whose docs arrived but whose stage never advanced, but the
 *  whole industry block folds from rows already in hand and adds no query — so
 *  the stage/stamp reading is used, and this can UNDER-count a lagging deal
 *  rather than ever over-claim one. */
function dealReachedStatements(d: ProductiveDeal): boolean {
  if (d.bank_statements_at || d.docs_collected_at) return true;
  const depth =
    LADDER_INDEX.get(d.status ?? "") ??
    LADDER_INDEX.get(d.previous_status ?? "") ??
    -1;
  return depth >= IDX("bank_statements");
}

// ── HOW "REACHED THIS STAGE" IS DERIVED ──────────────────────────────────────
// A deal does not leave a breadcrumb at every rung, so the deepest rung it ever
// held is taken as the MAX of two independent readings:
//
//   1. ITS CURRENT POSITION. status → ladder index. A deal sitting in 'funded'
//      is counted at Contacted, Qualifying and Application Sent too, because it
//      demonstrably passed through them. A deal PARKED in nurture/declined/dead
//      has no rung, so `previous_status` — the last active stage, captured on
//      the way out — is read instead. Neither → depth 0 (Received only).
//   2. ITS STAGE TIMESTAMPS. contacted_at / spoke_at / qualified_at /
//      application_sent_at / funded_at, each of which proves that rung was
//      reached even if the deal has since been dragged backwards or parked.
//
// Taking the max makes the funnel MONOTONE by construction: every deal counted
// at a stage is counted at every stage above it, so a step rate can never come
// out over 100% and a later stage can never out-count an earlier one.
function pipelineDepth(d: SourceDeal): number {
  let depth =
    LADDER_INDEX.get(d.status ?? "") ??
    LADDER_INDEX.get(d.previous_status ?? "") ??
    0;
  const mark = (iso: string | null, stage: DealStatus) => {
    if (iso) depth = Math.max(depth, IDX(stage));
  };
  mark(d.contacted_at, "contacted");
  mark(d.spoke_at, "contacted");
  mark(d.qualified_at, "qualifying");
  mark(d.application_sent_at, "application_sent");
  mark(d.docs_collected_at, "docs_collected");
  mark(d.bank_statements_at, "bank_statements");
  if (d.funded_at || d.status === "funded") depth = Math.max(depth, IDX("funded"));
  return depth;
}

interface PipeCounts {
  received: number;
  contacted: number;
  qualifying: number;
  appsSent: number;
  /** The merchant SIGNED the application. A sent application nobody signed is a
   *  dead deal, and before this rung existed that was invisible on this tab. */
  signed: number;
  bankStatements: number;
  submitted: number;
  funded: number;
  appointments: number;
  fundedAmount: number;
  /** Still sitting at Received with nothing logged — the untouched pile. */
  untouched: number;
  /** Counted at Signed only because the deal is DEEPER (statements in, or a
   *  submission out), with no signature we can actually read. The at-or-past
   *  rule requires it; saying how many is what stops it being a quiet claim. */
  signedInferred: number;
  /** Counted at Application Sent on the strength of a SIGNATURE rather than a
   *  send stamp — the merchant plainly received an application, we just have
   *  no record of sending it. Live: MF-2026-0113, Express Redemption, signed
   *  MCA_Merchant_Funding_Application on 2026-07-22 with no
   *  application_sent_at and the deal parked at Contacted. */
  appSentInferred: number;
  /** False when the underlying read failed. The rung then draws "—", never 0 —
   *  a failed signature sweep must not render as three hundred merchants who
   *  refused to sign. */
  signedReadable: boolean;
  submittedReadable: boolean;
}

// ── HOW THE THREE NEW RUNGS KEEP THE FUNNEL MONOTONE ────────────────────────
// Signed and Submitted are not positions on the MCA ladder — they are FACTS
// from two other tables (a doc completion, a submission row). The tab's
// documented rule is "the deepest reading wins, which is why a later stage can
// never out-count an earlier one", so each rung is OR'd with every rung below
// it: a deal with a submission row counts at Signed and at Bank Statements too,
// because it demonstrably passed through them.
//
// THAT INFERENCE IS COUNTED AND NAMED, never silent — `signedInferred`. Live
// today it is ZERO on both products (all 3 submitted real-time deals and all 4
// at Bank Statements carry a readable signature), so the rule currently changes
// no number; it exists so the funnel cannot invert the day one of them doesn't.
/** Which rungs one deal reached, as the cascade sees them. ONE definition,
 *  used by the funnel, the per-setter rows and the daily table's
 *  reconciliation line, so those three can never drift apart. */
interface PipeReach {
  contacted: boolean;
  qualifying: boolean;
  appSent: boolean;
  signed: boolean;
  statements: boolean;
  submitted: boolean;
  funded: boolean;
  /** A signature we actually read, as opposed to one inferred from depth. */
  signedProven: boolean;
  /** An application_sent_at stamp or a status at-or-past App Sent, as opposed
   *  to Application Sent inferred from a signature. */
  appSentStamped: boolean;
}

/**
 * THE CASCADE. Each rung is OR'd with every rung below it, all the way to the
 * bottom of the ladder — which is what makes the funnel monotone BY
 * CONSTRUCTION rather than by luck.
 *
 * It has to run the whole way, and real data proved it: MF-2026-0113 (Express
 * Redemption) signed MCA_Merchant_Funding_Application on 2026-07-22 and the
 * deal carries NO application_sent_at, parked in nurture at previous_status
 * 'contacted'. Stopping the cascade at Signed left exactly that deal counted
 * at Signed and not at Application Sent — a later rung out-counting an earlier
 * one, which is the one thing this funnel promises cannot happen. You cannot
 * sign an application that was never sent to you, so the signature IS the
 * evidence for the rung above it.
 */
function pipelineReach(d: SourceDeal, facts: PipeFacts): PipeReach {
  const depth = pipelineDepth(d);
  const funded = depth >= IDX("funded");
  const submitted = funded || depth >= IDX("submitted_to_funder") || !!facts.submitted?.has(d.id);
  const statements = submitted || depth >= IDX("bank_statements");
  const signedProven = !!facts.signed?.has(d.id);
  const signed = signedProven || statements;
  const appSentStamped = depth >= IDX("application_sent");
  const appSent = appSentStamped || signed;
  const qualifying = appSent || depth >= IDX("qualifying");
  const contacted = qualifying || depth >= IDX("contacted");
  return { contacted, qualifying, appSent, signed, statements, submitted, funded, signedProven, appSentStamped };
}

function computePipeline(deals: SourceDeal[], facts: PipeFacts = NO_PIPE_FACTS): PipeCounts {
  const c: PipeCounts = {
    received: 0, contacted: 0, qualifying: 0, appsSent: 0, signed: 0,
    bankStatements: 0, submitted: 0, funded: 0,
    appointments: 0, fundedAmount: 0, untouched: 0,
    signedInferred: 0, appSentInferred: 0,
    signedReadable: facts.signed !== null,
    submittedReadable: facts.submitted !== null,
  };
  for (const d of deals) {
    c.received++;
    const r = pipelineReach(d, facts);

    if (r.contacted) c.contacted++; else c.untouched++;
    if (r.qualifying) c.qualifying++;
    if (r.appSent) {
      c.appsSent++;
      if (!r.appSentStamped) c.appSentInferred++;
    }
    if (r.signed) {
      c.signed++;
      // Only meaningful when the signature read succeeded; when it failed the
      // whole rung renders "—" and every row would count as "inferred".
      if (!r.signedProven && c.signedReadable) c.signedInferred++;
    }
    if (r.statements) c.bankStatements++;
    if (r.submitted) c.submitted++;
    if (r.funded) {
      c.funded++;
      c.fundedAmount += Number(d.amount_funded ?? 0);
    }
    if (d.appointment_at) c.appointments++;
  }
  return c;
}

/** Which lead product a tab is about, and the KPI-target key prefix its rates
 *  are judged under. The two products are held to SEPARATE thresholds on
 *  purpose: a warm transfer that only converts like a cold email is a problem,
 *  and one shared target would hide that. */
interface SourceTabDef {
  id: "live_transfers" | "realtime";
  leadSource: string;
  label: string;
  noun: string;
  targetPrefix: string;
  blurb: ReactNode;
}

const SOURCE_TABS: Record<"live_transfers" | "realtime", SourceTabDef> = {
  live_transfers: {
    id: "live_transfers",
    leadSource: "live_transfer",
    label: "Live Transfers",
    noun: "transfer",
    targetPrefix: "lt",
    blurb: (
      <>
        Synergy warm-transferred the merchant to a setter <b>while they were on the phone</b>. Marked on the
        deal as <code>lead_source = live_transfer</code> by the <code>live-transfer-intake</code> function.
      </>
    ),
  },
  realtime: {
    id: "realtime",
    leadSource: "realtime_appt",
    label: "Real-Time",
    noun: "lead",
    targetPrefix: "rt",
    blurb: (
      <>
        Synergy delivered the lead <b>by email</b> and the setter placed the call. Marked on the deal as{" "}
        <code>lead_source = realtime_appt</code> by the <code>live-transfer-intake</code> function.
      </>
    ),
  },
};

/** The pipeline funnel, as one definition — the twin of funnelStagesOf() on the
 *  dial side. `targetSuffix` is appended to the tab's prefix (lt_ / rt_) to look
 *  a threshold up in platform_settings.ph_dialer_kpi_targets. There are NO
 *  built-in defaults for these: an unset threshold renders grey, never green. */
function pipelineStagesOf(c: PipeCounts, targetPrefix: string): FunnelStage[] {
  const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null);
  const key = (suffix: string) => `${targetPrefix}_${suffix}`;
  return [
    {
      key: "received", label: "Received", short: "Received",
      help: "Every deal of this lead source created in the range — the cohort the vendor delivered",
      count: c.received, stepLabel: "—", stepShort: "—", stepPct: null, targetKey: null,
    },
    {
      key: "contacted", label: "Contacted", short: "Contacted",
      help: "Reached at-or-past the Contacted rung: a contacted_at / spoke_at stamp, or a current (or pre-park) status of Contacted or later",
      count: c.contacted, stepLabel: "of leads received", stepShort: "of received",
      stepPct: pct(c.contacted, c.received), targetKey: key("contact_rate_pct"),
    },
    {
      key: "qualifying", label: "Qualifying", short: "Qualifying",
      help: "Reached at-or-past the Qualifying rung: a qualified_at stamp, or a current (or pre-park) status of Qualifying or later",
      count: c.qualifying, stepLabel: "of contacted", stepShort: "of contacted",
      stepPct: pct(c.qualifying, c.contacted), targetKey: key("qualify_rate_pct"),
    },
    {
      key: "application_sent", label: "Application sent", short: "App sent",
      help: "Reached at-or-past the Application Sent rung: an application_sent_at stamp, or a current (or pre-park) status of App Sent or later",
      count: c.appsSent, stepLabel: "of qualified", stepShort: "of qualified",
      stepPct: pct(c.appsSent, c.qualifying), targetKey: key("app_rate_pct"),
      secondaryLine:
        c.appSentInferred > 0 ? (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">
            {c.appSentInferred.toLocaleString()} counted from a signature, no send on record
          </span>
        ) : undefined,
    },
    // ── The three rungs the funnel used to jump straight over ───────────────
    // It went App Sent → Funded, which hid every stage where deals actually
    // die. None of these three has a threshold in
    // platform_settings.ph_dialer_kpi_targets yet, so their rates render GREY —
    // no target — and never green. That is the page's rule and no default is
    // being invented here to fill the gap.
    {
      key: "signed", label: "Signed", short: "Signed",
      help:
        "The merchant SIGNED the application — a completion on 04B MCA PREFILL / 04C MCA PARTIAL / MCA_Merchant_Funding_Application, judged by public.is_application_doc_name() in SQL. The Broker Compensation Disclosure is NOT the application. A deal that is deeper (statements in, or submitted) counts here too, under the same at-or-past rule as every other rung.",
      count: c.signed, stepLabel: "of applications sent", stepShort: "of apps sent",
      stepPct: pct(c.signed, c.appsSent), targetKey: key("sign_rate_pct"),
      unreadable: !c.signedReadable,
      secondaryLine:
        c.signedReadable && c.signedInferred > 0 ? (
          <span className="text-[11px] text-amber-600 dark:text-amber-400">
            {c.signedInferred.toLocaleString()} counted from a deeper stage, no signature on file
          </span>
        ) : undefined,
    },
    {
      key: "bank_statements", label: "Bank statements", short: "Stmts in",
      help: "Reached at-or-past the Bank Statements rung: a bank_statements_at / docs_collected_at stamp, or a current (or pre-park) status of Bank Statements or later. This is the documented #1 leak in the funnel.",
      count: c.bankStatements, stepLabel: "of signed", stepShort: "of signed",
      stepPct: pct(c.bankStatements, c.signed), targetKey: key("statements_rate_pct"),
    },
    {
      key: "submitted", label: "Submitted to funders", short: "Submitted",
      help:
        "A public.deal_submissions ROW exists — a package that was actually sent to a funder. NOT deals.status: a status can lag its own submission by hours, and has. A deal at Submitted counts at Signed and Bank Statements too.",
      count: c.submitted, stepLabel: "of statements in", stepShort: "of stmts",
      stepPct: pct(c.submitted, c.bankStatements), targetKey: key("submit_rate_pct"),
      unreadable: !c.submittedReadable,
    },
    {
      key: "funded", label: "Funded", short: "Funded",
      help: "Funded: a funded_at stamp, or a current status of Funded",
      count: c.funded, stepLabel: "of submissions", stepShort: "of submitted",
      stepPct: pct(c.funded, c.submitted), targetKey: key("fund_rate_pct"),
      // ⚠ THE app_to_fund_warm BAND USED TO HANG HERE AND NO LONGER CAN.
      // `basis: "step"` colours a rung by its STEP rate, and this rung's step
      // is now funded ÷ SUBMITTED — three rungs were inserted above it. The
      // band means funded ÷ APPLICATIONS SENT, so leaving it attached would
      // have judged one ratio against another's band and called it a verdict,
      // which is the exact trap the FunnelStage.benchmark note warns about.
      // The band is unchanged and still rendered, on its own denominator, in
      // the "Application → funded" row beneath this funnel.
    },
  ];
}

/** One setter's slice of a lead-source cohort. `unassigned` is a real bucket,
 *  not a person: a deal with no assigned_closer_id belongs to nobody and is
 *  never folded into whoever happens to be busiest. */
interface PipeGroup {
  key: string;
  name: string;
  unassigned: boolean;
  /** True when the name could not be read (profiles is super-admin-only), so the
   *  row is titled by id fragment rather than by an invented name. */
  nameUnknown: boolean;
  deals: SourceDeal[];
  counts: PipeCounts;
}

/** Sentinel for "no closer filter" on the two lead-source tabs. Distinct from
 *  UNASSIGNED_FILTER, which is a real bucket (deals nobody owns). */
const ALL_CLOSERS = "__all_closers__";

// The aggregate pass pulls raw rows and folds them in the browser. Bounded so a
// wide range can never try to stream the whole view; hitting the cap is
// REPORTED (see aggregateTruncated), never silently absorbed.
//
// ⚠️ PostgREST enforces the project's max-rows (1,000 here) on EVERY select, and
// it truncates SILENTLY — no error, no header the client checks. A single
// `.limit(AGG_ROW_CAP)` therefore came back with exactly 1,000 rows on a day
// that really had 1,802 calls, and because every funnel card, the by-setter
// scorecard, the charts and Talk Time all fold this one array, all of them
// under-reported at once (DIALS read a suspiciously round 1,000). So the slice
// is fetched in explicit `.range()` pages of AGG_PAGE_SIZE until a short page
// proves the range is exhausted. AGG_PAGE_SIZE must stay <= the project's
// max-rows or the paging silently short-reads again.
const AGG_ROW_CAP = 20000;
const AGG_PAGE_SIZE = 1000;
const LOG_PAGE_SIZE = 50;
const TOOLTIP_STYLE = {
  backgroundColor: "#21262D",
  border: "1px solid #30363D",
  borderRadius: "8px",
  color: "#E5E7EB",
  fontSize: "12px",
};

/** Dispositions that mean the conversation went somewhere. Exact strings as WAVV
 *  reports them — anything not on this list is neutral or negative, never
 *  fuzzy-matched into "positive".
 *
 *  LISTED IN THE OWNER'S 8/22 OUTCOME LADDER ORDER, best first. "Full App +
 *  Statements" is the TOP of that ladder — `wavv-disposition-sync` maps its tag
 *  to DOCS COLLECTED, the deepest rung any disposition reaches — and it scored
 *  ZERO here until 2026-08-28 because the rename added the value in WAVV and
 *  nobody added it to this list. Verified against the live mirror before it was
 *  hardcoded: the exact string is "Full App + Statements" (spaces around the +).
 *  The SAME vocabulary is duplicated server-side in setter_dial_ceiling /
 *  setter_dial_ceiling_daily (one `dispo` CTE each) — change both together. */
const POSITIVE_DISPOSITIONS = [
  // "Partial Application" is the 9/1 rename of "Interested" in WAVV; the old
  // string stays so historical rows keep counting. (The GHL tag is still
  // wavv-interested — tag-based stage sync is unaffected by the rename.)
  "Full App + Statements", "Full Application", "Partial Application", "Appointment Set", "Interested", "Callback",
  // ── "DERIVED ONLY" EXPIRED 2026-09-25 12:53 ET. READ disposition_source. ──
  // This line used to say WAVV had never written the string, so a row carrying
  // it was "derived by construction" — a second guarantee on top of
  // disposition_source. That guarantee is GONE: Catherine Zaragosa typed
  // "Application Sent" by hand on a 95-second answered call to William Banker
  // (wavv_call_id 01a0d97c…, disposition_source 'typed'). WAVV exposes the value
  // in its picker, so nothing stops the next setter choosing it either. Exactly
  // one typed row so far; 2 derived rows all-time.
  //
  // CONSEQUENCE: provenance on this string comes from disposition_source and
  // from NOWHERE else. isDerived() already reads that column everywhere, so the
  // typed row correctly counts as a Positive and as a Conversation today — but
  // never write a new test that infers "derived" from the string itself.
  //
  // It is now ON APPLICATION_DISPOSITIONS below, which it was not before. It was
  // excluded because the evidence said an application went OUT rather than that
  // a complete one came back — reasoning written when only a machine could
  // produce this value. A setter TYPING it is a claim that they took the
  // application on that call, which is exactly what the "Apps taken on the call"
  // rung measures, so the exclusion outlived its reason. Derived rows are still
  // gated out of `appKeys` upstream, so only the typed one counts.
  "Application Sent",
];

/** The subset of positives that is actually an APPLICATION — the numerator for
 *  the industry "app rate per conversation" band (2–4%).
 *
 *  Deliberately NOT all positives. "Interested", "Callback" and even
 *  "Appointment Set" are wins, but none of them is an application, and counting
 *  them against a band that means applications would flatter the comparison by
 *  a multiple. "Partial Application" IS an application (a partial went out).
 *  Same string discipline as the list above — exact WAVV values.
 *
 *  ── "Application Sent" JOINED THIS LIST 2026-09-27, AND A NUMBER MOVED ─────
 *  It was excluded on the ground that only the derivation could produce it, so
 *  it meant "an application went out" rather than "an application was taken on
 *  the call". A setter typed it by hand on 9/25 (see POSITIVE_DISPOSITIONS),
 *  which is a claim to have taken the application on that call — the thing this
 *  list exists to count. Keeping a known-dead exclusion in place to hold a
 *  number steady is the trade this page keeps paying for, so the exclusion went
 *  and the move is stated out loud instead: 2026-09-25 rung 1 → 2, last 30 days
 *  26 → 27. Nothing else in 90 days changes — exactly one typed row exists.
 *
 *  DERIVED "Application Sent" IS STILL NOT COUNTED HERE. computeFunnel gates
 *  `isDerived(r)` out before it ever reaches `appKeys`, and the chips count
 *  `typedDispositions`, so the 2 derived rows stay beside the numbers rather
 *  than inside them. Counting evidence instead of typing is a bigger decision
 *  and is deliberately not being made as a side effect of this one. */
const APPLICATION_DISPOSITIONS = ["Full App + Statements", "Full Application", "Partial Application", "Application Sent"];

// ── What counts as a real conversation ───────────────────────────────────────
// NOT duration, and NOT WAVV's `human` flag. Both are unreliable here and the
// mirror proves it: 5,024 rows are dispositioned "Voice Message" with outcome
// VOICEMAIL yet 136 of them carry human=true, and 1,124 of the 1,187 NO_CALLBACK
// rows (avg 8 seconds) are flagged human. In the other direction the single
// 787-second call that produced a Full Application has human=false. So a
// duration/flag test both counts voicemails and misses real talks.
//
// A DISPOSITION is different: it is set by the setter AFTER the call, and these
// six can only be chosen once a live person has been spoken to. Everything a
// machine or a dead line produces ("Voice Message", "No Answer", "Bad Number",
// "Call Blocked", "Agent Canceled", "None", NULL) is excluded by construction.
//
// HONESTY CAVEAT, stated in the UI too: this measures DISPOSITIONED talks. A
// setter who does not disposition their calls under-reports conversations.
const CONVERSATION_DISPOSITIONS = [
  "Full App + Statements", "Full Application", "Interested", "Not Interested",
  "Appointment Set", "Callback", "Do Not Contact",
  // Usually derived, but NOT "never typed" any more — a setter typed it once on
  // 2026-09-25. Either way it belongs here: both provenances mean somebody was
  // spoken to. See the block on POSITIVE_DISPOSITIONS.
  "Application Sent",
];
const CONVERSATION_HELP =
  `Conversation = the setter reached a live person and dispositioned the call (${CONVERSATION_DISPOSITIONS.join(" · ")}). Voicemails are excluded. Undispositioned calls — including WAVV's literal "None" — are not counted, so under-dispositioning under-reports this. ` +
  `The ONE exception is marked "derived": a call the setter never dispositioned still counts when they themselves sent the merchant an application within 45 minutes of it and no nearer call was dispositioned — you cannot send an application without having talked to someone. A derived value is always labelled, never counted as an application taken, and never written back over the setter's own record.`;

// ── "None" IS NOT AN OUTCOME, AND IS NOT SILENTLY ABSORBED ───────────────────
// WAVV ships a literal "None" disposition and the 8/22 outcome-ladder rename
// stranded it: 466 ANSWERED calls carry it over 14 days, including 7-minute
// talks that produced a signed application. It is deliberately absent from BOTH
// lists above, and must stay absent:
//   • not POSITIVE — nothing is claimed, because nothing was recorded;
//   • not a CONVERSATION — the whole basis of CONVERSATION_DISPOSITIONS is that
//     a human had to CHOOSE the value after speaking to someone. Folding "None"
//     in would convert a logging gap into a performance number and destroy the
//     one honest signal on the dial side.
// DO NOT re-absorb it. These calls have a home: the DISPOSITION REVIEW tab,
// which pairs each of them with what the PIPELINE says actually happened, so a
// real talk that was never dispositioned is visible instead of scoring zero.
const UNDISPOSITIONED_VALUES = ["None", "Agent Canceled"] as const;
/** How long an answered call must run before "no disposition" is worth a
 *  manager's attention. Short answered blips are dialer noise, not talks. */
const REVIEW_MIN_SECONDS = 60;

function isUndispositioned(r: Pick<SetterCall, "disposition">): boolean {
  return !r.disposition || (UNDISPOSITIONED_VALUES as readonly string[]).includes(r.disposition);
}

// ── TYPED vs DERIVED (20260918d_derived_dispositions.sql) ────────────────────
// A call the setter never dispositioned can still have a knowable outcome: you
// cannot send a merchant an application without having talked to them, so when
// an application goes out within 45 minutes of a dial, BY THE PERSON WHO MADE
// THAT DIAL, and no nearer dial was dispositioned, the view derives one.
//
// This is NOT the re-absorption of "None" that the block above forbids. "None"
// on its own still counts as nothing, because nothing was recorded. What counts
// here is an ARTIFACT — an application document that physically went out —
// carried on a separate column with its own provenance, and ONLY on a call WAVV
// recorded as answered (20260918e). That gate is what keeps this page's
// subset chain sound: a derived conversation needs the same `answered_at` that
// connects and humans need, so it can never outrun either of them. It also
// throws out the unsafe two-thirds — a pre-filled application can be sent to a
// merchant nobody ever spoke to, and both refused calls carried a stated ask and
// revenue on the deal BEFORE any dial. TWO calls all-time qualify (9/08
// Terrance Smith, 9/24 William Banker) — it was one when this was written.
//
// The refusals are visible in v_wavv_call_outcome_links (refusal_reason NULL =
// derived), and on every row of this view as `outcome_followed_refusal`. The
// older v_setter_dial_calls_derivation_audit was dropped in 20260918e — do not
// send anyone to it.
//
// THE RULE THAT MUST NEVER BE BROKEN: a derived value may never render as
// though a setter typed it. Count with dispositionOf(); render with
// isDerived() beside it, every single time.

/** What happened on this call: the typed disposition, or the derived one.
 *  Falls back to the raw column so a caller that predates the view columns
 *  still behaves exactly as it did. */
function dispositionOf(r: Pick<SetterCall, "disposition" | "disposition_effective">): string | null {
  return r.disposition_effective ?? r.disposition;
}

/** True when dispositionOf() is an inference from an artifact rather than a
 *  value a human chose. Never collapse this into "no disposition". */
function isDerived(r: Pick<SetterCall, "disposition_source">): boolean {
  return r.disposition_source === "derived";
}

/** The marker that keeps the promise. Rendered immediately after any derived
 *  disposition, everywhere one is shown, carrying the reason as its tooltip so
 *  a reader can always see WHICH artifact produced the value and WHO made it.
 *  Renders nothing at all for a typed value, so it is safe to drop in beside
 *  every disposition without a conditional at the call site. */
function DerivedMark({ call }: { call: Pick<SetterCall, "disposition_source" | "disposition_derived_reason"> }) {
  if (!isDerived(call)) return null;
  return (
    <span
      className="ml-1 rounded-full border border-amber-400/50 bg-amber-400/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400 cursor-help"
      title={
        `DERIVED, not typed. The setter never dispositioned this call — this value is inferred from what happened next. ` +
        // ── A FALLBACK THAT READS LIKE AN ANSWER HIDES A BROKEN LOOKUP ──
        // This used to substitute "an artifact shortly after the call" for a
        // missing reason, which is a plausible sentence and therefore reads as
        // provenance. It is exactly how the `latest`-vs-derived bug survived:
        // the marker rendered, the sentence looked complete, and the artifact
        // it exists to name was silently absent on 1 of 1 derived rows. A
        // missing reason must now LOOK missing.
        (call.disposition_derived_reason
          ? `${call.disposition_derived_reason}. `
          : `⚠ THE PROVENANCE SENTENCE IS MISSING on this row — that is a fault in whatever fetched it, not a softer version of the claim. A derived value must always be able to name the artifact it came from; treat this one as unverified until it can. `) +
        `You cannot send a merchant an application without having talked to them, so the application is the evidence the conversation happened. ` +
        `The setter's own record is still empty; this does not overwrite it.`
      }
    >
      derived
    </span>
  );
}

/** A REAL TALK WITH NO HONEST OUTCOME: answered, nothing about it says machine,
 *  it ran long enough to be a conversation, and it was left un-dispositioned.
 *  reachedHuman() already requires the answer, so this is a strict subset of
 *  Humans — never of Dials. */
function needsDispositionReview(r: SetterCall): boolean {
  if (!isUndispositioned(r)) return false;
  // AN UNDISPOSITIONED CALL THAT PRODUCED AN APPLICATION REACHES REVIEW NO
  // MATTER WHAT ELSE IS TRUE OF IT.
  //
  // The duration+answered test below is a proxy for "this was probably a real
  // talk". `outcome_followed_at` is not a proxy at all: an application or an
  // appointment demonstrably came out of this call's window. Requiring the proxy
  // AS WELL made this tab blind to exactly the calls it exists to catch.
  //
  // THE ORIGINAL EXAMPLE IS GONE, AND HOW IT WENT IS THE BETTER ARGUMENT.
  // Rafael Badia's 09-18 dial read answered_at NULL and seconds NULL, so it
  // failed `reachedHuman` and `>= 60s` twice over while an application went out
  // twelve minutes later — the one surface built to find that gap could not see
  // it. Then 20260918f re-asked WAVV for the row and it came back 1503 SECONDS,
  // answered, dispositioned "Full Application" by the setter herself. The call
  // had never been un-dispositioned at all; our mirror wrote the row 31 seconds
  // into the dial, while the line was still ringing, and never looked again.
  // Kietta Gamble was the same (786s, "Partial Application").
  //
  // So the proxy did not merely miss a real talk — it was reading a TRUNCATED
  // write and scoring a twenty-five minute conversation as a dial that missed.
  // That is the case for keeping this gate on the ARTIFACT rather than on
  // duration and answer: `outcome_followed_at` was right about both rows while
  // every duration-shaped test on the page was wrong about them, because an
  // application going out is a fact about the world and `seconds` was a fact
  // about our ingestion.
  //
  // This matters MORE than the derivation does. A derivation guesses on
  // Catherine's behalf; this puts the call in front of a human who can ask her
  // what actually happened. It is also the honest home for every call the
  // derivation REFUSED — `outcome_followed_refusal` says why it was refused, so
  // the reviewer sees the artifact, the call, and the reason we would not score
  // it automatically.
  if (r.outcome_followed_at) return true;
  return reachedHuman(r) && (r.seconds ?? 0) >= REVIEW_MIN_SECONDS;
}

/** Outcomes WAVV reports for a machine or an unanswered line. NO_CALLBACK is on
 *  the list on purpose: those rows average 8 seconds and are flagged human. */
const NON_HUMAN_OUTCOMES = ["VOICEMAIL", "NO_VOICEMAIL", "NO_ANSWER", "NO_CALLBACK"] as const;
const NON_HUMAN_OUTCOME_SET = new Set<string>(NON_HUMAN_OUTCOMES);
/** Dispositions a setter picks when the line was a machine or nobody picked up. */
const NON_HUMAN_DISPOSITIONS = ["Voice Message", "No Answer"] as const;
/** WAVV stamps this note prefix when the dialer dropped a pre-recorded voicemail. */
const VOICEMAIL_NOTE_PREFIX = "Played voicemail";

/** REACHED A HUMAN = the call was answered and nothing about it says machine.
 *  Defined negatively (exclude the voicemail/no-answer tells) rather than by
 *  trusting `human`, and gated on an answer so it stays a strict subset of
 *  Connects — a rejected/disconnected/busy line reached nobody.
 *
 *  A GHL row can never answer this question. Its only status vocabulary is
 *  completed / no-answer / busy, and "completed" covers a 3-second machine
 *  pickup and a 7-minute talk alike (measured: 196 of the 445 completed rows in
 *  30 days ran under 10 seconds). Returning false here is NOT a claim that the
 *  call reached nobody — it is this predicate declining to guess, which is why
 *  every rate built on it also removes GHL rows from its DENOMINATOR. */
function reachedHuman(r: Pick<SetterCall, "answered_at" | "outcome" | "disposition" | "note" | "source">): boolean {
  if (!isScored(r)) return false;
  if (!r.answered_at) return false;
  if (r.outcome && NON_HUMAN_OUTCOME_SET.has(r.outcome.toUpperCase())) return false;
  if (r.disposition && (NON_HUMAN_DISPOSITIONS as readonly string[]).includes(r.disposition)) return false;
  if (r.note && /^\s*played voicemail/i.test(r.note)) return false;
  return true;
}

// ── The SERVER-SIDE twin of reachedHuman() ───────────────────────────────────
// The Call log is a paged server query, so its "reached a human" filter has to
// run in Postgres — filtering the visible page in the browser would silently
// answer a different question ("humans on page 1") than the one asked.
//
// Both strings are built from the SAME constants reachedHuman() uses, so the
// predicate and the filter cannot drift apart. Each clause is null-SAFE: in SQL
// `outcome NOT IN (...)` is NULL (→ excluded) when outcome is null, but a null
// outcome tells us nothing about a machine, so the row must survive.
//
// One knowing difference: reachedHuman() upper-cases outcome before comparing
// and these compare as stored. Every outcome WAVV has ever written is already
// upper-case, so the two agree on today's data; if a lower-case outcome ever
// lands, the filter is the one that would miss it.
const IN_LIST = (values: readonly string[]) => values.map((v) => (v.includes(" ") ? `"${v}"` : v)).join(",");

/** ANDed together (each is one `.or()`), plus answered_at NOT NULL, these select
 *  exactly the rows reachedHuman() returns true for. */
const HUMAN_OR_CLAUSES = [
  `outcome.is.null,outcome.not.in.(${IN_LIST(NON_HUMAN_OUTCOMES)})`,
  `disposition.is.null,disposition.not.in.(${IN_LIST(NON_HUMAN_DISPOSITIONS)})`,
  `note.is.null,note.not.ilike."${VOICEMAIL_NOTE_PREFIX}%"`,
];

/** The exact complement — one OR, because NOT(a AND b AND c) is (¬a OR ¬b OR ¬c).
 *  It therefore includes lines that were never answered at all, not only
 *  voicemails, which is why the UI labels it "voicemail / no human". */
const NOT_HUMAN_OR_CLAUSE = [
  "answered_at.is.null",
  `outcome.in.(${IN_LIST(NON_HUMAN_OUTCOMES)})`,
  `disposition.in.(${IN_LIST(NON_HUMAN_DISPOSITIONS)})`,
  `note.ilike."${VOICEMAIL_NOTE_PREFIX}%"`,
].join(",");

/** Every outcome WAVV has written to this mirror. Kept as a constant so the
 *  dropdown offers the full vocabulary even when the active range contains only
 *  a few of them; anything new that shows up in the data is unioned in. */
const KNOWN_OUTCOMES = [
  "VOICEMAIL", "USER_HUNG_UP", "NO_ANSWER", "NO_CALLBACK", "HUNG_UP",
  "REJECTED", "DISCONNECTED", "BUSY", "NO_VOICEMAIL", "UNKNOWN",
];

/** PostgREST parses `or=(…)` as a comma-separated list, so a raw search string
 *  containing , ( ) " \ would rewrite the filter rather than be matched by it.
 *  Wildcards are stripped too — a typed % should search for text, not glob. */
function sanitizeSearch(q: string): string {
  return q.replace(/[,()"\\%*]/g, " ").replace(/\s+/g, " ").trim();
}

function isConversation(r: Pick<SetterCall, "disposition" | "disposition_effective">): boolean {
  const d = dispositionOf(r);
  return !!d && CONVERSATION_DISPOSITIONS.includes(d);
}

/** Last ten digits of a phone, or "" when there aren't ten. The one place this
 *  page's several phone comparisons agree on what "same number" means. */
function last10(p: string | null | undefined): string {
  const d = (p ?? "").replace(/\D/g, "").slice(-10);
  return d.length === 10 ? d : "";
}

// ── THE UNIT OF A POSITIVE DISPOSITION IS THE MERCHANT, NOT THE CALL ─────────
// Owner ruling 2026-09-18, raised repeatedly before that and settled here: a
// setter who calls ONE merchant back four times has not produced four
// opportunities. Today's floor made the cost of the old unit concrete — Jean
// Tchatat / Vonbangoulap LLC carries two genuine Callback rows (25s at 11:23,
// 781s at 13:33, different WAVV ids, not a mirror duplicate), so the chip read
// "Callback 3" when only TWO merchants had called back. That inflated the
// positives count, the positive-disposition rate and the conversations→positives
// step rate, all three off one merchant.
//
// So every positive count on this page is folded on MERCHANT × DISPOSITION.
// Two Callbacks from one merchant are one Callback; a Callback and a Partial
// Application from the same merchant are two different facts and stay two.
//
// IDENTITY IS THE MERCHANT, NOT THE PHONE STRING. A merchant with two numbers is
// still one merchant, so the GHL contact id leads. The phone is only a bridge:
// a WAVV row that never got tied to a contact record is pulled onto the contact
// that another row DID resolve for the same number, so the pair still folds. A
// row with neither a contact id nor ten dialable digits is keyed on its own call
// id — deliberately un-foldable, because merging two unidentifiable merchants is
// worse than counting them apart.
function makeMerchantKey(calls: SetterCall[]): (r: SetterCall) => string {
  const phoneToContact = new Map<string, string>();
  for (const r of calls) {
    if (!r.contact_id) continue;
    const digits = last10(r.phone);
    if (digits && !phoneToContact.has(digits)) phoneToContact.set(digits, r.contact_id);
  }
  return (r) => {
    if (r.contact_id) return `c:${r.contact_id}`;
    const digits = last10(r.phone);
    if (!digits) return `x:${r.wavv_call_id}`;
    const viaPhone = phoneToContact.get(digits);
    return viaPhone ? `c:${viaPhone}` : `p:${digits}`;
  };
}

// ── The funnel, as one definition ────────────────────────────────────────────
// Dial → Connect (answered_at set) → Human (reachedHuman: answered and not a
// voicemail/no-answer tell) → Conversation (a talk disposition) → Positive
// disposition. Each stage is a strict subset of the one above it — the
// conversation dispositions only ever occur on answered, non-voicemail rows —
// so the step rates are real conditional rates, never over 100%.
//
// Pure and row-based on purpose: the team-wide funnel and every per-setter /
// per-number card run this SAME function over a different slice of the same
// loaded rows, so a grouped card can never drift from the combined one.
interface FunnelCounts {
  dials: number;
  connects: number;
  /** The GHL/LeadConnector share of `dials` and `connects`. Kept so the rungs
   *  below Connects can subtract it from their denominator instead of being
   *  quietly diluted by calls that could never have reached those rungs. */
  ghlDials: number;
  ghlConnects: number;
  /** dials/connects MINUS the GHL rows — the population the human, conversation
   *  and positive rungs are actually measured over. */
  scoredDials: number;
  scoredConnects: number;
  humans: number;
  conversations: number;
  /** Derived, deliberately OUTSIDE the headline `conversations`. */
  conversationsDerived: number;
  /** MERCHANTS the derivation would add to `positives`, deliberately OUTSIDE it. */
  positivesDerived: number;
  /** MERCHANTS × DISPOSITION with a positive disposition — not calls. See the
   *  makeMerchantKey memo: one merchant called back twice is one callback. */
  positives: number;
  /** How many positive CALLS were folded away to get there. Zero on a normal
   *  day; shown wherever the count is explained so the collapse is visible
   *  rather than a number that quietly got smaller. */
  positiveCallsFolded: number;
  /** Merchants dispositioned as an actual application taken (APPLICATION_DISPOSITIONS)
   *  — the owner's "Partial Apps" rung. A strict subset of `positives`: soft wins
   *  like Callback/Appointment Set count as positive but never land here. Folded
   *  on the SAME merchant × disposition unit, so it can never exceed the rung it
   *  is a subset of. */
  partialApps: number;
  talkSeconds: number;
  connectedSeconds: number;
  uniqueLeads: number;
}

function computeFunnel(calls: SetterCall[]): FunnelCounts {
  let dials = 0, connects = 0, humans = 0, conversations = 0;
  let positiveCalls = 0;
  /** Derived, kept OUT of the headline `conversations` — see the block below. */
  let conversationsDerived = 0;
  let ghlDials = 0, ghlConnects = 0;
  let talkSeconds = 0, connectedSeconds = 0;
  const phones = new Set<string>();
  // Merchant × disposition, not calls. The keyer is built from THIS slice, so a
  // per-setter card folds within that setter's own work: a merchant two setters
  // both reached counts once for each of them and once overall, which is why the
  // setter column can sum higher than the combined rung. Said on the page.
  const merchantKey = makeMerchantKey(calls);
  const positiveKeys = new Set<string>();
  const appKeys = new Set<string>();
  // Merchant-keyed (no disposition), purely so `positivesDerived` can report how
  // many merchants the derivation ADDS rather than how many it touches.
  const typedPositiveMerchants = new Set<string>();
  const derivedPositiveMerchants = new Set<string>();
  for (const r of calls) {
    const scored = isScored(r);
    dials++;
    if (!scored) ghlDials++;
    const secs = r.seconds ?? 0;
    talkSeconds += secs;
    if (r.answered_at) {
      connects++;
      connectedSeconds += secs;
      if (!scored) ghlConnects++;
    }
    // Everything below Connects needs a setter-typed disposition or WAVV's
    // outcome vocabulary, so an unscorable row contributes to NEITHER side of
    // these rates. reachedHuman() already refuses GHL rows; the other three are
    // disposition tests and a GHL row's disposition is null, so they refuse it
    // too — the explicit guard is here so a future disposition backfill on
    // ghl_call_log cannot silently start scoring rows on a different vocabulary.
    if (scored) {
      if (reachedHuman(r)) humans++;
      // ── HEADLINE COUNTS ARE TYPED-ONLY. DERIVED IS COUNTED BESIDE THEM. ────
      // Not timidity — the owner watched Positives go 5 -> 4 this morning when
      // the merchant-fold landed, after raising that double-count "50 times".
      // If a derived positive silently pushed it back to 5 tomorrow, the same
      // number would carry the opposite meaning and read as the fix being
      // reverted. So the typed number stays exactly where he last saw it and the
      // derivation is shown next to it, using this page's EXISTING vocabulary
      // for a reconstructed fact ("≈N inferred" beside appsSent), not a second
      // one invented here.
      const dispo = dispositionOf(r);
      const derived = isDerived(r);
      if (isConversation(r)) {
        if (derived) conversationsDerived++;
        else conversations++;
      }
      if (dispo && POSITIVE_DISPOSITIONS.includes(dispo)) {
        if (derived) {
          // Merchant-keyed, NOT merchant|disposition — the question this answers
          // is "how many MORE merchants would this add", and a derived
          // "Application Sent" key could never collide with a typed key on the
          // same merchant, so a disposition-keyed set would always claim to be
          // additional even when it was not.
          derivedPositiveMerchants.add(merchantKey(r));
        } else {
          positiveCalls++;
          positiveKeys.add(`${merchantKey(r)}|${dispo}`);
          typedPositiveMerchants.add(merchantKey(r));
          if (APPLICATION_DISPOSITIONS.includes(dispo)) {
            appKeys.add(`${merchantKey(r)}|${dispo}`);
          }
        }
      }
    }
    if (r.phone) phones.add(r.phone);
  }
  return {
    dials, connects, ghlDials, ghlConnects,
    scoredDials: dials - ghlDials, scoredConnects: connects - ghlConnects,
    humans, conversations,
    /** Conversations proved by an artifact rather than typed. NOT in
     *  `conversations` — render beside it as "≈N derived". */
    conversationsDerived,
    positives: positiveKeys.size,
    /** MERCHANTS the derivation would ADD to positives, i.e. those not already
     *  carrying a typed positive. NOT in `positives`. */
    positivesDerived: [...derivedPositiveMerchants].filter((m) => !typedPositiveMerchants.has(m)).length,
    positiveCallsFolded: positiveCalls - positiveKeys.size,
    partialApps: appKeys.size,
    talkSeconds, connectedSeconds, uniqueLeads: phones.size,
  };
}

interface FunnelStage {
  key: string;
  label: string;
  /** Short label for the compact grid cards, where the full sentence will not fit. */
  short: string;
  help: string;
  count: number;
  stepLabel: string;
  stepShort: string;
  stepPct: number | null;
  targetKey: string | null;
  /** An INDUSTRY band pinned to this rung, and which of the stage's two
   *  percentages it is actually comparable to:
   *    "ofTotal" — the "% of dials / % of leads" line (share of stage 0)
   *    "step"    — the conditional step rate in the chip
   *  Attached only where the denominators genuinely match. The industry
   *  cold-dial contact rate is a share of DIALS, so pinning it to the human
   *  stage's step rate (which is a share of ANSWERS) would compare two
   *  different things and call it a verdict.
   *
   *  `basis` also decides which number the rung's COLOUR sits on: a rung
   *  carrying a band is coloured by that band, on that band's denominator, and
   *  the other percentage demotes to a plain uncoloured stat. See the
   *  precedence note in StageBars. */
  benchmark?: { id: BenchmarkId; basis: "ofTotal" | "step" } | null;
  /** UNREADABLE, not zero: the count comes from a source that failed to load
   *  (the pipeline read for the Applications rung). Draws "—", never "0". */
  unreadable?: boolean;
  /** A second line under the rung's label — the Applications rung uses it for
   *  "X with statements". */
  secondaryLine?: ReactNode;
  /** WHAT KIND OF FACT this rung counts, printed ON the rung — never only in a
   *  tooltip.
   *
   *  Owner report 9/18: "The funnel says we have one application and one partial
   *  application. But when I look below, I only see a partial application." Both
   *  numbers were right — Volcy Marketing was dispositioned Partial Application
   *  at 11:25 and the application was SENT at 11:30 — but the two rungs sit
   *  adjacent in a funnel, which reads as "Applications is the subset of Partial
   *  apps that converted". It is not: one is a word the setter typed on a call,
   *  the other is a stamp on a deal. The rung's help text said so; hovering is
   *  what failed, so the distinction is now on the face of the rung.
   *
   *  tone "call" = typed by a setter on a call (a disposition).
   *  tone "file" = read off `deals` (a stamp nobody types into a funnel). */
  kindNote?: { text: string; tone: "call" | "file" };
  /** Overrides the denominator of the "% of <ofLabel>" line (and therefore of
   *  any band judged on `ofTotal`) for THIS rung only. The bar width still uses
   *  stage 0, so the funnel keeps its true shape.
   *
   *  Used where a rung is measured over a SMALLER population than stage 0: the
   *  human/conversation rungs cannot include GHL click-to-calls, so dividing
   *  them by all dials would report a rate for a denominator they were never
   *  measured against — the same "counted as zero" error, wearing a percent
   *  sign. Null/undefined = use stage 0, the old behaviour. */
  shareBase?: number;
  /** Names that overridden denominator, so the line says what it divided by. */
  shareLabel?: string;
}

/** The deal-derived Applications rung, computed from `deals` (not calls) for the
 *  same scope+range as the dial funnel above it.
 *    • object → applications on file + how many also have statements
 *    • null   → the pipeline read failed (UNREADABLE — draws "—", never 0)
 *    • absent (undefined) → this scope has no setter to attribute deals to
 *                           (an unassigned NUMBER card), so the rung is omitted */
interface AppsRung {
  applications: number;
  withStatements: number;
  /** Σ amount_requested across the in-range applications — dollars added to the
   *  pipeline (partials included). */
  askTotal: number;
  /** In-range stamps EXCLUDED from `applications` because they were never sends
   *  (the GHL mirror wrote them at deal creation). Printed on the rung: a count
   *  that quietly drops is a second mystery, not a fix for the first. */
  phantomExcluded: number;
}

function funnelStagesOf(f: FunnelCounts, apps?: AppsRung | null): FunnelStage[] {
  const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null);
  // Everything from "Reached a human" down is measured over WAVV rows only, so
  // those rungs divide by the WAVV population, not by every dial. When there are
  // no GHL rows in range the two are identical and nothing changes on screen.
  const mixed = f.ghlDials > 0;
  const scoredNote = mixed
    ? ` Excludes ${f.ghlDials.toLocaleString()} GHL/LeadConnector click-to-call${f.ghlDials === 1 ? "" : "s"} on both sides of this rate — GHL logs no disposition and no voicemail signal, so those calls are not scorable here and are not counted as failures either.`
    : "";
  const scoredShare = mixed
    ? { shareBase: f.scoredDials, shareLabel: "of WAVV dials" }
    : {};
  const stages: FunnelStage[] = [
    {
      key: "dials", label: "Dials", short: "Dials",
      help: `Outbound call rows in this range, from BOTH dialers.${mixed ? ` ${f.scoredDials.toLocaleString()} WAVV + ${f.ghlDials.toLocaleString()} GHL/LeadConnector click-to-calls, deduped.` : ""}`,
      count: f.dials, stepLabel: "—", stepShort: "—", stepPct: null, targetKey: null,
      secondaryLine: mixed ? (
        <span className="text-gray-400">
          <b className="tabular-nums text-gray-600 dark:text-gray-300">{f.scoredDials.toLocaleString()}</b> WAVV
          {" · "}
          <b className="tabular-nums text-gray-600 dark:text-gray-300">{f.ghlDials.toLocaleString()}</b> GHL
        </span>
      ) : undefined,
    },
    {
      key: "connects", label: "Connects", short: "Connects",
      help: "The line picked up — INCLUDING answering machines. WAVV rows carry an answer timestamp; a GHL row counts when LeadConnector's call_status is 'completed' or 'voicemail' ('no-answer' and 'busy' never do).",
      count: f.connects, stepLabel: "of dials answered", stepShort: "answered",
      stepPct: pct(f.connects, f.dials), targetKey: "answer_rate_pct",
    },
    {
      key: "human", label: "Reached a human", short: "Humans",
      help: "Answered, and nothing about the call says machine: outcome is not VOICEMAIL / NO_VOICEMAIL / NO_ANSWER / NO_CALLBACK, the setter did not disposition it 'Voice Message' or 'No Answer', and no 'Played voicemail' note. WAVV's own human flag is NOT used — it marks voicemails as human." + scoredNote,
      count: f.humans, stepLabel: "of WAVV answers were human", stepShort: "were human",
      stepPct: pct(f.humans, f.scoredConnects), targetKey: null,
      ...scoredShare,
      // Deliberately UNCOLOURED (grey). Reaching a human is a diagnostic count
      // between Connects and Conversations — there is no reliable MCA industry
      // standard for raw human-pickup, and the 3–5% "contact rate" band is a
      // real-CONVERSATION rate, not a human-answered rate, so it lives on the
      // Conversations rung below. Never a false green.
      benchmark: null,
    },
    {
      key: "conversations", label: "Conversations", short: "Conversations",
      help: CONVERSATION_HELP + scoredNote,
      count: f.conversations, stepLabel: "of humans dispositioned as a talk", stepShort: "of humans talked",
      stepPct: pct(f.conversations, f.humans), targetKey: "conversation_rate_pct",
      // The 3–5% band divides by DIALS, so with two sources in range it must
      // divide by the dials it could actually have come from.
      ...scoredShare,
      secondaryLine: f.conversationsDerived > 0 ? (
        <span className="text-amber-600 dark:text-amber-400">
          ≈<b className="tabular-nums">{f.conversationsDerived.toLocaleString()}</b> more, derived — an answered call
          nobody dispositioned, followed by an application the same setter sent. Not in the count above.
        </span>
      ) : undefined,
      // The industry "3–5% of dials" cold-dial CONTACT rate is a real-conversation
      // rate (reached a live decision-maker and talked), NOT a raw human-pickup
      // rate — so the band lives here, judged against this rung's "% of dials"
      // line (conversations ÷ dials). Below 3% reads amber, honestly.
      benchmark: { id: "contact_rate", basis: "ofTotal" },
    },
    {
      key: "positives", label: "Positive dispositions", short: "Positives",
      help:
        "MERCHANTS, not calls: " + POSITIVE_DISPOSITIONS.join(" · ") +
        ". One merchant carrying the same positive disposition on two calls counts ONCE — a setter who calls one merchant back four times has not produced four opportunities" +
        (f.positiveCallsFolded > 0
          ? `. ${f.positiveCallsFolded.toLocaleString()} repeat call${f.positiveCallsFolded === 1 ? " was" : "s were"} folded into a merchant already counted here; every one of them is still listed, and openable, in Positive dispositions below`
          : "") +
        scoredNote,
      count: f.positives, stepLabel: "of conversations", stepShort: "of talks",
      stepPct: pct(f.positives, f.conversations), targetKey: "positive_rate_pct",
      ...scoredShare,
      // THE COUNT ABOVE STAYS TYPED-ONLY. This number went 5 -> 4 the morning the
      // merchant-fold landed, after the owner had raised the double-count
      // repeatedly; a derived positive folded silently into it would send it back
      // to 5 with the opposite meaning and read as the fix being reverted.
      secondaryLine: f.positivesDerived > 0 ? (
        <span className="text-amber-600 dark:text-amber-400">
          ≈<b className="tabular-nums">{f.positivesDerived.toLocaleString()}</b> more merchant
          {f.positivesDerived === 1 ? "" : "s"} on a derived disposition, inferred from an application the
          setter sent after an answered call they never dispositioned. Not in the count above.
        </span>
      ) : undefined,
    },
    // ── Partial apps (owner-requested 9/9): Positives is deliberately broad —
    // Callback and Appointment Set count — so this rung isolates the subset that
    // is an ACTUAL application taken on the call (the same APPLICATION_DISPOSITIONS
    // vocabulary the per-setter cards use). Coloured by the industry 2–4%
    // app-per-conversation band, the honest comparison for this numerator.
    {
      key: "partial_apps", label: "Apps taken on the call", short: "Apps on call",
      help:
        "Applications ACTUALLY TAKEN on a call, counted per merchant per disposition: " +
        APPLICATION_DISPOSITIONS.join(" · ") +
        ". A subset of Positives — Interested, Callback and Appointment Set never count here. " +
        // WHY THIS IS NOT A MERCHANT COUNT, and why the number can exceed the
        // number of merchants. Owner, 9/21: "i don't understand why this says 3
        // partial apps and this only shows 1 partial application". The 3 was
        // right and BOTH labels were wrong: it was called "Partial apps" while
        // counting all three application dispositions, and its help called the
        // unit MERCHANTS while the code keys on `merchant|disposition`.
        // Today: Gani Ahmetaj gave a Partial Application at 13:38 and a Full
        // Application at 17:21, and Jonathan Kalinoski a Full at 16:25 — three
        // application events across two merchants. Counting Gani once would
        // erase a real second event (he upgraded), so the pair is the right
        // unit; it just has to SAY so.
        //
        // ── THE "SUM OF THE CHIPS" CLAIM WAS FALSE WHEN IT WAS WRITTEN ───────
        // It was added here on 9/21 — the Gani day above — while the chips
        // counted each merchant ONCE under their LATEST disposition. On that
        // very day the rung read 3 and the chips summed to 2, and the same
        // break hit 9/25 (rung 1, chips 0, hiding a 2,614-second Full App +
        // Statements behind a later Callback) and 9/08. Three of the 21 dialed
        // days in the last 30.
        //
        // The chips now count merchant × disposition too, from the same rows,
        // the same merchant keyer and the same typed-only gate, so the sentence
        // below is finally true — and true by construction, not by luck. See
        // the block on `positiveCounts` for the four things that construction
        // shares with `appKeys` here.
        `A merchant who takes a partial and later a full counts TWICE — two real application events, one merchant — so this equals the sum of the ${APPLICATION_DISPOSITIONS.length} application chips in Positive dispositions below, and can exceed the number of merchants there.` + scoredNote,
      count: f.partialApps, stepLabel: "of conversations", stepShort: "of talks",
      stepPct: pct(f.partialApps, f.conversations), targetKey: null,
      benchmark: { id: "app_per_conversation", basis: "step" },
      kindNote: { text: "dispositioned on the call", tone: "call" },
      ...scoredShare,
    },
  ];

  // ── Applications: the HARD outcome under Positives ──────────────────────────
  // Positives counts soft, fakeable dispositions (Interested, Callback…). This
  // rung counts what actually predicts funding: a real application on FILE, read
  // from `deals` — distinct deals whose application_sent_at lands in the range,
  // attributed to this scope's setter — with "App + statements" (also reached
  // bank statements) as the sub-figure. Judged apps ÷ conversations against the
  // industry 2–4% app-per-conversation band, which CARRIES the rung's colour
  // (basis:"step" → the "% of conversations" chip is the coloured number).
  // `apps === undefined` → no setter to attribute to; the rung is omitted.
  if (apps !== undefined) {
    const unreadable = apps === null;
    const applications = apps?.applications ?? 0;
    const withStatements = apps?.withStatements ?? 0;
    const askTotal = apps?.askTotal ?? 0;
    const phantomExcluded = apps?.phantomExcluded ?? 0;
    stages.push({
      key: "applications", label: "Applications", short: "Apps",
      help:
        "Distinct deals whose application_sent_at falls in this range AND is a real send, attributed to the assigned setter — an application on file, NOT a typed disposition. A stamp the GHL opportunity mirror wrote when it imported the deal is excluded and counted separately; it means we have no record of a send, not that the merchant never received one. \"with statements\" = those that also reached the Bank Statements rung (a bank_statements_at / docs_collected_at stamp, or a current/pre-park status at Bank Statements or deeper).",
      count: applications,
      stepLabel: "of conversations", stepShort: "of talks",
      stepPct: unreadable ? null : pct(applications, f.conversations),
      targetKey: null,
      benchmark: unreadable ? null : { id: "app_per_conversation", basis: "step" },
      unreadable,
      // NOT a subset of the rung above it. Partial apps is a word typed on a
      // call; this is a stamp on a deal, and the same merchant can honestly
      // produce both within minutes.
      kindNote: { text: "sent, on file", tone: "file" },
      secondaryLine: unreadable ? (
        <span className="text-amber-600 dark:text-amber-400">pipeline unreadable — unknown, not zero</span>
      ) : (
        <>
          <b className="tabular-nums text-gray-600 dark:text-gray-300">{withStatements.toLocaleString()}</b> with statements
          {askTotal > 0 && (
            <>
              {" · "}
              <b className="tabular-nums text-emerald-600 dark:text-emerald-400">
                ${Math.round(askTotal).toLocaleString()}
              </b>{" "}
              added to pipeline
            </>
          )}
          {phantomExcluded > 0 && (
            <div className="text-amber-600 dark:text-amber-400">
              <b className="tabular-nums">{phantomExcluded.toLocaleString()}</b> excluded: stamped by the GHL
              mirror, no send on record
            </div>
          )}
        </>
      ),
    });
  }

  return stages;
}

/** How the Funnel tab is sliced. Combined is the default and is the team-wide
 *  funnel exactly as it has always rendered.
 *
 *  There is deliberately NO "by number" view: a setter is assigned to a single
 *  number 1:1, so by-number would draw the identical funnel under a different
 *  heading. The by-number case that DOES carry information — a number nobody is
 *  assigned to — is folded into "By setter" as its own card, titled with the
 *  line rather than with an invented person. */
type FunnelView = "combined" | "setter";
const FUNNEL_VIEWS: { id: FunnelView; label: string }[] = [
  { id: "combined", label: "Combined" },
  { id: "setter",   label: "By setter" },
];

/** One grouped slice of the loaded rows — a setter, or an unassigned line.
 *  Never a fabricated person: an unattributed row keeps its number's identity. */
interface FunnelGroup {
  key: string;
  title: string;
  subtitle: string;
  unassigned: boolean;
  calls: SetterCall[];
}

/** Looks a KPI threshold up, and says whether it came from the stored settings
 *  blob or a built-in default. Passed down so a card never invents a target. */
type TargetLookup = (key: string) => { target: KpiTarget | null; isDefault: boolean };

const UNASSIGNED_FILTER = "__unassigned__";

/** The shortest range from which a MONTHLY per-rep funding pace may be
 *  extrapolated. The industry band is "4–8 funded a month"; scaling a single
 *  day up by thirty to meet it would manufacture a verdict out of one deal, so
 *  below this the comparison is withheld and the reason is printed. */
const PACE_MIN_DAYS = 14;

// ── Table chrome ─────────────────────────────────────────────────────────────
// One set of classes for every table on the page. DaisyUI's table-sm/table-xs
// packs cells so tightly that a number runs into the percentage beside it
// ("43056.9%"), so padding is set explicitly here instead. Numeric columns are
// right-aligned and tabular so digits line up in a column.
const TABLE_WRAP = "overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700";
const TABLE = "table w-full";
const THEAD = "bg-gray-100/60 dark:bg-gray-800/50";
const TH = "px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 whitespace-nowrap border-b border-gray-200 dark:border-gray-700";
const TH_NUM = `${TH} text-right`;
const TD = "px-3 py-2.5 text-sm text-gray-700 dark:text-gray-200";
const TD_NUM = `${TD} text-right tabular-nums whitespace-nowrap`;
const TBODY = "divide-y divide-gray-200 dark:divide-gray-700";
const TR = "hover:bg-gray-50 dark:hover:bg-gray-800/30 transition-colors";
/** The vertical rule that separates the two column GROUPS in the Setters table. */
const GROUP_EDGE = "border-l border-gray-200 dark:border-gray-700";

// ── Date helpers ─────────────────────────────────────────────────────────────
// Ranges are chosen in the MANAGER'S LOCAL DAY (a shift is a local-clock thing),
// then converted to UTC instants for the started_at filters, because started_at
// is timestamptz. dayStart/dayEnd therefore build local midnights and let
// toISOString do the conversion.
function localDayStart(offsetDays = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() - offsetDays);
  d.setHours(0, 0, 0, 0);
  return d;
}
function localDayEnd(offsetDays = 0): Date {
  const d = localDayStart(offsetDays);
  d.setDate(d.getDate() + 1);
  return d;
}
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** A yyyy-mm-dd from a <input type="date"> is a LOCAL calendar day, so it is
 * built as local midnight (not Date.parse, which would read it as UTC). */
function parseYmdLocal(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
}
/** True when an ISO instant falls inside the active range. Used for the deal
 *  columns, where three different timestamps are filtered from one query. */
function inRange(iso: string | null, from: Date, to: Date): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return t >= from.getTime() && t < to.getTime();
}

type RangeKey = "today" | "yesterday" | "7d" | "14d" | "30d" | "custom";
const RANGE_LABELS: Record<RangeKey, string> = {
  // "Pick dates", not "Custom": the button opens a month grid, and the label
  // should say what clicking it does. Owner, on hunting for last Tuesday in the
  // old two-date-box version: "it's too hard to go into custom."
  today: "Today", yesterday: "Yesterday", "7d": "Last 7 days",
  // The owner works in two-week windows — every analysis this week has been 14
  // days — and without this preset that meant opening Pick dates every time.
  "14d": "Last 14 days",
  "30d": "Last 30 days", custom: "Pick dates",
};
/** Ranges that are ONE day wide. A trend drawn over one of these is a single
 *  dot — true, but useless — so the Trends tab widens away from them. */
const SINGLE_DAY_RANGES: RangeKey[] = ["today", "yesterday"];
/** What Trends widens TO. */
const TRENDS_RANGE: RangeKey = "7d";

/** Stamped in US Eastern, and LABELLED as Eastern in the header, because the
 *  floor runs on an Eastern clock while the managers reading this do not all
 *  sit in it. The date-range pills stay on the reader's local day (see above) —
 *  the column tooltip carries the reader's own clock so the two are never
 *  silently conflated. */
function etStamp(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}
function localTimeTitle(iso: string | null): string {
  if (!iso) return "No start time reported by WAVV";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No start time reported by WAVV";
  return `Your local time: ${d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/** " from Aug 31–Sep 6", or " from Aug 31" when they fall on one day, or ""
 *  when the dates could not be read. The span only ever DESCRIBES the frozen
 *  calls — the counts decide whether the line renders at all — so an unreadable
 *  pair drops the phrase and keeps the number, rather than inventing a range. */
function stubDateSpan(oldest: string | null, newest: string | null): string {
  if (!oldest || !newest) return "";
  const o = new Date(oldest);
  const n = new Date(newest);
  if (Number.isNaN(o.getTime()) || Number.isNaN(n.getTime())) return "";
  const short = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const a = short(o);
  const b = short(n);
  return a === b ? ` from ${a}` : ` from ${a}–${b}`;
}

function sinceText(iso: string | null): string {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function hms(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

/** THE CONVERSATION BAR, in seconds — a defined concept in this system, not a
 *  number picked for this table.
 *
 *  `is_conversation` on deal_call_events (20260916j): a WAVV row counts as a
 *  real two-way conversation when it is outbound, ran >= 120s, and its outcome
 *  is not VOICEMAIL. `deals.spoke_at` (20260722) stamps on the same 120s bar,
 *  described there as "twice the contact bar" — contacted_at's looser 30s.
 *
 *  Used here to WEIGHT a duration, so the bold means "this call met the
 *  conversation bar" rather than "this looked long". If the bar moves, this
 *  moves with it — which is the point of naming it instead of typing a number. */
const CONVERSATION_SECONDS = 120;

/** A call's length for a READER: "25s", "13m 01s", "1h 02m".
 *
 *  hms() above is the spreadsheet form ("0:25", "13:01") and stays where it is
 *  used for totals and averages. This one exists because two Callback rows for
 *  the same merchant — 25 seconds at 11:23, thirteen minutes at 13:33 — read as
 *  duplicates when the only difference on screen is a timestamp. "0:25" vs
 *  "13:01" is a comparison; "25s" vs "13m 01s" is obvious at a glance, and
 *  obvious is the requirement here. */
function durationText(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function prettyPhone(p: string | null): string {
  if (!p) return "—";
  const d = p.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return p;
}

function usd(n: number): string {
  return `$${Math.round(n).toLocaleString()}`;
}

/** How a call's dialing side should be named: the assigned setter, else the
 *  number's admin label, else the number itself. Never a guess. */
function attributionName(r: { setter_name: string | null; caller_label: string | null; caller_id: string | null }): string {
  return r.setter_name ?? r.caller_label ?? (r.caller_id ? prettyPhone(r.caller_id) : "Unknown number");
}

// ── Honest metric rendering ──────────────────────────────────────────────────
// NULL means the mirror has no value for this metric. It renders as a dimmed
// dash — never 0, which would read as real activity ("this rep made zero calls")
// when it is actually absent data.
function Metric({ value, suffix = "", digits = 0 }: { value: number | null; suffix?: string; digits?: number }) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return <span className="text-gray-300 dark:text-gray-600" title="Not reported by the dialer for these calls">—</span>;
  }
  return <span>{value.toFixed(digits)}{suffix}</span>;
}

function Text({ value }: { value: string | null }) {
  if (!value) return <span className="text-gray-300 dark:text-gray-600" title="Not reported by the dialer">—</span>;
  return <span>{value}</span>;
}

// ── RAG (red / amber / green) ────────────────────────────────────────────────
// Thresholds live in platform_settings.ph_dialer_kpi_targets so the owner can
// tune them without a deploy. BAND SEMANTICS (one rule, every metric):
//   direction 'higher' → green when value >= green, else amber when >= amber, else red
//   direction 'lower'  → green when value <= green, else amber when <= amber, else red
// Both comparisons are INCLUSIVE of the named edge.
//
// A metric with no value, or with no stored/known threshold, is GREY ("no
// target"). Green must always mean a real number was measured against a real
// threshold — never a default that happens to be lenient.
interface KpiTarget {
  label: string;
  direction: "higher" | "lower";
  green: number;
  amber: number;
  unit?: string;
}
type Rag = "green" | "amber" | "red" | "none";

// Built-in fallbacks for the funnel-stage rates, which the HotProspector-era
// settings blob never had keys for. These are marked in the UI as defaults so a
// manager can tell a tuned threshold from a guessed one.
const DEFAULT_TARGETS: Record<string, KpiTarget> = {
  answer_rate_pct:       { label: "Answer rate",       direction: "higher", green: 35, amber: 20, unit: "%" },
  human_rate_pct:        { label: "Reached a human",   direction: "higher", green: 30, amber: 15, unit: "%" },
  conversation_rate_pct: { label: "Conversation rate", direction: "higher", green: 15, amber: 7,  unit: "%" },
  positive_rate_pct:     { label: "Positive rate",     direction: "higher", green: 25, amber: 15, unit: "%" },
};

function ragOf(value: number | null, t: KpiTarget | null): Rag {
  if (t === null || value === null || !Number.isFinite(value)) return "none";
  if (t.direction === "lower") {
    if (value <= t.green) return "green";
    if (value <= t.amber) return "amber";
    return "red";
  }
  if (value >= t.green) return "green";
  if (value >= t.amber) return "amber";
  return "red";
}

const RAG_TEXT: Record<Rag, string> = {
  green: "text-emerald-600 dark:text-emerald-400",
  amber: "text-amber-600 dark:text-amber-400",
  red:   "text-red-600 dark:text-red-400",
  none:  "text-gray-400 dark:text-gray-500",
};
const RAG_CHIP: Record<Rag, string> = {
  green: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
  amber: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30",
  red:   "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30",
  none:  "bg-gray-500/10 text-gray-500 dark:text-gray-400 border-gray-500/30",
};
const RAG_BAR: Record<Rag, string> = {
  green: "bg-emerald-500", amber: "bg-amber-500", red: "bg-red-500", none: "bg-gray-400",
};

/** A percentage with its RAG colour and a tooltip naming the threshold it was
 *  judged against — so a colour is never an unexplained opinion. */
function RagPct({ value, target, digits = 1 }: { value: number | null; target: KpiTarget | null; digits?: number }) {
  const rag = ragOf(value, target);
  if (value === null || !Number.isFinite(value)) return <Metric value={null} />;
  const title = target
    ? `Target: ${target.direction === "lower" ? "≤" : "≥"}${target.green}% green, ${target.direction === "lower" ? "≤" : "≥"}${target.amber}% amber`
    : "No threshold configured for this metric — not judged";
  return <span className={`font-semibold ${RAG_TEXT[rag]}`} title={title}>{value.toFixed(digits)}%</span>;
}

// ── Per-setter aggregate shape ───────────────────────────────────────────────
interface SetterRow {
  key: string;              // profiles.id, or `caller:<digits>` for an unassigned number
  name: string;
  attributed: boolean;      // false = a number with nobody assigned to it
  numbers: string[];        // caller_ids feeding this row
  dials: number;
  connects: number;
  /** GHL/LeadConnector share of `dials`, and the answered subset of `connects`
   *  that came from GHL. `human` and below are WAVV-only, so `scoredConnects` —
   *  not `connects` — is the denominator of this row's human rate. */
  ghlDials: number;
  scoredConnects: number;
  human: number;
  conversations: number;
  /** Conversations proved by an artifact rather than typed. Deliberately NOT in
   *  `conversations` — rendered beside it as "≈N derived". */
  conversationsDerived: number;
  positives: number;
  /** MERCHANTS the derivation would ADD to `positives`. Deliberately NOT in it. */
  positivesDerived: number;
  talkSeconds: number;
  connectedSeconds: number;
  activeDays: number;
  uniqueLeads: number;
  // Pipeline side — only meaningful for a real setter (deals join on profiles.id)
  appointments: number | null;
  /** Applications this setter SENT in range (deals.application_sent_by). */
  appsSent: number | null;
  /** How many of those carry a RECONSTRUCTED sender rather than a recorded one. */
  appsSentInferred: number | null;
  /** Of the applications they sent, how many came back SIGNED. null = the
   *  signature ledger was unreadable, which renders "—", never 0. */
  appsSigned: number | null;
  /** Sent applications whose signature state could not be established. */
  appsSignatureUnknown: number | null;
  funded: number | null;
  fundedAmount: number | null;
}

// ═════════════════════════════════════════════════════════════════════════════
// TALK TIME — is the floor TALKING, or just blasting voicemails?
// ═════════════════════════════════════════════════════════════════════════════
// The Setters scorecard ranks by DIALS, which is exactly the number that misleads
// here: a seat can triple everyone's dial count by hanging up on machines faster.
// This tab puts dials and real conversation time side by side.
//
// ── WHY THIS TAB IS BY LINE AND NOT BY PERSON ────────────────────────────────
// The rest of the page attributes a call to whoever the Numbers tab mapped its
// caller_id to. For COUNTING dials that map is the best available handle. For
// TALK TIME it is not good enough, because the two outbound numbers are dialed
// by MULTIPLE SEATS AT ONCE. That is measured, not suspected — three independent
// reads of wavv_calls agree:
//   • a sweep over started_at/ended_at peaks at 10 simultaneous calls on line 1
//     and 7 on line 2, where one WAVV seat power-dials about 4;
//   • 4,144 pairs of calls on one day literally overlap in time on the same line;
//   • 17 pairs of those overlaps are BOTH live human conversations — and one
//     person cannot hold two conversations at once.
// WAVV's call object carries no per-agent field at all (see the file header), so
// there is no second signal to fall back on. A per-person talk-time row would
// therefore be one person's NAME worn by the whole floor's traffic — invented,
// not measured. So every aggregate on this tab is BY LINE plus a floor total,
// and the mapped name appears only as a caveated secondary label.
//
// The one genuinely per-person signal in range is the setter's own check-in from
// time_entries, so that gets its own table and is deliberately NOT divided into
// line talk-minutes.
//
// ── WHAT COUNTS AS TALKING ───────────────────────────────────────────────────
// `seconds` on the mirror is the CONNECTED duration — ended_at minus answered_at,
// verified against the data (the two agree to the decimal), so it is 0/absent on
// a line nobody picked up. But a played voicemail is "connected" too, and on this
// floor most of the connected clock is exactly that. So TALK SECONDS = the
// seconds on calls reachedHuman() accepts, and nothing else. Seconds spent on an
// answering machine are counted separately as MACHINE TIME and shown next to it —
// not folded in, and not thrown away.
//
// NOTHING HERE IS INFERRED FROM AN EMPTY RESULT. A setter with no check-in has no
// clocked hours, which renders "—". The clock is not read at all unless the
// session can see the whole floor's entries (see loadTimeEntries).

/** One OUTBOUND LINE over the range. NOT a person — see the block above. */
interface TalkRow {
  key: string;                    // caller_id, or "unknown" for rows carrying none
  /** 1-based display index, assigned by dials descending: "Line 1", "Line 2". */
  lineNo: number;
  callerId: string | null;
  /** The admin's label for the line, else the formatted number. */
  lineLabel: string;
  /** Who the Numbers tab maps this line to. Shown ONLY as a caveated secondary
   *  label ("mapped: …"), never as the row's identity — the line is shared. */
  mappedName: string | null;
  mappedSetterId: string | null;
  dials: number;
  connects: number;
  humans: number;                 // reachedHuman()
  conversations: number;          // isConversation() — dispositioned as a talk
  /** Seconds on human-reached calls only. THE talk-time number. */
  talkSeconds: number;
  /** Seconds on answered calls that did NOT reach a human — machine time. */
  machineSeconds: number;
  activeDays: number;
  /** Distinct local (day, hour) buckets holding at least one dial. */
  activeHours: number;
  /** Longest run of minutes between two consecutive dials INSIDE one local day.
   *  null when no day in range holds two dials, so there is no gap to measure —
   *  that is unmeasurable, not a perfect zero-idle shift.
   *
   *  ON A SHARED LINE THIS IS A FLOOR SIGNAL: it says the whole line went quiet,
   *  which is a real operational fact, but it can never say WHO stopped dialing. */
  longestIdleGapMin: number | null;
  /** When the longest gap started/ended, for the tooltip. */
  idleGapFrom: string | null;
  idleGapTo: string | null;
  /** Most calls in flight at once on this line — the seat-count evidence, shown
   *  in the table so the sharing caveat carries its own proof. null when no row
   *  has both a start and an end to sweep. */
  peakConcurrent: number | null;
  /** Most LIVE CONVERSATIONS in flight at once. ≥2 is proof of multiple people:
   *  one person cannot talk to two merchants simultaneously. */
  peakConcurrentHuman: number | null;
}

/** The sentinel key for the whole-floor block on the heatmap. */
const FLOOR_KEY = "__floor__";

/** Most spans overlapping at any instant. Ends sort BEFORE starts at an equal
 *  timestamp, so a call that ends exactly as the next begins is not an overlap. */
function peakConcurrency(spans: { s: number; e: number }[]): number | null {
  if (spans.length === 0) return null;
  const ev: { t: number; d: number }[] = [];
  for (const sp of spans) { ev.push({ t: sp.s, d: 1 }); ev.push({ t: sp.e, d: -1 }); }
  ev.sort((a, b) => a.t - b.t || a.d - b.d);
  let cur = 0, mx = 0;
  for (const e of ev) { cur += e.d; if (cur > mx) mx = cur; }
  return mx;
}

/** One local day of one setter's dial clock, bucketed by local hour. */
interface TalkGridDay {
  day: string;                    // yyyy-mm-dd, local
  dials: number[];                // length 24
  talkSeconds: number[];          // length 24
}

/** public.time_entries — the worker's own check-in. `hours` is CLAIMED; clock_in
 *  / clock_out is the real span when the worker used the clock. */
interface TimeEntryRow {
  user_id: string;
  work_date: string;
  hours: number | string | null;
  clock_in: string | null;
  clock_out: string | null;
  break_minutes: number | string | null;
}

/** Minutes on the clock for one logged day, and whether that came from a real
 *  clock-in/out span or from the hours the worker typed. The distinction is
 *  surfaced, because a claimed 8 hours is a different kind of fact. */
function entryMinutes(e: TimeEntryRow): { minutes: number; fromClock: boolean } {
  if (e.clock_in && e.clock_out) {
    const span = (new Date(e.clock_out).getTime() - new Date(e.clock_in).getTime()) / 60000;
    if (Number.isFinite(span) && span > 0) {
      const brk = Number(e.break_minutes ?? 0);
      return { minutes: Math.max(0, span - (Number.isFinite(brk) ? brk : 0)), fromClock: true };
    }
  }
  const h = Number(e.hours ?? 0);
  return { minutes: Number.isFinite(h) ? h * 60 : 0, fromClock: false };
}

/** What one setter's shift looked like against the clock. Every field is
 *  nullable on purpose — a missing check-in must never render as 0% occupancy. */
interface Occupancy {
  clockedMinutes: number;
  daysLogged: number;
  /** False when at least one of those days was a typed hours claim, not a clock span. */
  allFromClock: boolean;
}

const TALK_DEF =
  "Talk time = seconds on calls that reached a LIVE PERSON. A played voicemail is a connection, not a conversation, so its seconds are counted as machine time instead — never as talking.";

type TalkMetric = "dials" | "talk";

// ── Heatmap shading ──────────────────────────────────────────────────────────
// One emerald ramp, square-rooted so a light hour is still visible next to a
// heavy one, drawn as inline rgba because the intensity is per-cell. An hour
// with zero activity gets NO fill — it reads as the empty track, so "quiet at
// 11" is visible as a hole rather than as a very faint green.
function heatFill(value: number, max: number): string | undefined {
  if (value <= 0 || max <= 0) return undefined;
  // Clamped: the whole-floor block is the SUM of the line blocks and routinely
  // runs past the per-line peak that sets the scale, so it saturates rather than
  // running off the end of the ramp into an invalid alpha.
  const a = 0.14 + 0.76 * Math.min(1, Math.sqrt(value / max));
  return `rgba(16, 185, 129, ${a.toFixed(3)})`;
}

function hourLabel(h: number): string {
  if (h === 0) return "12a";
  if (h === 12) return "12p";
  return h < 12 ? `${h}a` : `${h - 12}p`;
}

type TabId = "funnel" | "attribution" | "setters" | "talk_time" | "live_transfers" | "realtime" | "assignments" | "dial_ceiling" | "dispositions" | "review" | "trends" | "log" | "numbers" | "operations" | "audit";
const TABS: { id: TabId; label: string; icon: typeof PhoneIcon; adminOnly?: boolean; superOnly?: boolean }[] = [
  { id: "funnel",         label: "Funnel",         icon: FunnelIcon },
  // WHERE THE WORK CAME FROM. Sits immediately right of Funnel because it
  // answers the question the funnel raises and cannot answer itself: these
  // 1,130 dials came from WHERE, and which of those origins actually converts.
  // Two dimensions on one table — lead ORIGIN (UCC / Aged / Synergy live
  // transfer / real-time / self-sourced) and the DIALER that placed the call
  // (WAVV vs a GHL click-to-call), which the owner named together and which are
  // different questions.
  { id: "attribution",    label: "Attribution",    icon: MapPinIcon },
  // Right of Funnel (owner-specified): the setter's single-merchant working
  // surface — opens ONE merchant into the ops console (deep-linked from a contact
  // link, or searched by business / name / phone / email). Renders outside the
  // WAVV gate — it reads `deals`, not the dialer sync.
  { id: "operations",     label: "Operations",     icon: PhoneArrowUpRightIcon },
  { id: "setters",        label: "Setters",        icon: UserGroupIcon },
  // Sits next to Setters because it answers the follow-up question that table
  // raises: the scorecard says who DIALS most, this one says who TALKS most.
  { id: "talk_time",      label: "Talk Time",      icon: ClockIcon },
  { id: "dispositions",   label: "Dispositions",   icon: ChartBarIcon },
  // Immediately after Dispositions because it is that tab's exception list: the
  // calls that were real talks and came back with no honest outcome.
  { id: "review",         label: "Disposition Review", icon: ExclamationTriangleIcon },
  { id: "trends",         label: "Trends",         icon: ArrowTrendingUpIcon },
  { id: "log",            label: "Call log",       icon: ChatBubbleLeftRightIcon },
  // The two DEALS-based tabs sit after the WAVV tabs — they answer a different
  // question (lead-source cohorts), so they read as a separate block.
  { id: "live_transfers", label: "Live Transfers", icon: ArrowsRightLeftIcon },
  { id: "realtime",       label: "Real-Time",      icon: BoltIcon },
  // Sits right after the two lead-source tabs because it is the working end of
  // them: those two say how a COHORT converted, this one hands the setter the
  // individual merchants and the buttons to move them.
  { id: "assignments",    label: "Assignments",    icon: ClipboardDocumentListIcon },
  // Immediately right of Assignments: it answers the OTHER half of "how is this
  // setter doing". The scorecard tabs count dials; this one asks how much of the
  // shift produced them (occupancy) and how much of the "talking" is real.
  { id: "dial_ceiling",   label: "Dial Ceiling",   icon: ScaleIcon },
  { id: "numbers",        label: "Numbers",        icon: HashtagIcon, adminOnly: true },
  // End-of-day call-quality audit (transcript-classified) — OWNER ONLY. Setters
  // and admins never see this tab; the data behind it is super_admin-RLS'd too.
  { id: "audit",          label: "Call Audit",     icon: ShieldCheckIcon, superOnly: true },
];

/** The two DEALS-based tabs. They read a different table from every other tab,
 *  so they render outside the WAVV load gate and skip the WAVV banners. */
const SOURCE_TAB_IDS = ["live_transfers", "realtime"] as const;
function isSourceTab(t: TabId): t is "live_transfers" | "realtime" {
  return (SOURCE_TAB_IDS as readonly string[]).includes(t);
}

export default function SetterPerformancePage() {
  const { isAdmin, isSuperAdmin, effectiveUserId } = useUserProfile();
  const canManageNumbers = isAdmin || isSuperAdmin;

  const [tab, setTab] = useState<TabId>("funnel");
  // A setter contact link (?deal / ?contact / ?phone / legacy ?x=) or an explicit
  // ?tab=operations must land on the Operations console, not the Funnel default.
  // Runs once on mount — usePlaybookContact (inside SetterOpsTab) then parses and
  // strips those same params, so this reads them before they're gone.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (
      sp.get("tab") === "operations" ||
      sp.has("deal") ||
      sp.has("contact") ||
      sp.has("phone") ||
      sp.has("x")
    ) {
      setTab("operations");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Sub-toggle INSIDE the Funnel panel — not a page tab. Combined is default. */
  const [funnelView, setFunnelView] = useState<FunnelView>("combined");
  /** Scroll target for the funnel's clickable "Positive dispositions" count. */
  const positivesRef = useRef<HTMLDivElement | null>(null);
  const [positivesHighlight, setPositivesHighlight] = useState(false);
  /** Scroll target for the funnel's clickable "Applications" count. */
  const applicationsRef = useRef<HTMLDivElement | null>(null);
  const [applicationsHighlight, setApplicationsHighlight] = useState(false);
  // Opens on TODAY: this page is read as a shift monitor — "how is the floor
  // doing right now" — so the first paint must be today's dials, not a 7-day
  // blend that hides a dead morning.
  const [rangeKey, setRangeKey] = useState<RangeKey>("today");
  const [customFrom, setCustomFrom] = useState<string>(ymd(localDayStart(6)));
  const [customTo, setCustomTo] = useState<string>(ymd(localDayStart(0)));
  /** Set the moment the manager picks a range themselves. Once set, the Trends
   *  auto-widen below never fires again for the session — an explicit choice is
   *  never overridden, and never silently undone. */
  const [rangePinned, setRangePinned] = useState(false);
  /** Whether the month grid is showing. Opened by the "Pick dates" button. */
  const [calOpen, setCalOpen] = useState(false);
  /** The single-day range Trends widened away from, held so leaving Trends can
   *  put it back. Null means "we did not touch the range". */
  const [widenedFrom, setWidenedFrom] = useState<RangeKey | null>(null);

  const [aggRows, setAggRows] = useState<SetterCall[]>([]);
  const [aggregateTruncated, setAggregateTruncated] = useState(false);
  /** Dials in range that belong to a KNOWN non-setter (public.dial_metric_exclusions
   *  — tech support, admins, test lines). They are filtered out of every number on
   *  this page, and then SAID OUT LOUD below, because a dial that leaves the count
   *  without explanation is indistinguishable from a sync gap. null = unreadable. */
  const [excludedDials, setExcludedDials] = useState<{ person: string; reason: string }[] | null>([]);
  // The server's exact call count for the active range — the ground truth the
  // folded row set is checked against.
  const [rangeTotal, setRangeTotal] = useState<number | null>(null);
  const [totalRowsEver, setTotalRowsEver] = useState<number | null>(null);
  const [syncState, setSyncState] = useState<SyncState | null>(null);
  /** Calls still carrying the stub signature — written while the line was ringing
   *  and never finalised (20260918f). `unrecoverable` are the ones we have ASKED
   *  WAVV about and which WAVV cannot finalise either; the rest are still
   *  questions. null means the count itself could not be read, which renders as
   *  nothing rather than as a reassuring zero.
   *  `oldest`/`newest` date the span for the quiet variant below; they are
   *  decoration, so a failed read drops the phrase rather than the banner — the
   *  COUNTS decide what is shown, never the dates. */
  const [stubs, setStubs] = useState<
    { total: number; unrecoverable: number; oldest: string | null; newest: string | null } | null
  >(null);
  const [dealRows, setDealRows] = useState<DealRow[] | null>(null);
  /** Application send + signature state per DEAL for the applications sent in
   *  range. null = UNREADABLE, which renders "—", never "nobody signed". */
  const [appStatus, setAppStatus] = useState<Map<string, DealApplicationStatus> | null>(new Map());
  /** Has loadDeals FINISHED writing appStatus this range? The map's own value
   *  cannot say: an empty Map is both "not started" and "read fine, nothing to
   *  report", and the phantom cross-check below must not cry "not checked"
   *  during the load it is waiting for. */
  const [appStatusLoaded, setAppStatusLoaded] = useState(false);
  const [dealsError, setDealsError] = useState<string | null>(null);
  // Productive contacts (the pipeline-side positive). null = UNREADABLE, which
  // renders as an error — never as "this setter produced nothing".
  const [productiveDeals, setProductiveDeals] = useState<ProductiveDeal[] | null>(null);
  /** In-range application pushes grouped by the AUTHOR who sent them (distinct
   *  deals + Σ ask) — the digest's apps columns. null = unreadable (falls back). */
  const [appsByAuthor, setAppsByAuthor] = useState<Map<string, { apps: number; askTotal: number }> | null>(null);
  const [productiveError, setProductiveError] = useState<string | null>(null);
  const [productiveLoading, setProductiveLoading] = useState(true);
  const [productiveTruncated, setProductiveTruncated] = useState(false);
  /** profiles.id → name, for every setter on EITHER side of the union (dials or
   *  pipeline). Resolved via staff_directory, the staff-readable source. */
  const [staffNames, setStaffNames] = useState<Record<string, string>>({});
  // Disposition Review: the pipeline state of the contacts behind the flagged
  // calls, keyed by ghl_contact_id. null = not read yet / unreadable.
  const [reviewDeals, setReviewDeals] = useState<Record<string, ProductiveDeal> | null>(null);
  const [reviewDealsError, setReviewDealsError] = useState<string | null>(null);
  const [reviewDealsLoading, setReviewDealsLoading] = useState(false);
  // Positive dispositions: the merchants behind those calls, read by contact id
  // and NOT bounded by the range (see the block above the fetch). [] = read and
  // empty; null = never read / unreadable, which renders "—" like any unknown.
  const [positiveDeals, setPositiveDeals] = useState<ProductiveDeal[] | null>(null);
  const [positiveDealsError, setPositiveDealsError] = useState<string | null>(null);
  // Synergy lead cohorts (Live Transfers / Real-Time tabs). null = UNREADABLE,
  // which renders as an error, never as an empty cohort.
  const [sourceDeals, setSourceDeals] = useState<SourceDeal[] | null>(null);
  const [sourceDealsError, setSourceDealsError] = useState<string | null>(null);
  const [sourceDealsLoading, setSourceDealsLoading] = useState(true);
  /** The cohort query hit its row cap — REPORTED, never silently absorbed. */
  const [sourceDealsTruncated, setSourceDealsTruncated] = useState(false);
  /** The two facts the Signed and Submitted rungs are made of. Each is null
   *  until read and stays null when the read FAILS, which is what makes those
   *  rungs draw "—" instead of a fabricated zero. */
  const [sourceFacts, setSourceFacts] = useState<PipeFacts>(NO_PIPE_FACTS);
  const [sourceFactsError, setSourceFactsError] = useState<string | null>(null);
  /** profiles.id → display name, for deals.assigned_closer_id. Only super admins
   *  can read public.profiles, so this map can legitimately come back empty for
   *  a closer/employee session — the UI says so instead of inventing names. */
  const [closerNames, setCloserNames] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<Record<string, KpiTarget> | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Talk Time tab: which metric the activity heatmap shades by, and the shift
  // clock behind occupancy. `timeEntries` null = NOT READ (see loadTimeEntries),
  // which is a different fact from an empty array (read fine, nobody logged).
  const [talkMetric, setTalkMetric] = useState<TalkMetric>("talk");
  const [timeEntries, setTimeEntries] = useState<TimeEntryRow[] | null>(null);
  const [timeEntriesError, setTimeEntriesError] = useState<string | null>(null);
  /** profiles.id → display name for whoever logged a check-in in the range. */
  const [clockedNames, setClockedNames] = useState<Record<string, string>>({});

  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "dials", desc: true });

  // Call log (its own paged query — the aggregate slice is not reused, so the log
  // stays correct even when the aggregate pass hits its row cap).
  const [logRows, setLogRows] = useState<SetterCall[]>([]);
  const [logCount, setLogCount] = useState<number | null>(null);
  const [logPage, setLogPage] = useState(0);
  const [logLoading, setLogLoading] = useState(false);
  const [filterSetter, setFilterSetter] = useState<string>("all");
  const [filterNumber, setFilterNumber] = useState<string>("all");
  const [filterDisposition, setFilterDisposition] = useState<string>("all");
  const [filterMinSeconds, setFilterMinSeconds] = useState<string>("");
  const [filterOutcome, setFilterOutcome] = useState<string>("all");
  const [filterContact, setFilterContact] = useState<"all" | "human" | "machine">("all");
  /** The drill-down the owner asked for: "see what was called from WAVV and what
   *  was called from GHL". Applied server-side on the union view's own `source`,
   *  so the filtered COUNT and the paging stay exact. */
  const [filterSource, setFilterSource] = useState<"all" | DialSource>("all");
  /** "Reached a human" / "voicemail" are WAVV-only questions, so under GHL-only
   *  the contact filter is not applied at all rather than silently returning an
   *  empty page. Everything downstream — query, filter count, the clear button —
   *  reads THIS, never filterContact directly. */
  const contactFilterApplies = filterSource !== "ghl";
  const effectiveContact = contactFilterApplies ? filterContact : "all";
  const [filterRecording, setFilterRecording] = useState<"all" | "yes" | "no">("all");
  /** What the user is typing, and what has actually been sent. Debounced so a
   *  10-character name is one server round trip, not ten. */
  const [logSearch, setLogSearch] = useState<string>("");
  const [logSearchApplied, setLogSearchApplied] = useState<string>("");

  // Numbers tab (admin control surface for attribution).
  const [numberRows, setNumberRows] = useState<NumberRow[] | null>(null);
  const [setterOptions, setSetterOptions] = useState<SetterOption[]>([]);
  const [numbersError, setNumbersError] = useState<string | null>(null);
  const [savingNumber, setSavingNumber] = useState<string | null>(null);
  const [numberDrafts, setNumberDrafts] = useState<Record<string, { setter_id: string; label: string }>>({});
  const [numberSaved, setNumberSaved] = useState<string | null>(null);

  // Per-row on-demand media. Signed recording URLs live in component state ONLY —
  // they expire in ~72h, so persisting one would rot into a link that looks valid.
  const [media, setMedia] = useState<Record<string, {
    loadingRec?: boolean; url?: string | null; recError?: string | null;
    open?: boolean; loadingTx?: boolean; transcript?: string | null; summary?: string | null; txError?: string | null;
  }>>({});

  // ── The active range as UTC instants ──────────────────────────────────────
  const range = useMemo(() => {
    switch (rangeKey) {
      case "today":     return { from: localDayStart(0), to: localDayEnd(0) };
      case "yesterday": return { from: localDayStart(1), to: localDayEnd(1) };
      case "7d":        return { from: localDayStart(6), to: localDayEnd(0) };
      case "14d":       return { from: localDayStart(13), to: localDayEnd(0) };
      case "30d":       return { from: localDayStart(29), to: localDayEnd(0) };
      case "custom": {
        const from = parseYmdLocal(customFrom);
        const to = parseYmdLocal(customTo);
        to.setDate(to.getDate() + 1); // inclusive of the chosen end day
        return { from, to };
      }
    }
  }, [rangeKey, customFrom, customTo]);

  /** What the range is CALLED in prose, which is not what its button says.
   *  The button reads "Pick dates" because that is what clicking it does; a
   *  sentence like "shop values over Pick dates" is nonsense. So a picked span
   *  names itself — "Tue, Sep 8" or "Sep 8 – Sep 14" — which is more use than
   *  "Custom" ever was, and carries the weekday a manager is usually after. */
  const rangeLabelText = useMemo(() => {
    if (rangeKey !== "custom") return RANGE_LABELS[rangeKey];
    const f = parseYmdLocal(customFrom);
    const t = parseYmdLocal(customTo);
    const short = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return customFrom === customTo
      ? f.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
      : `${short(f)} – ${short(t)}`;
  }, [rangeKey, customFrom, customTo]);

  // ── Trends needs more than one day to BE a trend ──────────────────────────
  // Every other tab is a shift monitor ("how is the floor doing right now"), so
  // Today is the right default for them and stays. Trends is the one tab whose
  // whole job is the shape over time, and Today renders it as a single point.
  // So: opening Trends from an untouched single-day range widens to Last 7 days
  // and leaving Trends puts the old range back — Funnel/Setters still open on
  // Today. Any explicit pill click pins the range and retires this for good.
  useEffect(() => {
    if (rangePinned) return;
    if (tab === "trends") {
      if (widenedFrom === null && SINGLE_DAY_RANGES.includes(rangeKey)) {
        setWidenedFrom(rangeKey);
        setRangeKey(TRENDS_RANGE);
      }
    } else if (widenedFrom !== null) {
      setRangeKey(widenedFrom);
      setWidenedFrom(null);
    }
  }, [tab, rangeKey, rangePinned, widenedFrom]);

  /** True while the chart is showing a window the manager did not ask for. It
   *  is labelled on the card rather than applied invisibly. */
  const trendAutoWidened = widenedFrom !== null;

  const fromIso = range.from.toISOString();
  const toIso = range.to.toISOString();

  // ── Load: sync state + targets + total-ever count + the range slice ───────
  // `to` is the EXCLUSIVE next local midnight, so the bound is .lt — .lte would
  // pull the first instant of the following day into the range.
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [stateRes, targetRes, countRes, rangeCountRes, stubRes, stubBadRes, stubOldRes, stubNewRes] = await Promise.all([
        supabase.from("platform_settings").select("value").eq("key", "wavv_sync").maybeSingle(),
        supabase.from("platform_settings").select("value").eq("key", "ph_dialer_kpi_targets").maybeSingle(),
        supabase.from(CALLS_VIEW).select("wavv_call_id", { count: "exact", head: true }),
        // The range's TRUE dial count, aggregated server-side and never subject
        // to max-rows. This is the yardstick the paged pull below is measured
        // against, so "did we get everything" is answered by comparing two
        // numbers rather than by trusting however many rows happened to arrive.
        supabase.from(CALLS_VIEW)
          .select("wavv_call_id", { count: "exact", head: true })
          .gte("started_at", fromIso)
          .lt("started_at", toIso),
        // Stub health. NOT range-scoped: a call frozen three weeks ago is still
        // a wrong row on somebody's scorecard today, and scoping it to the
        // picker would hide it behind a date choice.
        supabase.from("v_wavv_unfinalized_calls").select("wavv_call_id", { count: "exact", head: true }),
        supabase.from("v_wavv_unfinalized_calls").select("wavv_call_id", { count: "exact", head: true })
          .not("refetch_state", "is", null),
        // The span they cover, read from the view like everything else — never
        // typed in. A fifth stub tomorrow moves these on its own.
        supabase.from("v_wavv_unfinalized_calls").select("started_at")
          .order("started_at", { ascending: true }).limit(1).maybeSingle(),
        supabase.from("v_wavv_unfinalized_calls").select("started_at")
          .order("started_at", { ascending: false }).limit(1).maybeSingle(),
      ]);

      if (stateRes.error) throw new Error(stateRes.error.message);
      if (countRes.error) throw new Error(countRes.error.message);
      if (rangeCountRes.error) throw new Error(rangeCountRes.error.message);

      setSyncState((stateRes.data?.value ?? null) as SyncState | null);
      // A failed count stays NULL — the banner then says nothing at all, rather
      // than "0 frozen calls", which is the reassuring-zero this whole page
      // exists to refuse.
      setStubs(
        stubRes.error || stubBadRes.error
          ? null
          : {
              total: stubRes.count ?? 0,
              unrecoverable: stubBadRes.count ?? 0,
              oldest: stubOldRes.error ? null : (stubOldRes.data?.started_at ?? null),
              newest: stubNewRes.error ? null : (stubNewRes.data?.started_at ?? null),
            },
      );
      // A failed/absent targets read leaves targets null — every RAG then reads
      // "no target" (grey), which is the honest state, not a silent all-green.
      setTargets(targetRes.error ? null : ((targetRes.data?.value ?? null) as Record<string, KpiTarget> | null));
      setTotalRowsEver(countRes.count ?? 0);
      const rangeTotal = rangeCountRes.count ?? 0;

      // Page the slice. The server already told us how many rows there are, so
      // the exact page count is known up front and every page is fetched in ONE
      // parallel burst — a 30-day range is 13 pages, which would be 13 sequential
      // round trips otherwise, and firing them together also keeps the pages as
      // close to a single snapshot as the client can get.
      //
      // started_at alone is NOT a total order — two calls can share an instant,
      // and offset paging over a non-deterministic sort can repeat one row and
      // drop another across a page seam. wavv_call_id breaks every tie and pins
      // the order; it is unique in the view, so the de-dupe below is belt-and-
      // braces against a row landing mid-flight and shifting the offsets.
      const wanted = Math.min(rangeTotal, AGG_ROW_CAP);
      const pageCount = Math.ceil(wanted / AGG_PAGE_SIZE);
      const pageResults = await Promise.all(
        Array.from({ length: pageCount }, (_, i) => supabase.from(CALLS_VIEW)
          .select(CALL_COLS)
          .gte("started_at", fromIso)
          .lt("started_at", toIso)
          .order("started_at", { ascending: false })
          .order("wavv_call_id", { ascending: false })
          .range(i * AGG_PAGE_SIZE, Math.min((i + 1) * AGG_PAGE_SIZE, wanted) - 1)),
      );

      const seen = new Set<string>();
      const rows: SetterCall[] = [];
      for (const pageRes of pageResults) {
        // One failed page makes the whole fold wrong, so it fails the load
        // rather than quietly shrinking the funnel.
        if (pageRes.error) throw new Error(pageRes.error.message);
        for (const r of (pageRes.data ?? []) as SetterCall[]) {
          if (seen.has(r.wavv_call_id)) continue;
          seen.add(r.wavv_call_id);
          rows.push(r);
        }
      }

      setAggRows(rows);
      setRangeTotal(rangeTotal);
      // Truncated now means ONE thing: the range genuinely exceeds the ceiling
      // we chose to stop at. It is decided by the server's own count, so it can
      // no longer be fooled by — nor silently hide — a max-rows cut.
      setAggregateTruncated(rangeTotal > AGG_ROW_CAP);

      // Who was left out, and why. Read AFTER the slice so a failure here can
      // never blank the page — but it does set null, which renders as "couldn't
      // check", not as "nobody was excluded".
      const exRes = await supabase
        .from("v_setter_dial_calls_excluded")
        .select("excluded_person,excluded_reason")
        .gte("started_at", fromIso)
        .lt("started_at", toIso)
        .limit(1000);
      setExcludedDials(
        exRes.error
          ? null
          : (exRes.data ?? []).map((r) => ({
              person: (r as { excluded_person: string | null }).excluded_person ?? "Unknown",
              reason: (r as { excluded_reason: string | null }).excluded_reason ?? "",
            })),
      );
    } catch (e) {
      // A failed read is UNREADABLE, not an empty floor — blank the slice and
      // show the error rather than letting stale rows imply fresh truth.
      setAggRows([]);
      setLoadError(e instanceof Error ? e.message : "Failed to load WAVV calls");
    }
    setLoading(false);
  }, [fromIso, toIso]);

  useEffect(() => { void load(); }, [load]);

  // ── Pipeline outcomes from deals (the right-hand half of the Setters tab) ──
  // Three different timestamps are in play, so one OR'd query pulls anything
  // that touched the range on ANY of them and the per-metric range test is done
  // in the fold below.
  // ⚠ A DOWNSTREAM CONSUMER DEPENDS ON THIS QUERY'S SHAPE.
  //
  // The `application_sent_at` branch of the OR-filter below is what puts every
  // in-range application into `dealRows`, which is what `appStatus` is fetched
  // for, which is the CANONICAL born_at_application_sent that
  // `phantomMirrorCheck` cross-checks src/lib/phantomApplicationSend.ts against
  // (see the tripwire memo further down). Drop that branch — trimming a slow
  // query, narrowing a scope — and the overlap goes to zero, the cross-check has
  // nothing to compare, and the only guard on a duplicated rule is disarmed.
  //
  // It will SAY so rather than dying quietly: PhantomCheck.unchecked separates
  // "looked and found nothing" from "had nothing to look at", and the panel
  // prints the second one. Do not remove that either. If this query must change,
  // move the canonical flag onto a read the funnel actually depends on.
  const loadDeals = useCallback(async () => {
    setDealsError(null);
    setAppStatusLoaded(false);
    try {
      const { data, error } = await supabase
        .from("deals")
        .select("id,customer_id,assigned_closer_id,application_sent_by,application_sent_attribution,appointment_at,application_sent_at,funded_at,amount_funded,status")
        .or(
          `and(appointment_at.gte.${fromIso},appointment_at.lt.${toIso}),` +
          `and(application_sent_at.gte.${fromIso},application_sent_at.lt.${toIso}),` +
          `and(funded_at.gte.${fromIso},funded_at.lt.${toIso})`,
        )
        .limit(5000);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as DealRow[];
      setDealRows(rows);

      // ── DID THOSE APPLICATIONS COME BACK SIGNED, AND WERE THEY REALLY SENT? ──
      // One RPC (deal_application_status) rather than this page reading the
      // completion ledger itself: it applies the SQL doc-name rule, returns the
      // three-state signature so an unread merchant is 'unchecked' rather than
      // "didn't sign", and flags a PHANTOM send — a stage the VibeReach mirror
      // stamped at deal creation, which must not be credited to any setter.
      // Scoped to the deals whose application went out in range, a bounded
      // handful, not the whole 5,000-row pull. A FAILED read sets the map to
      // null, which renders the Signed column as "—" for everyone rather than
      // accusing every setter of sending applications nobody signed.
      const sentDealIds = rows.filter((d) => d.application_sent_at).map((d) => d.id);
      if (sentDealIds.length === 0) {
        setAppStatus(new Map());
      } else {
        const { data: st, error: stErr } = await supabase.rpc("deal_application_status", {
          p_deal_ids: sentDealIds,
        });
        setAppStatus(
          stErr
            ? null
            : new Map(
                ((st ?? []) as unknown as DealApplicationStatus[]).map((r) => [r.deal_id, r]),
              ),
        );
      }
    } catch (e) {
      // null (not []) so the pipeline columns render "—", never a fabricated 0.
      setDealRows(null);
      setAppStatus(null);
      setDealsError(e instanceof Error ? e.message : "Failed to read deals");
    }
    // Settled either way — the cross-check may now judge what it has.
    setAppStatusLoaded(true);
  }, [fromIso, toIso]);

  useEffect(() => { void loadDeals(); }, [loadDeals]);

  // ── Productive contacts (see the PRODUCTIVE CONTACTS block up top) ─────────
  // A SEPARATE query from loadDeals() on purpose, even though the two overlap.
  // loadDeals feeds the Setters tab's three pipeline columns and is scoped the
  // way that table has always been scoped (assigned_closer_id only, three
  // timestamps). This one is the honest "did real work happen" read: SIX
  // timestamps, coalesce(assigned_closer_id, created_by), and NO lead_source
  // filter so the setters' `ucc_list` book is included. Bending either query
  // into the other's shape would silently change a number somebody already
  // reads, which is precisely what must not happen here.
  const loadProductiveDeals = useCallback(async () => {
    setProductiveLoading(true);
    setProductiveError(null);
    try {
      const { data, error } = await supabase
        .from("deals")
        .select(PRODUCTIVE_DEAL_COLS)
        .or(
          `and(contacted_at.gte.${fromIso},contacted_at.lt.${toIso}),` +
          `and(qualified_at.gte.${fromIso},qualified_at.lt.${toIso}),` +
          `and(application_sent_at.gte.${fromIso},application_sent_at.lt.${toIso}),` +
          `and(appointment_at.gte.${fromIso},appointment_at.lt.${toIso}),` +
          `and(appointment_promised_at.gte.${fromIso},appointment_promised_at.lt.${toIso}),` +
          `and(funded_at.gte.${fromIso},funded_at.lt.${toIso})`,
        )
        .limit(PRODUCTIVE_DEAL_CAP);
      if (error) throw new Error(error.message);
      // `as unknown as` because the generated types model a to-one embed as an
      // array; PostgREST returns the single object (same cast MoneyInPlay uses).
      const rows = (data ?? []) as unknown as ProductiveDeal[];
      setProductiveDeals(rows);
      setProductiveTruncated(rows.length >= PRODUCTIVE_DEAL_CAP);
      // ── Apps BY AUTHOR (who actually pushed the send) for the digest. The
      // pipeline rungs stay assigned-book; the "what happened" digest must credit
      // the person who did the work (Coloso 9/2: Kristine sent, Carlos was
      // assigned — the digest showed Carlos). Blocked sends excluded. ──
      try {
        // ⚠ The catch below already does the right thing — setAppsByAuthor(null)
        // falls the digest back to the assigned book. It was just never reached:
        // supabase-js RETURNS errors instead of throwing, so a failed read gave
        // `pushes = null`, `?? []` made it an empty list, and the digest
        // published "0 apps" against every setter who had in fact sent some.
        // An empty author map is an accusation; the null is the honest answer.
        const { data: pushes, error: pushesError } = await supabase
          .from("activity_log")
          .select("entity_id, logged_by, content")
          .eq("entity_type", "deal")
          .eq("subject", "application:pushed-to-ghl")
          .not("content", "ilike", "BLOCKED%")
          .gte("created_at", fromIso)
          .lt("created_at", toIso)
          .limit(1000);
        if (pushesError) throw new Error(pushesError.message);
        const byAuthor = new Map<string, Set<string>>();
        for (const p of (pushes ?? []) as { entity_id: string; logged_by: string | null }[]) {
          if (!p.logged_by) continue;
          const set = byAuthor.get(p.logged_by) ?? new Set<string>();
          set.add(p.entity_id);
          byAuthor.set(p.logged_by, set);
        }
        const allDealIds = [...new Set([...byAuthor.values()].flatMap((s) => [...s]))];
        const askByDeal = new Map<string, number>();
        if (allDealIds.length > 0) {
          // Same again: a failed read here would leave every ask at 0, so the
          // digest would credit a setter with the apps and none of the dollars.
          const { data: askRows, error: askError } = await supabase
            .from("deals").select("id, amount_requested").in("id", allDealIds);
          if (askError) throw new Error(askError.message);
          for (const d of (askRows ?? []) as { id: string; amount_requested: number | null }[]) {
            askByDeal.set(d.id, Number(d.amount_requested ?? 0) || 0);
          }
        }
        const out = new Map<string, { apps: number; askTotal: number }>();
        for (const [author, dealSet] of byAuthor) {
          let ask = 0;
          for (const id of dealSet) ask += askByDeal.get(id) ?? 0;
          out.set(author, { apps: dealSet.size, askTotal: ask });
        }
        setAppsByAuthor(out);
      } catch {
        setAppsByAuthor(null); // unreadable ≠ zero — the digest falls back to assigned-book
      }
    } catch (e) {
      // null, not [] — unreadable is not "nobody produced anything".
      setProductiveDeals(null);
      setProductiveTruncated(false);
      setProductiveError(e instanceof Error ? e.message : "Failed to read productive contacts");
    }
    setProductiveLoading(false);
  }, [fromIso, toIso]);

  useEffect(() => { void loadProductiveDeals(); }, [loadProductiveDeals]);

  // ── Shift clock, for occupancy on the Talk Time tab ───────────────────────
  // RLS on public.time_entries is "your own row, or super admin". A plain admin
  // therefore reads NOTHING for anyone else — and PostgREST returns that as an
  // empty 200, not an error, so the query would silently answer "nobody clocked
  // in today" when the truth is "you cannot see it". The read is therefore not
  // attempted at all below super admin, and the panel says which of the two it
  // is looking at.
  //
  // work_date is a plain DATE (the worker's own calendar day), so it is bounded
  // by the range's local calendar days, not by the UTC instants the call
  // timestamps use.
  const clockFromDay = ymd(range.from);
  const clockToDay = ymd(new Date(range.to.getTime() - 1));
  const loadTimeEntries = useCallback(async () => {
    if (!isSuperAdmin) {
      setTimeEntries(null);
      setTimeEntriesError(null);
      return;
    }
    setTimeEntriesError(null);
    try {
      const { data, error } = await supabase
        .from("time_entries")
        .select("user_id,work_date,hours,clock_in,clock_out,break_minutes")
        .gte("work_date", clockFromDay)
        .lte("work_date", clockToDay);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as TimeEntryRow[];
      setTimeEntries(rows);

      // Names via staff_directory (the same source the calls view uses), so a
      // person's clocked hours are titled with the same name as everywhere else.
      // A user the directory cannot name keeps an id fragment — never a guess.
      const ids = [...new Set(rows.map((r) => r.user_id))];
      if (ids.length > 0) {
        const { data: profs } = await supabase.from("staff_directory").select("id,name").in("id", ids);
        const map: Record<string, string> = {};
        for (const p of (profs ?? []) as { id: string; name: string | null }[]) {
          if (p.name) map[p.id] = p.name;
        }
        setClockedNames(map);
      } else {
        setClockedNames({});
      }
    } catch (e) {
      // null, not [] — a failed read leaves the clock unknown, never 0 hours.
      setTimeEntries(null);
      setTimeEntriesError(e instanceof Error ? e.message : "Failed to read time entries");
    }
  }, [isSuperAdmin, clockFromDay, clockToDay]);

  useEffect(() => { void loadTimeEntries(); }, [loadTimeEntries]);

  // ── Synergy lead cohorts (Live Transfers / Real-Time tabs) ────────────────
  // ONE query covers both tabs — the two lead sources are pulled together and
  // split in memory, so switching tabs costs nothing and the two funnels are
  // guaranteed to be reading the same snapshot.
  //
  // Filtered on created_at (when the lead LANDED), because the question these
  // tabs answer is "of what the vendor delivered in this window, how much did we
  // convert" — a cohort question. Recent cohorts are therefore still maturing,
  // which the UI states rather than letting a fresh day read as a bad day.
  /** Read the Signed and Submitted facts for a set of deals. Kept separate
   *  from the cohort read so one failing cannot blank the other, and so the
   *  funnel can render its first five rungs while these two are still in
   *  flight. Ids go in chunks because deal_application_status() fans out
   *  per deal and a URL full of 1,000 uuids is its own failure mode. */
  const loadPipeFacts = useCallback(async (ids: string[]) => {
    setSourceFactsError(null);
    if (ids.length === 0) {
      setSourceFacts({ signed: new Set(), submitted: new Set() });
      return;
    }
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += DAILY_ID_CHUNK) chunks.push(ids.slice(i, i + DAILY_ID_CHUNK));
    const problems: string[] = [];

    const [sigResults, subResults] = await Promise.all([
      Promise.all(chunks.map((c) => supabase.rpc("deal_application_status", { p_deal_ids: c }))),
      Promise.all(chunks.map((c) => supabase.from("deal_submissions").select("deal_id").in("deal_id", c))),
    ]);

    let signed: Set<string> | null = null;
    const sigFailed = sigResults.find((r) => r.error);
    if (sigFailed?.error) {
      problems.push(`signatures: ${sigFailed.error.message}`);
    } else {
      const set = new Set<string>();
      for (const r of sigResults) {
        for (const row of ((r.data ?? []) as unknown as DealApplicationStatus[])) {
          if (row.app_signed_state === "signed") set.add(row.deal_id);
        }
      }
      signed = set;
    }

    let submitted: Set<string> | null = null;
    const subFailed = subResults.find((r) => r.error);
    if (subFailed?.error) {
      problems.push(`submissions: ${subFailed.error.message}`);
    } else {
      const set = new Set<string>();
      for (const r of subResults) {
        for (const row of ((r.data ?? []) as { deal_id: string | null }[])) {
          if (row.deal_id) set.add(row.deal_id);
        }
      }
      submitted = set;
    }

    setSourceFacts({ signed, submitted });
    setSourceFactsError(problems.length > 0 ? problems.join(" · ") : null);
  }, []);

  const loadSourceDeals = useCallback(async () => {
    setSourceDealsLoading(true);
    setSourceDealsError(null);
    setSourceFacts(NO_PIPE_FACTS);
    try {
      const { data, error } = await supabase
        .from("deals")
        .select(SOURCE_DEAL_COLS)
        .in("lead_source", [SOURCE_TABS.live_transfers.leadSource, SOURCE_TABS.realtime.leadSource])
        .gte("created_at", fromIso)
        .lt("created_at", toIso)
        .order("created_at", { ascending: false })
        .limit(SOURCE_DEAL_CAP);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as SourceDeal[];
      setSourceDeals(rows);
      setSourceDealsTruncated(rows.length >= SOURCE_DEAL_CAP);

      // ── The Signed and Submitted rungs ──────────────────────────────────
      // Two more reads over the SAME cohort, so the funnel can show where
      // deals actually die instead of jumping App Sent → Funded. Each fails
      // independently: a broken signature sweep must not take the submission
      // count down with it, and neither may render as zero.
      void loadPipeFacts(rows.map((r) => r.id));

      // Resolve setter names via staff_directory (staff-readable, names only) —
      // NOT profiles, whose RLS hands a closer only their own row. The directory
      // coalesces display_name/first+last into `name` server-side; a null name
      // stays nameless and is rendered as such.
      const ids = [...new Set(rows.map((r) => r.assigned_closer_id).filter((v): v is string => !!v))];
      if (ids.length > 0) {
        const { data: profs } = await supabase.from("staff_directory").select("id,name").in("id", ids);
        const map: Record<string, string> = {};
        for (const p of (profs ?? []) as { id: string; name: string | null }[]) {
          if (p.name) map[p.id] = p.name;
        }
        setCloserNames(map);
      } else {
        setCloserNames({});
      }
    } catch (e) {
      setSourceDeals(null);
      setSourceDealsError(e instanceof Error ? e.message : "Failed to read Synergy lead deals");
    }
    setSourceDealsLoading(false);
  }, [fromIso, toIso, loadPipeFacts]);

  useEffect(() => { void loadSourceDeals(); }, [loadSourceDeals]);

  // ── Numbers tab data (worklist view + the setter roster to assign from) ───
  // The roster is the ACTIVE CLOSERS, resolved to their profiles.id because that
  // is what wavv_caller_setters.setter_id references. A closer with no linked
  // profile cannot be assigned and is left out rather than shown as a dead option.
  const loadNumbers = useCallback(async () => {
    if (!canManageNumbers) return;
    setNumbersError(null);
    try {
      const [numRes, closerRes] = await Promise.all([
        supabase.from(NUMBERS_VIEW).select("*").order("call_count", { ascending: false }),
        supabase.from("closers").select("user_id,first_name,last_name,email,status").eq("status", "active"),
      ]);
      if (numRes.error) throw new Error(numRes.error.message);
      if (closerRes.error) throw new Error(closerRes.error.message);

      setNumberRows((numRes.data ?? []) as NumberRow[]);

      const closers = ((closerRes.data ?? []) as {
        user_id: string | null; first_name: string | null; last_name: string | null; email: string | null;
      }[]).filter((c) => !!c.user_id);

      // Prefer profiles.display_name so the name in the picker is the same name
      // the rest of the page shows (the calls view reads display_name too).
      const ids = closers.map((c) => c.user_id!);
      const nameById = new Map<string, string>();
      if (ids.length > 0) {
        // staff_directory, not profiles: a closer can't read other profiles' rows.
        const { data: profs } = await supabase.from("staff_directory").select("id,name").in("id", ids);
        for (const p of (profs ?? []) as { id: string; name: string | null }[]) {
          if (p.name) nameById.set(p.id, p.name);
        }
      }
      setSetterOptions(
        closers
          .map((c) => ({
            id: c.user_id!,
            // `||`, not `??`: an all-null name joins to "", which is falsy but
            // NOT nullish, so `??` would happily show a blank option.
            name: nameById.get(c.user_id!)
              || [c.first_name, c.last_name].filter(Boolean).join(" ")
              || c.email
              || c.user_id!.slice(0, 8),
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    } catch (e) {
      setNumberRows(null);
      setNumbersError(e instanceof Error ? e.message : "Failed to load outbound numbers");
    }
  }, [canManageNumbers]);

  useEffect(() => { void loadNumbers(); }, [loadNumbers]);

  // ── Call log query (paged, filtered, independent of the aggregate slice) ──
  // caller_id filters use BARE 10-digit strings: the mapping table's normalizing
  // trigger fires on WRITE only, so a read filter must already be normalized.
  // Every value offered by the filters comes from the view itself, so it is.
  //
  // THIS IS THE DRILL-DOWN, so it reads the SAME union view the aggregates do.
  // If the log read one table while the funnel read two, the audit surface would
  // disagree with the number it exists to audit — a second copy of exactly the
  // bug being fixed. The `count: "exact"` below is a TRUE union count: PostgREST
  // counts the view, so it spans both sources and every filter applied here,
  // including the source filter itself. It is not an approximation.
  const loadLog = useCallback(async () => {
    setLogLoading(true);
    try {
      let q = supabase.from(CALLS_VIEW)
        .select(LOG_COLS, { count: "exact" })
        .gte("started_at", fromIso)
        .lt("started_at", toIso);

      // The owner's drill-down. One equality on the view's own column, so it
      // composes with every other filter and with the exact count.
      if (filterSource !== "all") q = q.eq("source", filterSource);

      if (filterSetter !== "all") {
        if (filterSetter === UNASSIGNED_FILTER) q = q.is("setter_id", null);
        else q = q.eq("setter_id", filterSetter);
      }
      if (filterNumber !== "all") q = q.eq("caller_id", filterNumber);
      if (filterDisposition !== "all") {
        if (filterDisposition === "__none__") q = q.is("disposition", null);
        else q = q.eq("disposition", filterDisposition);
      }
      const minSec = parseInt(filterMinSeconds, 10);
      if (Number.isFinite(minSec) && minSec > 0) q = q.gte("seconds", minSec);

      if (filterOutcome !== "all") q = q.eq("outcome", filterOutcome);

      // Contact type runs in Postgres, not on the fetched page — see the
      // HUMAN_OR_CLAUSES comment. Each .or() is appended as its own `or=` param
      // and PostgREST ANDs repeated params together.
      //
      // BOTH branches are WAVV-only, because "human or machine" is a question
      // only WAVV's data can answer. Without that clause a GHL 'completed' row
      // would pass all three HUMAN_OR_CLAUSES (its outcome is not in WAVV's
      // machine vocabulary, its disposition and note are null) and the log would
      // label a 3-second machine pickup a human contact. Sweeping those rows into
      // "voicemail / no human" instead would be the same invention pointed the
      // other way — a 7-minute GHL call was almost certainly a person.
      //
      // So the two options deliberately do NOT partition the range: GHL calls are
      // in neither, and the filter's own labels say so. "All" still shows them.
      //
      // And because both branches pin source = wavv, combining one of them with
      // "GHL only" would AND two contradictory equalities and return an empty
      // page — a filter combination that looks like "there are no such calls"
      // when it really means "that question does not apply here". So the contact
      // filter is NEUTRALISED under GHL-only, the select is disabled, and the UI
      // says why. effectiveContact is what the query, the filter count and the
      // chip all read, so the three cannot disagree about what is applied.
      if (effectiveContact === "human") {
        q = q.eq("source", "wavv").not("answered_at", "is", null);
        for (const clause of HUMAN_OR_CLAUSES) q = q.or(clause);
      } else if (effectiveContact === "machine") {
        q = q.eq("source", "wavv").or(NOT_HUMAN_OR_CLAUSE);
      }

      // `recorded` is nullable, so "No recording" must claim the unknowns too —
      // otherwise a null row belongs to neither option and quietly disappears.
      if (filterRecording === "yes") q = q.is("recorded", true);
      else if (filterRecording === "no") q = q.or("recorded.is.false,recorded.is.null");

      // Name OR phone. Phone is stored as bare digits, so a typed "(412) 668"
      // is reduced to digits before matching — otherwise the punctuation the
      // table displays would never match the value it is stored as.
      if (logSearchApplied.trim()) {
        const text = sanitizeSearch(logSearchApplied);
        const digits = logSearchApplied.replace(/\D/g, "");
        const parts: string[] = [];
        if (text) parts.push(`contact_name.ilike."%${text}%"`);
        if (digits) parts.push(`phone.ilike."%${digits}%"`);
        if (parts.length > 0) q = q.or(parts.join(","));
      }

      const { data, error, count } = await q
        .order("started_at", { ascending: false })
        .range(logPage * LOG_PAGE_SIZE, logPage * LOG_PAGE_SIZE + LOG_PAGE_SIZE - 1);

      if (error) throw new Error(error.message);
      setLogRows((data ?? []) as SetterCall[]);
      setLogCount(count ?? 0);
    } catch (e) {
      setLogRows([]);
      setLogCount(null);
      setLoadError((prev) => prev ?? (e instanceof Error ? e.message : "Failed to load the call log"));
    }
    setLogLoading(false);
  }, [
    fromIso, toIso, filterSource, filterSetter, filterNumber, filterDisposition, filterMinSeconds,
    filterOutcome, effectiveContact, filterRecording, logSearchApplied, logPage,
  ]);

  useEffect(() => { void loadLog(); }, [loadLog]);
  // Any filter or range change restarts pagination — page 3 of a different
  // filter is a different question.
  useEffect(() => { setLogPage(0); }, [
    fromIso, toIso, filterSource, filterSetter, filterNumber, filterDisposition, filterMinSeconds,
    filterOutcome, effectiveContact, filterRecording, logSearchApplied,
  ]);
  // Debounce the search box so typing does not fire a query per keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setLogSearchApplied(logSearch), 350);
    return () => window.clearTimeout(t);
  }, [logSearch]);

  // ── Sync now ──────────────────────────────────────────────────────────────
  async function syncNow() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const { data, error } = await supabase.functions.invoke("wavv-sync", { body: { action: "sync" } });
      if (error) throw new Error(error.message);
      if (data?.key_invalid) {
        setSyncMsg({ ok: false, text: data?.error || "WAVV API key invalid — update it in the Supabase vault." });
      } else if (!data?.ok) {
        setSyncMsg({ ok: false, text: data?.error || "Sync failed." });
      } else {
        const n = data.upserted ?? 0;
        setSyncMsg({
          ok: true,
          text: n === 0
            ? "Synced — WAVV reported no new calls."
            : `Synced ${n} call${n === 1 ? "" : "s"}${data.truncated ? " (more remain — run again)" : ""}.`,
        });
      }
      await load();
      await loadLog();
    } catch (e) {
      setSyncMsg({ ok: false, text: e instanceof Error ? e.message : "Sync failed" });
    }
    setSyncing(false);
  }

  // ── Assign a number to a setter (the ONLY way attribution happens) ────────
  // Writes the BASE table, not the view. updated_at / updated_by are set by the
  // table's trigger, which also normalizes caller_id — so the label box can take
  // a number typed with +1, dashes or parens and it still joins cleanly.
  async function saveNumber(row: NumberRow) {
    const draft = numberDrafts[row.caller_id] ?? {
      setter_id: row.setter_id ?? "",
      label: row.label ?? "",
    };
    setSavingNumber(row.caller_id);
    setNumbersError(null);
    setNumberSaved(null);
    try {
      await mustWrite(
        "Assign WAVV caller ID",
        supabase.from("wavv_caller_setters").upsert({
          caller_id: row.caller_id,
          setter_id: draft.setter_id || null,
          label: draft.label.trim() || null,
        }, { onConflict: "caller_id" }),
      );
      setNumberSaved(row.caller_id);
      setNumberDrafts((d) => {
        const next = { ...d };
        delete next[row.caller_id];   // re-seed from the reloaded row
        return next;
      });
      await loadNumbers();
      await load();   // every attributed metric on the page depends on this map
      await loadLog();
    } catch (e) {
      setNumbersError(e instanceof Error ? e.message : "Failed to save the assignment");
    }
    setSavingNumber(null);
  }

  // ── Team funnel ───────────────────────────────────────────────────────────
  // Same computeFunnel() the grouped cards use, run over every loaded row.
  const funnel = useMemo(() => computeFunnel(aggRows), [aggRows]);

  const targetFor = useCallback(
    (key: string): { target: KpiTarget | null; isDefault: boolean } => {
      const stored = targets?.[key];
      if (stored && typeof stored.green === "number" && typeof stored.amber === "number") {
        return { target: stored, isDefault: false };
      }
      const fallback = DEFAULT_TARGETS[key];
      return fallback ? { target: fallback, isDefault: true } : { target: null, isDefault: false };
    },
    [targets],
  );

  // ── Funnel grouping (Combined / By setter / By number) ────────────────────
  // Grouped in memory off the SAME aggRows the combined funnel uses — no extra
  // query. A row the view could not attribute (setter_id null) groups under its
  // number's label; it is NEVER promoted into a person it was not assigned to.
  const funnelGroups = useMemo((): FunnelGroup[] => {
    if (funnelView === "combined") return [];
    const acc = new Map<string, FunnelGroup>();
    for (const r of aggRows) {
      // Attributed → the person. Unattributed → the LINE, titled with its
      // number/label and badged. A number is never promoted into a person.
      const attributed = !!r.setter_id;
      const key = attributed ? `setter:${r.setter_id}` : `caller:${r.caller_id ?? "unknown"}`;
      let g = acc.get(key);
      if (!g) {
        g = attributed
          ? {
              key,
              title: r.setter_name ?? "Setter (name not reported)",
              subtitle: r.caller_id ? `Dialing from ${prettyPhone(r.caller_id)}` : "Assigned setter",
              unassigned: false,
              calls: [],
            }
          : {
              key,
              title: r.caller_label ?? (r.caller_id ? prettyPhone(r.caller_id) : "Unknown number"),
              subtitle: r.caller_id ? prettyPhone(r.caller_id) : "No caller ID on these rows",
              unassigned: true,
              calls: [],
            };
        acc.set(key, g);
      }
      // Setters are 1:1 with a number, but if the data ever says otherwise the
      // subtitle says so rather than naming whichever number landed first.
      if (attributed && r.caller_id && g.subtitle.startsWith("Dialing from")) {
        const line = `Dialing from ${prettyPhone(r.caller_id)}`;
        if (g.subtitle !== line) g.subtitle = "Dialing from multiple numbers";
      }
      g.calls.push(r);
    }
    return [...acc.values()]
      .filter((g) => g.calls.length > 0)
      .sort((a, b) => b.calls.length - a.calls.length);
  }, [aggRows, funnelView]);

  // ── Positive dispositions, the raw calls ──────────────────────────────────
  // Every row in range whose disposition is on POSITIVE_DISPOSITIONS. This is
  // the un-folded list: it feeds the contact-id fetch and the "also on a call"
  // match below, both of which want every call. What the TABLE renders is
  // `positiveRows`, which folds these onto merchants — see the memo there.
  // Built from the SAME aggRows; no extra query.
  const positiveCalls = useMemo(() => {
    const rows = aggRows.filter((r) => {
      // isScored() FIRST, exactly as computeFunnel gates its own positive
      // count. GHL rows carry a different disposition vocabulary (no_answer,
      // voicemail, spoke, callback_set…) so none of them collide with
      // POSITIVE_DISPOSITIONS today and this filter changes nothing — which is
      // the point: it is here so a future backfill that starts writing WAVV
      // strings onto ghl_call_log cannot put a row in this table that the
      // funnel above it refuses to count.
      if (!isScored(r)) return false;
      const d = dispositionOf(r);
      return !!d && POSITIVE_DISPOSITIONS.includes(d);
    });
    return rows.sort((a, b) => {
      const da = POSITIVE_DISPOSITIONS.indexOf(dispositionOf(a)!);
      const db = POSITIVE_DISPOSITIONS.indexOf(dispositionOf(b)!);
      if (da !== db) return da - db;
      return (b.started_at ?? "").localeCompare(a.started_at ?? "");
    });
  }, [aggRows]);

  /** The GHL contact ids behind the positive calls — a bounded, deduped key that
   *  only changes when the list of positive merchants does, so the fetch below
   *  does not re-run on every render of the same list. */
  const positiveContactKey = useMemo(
    () => [...new Set(positiveCalls.map((r) => r.contact_id).filter((v): v is string => !!v))].sort().join(","),
    [positiveCalls],
  );

  // The merchants behind those calls. A TARGETED read by ghl_contact_id and
  // deliberately NOT bounded by the range: the call happened in range, the DEAL
  // was very likely stage-stamped days earlier. Reusing productiveDeals (which
  // is range-scoped) rendered "—" for exactly the merchants who converted —
  // ANDRADE'S STONE INC, positive call Aug 28, deal stamped Aug 25, $20,000 —
  // which reads as "asked for nothing" when the truth is "asked earlier".
  //
  // COST. One `.in()` on the handful of contact ids actually shown, never a
  // book-wide scan, and only while the funnel tab is open.
  const positivesTabActive = tab === "funnel";
  useEffect(() => {
    if (!positivesTabActive) return;
    const ids = positiveContactKey ? positiveContactKey.split(",") : [];
    if (ids.length === 0) { setPositiveDeals([]); setPositiveDealsError(null); return; }
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from("deals")
        .select(PRODUCTIVE_DEAL_COLS)
        .in("ghl_contact_id", ids);
      if (cancelled) return;
      // null, not [] — "we could not read the pipeline" must render as unknown
      // ("—"), never as "this merchant asked for nothing". And it SAYS so, rather
      // than degrading into a table full of quiet dashes.
      setPositiveDeals(error ? null : ((data ?? []) as unknown as ProductiveDeal[]));
      setPositiveDealsError(error ? error.message : null);
    })();
    return () => { cancelled = true; };
  }, [positivesTabActive, positiveContactKey]);

  // ── What each positive-disposition merchant asked for, and what they do ────
  // Folded out of the targeted read above, with the page's range-scoped
  // productiveDeals behind it as a second source — so a dial WAVV never tied to
  // a contact record can still resolve on phone.
  //
  // MATCHING. Primary key is the call's GHL contact_id → deals.ghl_contact_id,
  // the same tie the Disposition Review tab uses. Phone (last 10 digits, off the
  // embedded customer) is the fallback for a deal that never got a contact id.
  // A merchant with several deals resolves to the LIVE one: terminal rows (dead,
  // declined) lose to any non-terminal row, and among equals the most ADVANCED
  // wins (app sent > qualified > contacted, latest stamp). Andrade has two deals
  // on one contact id — dead MF-2026-0256 (amount null) and live MF-2026-0255
  // ($20,000) — and this picks the live one.
  //
  // MONEY WALL. amount_requested arrives null-or-absent for any deal the caller
  // could not read (see PRODUCTIVE_DEAL_COLS) — a setter gets no row at all for
  // another setter's merchant, which lands as "—". Never 0, never a leak. The
  // targeted query above changes nothing about that: it is the same RLS-bound
  // `deals` SELECT, just keyed on contact id instead of on a date window.
  const positiveMerchant = useMemo(() => {
    const byContact = new Map<string, ProductiveDeal>();
    const byPhone = new Map<string, ProductiveDeal>();
    const terminal = (d: ProductiveDeal) => TERMINAL_DEAL_STATUSES.includes(d.status ?? "");
    /** How far down the pipeline a deal is, for picking between two of them. */
    const rank = (d: ProductiveDeal) =>
      d.application_sent_at ?? d.qualified_at ?? d.contacted_at ?? "";
    const better = (next: ProductiveDeal, prev: ProductiveDeal | undefined) => {
      if (!prev) return true;
      // Live always beats dead, however far along the dead one got.
      if (terminal(next) !== terminal(prev)) return !terminal(next);
      return rank(next) > rank(prev);
    };

    // Targeted rows first, then the range-scoped ones — `better` decides, so the
    // order only matters as a tie-break and both sources get a fair look.
    for (const d of [...(positiveDeals ?? []), ...(productiveDeals ?? [])]) {
      if (d.ghl_contact_id && better(d, byContact.get(d.ghl_contact_id))) {
        byContact.set(d.ghl_contact_id, d);
      }
      const digits = (d.customer?.phone ?? "").replace(/\D/g, "").slice(-10);
      if (digits.length === 10 && better(d, byPhone.get(digits))) byPhone.set(digits, d);
    }

    return (r: { contact_id: string | null; phone: string | null }) => {
      const digits = (r.phone ?? "").replace(/\D/g, "").slice(-10);
      const deal =
        (r.contact_id ? byContact.get(r.contact_id) : undefined) ??
        (digits.length === 10 ? byPhone.get(digits) : undefined);
      return {
        businessName: deal?.customer?.business_name?.trim() || null,
        amountRequested: deal?.amount_requested ?? null,
        monthlyRevenue: deal?.customer?.monthly_revenue ?? null,
        // Carried for the copy-links control: the upload form is prefilled with
        // this so the merchant's files attach to them automatically. Null is
        // fine and the control says so — it just can't self-attribute.
        email: deal?.customer?.email ?? null,
        // For the bank-statement request (it mints the merchant's bank link
        // off the deal). Null when no deal matched → the request isn't offered.
        dealId: deal?.id ?? null,
        customerId: deal?.customer_id ?? null,
        firstName: deal?.customer?.first_name?.trim() || null,
      };
    };
  }, [positiveDeals, productiveDeals]);

  // ── ONE MERCHANT, ONE POSITIVE — AND NOTHING IS DESTROYED ─────────────────
  // Owner ruling 9/18, after raising it many times: the unit of a positive
  // disposition is the MERCHANT, not the call. Jean Tchatat / Vonbangoulap LLC
  // carries two genuine Callback rows today — 01a0b51d… at 11:23:55 for 25s and
  // 01a0b594… at 13:33:34 for 781s, `also_seen_in` null on both, so two real
  // calls and not a mirror duplicate — and printing both made the chip read
  // "Callback 3" when only two merchants had called back. A setter who calls one
  // merchant back four times has not produced four opportunities.
  //
  // So the table folds on MERCHANT × DISPOSITION, exactly as computeFunnel does,
  // and the surviving row is the LATEST call. Latest, not first, because the
  // callback loop's whole point is that the later call is the one that went
  // somewhere: here it keeps the thirteen-minute conversation, which is the best
  // talk on the floor today and the reason collapsing was resisted before.
  //
  // NOTHING IS LOST. The row says how many calls it stands for, the expander
  // lists every one of them with its own time, length and disposition, and when
  // a folded call ran LONGER than the surviving one the row prints that length
  // too — so the fold can never hide the substantial call behind a short one.
  //
  // The 180s dedupe rule is NOT what this is: that stops ONE physical call being
  // counted twice from two sources. These are separate calls, deliberately kept.
  interface PositiveRow {
    /** THE MERCHANT. One row each, whatever they were dispositioned. */
    key: string;
    /** The LATEST disposition — what this merchant most recently became. */
    disposition: string;
    /** Every distinct disposition this merchant carried in range, oldest first.
     *  Length > 1 means they PROGRESSED (partial at 1:38, full at 5:21) and the
     *  row shows the journey rather than appearing twice. */
    dispositions: string[];
    /** The subset of `dispositions` a setter actually TYPED (disposition_source
     *  'typed'). This is the unit the chips above the table count and the unit
     *  computeFunnel's `appKeys`/`positiveKeys` count — same rows, same
     *  merchant key, same typed-only gate — which is what makes the three
     *  application chips sum to the "Apps taken on the call" rung. Anything in
     *  `dispositions` but not here is derived, and is counted beside the chip
     *  rather than inside it, the same way the funnel prints "≈N derived". */
    typedDispositions: string[];
    /** Every call in the fold, oldest first. Length 1 on most rows. */
    calls: SetterCall[];
    /** The call this row renders: the latest one. */
    lead: SetterCall;
    /** The longest call in the fold, when a folded call beat the lead on
     *  duration. null when the lead IS the longest (or nothing reported one). */
    longerThanLead: SetterCall | null;
  }

  const positiveRows = useMemo((): PositiveRow[] => {
    // Keyed off aggRows, NOT off positiveCalls — computeFunnel builds its keyer
    // from aggRows, and the phone→contact bridge inside the keyer depends on
    // which rows it saw. Feeding it a narrower slice here would let the list and
    // the rung fold the same merchant differently, which is exactly the class of
    // silent disagreement this page keeps paying for. Same input, same fold.
    const merchantKey = makeMerchantKey(aggRows);
    const groups = new Map<string, SetterCall[]>();
    for (const r of positiveCalls) {
      // dispositionOf(), matching computeFunnel's keyer exactly. If this folded
      // on the RAW column while the rung counted the effective one, a derived
      // row would group under "null" and the list would disagree with the number
      // above it — the precise class of silent disagreement this page keeps
      // paying for.
      // ONE ROW PER MERCHANT. Owner, 9/22: "I don't like that red wing cafe is
      // in here twice" — Gani Ahmetaj took a Partial Application at 1:38 PM and
      // a Full Application at 5:21 PM, so a merchant|disposition key printed the
      // same business on two rows. Both facts are real and neither is dropped:
      // the row now carries the LATEST disposition, names the progression beside
      // it, and the existing call expander still lists every call with its own
      // time, length and disposition.
      //
      // The funnel's "Apps taken on the call" rung still counts merchant ×
      // disposition, because a partial upgraded to a full IS two application
      // events. So that rung can read higher than the number of rows here, and
      // its help says so. Two questions, two units, both stated.
      const key = merchantKey(r);
      const list = groups.get(key);
      if (list) list.push(r);
      else groups.set(key, [r]);
    }
    const rows: PositiveRow[] = [];
    for (const [key, list] of groups) {
      const calls = [...list].sort((a, b) => (a.started_at ?? "").localeCompare(b.started_at ?? ""));
      const lead = calls[calls.length - 1];
      let longest: SetterCall | null = null;
      for (const c of calls) {
        if (c.seconds === null) continue;
        if (!longest || c.seconds > (longest.seconds ?? -1)) longest = c;
      }
      const seen: string[] = [];
      const typedSeen: string[] = [];
      for (const c of calls) {
        const d = dispositionOf(c);
        if (!d) continue;
        if (!seen.includes(d)) seen.push(d);
        // Provenance comes from disposition_source and nowhere else — the
        // "only a machine writes 'Application Sent'" shortcut expired 9/25.
        if (!isDerived(c) && !typedSeen.includes(d)) typedSeen.push(d);
      }
      rows.push({
        key,
        disposition: dispositionOf(lead)!,
        dispositions: seen,
        typedDispositions: typedSeen,
        calls,
        lead,
        longerThanLead:
          longest && longest.wavv_call_id !== lead.wavv_call_id && (longest.seconds ?? 0) > (lead.seconds ?? -1)
            ? longest
            : null,
      });
    }
    return rows.sort((a, b) => {
      const da = POSITIVE_DISPOSITIONS.indexOf(a.disposition);
      const db = POSITIVE_DISPOSITIONS.indexOf(b.disposition);
      if (da !== db) return da - db;
      return (b.lead.started_at ?? "").localeCompare(a.lead.started_at ?? "");
    });
  }, [aggRows, positiveCalls]);

  /** How many positive CALLS were folded away. Printed, never silent — a count
   *  that got smaller with no explanation is the next mystery. */
  const positiveCallsFolded = positiveCalls.length - positiveRows.length;

  /** Which folded rows the reader has opened. Expanded state only; the calls
   *  themselves are always in the row. */
  const [openPositiveRows, setOpenPositiveRows] = useState<Set<string>>(new Set());
  const togglePositiveRow = useCallback((key: string) => {
    setOpenPositiveRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // ── CHIPS COUNT MERCHANT × DISPOSITION, NOT THE MERCHANT'S LATEST ─────────
  // These chips used to count each merchant ONCE, under `row.disposition` —
  // the LATEST value the merchant carried — while the "Apps taken on the call"
  // rung directly above them counted merchant × disposition pairs. A merchant
  // who gave two different dispositions in a day was therefore one chip and two
  // rung, and the help text on the rung asserted the two "always" matched.
  //
  // It did not. Measured over the 21 dialed days in the last 30, the identity
  // failed on three of them, always in the same direction — the rung right,
  // the chips short:
  //   • 9/25 — Arnold Mech: "Full App + Statements" at 16:02 after a 2,614-second
  //            call, then "Callback" at 17:28. Latest wins → Full-App chip 0,
  //            rung 1. The best call of the day read as nothing.
  //   • 9/21 — Gani Ahmetaj (Partial 13:38 → Full 17:21): rung 3, chips 2. This
  //            is the very day the old comment was written to explain.
  //   • 9/08 — Jessie Maxey: "Partial Application" at 11:07, "Callback" at
  //            16:10. Rung 1, chips 0. Same shape again.
  // The upgrade is the whole point: a merchant who takes a partial and later a
  // full produced TWO application events, and hiding the first behind the
  // second erases the one the setter worked hardest for.
  //
  // So a chip counts a merchant once PER DISPOSITION they carried. The rows
  // below still fold one merchant onto one row, with the progression named on
  // it — two questions, two units, both stated on the page.
  //
  // WHY THE IDENTITY NOW HOLDS BY CONSTRUCTION rather than by observation: the
  // chip count and computeFunnel's `appKeys` are the same set expression over
  // the same rows — aggRows, scored (isScored in `positiveCalls`), typed
  // (`typedDispositions`), keyed `merchant|disposition` with the SAME
  // makeMerchantKey(aggRows) keyer. Nothing on the chip side can drift without
  // changing one of those four, and each is a shared helper, not a copy.
  // Verified as well as reasoned: on all 21 dialed days in the last 30, the
  // application chips sum to the rung.
  //
  // Derived values are counted BESIDE the chip, never inside it — the same rule
  // the funnel follows at :1165, and the reason the identity survived
  // "Application Sent" joining APPLICATION_DISPOSITIONS on 9/27. That chip is
  // now an APPLICATION chip and it is the one disposition the derivation can
  // produce, so a chip that folded derived rows in would immediately outrun the
  // rung by the 2 derived rows. It does not, because both sides read
  // disposition_source: `appKeys` skips derived, `typedDispositions` skips
  // derived, and the derived pair surfaces as "+N derived" beside the number.
  const positiveCounts = useMemo(() => {
    const typed = new Map<string, number>(POSITIVE_DISPOSITIONS.map((d) => [d, 0]));
    const derived = new Map<string, number>(POSITIVE_DISPOSITIONS.map((d) => [d, 0]));
    for (const row of positiveRows) {
      for (const d of row.typedDispositions) typed.set(d, (typed.get(d) ?? 0) + 1);
      for (const d of row.dispositions) {
        if (!row.typedDispositions.includes(d)) derived.set(d, (derived.get(d) ?? 0) + 1);
      }
    }
    return POSITIVE_DISPOSITIONS.map((d) => ({
      disposition: d,
      count: typed.get(d) ?? 0,
      derived: derived.get(d) ?? 0,
    }));
  }, [positiveRows]);

  /** The funnel's positive bar is a jump link into the list of those exact
   *  merchants — the same fold, so the number and the list always agree. */
  const jumpToPositives = useCallback(() => {
    positivesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setPositivesHighlight(true);
    window.setTimeout(() => setPositivesHighlight(false), 1600);
  }, []);

  // ── Per-setter aggregates ─────────────────────────────────────────────────
  // Grouped on the view's own setter_id, which both sources resolve into: WAVV
  // through the caller_id map, GHL through closers.ghl_user_id. So a setter's
  // WAVV dials and their Playbook click-to-calls land on ONE row rather than two.
  //
  // A row the view could not attribute (setter_id null) groups under its line —
  // a number is never promoted into a person it was not assigned to. An
  // unattributed GHL row is keyed by the name GHL itself stamped on the call, so
  // two different unmapped GHL users never merge into one anonymous row.
  const setterRows = useMemo((): SetterRow[] => {
    interface Acc extends Omit<SetterRow, "uniqueLeads" | "activeDays" | "appointments" | "appsSent" | "appsSentInferred" | "appsSigned" | "appsSignatureUnknown" | "funded" | "fundedAmount" | "positivesDerived"> {
      phones: Set<string>; days: Set<string>; numberSet: Set<string>;
      /** merchant|disposition — the same unit computeFunnel counts on. Kept as a
       *  set rather than a counter so this table can never disagree with the
       *  funnel about what one positive is. */
      positiveKeys: Set<string>;
      /** Merchant-keyed, so `positivesDerived` can say how many this ADDS. */
      typedPositiveMerchants: Set<string>;
      derivedPositiveMerchants: Set<string>;
    }
    const acc = new Map<string, Acc>();
    const merchantKey = makeMerchantKey(aggRows);
    for (const r of aggRows) {
      const attributed = !!r.setter_id;
      const key = attributed
        ? r.setter_id!
        : r.source === "ghl"
          ? `ghl:${r.setter_name ?? "unknown"}`
          : `caller:${r.caller_id ?? "unknown"}`;
      let row = acc.get(key);
      if (!row) {
        row = {
          key, name: attributionName(r), attributed, numbers: [],
          dials: 0, connects: 0, ghlDials: 0, scoredConnects: 0,
          human: 0, conversations: 0, conversationsDerived: 0, positives: 0,
          talkSeconds: 0, connectedSeconds: 0,
          phones: new Set<string>(), days: new Set<string>(), numberSet: new Set<string>(),
          positiveKeys: new Set<string>(),
          typedPositiveMerchants: new Set<string>(), derivedPositiveMerchants: new Set<string>(),
        };
        acc.set(key, row);
      }
      const scored = isScored(r);
      if (r.caller_id) row.numberSet.add(r.caller_id);
      row.dials++;
      if (!scored) row.ghlDials++;
      const secs = r.seconds ?? 0;
      row.talkSeconds += secs;
      if (r.answered_at) {
        row.connects++;
        row.connectedSeconds += secs;
        if (scored) row.scoredConnects++;
      }
      // Same rule as computeFunnel: a GHL row is a dial and a connect, and is
      // then absent from BOTH sides of every rate below.
      if (scored) {
        if (reachedHuman(r)) row.human++;
        // Typed-only headline, derived counted beside it — exactly as
        // computeFunnel splits them, so a setter's card and the combined card
        // can never mean different things by the same word.
        const rowDispo = dispositionOf(r);
        const rowDerived = isDerived(r);
        if (isConversation(r)) {
          if (rowDerived) row.conversationsDerived++;
          else row.conversations++;
        }
        // MERCHANT × disposition, exactly as computeFunnel folds it — a repeat
        // call to a merchant this setter already scored is not a second win.
        if (rowDispo && POSITIVE_DISPOSITIONS.includes(rowDispo)) {
          if (rowDerived) row.derivedPositiveMerchants.add(merchantKey(r));
          else {
            row.positiveKeys.add(`${merchantKey(r)}|${rowDispo}`);
            row.typedPositiveMerchants.add(merchantKey(r));
          }
        }
      }
      if (r.phone) row.phones.add(r.phone);
      if (r.started_at) row.days.add(ymd(new Date(r.started_at)));
    }

    // Pipeline half. Only a mapped setter has a profiles.id to join deals on;
    // an unassigned number gets null (renders "—"), never 0.
    //
    // ── TWO DIFFERENT PEOPLE, TWO DIFFERENT KEYS ──
    // "Apps sent" used to be keyed on assigned_closer_id, i.e. it counted
    // applications sent on deals ASSIGNED to this setter regardless of who
    // actually sent them — while its help text said "Deals whose application was
    // sent in this range", which everyone read as "that this setter sent". Those
    // are different claims and they disagree whenever a processor or another
    // setter sends the application on somebody else's deal.
    //
    // It is now keyed on deals.application_sent_by — who actually pressed send.
    // Appointments and funded stay on assigned_closer_id, which is the right key
    // for those (they are questions about the setter's book), and their labels
    // say so.
    //
    // 36 of the 63 recorded sends were RECONSTRUCTED from the activity log after
    // the fact rather than recorded at the time, so those are tallied separately
    // and shown as an "≈N inferred" note. A reconstruction that presents as a
    // recorded fact is the same bug in a smaller box.
    const byCloser = new Map<
      string,
      {
        appts: number;
        apps: number;
        appsInferred: number;
        appsSigned: number;
        appsSignatureUnknown: number;
        funded: number;
        amount: number;
      }
    >();
    const blank = () => ({
      appts: 0,
      apps: 0,
      appsInferred: 0,
      appsSigned: 0,
      appsSignatureUnknown: 0,
      funded: 0,
      amount: 0,
    });
    if (dealRows) {
      for (const d of dealRows) {
        if (d.assigned_closer_id) {
          const b = byCloser.get(d.assigned_closer_id) ?? blank();
          if (inRange(d.appointment_at, range.from, range.to)) b.appts++;
          if (inRange(d.funded_at, range.from, range.to) && d.status === "funded") {
            b.funded++;
            b.amount += d.amount_funded ?? 0;
          }
          byCloser.set(d.assigned_closer_id, b);
        }
        // The application half — keyed on the SENDER, not the assignee, and only
        // for a send that actually happened. A PHANTOM carries an
        // application_sent_at the VibeReach mirror stamped at deal creation; it
        // has no sender at all, so it can never be credited to anyone. (It is
        // also why `apps` here can be smaller than a raw count of
        // application_sent_at — 4 of the 63 stamps are not sends.)
        const st = appStatus?.get(d.id);
        const phantom = st?.born_at_application_sent ?? false;
        if (d.application_sent_by && !phantom && inRange(d.application_sent_at, range.from, range.to)) {
          const b = byCloser.get(d.application_sent_by) ?? blank();
          b.apps++;
          // Only rung 1 is a recorded fact; every other rung is a reconstruction
          // and is counted separately so it can be shown as one.
          if (d.application_sent_attribution && d.application_sent_attribution !== "recorded") {
            b.appsInferred++;
          }
          // Signed? appStatus === null means the read FAILED, so every one of
          // these is "unknown" and the column renders "—".
          const sig = st ? signatureFromStatus(st) : null;
          if (!appStatus || !sig || sig.kind === "unknown") b.appsSignatureUnknown++;
          else if (sig.kind === "signed") b.appsSigned++;
          byCloser.set(d.application_sent_by, b);
        }
      }
    }

    return [...acc.values()].map(({ phones, days, numberSet, positiveKeys, typedPositiveMerchants, derivedPositiveMerchants, ...row }) => {
      const deal = row.attributed && dealRows ? (byCloser.get(row.key) ?? blank()) : null;
      return {
        ...row,
        positives: positiveKeys.size,
        positivesDerived: [...derivedPositiveMerchants].filter((m) => !typedPositiveMerchants.has(m)).length,
        numbers: [...numberSet],
        uniqueLeads: phones.size,
        activeDays: days.size,
        appointments: deal ? deal.appts : null,
        appsSent: deal ? deal.apps : null,
        /** How many of appsSent carry a RECONSTRUCTED sender, not a recorded one. */
        appsSentInferred: deal ? deal.appsInferred : null,
        /** Of the applications this setter sent, how many came back SIGNED.
         *  null when the signature ledger could not be read at all. */
        appsSigned: deal && appStatus ? deal.appsSigned : null,
        /** Sent applications whose signature state we could not establish. */
        appsSignatureUnknown: deal ? deal.appsSignatureUnknown : null,
        funded: deal ? deal.funded : null,
        fundedAmount: deal ? deal.amount : null,
      };
    });
  }, [aggRows, dealRows, appStatus, range]);

  const sortedSetterRows = useMemo(() => {
    const val = (r: SetterRow, k: SortKey): number | string => {
      switch (k) {
        case "name":          return r.name.toLowerCase();
        case "dials":         return r.dials;
        case "dialsPerDay":   return r.activeDays > 0 ? r.dials / r.activeDays : -1;
        case "connects":      return r.connects;
        case "human":         return r.human;
        case "conversations": return r.conversations;
        case "positives":     return r.positives;
        case "talk":          return r.talkSeconds;
        case "appointments":  return r.appointments ?? -1;
        case "appsSent":      return r.appsSent ?? -1;
        case "appsSigned":    return r.appsSigned ?? -1;
        case "funded":        return r.funded ?? -1;
      }
    };
    return [...setterRows].sort((a, b) => {
      const av = val(a, sort.key), bv = val(b, sort.key);
      const cmp = typeof av === "string" && typeof bv === "string"
        ? av.localeCompare(bv)
        : Number(av) - Number(bv);
      return sort.desc ? -cmp : cmp;
    });
  }, [setterRows, sort]);

  const anyAttributed = setterRows.some((r) => r.attributed);

  // ── PRODUCTIVE CONTACTS: the per-setter union ─────────────────────────────
  // Rows come from the UNION of (setters with dials in range) and (setters with
  // pipeline movement in range). The union is the point: keying off the dial
  // side alone would drop a setter who moved merchants without a mapped line,
  // and keying off deals alone would drop the dial-side context that makes the
  // logging gap visible. A deal nobody owns lands in its own "unattributed"
  // row — never folded into whoever happens to be busiest.
  const productiveByOwner = useMemo(() => {
    if (!productiveDeals) return null;
    const byOwner = new Map<string, ProductiveDeal[]>();
    for (const d of productiveDeals) {
      const key = productiveOwner(d) ?? UNATTRIBUTED_OWNER;
      const list = byOwner.get(key);
      if (list) list.push(d);
      else byOwner.set(key, [d]);
    }
    return byOwner;
  }, [productiveDeals]);

  /** Every profiles.id that needs a display name, from EITHER side. */
  const namedSetterIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of setterRows) if (r.attributed) ids.add(r.key);
    for (const key of productiveByOwner?.keys() ?? []) if (key !== UNATTRIBUTED_OWNER) ids.add(key);
    return [...ids].sort();
  }, [setterRows, productiveByOwner]);

  // staff_directory is the staff-readable name source (profiles RLS hands a
  // closer only their own row). An id it cannot name keeps an id fragment and is
  // FLAGGED as unnamed — never given a guessed name.
  const namedSetterKey = namedSetterIds.join(",");
  useEffect(() => {
    const ids = namedSetterKey ? namedSetterKey.split(",") : [];
    if (ids.length === 0) { setStaffNames({}); return; }
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.from("staff_directory").select("id,name").in("id", ids);
      if (cancelled) return;
      const map: Record<string, string> = {};
      for (const p of (data ?? []) as { id: string; name: string | null }[]) {
        if (p.name) map[p.id] = p.name;
      }
      setStaffNames(map);
    })();
    return () => { cancelled = true; };
  }, [namedSetterKey]);

  const productiveRows = useMemo((): ProductiveSetterRow[] | null => {
    if (!productiveByOwner) return null;
    /** Dial-side context, by profiles.id. Only ATTRIBUTED rows have one. */
    const dialBySetter = new Map(setterRows.filter((r) => r.attributed).map((r) => [r.key, r]));
    const keys = new Set<string>([...dialBySetter.keys(), ...productiveByOwner.keys()]);
    const rows: ProductiveSetterRow[] = [];
    for (const key of keys) {
      const dial = dialBySetter.get(key) ?? null;
      const counts = computeProductive(productiveByOwner.get(key) ?? [], range.from, range.to);
      // A setter with neither dials nor pipeline movement is not a row.
      if (!dial && counts.deals === 0) continue;
      const unattributed = key === UNATTRIBUTED_OWNER;
      const named = staffNames[key];
      rows.push({
        setterId: key,
        name: unattributed
          ? "Unassigned (no owner on the deal)"
          : named ?? dial?.name ?? `Setter ${key.slice(0, 8)}`,
        nameUnknown: !unattributed && !named && !dial?.name,
        dials: dial ? dial.dials : null,
        positivesLogged: dial ? dial.positives : null,
        deals: counts.deals,
        contacted: counts.contacted,
        qualified: counts.qualified,
        appsSent: counts.appsSent,
        appointments: counts.appointments,
        funded: counts.funded,
      });
    }
    return rows.sort((a, b) => b.deals - a.deals || (b.dials ?? -1) - (a.dials ?? -1));
  }, [productiveByOwner, setterRows, staffNames, range]);

  /** The floor's productive total — the pipeline twin of `funnel`, kept beside
   *  it on the Funnel tab and never summed into it. */
  const productiveTotals = useMemo(
    () => (productiveDeals ? computeProductive(productiveDeals, range.from, range.to) : null),
    [productiveDeals, range],
  );

  /** The Applications rung for the COMBINED (team-wide) dial funnel — applications
   *  on file and how many also have statements, over the whole floor. null when
   *  the pipeline read failed (drawn "—", never 0). */
  const appsRungCombined = useMemo(
    (): AppsRung | null =>
      productiveTotals
        ? {
            applications: productiveTotals.appsSent,
            withStatements: productiveTotals.appsWithStatements,
            askTotal: productiveTotals.appsAskTotal,
            phantomExcluded: productiveTotals.appsPhantom,
          }
        : null,
    [productiveTotals],
  );

  /** The Applications rung PER setter (profiles.id → counts), for the by-setter
   *  funnel cards. null = pipeline unreadable; a missing key = that setter has no
   *  applications in range (0/0). Keyed the same way productiveByOwner is, so a
   *  card scoped to `setter:<id>` reads its own book. */
  const appsBySetter = useMemo((): Map<string, AppsRung> | null => {
    if (!productiveByOwner) return null;
    const m = new Map<string, AppsRung>();
    for (const [key, deals] of productiveByOwner) {
      const c = computeProductive(deals, range.from, range.to);
      m.set(key, {
        applications: c.appsSent,
        withStatements: c.appsWithStatements,
        askTotal: c.appsAskTotal,
        phantomExcluded: c.appsPhantom,
      });
    }
    return m;
  }, [productiveByOwner, range]);

  // ── Applications sent in this range — the rung's own drill-down ────────────
  // THE EXACT DEALS the Applications rung counted, one row each. Both call
  // countsAsApplicationSent() — literally the same function over the same rows —
  // so the list length IS the rung's number and cannot drift from it.
  //
  // Why this exists: every other figure on the page had a list behind it, and
  // this one did not. "Positive dispositions" lists DISPOSITIONS, so an
  // application that was genuinely SENT appeared nowhere on the page — which is
  // exactly what the owner went looking for on 9/18 and could not find.
  //
  // null = the pipeline read failed. UNREADABLE, never "no applications".
  // No query is added: these are rows productiveDeals already holds.
  const applicationRows = useMemo((): ProductiveDeal[] | null => {
    if (!productiveDeals) return null;
    return productiveDeals
      .filter((d) => countsAsApplicationSent(d, range.from, range.to))
      .sort((a, b) => (b.application_sent_at ?? "").localeCompare(a.application_sent_at ?? ""));
  }, [productiveDeals, range]);

  // The application LINK for each row in that list — every send since the
  // cutover is one, and the stage stamp alone cannot say how far the merchant got.
  const applicationRowIds = useMemo(() => (applicationRows ?? []).map((d) => d.id), [applicationRows]);
  const { linkFor } = useApplicationLinkBoards(applicationRowIds);

  /** The in-range stamps the list and the rung BOTH excluded — kept so the panel
   *  can name them rather than letting a smaller number go unexplained. These
   *  are never offered a chase action: there is no send here to follow up, and
   *  the four live rows are exactly the wasted work the processor's phantom
   *  bucket exists to prevent (MF-2026-0324 SINGING MIMI is one of them). */
  const phantomApplicationRows = useMemo((): ProductiveDeal[] | null => {
    if (!productiveDeals) return null;
    return productiveDeals
      .filter((d) => isPhantomApplicationInRange(d, range.from, range.to))
      .sort((a, b) => (b.application_sent_at ?? "").localeCompare(a.application_sent_at ?? ""));
  }, [productiveDeals, range]);

  // ── WHERE EACH ROW'S LEAD CAME FROM ───────────────────────────────────────
  // Owner, 9/21: "i need some kind of badge or something to know what is
  // real-time, live transfer or setter wavv call". A positive disposition means
  // a different thing per origin, and both tables below were silent about it.
  // ONE RPC for every contact on screen, across both tables, so the badge costs
  // one round trip rather than one per row.
  const { origins } = useDialOrigins(useMemo(() => [
    ...positiveRows.map((row) => row.lead.contact_id),
    ...(applicationRows ?? []).map((d) => d.ghl_contact_id ?? null),
  ], [positiveRows, applicationRows]));

  // ── SIGNED COMES BEFORE STATEMENTS ────────────────────────────────────────
  // Owner, 9/18: "we keep talking about full application, partial application,
  // and then we start looking at bank statements. Somewhere in here, we need to
  // see what applications are signed and which ones are not signed."
  //
  // THREE STATES, NEVER TWO, and this is the expensive part to get wrong. The
  // verdict comes from deal_application_status (already loaded for the phantom
  // cross-check) via signatureFromStatus, which applies the SQL doc-name rule:
  // only 04B MCA PREFILL / 04C MCA PARTIAL / MCA_Merchant_Funding_Application are
  // the application. "MCA — Broker Compensation Disclosure" is NOT — a merchant
  // signed that twice in one day and believed he was done while the application
  // sat unsigned, which is why the rule excludes /disclosure/i before anything
  // else. Nothing here re-implements that; it reads the one answer.
  //
  // UNKNOWN MUST NEVER RENDER AS NOT SIGNED. A failed read, a merchant with no
  // VibeReach contact id, or a sweep that has not covered them yet, is "we don't
  // know" — an UNSIGNED badge is an accusation aimed at whoever was meant to
  // chase the signature.
  const signatureFor = useCallback(
    (d: ProductiveDeal): SignatureState =>
      appStatus
        ? signatureFromStatus(appStatus.get(d.id))
        : signatureUnknown("the application-status read failed this load"),
    [appStatus],
  );

  /** sent / signed / not signed / unknown over the in-range applications — the
   *  header chips. null when the applications themselves are unreadable. */
  const applicationSignatureCounts = useMemo(() => {
    if (!applicationRows) return null;
    let signed = 0, unsigned = 0, unknown = 0;
    for (const d of applicationRows) {
      const kind = signatureFor(d).kind;
      if (kind === "signed") signed++;
      else if (kind === "unsigned") unsigned++;
      else unknown++;
    }
    return { signed, unsigned, unknown };
  }, [applicationRows, signatureFor]);

  /** profiles.id → the display name the rest of the page already resolved for
   *  that setter (staff_directory, falling back to the dial side, flagged when
   *  neither could name them). Folded off productiveRows so the naming ladder
   *  lives in ONE place — a second copy of it is a second thing to drift. */
  const setterNameById = useMemo(
    () => new Map((productiveRows ?? []).map((r) => [r.setterId, r.name])),
    [productiveRows],
  );

  /** The merchants who ALSO carry a positive disposition in this range, keyed
   *  both ways the page matches merchants (GHL contact id, then last-10 phone).
   *  Used to label an applications row that legitimately appears in BOTH panels
   *  — Volcy Marketing, dispositioned Partial Application 11:25 and application
   *  sent 11:30, is one merchant twice, not two merchants. */
  const positiveCallMatch = useMemo(() => {
    const contacts = new Set<string>();
    const phones = new Set<string>();
    for (const r of positiveCalls) {
      if (r.contact_id) contacts.add(r.contact_id);
      const digits = (r.phone ?? "").replace(/\D/g, "").slice(-10);
      if (digits.length === 10) phones.add(digits);
    }
    return (d: ProductiveDeal) => {
      if (d.ghl_contact_id && contacts.has(d.ghl_contact_id)) return true;
      const digits = (d.customer?.phone ?? "").replace(/\D/g, "").slice(-10);
      return digits.length === 10 && phones.has(digits);
    };
  }, [positiveCalls]);

  // ── AN APPLICATION OFF A CALL NOBODY DISPOSITIONED ────────────────────────
  // Built 9/18 because Miami Concierge Network / Rafael Badia sat under
  // Applications sent and NOWHERE in Positive dispositions, and the page could
  // not say why. His only call in range read disposition NULL, seconds NULL,
  // outcome UNKNOWN. The owner asked exactly that question.
  //
  // ⚠ RAFAEL IS NO LONGER AN EXAMPLE OF THIS, AND THE REASON MATTERS. The
  // 9/18 stub re-pull (20260918f) went back to WAVV and found the real record:
  // answered, 1503 seconds — a twenty-five minute call — dispositioned "Full
  // Application" by Catherine. Our mirror had written the row 31 seconds into
  // the dial, while the line was still ringing, and never looked again. She
  // logged it; we lost it. He now carries a TYPED positive and his row shows
  // "also on a call ↑" like any other. Nothing here changed to make that
  // happen — the data stopped being wrong.
  //
  // ⚠ SO THIS CHIP HAS NO LIVE EXAMPLE ON A TODAY RANGE, AND THAT IS NOT
  // EVIDENCE IT IS DEAD. All three of 9/18's applications now match a typed
  // positive. A reader checking this against today's floor will find it firing
  // nowhere and be tempted to delete it. Don't: the condition it catches — an
  // application on file with no dispositioned call behind it — is a real state
  // that recurs, and the 9/18 stub bug is proof the mirror can manufacture it
  // from nothing. Widen the range to find cases, or trust the test.
  //
  // The footnote already warns that "a setter who does not disposition their
  // calls under-reports conversations". This points at the specific instance, on
  // the row, where a manager can act on it: the application is REAL, the call is
  // real, and the logging gap is the coachable thing.
  //
  // THREE ANSWERS, NOT TWO — the distinction is the whole value:
  //   · "positive"       → the merchant is in the table above; already linked.
  //   · "undispositioned"→ calls exist and NONE carries a disposition. This is
  //                        the gap. Amber, and it says what happened.
  //   · "dispositioned"  → a call carries a real, non-positive disposition
  //                        (Not Interested, Voice Message…). Naming that as "no
  //                        disposition" would be a lie about a setter who DID
  //                        log their call, so it gets its own quiet chip.
  //   · nothing          → no call to this merchant in range at all. The
  //                        application may have come from an inbound, a web
  //                        form, or a call outside the window. Silent, because
  //                        an accusation is not available here.
  //
  // Matched the same two ways every merchant match on this page is: GHL contact
  // id first, last-10 phone as the bridge. No query — these are aggRows.
  const applicationCallState = useMemo(() => {
    const byContact = new Map<string, SetterCall[]>();
    const byPhone = new Map<string, SetterCall[]>();
    for (const r of aggRows) {
      if (r.contact_id) {
        const list = byContact.get(r.contact_id);
        if (list) list.push(r); else byContact.set(r.contact_id, [r]);
      }
      const digits = last10(r.phone);
      if (digits) {
        const list = byPhone.get(digits);
        if (list) list.push(r); else byPhone.set(digits, [r]);
      }
    }
    return (d: ProductiveDeal): {
      kind: "positive" | "undispositioned" | "dispositioned" | "none";
      /** The most recent call, for naming a time / a disposition. */
      latest: SetterCall | null;
      calls: number;
      /** kind "positive" ONLY: every positive behind it is DERIVED, so no setter
       *  actually typed one. The logging gap is still open — see the memo on the
       *  chip. False for a typed positive, and meaningless on the other kinds. */
      derivedOnly: boolean;
      /** WHY we would not infer a disposition ourselves, when an application DID
       *  follow the call. Written as a full sentence by 20260918e
       *  (`outcome_followed_refusal`), so it goes straight into the tooltip.
       *  null when no artifact was linked to the call at all. */
      refusal: string | null;
      /** THE CALL THE DERIVATION SITS ON — which is NOT `latest`, and reading the
       *  reason off `latest` is a bug this row has already had.
       *  `disposition_derived_reason` exists only on the derived row, and later
       *  chases routinely bury it: on MF-2026-0323, the ONLY live derivation,
       *  the derived call is 09-08 and four typed "Voice Message" chases follow
       *  it through 09-16. `latest` is therefore a typed row whose reason is
       *  null, and the marker rendered its generic half while silently dropping
       *  the artifact it exists to name. */
      derivedCall: SetterCall | null;
    } => {
      const digits = last10(d.customer?.phone);
      const calls =
        (d.ghl_contact_id ? byContact.get(d.ghl_contact_id) : undefined) ??
        (digits ? byPhone.get(digits) : undefined) ??
        [];
      if (calls.length === 0) {
        return { kind: "none", latest: null, calls: 0, derivedOnly: false, refusal: null, derivedCall: null };
      }
      const latest = [...calls].sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""))[0];
      // ── AND WHY WE DID NOT WORK IT OUT OURSELVES ───────────────────────
      // 20260918e links an artifact to the call that preceded it even where it
      // REFUSES to derive a disposition from it, and states the refusal as a
      // sentence. That completes the answer this chip exists to give: nobody
      // typed a disposition, AND here is why we would not infer one either.
      // The sentences read like "WAVV never recorded this call as answered, so
      // there is no conversation to credit — a pre-filled application can be
      // sent to a merchant nobody spoke to."
      //
      // That one was Rafael Badia's until 20260918f re-pulled his stub row and
      // found a 1503-second call he HAD been dispositioned on; his refusal is
      // now "the setter already dispositioned this call — the typed value
      // wins", which is a different sentence for a different reason. Quoting a
      // live row in a comment is worth doing because it is checkable — which is
      // exactly why it goes stale, and twice on this one merchant in one day.
      //
      // Prefer the link an APPLICATION made, since this table is about
      // applications; an appointment link is the fallback.
      const linked =
        calls.find((c) => c.outcome_followed_refusal && c.outcome_followed_kind === "application_sent") ??
        calls.find((c) => c.outcome_followed_refusal);
      const refusal = linked?.outcome_followed_refusal ?? null;
      // ── A DERIVED POSITIVE DOES NOT CLOSE THE LOGGING GAP ──────────────
      // 20260918d derives a disposition from the application that followed the
      // call, which correctly puts Terrance Smith (MF-2026-0323) in the table
      // above — but it does NOT mean anybody typed a disposition.
      //
      // The example used to read "Rafael Badia", and he has now been WRONG here
      // for two different reasons in one day. First 20260918e gated derivation
      // on answered_at and his row looked unanswered, so he derived nothing.
      // Then 20260918f re-asked WAVV and the row came back 1503 seconds,
      // answered, typed "Full Application" by Catherine — so he STILL derives
      // nothing, but now because a TYPED VALUE WINS, which is the opposite
      // reason. He is not an un-dispositioned call and never was; our mirror
      // wrote the row 31 seconds into the dial and stopped listening.
      //
      // A comment that reaches a true conclusion by a false route is worse than
      // one that is simply wrong, because it survives review. Naming a live
      // merchant is still worth doing — it is checkable, which is the only
      // reason this was caught — but the check has to be re-run whenever the
      // rule OR the underlying row can move, and a mirrored row can move.
      //
      // Collapsing both into one "also on a call" badge silently heals the exact
      // coaching signal this chip was built for, which is why the positives are
      // split by provenance here rather than counted. The Disposition Review tab
      // keeps both facts side by side for the same reason; this row now does too.
      const positives = calls.filter((c) => {
        const d2 = dispositionOf(c);
        return !!d2 && POSITIVE_DISPOSITIONS.includes(d2);
      });
      if (positives.length > 0) {
        return {
          kind: "positive",
          latest,
          calls: calls.length,
          derivedOnly: positives.every(isDerived),
          refusal,
          // Newest first, so if several calls on one merchant ever derive, the
          // reason shown is the one the reader is most likely asking about.
          derivedCall:
            positives.filter(isDerived)
              .sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""))[0] ?? null,
        };
      }
      if (calls.every(isUndispositioned)) {
        return { kind: "undispositioned", latest, calls: calls.length, derivedOnly: false, refusal, derivedCall: null };
      }
      const dispositioned = [...calls]
        .filter((c) => !isUndispositioned(c))
        .sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""))[0];
      return { kind: "dispositioned", latest: dispositioned ?? latest, calls: calls.length, derivedOnly: false, refusal, derivedCall: null };
    };
  }, [aggRows]);

  // ── THE MIRROR CHECKS ITSELF ──────────────────────────────────────────────
  // The rung folds its phantom test from creation facts on the deal row, because
  // gating it on an RPC would paint the unfiltered number first and correct it a
  // beat later — showing the owner a wrong number, which is the failure this
  // whole task exists to close. The cost of that choice is a second copy of a
  // rule, and the only way a copy fails is SILENTLY.
  //
  // So: `appStatus` carries the canonical born_at_application_sent and arrives a
  // moment later anyway. When it does, every in-range stamped deal present in
  // both is compared, and any disagreement is RENDERED on the panel by deal
  // number. Not a console.warn — nine copies of the document-name rule drifted
  // with nothing watching, and one of them was wrong the entire time.
  //
  // Free: no query, one pass over rows both sides already hold. Deals the RPC
  // did not return are skipped, because absence is unknown, not a contradiction.
  //
  // AND THE WATCHDOG REPORTS ITS OWN BLINDNESS. `appStatus` is loaded by
  // loadDeals, a query three hundred lines up whose OR-filter happens to include
  // application_sent_at. Narrow that filter for an unrelated reason and the
  // overlap goes to zero — at which point an "[] divergences" result would mean
  // "I had nothing to look at" while reading exactly like "I looked and found
  // nothing". That is the failure this page keeps having, one level up, in the
  // guard itself. PhantomCheck.unchecked separates the two and the panel prints
  // it; loadDeals carries a matching warning for whoever would break it.
  const phantomMirrorCheck = useMemo(
    () =>
      checkPhantomMirror(
        (productiveDeals ?? []).filter((d) => inRange(d.application_sent_at, range.from, range.to)),
        (d) => d.id,
        (d) => d.deal_number ?? d.customer?.business_name?.trim() ?? `deal ${d.id.slice(0, 8)}`,
        appStatus,
      ),
    [productiveDeals, range, appStatus],
  );

  /** The funnel's Applications count is a jump link into those exact deals. */
  const jumpToApplications = useCallback(() => {
    applicationsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setApplicationsHighlight(true);
    window.setTimeout(() => setApplicationsHighlight(false), 1600);
  }, []);

  /** "What happened" digest — one row per SETTER for the selected range: their
   *  dial work (from the WAVV rows) joined with their pipeline work (from deals).
   *  People only — unattributed lines stay in the by-setter funnel cards. */
  const setterDigest = useMemo(() => {
    const byId = new Map<string, { name: string; calls: SetterCall[] }>();
    for (const r of aggRows) {
      if (!r.setter_id) continue;
      const g = byId.get(r.setter_id) ?? { name: r.setter_name ?? "", calls: [] };
      if (!g.name && r.setter_name) g.name = r.setter_name;
      g.calls.push(r);
      byId.set(r.setter_id, g);
    }
    // Setters with pipeline work but zero dials in range still get a row.
    for (const key of productiveByOwner?.keys() ?? []) {
      if (key !== UNATTRIBUTED_OWNER && !byId.has(key)) byId.set(key, { name: "", calls: [] });
    }
    // Anyone who AUTHORED an app-send in range gets a row too (e.g. the processor
    // sending on someone else's book with zero dials of her own).
    for (const key of appsByAuthor?.keys() ?? []) {
      if (!byId.has(key)) byId.set(key, { name: "", calls: [] });
    }
    const rows = [...byId.entries()].map(([id, g]) => {
      const f = computeFunnel(g.calls);
      const p = computeProductive(productiveByOwner?.get(id) ?? [], range.from, range.to);
      // Apps are credited to the person who SENT them (author), not the assigned
      // book — "what happened" means who did it. Falls back to assigned-book
      // counts only if the author read failed.
      const authored = appsByAuthor?.get(id);
      const apps = appsByAuthor !== null ? (authored?.apps ?? 0) : p.appsSent;
      const askTotal = appsByAuthor !== null ? (authored?.askTotal ?? 0) : p.appsAskTotal;
      return {
        id,
        name: g.name || staffNames[id] || `Setter ${id.slice(0, 6)}…`,
        dials: f.dials, conversations: f.conversations, positives: f.positives,
        appointments: p.appointments, apps, askTotal,
        statementsIn: p.statementsIn,
      };
    });
    rows.sort((a, b) => b.dials - a.dials || b.apps - a.apps);
    return rows;
  }, [aggRows, productiveByOwner, appsByAuthor, staffNames, range]);

  /** MERCHANTS dispositioned as an actual APPLICATION — the numerator for the
   *  industry app-per-conversation band, and shown next to it so the rate never
   *  appears without the count behind it.
   *
   *  It IS the funnel's Partial apps rung, not a second count of the same fact:
   *  reading it off `funnel` means the band and the rung can never print
   *  different numbers for one thing, and it inherits the merchant fold for
   *  free. */
  const applicationDispositions = funnel.partialApps;

  /** How many days the active range covers, as a float. */
  const rangeDays = useMemo(
    () => Math.max((range.to.getTime() - range.from.getTime()) / 86_400_000, 0),
    [range],
  );

  /** Funded advances per rep per 30 days — the shop's side of the "4–8 a month"
   *  band. NULL on a short range ON PURPOSE: multiplying one day of funding by
   *  thirty is not a monthly pace, it is a guess wearing a decimal point. The
   *  page opens on TODAY, so this is null far more often than not, and the UI
   *  says why instead of drawing a number nobody should act on. */
  const repMonthlyPace = useMemo(() => {
    if (!productiveRows || rangeDays < PACE_MIN_DAYS) return null;
    const reps = productiveRows.filter((r) => r.setterId !== UNATTRIBUTED_OWNER);
    if (reps.length === 0) return null;
    const funded = reps.reduce((n, r) => n + r.funded, 0);
    return funded / reps.length / (rangeDays / 30.4);
  }, [productiveRows, rangeDays]);

  /** WHY there is no pace, when there is none. An absence with a reason beats a
   *  blank cell: "too short a range" and "the pipeline read failed" need
   *  completely different responses from the reader. */
  const paceUnavailableReason = useMemo((): string | null => {
    if (repMonthlyPace !== null) return null;
    if (!productiveRows) return "The pipeline side is unreadable this load — unknown, not zero.";
    if (rangeDays < PACE_MIN_DAYS) {
      const d = Math.round(rangeDays);
      return `This range covers ${rangeDays < 1 ? "under a day" : `${d} day${d === 1 ? "" : "s"}`} — too short to read a monthly pace from. Widen it to 30 days to compare against the band.`;
    }
    return "No readable per-rep funding in this range, so there is nothing to compare — unknown, not zero.";
  }, [repMonthlyPace, productiveRows, rangeDays]);

  // ── INDUSTRY COMPARISON: the shop's side of the benchmarks ────────────────
  // DISPLAY ONLY. Every value below is folded from rows the page has ALREADY
  // loaded — no extra query, no book-wide scan. A value the loaded rows cannot
  // support is `null`, which the chip draws grey and labels "no comparable
  // number", never 0 and never a silently-substituted near-miss.
  //
  // The denominators are the whole point of this block, so each one is named:
  //   • contact rate      = CONVERSATIONS ÷ DIALS  (the industry 3–5% band is a
  //                         real-conversation rate per dial — reached a live
  //                         decision-maker and talked — NOT raw human pickups,
  //                         same basis the Conversations funnel rung is judged on)
  //   • app / conversation= application dispositions ÷ conversations
  //   • app → fund        = pipeline funded ÷ pipeline apps sent, both counted
  //                         IN RANGE, which is a cohort mismatch stated in the
  //                         UI: the deals funded this week are usually not the
  //                         deals that applied this week.
  //   • average advance   = amount_funded summed ÷ funded deals, from the SAME
  //                         dealRows fold the Setters tab already uses.
  const industryValues = useMemo((): BenchmarkValues => {
    const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null);

    // Average advance. dealRows null = UNREADABLE, which must stay null rather
    // than collapsing to "$0 average".
    let avgAdvance: number | null = null;
    if (dealRows) {
      let amount = 0, count = 0;
      for (const d of dealRows) {
        if (d.status !== "funded" || !inRange(d.funded_at, range.from, range.to)) continue;
        count++;
        amount += d.amount_funded ?? 0;
      }
      avgAdvance = count > 0 ? amount / count : null;
    }

    return {
      // ÷ scoredDials, not dials: a conversation can only come from a WAVV row
      // (GHL logs no disposition), so dividing by every dial would grade the
      // floor against calls that were never eligible to land in the numerator.
      contact_rate: pct(funnel.conversations, funnel.scoredDials),
      app_per_conversation: pct(applicationDispositions, funnel.conversations),
      app_to_fund_cold: productiveTotals ? pct(productiveTotals.funded, productiveTotals.appsSent) : null,
      avg_advance: avgAdvance,
      deals_per_rep_month: repMonthlyPace,
    };
  }, [applicationDispositions, funnel, dealRows, productiveTotals, range, repMonthlyPace]);

  // ── DISPOSITION REVIEW: real talks with no honest outcome ─────────────────
  // Built from the SAME aggRows every other WAVV tab folds — no extra call
  // query — so this list cannot drift from the funnel it is the exception list
  // for. Newest first: a manager works today's misses, not last week's.
  const reviewCalls = useMemo(
    () => aggRows.filter(needsDispositionReview).sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? "")),
    [aggRows],
  );

  const reviewContactKey = useMemo(
    () => [...new Set(reviewCalls.map((r) => r.contact_id).filter((v): v is string => !!v))].sort().join(","),
    [reviewCalls],
  );

  // The pipeline state of those contacts. A TARGETED read by ghl_contact_id, not
  // a reuse of productiveDeals: a flagged call's merchant may well have a deal
  // whose stamps all fall OUTSIDE the range, and that deal is exactly what the
  // manager needs to see ("7-minute talk, app sent, dispositioned None").
  // Only fetched while the tab is open — it is the one query on this page that
  // nothing else needs.
  const reviewTabActive = tab === "review";
  useEffect(() => {
    if (!reviewTabActive) return;
    const ids = reviewContactKey ? reviewContactKey.split(",") : [];
    if (ids.length === 0) { setReviewDeals({}); setReviewDealsError(null); return; }
    let cancelled = false;
    setReviewDealsLoading(true);
    setReviewDealsError(null);
    void (async () => {
      const { data, error } = await supabase
        .from("deals")
        .select(PRODUCTIVE_DEAL_COLS)
        .in("ghl_contact_id", ids)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) {
        // null, not {} — "we could not read the pipeline" must never render as
        // "this merchant has no deal", which is the opposite conclusion.
        setReviewDeals(null);
        setReviewDealsError(error.message);
      } else {
        const map: Record<string, ProductiveDeal> = {};
        for (const d of (data ?? []) as unknown as ProductiveDeal[]) {
          // Newest deal per contact wins (ordered above); a merchant with two
          // deals is shown by their current one, not by an old closed cycle.
          if (d.ghl_contact_id && !map[d.ghl_contact_id]) map[d.ghl_contact_id] = d;
        }
        setReviewDeals(map);
      }
      setReviewDealsLoading(false);
    })();
    return () => { cancelled = true; };
  }, [reviewTabActive, reviewContactKey]);

  // ── Talk time: the per-LINE clock, and the hour-of-day grid ───────────────
  // Grouped on caller_id — the LINE — because the lines are shared by several
  // seats at once and a per-person split would be fabricated (see the block
  // above TalkRow). One pass off the SAME aggRows the rest of the page uses
  // builds the line totals, the floor total, and the heatmap buckets.
  //
  // DAYS AND HOURS ARE LOCAL, matching the range pills and the Trends chart —
  // the reader's own clock. The call-level timestamps elsewhere on the page are
  // stamped Eastern and labelled as such; the heatmap says which clock it is on
  // in its own caption rather than leaving the two to be conflated.
  //
  // WAVV ROWS ONLY, and this is the one tab where that is the honest scope.
  // Every column here splits answered seconds into human talk vs time spent on
  // a machine, and the concurrency sweep exists to prove that ONE WAVV line is
  // dialed by several seats at once. A GHL click-to-call can do neither: there
  // is no human/machine signal to split its seconds by, so its talk time would
  // land wholly in "machine" — a fabricated number — and a LeadConnector line is
  // not a shared dialer line, so it has nothing to say about concurrency. The
  // tab states its own scope in the caption below.
  const talkRows = useMemo(() => aggRows.filter(isScored), [aggRows]);
  const talkGhlExcluded = aggRows.length - talkRows.length;
  const talk = useMemo(() => {
    interface Acc extends Omit<TalkRow, "lineNo" | "activeDays" | "activeHours" | "longestIdleGapMin" | "idleGapFrom" | "idleGapTo" | "peakConcurrent" | "peakConcurrentHuman"> {
      /** day -> hour -> counts, and the ordered dial starts used for idle gaps. */
      days: Map<string, TalkGridDay>;
      starts: Map<string, number[]>;
      /** Every call's [start,end] span, for the concurrency sweep. */
      spans: { s: number; e: number }[];
      humanSpans: { s: number; e: number }[];
    }
    const acc = new Map<string, Acc>();
    // The whole floor, accumulated alongside so the heatmap can draw it as its
    // own block without a second pass.
    const floorDays = new Map<string, TalkGridDay>();
    const allDays = new Set<string>();
    let minHour = 23;
    let maxHour = 0;

    const touchDay = (map: Map<string, TalkGridDay>, day: string) => {
      let g = map.get(day);
      if (!g) {
        g = { day, dials: new Array<number>(24).fill(0), talkSeconds: new Array<number>(24).fill(0) };
        map.set(day, g);
      }
      return g;
    };

    for (const r of talkRows) {
      const key = r.caller_id ?? "unknown";
      let row = acc.get(key);
      if (!row) {
        row = {
          key,
          callerId: r.caller_id,
          lineLabel: r.caller_label ?? (r.caller_id ? prettyPhone(r.caller_id) : "Unknown number"),
          mappedName: r.setter_name,
          mappedSetterId: r.setter_id,
          dials: 0, connects: 0, humans: 0, conversations: 0,
          talkSeconds: 0, machineSeconds: 0,
          days: new Map(), starts: new Map(), spans: [], humanSpans: [],
        };
        acc.set(key, row);
      }
      row.dials++;

      const secs = r.seconds ?? 0;
      const human = reachedHuman(r);
      if (human) row.humans++;
      if (isConversation(r)) row.conversations++;
      if (r.answered_at) {
        row.connects++;
        // Answered seconds split two ways and never double-counted: a human
        // talk, or time spent on a machine.
        if (human) row.talkSeconds += secs;
        else row.machineSeconds += secs;
      }

      if (!r.started_at) continue;
      const started = new Date(r.started_at);
      const t = started.getTime();
      if (!Number.isFinite(t)) continue;

      // Concurrency evidence needs both ends of the call; rows missing one are
      // simply not swept rather than given an invented duration.
      if (r.ended_at) {
        const e = new Date(r.ended_at).getTime();
        if (Number.isFinite(e) && e > t) {
          row.spans.push({ s: t, e });
          if (human) row.humanSpans.push({ s: t, e });
        }
      }

      const day = ymd(started);
      const hour = started.getHours();
      allDays.add(day);
      if (hour < minHour) minHour = hour;
      if (hour > maxHour) maxHour = hour;

      const grid = touchDay(row.days, day);
      grid.dials[hour]++;
      if (human) grid.talkSeconds[hour] += secs;

      const floor = touchDay(floorDays, day);
      floor.dials[hour]++;
      if (human) floor.talkSeconds[hour] += secs;

      const list = row.starts.get(day);
      if (list) list.push(t); else row.starts.set(day, [t]);
    }

    const rows: TalkRow[] = [...acc.values()]
      .map(({ days, starts, spans, humanSpans, ...row }) => {
        // Longest silence between two consecutive dials, measured WITHIN a day so
        // an overnight break never reads as a 16-hour idle stretch. A day holding
        // a single dial contributes no gap at all.
        let gap: number | null = null;
        let gapFrom: string | null = null;
        let gapTo: string | null = null;
        for (const list of starts.values()) {
          if (list.length < 2) continue;
          list.sort((a, b) => a - b);
          for (let i = 1; i < list.length; i++) {
            const mins = (list[i] - list[i - 1]) / 60000;
            if (gap === null || mins > gap) {
              gap = mins;
              gapFrom = new Date(list[i - 1]).toISOString();
              gapTo = new Date(list[i]).toISOString();
            }
          }
        }
        let activeHours = 0;
        for (const g of days.values()) activeHours += g.dials.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
        return {
          ...row,
          lineNo: 0,   // assigned after the sort below, so it reads 1,2,3 down the table
          activeDays: days.size,
          activeHours,
          longestIdleGapMin: gap,
          idleGapFrom: gapFrom,
          idleGapTo: gapTo,
          peakConcurrent: peakConcurrency(spans),
          peakConcurrentHuman: peakConcurrency(humanSpans),
        };
      })
      .sort((a, b) => b.dials - a.dials)
      .map((r, i) => ({ ...r, lineNo: i + 1 }));

    // The heatmap's own lookup, keyed the same way, so a row and its grid can
    // never fall out of step. The floor gets its own entry under FLOOR_KEY.
    const grids = new Map<string, TalkGridDay[]>();
    for (const [key, a] of acc) {
      grids.set(key, [...a.days.values()].sort((x, y) => x.day.localeCompare(y.day)));
    }
    grids.set(FLOOR_KEY, [...floorDays.values()].sort((x, y) => x.day.localeCompare(y.day)));

    const dayList = [...allDays].sort();
    // Columns are trimmed to the hours the floor actually worked (padded by one
    // on each side) — a full 24-wide grid squeezes the working hours into an
    // unreadable strip. The caption states the window that is drawn.
    const hours: number[] = [];
    if (dayList.length > 0 && minHour <= maxHour) {
      for (let h = Math.max(0, minHour - 1); h <= Math.min(23, maxHour + 1); h++) hours.push(h);
    }
    return { rows, grids, days: dayList, hours };
  }, [talkRows]);

  /** profiles.id → clocked shift for the range. A setter absent from this map
   *  logged no check-in; a NULL map means the clock could not be read at all. */
  const clockedByUser = useMemo((): Map<string, Occupancy> | null => {
    if (timeEntries === null) return null;
    const acc = new Map<string, Occupancy>();
    for (const e of timeEntries) {
      const { minutes, fromClock } = entryMinutes(e);
      if (minutes <= 0) continue;
      const cur = acc.get(e.user_id) ?? { clockedMinutes: 0, daysLogged: 0, allFromClock: true };
      cur.clockedMinutes += minutes;
      cur.daysLogged++;
      cur.allFromClock = cur.allFromClock && fromClock;
      acc.set(e.user_id, cur);
    }
    return acc;
  }, [timeEntries]);

  /** Floor totals — summed from the same line rows the table renders, not
   *  recomputed from aggRows, so the footer always equals its own columns. */
  const talkFloor = useMemo(() => {
    const t = {
      dials: 0, connects: 0, humans: 0, conversations: 0,
      talkSeconds: 0, machineSeconds: 0, activeDays: 0, activeHours: 0,
    };
    const days = new Set<string>();
    for (const r of talk.rows) {
      t.dials += r.dials; t.connects += r.connects; t.humans += r.humans;
      t.conversations += r.conversations; t.talkSeconds += r.talkSeconds; t.machineSeconds += r.machineSeconds;
    }
    // Active days/hours are floor-wide unions, not sums — two lines dialing in
    // the same hour is ONE hour the floor was working, not two.
    for (const g of talk.grids.get(FLOOR_KEY) ?? []) {
      days.add(g.day);
      t.activeHours += g.dials.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    }
    t.activeDays = days.size;
    return t;
  }, [talk.rows, talk.grids]);

  /** The people the dialing lines are mapped to. Used ONLY as the denominator
   *  set for floor occupancy and to caption the clocked-hours table — never to
   *  split talk minutes between them. */
  const dialingSetterIds = useMemo(
    () => new Set(talk.rows.map((r) => r.mappedSetterId).filter((v): v is string => !!v)),
    [talk.rows],
  );

  /** Floor occupancy: every talk minute over every clocked minute of the people
   *  mapped to a dialing line. Honest at this level and only at this level,
   *  because the numerator cannot be split by person. `clockedMinutes` null =
   *  the clock was unreadable; `excludedClockedUsers` are clocked staff who are
   *  not on a dialing line and are therefore left out of the denominator. */
  const floorOccupancy = useMemo(() => {
    if (clockedByUser === null) return null;
    let clockedMinutes = 0;
    let people = 0;
    let allFromClock = true;
    let excludedClockedUsers = 0;
    for (const [userId, occ] of clockedByUser) {
      if (!dialingSetterIds.has(userId)) { excludedClockedUsers++; continue; }
      clockedMinutes += occ.clockedMinutes;
      people++;
      allFromClock = allFromClock && occ.allFromClock;
    }
    return { clockedMinutes, people, allFromClock, excludedClockedUsers };
  }, [clockedByUser, dialingSetterIds]);

  // ── Synergy cohorts, split by product and grouped by setter ───────────────
  // Both tabs are folded here off the SAME loaded rows, so the two funnels can
  // never be reading different snapshots of the table.
  const sourceCohorts = useMemo(() => {
    const build = (leadSource: string) => {
      if (sourceDeals === null) return null;
      const deals = sourceDeals.filter((d) => d.lead_source === leadSource);
      const acc = new Map<string, SourceDeal[]>();
      for (const d of deals) {
        const key = d.assigned_closer_id ?? UNASSIGNED_FILTER;
        const bucket = acc.get(key);
        if (bucket) bucket.push(d);
        else acc.set(key, [d]);
      }
      const groups: PipeGroup[] = [...acc.entries()].map(([key, rows]) => {
        const unassigned = key === UNASSIGNED_FILTER;
        const name = unassigned ? null : (closerNames[key] ?? null);
        return {
          key,
          name: unassigned ? "Unassigned" : (name ?? `Setter · ${key.slice(0, 8)}`),
          unassigned,
          nameUnknown: !unassigned && name === null,
          deals: rows,
          counts: computePipeline(rows, sourceFacts),
        };
      });
      // Unassigned sinks to the bottom; everyone else by cohort size.
      groups.sort((a, b) => {
        if (a.unassigned !== b.unassigned) return a.unassigned ? 1 : -1;
        return b.counts.received - a.counts.received;
      });
      return { deals, counts: computePipeline(deals, sourceFacts), groups };
    };
    return {
      live_transfers: build(SOURCE_TABS.live_transfers.leadSource),
      realtime: build(SOURCE_TABS.realtime.leadSource),
    };
  }, [sourceDeals, closerNames, sourceFacts]);

  // ── Daily trend ───────────────────────────────────────────────────────────
  const trend = useMemo(() => {
    const byDay = new Map<string, { day: string; dials: number; connects: number; human: number; conversations: number; appointments: number }>();
    const touch = (day: string) => {
      let b = byDay.get(day);
      if (!b) { b = { day, dials: 0, connects: 0, human: 0, conversations: 0, appointments: 0 }; byDay.set(day, b); }
      return b;
    };
    for (const r of aggRows) {
      if (!r.started_at) continue;
      const b = touch(ymd(new Date(r.started_at))); // local day, matching the picker
      b.dials++;
      if (r.answered_at) b.connects++;
      // Same voicemail-aware definitions the funnel and scorecard use.
      if (reachedHuman(r)) b.human++;
      if (isConversation(r)) b.conversations++;
    }
    for (const d of dealRows ?? []) {
      if (inRange(d.appointment_at, range.from, range.to) && d.appointment_at) {
        touch(ymd(new Date(d.appointment_at))).appointments++;
      }
    }
    return [...byDay.values()]
      .sort((a, b) => a.day.localeCompare(b.day))
      .map((d) => ({ ...d, label: d.day.slice(5) }));
  }, [aggRows, dealRows, range]);

  // ── Breakdowns ────────────────────────────────────────────────────────────
  // DISPOSITION is scored over WAVV rows only. A disposition is a value a setter
  // TYPES after the call, and the GHL click-to-call UI never asks for one — so
  // folding 470 GHL rows into a "(none)" bucket would invent an under-
  // dispositioning problem out of a source that has no dispositions to give, and
  // would shrink every real disposition's share of the total at the same time.
  //
  // OUTCOME is scored over BOTH, because both sources genuinely report one. The
  // two vocabularies are deliberately left in their own spelling — WAVV's
  // upper-case VOICEMAIL / NO_ANSWER, GHL's lower-case completed / no-answer —
  // so the table shows them as separate rows instead of silently merging two
  // different measurement systems under one label.
  const breakdown = useCallback((field: "disposition" | "outcome") => {
    const rows = field === "disposition" ? aggRows.filter(isScored) : aggRows;
    const counts = new Map<string, number>();
    for (const r of rows) {
      const k = r[field] ?? "(none)";
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const total = rows.length;
    return [...counts.entries()]
      .map(([label, count]) => ({
        label, count,
        pct: total > 0 ? (count / total) * 100 : 0,
        positive: field === "disposition" && POSITIVE_DISPOSITIONS.includes(label),
      }))
      .sort((a, b) => b.count - a.count);
  }, [aggRows]);

  const dispositionBreakdown = useMemo(() => breakdown("disposition"), [breakdown]);
  const outcomeBreakdown = useMemo(() => breakdown("outcome"), [breakdown]);

  // Filter options come from the range slice, so they only ever offer values
  // that actually occur in the data being looked at.
  const numberOptions = useMemo(() => {
    const opts = new Map<string, string>();
    for (const r of aggRows) {
      if (!r.caller_id) continue;
      // A WAVV line is 1:1 with the setter mapped to it, so naming the setter is
      // accurate there. A LeadConnector line is NOT: several people click-to-call
      // from the same number, so it is labelled as the line it is — otherwise
      // whichever row happened to land last would put one person's name on
      // everyone's calls.
      const who = isScored(r) ? (r.setter_name ?? r.caller_label) : r.caller_label;
      opts.set(r.caller_id, `${prettyPhone(r.caller_id)}${who ? ` — ${who}` : ""}`);
    }
    return [...opts.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [aggRows]);

  const setterFilterOptions = useMemo(() => {
    const opts = new Map<string, string>();
    let anyUnassigned = false;
    for (const r of aggRows) {
      if (r.setter_id) opts.set(r.setter_id, r.setter_name ?? "Assigned setter");
      else anyUnassigned = true;
    }
    const list = [...opts.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    // Covers both kinds of missing attribution: a WAVV number nobody is mapped
    // to, and a GHL user with no closers row. Both are setter_id null.
    if (anyUnassigned) list.push([UNASSIGNED_FILTER, "Unattributed calls"]);
    return list;
  }, [aggRows]);

  const dispositionOptions = useMemo(
    () => dispositionBreakdown.map((d) => (d.label === "(none)" ? ["__none__", "(none)"] as const : [d.label, d.label] as const)),
    [dispositionBreakdown],
  );

  /** The known WAVV vocabulary, plus anything new the mirror has started
   *  reporting — so a value that exists in the data is never unfilterable. */
  const outcomeOptions = useMemo(() => {
    const seen = new Set(KNOWN_OUTCOMES);
    for (const r of aggRows) if (r.outcome) seen.add(r.outcome);
    return [...seen].sort();
  }, [aggRows]);

  // Counts what is ACTUALLY applied: effectiveContact, not filterContact, so the
  // badge never advertises a filter the query is ignoring.
  const logFilterCount =
    (filterSource !== "all" ? 1 : 0) +
    (filterSetter !== "all" ? 1 : 0) +
    (filterNumber !== "all" ? 1 : 0) +
    (filterDisposition !== "all" ? 1 : 0) +
    (filterOutcome !== "all" ? 1 : 0) +
    (effectiveContact !== "all" ? 1 : 0) +
    (filterRecording !== "all" ? 1 : 0) +
    (filterMinSeconds.trim() ? 1 : 0) +
    (logSearch.trim() ? 1 : 0);

  const clearLogFilters = useCallback(() => {
    setFilterSource("all");
    setFilterSetter("all");
    setFilterNumber("all");
    setFilterDisposition("all");
    setFilterOutcome("all");
    setFilterContact("all");
    setFilterRecording("all");
    setFilterMinSeconds("");
    setLogSearch("");
    setLogSearchApplied("");
  }, []);

  // ── On-demand recording / transcript ──────────────────────────────────────
  async function fetchRecording(callId: string) {
    setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingRec: true, recError: null } }));
    try {
      const { data, error } = await supabase.functions.invoke("wavv-sync", {
        body: { action: "recording", call_id: callId },
      });
      if (error) throw new Error(error.message);
      if (!data?.ok) {
        setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingRec: false, url: null, recError: data?.error || "No recording available." } }));
        return;
      }
      setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingRec: false, url: data.url ?? null, recError: data.url ? null : "WAVV returned no recording URL." } }));
    } catch (e) {
      setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingRec: false, recError: e instanceof Error ? e.message : "Failed to load the recording" } }));
    }
  }

  async function toggleTranscript(callId: string) {
    const cur = media[callId];
    if (cur?.open) { setMedia((m) => ({ ...m, [callId]: { ...m[callId], open: false } })); return; }
    setMedia((m) => ({ ...m, [callId]: { ...m[callId], open: true, loadingTx: true, txError: null } }));
    try {
      const { data, error } = await supabase.functions.invoke("wavv-sync", {
        body: { action: "transcript", call_id: callId },
      });
      if (error) throw new Error(error.message);
      if (!data?.ok) {
        setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingTx: false, txError: data?.error || "No transcript available yet." } }));
        return;
      }
      setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingTx: false, transcript: data.transcript ?? null, summary: data.summary ?? null } }));
    } catch (e) {
      setMedia((m) => ({ ...m, [callId]: { ...m[callId], loadingTx: false, txError: e instanceof Error ? e.message : "Failed to load the transcript" } }));
    }
  }

  // ── Derived banner conditions ─────────────────────────────────────────────
  const keyInvalid = syncState?.key_invalid === true || syncState?.last_status === "key_invalid";
  // Zero rows ACROSS BOTH SOURCES. The count comes from the union view, so the
  // banner below can no longer claim "waiting for first sync" while GHL
  // click-to-calls are sitting in the log — if any call from either dialer has
  // ever been recorded, this is false.
  const neverSynced = (totalRowsEver ?? 0) === 0;
  const emptyRange = !neverSynced && aggRows.length === 0 && !loading;
  const logPages = logCount === null ? 0 : Math.ceil(logCount / LOG_PAGE_SIZE);
  const visibleTabs = TABS.filter((t) => (!t.adminOnly || canManageNumbers) && (!t.superOnly || isSuperAdmin));
  /** The Synergy tabs read `deals`, not WAVV — so every WAVV banner below is
   *  suppressed on them. A stale dialer sync says nothing about a lead cohort,
   *  and showing it there would be a warning about the wrong data source. */
  const sourceTabActive = isSourceTab(tab);
  /** Assignments also reads `deals`, so it too renders outside the WAVV gate and
   *  suppresses the dialer banners. */
  const dealsTabActive = sourceTabActive || tab === "assignments";
  /** Dial Ceiling is WAVV data, but it is aggregated SERVER-SIDE by its own RPCs
   *  rather than folded from this page's paged pull. So the sync-health banners
   *  (invalid key, never synced, missing attribution) still apply to it — a stale
   *  mirror makes its numbers stale too — while the two banners about THIS page's
   *  fold (its load error, its 20k row ceiling) do not, and showing them there
   *  would be a warning about numbers that tab never reads. */
  const ceilingTabActive = tab === "dial_ceiling";
  /** Managers see everyone's book behind a picker; a closer sees only their own.
   *  A UI scope, not a permission — RLS is what actually governs the rows. */
  const canSeeAllAssignments = isAdmin || isSuperAdmin;

  function sortBy(key: SortKey) {
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));
  }

  return (
    <div className="p-4 sm:p-6 space-y-5">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <PhoneIcon className="w-6 h-6 text-mint-green" /> Setter Performance
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1 max-w-3xl text-sm">
            Every outbound dial the floor makes, from <span className="font-medium">both</span> dialers: the{" "}
            <span className="font-medium">WAVV dialer</span> (embedded in VibeReach, mirrored here every 10 minutes)
            and <span className="font-medium">GHL/LeadConnector click-to-calls</span> placed from the Revenue Playbook
            — unioned and de-duplicated, then joined to pipeline outcomes from{" "}
            <span className="font-medium">Deals</span>. GHL calls carry no disposition, so they count as dials and
            connects and are left out of the conversation and positive rates on{" "}
            <span className="font-medium">both sides</span> rather than scored as zeros.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {syncMsg && (
            <span className={`text-sm ${syncMsg.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}`}>
              {syncMsg.text}
            </span>
          )}
          <div className="text-right">
            <button className="btn btn-sm btn-primary gap-2" onClick={syncNow} disabled={syncing}>
              <ArrowPathIcon className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing…" : "Sync now"}
            </button>
            <div className="text-xs text-gray-400 mt-1">
              Last sync {sinceText(syncState?.last_sync_at ?? null)}
            </div>
          </div>
        </div>
      </div>

      {/* ── Range picker (applies to EVERY tab) ── */}
      {/* One segmented control, not five loose buttons: a single bordered track,
          evenly sized segments, the active one filled in the brand mint. */}
      <div className="relative flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          role="group"
          aria-label="Date range"
          className="inline-flex items-center gap-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-100/60 dark:bg-gray-800/50 p-1"
        >
          {(Object.keys(RANGE_LABELS) as RangeKey[]).map((k) => {
            const active = rangeKey === k;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={active}
                aria-haspopup={k === "custom" ? "dialog" : undefined}
                aria-expanded={k === "custom" ? calOpen : undefined}
                onClick={() => {
                  setRangePinned(true);
                  setWidenedFrom(null);
                  setRangeKey(k);
                  // "Pick dates" opens the calendar; clicking it again while it
                  // is open closes it, so the same button gets you back out.
                  setCalOpen(k === "custom" ? !(rangeKey === "custom" && calOpen) : false);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? "bg-mint-green text-gray-900 shadow-sm"
                    : "text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/60"
                }`}
              >
                {RANGE_LABELS[k]}
              </button>
            );
          })}
        </div>

        {/* The calendar hangs off the button group rather than replacing it, so
            the chosen span stays readable while you are picking. */}
        {rangeKey === "custom" && calOpen && (
          <DayRangeCalendar
            from={customFrom}
            to={customTo}
            maxDay={ymd(localDayStart(0))}
            onPick={(f, t) => { setRangePinned(true); setCustomFrom(f); setCustomTo(t); }}
            onClose={() => setCalOpen(false)}
          />
        )}

        <span className="text-xs text-gray-400">
          {range.from.toLocaleDateString()} – {new Date(range.to.getTime() - 1).toLocaleDateString()} (your local days)
        </span>
      </div>

      {/* ── Banners (WAVV-side only — see dealsTabActive) ── */}
      {!dealsTabActive && keyInvalid && (
        <div className="alert alert-error">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <div>
            <div className="font-semibold">WAVV API key invalid — the sync cannot pull calls.</div>
            <div className="text-sm opacity-90">
              Update <code>WAVV_API_KEY</code> in the Supabase vault. Until then this page can only show calls
              that were already mirrored; anything below may be stale or incomplete — it is not a report that
              the floor was quiet.
              {syncState?.last_error ? <div className="mt-1 opacity-80">{syncState.last_error}</div> : null}
            </div>
          </div>
        </div>
      )}

      {/* ── THE SYNC FAILED FOR A REASON THAT IS NOT THE KEY ─────────────────
          Until now only key_invalid raised a banner, so ANY other sync failure
          was invisible here: the header said "Last sync 2 minutes ago" in grey
          and the page rendered whatever had already been mirrored. That is
          precisely what happened on 2026-09-18 — a broken trigger (20260918g)
          made every upsert fail for 25 minutes while the floor kept dialling,
          and this page showed a quiet, healthy-looking scorecard throughout.
          A stalled mirror is not a quiet floor. */}
      {!dealsTabActive && !keyInvalid && syncState?.last_status === "error" && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <div>
            <div className="font-semibold">The WAVV sync last failed — calls after that point may be missing.</div>
            <div className="text-sm opacity-90">
              Everything below is what was mirrored BEFORE the failure. It is not a report that the floor was
              quiet. The sync does not advance its watermark past calls it could not read, so nothing is lost —
              a successful run picks up from where it stopped.
              {syncState.last_error ? <div className="mt-1 opacity-80">{syncState.last_error}</div> : null}
            </div>
          </div>
        </div>
      )}

      {/* ── FROZEN CALLS ─────────────────────────────────────────────────────
          A row written while the line was still ringing keeps answered_at,
          seconds and outcome empty forever — byte-identical to a dial nobody
          picked up. So it does not read as a broken record, it reads as a
          setter who missed. Measured: two of these turned out to be a 25-minute
          and a 13-minute conversation, both dispositioned by the setter.
          Shown here because the recovery job is automatic but its FAILURES were
          previously visible only in a database view nobody opens.

          Two volumes, chosen by whether anything is still ACTIONABLE — not by
          age, and not by count. While any stub is still an open question a sync
          might yet resolve it, so the full warning stands. Once every remaining
          one has been asked about and WAVV has nothing either, no future sync
          changes the number: it would otherwise shout the same unactionable
          total every day forever, which is how a banner teaches people to stop
          reading banners. It stays VISIBLE at a quieter volume because those
          rows really are excluded from every count on this page, and somebody
          reconciling a total needs to be able to find that out. A single new
          recoverable stub flips it straight back to the loud form. */}
      {!dealsTabActive && stubs && stubs.total > 0 && stubs.total > stubs.unrecoverable && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <div>
            <div className="font-semibold">
              {stubs.total.toLocaleString()} call{stubs.total === 1 ? "" : "s"} never finalised
              {stubs.unrecoverable > 0 && ` — ${stubs.unrecoverable.toLocaleString()} of them unrecoverable`}
            </div>
            <div className="text-sm opacity-90">
              These rows show no answer, no duration and no outcome because the mirror caught them mid-dial.
              They look exactly like calls nobody picked up, so treat them as UNKNOWN, never as a miss by whoever
              dialled.{" "}
              {stubs.unrecoverable > 0
                ? `${stubs.unrecoverable.toLocaleString()} ${stubs.unrecoverable === 1 ? "has" : "have"} been re-requested from WAVV, which has no final record for ${stubs.unrecoverable === 1 ? "it" : "them"} either — genuinely unfinished, not lost by us.`
                : "They are re-requested from WAVV automatically on every sync."}
              {stubs.total > stubs.unrecoverable &&
                ` ${(stubs.total - stubs.unrecoverable).toLocaleString()} ${stubs.total - stubs.unrecoverable === 1 ? "is" : "are"} still an open question.`}
            </div>
          </div>
        </div>
      )}

      {/* Every remaining stub has been asked about and WAVV has nothing either,
          so there is nothing to act on and no sync will move the number. Stated
          once, quietly, because the exclusion is real. */}
      {!dealsTabActive && stubs && stubs.total > 0 && stubs.total === stubs.unrecoverable && (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {stubs.total.toLocaleString()} call{stubs.total === 1 ? "" : "s"}
          {stubDateSpan(stubs.oldest, stubs.newest)} never finalised and never will —{" "}
          {stubs.total === 1 ? "it was" : "they were"} re-requested from WAVV, which has no record
          of {stubs.total === 1 ? "it" : "them"} either. {stubs.total === 1 ? "It is" : "They are"}{" "}
          excluded from every count on this page.
        </p>
      )}

      {!dealsTabActive && !ceilingTabActive && loadError && (
        <div className="alert alert-error">
          <ExclamationTriangleIcon className="w-5 h-5" />
          <span>Could not read setter performance: {loadError}</span>
        </div>
      )}

      {!dealsTabActive && !loading && neverSynced && !loadError && (
        <div className="alert">
          <InformationCircleIcon className="w-5 h-5" />
          <span>
            Waiting for first sync — no outbound calls have been recorded by either dialer yet.
            {keyInvalid ? " Fix the API key above, then press Sync now." : " Press Sync now, or wait for the 10-minute cron."}
          </span>
        </div>
      )}

      {!dealsTabActive && !ceilingTabActive && aggregateTruncated && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5" />
          <span>
            This range holds <strong>{(rangeTotal ?? 0).toLocaleString()}</strong> calls — more than the{" "}
            {AGG_ROW_CAP.toLocaleString()}-call ceiling, so the funnel, scorecard, charts and breakdowns
            cover only the {aggRows.length.toLocaleString()} most recent calls in it. Narrow the range for
            exact totals. (The call log is queried separately and stays exact.)
          </span>
        </div>
      )}

      {/* ── Non-setter dials — excluded, and therefore stated ──────────────────
          Khalil Lyons is tech support, not a setter. Before this, his 3 calls
          showed as an "unlinked" setter, which reads as an attribution defect
          and invites someone to fix it by linking him — making support calls
          count as sales activity forever. They are now excluded by
          public.dial_metric_exclusions. An exclusion nobody can see is just
          under-reporting with extra steps, so it gets a line. */}
      {!dealsTabActive && !loading && excludedDials === null && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <span className="text-sm">
            Could not check the non-setter exclusion list, so this page cannot say whether any
            dials were left out of these numbers.
          </span>
        </div>
      )}
      {!dealsTabActive && !loading && excludedDials !== null && excludedDials.length > 0 && (
        <div className="alert alert-info">
          <InformationCircleIcon className="w-5 h-5 shrink-0" />
          <div className="text-sm">
            <span className="font-semibold">
              {excludedDials.length.toLocaleString()} call{excludedDials.length === 1 ? "" : "s"} excluded
              (non-setter)
            </span>{" "}
            — not counted in any number on this page.{" "}
            {Array.from(
              excludedDials.reduce((m, e) => m.set(e.person, (m.get(e.person) ?? 0) + 1), new Map<string, number>()),
            )
              .sort((a, b) => b[1] - a[1])
              .map(([person, n]) => `${person} (${n})`)
              .join(", ")}
            .{" "}
            <span className="opacity-70">
              {Array.from(new Set(excludedDials.map((e) => e.reason).filter(Boolean))).join(" ")}
            </span>
          </div>
        </div>
      )}

      {/* ── Attribution notice — permanent, not a bug to be fixed by a reparse ── */}
      {!dealsTabActive && !loading && aggRows.length > 0 && !anyAttributed && (
        <div className="alert alert-info">
          <InformationCircleIcon className="w-5 h-5 shrink-0" />
          <div className="text-sm">
            <div className="font-semibold">No outbound number is assigned to a setter yet.</div>
            WAVV's call records carry no per-agent field, so dials are attributed by the number they were
            placed FROM. Until a number is assigned{canManageNumbers ? <> in the <b>Numbers</b> tab</> : " by an admin"},
            each one shows as its own row — that is missing attribution, not one person doing all the dialing.
          </div>
        </div>
      )}

      {/* ── Tabs ── */}
      <div className="border-b border-gray-200 dark:border-gray-700">
        <nav className="flex gap-1 -mb-px overflow-x-auto">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const isActive = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                  isActive
                    ? "border-mint-green text-mint-green"
                    : "border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 hover:border-gray-300 dark:hover:border-gray-600"
                }`}
              >
                <Icon className="w-4 h-4" />
                {t.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* ═══════════ SYNERGY LEAD TABS (deals, not WAVV) ═══════════ */}
      {/* Rendered BEFORE the WAVV loading gate on purpose: these read `deals`,
          so a slow or broken dialer sync must not blank them. */}
      {/* isSourceTab() is called inline (not via sourceTabActive) so TypeScript
          narrows `tab` for the lookups below — no casts. */}
      {tab === "audit" && <CallAuditTab />}
      {tab === "operations" ? (
        /* Operations — the setter's single-merchant console. It resolves ONE
           merchant (deep link or manual phone) via usePlaybookContact and reads
           `deals`, so it renders here OUTSIDE the WAVV loading gate: a slow or
           broken dialer sync must not blank the working screen, and the WAVV
           sync banners say nothing about it. It ignores the date range entirely. */
        <SetterOpsTab />
      ) : tab === "assignments" ? (
        /* Assignments — the per-setter WORKLIST, not a report. Reads `deals`, so
           it renders here alongside the lead-source tabs rather than behind the
           WAVV gate, and it deliberately ignores the date range above: a book is
           not a window. Scope is enforced inside the panel (a closer sees only
           their own assigned_closer_id) on top of the deals RLS. */
        <AssignmentsPanel viewerId={effectiveUserId} canSeeAll={canSeeAllAssignments} />
      ) : tab === "dial_ceiling" ? (
        /* Dial Ceiling — per-setter OCCUPANCY and the honest-conversation read.
           It calls its own server-side RPCs, so it renders outside the WAVV
           loading gate: the page's paged fold is neither its input nor its
           limit, and waiting on that fold would only delay it. The RANGE is
           shared — the same picker every other tab honours. */
        <DialCeilingPanel
          fromIso={fromIso}
          toIso={toIso}
          rangeLabel={rangeLabelText}
          targetFor={targetFor}
          // The pipeline half. Computed ON THIS PAGE and handed down so the
          // Funnel tab and this tab read the same rows; the panel re-derives
          // nothing. It renders as its OWN card below the dial-side sections
          // and is never summed into them.
          productive={productiveRows}
          productiveError={productiveError}
          productiveLoading={productiveLoading}
          productiveTruncated={productiveTruncated}
          // Same rule as `productive`: the industry read is computed ONCE on
          // this page and handed down, so the Funnel tab and this tab can never
          // print two different per-rep paces.
          repMonthlyPace={repMonthlyPace}
          paceUnavailableReason={paceUnavailableReason}
        />
      ) : isSourceTab(tab) ? (
        /* The cohort funnel and the DAY-BY-DAY table are siblings, not parent
           and child, for one reason: the daily table carries its OWN range (it
           starts at 2026-09-14, where the product started) and its own reads.
           Nesting it inside SourceFunnelPanel would put it behind that panel's
           loading / error / "no leads in this range" early returns — and the
           empty-cohort case is exactly the one the owner most needs the daily
           table for, because a dead vendor pipe is a finding. */
        <div className="space-y-5">
          <SourceFunnelPanel
            // Keyed by tab so the closer filter resets when you switch products —
            // a closer who works transfers may have no real-time leads at all.
            key={tab}
            def={SOURCE_TABS[tab]}
            cohort={sourceCohorts[tab]}
            loading={sourceDealsLoading}
            error={sourceDealsError}
            truncated={sourceDealsTruncated}
            factsError={sourceFactsError}
            targetFor={targetFor}
            rangeLabel={rangeLabelText}
            anyNameUnknown={sourceCohorts[tab]?.groups.some((g) => g.nameUnknown) ?? false}
          />
          <SourceDailyTable key={`daily-${tab}`} def={SOURCE_TABS[tab]} />
        </div>
      ) : loading ? (
        <div className="flex items-center gap-2 text-gray-400 text-sm">
          <span className="loading loading-spinner loading-sm" /> Loading WAVV calls…
        </div>
      ) : (
        <>
          {/* ═══════════════ FUNNEL ═══════════════ */}
          {tab === "funnel" && (
            /* The productive-contacts card sits OUTSIDE the emptyRange branch:
               it reads `deals`, not WAVV, so a range with no mirrored dials can
               still hold real pipeline work — and "no dials" must never blank
               the one panel that would prove it. */
            <div className="space-y-5">
            {emptyRange ? <EmptyRange total={totalRowsEver} /> : (
              <>
                {/* WHERE THE WORK CAME FROM, above the totals it explains. The
                    floor's dial count and the floor's positives are two numbers
                    nobody had a reason to put side by side; this is the row that
                    says which origins turn one into the other. */}
                <DialOriginsPanel from={range.from} to={range.to} rangeLabel={rangeLabelText} />
                {/* Floor totals */}
                <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                  {[
                    { label: "Dials", value: funnel.dials, fmt: (v: number) => v.toLocaleString(), help: `Outbound call rows in this range, both dialers.${funnel.ghlDials > 0 ? ` ${funnel.scoredDials.toLocaleString()} WAVV + ${funnel.ghlDials.toLocaleString()} GHL/LeadConnector.` : ""}` },
                    { label: "Connects", value: funnel.connects, fmt: (v: number) => v.toLocaleString(), help: "The line picked up — includes answering machines. WAVV answer timestamp, or a GHL call_status of completed / voicemail." },
                    { label: "Humans", value: funnel.humans, fmt: (v: number) => v.toLocaleString(), help: "Answered and not a voicemail/no-answer — WAVV's own human flag is not used. WAVV rows only; GHL reports no human-vs-machine signal." },
                    { label: "Conversations", value: funnel.conversations, fmt: (v: number) => v.toLocaleString(), help: CONVERSATION_HELP },
                    { label: "Talk time", value: funnel.talkSeconds, fmt: hms, help: "Total seconds across every dial in range" },
                    { label: "Unique leads", value: funnel.uniqueLeads, fmt: (v: number) => v.toLocaleString(), help: "Distinct merchant phone numbers dialed" },
                  ].map((kpi) => (
                    <div key={kpi.label} className="card shadow-sm" title={kpi.help}>
                      <div className="card-body p-4">
                        <div className="text-xs uppercase tracking-wide text-gray-400">{kpi.label}</div>
                        <div className="text-xl font-semibold text-gray-900 dark:text-white">
                          {kpi.value === null ? <Metric value={null} /> : kpi.fmt(kpi.value)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* ── "What happened" — one row per setter for this range: dials →
                    conversations → positives, plus the pipeline outcomes (appts,
                    apps + $ added, statements in). The daily read-at-a-glance. */}
                {setterDigest.length > 0 && (
                  <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
                    <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-2">
                      What happened — by setter
                    </h3>
                    <div className="overflow-x-auto">
                      <table className="min-w-full text-sm">
                        <thead>
                          <tr className="text-[10px] uppercase tracking-wide text-gray-400">
                            <th className="px-3 py-1.5 text-left">Setter</th>
                            <th className="px-3 py-1.5 text-right">Dials</th>
                            <th className="px-3 py-1.5 text-right">Conversations</th>
                            <th className="px-3 py-1.5 text-right" title="MERCHANTS this setter got a positive disposition from — not calls. A merchant called back twice is one positive.">Positives</th>
                            <th className="px-3 py-1.5 text-right">Appts</th>
                            <th className="px-3 py-1.5 text-right" title="Credited to the person who SENT the application (not the assigned book)">Apps sent</th>
                            <th className="px-3 py-1.5 text-right">$ added</th>
                            <th className="px-3 py-1.5 text-right" title="Deals whose bank statements arrived in this range (assigned to this setter)">Stmts in</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                          {setterDigest.map((r) => (
                            <tr key={r.id}>
                              <td className="px-3 py-1.5 font-semibold text-gray-900 dark:text-white">{r.name}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.dials.toLocaleString()}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.conversations.toLocaleString()}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.positives.toLocaleString()}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.appointments.toLocaleString()}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.apps.toLocaleString()}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                                {r.askTotal > 0 ? `$${Math.round(r.askTotal).toLocaleString()}` : "—"}
                              </td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{r.statementsIn.toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Grouping sub-toggle — a control INSIDE this panel, not a page tab. */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs uppercase tracking-wide text-gray-400">Group the funnel by</span>
                    <div role="tablist" aria-label="Funnel grouping" className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-100/60 dark:bg-gray-800/50 p-0.5">
                      {FUNNEL_VIEWS.map((v) => (
                        <button
                          key={v.id}
                          role="tab"
                          aria-selected={funnelView === v.id}
                          onClick={() => setFunnelView(v.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                            funnelView === v.id
                              ? "bg-white text-gray-900 dark:text-white shadow-sm"
                              : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                          }`}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* Combined keeps its legend inside the card header, as it always has. */}
                  {funnelView !== "combined" && <RagLegend />}
                </div>

                {/* ── Combined: the team-wide funnel, unchanged ── */}
                {funnelView === "combined" && (
                  <FunnelCard
                    calls={aggRows}
                    title="Dial funnel (outbound)"
                    icon
                    targetFor={targetFor}
                    headerRight={<RagLegend />}
                    onPositivesClick={jumpToPositives}
                    onApplicationsClick={jumpToApplications}
                    appsForScope={appsRungCombined}
                  >
                    <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-2 text-xs text-gray-500 dark:text-gray-400 space-y-1">
                      <div>
                        <span className="font-semibold text-gray-700 dark:text-gray-200">Conversation</span> = the setter
                        reached a live person and dispositioned the call — Interested, Not Interested, Appointment Set,
                        Callback, Full Application or Do Not Contact. <b>Voicemails are excluded.</b> Neither call
                        length nor WAVV's <code>human</code> flag is used: voicemails run long and get flagged human,
                        and real talks sometimes do not.
                      </div>
                      <div className="opacity-90">
                        These counts come from setter dispositions, so a setter who does not disposition their calls
                        under-reports conversations.
                      </div>
                    </div>

                    <p className="text-xs text-gray-400">
                      Thresholds come from <code>platform_settings.ph_dialer_kpi_targets</code>. A rate marked
                      with <span className="font-semibold">·</span> has no stored threshold and is judged against a
                      built-in default. A rate with no threshold at all renders grey — never green.
                      {targets === null && <span className="text-amber-600 dark:text-amber-400"> Targets could not be read this load, so stored thresholds are not in play.</span>}
                    </p>
                  </FunnelCard>
                )}

                {/* ── By setter: one compact funnel per setter (unassigned lines
                       keep their own card, titled with the line) ── */}
                {funnelView === "setter" && (
                  funnelGroups.length === 0 ? (
                    <div className="alert">
                      <InformationCircleIcon className="w-5 h-5" />
                      <span>No calls in this range can be grouped by setter.</span>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
                        {funnelGroups.map((g) => {
                          // Deals attribute to a SETTER, not to a phone line — so an
                          // unassigned NUMBER card gets no Applications rung
                          // (undefined → omitted). A real setter reads its own book
                          // from appsBySetter; null there means the pipeline read
                          // failed and the rung draws "—".
                          const setterId = g.key.startsWith("setter:") ? g.key.slice("setter:".length) : null;
                          const appsForScope: AppsRung | null | undefined = setterId
                            ? (appsBySetter === null ? null : (appsBySetter.get(setterId) ?? { applications: 0, withStatements: 0, askTotal: 0, phantomExcluded: 0 }))
                            : undefined;
                          return (
                            <FunnelCard
                              key={g.key}
                              calls={g.calls}
                              title={g.title}
                              subtitle={g.subtitle}
                              badge={g.unassigned ? "unassigned" : undefined}
                              targetFor={targetFor}
                              compact
                              appsForScope={appsForScope}
                            />
                          );
                        })}
                      </div>
                      <p className="text-xs text-gray-400">
                        {funnelGroups.length.toLocaleString()} card{funnelGroups.length === 1 ? "" : "s"} with dials in this
                        range, sorted by dials. Each runs the same funnel definition and the same thresholds as the combined
                        view. A card marked <span className="text-amber-600 dark:text-amber-400 font-medium">unassigned</span>{" "}
                        is a NUMBER nobody is mapped to — assign it on the Numbers tab and its dials move to that person.
                      </p>
                    </>
                  )
                )}

                {/* ── HOW THE FUNNEL COMPARES TO THE INDUSTRY ──────────────
                    The funnel above is measured; these are the outside bands
                    it can be read against. They are a SECOND OPINION, not a
                    target: nothing here recolours a KPI, and the palette is
                    deliberately narrower (green/amber/grey, never red) so a
                    rule of thumb is never mistaken for the owner's threshold.
                    Every tile is folded from rows already loaded — no query
                    was added to draw this. */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                      <ScaleIcon className="w-5 h-5 text-mint-green" /> This funnel vs the industry
                    </h2>
                    <BenchmarkLegend />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                    <BenchmarkTile
                      id="contact_rate"
                      value={industryValues.contact_rate ?? null}
                      label="Contact rate (cold dial)"
                      basis={`${funnel.conversations.toLocaleString()} conversations ÷ ${funnel.scoredDials.toLocaleString()} WAVV dials · per dial — real conversations reaching a decision-maker, not raw pickups.${funnel.ghlDials > 0 ? ` ${funnel.ghlDials.toLocaleString()} GHL click-to-call${funnel.ghlDials === 1 ? " is" : "s are"} excluded from both sides: GHL logs no disposition.` : ""}`}
                    />
                    <BenchmarkTile
                      id="app_per_conversation"
                      value={industryValues.app_per_conversation ?? null}
                      label="Applications per conversation"
                      basis={`${applicationDispositions.toLocaleString()} application${applicationDispositions === 1 ? "" : "s"} taken on a call (${APPLICATION_DISPOSITIONS.join(" / ")}) ÷ ${funnel.conversations.toLocaleString()} conversations. Counted per merchant PER DISPOSITION, not per call: a merchant called twice about the same thing is one, but a merchant who gives a partial and later a full is two real application events.`}
                      caveat={
                        applicationDispositions === 0 && funnel.conversations > 0
                          ? "No application disposition in range — an app taken and logged as something else scores zero here."
                          : undefined
                      }
                    />
                    <BenchmarkTile
                      id="app_to_fund_cold"
                      value={industryValues.app_to_fund_cold ?? null}
                      label="Application → funded"
                      basis={
                        productiveTotals
                          ? `${productiveTotals.funded.toLocaleString()} funded ÷ ${productiveTotals.appsSent.toLocaleString()} applications sent, both stamped in this range.`
                          : "Pipeline read unavailable this load."
                      }
                      caveat="Different deals: what funded this range mostly applied earlier. Read it over a long range, never over a day."
                    />
                    <BenchmarkTile
                      id="avg_advance"
                      value={industryValues.avg_advance ?? null}
                      label="Average advance"
                      basis="Sum of amount_funded ÷ deals funded in this range."
                      caveat={dealsError ? "Deals unreadable this load — unknown, not $0." : undefined}
                    />
                  </div>
                  <p className="text-[11px] text-gray-500 dark:text-gray-400">
                    <b>The industry's #1 leak is the same as this shop's:</b>{" "}
                    {INDUSTRY_BENCHMARKS.statements_leakage.band.toLowerCase()} — merchants who apply and then
                    never send bank statements. That loss lands between the two middle tiles, and the deals
                    sitting in it are worked from <b>Doc Review</b> and the Revenue Playbook, not from here.
                  </p>
                </div>

                {/* ── Positive dispositions, call by call ── */}
                <div
                  ref={positivesRef}
                  className={`card border shadow-sm scroll-mt-4 transition-colors ${
                    positivesHighlight ? "border-mint-green" : "border-gray-200 dark:border-gray-700"
                  }`}
                >
                  <div className="card-body p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                          <CheckCircleIcon className="w-5 h-5 text-mint-green" /> Positive dispositions
                          <span className="shrink-0 rounded-full border border-mint-green/30 bg-mint-green/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-mint-green">
                            per merchant
                          </span>
                        </h2>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-3xl">
                          Counted by <b>merchant</b>, not by call — one merchant called back twice is <b>one</b>{" "}
                          callback. Every call is still here: a folded row says <b>“N calls”</b> and opens to show
                          each one. The <b>chips</b> count a merchant once <b>per disposition</b> they carried, so a
                          merchant who took a partial in the morning and a full in the afternoon shows under both —
                          two real events, one row below. That is why the {APPLICATION_DISPOSITIONS.length}{" "}
                          application chips can add up to more than the number of rows, and why they sum to{" "}
                          <b>Apps taken on the call</b> in the funnel.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {positiveCounts.map((p) => (
                          <span
                            key={p.disposition}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                              p.count > 0 ? RAG_CHIP.green : RAG_CHIP.none
                            }`}
                            title={
                              `${p.count.toLocaleString()} merchant${p.count === 1 ? "" : "s"} carried "${p.disposition}" in this range — counted once each, however many times they were called. ` +
                              `A merchant who was dispositioned TWO different ways (a partial in the morning, a full in the afternoon) appears under BOTH chips, because that is two real events; they still get one row in the table below, which names the progression. ` +
                              (APPLICATION_DISPOSITIONS.includes(p.disposition)
                                ? `This is one of the ${APPLICATION_DISPOSITIONS.length} application chips, and together they sum to "Apps taken on the call" in the funnel above — same rows, same merchant key, same typed-only rule. `
                                : "") +
                              (p.derived > 0
                                ? `${p.derived.toLocaleString()} more ${p.derived === 1 ? "is" : "are"} DERIVED — inferred from an application the setter sent after an answered call they never dispositioned — and ${p.derived === 1 ? "is" : "are"} deliberately NOT in the number on this chip.`
                                : "")
                            }
                          >
                            {p.disposition}
                            <b className="tabular-nums">{p.count.toLocaleString()}</b>
                            {p.derived > 0 && (
                              <b className="tabular-nums text-amber-600 dark:text-amber-400">
                                +{p.derived.toLocaleString()} derived
                              </b>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>

                    {positiveRows.length === 0 ? (
                      <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 text-sm text-gray-500 dark:text-gray-400">
                        <b className="text-gray-700 dark:text-gray-200">No positive dispositions in this range.</b> Every
                        dial was dispositioned something else, or left undispositioned — an undispositioned call never
                        counts here, so this can read empty on a day that had real interest.
                      </div>
                    ) : (
                      <>
                        {positiveDealsError && (
                          <div className="alert alert-warning text-sm">
                            <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                            <span>
                              <b>Merchant columns unreadable this load</b> ({positiveDealsError}) — Business,
                              Amount requested and Monthly revenue show “—”, which means <b>unknown</b>, never
                              "this merchant asked for nothing".
                            </span>
                          </div>
                        )}
                        <div className={TABLE_WRAP}>
                          <table className={TABLE}>
                            <thead className={THEAD}>
                              <tr>
                                <th className={TH}>Time (ET)</th>
                                {/* Next to the timestamp on purpose: when two
                                    calls to one merchant differ only in when
                                    they happened, how LONG they ran is the thing
                                    that tells them apart. */}
                                <th className={TH_NUM} title="How long the call ran, from the dialer">
                                  Length
                                </th>
                                <th className={TH}>Setter</th>
                                <th className={TH}>Merchant</th>
                                <th className={TH}>Business</th>
                                <th className={TH}>Phone</th>
                                <th className={TH}>Amount requested</th>
                                <th className={TH}>Monthly revenue</th>
                                <th className={TH}>Disposition</th>
                                <th className={TH} />
                              </tr>
                            </thead>
                            <tbody className={TBODY}>
                              {positiveRows.map((row) => {
                                const r = row.lead;
                                const money = positiveMerchant(r);
                                const folded = row.calls.length > 1;
                                const open = openPositiveRows.has(row.key);
                                return (
                                <Fragment key={row.key}>
                                <tr className={TR}>
                                  <td className={`${TD} whitespace-nowrap`} title={localTimeTitle(r.started_at)}>
                                    {etStamp(r.started_at)}
                                  </td>
                                  {/* null seconds = the dialer reported no
                                      length. "—", never "0s": a call of unknown
                                      length is not a call that lasted nothing.

                                      BOLD AT 120s, AND THAT NUMBER IS NOT A
                                      TASTE. 120s is this system's conversation
                                      bar: is_conversation on deal_call_events
                                      (WAVV: outbound, >=120s, outcome <>
                                      VOICEMAIL) and the rule that stamps
                                      deals.spoke_at. So the weight means "this
                                      call met the conversation bar", and if that
                                      bar moves, this follows it.

                                      DELIBERATELY DURATION ALONE — the voicemail
                                      half of is_conversation is NOT applied, and
                                      must not be "completed" later. In this
                                      table the disposition column already says
                                      what happened, and a long voicemail drawn
                                      plain beside a shorter live call drawn bold
                                      would confuse rather than clarify. The bar
                                      is the threshold here, not the predicate. */}
                                  <td className={TD_NUM}>
                                    {r.seconds === null ? (
                                      <span
                                        className="text-gray-300 dark:text-gray-600"
                                        title="The dialer reported no duration for this call — unknown, not zero"
                                      >
                                        —
                                      </span>
                                    ) : (
                                      <span
                                        className={
                                          r.seconds >= CONVERSATION_SECONDS
                                            ? "font-semibold text-gray-900 dark:text-white"
                                            : "text-gray-700 dark:text-gray-200"
                                        }
                                        title={
                                          `${r.seconds.toLocaleString()} seconds — ` +
                                          (r.seconds >= CONVERSATION_SECONDS
                                            ? `at or past the ${CONVERSATION_SECONDS}s conversation bar (the same bar as is_conversation and deals.spoke_at)`
                                            : `under the ${CONVERSATION_SECONDS}s conversation bar`)
                                        }
                                      >
                                        {durationText(r.seconds)}
                                      </span>
                                    )}
                                    {/* THE FOLD MAY NOT HIDE THE LONG CALL.
                                        The surviving row is the LATEST call; if
                                        an earlier one in the fold ran longer,
                                        its length is printed here too, so the
                                        most substantial conversation is on
                                        screen either way. */}
                                    {row.longerThanLead && row.longerThanLead.seconds !== null && (
                                      <div
                                        className="text-[10px] font-normal text-gray-500 dark:text-gray-400"
                                        title={`An earlier call in this fold ran longer — ${durationText(row.longerThanLead.seconds)} at ${etStamp(row.longerThanLead.started_at)} ET. Open the fold to see every call.`}
                                      >
                                        longest {durationText(row.longerThanLead.seconds)}
                                      </div>
                                    )}
                                  </td>
                                  <td className={TD}>
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <span className="truncate min-w-0">{attributionName(r)}</span>
                                      {!r.setter_id && (
                                        <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400">
                                          unassigned
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className={TD}>
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <Text value={r.contact_name} />
                                      {/* WHERE THIS LEAD CAME FROM. A callback off a live transfer and a
                                          callback off a cold UCC dial are not the same event, and the table
                                          had no way to say which (owner, 9/21). NO BADGE AT ALL when the
                                          lookup failed — an absent badge means "not established" and must
                                          never be dressed up as a known origin; the RPC's own
                                          "Origin unknown" is the different case where we asked and could
                                          not trace it. */}
                                      {(() => {
                                        const o = origins.get(r.contact_id ?? "");
                                        return o ? (
                                          <span
                                            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${originBadgeClass(o)}`}
                                            title={`Lead origin: ${o.short_label}. Traced from a deal on this contact, or the Lead Machine batch it was pushed from.`}
                                          >
                                            {o.short_label}
                                          </span>
                                        ) : null;
                                      })()}
                                      {/* The fold, said out loud and openable.
                                          Quiet styling: this is context, not an
                                          alarm — but it must never be possible
                                          to read this row as the merchant's only
                                          call. Inline expander, no popup. */}
                                      {folded && (
                                        <button
                                          type="button"
                                          onClick={() => togglePositiveRow(row.key)}
                                          aria-expanded={open}
                                          className="shrink-0 rounded-full border border-gray-200 dark:border-gray-700 bg-gray-100/70 dark:bg-gray-800/60 px-1.5 py-0.5 text-[10px] text-gray-500 dark:text-gray-400 hover:border-mint-green/50 hover:text-mint-green"
                                          title={`${row.calls.length} calls to this merchant in this range${row.dispositions.length > 1 ? ` (dispositioned ${row.dispositions.join(" → ")})` : ` — all dispositioned "${row.disposition}"`}. They are ONE row because the unit is the merchant, not the call, and this row shows the latest. Click to see every call with its own time, length and disposition; nothing was thrown away.`}
                                        >
                                          {open ? "▾" : "▸"} {row.calls.length} calls
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                  <td className={TD}>
                                    {money.businessName ? (
                                      <span className="text-gray-900 dark:text-white">{money.businessName}</span>
                                    ) : (
                                      <span
                                        className="text-gray-300 dark:text-gray-600"
                                        title="No business name on a deal we can read for this merchant"
                                      >
                                        —
                                      </span>
                                    )}
                                  </td>
                                  <td className={`${TD} tabular-nums whitespace-nowrap`}>{prettyPhone(r.phone)}</td>
                                  <td className={`${TD} tabular-nums whitespace-nowrap`}>
                                    {money.amountRequested != null ? (
                                      <b className="text-gray-900 dark:text-white">{usd(money.amountRequested)}</b>
                                    ) : (
                                      <span
                                        className="text-gray-300 dark:text-gray-600"
                                        title="No amount on a deal we can read for this merchant"
                                      >
                                        —
                                      </span>
                                    )}
                                  </td>
                                  <td className={`${TD} tabular-nums whitespace-nowrap`}>
                                    {money.monthlyRevenue != null ? (
                                      <span className="text-gray-700 dark:text-gray-200">
                                        {usd(money.monthlyRevenue)}<span className="text-gray-400">/mo</span>
                                      </span>
                                    ) : (
                                      <span
                                        className="text-gray-300 dark:text-gray-600"
                                        title="No stated monthly revenue on a deal we can read for this merchant"
                                      >
                                        —
                                      </span>
                                    )}
                                  </td>
                                  <td className={TD}>
                                    {/* row.disposition, not r.disposition: the row
                                        was folded on the EFFECTIVE value, so the
                                        chip has to print that same value or a
                                        derived row would render blank under a
                                        heading that counted it. */}
                                    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${RAG_CHIP.green}`}>
                                      {row.disposition}
                                    </span>
                                    {/* THE PROGRESSION, NOT A SECOND ROW. A merchant
                                        who gave a partial and later a full used to
                                        appear twice. They appear once now, and this
                                        says what they were before — so folding the
                                        row costs the reader nothing. Earlier values
                                        only; the chip above is the current one. */}
                                    {row.dispositions.length > 1 && (
                                      <span
                                        className="ml-1.5 text-[11px] text-gray-500 dark:text-gray-400"
                                        title={`This merchant moved through ${row.dispositions.join(" → ")} in this range. The chip shows where they ended up; the call expander lists each call with its own disposition. The funnel's "Apps taken on the call" counts each of these as a separate application event, which is why that number can exceed the rows here.`}
                                      >
                                        was {row.dispositions.slice(0, -1).join(" · ")} →
                                      </span>
                                    )}
                                    <DerivedMark call={r} />
                                  </td>
                                  <td className={`${TD} text-right whitespace-nowrap`}>
                                    <div className="inline-flex items-center gap-3">
                                      {/* Text the merchant on the company line without
                                          leaving the scorecard — same JMP send path
                                          (sms-send) as the playbook. Only shown when
                                          WAVV carried a number to text. */}
                                      {r.phone && (
                                        <TextMerchantPanel
                                          merchantPhone={r.phone}
                                          merchantFirstName={(r.contact_name ?? "").trim().split(/\s+/)[0] || undefined}
                                          businessName={money.businessName}
                                          buttonLabel="Text"
                                          buttonClassName="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:underline underline-offset-2 font-medium"
                                          presentation="modal"
                                        />
                                      )}
                                      {r.contact_id ? (
                                        <Link
                                          to={`/admin/playbooks?contact=${encodeURIComponent(r.contact_id)}`}
                                          className="text-mint-green hover:underline underline-offset-2 font-medium"
                                          title="Open this merchant in the Revenue Playbook"
                                        >
                                          Open →
                                        </Link>
                                      ) : !r.phone ? (
                                        <span className="text-gray-300 dark:text-gray-600" title="WAVV did not tie this dial to a contact record, so there is nothing to open">
                                          —
                                        </span>
                                      ) : null}
                                      {/* A positive disposition is a merchant who
                                          said yes to something — the next move is
                                          almost always texting them the application
                                          or the upload link. The call row carries
                                          the GHL contact id, so no lookup is needed. */}
                                      {r.contact_id && (
                                        <MerchantLinks
                                          ghlContactId={r.contact_id}
                                          merchantEmail={money.email}
                                          compact
                                          align="right"
                                          // With a matched deal, statements go
                                          // through the Plaid-first request below.
                                          hideUpload={!!money.dealId}
                                        />
                                      )}
                                      {money.dealId && (
                                        <RequestBankStatements
                                          presentation="modal"
                                          buttonLabel="Bank statements"
                                          dealId={money.dealId}
                                          customerId={money.customerId}
                                          merchantFirstName={money.firstName}
                                          merchantEmail={money.email}
                                          businessName={money.businessName}
                                        />
                                      )}
                                    </div>
                                  </td>
                                </tr>
                                {/* ── EVERY FOLDED CALL, IN FULL ──────────
                                    The fold changes the COUNT, never the
                                    record. Each call keeps its own clock time,
                                    its own length and its own disposition, and
                                    the one this row stands for is marked. */}
                                {folded && open && (
                                  <tr className="bg-gray-100/40 dark:bg-gray-800/30">
                                    <td colSpan={10} className="px-3 py-2">
                                      <div className="text-[11px] text-gray-500 dark:text-gray-400">
                                        <b className="text-gray-700 dark:text-gray-200">
                                          {row.calls.length} calls to {r.contact_name?.trim() || "this merchant"}
                                          {row.dispositions.length > 1
                                            ? <> — dispositioned “{row.dispositions.join("” → “")}”</>
                                            : <> — all dispositioned “{row.disposition}”</>}
                                        </b>{" "}
                                        — counted as <b>one</b> positive, because the merchant is the unit. Every
                                        call is here:
                                      </div>
                                      <ul className="mt-1 space-y-0.5">
                                        {row.calls.map((c) => (
                                          <li key={c.wavv_call_id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                                            <span className="tabular-nums text-gray-500 dark:text-gray-400" title={localTimeTitle(c.started_at)}>
                                              {etStamp(c.started_at)}
                                            </span>
                                            <span
                                              className={
                                                c.seconds !== null && c.seconds >= CONVERSATION_SECONDS
                                                  ? "tabular-nums font-semibold text-gray-900 dark:text-white"
                                                  : "tabular-nums text-gray-600 dark:text-gray-300"
                                              }
                                              title={
                                                c.seconds === null
                                                  ? "The dialer reported no duration for this call — unknown, not zero"
                                                  : `${c.seconds.toLocaleString()} seconds`
                                              }
                                            >
                                              {c.seconds === null ? "—" : durationText(c.seconds)}
                                            </span>
                                            <span className="text-gray-500 dark:text-gray-400">{dispositionOf(c)}</span>
                                            <DerivedMark call={c} />
                                            {c.wavv_call_id === r.wavv_call_id && (
                                              <span className="rounded-full border border-mint-green/40 bg-mint-green/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-mint-green">
                                                shown above
                                              </span>
                                            )}
                                          </li>
                                        ))}
                                      </ul>
                                    </td>
                                  </tr>
                                )}
                                </Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-xs text-gray-400">
                          {positiveRows.length.toLocaleString()} merchant
                          {positiveRows.length === 1 ? "" : "s"} carried a positive disposition in this range, newest
                          first inside each type. <b>Open →</b> takes you straight into that merchant's Revenue
                          Playbook. Times are US Eastern; hover a time for your own clock.
                          {" "}One row per <b>merchant</b>, not per call and not per disposition: a merchant called back
                          twice is <b>one</b> callback, because a setter who works one merchant four times has not
                          produced four opportunities. A merchant who <b>progressed</b> — a partial application in
                          the afternoon, a full one that evening — is also one row, showing where they ended up with
                          the earlier value beside it. The chips above still count each disposition, so they can
                          total more than the rows.
                          {positiveCallsFolded > 0 ? (
                            <>
                              {" "}
                              <b className="text-gray-500 dark:text-gray-300">
                                {positiveCallsFolded.toLocaleString()} repeat call
                                {positiveCallsFolded === 1 ? " was" : "s were"} folded into a merchant already listed
                              </b>{" "}
                              — nothing was discarded: the surviving row is the <b>latest</b> call, says{" "}
                              <b>{"\u201cN calls\u201d"}</b>, and opens to show every call with its own time and
                              length. Where a folded call ran longer, the row prints that length too.
                            </>
                          ) : (
                            <> No merchant was worked twice in this range, so nothing is folded here.</>
                          )}
                        </p>
                        <p className="text-xs text-gray-400">
                          <b className="text-gray-500 dark:text-gray-300">Business</b>,{" "}
                          <b className="text-gray-500 dark:text-gray-300">Amount requested</b> and{" "}
                          <b className="text-gray-500 dark:text-gray-300">Monthly revenue</b> are read off the merchant's
                          live deal, matched on the dialed contact — <b>whenever that deal was worked</b>, not only inside
                          this range, and a dead duplicate never wins over the live cycle. A <b>—</b> means no deal we can
                          read carries the figure — the field was never filled, or the deal belongs to another setter
                          (setters see the money only on their own book). It never means zero.
                        </p>
                      </>
                    )}

                    {/* ── THE SIGNPOST ──────────────────────────────────────
                        This card LOOKS like the complete list of good outcomes.
                        Its chips read "Full Application 0", and the owner twice
                        concluded — reasonably — that nothing else existed, with
                        the Applications panel sitting just below the fold. So
                        the card itself says what is down there.

                        Rendered ONLY on a genuine count of 1 or more:
                        `applicationRows === null` is an unreadable pipeline and
                        must never become "0 applications were also sent", and a
                        true zero says nothing at all, because a line reading "0
                        applications" is noise on most days.

                        It lives OUTSIDE the positives-empty branch on purpose: a
                        day with a sent application and no positive disposition
                        at all is the version of this confusion that hurts most. */}
                    {applicationRows !== null && applicationRows.length > 0 && (
                      <p className="text-xs text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-2">
                        <button
                          type="button"
                          onClick={jumpToApplications}
                          className="font-semibold text-mint-green hover:underline underline-offset-2"
                          title="Jump to the applications actually sent in this range"
                        >
                          {applicationRows.length.toLocaleString()} application
                          {applicationRows.length === 1 ? "" : "s"} →
                        </button>{" "}
                        {applicationRows.length === 1 ? "was" : "were"} also <b>sent</b> in this range. That is an
                        application <b>on file</b>, not a disposition typed on a call, so it is not in the table
                        above — it is listed below in <b>Applications sent in this range</b>.
                      </p>
                    )}
                  </div>
                </div>

                {/* ── Applications sent in this range ──────────────────────
                    The drill-down behind the funnel's Applications rung. It sits
                    directly under "Positive dispositions" and is deliberately a
                    SEPARATE card with a different heading and a different icon:
                    the two lists answer different questions, and the day the
                    owner went looking for a sent application among the
                    dispositions is the day this card was specified. */}
                <div
                  ref={applicationsRef}
                  className={`card border shadow-sm scroll-mt-4 transition-colors ${
                    applicationsHighlight ? "border-indigo-400" : "border-gray-200 dark:border-gray-700"
                  }`}
                >
                  <div className="card-body p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                          <DocumentTextIcon className="w-5 h-5 text-indigo-500" /> Applications sent in this range
                          <span className="shrink-0 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-indigo-600 dark:text-indigo-300">
                            on file
                          </span>
                        </h2>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-3xl">
                          The exact deals behind the funnel's <b>Applications</b> rung — an application{" "}
                          <b>on file</b> (<code>application_sent_at</code> inside this range), <b>not</b> a
                          disposition somebody typed on a call. A merchant can appear here <b>and</b> in{" "}
                          <b>Positive dispositions</b> above: a setter who takes a partial application on the
                          call and then sends the application produces both facts, minutes apart, and neither
                          one is double counting.
                        </p>
                      </div>
                      {applicationRows !== null && applicationRows.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            { label: "sent", n: applicationRows.length, tone: "count" as const },
                            // SIGNED SITS BEFORE STATEMENTS because that is the
                            // order of the chase: nobody looks at bank
                            // statements on an application nobody signed.
                            {
                              label: "signed",
                              n: applicationSignatureCounts?.signed ?? 0,
                              tone: "count" as const,
                            },
                            // UNREADABLE IS ITS OWN CHIP. "signed 0" with three
                            // unknowns behind it would read as three refusals.
                            ...(applicationSignatureCounts && applicationSignatureCounts.unknown > 0
                              ? [{
                                  label: "signature unknown",
                                  n: applicationSignatureCounts.unknown,
                                  tone: "unknown" as const,
                                }]
                              : []),
                            {
                              label: "with statements",
                              n: applicationRows.filter(dealReachedStatements).length,
                              tone: "count" as const,
                            },
                            // Never green: an exclusion is not an achievement.
                            ...(phantomApplicationRows && phantomApplicationRows.length > 0
                              ? [{ label: "excluded", n: phantomApplicationRows.length, tone: "excluded" as const }]
                              : []),
                          ].map((k) => (
                            <span
                              key={k.label}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                                k.tone === "excluded" || k.tone === "unknown"
                                  ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                  : k.n > 0
                                    ? RAG_CHIP.green
                                    : RAG_CHIP.none
                              }`}
                              title={
                                k.tone === "unknown"
                                  ? "We could not establish whether these were signed — a failed read, a merchant with no VibeReach contact record, or a signature sweep that has not covered them yet. NOT a claim that the merchant refused to sign."
                                  : undefined
                              }
                            >
                              {k.label}
                              <b className="tabular-nums">{k.n.toLocaleString()}</b>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* ── THE TRIPWIRE FIRED ────────────────────────────────
                        This page's copy of the phantom-send rule and the
                        database's canonical one gave different answers. One of
                        them is wrong, so the count above is not trustworthy
                        until they agree again — said on screen, by deal, rather
                        than logged where nobody looks. */}
                    {phantomMirrorCheck.divergences.length > 0 && (
                      <div className="alert alert-warning text-sm">
                        <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                        <span>
                          <b>
                            The phantom-send rule disagrees with itself on{" "}
                            {phantomMirrorCheck.divergences.length.toLocaleString()} deal
                            {phantomMirrorCheck.divergences.length === 1 ? "" : "s"}
                          </b>{" "}
                          — this page's copy (<code>src/lib/phantomApplicationSend.ts</code>) and the database's{" "}
                          <code>public.is_phantom_application_send</code> no longer give the same answer, so{" "}
                          <b>the count above may be wrong</b> until they are reconciled. The SQL one is canonical.
                          <ul className="mt-1 list-disc pl-5">
                            {phantomMirrorCheck.divergences.map((v) => (
                              <li key={v.dealId}>
                                <b>{v.label}</b> — this page says{" "}
                                {v.mirror ? "mirror stamp (excluded)" : "a real send (counted)"}, the database says{" "}
                                {v.canonical ? "mirror stamp" : "a real send"}
                              </li>
                            ))}
                          </ul>
                        </span>
                      </div>
                    )}

                    {/* ── THE WATCHDOG HAD NOTHING TO LOOK AT ───────────────
                        NOT the same fact as "checked and clean", and it must
                        never be allowed to read like it. In-range applications
                        exist, none of them carried the canonical flag, so the
                        exclusions above rest on this page's copy of the rule
                        with nothing verifying it. Expected causes: the deals
                        read failed this load, or loadDeals no longer covers
                        these deals (see the warning on that query). */}
                    {appStatusLoaded && phantomMirrorCheck.unchecked && (
                      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                        <b>Not cross-checked this load.</b> The phantom-send rule this page applies could not be
                        compared against the database's canonical one for any of the{" "}
                        <b className="tabular-nums">{phantomMirrorCheck.candidates.toLocaleString()}</b> in-range
                        application{phantomMirrorCheck.candidates === 1 ? "" : "s"}
                        {appStatus === null ? " — the application-status read failed" : ""}. That is{" "}
                        <b>not checked</b>, not <b>checked and clean</b> — the numbers above stand on one
                        unverified copy of the rule until it can be compared again.
                      </div>
                    )}

                    {/* ── WHAT WAS EXCLUDED, AND WHY ────────────────────────
                        Said out loud, never silently dropped: a count that falls
                        from 21 to 17 with no explanation is a second mystery.
                        Folded shut by default (reference content folds; active
                        work stays open) and offered NO chase action — there is
                        no send here to follow up on, which is the whole point.
                        MF-2026-0324 SINGING MIMI is one of these, and a closer
                        chasing a signature on it is the exact wasted work the
                        processor's phantom bucket exists to prevent. */}
                    {phantomApplicationRows && phantomApplicationRows.length > 0 && (
                      <details className="rounded-md border border-amber-500/30 bg-amber-500/5">
                        <summary className="cursor-pointer select-none px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
                          <b className="tabular-nums">{phantomApplicationRows.length.toLocaleString()}</b>{" "}
                          in-range stamp{phantomApplicationRows.length === 1 ? " is" : "s are"} excluded from the
                          count above — the GHL mirror wrote {phantomApplicationRows.length === 1 ? "it" : "them"}{" "}
                          at import, no send on record
                        </summary>
                        <div className="border-t border-amber-500/20 px-3 py-2 space-y-2">
                          <p className="text-xs text-gray-500 dark:text-gray-400 max-w-3xl">
                            These deals carry an <code>application_sent_at</code> stamped inside the transaction
                            that created them, by the GHL opportunity mirror rather than by anybody sending
                            anything — milliseconds before <code>created_at</code>, with no user attached. They are
                            excluded from the <b>Applications</b> rung and from the list above, which is why that
                            number now agrees with the <b>Apps sent</b> column on the setter table, where the same
                            exclusion has always applied.{" "}
                            <b className="text-gray-700 dark:text-gray-200">
                              This means we have no record of a send — not that the merchant never got an
                              application.
                            </b>{" "}
                            One of these (MF-2026-0273) came back <b>signed</b>, so it plainly did reach the
                            merchant, through GHL, before this system saw the deal. Nothing here is offered a
                            re-send: there is no send to repeat.
                          </p>
                          <ul className="space-y-1">
                            {phantomApplicationRows.map((d) => (
                              <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                                <span className="tabular-nums text-gray-400" title={localTimeTitle(d.application_sent_at)}>
                                  {etStamp(d.application_sent_at)}
                                </span>
                                <span className="text-gray-900 dark:text-white">
                                  {d.customer?.business_name?.trim() || customerPersonName(d) || "Unnamed merchant"}
                                </span>
                                {d.deal_number && (
                                  <span className="tabular-nums text-gray-400">{d.deal_number}</span>
                                )}
                                <Link
                                  to={`/admin/playbooks?deal=${encodeURIComponent(d.id)}`}
                                  className="text-gray-500 dark:text-gray-400 hover:underline underline-offset-2"
                                  title="Open the deal to look at it. There is no send here to chase."
                                >
                                  Open →
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </details>
                    )}

                    {/* UNREADABLE IS NOT ZERO. A failed pipeline read renders as
                        an error here, exactly as the rung renders "—" — never as
                        an empty list captioned "no applications". */}
                    {applicationRows === null ? (
                      <div className="alert alert-error text-sm">
                        <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                        <span>
                          <b>Applications unreadable this load</b> — unknown, <b>not</b> zero. The funnel's
                          Applications rung shows “—” for the same reason.
                          {productiveError ? ` ${productiveError}` : ""}
                        </span>
                      </div>
                    ) : productiveLoading && applicationRows.length === 0 ? (
                      <div className="flex items-center gap-2 text-gray-400 text-sm py-3">
                        <span className="loading loading-spinner loading-sm" /> Loading applications…
                      </div>
                    ) : applicationRows.length === 0 ? (
                      <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 text-sm text-gray-500 dark:text-gray-400">
                        <b className="text-gray-700 dark:text-gray-200">No application was sent in this range.</b>{" "}
                        The pipeline read fine — this is a real zero, not a failed read. A call dispositioned
                        “Full Application” with no application actually sent still shows in{" "}
                        <b>Partial apps</b> above and correctly shows nothing here.
                        {phantomApplicationRows && phantomApplicationRows.length > 0 && (
                          <>
                            {" "}
                            <b className="text-amber-600 dark:text-amber-400">
                              The {phantomApplicationRows.length.toLocaleString()} excluded stamp
                              {phantomApplicationRows.length === 1 ? "" : "s"} above{" "}
                              {phantomApplicationRows.length === 1 ? "is" : "are"} why this is not blank
                              upstream
                            </b>{" "}
                            — they are mirror imports, not sends.
                          </>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className={TABLE_WRAP}>
                          <table className={TABLE}>
                            <thead className={THEAD}>
                              <tr>
                                <th className={TH}>Sent (ET)</th>
                                <th className={TH}>Setter</th>
                                <th className={TH}>Merchant</th>
                                <th className={TH}>Business</th>
                                <th className={TH}>Phone</th>
                                <th className={TH}>Amount requested</th>
                                <th className={TH}>Monthly revenue</th>
                                {/* SIGNED BEFORE STATEMENTS — signature comes
                                    first in the chase, and an unsigned
                                    application is where the deal is actually
                                    stuck. */}
                                <th className={TH} title="Did the merchant SIGN the funding application (04B MCA PREFILL / 04C MCA PARTIAL / MCA_Merchant_Funding_Application)? The Broker Compensation Disclosure is a different document and never counts as signed here.">
                                  Signed
                                </th>
                                <th className={TH}>Statements</th>
                                <th className={TH} />
                              </tr>
                            </thead>
                            <tbody className={TBODY}>
                              {applicationRows.map((d) => {
                                const ownerId = productiveOwner(d);
                                const setterName = ownerId
                                  ? setterNameById.get(ownerId) ?? `Setter ${ownerId.slice(0, 8)}`
                                  : null;
                                const person = customerPersonName(d);
                                const business = d.customer?.business_name?.trim() || null;
                                const statements = dealReachedStatements(d);
                                const alsoDispositioned = positiveCallMatch(d);
                                const callState = applicationCallState(d);
                                const signature = signatureFor(d);
                                return (
                                  <tr key={d.id} className={TR}>
                                    <td
                                      className={`${TD} whitespace-nowrap`}
                                      title={localTimeTitle(d.application_sent_at)}
                                    >
                                      {etStamp(d.application_sent_at)}
                                    </td>
                                    <td className={TD}>
                                      {setterName ? (
                                        <span className="truncate">{setterName}</span>
                                      ) : (
                                        <span
                                          className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400"
                                          title="No assigned closer and no creator on this deal — work nobody owns, shown as such rather than credited to somebody"
                                        >
                                          unassigned
                                        </span>
                                      )}
                                    </td>
                                    <td className={TD}>
                                      {/* ── WRAP, NEVER TRUNCATE ───────────
                                          Every badge below is shrink-0 and the
                                          cell has no overflow rule, so a
                                          non-wrapping row painted the badge ON
                                          TOP of the Business column the moment
                                          a merchant name took two lines. Fixed
                                          by wrapping, not by clipping: these
                                          badges ARE the column's purpose —
                                          "no disposition on the call ⚠" is the
                                          coaching signal and "disposition
                                          derived, not typed ⚠" is what stops a
                                          derivation from silently healing it. A
                                          badge ellipsised to win a layout fight
                                          defeats its own reason for existing,
                                          so it takes a second line instead. */}
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                        <Text value={person} />
                                        {/* Same origin badge as Positive dispositions — an application sent
                                            off a live transfer is a different fact from one sent off a cold
                                            list, and this is the column where that shows. Absent badge =
                                            lookup failed, never styled as a known origin. */}
                                        {(() => {
                                          const o = origins.get(d.ghl_contact_id ?? "");
                                          return o ? (
                                            <span
                                              className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${originBadgeClass(o)}`}
                                              title={`Lead origin: ${o.short_label}. Traced from a deal on this contact, or the Lead Machine batch it was pushed from.`}
                                            >
                                              {o.short_label}
                                            </span>
                                          ) : null;
                                        })()}
                                        {alsoDispositioned && (
                                          <button
                                            type="button"
                                            onClick={jumpToPositives}
                                            title="This same merchant also carries a positive disposition in this range — one merchant, two different facts. Jump to that call."
                                            className="shrink-0 rounded-full border border-mint-green/40 bg-mint-green/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-mint-green hover:underline underline-offset-2"
                                          >
                                            also on a call ↑
                                          </button>
                                        )}
                                        {/* ── BOTH FACTS, NEITHER HIDING THE
                                            OTHER ────────────────────────────
                                            The merchant IS in the table above —
                                            but only because the disposition was
                                            DERIVED from this very application.
                                            Nobody typed one. Without this the
                                            derivation silently heals the
                                            coaching signal: Terrance Smith
                                            (MF-2026-0323) would read "also on a
                                            call ↑" as though Kristine had
                                            dispositioned the 97-second call she
                                            never dispositioned. (Rafael Badia
                                            was this example until 20260918e
                                            gated derivation on answered_at.
                                            20260918f then superseded even that:
                                            his call was never un-dispositioned
                                            at all — WAVV had 1503 seconds and
                                            "Full Application" typed by the
                                            setter, and our mirror had frozen
                                            the row 31 seconds into the dial.) */}
                                        {callState.kind === "positive" && callState.derivedOnly && (
                                          <span
                                            className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400"
                                            title={
                                              `The disposition on that call was DERIVED from this application, not typed. ` +
                                              // derivedCall, NOT latest — the
                                              // reason lives only on the derived
                                              // row, and typed chases after it
                                              // are what `latest` returns.
                                              (callState.derivedCall?.disposition_derived_reason
                                                ? `${callState.derivedCall.disposition_derived_reason}. `
                                                : "") +
                                              `The conversation is real and now counts, but the setter still left the call undispositioned — that gap is coachable and does not disappear because we recovered the answer.`
                                            }
                                          >
                                            disposition derived, not typed ⚠
                                          </span>
                                        )}
                                        {/* ── THE GAP, NAMED ON THE ROW ──────
                                            The application is real. The call is
                                            real. Nobody dispositioned it, so it
                                            earns no conversation and no positive
                                            — which is why this merchant is here
                                            and not in the table above. Amber,
                                            never red: this is a coaching note
                                            about logging, not a bad outcome. */}
                                        {!alsoDispositioned && callState.kind === "undispositioned" && (
                                          <span
                                            className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600 dark:text-amber-400"
                                            title={
                                              `The application went out, but the ${callState.calls === 1 ? "call" : `${callState.calls} calls`} to this merchant in this range ` +
                                              `${callState.calls === 1 ? "was" : "were"} never dispositioned` +
                                              (callState.latest ? ` (last one ${etStamp(callState.latest.started_at)} ET)` : "") +
                                              `. The application is real; the call earns no conversation and no positive-disposition credit, ` +
                                              `so this merchant appears here and nowhere in Positive dispositions. Coach the logging — the work happened.` +
                                              // WHY WE DIDN'T JUST WORK IT OUT. Without this the reader's next
                                              // question ("can't you infer it from the application?") has no
                                              // answer on screen, and the honest answer is a good one.
                                              (callState.refusal
                                                ? ` We did NOT infer a disposition from the application either: ${callState.refusal}.`
                                                : "")
                                            }
                                          >
                                            no disposition on the call ⚠
                                          </span>
                                        )}
                                        {/* The setter DID log the call — it just
                                            wasn't a positive. Saying "no
                                            disposition" here would be a lie
                                            about someone who did the thing. */}
                                        {!alsoDispositioned && callState.kind === "dispositioned" && callState.latest?.disposition && (
                                          <span
                                            className="shrink-0 rounded-full border border-gray-200 dark:border-gray-700 bg-gray-100/70 dark:bg-gray-800/60 px-1.5 py-0.5 text-[10px] text-gray-500 dark:text-gray-400"
                                            title={`The call to this merchant in this range was dispositioned "${callState.latest.disposition}" — logged, just not a positive disposition, so this merchant is not in the table above.`}
                                          >
                                            call: {callState.latest.disposition}
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className={TD}>
                                      {business ? (
                                        <span className="text-gray-900 dark:text-white">{business}</span>
                                      ) : (
                                        <span
                                          className="text-gray-300 dark:text-gray-600"
                                          title="No business name on this deal's customer record"
                                        >
                                          —
                                        </span>
                                      )}
                                    </td>
                                    <td className={`${TD} tabular-nums whitespace-nowrap`}>
                                      {d.customer?.phone ? prettyPhone(d.customer.phone) : (
                                        <span className="text-gray-300 dark:text-gray-600" title="No phone on this deal's customer record">—</span>
                                      )}
                                    </td>
                                    <td className={`${TD} tabular-nums whitespace-nowrap`}>
                                      {d.amount_requested != null ? (
                                        <b className="text-gray-900 dark:text-white">{usd(d.amount_requested)}</b>
                                      ) : (
                                        <span
                                          className="text-gray-300 dark:text-gray-600"
                                          title="No amount on this deal — never filled, or masked because the deal belongs to another setter. Never zero."
                                        >
                                          —
                                        </span>
                                      )}
                                    </td>
                                    <td className={`${TD} tabular-nums whitespace-nowrap`}>
                                      {d.customer?.monthly_revenue != null ? (
                                        <span className="text-gray-700 dark:text-gray-200">
                                          {usd(d.customer.monthly_revenue)}
                                          <span className="text-gray-400">/mo</span>
                                        </span>
                                      ) : (
                                        <span
                                          className="text-gray-300 dark:text-gray-600"
                                          title="No stated monthly revenue on this deal's customer record"
                                        >
                                          —
                                        </span>
                                      )}
                                    </td>
                                    <td className={TD}>
                                      {/* FOUR VERDICTS, NOT TWO. send_evidence
                                          answers what the stamp cannot — whether
                                          a document exists — and its two unknowns
                                          render as "Sent? not verified" rather
                                          than collapsing into an UNSIGNED
                                          accusation at the last inch. */}
                                      <ApplicationSignatureBadge
                                        signature={signature}
                                        sentAt={d.application_sent_at}
                                        sendEvidence={badgeSendEvidence(appStatus?.get(d.id))}
                                        link={linkFor(d.id)}
                                        evidenceAgeSeconds={appStatus?.get(d.id)?.send_evidence_age_seconds ?? null}
                                        size="xs"
                                      />
                                    </td>
                                    <td className={TD}>
                                      <span
                                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${
                                          statements ? RAG_CHIP.green : RAG_CHIP.none
                                        }`}
                                        title={
                                          statements
                                            ? "Bank statements are in — a bank_statements_at / docs_collected_at stamp, or a stage at Bank Statements or deeper."
                                            : "No statements signal on this deal yet. This is where the industry's #1 leak sits — chase it from Doc Review or the Revenue Playbook."
                                        }
                                      >
                                        {statements ? "in" : "not yet"}
                                      </span>
                                    </td>
                                    <td className={`${TD} text-right whitespace-nowrap`}>
                                      <div className="inline-flex items-center gap-3">
                                        {/* Same JMP send path (sms-send) as the
                                            playbook and the positives table —
                                            arm/confirm inside the panel, never a
                                            browser popup. */}
                                        {d.customer?.phone && (
                                          <TextMerchantPanel
                                            merchantPhone={d.customer.phone}
                                            merchantFirstName={(d.customer.first_name ?? "").trim() || undefined}
                                            businessName={business}
                                            buttonLabel="Text"
                                            buttonClassName="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:underline underline-offset-2 font-medium"
                                            presentation="modal"
                                          />
                                        )}
                                        <Link
                                          to={`/admin/playbooks?deal=${encodeURIComponent(d.id)}`}
                                          className="text-mint-green hover:underline underline-offset-2 font-medium"
                                          title="Open this deal in the Revenue Playbook"
                                        >
                                          Open →
                                        </Link>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-xs text-gray-400">
                          {applicationRows.length.toLocaleString()} application
                          {applicationRows.length === 1 ? "" : "s"} carry a real{" "}
                          <code>application_sent_at</code> stamp inside this range — the same rows, and the same
                          count, as the funnel's <b>Applications</b> rung, because both apply one shared test.
                          Newest first. <b>Setter</b> is the deal's owner
                          (<code>assigned_closer_id</code>, falling back to <code>created_by</code>) — the same
                          attribution the rung uses, which is not necessarily whoever pressed send; the{" "}
                          <b>Apps sent</b> column on the setter table is the who-pressed-send figure. Times are
                          US Eastern; hover a time for your own clock.
                          {" "}<b className="text-gray-500 dark:text-gray-300">Signed</b> is the merchant's signature
                          on the funding application itself — <b>04B MCA PREFILL</b>, <b>04C MCA PARTIAL</b> or{" "}
                          <b>MCA_Merchant_Funding_Application</b>. The <b>Broker Compensation Disclosure</b> is a
                          separate one-page document and never counts here: a merchant who signs only that has{" "}
                          <b>not</b> signed the application.{" "}
                          <b className="text-gray-500 dark:text-gray-300">Signature unknown</b> means the verdict
                          could not be established — a failed read, or a merchant the hourly signature sweep has not
                          covered — and is <b>never</b> the same claim as "not signed".{" "}
                          <b className="text-amber-600 dark:text-amber-400">no disposition on the call ⚠</b> marks a
                          merchant whose calls in this range were never dispositioned: the application is real, but
                          the call earns no conversation and no positive-disposition credit, which is why they appear
                          here and not in <b>Positive dispositions</b> above.{" "}
                          <b className="text-amber-600 dark:text-amber-400">disposition derived, not typed ⚠</b> means
                          the opposite half of that story: the merchant <b>is</b> in the table above, but only because
                          the disposition was <b>derived from this very application</b> rather than chosen by the
                          setter. The conversation counts; the logging gap is still open.
                          {productiveTruncated && (
                            <span className="text-amber-600 dark:text-amber-400">
                              {" "}This range hit the {PRODUCTIVE_DEAL_CAP.toLocaleString()}-deal read cap, so
                              this list is a floor, not a total — narrow the range.
                            </span>
                          )}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {/* The insight — the thing a manager should act on */}
                {funnelView === "combined" && funnel.dials > 0 && (
                  <div className="card shadow-sm">
                    <div className="card-body p-4">
                      <h2 className="font-semibold text-gray-900 dark:text-white">Where the floor is losing the day</h2>
                      <ul className="mt-2 space-y-2 text-sm text-gray-600 dark:text-gray-300">
                        <li>
                          <span className="font-semibold text-gray-900 dark:text-white">Answers are not contacts.</span>{" "}
                          {funnel.connects.toLocaleString()} of {funnel.dials.toLocaleString()} dials registered an answer
                          ({funnel.dials > 0 ? ((funnel.connects / funnel.dials) * 100).toFixed(0) : "—"}%), but only{" "}
                          <b className="text-gray-900 dark:text-white">{funnel.scoredConnects > 0 ? ((funnel.humans / funnel.scoredConnects) * 100).toFixed(0) : "—"}%</b>{" "}
                          of the WAVV answers reached a <b>human</b> — the rest are answering machines. Judge the floor on humans, not connects.
                        </li>
                        <li>
                          <span className="font-semibold text-gray-900 dark:text-white">The tail is thin.</span>{" "}
                          <b className="text-gray-900 dark:text-white">{funnel.conversations.toLocaleString()}</b> calls were
                          dispositioned as a real conversation, and <b className="text-gray-900 dark:text-white">{funnel.positives.toLocaleString()}</b>{" "}
                          <b className="text-gray-900 dark:text-white">merchants</b> carried a positive disposition ({POSITIVE_DISPOSITIONS.join(", ")}) — that is{" "}
                          <b className="text-gray-900 dark:text-white">
                            {funnel.scoredDials > 0 ? ((funnel.positives / funnel.scoredDials) * 100).toFixed(2) : "—"}%
                          </b>{" "}
                          of {funnel.ghlDials > 0 ? "WAVV dials" : "all dials"}.
                        </li>
                        <li>
                          <span className="font-semibold text-gray-900 dark:text-white">
                            {funnel.ghlDials > 0 ? "WAVV dials" : "Dials"} per conversation:
                          </span>{" "}
                          <b className="text-gray-900 dark:text-white">
                            {funnel.conversations > 0 ? Math.round(funnel.scoredDials / funnel.conversations).toLocaleString() : "—"}
                          </b>
                          {funnel.conversations > 0 && " dials buy one real conversation at the current list and script quality."}
                        </li>
                        {funnel.ghlDials > 0 && (
                          <li>
                            <span className="font-semibold text-gray-900 dark:text-white">Two dialers are in this range.</span>{" "}
                            <b className="text-gray-900 dark:text-white">{funnel.ghlDials.toLocaleString()}</b> of these dials
                            are GHL/LeadConnector click-to-calls from the Playbook. They count as dials and connects; they carry
                            no disposition, so they are excluded from the conversation and positive rates on both sides rather
                            than dragging them down as zeros.
                          </li>
                        )}
                      </ul>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ── PRODUCTIVE CONTACTS — the pipeline-side positive ──────────
                Placed directly under the dial funnel and deliberately NOT
                merged into it. The dial funnel counts dispositions; this counts
                stage stamps on real merchants. The GAP between them is the
                finding, so the two are shown side by side and never summed. */}
            <div className="card shadow-sm">
              <div className="card-body p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                      <ClipboardDocumentListIcon className="w-5 h-5 text-mint-green" />
                      Productive contacts (pipeline)
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-3xl">
                      Read from <code>deals</code>, not from dispositions. A setter who holds a real
                      conversation and never dispositions it scores <b>zero</b> in the funnel above and still
                      shows here, because the merchant moved. Owned by <code>assigned_closer_id</code> falling
                      back to <code>created_by</code>, with <b>no lead-source filter</b> — the setters' main
                      book is <code>ucc_list</code> and filtering would erase it.
                    </p>
                  </div>
                  {productiveTotals && (
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { label: "contacts", n: productiveTotals.deals },
                        { label: "contacted", n: productiveTotals.contacted },
                        { label: "qualified", n: productiveTotals.qualified },
                        { label: "app sent", n: productiveTotals.appsSent },
                        { label: "appts", n: productiveTotals.appointments },
                        { label: "funded", n: productiveTotals.funded },
                      ].map((k) => (
                        <span
                          key={k.label}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                            k.n > 0 ? RAG_CHIP.green : RAG_CHIP.none
                          }`}
                        >
                          {k.label}
                          <b className="tabular-nums">{k.n.toLocaleString()}</b>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {productiveError ? (
                  <div className="alert alert-error text-sm">
                    <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                    <span>
                      <b>Productive contacts unreadable</b> — this is not "nobody produced anything".{" "}
                      {productiveError}
                    </span>
                  </div>
                ) : productiveLoading && !productiveRows ? (
                  <div className="flex items-center gap-2 text-gray-400 text-sm py-3">
                    <span className="loading loading-spinner loading-sm" /> Loading productive contacts…
                  </div>
                ) : !productiveRows || productiveRows.length === 0 ? (
                  <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 text-sm text-gray-500 dark:text-gray-400">
                    <b className="text-gray-700 dark:text-gray-200">
                      No deal carried a stage stamp in this range.
                    </b>{" "}
                    The read succeeded — this is a genuinely quiet window on the pipeline side, not a failed
                    query.
                  </div>
                ) : (
                  <>
                    <div className={TABLE_WRAP}>
                      <table className={TABLE}>
                        <thead className={THEAD}>
                          <tr>
                            <th className={TH}>Setter</th>
                            <th className={TH_NUM} title="Dials in range on the WAVV side — context, never added to the pipeline columns">
                              Dials
                            </th>
                            <th className={TH_NUM} title="MERCHANTS the setter logged a positive disposition on — the dial-side score. Merchants, not calls: a merchant called back twice is one positive.">
                              Positives logged
                            </th>
                            <th className={`${TH_NUM} ${GROUP_EDGE}`} title="Distinct deals with at least one stage stamp in this range">
                              Productive contacts
                            </th>
                            <th className={TH_NUM}>Contacted</th>
                            <th className={TH_NUM}>Qualified</th>
                            <th className={TH_NUM}>App sent</th>
                            <th className={TH_NUM} title="A booked appointment, or a promised one where no time is on the calendar yet">
                              Appts
                            </th>
                            <th className={TH_NUM}>Funded</th>
                          </tr>
                        </thead>
                        <tbody className={TBODY}>
                          {productiveRows.map((r) => (
                            <tr key={r.setterId} className={TR}>
                              <td className={`${TD} font-medium text-gray-900 dark:text-white`}>
                                {r.name}
                                {r.nameUnknown && (
                                  <div className="text-[10px] text-amber-600 dark:text-amber-400">
                                    name not readable — shown by id
                                  </div>
                                )}
                                {r.dials === null && (
                                  <div className="text-[10px] text-gray-400">no dials in this range</div>
                                )}
                              </td>
                              <td className={`${TD_NUM} text-gray-500 dark:text-gray-400`}>
                                {r.dials === null ? <Metric value={null} /> : r.dials.toLocaleString()}
                              </td>
                              <td className={`${TD_NUM} text-gray-500 dark:text-gray-400`}>
                                {r.positivesLogged === null ? <Metric value={null} /> : r.positivesLogged.toLocaleString()}
                              </td>
                              <td className={`${TD_NUM} ${GROUP_EDGE} font-semibold text-base`}>
                                {r.deals.toLocaleString()}
                              </td>
                              <td className={TD_NUM}>{r.contacted.toLocaleString()}</td>
                              <td className={TD_NUM}>{r.qualified.toLocaleString()}</td>
                              <td className={`${TD_NUM} font-semibold`}>{r.appsSent.toLocaleString()}</td>
                              <td className={TD_NUM}>{r.appointments.toLocaleString()}</td>
                              <td className={TD_NUM}>{r.funded.toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs text-gray-400">
                      Rows are the <b>union</b> of setters with dials and setters with pipeline movement, so a
                      setter with zero dials in range still appears. <b>Dials</b> and <b>positives logged</b>{" "}
                      read “—” for a setter with no dial rows — unknown, not zero.{" "}
                      <b>Read the gap</b>: far more productive contacts than positives logged means the talks
                      are happening and not being dispositioned. The un-dispositioned calls behind that gap are
                      listed on the <b>Disposition Review</b> tab.
                      {productiveTruncated && (
                        <span className="text-amber-600 dark:text-amber-400">
                          {" "}This range hit the {PRODUCTIVE_DEAL_CAP.toLocaleString()}-deal read cap, so these
                          counts are a floor, not a total — narrow the range.
                        </span>
                      )}
                    </p>
                  </>
                )}

                {/* Rep economics, against the industry band. Per-rep MONTHLY
                    pace cannot be honestly extrapolated from a short window, so
                    on a short range the band is shown alone and the reason is
                    printed rather than a scaled-up guess. */}
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-2">
                  <span className="font-semibold text-gray-600 dark:text-gray-300">Rep economics:</span>
                  <BenchmarkChip id="deals_per_rep_month" value={industryValues.deals_per_rep_month ?? null} />
                  {repMonthlyPace === null ? (
                    <span>{paceUnavailableReason}</span>
                  ) : (
                    <span>
                      This floor is funding{" "}
                      <b className="text-gray-700 dark:text-gray-200">{repMonthlyPace.toFixed(1)}</b> advances per rep
                      per 30 days, across{" "}
                      {(productiveRows ?? []).filter((r) => r.setterId !== UNATTRIBUTED_OWNER).length} rep
                      {(productiveRows ?? []).filter((r) => r.setterId !== UNATTRIBUTED_OWNER).length === 1 ? "" : "s"}{" "}
                      with work in range, scaled from {Math.round(rangeDays)} days.
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* The full nine, folded away. Reference content collapses; the
                measured work above stays open. */}
            <IndustryComparisonCard
              values={industryValues}
              rangeLabel={rangeLabelText}
              basis={{
                contact_rate: `${funnel.conversations.toLocaleString()} conversations ÷ ${funnel.scoredDials.toLocaleString()} WAVV dials · per dial — real conversations reaching a decision-maker, not raw pickups`,
                app_per_conversation: `${applicationDispositions.toLocaleString()} merchants app-dispositioned ÷ ${funnel.conversations.toLocaleString()} conversations`,
                app_to_fund_cold: productiveTotals
                  ? `${productiveTotals.funded.toLocaleString()} funded ÷ ${productiveTotals.appsSent.toLocaleString()} apps sent (in-range stamps, different deals)`
                  : "pipeline unreadable",
                avg_advance: "sum of amount_funded ÷ deals funded in range",
                deals_per_rep_month: `funded per rep, scaled from ${Math.round(rangeDays)} days`,
              }}
            />
            </div>
          )}

          {/* ═══════════════ SETTERS ═══════════════ */}
          {/* ═══════════════ ATTRIBUTION ═══════════════ */}
          {tab === "attribution" && (
            <div className="space-y-5">
              {/* Deliberately NOT inside the emptyRange gate. Origin is read from
                  deals and the Lead Machine as well as the dial mirror, so a range
                  with no mirrored dials can still be a real question — and "no
                  dials" must not blank the panel that would explain why. */}
              <DialOriginsPanel
                from={range.from}
                to={range.to}
                rangeLabel={rangeLabelText}
                alwaysOpen
              />
              <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 sm:p-5 text-xs text-gray-600 dark:text-gray-300 space-y-2">
                <p className="font-semibold text-gray-900 dark:text-white">How a dial gets attributed</p>
                <p>
                  Two rungs, strongest first. If the dialled contact has a <b>deal</b>, its lead source is the
                  answer. Otherwise we look the contact up in the <b>Lead Machine</b> and use the batch it was
                  pushed from. If neither knows it, the row says <b>unattributed</b> — never folded into a
                  named origin to make the table look complete.
                </p>
                <p>
                  <b>One exception, and it matters.</b> <code>ghl_other</code> is what VibeReach stamps when it
                  does not know a source, so it is skipped and the Lead Machine is asked instead. 57 of 58
                  such deals turn out to be list leads. Without that skip, a cold lead that CONVERTED reported
                  its origin as “created in VibeReach” — because converting is what creates the deal that then
                  says <code>ghl_other</code>, so the bug hid exactly the leads worth crediting.
                </p>
                <p>
                  <b>Origin and dialer are different questions.</b> UCC / Aged / Synergy live transfer /
                  real-time / PH-sourced is where the LEAD came from. <b>WAVV</b> and <b>GHL click</b> are which
                  dialer placed the call. A GHL click-to-call carries no disposition, so those dials are
                  excluded from the conversation and positive rates across this page rather than scored as
                  zeros.
                </p>
              </div>
            </div>
          )}


          {tab === "setters" && (
            emptyRange ? <EmptyRange total={totalRowsEver} /> : (
              <div className="space-y-4">
                <div className="card shadow-sm">
                  <div className="card-body p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <UserGroupIcon className="w-5 h-5 text-mint-green" /> Per-setter scorecard
                      </h2>
                      <RagLegend />
                    </div>
                    {/* The two industry bands the PIPELINE half of this table
                        can be read against. Both hang off the Funded column —
                        the dialing half has no per-dial industry counterpart
                        here, because Answer% and Human% are per-answer rates
                        and the industry contact band is per dial (it is shown
                        against the right denominator on the Funnel tab). */}
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-gray-400">
                      <span className="font-semibold text-gray-600 dark:text-gray-300">Funded column vs industry:</span>
                      <BenchmarkChip id="avg_advance" value={industryValues.avg_advance ?? null} />
                      <BenchmarkChip id="deals_per_rep_month" value={industryValues.deals_per_rep_month ?? null} />
                      <span>
                        {industryValues.avg_advance
                          ? <>Average advance this range is <b className="text-gray-600 dark:text-gray-300">{usd(Math.round(industryValues.avg_advance))}</b>.</>
                          : <>No funded advance in this range to average — unknown, not $0.</>}
                        {repMonthlyPace === null && rangeDays < PACE_MIN_DAYS && " Per-rep monthly pace needs a 14-day range or longer."}
                      </span>
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                      Left half = dialing, attributed by the number dialed FROM. Right half = pipeline, from
                      Deals assigned to that person in this range. An unassigned number has no person to join
                      deals on, so its pipeline cells read “—”.
                    </p>
                    <p className="text-xs text-gray-400 mt-1">
                      <span className="font-semibold text-gray-600 dark:text-gray-300">Convos</span> = the setter reached a
                      live person and dispositioned the call (voicemails excluded); it is not a call-length test.
                      Undispositioned calls are not counted.
                    </p>
                    {dealsError && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                        Pipeline columns unreadable this load ({dealsError}) — they show “—”, which is unknown, not zero.
                      </p>
                    )}

                    <div className={`${TABLE_WRAP} mt-3`}>
                      <table className={TABLE}>
                        <thead className={THEAD}>
                          <tr>
                            <th className={`${TH} border-b-0`} />
                            <th colSpan={8} className={`${TH} text-center border-b-0`} title={DIAL_SOURCE_NOTE}>
                              Dialing (WAVV + GHL)
                            </th>
                            <th colSpan={3} className={`${TH} ${GROUP_EDGE} text-center border-b-0`}>Pipeline (Deals)</th>
                          </tr>
                          <tr>
                            {SETTER_COLUMNS.map((c) => (
                              <th
                                key={c.key ?? c.label}
                                className={`${c.align === "text-right" ? TH_NUM : TH} ${c.groupStart ? GROUP_EDGE : ""} ${c.key ? "cursor-pointer select-none hover:text-gray-700 dark:hover:text-gray-200" : ""}`}
                                onClick={() => c.key && sortBy(c.key)}
                                title={c.help}
                              >
                                {c.label}
                                {c.key && sort.key === c.key && <span className="ml-1 text-mint-green">{sort.desc ? "▼" : "▲"}</span>}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className={TBODY}>
                          {sortedSetterRows.map((r) => {
                            const dialsPerDay = r.activeDays > 0 ? r.dials / r.activeDays : null;
                            const answerRate = r.dials > 0 ? (r.connects / r.dials) * 100 : null;
                            // ÷ scoredConnects: GHL answers cannot be classified
                            // human-or-machine, so they leave this rate entirely
                            // instead of sitting in its denominator as failures.
                            const humanRate = r.scoredConnects > 0 ? (r.human / r.scoredConnects) * 100 : null;
                            const dpd = targetFor("dials_per_day");
                            const dpdRag = ragOf(dialsPerDay, dpd.target);
                            return (
                              <tr key={r.key} className={TR}>
                                <td className={`${TD} font-medium text-gray-900 dark:text-white min-w-[13rem]`}>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    {r.name}
                                    {!r.attributed && (
                                      <span
                                        className="badge badge-xs badge-ghost"
                                        title={r.key.startsWith("ghl:")
                                          // GHL told us the NAME on the call; what is missing is the
                                          // link to a profiles.id, so the Numbers tab is the wrong
                                          // advice here and would send a manager on a dead errand.
                                          ? "GHL names this user on the call, but no closers row maps their GHL user id to a staff account — so their pipeline columns cannot be joined. Set closers.ghl_user_id for them."
                                          : "This number has no setter assigned — assign it in the Numbers tab"}
                                      >
                                        {r.key.startsWith("ghl:") ? "unlinked" : "unassigned"}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-gray-400 mt-0.5">{r.numbers.map(prettyPhone).join(" · ") || "—"}</div>
                                </td>
                                <td className={TD_NUM}>
                                  {r.dials.toLocaleString()}
                                  {r.ghlDials > 0 && (
                                    <div
                                      className="text-[10px] font-normal text-gray-400"
                                      title={`${(r.dials - r.ghlDials).toLocaleString()} WAVV dials + ${r.ghlDials.toLocaleString()} GHL/LeadConnector click-to-calls. ${DIAL_SOURCE_NOTE}`}
                                    >
                                      incl. {r.ghlDials.toLocaleString()} GHL
                                    </div>
                                  )}
                                </td>
                                <td className={TD_NUM}>
                                  <span className={`font-semibold ${RAG_TEXT[dpdRag]}`} title={dpd.target ? `Target ≥${dpd.target.green}/day green, ≥${dpd.target.amber} amber · over ${r.activeDays} day${r.activeDays === 1 ? "" : "s"} with activity` : "No threshold configured"}>
                                    <Metric value={dialsPerDay} />
                                  </span>
                                </td>
                                <td className={TD_NUM}>{r.connects.toLocaleString()}</td>
                                <td className={TD_NUM}><RagPct value={answerRate} target={targetFor("answer_rate_pct").target} /></td>
                                <td className={TD_NUM}>{r.human.toLocaleString()}</td>
                                <td className={TD_NUM}><RagPct value={humanRate} target={targetFor("human_rate_pct").target} /></td>
                                <td className={TD_NUM}>
                                  <span title={`${hms(r.talkSeconds)} total talk time across all dials`}>{r.conversations.toLocaleString()}</span>
                                  {r.conversationsDerived ? (
                                    <span
                                      className="text-[10px] text-amber-600 dark:text-amber-400 ml-1"
                                      title={`${r.conversationsDerived} more answered call${r.conversationsDerived === 1 ? " was" : "s were"} never dispositioned but produced an application this setter sent within 45 minutes. Counted beside the typed number, not inside it — you cannot send an application without having talked to someone, but they did not record the talk.`}
                                    >
                                      ≈{r.conversationsDerived}
                                    </span>
                                  ) : null}
                                </td>
                                <td className={TD_NUM}>
                                  <span>
                                    {r.positives.toLocaleString()}
                                    {/* Same vocabulary as ≈N inferred beside
                                        appsSent: a reconstructed fact shown
                                        beside the recorded count, never folded
                                        into it. */}
                                    {r.positivesDerived ? (
                                      <span
                                        className="text-[10px] text-amber-600 dark:text-amber-400 ml-1"
                                        title={`${r.positivesDerived} more merchant${r.positivesDerived === 1 ? "" : "s"} would count here on a DERIVED disposition — an answered call this setter never dispositioned, followed within 45 minutes by an application they themselves sent. Inferred from the application, not typed by them, so it is shown beside the count and not inside it.`}
                                      >
                                        ≈{r.positivesDerived}
                                      </span>
                                    ) : null}
                                  </span>
                                </td>
                                <td className={`${TD_NUM} ${GROUP_EDGE}`}>{r.appointments === null ? <Metric value={null} /> : r.appointments.toLocaleString()}</td>
                                <td className={TD_NUM}>
                                  {r.appsSent === null ? <Metric value={null} /> : (
                                    <span>
                                      {r.appsSent.toLocaleString()}
                                      {/* A reconstructed sender is not a recorded
                                          one, and must not pass as one. */}
                                      {r.appsSentInferred ? (
                                        <span
                                          className="text-[10px] text-amber-600 dark:text-amber-400 ml-1"
                                          title={`${r.appsSentInferred} of these have a sender we reconstructed from the activity log after the fact, not one recorded at the time. Our best reading, not proof.`}
                                        >
                                          ≈{r.appsSentInferred}
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td className={TD_NUM}>
                                  {r.appsSigned === null ? <Metric value={null} /> : (
                                    <span
                                      className={
                                        r.appsSent && r.appsSigned === 0
                                          ? "text-red-600 dark:text-red-400 font-semibold"
                                          : undefined
                                      }
                                      title={
                                        r.appsSent
                                          ? `${r.appsSigned} of the ${r.appsSent} application(s) they sent came back signed.`
                                          : undefined
                                      }
                                    >
                                      {r.appsSigned.toLocaleString()}
                                      {r.appsSignatureUnknown ? (
                                        <span
                                          className="text-[10px] text-amber-600 dark:text-amber-400 ml-1"
                                          title={`${r.appsSignatureUnknown} of their sends have a signature state we could not establish — these are NOT counted as unsigned.`}
                                        >
                                          ?{r.appsSignatureUnknown}
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td className={TD_NUM}>
                                  {r.funded === null ? <Metric value={null} /> : (
                                    <span title={r.fundedAmount ? `${usd(r.fundedAmount)} funded` : undefined}>
                                      {r.funded.toLocaleString()}
                                      {r.fundedAmount ? <span className="text-xs text-gray-400 ml-1.5">{usd(r.fundedAmount)}</span> : null}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          {sortedSetterRows.length === 0 && (
                            <tr><td colSpan={13} className="text-center text-sm text-gray-400 py-8">No outbound calls in this range.</td></tr>
                          )}
                        </tbody>
                        <tfoot>
                          <tr className="font-semibold bg-gray-100/60 dark:bg-gray-800/50 border-t-2 border-gray-200 dark:border-gray-700">
                            <td className={`${TD} text-gray-900 dark:text-white`}>Team</td>
                            <td className={TD_NUM}>{funnel.dials.toLocaleString()}</td>
                            <td className={TD_NUM}><Metric value={null} /></td>
                            <td className={TD_NUM}>{funnel.connects.toLocaleString()}</td>
                            <td className={TD_NUM}><RagPct value={funnel.dials > 0 ? (funnel.connects / funnel.dials) * 100 : null} target={targetFor("answer_rate_pct").target} /></td>
                            <td className={TD_NUM}>{funnel.humans.toLocaleString()}</td>
                            <td className={TD_NUM}><RagPct value={funnel.scoredConnects > 0 ? (funnel.humans / funnel.scoredConnects) * 100 : null} target={targetFor("human_rate_pct").target} /></td>
                            <td className={TD_NUM}>{funnel.conversations.toLocaleString()}</td>
                            <td className={TD_NUM}>{funnel.positives.toLocaleString()}</td>
                            <td className={`${TD_NUM} ${GROUP_EDGE}`}>{sumOrDash(sortedSetterRows.map((r) => r.appointments))}</td>
                            <td className={TD_NUM}>{sumOrDash(sortedSetterRows.map((r) => r.appsSent))}</td>
                            <td className={TD_NUM}>{sumOrDash(sortedSetterRows.map((r) => r.appsSigned))}</td>
                            <td className={TD_NUM}>{sumOrDash(sortedSetterRows.map((r) => r.funded))}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            )
          )}

          {/* ═══════════════ TALK TIME ═══════════════ */}
          {tab === "talk_time" && (
            emptyRange ? <EmptyRange total={totalRowsEver} /> : (
              <div className="space-y-4">
                {/* ── The caveat that governs everything below it ── */}
                <div className="alert alert-warning items-start">
                  <ExclamationTriangleIcon className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <div className="font-semibold">
                      These are LINES, not people. WAVV cannot tie a call to an individual setter.
                    </div>
                    <div className="opacity-90 mt-1">
                      WAVV's call records carry <b>no per-agent field at all</b> — the only dial-side identifier is the
                      number dialed FROM. That alone makes a per-person talk-time row one person's{" "}
                      <b>name worn by the whole line's traffic</b>.
                      {/* The strength of the second claim is set by what THIS range
                          actually proves, so the banner never over-claims on a
                          quiet window. */}
                      {(() => {
                        const proven = talk.rows.filter((r) => (r.peakConcurrentHuman ?? 0) >= 2);
                        const heavy = talk.rows.filter((r) => (r.peakConcurrent ?? 0) >= 5);
                        if (proven.length > 0) {
                          return (
                            <> And in this range these lines are <b>provably shared</b>: {proven.map((r) => `line ${r.lineNo}`).join(", ")}{" "}
                            carried two live conversations at the same moment, which one person cannot do.</>
                          );
                        }
                        if (heavy.length > 0) {
                          return (
                            <> In this range {heavy.map((r) => `line ${r.lineNo}`).join(", ")} peaked at{" "}
                            {heavy.map((r) => r.peakConcurrent).join(" / ")} simultaneous calls, well past the ~4 one
                            WAVV seat power-dials — consistent with several seats sharing the number.</>
                          );
                        }
                        return (
                          <> This range does not itself show overlapping calls, so it neither proves nor disproves
                          sharing here — but the missing per-agent field is structural and applies regardless.</>
                        );
                      })()}{" "}
                      Per-line and floor-wide talk time below are real and measured. True per-setter talk time needs{" "}
                      <b>one WAVV number per setter</b>.
                      {/* Scope, stated rather than silently applied: this tab is
                          the one place on the page that is WAVV-only, because
                          every column here splits answered seconds into human vs
                          machine and a GHL row carries no such signal. */}
                      {talkGhlExcluded > 0 && (
                        <>
                          {" "}This tab — and only this tab — counts <b>WAVV rows only</b>:{" "}
                          <b>{talkGhlExcluded.toLocaleString()}</b> GHL/LeadConnector click-to-call
                          {talkGhlExcluded === 1 ? "" : "s"} in this range are excluded, because GHL reports no
                          human-vs-machine signal to split their seconds by and a LeadConnector number is not a shared
                          dialer line. They are counted everywhere else on the page.
                        </>
                      )}
                    </div>
                    {/* The caveat carries its own proof, computed from the loaded
                        rows — not an assertion the reader has to take on trust. */}
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {talk.rows.map((r) => (
                        <span
                          key={r.key}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${
                            (r.peakConcurrentHuman ?? 0) >= 2 ? RAG_CHIP.red : RAG_CHIP.none
                          }`}
                          title={
                            r.peakConcurrent === null
                              ? "No call on this line carries both a start and an end time, so concurrency cannot be swept"
                              : `Peak simultaneous calls on this line. One WAVV seat power-dials about 4 lines, so a peak well above that is more than one person.${
                                  (r.peakConcurrentHuman ?? 0) >= 2
                                    ? ` And ${r.peakConcurrentHuman} LIVE CONVERSATIONS overlapped here — one person cannot talk to two merchants at once.`
                                    : ""
                                }`}
                        >
                          Line {r.lineNo}: <b className="tabular-nums">{r.peakConcurrent === null ? "—" : `${r.peakConcurrent} calls at once`}</b>
                          {(r.peakConcurrentHuman ?? 0) >= 2 && (
                            <b className="tabular-nums">· {r.peakConcurrentHuman} live talks at once</b>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* ── Dials vs talk, by line ── */}
                <div className="card shadow-sm">
                  <div className="card-body p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                        <ClockIcon className="w-5 h-5 text-mint-green" /> Dials vs talk time, by line
                      </h2>
                      <RagLegend />
                    </div>
                    <p className="text-xs text-gray-400 mt-1">
                      <span className="font-semibold text-gray-600 dark:text-gray-300">Talk min</span> counts only the
                      seconds on calls that reached a <b>live person</b>. A played voicemail is a connection, not a
                      conversation, so its seconds land in <span className="font-semibold text-amber-600 dark:text-amber-400">machine time</span>{" "}
                      instead. Read the two leftmost number columns together: a big dial count next to a small talk
                      number means that line is blasting voicemail — <b>a fact about the line's traffic</b>, not about
                      any one person on it.
                    </p>

                    <div className={`${TABLE_WRAP} mt-3`}>
                      <table className={TABLE}>
                        <thead className={THEAD}>
                          <tr>
                            <th className={`${TH} border-b-0`} />
                            <th colSpan={4} className={`${TH} text-center border-b-0`}>Dials vs talk</th>
                            <th colSpan={4} className={`${TH} ${GROUP_EDGE} text-center border-b-0`}>Who the line reached</th>
                            <th colSpan={3} className={`${TH} ${GROUP_EDGE} text-center border-b-0`}>Rhythm</th>
                          </tr>
                          <tr>
                            <th className={TH}>Line</th>
                            <th className={TH_NUM} title="Outbound call rows on this line in this range">Dials</th>
                            <th className={TH_NUM} title={TALK_DEF}>Talk min</th>
                            <th className={TH_NUM} title="Talk minutes divided by the days this line dialed — this is the column judged against the talk_min target, so a multi-day range is not compared to a one-day threshold. It is a LINE target, and the line carries several seats.">Talk / day</th>
                            <th className={TH_NUM} title="Talk minutes earned per 100 dials. The blunt efficiency read: how much conversation each hundred dials on this line actually bought.">Talk / 100 dials</th>
                            <th className={`${TH_NUM} ${GROUP_EDGE}`} title="WAVV recorded an answer — INCLUDING answering machines">Connects</th>
                            <th className={TH_NUM} title="Answered and nothing about the call says machine. WAVV's own human flag is not used.">Humans</th>
                            <th className={TH_NUM} title={CONVERSATION_HELP}>Convos</th>
                            <th className={TH_NUM} title="Talk minutes divided by human-reached calls — the average length of a real conversation on this line. Divided by humans, NOT by dispositioned convos, because the seconds in the numerator are exactly the human-reached seconds.">Avg / human</th>
                            <th className={`${TH_NUM} ${GROUP_EDGE}`} title="Talk minutes divided by the number of clock-hours in which this line placed at least one dial">Talk / active hr</th>
                            <th className={TH_NUM} title="Longest stretch between two consecutive dials on this line inside a single day. On a shared line this says THE LINE went quiet — it can never say who stopped dialing.">Longest idle</th>
                            <th className={TH_NUM} title="Most calls in flight at once on this line. One WAVV seat power-dials about 4 lines, so a materially higher peak is several people sharing the number.">Peak at once</th>
                          </tr>
                        </thead>
                        <tbody className={TBODY}>
                          {talk.rows.map((r) => {
                            const talkMin = r.talkSeconds / 60;
                            const machineMin = r.machineSeconds / 60;
                            const answeredMin = talkMin + machineMin;
                            const talkPerDay = r.activeDays > 0 ? talkMin / r.activeDays : null;
                            const talkPer100 = r.dials > 0 ? (talkMin / r.dials) * 100 : null;
                            const avgHuman = r.humans > 0 ? r.talkSeconds / r.humans : null;
                            const talkPerHour = r.activeHours > 0 ? talkMin / r.activeHours : null;
                            const humanShare = answeredMin > 0 ? (talkMin / answeredMin) * 100 : null;
                            const tm = targetFor("talk_min");
                            const ig = targetFor("idle_gap_min");
                            return (
                              <tr key={r.key} className={TR}>
                                <td className={`${TD} font-medium text-gray-900 dark:text-white min-w-[14rem]`}>
                                  <div className="flex items-center gap-2">
                                    <span>Line {r.lineNo}</span>
                                    <span className="text-xs font-normal text-gray-500 dark:text-gray-400 tabular-nums">
                                      {r.callerId ? prettyPhone(r.callerId) : "no caller ID"}
                                    </span>
                                  </div>
                                  {/* The mapping is a LABEL for the line, never the row's identity. */}
                                  <div className="text-[11px] text-gray-400 mt-0.5">
                                    {r.mappedName ? (
                                      <span title="Who the Numbers tab maps this line to. The line is shared by several seats, so this names the line's owner-of-record — NOT the person who made these calls.">
                                        mapped: {r.mappedName} <span className="opacity-70">· shared line</span>
                                      </span>
                                    ) : (
                                      <span className="text-amber-600 dark:text-amber-400" title="No setter is mapped to this number in the Numbers tab">
                                        no setter mapped
                                      </span>
                                    )}
                                  </div>
                                  {/* The talk-vs-machine split of the answered clock, as one bar. */}
                                  <div
                                    className="mt-1.5 h-1.5 w-full max-w-[11rem] rounded bg-gray-200 dark:bg-gray-700/40 overflow-hidden flex"
                                    title={
                                      answeredMin > 0
                                        ? `${hms(r.talkSeconds)} with a live person · ${hms(r.machineSeconds)} on machines / unanswered pickups`
                                        : "Nothing was answered on this line in range"
                                    }
                                  >
                                    {answeredMin > 0 && (
                                      <>
                                        <div className="h-full bg-emerald-500" style={{ width: `${(talkMin / answeredMin) * 100}%` }} />
                                        <div className="h-full bg-amber-500/70" style={{ width: `${(machineMin / answeredMin) * 100}%` }} />
                                      </>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-gray-400 mt-0.5">
                                    {humanShare === null
                                      ? <span title="No answered calls, so there is no connected clock to split">—</span>
                                      : <><b className="text-emerald-600 dark:text-emerald-400">{humanShare.toFixed(0)}%</b> of connected time was a person</>}
                                  </div>
                                </td>
                                <td className={TD_NUM}>{r.dials.toLocaleString()}</td>
                                <td className={TD_NUM}>
                                  <span className="font-semibold text-gray-900 dark:text-white" title={`${hms(r.talkSeconds)} with a live person`}>
                                    {talkMin.toFixed(1)}
                                  </span>
                                </td>
                                <td className={TD_NUM}>
                                  <span
                                    className={`font-semibold ${RAG_TEXT[ragOf(talkPerDay, tm.target)]}`}
                                    title={tm.target
                                      ? `Target ≥${tm.target.green} min/day green, ≥${tm.target.amber} amber · over ${r.activeDays} day${r.activeDays === 1 ? "" : "s"} this line dialed`
                                      : "No talk_min threshold configured — not judged"}
                                  >
                                    <Metric value={talkPerDay} digits={1} />
                                  </span>
                                </td>
                                <td className={TD_NUM}><Metric value={talkPer100} digits={1} /></td>
                                <td className={`${TD_NUM} ${GROUP_EDGE}`}>{r.connects.toLocaleString()}</td>
                                <td className={TD_NUM}>{r.humans.toLocaleString()}</td>
                                <td className={TD_NUM}>{r.conversations.toLocaleString()}</td>
                                <td className={TD_NUM}>
                                  {avgHuman === null
                                    ? <Metric value={null} />
                                    : <span title={`${r.humans.toLocaleString()} human-reached calls`}>{hms(avgHuman)}</span>}
                                </td>
                                <td className={`${TD_NUM} ${GROUP_EDGE}`}>
                                  <span title={r.activeHours > 0 ? `${r.activeHours} clock-hour${r.activeHours === 1 ? "" : "s"} in which this line placed at least one dial` : "No hour in range holds a dial on this line"}>
                                    <Metric value={talkPerHour} digits={1} />
                                  </span>
                                </td>
                                <td className={TD_NUM}>
                                  {r.longestIdleGapMin === null ? (
                                    <span className="text-gray-300 dark:text-gray-600" title="No day in this range holds two dials on this line, so there is no gap to measure — this is unmeasurable, not a gapless shift">—</span>
                                  ) : (
                                    <span
                                      className={`font-semibold ${RAG_TEXT[ragOf(r.longestIdleGapMin, ig.target)]}`}
                                      title={`${etStamp(r.idleGapFrom)} → ${etStamp(r.idleGapTo)} (ET) — the whole LINE was silent${ig.target ? ` · target ≤${ig.target.green}m green, ≤${ig.target.amber}m amber` : " · no idle_gap_min threshold configured"}`}
                                    >
                                      {Math.round(r.longestIdleGapMin).toLocaleString()}m
                                    </span>
                                  )}
                                </td>
                                <td className={TD_NUM}>
                                  {r.peakConcurrent === null ? (
                                    <span className="text-gray-300 dark:text-gray-600" title="No call on this line carries both a start and an end, so concurrency cannot be swept">—</span>
                                  ) : (
                                    <span
                                      className={(r.peakConcurrentHuman ?? 0) >= 2 ? "font-semibold text-red-600 dark:text-red-400" : ""}
                                      title={`${r.peakConcurrent} calls in flight simultaneously${
                                        (r.peakConcurrentHuman ?? 0) >= 2
                                          ? ` — and ${r.peakConcurrentHuman} of those overlaps were BOTH live conversations, which one person cannot do`
                                          : ""}`}
                                    >
                                      {r.peakConcurrent.toLocaleString()}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          {talk.rows.length === 0 && (
                            <tr><td colSpan={13} className="text-center text-sm text-gray-400 py-8">No outbound calls in this range.</td></tr>
                          )}
                        </tbody>
                        <tfoot>
                          <tr className="font-semibold bg-gray-100/60 dark:bg-gray-800/50 border-t-2 border-gray-200 dark:border-gray-700">
                            <td className={`${TD} text-gray-900 dark:text-white`}>
                              Whole floor
                              <div className="text-[11px] font-normal text-gray-400 mt-0.5">
                                every line combined — the level this data is honest at
                              </div>
                            </td>
                            <td className={TD_NUM}>{talkFloor.dials.toLocaleString()}</td>
                            <td className={TD_NUM} title={`${hms(talkFloor.talkSeconds)} with a live person · ${hms(talkFloor.machineSeconds)} on machines`}>
                              {(talkFloor.talkSeconds / 60).toFixed(1)}
                            </td>
                            <td className={TD_NUM}>
                              <Metric value={talkFloor.activeDays > 0 ? talkFloor.talkSeconds / 60 / talkFloor.activeDays : null} digits={1} />
                            </td>
                            <td className={TD_NUM}>
                              <Metric value={talkFloor.dials > 0 ? (talkFloor.talkSeconds / 60 / talkFloor.dials) * 100 : null} digits={1} />
                            </td>
                            <td className={`${TD_NUM} ${GROUP_EDGE}`}>{talkFloor.connects.toLocaleString()}</td>
                            <td className={TD_NUM}>{talkFloor.humans.toLocaleString()}</td>
                            <td className={TD_NUM}>{talkFloor.conversations.toLocaleString()}</td>
                            <td className={TD_NUM}>
                              {talkFloor.humans > 0 ? hms(talkFloor.talkSeconds / talkFloor.humans) : <Metric value={null} />}
                            </td>
                            <td className={`${TD_NUM} ${GROUP_EDGE}`} title={`${talkFloor.activeHours} clock-hour${talkFloor.activeHours === 1 ? "" : "s"} in which the floor placed at least one dial (a union across lines, not a sum)`}>
                              <Metric value={talkFloor.activeHours > 0 ? talkFloor.talkSeconds / 60 / talkFloor.activeHours : null} digits={1} />
                            </td>
                            {/* Idle gap and peak concurrency are per-line facts;
                                a floor-wide number would mean something else
                                entirely, so neither is summed here. */}
                            <td className={TD_NUM}><Metric value={null} /></td>
                            <td className={TD_NUM}><Metric value={null} /></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    <p className="text-xs text-gray-400 mt-2">
                      Sorted by dials, highest first. Talk seconds come from WAVV's per-call duration, which is the
                      answered-to-hung-up span — so an unanswered dial contributes nothing, and a voicemail's seconds
                      are excluded from talk by the same human test the Funnel uses.
                    </p>
                    <p className="text-xs text-gray-400 mt-1">
                      Only two columns are graded: <b>Talk / day</b> against <code>talk_min</code> and{" "}
                      <b>Longest idle</b> against <code>idle_gap_min</code>, both from{" "}
                      <code>platform_settings.ph_dialer_kpi_targets</code>. Those thresholds are the ones the owner
                      set, not ones derived from what the floor currently does — a column of red means the floor is
                      under the stated target, which is a finding, not a fault in the report. Note both are being
                      applied to a <b>line</b> carrying several seats, so they read as line targets here.
                      {targets === null && <span className="text-amber-600 dark:text-amber-400"> Targets could not be read this load, so both graded columns render grey.</span>}
                    </p>
                  </div>
                </div>

                {/* ── When is the floor on the phone ── */}
                <ActivityHeatmap
                  rows={talk.rows}
                  grids={talk.grids}
                  days={talk.days}
                  hours={talk.hours}
                  metric={talkMetric}
                  onMetric={setTalkMetric}
                  floor={talkFloor}
                />

                {/* ── The one genuinely per-person signal ── */}
                <div className="card shadow-sm">
                  <div className="card-body p-4">
                    <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                      <UserGroupIcon className="w-5 h-5 text-mint-green" /> Clocked hours, per setter
                    </h2>
                    <p className="text-xs text-gray-400 mt-1">
                      From each person's own check-in in <b>Time &amp; Pay</b> — the only per-individual signal on this
                      tab, because the worker submits it themselves. It is deliberately <b>not</b> divided into talk
                      minutes: those minutes belong to a shared line and cannot be split between the people on it.
                    </p>

                    {clockedByUser === null ? (
                      <div className="alert alert-info mt-3">
                        <InformationCircleIcon className="w-5 h-5 shrink-0" />
                        <div className="text-sm">
                          <div className="font-semibold">The shift clock is not readable in this session.</div>
                          {timeEntriesError
                            ? <>The time-entry read failed: {timeEntriesError}. The line talk-time above is unaffected.</>
                            : <>
                                <code>time_entries</code> is readable only by the person who logged it and by a
                                super admin, so this session cannot see the floor's check-ins. That is missing
                                visibility, <b>not</b> zero hours — the hours are withheld rather than guessed.
                              </>}
                        </div>
                      </div>
                    ) : clockedByUser.size === 0 ? (
                      <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 text-sm text-gray-500 dark:text-gray-400 mt-3">
                        <b className="text-gray-700 dark:text-gray-200">No check-in was logged by anyone in this range.</b>{" "}
                        The clock read cleanly and came back empty — nobody submitted hours for these days.
                      </div>
                    ) : (
                      <div className={`${TABLE_WRAP} mt-3`}>
                        <table className={TABLE}>
                          <thead className={THEAD}>
                            <tr>
                              <th className={TH}>Setter</th>
                              <th className={TH_NUM} title="Days in this range with a submitted check-in">Days logged</th>
                              <th className={TH_NUM} title="Clock-out minus clock-in, less breaks, summed over the days logged">Clocked hours</th>
                              <th className={TH_NUM} title="Clocked hours divided by days logged">Avg / day</th>
                              <th className={TH}>On a dialing line?</th>
                            </tr>
                          </thead>
                          <tbody className={TBODY}>
                            {[...clockedByUser.entries()]
                              .sort((a, b) => b[1].clockedMinutes - a[1].clockedMinutes)
                              .map(([userId, occ]) => (
                                <tr key={userId} className={TR}>
                                  <td className={`${TD} font-medium text-gray-900 dark:text-white`}>
                                    {clockedNames[userId] ?? (
                                      <span title="staff_directory could not name this user id — shown as an id fragment rather than an invented name">
                                        Staff · {userId.slice(0, 8)}
                                      </span>
                                    )}
                                    {!occ.allFromClock && (
                                      <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5" title="At least one of these days was entered as typed hours rather than a clock-in/clock-out span">
                                        includes claimed hours
                                      </div>
                                    )}
                                  </td>
                                  <td className={TD_NUM}>{occ.daysLogged.toLocaleString()}</td>
                                  <td className={`${TD_NUM} font-semibold text-gray-900 dark:text-white`}>{(occ.clockedMinutes / 60).toFixed(1)}h</td>
                                  <td className={TD_NUM}>{(occ.clockedMinutes / 60 / occ.daysLogged).toFixed(1)}h</td>
                                  <td className={TD}>
                                    {dialingSetterIds.has(userId) ? (
                                      <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30">
                                        yes — counted in floor occupancy
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs bg-gray-500/10 text-gray-500 dark:text-gray-400 border-gray-500/30" title="This person is not mapped to any number that dialed in this range, so their hours are left out of the floor occupancy denominator">
                                        not mapped to a dialing line
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* ── Floor occupancy — the only level the ratio is honest at ── */}
                    {floorOccupancy !== null && floorOccupancy.people > 0 && (
                      <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 mt-3">
                        <div className="text-xs uppercase tracking-wide text-gray-400">Floor occupancy</div>
                        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 mt-1.5">
                          {(() => {
                            const talkMin = talkFloor.talkSeconds / 60;
                            const lineMin = (talkFloor.talkSeconds + talkFloor.machineSeconds) / 60;
                            const clocked = floorOccupancy.clockedMinutes;
                            return (
                              <>
                                <div>
                                  <div className="text-xl font-semibold text-gray-900 dark:text-white">
                                    <Metric value={clocked > 0 ? (talkMin / clocked) * 100 : null} digits={1} suffix="%" />
                                  </div>
                                  <div className="text-xs text-gray-400">of the clocked floor was talking to a person</div>
                                </div>
                                <div>
                                  <div className="text-xl font-semibold text-gray-900 dark:text-white">
                                    <Metric value={clocked > 0 ? (lineMin / clocked) * 100 : null} digits={1} suffix="%" />
                                  </div>
                                  <div className="text-xs text-gray-400">was connected to anything, machines included</div>
                                </div>
                                <div>
                                  <div className="text-xl font-semibold text-gray-900 dark:text-white tabular-nums">
                                    {(clocked / 60).toFixed(1)}h
                                  </div>
                                  <div className="text-xs text-gray-400">
                                    clocked across {floorOccupancy.people} setter{floorOccupancy.people === 1 ? "" : "s"} on a dialing line
                                  </div>
                                </div>
                              </>
                            );
                          })()}
                        </div>
                        <p className="text-xs text-gray-400 mt-2">
                          <b>Floor-wide only.</b> Every talk minute from every line over every clocked minute of the{" "}
                          {floorOccupancy.people} setter{floorOccupancy.people === 1 ? "" : "s"} mapped to a dialing
                          line. It cannot be split per person, because the numerator cannot be.
                          {floorOccupancy.excludedClockedUsers > 0 && (
                            <> {floorOccupancy.excludedClockedUsers} other clocked staff{" "}
                            {floorOccupancy.excludedClockedUsers === 1 ? "is" : "are"} excluded from the denominator —
                            they are not mapped to a number that dialed in this range.</>
                          )}
                        </p>
                        <p className="text-xs text-gray-400 mt-1">
                          Cold dialing is mostly dialing: a single-digit talking share is normal and is not by itself a
                          slacking signal. The pair worth reading is a <b>low talking share next to a high connected
                          share</b> — the shift went into answering machines.
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )
          )}

          {/* ═══════════════ DISPOSITIONS ═══════════════ */}
          {tab === "dispositions" && (
            emptyRange ? <EmptyRange total={totalRowsEver} /> : (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {[
                  {
                    title: "Dispositions (setter-selected)", rows: dispositionBreakdown, fill: "#007EA7",
                    note: "What the setter marked after the call. Highlighted rows are the positive set."
                      + (funnel.ghlDials > 0
                        ? ` WAVV rows only — the ${funnel.ghlDials.toLocaleString()} GHL click-to-call${funnel.ghlDials === 1 ? "" : "s"} in this range are excluded rather than piled into "(none)", because GHL never asks for a disposition.`
                        : ""),
                  },
                  {
                    title: "Outcomes (dialer-reported)", rows: outcomeBreakdown, fill: "#8B5CF6",
                    note: "What the telephony layer observed, from both dialers. Independent of what the setter marked."
                      + (funnel.ghlDials > 0
                        ? " WAVV writes UPPER_CASE values and GHL lower-case ones; the two vocabularies are kept as separate rows on purpose."
                        : ""),
                  },
                ].map((panel) => (
                  <div key={panel.title} className="card shadow-sm">
                    <div className="card-body p-4">
                      <h2 className="font-semibold text-gray-900 dark:text-white">{panel.title}</h2>
                      <p className="text-xs text-gray-400">{panel.note} Across {funnel.dials.toLocaleString()} outbound calls in range.</p>
                      {panel.rows.length === 0 ? (
                        <p className="text-sm text-gray-400 py-4">Nothing reported in this range.</p>
                      ) : (
                        <>
                          <div className={`${TABLE_WRAP} mt-2`}>
                            <table className={TABLE}>
                              <thead className={THEAD}>
                                <tr>
                                  <th className={TH}>Value</th>
                                  <th className={TH_NUM}>Calls</th>
                                  <th className={TH_NUM}>%</th>
                                  <th className={`${TH} w-1/3`}>Share</th>
                                </tr>
                              </thead>
                              <tbody className={TBODY}>
                                {panel.rows.map((d) => (
                                  <tr key={d.label} className={TR}>
                                    <td className={`${TD} whitespace-nowrap`}>
                                      {d.label === "(none)"
                                        ? <span className="text-gray-300 dark:text-gray-600 italic" title="No disposition was recorded on these calls">(none)</span>
                                        : d.label}
                                      {d.positive && (
                                        <span className="ml-2 inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30">
                                          <CheckCircleIcon className="w-3 h-3" /> positive
                                        </span>
                                      )}
                                    </td>
                                    <td className={TD_NUM}>{d.count.toLocaleString()}</td>
                                    <td className={TD_NUM}>{d.pct.toFixed(1)}%</td>
                                    <td className={`${TD} min-w-[8rem]`}>
                                      <div className="h-2 w-full rounded bg-gray-200 dark:bg-gray-700/40 overflow-hidden">
                                        <div className={`h-full ${d.positive ? "bg-emerald-500" : "bg-sky-600"}`} style={{ width: `${Math.min(100, d.pct)}%` }} />
                                      </div>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <ResponsiveContainer width="100%" height={Math.max(160, panel.rows.length * 30)}>
                            <BarChart data={panel.rows} layout="vertical" margin={{ top: 4, right: 40, left: 8, bottom: 4 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.2} horizontal={false} />
                              <XAxis type="number" tick={{ fontSize: 11, fill: "#9CA3AF" }} allowDecimals={false} />
                              <YAxis type="category" dataKey="label" width={130} tick={{ fontSize: 11, fill: "#9CA3AF" }} />
                              <Tooltip
                                contentStyle={TOOLTIP_STYLE}
                                formatter={(v, _n, item) => {
                                  const pct = (item as { payload?: { pct?: number } })?.payload?.pct ?? 0;
                                  return [`${(Number(v) || 0).toLocaleString()} (${pct.toFixed(1)}%)`, "Calls"];
                                }}
                              />
                              <Bar dataKey="count" fill={panel.fill} radius={[0, 4, 4, 0]} />
                            </BarChart>
                          </ResponsiveContainer>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* ═══════════════ DISPOSITION REVIEW ═══════════════ */}
          {/* The exception list for the Dispositions tab: calls that WERE real
              talks and came back with no honest outcome, each shown next to what
              the PIPELINE says happened to that merchant. This is the tab that
              makes "7-minute talk → deal created → application sent →
              dispositioned None" visible instead of scoring it a zero.

              The filter is deliberately narrow, so this stays a worklist and not
              a second call log: answered, reachedHuman() (nothing about the call
              says machine), at least REVIEW_MIN_SECONDS of connected time, and a
              disposition that is null / "None" / "Agent Canceled". */}
          {tab === "review" && (
            <div className="space-y-4">
              <div className="card shadow-sm">
                <div className="card-body p-4 space-y-2">
                  <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <ExclamationTriangleIcon className="w-5 h-5 text-amber-500" />
                    Real talks with no honest outcome
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 max-w-3xl">
                    Every call below was <b>answered</b>, shows none of the machine tells, ran at least{" "}
                    <b>{REVIEW_MIN_SECONDS} seconds</b>, and was left un-dispositioned — WAVV's literal{" "}
                    <code>None</code>, <code>Agent Canceled</code>, or nothing at all. Those calls score{" "}
                    <b>zero</b> everywhere else on this page. Next to each one is what the{" "}
                    <b>pipeline</b> says about that merchant, so a talk that produced an application is
                    visible even though the dial record claims nothing happened.
                  </p>
                  <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
                    <b>This is a coaching queue, not a metric.</b> A row here is a question — "what actually
                    happened on this call?" — and the answer is the recording, on the Call log tab. Nothing on
                    this tab is counted as a positive or a conversation anywhere else: an un-dispositioned
                    call stays un-dispositioned until a human says otherwise.
                  </div>
                </div>
              </div>

              {emptyRange ? (
                <EmptyRange total={totalRowsEver} />
              ) : reviewCalls.length === 0 ? (
                <div className="card shadow-sm">
                  <div className="card-body p-8 text-center">
                    <CheckCircleIcon className="w-10 h-10 mx-auto text-emerald-500/70" />
                    <p className="mt-2 text-sm font-semibold text-gray-700 dark:text-gray-200">
                      Nothing to review in this range.
                    </p>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 max-w-lg mx-auto">
                      Every answered call over {REVIEW_MIN_SECONDS} seconds that reached a human carries a real
                      disposition. That is the good outcome — the floor is logging what it hears.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="card shadow-sm">
                  <div className="card-body p-4 space-y-3">
                    {reviewDealsError && (
                      <div className="alert alert-warning text-sm">
                        <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
                        <span>
                          <b>Pipeline column unreadable this load</b> ({reviewDealsError}) — it shows “—”,
                          which means <b>unknown</b>, never "this merchant has no deal".
                        </span>
                      </div>
                    )}
                    <div className={TABLE_WRAP}>
                      <table className={TABLE}>
                        <thead className={THEAD}>
                          <tr>
                            <th className={TH}>Time (ET)</th>
                            <th className={TH}>Setter</th>
                            <th className={TH}>Merchant</th>
                            <th className={TH_NUM}>Talk</th>
                            <th className={TH}>Dispositioned</th>
                            <th className={TH}>What the pipeline says</th>
                            <th className={TH} />
                          </tr>
                        </thead>
                        <tbody className={TBODY}>
                          {reviewCalls.map((r) => {
                            // UNREADABLE vs ABSENT, kept apart: null map = the
                            // read failed; a missing key = read fine, no deal.
                            const deal = reviewDeals === null
                              ? undefined
                              : (r.contact_id ? reviewDeals[r.contact_id] : undefined);
                            const unreadable = reviewDeals === null || (reviewDealsLoading && !reviewDeals);
                            const stage = deal?.status
                              ? (DEAL_STAGES.find((s) => s.key === deal.status)?.label ?? deal.status)
                              : null;
                            return (
                              <tr key={r.wavv_call_id} className={TR}>
                                <td className={`${TD} whitespace-nowrap`} title={localTimeTitle(r.started_at)}>
                                  {etStamp(r.started_at)}
                                </td>
                                <td className={TD}>
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="truncate min-w-0">{attributionName(r)}</span>
                                    {!r.setter_id && (
                                      <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400">
                                        unassigned
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className={TD}>
                                  <Text value={r.contact_name} />
                                  <div className="text-xs text-gray-400 tabular-nums">{prettyPhone(r.phone)}</div>
                                </td>
                                <td className={`${TD_NUM} font-semibold`} title={`${r.seconds ?? 0} connected seconds`}>
                                  {hms(r.seconds ?? 0)}
                                </td>
                                <td className={TD}>
                                  {/* The RAW column on purpose — this tab exists to
                                      show what the setter did or did not type, and
                                      is the coaching surface for it. A derivation
                                      does not make the gap disappear, so the chip
                                      still says "not set"; the marker beside it
                                      says we recovered the answer anyway, and from
                                      what. Both facts, neither hidden by the other. */}
                                  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${RAG_CHIP.amber}`}>
                                    {r.disposition ?? "not set"}
                                  </span>
                                  {isDerived(r) && (
                                    <span className="ml-1 text-xs text-emerald-600 dark:text-emerald-400" title={r.disposition_derived_reason ?? undefined}>
                                      → {dispositionOf(r)}
                                      <DerivedMark call={r} />
                                    </span>
                                  )}
                                </td>
                                <td className={TD}>
                                  {unreadable ? (
                                    <Metric value={null} />
                                  ) : !r.contact_id ? (
                                    <span className="text-gray-300 dark:text-gray-600" title="WAVV did not tie this dial to a contact, so there is nothing to look the pipeline up by">
                                      —
                                    </span>
                                  ) : !deal ? (
                                    <span className="text-gray-500 dark:text-gray-400 text-xs">
                                      no deal for this contact
                                    </span>
                                  ) : (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="inline-flex items-center rounded-full border border-gray-200 dark:border-gray-700 bg-gray-100/60 dark:bg-gray-800/50 px-2 py-0.5 text-xs">
                                        {stage ?? "stage unknown"}
                                      </span>
                                      {deal.application_sent_at && (
                                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${RAG_CHIP.green}`}>
                                          app sent {etStamp(deal.application_sent_at)}
                                        </span>
                                      )}
                                      {productiveAppointmentAt(deal) && (
                                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${RAG_CHIP.green}`}>
                                          {deal.appointment_at ? "appt booked" : "appt promised"}
                                        </span>
                                      )}
                                      {deal.funded_at && (
                                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs ${RAG_CHIP.green}`}>
                                          funded
                                        </span>
                                      )}
                                      {deal.deal_number && (
                                        <span className="text-xs text-gray-400">{deal.deal_number}</span>
                                      )}
                                    </div>
                                  )}
                                </td>
                                <td className={`${TD} text-right whitespace-nowrap`}>
                                  {r.contact_id ? (
                                    <Link
                                      to={`/admin/playbooks?contact=${encodeURIComponent(r.contact_id)}`}
                                      className="text-mint-green hover:underline underline-offset-2 font-medium"
                                      title="Open this merchant in the Revenue Playbook"
                                    >
                                      Open →
                                    </Link>
                                  ) : (
                                    <span className="text-gray-300 dark:text-gray-600">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs text-gray-400">
                      {reviewCalls.length.toLocaleString()} call{reviewCalls.length === 1 ? "" : "s"} in this
                      range were real talks with no outcome recorded, newest first. A row with a{" "}
                      <b>green pipeline chip</b> is the case that matters most: the work demonstrably happened
                      and the dial record says it did not. Times are US Eastern; hover for your own clock.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ═══════════════ TRENDS ═══════════════ */}
          {tab === "trends" && (
            emptyRange ? <EmptyRange total={totalRowsEver} /> : (
              <div className="card shadow-sm">
                <div className="card-body p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold text-gray-900 dark:text-white">Daily activity</h2>
                    <span className="badge badge-sm bg-gray-200 dark:bg-gray-700 border-0 text-gray-600 dark:text-gray-300">
                      {trend.length} {trend.length === 1 ? "day" : "days"} plotted
                    </span>
                    {trendAutoWidened && (
                      <span
                        className="badge badge-sm bg-mint-green/20 border border-mint-green/40 text-gray-700 dark:text-mint-green"
                        title={`A one-day range draws one point, so Trends opened on ${RANGE_LABELS[TRENDS_RANGE]}. Pick any range pill to override — your choice sticks.`}
                      >
                        auto-widened to {RANGE_LABELS[TRENDS_RANGE]}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-400">
                    Dials and connects from both dialers (outbound); human contacts and conversations from WAVV only,
                    since GHL logs neither; appointments from Deals by
                    <code className="mx-1">appointment_at</code>. Days with no calls simply do not appear —
                    the axis is the days that had activity, not a zero-filled calendar. Humans exclude voicemails,
                    and a conversation is a call the setter dispositioned as a real talk.
                    {trendAutoWidened && " Trends opens on a multi-day window because one day is a single point; pick any range pill to override."}
                  </p>
                  {trend.length === 0 ? (
                    <p className="text-sm text-gray-400 py-6">No activity in this range.</p>
                  ) : (
                    <ResponsiveContainer width="100%" height={320}>
                      <ComposedChart data={trend} margin={{ top: 12, right: 20, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.2} />
                        <XAxis dataKey="label" tick={{ fontSize: 12, fill: "#9CA3AF" }} />
                        <YAxis yAxisId="left" tick={{ fontSize: 11, fill: "#9CA3AF" }} allowDecimals={false} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: "#9CA3AF" }} allowDecimals={false} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v, n) => [(Number(v) || 0).toLocaleString(), String(n)]} />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar yAxisId="right" dataKey="appointments" name="Appointments" fill="#F59E0B" radius={[4, 4, 0, 0]} barSize={18} />
                        <Line yAxisId="left" type="monotone" dataKey="dials" name="Dials" stroke="#007EA7" strokeWidth={2} dot={false} />
                        <Line yAxisId="left" type="monotone" dataKey="connects" name="Connects" stroke="#8B5CF6" strokeWidth={2} dot={false} />
                        <Line yAxisId="left" type="monotone" dataKey="human" name="Humans" stroke="#00C49A" strokeWidth={2} dot={false} />
                        <Line yAxisId="right" type="monotone" dataKey="conversations" name="Conversations" stroke="#EC4899" strokeWidth={2} dot={false} />
                      </ComposedChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            )
          )}

          {/* ═══════════════ CALL LOG ═══════════════ */}
          {tab === "log" && (
            <div className="card shadow-sm">
              <div className="card-body p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <ChatBubbleLeftRightIcon className="w-5 h-5 text-mint-green" /> Call log
                    {logCount !== null && <span className="text-sm font-normal text-gray-400">({logCount.toLocaleString()})</span>}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="search" placeholder="Search name or phone"
                      className="input input-xs input-bordered w-48"
                      value={logSearch}
                      onChange={(e) => setLogSearch(e.target.value)}
                      title="Matches the merchant's contact name or phone number across the whole range, not just this page"
                    />
                    {/* The source drill-down, first in the row because it is the
                        coarsest cut and the one that answers "what came from
                        where". Server-side, so the count beside the tab title is
                        the true count of the filtered union. */}
                    <select
                      className={`select select-xs select-bordered ${filterSource !== "all" ? "border-mint-green text-mint-green" : ""}`}
                      value={filterSource}
                      onChange={(e) => setFilterSource(e.target.value as "all" | DialSource)}
                      title={DIAL_SOURCE_NOTE}
                    >
                      <option value="all">Both dialers</option>
                      <option value="wavv">WAVV only</option>
                      <option value="ghl">GHL only</option>
                    </select>
                    <select className="select select-xs select-bordered" value={filterSetter} onChange={(e) => setFilterSetter(e.target.value)}>
                      <option value="all">All setters</option>
                      {setterFilterOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    <select className="select select-xs select-bordered" value={filterNumber} onChange={(e) => setFilterNumber(e.target.value)}>
                      <option value="all">All numbers</option>
                      {numberOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    <select className="select select-xs select-bordered" value={filterDisposition} onChange={(e) => setFilterDisposition(e.target.value)}>
                      <option value="all">All dispositions</option>
                      {dispositionOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    <select className="select select-xs select-bordered" value={filterOutcome} onChange={(e) => setFilterOutcome(e.target.value)} title="What the dialer reported for the line itself. WAVV writes UPPER_CASE values (VOICEMAIL, NO_ANSWER…); GHL/LeadConnector writes lower-case ones (completed, no-answer, busy). The two vocabularies are kept apart on purpose.">
                      <option value="all">All outcomes</option>
                      {outcomeOptions.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                    <select
                      className="select select-xs select-bordered"
                      value={effectiveContact}
                      disabled={!contactFilterApplies}
                      onChange={(e) => setFilterContact(e.target.value as "all" | "human" | "machine")}
                      title={contactFilterApplies
                        ? "Reached a human = answered, and nothing about the call says machine. Both options are WAVV-only: GHL/LeadConnector reports no human-vs-machine signal, so its calls belong to NEITHER option and appear only under 'Any contact type'. They are not hidden and not reclassified."
                        : "Not applicable to GHL calls — GHL/LeadConnector reports no human-vs-machine signal at all. Switch the source back to 'Both dialers' or 'WAVV only' to use this filter."}
                    >
                      <option value="all">{contactFilterApplies ? "Any contact type" : "Contact type — n/a for GHL"}</option>
                      <option value="human">Reached a human (WAVV)</option>
                      <option value="machine">Voicemail / no human (WAVV)</option>
                    </select>
                    <select
                      className="select select-xs select-bordered"
                      value={filterRecording}
                      onChange={(e) => setFilterRecording(e.target.value as "all" | "yes" | "no")}
                    >
                      <option value="all">Any recording</option>
                      <option value="yes">Has recording</option>
                      <option value="no">No recording</option>
                    </select>
                    <input
                      type="number" min={0} placeholder="Min secs"
                      className="input input-xs input-bordered w-24"
                      value={filterMinSeconds}
                      onChange={(e) => setFilterMinSeconds(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-ghost"
                      disabled={logFilterCount === 0}
                      onClick={clearLogFilters}
                    >
                      Clear{logFilterCount > 0 ? ` (${logFilterCount})` : ""}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-gray-400">
                  Outbound calls only — an inbound call's caller ID is the merchant, so it carries no setter attribution.
                  Every filter runs in the database across the <b>whole date range</b>, not just the page on screen, and
                  they all apply together. The count beside the title is the <b>true count of both dialers</b> under the
                  filters you have set, not one table's. Every row shows the system that placed it in the{" "}
                  <b>Source</b> column; use <b>WAVV only</b> / <b>GHL only</b> above to split them.
                </p>

                {logLoading ? (
                  <div className="flex items-center gap-2 text-gray-400 text-sm py-4">
                    <span className="loading loading-spinner loading-sm" /> Loading calls…
                  </div>
                ) : logRows.length === 0 ? (
                  <p className="text-sm text-gray-400 py-4">
                    {neverSynced ? "Waiting for first sync — no outbound calls have been recorded by either dialer yet." : "No calls match these filters."}
                  </p>
                ) : (
                  <div className={`${TABLE_WRAP} mt-3`}>
                    <table className={TABLE}>
                      <thead className={THEAD}>
                        <tr>
                          <th className={TH}>Time</th>
                          <th className={TH} title={DIAL_SOURCE_NOTE}>Source</th>
                          <th className={TH}>Attributed to</th>
                          <th className={TH}>Contact</th>
                          <th className={TH_NUM}>Duration</th>
                          <th className={TH}>Outcome</th>
                          <th className={TH}>Disposition</th>
                          <th className={TH} title="Whether this call reached a live person, by the same voicemail-aware test the scorecard uses">Live person</th>
                          <th className={TH}>Note</th>
                          <th className={TH}>Recording</th>
                          <th className={TH}>Transcript</th>
                        </tr>
                      </thead>
                      <tbody className={TBODY}>
                        {logRows.map((r) => {
                          const m = media[r.wavv_call_id] ?? {};
                          // A transcript can only exist where a recording exists. Offering the
                          // control on an unrecorded row produces a guaranteed "no transcript",
                          // which reads as broken — so those rows show a dash instead.
                          const hasRecording = r.recorded === true;
                          const live = reachedHuman(r);
                          return (
                            <tr key={r.wavv_call_id} className={`${TR} align-top`}>
                              <td className={`${TD} whitespace-nowrap`}>
                                {r.started_at ? new Date(r.started_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : <Metric value={null} />}
                              </td>
                              {/* SOURCE — on every row, both values. The reader
                                  must never have to infer which system placed a
                                  call, because not being able to ask that
                                  question is why 473 GHL dials went unnoticed.
                                  Labelled "GHL" rather than "VibeReach": WAVV is
                                  itself embedded in VibeReach, so that name would
                                  fit both and distinguish neither. */}
                              <td className={`${TD} whitespace-nowrap`}>
                                <span
                                  className={`badge badge-sm ${isScored(r)
                                    ? "bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300"
                                    : "bg-violet-500/15 border-violet-500/40 text-violet-700 dark:text-violet-300"}`}
                                  title={isScored(r)
                                    ? "WAVV dialer session, mirrored from the WAVV Public API by wavv-sync."
                                    : "GHL / LeadConnector click-to-call placed from the Revenue Playbook, logged by the ghl-event-hook push."}
                                >
                                  {isScored(r) ? "WAVV" : "GHL"}
                                </span>
                                {/* Dedupe left a trace rather than a hole. */}
                                {r.also_seen_in === "ghl" && (
                                  <div
                                    className="text-[10px] text-gray-400 mt-0.5"
                                    title="A GHL/LeadConnector row for this same merchant and moment was folded into this one by de-duplication, so the call is counted once. The WAVV record is kept because it is the dialer's own."
                                  >
                                    also in GHL
                                  </div>
                                )}
                              </td>
                              <td className={`${TD} min-w-[11rem]`}>
                                {/* The Source column beside this one carries the
                                    dialer, so this cell stays about the person. */}
                                {r.setter_name ? (
                                  <span className="font-medium text-gray-900 dark:text-white">{r.setter_name}</span>
                                ) : (
                                  <span
                                    className="text-gray-400 italic"
                                    title={isScored(r)
                                      ? "This outbound number has no setter assigned — assign it in the Numbers tab"
                                      : "GHL did not name a user on this call, and no closers row maps it to a staff account"}
                                  >
                                    {r.caller_label ?? prettyPhone(r.caller_id)}
                                  </span>
                                )}
                                <div className="text-xs text-gray-400 mt-0.5">{prettyPhone(r.caller_id)}</div>
                              </td>
                              <td className={`${TD} min-w-[10rem]`}>
                                <Text value={r.contact_name} />
                                <div className="text-xs text-gray-400 mt-0.5">{prettyPhone(r.phone)}</div>
                              </td>
                              <td className={TD_NUM}>{r.seconds === null ? <Metric value={null} /> : hms(r.seconds)}</td>
                              <td className={`${TD} whitespace-nowrap`}><Text value={r.outcome} /></td>
                              <td className={`${TD} whitespace-nowrap`}>
                                {/* A GHL row has no disposition because GHL never
                                    asks for one — that is NOT the same finding as
                                    a WAVV call a setter failed to disposition, and
                                    the Disposition Review tab treats the latter as
                                    a coaching item. So it is labelled, not dashed
                                    into the same bucket. */}
                                {!isScored(r) && !r.disposition ? (
                                  <span
                                    className="text-xs text-gray-400 italic"
                                    title="GHL/LeadConnector does not ask the caller for a disposition, so there is none to show. This is not an un-dispositioned call — it is a call from a system that has no dispositions, and it is excluded from the conversation and positive rates rather than scored as a miss."
                                  >
                                    n/a for GHL
                                  </span>
                                ) : dispositionOf(r) && POSITIVE_DISPOSITIONS.includes(dispositionOf(r)!) ? (
                                  <>
                                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">{dispositionOf(r)}</span>
                                    <DerivedMark call={r} />
                                  </>
                                ) : (
                                  <>
                                    <Text value={dispositionOf(r)} />
                                    <DerivedMark call={r} />
                                  </>
                                )}
                              </td>
                              <td className={`${TD} whitespace-nowrap`}>
                                {/* UNKNOWN, not "machine". reachedHuman() returns
                                    false for a GHL row because it declines to
                                    guess, and printing that refusal as "machine"
                                    would turn a gap in the data into a verdict
                                    about the setter. */}
                                {!isScored(r) ? (
                                  <span
                                    className="text-gray-300 dark:text-gray-600"
                                    title="GHL/LeadConnector reports no human-vs-machine signal — its only status vocabulary is completed / no-answer / busy, and 'completed' covers a 3-second machine pickup and a 7-minute talk alike. Unknown, not machine."
                                  >
                                    —
                                  </span>
                                ) : (
                                  <span
                                    className={`badge badge-sm ${live ? "badge-success" : "badge-ghost"}`}
                                    title={live ? "Answered, and no voicemail/no-answer tell on the call" : "Voicemail, no answer, or never answered"}
                                  >
                                    {live ? "live" : "machine"}
                                  </span>
                                )}
                              </td>
                              <td className={`${TD} max-w-[14rem]`}>
                                {r.note
                                  ? <span className="text-xs whitespace-pre-wrap break-words">{r.note}</span>
                                  : <span className="text-gray-300 dark:text-gray-600" title="No note left on this call">—</span>}
                              </td>
                              <td className={`${TD} min-w-[13rem]`}>
                                {!hasRecording ? (
                                  <span
                                    className="text-gray-300 dark:text-gray-600 text-xs"
                                    title={!isScored(r)
                                      ? "Recordings are pulled from the WAVV API by call id; a GHL/LeadConnector click-to-call has no WAVV recording to fetch."
                                      : r.recorded === null
                                        ? "WAVV did not report whether this call was recorded"
                                        : "This call was not recorded"}
                                  >
                                    {/* "no recording" on a GHL row would read as
                                        "this call was not recorded", a claim about
                                        the call. The truth is about the SOURCE:
                                        recordings come from the WAVV API by call
                                        id, and a GHL row has no WAVV id. */}
                                    {isScored(r) ? "no recording" : "n/a for GHL"}
                                  </span>
                                ) : m.url ? (
                                  <audio controls preload="none" src={m.url} className="w-52 h-8" />
                                ) : (
                                  <div className="space-y-1">
                                    <button className="btn btn-xs btn-ghost gap-1" onClick={() => fetchRecording(r.wavv_call_id)} disabled={m.loadingRec}>
                                      <PlayIcon className="w-3 h-3" />{m.loadingRec ? "Loading…" : "Play"}
                                    </button>
                                    {m.recError && <div className="text-xs text-red-500 max-w-[13rem]">{m.recError}</div>}
                                  </div>
                                )}
                              </td>
                              <td className={`${TD} min-w-[16rem]`}>
                                {!hasRecording ? (
                                  <span
                                    className="text-gray-300 dark:text-gray-600"
                                    title={isScored(r)
                                      ? "This call was not recorded, so there is nothing to transcribe — WAVV only transcribes recorded calls"
                                      : "Transcripts come from the WAVV API, which has no record of a GHL/LeadConnector call. Not available for this source."}
                                  >
                                    {isScored(r) ? "—" : <span className="text-xs italic">n/a for GHL</span>}
                                  </span>
                                ) : (
                                  <>
                                    <button className="btn btn-xs btn-ghost gap-1" onClick={() => toggleTranscript(r.wavv_call_id)}>
                                      <DocumentTextIcon className="w-3 h-3" />{m.open ? "Hide" : "Transcript"}
                                    </button>
                                    {m.open && (
                                      <div className="mt-1.5 text-xs max-w-md">
                                        {m.loadingTx ? (
                                          <span className="text-gray-400">Loading…</span>
                                        ) : m.txError ? (
                                          <span className="text-amber-600 dark:text-amber-400">{m.txError}</span>
                                        ) : (
                                          <>
                                            {(m.summary ?? r.summary) && (
                                              <div className="mb-1.5 p-2 rounded bg-gray-100 dark:bg-gray-700/40">
                                                <span className="font-semibold">Summary: </span>{m.summary ?? r.summary}
                                              </div>
                                            )}
                                            {m.transcript
                                              ? <div className="whitespace-pre-wrap p-2 rounded bg-gray-100 dark:bg-gray-700/40 max-h-48 overflow-y-auto leading-relaxed">{m.transcript}</div>
                                              : <span className="text-gray-400">Recorded, but WAVV has not published a transcript for this call yet — they appear a few minutes after the call ends. Try again shortly.</span>}
                                          </>
                                        )}
                                      </div>
                                    )}
                                  </>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {logPages > 1 && (
                  <div className="flex items-center justify-between pt-2">
                    <span className="text-xs text-gray-400">Page {logPage + 1} of {logPages}</span>
                    <div className="join">
                      <button className="btn btn-xs join-item" disabled={logPage === 0} onClick={() => setLogPage((p) => Math.max(0, p - 1))}>Prev</button>
                      <button className="btn btn-xs join-item" disabled={logPage + 1 >= logPages} onClick={() => setLogPage((p) => p + 1)}>Next</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ═══════════════ NUMBERS (admin only) ═══════════════ */}
          {tab === "numbers" && canManageNumbers && (
            <div className="card shadow-sm">
              <div className="card-body p-4">
                <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                  <HashtagIcon className="w-5 h-5 text-mint-green" /> Outbound numbers → setters
                </h2>
                <div className="alert alert-info mt-2">
                  <InformationCircleIcon className="w-5 h-5 shrink-0" />
                  <div className="text-sm space-y-1">
                    <div>
                      <b>This is the only place per-setter attribution comes from.</b> WAVV's API exposes no
                      per-agent field on a call, so a dial is credited to whoever is assigned to the number it
                      was placed FROM. Assign a number here and every tab on this page re-attributes at once.
                    </div>
                    <div>
                      <b>Shared-number caveat:</b> if two setters dial from the same number, <u>all</u> of that
                      number's dials credit to the single assigned setter. To split credit, give each setter
                      their own outbound number in WAVV.
                    </div>
                    <div className="opacity-80">
                      Numbers seen on the wire but never added are listed too — assigning one adds it. Call
                      counts here are <b>all-time</b>, not limited to the date range above. The picker lists
                      active closers.
                    </div>
                  </div>
                </div>

                {numbersError && (
                  <div className="alert alert-error mt-3">
                    <ExclamationTriangleIcon className="w-5 h-5" />
                    <span>{numbersError}</span>
                  </div>
                )}

                {numberRows === null ? (
                  <p className="text-sm text-gray-400 py-4">
                    {numbersError ? "Outbound numbers could not be read — this is unknown, not an empty list." : "Loading numbers…"}
                  </p>
                ) : numberRows.length === 0 ? (
                  <p className="text-sm text-gray-400 py-4">No outbound numbers have been seen in wavv_calls yet.</p>
                ) : (
                  <div className={`${TABLE_WRAP} mt-3`}>
                    <table className={TABLE}>
                      <thead className={THEAD}>
                        <tr>
                          <th className={TH}>Number</th>
                          <th className={TH_NUM}>Calls (all time)</th>
                          <th className={TH}>Last used</th>
                          <th className={TH}>Label</th>
                          <th className={TH}>Assigned setter</th>
                          <th className={TH}>State</th>
                          <th className={TH} />
                        </tr>
                      </thead>
                      <tbody className={TBODY}>
                        {numberRows.map((n) => {
                          const draft = numberDrafts[n.caller_id] ?? { setter_id: n.setter_id ?? "", label: n.label ?? "" };
                          const dirty = draft.setter_id !== (n.setter_id ?? "") || draft.label !== (n.label ?? "");
                          return (
                            <tr key={n.caller_id} className={`${TR} align-top`}>
                              <td className={`${TD} font-medium text-gray-900 dark:text-white whitespace-nowrap`}>
                                {prettyPhone(n.caller_id)}
                                <div className="text-xs text-gray-400 mt-0.5">{n.caller_id}</div>
                              </td>
                              <td className={TD_NUM}>{n.call_count.toLocaleString()}</td>
                              <td className={`${TD} whitespace-nowrap`}>
                                {n.last_seen ? new Date(n.last_seen).toLocaleDateString() : <Metric value={null} />}
                              </td>
                              <td className={TD}>
                                <input
                                  type="text"
                                  className="input input-xs input-bordered w-44"
                                  placeholder="e.g. WAVV outbound line 1"
                                  value={draft.label}
                                  onChange={(e) => setNumberDrafts((d) => ({ ...d, [n.caller_id]: { ...draft, label: e.target.value } }))}
                                />
                              </td>
                              <td className={TD}>
                                <select
                                  className="select select-xs select-bordered w-52"
                                  value={draft.setter_id}
                                  onChange={(e) => setNumberDrafts((d) => ({ ...d, [n.caller_id]: { ...draft, setter_id: e.target.value } }))}
                                >
                                  <option value="">— Unassigned —</option>
                                  {setterOptions.map((s) => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                  ))}
                                  {/* A setter assigned earlier who has since left the active roster must
                                      still render, or the picker would silently show "Unassigned". */}
                                  {n.setter_id && !setterOptions.some((s) => s.id === n.setter_id) && (
                                    <option value={n.setter_id}>{n.setter_name ?? "Assigned (inactive closer)"}</option>
                                  )}
                                </select>
                              </td>
                              <td className={`${TD} whitespace-nowrap`}>
                                {n.is_assigned ? (
                                  <span className="badge badge-sm badge-success">assigned</span>
                                ) : n.in_mapping_table ? (
                                  <span className="badge badge-sm badge-warning">unassigned</span>
                                ) : (
                                  <span className="badge badge-sm badge-ghost" title="Seen on the wire but never added to the mapping table — saving adds it">new</span>
                                )}
                              </td>
                              <td className={`${TD} whitespace-nowrap`}>
                                <button
                                  className="btn btn-xs btn-primary"
                                  disabled={!dirty || savingNumber === n.caller_id}
                                  onClick={() => saveNumber(n)}
                                >
                                  {savingNumber === n.caller_id ? "Saving…" : "Save"}
                                </button>
                                {numberSaved === n.caller_id && !dirty && (
                                  <span className="ml-2 text-xs text-emerald-600 dark:text-emerald-400">Saved</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Small shared pieces ──────────────────────────────────────────────────────
type SortKey =
  | "name" | "dials" | "dialsPerDay" | "connects" | "human" | "conversations"
  | "positives" | "talk" | "appointments" | "appsSent" | "appsSigned" | "funded";

/** `groupStart` marks the first PIPELINE column, which carries the vertical rule
 *  separating it from the dialing group. */
const SETTER_COLUMNS: { key: SortKey | null; label: string; align: string; help?: string; groupStart?: boolean }[] = [
  { key: "name",          label: "Setter / number", align: "text-left" },
  { key: "dials",         label: "Dials",     align: "text-right", help: "Outbound calls placed from this setter's number(s)" },
  { key: "dialsPerDay",   label: "Dials/day", align: "text-right", help: "Dials ÷ days in this range on which this setter actually dialed" },
  { key: "connects",      label: "Connects",  align: "text-right", help: "Calls with an answer timestamp — includes answering machines" },
  { key: null,            label: "Answer %",  align: "text-right", help: "Connects ÷ dials" },
  { key: "human",         label: "Humans",    align: "text-right", help: "Answered and not a voicemail/no-answer. WAVV's human flag is NOT used — it marks voicemails as human." },
  { key: null,            label: "Human %",   align: "text-right", help: "Humans ÷ connects" },
  { key: "conversations", label: "Convos",    align: "text-right", help: CONVERSATION_HELP },
  { key: "positives",     label: "Positive",  align: "text-right", help: "MERCHANTS this setter got a positive disposition from (Interested · Appointment Set · Partial Application · Full Application · Full App + Statements · Callback), not calls — one merchant called back twice counts once. Folded within THIS setter's own work, so a merchant two setters both reached counts for each of them, and this column can sum higher than the combined funnel's Positives rung." },
  { key: "appointments",  label: "Appts",     align: "text-right", help: "Deals in THIS SETTER'S BOOK (assigned to them) with an appointment booked in this range", groupStart: true },
  { key: "appsSent",      label: "Apps sent", align: "text-right", help: "Applications THIS SETTER SENT in this range — keyed on who pressed send (deals.application_sent_by), not on who the deal is assigned to. An \u2248N note means N of them have a sender we reconstructed from the activity log after the fact rather than recorded at the time; treat those as our best reading, not as proof." },
  { key: "appsSigned",    label: "Signed",    align: "text-right", help: "Of the applications this setter sent in range, how many the merchant actually SIGNED. Sending is not the outcome — a sent application nobody signed is a deal stopped dead. \"?N\" means N of their sends have a signature state we could not read; \u2014 means the signature ledger itself was unreadable." },
  { key: "funded",        label: "Funded",    align: "text-right", help: "Deals in THIS SETTER'S BOOK funded in this range" },
];

/** Sum a column of possibly-null values. If ANY value is unknown the total is
 *  unknown — a partial sum presented as a total is a lie. */
function sumOrDash(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length === 0) return <Metric value={null} />;
  return <span>{known.reduce((a, b) => a + b, 0).toLocaleString()}</span>;
}

// ── FunnelCard ───────────────────────────────────────────────────────────────
// The whole funnel body — stage bars, counts, % of dials, step-conversion RAG
// chips — over WHATEVER set of calls it is handed. The Combined view passes
// every loaded row; the By-setter / By-number views pass one group's rows. One
// renderer means a grouped card and the team card can never disagree.
//
// `compact` is the grid variant: same numbers, same RAG rule, tighter layout so
// several funnels sit side by side for comparison.
function FunnelCard({
  calls, title, subtitle, badge, targetFor, compact = false, icon = false, headerRight,
  onPositivesClick, onApplicationsClick, appsForScope, children,
}: {
  calls: SetterCall[];
  title: string;
  subtitle?: string;
  badge?: string;
  targetFor: TargetLookup;
  compact?: boolean;
  icon?: boolean;
  headerRight?: ReactNode;
  /** When set, the bottom "Positive dispositions" count becomes a jump link to
   *  the list of those exact merchants (each one openable to its calls). */
  onPositivesClick?: () => void;
  /** When set, the "Applications" count becomes a jump link to the list of the
   *  deals that rung counted — the drill-down it spent months without. */
  onApplicationsClick?: () => void;
  /** Deal-derived Applications rung for THIS card's scope+range. See AppsRung:
   *  object → draw it, null → draw it unreadable, undefined → omit the rung. */
  appsForScope?: AppsRung | null;
  children?: ReactNode;
}) {
  const funnel = useMemo(() => computeFunnel(calls), [calls]);
  const stages = useMemo(() => funnelStagesOf(funnel, appsForScope), [funnel, appsForScope]);

  // Honest empty: a group with no dials has nothing to draw, so it draws
  // nothing rather than a card of zeros and dashes.
  if (funnel.dials === 0) return null;

  return (
    <div className="card shadow-sm">
      <div className={`card-body ${compact ? "p-3.5 space-y-3" : "p-4 space-y-4"}`}>
        <div className={`flex flex-wrap justify-between gap-x-3 ${subtitle ? "items-start gap-y-1" : "items-center gap-y-3"}`}>
          <div className="min-w-0">
            <h2 className={`font-semibold text-gray-900 dark:text-white flex items-center gap-2 ${compact ? "text-sm" : ""}`}>
              {icon && <FunnelIcon className="w-5 h-5 text-mint-green shrink-0" />}
              <span className="truncate" title={title}>{title}</span>
              {badge && (
                <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-600 dark:text-amber-400">
                  {badge}
                </span>
              )}
            </h2>
            {subtitle && (
              <div className="text-xs text-gray-400 truncate" title={subtitle}>{subtitle}</div>
            )}
          </div>
          {headerRight ?? (compact && (
            <div className="text-right shrink-0">
              <div className="text-base font-semibold text-gray-900 dark:text-white tabular-nums leading-tight">
                {funnel.dials.toLocaleString()}
              </div>
              <div className="text-[10px] uppercase tracking-wide text-gray-400">dials</div>
            </div>
          ))}
        </div>

        <StageBars
          stages={stages}
          targetFor={targetFor}
          compact={compact}
          ofLabel="of dials"
          jumps={{
            ...(onPositivesClick
              ? {
                  positives: {
                    onJump: onPositivesClick,
                    title: "Jump to every merchant with a positive disposition in this range — and, on a merchant worked more than once, every call behind them",
                    linkLabel: (n: number) =>
                      n === 1 ? "see the 1 merchant →" : `see all ${n.toLocaleString()} merchants →`,
                  },
                }
              : {}),
            ...(onApplicationsClick
              ? {
                  applications: {
                    onJump: onApplicationsClick,
                    title: "Jump to the applications actually sent in this range",
                    linkLabel: (n: number) =>
                      n === 1 ? "see the 1 application →" : `see all ${n.toLocaleString()} applications →`,
                  },
                }
              : {}),
          }}
        />

        {children}
      </div>
    </div>
  );
}

// ── StageBars ────────────────────────────────────────────────────────────────
// The bar/count/step-chip stack, shared by the WAVV dial funnel (FunnelCard) and
// the Synergy pipeline funnel (SourceFunnelPanel). Stage 0 is the denominator
// for every bar's width and for the "% of <ofLabel>" line, so the two funnels
// draw identically even though they count entirely different things.
function StageBars({
  stages, targetFor, compact = false, ofLabel, jumps,
}: {
  stages: FunnelStage[];
  targetFor: TargetLookup;
  compact?: boolean;
  /** Names the denominator: "of dials" on the dial funnel, "of leads" on the
   *  pipeline one. Never guessed from the data. */
  ofLabel: string;
  /** Stage key → its drill-down, drawn as a SELF-DESCRIBING link beside the
   *  count. A map rather than a single key because EVERY number on this page is
   *  supposed to have a list behind it — the Applications rung was the one that
   *  did not, which is how a real application that was actually sent ended up
   *  visible nowhere on the page.
   *
   *  `linkLabel` gets the rung's count and must return words, not a glyph. The
   *  first version of this drew "1 ↓" and the owner missed the panel twice: a
   *  bare arrow beside a number reads as decoration, or worse, as a trend
   *  indicator — which on a funnel is a confidently wrong guess. The link has to
   *  say what clicking it does. */
  jumps?: Record<string, { onJump: () => void; title: string; linkLabel: (count: number) => string }>;
}) {
  const total = stages[0]?.count ?? 0;
  return (
        <div className={compact ? "space-y-2.5" : "space-y-3"}>
          {stages.map((s, i) => {
            const { target, isDefault } = s.targetKey ? targetFor(s.targetKey) : { target: null, isDefault: false };
            // WIDTH always uses stage 0, so the bars still draw one funnel that
            // narrows. Only the PERCENTAGE may be told to divide by a smaller,
            // honest population — see FunnelStage.shareBase.
            const widthPct = total > 0 ? Math.max((s.count / total) * 100, s.count > 0 ? 1.5 : 0) : 0;
            const shareBase = s.shareBase ?? total;
            const shareOf = s.shareBase != null ? (s.shareLabel ?? ofLabel) : ofLabel;
            const sharePct = shareBase > 0 ? (s.count / shareBase) * 100 : null;
            const ofDials = sharePct === null ? "—" : `${sharePct.toFixed(1)}% ${shareOf}`;
            // The industry chip goes next to whichever percentage it is
            // actually comparable to — see FunnelStage.benchmark.
            const bm = s.benchmark ? INDUSTRY_BENCHMARKS[s.benchmark.id] : null;
            const bmValue = s.benchmark ? (s.benchmark.basis === "step" ? s.stepPct : sharePct) : null;
            const bmRag = bm ? benchmarkRag(bmValue, bm) : "none";
            const bmChip = s.benchmark ? (
              <BenchmarkChip id={s.benchmark.id} value={bmValue} compact={compact} />
            ) : null;

            // ── PRECEDENCE: a rung that SHOWS an industry band is COLOURED by
            // that band, judged on the band's OWN denominator.
            //
            // This rung used to be coloured by ragOf(stepPct, target) no matter
            // what the chip beside it was comparing. On "Reached a human" that
            // meant the line read "13.0% of dials", the chip read "industry
            // 3–5% of dials", and the pill went amber — because it was quietly
            // grading 15.5% of ANSWERS against a built-in 30/15 default. Three
            // numbers, one colour, and the colour belonged to none of the two
            // things on screen. Now the metric shown, the band, and the colour
            // are one comparison. Rungs with NO band keep the KPI-target
            // behaviour untouched.
            //
            // Amber, never red: an industry rule of thumb has not earned red —
            // see the palette note in industryBenchmarks.ts.
            const judgedByBenchmark = bmRag !== "none";
            const rag: Rag = judgedByBenchmark
              ? (bmRag === "green" ? "green" : "amber")
              : ragOf(s.stepPct, target);
            /** True when the band's denominator is the "% of <ofLabel>" line, so
             *  THAT is the number wearing the colour and the step rate demotes to
             *  a plain, uncoloured secondary stat. */
            const judgedShare = judgedByBenchmark && s.benchmark?.basis === "ofTotal";
            const judgedTitle = bm
              ? `Judged against the industry band — ${bm.band}: ${benchmarkVerdict(bmRag, bm)}`
              : undefined;

            const stepPctText = s.stepPct !== null && Number.isFinite(s.stepPct)
              ? `${s.stepPct.toFixed(compact ? 0 : 1)}%`
              : null;

            // The step rate: a plain secondary stat when the band judges the
            // share instead, otherwise the rung's coloured pill.
            const stepNode = judgedShare ? (
              <span
                className={`inline-flex items-center gap-1 ${compact ? "text-[10px]" : "text-xs"} text-gray-500 dark:text-gray-400`}
                title="Secondary stat — a different denominator from the industry band on this rung, so it does not colour it"
              >
                {stepPctText === null
                  ? <Metric value={null} />
                  : <span className="font-semibold tabular-nums">{stepPctText}</span>}
                <span className="opacity-70">{compact ? s.stepShort : s.stepLabel}</span>
              </span>
            ) : (
              <span
                className={`inline-flex items-center gap-1 rounded-full border ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-xs"} ${RAG_CHIP[rag]}`}
                title={judgedTitle}
              >
                {judgedByBenchmark
                  ? (stepPctText === null
                      ? <Metric value={null} />
                      : <span className={`font-semibold tabular-nums ${RAG_TEXT[rag]}`}>{stepPctText}</span>)
                  : <RagPct value={s.stepPct} target={target} digits={compact ? 0 : 1} />}
                <span className="opacity-70">{compact ? s.stepShort : s.stepLabel}</span>
                {isDefault && !judgedByBenchmark && (
                  <span title="Judged against a built-in default — no threshold stored in ph_dialer_kpi_targets">·</span>
                )}
              </span>
            );

            // The "% of dials" line: a coloured pill when the band judges it,
            // otherwise the plain grey line it has always been.
            const shareNode = judgedShare ? (
              <span
                className={`inline-flex items-center gap-1 shrink-0 rounded-full border ${compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-xs"} ${RAG_CHIP[rag]}`}
                title={judgedTitle}
              >
                <span className="font-semibold tabular-nums">{sharePct === null ? "—" : `${sharePct.toFixed(1)}%`}</span>
                <span className="opacity-70">{shareOf}</span>
              </span>
            ) : (
              <span className={compact ? "truncate" : undefined}>{ofDials}</span>
            );
            const bar = (
              <div className={`${compact ? "h-4" : "h-7"} w-full rounded bg-gray-200 dark:bg-gray-700/40 overflow-hidden`}>
                <div
                  className={`h-full ${i === 0 ? "bg-sky-500" : RAG_BAR[rag]} transition-all`}
                  style={{ width: `${widthPct}%` }}
                />
              </div>
            );

            // Where the caller supplied a drill-down for this stage, its count
            // renders as a link instead of plain text.
            // An UNREADABLE rung is never a link: "—" is not a row set, and a
            // drill-down offered on an unknown reads as "there is a list and it
            // is empty".
            const jump = jumps?.[s.key];
            const jumpable = !!jump && s.count > 0 && !s.unreadable;
            const countBase = `${compact ? "text-sm shrink-0" : "text-base"} font-semibold tabular-nums`;
            // UNREADABLE draws "—", never "0" — an unloaded source must not read
            // as an empty result (see readers-must-distinguish-unreadable).
            const countText = s.unreadable ? "—" : s.count.toLocaleString();
            // The count stays the funnel's plain figure; the DRILL-DOWN is the
            // worded link below it. See FunnelStage jumps / linkLabel.
            const countNode = (
              <span className={`${countBase} text-gray-900 dark:text-white`}>{countText}</span>
            );
            const jumpNode = jumpable ? (
              <button
                type="button"
                onClick={jump.onJump}
                title={jump.title}
                className={`${compact ? "text-[10px]" : "text-xs"} font-medium text-mint-green hover:underline underline-offset-2 whitespace-nowrap`}
              >
                {jump.linkLabel(s.count)}
              </button>
            ) : null;

            // The kind-of-fact chip. Printed on the rung in BOTH densities —
            // the whole point is that it is legible without hovering.
            const kindChip = s.kindNote ? (
              <span
                className={`inline-flex shrink-0 items-center rounded-full border ${
                  compact ? "px-1.5 py-0 text-[9px]" : "px-1.5 py-0.5 text-[10px]"
                } font-medium ${
                  s.kindNote.tone === "file"
                    ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                    : "border-gray-200 dark:border-gray-700 bg-gray-100/70 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400"
                }`}
                title={
                  s.kindNote.tone === "file"
                    ? "Read from the deals table — a stamp on a real deal, not something a setter types. A merchant can appear on this rung AND on a disposition rung; that is not double counting."
                    : "A disposition the setter typed on the call. It is not the same fact as an application on file, and neither one is a subset of the other."
                }
              >
                {s.kindNote.text}
              </span>
            ) : null;

            if (compact) {
              return (
                <div key={s.key} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="inline-flex min-w-0 items-baseline gap-1.5">
                      <span className="text-xs font-medium text-gray-700 dark:text-gray-200 truncate" title={s.help}>
                        {s.short}
                      </span>
                      {kindChip}
                    </span>
                    {countNode}
                  </div>
                  {bar}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    {/* min-w-0 + an inner truncate: the chip must never be the
                        thing the ellipsis eats. */}
                    <span className="inline-flex items-center gap-1 min-w-0 text-[10px] text-gray-400">
                      {shareNode}
                      {s.benchmark?.basis === "ofTotal" && bmChip}
                    </span>
                    {i === 0 ? (
                      <span className="text-[10px] text-gray-400 shrink-0">start</span>
                    ) : (
                      <span className="shrink-0 inline-flex items-center gap-1">
                        {stepNode}
                        {s.benchmark?.basis === "step" && bmChip}
                      </span>
                    )}
                  </div>
                  {s.secondaryLine && (
                    <div className="text-[10px] text-gray-400">{s.secondaryLine}</div>
                  )}
                  {jumpNode && <div>{jumpNode}</div>}
                </div>
              );
            }

            return (
              <div key={s.key} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <div className="w-full sm:w-52 shrink-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="text-sm font-medium text-gray-900 dark:text-white" title={s.help}>{s.label}</div>
                    {kindChip}
                  </div>
                  <div className="text-xs text-gray-400 flex flex-wrap items-center gap-1.5">
                    {shareNode}
                    {s.benchmark?.basis === "ofTotal" && bmChip}
                  </div>
                  {s.secondaryLine && (
                    <div className="text-[11px] text-gray-400 mt-0.5">{s.secondaryLine}</div>
                  )}
                  {/* The drill-down sits under the LABEL, on the reading edge of
                      the row, rather than tucked against the right margin where
                      an arrow once went unnoticed twice. */}
                  {jumpNode && <div className="mt-0.5">{jumpNode}</div>}
                </div>
                <div className="flex-1 min-w-0">{bar}</div>
                <div className="w-full sm:w-56 shrink-0 flex flex-wrap items-center justify-between sm:justify-end gap-x-3 gap-y-1">
                  {countNode}
                  {i === 0 ? (
                    <span className="text-xs text-gray-400">start</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      {stepNode}
                      {s.benchmark?.basis === "step" && bmChip}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
  );
}

function RagLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
      <span className="font-semibold text-gray-600 dark:text-gray-300">What the colors mean:</span>
      <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> <b className="text-emerald-600 dark:text-emerald-400">Green</b> = at or above target</span>
      <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> <b className="text-amber-600 dark:text-amber-400">Yellow</b> = below target — needs attention</span>
      <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-500" /> <b className="text-red-600 dark:text-red-400">Red</b> = well off target</span>
      <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-gray-400" /> <b>Grey</b> = no target set / no data</span>
    </div>
  );
}

// ── ActivityHeatmap ──────────────────────────────────────────────────────────
// "On the phone 9–11, quiet 11–1", drawn rather than argued. The WHOLE FLOOR
// first, then one block per LINE — never per person, because the lines are
// shared (see the block above TalkRow). Rows = local calendar day, columns =
// local hour, shaded by dials or by talk minutes.
//
// A CSS grid, not Recharts: this is a categorical day × hour matrix, and every
// Recharts shape that could draw it (scatter with sized points, stacked bars)
// would have to fake the cell geometry. The page's chart styling is matched by
// hand instead — same borders, same muted axis grey, same tabular numerals.
//
// SHADED AGAINST ONE SCALE. The busiest cell anywhere on the grid sets the
// darkest green for EVERY block, so two lines are directly comparable; per-block
// normalisation would paint a quiet line as busy as a loud one. The floor block
// is excluded from setting that scale — it is the sum of the others and would
// wash every line out. An hour with no activity gets no fill at all, so a gap in
// the day reads as a hole.
function ActivityHeatmap({
  rows, grids, days, hours, metric, onMetric, floor,
}: {
  rows: TalkRow[];
  grids: Map<string, TalkGridDay[]>;
  days: string[];
  hours: number[];
  metric: TalkMetric;
  onMetric: (m: TalkMetric) => void;
  floor: { dials: number; talkSeconds: number };
}) {
  // Per-day rows get unreadable past a week or so, so a long range opens
  // collapsed into one aggregate day — overridable, never silently imposed.
  const [scopeOverride, setScopeOverride] = useState<"day" | "combined" | null>(null);
  const scope = scopeOverride ?? (days.length > 7 ? "combined" : "day");

  const valueOf = useCallback(
    (g: TalkGridDay, h: number) => (metric === "dials" ? g.dials[h] : g.talkSeconds[h] / 60),
    [metric],
  );

  /** Each drawable block, plus the single darkest per-LINE value on the grid. */
  const { blocks, max } = useMemo(() => {
    let peak = 0;
    const build = (key: string) => {
      const dayGrids = grids.get(key) ?? [];
      if (scope === "combined") {
        const totals = new Array<number>(24).fill(0);
        for (const g of dayGrids) for (let h = 0; h < 24; h++) totals[h] += valueOf(g, h);
        return [{
          label: `${dayGrids.length} day${dayGrids.length === 1 ? "" : "s"}`,
          title: dayGrids.length > 0 ? `${dayGrids[0].day} → ${dayGrids[dayGrids.length - 1].day}` : "No dialing days",
          values: totals,
        }];
      }
      // Every day in the RANGE gets a row, including days this line did not
      // dial — an absent row would hide a dead day entirely.
      const byDay = new Map(dayGrids.map((g) => [g.day, g]));
      return days.map((day) => {
        const g = byDay.get(day);
        const values = new Array<number>(24).fill(0);
        if (g) for (let h = 0; h < 24; h++) values[h] = valueOf(g, h);
        const d = parseYmdLocal(day);
        return {
          label: d.toLocaleDateString(undefined, { weekday: "short", month: "numeric", day: "numeric" }),
          title: g ? day : `${day} — no dials`,
          values,
        };
      });
    };

    const lineBlocks = rows.map((r) => {
      const cells = build(r.key);
      // Only the LINE blocks set the shading scale — the floor block is their
      // sum and would flatten every line to near-white against it.
      for (const c of cells) for (const h of hours) if (c.values[h] > peak) peak = c.values[h];
      return {
        key: r.key,
        title: `Line ${r.lineNo} · ${r.callerId ? prettyPhone(r.callerId) : "no caller ID"}`,
        subtitle: r.mappedName ? `mapped: ${r.mappedName} · shared line` : "no setter mapped",
        isFloor: false,
        dials: r.dials,
        talkSeconds: r.talkSeconds,
        cells,
      };
    });

    // The floor first: the question "is the room on the phone right now" is the
    // one this grid can answer without any attribution at all.
    const blocks = [
      {
        key: FLOOR_KEY,
        title: "Whole floor",
        subtitle: "every line combined — no attribution needed to read this",
        isFloor: true,
        dials: floor.dials,
        talkSeconds: floor.talkSeconds,
        cells: build(FLOOR_KEY),
      },
      ...lineBlocks,
    ];
    return { blocks, max: peak };
  }, [rows, grids, days, hours, scope, valueOf, floor]);

  const unit = metric === "dials" ? "dials" : "talk min";
  const fmt = (v: number) => (metric === "dials" ? v.toLocaleString() : v.toFixed(1));
  const gridCols = { gridTemplateColumns: `5.5rem repeat(${hours.length}, minmax(0, 1fr))` };

  return (
    <div className="card shadow-sm">
      <div className="card-body p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <ClockIcon className="w-5 h-5 text-mint-green" /> When the floor is on the phone
            </h2>
            <p className="text-xs text-gray-400 mt-1">
              Hour of day on <b>your local clock</b> — the same clock the date-range pills use. (Call timestamps
              elsewhere on this page are stamped Eastern, so the two are labelled rather than blended.)
            </p>
            <p className="text-xs text-gray-400 mt-1">
              The floor block needs no attribution to be true. Each <b>line</b> block below it is a shared number,
              so a quiet stretch there means <b>that line</b> went quiet — not that a named person stopped dialing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Heatmap metric" className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-100/60 dark:bg-gray-800/50 p-0.5">
              {([["talk", "Talk minutes"], ["dials", "Dials"]] as const).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={metric === id}
                  onClick={() => onMetric(id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    metric === id
                      ? "bg-white text-gray-900 dark:text-white shadow-sm"
                      : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {days.length > 1 && (
              <div role="tablist" aria-label="Heatmap rows" className="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-100/60 dark:bg-gray-800/50 p-0.5">
                {([["day", "By day"], ["combined", "All days"]] as const).map(([id, label]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={scope === id}
                    onClick={() => setScopeOverride(id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      scope === id
                        ? "bg-white text-gray-900 dark:text-white shadow-sm"
                        : "text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {hours.length === 0 || blocks.length === 0 ? (
          <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-3 text-sm text-gray-500 dark:text-gray-400 mt-3">
            No dial carries a start time in this range, so there is no hour-of-day picture to draw.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto mt-3">
              <div className="min-w-[38rem] space-y-4">
                {blocks.map((block) => (
                  <div key={block.key} className={block.isFloor ? "pb-3 border-b border-gray-200 dark:border-gray-700" : undefined}>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1.5">
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{block.title}</span>
                      <span className="text-[11px] text-gray-400">{block.subtitle}</span>
                      <span className="text-xs text-gray-400">
                        · {block.dials.toLocaleString()} dials · {(block.talkSeconds / 60).toFixed(1)} talk min
                      </span>
                    </div>

                    {/* Hour ruler */}
                    <div className="grid gap-px" style={gridCols}>
                      <div />
                      {hours.map((h) => (
                        <div key={h} className="text-[10px] text-gray-400 text-center tabular-nums pb-0.5">
                          {hourLabel(h)}
                        </div>
                      ))}
                    </div>

                    {block.cells.map((c) => (
                      <div key={c.label} className="grid gap-px items-center" style={gridCols}>
                        <div className="text-[11px] text-gray-500 dark:text-gray-400 pr-2 truncate" title={c.title}>
                          {c.label}
                        </div>
                        {hours.map((h) => {
                          const v = c.values[h];
                          return (
                            <div
                              key={h}
                              className="h-6 rounded-sm border border-gray-200/60 dark:border-gray-700/60 bg-gray-100/40 dark:bg-gray-800/40"
                              style={{ backgroundColor: heatFill(v, max) }}
                              title={`${c.title} · ${hourLabel(h)} — ${v > 0 ? `${fmt(v)} ${unit}` : `no ${unit}`}`}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            {/* Scale */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400 mt-3">
              <span className="font-semibold text-gray-600 dark:text-gray-300">Shading:</span>
              <span>none</span>
              <span className="flex items-center gap-px">
                {[0.2, 0.4, 0.6, 0.8, 1].map((f) => (
                  <span key={f} className="w-5 h-3 rounded-sm border border-gray-200/60 dark:border-gray-700/60" style={{ backgroundColor: heatFill(f * max, max) }} />
                ))}
              </span>
              <span className="tabular-nums">{fmt(max)} {unit} — the busiest hour on any single LINE</span>
              <span className="opacity-80">· one scale across every block, so the lines compare like for like. The whole-floor block is their sum, so its heavy hours saturate.</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function EmptyRange({ total }: { total: number | null }) {
  return (
    <div className="alert">
      <InformationCircleIcon className="w-5 h-5" />
      <span>
        No outbound calls in this range. {total === null ? "The all-time count is unreadable." : `${total.toLocaleString()} outbound call${total === 1 ? "" : "s"} are mirrored across all time.`}
      </span>
    </div>
  );
}

// ── SourceFunnelPanel ────────────────────────────────────────────────────────
// The whole Live Transfers / Real-Time tab: summary tiles, the team pipeline
// funnel, and the per-setter breakdown. One component serves both products —
// they differ only by lead_source and by KPI-target prefix, so a difference
// between the two tabs can only ever be a difference in the DATA.
function SourceFunnelPanel({
  def, cohort, loading, error, truncated, factsError, targetFor, rangeLabel, anyNameUnknown,
}: {
  def: SourceTabDef;
  /** Which of the two extra rung reads failed, if either. Named out loud —
   *  those rungs draw "—" and the reader is told why, not left to guess. */
  factsError?: string | null;
  /** null = the deals read FAILED. Not "no leads" — the difference is the whole
   *  point, and the two render completely differently. */
  cohort: { deals: SourceDeal[]; counts: PipeCounts; groups: PipeGroup[] } | null;
  loading: boolean;
  error: string | null;
  truncated: boolean;
  targetFor: TargetLookup;
  rangeLabel: string;
  anyNameUnknown: boolean;
}) {
  // Closer filter. Purely a view over the already-loaded cohort — no new query,
  // and it never changes what was READ, only what is shown.
  const [closerKey, setCloserKey] = useState<string>(ALL_CLOSERS);

  /** The cohort narrowed to the picked closer. A closer's own group already
   *  carries its deals and counts, so the filtered view is that one group —
   *  the team funnel and the tiles can never disagree with the row. */
  const view = useMemo(() => {
    if (!cohort) return null;
    if (closerKey === ALL_CLOSERS) return cohort;
    const g = cohort.groups.find((x) => x.key === closerKey);
    if (!g) return { deals: [], counts: computePipeline([]), groups: [] };
    return { deals: g.deals, counts: g.counts, groups: [g] };
  }, [cohort, closerKey]);

  const stages = useMemo(
    () => (view ? pipelineStagesOf(view.counts, def.targetPrefix) : []),
    [view, def.targetPrefix],
  );

  const filtered = closerKey !== ALL_CLOSERS;
  const filteredName = filtered ? (view?.groups[0]?.name ?? "this closer") : null;

  const header = (
    <div className="card shadow-sm">
      <div className="card-body p-4 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
            {def.id === "live_transfers"
              ? <ArrowsRightLeftIcon className="w-5 h-5 text-mint-green" />
              : <BoltIcon className="w-5 h-5 text-mint-green" />}
            {def.label} — pipeline outcomes
          </h2>
          {cohort && cohort.groups.length > 0 && (
            <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              <span className="font-semibold text-gray-600 dark:text-gray-300">Closer:</span>
              <select
                className="select select-xs select-bordered"
                value={closerKey}
                onChange={(e) => setCloserKey(e.target.value)}
                title="Narrows every number on this tab to one closer's deals. Applies on top of the date range."
              >
                <option value={ALL_CLOSERS}>All closers</option>
                {cohort.groups.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.name} ({g.counts.received.toLocaleString()})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400">{def.blurb}</p>
        <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-2 text-xs text-gray-500 dark:text-gray-400 space-y-1">
          <div>
            <b className="text-gray-700 dark:text-gray-200">These are pipeline outcomes from Deals, not WAVV dial counts.</b>{" "}
            Nothing on this tab is a dial, a connect or a disposition — every number is a deal position.
          </div>
          <div>
            <b className="text-gray-700 dark:text-gray-200">The range is when the lead was RECEIVED</b> (
            <code>deals.created_at</code>), so this is a cohort: <b>{rangeLabel}</b>'s leads followed to wherever they
            have got to <i>as of now</i>. A cohort that only just landed has not had time to convert — read a short
            range as early, not as bad.
          </div>
          <div>
            <b className="text-gray-700 dark:text-gray-200">How a stage is counted:</b> a lead counts at a stage if it
            carries that stage's timestamp <i>or</i> its current status is at-or-past that stage on the MCA ladder — so
            a funded deal counts at Contacted, Qualifying and Application Sent too. A lead parked in
            Nurture / Declined / Dead is read at the last active stage it held before it was parked. The deepest of
            those readings wins, which is why a later stage can never out-count an earlier one.
          </div>
          <div>
            <b className="text-gray-700 dark:text-gray-200">Signed and Submitted are facts, not stages.</b> Signed is
            a completed e-signature on the application itself (<code>public.is_application_doc_name()</code> in SQL —
            the Broker Compensation Disclosure is a different document and does not count). Submitted is a{" "}
            <code>deal_submissions</code> row, never <code>deals.status</code>, because a status can lag its own
            submission by hours. The same deepest-reading-wins rule applies to both, so a submitted deal counts at
            Signed and Bank Statements as well — and any deal counted at Signed <i>without</i> a signature on file is
            counted and said out loud under that rung rather than folded in quietly.
          </div>
          {filtered && (
            <div className="text-emerald-700 dark:text-emerald-400">
              <b>Filtered to {filteredName}.</b> Every tile, funnel step and row below counts only their {def.noun}s —
              clear the filter to read the whole floor.
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (error) {
    return (
      <div className="space-y-4">
        {header}
        <div className="alert alert-error">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <div>
            <div className="font-semibold">Could not read {def.label.toLowerCase()} from Deals.</div>
            <div className="text-sm opacity-90">
              {error} — this is <b>unreadable</b>, not an empty cohort. Nothing below is being shown as zero.
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loading || cohort === null || view === null) {
    return (
      <div className="space-y-4">
        {header}
        <div className="flex items-center gap-2 text-gray-400 text-sm">
          <span className="loading loading-spinner loading-sm" /> Loading {def.label.toLowerCase()}…
        </div>
      </div>
    );
  }

  const c = view.counts;

  if (c.received === 0) {
    return (
      <div className="space-y-4">
        {header}
        <div className="alert">
          <InformationCircleIcon className="w-5 h-5" />
          {filtered ? (
            // The cohort itself is not empty — the CLOSER FILTER emptied it. Said
            // plainly so nobody reads a filtered view as a dead range.
            <span>
              This range has <b>{cohort.counts.received.toLocaleString()}</b> {def.noun}s, but none of them belong to
              the closer you picked.{" "}
              <button type="button" className="link link-hover font-semibold" onClick={() => setCloserKey(ALL_CLOSERS)}>
                Show all closers
              </button>
            </span>
          ) : (
            <span>
              No {def.noun}s were received in this range. The range filters when the lead <b>landed</b>, so widen it
              to see {def.noun}s delivered earlier — work done today on an older {def.noun} shows up in that
              {def.noun}'s own cohort, not this one.
            </span>
          )}
        </div>
      </div>
    );
  }

  /** Average advance for THIS cohort — the industry band's own denominator
   *  (dollars funded ÷ deals funded), not dollars per lead. Null when nothing
   *  in the cohort funded, which is "nothing to average", never $0. */
  const cohortAvgAdvance = c.funded > 0 ? c.fundedAmount / c.funded : null;

  const tiles: { label: string; value: string; help: string; sub?: ReactNode }[] = [
    { label: "Received", value: c.received.toLocaleString(), help: `${def.noun}s delivered in this range` },
    { label: "Contacted", value: c.contacted.toLocaleString(), help: "Reached at-or-past the Contacted rung" },
    { label: "Appointments", value: c.appointments.toLocaleString(), help: "Leads in this cohort with a booked appointment (deals.appointment_at). A callback is not an appointment and is not counted." },
    { label: "Apps sent", value: c.appsSent.toLocaleString(), help: "Reached at-or-past Application Sent" },
    // The cards and the funnel must never disagree, so these three read the
    // SAME PipeCounts the funnel does — not a second derivation.
    {
      label: "Signed",
      value: c.signedReadable ? c.signed.toLocaleString() : "—",
      help: c.signedReadable
        ? "The merchant signed the APPLICATION (public.is_application_doc_name in SQL — the Broker Compensation Disclosure does not count)"
        : "The signature read failed this load — unreadable, not zero",
    },
    {
      label: "Statements",
      value: c.bankStatements.toLocaleString(),
      help: "Reached at-or-past the Bank Statements rung — the documented #1 leak in the funnel",
    },
    {
      label: "Submitted",
      value: c.submittedReadable ? c.submitted.toLocaleString() : "—",
      help: c.submittedReadable
        ? "At least one deal_submissions row exists — a package actually sent to a funder, never deals.status"
        : "The submissions read failed this load — unreadable, not zero",
    },
    { label: "Funded", value: c.funded.toLocaleString(), help: "Funded deals from this cohort" },
    {
      label: "Funded $",
      value: c.fundedAmount > 0 ? usd(c.fundedAmount) : "$0",
      help: "Sum of amount_funded across this cohort's funded deals",
      sub: (
        <span className="flex flex-wrap items-center gap-1.5">
          <BenchmarkChip id="avg_advance" value={cohortAvgAdvance} compact />
          <span className="text-[11px] text-gray-500 dark:text-gray-400">
            {cohortAvgAdvance === null ? "no funded deal to average" : `avg ${usd(Math.round(cohortAvgAdvance))}`}
          </span>
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      {header}

      {truncated && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5" />
          <span>
            This range exceeds {SOURCE_DEAL_CAP.toLocaleString()} Synergy leads — everything below covers only the{" "}
            {SOURCE_DEAL_CAP.toLocaleString()} most recent. Narrow the range for exact totals.
          </span>
        </div>
      )}

      {factsError && (
        <div className="alert alert-warning">
          <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
          <span>
            <b>Part of the funnel is unreadable</b> — {factsError}. That rung draws “—” and its card is blank;
            neither is being shown as zero, and the rungs above it are unaffected.
          </span>
        </div>
      )}

      {/* Summary tiles */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        {tiles.map((t) => (
          <div key={t.label} className="card shadow-sm" title={t.help}>
            <div className="card-body p-4">
              <div className="text-xs uppercase tracking-wide text-gray-400 flex items-center gap-1">
                {t.label === "Funded $" && <BanknotesIcon className="w-3.5 h-3.5" />}
                {t.label}
              </div>
              <div className="text-xl font-semibold text-gray-900 dark:text-white tabular-nums">{t.value}</div>
              {t.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Team funnel */}
      <div className="card shadow-sm">
        <div className="card-body p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <FunnelIcon className="w-5 h-5 text-mint-green" />{" "}
              {filtered ? `Pipeline funnel — ${filteredName}` : "Combined pipeline funnel (team)"}
            </h2>
            <RagLegend />
          </div>

          <StageBars stages={stages} targetFor={targetFor} ofLabel={`of ${def.noun}s`} />

          <p className="text-xs text-gray-400">
            Step rates are judged against{" "}
            <code>{def.targetPrefix}_contact_rate_pct</code>, <code>{def.targetPrefix}_qualify_rate_pct</code>,{" "}
            <code>{def.targetPrefix}_app_rate_pct</code>, <code>{def.targetPrefix}_sign_rate_pct</code>,{" "}
            <code>{def.targetPrefix}_statements_rate_pct</code>, <code>{def.targetPrefix}_submit_rate_pct</code> and{" "}
            <code>{def.targetPrefix}_fund_rate_pct</code> in{" "}
            <code>platform_settings.ph_dialer_kpi_targets</code>. None of them has a built-in default, so until the
            owner stores a threshold every rate renders <b>grey — no target</b>, never green. The three newest rungs
            (Signed, Bank statements, Submitted) have no stored threshold at all yet, so they are grey by
            definition — no default was invented to fill the gap.{" "}
            {def.id === "live_transfers"
              ? "Live transfers are held to their own thresholds: a warm transfer that converts like a cold call is the problem worth seeing."
              : "Real-time leads are held to their own thresholds — they arrive by email, so they should not be measured against a warm transfer."}
          </p>

          {/* The industry band on the last rung. These leads are VENDOR-WARM,
              so the 20–30% warm band applies here — not the 8–15% cold band
              the outbound floor is read against on the Funnel tab. */}
          <div className="flex flex-wrap items-center gap-2 border-t border-gray-200 dark:border-gray-700 pt-2">
            <span className="text-xs font-semibold text-gray-600 dark:text-gray-300">Application → funded:</span>
            <BenchmarkChip
              id="app_to_fund_warm"
              value={c.appsSent > 0 ? (c.funded / c.appsSent) * 100 : null}
            />
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              {c.appsSent === 0
                ? "No application sent in this cohort yet, so there is nothing to divide by — not a 0% conversion."
                : <>Warm band, because these {def.noun}s were <b>delivered</b> rather than cold-dialed. Cold-originated applications are held to the lower 8–15% band on the Funnel tab.</>}
            </span>
          </div>
          <BenchmarkLegend />
        </div>
      </div>

      {/* Per-setter breakdown */}
      <div className="card shadow-sm">
        <div className="card-body p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <UserGroupIcon className="w-5 h-5 text-mint-green" /> Per-setter breakdown
            </h2>
            <span className="text-xs text-gray-400">
              {filtered
                ? `1 of ${cohort.groups.length.toLocaleString()} bucket${cohort.groups.length === 1 ? "" : "s"} · filtered to ${filteredName}`
                : `${cohort.groups.length.toLocaleString()} bucket${cohort.groups.length === 1 ? "" : "s"} · sorted by ${def.noun}s received`}
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Grouped on <code>deals.assigned_closer_id</code>. A {def.noun} nobody owns lands in{" "}
            <b>Unassigned</b> — a real bucket, never folded into whoever is busiest.
          </p>
          {anyNameUnknown && (
            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
              Some setter names could not be read with your access (staff names live in <code>profiles</code>, which
              only super admins may read), so those rows are titled by id. The counts are unaffected.
            </p>
          )}

          <div className={`${TABLE_WRAP} mt-3`}>
            <table className={TABLE}>
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Setter</th>
                  <th className={TH_NUM} title={`${def.noun}s delivered to this setter in this range`}>Received</th>
                  <th className={TH_NUM}>Contacted</th>
                  <th className={TH_NUM} title="Contacted ÷ received">Contact %</th>
                  <th className={TH_NUM}>Qualifying</th>
                  <th className={TH_NUM} title="Qualifying ÷ contacted">Qual %</th>
                  <th className={TH_NUM}>App sent</th>
                  <th className={TH_NUM} title="App sent ÷ qualifying">App %</th>
                  <th className={TH_NUM} title="The merchant signed the application (is_application_doc_name in SQL)">Signed</th>
                  <th className={TH_NUM} title="Reached at-or-past the Bank Statements rung">Stmts</th>
                  <th className={TH_NUM} title="A deal_submissions row exists — never deals.status">Submitted</th>
                  <th className={`${TH_NUM} ${GROUP_EDGE}`} title="Deals in this cohort with a booked appointment">Appts</th>
                  <th className={TH_NUM}>Funded</th>
                  <th className={TH_NUM}>Funded $</th>
                </tr>
              </thead>
              <tbody className={TBODY}>
                {view.groups.map((g) => (
                  <PipeRow key={g.key} name={g.name} unassigned={g.unassigned} counts={g.counts} def={def} targetFor={targetFor} />
                ))}
              </tbody>
              {/* One row and a Team footer of the same numbers reads as two
                  findings, so the footer only appears unfiltered. */}
              {!filtered && (
                <tfoot>
                  <tr className="font-semibold bg-gray-100/60 dark:bg-gray-800/50 border-t-2 border-gray-200 dark:border-gray-700">
                    <PipeCells name="Team" counts={c} def={def} targetFor={targetFor} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </div>

      {/* The thing to act on */}
      <div className="card shadow-sm">
        <div className="card-body p-4">
          <h2 className="font-semibold text-gray-900 dark:text-white">What this cohort is telling you</h2>
          <ul className="mt-2 space-y-2 text-sm text-gray-600 dark:text-gray-300">
            <li>
              <span className="font-semibold text-gray-900 dark:text-white">Untouched:</span>{" "}
              <b className={c.untouched > 0 ? "text-amber-600 dark:text-amber-400" : "text-gray-900 dark:text-white"}>
                {c.untouched.toLocaleString()}
              </b>{" "}
              of {c.received.toLocaleString()} {def.noun}s have <b>no contact logged at all</b> — no contacted/spoke
              stamp and still sitting at New.{" "}
              {def.id === "live_transfers"
                ? "On a live transfer that is money already spent on a merchant who was handed to us on the phone."
                : "On a real-time lead that is a delivered lead nobody called."}
            </li>
            <li>
              <span className="font-semibold text-gray-900 dark:text-white">Received → application:</span>{" "}
              <b className="text-gray-900 dark:text-white">
                {c.received > 0 ? ((c.appsSent / c.received) * 100).toFixed(1) : "—"}%
              </b>{" "}
              of this cohort got an application out ({c.appsSent.toLocaleString()} of {c.received.toLocaleString()}).
            </li>
            <li>
              <span className="font-semibold text-gray-900 dark:text-white">Funded:</span>{" "}
              <b className="text-gray-900 dark:text-white">{c.funded.toLocaleString()}</b>
              {c.fundedAmount > 0 && <> for <b className="text-gray-900 dark:text-white">{usd(c.fundedAmount)}</b></>}.
              {c.funded === 0 && " Nothing from this cohort has funded yet — on a fresh range that is expected, since funding lags the lead by days."}
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}

/** One body row of the per-setter table. */
function PipeRow({
  name, unassigned, counts, def, targetFor,
}: {
  name: string; unassigned: boolean; counts: PipeCounts; def: SourceTabDef; targetFor: TargetLookup;
}) {
  return (
    <tr className={TR}>
      <PipeCells name={name} unassigned={unassigned} counts={counts} def={def} targetFor={targetFor} />
    </tr>
  );
}

/** The cells, shared by every setter row and the Team footer so the two can
 *  never format or judge a number differently. */
function PipeCells({
  name, unassigned = false, counts, def, targetFor,
}: {
  name: string; unassigned?: boolean; counts: PipeCounts; def: SourceTabDef; targetFor: TargetLookup;
}) {
  const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null);
  const t = (suffix: string) => targetFor(`${def.targetPrefix}_${suffix}`).target;
  return (
    <>
      <td className={`${TD} font-medium text-gray-900 dark:text-white min-w-[11rem]`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate min-w-0" title={name}>{name}</span>
          {unassigned && (
            <span
              className="shrink-0 badge badge-xs badge-ghost"
              title={`No closer is assigned to these ${def.noun}s — assign them on the deal`}
            >
              no owner
            </span>
          )}
        </div>
      </td>
      <td className={TD_NUM}>{counts.received.toLocaleString()}</td>
      <td className={TD_NUM}>{counts.contacted.toLocaleString()}</td>
      <td className={TD_NUM}><RagPct value={pct(counts.contacted, counts.received)} target={t("contact_rate_pct")} /></td>
      <td className={TD_NUM}>{counts.qualifying.toLocaleString()}</td>
      <td className={TD_NUM}><RagPct value={pct(counts.qualifying, counts.contacted)} target={t("qualify_rate_pct")} /></td>
      <td className={TD_NUM}>{counts.appsSent.toLocaleString()}</td>
      <td className={TD_NUM}><RagPct value={pct(counts.appsSent, counts.qualifying)} target={t("app_rate_pct")} /></td>
      <td className={TD_NUM}>
        {counts.signedReadable
          ? counts.signed.toLocaleString()
          : <span className="text-gray-400" title="The signature read failed this load — unreadable, not zero">—</span>}
      </td>
      <td className={TD_NUM}>{counts.bankStatements.toLocaleString()}</td>
      <td className={TD_NUM}>
        {counts.submittedReadable
          ? counts.submitted.toLocaleString()
          : <span className="text-gray-400" title="The submissions read failed this load — unreadable, not zero">—</span>}
      </td>
      <td className={`${TD_NUM} ${GROUP_EDGE}`}>{counts.appointments.toLocaleString()}</td>
      <td className={TD_NUM}>{counts.funded.toLocaleString()}</td>
      <td className={TD_NUM}>{counts.fundedAmount > 0 ? usd(counts.fundedAmount) : <span className="text-gray-300 dark:text-gray-600">$0</span>}</td>
    </>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// DAY BY DAY — one ET calendar day per row, for one lead source
// ═════════════════════════════════════════════════════════════════════════════
// Owner, 2026-09-29: "start this on 9/14, since that's where it started." The
// funnel above answers "how far did this range's cohort get"; it cannot answer
// "which DAY did the vendor stop delivering", or "which day did we blow the
// five-minute clock". A cohort total hides a vendor outage inside an average.
//
// EVERY COLUMN IS A PROPERTY OF THE ARRIVAL DAY'S COHORT, measured as of now —
// the same reading as the funnel above, sliced by the day the lead LANDED, not
// by the day the work happened. A lead that arrives on Monday and signs on
// Thursday is Monday's signature, because Monday is the day whose delivery is
// being judged. That is the only slicing under which the rates down a row mean
// anything.
//
// ── THE FIVE READS, AND WHY EACH ONE IS THE SOURCE IT IS ────────────────────
//   Arrived    public.deals, lead_source + created_at. The cohort itself.
//   Reached    deal_call_events via realtime_lead_call_history() — a call
//              carrying one of CONVERSATION_DISPOSITIONS at or after arrival.
//              NOT a duration threshold (see the CONVERSATION_DISPOSITIONS
//              block: 5,024 voicemails carry human=true, and the single
//              787-second call that produced a full application carries
//              human=false).
//   App sent   deals.application_sent_at, phantom stamps excluded — the GHL
//              opportunity mirror stamps the stage inside the creating
//              transaction, and that is not a send.
//   Signed     deal_application_status() → app_signed_state, which applies
//              public.is_application_doc_name() in SQL. This page does NOT
//              carry a copy of the doc-name rule; the one that did missed
//              '04C MCA PARTIAL', the default send path.
//   Submitted  a public.deal_submissions ROW, never deals.status — a stage can
//              be dragged; a submission row is a thing that was sent.
//
// ── THE CLOCK IS THE DEAL'S OWN, NOT A NUMBER TYPED HERE ────────────────────
// deals.first_call_due_at is created_at + 5 minutes on all 207 real-time leads
// and is NULL on 96 of 100 live transfers, which is the database saying what
// the Live Transfers tab renders: a merchant already on the phone has no
// speed-to-lead clock. A deal with no clock is never scored against one.
const DAILY_TABLE_ANCHOR = "2026-09-14";
/** Reader-chosen days are persisted, so the owner does not re-pick 9/14 daily. */
const DAILY_RANGE_STORE_KEY = "mf.setterPerf.dailyRange.v1";
/** realtime_lead_call_history() refuses more than 200 deals per call, and
 *  deal_application_status() fans out per deal, so ids go in chunks. */
const DAILY_ID_CHUNK = 200;
/** Page size for the deals read. Must stay <= PostgREST max-rows (1,000) or the
 *  paging short-reads in silence — same trap as AGG_PAGE_SIZE. */
const DAILY_PAGE_SIZE = 1000;
/** Hard ceiling on the cohort this table will read. Hitting it is REPORTED as a
 *  partial read, never absorbed: the owner was misled once by a 30-day view
 *  that silently covered the most recent 20,000 of 30,357 calls.
 *
 *  Why 2,000 and not AGG_ROW_CAP's 20,000: every deal read here costs a slice
 *  of two per-deal RPCs at 200 ids a call, so 20,000 would be 200 round trips.
 *  Both lead sources together hold 307 deals across all time, so this is ~6.5×
 *  the entire book — and if it is ever hit, the banner says so out loud. */
const DAILY_DEAL_CAP = 2000;

const ET_TZ = "America/New_York";

/** Eastern's offset from UTC at an instant, in ms (negative — ET is west). */
function etOffsetMs(atMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ET_TZ, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(atMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  // hour12:false emits "24" for midnight in some engines.
  const hour = get("hour") % 24;
  return Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second")) - atMs;
}

/** The yyyy-mm-dd Eastern calendar day an instant falls on — the floor's day. */
function etDayOf(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-CA", { timeZone: ET_TZ });
}

/** The UTC instant at which Eastern midnight opens `day`. Noon UTC is the same
 *  calendar date in Eastern all year round, so it is a safe probe for whether
 *  that day is EDT or EST. */
function etDayStartMs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const probe = Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0);
  return Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0) - etOffsetMs(probe);
}

/** Pure calendar arithmetic on a yyyy-mm-dd — no timezone involved. */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + n)).toISOString().slice(0, 10);
}

/** Today in Eastern. */
function etToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: ET_TZ });
}

/** Every day from `from` to `to` inclusive, NEWEST FIRST. A day with nothing in
 *  it is still a row: a day the vendor delivered nothing is the finding, and a
 *  gap in a table reads as "no data" when it means "no leads". */
function etDaysDescending(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = to; d >= from; d = addDays(d, -1)) {
    out.push(d);
    if (out.length > 800) break; // ~2 years; a runaway range cannot hang the browser
  }
  return out;
}

function etDayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).toLocaleDateString("en-US", {
    timeZone: "UTC", month: "short", day: "numeric",
  });
}
function etWeekdayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).toLocaleDateString("en-US", {
    timeZone: "UTC", weekday: "short",
  });
}

/** The reader's stored range, or null when there isn't one / it can't be read.
 *  Private windows and blocked site data both throw here; neither is an error
 *  worth showing, they just mean "no stored preference". */
function readStoredDailyRange(): { from: string; to: string } | null {
  try {
    const raw = window.localStorage.getItem(DAILY_RANGE_STORE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { from?: unknown; to?: unknown };
    const ok = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (!ok(v.from) || !ok(v.to) || v.from > v.to) return null;
    return { from: v.from, to: v.to };
  } catch {
    return null;
  }
}
function writeStoredDailyRange(from: string, to: string): void {
  try {
    window.localStorage.setItem(DAILY_RANGE_STORE_KEY, JSON.stringify({ from, to }));
  } catch {
    /* storage unavailable — the range still works for this session */
  }
}

// customer_id already rides in SOURCE_DEAL_COLS (the Signed rung needs it), so
// it is deliberately NOT repeated here.
const DAILY_DEAL_COLS =
  `${SOURCE_DEAL_COLS},created_by,first_call_due_at,customer:customers!customer_id(phone)`;

/** A SourceDeal plus the four things only this table needs: the creation facts
 *  the phantom-send rule is made of, the merchant the signature hangs off, the
 *  deal's own speed-to-lead clock, and the phone — because WAVV rows are matched
 *  to a deal BY PHONE, so a merchant with no number on file is one we are blind
 *  to rather than one nobody called. deal_speed_to_lead() calls that same case
 *  'unverified'; this table must not call it "never dialed". */
interface DailyDeal extends SourceDeal {
  created_by: string | null;
  first_call_due_at: string | null;
  customer: { phone: string | null } | null;
}

/** Everything the fold needs besides the deals. A null map is UNREADABLE — the
 *  column renders "?" and the banner names the read that failed. It is never
 *  rendered as zero. */
interface DailyContext {
  history: Record<string, CallHistory> | null;
  signed: Set<string> | null;
  /** Canonical phantom flags, for the mirror cross-check. */
  canonical: Map<string, { born_at_application_sent: boolean }> | null;
  submitted: Set<string> | null;
  /** False on Live Transfers: the merchant is already on the phone, so there is
   *  no clock and the three timing columns must render "—", never 0. */
  clockApplies: boolean;
}

interface DailyMetrics {
  arrived: number;
  /** null = the call history could not be read at all. */
  reached: number | null;
  /** Arrivals whose call history was missing from the RPC's answer. */
  reachUnknown: number;
  /** The funnel's own Contacted rung over the same rows — carried ONLY for the
   *  reconciliation line, never rendered as a column. */
  contactedRung: number;
  appSent: number;
  appPhantom: number;
  signed: number | null;
  submitted: number | null;
  funded: number;
  /** Arrivals carrying a first_call_due_at — the SLA denominator. */
  clocked: number;
  within5: number;
  neverCalled: number;
  /** Clocked arrivals whose first dial could not be established. */
  ttcUnknown: number;
  /** Minutes from arrival to first dial, one per clocked arrival that had one. */
  ttcMinutes: number[];
}

function summariseDaily(deals: DailyDeal[], ctx: DailyContext): DailyMetrics {
  const m: DailyMetrics = {
    arrived: 0, reached: ctx.history ? 0 : null, reachUnknown: 0, contactedRung: 0,
    appSent: 0, appPhantom: 0, signed: ctx.signed ? 0 : null, submitted: ctx.submitted ? 0 : null,
    funded: 0,
    clocked: 0, within5: 0, neverCalled: 0, ttcUnknown: 0, ttcMinutes: [],
  };
  for (const d of deals) {
    m.arrived++;
    // The SAME cascade the stage funnel uses, so the reconciliation line below
    // the table cannot quote a "funnel's Contacted rung" the funnel disagrees
    // with. Facts are rebuilt from this panel's own reads.
    const reach = pipelineReach(d, { signed: ctx.signed, submitted: ctx.submitted });
    if (reach.contacted) m.contactedRung++;
    if (reach.funded) m.funded++;
    if (d.application_sent_at) {
      if (isPhantomApplicationSend(d)) m.appPhantom++;
      else m.appSent++;
    }
    if (ctx.signed && ctx.signed.has(d.id)) m.signed = (m.signed ?? 0) + 1;
    if (ctx.submitted && ctx.submitted.has(d.id)) m.submitted = (m.submitted ?? 0) + 1;

    const arrivedMs = d.created_at ? Date.parse(d.created_at) : NaN;
    const hist = ctx.history ? ctx.history[d.id] : undefined;

    // ── Reached ──────────────────────────────────────────────────────────────
    if (ctx.history) {
      if (!hist) {
        m.reachUnknown++;
      } else {
        const talked = (hist.calls ?? []).some(
          (c) =>
            !!c.disposition &&
            CONVERSATION_DISPOSITIONS.includes(c.disposition) &&
            (!Number.isFinite(arrivedMs) || Date.parse(c.at) >= arrivedMs),
        );
        if (talked) m.reached = (m.reached ?? 0) + 1;
      }
    }

    // ── The clock ────────────────────────────────────────────────────────────
    if (!ctx.clockApplies || !d.first_call_due_at || !Number.isFinite(arrivedMs)) continue;
    m.clocked++;
    if (!ctx.history || !hist) { m.ttcUnknown++; continue; }
    // The RPC returns at most the 60 most recent calls. When it truncated, the
    // FIRST dial since arrival may be one of the ones it dropped, so the clock
    // is unknown — not "they were called late", which would be an accusation
    // built on a missing row.
    const truncated = hist.attempts > (hist.calls?.length ?? 0);
    const sinceArrival = (hist.calls ?? [])
      .map((c) => Date.parse(c.at))
      .filter((t) => Number.isFinite(t) && t >= arrivedMs);
    if (sinceArrival.length === 0) {
      // No phone on file means the WAVV half of the union cannot match this
      // deal at all, so "no calls found" is our blindness, not their failure.
      const dialable = !!(d.customer?.phone ?? "").replace(/\D/g, "");
      if (truncated || !dialable) m.ttcUnknown++; else m.neverCalled++;
      continue;
    }
    if (truncated) { m.ttcUnknown++; continue; }
    const firstMs = Math.min(...sinceArrival);
    m.ttcMinutes.push((firstMs - arrivedMs) / 60000);
    if (firstMs <= Date.parse(d.first_call_due_at)) m.within5++;
  }
  return m;
}

/** percentile_cont(0.5) — the mean of the two middles on an even count, which
 *  is what the database would have said. */
function medianOf(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** A span of minutes a manager can read at a glance. */
function ttcText(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 1) return "<1 min";
  if (minutes < 90) return `${minutes.toFixed(1)} min`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

// ── THE CONVERSION FUNNEL — rates BETWEEN STEPS, not shares of arrivals ─────
// "24% of conversations produce an application" is a sentence a manager can
// act on. "15% of arrivals produced an application" is the same three numbers
// arranged so the leak is invisible. The step rate is the whole point, and it
// is why this ladder is rendered at all rather than six bare counts.
//
// THIS IS NOT THE STAGE FUNNEL ABOVE IT, AND MUST NOT BE READ AS ONE. Every
// rung here is an EVENT we can point at — a dispositioned conversation, a real
// send, a signature, a submission row. The stage funnel reads deal POSITIONS.
// They answer different questions and they disagree; where they do, the
// reconciliation line under the daily table says by how much and which way.
interface ConversionStep {
  key: string;
  label: string;
  /** null = the underlying read failed. Renders "—", never 0. */
  n: number | null;
  /** Rate against the PREVIOUS step. null at the top, or when the previous
   *  step is zero (nothing to divide by is not 0%) or unreadable. */
  rate: number | null;
  ofLabel: string;
  help: string;
}

function conversionSteps(m: DailyMetrics, noun: string): ConversionStep[] {
  const rate = (n: number | null, d: number | null): number | null =>
    n === null || d === null || d <= 0 ? null : (n / d) * 100;
  return [
    {
      key: "arrived", label: "Arrived", n: m.arrived, rate: null, ofLabel: "",
      help: `${noun}s delivered in this range — the cohort everything below is a share of`,
    },
    {
      key: "reached", label: "Reached", n: m.reached, rate: rate(m.reached, m.arrived),
      ofLabel: "of arrived", help: CONVERSATION_HELP,
    },
    {
      key: "app", label: "Application sent", n: m.appSent, rate: rate(m.appSent, m.reached),
      ofLabel: "of reached",
      help: "A real application_sent_at stamp on this cohort, phantom mirror stamps excluded",
    },
    {
      key: "signed", label: "Signed", n: m.signed, rate: rate(m.signed, m.appSent),
      ofLabel: "of sent",
      help: "The merchant signed the application itself — public.is_application_doc_name() in SQL, so the Broker Compensation Disclosure does not count",
    },
    {
      key: "submitted", label: "Submitted", n: m.submitted, rate: rate(m.submitted, m.signed),
      ofLabel: "of signed",
      help: "A deal_submissions row exists — a package actually sent to a funder, never deals.status",
    },
    {
      key: "funded", label: "Funded", n: m.funded, rate: rate(m.funded, m.submitted),
      ofLabel: "of submitted",
      help: "A funded_at stamp, or a current status of Funded",
    },
  ];
}

/** The weakest step-to-step conversion, whichever it turns out to be. Steps
 *  with nothing above them to divide by are skipped — a rate off a zero
 *  denominator is not a bad rate, it is no rate. */
function weakestStep(steps: ConversionStep[]): ConversionStep | null {
  const scored = steps.filter((s) => s.rate !== null);
  if (scored.length === 0) return null;
  return scored.reduce((worst, s) => ((s.rate as number) < (worst.rate as number) ? s : worst));
}

/** Where the first dial landed, as a shape rather than a single number. A
 *  median of 9.9 minutes hides whether the floor is consistently a bit late or
 *  half-perfect and half-catastrophic, and those need different fixes. */
const TTC_BUCKETS: { label: string; hit: (min: number) => boolean; ok: boolean }[] = [
  { label: "≤5 min", hit: (x) => x <= 5, ok: true },
  { label: "5–15 min", hit: (x) => x > 5 && x <= 15, ok: false },
  { label: "15–60 min", hit: (x) => x > 15 && x <= 60, ok: false },
  { label: "1–4 h", hit: (x) => x > 60 && x <= 240, ok: false },
  { label: ">4 h", hit: (x) => x > 240, ok: false },
];

/** Weekdays strictly after `from` up to and including `to`. Weekends are
 *  structurally empty on this floor, so counting them would raise a "the pipe
 *  is dry" alarm every Monday morning and train the owner to ignore it. */
function businessDaysSince(from: string, to: string): number {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) {
    const [y, mo, da] = d.split("-").map(Number);
    const wd = new Date(Date.UTC(y, (mo || 1) - 1, da || 1)).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
    if (n > 400) break;
  }
  return n;
}

/** The SLA colour. NO INVENTED PERCENTAGE THRESHOLD: green only when every
 *  clocked lead met the five-minute clock, red when none did, amber when some
 *  were missed. The clock is defined; a "good enough" share of it is not. */
function slaTone(within: number, clocked: number): string {
  if (clocked === 0) return "text-gray-400 dark:text-gray-500";
  if (within === clocked) return "text-emerald-600 dark:text-emerald-400";
  if (within === 0) return "text-red-600 dark:text-red-400";
  return "text-amber-600 dark:text-amber-400";
}

type DailyLoad =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      deals: DailyDeal[];
      ctx: DailyContext;
      truncated: boolean;
      historyError: string | null;
      signedError: string | null;
      submittedError: string | null;
      /** Newest arrival of this lead source ALL TIME, so an empty range can say
       *  when the pipe last delivered instead of looking like a broken query. */
      lastArrivalAt: string | null;
      lastArrivalUnreadable: boolean;
      /** Whether that newest arrival came from the VENDOR or was created by
       *  hand. `lead_source_detail` carries the vendor's own string ("Synergy
       *  live transfer · …") and is NULL on a deal somebody typed. */
      lastArrivalIsVendor: boolean;
      /** Newest arrival the VENDOR actually delivered. This is the one the
       *  owner would ring Synergy about, and it is a DIFFERENT FACT from the
       *  newest deal carrying this lead_source — MF-2026-0442 was created by
       *  hand on 2026-09-29 while the live-transfer pipe has been dry since
       *  2026-09-07. Conflating the two would have told him the pipe was
       *  healthy on the day he needed to chase it. */
      lastVendorArrivalAt: string | null;
    };

function SourceDailyTable({ def }: { def: SourceTabDef }) {
  const today = etToday();
  const stored = useMemo(() => readStoredDailyRange(), []);
  const [fromDay, setFromDay] = useState<string>(stored?.from ?? DAILY_TABLE_ANCHOR);
  // A stored end date goes stale overnight; the owner's stored "to" is honoured
  // as picked, but the default follows today rather than freezing on the day he
  // first opened the tab.
  const [toDay, setToDay] = useState<string>(stored?.to ?? today);
  const [calOpen, setCalOpen] = useState(false);
  const [load, setLoad] = useState<DailyLoad>({ kind: "loading" });

  const pick = useCallback((f: string, t: string) => {
    setFromDay(f);
    setToDay(t);
    writeStoredDailyRange(f, t);
  }, []);

  const clockApplies = def.id === "realtime";
  const leadSource = def.leadSource;

  const run = useCallback(async () => {
    setLoad({ kind: "loading" });
    const fromIso = new Date(etDayStartMs(fromDay)).toISOString();
    const toIso = new Date(etDayStartMs(addDays(toDay, 1))).toISOString();

    // ── 1. The cohort. Paged, because PostgREST truncates a .limit() at
    //       max-rows in silence and a short-read here would under-report every
    //       column at once.
    const deals: DailyDeal[] = [];
    let truncated = false;
    try {
      for (let offset = 0; offset < DAILY_DEAL_CAP; offset += DAILY_PAGE_SIZE) {
        const { data, error } = await supabase
          .from("deals")
          .select(DAILY_DEAL_COLS)
          .eq("lead_source", leadSource)
          .gte("created_at", fromIso)
          .lt("created_at", toIso)
          .order("created_at", { ascending: false })
          .range(offset, offset + DAILY_PAGE_SIZE - 1);
        if (error) throw new Error(error.message);
        // `as unknown as` for the same reason PRODUCTIVE_DEAL_COLS needs it:
        // the generated types render a to-one embed as an array.
        const page = (data ?? []) as unknown as DailyDeal[];
        deals.push(...page);
        if (page.length < DAILY_PAGE_SIZE) break;
        if (deals.length >= DAILY_DEAL_CAP) { truncated = true; break; }
      }
    } catch (e) {
      setLoad({ kind: "error", message: e instanceof Error ? e.message : "Failed to read deals" });
      return;
    }

    // ── 2. When the pipe last delivered. Read whatever the range holds, so an
    //       empty range can name the last arrival instead of going blank.
    let lastArrivalAt: string | null = null;
    let lastArrivalUnreadable = false;
    let lastArrivalIsVendor = false;
    let lastVendorArrivalAt: string | null = null;
    {
      const [anyRes, vendorRes] = await Promise.all([
        supabase
          .from("deals")
          .select("created_at,lead_source_detail")
          .eq("lead_source", leadSource)
          .order("created_at", { ascending: false })
          .limit(1),
        // The vendor's own delivery. `lead_source_detail` is written by
        // live-transfer-intake and is NULL on a hand-created deal, so this is
        // the only honest read of "when did the pipe last fire".
        supabase
          .from("deals")
          .select("created_at")
          .eq("lead_source", leadSource)
          .not("lead_source_detail", "is", null)
          .order("created_at", { ascending: false })
          .limit(1),
      ]);
      if (anyRes.error) {
        lastArrivalUnreadable = true;
      } else {
        const row = (anyRes.data ?? [])[0] as
          | { created_at: string | null; lead_source_detail: string | null }
          | undefined;
        lastArrivalAt = row?.created_at ?? null;
        lastArrivalIsVendor = !!row?.lead_source_detail;
      }
      if (!vendorRes.error) {
        lastVendorArrivalAt =
          ((vendorRes.data ?? [])[0] as { created_at: string | null } | undefined)?.created_at ?? null;
      }
    }

    const ids = deals.map((d) => d.id);
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += DAILY_ID_CHUNK) chunks.push(ids.slice(i, i + DAILY_ID_CHUNK));

    // ── 3. Call history — Reached and the clock, from the one canonical union
    //       of WAVV + VibeReach + hand-logged calls.
    let history: Record<string, CallHistory> | null = ids.length === 0 ? {} : null;
    let historyError: string | null = null;
    if (ids.length > 0) {
      const results = await Promise.all(chunks.map((c) => loadCallHistory(c)));
      const failed = results.find((r) => r.kind === "error");
      if (failed && failed.kind === "error") {
        historyError = failed.message;
      } else {
        const merged: Record<string, CallHistory> = {};
        for (const r of results) if (r.kind === "ready") Object.assign(merged, r.byDeal);
        history = merged;
      }
    }

    // ── 4. Signatures + the canonical phantom flag, from the one RPC that owns
    //       the doc-name rule. Nothing here re-implements it.
    let signed: Set<string> | null = ids.length === 0 ? new Set() : null;
    let canonical: Map<string, { born_at_application_sent: boolean }> | null =
      ids.length === 0 ? new Map() : null;
    let signedError: string | null = null;
    if (ids.length > 0) {
      const results = await Promise.all(
        chunks.map((c) => supabase.rpc("deal_application_status", { p_deal_ids: c })),
      );
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        signedError = failed.error.message;
      } else {
        const set = new Set<string>();
        const map = new Map<string, { born_at_application_sent: boolean }>();
        for (const r of results) {
          for (const row of ((r.data ?? []) as unknown as DealApplicationStatus[])) {
            if (row.app_signed_state === "signed") set.add(row.deal_id);
            map.set(row.deal_id, { born_at_application_sent: row.born_at_application_sent });
          }
        }
        signed = set;
        canonical = map;
      }
    }

    // ── 5. Submissions — a ROW, never a status.
    let submitted: Set<string> | null = ids.length === 0 ? new Set() : null;
    let submittedError: string | null = null;
    if (ids.length > 0) {
      const results = await Promise.all(
        chunks.map((c) => supabase.from("deal_submissions").select("deal_id").in("deal_id", c)),
      );
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        submittedError = failed.error.message;
      } else {
        const set = new Set<string>();
        for (const r of results) {
          for (const row of ((r.data ?? []) as { deal_id: string | null }[])) {
            if (row.deal_id) set.add(row.deal_id);
          }
        }
        submitted = set;
      }
    }

    setLoad({
      kind: "ready",
      deals,
      ctx: { history, signed, canonical, submitted, clockApplies },
      truncated,
      historyError,
      signedError,
      submittedError,
      lastArrivalAt,
      lastArrivalUnreadable,
      lastArrivalIsVendor,
      lastVendorArrivalAt,
    });
  }, [fromDay, toDay, leadSource, clockApplies]);

  useEffect(() => { void run(); }, [run]);

  const days = useMemo(() => etDaysDescending(fromDay, toDay), [fromDay, toDay]);

  const folded = useMemo(() => {
    if (load.kind !== "ready") return null;
    const byDay = new Map<string, DailyDeal[]>();
    for (const d of load.deals) {
      const k = etDayOf(d.created_at);
      if (!k) continue;
      const bucket = byDay.get(k);
      if (bucket) bucket.push(d); else byDay.set(k, [d]);
    }
    const rows = days.map((day) => ({ day, m: summariseDaily(byDay.get(day) ?? [], load.ctx) }));
    return { rows, total: summariseDaily(load.deals, load.ctx) };
  }, [load, days]);

  /** The phantom-send rule this table applies, against the database's own. A
   *  mirror nobody checks is how the doc-name rule drifted into nine copies. */
  const mirror = useMemo(() => {
    if (load.kind !== "ready") return null;
    return checkPhantomMirror(
      load.deals.filter((d) => d.application_sent_at),
      (d) => d.id,
      (d) => d.id.slice(0, 8),
      load.ctx.canonical,
    );
  }, [load]);

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <CalendarDaysIcon className="w-5 h-5 text-mint-green" /> Day by day — {def.label}
        </h2>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
          One row per <b>Eastern</b> calendar day, newest first. Every column is a property of the{" "}
          <b>arrival day's cohort</b> measured as of now — a {def.noun} that lands Monday and signs Thursday is{" "}
          <b>Monday's</b> signature, because Monday is the day whose delivery is being judged.
        </p>
      </div>
      <div className="relative shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCalOpen((v) => !v)}
            className="btn btn-xs btn-outline gap-1"
            title="Pick the first and last day of the range. Eastern calendar days."
          >
            <CalendarDaysIcon className="w-3.5 h-3.5" />
            {etDayLabel(fromDay)} – {etDayLabel(toDay)} <span className="opacity-60">ET</span>
          </button>
          {(fromDay !== DAILY_TABLE_ANCHOR || toDay !== today) && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => { pick(DAILY_TABLE_ANCHOR, today); setCalOpen(false); }}
              title={`Back to ${etDayLabel(DAILY_TABLE_ANCHOR)} — the first day this lead source delivered — through today`}
            >
              Since {etDayLabel(DAILY_TABLE_ANCHOR)}
            </button>
          )}
          <button type="button" className="btn btn-xs btn-ghost" onClick={() => void run()} title="Re-read">
            <ArrowPathIcon className="w-3.5 h-3.5" />
          </button>
        </div>
        {calOpen && (
          // align="right" because this control sits at the right end of its
          // row — a left-hung 288px panel would open off the edge of a narrow
          // window. The panel positions itself against this relative parent.
          <DayRangeCalendar
            from={fromDay}
            to={toDay}
            maxDay={today}
            align="right"
            onPick={pick}
            onClose={() => setCalOpen(false)}
          />
        )}
      </div>
    </div>
  );

  if (load.kind === "loading") {
    return (
      <div className="card shadow-sm">
        <div className="card-body p-4 space-y-3">
          {header}
          <div className="flex items-center gap-2 text-gray-400 text-sm">
            <span className="loading loading-spinner loading-sm" /> Reading {def.label.toLowerCase()} day by day…
          </div>
        </div>
      </div>
    );
  }

  if (load.kind === "error") {
    return (
      <div className="card shadow-sm">
        <div className="card-body p-4 space-y-3">
          {header}
          <div className="alert alert-error">
            <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
            <div>
              <div className="font-semibold">Could not read the daily table.</div>
              <div className="text-sm opacity-90">
                {load.message} — this is <b>unreadable</b>, not an empty range. No day below is being shown as zero.
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const rows = folded?.rows ?? [];
  const total = folded?.total ?? null;
  const rate = (n: number | null, d: number): string =>
    n === null ? "—" : d > 0 ? `${((n / d) * 100).toFixed(0)}%` : "—";

  const nothingArrived = (total?.arrived ?? 0) === 0;
  const lastArrivalDay = etDayOf(load.lastArrivalAt);

  // ── The three analysis blocks that sit above the table ───────────────────
  const steps = total ? conversionSteps(total, def.noun) : [];
  // A cohort days old funds nothing yet, so "0% of submitted have funded" is a
  // statement about the CALENDAR, not about the floor — and it would win the
  // weakest-step contest every time and bury the real leak. It is excluded
  // only while it is zero (a real fund rate competes normally), and the
  // immaturity itself gets said in its own callout below.
  // And on LIVE TRANSFERS the Reached rung is excluded outright. The
  // conversation that matters on a transfer happens on the VENDOR's line
  // before the deal exists, so it is not one of our dispositioned dials and
  // never will be — Reached reads near zero there by construction, wins the
  // contest, and prints "the leak is reached" as a finding. It is not a
  // finding, it is a measurement boundary, and this tab already says so three
  // paragraphs down. Caught on the deployed page: 0 of 1, flagged as the leak.
  const leak = weakestStep(
    steps.filter(
      (s) => !(s.key === "funded" && (s.n ?? 0) === 0) && !(s.key === "reached" && !clockApplies),
    ),
  );
  const ttc = total?.ttcMinutes ?? [];
  const slaPct = total && total.clocked > 0 ? (total.within5 / total.clocked) * 100 : null;

  /** The worst DAY in range, and the test is "who missed the clock", falling
   *  back to "who produced nothing" on a product that has no clock. Only a day
   *  that actually arrived leads can be the worst one — a day the vendor
   *  delivered nothing is a vendor finding, not a floor finding, and it has
   *  its own callout. */
  const worstDay = (() => {
    const live = rows.filter((r) => r.m.arrived > 0);
    if (live.length === 0) return null;
    if (clockApplies) {
      const scored = live.filter((r) => r.m.clocked > 0);
      if (scored.length === 0) return null;
      const w = scored.reduce((a, b) => {
        const ra = a.m.within5 / a.m.clocked;
        const rb = b.m.within5 / b.m.clocked;
        if (ra !== rb) return ra < rb ? a : b;
        return b.m.arrived - a.m.arrived > 0 ? b : a; // the bigger miss first
      });
      // A day where everyone met the clock is not a worst day worth naming.
      return w.m.within5 < w.m.clocked ? w : null;
    }
    const w = live.reduce((a, b) => (b.m.arrived > a.m.arrived ? b : a));
    return w.m.appSent === 0 ? w : null;
  })();

  const lastVendorDay = etDayOf(load.lastVendorArrivalAt);

  /** Business days since the VENDOR last delivered. Measured against the last
   *  vendor arrival ANYWHERE, not just in range, so narrowing the range cannot
   *  manufacture a drought — and not against the last deal carrying this lead
   *  source, because one of those was typed by hand on a day the pipe was dry
   *  and would have reported the vendor as healthy. */
  const droughtDays =
    lastVendorDay && lastVendorDay <= today ? businessDaysSince(lastVendorDay, today) : null;

  return (
    <div className="card shadow-sm">
      <div className="card-body p-4 space-y-3">
        {header}

        {load.truncated && (
          <div className="alert alert-warning">
            <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
            <span>
              <b>Partial read.</b> This range holds more than {DAILY_DEAL_CAP.toLocaleString()} {def.noun}s and only
              the {DAILY_DEAL_CAP.toLocaleString()} most recent were read, so every count below is a floor, not a
              total. Narrow the range.
            </span>
          </div>
        )}

        {(load.historyError || load.signedError || load.submittedError) && (
          <div className="alert alert-error">
            <ExclamationTriangleIcon className="w-5 h-5 shrink-0" />
            <div className="text-sm">
              <div className="font-semibold">Part of this table is unreadable — those columns show “?”, not 0.</div>
              {load.historyError && (
                <div>
                  <b>Reached / timing:</b> the call history read failed ({load.historyError}).
                </div>
              )}
              {load.signedError && (
                <div>
                  <b>Signed:</b> the application-status read failed ({load.signedError}).
                </div>
              )}
              {load.submittedError && (
                <div>
                  <b>Submitted:</b> the submissions read failed ({load.submittedError}).
                </div>
              )}
            </div>
          </div>
        )}

        {nothingArrived && (
          <div className="alert">
            <InformationCircleIcon className="w-5 h-5 shrink-0" />
            <span>
              <b>No {def.noun}s arrived in this range.</b>{" "}
              {load.lastArrivalUnreadable
                ? "When this source last delivered could not be read, so nothing is being claimed about it."
                : lastArrivalDay
                  ? (
                    <>
                      The last {def.noun} on file is dated <b>{etDayLabel(lastArrivalDay)}</b> (
                      {etStamp(load.lastArrivalAt)} ET)
                      {load.lastArrivalIsVendor
                        ? <> and the <b>vendor</b> delivered it.</>
                        : (
                          <>
                            , but it was <b>created by hand</b> — no <code>lead_source_detail</code>, so it did not
                            come down the vendor pipe.{" "}
                            {lastVendorDay
                              ? <>The vendor last delivered on <b>{etDayLabel(lastVendorDay)}</b>.</>
                              : <>The vendor has <b>never</b> delivered one.</>}
                          </>
                        )}{" "}
                      The rows below are real zeros — nothing arrived, which is not the same as a broken read.
                    </>
                  )
                  : <>This source has <b>never</b> delivered a {def.noun}. The rows below are real zeros.</>}
            </span>
          </div>
        )}

        {/* ═══ 1. CONVERSION — the rate BETWEEN steps ═══ */}
        {total && total.arrived > 0 && (
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white">
              Conversion — arrival to funded
            </h3>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 mb-2">
              Each rate is <b>of the step above it</b>, not of arrivals — that is what makes a leak legible. Every
              rung here is an <b>event we can point at</b> (a dispositioned conversation, a real send, a signature, a
              submission row), which is why it can disagree with the stage funnel at the top of the tab; the
              reconciliation is spelled out under the table below.
            </p>
            <div className={TABLE_WRAP}>
              <table className={TABLE}>
                <thead className={THEAD}>
                  <tr>
                    <th className={TH}>Step</th>
                    <th className={TH_NUM}>n</th>
                    <th className={TH_NUM}>Rate</th>
                    <th className={TH}>&nbsp;</th>
                  </tr>
                </thead>
                <tbody className={TBODY}>
                  {steps.map((s) => {
                    const isLeak = !!leak && leak.key === s.key && steps.length > 1;
                    return (
                      <tr key={s.key} className={TR}>
                        <td className={`${TD} font-medium text-gray-900 dark:text-white whitespace-nowrap`} title={s.help}>
                          {s.label}
                        </td>
                        <td className={`${TD_NUM} font-semibold text-gray-900 dark:text-white`}>
                          {s.n === null ? <span className="text-gray-400" title="This read failed — unreadable, not zero">—</span> : s.n.toLocaleString()}
                        </td>
                        <td className={`${TD_NUM} ${isLeak ? "text-amber-600 dark:text-amber-400 font-bold" : ""}`}>
                          {s.rate === null ? <span className="text-gray-400">—</span> : `${s.rate.toFixed(0)}%`}
                        </td>
                        <td className={`${TD} text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap`}>
                          {s.rate === null
                            ? (s.key === "arrived"
                                ? "the denominator"
                                : s.n === null ? "unreadable" : "nothing above it to divide by")
                            : s.ofLabel}
                          {isLeak && <b className="ml-2 text-amber-600 dark:text-amber-400">weakest step</b>}
                          {s.key === "reached" && !clockApplies && (
                            <span className="ml-2 text-gray-400">
                              not our measurement on a transfer — see below
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ═══ 2. SPEED TO LEAD — Real-Time only ═══ */}
        {/* Deliberately absent on Live Transfers rather than rendered empty: a
            warm transfer has no clock, and an SLA block full of dashes reads
            as a failing product instead of a different one. */}
        {clockApplies && total && total.clocked > 0 && (
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <ClockIcon className="w-4 h-4 text-mint-green" /> Speed to lead — the 5-minute clock
            </h3>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5 mb-2">
              Measured against each deal's own <code>first_call_due_at</code> (arrival + 5 minutes), from the first
              dial on record across WAVV, VibeReach and hand-logged calls — counted only from arrival forward, so a
              previous campaign's dials cannot make a fresh lead look attended to.
            </p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-md border border-gray-200 dark:border-gray-700 p-3">
                <div className="text-[10px] uppercase tracking-wide text-gray-400">Hit ≤5 min</div>
                <div className={`text-xl font-semibold tabular-nums ${slaTone(total.within5, total.clocked)}`}>
                  {total.within5.toLocaleString()}
                  {slaPct !== null && <span className="text-sm font-normal"> ({slaPct.toFixed(0)}%)</span>}
                </div>
                <div className="text-[10px] text-gray-400">of {total.clocked.toLocaleString()} clocked</div>
              </div>
              <div className="rounded-md border border-gray-200 dark:border-gray-700 p-3">
                <div className="text-[10px] uppercase tracking-wide text-gray-400">Median</div>
                <div className="text-xl font-semibold tabular-nums text-gray-900 dark:text-white">
                  {ttcText(medianOf(ttc))}
                </div>
                <div className="text-[10px] text-gray-400">typical first dial</div>
              </div>
              <div className="rounded-md border border-gray-200 dark:border-gray-700 p-3">
                <div className="text-[10px] uppercase tracking-wide text-gray-400">Worst</div>
                <div className="text-xl font-semibold tabular-nums text-gray-900 dark:text-white">
                  {ttcText(ttc.length > 0 ? Math.max(...ttc) : null)}
                </div>
                <div className="text-[10px] text-gray-400">the lead that waited longest</div>
              </div>
              <div className="rounded-md border border-gray-200 dark:border-gray-700 p-3">
                <div className="text-[10px] uppercase tracking-wide text-gray-400">Never called</div>
                <div
                  className={`text-xl font-semibold tabular-nums ${
                    total.neverCalled > 0 ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {total.neverCalled.toLocaleString()}
                </div>
                <div className="text-[10px] text-gray-400">
                  {total.ttcUnknown > 0 ? `${total.ttcUnknown} more unreadable` : "no dial since arrival"}
                </div>
              </div>
            </div>

            {/* The SHAPE, not just the middle. */}
            {ttc.length > 0 && (
              <div className="mt-3">
                <div className="text-[10px] uppercase tracking-wide text-gray-400 mb-1">
                  Where the first dial landed
                </div>
                <div className="space-y-1">
                  {TTC_BUCKETS.map((b) => {
                    const n = ttc.filter((x) => b.hit(x)).length;
                    const share = ttc.length > 0 ? (n / ttc.length) * 100 : 0;
                    return (
                      <div key={b.label} className="flex items-center gap-2">
                        <span className="w-20 shrink-0 text-[11px] text-gray-500 dark:text-gray-400 text-right">
                          {b.label}
                        </span>
                        <div className="flex-1 h-4 rounded bg-gray-100 dark:bg-gray-800 overflow-hidden">
                          <div
                            className={`h-full ${b.ok ? "bg-emerald-500" : share > 0 ? "bg-amber-500" : ""}`}
                            style={{ width: `${share}%` }}
                          />
                        </div>
                        <span className="w-24 shrink-0 text-[11px] tabular-nums text-gray-600 dark:text-gray-300">
                          {n} · {share.toFixed(0)}%
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-1.5">
                  Only the <b>≤5 min</b> band is inside the SLA. Everything below it is a miss, whatever its size —
                  the bar lengths say whether the floor is a little late or occasionally catastrophic, and those
                  need different fixes.
                </p>
              </div>
            )}
          </div>
        )}

        {/* ═══ 3. WHAT THIS RANGE IS TELLING YOU ═══ */}
        {/* Every line here has a CONDITION and recomputes from the range. A
            callout that can only ever say one thing is decoration. */}
        {total && (() => {
          const notes: ReactNode[] = [];

          if (clockApplies && total.clocked > 0 && total.neverCalled === 0 && total.ttcUnknown === 0) {
            notes.push(
              <>
                <b className="text-gray-900 dark:text-white">Every {def.noun} got dialed</b> — never-called is{" "}
                <b>0</b> across all {total.clocked.toLocaleString()}. <b>Coverage is not the problem.</b>
              </>,
            );
          }
          if (clockApplies && total.neverCalled > 0) {
            notes.push(
              <>
                <b className="text-red-600 dark:text-red-400">
                  {total.neverCalled.toLocaleString()} {def.noun}
                  {total.neverCalled === 1 ? "" : "s"} were never dialed after they landed
                </b>{" "}
                — money already spent on a merchant nobody called.
              </>,
            );
          }
          if (leak && leak.rate !== null && leak.key !== "arrived") {
            const prev = steps[steps.findIndex((s) => s.key === leak.key) - 1];
            notes.push(
              <>
                <b className="text-gray-900 dark:text-white">The leak is {leak.label.toLowerCase()}</b> — only{" "}
                <b>{leak.rate.toFixed(0)}%</b> of {prev ? prev.label.toLowerCase() : "the step above"} reach it (
                {leak.n?.toLocaleString()} of {prev?.n?.toLocaleString() ?? "—"}). That is the weakest
                step-to-step rate in this range, so a point of improvement is worth more there than anywhere else
                in the funnel.
              </>,
            );
          }
          if (worstDay) {
            const w = worstDay.m;
            notes.push(
              <>
                <b className="text-gray-900 dark:text-white">
                  Worst day: {etDayLabel(worstDay.day)} ({etWeekdayLabel(worstDay.day)})
                </b>{" "}
                — {w.arrived} {def.noun}
                {w.arrived === 1 ? "" : "s"},{" "}
                {clockApplies && w.clocked > 0 && (
                  <>
                    {w.within5 === 0
                      ? <b>none called inside 5 minutes</b>
                      : <>only {w.within5} of {w.clocked} inside 5 minutes</>}
                    , median {ttcText(medianOf(w.ttcMinutes))},{" "}
                  </>
                )}
                {w.appSent === 0 ? <b>zero applications</b> : `${w.appSent} application${w.appSent === 1 ? "" : "s"}`}.
              </>,
            );
          }
          if (droughtDays !== null && droughtDays >= 2 && lastVendorDay) {
            notes.push(
              <>
                <b className="text-amber-600 dark:text-amber-400">
                  Last vendor {def.noun} {etDayLabel(lastVendorDay)} — {droughtDays} business day
                  {droughtDays === 1 ? "" : "s"} with nothing delivered.
                </b>{" "}
                Weekends are not counted, so this is a real gap in delivery, not a Monday-morning artefact.
                {lastArrivalDay && lastArrivalDay > lastVendorDay && (
                  <>
                    {" "}A {def.noun} dated <b>{etDayLabel(lastArrivalDay)}</b> exists but was{" "}
                    <b>created by hand</b>, not delivered by the vendor (no{" "}
                    <code>lead_source_detail</code>), so it does not mean the pipe is running.
                  </>
                )}
              </>,
            );
          }
          if (total.arrived > 0 && total.funded === 0) {
            notes.push(
              <>
                <b className="text-gray-900 dark:text-white">Nothing in this cohort has funded yet.</b> On a recent
                range that is expected — funding lags the {def.noun} by days — so read a short range as early, not
                as bad.
              </>,
            );
          }

          if (notes.length === 0) return null;
          return (
            <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
              <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-2">
                What this range is telling you
              </h3>
              <ul className="space-y-2 text-sm text-gray-600 dark:text-gray-300 list-disc pl-5">
                {notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          );
        })()}

        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead className={THEAD}>
              <tr>
                <th className={TH}>Date</th>
                <th className={TH}>Day</th>
                <th className={TH_NUM} title={`${def.noun}s created with lead_source = ${def.leadSource} on this Eastern day`}>
                  Arrived
                </th>
                <th className={TH_NUM} title={CONVERSATION_HELP}>Reached</th>
                <th
                  className={TH_NUM}
                  title="An application_sent_at stamp on this day's arrivals, phantom stamps excluded — a stage the GHL opportunity mirror stamped inside the creating transaction is not a send."
                >
                  App sent
                </th>
                <th
                  className={TH_NUM}
                  title="The merchant signed the APPLICATION — public.is_application_doc_name() in SQL, which excludes the Broker Compensation Disclosure. A merchant nobody has read yet counts as not-signed here, so this is a floor."
                >
                  Signed
                </th>
                <th
                  className={`${TH_NUM} ${GROUP_EDGE}`}
                  title="At least one public.deal_submissions row exists for the deal — a package that was actually sent to a funder, never deals.status, which can be dragged."
                >
                  Submitted
                </th>
                <th
                  className={TH_NUM}
                  title={clockApplies
                    ? "Median time from the lead arriving to the first dial on record (WAVV + VibeReach + hand-logged), counted only from arrival forward."
                    : "A live transfer has no speed-to-lead clock — the merchant is already on the phone."}
                >
                  Median TTC
                </th>
                <th
                  className={TH_NUM}
                  title={clockApplies
                    ? "The slowest first dial of that day's arrivals — the one lead that waited longest."
                    : "A live transfer has no speed-to-lead clock."}
                >
                  Worst TTC
                </th>
                <th
                  className={TH_NUM}
                  title={clockApplies
                    ? "Share of that day's arrivals whose first dial landed inside the deal's own first_call_due_at (created_at + 5 minutes). Green only when EVERY lead met it, red when none did, amber when any was missed — there is no invented “good enough” percentage."
                    : "A live transfer has no five-minute clock to meet."}
                >
                  ≤5 min
                </th>
              </tr>
            </thead>
            <tbody className={TBODY}>
              {rows.map(({ day, m }) => {
                const dead = m.arrived === 0;
                return (
                  <tr key={day} className={TR}>
                    <td className={`${TD} whitespace-nowrap font-medium text-gray-900 dark:text-white`}>
                      {etDayLabel(day)}
                    </td>
                    <td className={`${TD} whitespace-nowrap text-gray-500 dark:text-gray-400`}>{etWeekdayLabel(day)}</td>
                    <td className={`${TD_NUM} ${dead ? "text-gray-400 dark:text-gray-500" : "font-semibold text-gray-900 dark:text-white"}`}>
                      {m.arrived}
                    </td>
                    <td className={TD_NUM}>{m.reached === null ? <span className="text-gray-400">?</span> : m.reached}</td>
                    <td className={TD_NUM}>{m.appSent}</td>
                    <td className={TD_NUM}>{m.signed === null ? <span className="text-gray-400">?</span> : m.signed}</td>
                    <td className={`${TD_NUM} ${GROUP_EDGE}`}>
                      {m.submitted === null ? <span className="text-gray-400">?</span> : m.submitted}
                    </td>
                    {clockApplies ? (
                      <>
                        <td className={TD_NUM}>{ttcText(medianOf(m.ttcMinutes))}</td>
                        <td className={TD_NUM}>
                          {ttcText(m.ttcMinutes.length > 0 ? Math.max(...m.ttcMinutes) : null)}
                        </td>
                        <td className={TD_NUM}>
                          {m.clocked === 0 ? (
                            <span className="text-gray-400">—</span>
                          ) : (
                            <>
                              <div className={`font-semibold ${slaTone(m.within5, m.clocked)}`}>
                                {((m.within5 / m.clocked) * 100).toFixed(0)}%
                              </div>
                              <div className="text-[10px] text-gray-400 dark:text-gray-500">
                                {m.within5}/{m.clocked}
                                {m.neverCalled > 0 && <> · {m.neverCalled} never called</>}
                              </div>
                            </>
                          )}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                        <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                        <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
            {total && (
              <tfoot>
                <tr className="font-semibold bg-gray-100/60 dark:bg-gray-800/50 border-t-2 border-gray-200 dark:border-gray-700">
                  <td className={`${TD} text-gray-900 dark:text-white`} colSpan={2}>
                    {etDayLabel(fromDay)} – {etDayLabel(toDay)}
                  </td>
                  <td className={TD_NUM}>
                    <div className="text-gray-900 dark:text-white">{total.arrived}</div>
                    <div className="text-[10px] font-normal text-gray-400">arrived</div>
                  </td>
                  <td className={TD_NUM}>
                    <div className="text-gray-900 dark:text-white">
                      {total.reached === null ? <span className="text-gray-400">?</span> : total.reached}
                    </div>
                    <div className="text-[10px] font-normal text-gray-400">
                      {rate(total.reached, total.arrived)} of arrived
                    </div>
                  </td>
                  <td className={TD_NUM}>
                    <div className="text-gray-900 dark:text-white">{total.appSent}</div>
                    <div className="text-[10px] font-normal text-gray-400">
                      {total.reached === null ? "—" : rate(total.appSent, total.reached)} of reached
                    </div>
                  </td>
                  <td className={TD_NUM}>
                    <div className="text-gray-900 dark:text-white">
                      {total.signed === null ? <span className="text-gray-400">?</span> : total.signed}
                    </div>
                    <div className="text-[10px] font-normal text-gray-400">
                      {total.signed === null ? "—" : rate(total.signed, total.appSent)} of apps sent
                    </div>
                  </td>
                  <td className={`${TD_NUM} ${GROUP_EDGE}`}>
                    <div className="text-gray-900 dark:text-white">
                      {total.submitted === null ? <span className="text-gray-400">?</span> : total.submitted}
                    </div>
                    <div className="text-[10px] font-normal text-gray-400">
                      {total.submitted === null || total.signed === null ? "—" : rate(total.submitted, total.signed)} of signed
                    </div>
                  </td>
                  {clockApplies ? (
                    <>
                      <td className={TD_NUM}>
                        <div className="text-gray-900 dark:text-white">{ttcText(medianOf(total.ttcMinutes))}</div>
                        <div className="text-[10px] font-normal text-gray-400">across the range</div>
                      </td>
                      <td className={TD_NUM}>
                        <div className="text-gray-900 dark:text-white">
                          {ttcText(total.ttcMinutes.length > 0 ? Math.max(...total.ttcMinutes) : null)}
                        </div>
                        <div className="text-[10px] font-normal text-gray-400">slowest lead</div>
                      </td>
                      <td className={TD_NUM}>
                        {total.clocked === 0 ? (
                          <span className="text-gray-400">—</span>
                        ) : (
                          <>
                            <div className={slaTone(total.within5, total.clocked)}>
                              {((total.within5 / total.clocked) * 100).toFixed(1)}%
                            </div>
                            <div className="text-[10px] font-normal text-gray-400">
                              {total.within5}/{total.clocked} met the clock
                            </div>
                          </>
                        )}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                      <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                      <td className={TD_NUM}><span className="text-gray-400">—</span></td>
                    </>
                  )}
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* ── What the columns are, and the one place they DON'T reconcile ──── */}
        <div className="rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100/50 dark:bg-gray-800/40 px-3 py-2 text-xs text-gray-500 dark:text-gray-400 space-y-1.5">
          {!clockApplies && (
            <div>
              <b className="text-gray-700 dark:text-gray-200">
                Median TTC, Worst TTC and ≤5 min are “—” on this tab, and that is the right answer, not a gap.
              </b>{" "}
              A live transfer hands the setter a merchant who is <b>already on the phone</b>, so there is no
              speed-to-lead clock to start: <code>deals.first_call_due_at</code> is null on 96 of the 100 transfers on
              file. Scoring a product against an SLA it does not have would make a working product read as broken.
            </div>
          )}
          {!clockApplies && (
            <div>
              <b className="text-gray-700 dark:text-gray-200">Reached reads low on transfers by construction.</b> It
              counts a dial <i>we</i> made and dispositioned; the conversation that matters on a transfer happens on
              the vendor's line before the deal exists, so it is not one of our calls and never will be. Read the
              App sent and Signed columns as the real outcome here, and the funnel above for the stage reading.
            </div>
          )}
          {total && total.reached !== null && (
            <div>
              <b className="text-gray-700 dark:text-gray-200">Reached is not the funnel's “Contacted” above, and here is the gap.</b>{" "}
              Over this range: <b className="tabular-nums">{total.reached}</b> reached (a call the setter{" "}
              <i>dispositioned</i> as a live conversation) against{" "}
              <b className="tabular-nums">{total.contactedRung}</b> at the funnel's Contacted rung (a stage stamp or a
              status at-or-past Contacted).{" "}
              {total.reached === total.contactedRung ? (
                <>They agree over this range.</>
              ) : total.reached > total.contactedRung ? (
                <>
                  <b className="tabular-nums">{total.reached - total.contactedRung}</b> merchant
                  {total.reached - total.contactedRung === 1 ? " was" : "s were"} talked to without the deal ever
                  being moved off New — pipeline hygiene, not a bad number. The two are measured from two different
                  systems of record and this table shows the dial-side one, because a conversation is the thing the
                  vendor is being paid to produce.
                </>
              ) : (
                <>
                  <b className="tabular-nums">{total.contactedRung - total.reached}</b> deal
                  {total.contactedRung - total.reached === 1 ? " sits" : "s sit"} at-or-past Contacted with no
                  dispositioned conversation behind it — an un-dispositioned call, or a stage moved by hand.
                </>
              )}
            </div>
          )}
          {total && total.reachUnknown > 0 && (
            <div className="text-amber-600 dark:text-amber-400">
              <b className="tabular-nums">{total.reachUnknown}</b> arrival
              {total.reachUnknown === 1 ? "" : "s"} came back with no call history at all, so{" "}
              {total.reachUnknown === 1 ? "it is" : "they are"} counted in <b>Arrived</b> and in nothing else. Not
              zero calls — unread.
            </div>
          )}
          {clockApplies && total && total.ttcUnknown > 0 && (
            <div className="text-amber-600 dark:text-amber-400">
              <b className="tabular-nums">{total.ttcUnknown}</b> clocked arrival
              {total.ttcUnknown === 1 ? "'s" : "s'"} first dial could not be established, so{" "}
              {total.ttcUnknown === 1 ? "it is" : "they are"} left out of the median, the worst and the ≤5 min share
              rather than scored as late.
            </div>
          )}
          {total && total.appPhantom > 0 && (
            <div>
              <b className="tabular-nums">{total.appPhantom}</b> in-range{" "}
              <code>application_sent_at</code> stamp{total.appPhantom === 1 ? " is" : "s are"} excluded from{" "}
              <b>App sent</b>: the GHL opportunity mirror wrote{total.appPhantom === 1 ? " it" : " them"} when the
              deal was imported, so we have no record of a send — which is not the same as the merchant never
              receiving one.
            </div>
          )}
          {mirror && mirror.divergences.length > 0 && (
            <div className="text-red-600 dark:text-red-400">
              <b>The phantom-send rule disagrees with itself</b> on{" "}
              <b className="tabular-nums">{mirror.divergences.length}</b> deal
              {mirror.divergences.length === 1 ? "" : "s"} ({mirror.divergences.map((v) => v.label).join(", ")}) —
              this page's copy (<code>src/lib/phantomApplicationSend.ts</code>) and{" "}
              <code>public.is_phantom_application_send</code> no longer give the same answer, so <b>App sent</b>{" "}
              cannot be trusted until they are put back in step.
            </div>
          )}
          {mirror && mirror.unchecked && (
            <div className="text-amber-600 dark:text-amber-400">
              <b>Not cross-checked this load.</b> The phantom-send rule above could not be compared against the
              database's own, because the application-status read returned nothing for the{" "}
              <b className="tabular-nums">{mirror.candidates}</b> stamped deal
              {mirror.candidates === 1 ? "" : "s"} in this range.
            </div>
          )}
          <div>
            <b className="text-gray-700 dark:text-gray-200">A zero row is a real zero.</b> A day the vendor delivered
            nothing renders as 0, not as a missing row — an outage is a finding, and a gap in a table reads as “no
            data” when it means “no leads”. Anything genuinely <b>unreadable</b> renders “?” and is named in a banner
            above.
          </div>
        </div>
      </div>
    </div>
  );
}
