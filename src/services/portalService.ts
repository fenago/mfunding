import supabase from "../supabase";

/**
 * Column-sanitized shape a merchant is allowed to see for their own deal.
 * NEVER add internal fields here (notes, ai_lender_recommendations, closer /
 * commission columns). All portal deal reads go through this service — portal
 * code must never `select("*")` from deals.
 */
export interface PortalDeal {
  id: string;
  deal_number: string | null;
  deal_type: string;
  status: string;
  amount_requested: number | null;
  amount_funded: number | null;
  created_at: string;
  // Stage timestamps (used for the stamped journey history + soft SLA timers)
  contacted_at: string | null;
  qualified_at: string | null;
  application_sent_at: string | null;
  docs_collected_at: string | null;
  bank_statements_at: string | null;
  submitted_at: string | null;
  offer_received_at: string | null;
  offer_presented_at: string | null;
  offer_accepted_at: string | null;
  funded_at: string | null;
  declined_at: string | null;
  nurture_at: string | null;
  /** SQL `date` — arrives as 'YYYY-MM-DD'. Treat as local end-of-day for
   *  countdowns (see utils/deadline.ts). */
  stips_promised_by: string | null;
  paydown_percentage: number | null;

  // ── Post-funding renewal fields (Wave 4) ──────────────────────────────────
  // All optional: they are returned by get_my_portal_deals() once the backend
  // ships them, and are simply undefined on the direct-select fallback (they are
  // intentionally NOT in PORTAL_DEAL_COLUMNS — the tracker degrades gracefully
  // to the paydown figure alone when they're missing). `estimated_paydown_pct`
  // is RPC-computed and never a raw column.
  //
  // PRECEDENCE: a staff-entered paydown_percentage always wins over the
  // estimate. Use displayedPaydown()/isPaydownEstimated() rather than reading
  // these directly, so the rule stays in one place.
  payback_amount?: number | null;
  remittance_amount?: number | null;
  remittance_frequency?: "daily" | "weekly" | null;
  first_remittance_date?: string | null;
  /** Staff-entered current balance; when present it's authoritative. */
  balance_override?: number | null;
  /** Freshness stamp for the paydown/balance figure ('YYYY-MM-DD' or ISO). */
  balance_as_of?: string | null;
  /** RPC convenience flag — true once the deal is renewal-eligible. */
  renewal_eligible?: boolean | null;
  /** RPC-computed estimate used only when paydown_percentage is null. */
  estimated_paydown_pct?: number | null;
  /** Server truth for whether the merchant has already expressed renewal
   *  interest — authoritative load state for the one-tap button. */
  renewal_interest_expressed?: boolean | null;
  /** Row freshness fallback for the "as of" stamp when balance_as_of is null.
   *  (Not returned by the RPC today; kept as a defensive fallback.) */
  updated_at?: string | null;
}

/** The paydown % the UI should display: a staff-entered value wins; otherwise
 *  the RPC estimate; otherwise null (show no figure). */
export function displayedPaydown(deal: PortalDeal): number | null {
  if (deal.paydown_percentage != null) return deal.paydown_percentage;
  if (deal.estimated_paydown_pct != null) return deal.estimated_paydown_pct;
  return null;
}

/** True when the displayed paydown is the estimate (no staff-entered value). */
export function isPaydownEstimated(deal: PortalDeal): boolean {
  return deal.paydown_percentage == null && deal.estimated_paydown_pct != null;
}

function isFunctionMissing(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // Postgres "undefined_function" is 42883; PostgREST also surfaces a
  // "Could not find the function ... in the schema cache" message (PGRST202)
  // when the RPC hasn't been deployed yet.
  return (
    error.code === "42883" ||
    error.code === "PGRST202" ||
    /could not find the function|function .* does not exist/i.test(error.message || "")
  );
}

function isTableMissing(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // Postgres "undefined_table" is 42P01; PostgREST returns PGRST205 with a
  // "Could not find the table ... in the schema cache" message when the table
  // hasn't been created yet (backend building in parallel).
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /could not find the table|relation .* does not exist/i.test(error.message || "")
  );
}

// ── Merchant identity (get_my_customer) ──────────────────────────────────────
// customers RLS no longer grants merchants a row-level SELECT (that leaked every
// column: commission_earned, funded_by_lender_id, notes, temperature, ...). The
// ONLY merchant path to their own customer row is this SECURITY DEFINER RPC,
// which projects a portal-safe identity/contact subset. Never `from('customers')`
// in merchant context.

