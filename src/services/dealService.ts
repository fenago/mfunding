import supabase from "../supabase";
import { mustWrite, tryWrite } from "@/supabase/writes";
import { parseEdgeError } from "../lib/edgeError";
import { readLinkBoards } from "../hooks/useApplicationLinkBoards";
import type { LinkBoard } from "../lib/applicationLinkBoard";
import { linkVerdictBeforeSend, sendVerdictWithLink, type LinkVerdict } from "../lib/applicationSendVerdict";
import type {
  Deal,
  DealWithCustomer,
  DealSubmission,
  DealSubmissionWithLender,
  DealStatus,
  SubmissionStatus,
  CreateDealData,
  UpdateDealData,
  DealFilters,
  ProductInterest,
  ParkedStatus,
  LostReason,
} from "../types/deals";
import { PRODUCT_INTEREST_OPTIONS, isParkedStatus } from "../types/deals";
import { calculateCommission, createCommission, getCommissionTermsForDeals } from "./commissionService";
import { syncDealToGHL } from "./ghlService";
import { COMMISSION_DEFAULTS, NEEDS_ACTUAL_BASES, expectedCommissionInPlay, resolveCommissionLeadSource } from "../types/commissions";
import { PIPELINES } from "../data/pipelines";
import type { CommissionLeadSource, Commission } from "../types/commissions";

// Parked (off-pipeline) statuses shared by both product lines. A deal in one of
// these is "on the bench" and can be pulled back with reactivateDeal().
const PARKED_STATUSES: DealStatus[] = ["nurture", "declined", "dead"];

// The allowed product-interest values (mirrors the DB CHECK constraint).
const VALID_PRODUCT_INTERESTS = new Set<ProductInterest>(
  PRODUCT_INTEREST_OPTIONS.map((o) => o.value),
);

// Stage → timestamp column mapping
const STATUS_TIMESTAMP_MAP: Partial<Record<DealStatus, string>> = {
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
  nurture: "nurture_at",
  declined: "declined_at",
};

export async function getAllDeals(filters?: DealFilters): Promise<DealWithCustomer[]> {
  let query = supabase
    .from("deals")
    .select(`
      *,
      customer:customers!customer_id (
        id, first_name, last_name, business_name, email, additional_emails, phone, additional_phones,
        monthly_revenue, time_in_business, industry,
        address_street, address_city, address_state, address_zip,
        annual_revenue, employees, entity_type, owner_title, sic_code, website,
        do_not_contact
      ),
      closer:profiles!assigned_closer_id (
        id, first_name, last_name
      ),
      duplicate_of:deals!duplicate_of_deal_id ( id, deal_number )
    `)
    .order("created_at", { ascending: false });

  if (filters?.status) {
    query = query.eq("status", filters.status);
  }
  if (filters?.market) {
    query = query.eq("market", filters.market);
  }
  if (filters?.deal_type) {
    query = query.eq("deal_type", filters.deal_type);
  }
  if (filters?.unassigned) {
    // Nothing sits silently untagged: this is the "find the orphans" view.
    query = query.is("assigned_closer_id", null);
  } else if (filters?.assigned_closer_id) {
    query = query.eq("assigned_closer_id", filters.assigned_closer_id);
  }
  if (filters?.campaign_id) {
    query = query.eq("campaign_id", filters.campaign_id);
  }
  if (filters?.date_from) {
    query = query.gte("created_at", filters.date_from);
  }
  if (filters?.date_to) {
    query = query.lte("created_at", filters.date_to);
  }

  const { data, error } = await query;

  if (error) {
    console.error("Error fetching deals:", error);
    throw error;
  }

  let results = (data || []) as unknown as DealWithCustomer[];

  // Client-side search filter (across customer name and business name)
  if (filters?.search) {
    const search = filters.search.toLowerCase();
    results = results.filter((deal) => {
      const customerName = `${deal.customer?.first_name || ""} ${deal.customer?.last_name || ""}`.toLowerCase();
      const businessName = (deal.customer?.business_name || "").toLowerCase();
      const dealNumber = (deal.deal_number || "").toLowerCase();
      return customerName.includes(search) || businessName.includes(search) || dealNumber.includes(search);
    });
  }

  return results;
}

/** A queue deal carries just enough submission data to rank funder-reply urgency. */
export interface QueueDeal extends DealWithCustomer {
  submissions?: { response_at: string | null; status: string }[];
  /**
   * Did a document ACTUALLY go to this merchant — read back from GHL, not inferred
   * from `application_sent_at`. Sourced from `deal_application_status().send_evidence`
   * via `fetchSendEvidence()`; the four verdicts are the ones `deal_send_evidence()`
   * defines: has_evidence / never_sent / unknown_stale / unknown_unreadable —
   * plus the `link_*` verdicts of src/lib/applicationSendVerdict.ts for a deal
   * whose application went out as a link (no document exists until the merchant
   * finishes, so the document verdict alone would say never_sent).
   *
   * ⚠ OPTIONAL WITH NO DEFAULT, and `undefined` is NOT `"unknown_*"`. Absent means
   * "this queue hasn't asked" → legacy ranking, unchanged. A verdict means we asked.
   * Collapsing the two would silently rewrite every card in the queue the first time
   * the lookup failed, which is the bug this field exists to prevent.
   */
  send_evidence?: string | null;
  /**
   * For a deal BEFORE "application sent" (new / contacted / qualifying): how far
   * the merchant got with an application LINK they already hold — typically one
   * they started on the website. From `fetchQueueApplicationEvidence().early`.
   *
   *   undefined          nobody asked, or the read came back and there is no link
   *   "link_unreadable"  the read failed — NOT "no link"; the card must say so
   *   anything else      a link exists; the card follows it
   */
  early_link?: LinkVerdict | null;
  /**
   * The TRACED lead origin, as a `deals.lead_source`-compatible key, from
   * `_origin_key_for_contact()`. Set only where it is BETTER than the column:
   * `deals.lead_source = 'ghl_other'` means "the CRM does not know", and 57 of 58
   * such deals are in the Lead Machine with a real batch behind them. J&T Wood
   * Grinding (MF-2026-0402) is a UCC cold lead from batch UCC-20260813 whose card
   * said "GHL" because the chip read the column instead of the ladder.
   *
   * Undefined = not looked up, which is NOT the same as ghl_other. Callers fall
   * back to `lead_source` so a failed lookup shows today's behaviour, never a
   * blank or a guess.
   */
  traced_origin?: string | null;
}

/** RPC origin key -> deals.lead_source key, so sourceMeta()/SOURCE_MAP stays the
 *  single owner of every label and tone. `list:ucc` and `ucc_list` are the same
 *  lead in two life stages and must read identically on a card. */
export function originKeyToLeadSource(origin: string): string {
  if (origin === "list:ucc") return "ucc_list";
  if (origin === "list:aged") return "aged_list";
  if (origin === "list:unknown") return "web_purchased";
  if (origin === "unattributed") return "";
  return origin;
}

/**
 * contact id -> traced origin key, for surfaces that show a source chip.
 * Best-effort: a failed read returns an EMPTY map so callers leave
 * `traced_origin` undefined and fall back to the column, rather than rendering
 * a blank chip or inventing an origin.
 */
export async function fetchDialOrigins(contactIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(contactIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const { data, error } = await supabase.rpc("dial_origin_for_contacts", { p_contact_ids: ids });
  if (error) {
    console.error("Error fetching dial origins:", error);
    return out;
  }
  for (const r of (data as { contact_id: string; origin: string }[] | null) ?? []) {
    if (r.origin) out.set(r.contact_id, r.origin);
  }
  return out;
}

/**
 * What My Day needs to know about the application, for the whole queue:
 *
 *   send   deal id → the send verdict, for deals AT "application sent": the
 *          DOCUMENT verdict (deal_application_status) combined with the
 *          application LINK by sendVerdictWithLink().
 *   early  deal id → the link verdict, for deals BEFORE "application sent"
 *          (new / contacted / qualifying). A merchant who starts on the website
 *          holds a link while their deal is still a new lead; without this the
 *          queue tells staff to "make first contact" with — or "send the
 *          application" to — someone who is partway through it.
 *
 * Two requests for the whole queue, never one per deal: one document read
 * (only the "application sent" ids — it is the only stage it means anything
 * for) and ONE link read covering both sets.
 *
 * UNREADABLE IS NOT "NO LINK".
 *   · A failed DOCUMENT read leaves `send` EMPTY (every caller reads `undefined`
 *     — "we didn't ask").
 *   · A failed LINK read turns each `never_sent` into `link_unreadable`, and
 *     gives EVERY early deal `link_unreadable` — the card then says it could not
 *     tell, rather than issuing a send instruction on a guess.
 *   · An early deal the link read answered "no link" for is simply absent from
 *     `early`.
 */
export async function fetchQueueApplicationEvidence(
  sentIds: string[],
  earlyIds: string[],
): Promise<{ send: Map<string, string>; early: Map<string, LinkVerdict> }> {
  const send = new Map<string, string>();
  const early = new Map<string, LinkVerdict>();
  const linkIds = [...new Set([...sentIds, ...earlyIds])];
  if (linkIds.length === 0) return { send, early };
  const [doc, links] = await Promise.all([
    sentIds.length > 0
      ? supabase.rpc("deal_application_status", { p_deal_ids: sentIds })
      : Promise.resolve({ data: [] as unknown[], error: null }),
    readLinkBoards(linkIds),
  ]);
  const boardFor = (id: string): LinkBoard =>
    links.kind === "ready" ? links.byDeal.get(id) ?? { kind: "checking" } : links;
  for (const id of earlyIds) {
    const v = linkVerdictBeforeSend(boardFor(id));
    if (v) early.set(id, v);
  }
  if (doc.error) {
    console.error("Error fetching send evidence:", doc.error);
    return { send, early };
  }
  type Row = { deal_id: string; send_evidence: string | null; app_sent_at: string | null; born_at_application_sent: boolean | null };
  for (const r of (doc.data as Row[] | null) ?? []) {
    if (!r.send_evidence) continue;
    // A phantom stamp is not a send, so it is not an old-flow send to compare the link against.
    const oldSentAt = r.born_at_application_sent ? null : r.app_sent_at;
    send.set(r.deal_id, sendVerdictWithLink(r.send_evidence, boardFor(r.deal_id), oldSentAt));
  }
  return { send, early };
}

/** Send evidence for deals at "application sent" only — see fetchQueueApplicationEvidence(). */
export async function fetchSendEvidence(dealIds: string[]): Promise<Map<string, string>> {
  return (await fetchQueueApplicationEvidence(dealIds, [])).send;
}

// Terminal / done statuses the "My Day" queue never surfaces (both pipelines).
// Exported so the Calendar page excludes exactly the same set — a callback on a
// dead deal is not a promise anyone still has to keep.
export const QUEUE_CLOSED_STATUSES = [
  "nurture",
  "declined",
  "dead",
  "funded",
  "renewal_eligible",
  "restructure_executed",
  "servicing",
];

// Stages where the stips are still OUTSTANDING — i.e. a "statements promised by"
// date still means something. Once a deal is submitted (or past it), the promise
// is moot and the signal switches itself off. Shared by My Day and the Calendar
// so the two surfaces can never disagree about whether a promise is live.
export const STIPS_PENDING_STATUSES = new Set([
  "qualifying",
  "application_sent",
  "docs_collected",
  "bank_statements",
  "positions_analysis",
]);

/**
 * Open deals for the "My Day" work queue, each with its funder submissions
 * (response_at + status) so the caller can rank funder-reply urgency. RLS scopes
 * what a closer can see; further Mine/All scoping happens client-side.
 *
 * DO-NOT-CONTACT IS EXCLUDED HERE, and this is a compliance rule, not a
 * preference. My Day is not a report — every card on it is an instruction to call
 * someone, with the phone number rendered as a one-click dial. A merchant who has
 * asked us to stop (customers.do_not_contact) must therefore never appear on it;
 * MF-2026-0270 (LONESTAR PDR) was being served as callable work with a red
 * "make first contact" badge on it.
 *
 * Scoped to THIS function on purpose. It is the queue's only reader (My Day), and
 * the other deal reads — getAllDeals, the Calendar, the Playbook — must keep
 * returning DND merchants: an admin still has to be able to SEE the record, its
 * history, and the fact that it is suppressed. Hiding it everywhere would look
 * like the deal was deleted.
 *
 * The filter runs client-side rather than as an embedded PostgREST filter
 * deliberately: filtering on an embedded column requires an `!inner` join, and
 * then a customer row that RLS hides (or a deal whose customer read fails) would
 * silently drop the deal out of the queue — work vanishing with no error is worse
 * than one extra row crossing the wire. UNREADABLE is not DND: only an explicit
 * `true` suppresses. A card with no readable customer carries no name and no
 * phone, so it cannot be dialed from anyway.
 */
export async function getOpenDealsForQueue(): Promise<QueueDeal[]> {
  const { data, error } = await supabase
    .from("deals")
    .select(`
      *,
      customer:customers!customer_id (
        id, first_name, last_name, business_name, email, additional_emails, phone, additional_phones,
        monthly_revenue, time_in_business, industry,
        address_street, address_city, address_state, address_zip,
        annual_revenue, employees, entity_type, owner_title, sic_code, website,
        do_not_contact
      ),
      submissions:deal_submissions ( response_at, status )
    `)
    .not("status", "in", `(${QUEUE_CLOSED_STATUSES.join(",")})`)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Error fetching queue deals:", error);
    throw error;
  }
  return ((data || []) as unknown as QueueDeal[]).filter(
    (d) => d.customer?.do_not_contact !== true,
  );
}

