// application-fields — the SINGLE SOURCE OF TRUTH for the MFunding merchant
// funding-application → GHL doc-merge machinery, shared by:
//   · push-application-to-ghl   (values sourced from Supabase: mca_applications / lead_qual / customers)
//   · ghl-send-application       (values sourced from the GHL CONTACT itself — the HotProspector setter's typed values)
//
// Both functions MUST import the field-id map and the doc-verification helpers from
// here so they can NEVER drift. A forked copy of `F` is how a merchant ends up
// signing a contract full of raw {{merge tags}} (see the 2026-07-13 incident writeup
// in push-application-to-ghl/index.ts). Do not re-declare any of this per-function.
//
// Compliance: MCA = purchase of future receivables, NOT a loan. This module only
// transports data into GHL merge fields; it makes no product claims.

import { modeUnreadableMessage, readApplicationSendMode } from "./applicationSendMode.ts";
import {
  ghlFetch, getContact, listCustomFields, updateContactCustomFields,
  addContactTags, lastEmailFailure, bounceMessage,
} from "./ghl.ts";
import type { GhlConfig, GhlCustomField } from "./ghl.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireBankLinkOnContact, bankLinkTrailNote } from "./bankLink.ts";
import { fieldsHash, findLiveCopy, resendExistingDocument, recordResend, recordMint, fmtShortDate } from "./applicationDocs.ts";

// ── GHL workflow ids (MFunding location t7NmVR4WCy927j4Zon4b) ─────────────────
// These are WORKFLOW ids (UUIDs), the enrollment mechanism. NOTE: the 04B DOCUMENT
// TEMPLATE id is a separate 24-hex Mongo id (6a4e84d34bbf13c4cb87ae44) — you enroll
// into the WORKFLOW (afc21762…), which then mints the "04B MCA PREFILL" template.
export const MCA_04_WORKFLOW_ID = "076bee21-5667-4cdf-83ae-caf50bea44e2";  // SELF-FILL (fillable app)
export const MCA_04B_WORKFLOW_ID = "afc21762-6879-4de1-89a2-82cc77479bfa"; // PREFILL (04B MCA PREFILL)
export const MCA_04C_WORKFLOW_ID = "cdc8dbfa-aa89-4cc3-8d8b-7f1968ecf155"; // PARTIAL (04C)
// 2026-12-06 (owner-approved): the two new prefill templates, each sent by its own
// enrollment-only clone of MCA 04B (same disclosure + upload-link steps, no trigger).
//   · MCA V2  (template 6b15a3e953552ef295973387) — advance language; replaces 04B as
//     the default prefill for advance deals.
//   · Loan V1 (template 6b15a76a5356805ceb4a366b) — lending language; term, line of
//     credit, equipment, SBA, asset-backed.
// 04B and its workflow stay in place (not deleted) — the setter one-press path
// (sendPrefilledApplication below) still sends it.
export const MCA_V2_WORKFLOW_ID = "d95c0cd1-06e3-4977-ad52-40512f38c788";  // MCA V2 PREFILL
export const LOAN_V1_WORKFLOW_ID = "1958a48a-fa6a-4b17-bded-b471b2c6127f"; // LOAN V1 PREFILL
export const MCA_V2_TEMPLATE = "MCA V2";
export const LOAN_V1_TEMPLATE = "Loan V1";
/** Every enrollment-only document workflow. A send on one path un-enrolls the rest. */
export const ALL_DOC_WORKFLOW_IDS = [
  "076bee21-5667-4cdf-83ae-caf50bea44e2", // MCA 04
  "afc21762-6879-4de1-89a2-82cc77479bfa", // MCA 04B
  "cdc8dbfa-aa89-4cc3-8d8b-7f1968ecf155", // MCA 04C
  MCA_V2_WORKFLOW_ID,
  LOAN_V1_WORKFLOW_ID,
] as const;

// ── Which prefill document a deal gets ───────────────────────────────────────
export type DocLane = "advance" | "loan";
/** mca_applications.product_requested / deals.products_interested values that are LOANS. */
export const LOAN_PRODUCTS = new Set(["term_loan", "line_of_credit", "equipment_financing", "sba_loan", "asset_backed"]);
export const LANE_TEMPLATE: Record<DocLane, { name: string; workflowId: string; re: RegExp }> = {
  advance: { name: MCA_V2_TEMPLATE, workflowId: MCA_V2_WORKFLOW_ID, re: /^\s*MCA\s*V2\b/i },
  loan: { name: LOAN_V1_TEMPLATE, workflowId: LOAN_V1_WORKFLOW_ID, re: /^\s*Loan\s*V1\b/i },
};

/**
 * Pick the prefill document from the PRODUCT — never a silent guess.
 *  · an explicit lane from the send UI wins;
 *  · an application whose product_requested is a loan product → loan (that value is
 *    only ever set by a human choosing it; the column defaults to 'mca');
 *  · product_requested = 'mca' is ALSO the column default, so it cannot tell "chose
 *    an advance" from "never chose". If the deal carries any loan product, the send
 *    is ambiguous → the caller must ask the user (lane_required).
 *  · otherwise → advance.
 * VCF / debt relief never reaches this function (it has its own intake).
 */
export function resolveDocLane(
  explicit: unknown,
  productRequested: unknown,
  productsInterested: unknown,
): { lane: DocLane; reason: string } | { lane: null; reason: string } {
  if (explicit === "advance" || explicit === "loan") return { lane: explicit, reason: "chosen in the send UI" };
  const pr = String(productRequested ?? "mca").trim() || "mca";
  if (LOAN_PRODUCTS.has(pr)) return { lane: "loan", reason: `application product: ${pr}` };
  const interested = Array.isArray(productsInterested) ? productsInterested.map(String) : [];
  const loanOnDeal = interested.filter((p) => LOAN_PRODUCTS.has(p));
  if (loanOnDeal.length > 0) {
    return {
      lane: null,
      reason: `the application says MCA (the default) but the deal also carries ${loanOnDeal.join(", ")}`,
    };
  }
  return { lane: "advance", reason: `application product: ${pr}` };
}

/** The refusal `laneForProduct` returns. `reason` is the code the caller answers with; `detail` says why, in plain words. */
export type LaneRefusal = { ok: false; reason: "lane_required"; detail: string };

/**
 * The universal-application lane rule: the lane comes from a product a person
 * CONFIRMED — and from nothing else.
 *
 * `resolveDocLane` above (the legacy send path — leave it alone) treats 'mca' as an
 * advance unless the deal hints otherwise. But 'mca' is also the column DEFAULT, so
 * it cannot tell "chose an advance" from "never chose". The universal application
 * stamps mca_applications.product_confirmed_at when a person picks the product, and
 * this function refuses without it:
 *   · product_confirmed_at null / blank / not a date → refusal
 *   · 'mca'                                           → advance
 *   · term_loan, line_of_credit, equipment_financing,
 *     sba_loan, asset_backed                          → loan
 *   · anything else (null, '', a value we do not know) → refusal
 * It NEVER defaults to advance: a credit product printed on advance wording (or the
 * reverse) is the wrong contract in front of a merchant.
 */
export function laneForProduct(
  productRequested: unknown,
  productConfirmedAt: unknown,
): { ok: true; lane: DocLane } | LaneRefusal {
  const confirmed = productConfirmedAt instanceof Date
    ? !Number.isNaN(productConfirmedAt.getTime())
    : typeof productConfirmedAt === "string" && productConfirmedAt.trim() !== "" && !Number.isNaN(Date.parse(productConfirmedAt));
  if (!confirmed) {
    return { ok: false, reason: "lane_required", detail: "The product has not been confirmed on this application (product_confirmed_at is empty)." };
  }
  const pr = typeof productRequested === "string" ? productRequested.trim() : "";
  if (pr === "mca") return { ok: true, lane: "advance" };
  if (LOAN_PRODUCTS.has(pr)) return { ok: true, lane: "loan" };
  return {
    ok: false,
    reason: "lane_required",
    detail: pr === "" ? "The application has no product on it." : `The application's product (“${pr}”) is not one we have a document for.`,
  };
}

export const PREFILL_TAG = "app-prefilled";
export const PARTIAL_TAG = "app-partial";

// ── Post-send verification (the safety net) ──────────────────────────────────
export const DOC_PREFILL = /04B\s*MCA\s*PREFILL/i;
export const DOC_PARTIAL = /04C\s*MCA\s*PARTIAL/i;
export const DOC_SELF_FILL = /MCA[\s_-]*Merchant[\s_-]*Funding[\s_-]*Application/i;
// Rides along on BOTH paths, so it can never settle WHICH application went out.
export const DOC_COMPANION = /broker\s*compensation\s*disclosure/i;