export interface PortalCustomer {
  id: string;
  first_name: string | null;
  last_name: string | null;
  business_name: string | null;
  email: string | null;
  phone: string | null;
  address_city: string | null;
  address_state: string | null;
}

/**
 * The signed-in merchant's own customer row, column-sanitized. Returns null when
 * the caller has no linked customer, or (graceful degradation) if the RPC isn't
 * deployed yet — callers treat null as "no customer context yet".
 */
export async function getMyCustomer(): Promise<PortalCustomer | null> {
  const { data, error } = await supabase.rpc("get_my_customer");

  if (error) {
    if (isFunctionMissing(error)) return null;
    throw new Error(error.message || "Failed to load your account details.");
  }
  const row = (Array.isArray(data) ? data[0] : data) as PortalCustomer | undefined;
  return row ?? null;
}

/**
 * Fetch the signed-in merchant's own deals, column-sanitized.
 *
 * Uses the SECURITY DEFINER RPC `get_my_portal_deals()` (auth.uid()-scoped,
 * returns only safe columns). This is the ONLY merchant path to deals: the
 * merchant row-level SELECT policy on deals was dropped (raw selects leaked
 * internal columns), so a direct `from('deals')` returns zero rows for a
 * merchant. If the RPC somehow isn't deployed, degrade to empty rather than
 * attempting a now-blocked direct read.
 */
export async function getMyPortalDeals(): Promise<PortalDeal[]> {
  const { data, error } = await supabase.rpc("get_my_portal_deals");

  if (!error) {
    return (data ?? []) as PortalDeal[];
  }

  if (isFunctionMissing(error)) {
    // RPC not deployed and no direct fallback exists (RLS-blocked) — degrade
    // to empty so the portal never breaks.
    return [];
  }

  // A real error (network, auth) — surface it rather than masking.
  throw new Error(error.message || "Failed to load your funding requests.");
}

// ── Document checklist (deal_doc_requests) ───────────────────────────────────
// A closer/VA (or a funder-stip request) creates rows the merchant must satisfy.
// Merchants SELECT their own rows via RLS; they mark an upload through the
// SECURITY DEFINER RPC `mark_doc_request_uploaded`.

export type DocRequestStatus =
  | "requested"
  | "uploaded"
  | "under_review"
  | "approved"
  | "rejected";

export interface DocRequest {
  id: string;
  deal_id: string;
  customer_id: string;
  doc_type: string;
  label: string;
  status: DocRequestStatus;
  rejection_reason: string | null;
  due_at: string | null;
  requested_by: string | null;
  document_id: string | null;
  created_at: string;
  /** Required items are urgent; optional items are encouraged but never gate. */
  required: boolean;
}

const DOC_REQUEST_COLUMNS =
  "id, deal_id, customer_id, doc_type, label, status, rejection_reason, due_at, " +
  "requested_by, document_id, created_at, required";

/** A merchant's own document requests (across their deals), oldest first.
 *  Returns [] cleanly if the table isn't deployed yet (backend in parallel). */
export async function getMyDocRequests(customerId: string): Promise<DocRequest[]> {
  const { data, error } = await supabase
    .from("deal_doc_requests")
    .select(DOC_REQUEST_COLUMNS)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: true });

  if (error) {
    if (isTableMissing(error)) return [];
    throw new Error(error.message || "Failed to load your document checklist.");
  }
  return (data ?? []) as unknown as DocRequest[];
}

/** Flip a request to 'uploaded' and link the stored document. No-op (non-fatal)
 *  if the RPC isn't deployed yet — the file still saved to customer_documents,
 *  the checklist status just won't advance until the RPC lands. */
export async function markDocRequestUploaded(
  requestId: string,
  documentId: string,
): Promise<void> {
  const { error } = await supabase.rpc("mark_doc_request_uploaded", {
    p_request_id: requestId,
    p_document_id: documentId,
  });
  if (error && !isFunctionMissing(error)) {
    throw new Error(error.message || "Couldn't mark this document as received.");
  }
}

/** Fire-and-forget: tell the backend a merchant uploaded a document so it can
 *  log the activity and re-run underwriting for bank statements. NEVER throws —
 *  a failure here must not block the merchant's upload. */