/**
 * Per-deal state for the "⚡ dropped at handoff" affordance: whether it's flagged,
 * and whether a REAL inbound transfer call already ran ≥90s (a conversation, so the
 * "call dropped?" action is de-emphasized). RLS on the call ledger is ops-only, so
 * this reads through a SECURITY DEFINER RPC gated the same as the flag write (ops
 * anywhere / closer owns the deal). Deals with no inbound row are simply absent from
 * the map (→ not flagged, not long). Best-effort: a failure returns an empty map.
 */
export interface HandoffState { flagged: boolean; longInbound: boolean }
export async function fetchHandoffStates(dealIds: string[]): Promise<Map<string, HandoffState>> {
  const out = new Map<string, HandoffState>();
  if (dealIds.length === 0) return out;
  const { data, error } = await supabase.rpc("deals_handoff_states", { p_deal_ids: dealIds });
  if (error) {
    console.error("Error fetching handoff states:", error);
    return out;
  }
  for (const r of (data as { deal_id: string; flagged: boolean; long_inbound: boolean }[] | null) ?? []) {
    out.set(r.deal_id, { flagged: !!r.flagged, longInbound: !!r.long_inbound });
  }
  return out;
}

/**
 * Flag (or clear) a dropped warm handoff straight from a My Day card — no navigation.
 * On flag we first mirror the contact's inbound calls into the ledger (record-only,
 * the exact path CallHistoryPanel runs on load) so the RPC can grade the REAL inbound
 * transfer call when one exists — that's what makes the audit override + reconciliation
 * bucket + replacement-eligible list light up identically to the panel chip. If the
 * deal has no inbound call in GHL, the RPC records a deal-level fallback flag instead.
 * Throws on an authorization or write failure so the card can revert its optimistic tag.
 */
export async function setHandoffDropFlag(
  dealId: string,
  ghlContactId: string | null,
  flag: boolean,
): Promise<void> {
  if (flag && ghlContactId) {
    try {
      await supabase.functions.invoke("ghl-call-history", {
        body: { ghl_contact_id: ghlContactId, deal_id: dealId },
      });
    } catch {
      // Mirror is best-effort — the RPC still records a deal-level fallback flag.
    }
  }
  const { error } = await supabase.rpc("flag_deal_handoff_drop", { p_deal_id: dealId, p_flag: flag });
  if (error) throw error;
}

/** The slim slice of a deal the Calendar page renders — one row per deal that
 * carries at least one dated commitment (callback, stips promise, or a future
 * speed-to-lead deadline). */
export interface CalendarDeal {
  id: string;
  deal_number: string | null;
  status: string;
  callback_at: string | null;
  callback_invite: boolean | null;
  callback_ghl_event_id: string | null;
  callback_synced_at: string | null;
  callback_sync_error: string | null;
  /** A BOOKED appointment — a separate commitment from a callback (see
   *  scheduleAppointment). Rendered by the Calendar alongside callbacks. */
  appointment_at: string | null;
  appointment_ghl_event_id: string | null;
  appointment_synced_at: string | null;
  appointment_sync_error: string | null;
  /** A WAVV "Appointment Set" disposition with NO time yet (that disposition
   *  carries none). Promised AND unbooked = the Calendar's amber "book the time"
   *  alert; it is never a timed item, because there is no time. */
  appointment_promised_at: string | null;
  stips_promised_by: string | null;
  first_call_due_at: string | null;
  assigned_closer_id: string | null;
  customer: {
    id: string;
    first_name: string | null;
    last_name: string | null;
    business_name: string | null;
  } | null;
  closer: { id: string; first_name: string | null; last_name: string | null } | null;
}

/**
 * Every open deal with a dated commitment, for the in-app Calendar. Reads OUR
 * DB (the GHL calendar is a projection of this — this is the truth). RLS scopes
 * what a closer can see (own book + unassigned); Mine/All scoping for admins
 * happens client-side, exactly like My Day.
 */
export async function getCalendarDeals(): Promise<CalendarDeal[]> {
  const { data, error } = await supabase
    .from("deals")
    .select(`
      id, deal_number, status,
      callback_at, callback_invite, callback_ghl_event_id, callback_synced_at, callback_sync_error,
      appointment_at, appointment_ghl_event_id, appointment_synced_at, appointment_sync_error,
      appointment_promised_at,
      stips_promised_by, first_call_due_at, assigned_closer_id,
      customer:customers!customer_id ( id, first_name, last_name, business_name ),
      closer:profiles!assigned_closer_id ( id, first_name, last_name )
    `)
    .not("status", "in", `(${QUEUE_CLOSED_STATUSES.join(",")})`)
    .or(
      "callback_at.not.is.null,appointment_at.not.is.null,appointment_promised_at.not.is.null," +
        "stips_promised_by.not.is.null,first_call_due_at.not.is.null",
    );

  if (error) {
    console.error("Error fetching calendar deals:", error);
    throw error;
  }
  return (data || []) as unknown as CalendarDeal[];
}

/** One row in the Calendar page's schedule-a-call deal picker. */
export interface OpenDealHit {
  id: string;
  deal_number: string | null;
  status: string;
  callback_at: string | null;
  callback_invite: boolean | null;
  /** "Business name" or "First Last" — whatever the customer record has. */
  name: string;
}

/**
 * Forgiving open-deal lookup for the Calendar page's "+ Schedule call" dialog —
 * same shape as FunderQualifier's merchant search: ilike across business name
 * and contact first/last name, then flatten to the customer's OPEN deals.
 * RLS already fences closers to their own book + unassigned.
 */
export async function searchOpenDeals(term: string): Promise<OpenDealHit[]> {
  const t = `%${term.trim()}%`;
  const { data, error } = await supabase
    .from("customers")
    .select("id, business_name, first_name, last_name, deals(id, deal_number, status, callback_at, callback_invite)")
    .or(`business_name.ilike.${t},first_name.ilike.${t},last_name.ilike.${t}`)
    .limit(10);
  if (error) {
    console.error("Open-deal search failed:", error);
    return [];
  }
  const closed = new Set<string>(QUEUE_CLOSED_STATUSES);
  const hits: OpenDealHit[] = [];
  for (const c of (data ?? []) as unknown as Array<{
    business_name: string | null; first_name: string | null; last_name: string | null;
    deals: Array<{ id: string; deal_number: string | null; status: string; callback_at: string | null; callback_invite: boolean | null }> | null;
  }>) {
    const name = c.business_name || [c.first_name, c.last_name].filter(Boolean).join(" ") || "merchant";
    for (const d of c.deals ?? []) {
      if (closed.has(d.status)) continue;
      hits.push({ ...d, name });
    }
  }
  return hits;
}

export async function getDealById(id: string): Promise<{
  deal: DealWithCustomer;
  submissions: DealSubmissionWithLender[];
} | null> {
  const { data: direct, error } = await supabase
    .from("deals")
    .select(`
      *,
      customer:customers!customer_id (
        id, first_name, last_name, business_name, email, additional_emails, phone, additional_phones,
        monthly_revenue, time_in_business, industry,
        address_street, address_city, address_state, address_zip,
        annual_revenue, employees, entity_type, owner_title, sic_code, website,
        do_not_contact
      ),
      closer:profiles!assigned_closer_id (
        id, first_name, last_name
      ),
      duplicate_of:deals!duplicate_of_deal_id ( id, deal_number )
    `)
    .eq("id", id)
    .single();

  // A setter's RLS on `deals` is own-book + unassigned (20260827_setter_deal_money_wall),
  // so the direct read above returns nothing for a merchant another setter owns —
  // which is exactly what the ?x= deep-link (playbook-open-contact) hands us when the
  // dialed contact is already someone else's. Fall back to the masked RPC: same row,
  // same shape, money columns NULL. Admins and the deal's own setter never reach here.
  let deal = direct as unknown as DealWithCustomer | null;
  if (!deal) {
    const { data: lite, error: liteError } = await supabase.rpc("get_deal_lite", { p_deal_id: id });
    if (liteError || !lite) {
      console.error("Error fetching deal:", error ?? liteError);
      return null;
    }
    deal = lite as unknown as DealWithCustomer;
  }

  const { data: submissions, error: subError } = await supabase
    .from("deal_submissions")
    .select(`
      *,
      lender:lenders!lender_id (
        id, company_name, status, paper_types, lender_types
      )
    `)
    .eq("deal_id", id)
    .order("created_at", { ascending: false });

  if (subError) {
    console.error("Error fetching submissions:", subError);
  }

  return {
    deal,
    submissions: (submissions || []) as unknown as DealSubmissionWithLender[],
  };
}

export async function createDeal(data: CreateDealData): Promise<Deal> {
  const rows = await mustWrite<Deal>("create deal", supabase.from("deals").insert(data));
  const deal = rows[0];

  // Push the new deal into GoHighLevel (contact + opportunity at its stage) so
  // admin-created leads land in GHL and fire Speed-to-Lead — same as the public
  // intake. Best-effort: never block deal creation if GHL is unavailable.
  void syncDealToGHL(deal.id).catch((e) => console.warn("GHL sync (createDeal) failed:", e));

  return deal;
}

export async function updateDeal(id: string, data: UpdateDealData): Promise<Deal> {
  const rows = await mustWrite<Deal>("update deal", supabase.from("deals").update(data).eq("id", id));
  const d = rows[0];
  // Gap #6: a deal can be marked Funded BEFORE amount_funded is known. When the
  // amount is filled in later via an edit, make sure the commission gets created.
  // autoCreateCommissionForFundedDeal is idempotent (no-ops if one already exists),
  // so it's safe to call here as well as from updateDealStatus(funded).
  if (d.status === "funded" && d.amount_funded && d.amount_funded > 0) {
    try {
      await autoCreateCommissionForFundedDeal(d);
    } catch (e) {
      console.error("Auto commission creation (updateDeal) failed:", e);
    }
  }

  return d;
}

/**
 * Replace a merchant's additional-email list. These are CC'd (never the To:) on
 * outbound merchant email, so the primary `customers.email` is left untouched.
 * The caller is responsible for validating/normalizing the addresses; this just
 * persists the array it's given.
 */
export async function updateCustomerAdditionalEmails(customerId: string, emails: string[]): Promise<void> {
  await mustWrite(
    "update additional emails",
    supabase.from("customers").update({ additional_emails: emails }).eq("id", customerId),
  );
}

/**
 * Replace a merchant's additional-phone list — extra dialable cells beyond the
 * primary `customers.phone`. The caller validates/normalizes each number
 * (normalizePhoneForStorage → +1XXXXXXXXXX) and dedupes; this just persists the
 * array it's given. The primary `customers.phone` is left untouched.
 */
export async function updateCustomerAdditionalPhones(customerId: string, phones: string[]): Promise<void> {
  await mustWrite(
    "update additional phones",
    supabase.from("customers").update({ additional_phones: phones }).eq("id", customerId),
  );
}