export type Verification = "confirmed" | "unconfirmed" | "wrong_template";
export type SendMode = "prefill" | "blank" | "partial";
export type GhlDoc = {
  _id?: string;
  name?: string;
  createdAt?: string;
  updatedAt?: string;
  recipients?: Array<{ id?: string; email?: string }>;
  links?: Array<{ recipientId?: string; referenceId?: string }>;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const EXPECTED_DOC: Record<SendMode, RegExp> = {
  prefill: DOC_PREFILL,
  blank: DOC_SELF_FILL,
  partial: DOC_PARTIAL,
};

// The per-recipient viewer/signing link for THIS contact on a document record.
export function signingUrlFor(doc: GhlDoc, contactId: string): string | null {
  const myLink = (doc.links ?? []).find((l) => l.recipientId === contactId);
  const referenceId = myLink?.referenceId;
  return referenceId ? `https://link.vibereach.io/documents/v1/${referenceId}?locale=en-US` : null;
}

// GHL's API intermittently fails single enrollment calls; retry with backoff.
export async function enrollWithRetry(cfg: GhlConfig, contactId: string, workflowId: string) {
  let wf = await ghlFetch(cfg, "POST", `/contacts/${contactId}/workflow/${workflowId}`, {});
  for (const delay of [1200, 2500]) {
    if (wf.ok) break;
    console.warn(`[app-fields] enrollment failed (${wf.status}) — retrying in ${delay}ms`, wf.error?.slice(0, 300));
    await sleep(delay);
    wf = await ghlFetch(cfg, "POST", `/contacts/${contactId}/workflow/${workflowId}`, {});
  }
  return wf;
}

/**
 * Ask GHL what it ACTUALLY created for this contact, and confirm it is the template
 * asked for. Enrollment is async; poll with backoff. Not-appeared-yet = "unconfirmed"
 * (honest, not alarming). Wrong template = fail loud. `sinceMs` scopes to THIS send.
 */
export async function verifyDocumentSent(
  cfg: GhlConfig,
  contactId: string,
  email: string,
  mode: SendMode,
  sinceMs: number,
  /**
   * The RECIPIENT'S NAME, which turns this from a windowed read into a targeted
   * one. Optional only because a contact can lack a name; pass it whenever you
   * have it, which is almost always.
   */
  recipientName?: string | null,
  /** Overrides EXPECTED_DOC[mode] — the prefill path now sends MCA V2 or Loan V1. */
  expectedOverride?: RegExp,
): Promise<{ verification: Verification; template: string | null; signingUrl: string | null; documentId?: string | null; createdAt?: string | null }> {
  const expected = expectedOverride ?? EXPECTED_DOC[mode];
  const wantEmail = email.trim().toLowerCase();

  // ── WHY `query=` AND NOT `limit=20` ──────────────────────────────────────
  // This used to read the twenty newest documents LOCATION-WIDE and hope the one
  // it just triggered was among them. Two problems, and the second is the bad one:
  //
  //   1. Under load, 20 documents can be created between the send and the poll,
  //      and the one we are verifying falls out of the window.
  //   2. It depends on GHL returning documents newest-first, which is an
  //      UNDOCUMENTED DEFAULT. Probed live 2026-09-18: /proposals/document REJECTS
  //      sortBy and sort outright ("property sortBy should not exist"), so there
  //      is no way to ask for that order — we were relying on a behaviour we
  //      cannot request and are not promised. If it ever flipped to oldest-first,
  //      limit=20 would return the twenty OLDEST documents and EVERY send would
  //      report "unconfirmed" — a silent, total failure of send verification.
  //
  // `query` is the only targeted filter this endpoint has (contactId, recipientId
  // and documentId are all rejected). Probed live: it matches the recipient's NAME
  // and the document name, but NOT their email. Selectivity measured the same day:
  // query=Derian → 2 documents, query=Badia → 8, against 284 location-wide and 69
  // for the template name alone. One call, no window, no ordering assumption.
  //
  // The query is fuzzy, so the contactId/email + sinceMs filter below still does
  // the deciding — the query narrows what we fetch, it never decides what counts.
  const q = (recipientName ?? "").trim();
  const filter = q ? `&query=${encodeURIComponent(q)}` : "";

  const deadline = Date.now() + 15_000;
  let delay = 1_500;

  for (;;) {
    await sleep(delay);

    const res = await ghlFetch<{ documents?: GhlDoc[] }>(
      cfg,
      "GET",
      // No name → the old windowed read, which is a DEGRADED path: it can miss a
      // document under load and it rests on the unrequestable ordering above. Its
      // failure mode is "unconfirmed", which is honest, so it stays rather than
      // blocking a send — but pass a name.
      `/proposals/document?locationId=${cfg.locationId}&limit=21${filter}`,
    );
    if (!q) {
      console.warn("[verifyDocumentSent] no recipient name — falling back to the windowed read");
    }

    if (res.ok) {
      const mine = (res.data?.documents ?? []).filter((d) => {
        const ts = Date.parse(d.createdAt ?? d.updatedAt ?? "");
        if (!Number.isFinite(ts) || ts < sinceMs) return false;
        return (d.recipients ?? []).some(
          (r) => r.id === contactId || (r.email ?? "").trim().toLowerCase() === wantEmail,
        );
      });

      const apps = mine.filter((d) => !DOC_COMPANION.test(d.name ?? ""));

      const right = apps.find((d) => expected.test(d.name ?? ""));
      if (right) return { verification: "confirmed", template: right.name ?? null, signingUrl: signingUrlFor(right, contactId), documentId: right._id ?? null, createdAt: right.createdAt ?? null };

      const wrong = apps[0];
      if (wrong) return { verification: "wrong_template", template: wrong.name ?? null, signingUrl: null };
    }

    if (Date.now() >= deadline) return { verification: "unconfirmed", template: null, signingUrl: null };
    delay = Math.min(Math.round(delay * 1.6), 4_000);
  }
}

// The fields the 04B PREFILL template merges that ONLY a filled-in application can
// supply. GHL renders an EMPTY custom field as its literal "{{tag}}", so any one of
// these left blank prints as raw garbage on a document a merchant signs. Mirrors
// REQUIRED_KEYS in MerchantApplicationModal.
export const REQUIRED_FOR_PREFILL: Array<[string, string]> = [
  ["business_legal_name", "Business legal name"], ["business_type", "Entity type"],
  ["ein", "EIN"], ["business_start_date", "Business start date"], ["industry", "Industry"],
  ["business_phone", "Business phone"], ["business_email", "Business email"],
  ["business_address", "Business street address"], ["business_city", "Business city"],
  ["business_state", "Business state"], ["business_zip", "Business ZIP"],
  ["owner_first_name", "Owner first name"], ["owner_last_name", "Owner last name"],
  ["owner_title", "Owner title"], ["owner_ownership_pct", "Ownership %"],
  ["owner_dob", "Owner date of birth"],
  ["owner_email", "Owner email"],
  ["owner_phone", "Owner cell phone"], ["owner_home_address", "Owner home address"],
  ["owner_home_city", "Owner home city"], ["owner_home_state", "Owner home state"],
  ["owner_home_zip", "Owner home ZIP"],
  ["bank_name", "Bank name"], ["bank_routing_number", "Bank routing number"],
  ["bank_account_number", "Bank account number"],
  ["amount_requested", "Amount requested"], ["use_of_funds", "Use of funds"],
  ["monthly_revenue", "Average monthly revenue"],
];

// ── Field-ID map (MFunding location t7NmVR4WCy927j4Zon4b) ─────────────────────
// The document merges from these contact custom fields. Where a field has a "(Doc)"
// TEXT variant, THAT is the document's merge source — so we populate the (Doc)
// variant AND the plain typed field (numeric/monetary) when both exist.
export const F = {
  business_name: "uUpbL8PP2iGbGKkof7jX",        // Business Name (TEXT)
  dba: "kXEd1I68aUSpn9hrJBos",                    // DBA (Doing Business As) (TEXT)
  business_entity: "bg2F006hXRWpFBC0UcJQ",        // Business Entity (SINGLE_OPTIONS)
  ein: "xkJOmrJcV70Rb9stoQjL",                    // Federal Tax ID (EIN) (TEXT)
  date_established_text: "in2QGmSAMsUE8vgsdov7",  // Date Business Established (TEXT, doc)
  business_established_date: "yuu47NYYgNcoaVPNSPZf", // Business Established Date (DATE)
  business_phone: "OmXNC2kiyQNS1L2pYVpH",         // Business Phone (TEXT)
  business_email: "snE5zda8bij8nbIQEyv5",         // Business Email (TEXT)
  business_address: "PA7kUj7o5s87dsh4JrVQ",       // Business Address (TEXT)
  business_city_state_zip: "IM1VGEoADF6VvGpe8sH8", // Business City State ZIP (TEXT)
  industry_doc: "8u3WNvasTBqqpZg7v2aq",           // Industry (Doc) (TEXT)

  owner_full_name: "3QhArEyCuFSSfeYNZJ1L",        // Owner Full Name (TEXT)
  owner_title: "H43TGhc3iqkGUduq5oE6",            // Owner Title / Position (TEXT)
  ownership_pct_doc: "IoHyRiDTZuJC5cTwEyYF",      // Ownership Percent (Doc) (TEXT)
  ownership_pct_num: "OuX7uj6pZe8EEtNJj63c",      // Ownership % (NUMERICAL)
  ssn: "MYu4ceeAuebFuhrVLYAj",                    // Social Security Number (TEXT)
  owner_dob: "hKPmMa4rtVYSWRMZlAeb",              // Owner Date of Birth (TEXT)
  dl_number: "nWLHi7I8qQhTujVBjNRO",              // Driver's License Number (TEXT)
  owner_email: "ZZtXaRTB7mK5u8BgqHTC",            // Owner Email (TEXT)
  owner_cell_phone: "E0xwdkSiZyYZxL1rrCH1",       // Owner Cell Phone (TEXT)
  owner_home_address: "I1s7NPQrMKbZjIHDpIZf",     // Owner Home Address (TEXT)
  owner_city_state_zip: "qUlRkDnSWBrCtsEh2CX1",   // Owner City State ZIP (TEXT)

  business_website: "OBGCHWdcOdl2mSNlDJqb",       // Business Website (TEXT)
  owner_home_phone: "GjrEktqueuhPjQvatDjm",       // Owner Home Phone (TEXT)
  bank_account_type: "gxdgf6Dcs4aoeZGIvdfW",      // Bank Account Type (SINGLE_OPTIONS: Checking | Savings)
  bank_name: "FvxB7vdMuoaZagKSilez",              // Bank Name (TEXT)
  bank_routing: "8ozLoigFG8RC3Ce50JJL",           // Bank Routing Number (TEXT)
  bank_account: "XSHgbnsVQ9Mfs2V393X8",           // Bank Account Number (TEXT)
  bank_holder: "BCnfWTd40q3lt29d5LYZ",            // Bank Account Holder Name (TEXT)

  amount_requested_doc: "TC3PwzFysAhEnBtYGZa1",   // Amount Requested (Doc) (TEXT)
  funding_amount_requested: "neO6CR6lZOxQ02E37ktx", // Funding Amount Requested (MONETORY)
  use_of_funds_doc: "UYyM3aewFc7CLXdaC5po",       // Use of Funds (Doc) (TEXT)
  avg_monthly_revenue_doc: "KVkNckRzVT1GHtg8zzwc", // Avg Monthly Revenue (Doc) (TEXT)
  avg_monthly_revenue_num: "XM1zs3a1LuiZcv9IEYlb", // Avg Monthly Revenue ($) (MONETORY)
  active_mca_positions: "iqp4xxbM71Qkpn8xTQrK",   // Active MCA Positions (NUMERICAL)
  total_outstanding_mca_balance: "ChoLJU0EuLh22zHkVfO2", // Total Outstanding MCA Balance (MONETORY)

  annual_gross_revenue_doc: "q7bLalmdbBVkpFWf97Ik", // Annual Gross Revenue (Doc) (TEXT)
  annual_gross_revenue_num: "E4q0GUonhOKtzyNBIhy6", // Annual Gross Revenue (MONETORY)
  avg_monthly_deposits_doc: "rn1Is6Bg5yn4cM3QKi9Z", // Avg Monthly Deposits (Doc) (TEXT)
  avg_monthly_deposits_num: "41DkL0Wz3kvuxXuJts7B", // Average Monthly Deposits (MONETORY)
  number_of_employees_doc: "Elu4SI1XCNuqFupQhYJA", // Number of Employees (Doc) (TEXT)
  number_of_employees_num: "hR4DxjGNp2uSRpw8LH30", // Number of Employees (NUMERICAL)
  bankruptcy_history_radio: "m0szKaJ6b238TmB5sxS6", // Bankruptcy History (RADIO)
  bankruptcy_details: "IxvevRxrPbgboHA5AMJo",       // Bankruptcy Details (TEXT)
  tax_liens_radio: "BZATgeXZTImXxCm2yPyb",          // Tax Liens or Judgments (RADIO: No | Yes)
  tax_lien_details: "aGs110pozxr3o8ICU2In",         // Tax Lien Details (TEXT)

  // 04B also merges these TYPED fields (not their Doc twins). years_with_bank is
  // SINGLE_OPTIONS but GHL stores "N/A" there verbatim (probed 2026-12-06). The two
  // MONETORY ones COERCE "N/A" to 0 (probed same day), so they are never N/A-filled:
  // a "$0 revenue" line on a signed application is a false statement.
  years_with_bank: "RbA3gnNzXlUSiX519L2b",          // Years With Bank (SINGLE_OPTIONS)

  // ── MCA V2 / Loan V1 (2026-12-06). All TEXT / LARGE_TEXT, so "N/A" is safe. ──
  additional_owner_name: "yxFdAg1stMAC9da3Fc1b",
  additional_owner_title: "ChnR5UAZLwgnWFMbap6J",
  additional_owner_ownership_pct_doc: "ZfLwlKJ7SowTcphhwONs",
  additional_owner_dob: "auEwfz5D4HXmyswb8KZB",
  additional_owner_cell_phone: "tZSLiehZkKX9yBWQXVzy",
  additional_owner_email: "94lyZlpN6LeTp3v3GTsF",
  additional_owner_home_address: "BL7cXywfstn2LFiytUc4",
  business_debt_schedule_doc: "Py5MQ546EenckqVJKesc", // LARGE_TEXT
  product_requested_doc: "3lX3dmTTI5bKWsYRSKbm",
  net_income_annual_doc: "tYkAOZDmFHbFV5ZkK8eQ",
  premises_doc: "ibes87bvnBVOnoDOQLXH",
  credit_score_doc: "nHQWBz1eUpf4SzRHUYsl",
  prior_defaults_doc: "JDqP1RumSGBBRTInJfFE",
  real_estate_owned_doc: "8utXzSDuzkZI0RdmeioM",
  collateral_description_doc: "psglQLopuqkEV9tnce4s", // LARGE_TEXT
  equipment_doc: "jcZU57aBjR2aT4pcz1KX",               // LARGE_TEXT
  sba_eligibility_doc: "aGQGonaDonBoyCJVeiFo",
} as const;

const PRODUCT_LABEL: Record<string, string> = {
  mca: "Merchant cash advance",
  term_loan: "Term loan",
  line_of_credit: "Line of credit",
  equipment_financing: "Equipment financing",
  sba_loan: "SBA loan",
  asset_backed: "Asset-backed loan",
};

/**
 * The MCA V2 / Loan V1 merge fields that come from the credit half of the ONE
 * application (mca_applications credit columns, migration 20261206b-d). Every one
 * is N/A-proofed: an empty custom field prints its raw {{tag}} on the document.
 * The ADDITIONAL OWNER'S SSN is never pushed — the signer types it on the document.
 */
/**
 * Fields the application does NOT own canonically — GHL-side flows (setters, the
 * dialer, older imports) may already hold a real value there. An "N/A" placeholder
 * must never overwrite that; it only fills a BLANK so no raw {{tag}} prints.
 */
export const NA_GAP_FILL_ONLY = new Set<string>([
  F.years_with_bank, F.bank_account_type,
  F.additional_owner_name, F.additional_owner_title, F.additional_owner_ownership_pct_doc,
  F.additional_owner_dob, F.additional_owner_cell_phone, F.additional_owner_email,
  F.additional_owner_home_address,
]);

/** Drop N/A placeholders for NA_GAP_FILL_ONLY fields the contact already holds a value in. */
export async function dropNaOverRealValues<T extends { id: string; value: unknown }>(
  cfg: GhlConfig, contactId: string, fields: T[],
): Promise<T[]> {
  const risky = fields.filter((f) => NA_GAP_FILL_ONLY.has(f.id) && f.value === "N/A");
  if (risky.length === 0) return fields;
  const got = await ghlFetch<{ contact: Record<string, unknown> }>(cfg, "GET", `/contacts/${contactId}`);
  // Unreadable contact → we cannot tell blank from filled. Keep the placeholders out
  // (a raw tag beats clobbering a real value we could not see).
  if (!got.ok || !got.data?.contact) return fields.filter((f) => !risky.includes(f));
  const cf = contactFieldMap(got.data.contact.customFields);
  return fields.filter((f) => {
    if (!risky.includes(f)) return true;
    const cur = (cf.get(f.id) ?? "").trim();
    return cur === "" || cur === "N/A";
  });
}

export function buildCreditDocFields(app: Record<string, unknown>, lane: DocLane): Array<{ id: string; value: string }> {
  const out: Array<{ id: string; value: string }> = [];
  const put = (id: string, v: string) => out.push({ id, value: v.trim() === "" ? "N/A" : v.trim() });
  const money2 = (v: unknown) => money(v);
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(obj).filter(Boolean) as Record<string, unknown>[] : []);
  const yn = (v: unknown) => (v === true ? "Yes" : v === false ? "No" : "");

  const pr = s(app.product_requested) || "mca";
  put(F.product_requested_doc, lane === "advance" ? "Merchant cash advance" : (PRODUCT_LABEL[pr] ?? pr));

  // Additional owner — the FIRST one listed (the documents carry one block).
  const o = arr(app.additional_owners)[0] ?? {};
  put(F.additional_owner_name, [s(o.first), s(o.last)].filter(Boolean).join(" "));
  put(F.additional_owner_title, s(o.title));
  put(F.additional_owner_ownership_pct_doc, s(o.ownership_pct) ? `${s(o.ownership_pct)}%` : "");
  put(F.additional_owner_dob, s(o.dob));
  put(F.additional_owner_cell_phone, s(o.cell));
  put(F.additional_owner_email, s(o.email));
  put(F.additional_owner_home_address, [s(o.home_address), joinCsz(o.home_city, o.home_state, o.home_zip)].filter(Boolean).join(", "));

  // Debt schedule — one line per creditor.
  const debts = arr(app.debt_schedule).map((d) => {
    const bits = [
      s(d.creditor) || "Unnamed creditor",
      s(d.type),
      money2(d.balance) ? `balance $${money2(d.balance)}` : "",
      money2(d.payment) ? `payment $${money2(d.payment)}${s(d.frequency) ? ` ${s(d.frequency)}` : ""}` : "",
    ].filter(Boolean);
    return bits.join(", ");
  });
  put(F.business_debt_schedule_doc, debts.join("; "));

  put(F.net_income_annual_doc, money2(app.net_income_annual));
  const prem = s(app.premises_ownership);
  const premBits = [
    prem === "own" ? "Own" : prem === "rent" ? "Lease" : prem,
    money2(app.monthly_rent_or_mortgage) ? `$${money2(app.monthly_rent_or_mortgage)}/month` : "",
    s(app.landlord_name) ? `landlord: ${s(app.landlord_name)}` : "",
  ].filter(Boolean);
  put(F.premises_doc, premBits.join("; "));
  put(F.credit_score_doc, s(app.credit_score_self_reported));
  const pd = yn(app.prior_defaults);
  put(F.prior_defaults_doc, pd === "Yes" && s(app.prior_defaults_details) ? `Yes: ${s(app.prior_defaults_details)}` : pd);
  const reo: Record<string, string> = { none: "None", residential: "Residential", commercial: "Commercial", both: "Residential and commercial" };
  put(F.real_estate_owned_doc, reo[s(app.real_estate_owned)] ?? s(app.real_estate_owned));
  put(F.collateral_description_doc, pr === "asset_backed" ? s(app.collateral_description) : "");
  const eq = obj(app.equipment);
  put(F.equipment_doc, pr === "equipment_financing" && eq
    ? [s(eq.description), s(eq.vendor) ? `vendor: ${s(eq.vendor)}` : "", money2(eq.cost) ? `cost $${money2(eq.cost)}` : "", s(eq.new_or_used)].filter(Boolean).join(", ")
    : "");
  const cit = yn(app.owner_us_citizen);
  put(F.sba_eligibility_doc, pr === "sba_loan" && cit ? `Owner U.S. citizen: ${cit}` : "");
  return out;
}