export async function notifyMerchantDocUploaded(documentId: string): Promise<void> {
  try {
    const { error } = await supabase.functions.invoke("merchant-doc-uploaded", {
      body: { document_id: documentId },
    });
    if (error) console.warn("[merchant-doc-uploaded] notify failed (non-blocking):", error.message);
  } catch (e) {
    console.warn("[merchant-doc-uploaded] notify threw (non-blocking):", e);
  }
}

// ── Plaid bank connection (plaid_items) ──────────────────────────────────────
// A merchant connects their bank (verify business revenue) in ~60s via Plaid.
// The merchant SELECTs their OWN plaid_items via RLS; the row is written
// server-side by the plaid-exchange edge function (no access token ever touches
// the client). We surface the connection STATUS so the portal can say "Bank
// connected — <institution>" instead of nagging for statements.

export type PlaidItemStatus = "active" | "error" | "revoked" | "pending";

export interface PlaidAccount {
  name?: string | null;
  mask?: string | null;
  subtype?: string | null;
  type?: string | null;
}

export interface PlaidItem {
  id: string;
  customer_id: string | null;
  deal_id: string | null;
  item_id: string;
  institution_name: string | null;
  environment: string | null;
  status: PlaidItemStatus;
  error_code: string | null;
  error_message: string | null;
  accounts: PlaidAccount[] | null;
  last_pull_at: string | null;
  transactions_count: number | null;
  statements_count: number | null;
  /** Where the last pull landed on statement PDFs (see 20261206e migration):
   *  filed | none_returned | unsupported | error | disabled; null = never recorded. */
  statements_status: PlaidStatementsStatus | null;
  statements_note: string | null;
  created_at: string;
}

export type PlaidStatementsStatus = "filed" | "none_returned" | "unsupported" | "error" | "disabled";

const PLAID_ITEM_COLUMNS =
  "id, customer_id, deal_id, item_id, institution_name, environment, status, " +
  "error_code, error_message, accounts, last_pull_at, transactions_count, " +
  "statements_count, statements_status, statements_note, created_at";

/** The merchant's most relevant bank connection: an ACTIVE one wins (that's the
 *  "you're connected" state); otherwise the newest row (so an errored/revoked
 *  link can prompt a reconnect). Returns null when nothing is connected, or
 *  cleanly if the table isn't deployed yet (backend in parallel). */
export async function getMyPlaidItem(customerId: string): Promise<PlaidItem | null> {
  const { data, error } = await supabase
    .from("plaid_items")
    .select(PLAID_ITEM_COLUMNS)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false });

  if (error) {
    if (isTableMissing(error)) return null;
    throw new Error(error.message || "Failed to load your bank connection.");
  }
  const rows = (data ?? []) as unknown as PlaidItem[];
  return rows.find((r) => r.status === "active") ?? rows[0] ?? null;
}

/** Staff view of a DEAL's bank connection. Prefer a link attached to THIS deal;
 *  fall back to one on the customer (a merchant may have linked before the deal
 *  existed). Active wins, else newest. This is the single source every admin
 *  bank affordance reads — DealBankPanel, the Playbooks context-bar chip, the
 *  Docs-back line — so they can never disagree about "is the bank connected?". */
export async function getDealPlaidItem(
  dealId: string,
  customerId: string | null,
): Promise<PlaidItem | null> {
  let rows: PlaidItem[] = [];
  const byDeal = await supabase
    .from("plaid_items")
    .select(PLAID_ITEM_COLUMNS)
    .eq("deal_id", dealId)
    .order("created_at", { ascending: false });
  if (byDeal.error) {
    if (isTableMissing(byDeal.error)) return null;
  } else if (byDeal.data) {
    rows = byDeal.data as unknown as PlaidItem[];
  }

  if (rows.length === 0 && customerId) {
    const byCust = await supabase
      .from("plaid_items")
      .select(PLAID_ITEM_COLUMNS)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false });
    if (!byCust.error && byCust.data) rows = byCust.data as unknown as PlaidItem[];
  }
  return rows.find((r) => r.status === "active") ?? rows[0] ?? null;
}

// ── Anonymized funder submissions (get_my_deal_submissions) ───────────────────
// Merchant-safe view of where their file stands with funding partners. Partner
// identities are anonymized server-side ("Funding Partner A"...). Offer fields
// are null unless an offer has actually been presented.

export type SubmissionBucket =
  | "submitted"
  | "reviewing"
  | "offer"
  | "declined"
  | "withdrawn";