// ── Deal notes (freeform closer notes) ──────────────────────────────────────
// A human note on a deal is saved to activity_log (entity = the customer, so it
// shares the deal's activity feed) with the AUTHOR stamped, THEN best-effort
// synced to the deal's GHL contact as a contact note. Local save happens FIRST —
// a GHL hiccup must never lose the note. Subjects discriminate these human notes
// from the system's machine notes (doc:*, portal:*, …) in the history view:
//   · 'closer-note'        — the Notes panel's add box
//   · 'Playbook · <step>'  — a step's freeform note (routed through here too)
//   · 'Deal closed · <x>'  — the close-deal note
export const CLOSER_NOTE_SUBJECT = "closer-note";

/** True for subjects that are HUMAN freeform notes (vs. the system's namespaced
 *  machine notes). Shared by the writer and the Notes history reader. */
export function isHumanNoteSubject(subject: string | null | undefined): boolean {
  return (
    subject === CLOSER_NOTE_SUBJECT ||
    (!!subject && (subject.startsWith("Playbook · ") || subject.startsWith("Deal closed · ")))
  );
}

export interface AddDealNoteInput {
  dealId: string;
  customerId: string;
  content: string;
  subject?: string; // default CLOSER_NOTE_SUBJECT
  interactionType?: string; // default 'note'
  syncToGhl?: boolean; // default true
}
export interface DealNoteSyncResult {
  synced: boolean;
  /** Present when the sync did not land — a real error to retry, or … */
  syncError?: string;
  /** …the benign "the deal has no GHL contact yet" case (no retry to offer). */
  noContact?: boolean;
}
export interface DealNoteSaveResult extends DealNoteSyncResult {
  noteId: string;
}

/**
 * Push an already-saved note to the deal's GHL contact via push-deal-note. Used
 * on first save AND on a manual retry. Best-effort: returns synced=false with a
 * reason on any failure (surfacing the real edge-function message), never throws.
 */
export async function syncDealNoteToGhl(
  dealId: string,
  content: string,
  subject: string,
): Promise<DealNoteSyncResult> {
  try {
    const { data, error } = await supabase.functions.invoke("push-deal-note", {
      body: { deal_id: dealId, content, subject },
    });
    if (error) throw error;
    const d = data as { ok?: boolean; skipped?: string; error?: string } | null;
    if (d?.error) return { synced: false, syncError: d.error };
    if (d?.skipped) return { synced: false, noContact: true };
    return { synced: d?.ok === true };
  } catch (e) {
    const { message } = await parseEdgeError(e, "GHL sync failed");
    return { synced: false, syncError: message };
  }
}

/**
 * Suppress a contact: sets `dnd` on their GHL contact via set-contact-dnd, so
 * the dialer (WAVV/LeadConnector) can no longer call or text them, and mirrors
 * `customers.do_not_contact` locally. Called from the Playbook when a merchant
 * asks to be taken off the list — so it THROWS on failure rather than returning
 * a quiet false: a setter who is shown "done" over a failed suppression will
 * dial them again tomorrow.
 *
 * Pass the deal id (preferred — it carries the ownership check a closer needs);
 * `ghlContactId` alone is admin-only server-side.
 */
export async function setContactDnd(
  args: { dealId: string; ghlContactId?: string | null; reason?: string }
    | { dealId?: null; ghlContactId: string; reason?: string },
): Promise<{ dnd: true; mirrored: boolean }> {
  try {
    const { data, error } = await supabase.functions.invoke("set-contact-dnd", {
      body: {
        deal_id: args.dealId ?? undefined,
        ghl_contact_id: args.ghlContactId ?? undefined,
        reason: args.reason,
      },
    });
    if (error) throw error;
    const d = data as { ok?: boolean; error?: string; mirrored?: boolean } | null;
    if (!d?.ok) throw new Error(d?.error || "Could not add this contact to DND.");
    return { dnd: true, mirrored: d.mirrored === true };
  } catch (e) {
    const { message } = await parseEdgeError(e, "Could not add this contact to DND.");
    throw new Error(message);
  }
}

/**
 * Save a human note on a deal: activity_log first (author stamped), then a
 * best-effort GHL contact-note sync. Returns the new note's id plus the sync
 * outcome so the caller can show "synced ✓" or a retry affordance. Throws only
 * if the LOCAL save fails (that's a real error the closer must see).
 */
export async function addDealNote(input: AddDealNoteInput): Promise<DealNoteSaveResult> {
  const subject = input.subject ?? CLOSER_NOTE_SUBJECT;
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id ?? null;
  const rows = await mustWrite<{ id: string }>(
    "save note",
    supabase.from("activity_log").insert({
      entity_type: "customer",
      entity_id: input.customerId,
      interaction_type: input.interactionType ?? "note",
      subject,
      content: input.content,
      logged_by: uid,
    }),
  );
  const noteId = rows[0]?.id as string;
  if (input.syncToGhl === false) return { noteId, synced: false };
  const sync = await syncDealNoteToGhl(input.dealId, input.content, subject);
  return { noteId, ...sync };
}

/**
 * Set the products a merchant is shopping for on a deal (multi-select). Persists
 * deals.products_interested (deal-scoped truth), then reconciles the matching
 * `product-*` tags on the deal's GHL contact via sync-deal-product-tags.
 *
 * At least one product must stay selected — the DB CHECK enforces it too, but we
 * guard here so the UI gets a clean error instead of a raw constraint violation.
 *
 * The GHL tag sync is best-effort: the DB is the source of truth, so a GHL hiccup
 * NEVER rolls back the save. On sync failure we return a `ghlWarning` the caller
 * can surface, without failing the whole call.
 */
export async function updateDealProducts(
  dealId: string,
  products: ProductInterest[],
): Promise<{ products: ProductInterest[]; ghlWarning?: string }> {
  const valid = products.filter((p) => VALID_PRODUCT_INTERESTS.has(p));
  const unique = [...new Set(valid)];
  if (unique.length === 0) {
    throw new Error("Pick at least one product the merchant is interested in.");
  }

  await mustWrite(
    "update deal products",
    supabase.from("deals").update({ products_interested: unique }).eq("id", dealId),
  );

  // Reconcile the product-* tags on the GHL contact (adds new, removes toggled-off).
  // Best-effort — the DB write above already succeeded.
  let ghlWarning: string | undefined;
  try {
    const { data, error } = await supabase.functions.invoke("sync-deal-product-tags", {
      body: { dealId },
    });
    if (error) {
      const ctx = (error as { context?: { json?: () => Promise<unknown> } }).context;
      const body = ctx?.json ? ((await ctx.json().catch(() => null)) as { error?: string } | null) : null;
      ghlWarning = body?.error ?? (error as { message?: string }).message ?? "GHL tag sync failed";
    } else if ((data as { error?: string } | null)?.error) {
      ghlWarning = (data as { error?: string }).error;
    }
  } catch (e) {
    ghlWarning = e instanceof Error ? e.message : String(e);
  }
  if (ghlWarning) console.warn("updateDealProducts: GHL tag sync warning:", ghlWarning);

  return { products: unique, ghlWarning };
}

/**
 * Move a deal to a new status.
 *
 * PARKING REQUIRES A REASON, AND THE COMPILER ENFORCES IT.
 *
 * deals.lost_reason was NULL on all 274 nurture deals, and the cause was this
 * signature: it had no reason parameter, so none of the six call sites that
 * park a deal could have recorded one. The owner asked twice why a particular
 * deal was parked and the answer both times was "nothing was written down".
 *
 * A runtime check would not have fixed it — a caller that can compile without
 * a reason eventually ships without one. So the overloads below make the
 * reason part of the type: parking without one does not build.
 *
 * A caller holding a dynamic DealStatus (a stage picker, the detail-page
 * dropdown) matches neither overload and must branch on isParkedStatus() to
 * collect a reason first. That friction is the point — those are exactly the
 * screens where a human is choosing to shelve a merchant.
 */
export async function updateDealStatus(
  id: string,
  newStatus: ParkedStatus,
  lostReason: LostReason,
): Promise<Deal>;
export async function updateDealStatus(
  id: string,
  newStatus: Exclude<DealStatus, ParkedStatus>,
): Promise<Deal>;
export async function updateDealStatus(
  id: string,
  newStatus: DealStatus,
  lostReason?: LostReason,
): Promise<Deal> {
  const { data: cur } = await supabase.from("deals").select("status, deal_type").eq("id", id).single();
  const curStatus = cur?.status as DealStatus | undefined;

  // ── Backward-move gate ────────────────────────────────────────────────
  // Moving a deal BACKWARD is an admin correction for a mis-staged deal. It is
  // safe by design: stage timestamps are never erased (the stamp trigger only
  // FILLS holes), doc-request rails can't double-seed (seed_rail2 guards on
  // "no requests exist yet"), the merchant gets NO notification on a rewind
  // (deals_merchant_notify skips backward moves), and doc sends are
  // enrollment-only — a stage move never emails the merchant. Still, closers
  // shouldn't rewind pipelines, so backward moves are gated to admin +
  // super_admin. Forward moves and moves INTO a terminal state (declined /
  // dead / nurture) are always allowed; pulling a PARKED deal back into the
  // pipeline ("Bring back") is an intentional revive, so it's exempt — the
  // whole point is to restore the stage it left from.
  let backwardMove = false;
  let backwardMoverName = "";
  let backwardMoverId: string | null = null;
  // One ordering source for BOTH the backward-move gate and the callback-clearing
  // "advancing" check below — the deal's own pipeline stage list.
  const stageOrder = cur ? PIPELINES[cur.deal_type === "vcf" ? "vcf" : "mca"].stages.map((s) => s.key) : [];
  const revivingFromParked = curStatus != null && PARKED_STATUSES.includes(curStatus) && !PARKED_STATUSES.includes(newStatus);
  if (cur && curStatus !== newStatus && !revivingFromParked) {
    const fromIdx = stageOrder.indexOf(cur.status);
    const toIdx = stageOrder.indexOf(newStatus);
    const backward = toIdx !== -1 && (fromIdx === -1 || toIdx < fromIdx);
    if (backward) {
      const { data: auth } = await supabase.auth.getUser();
      const { data: prof } = auth?.user
        ? await supabase.from("profiles").select("role, first_name, last_name").eq("id", auth.user.id).single()
        : { data: null };
      if (prof?.role !== "super_admin" && prof?.role !== "admin") {
        throw new Error(
          "Backward stage moves are limited to admins — ask an admin if this deal really needs to move back.",
        );
      }
      backwardMove = true;
      backwardMoverId = auth?.user?.id ?? null;
      backwardMoverName =
        [prof?.first_name, prof?.last_name].filter(Boolean).join(" ").trim() || auth?.user?.email || "unknown";
    }
  }

  const updateData: Record<string, unknown> = { status: newStatus };

  // Set the corresponding timestamp
  const timestampCol = STATUS_TIMESTAMP_MAP[newStatus];
  if (timestampCol) {
    updateData[timestampCol] = new Date().toISOString();
  }

  // Parking an ACTIVE deal → remember where it was so "Bring back" can restore
  // the exact stage. Don't touch previous_status when it's already parked or
  // when moving between active stages.
  if (
    curStatus &&
    PARKED_STATUSES.includes(newStatus) &&
    !PARKED_STATUSES.includes(curStatus)
  ) {
    updateData.previous_status = curStatus;
  }

  // Reactivating a parked deal → clear the nurture timestamp so it doesn't read
  // as still-on-the-bench once it's back in the pipeline, and wipe the close
  // reason/note captured when it was shelved — a reopened deal is no longer
  // "closed for <reason>", and stale closed_reason values otherwise keep
  // showing up in the campaign audit's close-reason tallies.
  if (
    curStatus &&
    PARKED_STATUSES.includes(curStatus) &&
    !PARKED_STATUSES.includes(newStatus)
  ) {
    updateData.nurture_at = null;
    updateData.closed_reason = null;
    updateData.closed_note = null;
    // lost_reason is the coded twin of closed_reason and has to be cleared with
    // it. Leaving it behind means a revived deal keeps answering "why was this
    // parked?" with the reason it was parked for BEFORE it came back.
    updateData.lost_reason = null;
  }

  // ── A stage move settles the callback. ──
  // Forward: a deal that just advanced doesn't need a "call them" reminder — the
  // conversation that mattered evidently happened. Parked: a shelved deal must not
  // keep a callback (or its GHL calendar event — the sync sweep cancels the
  // appointment as soon as callback_at goes null; that ghost was Victor Nguyan's
  // 11am reminder on a nurture'd deal). Backward moves (admin corrections) leave
  // the callback alone — rewinding a mis-staged deal says nothing about the call.
  const fromRank = curStatus ? stageOrder.indexOf(curStatus) : -1;
  const toRank = stageOrder.indexOf(newStatus);
  const advancing = fromRank !== -1 && toRank !== -1 && toRank > fromRank;
  if (advancing || PARKED_STATUSES.includes(newStatus)) {
    updateData.callback_at = null;
  }

  // The reason goes in the same write as the park, so a deal can never exist in
  // a parked state without one. Only set on the way IN — reviving a deal keeps
  // the reason it was parked for, which is the history of why it was shelved.
  if (lostReason && isParkedStatus(newStatus)) {
    updateData.lost_reason = lostReason;
  }

  const rows = await mustWrite<Deal>("update deal status", supabase.from("deals").update(updateData).eq("id", id));
  const deal = rows[0];
  // Cancel/refresh the GHL appointment when the callback was settled by this move.
  if ("callback_at" in updateData) {
    supabase.functions.invoke("callback-calendar-sync", { body: { deal_id: id } }).catch(() => {});
  }

  // Audit trail for rewinds — "stage moved backward by <name>: from → to" so the
  // history shows WHO pulled the deal back and from where. Best-effort (tryWrite
  // logs loudly but never blocks the move). interaction_type must be 'note' —
  // the activity_log check constraint has no 'system'/'status_change-free' value
  // for this, and a bad value fails silently.
  if (backwardMove && curStatus) {
    await tryWrite(
      "log backward stage move",
      supabase.from("activity_log").insert({
        entity_type: "deal",
        entity_id: id,
        interaction_type: "note",
        subject: "Stage moved backward",
        content: `stage moved backward by ${backwardMoverName}: ${curStatus} → ${newStatus}`,
        old_status: curStatus,
        new_status: newStatus,
        logged_by: backwardMoverId,
      }),
    );
  }

  // Auto-generate the commission when a deal becomes funded (best-effort —
  // never block the status change if commission creation fails).
  if (newStatus === "funded") {
    try {
      await autoCreateCommissionForFundedDeal(deal as Deal);
    } catch (e) {
      console.error("Auto commission creation failed:", e);
    }
  }

  // Auto-push the stage change to GHL when the deal is already linked, so the
  // opportunity stage stays in sync without a manual "Sync to GHL" click.
  // (Only for already-linked deals — we don't create GHL records here.)
  const d = deal as Deal;
  if (d.ghl_opportunity_id || d.ghl_contact_id) {
    try {
      await syncDealToGHL(id);
    } catch (e) {
      console.error("GHL stage sync failed:", e);
    }
  }

  return deal as Deal;
}