// ── Shared value helpers ──────────────────────────────────────────────────────
export const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
export const joinCsz = (city: unknown, state: unknown, zip: unknown) =>
  [s(city), [s(state), s(zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");

// No dollar sign: the doc templates print their own literal "$" next to the tag, so
// pushing "$42,000" rendered "$$42,000". The template owns the currency symbol; we
// own the number. Commas kept for readability. Blank/zero → "".
export const money = (v: unknown): string => {
  const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n.toLocaleString("en-US") : "";
};

// A GHL DATE custom field comes back as an ISO string or epoch ms. Render it US-style
// for a merchant-facing document; fall back to the raw string if unparseable.
export const usDate = (v: unknown): string => {
  const raw = s(v);
  if (!raw) return "";
  const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
  if (!Number.isFinite(ms)) return raw;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return raw;
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}/${d.getUTCFullYear()}`;
};

// ── The application row → GHL custom fields ──────────────────────────────────
// Moved VERBATIM from push-application-to-ghl/index.ts (2026-12-29) so the legacy
// send path and the universal-application path share one builder. Its output is
// pinned byte-for-byte by applicationFields.test.ts against a golden captured from
// the pre-move code (scripts/capture-buildfields-golden.ts). Change it and that
// test goes red — which is the point: this is what prints on a signed document.
type App = Record<string, unknown>;

/** Build the [{id, value}] custom-field array from the application row. Only
 * non-empty values are included, so a partial (draft) doesn't blank GHL fields. */
export function buildFields(app: App, lane?: DocLane): Array<{ id: string; value: string | number }> {
  const out: Array<{ id: string; value: string | number }> = [];
  const push = (id: string, value: string | number | "") => {
    if (value === "" || value === null || value === undefined) return;
    out.push({ id, value });
  };

  const ownerName = [s(app.owner_first_name), s(app.owner_last_name)].filter(Boolean).join(" ");

  // Business
  push(F.business_name, s(app.business_legal_name));
  push(F.business_website, s(app.business_website));
  push(F.dba, s(app.business_dba));
  push(F.business_entity, s(app.business_type));
  push(F.ein, s(app.ein));
  push(F.date_established_text, s(app.business_start_date));
  push(F.business_established_date, s(app.business_start_date));
  push(F.business_phone, s(app.business_phone));
  push(F.business_email, s(app.business_email));
  push(F.business_address, s(app.business_address));
  push(F.business_city_state_zip, joinCsz(app.business_city, app.business_state, app.business_zip));
  push(F.industry_doc, s(app.industry));

  // Owner / guarantor
  push(F.owner_full_name, ownerName);
  push(F.owner_title, s(app.owner_title));
  push(F.ownership_pct_doc, s(app.owner_ownership_pct));
  if (s(app.owner_ownership_pct)) push(F.ownership_pct_num, Number(app.owner_ownership_pct));
  push(F.ssn, s(app.owner_ssn));
  push(F.owner_dob, s(app.owner_dob));
  push(F.dl_number, s(app.owner_dl_number));
  push(F.owner_email, s(app.owner_email));
  push(F.owner_cell_phone, s(app.owner_phone));
  // HOME PHONE = CELL PHONE, always (owner's call). Nobody has a home phone, the 04B
  // template prints the line anyway, and a blank merge tag is a raw {{tag}} on a signed
  // contract. Mirroring the cell keeps the line truthful without another form field.
  push(F.owner_home_phone, s(app.owner_phone));
  push(F.owner_home_address, s(app.owner_home_address));
  push(F.owner_city_state_zip, joinCsz(app.owner_home_city, app.owner_home_state, app.owner_home_zip));

  // Banking (account holder defaults to the owner's name)
  push(F.bank_name, s(app.bank_name));
  const acct = s(app.bank_account_type);
  if (acct === "Checking" || acct === "Savings") push(F.bank_account_type, acct);
  push(F.bank_routing, s(app.bank_routing_number));
  push(F.bank_account, s(app.bank_account_number));
  push(F.bank_holder, ownerName);

  // Funding request
  push(F.amount_requested_doc, s(app.amount_requested));
  if (s(app.amount_requested)) push(F.funding_amount_requested, Number(app.amount_requested));
  push(F.use_of_funds_doc, s(app.use_of_funds));
  push(F.avg_monthly_revenue_doc, s(app.monthly_revenue));
  if (s(app.monthly_revenue)) push(F.avg_monthly_revenue_num, Number(app.monthly_revenue));
  if (s(app.existing_positions)) push(F.active_mca_positions, Number(app.existing_positions));
  if (s(app.existing_balance)) push(F.total_outstanding_mca_balance, Number(app.existing_balance));

  // Business financials
  push(F.annual_gross_revenue_doc, s(app.annual_gross_revenue));
  if (s(app.annual_gross_revenue)) push(F.annual_gross_revenue_num, Number(app.annual_gross_revenue));
  push(F.avg_monthly_deposits_doc, s(app.average_monthly_deposits));
  if (s(app.average_monthly_deposits)) push(F.avg_monthly_deposits_num, Number(app.average_monthly_deposits));
  push(F.number_of_employees_doc, s(app.number_of_employees));
  if (s(app.number_of_employees)) push(F.number_of_employees_num, Number(app.number_of_employees));

  // Derogatory disclosures. RADIOs get ONLY exact valid option values.
  //  · Tax Liens or Judgments: options are exactly "No" / "Yes" → map the boolean.
  //  · Bankruptcy History: "Yes" is split into "Yes - discharged" / "Yes - active"
  //    (unknown from a single bool), so only a definite false → "No" is safe; a
  //    true is conveyed via the Bankruptcy Details TEXT field instead.
  if (typeof app.has_tax_liens === "boolean") {
    push(F.tax_liens_radio, app.has_tax_liens ? "Yes" : "No");
  }
  push(F.tax_lien_details, s(app.tax_lien_details));
  if (app.has_bankruptcy === false) push(F.bankruptcy_history_radio, "No");
  push(F.bankruptcy_details, s(app.bankruptcy_details));

  // ── RAW-TAG PROOFING for the OPTIONAL fields. ──
  // Every field above is skipped when empty ("a draft doesn't blank GHL fields") — but
  // on the 04B document those fields are MERGE TAGS, and GHL prints an empty custom
  // field as its literal {{tag}} on the signed contract. Required fields are gated
  // before send; the OPTIONAL ones (DBA, SSN, DL#, the financials block) can be
  // legitimately skipped by a closer and used to ship raw template syntax.
  //
  // So: any optional TEXT doc-field still absent here gets an explicit "N/A", and the
  // numeric position fields get 0. "DBA: N/A" on a signed application is a true
  // statement; "DBA: {{contact.dba_doing_business_as}}" is a defect.
  const orNA = (id: string, value: string | number = "N/A") => {
    if (!out.some((f) => f.id === id)) out.push({ id, value });
  };
  orNA(F.dba);
  orNA(F.business_website);
  orNA(F.ssn);                       // optional by the owner's call — warned, never gated
  orNA(F.dl_number);                 // optional — the merchant uploads a photo of it anyway
  orNA(F.annual_gross_revenue_doc);
  orNA(F.avg_monthly_deposits_doc);
  orNA(F.number_of_employees_doc);
  orNA(F.bankruptcy_details, "None");
  orNA(F.tax_lien_details, "None");
  orNA(F.active_mca_positions, 0);          // NUMERICAL — must be a number, not "N/A"
  orNA(F.total_outstanding_mca_balance, 0); // MONETORY — same
  // 04B merges {{contact.years_with_bank}}, which nothing ever filled. SINGLE_OPTIONS,
  // but GHL stores "N/A" verbatim (probed 2026-12-06). 04B's other two never-filled
  // tags (average_monthly_deposits, annual_gross_revenue) are MONETORY: GHL coerces
  // "N/A" to 0 there, so they are filled only from real values above — never a fake 0.
  orNA(F.years_with_bank);
  // Bank account type (SINGLE_OPTIONS, merged by MCA V2 / Loan V1) is optional on
  // the form; unset it printed a raw tag. "N/A" is stored verbatim like years_with_bank.
  if (!(s(app.bank_account_type) === "Checking" || s(app.bank_account_type) === "Savings")) orNA(F.bank_account_type);

  // MCA V2 / Loan V1 (2026-12-06): the credit half of the application, N/A-proofed.
  if (lane) for (const f of buildCreditDocFields(app, lane)) orNA(f.id, f.value);

  return out;
}

// ── Reading values off a GHL contact ──────────────────────────────────────────

/** A GHL contact's customFields entry. `value` may be a string, number, array
 * (MULTIPLE_OPTIONS) or object (FILE_UPLOAD — irrelevant here). */
export interface GhlContactCustomField { id: string; value?: unknown }

/** Coerce a contact custom-field value into a trimmed string (joins option arrays). */
export function cfString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((v) => s(v)).filter(Boolean).join(", ");
  if (typeof value === "object") return ""; // file-upload / structured — not a merge scalar
  return s(value);
}

/** id → string value map built from a GHL contact's customFields array. */
export function contactFieldMap(customFields: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of (Array.isArray(customFields) ? customFields : []) as GhlContactCustomField[]) {
    if (f && typeof f.id === "string") out.set(f.id, cfString(f.value));
  }
  return out;
}

/** Standard (non-custom) contact fields we fall back to for combined values. */
export interface ContactStd {
  firstName?: unknown;
  lastName?: unknown;
  companyName?: unknown;
  email?: unknown;
  phone?: unknown;
  address1?: unknown;
  city?: unknown;
  state?: unknown;
  postalCode?: unknown;
}

// REQUIRED 04B doc-merge fields, by the F-map key that carries them, with a label.
// A blank here would print a raw {{tag}} on a signed contract, so the caller blocks
// the send and reports these as missing_fields. Mirrors REQUIRED_FOR_PREFILL /
// MerchantApplicationModal REQUIRED_KEYS, expressed as the doc fields 04B merges.
export const REQUIRED_04B_DOC: Array<[keyof typeof F, string]> = [
  ["business_name", "Business name"],
  ["business_entity", "Entity type"],
  ["ein", "EIN"],
  ["date_established_text", "Business established date"],
  ["industry_doc", "Industry"],
  ["business_phone", "Business phone"],
  ["business_email", "Business email"],
  ["business_address", "Business street address"],
  ["business_city_state_zip", "Business city / state / ZIP"],
  ["owner_full_name", "Owner full name"],
  ["owner_title", "Owner title"],
  ["ownership_pct_doc", "Ownership %"],
  ["owner_dob", "Owner date of birth"],
  ["owner_email", "Owner email"],
  ["owner_cell_phone", "Owner cell phone"],
  ["owner_home_address", "Owner home address"],
  ["owner_city_state_zip", "Owner city / state / ZIP"],
  ["bank_name", "Bank name"],
  ["bank_routing", "Bank routing number"],
  ["bank_account", "Bank account number"],
  ["amount_requested_doc", "Amount requested"],
  ["use_of_funds_doc", "Use of funds"],
  ["avg_monthly_revenue_doc", "Average monthly revenue"],
];

export interface ContactBuildResult {
  /** [{id,value}] to PUT onto the contact (both twins populated + optionals orNA'd). */
  fields: Array<{ id: string; value: string | number }>;
  /** REQUIRED 04B doc fields still blank after normalization (raw-tag hazards). */
  missing: string[];
}

/**
 * Build the 04B merge-field array from a GHL CONTACT (the HotProspector setter's
 * freshly-typed values), NOT from Supabase. This is the whole reason ghl-send-
 * application exists: a fresh HP lead may have no mca_applications row.
 *
 * `cf` is the id→value map from the contact's customFields; `std` are its standard
 * fields (for combined/fallback values); `industryOptId`/`useOfFundsOptId` are the
 * runtime-resolved ids of the SINGLE/MULTIPLE_OPTIONS "Industry" / "Use of Funds"
 * fields the setter picks from (these two source ids are NOT in the F map — only
 * their "(Doc)" TEXT twins are — so the caller resolves them by name and passes them
 * in; if unresolved, we still accept a value the setter typed straight into the Doc
 * twin).
 *
 * Every doc field 04B merges is either given a real value or, for OPTIONAL fields,
 * orNA-proofed so nothing ever prints as a raw {{tag}}. REQUIRED fields left blank
 * are NOT defaulted — they are returned in `missing` so the caller can refuse to send.
 */
export function buildFieldsFromContact(
  cf: Map<string, string>,
  std: ContactStd,
  opts?: { industryOptId?: string | null; useOfFundsOptId?: string | null },
): ContactBuildResult {
  const out: Array<{ id: string; value: string | number }> = [];
  const push = (id: string, value: string | number | "") => {
    if (value === "" || value === null || value === undefined) return;
    if (out.some((f) => f.id === id)) return; // first write wins
    out.push({ id, value });
  };
  const get = (id: string) => cf.get(id) ?? "";

  const ownerFull = get(F.owner_full_name) || [s(std.firstName), s(std.lastName)].filter(Boolean).join(" ");

  // Business
  push(F.business_name, get(F.business_name) || s(std.companyName));
  push(F.business_website, get(F.business_website));
  push(F.dba, get(F.dba));
  push(F.business_entity, get(F.business_entity)); // setter picks from the GHL options → already valid
  push(F.ein, get(F.ein));
  // Date twin: nice DATE (business_established_date) → doc TEXT (date_established_text).
  push(F.date_established_text, get(F.date_established_text) || usDate(get(F.business_established_date)));
  push(F.business_phone, get(F.business_phone) || s(std.phone));
  push(F.business_email, get(F.business_email) || s(std.email));
  push(F.business_address, get(F.business_address) || s(std.address1));
  push(F.business_city_state_zip, get(F.business_city_state_zip) || joinCsz(std.city, std.state, std.postalCode));
  // Industry twin: options field (id not in F — resolved by name) → doc TEXT.
  const industry = get(F.industry_doc) || (opts?.industryOptId ? get(opts.industryOptId) : "");
  push(F.industry_doc, industry);

  // Owner / guarantor
  push(F.owner_full_name, ownerFull);
  push(F.owner_title, get(F.owner_title) || "Owner");
  // Ownership twin: NUMERICAL (ownership_pct_num) → doc TEXT (ownership_pct_doc). No
  // "%" appended — matches buildFields (04B template owns the symbol/line).
  push(F.ownership_pct_doc, get(F.ownership_pct_doc) || get(F.ownership_pct_num));
  push(F.ssn, get(F.ssn));
  push(F.owner_dob, get(F.owner_dob));
  push(F.dl_number, get(F.dl_number));
  push(F.owner_email, get(F.owner_email) || s(std.email));
  const ownerCell = get(F.owner_cell_phone) || s(std.phone);
  push(F.owner_cell_phone, ownerCell);
  // HOME PHONE = CELL PHONE always (owner's call — mirrors buildFields).
  push(F.owner_home_phone, get(F.owner_home_phone) || ownerCell);
  push(F.owner_home_address, get(F.owner_home_address));
  push(F.owner_city_state_zip, get(F.owner_city_state_zip));

  // Banking (account holder defaults to the owner's name)
  push(F.bank_name, get(F.bank_name));
  const acct = get(F.bank_account_type);
  if (acct === "Checking" || acct === "Savings") push(F.bank_account_type, acct);
  push(F.bank_routing, get(F.bank_routing));
  push(F.bank_account, get(F.bank_account));
  push(F.bank_holder, get(F.bank_holder) || ownerFull);

  // Funding request. Money twins: MONETORY nice → doc TEXT (bare number, no $).
  push(F.amount_requested_doc, get(F.amount_requested_doc) || money(get(F.funding_amount_requested)));
  const uof = get(F.use_of_funds_doc) || (opts?.useOfFundsOptId ? get(opts.useOfFundsOptId) : "");
  push(F.use_of_funds_doc, uof);
  push(F.avg_monthly_revenue_doc, get(F.avg_monthly_revenue_doc) || money(get(F.avg_monthly_revenue_num)));

  // Business financials
  push(F.annual_gross_revenue_doc, get(F.annual_gross_revenue_doc) || money(get(F.annual_gross_revenue_num)));
  push(F.avg_monthly_deposits_doc, get(F.avg_monthly_deposits_doc) || money(get(F.avg_monthly_deposits_num)));
  const emp = get(F.number_of_employees_doc) || (() => {
    const n = Number(get(F.number_of_employees_num).replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? String(Math.round(n)) : "";
  })();
  push(F.number_of_employees_doc, emp);

  // Derogatory disclosures — RADIOs only with exact valid option values.
  const taxLiens = get(F.tax_liens_radio);
  if (taxLiens === "Yes" || taxLiens === "No") push(F.tax_liens_radio, taxLiens);
  push(F.tax_lien_details, get(F.tax_lien_details));
  const bk = get(F.bankruptcy_history_radio);
  if (bk === "No" || bk === "Yes - discharged" || bk === "Yes - active") push(F.bankruptcy_history_radio, bk);
  push(F.bankruptcy_details, get(F.bankruptcy_details));

  // ── Compute REQUIRED-field gaps BEFORE orNA-proofing (which only fills optionals). ──
  const has = (id: string) => out.some((f) => f.id === id && s(f.value) !== "");
  const missing = REQUIRED_04B_DOC.filter(([key]) => !has(F[key])).map(([, label]) => label);

  // ── RAW-TAG PROOFING for the OPTIONAL doc fields (never a raw {{tag}}). ──
  const orNA = (id: string, value: string | number = "N/A") => {
    if (!out.some((f) => f.id === id)) out.push({ id, value });
  };
  orNA(F.dba);
  orNA(F.business_website);
  orNA(F.ssn);
  orNA(F.dl_number);
  orNA(F.annual_gross_revenue_doc);
  orNA(F.avg_monthly_deposits_doc);
  orNA(F.number_of_employees_doc);
  orNA(F.bankruptcy_details, "None");
  orNA(F.tax_lien_details, "None");
  orNA(F.active_mca_positions, 0);          // NUMERICAL — number, not "N/A"
  orNA(F.total_outstanding_mca_balance, 0); // MONETORY — same
  // 04B prints {{contact.years_with_bank}}; nothing ever filled it (raw tag on every
  // 04B). SINGLE_OPTIONS, but GHL stores "N/A" verbatim (probed 2026-12-06).
  if (!get(F.years_with_bank)) orNA(F.years_with_bank);

  return { fields: out, missing };
}

// ── SEND ORCHESTRATION (single source of truth) ───────────────────────────────
// The ENTIRE 04B-PREFILL send flow — fetch contact, twin-map, orNA, require an
// email + all required fields, deliverability guard, enroll into 04B, verify what
// GHL actually minted — lives HERE so both callers share ONE implementation and can
// never drift:
//   · ghl-send-application  (GHL workflow webhook — x-webhook-secret vs GHL_SEND_APP_SECRET)
//   · send-app-link         (setter's one-press link — ?k= vs SEND_APP_LINK_TOKEN)
// A forked copy of this flow is how a merchant ends up signing a contract full of
// raw {{merge tags}}. Do not re-implement it per-function.

export const EXPECTED_04B_TEMPLATE = "04B MCA PREFILL";

export const isEmail = (e: unknown): e is string =>
  typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

/** Resolve a SINGLE/MULTIPLE_OPTIONS field id by name, excluding the "(Doc)" TEXT
 * twin. Industry / Use-of-Funds picks land on these fields, whose ids are NOT in the
 * F map (only their doc twins are), so they are looked up at runtime. */
export function findOptionFieldId(fields: GhlCustomField[], label: string): string | null {
  const want = label.toLowerCase();
  const f = fields.find((cf) => {
    const n = (cf.name ?? "").toLowerCase();
    if (n.includes("doc")) return false; // skip the "(Doc)" TEXT twin
    return n === want || n.startsWith(want + " ") || n.startsWith(want);
  });
  return f?.id ?? null;
}

/** Best-guess merchant display name off a contact (for a confirmation UI). */
export function contactBusinessName(cf: Map<string, string>, std: ContactStd): string {
  return (
    cf.get(F.business_name) ||
    s(std.companyName) ||
    [s(std.firstName), s(std.lastName)].filter(Boolean).join(" ") ||
    "this merchant"
  );
}

/** Peek a contact's display name WITHOUT sending anything — for the confirm page. */
export async function peekContact(
  cfg: GhlConfig,
  contactId: string,
): Promise<{ ok: boolean; business: string | null; email: string | null; error?: string }> {
  const got = await getContact(cfg, contactId);
  if (!got.ok || !got.data?.contact) {
    return { ok: false, business: null, email: null, error: got.error ?? String(got.status) };
  }
  const contact = got.data.contact as Record<string, unknown>;
  const cf = contactFieldMap(contact.customFields);
  const std: ContactStd = {
    firstName: contact.firstName, lastName: contact.lastName, companyName: contact.companyName, email: contact.email,
  };
  return { ok: true, business: contactBusinessName(cf, std), email: (contact.email as string) ?? null };
}

export interface SendPrefillResult {
  ok: boolean;
  /** HTTP status a caller should surface. */
  status: number;
  verification: Verification | null;
  template: string | null;
  expected_template: string;
  sent_to: string | null;
  fields_pushed: number;
  missing_fields: string[];
  contactId: string;
  signing_url: string | null;
  business: string | null;
  /** The merchant's no-login bank-statement link, confirmed on the GHL contact
   *  before the document was enrolled (the document prints it). */
  bank_link_url: string | null;
  bank_link_expires_at: string | null;
  email_undeliverable?: boolean;
  /** Refused because the merchant is on a loan product (send from the app instead). */
  lane_required?: boolean;
  /** "resent_existing" = the merchant's live copy was re-delivered (same link, no new
   *  document); "minted" = a new copy was created. */
  delivery?: "resent_existing" | "minted";
  document_id?: string | null;
  first_sent_at?: string | null;
  error?: string;
}

/**
 * Send the FULLY PRE-FILLED 04B application to a GHL contact, sourcing every value
 * from the contact itself. Refuses (no GHL write) if there is no usable email or any
 * required field is blank (raw-{{tag}} hazard) or the primary address is known-bounced.
 * On send: pushes both merge twins, gates the fillable app out (PREFILL_TAG), clears
 * crossing/prior enrollments so a repeat click re-fires cleanly, enrolls into 04B,
 * then reads the minted document back to confirm the template. Never throws for an
 * expected failure — returns a SendPrefillResult with the HTTP status to surface.
 */
export async function sendPrefillApplication(
  cfg: GhlConfig,
  db: SupabaseClient,
  contactId: string,
): Promise<SendPrefillResult> {
  const base = {
    expected_template: EXPECTED_04B_TEMPLATE,
    contactId,
    verification: null as Verification | null,
    template: null as string | null,
    sent_to: null as string | null,
    fields_pushed: 0,
    missing_fields: [] as string[],
    signing_url: null as string | null,
    business: null as string | null,
    bank_link_url: null as string | null,
    bank_link_expires_at: null as string | null,
  };

  // ── CUTOVER GUARD. This function enrols the merchant into the 04B workflow.
  // Once the team has left "legacy" that workflow is retired, and an enrolment
  // would "succeed" while nothing goes out. So outside legacy it refuses before
  // touching GoHighLevel. Its callers route to the application link instead
  // (applicationCutover.ts sendApplicationForContact); this is the backstop for
  // any caller that does not.
  // A setting that could not be read is NOT legacy: refuse and say so.
  const modeRead = await readApplicationSendMode(db);
  if (!modeRead.ok) {
    return { ...base, ok: false, status: 409, verification: "unconfirmed", error: `${modeUnreadableMessage(modeRead.why)} The application was NOT sent.` };
  }
  if (modeRead.mode !== "legacy") {
    return {
      ...base, ok: false, status: 409, verification: "unconfirmed",
      error: "The pre-filled 04B application is retired — applications now go out as the merchant's application link. The application was NOT sent.",
    };
  }

  // ── Fetch the contact and read its custom-field VALUES (keyed by field id). ──
  const got = await getContact(cfg, contactId);
  if (!got.ok || !got.data?.contact) {
    return { ...base, ok: false, status: 502, error: `Could not fetch GHL contact ${contactId}: ${got.error ?? got.status}` };
  }
  const contact = got.data.contact as Record<string, unknown>;
  const cf = contactFieldMap(contact.customFields);
  const std: ContactStd = {
    firstName: contact.firstName, lastName: contact.lastName,
    companyName: contact.companyName, email: contact.email, phone: contact.phone,
    address1: contact.address1, city: contact.city, state: contact.state, postalCode: contact.postalCode,
  };
  const business = contactBusinessName(cf, std);

  // Resolve the option-field ids (Industry / Use of Funds). Non-fatal.
  const fieldsList = await listCustomFields(cfg);
  const allFields = fieldsList.data?.customFields ?? [];
  const industryOptId = findOptionFieldId(allFields, "Industry");
  const useOfFundsOptId = findOptionFieldId(allFields, "Use of Funds");

  // ── NORMALIZE for 04B: copy nice → doc twin, orNA optionals, collect required gaps. ──
  const { fields, missing } = buildFieldsFromContact(cf, std, { industryOptId, useOfFundsOptId });

  // ── PRIMARY EMAIL (House Rule #2): no usable email → nothing sent. ──
  const bizEmail = cf.get(F.business_email) ?? "";
  const ownerEmail = cf.get(F.owner_email) ?? "";
  const existingEmail = s(std.email);
  const primaryEmail =
    isEmail(bizEmail) ? bizEmail.trim()
    : isEmail(ownerEmail) ? ownerEmail.trim()
    : isEmail(existingEmail) ? existingEmail
    : "";
  if (!primaryEmail) {
    return {
      ...base, business, ok: false, status: 422, verification: "unconfirmed", missing_fields: missing,
      error: "This merchant has no usable email on the GHL contact (business, owner, or primary). " +
        "The 04B application can't be e-mailed for e-signature without one, so nothing was sent. " +
        "Add an email to the contact, then re-fire Send Application.",
    };
  }

  // ── DO NOT CONTACT + PRODUCT LANE (2026-12-06). This path only knows a contact
  // id, so resolve the app-side merchant by it. A DND merchant gets nothing. A
  // merchant whose open deal / application is a LOAN product must not receive the
  // advance document (04B): refuse and point at the app send, which picks Loan V1.
  {
    const { data: custs } = await db
      .from("customers").select("id, do_not_contact")
      .or(`ghl_contact_id.eq.${contactId},ghl_contact_ids.cs.{${contactId}}`)
      .limit(5);
    const custRows = (custs ?? []) as Array<{ id: string; do_not_contact: boolean | null }>;
    if (contact.dnd === true || custRows.some((c) => c.do_not_contact === true)) {
      return {
        ...base, business, ok: false, status: 409, verification: "unconfirmed", missing_fields: missing,
        error: "This merchant is marked DO NOT CONTACT — no application was sent.",
      };
    }
    if (custRows.length > 0) {
      const ids = custRows.map((c) => c.id);
      const [{ data: deals }, { data: apps }] = await Promise.all([
        db.from("deals").select("id, products_interested, status").in("customer_id", ids),
        db.from("mca_applications").select("product_requested, updated_at").in("customer_id", ids)
          .order("updated_at", { ascending: false }).limit(1),
      ]);
      const closed = new Set(["funded", "declined", "lost", "dead", "closed_lost"]);
      const openDeals = ((deals ?? []) as Array<{ products_interested: string[] | null; status: string | null }>)
        .filter((d) => !closed.has(String(d.status ?? "")));
      const appProduct = (apps?.[0] as { product_requested?: string } | undefined)?.product_requested ?? "mca";
      const loanOnDeal = openDeals.flatMap((d) => d.products_interested ?? []).filter((p) => LOAN_PRODUCTS.has(p));
      if (LOAN_PRODUCTS.has(appProduct) || loanOnDeal.length > 0) {
        return {
          ...base, business, ok: false, status: 422, verification: "unconfirmed", missing_fields: missing,
          error: `This merchant is on a LOAN product (${LOAN_PRODUCTS.has(appProduct) ? appProduct : [...new Set(loanOnDeal)].join(", ")}), ` +
            `so the advance application (04B) was NOT sent. Send it from the app's deal page — it picks the Loan V1 application.`,
          lane_required: true,
        };
      }
    }
  }

  // ── COMPLETENESS GATE: a blank required field prints a raw {{tag}}. Refuse first. ──
  if (missing.length > 0) {
    return {
      ...base, business, ok: false, status: 422, verification: "unconfirmed", sent_to: primaryEmail, missing_fields: missing,
      error: `The 04B prefilled application would print raw merge tags where these are blank, so nothing was sent. ` +
        `Collect them on the contact and re-fire. Missing: ${missing.join(", ")}.`,
    };
  }

  // ── DELIVERABILITY: known bounce → don't mint a doc nobody can receive. ──
  const bounce = await lastEmailFailure(cfg, contactId, primaryEmail);
  if (bounce.bounced) {
    return {
      ...base, business, ok: false, status: 422, verification: "unconfirmed", sent_to: primaryEmail, missing_fields: missing,
      email_undeliverable: true,
      error: `The application was NOT sent. ${bounceMessage(primaryEmail, bounce)}`,
    };
  }

  // ── Ensure the contact's PRIMARY email is the one we'll send to. ──
  if (primaryEmail.toLowerCase() !== existingEmail.toLowerCase()) {
    const setEmail = await ghlFetch(cfg, "PUT", `/contacts/${contactId}`, { email: primaryEmail });
    if (!setEmail.ok) {
      if (isEmail(existingEmail)) {
        console.warn(`[app-fields] could not set primary email to ${primaryEmail} (${setEmail.status}); using existing primary`);
      } else {
        return {
          ...base, business, ok: false, status: 502, verification: "unconfirmed", sent_to: primaryEmail, missing_fields: missing,
          error: `Could not set the contact's primary email (${setEmail.error ?? setEmail.status}); nothing was sent.`,
        };
      }
    }
  }
  const sentTo = primaryEmail.toLowerCase() !== existingEmail.toLowerCase()
    ? primaryEmail
    : (isEmail(existingEmail) ? existingEmail : primaryEmail);

  // ── Push the normalized merge fields onto the contact (both twins populated). ──
  const upd = await updateContactCustomFields(cfg, contactId, fields);
  if (!upd.ok) {
    return { ...base, business, ok: false, status: 502, verification: "unconfirmed", sent_to: sentTo, missing_fields: missing, error: `GHL custom-field update failed: ${upd.error}` };
  }

  // ── BANK-STATEMENT LINK, BEFORE ENROLLMENT. ──
  // The document's closing section prints {{contact.bank_statement_link}}. GHL
  // renders an empty custom field as nothing, so if this field isn't populated the
  // merchant reads "here is your personal link" followed by blank space. Populate
  // it, PROVE it landed, and refuse the send if we can't — an un-sent application
  // is recoverable, a signed one with the upload instruction missing is not.
  const bankLink = await requireBankLinkOnContact(cfg, db, { contactId });
  if (!bankLink.ok) {
    return {
      ...base, business, ok: false, status: bankLink.status, verification: "unconfirmed",
      sent_to: sentTo, fields_pushed: fields.length, missing_fields: missing,
      error: bankLink.error ?? "The merchant's bank-statement link could not be prepared; nothing was sent.",
    };
  }

  // ── RESEND = RE-DELIVER THE SAME DOCUMENT (2026-12-07). ──
  // Re-enrolling mints a NEW document and leaves the old one signable. If the
  // merchant already holds a live, unsigned 04B minted from these same values,
  // re-send THAT document (same link) instead. A changed fingerprint mints.
  const recipientName = [std.firstName, std.lastName].filter(Boolean).join(" ").trim() || null;
  const dataHash = await fieldsHash(fields as Array<{ id: string; value: unknown }>, { mode: "prefill", lane: "04b" });
  if (bankLink.customerId) {
    const found = await findLiveCopy(cfg, db, { customerId: bankLink.customerId, templateRe: DOC_PREFILL, recipientName });
    const copy = found.copy;
    if (copy && (!copy.fieldsHash || copy.fieldsHash === dataHash)) {
      const rs = await resendExistingDocument(cfg, { documentId: copy.documentId, name: copy.name }, "email");
      if (rs.ok) {
        await recordResend(db, copy.documentId);
        try {
          const { error: logErr } = await db.from("activity_log").insert({
            entity_type: "customer",
            entity_id: bankLink.customerId,
            interaction_type: "note",
            subject: "application:resent-same-link",
            content: `Setter re-sent the SAME 04B application (first sent ${fmtShortDate(copy.createdAt)}) to ${sentTo}. ` +
              `No new document was created, so the merchant still has exactly one live link. [document ${copy.documentId}]`,
          });
          if (logErr) console.warn("[app-fields] resend log failed:", logErr.message);
        } catch { /* best-effort */ }
        return {
          ...base, business, ok: true, status: 200, verification: "confirmed", template: copy.name, sent_to: sentTo,
          fields_pushed: fields.length, missing_fields: missing, signing_url: rs.signingUrl ?? copy.signingUrl,
          bank_link_url: bankLink.url, bank_link_expires_at: bankLink.expiresAt,
          delivery: "resent_existing", document_id: copy.documentId, first_sent_at: copy.createdAt,
        };
      }
      console.warn("[app-fields] re-send of the existing 04B failed — minting instead:", rs.error);
    }
  }

  // ── ENROLL into 04B PREFILL. Clear crossing paths + re-clear 04B so a repeat
  // click re-fires cleanly instead of no-op'ing (the resend/re-enroll pattern). ──
  const sendStartedMs = Date.now() - 5_000;
  await addContactTags(cfg, contactId, [PREFILL_TAG]);
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/tags`, { tags: [PARTIAL_TAG] });
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${MCA_04C_WORKFLOW_ID}`, {});
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${MCA_04_WORKFLOW_ID}`, {});
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${MCA_04B_WORKFLOW_ID}`, {});
  // The MCA V2 / Loan V1 prefill paths (push-application-to-ghl) — crossing.
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${MCA_V2_WORKFLOW_ID}`, {});
  await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${LOAN_V1_WORKFLOW_ID}`, {});
  const wf = await enrollWithRetry(cfg, contactId, MCA_04B_WORKFLOW_ID);
  if (!wf.ok) {
    return {
      ...base, business, ok: false, status: 502, verification: "unconfirmed", sent_to: sentTo, fields_pushed: fields.length, missing_fields: missing,
      error: `Could not enroll the merchant into the 04B prefill workflow: ${wf.error ?? "enrollment failed"} — the document was NOT sent.`,
    };
  }

  // ── VERIFY WHAT GHL ACTUALLY SENT (read the document back). ──
  const { verification, template, signingUrl, documentId: mintedDocId, createdAt: mintedAt } = await verifyDocumentSent(
    cfg, contactId, sentTo, "prefill", sendStartedMs,
    // The contact's own name — turns the verify into a targeted read.
    recipientName,
  );
  if (verification === "wrong_template") {
    return {
      ...base, business, ok: false, status: 502, verification, template, sent_to: sentTo, fields_pushed: fields.length, missing_fields: missing,
      error: `WRONG DOCUMENT SENT — do NOT re-fire. GHL was asked to send "${EXPECTED_04B_TEMPLATE}" to ${sentTo}, ` +
        `but the document it created is "${template ?? "an unrecognized document"}". ` +
        `A GHL workflow is minting the wrong template; it must be repaired before any further application is sent.`,
    };
  }

  // Record the new copy; the index write queues this merchant's older unsigned
  // application copies for retirement.
  if (verification === "confirmed" && mintedDocId) {
    const rm = await recordMint(db, {
      documentId: mintedDocId, customerId: bankLink.customerId ?? null, dealId: null, contactId,
      templateName: template ?? EXPECTED_04B_TEMPLATE, mode: "prefill", lane: "04b", fieldsHash: dataHash,
      mintedBy: null, via: "sendPrefillApplication", recipientEmail: sentTo, createdAt: mintedAt ?? null,
    });
    if (rm.error) console.warn("[app-fields] mint bookkeeping failed:", rm.error);
  }

  // Best-effort audit note. requireBankLinkOnContact already resolved the merchant
  // (across their whole contact set, not just this one id), so use that answer
  // rather than re-guessing off a single pointer.
  try {
    const cust = bankLink.customerId ? { id: bankLink.customerId } : null;
    if (cust?.id) {
      await db.from("activity_log").insert({
        entity_type: "customer",
        entity_id: cust.id,
        interaction_type: "note",
        subject: "application:pushed-to-ghl",
        content: `Setter sent the 04B PREFILL application to ${sentTo} (pushed ${fields.length} merge fields). ` +
          (verification === "confirmed"
            ? `VERIFIED: GHL created "${template}".`
            : `NOT YET CONFIRMED within 15s — expected "${EXPECTED_04B_TEMPLATE}". Check GHL → Documents & Contracts.`) +
          ` ${bankLinkTrailNote(bankLink)}`,
      });
    }
  } catch { /* best-effort */ }

  return {
    ...base, business, ok: true, status: 200, verification, template, sent_to: sentTo,
    fields_pushed: fields.length, missing_fields: missing, signing_url: signingUrl,
    bank_link_url: bankLink.url, bank_link_expires_at: bankLink.expiresAt,
    delivery: "minted", document_id: mintedDocId ?? null, first_sent_at: mintedAt ?? null,
  };
}