export interface DealSubmissionView {
  /** Opaque handle for offer actions (accept/decline). Always returned by
   *  get_my_deal_submissions in the confirmed contract. */
  submission_id: string;
  partner_label: string;
  status_bucket: SubmissionBucket;
  submitted_at: string | null;
  offer_amount: number | null;
  offer_payback: number | null;
  offer_term: number | null;
  offer_payment: number | null;
  offer_frequency: string | null;
  offer_expires_at: string | null;
}

/** Anonymized submission rows for one of the merchant's deals. Returns []
 *  cleanly if the RPC isn't deployed yet. */
export async function getMyDealSubmissions(dealId: string): Promise<DealSubmissionView[]> {
  const { data, error } = await supabase.rpc("get_my_deal_submissions", {
    p_deal_id: dealId,
  });

  if (error) {
    if (isFunctionMissing(error)) return [];
    throw new Error(error.message || "Failed to load your submission status.");
  }
  return (data ?? []) as DealSubmissionView[];
}

// ── Offer response (respond_to_offer) ────────────────────────────────────────
// The merchant accepts or declines a specific funder offer. The RPC is
// auth-scoped and validates the submission is theirs, still at offer stage, and
// not expired. We surface friendly errors; graceful-degrade if not deployed yet.

export type OfferResponse = "accept" | "decline";

export class OfferActionError extends Error {}

/** Accept or decline an offer by its submission handle. Resolves on success;
 *  throws OfferActionError with a merchant-safe message on a real failure. */
export async function respondToOffer(
  submissionId: string,
  response: OfferResponse,
): Promise<void> {
  const { error } = await supabase.rpc("respond_to_offer", {
    p_submission_id: submissionId,
    p_response: response,
  });

  if (!error) return;

  if (isFunctionMissing(error)) {
    throw new OfferActionError(
      "We couldn't record that just yet — please reach out to your funding specialist and they'll take care of it.",
    );
  }
  // Backend raises a specific message for expired / not-yours / wrong-stage.
  throw new OfferActionError(
    error.message || "Something went wrong recording your choice. Please try again.",
  );
}

// ── Documents to e-sign (merchant_documents) ─────────────────────────────────
// A server-merged, frozen agreement the merchant reviews and signs. The merchant
// SELECTs their own rows via RLS; signing goes through sign_merchant_document.

export type MerchantDocStatus = "draft" | "sent" | "signed" | "void";

export interface MerchantDocument {
  id: string;
  deal_id: string | null;
  /** Human template/agreement name shown to the merchant. */
  name: string;
  /** Frozen, server-merged document body — plain TEXT. Render preformatted;
   *  never as raw HTML. */
  merged_content: string;
  content_sha256: string | null;
  status: MerchantDocStatus;
  sent_at: string | null;
  signed_at: string | null;
}

const MERCHANT_DOC_COLUMNS =
  "id, deal_id, name, status, sent_at, signed_at, merged_content, content_sha256";

/** All of the signed-in merchant's documents (own rows via RLS), newest first.
 *  Returns [] cleanly if the table isn't deployed yet (backend in parallel). */
export async function getMyMerchantDocuments(): Promise<MerchantDocument[]> {
  const { data, error } = await supabase
    .from("merchant_documents")
    .select(MERCHANT_DOC_COLUMNS)
    .order("created_at", { ascending: false });

  if (error) {
    if (isTableMissing(error)) return [];
    throw new Error(error.message || "Failed to load your documents.");
  }
  return (data ?? []) as unknown as MerchantDocument[];
}

/** A single document by id (own row via RLS). null if missing / not deployed. */
export async function getMerchantDocument(documentId: string): Promise<MerchantDocument | null> {
  const { data, error } = await supabase
    .from("merchant_documents")
    .select(MERCHANT_DOC_COLUMNS)
    .eq("id", documentId)
    .maybeSingle();

  if (error) {
    if (isTableMissing(error)) return null;
    throw new Error(error.message || "Failed to load this document.");
  }
  return (data as unknown as MerchantDocument) ?? null;
}

// ── GHL Documents & Contracts (the real e-sign docs) ─────────────────────────
// The email path sends per-recipient GHL signing links (MCA 04 fillable / 04B
// pre-filled). The portal surfaces the SAME links via the ghl-docs-status edge
// function, which resolves the merchant's own GHL contact server-side from
// auth.uid() — the client passes no contact id. `url` is a per-recipient viewer
// link (bearer token); open it in a new tab, never store or log it.