// Terminal / done statuses that ensureDealStageAtLeast must NEVER touch. A deal
// that's funded, parked, or already through a pipeline's end has finished its
// forward journey — a setter's stray action on it (a late text, a reopened app
// modal) must not drag it anywhere.
const AUTO_ADVANCE_TERMINAL: DealStatus[] = [
  "funded",
  "renewal_eligible",
  "restructure_executed",
  "servicing",
  ...PARKED_STATUSES,
];

// MCA stage key → nearest VCF equivalent, for the rare VCF deal a setter works.
// The Operations action callbacks always pass MCA target keys (contacted /
// qualifying / application_sent). Setters are overwhelmingly MCA; a VCF target
// with no clean equivalent is simply a no-op (undefined here).
const MCA_TO_VCF_STAGE: Partial<Record<DealStatus, DealStatus>> = {
  contacted: "hardship_consult",
  qualifying: "hardship_consult",
  application_sent: "agreement_sent",
};

/**
 * Action-based, FORWARD-ONLY auto-advance for the Setter Operations console.
 *
 * When a setter WORKS a deal (sends a text/email/docs, saves the application),
 * nudge the pipeline to at least `target` — but ONLY if the deal is currently
 * EARLIER than target and not in a terminal/parked stage. Never moves a deal
 * backward, never touches a finished deal, and never re-stamps a deal already
 * at/after target. All the real work (forward gate, stage timestamps, GHL
 * pipeline sync, commission hooks) is delegated to updateDealStatus — this only
 * decides WHETHER to call it.
 *
 * `target` is expressed in MCA stage keys; a VCF deal is mapped to its nearest
 * VCF equivalent (or no-ops when there's no clean one — setters are mostly MCA).
 *
 * Best-effort by contract: the caller's real action (the send/save) has ALREADY
 * succeeded before this runs, so an auto-advance failure is swallowed and logged.
 * It must NEVER throw back into the user's action.
 */
export async function ensureDealStageAtLeast(
  deal: DealWithCustomer,
  target: DealStatus,
): Promise<void> {
  try {
    const isVcf = deal.deal_type === "vcf";
    // Resolve the target into the deal's own pipeline vocabulary.
    const effectiveTarget = isVcf ? MCA_TO_VCF_STAGE[target] : target;
    if (!effectiveTarget) return; // no clean VCF equivalent → no-op

    const current = deal.status as DealStatus;
    if (current === effectiveTarget) return;

    // Never touch a finished/parked deal.
    if (AUTO_ADVANCE_TERMINAL.includes(current)) return;

    const stageOrder = PIPELINES[isVcf ? "vcf" : "mca"].stages.map((s) => s.key);
    const fromIdx = stageOrder.indexOf(current);
    const toIdx = stageOrder.indexOf(effectiveTarget);

    // Target isn't a real forward stage in this pipeline, or the deal is already
    // at/after it → nothing to do. (fromIdx === -1 means the current status isn't
    // an active pipeline stage — e.g. a shared outcome — so we don't advance it.)
    if (toIdx === -1 || fromIdx === -1) return;
    if (toIdx <= fromIdx) return;

    // "Ensure at least this stage" never parks a deal. The MCA pipeline list
    // ends with nurture, so a caller passing it would otherwise shelve the
    // merchant as a side effect of a forward-only helper.
    if (isParkedStatus(effectiveTarget)) return;

    await updateDealStatus(deal.id, effectiveTarget);
  } catch (e) {
    // The setter's actual action already succeeded — auto-advance is a courtesy.
    console.warn("ensureDealStageAtLeast: auto-advance skipped (non-fatal):", e);
  }
}

// Active MCA stages, in order, for inferring where a reactivated deal should land.
const ACTIVE_MCA_STAGES: DealStatus[] = [
  "new", "contacted", "qualifying", "application_sent", "docs_collected",
  "bank_statements", "submitted_to_funder", "offer_received", "offer_presented",
  "offer_accepted", "funded",
];

/**
 * The stage a parked deal will be restored to WITHOUT reading anything else —
 * its remembered previous_status, when that is a real active stage on the deal's
 * own pipeline. null = reactivateDeal will infer it (MCA) or use the first stage
 * (VCF). Exported so a "Bring back" button can say where the deal is going.
 */
export function rememberedReviveStage(
  previousStatus: string | null | undefined,
  dealType: string | null | undefined,
): DealStatus | null {
  const prev = (previousStatus ?? null) as DealStatus | null;
  if (!prev || isParkedStatus(prev)) return null;
  if (dealType === "vcf") {
    const vcfStages = PIPELINES.vcf.stages.map((s) => s.key as DealStatus);
    return vcfStages.includes(prev) ? prev : null;
  }
  return ACTIVE_MCA_STAGES.includes(prev) ? prev : null;
}

/**
 * "Bring back" — pull a parked deal (nurture / declined / dead) back into the
 * active pipeline, restoring the LAST ACTIVE stage it was in.
 *
 * Target stage:
 *   1. previous_status, if it's an active stage (captured when the deal was parked).
 *   2. Otherwise inferred from the deal's funder submissions / progress:
 *      - any submission that produced an offer → offer_received
 *      - else any still-open submission (submitted / pending) → submitted_to_funder
 *      - else the deal already had an app / docs → application_sent
 *      - else → qualifying
 *
 * Routes through updateDealStatus so stage timestamps, GHL sync, and the
 * nurture_at clear all apply.
 */
export async function reactivateDeal(id: string): Promise<Deal> {
  const { data: deal, error } = await supabase
    .from("deals")
    .select("status, previous_status, deal_type, application_sent_at, docs_collected_at, doc_checklist")
    .eq("id", id)
    .single();
  if (error || !deal) {
    console.error("reactivateDeal: deal not found", error);
    throw error ?? new Error("Deal not found");
  }

  let target: DealStatus | null = null;

  // 1. Trust the remembered stage if it's a real active stage on this deal's
  //    own pipeline (a VCF deal's previous_status is a VCF stage, not an MCA one).
  const remembered = rememberedReviveStage(deal.previous_status as string | null, deal.deal_type as string | null);
  if (remembered) {
    target = remembered;
  } else if (deal.deal_type === "vcf") {
    // The submissions inference below speaks MCA stages; writing "qualifying"
    // onto a VCF deal would drop it off its own ladder. Restart it at intake.
    target = "new_distressed";
  } else {
    // 2. Infer from submissions.
    //
    // An UNREADABLE submissions list is not an empty one. If this read fails we
    // conclude "no submissions", fall through to application_sent (or worse,
    // qualifying), and WRITE that stage — silently retreating a deal that was
    // actually out with funders. A wrong read here doesn't just mislabel a
    // screen, it moves the deal. So refuse to infer: throw, and let the caller
    // surface it, rather than guess a stage from a read that didn't happen.
    const { data: subs, error: subsError } = await supabase
      .from("deal_submissions")
      .select("status")
      .eq("deal_id", id);
    if (subsError) {
      throw new Error(
        `Couldn't read this deal's funder submissions (${subsError.message}), so we can't tell which stage to bring it back to. ` +
          `Nothing was changed — retry, or move it by hand.`,
      );
    }
    const rows = (subs ?? []) as { status: SubmissionStatus }[];
    const hasOffer = rows.some((s) =>
      ["offer_made", "offer_accepted", "approved"].includes(s.status),
    );
    const hasOpen = rows.some((s) => ["submitted", "pending", "under_review"].includes(s.status));
    const hasAppOrDocs = !!deal.application_sent_at || !!deal.docs_collected_at ||
      Object.values((deal.doc_checklist as Record<string, boolean> | null) ?? {}).some(Boolean);

    if (hasOffer) target = "offer_received";
    else if (hasOpen) target = "submitted_to_funder";
    else if (hasAppOrDocs) target = "application_sent";
    else target = "qualifying";
  }

  const fromStatus = deal.status as DealStatus;
  // Reviving into a parked status is a contradiction, and it is reachable:
  // previous_status is itself 'nurture' on deals that were parked twice, so
  // restoring it blindly would "reactivate" a deal straight back onto the bench.
  if (isParkedStatus(target)) target = "qualifying";
  const updated = await updateDealStatus(id, target);

  // Log the re-engagement so the deal history shows it was pulled back off the
  // bench and by whom. Best-effort (tryWrite is loud but never blocks the
  // revive); interaction_type must be 'note' — the activity_log check
  // constraint rejects other values silently (same reason as the backward-move
  // log above).
  const { data: auth } = await supabase.auth.getUser();
  await tryWrite(
    "log deal reopen",
    supabase.from("activity_log").insert({
      entity_type: "deal",
      entity_id: id,
      interaction_type: "note",
      subject: "Reopened to pipeline — re-engaging",
      content: `reopened to pipeline: ${fromStatus} → ${target}`,
      old_status: fromStatus,
      new_status: target,
      logged_by: auth?.user?.id ?? null,
    }),
  );

  return updated;
}

// ───────────────────────── Deal → closer attribution ─────────────────────────
// deals.assigned_closer_id is a FK to **profiles(id)**, NOT closers(id). The
// closers table is the comp record (splits, status) and links back via
// closers.user_id → profiles.id. Every dropdown that assigns a closer must
// therefore submit `user_id`, not `id` — sending closers.id is an FK violation
// that silently fails the save. CloserOption carries both so callers can't
// confuse them, and every attribution surface (deal list, deal detail, playbook)
// loads its options from listActiveCloserOptions().

export interface CloserOption {
  /** closers.id — the comp record. Use as the React key, NEVER as the value. */
  closerId: string;
  /** profiles.id — THE value written to deals.assigned_closer_id. */
  profileId: string;
  name: string;
}

/** Active closers who can actually own a deal (i.e. have a linked profile). */
export async function listActiveCloserOptions(): Promise<CloserOption[]> {
  const { data, error } = await supabase
    .from("closers")
    .select("id, user_id, first_name, last_name")
    .eq("status", "active")
    .order("first_name", { ascending: true });

  if (error) {
    console.error("Error fetching closer options:", error);
    throw error;
  }

  return (data ?? [])
    // A closer with no user_id has no profile to attribute a deal to — offering
    // them would just produce an FK violation on save.
    .filter((c): c is typeof c & { user_id: string } => !!c.user_id)
    .map((c) => ({
      closerId: c.id,
      profileId: c.user_id,
      name: `${c.first_name ?? ""} ${c.last_name ?? ""}`.trim() || "Unnamed closer",
    }));
}

/**
 * Reassign (or clear) a deal's owning closer. Focused single-column update —
 * deliberately NOT routed through updateDeal(), which would also re-run the
 * funded-deal commission hook.
 *
 * @param closerProfileId profiles.id (CloserOption.profileId), or null to unassign.
 *
 * Commissions are NOT rewritten here. A commission row snapshots the closer and
 * their split at funding time; silently repointing it would change what someone
 * gets paid. Callers should warn via dealHasCommission() first and fix any
 * existing row in Commissions.
 */