export interface GhlDocument {
  name: string;
  /** GHL doc status: 'draft' | 'sent' | 'viewed' | 'completed'. */
  status: string;
  /** Recipient has completed (signed) this document. */
  signed: boolean;
  updatedAt: string | null;
  isExpired: boolean;
  /** Per-recipient viewer/signing URL, or null if none is available yet. */
  url: string | null;
}

/**
 * The result of asking for the merchant's e-sign documents — DOCUMENTS PLUS
 * WHETHER WE ACTUALLY MANAGED TO LOOK.
 *
 * ⚠️ THIS IS THE WHOLE POINT OF THE TYPE. The old version of this function
 * returned a bare `GhlDocument[]` and turned every failure into `[]`. The portal
 * then told the MERCHANT "No documents are waiting for your signature right now"
 * — a confident negative fact, said to the one person who cannot check it, on the
 * strength of a read that never happened. When they then don't sign, the deal
 * reads internally as UNSIGNED, so an outage we never disclosed becomes the
 * merchant's fault. That is the July–September shape where 44 merchants with a
 * working login were shown an empty page, two stuck at application_sent for two
 * months.
 *
 * The edge function has always distinguished these cases (`documents_error`,
 * `identity_readable`, `identity_partial`) and its own comment says a caller that
 * cannot tell them apart "will say 'nothing sent yet' about a merchant who
 * signed". The client threw every one of those fields away. It doesn't now.
 */
export interface GhlDocsResult {
  documents: GhlDocument[];
  /**
   * TRUE only when the read genuinely succeeded: we established whose documents
   * to look for AND the document crawl completed. When false, an empty
   * `documents` means WE DON'T KNOW — never "nothing was sent".
   */
  readable: boolean;
  /**
   * TRUE when we searched only part of the merchant's contact set. The documents
   * listed are real; their ABSENCE proves nothing. Not theoretical: one live
   * merchant's eight documents all sit on his SECOND contact, so a single-contact
   * read reports him as having nothing.
   */
  partial: boolean;
  /** Server's plain-language scope note. DIAGNOSTIC — never rendered raw. */
  note: string | null;
  /** What went wrong, when something did. DIAGNOSTIC — never rendered raw. */
  error: string | null;
  /** How many GHL contacts this merchant is known by (>1 = CRM duplicates). */
  contactCount: number;
}

/** The honest empty: nothing found AND nothing established. */
function unreadableDocs(error: string): GhlDocsResult {
  return { documents: [], readable: false, partial: false, note: null, error, contactCount: 0 };
}

/** The signed-in merchant's real GHL e-sign documents, plus whether the read
 *  could be trusted. Resolves the contact server-side. Never throws and never
 *  blocks the portal — but a failure comes back as `readable: false`, NOT as an
 *  empty list that reads like an answer. */
export async function getMyGhlDocuments(): Promise<GhlDocsResult> {
  try {
    const { data, error } = await supabase.functions.invoke("ghl-docs-status", { body: {} });
    if (error) {
      console.warn("[ghl-docs-status] load failed:", error.message);
      return unreadableDocs(error.message || "the document service did not respond");
    }
    if (!data || data.ok !== true) {
      // A body without ok:true is a failure wearing a 200. Treat it as one.
      const why = (data?.error as string | undefined) ?? "the document service returned no result";
      console.warn("[ghl-docs-status] not ok:", why);
      return unreadableDocs(why);
    }

    const documents = ((data.documents ?? []) as GhlDocument[]).filter((d) => !!d && !!d.name);
    // READABLE means BOTH halves worked: we knew whose documents to look for,
    // and the crawl for them completed. Either half failing makes the list's
    // emptiness meaningless.
    const identityReadable = data.identity_readable === true;
    const documentsError = (data.documents_error as string | null) ?? null;
    const readable = identityReadable && !documentsError;

    if (!readable) {
      console.warn(
        "[ghl-docs-status] unreadable:",
        documentsError ?? (data.identity_error as string | undefined) ?? "identity not established",
      );
    }

    return {
      documents,
      readable,
      partial: data.identity_partial === true,
      note: (data.identity_note as string | null) ?? null,
      error: documentsError ?? ((data.identity_error as string | null) ?? null),
      contactCount: (data.merchant_contact_count as number | undefined) ?? 0,
    };
  } catch (e) {
    console.warn("[ghl-docs-status] threw:", e);
    return unreadableDocs(e instanceof Error ? e.message : "the document service could not be reached");
  }
}