export async function reassignDealCloser(
  dealId: string,
  closerProfileId: string | null,
): Promise<Deal> {
  const rows = await mustWrite<Deal>(
    "reassign deal closer",
    supabase
      .from("deals")
      .update({
        assigned_closer_id: closerProfileId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", dealId),
  );
  return rows[0];
}

// ───────────────────── Existing MCA positions (manual + re-sync) ─────────────────────
// A deal's "existing positions" (open advances the merchant carries) is seeded from
// the UCC filing that sourced the lead — but non-UCC leads (Google Ads, live transfers)
// arrive with nothing. Staff can enter or correct them by hand here, or re-pull from
// UCC where a backing lead exists.

export interface ExistingPositionsUpdate {
  /** How many open advances the merchant carries (null = unknown). */
  existing_positions: number | null;
  /** Funder display names behind those advances. */
  existing_funders: string[];
  /** Optional per-lien breakdown. */
  existing_positions_detail: { funder?: string | null; filed_date?: string | null; state?: string | null; filing_no?: string | null }[];
}

/**
 * Manually set a merchant's existing MCA positions on a deal — the HUMAN override.
 * Per the source-precedence rule (manual/application > bank_statements > ucc), a
 * hand edit is the highest-trust source, so it stamps existing_positions_source =
 * 'manual' and refreshes existing_positions_synced_at. Focused single-column update
 * (deliberately NOT routed through updateDeal, which would also re-run the
 * funded-deal commission hook). RLS on deals already fences who can write — staff on
 * deals they can access, a closer on their own-book deal — the same policy every
 * other deal write in this service relies on.
 */
export async function updateExistingPositions(
  dealId: string,
  input: ExistingPositionsUpdate,
): Promise<Deal> {
  const rows = await mustWrite<Deal>(
    "update existing positions",
    supabase
      .from("deals")
      .update({
        existing_positions: input.existing_positions,
        existing_funders: input.existing_funders,
        existing_positions_detail: input.existing_positions_detail,
        existing_positions_source: "manual",
        existing_positions_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", dealId),
  );
  return rows[0];
}

export interface ResyncPositionsResult {
  ok: boolean;
  /** True when the re-sync actually wrote fresh positions from UCC. */
  updated: boolean;
  existing_positions?: number | null;
  /** Human explanation when nothing changed (e.g. "Kept your manual entry …",
   *  "No UCC record for this merchant") or an error message. */
  reason?: string;
}

/**
 * Re-pull a deal's existing positions from its backing UCC lead via the
 * resync-deal-positions edge function. The function is precedence-aware: it only
 * overwrites when the deal's source is ucc/empty — never a manual or bank-statement
 * entry — so a "kept your manual entry" result is expected, not an error. Never
 * throws: a transport/edge failure comes back as ok:false with a reason to show.
 */
export async function resyncDealPositions(dealId: string): Promise<ResyncPositionsResult> {
  try {
    const { data, error } = await supabase.functions.invoke("resync-deal-positions", {
      body: { deal_id: dealId },
    });
    if (error) {
      const { message } = await parseEdgeError(error, "Re-sync failed");
      return { ok: false, updated: false, reason: message };
    }
    const d = (data ?? {}) as Partial<ResyncPositionsResult>;
    return {
      ok: d.ok ?? true,
      updated: !!d.updated,
      existing_positions: d.existing_positions ?? null,
      reason: d.reason,
    };
  } catch (e) {
    const { message } = await parseEdgeError(e, "Re-sync failed");
    return { ok: false, updated: false, reason: message };
  }
}

/** True when a commission row already exists for this deal — reassigning after
 *  this point leaves the payout pointed at the PREVIOUS closer. */
export async function dealHasCommission(dealId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("commissions")
    .select("id")
    .eq("deal_id", dealId)
    .limit(1);

  if (error) {
    console.error("Error checking deal commission:", error);
    return false;
  }
  return (data?.length ?? 0) > 0;
}

/**
 * Create the commission for a funded deal, computing splits via the commission
 * engine. No-op if the deal has no funded amount or already has a commission.
 *
 * GROSS comes from the funder's real terms via commission_terms_for_deals (the same
 * resolver the ghl-webhook mirror calls): actual on the funder submission > the
 * funder's stored terms > 8 new / 6 renewal estimate. A funder that pays a buy/sell
 * spread (Bitty) or a share of its own comp (1 West) with no actual entered gets an
 * ON-HOLD row at $0 that says "enter actual" — never an invented number. The row's
 * commission_basis records which of these it was. A failed terms read THROWS (the
 * callers log it) rather than silently falling back to 8 points.
 * Note: deals.assigned_closer_id references profiles(id); commissions.closer_id
 * references closers(id) — so we map the assigned profile to its closer record.
 */
export async function autoCreateCommissionForFundedDeal(deal: Deal): Promise<Commission | null> {
  if (!deal.amount_funded || deal.amount_funded <= 0) return null;

  const { data: existing, error: existingErr } = await supabase
    .from("commissions")
    .select("id")
    .eq("deal_id", deal.id)
    .limit(1);
  // An unreadable idempotency check is NOT "no commission yet" — guessing would mint a duplicate.
  if (existingErr) throw new Error(`Couldn't check for an existing commission: ${existingErr.message}`);
  if (existing && existing.length > 0) return null;

  // Load the closer record so we can apply THIS closer's individual splits
  // (set per-closer in Admin → Closers), falling back to the platform defaults.
  let closerId: string | null = null;
  let closerSplits: { company: number; self: number; renewal: number } | null = null;
  if (deal.assigned_closer_id) {
    const { data: closer, error: closerErr } = await supabase
      .from("closers")
      .select("id, company_lead_split, self_gen_split, renewal_split")
      .eq("user_id", deal.assigned_closer_id)
      .maybeSingle();
    // Unreadable is not "no closer" — that would pay the closer nothing.
    if (closerErr) throw new Error(`Couldn't read the assigned closer's splits: ${closerErr.message}`);
    if (closer) {
      closerId = closer.id;
      closerSplits = {
        company: Number(closer.company_lead_split),
        self: Number(closer.self_gen_split),
        renewal: Number(closer.renewal_split),
      };
    }
  }

  const isRenewal = !!deal.is_renewal;
  const terms = (await getCommissionTermsForDeals([deal.id])).get(deal.id);
  if (!terms) throw new Error(`Commission terms unavailable for deal ${deal.id} (not visible to this user).`);
  const needsActual = NEEDS_ACTUAL_BASES.includes(terms.basis);
  const commissionPoints = needsActual ? 0 : (terms.points ?? 0);
  // ONE classifier, shared with the display path (My Earnings) so a closer can never
  // again be shown a split that differs from what actually pays. (IMPORTANT_TODO #2)
  const leadSource: CommissionLeadSource = resolveCommissionLeadSource({
    isRenewal,
    leadSource: deal.lead_source,
  });

  // Resolve the closer's own rate for this lead source (per-closer override).
  const closerSplitPercentage = closerSplits
    ? leadSource === "renewal"
      ? closerSplits.renewal
      : leadSource === "self_generated"
        ? closerSplits.self
        : closerSplits.company
    : undefined;

  const calc = calculateCommission({
    amountFunded: deal.amount_funded,
    commissionPoints,
    closerId,
    closerSplitPercentage,
    leadSource,
    isRenewal,
    grossCommissionOverride: needsActual ? null : terms.commission_amount,
  });

  return await createCommission({
    deal_id: deal.id,
    deal_submission_id: null,
    gross_commission: calc.grossCommission,
    commission_points: calc.commissionPoints,
    closer_id: closerId,
    closer_split_percentage: calc.closerSplitPercentage,
    closer_amount: calc.closerAmount,
    company_amount: calc.companyAmount,
    sub_iso_id: null,
    override_points: calc.overridePoints,
    override_amount: calc.overrideAmount,
    manager_override_percentage: null,
    manager_override_amount: calc.managerOverrideAmount,
    // No number yet (spread / share): hold it so nothing pays $0 by accident.
    payment_status: needsActual ? "on_hold" : "pending",
    hold_reason: needsActual ? `${terms.label} — enter the actual commission on this row.` : null,
    funder_paid_at: null,
    closer_paid_at: null,
    clawback_amount: 0,
    clawback_reason: null,
    commission_basis: terms.basis,
    basis_label: terms.label,
    notes: "Auto-generated on deal funded",
  } as Omit<Commission, "id" | "created_at" | "updated_at">);
}

/**
 * A funder the server REFUSED to submit to, and why.
 *
 * The edge function is the only chokepoint that can actually stop a send, and
 * it reports its refusals per funder. They used to die here: this service read
 * back the submission ROWS, and a refused funder simply has no row — so the
 * caller got a shorter array and no idea anything had been turned away. That
 * is the same failure as an empty read rendering as a zero. A refusal nobody
 * can see is not a gate.
 *
 * `unreadable` distinguishes "we checked and it is not confirmed" from "the
 * check could not be RUN". Those are different instructions to a human and
 * must never be collapsed into one sentence.
 */
export interface RefusedFunder {
  lenderId: string;
  name: string;
  reason: string;
  unreadable: boolean;
}

export async function submitToFunder(
  dealId: string,
  lenderId: string,
  notes?: string
): Promise<DealSubmission> {
  const { rows, refused } = await submitToMultipleFunders(dealId, [lenderId], notes);
  const row = rows.find((r) => r.lender_id === lenderId) ?? rows[0];
  if (!row) {
    // Say WHY. "Submission was not recorded" sent a closer looking for a bug
    // when the system had deliberately refused them and could name the reason.
    const why = refused.find((r) => r.lenderId === lenderId) ?? refused[0];
    throw new Error(why ? why.reason : "Submission was not recorded");
  }
  return row as DealSubmission;
}

/** Submit one deal to several funders at once (3–5 in parallel) and advance the
 * deal to "Submitted to Funders". Skips lenders already submitted. */
export async function submitToMultipleFunders(
  dealId: string,
  lenderIds: string[],
  notes?: string,
): Promise<{ rows: DealSubmission[]; refused: RefusedFunder[] }> {
  if (lenderIds.length === 0) return { rows: [], refused: [] };
  // The edge function records each submission and EMAILS each funder's
  // submission_email with the deal package. It does NOT advance the deal — the
  // comment here used to claim it did, which is why nobody noticed that the
  // advance was really a client-side call bolted onto this one caller. The
  // OTHER submit path (FunderPicker, which the Playbook uses) invokes the same
  // function directly and never called it, so every package sent from the
  // Playbook left the deal reading bank_statements.
  //
  // The advance now belongs to the submission row itself:
  // trg_deal_submissions_advance_stage fires on any row carrying submitted_at
  // and stamps deals.submitted_at with that row's own send time. One writer,
  // every caller, no client involvement. Do not re-add an updateDealStatus
  // call here — two writers where one is a workaround is what hid this.
  const { data, error } = await supabase.functions.invoke("submit-to-funders", {
    body: { dealId, lenderIds, notes: notes || null },
  });
  if (error) {
    console.error("Error submitting to funders:", error);
    throw error;
  }
  if (data?.warning) console.warn("submit-to-funders:", data.warning);

  // Collect the funders the SERVER refused, before we go near the rows. The
  // function reports one result per funder; a refused one is `blocked` (a
  // required stip or the industry match) or `blocked_directive` (its recipe
  // still points at an inbox the funder retired). None of them produce a
  // submission row, so reading rows alone makes a refusal look like it never
  // happened. The caller needs the names to TELL somebody, and to avoid
  // firing the GHL submit:<funder> tag for a funder that was turned away.
  const results = (Array.isArray(data?.results) ? data.results : []) as Array<{
    lenderId?: string;
    name?: string;
    status?: string;
    blockedLabels?: string[];
    industryBlock?: { reason: string; unreadable: boolean } | null;
  }>;
  const refused: RefusedFunder[] = results
    .filter((r) => r.status === "blocked" || r.status === "blocked_directive")
    .map((r) => ({
      lenderId: r.lenderId ?? "",
      name: r.name ?? "This funder",
      reason:
        r.industryBlock?.reason ||
        (r.blockedLabels?.length ? `Not sent — still needs: ${r.blockedLabels.join("; ")}` : "") ||
        "The server refused this funder and gave no reason we can read.",
      unreadable: r.industryBlock?.unreadable === true,
    }));

  // Return the resulting submission rows for the UI.
  //
  // ⚠ THE SUBMIT ALREADY SUCCEEDED by the time we get here. If this read-back
  // fails and we return `[]`, the caller renders "nothing submitted yet" next
  // to a live Send button — and the next click double-submits the merchant to
  // the same funders. An empty read is not a zero, and here it is not even a
  // display bug: it is a second submission. Throw instead, so the UI says the
  // send went out but we couldn't read it back.
  const { data: submissionRows, error: readBackError } = await supabase
    .from("deal_submissions")
    .select("*")
    .eq("deal_id", dealId)
    .in("lender_id", lenderIds);
  if (readBackError) {
    throw new Error(
      `Submitted to ${lenderIds.length} funder(s) — that part SUCCEEDED — but we couldn't read the submissions back ` +
        `(${readBackError.message}). Refresh before sending again: do NOT re-submit, the funders already have it.`,
    );
  }
  return { rows: (submissionRows || []) as DealSubmission[], refused };
}

export async function updateSubmission(
  id: string,
  data: Partial<Pick<
    DealSubmission,
    | "status"
    | "offer_amount"
    | "factor_rate"
    | "term_months"
    | "daily_payment"
    | "weekly_payment"
    | "total_payback"
    | "commission_points"
    | "commission_amount"
    | "decline_reason"
    | "notes"
  >>
): Promise<DealSubmission> {
  const updateData: Record<string, unknown> = { ...data };

  // Auto-set response_at when status changes to an outcome
  if (data.status && ["approved", "declined", "offer_made"].includes(data.status)) {
    updateData.response_at = new Date().toISOString();
  }

  const rows = await mustWrite<DealSubmission>(
    "update deal submission",
    supabase.from("deal_submissions").update(updateData).eq("id", id),
  );
  return rows[0];
}

/** One funder's activity across all its deal submissions, for the Lenders-page
 * scoreboard. Only funders with ≥1 real submission are returned. */
export interface FunderScore {
  lenderId: string;
  lenderName: string;
  submissions: number;   // packages actually sent
  replies: number;       // any response came back
  offers: number;        // offers made (funded terms quoted)
  accepted: number;      // offers the merchant accepted
  funderDeclines: number;// funder passed on the file
  acceptanceRate: number | null; // accepted ÷ offers (their offer win-rate), %
  avgFactor: number | null;      // mean factor rate across logged offers
  avgResponseMs: number | null;  // mean (response_at − submitted_at)
  opens: number;                 // submissions the funder opened (GHL email-open events)
  avgTimeToOpenMs: number | null;// mean (opened_at − submitted_at) — how fast they read it
  topDeclineReason: string | null; // most common AI-classified decline reason category
}

/**
 * Aggregate every funder's submission history into a per-lender scoreboard.
 * One query over deal_submissions (+ lender name), reduced client-side. Sorted
 * accepted desc, then offers desc. Only counts submissions that actually went
 * out (or came back) — never-sent / failed rows are ignored.
 */
export async function getFunderScoreboard(): Promise<FunderScore[]> {
  const { data, error } = await supabase
    .from("deal_submissions")
    .select("lender_id, status, submitted_at, response_at, opened_at, offer_amount, factor_rate, response_data, lender:lenders!lender_id ( company_name )");
  if (error) {
    console.error("Error fetching funder scoreboard:", error);
    throw error;
  }

  const OFFER_STATUSES = ["offer_made", "offer_accepted", "offer_declined", "approved"];
  const LIVE_STATUSES = ["submitted", "under_review", "approved", "offer_made", "offer_accepted", "offer_declined", "declined"];

  interface Acc {
    lenderName: string;
    submissions: number;
    replies: number;
    offers: number;
    accepted: number;
    funderDeclines: number;
    factorSum: number;
    factorN: number;
    respSum: number;
    respN: number;
    openSum: number;
    openN: number;
    declineReasons: Map<string, number>; // decline_reason_category → count
  }
  const byLender = new Map<string, Acc>();

  for (const r of (data ?? []) as unknown as Array<Record<string, unknown>>) {
    const lenderId = r.lender_id as string;
    if (!lenderId) continue;
    const status = r.status as string;
    const submittedAt = r.submitted_at as string | null;
    const responseAt = r.response_at as string | null;
    const offerAmount = r.offer_amount as number | null;
    const factorRate = r.factor_rate as number | null;
    // Only count a submission that actually went out (or produced a response).
    const isLive = !!submittedAt || !!responseAt || offerAmount != null || LIVE_STATUSES.includes(status);
    if (!isLive) continue;

    const acc = byLender.get(lenderId) ?? {
      lenderName: ((r.lender as { company_name?: string } | null)?.company_name) ?? "Funder",
      submissions: 0, replies: 0, offers: 0, accepted: 0, funderDeclines: 0,
      factorSum: 0, factorN: 0, respSum: 0, respN: 0, openSum: 0, openN: 0, declineReasons: new Map<string, number>(),
    };
    acc.submissions += 1;
    if (responseAt) acc.replies += 1;
    if (offerAmount != null || OFFER_STATUSES.includes(status)) acc.offers += 1;
    if (status === "offer_accepted") acc.accepted += 1;
    if (status === "declined") acc.funderDeclines += 1;
    // Tally the AI-classified decline reason (from response_data.parsed) so we can
    // surface each funder's most common reason for passing.
    const parsed = (r.response_data as { parsed?: { decline_reason_category?: string | null } } | null)?.parsed;
    const cat = parsed?.decline_reason_category;
    if (cat) acc.declineReasons.set(cat, (acc.declineReasons.get(cat) ?? 0) + 1);
    if (factorRate != null && factorRate > 0) { acc.factorSum += factorRate; acc.factorN += 1; }
    if (submittedAt && responseAt) {
      const ms = new Date(responseAt).getTime() - new Date(submittedAt).getTime();
      if (Number.isFinite(ms) && ms >= 0) { acc.respSum += ms; acc.respN += 1; }
    }
    const openedAt = r.opened_at as string | null;
    if (submittedAt && openedAt) {
      const oms = new Date(openedAt).getTime() - new Date(submittedAt).getTime();
      if (Number.isFinite(oms) && oms >= 0) { acc.openSum += oms; acc.openN += 1; }
    }
    byLender.set(lenderId, acc);
  }

  const rows: FunderScore[] = [];
  for (const [lenderId, a] of byLender.entries()) {
    // Mode of decline reasons — the category this funder passes on most.
    let topDeclineReason: string | null = null;
    let topN = 0;
    for (const [cat, n] of a.declineReasons.entries()) {
      if (n > topN) { topN = n; topDeclineReason = cat; }
    }
    rows.push({
      lenderId,
      lenderName: a.lenderName,
      submissions: a.submissions,
      replies: a.replies,
      offers: a.offers,
      accepted: a.accepted,
      funderDeclines: a.funderDeclines,
      acceptanceRate: a.offers > 0 ? (a.accepted / a.offers) * 100 : null,
      avgFactor: a.factorN > 0 ? a.factorSum / a.factorN : null,
      avgResponseMs: a.respN > 0 ? a.respSum / a.respN : null,
      opens: a.openN,
      avgTimeToOpenMs: a.openN > 0 ? a.openSum / a.openN : null,
      topDeclineReason,
    });
  }
  rows.sort((x, y) => (y.accepted - x.accepted) || (y.offers - x.offers) || (y.submissions - x.submissions));
  return rows;
}

// ─────────────────────── Funder performance analytics ───────────────────────
// Powers /admin/analytics/lenders. Everything below is derived from real rows
// in deal_submissions + activity_log — no fabricated numbers. Designed to read
// well at n=6 (today) and n=500 (later): a live event feed leads at low volume,
// the leaderboard + decline intelligence become the story as data accumulates.

export type FunderFeedKind =
  | "decline"
  | "stip_request"
  | "offer"
  | "question"
  | "acknowledgment"
  | "reply"
  | "open";

export interface FunderFeedEvent {
  id: string;
  at: string;                 // ISO timestamp
  kind: FunderFeedKind;
  funderName: string | null;
  lenderId: string | null;
  dealId: string | null;
  dealNumber: string | null;
  detail: string | null;      // short human snippet ("low revenue", requested item…)
  opener?: "funder" | "merchant"; // only for kind === "open"
}

export interface FunderDealRef {
  dealId: string;
  dealNumber: string | null;
  businessName: string | null;
  amountRequested: number | null;
  status: SubmissionStatus;
  responseType: string | null;
}

export interface FunderAnalyticsRow {
  lenderId: string;
  lenderName: string;
  paperType: string | null;
  sent: number;
  replied: number;
  replyRate: number | null;         // replied ÷ sent, %
  medianResponseHrs: number | null;
  offers: number;
  offerRate: number | null;         // offers ÷ sent, %
  accepted: number;
  declines: number;
  topDeclineReason: string | null;  // AI-classified category
  declineReasonCounts: Record<string, number>;
  avgFactor: number | null;
  avgOfferToAsk: number | null;     // mean(offer_amount ÷ amount_requested)
  estCommission: number;            // Σ(accepted deal amount) × 8pts — estimate
  commissionIsEstimate: boolean;
  lastInteraction: string | null;
  requestedItems: string[];         // distinct stip items this funder has asked for
  deals: FunderDealRef[];
  declinedRevenues: number[];       // monthly_revenue of declined merchants
  offeredRevenues: number[];        // monthly_revenue of merchants they offered
}

export interface FunderAnalytics {
  totals: {
    submissions: number;
    replies: number;
    offers: number;
    declines: number;
    accepted: number;
    stipRequests: number;
    avgFirstResponseHrs: number | null;
    openRate: number | null;        // opened ÷ tracked emails, %
    trackedEmails: number;
    openedEmails: number;
  };
  funders: FunderAnalyticsRow[];
  feed: FunderFeedEvent[];
  declineReasonTotals: Record<string, number>;
}

const OFFER_SUBMISSION_STATUSES = ["offer_made", "offer_accepted", "offer_declined", "approved"];
const LIVE_SUBMISSION_STATUSES = ["submitted", "under_review", "approved", "offer_made", "offer_accepted", "offer_declined", "declined", "funded"];

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Classify a funder-reply activity_log entry from its content prefix.
function feedKindFromContent(content: string): FunderFeedKind {
  const c = content.trim().toLowerCase();
  if (c.startsWith("decline")) return "decline";
  if (c.startsWith("stip")) return "stip_request";
  if (c.startsWith("offer")) return "offer";
  if (c.startsWith("question")) return "question";
  if (c.startsWith("acknowledg")) return "acknowledgment";
  return "reply";
}

// Pull the human snippet out of a funder-reply log line: drop the "Decline:"/
// "Stip request:" prefix and surrounding quotes, then truncate.
function feedDetailFromContent(content: string): string | null {
  let t = content.replace(/^\s*[A-Za-z ]+:\s*/, "").trim();
  t = t.replace(/^["“]|["”]$/g, "").replace(/["“].*$/s, "").trim();
  if (!t) return null;
  return t.length > 90 ? t.slice(0, 90) + "…" : t;
}

/**
 * One aggregate view of every funder's real submission + reply history.
 * A handful of parallel queries, reduced client-side (same shape as
 * getFunderScoreboard, extended for the analytics page).
 */
export async function getFunderAnalytics(): Promise<FunderAnalytics> {
  const [subsRes, dealsRes, custRes, lendersRes, logRes] = await Promise.all([
    supabase
      .from("deal_submissions")
      .select("id, deal_id, lender_id, status, submitted_at, response_at, response_type, response_summary, response_data, decline_reason, offer_amount, factor_rate, courtesy_sent_at, updated_at, lender:lenders!lender_id ( company_name, paper_types )"),
    supabase.from("deals").select("id, deal_number, amount_requested, customer_id, status"),
    supabase.from("customers").select("id, business_name, monthly_revenue"),
    supabase.from("lenders").select("id, company_name"),
    supabase
      .from("activity_log")
      .select("id, entity_id, subject, content, created_at")
      .eq("entity_type", "deal")
      .or("subject.ilike.ghl:funder-reply%,subject.ilike.funder:email%,subject.ilike.merchant:email%")
      .order("created_at", { ascending: false })
      .limit(200),
  ]);

  if (subsRes.error) { console.error("getFunderAnalytics submissions:", subsRes.error); throw subsRes.error; }

  const subs = (subsRes.data ?? []) as unknown as Array<Record<string, unknown>>;
  const deals = (dealsRes.data ?? []) as Array<{ id: string; deal_number: string | null; amount_requested: number | null; customer_id: string | null; status: string }>;
  const customers = (custRes.data ?? []) as Array<{ id: string; business_name: string | null; monthly_revenue: number | null }>;
  const lenders = (lendersRes.data ?? []) as Array<{ id: string; company_name: string | null }>;
  const logs = (logRes.data ?? []) as Array<{ id: string; entity_id: string; subject: string | null; content: string | null; created_at: string }>;

  const dealById = new Map(deals.map((d) => [d.id, d]));
  const custById = new Map(customers.map((c) => [c.id, c]));
  const lenderById = new Map(lenders.map((l) => [l.id, l]));
  // funder company_name → lenderId, for linking activity_log events (which are
  // deal-scoped and only name the funder in the subject) back to the lender.
  const lenderIdByName = new Map<string, string>();
  for (const l of lenders) if (l.company_name) lenderIdByName.set(l.company_name.toLowerCase(), l.id);

  interface Acc {
    lenderName: string;
    paperType: string | null;
    sent: number;
    replied: number;
    offers: number;
    accepted: number;
    declines: number;
    factorSum: number; factorN: number;
    offerToAskSum: number; offerToAskN: number;
    estCommission: number;
    responseHrs: number[];
    lastInteraction: number | null; // epoch ms
    declineReasons: Map<string, number>;
    requestedItems: Set<string>;
    deals: FunderDealRef[];
    declinedRevenues: number[];
    offeredRevenues: number[];
  }
  const byLender = new Map<string, Acc>();

  const totals = { submissions: 0, replies: 0, offers: 0, declines: 0, accepted: 0, stipRequests: 0 };
  const responseHrsAll: number[] = [];
  const declineReasonTotals: Record<string, number> = {};
  const feed: FunderFeedEvent[] = [];
  // Track (lenderId|kind|dealId) already emitted from activity_log so submission-
  // derived events don't double-post the same reply.
  const feedKeys = new Set<string>();

  for (const r of subs) {
    const lenderId = r.lender_id as string;
    if (!lenderId) continue;
    const status = r.status as SubmissionStatus;
    const submittedAt = r.submitted_at as string | null;
    const responseAt = r.response_at as string | null;
    const offerAmount = r.offer_amount as number | null;
    const factorRate = r.factor_rate as number | null;
    const responseType = r.response_type as string | null;
    const isLive = !!submittedAt || !!responseAt || offerAmount != null || LIVE_SUBMISSION_STATUSES.includes(status);
    if (!isLive) continue;

    const lenderObj = r.lender as { company_name?: string; paper_types?: string[] } | null;
    const acc = byLender.get(lenderId) ?? {
      lenderName: lenderObj?.company_name ?? lenderById.get(lenderId)?.company_name ?? "Funder",
      paperType: (lenderObj?.paper_types && lenderObj.paper_types[0]) || null,
      sent: 0, replied: 0, offers: 0, accepted: 0, declines: 0,
      factorSum: 0, factorN: 0, offerToAskSum: 0, offerToAskN: 0, estCommission: 0,
      responseHrs: [], lastInteraction: null,
      declineReasons: new Map<string, number>(), requestedItems: new Set<string>(),
      deals: [], declinedRevenues: [], offeredRevenues: [],
    };

    const deal = r.deal_id ? dealById.get(r.deal_id as string) : undefined;
    const cust = deal?.customer_id ? custById.get(deal.customer_id) : undefined;
    const amountRequested = deal?.amount_requested != null ? Number(deal.amount_requested) : null;
    const monthlyRevenue = cust?.monthly_revenue != null ? Number(cust.monthly_revenue) : null;
    const isOffer = offerAmount != null || OFFER_SUBMISSION_STATUSES.includes(status);

    acc.sent += 1;
    totals.submissions += 1;
    if (responseAt) { acc.replied += 1; totals.replies += 1; }
    if (isOffer) { acc.offers += 1; totals.offers += 1; }
    if (status === "offer_accepted") {
      acc.accepted += 1; totals.accepted += 1;
      if (amountRequested != null) acc.estCommission += amountRequested * (COMMISSION_DEFAULTS.NEW_DEAL_POINTS / 100);
    }
    if (status === "declined") { acc.declines += 1; totals.declines += 1; }

    const parsed = (r.response_data as { parsed?: { decline_reason_category?: string | null; requested_items?: string[] | null; offer_terms?: unknown } } | null)?.parsed;
    const cat = parsed?.decline_reason_category;
    if (cat) {
      acc.declineReasons.set(cat, (acc.declineReasons.get(cat) ?? 0) + 1);
      declineReasonTotals[cat] = (declineReasonTotals[cat] ?? 0) + 1;
    }
    for (const item of (parsed?.requested_items ?? [])) if (item) acc.requestedItems.add(item);
    if (responseType === "stip_request") totals.stipRequests += 1;

    if (status === "declined" && monthlyRevenue != null) acc.declinedRevenues.push(monthlyRevenue);
    if (isOffer && monthlyRevenue != null) acc.offeredRevenues.push(monthlyRevenue);

    if (factorRate != null && factorRate > 0) { acc.factorSum += factorRate; acc.factorN += 1; }
    if (isOffer && offerAmount != null && amountRequested && amountRequested > 0) {
      acc.offerToAskSum += offerAmount / amountRequested; acc.offerToAskN += 1;
    }
    if (submittedAt && responseAt) {
      const hrs = (new Date(responseAt).getTime() - new Date(submittedAt).getTime()) / 3_600_000;
      if (Number.isFinite(hrs) && hrs >= 0) { acc.responseHrs.push(hrs); responseHrsAll.push(hrs); }
    }
    const lastTs = Math.max(
      submittedAt ? Date.parse(submittedAt) : 0,
      responseAt ? Date.parse(responseAt) : 0,
      r.updated_at ? Date.parse(r.updated_at as string) : 0,
    );
    if (lastTs > 0 && (acc.lastInteraction == null || lastTs > acc.lastInteraction)) acc.lastInteraction = lastTs;

    acc.deals.push({
      dealId: (r.deal_id as string) ?? "",
      dealNumber: deal?.deal_number ?? null,
      businessName: cust?.business_name ?? null,
      amountRequested,
      status,
      responseType,
    });
    byLender.set(lenderId, acc);
  }

  // Live event feed from activity_log (preserves stip→decline history that a
  // submission's current status would otherwise flatten).
  let trackedEmails = 0;
  let openedEmails = 0;
  for (const log of logs) {
    const subject = log.subject ?? "";
    const content = log.content ?? "";
    const dealNumber = dealById.get(log.entity_id)?.deal_number ?? null;

    if (subject.startsWith("ghl:funder-reply")) {
      const funderName = subject.split("—")[1]?.trim() || null;
      const lenderId = funderName ? lenderIdByName.get(funderName.toLowerCase()) ?? null : null;
      const kind = feedKindFromContent(content);
      feed.push({
        id: log.id, at: log.created_at, kind, funderName, lenderId,
        dealId: log.entity_id, dealNumber, detail: feedDetailFromContent(content),
      });
      if (lenderId) feedKeys.add(`${lenderId}|${kind}|${log.entity_id}`);
    }

    // Open tracking: outbound funder/merchant emails carry [emsg:…] and, once
    // opened, an [opened:ISO] marker. Count for open-rate + surface as events.
    const isFunderEmail = subject.startsWith("funder:email");
    const isMerchantEmail = subject.startsWith("merchant:email");
    if (isFunderEmail || isMerchantEmail) {
      if (content.includes("[emsg:")) trackedEmails += 1;
      const openMatch = content.match(/\[opened:([^\]]+)\]/);
      if (openMatch) {
        openedEmails += 1;
        const reMatch = content.match(/\[re:\s*([^\]]+)\]/);
        const funderName = isFunderEmail ? (reMatch?.[1]?.trim() ?? null) : null;
        const lenderId = funderName ? lenderIdByName.get(funderName.toLowerCase()) ?? null : null;
        feed.push({
          id: `${log.id}-open`, at: openMatch[1], kind: "open",
          funderName: isFunderEmail ? funderName : null, lenderId,
          dealId: log.entity_id, dealNumber,
          detail: isFunderEmail ? "opened your submission email" : "merchant opened your email",
          opener: isFunderEmail ? "funder" : "merchant",
        });
      }
    }
  }

  // Backfill feed with submission responses not already logged in activity_log.
  for (const r of subs) {
    const lenderId = r.lender_id as string;
    const responseAt = r.response_at as string | null;
    const responseType = r.response_type as string | null;
    if (!lenderId || !responseAt || !responseType) continue;
    const kind: FunderFeedKind = responseType === "stip_request" ? "stip_request"
      : responseType === "offer" ? "offer"
      : responseType === "decline" ? "decline"
      : responseType === "question" ? "question"
      : responseType === "acknowledgment" ? "acknowledgment" : "reply";
    const dealId = r.deal_id as string;
    if (feedKeys.has(`${lenderId}|${kind}|${dealId}`)) continue;
    feed.push({
      id: `sub-${r.id as string}`, at: responseAt, kind,
      funderName: (r.lender as { company_name?: string } | null)?.company_name ?? lenderById.get(lenderId)?.company_name ?? null,
      lenderId, dealId, dealNumber: dealById.get(dealId)?.deal_number ?? null,
      detail: (r.response_summary as string | null) ?? (r.decline_reason as string | null),
    });
  }

  feed.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const funders: FunderAnalyticsRow[] = [];
  for (const [lenderId, a] of byLender.entries()) {
    let topDeclineReason: string | null = null;
    let topN = 0;
    const declineReasonCounts: Record<string, number> = {};
    for (const [cat, n] of a.declineReasons.entries()) {
      declineReasonCounts[cat] = n;
      if (n > topN) { topN = n; topDeclineReason = cat; }
    }
    funders.push({
      lenderId,
      lenderName: a.lenderName,
      paperType: a.paperType,
      sent: a.sent,
      replied: a.replied,
      replyRate: a.sent > 0 ? (a.replied / a.sent) * 100 : null,
      medianResponseHrs: median(a.responseHrs),
      offers: a.offers,
      offerRate: a.sent > 0 ? (a.offers / a.sent) * 100 : null,
      accepted: a.accepted,
      declines: a.declines,
      topDeclineReason,
      declineReasonCounts,
      avgFactor: a.factorN > 0 ? a.factorSum / a.factorN : null,
      avgOfferToAsk: a.offerToAskN > 0 ? a.offerToAskSum / a.offerToAskN : null,
      estCommission: a.estCommission,
      commissionIsEstimate: true,
      lastInteraction: a.lastInteraction != null ? new Date(a.lastInteraction).toISOString() : null,
      requestedItems: [...a.requestedItems],
      deals: a.deals,
      declinedRevenues: a.declinedRevenues,
      offeredRevenues: a.offeredRevenues,
    });
  }
  funders.sort((x, y) =>
    (y.accepted - x.accepted) || (y.offers - x.offers) || (y.replied - x.replied) || (y.sent - x.sent));

  return {
    totals: {
      ...totals,
      avgFirstResponseHrs: responseHrsAll.length > 0 ? responseHrsAll.reduce((s, h) => s + h, 0) / responseHrsAll.length : null,
      openRate: trackedEmails > 0 ? (openedEmails / trackedEmails) * 100 : null,
      trackedEmails,
      openedEmails,
    },
    funders,
    feed,
    declineReasonTotals,
  };
}

export async function getDealStats(): Promise<{
  total: number;
  byStatus: Record<string, number>;
  totalPipeline: number;
  totalFunded: number;
  commissionInPlay: number;
  /** Deals with no owning closer — commission + closer analytics can't attribute these. */
  unassigned: number;
}> {
  const { data, error } = await supabase
    .from("deals")
    .select("status, amount_requested, amount_funded, is_renewal, assigned_closer_id");

  if (error) {
    console.error("Error fetching deal stats:", error);
    throw error;
  }

  const deals = data || [];
  const byStatus: Record<string, number> = {};
  let totalPipeline = 0;
  let totalFunded = 0;
  let commissionInPlay = 0;
  let unassigned = 0;

  for (const deal of deals) {
    byStatus[deal.status] = (byStatus[deal.status] || 0) + 1;
    if (!deal.assigned_closer_id) unassigned += 1;
    // OPEN means WORKABLE, and it must mean the same thing here as everywhere
    // else. This used to exclude only funded/declined/dead, so every parked deal
    // counted as live pipeline: on 2026-09-13 that was 133 nurtured merchants
    // carrying $8,740,000 — 45% of the headline "total pipeline" — plus the
    // funded book (renewal_eligible/servicing), whose dollars are already
    // counted in totalFunded. Meanwhile the FunnelBoard on this same page
    // filters nurture out, so the two numbers on one screen disagreed.
    // QUEUE_CLOSED_STATUSES is the canonical "not working pipeline" set shared
    // with My Day and the Calendar — use it, don't grow a fourth list.
    if (!QUEUE_CLOSED_STATUSES.includes(deal.status)) {
      totalPipeline += deal.amount_requested || 0;
      // Potential gross commission on this open application (amount × points).
      commissionInPlay += expectedCommissionInPlay(deal.amount_requested, !!deal.is_renewal);
    }
    if (deal.status === "funded") {
      totalFunded += deal.amount_funded || 0;
    }
  }

  return {
    total: deals.length,
    byStatus,
    totalPipeline,
    totalFunded,
    commissionInPlay,
    unassigned,
  };
}

/**
 * What actually happened when the closer worked this lead.
 *
 * A first touch is not a single event, it's an OUTCOME, and there are three:
 *
 *   attempted → we reached out and got nothing (no answer, or an email awaiting a
 *               reply). We were ON TIME regardless — a merchant who doesn't pick up
 *               does not make us slow.
 *   reached   → a real conversation happened. This is the one that counts as contact.
 *   callback  → "call me at 4pm." The single most common real-time outcome, and the
 *               one the app used to have no answer for: the deal now SNOOZES out of
 *               the urgent queue and resurfaces, at the top, when the time comes.
 *
 * TWO CLOCKS, deliberately kept apart:
 *   first_attempt_at → what speed-to-lead is judged on. Set by ANY outcome.
 *   contacted_at     → only set by `reached`. It is the contact-RATE metric, and if a
 *                      wall of no-answers stamped it, our contact rate would read 100%
 *                      while nobody had actually spoken to anyone.
 *
 * first_attempt_at is written once and never overwritten — the FIRST attempt is the
 * one the SLA is about. Every subsequent attempt still bumps last_attempt_at and the
 * counter.
 */
/**
 * The full disposition vocabulary, union of what the two old paths accepted.
 *
 *   attempted / no_answer / left_voicemail / bad_number → we tried, no conversation
 *   reached / not_interested                            → a conversation happened
 *   callback                                            → a conversation only if `spoke`
 *
 * `not_interested` COUNTS AS CONTACT. You only ever learn a merchant isn't
 * interested by speaking to them; the processor path always read it that way and
 * the setter path did not, so the same call counted differently depending on which
 * screen logged it.
 */
export type ContactOutcome =
  | "attempted"
  | "no_answer"
  | "left_voicemail"
  | "bad_number"
  | "reached"
  | "not_interested"
  | "callback";

export async function logContactAttempt(
  dealId: string,
  opts: {
    outcome: ContactOutcome;
    channel: "call" | "email" | "sms" | "other";
    /** Required for `callback` — when the merchant asked to be called. */
    callbackAt?: string | null;
    /** For `callback` only: did a conversation actually happen? "They answered and
     *  said call me later" is the single most common outcome on the floor, and it IS
     *  a contact — the merchant spoke to us. "Voicemail, scheduling a retry" is not.
     *  The picker asks; this carries the answer. */
    spoke?: boolean;
    /** Human disposition for the audit row ("No answer", "Left voicemail"). The
     *  `outcome` alone can't say it: "attempted" covers both. Defaults to a
     *  humanised outcome. Only used when channel === "call". */
    label?: string;
    /** What was said. Lands in the audit row's content. */
    note?: string | null;
  },
): Promise<void> {
  // ── A WRAPPER, NOT AN IMPLEMENTATION ───────────────────────────────────────
  // Everything below the RPC boundary — the attempt counter, contacted_at, the
  // new→contacted advance, the callback set/settle, the audit row — lives in
  // public.log_contact_attempt (migration 20260916c). It used to live here AND,
  // differently, in processor_log_contact, which is how a bug could be fixed on
  // one screen and survive on the other.
  //
  // Doing it server-side is not just tidiness. The old client-side version:
  //   · read contact_attempts and wrote back read+1, so two logs inside one
  //     round trip lost one;
  //   · wrote through the caller's RLS, and the closer UPDATE policies only
  //     cover a deal the closer OWNS — so a setter logging a call on an
  //     UNASSIGNED hot lead (most of the Hot Leads board) was rejected outright.
  // The SECURITY DEFINER function authorises on the money wall's SELECT rule
  // instead: own book + unassigned for a setter, any deal for ops/processors.
  const { data, error } = await supabase.rpc("log_contact_attempt", {
    p_deal_id: dealId,
    p_outcome: opts.outcome,
    p_channel: opts.channel,
    p_label: opts.label ?? null,
    p_note: opts.note ?? null,
    p_callback_at: opts.callbackAt ?? null,
    p_spoke: opts.spoke ?? false,
  });
  if (error) throw new Error(error.message);

  // Project the callback onto the closer's GHL calendar IMMEDIATELY (the 5-minute
  // sweep remains the reliability floor — this just closes the gap between "closer
  // sets a 1-hour callback" and "it appears on the calendar"). Fire-and-forget:
  // the calendar must never block or fail the callback itself. The server tells us
  // whether the promise actually moved, so a no-op log doesn't wake the sync.
  if ((data as { callback_touched?: boolean } | null)?.callback_touched) {
    supabase.functions.invoke("callback-calendar-sync", { body: { deal_id: dealId } }).catch(() => {});
  }
}

/**
 * Schedule (or reschedule) a call from the Calendar page — the scheduling-only
 * sibling of logContactAttempt's `callback` outcome. It touches NO contact
 * telemetry (scheduling a call is not a dial): just the promise itself.
 *
 *   callback_at      — the ET-entered instant (already converted to UTC ISO by
 *                      etDateTimeLocalToUtcIso at the input).
 *   callback_invite  — per-send, explicit, DEFAULT OFF. TRUE books the GHL
 *                      appointment on the merchant-invited calendar, which emails
 *                      the merchant a neutral confirmation + reminder.
 *
 * Overwrite protection lives in the DIALOG (it shows the existing time and makes
 * "Replace" explicit) — by the time this runs, the closer has already said yes.
 * Clearing a callback stays in the playbook; this function never nulls one.
 */
export async function scheduleCallback(
  dealId: string,
  callbackAtIso: string,
  opts: { invite?: boolean } = {},
): Promise<void> {
  await mustWrite(
    "schedule callback",
    supabase.from("deals").update({
      callback_at: callbackAtIso,
      callback_invite: opts.invite ?? false,
      // Scheduled by a person, deliberately — a commitment, not an inference.
      callback_source: "closer_promised",
    }).eq("id", dealId),
  );
  // Same instant-projection as logContactAttempt: fire-and-forget, never blocking.
  supabase.functions.invoke("callback-calendar-sync", { body: { deal_id: dealId } }).catch(() => {});
}

/**
 * Book a real APPOINTMENT with the merchant (the Playbook's "Book appointment").
 *
 * Not a callback, and deliberately not stored as one:
 *   • A callback is a soft promise the app settles for itself — logContactAttempt
 *     clears it the moment a rep logs an attempt after it came due, and a
 *     merchant_stated window auto-expires at the end of its Eastern day.
 *   • An appointment is a meeting the merchant AGREED to and was emailed an invite
 *     for. It stands until its time arrives or a human clears it. Its own columns
 *     are what make that immunity structural rather than a pile of exceptions.
 *
 * Projection (callback-calendar-sync): 30 minutes on the merchant-invited GHL
 * calendar with toNotify:true — the merchant gets GHL's confirmation + 60-minute
 * reminder — assigned to the person who booked it, resolved via
 * profiles.ghl_user_id. No GHL id for that person → the appointment still books,
 * just UNASSIGNED, with a soft warning in appointment_sync_error. The booking is
 * never allowed to fail over an assignment.
 *
 * @param apptAtIso  the ET-entered instant, already converted to UTC ISO by
 *                   etDateTimeLocalToUtcIso at the input.
 * @param ownerUserId the signed-in app user booking it (the setter).
 */
export async function scheduleAppointment(
  dealId: string,
  apptAtIso: string,
  opts: { ownerUserId?: string | null } = {},
): Promise<void> {
  await mustWrite(
    "schedule appointment",
    supabase.from("deals").update({
      appointment_at: apptAtIso,
      appointment_owner_user_id: opts.ownerUserId ?? null,
      // Booking a real time is the ONLY thing that answers a WAVV "Appointment
      // Set" disposition (which carries no time). Clearing the promise here is
      // what takes the deal off the Calendar's "book the time" alert list.
      appointment_promised_at: null,
    }).eq("id", dealId),
  );
  // Instant projection; the 5-min sweep stays the reliability floor. Never blocks.
  supabase.functions.invoke("callback-calendar-sync", { body: { deal_id: dealId } }).catch(() => {});
}

/**
 * Cancel a booked appointment. Nulling appointment_at is the whole instruction —
 * the sweep cancels the GHL event and forgets the id on its next pass over this
 * deal (invoked immediately below). The owner is cleared with it so a stale setter
 * can't be re-assigned to a future booking.
 *
 * appointment_promised_at is deliberately NOT re-raised: cancelling is a human
 * saying the meeting is off, not a setter promising one. Re-flagging would put
 * a "book the time" nag back on the Calendar that nobody asked for.
 */
export async function clearAppointment(dealId: string): Promise<void> {
  await mustWrite(
    "clear appointment",
    supabase.from("deals").update({
      appointment_at: null,
      appointment_owner_user_id: null,
    }).eq("id", dealId),
  );
  supabase.functions.invoke("callback-calendar-sync", { body: { deal_id: dealId } }).catch(() => {});
}