export interface BlankApplicationResult {
  ok: boolean;
  url?: string | null;
  message?: string;
  /** "application_link" = the URL is the merchant's own application page, not a new blank document. */
  kind?: "application_link";
}

/** Ask the backend to send a fresh BLANK fillable application to the merchant's
 *  own contact (server-resolved). Rate-limited server-side. Returns a per-recipient
 *  viewer URL on success; a friendly message otherwise. Never throws. */
export async function requestBlankApplication(): Promise<BlankApplicationResult> {
  try {
    const { data, error } = await supabase.functions.invoke("request-blank-application", { body: {} });
    if (error) {
      return { ok: false, message: "We couldn't send a fresh application right now — please try again in a minute." };
    }
    return (data ?? { ok: false }) as BlankApplicationResult;
  } catch {
    return { ok: false, message: "Something went wrong — please try again." };
  }
}

export class SignDocumentError extends Error {}

/** Apply the merchant's typed-name electronic signature to a document via the
 *  `sign-merchant-document` edge function (which writes the ledger row, IP/UA,
 *  storage artifact, and the customer_documents copy server-side). Resolves on
 *  success; throws a retryable SignDocumentError on failure. */
export async function signMerchantDocument(
  documentId: string,
  typedLegalName: string,
  consent: boolean,
): Promise<void> {
  type SignResult = { ok?: boolean; message?: string } | null;
  let data: SignResult = null;
  let error: { message?: string } | null = null;
  try {
    const res = await supabase.functions.invoke("sign-merchant-document", {
      body: {
        document_id: documentId,
        typed_legal_name: typedLegalName,
        consent,
      },
    });
    data = res.data as SignResult;
    error = res.error;
  } catch (e) {
    throw new SignDocumentError(
      e instanceof Error ? e.message : "We couldn't record your signature. Please try again.",
    );
  }

  if (error) {
    throw new SignDocumentError(
      error.message || "We couldn't record your signature. Please try again.",
    );
  }
  if (data && data.ok === false) {
    throw new SignDocumentError(
      data.message || "We couldn't record your signature. Please try again.",
    );
  }
}

// ── Renewal interest (express_renewal_interest) ──────────────────────────────
// One-tap "I'm interested in additional capital" on the post-funding tracker.
// The RPC is idempotent and auth-scoped; it returns whether interest was already
// on file so the UI can show the acknowledged state without guessing.

export interface RenewalInterestResult {
  ok: boolean;
  already_expressed: boolean;
}

export class RenewalInterestError extends Error {}

/** Register the merchant's interest in additional capital for a funded deal.
 *  Resolves with { ok, already_expressed }; throws RenewalInterestError with a
 *  merchant-safe message if the RPC isn't deployed yet or a real error occurs. */
export async function expressRenewalInterest(
  dealId: string,
): Promise<RenewalInterestResult> {
  const { data, error } = await supabase.rpc("express_renewal_interest", {
    p_deal_id: dealId,
  });

  if (!error) {
    const row = (Array.isArray(data) ? data[0] : data) as
      | { ok?: boolean; already_expressed?: boolean }
      | null;
    return {
      ok: row?.ok ?? true,
      already_expressed: row?.already_expressed ?? false,
    };
  }

  if (isFunctionMissing(error)) {
    throw new RenewalInterestError(
      "We couldn't record that just yet — please reach out to your funding specialist and they'll take care of it.",
    );
  }
  throw new RenewalInterestError(
    error.message || "Something went wrong. Please try again in a moment.",
  );
}

// ── Portal inbox: notifications + two-way messaging (messages table) ──────────
// The merchant reads their own inbox (to_user_id = auth.uid()) via RLS, and can
// compose/reply. Recipient resolution for a merchant send is server-side via the
// `send_message_to_advisor` RPC (routes to the deal's assigned closer, with a
// super-admin fallback, and writes the staff-visible activity_log marker). When
// that RPC isn't deployed yet, sending surfaces a friendly fallback rather than
// attempting an insert the merchant can't satisfy (to_user_id is NOT NULL and
// the closer's id isn't merchant-visible).

export interface PortalMessage {
  id: string;
  from_user_id: string;
  to_user_id: string;
  subject: string | null;
  body: string;
  status: "unread" | "read" | "archived";
  read_at: string | null;
  related_customer_id: string | null;
  created_at: string;
  /** Optional system-notification metadata — selected defensively. The confirmed
   *  messages schema does NOT include these columns yet; when absent the inbox
   *  falls back to a subject/body keyword heuristic (see the inbox page). If the
   *  backend adds them later, they light up automatically. */
  kind?: string | null;
  action_path?: string | null;
}

const PORTAL_MESSAGE_COLUMNS =
  "id, from_user_id, to_user_id, subject, body, status, read_at, " +
  "related_customer_id, created_at";

/** The signed-in merchant's inbox (own rows via RLS), newest first. Optional
 *  notification columns (kind, action_path) are selected when present and
 *  silently omitted otherwise so this keeps working before the backend adds
 *  them. */
export async function getMyMessages(userId: string): Promise<PortalMessage[]> {
  // Try the richer select first (includes notification metadata); fall back to
  // the base columns if those columns don't exist yet.
  const rich = await supabase
    .from("messages")
    .select(`${PORTAL_MESSAGE_COLUMNS}, kind, action_path`)
    .eq("to_user_id", userId)
    .order("created_at", { ascending: false });

  if (!rich.error) return (rich.data ?? []) as unknown as PortalMessage[];

  const base = await supabase
    .from("messages")
    .select(PORTAL_MESSAGE_COLUMNS)
    .eq("to_user_id", userId)
    .order("created_at", { ascending: false });

  if (base.error) {
    throw new Error(base.error.message || "Failed to load your messages.");
  }
  return (base.data ?? []) as unknown as PortalMessage[];
}

/** The merchant's full two-way conversation: messages they RECEIVED
 *  (to_user_id) AND messages they SENT (from_user_id), newest first. Powers the
 *  inbox thread (the bell + unread stay received-only via getMyMessages). Merchant
 *  RLS permits reading own send/receive; if the sent-side read is blocked, we
 *  degrade gracefully to received-only so the inbox never breaks. */
export async function getMyConversation(userId: string): Promise<PortalMessage[]> {
  const orFilter = `from_user_id.eq.${userId},to_user_id.eq.${userId}`;

  // Prefer the richer select (notification metadata); fall back to base columns
  // if kind/action_path don't exist yet; then to received-only if the sent-side
  // read isn't permitted.
  const rich = await supabase
    .from("messages")
    .select(`${PORTAL_MESSAGE_COLUMNS}, kind, action_path`)
    .or(orFilter)
    .order("created_at", { ascending: false });
  if (!rich.error) return (rich.data ?? []) as unknown as PortalMessage[];

  const base = await supabase
    .from("messages")
    .select(PORTAL_MESSAGE_COLUMNS)
    .or(orFilter)
    .order("created_at", { ascending: false });
  if (!base.error) return (base.data ?? []) as unknown as PortalMessage[];

  // Sent-side read blocked (or another error) — fall back to received-only.
  return getMyMessages(userId);
}

export class SendMessageError extends Error {}

/** Send a message from the merchant to their funding specialist. The RPC
 *  resolves the recipient server-side (the deal's assigned closer, with a
 *  super-admin fallback) and writes a staff-visible activity_log marker, so the
 *  merchant never needs — and never sees — the closer's identity. `dealId` is
 *  required: it's how the recipient is resolved and how the message is tied to a
 *  funding request. Throws SendMessageError with a friendly message when the RPC
 *  isn't deployed yet. */
export async function sendMessageToAdvisor(params: {
  dealId: string;
  body: string;
  subject?: string | null;
}): Promise<void> {
  const { error } = await supabase.rpc("send_message_to_advisor", {
    p_deal_id: params.dealId,
    p_subject: params.subject ?? null,
    p_body: params.body,
  });

  if (!error) return;

  if (isFunctionMissing(error)) {
    throw new SendMessageError(
      "Messaging is being set up — for anything urgent, please reach out to your funding specialist directly and they'll jump right on it.",
    );
  }
  throw new SendMessageError(
    error.message || "We couldn't send that just now. Please try again.",
  );
}

/** Internal deal statuses that mean the file has reached (or passed) funder
 *  submission — the point at which the submissions card is meaningful. Covers
 *  both the MCA and VCF pipelines. */
export const SUBMITTED_OR_PAST_STATUSES = new Set<string>([
  "submitted_to_funder",
  "offer_received",
  "offer_presented",
  "offer_accepted",
  "funded",
  "renewal_eligible",
  "submitted_to_vcf",
  "restructure_executed",
  "servicing",
]);
