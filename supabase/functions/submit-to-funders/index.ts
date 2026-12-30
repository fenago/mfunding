// submit-to-funders v2 — send each funder the deal package IN THAT FUNDER'S FORMAT.
//
// v1 emailed every funder ONE generic email and attached nothing. v2 runs a
// per-funder "recipe" (funder_submission_profiles): the funder's submission
// email, subject convention, required body fields (merge tokens), which docs to
// include (as secure expiring links), and a required-stips guard. Portal-only
// funders get a guided portal flow instead of an email. One engine, one row per
// deal × lender, full audit in sent_payload.
//
// Recipes are DATA (edited in the admin UI), not 39 hand-built GHL workflows.
// When a lender has no recipe yet, a generic email template is the fallback so
// nothing breaks — same behavior as v1.
//
// Invoked from the app (playbook Step 6 FunderPicker, deal Submissions tab, and
// the admin recipe editor's "Send test to myself") via
// supabase.functions.invoke("submit-to-funders"). verify_jwt = true.
//
// Compliance: MCA = purchase of future receivables, not a loan. Funder-facing
// copy lives in the recipe templates so this is enforceable per funder.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  corsHeaders, serviceClient, getGhlConfig, upsertContact, sendEmailToContact, latestEmailMessageId,
  listContactFileUploads, sendMarker, ghlFetch,
} from "../_shared/ghl.ts";
import { repairMojibake, safeAttachmentName, sha256Hex } from "../_shared/filenames.ts";
import {
  evaluateSubmitGates, type OverrideRow, type Read, type SubmitGateMode, type SubmitGateResult, type UwAttemptRow, type UwRunRow,
} from "../_shared/submitGates.ts";
import { parseSendModeRow } from "../_shared/applicationSendMode.ts";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const DOC_BUCKET = "customer-documents";
const SIGNED_URL_TTL = 72 * 60 * 60; // 72h expiring links (PII safety)

const money = (n: unknown) =>
  n == null || n === "" ? "—" : `$${Number(n).toLocaleString("en-US")}`;

const tib = (months: unknown) => {
  const m = Number(months);
  if (!m || Number.isNaN(m)) return "—";
  if (m < 12) return `${m} months`;
  const y = Math.floor(m / 12);
  const r = m % 12;
  return r ? `${y} yr ${r} mo` : `${y} yr`;
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Allow only GHL/LeadConnector-hosted file URLs to be passed straight through
 * as attachments (a merchant-uploaded file's public download link). Anything
 * else could exfiltrate an arbitrary URL through our sender, so it's dropped. */
function isGhlFileUrl(u: string): boolean {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === "leadconnectorhq.com" || h.endsWith(".leadconnectorhq.com") ||
      h === "msgsndr.com" || h.endsWith(".msgsndr.com");
  } catch { return false; }
}

/** Best-effort friendly name for a pass-through URL (last path segment). */
function fileNameFromUrl(u: string): string {
  try {
    const seg = new URL(u).pathname.split("/").filter(Boolean).pop();
    return seg ? decodeURIComponent(seg) : "attachment";
  } catch { return "attachment"; }
}

// Human labels for the doc slugs (which ARE customer_document_type enum values).
const DOC_LABELS: Record<string, string> = {
  application: "Signed application",
  bank_statement: "Bank statements",
  id: "Photo ID",
  voided_check: "Voided check",
  credit_authorization: "Credit authorization",
  business_license: "Business license / proof of ownership",
  personal_guarantee: "Personal guarantee",
  tax_return: "Tax return",
  other: "Other",
};
const docLabel = (slug: string) => DOC_LABELS[slug] ?? slug.replace(/_/g, " ");

interface Recipe {
  lender_id: string;
  method: "email" | "portal" | "email_and_portal";
  to_email: string | null;
  cc_emails: string[] | null;
  subject_template: string | null;
  body_template: string | null;
  attach_docs: string[];
  attachment_mode: "links" | "attachments" | "both";
  max_statement_months: number | null;
  portal_url: string | null;
  portal_steps: string[] | null;
  portal_credentials_hint: string | null;
  required_stips: string[];
  special_instructions: string | null;
  active: boolean;
  /** When true this funder prices the deal off the industry classification WE
   *  pick in their application, so a human must confirm it before we submit.
   *  See the industry gate below. */
  requires_industry_match: boolean;
}

type Method = "email" | "portal" | "email_and_portal";

const GENERIC_SUBJECT =
  "Agentic Voice, Inc : Momentum Funding — New MCA Submission — {{business_name}} — {{amount_requested}}";
// Owner is CC'd on every funder submission (also merged with recipe cc_emails).
const ALWAYS_CC = ["socrates73@gmail.com"];
const GENERIC_BODY =
  `New submission from Momentum Funding (ISO) for your review.\n\n` +
  `Business: {{business_name}}\nOwner: {{owner_name}}\nIndustry: {{industry}}\n` +
  `State: {{state}}\nEIN: {{ein}}\nTime in business: {{time_in_business}}\n` +
  `Monthly revenue: {{monthly_revenue}}\nAmount requested: {{amount_requested}}\n` +
  `Use of funds: {{use_of_funds}}\nOwner phone: {{owner_phone}}\nOwner email: {{owner_email}}\n` +
  `Deal #: {{deal_number}}\n\nDocuments:\n{{doc_links}}\n\n` +
  `This is a purchase of future receivables (MCA) — not a loan. Reply with any questions.\n` +
  `— {{closer_name}}, Momentum Funding Submissions · (954) 737-5692`;

/** Build the flat merge-token map from a deal + its customer + the closer. */
function buildTokens(
  deal: Record<string, unknown>,
  c: Record<string, unknown>,
  closer: { name: string; email: string },
  /** Bank-verified average monthly revenue from the newest underwriting run,
   *  or null when no run exists for this deal. */
  verifiedMonthlyRevenue: number | null = null,
): Record<string, string> {
  const owner = [c.first_name, c.last_name].filter(Boolean).join(" ") || "—";
  // Print what we VERIFIED when we have it. When we do not, still print the
  // merchant's number — a funder needs a figure — but say whose it is. Never
  // an unlabelled number we have not checked ourselves.
  const revenueLine = verifiedMonthlyRevenue != null
    ? `${money(verifiedMonthlyRevenue)} (bank-verified)`
    : `${money(c.monthly_revenue)} (merchant-stated, not yet bank-verified)`;
  return {
    business_name: (c.business_name as string) || "Unknown business",
    dba: (c.business_name as string) || "—",
    owner_name: owner,
    owner_email: (c.email as string) || "—",
    owner_phone: (c.phone as string) || "—",
    ein: (c.ein as string) || "—",
    amount_requested: money(deal.amount_requested ?? c.amount_requested),
    monthly_revenue: revenueLine,
    time_in_business: tib(c.time_in_business),
    industry: (c.industry as string) || (c.business_type as string) || "—",
    use_of_funds: (deal.use_of_funds as string) || (c.use_of_funds as string) || "—",
    state: (c.address_state as string) || "—",
    positions: String(deal.vcf_active_positions ?? "—"),
    deal_number: (deal.deal_number as string) || "—",
    closer_name: closer.name || "Momentum Funding",
    closer_email: closer.email || "—",
    doc_links: "", // filled per-lender (depends on the recipe's attach_docs)
  };
}

/** Render {{token}} placeholders. Unknown tokens are left blank. */
function render(tpl: string, tokens: Record<string, string>): string {
  return tpl.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k) => tokens[k] ?? "");
}

interface DocRow {
  id: string; document_type: string; filename: string | null; storage_path: string;
  status: string; file_size?: number | null; mime_type?: string | null;
  /** The GHL file uuid this row was ingested from (ghlDocs.ingestGhlDocuments),
   * or null for a portal/manual upload. THE dedupe key against a live GHL
   * upload — the same document reachable through both paths. */
  external_ref?: string | null;
}

// Email attachment ceiling. GHL fails the whole email at 25MB ("Maximum file
// size allowed is 25 MB." — async, AFTER accepting the POST), and email
// attachments carry ~33% base64 overhead, so 15MB of raw files is the safe
// budget. Anything over stays a secure link instead of failing the send.
// (Titan 9/9: ~35MB of statements rode through the old 20MB budget because
// unknown sizes counted as ZERO — all three funder emails failed silently.)
// 11MB RAW, not 15. The comment above has always said attachments carry ~33%
// base64 overhead and the number underneath it has always ignored that, so a
// "15MB" budget shipped ~20MB on the wire: the 2026-09-11 batch was measured at
// 17.8MB and 16.9MB in the delivered copies. GHL's own ceiling is 25MB, but a
// 10MB cap is ordinary at a corporate mail gateway, and a funder silently
// dropping our email is indistinguishable from a funder ignoring us. 11MB raw
// is ~14.7MB encoded, which clears both.
const MAX_ATTACH_BYTES = 11 * 1024 * 1024;
/** What `MAX_ATTACH_BYTES` of raw files becomes once base64'd — the number the
 *  recipient's gateway actually measures. Recorded in sent_payload so a
 *  link-only fallback can be explained without re-deriving the arithmetic. */
const BASE64_RATIO = 4 / 3;
const MAX_ATTACH_COUNT = 15;

/** Resolve an attachment URL's true byte size before counting it against the
 *  budget. Supabase signed URLs answer HEAD directly; GHL
 *  /documents/download/ URLs answer a bearer'd manual-redirect with a signed
 *  storage URL that then answers HEAD unauthenticated (ghl-docs-status
 *  pattern). Returns null when the size cannot be learned — and an UNKNOWN
 *  size must never attach (it was "unknown = 0 = attach freely" that sank the
 *  Titan submissions); the file stays a link, which always delivers. */
async function resolveAttachmentSize(url: string, apiKey: string | null): Promise<number | null> {
  try {
    if (/^https:\/\/services\.leadconnectorhq\.com\/documents\/download\//.test(url)) {
      if (!apiKey) return null;
      const r = await fetch(url, {
        redirect: "manual",
        headers: { Authorization: `Bearer ${apiKey}`, Version: "2021-07-28" },
      });
      try { await r.body?.cancel(); } catch { /* stream may already be closed */ }
      const loc = r.headers.get("location");
      if (!((r.status === 307 || r.status === 302 || r.status === 301) && loc)) return null;
      const h = await fetch(loc, { method: "HEAD" });
      const len = Number(h.headers.get("content-length"));
      return Number.isFinite(len) && len > 0 ? len : null;
    }
    const h = await fetch(url, { method: "HEAD" });
    const len = Number(h.headers.get("content-length"));
    return Number.isFinite(len) && len > 0 ? len : null;
  } catch {
    return null;
  }
}

// ── BYTE IDENTITY ─────────────────────────────────────────────────────────────
// Two files only collapse into one attachment when they are PROVABLY the same
// bytes. A matching filename is not proof: "June statement 2026.pdf" appearing
// twice could be two different months a merchant mis-named, and dropping one
// would be choosing for the funder which document they get to read. So the only
// two grounds for collapsing are
//   (a) identity — the GHL file's own uuid equals the `external_ref` of a
//       Supabase copy we are already attaching (free, exact, no download), or
//   (b) a SHA-256 match on the actual bytes.
// (b) costs a download, so it is only ever attempted between files whose byte
// LENGTHS are already equal — a different length rules a duplicate out outright
// — and it is hard-capped, because the underwriter has already shown what a
// 25-document merchant does to an edge worker's memory ceiling (uncatchable
// SIGKILL surfaced as HTTP 546). Over the cap, nothing is collapsed: a
// submission carrying one file twice is a blemish, a submission missing a
// statement is a declined deal.
const HASH_MAX_FILES = 8;
const HASH_MAX_BYTES = 20 * 1024 * 1024;

interface HashBudget { files: number; bytes: number }

/** Fetch and hash one attachment. null when the bytes could not be read or the
 *  budget is spent — and null NEVER collapses anything (unreadable ≠ identical). */
async function hashAttachment(
  url: string,
  apiKey: string | null,
  budget: HashBudget,
  expectedSize: number,
): Promise<string | null> {
  if (budget.files >= HASH_MAX_FILES) return null;
  if (budget.bytes + expectedSize > HASH_MAX_BYTES) return null;
  try {
    const isGhlDoc = /^https:\/\/services\.leadconnectorhq\.com\/documents\/download\//.test(url);
    const r = await fetch(url, isGhlDoc && apiKey
      ? { headers: { Authorization: `Bearer ${apiKey}`, Version: "2021-07-28" } }
      : {});
    if (!r.ok) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (!bytes.length) return null;
    budget.files += 1;
    budget.bytes += bytes.length;
    return `${bytes.length}:${await sha256Hex(bytes)}`;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let payload: {
    dealId?: string;
    lenderIds?: string[];
    lenderId?: string;
    notes?: string;
    resubmit?: boolean;
    /** Pick-and-choose which app-side customer_documents ride with this
     * submission. When a NON-EMPTY array is given, only those documents attach
     * (each ownership-checked against the deal's customer). Absent or empty →
     * current behavior (every doc the recipe's attach_docs asks for). GHL-side
     * merchant uploads are unaffected — they're not customer_documents. */
    documentIds?: string[];
    /** When true, this is a recipe QA send: the engine renders each lender's
     * recipe against a SAMPLE deal and emails ONLY the logged-in admin. It never
     * emails a real funder and never writes deal_submissions. */
    test_email?: boolean;
    /** "courtesy_decline" → send a short thank-you to a funder that PASSED on
     * this file (relationship upkeep). Only ever sends on a declined submission.
     * "message_funder" → compose a free-form email to a funder with deal docs
     * attached (e.g. reply to a stip request from the Step 7 board).
     * "withdraw" → pull the file back from a funder with a courteous "no longer
     * moving forward on this one" note (relationship-safe cancellation). */
    action?: "courtesy_decline" | "message_funder" | "withdraw" | "preview";
    subject?: string;
    body?: string;
    cc?: string[];
    bcc?: string[];
    attachments?: { documentIds?: string[]; urls?: string[] };
    /** Per-submission owner edits to the rendered email, keyed by lenderId.
     * Applied AFTER template render, recorded verbatim in sent_payload. Only
     * ever an override for THIS send — recipes/templates are never touched. */
    overrides?: Record<string, { subject?: string; body?: string }>;
    /** Per-funder stip waivers, keyed by lenderId → doc slugs. The stips gate
     * skips ONLY these slugs for ONLY these lenders; every other required stip
     * still blocks. Recorded verbatim in sent_payload for audit, and the funder
     * email gains an honest "to follow" line naming the waived docs. */
    stipOverrides?: Record<string, string[]>;
    /** A browser that is trying the new application before the team switch
     * ("this browser only") asks for the submit gates even while the team
     * setting is still "legacy". It can only ever turn the gates ON for its own
     * request — there is no value that turns them off. */
    enforceSubmitGates?: boolean;
  };
  try { payload = await req.json(); } catch { return json({ error: "invalid JSON" }, 400); }
  const lenderIds = (payload.lenderIds ?? []).filter(Boolean);
  const notes = payload.notes;
  const resubmit = !!payload.resubmit;
  const testMode = !!payload.test_email;
  const courtesyMode = payload.action === "courtesy_decline";
  const messageFunderMode = payload.action === "message_funder";
  const withdrawMode = payload.action === "withdraw";
  const previewMode = payload.action === "preview";
  const overrides = payload.overrides ?? {};
  const stipOverrides = payload.stipOverrides ?? {};
  if (!courtesyMode && !messageFunderMode && !withdrawMode && lenderIds.length === 0) return json({ error: "lenderIds are required" }, 400);
  if (!testMode && !payload.dealId) return json({ error: "dealId is required" }, 400);

  const db = serviceClient();

  // --- Authn/Authz: this function emails full merchant PII to funders, so the
  // caller MUST be signed-in staff. Closers may only submit their OWN deals. ---
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Missing authorization" }, 401);
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  const caller = userData?.user;
  if (userErr || !caller) return json({ error: "Invalid session" }, 401);
  const { data: callerProfile } = await db
    .from("profiles").select("role, first_name, last_name").eq("id", caller.id).single();
  const callerRole = callerProfile?.role as string | undefined;
  if (!callerRole || !["closer", "admin", "super_admin"].includes(callerRole)) {
    return json({ error: "Forbidden — staff only" }, 403);
  }
  // Recipe test sends are an admin QA tool — closers don't get them.
  if (testMode && !["admin", "super_admin"].includes(callerRole)) {
    return json({ error: "Forbidden — recipe test is admin-only" }, 403);
  }
  const closer = {
    name: [callerProfile?.first_name, callerProfile?.last_name].filter(Boolean).join(" ").trim(),
    email: caller.email ?? "",
  };

  // ---------- COURTESY DECLINE: thank a funder who passed on this file ----------
  // Relationship upkeep — a short professional "thanks for the quick look" note.
  // HARD RULE: only ever sends when the submission row is funder-declined, and
  // only once (stamps courtesy_sent_at so the button disables). Never touches a
  // live/awaiting/offer row, so it can't be used to email a funder mid-deal.
  if (courtesyMode) {
    const dealId = payload.dealId;
    const lenderId = payload.lenderId ?? lenderIds[0];
    if (!dealId || !lenderId) return json({ error: "dealId and lenderId are required" }, 400);

    // Closers may only act on their own deals (same guard as normal mode) — but a
    // PROCESSOR works the WHOLE board, so ownership never gates them (owner ruling
    // 2026-09-16).
    if (callerRole === "closer") {
      const { data: proc } = await db.rpc("is_processor", { uid: caller.id });
      if (!proc) {
        const { data: owns } = await db.rpc("closer_owns_deal", { uid: caller.id, d_id: dealId });
        if (!owns) return json({ error: "Forbidden — this deal isn't assigned to you" }, 403);
      }
    }

    const { data: sub } = await db
      .from("deal_submissions")
      .select("id, status, courtesy_sent_at")
      .eq("deal_id", dealId).eq("lender_id", lenderId).maybeSingle();
    if (!sub) return json({ error: "No submission found for this funder on this deal" }, 404);
    if (sub.status !== "declined") {
      return json({ error: "A thank-you note only sends on a funder-declined submission." }, 422);
    }
    if (sub.courtesy_sent_at) {
      return json({ ok: true, alreadySent: true, courtesy_sent_at: sub.courtesy_sent_at });
    }

    const { data: dealRow } = await db
      .from("deals").select("id, customer_id").eq("id", dealId).maybeSingle();
    const { data: cust } = dealRow?.customer_id
      ? await db.from("customers").select("business_name").eq("id", dealRow.customer_id).maybeSingle()
      : { data: null };
    const { data: lender } = await db
      .from("lenders").select("id, company_name, submission_email, ghl_contact_id").eq("id", lenderId).maybeSingle();
    if (!lender) return json({ error: "Funder not found" }, 404);

    let cCfg: Awaited<ReturnType<typeof getGhlConfig>> | null = null;
    let cErr: string | undefined;
    try { cCfg = await getGhlConfig(db); } catch (e) { cErr = e instanceof Error ? e.message : String(e); }
    if (!cCfg) return json({ error: `GHL not configured: ${cErr ?? "missing credentials"}` }, 502);

    const to = (lender.submission_email as string) || "";
    let contactId = (lender.ghl_contact_id as string | null) ?? null;
    if (!contactId && !to) return json({ error: "No email or GHL contact on file for this funder" }, 422);
    if (!contactId && to) {
      const cr = await upsertContact(cCfg, { email: to, firstName: lender.company_name as string, tags: ["funder"], source: "Courtesy Note" });
      contactId = cr.data?.contact?.id ?? null;
      if (contactId && contactId !== lender.ghl_contact_id) {
        await db.from("lenders").update({ ghl_contact_id: contactId }).eq("id", lenderId);
      }
    }
    if (!contactId) return json({ error: "Could not resolve the funder's GHL contact" }, 502);

    const biz = (cust?.business_name as string) || "this file";
    const closerName = closer.name || "Momentum Funding";
    const subject = `Re: ${biz} — thank you`;
    const bodyText =
      `Thank you for taking a look at this file — we appreciate the quick review. ` +
      `We'll keep you in mind for the next one that fits your box.\n\n` +
      `— ${closerName}, Agentic Voice, Inc. dba Momentum Funding · (954) 737-5692`;
    const bodyHtml = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px;white-space:pre-wrap">${esc(bodyText)}</div>`;

    const sr = await sendEmailToContact(cCfg, contactId, subject, bodyHtml, { text: bodyText, emailCc: ALWAYS_CC });
    if (!sr.ok) return json({ error: `GHL send failed: ${sr.error}` }, 502);

    const sentIso = new Date().toISOString();
    await db.from("deal_submissions").update({ courtesy_sent_at: sentIso }).eq("id", sub.id);
    await logActivity(db, dealId, lenderId, lender.company_name as string, { courtesy: true, to });
    return json({ ok: true, sent: true, courtesy_sent_at: sentIso });
  }

  // ---------- WITHDRAW: pull the file back from a funder ----------
  // A courteous cancellation — "we're no longer moving forward together on this
  // one, thank you for your time." Sends a short professional note, flips the
  // submission to 'withdrawn' + stamps withdrawn_at, and audits it so the Step 7
  // board can parse the trail. Idempotent (a re-click returns alreadyWithdrawn),
  // and it refuses to withdraw a funded submission.
  if (withdrawMode) {
    const dealId = payload.dealId;
    const lenderId = payload.lenderId ?? lenderIds[0];
    if (!dealId || !lenderId) return json({ error: "dealId and lenderId are required" }, 400);

    // Closers may only act on their own deals (same guard as normal mode) — but a
    // PROCESSOR works the WHOLE board, so ownership never gates them (owner ruling
    // 2026-09-16).
    if (callerRole === "closer") {
      const { data: proc } = await db.rpc("is_processor", { uid: caller.id });
      if (!proc) {
        const { data: owns } = await db.rpc("closer_owns_deal", { uid: caller.id, d_id: dealId });
        if (!owns) return json({ error: "Forbidden — this deal isn't assigned to you" }, 403);
      }
    }

    const { data: sub } = await db
      .from("deal_submissions")
      .select("id, status, withdrawn_at")
      .eq("deal_id", dealId).eq("lender_id", lenderId).maybeSingle();
    if (!sub) return json({ error: "No submission found for this funder on this deal" }, 404);
    if (sub.status === "funded") {
      return json({ error: "Can't withdraw a funded submission." }, 422);
    }
    if (sub.withdrawn_at) {
      return json({ ok: true, alreadyWithdrawn: true, withdrawn_at: sub.withdrawn_at });
    }

    const { data: dealRow } = await db
      .from("deals").select("id, deal_number, customer_id").eq("id", dealId).maybeSingle();
    const { data: cust } = dealRow?.customer_id
      ? await db.from("customers").select("business_name").eq("id", dealRow.customer_id).maybeSingle()
      : { data: null };
    const { data: lender } = await db
      .from("lenders").select("id, company_name, submission_email, ghl_contact_id").eq("id", lenderId).maybeSingle();
    if (!lender) return json({ error: "Funder not found" }, 404);

    let wCfg: Awaited<ReturnType<typeof getGhlConfig>> | null = null;
    let wErr: string | undefined;
    try { wCfg = await getGhlConfig(db); } catch (e) { wErr = e instanceof Error ? e.message : String(e); }
    if (!wCfg) return json({ error: `GHL not configured: ${wErr ?? "missing credentials"}` }, 502);

    const to = (lender.submission_email as string) || "";
    let contactId = (lender.ghl_contact_id as string | null) ?? null;
    if (!contactId && !to) return json({ error: "No email or GHL contact on file for this funder" }, 422);
    if (!contactId && to) {
      const cr = await upsertContact(wCfg, { email: to, firstName: lender.company_name as string, tags: ["funder"], source: "Withdrawal Notice" });
      contactId = cr.data?.contact?.id ?? null;
      if (contactId && contactId !== lender.ghl_contact_id) {
        await db.from("lenders").update({ ghl_contact_id: contactId }).eq("id", lenderId);
      }
    }
    if (!contactId) return json({ error: "Could not resolve the funder's GHL contact" }, 502);

    const biz = (cust?.business_name as string) || "this file";
    const dealNo = (dealRow?.deal_number as string) || "—";
    const closerName = closer.name || "Momentum Funding";
    const subject = `Withdrawing our submission — ${biz} (Deal ${dealNo})`;
    const bodyText =
      `We're pulling this file back — we won't be moving forward together on this one. ` +
      `Thank you for your time and the look; we appreciate it and we'll be in touch on future files.\n\n` +
      `— ${closerName}, Agentic Voice, Inc. dba Momentum Funding · (954) 737-5692`;
    const bodyHtml = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px;white-space:pre-wrap">${esc(bodyText)}</div>`;

    // Thread it as a reply into the funder's existing conversation when one exists.
    let replyMessageId: string | undefined;
    try { replyMessageId = (await latestEmailMessageId(wCfg, contactId)) ?? undefined; } catch { /* best-effort */ }
    const sr = await sendEmailToContact(wCfg, contactId, subject, bodyHtml, { text: bodyText, emailCc: ALWAYS_CC, replyMessageId });
    if (!sr.ok) return json({ error: `GHL send failed: ${sr.error}` }, 502);

    const withdrawnIso = new Date().toISOString();
    await db.from("deal_submissions").update({ status: "withdrawn", withdrawn_at: withdrawnIso }).eq("id", sub.id);
    await logActivity(db, dealId, lenderId, lender.company_name as string, { withdrawn: true, to });
    return json({ ok: true, withdrawn: true, withdrawn_at: withdrawnIso });
  }

  // ---------- MESSAGE FUNDER: free-form email to a funder, docs attached ----------
  // Powers the Step 7 board's "Message funder" — e.g. replying to a funder's stip
  // request with the merchant's bank statement attached, without leaving the
  // playbook. Same staff/closer-owns-deal auth as the submit engine. Documents are
  // resolved to secure links and MUST belong to THIS deal's customer (a documentId
  // from another merchant is rejected). Owner is always CC'd (ALWAYS_CC).
  if (messageFunderMode) {
    const dealId = payload.dealId;
    const lenderId = payload.lenderId ?? lenderIds[0];
    const subject = (payload.subject ?? "").trim();
    const bodyText = (payload.body ?? "").trim();
    if (!dealId || !lenderId) return json({ error: "dealId and lenderId are required" }, 400);
    if (!subject) return json({ error: "subject is required" }, 400);
    if (!bodyText) return json({ error: "body is required" }, 400);

    // Closers may only act on their own deals (same guard as normal mode) — but a
    // PROCESSOR works the WHOLE board, so ownership never gates them (owner ruling
    // 2026-09-16).
    if (callerRole === "closer") {
      const { data: proc } = await db.rpc("is_processor", { uid: caller.id });
      if (!proc) {
        const { data: owns } = await db.rpc("closer_owns_deal", { uid: caller.id, d_id: dealId });
        if (!owns) return json({ error: "Forbidden — this deal isn't assigned to you" }, 403);
      }
    }

    const { data: dealRow } = await db
      .from("deals").select("id, deal_number, customer_id").eq("id", dealId).maybeSingle();
    if (!dealRow) return json({ error: "deal not found" }, 404);
    const { data: lender } = await db
      .from("lenders").select("id, company_name, submission_email, ghl_contact_id").eq("id", lenderId).maybeSingle();
    if (!lender) return json({ error: "Funder not found" }, 404);

    let mCfg: Awaited<ReturnType<typeof getGhlConfig>> | null = null;
    let mErr: string | undefined;
    try { mCfg = await getGhlConfig(db); } catch (e) { mErr = e instanceof Error ? e.message : String(e); }
    if (!mCfg) return json({ error: `GHL not configured: ${mErr ?? "missing credentials"}` }, 502);

    // Resolve the funder's GHL contact (upsert + persist, like the submit engine).
    const to = (lender.submission_email as string) || "";
    let contactId = (lender.ghl_contact_id as string | null) ?? null;
    if (!contactId && !to) return json({ error: "No email or GHL contact on file for this funder" }, 422);
    if (!contactId && to) {
      const cr = await upsertContact(mCfg, { email: to, firstName: lender.company_name as string, tags: ["funder"], source: "Funder Message" });
      contactId = cr.data?.contact?.id ?? null;
      if (contactId && contactId !== lender.ghl_contact_id) {
        await db.from("lenders").update({ ghl_contact_id: contactId }).eq("id", lenderId);
      }
    }
    if (!contactId) return json({ error: "Could not resolve the funder's GHL contact" }, 502);

    // Resolve attachments → an array of URLs GHL fetches at send time.
    const attachmentUrls: string[] = [];
    const attachedNames: string[] = [];

    // documentIds → secure expiring links from customer-documents storage. HARD
    // GATE: every requested doc MUST belong to this deal's customer.
    const docIds = Array.from(new Set((payload.attachments?.documentIds ?? []).filter(Boolean)));
    if (docIds.length) {
      const { data: docs } = await db
        .from("customer_documents")
        .select("id, customer_id, filename, storage_path, document_type, mime_type")
        .in("id", docIds);
      const rows = (docs ?? []) as Array<{
        id: string; customer_id: string; filename: string | null; storage_path: string;
        document_type: string; mime_type: string | null;
      }>;
      if (rows.length !== docIds.length || rows.some((d) => d.customer_id !== dealRow.customer_id)) {
        return json({ error: "One or more documents don't belong to this deal's merchant." }, 403);
      }
      // Same hostile-reader rule as the submit engine: a funder's mail gateway
      // gets a clean ASCII name describing the document, never the merchant's
      // emoji/mojibake filename. `download=` is what sets the outbound
      // Content-Disposition on a Supabase signed URL.
      const usedNames = new Set<string>();
      const perType = new Map<string, number>();
      const typeTotal = new Map<string, number>();
      for (const d of rows) typeTotal.set(d.document_type, (typeTotal.get(d.document_type) ?? 0) + 1);
      for (const d of rows) {
        const idx = (perType.get(d.document_type) ?? 0) + 1;
        perType.set(d.document_type, idx);
        const outName = safeAttachmentName({
          dealNumber: dealRow.deal_number as string | null,
          docType: d.document_type,
          originalName: repairMojibake(d.filename ?? "") || `${d.document_type}.pdf`,
          mime: d.mime_type,
          index: (typeTotal.get(d.document_type) ?? 1) > 1 ? idx : 0,
        }, usedNames);
        const { data: signed } = await db.storage.from(DOC_BUCKET)
          .createSignedUrl(d.storage_path, SIGNED_URL_TTL, { download: outName });
        if (!signed?.signedUrl) continue;
        attachmentUrls.push(signed.signedUrl);
        attachedNames.push(outName);
      }
    }

    // urls → pass through ONLY leadconnectorhq/GHL download URLs (whitelist hosts).
    for (const u of (payload.attachments?.urls ?? [])) {
      if (typeof u !== "string" || !isGhlFileUrl(u)) continue;
      attachmentUrls.push(u);
      attachedNames.push(fileNameFromUrl(u));
    }

    const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
    const cc = Array.from(new Set([
      ...(payload.cc ?? []).map((e) => String(e).trim()).filter(emailOk),
      ...ALWAYS_CC,
    ]));
    const bcc = (payload.bcc ?? []).map((e) => String(e).trim()).filter(emailOk).slice(0, 10);

    const bodyHtml = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px;white-space:pre-wrap">${esc(bodyText)}</div>`;
    // Reply in the funder's existing email thread when one exists (e.g. answering
    // their stip request lands as a threaded Re: in their inbox, not a new email).
    let replyMessageId: string | undefined;
    try { replyMessageId = (await latestEmailMessageId(mCfg, contactId)) ?? undefined; } catch { /* best-effort */ }
    const sr = await sendEmailToContact(mCfg, contactId, subject, bodyHtml, {
      text: bodyText, emailCc: cc, emailBcc: bcc,
      attachments: attachmentUrls.length ? attachmentUrls : undefined,
      replyMessageId,
    });
    if (!sr.ok) return json({ error: `GHL send failed: ${sr.error}` }, 502);

    // Audit trail — same [re: …] marker the board parses, plus attachment list.
    try {
      const routingParts: string[] = [];
      if (cc.length) routingParts.push(`CC: ${cc.join(", ")}`);
      if (bcc.length) routingParts.push(`BCC: ${bcc.join(", ")}`);
      const routing = routingParts.length ? `[${routingParts.join(" · ")}] ` : "";
      const attachedStr = attachedNames.length ? ` [attached: ${attachedNames.join(", ")}]` : "";
      // Trailing marker lets poll-funder-replies phase 3 stamp [opened:…] later.
      const content = `[re: ${lender.company_name}] ${routing}${bodyText.slice(0, 500)}${attachedStr}${sendMarker(sr.data)}`;
      await db.from("activity_log").insert({
        entity_type: "deal", entity_id: dealId, interaction_type: "email",
        subject: `funder:email — ${subject}`, content, logged_by: caller.id,
      });
    } catch { /* best-effort */ }

    return json({ ok: true, sent: true, to, attached: attachedNames, messageId: sr.data?.messageId ?? null });
  }

  // Load the recipes for the selected lenders (may be empty → generic fallback).
  // `*` so a new recipe column (e.g. requires_industry_match) arrives here
  // without a second place to remember to edit.
  const { data: profileRows } = await db
    .from("funder_submission_profiles").select("*").in("lender_id", lenderIds);
  const recipeByLender = new Map<string, Recipe>(
    (profileRows ?? []).map((r) => [r.lender_id as string, r as Recipe]),
  );

  // Load the funders (names + email/portal fallbacks).
  const { data: lenders } = await db
    .from("lenders")
    .select("id, company_name, submission_email, submission_portal_url, ghl_contact_id")
    .in("id", lenderIds);
  const lenderById = new Map<string, Record<string, unknown>>(
    (lenders ?? []).map((l) => [l.id as string, l as Record<string, unknown>]),
  );

  // ── OPEN STANDING INSTRUCTIONS FROM THESE FUNDERS ─────────────────────────
  //
  // This is the guard at the point of harm. On 2026-09-17 Uplyft told us in
  // writing to stop using underwriting@uplyftcapital.com; on 2026-09-29
  // MF-2026-0366 and MF-2026-0385 both went there anyway and got silence. The
  // instruction existed in the database the whole time. Nothing read it HERE,
  // which is the only place that could have stopped the send.
  //
  // ⚠️ AN UNREADABLE CHECK IS NOT A PASSED CHECK. If this read fails we do not
  // quietly proceed as though the funder had nothing on file — that is the
  // precise failure shape being fixed. `directivesUnreadable` carries the
  // error through to the preview and the result so a human is told the guard
  // did not run, rather than being shown its silence as an all-clear.
  type OpenDirective = {
    id: string; lender_id: string; kind: string; summary: string;
    retired_email: string | null; new_email: string | null;
    evidence_quote: string; received_at: string | null; from_email: string | null;
  };
  const { data: directiveRows, error: directiveErr } = await db
    .from("funder_directives")
    .select("id, lender_id, kind, summary, retired_email, new_email, evidence_quote, received_at, from_email")
    .eq("status", "open")
    .in("lender_id", lenderIds)
    .order("received_at", { ascending: false });
  const directivesUnreadable = directiveErr?.message ?? null;
  const directivesByLender = new Map<string, OpenDirective[]>();
  for (const d of (directiveRows ?? []) as OpenDirective[]) {
    const list = directivesByLender.get(d.lender_id) ?? [];
    list.push(d);
    directivesByLender.set(d.lender_id, list);
  }

  /**
   * HARD BLOCK vs WARN — and the line between them is "can we PROVE it".
   *
   * BLOCK only when the resolved destination is an address an open directive
   * names as one to stop using (`retired_email`), whatever evidence produced
   * that row — the funder writing "stop sending submissions to X", or their
   * mail server permanently rejecting X. Neither is a judgement call: we are
   * about to send to exactly X, and the submission was going to a dead inbox
   * either way. The cost of a wrong block is one dismissal click by an admin;
   * the cost of a wrong send is a deal that sits silent for twelve days.
   *
   * WARN, never block, for everything else — portal-only, new required docs, a
   * changed contact, or an address change whose destination we could not read.
   * Those need a human to interpret, and a hard block on an interpretation
   * stops real deals going out on a detection we cannot verify. The processor
   * sees the funder's quote in the preview, next to the To line, before arming
   * the send.
   */
  function directiveBlockFor(lenderId: string, to: string): OpenDirective | null {
    const addr = (to ?? "").trim().toLowerCase();
    if (!addr) return null;
    for (const d of directivesByLender.get(lenderId) ?? []) {
      // KEYED ON retired_email, NOT ON kind.
      //
      // `retired_email` IS the claim "stop sending to this address" — it is the
      // only field the block has ever actually read, and gating it on
      // kind === 'submission_email_change' as well made the kind name, not the
      // claim, the thing that decides whether a send is refused.
      //
      // That matters now that a second writer produces the same claim from
      // different evidence: email-delivery-events turns a PERMANENT SMTP
      // rejection on the `to:` address (550 5.1.10 to
      // submissions@highlandhillcap.com) into exactly this — an address we can
      // prove mail does not reach. A bounce is not a funder "instruction", so
      // it will not be kind 'submission_email_change'; under the old test it
      // would have sat in the queue warning nobody while every send kept going
      // to the dead inbox. The same shape of hole this guard was built to
      // close, one field along.
      //
      // No-op for current data — of the 7 live rows, only the 4
      // submission_email_change ones carry a retired_email at all, and
      // use_portal / new_required_docs / contact_change always write null. So
      // this widens what CAN block without changing what DOES.
      if (d.retired_email && d.retired_email.trim().toLowerCase() === addr) return d;
    }
    return null;
  }

  // GHL is the email transport. Load creds once.
  let cfg: Awaited<ReturnType<typeof getGhlConfig>> | null = null;
  let ghlError: string | undefined;
  try { cfg = await getGhlConfig(db); } catch (e) { ghlError = e instanceof Error ? e.message : String(e); }

  const nowIso = new Date().toISOString();

  // ---------- TEST MODE: render recipes against a sample deal, email the admin ----------
  if (testMode) {
    const sampleDeal: Record<string, unknown> = {
      deal_number: "TEST-0000", deal_type: "mca", amount_requested: 50000,
      use_of_funds: "Working capital / inventory", vcf_active_positions: 1,
    };
    const sampleCustomer: Record<string, unknown> = {
      first_name: "Sample", last_name: "Merchant", business_name: "Acme Test LLC",
      email: "merchant@example.com", phone: "(555) 010-0000", ein: "12-3456789",
      industry: "Construction", address_state: "IN", time_in_business: 26,
      monthly_revenue: 60000, business_type: "Construction", use_of_funds: "Working capital",
    };
    const results: Array<Record<string, unknown>> = [];
    for (const lenderId of lenderIds) {
      const lender = lenderById.get(lenderId);
      const recipe = recipeByLender.get(lenderId);
      const tokens = buildTokens(sampleDeal, sampleCustomer, closer);
      tokens.doc_links = "(sample) Signed application — https://example.com/signed-app\n(sample) Bank statements — https://example.com/bank-statements";
      const subject = "[TEST] " + render(recipe?.subject_template || GENERIC_SUBJECT, tokens);
      const bodyText = render(recipe?.body_template || GENERIC_BODY, tokens) +
        `\n\n———\nThis is a RECIPE TEST for ${String(lender?.company_name ?? "this funder")}. No funder was contacted.`;
      const htmlBody = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px;white-space:pre-wrap">${esc(bodyText)}</div>`;

      let emailSent = false;
      let emailError: string | undefined;
      const to = closer.email; // FORCED to the logged-in admin — never a funder.
      if (!to) emailError = "your account has no email address";
      else if (!cfg) emailError = `GHL not configured: ${ghlError ?? "missing credentials"}`;
      else {
        const cr = await upsertContact(cfg, { email: to, firstName: closer.name || "Admin", tags: ["staff"], source: "Recipe Test" });
        const contactId = cr.data?.contact?.id;
        if (!contactId) emailError = `GHL upsert failed: ${cr.error ?? "no contact id"}`;
        else {
          const sr = await sendEmailToContact(cfg, contactId, subject, htmlBody, { text: bodyText, emailCc: Array.from(new Set([...(recipe?.cc_emails ?? []), ...ALWAYS_CC])) });
          emailSent = sr.ok;
          if (!sr.ok) emailError = `GHL send failed: ${sr.error}`;
        }
      }
      results.push({
        lenderId, name: lender?.company_name, method: recipe?.method ?? "email",
        status: emailSent ? "sent" : "send_failed", to, error: emailError,
        usedRecipe: !!recipe, subject,
      });
    }
    return json({ ok: true, test: true, sentTo: closer.email, results });
  }

  // ---------- NORMAL MODE ----------
  const dealId = payload.dealId!;
  const { data: deal, error: dErr } = await db
    .from("deals")
    .select("id, deal_number, deal_type, amount_requested, use_of_funds, status, customer_id, ghl_contact_id, ai_business_summary, vcf_active_positions, vcf_total_balance, vcf_daily_debit, vcf_current_funders, vcf_hardship_reason")
    .eq("id", dealId).maybeSingle();
  if (dErr || !deal) return json({ error: `deal not found: ${dErr?.message ?? dealId}` }, 404);

  // A PROCESSOR WORKS THE WHOLE BOARD, so ownership never gates them (owner
  // ruling 2026-09-16). The three other action paths in this file already carry
  // this exemption; THIS one — the actual send — did not, so a processor could
  // open any deal, pick funders, build the package, and get
  // "Forbidden — this deal isn't assigned to you" on the click that mattered.
  // Reported live 2026-09-30: Kristine (processor) submitting EZ Lawn
  // MF-2026-0418, which is assigned to Catherine.
  if (callerRole === "closer") {
    const { data: proc } = await db.rpc("is_processor", { uid: caller.id });
    if (!proc) {
      const { data: owns } = await db.rpc("closer_owns_deal", { uid: caller.id, d_id: dealId });
      if (!owns) return json({ error: "Forbidden — this deal isn't assigned to you" }, 403);
    }
  }

  // ── SUBMIT GATES (owner rulings, 2026-12-29) ──────────────────────────────
  //
  //   1. No statements, no submission — 4 months, from the newest underwriting
  //      run's month count. Cannot be overridden.
  //   2. No Product Fit result, no submission — the FULL run only
  //      (deal_underwriting.product_fit). Cannot be overridden.
  //   3. Product Fit says nothing fits → a named admin's override with a reason.
  //   4. Bank numbers, voided check and photo ID belong to the Fund step and
  //      never hold up a submission (see the stips guard below).
  //
  // ALL OF IT IS OFF IN LEGACY MODE — a "legacy" that was actually READ. In
  // legacy NOT ONE of the reads below runs and no branch below behaves
  // differently.
  //
  // A SETTING THAT CANNOT BE READ IS NOT LEGACY (2026-12-30, after the cutover).
  // It used to be: a failed read, a missing row or an unexpected value quietly
  // switched every gate below OFF, so a file with no statements could go to a
  // funder because one settings read timed out. Now the request stops and says
  // the setting could not be read. Nothing is previewed as cleared, nothing is
  // submitted.
  //
  // The rules themselves are _shared/submitGates.ts — the same file, byte for
  // byte, that the Submit panel renders from, so the screen and this refusal
  // cannot disagree.
  const { data: modeRow, error: modeErr } = await db
    .from("platform_settings").select("value").eq("key", "application_send_mode").maybeSingle();
  const modeRead = parseSendModeRow(modeRow as { value?: unknown } | null, modeErr);
  if (!modeRead.ok) {
    return json({
      error: `We could not read which application the team is using — ${modeRead.why} — so the submission rules could not be checked. Nothing was submitted. Try again in a minute; if it keeps happening, tell an admin.`,
      reason: "mode_unreadable",
    }, 503);
  }
  const teamMode: SubmitGateMode = modeRead.mode;
  const gateMode: SubmitGateMode = teamMode !== "legacy" ? teamMode : payload.enforceSubmitGates === true ? "both" : "legacy";
  const gated = gateMode !== "legacy";
  let submitGates: SubmitGateResult = evaluateSubmitGates({
    mode: "legacy", run: { ok: true, value: null }, attempt: { ok: true, value: null }, overrides: { ok: true, value: [] },
  });
  if (gated) {
    // Three reads, and each failure is carried as "could not read" — never as
    // an empty answer. An empty underwriting read here would otherwise print
    // "never underwritten" over a deal that has four clean runs.
    const [runRes, attRes, ovrRes] = await Promise.all([
      db.from("deal_underwriting").select("version, created_at, metrics, per_statement, product_fit")
        .eq("deal_id", dealId).order("version", { ascending: false }).limit(1).maybeSingle(),
      db.from("deal_underwriting_attempts").select("started_at, finished_at, outcome, detail, underwriting_id")
        .eq("deal_id", dealId).order("started_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("deal_submit_overrides").select("kind, lender_id, by_name, reason, confirmed_months, created_at")
        .eq("deal_id", dealId).order("created_at", { ascending: false }),
    ]);
    const asRead = <T>(res: { data: unknown; error: { message: string } | null }, fallback: T): Read<T> =>
      res.error ? { ok: false, why: res.error.message } : { ok: true, value: (res.data ?? fallback) as T };
    submitGates = evaluateSubmitGates({
      mode: gateMode,
      run: asRead<UwRunRow | null>(runRes, null),
      attempt: asRead<UwAttemptRow | null>(attRes, null),
      overrides: ovrRes.error || ovrRes.data == null
        ? { ok: false, why: ovrRes.error?.message ?? "the read came back empty" }
        : { ok: true, value: ovrRes.data as OverrideRow[] },
      lenderIds,
      lenderNames: Object.fromEntries(lenderIds.map((id) => [id, (lenderById.get(id)?.company_name as string | undefined) ?? "a selected funder"])),
    });
  }

  const { data: customer } = await db.from("customers").select("*").eq("id", deal.customer_id).maybeSingle();
  const c = (customer ?? {}) as Record<string, unknown>;

  // BANK-VERIFIED REVENUE, IF WE HAVE IT.
  //
  // Until now this function never opened deal_underwriting, so the "Monthly
  // revenue:" line in every submission we have ever sent was
  // customers.monthly_revenue — the merchant's own claim — printed unlabelled
  // as though it were our figure. On MF-2026-0418 that put "$150,000" in front
  // of Cashable while our own v4 run had computed $127,740 from the statements.
  // The funder parses the same statements we do, so an unlabelled number we
  // have not verified is a number they will catch.
  const { data: uwRow } = await db
    .from("deal_underwriting")
    .select("metrics, version")
    .eq("deal_id", dealId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  const uwMetrics = (uwRow?.metrics ?? null) as Record<string, unknown> | null;
  const verifiedRevRaw = uwMetrics?.true_avg_monthly_revenue;
  // ⚠ `Number.isFinite(Number(x))` ACCEPTS null, because Number(null) === 0.
  // So an explicit JSON null in metrics — "we could not determine this" — became
  // a bank-VERIFIED revenue of $0 in a paragraph sent to a funder. (undefined is
  // safe only by accident: Number(undefined) is NaN.) buildTokens already has the
  // honest branch for null — "(merchant-stated, not yet bank-verified)" — it was
  // simply unreachable. Accept a real number and nothing else.
  const verifiedRev = typeof verifiedRevRaw === "number" && Number.isFinite(verifiedRevRaw)
    ? verifiedRevRaw
    : null;

  // IS THE NARRATIVE STILL TRUE? The Deal Overview is prose we wrote once and
  // never revisited. On MF-2026-0418 it said "no negative days" — correct
  // against underwriting v2 — and was emailed four days after v4 found 19.
  // A stale paragraph in front of a funder who is about to read the same
  // statements is worse than no paragraph, so a stale one is OMITTED and the
  // caller is told. Shared definition, so the picker's warning and this
  // refusal can never disagree.
  const { data: staleRow } = await db.rpc("deal_narrative_staleness", { p_deal_id: dealId });
  const stale = Array.isArray(staleRow) ? staleRow[0] : staleRow;
  const narrativeIsStale = Boolean(stale?.is_stale);
  const narrativeStaleReason = (stale?.reason as string | null) ?? null;
  const rawBizSummaryExists =
    !!((deal as Record<string, unknown>).ai_business_summary as string | null)?.trim();

  // All docs on file for this deal's customer, grouped by type. REJECTED rows are
  // excluded: that status is how a mis-filed document (another business's
  // statements, a byte-duplicate) is taken off a deal without deleting it, and a
  // rejected file must never ride to a funder or satisfy the signed-app gate.
  const { data: docRows } = await db
    .from("customer_documents")
    .select("id, document_type, filename, storage_path, status, file_size, mime_type, external_ref")
    .eq("customer_id", deal.customer_id)
    .neq("status", "rejected");
  const docsByType = new Map<string, DocRow[]>();
  for (const d of (docRows ?? []) as DocRow[]) {
    const arr = docsByType.get(d.document_type) ?? [];
    arr.push(d);
    docsByType.set(d.document_type, arr);
  }

  // ── CONFIRMED INDUSTRY CLASSIFICATIONS FOR THIS DEAL ──────────────────────
  //
  // Bitty Advance's own New Applications page: "Selecting accurate Industry
  // classification affects your approval. If you enter an inaccurate Industry
  // classification, it can hurt your customer experience or incorrectly
  // decline a deal that should be approved" — and "Industry can be the
  // difference between 16% commission and an auto-decline." Their worked
  // example: a business with "Excavation" in the name filed as "Construction -
  // Residential Remodeler" rather than "Site prep contractor" gets "1.65
  // paying 10% instead of 1.55 paying 16%."
  //
  // So for a funder whose recipe sets `requires_industry_match`, the pick is a
  // priced term of the deal and a guess is worth six commission points. A
  // human writes down the NAICS code and the exact dropdown label first, or we
  // do not submit. The flag lives on the recipe, never on a lender id in here.
  //
  // ⚠️ AN UNREADABLE CHECK IS NOT A PASSED CHECK — same rule as the directives
  // read above. If this query errors we must not render it as "nobody
  // confirmed the industry", which would accuse a colleague of not doing work
  // they may well have done. `industryUnreadable` carries the error through so
  // the refusal says the record could not be READ.
  type IndustryRow = {
    deal_id: string; lender_id: string; naics_code: string;
    naics_title: string; funder_category: string; confirmed_at: string | null;
  };
  const { data: industryRows, error: industryErr } = await db
    .from("deal_industry_classification")
    .select("deal_id, lender_id, naics_code, naics_title, funder_category, confirmed_at")
    .eq("deal_id", dealId);
  const industryUnreadable = industryErr?.message ?? null;
  const industryByLender = new Map<string, IndustryRow>(
    ((industryRows ?? []) as IndustryRow[]).map((r) => [r.lender_id, r]),
  );

  // --- Optional pick-and-choose attachment set. A non-empty documentIds means
  // "attach exactly these app-side docs". HARD GATE (same as message_funder):
  // every requested id must belong to THIS deal's customer, or 403. The query
  // above is already scoped to deal.customer_id, so any requested id missing
  // from it is either a foreign customer's doc or a bad id. The gates below
  // (signed-app 422, stips guard) still read the FULL inventory — deselecting a
  // doc narrows what attaches, it never relaxes a gate. ---
  const requestedDocIds = Array.from(new Set((payload.documentIds ?? []).filter(Boolean)));
  if (requestedDocIds.length) {
    const onFile = new Set(((docRows ?? []) as DocRow[]).map((d) => d.id));
    if (requestedDocIds.some((id) => !onFile.has(id))) {
      return json({ error: "One or more documents don't belong to this deal's merchant." }, 403);
    }
  }
  const selectedDocIds = requestedDocIds.length ? new Set(requestedDocIds) : null;

  // --- Merchant docs uploaded GHL-side. Bank statements and stips usually come
  // in through the GHL upload form and live on the contact's FILE_UPLOAD custom
  // fields, NOT Supabase storage. Fetch them once (contact-level, same for every
  // funder) and split into bank vs. other-stips. The leadconnectorhq download
  // URLs are public (307 → short-lived signed GCS link), so we hand them to the
  // funder directly — no server-side proxy needed. ---
  interface GhlFile { name: string; url: string; ref: string; size: number | null }
  const ghlBank: GhlFile[] = [];
  const ghlStips: GhlFile[] = [];
  const ghlContactId = (deal.ghl_contact_id as string | null) ?? (c.ghl_contact_id as string | null) ?? null;
  if (ghlContactId && cfg) {
    try {
      for (const f of await listContactFileUploads(cfg, ghlContactId)) {
        const bucket = /bank/i.test(f.field) ? ghlBank : ghlStips;
        // `ref` is the GHL file's own uuid — the same value a Supabase copy carries
        // as customer_documents.external_ref. Carrying it is what makes the
        // double-attach detectable without downloading anything.
        for (const file of f.files) {
          if (file.url) bucket.push({ name: file.name, url: file.url, ref: file.ref, size: file.size });
        }
      }
    } catch { /* best-effort — Supabase docs still attach if GHL peek fails */ }
  }
  // GHL uploads count toward the stips guard too (mirrors the FunderPicker's
  // package check): a bank field satisfies bank_statement; any other stip field
  // satisfies id / voided_check (the upload form can't tag the exact type).
  const ghlPresentTypes = new Set<string>();
  if (ghlBank.length) ghlPresentTypes.add("bank_statement");
  if (ghlStips.length) { ghlPresentTypes.add("id"); ghlPresentTypes.add("voided_check"); }

  // ---------- SHARED RENDER/GATHER PIPELINE (single source of truth) ----------
  // Both action:"preview" and the real send run EXACTLY this per-lender code:
  // recipe resolution, the stips gate, doc gathering with real attach-vs-link
  // decisions, and subject/body render. It performs NO GHL send and NO
  // deal_submissions write — the caller owns those (preview → return, send →
  // dispatch). Signed doc URLs are read-only, so minting them for a preview is
  // safe. This guarantees the preview is the TRUTH: what you see is what sends.
  interface Rendered {
    lenderId: string; name: string; method: Method; recipe?: Recipe;
    isPortalOnly: boolean;
    to: string; cc: string[];
    subject: string; bodyText: string; bodyHtml: string;
    docs: Array<{ label: string; filename: string; delivery: "attached" | "link" }>;
    attachmentUrls: string[]; attachedNames: string[]; docLinkLines: string[];
    sentPayload: Record<string, unknown>;
    /**
     * The recipe's `special_instructions`, for the HUMAN running the send.
     * Internal. It is deliberately not part of `bodyText` or `bodyHtml`.
     */
    internalNote: string | null;
    docsWarning?: string;
    blocked?: string[]; blockedLabels?: string[];
    /** Every OPEN standing instruction on file for this funder (warn-level). */
    directives: OpenDirective[];
    /** Set when `to` is an address a directive says to stop using — HARD BLOCK. */
    directiveBlock: OpenDirective | null;
    /** Non-null when the directive check could not be RUN. Not an all-clear. */
    directivesUnreadable: string | null;
    /**
     * Set when this funder requires a confirmed industry classification and we
     * either have none on file or could not READ the table — HARD BLOCK.
     * `unreadable` says which of those two it is, because they call for
     * opposite next steps: one is "go confirm the industry", the other is "the
     * check did not run, fix that before trusting this screen".
     */
    industryBlock: { reason: string; unreadable: boolean } | null;
  }

  async function renderForLender(lenderId: string): Promise<Rendered> {
    const lender = lenderById.get(lenderId) ?? { id: lenderId, company_name: "Funder" };
    const name = (lender.company_name as string) ?? "Funder";
    const recipe = recipeByLender.get(lenderId);
    const method = (recipe?.method ?? (lender.submission_email ? "email" : (lender.submission_portal_url ? "portal" : "email"))) as Method;
    const isPortalOnly = method === "portal";
    const to = recipe?.to_email || (lender.submission_email as string) || "";
    // Effective CC the funder actually gets — recipe CC plus the always-on owner.
    const cc = Array.from(new Set([...(recipe?.cc_emails ?? []), ...ALWAYS_CC]));

    // Standing instructions resolved BEFORE the stips gate, so a funder with a
    // dead inbox still reports it even when the package is also short a doc.
    // Two separate reasons not to send must not hide each other.
    const directiveBlock = directiveBlockFor(lenderId, to);
    // WARN ONLY ON WHAT IS NOT ALREADY DONE. A funder's onboarding email naming
    // the submissions inbox we were set up from is a true directive and a
    // useless warning — 9 of the 12 funders with a detected address instruction
    // are in exactly that state. Warning on all of them would put a permanent
    // amber banner on most previews, and a banner that is always there is one
    // nobody reads: the same failure as the 'other' bucket, one layer out.
    // Mirrors funder_directives_actionable.needs_action, computed against the
    // destination THIS render resolved rather than a stored flag.
    const directives = (directivesByLender.get(lenderId) ?? []).filter((d) => {
      if (d.id === directiveBlock?.id) return false; // rendered as the block
      if (d.kind !== "submission_email_change" || !d.new_email) return true;
      return d.new_email.trim().toLowerCase() !== (to ?? "").trim().toLowerCase();
    });

    // --- Stips guard: every required stip must be on file before we send.
    // voided_check NEVER blocks (a bank-portal screenshot satisfies it) — mirrors
    // the FunderPicker's client-side rule. Owner overrides (stipOverrides[lenderId])
    // waive specific slugs for THIS funder only — those skip the gate and get named
    // in an honest "to follow" line below; everything else still hard-blocks. ---
    // Ruling 4 (gated modes only): photo ID is a Fund-step document too, so a
    // recipe that lists it no longer holds the submission. Legacy is unchanged.
    const requiredStips = (recipe?.required_stips ?? []).filter((s) => s !== "voided_check" && !(gated && s === "id"));
    const waived = new Set(stipOverrides[lenderId] ?? []);
    const allMissing = requiredStips.filter((slug) => !(docsByType.get(slug)?.length) && !ghlPresentTypes.has(slug));
    const waivedMissing = allMissing.filter((slug) => waived.has(slug));
    const missing = allMissing.filter((slug) => !waived.has(slug));

    // --- Industry gate: a funder who prices off the industry classification
    // does not get a guess. There is no override here on purpose — the stips
    // overrides exist because a missing document can honestly follow under
    // separate cover, whereas the industry value is typed into THIS
    // application and is either right or it costs six points.
    //
    // Resolved as its own reason so it cannot hide behind a missing stip, and
    // a missing stip cannot hide behind it. The two are composed below.
    let industryBlock: { reason: string; unreadable: boolean } | null = null;
    if (recipe?.requires_industry_match) {
      const row = industryByLender.get(lenderId);
      if (industryUnreadable) {
        // NOT "not confirmed". We do not know whether it is confirmed.
        industryBlock = {
          unreadable: true,
          reason:
            `Industry classification could not be READ for ${name}, so this check did not run ` +
            `(${industryUnreadable}). This is not a finding that nobody confirmed it — it is a ` +
            `finding that we cannot tell. ${name} prices the deal off the industry we select, ` +
            `so the send is held until the record can be read.`,
        };
      } else if (!row) {
        industryBlock = {
          unreadable: false,
          reason:
            `${name} requires a confirmed industry classification before submission and none is ` +
            `on file for this deal. Confirm the merchant's NAICS code and the exact industry ` +
            `value you will select in ${name}'s application. Their own guidance: an inaccurate ` +
            `classification "can hurt your customer experience or incorrectly decline a deal ` +
            `that should be approved" — their example is 1.65 paying 10% instead of 1.55 paying 16%.`,
        };
      }
    }

    // Compose BOTH refusals. `blocked` stays undefined when neither fired —
    // every consumer tests `R.blocked` for truthiness, and an empty array is
    // truthy, so an always-present array would block every send.
    const blockedReasons = [...missing, ...(industryBlock ? ["industry_match"] : [])];
    const blockedLabels = [
      ...missing.map(docLabel),
      ...(industryBlock ? [industryBlock.reason] : []),
    ];
    if (blockedReasons.length > 0) {
      return {
        lenderId, name, method, recipe, isPortalOnly, to, cc,
        subject: "", bodyText: "", bodyHtml: "",
        docs: [], attachmentUrls: [], attachedNames: [], docLinkLines: [],
        sentPayload: {}, blocked: blockedReasons, blockedLabels,
        // A blocked funder still shows its recipe note in the preview — that
        // note is often exactly what explains the block.
        internalNote: recipe?.special_instructions?.trim() || null,
        directives, directiveBlock, directivesUnreadable, industryBlock,
      };
    }

    // --- Gather docs. Every doc becomes a secure link; per the recipe's
    // attachment_mode we ALSO attach the actual files (GHL fetches the signed
    // URL at send time). Oversized sets fall back to link-only so a send never
    // fails on the ~25MB email cap.
    //
    // THE SAME DOCUMENT USED TO ARRIVE TWICE. A merchant's statements reach us by
    // two routes: they upload them to the GHL contact, and `ingestGhlDocuments`
    // mirrors those bytes into `customer_documents`. This loop walked both routes
    // and attached both. MF-2026-0366 went to Highland Hill and to Uplyft with
    // SIX bank-statement attachments covering THREE months — June/July/August
    // twice each, verified byte-identical (sha256 of the Supabase copy equals the
    // sha256 of the GHL copy for all three). The fix is in the GATHER, not a
    // filter on the result: a GHL upload is dropped only when the very Supabase
    // copy of it is already in this submission, proven by its own uuid.
    // ---
    const attachSlugs = recipe?.attach_docs?.length ? recipe.attach_docs : ["application", "bank_statement"];
    const mode = recipe?.attachment_mode ?? "both";
    const wantAttach = mode === "attachments" || mode === "both";
    const wantLinks = mode === "links" || mode === "both";
    const docLinkLines: string[] = [];
    const docLinkHtml: string[] = [];
    const attachmentUrls: string[] = [];
    const attachedNames: string[] = [];
    // Per-doc delivery record for the preview UI (attached vs link — exactly what
    // the server decided, cap included).
    const docs: Array<{ label: string; filename: string; delivery: "attached" | "link" }> = [];
    let attachBytes = 0;
    // Audit records for sent_payload. The funder gets clean names; WE keep the
    // merchant's, plus the evidence behind every collapse and every near-miss we
    // deliberately did NOT collapse.
    const attachmentLedger: Array<Record<string, unknown>> = [];
    const collapsedDuplicates: Array<Record<string, unknown>> = [];
    const sameNameKept: Array<Record<string, unknown>> = [];
    const unnormalizedNames: string[] = [];
    // Documents whose type neither the stored MIME nor the original name
    // revealed, so the outbound name carries NO extension. Named out loud rather
    // than guessed at — a part that claims .pdf and is not one is worse at a
    // gateway than a part with no suffix.
    const unknownTypeNames: string[] = [];
    const usedOutboundNames = new Set<string>();
    const hashBudget: HashBudget = { files: 0, bytes: 0 };
    const dealNo = (deal as Record<string, unknown>).deal_number as string | null;
    // Add a signed URL as an attachment if there's room; return whether attached.
    // The size is VERIFIED before it counts: a DB file_size when present, else a
    // HEAD probe. A size we cannot learn never attaches — link instead.
    const tryAttach = async (url: string, fname: string, size?: number | null): Promise<boolean> => {
      if (!wantAttach) return false;
      if (attachmentUrls.length >= MAX_ATTACH_COUNT) return false;
      let sz = Number(size) || 0;
      if (!sz) sz = (await resolveAttachmentSize(url, cfg?.apiKey ?? null)) ?? 0;
      if (!sz) return false; // UNKNOWN size — never gamble the whole email on it
      if (attachBytes + sz > MAX_ATTACH_BYTES) return false; // over budget → link
      attachmentUrls.push(url);
      attachedNames.push(fname);
      attachBytes += sz;
      return true;
    };

    // ---- STEP 1: the app-side candidates, in recipe order ----
    interface AppCand { d: DocRow; slug: string; size: number; hash?: string | null }
    const appCands: AppCand[] = [];
    for (const slug of attachSlugs) {
      for (const d of (docsByType.get(slug) ?? [])) {
        // Pick-and-choose: when a selection was passed, skip anything not in it.
        if (selectedDocIds && !selectedDocIds.has(d.id)) continue;
        appCands.push({ d, slug, size: Number(d.file_size) || 0 });
      }
    }

    // ---- STEP 2: collapse app-side rows that hold the SAME BYTES ----
    // Two `customer_documents` rows can be one document uploaded twice under
    // different names (portal upload + GHL mirror of the same statement, a
    // re-scan, a rename). Only a byte-length tie makes that possible, so only a
    // byte-length tie is worth a download. Different length ⇒ different file ⇒
    // both ride, whatever they are called.
    const sizeGroups = new Map<number, AppCand[]>();
    for (const cand of appCands) {
      if (!cand.size) continue;
      const g = sizeGroups.get(cand.size);
      if (g) g.push(cand); else sizeGroups.set(cand.size, [cand]);
    }
    const hashOfApp = async (cand: AppCand): Promise<string | null> => {
      if (cand.hash !== undefined) return cand.hash;
      const { data: probe } = await db.storage.from(DOC_BUCKET)
        .createSignedUrl(cand.d.storage_path, SIGNED_URL_TTL);
      cand.hash = probe?.signedUrl
        ? await hashAttachment(probe.signedUrl, cfg?.apiKey ?? null, hashBudget, cand.size)
        : null;
      return cand.hash;
    };
    const droppedAppIds = new Set<string>();
    for (const group of sizeGroups.values()) {
      if (group.length < 2) continue;
      const byHash = new Map<string, AppCand>();
      for (const cand of group) {
        const h = await hashOfApp(cand);
        // An unreadable file is NOT a duplicate. Leave it in and say so.
        if (!h) continue;
        const keeper = byHash.get(h);
        if (!keeper) { byHash.set(h, cand); continue; }
        droppedAppIds.add(cand.d.id);
        collapsedDuplicates.push({
          kept: keeper.d.filename ?? keeper.d.id,
          dropped: cand.d.filename ?? cand.d.id,
          proof: "sha256", hash: h, source: "customer_documents",
        });
      }
      // Same byte length, different bytes — genuinely different documents that
      // merely look alike. Recorded so the blemish is never mistaken for a bug.
      const distinct = new Set(group.map((g) => g.hash).filter(Boolean));
      if (distinct.size > 1) {
        sameNameKept.push({
          reason: "same byte length, different sha256 — both kept",
          files: group.map((g) => g.d.filename ?? g.d.id),
        });
      }
    }
    const keptApp = appCands.filter((cand) => !droppedAppIds.has(cand.d.id));

    // ---- STEP 3: the app-side attachments, under FUNDER-SAFE names ----
    // `attachments` on GHL's send is an array of URL STRINGS — every example in
    // their API docs, no object-with-a-name shape exists — so GHL fetches each
    // URL and names the MIME part from the HTTP response. `attachedNames` below
    // is therefore NOT what the funder sees; it only ever fed the body footer.
    //
    // What the funder actually saw, from the raw MIME of the MF-2026-0366
    // delivery to submissions@highlandhillcap.com (2026-09-29), is worse than a
    // bad name:
    //   Content-Disposition: attachment; filename="attached file"        x4
    //   Content-Disposition: attachment; filename="June statement 2026"  x3
    // Four parts named identically, and not one with an extension. Our signed
    // URLs served no Content-Disposition at all, so GHL fell back to "attached
    // file"; the leadconnector URLs served `inline; filename="…2026.pdf"` and GHL
    // propagated the stem without the suffix.
    //
    // Supabase honours `download=<name>`, which makes the signed URL answer
    // `Content-Disposition: attachment; filename=…; filename*=UTF-8''…` — the one
    // lever we have on the name, verified live against this bucket. So every
    // attachment we host is named for what the document IS, and the merchant's
    // own name stays in sent_payload where an audit trail belongs.
    //
    // NOT YET ESTABLISHED: whether GHL preserves the extension from an
    // `attachment` disposition, given it dropped one from an `inline` disposition.
    // If it strips regardless, these names arrive descriptive but extensionless —
    // still strictly better than four identical "attached file" parts, and still
    // short of safe. It takes one self-addressed send to read off the wire.
    let appLinkCount = 0; // app-side signed-application copies actually linked
    // A sequence suffix only earns its place when there is something to
    // disambiguate — "MF-2026-0366_Signed_Application.pdf", not "..._01.pdf".
    const perTypeTotal = new Map<string, number>();
    for (const cand of keptApp) perTypeTotal.set(cand.slug, (perTypeTotal.get(cand.slug) ?? 0) + 1);
    const perTypeIndex = new Map<string, number>();
    for (const cand of keptApp) {
      const { d, slug } = cand;
      const rawName = d.filename ?? "";
      const originalName = repairMojibake(rawName);
      const idx = (perTypeIndex.get(slug) ?? 0) + 1;
      perTypeIndex.set(slug, idx);
      const outName = safeAttachmentName({
        dealNumber: dealNo, docType: slug, originalName: originalName || `${slug}.pdf`,
        mime: d.mime_type ?? null,
        index: (perTypeTotal.get(slug) ?? 1) > 1 ? idx : 0,
      }, usedOutboundNames);
      const { data: signed } = await db.storage.from(DOC_BUCKET)
        .createSignedUrl(d.storage_path, SIGNED_URL_TTL, { download: outName });
      const url = signed?.signedUrl;
      if (!url) continue;
      const label = `${docLabel(slug)} (${outName})`;
      docLinkLines.push(`${label} — ${url}`);
      docLinkHtml.push(`<li><a href="${url}">${esc(label)}</a></li>`);
      if (!/\.[A-Za-z0-9]{1,5}$/.test(outName)) unknownTypeNames.push(outName);
      const attached = await tryAttach(url, outName, cand.size);
      docs.push({ label: docLabel(slug), filename: outName, delivery: attached ? "attached" : "link" });
      attachmentLedger.push({
        outbound: outName, original: originalName, type: slug, source: "customer_documents",
        documentId: d.id, bytes: cand.size || null,
        ...(rawName && rawName !== originalName ? { originalAsStored: rawName } : {}),
      });
      if (slug === "application") appLinkCount++;
    }

    // ---- STEP 4: the GHL-side uploads, minus the ones already above ----
    // Only include a group the recipe actually asked for: bank statements when
    // the recipe wants bank_statement, the stips bundle when it wants any
    // non-bank stip.
    const wantsBank = attachSlugs.includes("bank_statement");
    const wantsStips = attachSlugs.some((s) => !["application", "signed_application", "bank_statement"].includes(s));
    // Every GHL uuid we are ALREADY sending a Supabase copy of. Scoped to what is
    // actually in this submission, never to the whole document inventory: a GHL
    // file whose mirror the closer deselected, or whose mirror this recipe does
    // not ask for, must still ride — dropping it would LOSE a document, which is
    // the one outcome neither fix is allowed to produce.
    const attachedRefs = new Set(
      keptApp.map((cand) => cand.d.external_ref).filter((r): r is string => !!r),
    );
    const keptAppBySize = new Map<number, AppCand[]>();
    for (const cand of keptApp) {
      if (!cand.size) continue;
      const g = keptAppBySize.get(cand.size);
      if (g) g.push(cand); else keptAppBySize.set(cand.size, [cand]);
    }
    /** Is this live GHL upload the same document as something already attached? */
    const ghlIsDuplicate = async (f: GhlFile): Promise<Record<string, unknown> | null> => {
      // (a) IDENTITY — free and exact. This is the MF-2026-0366 case.
      if (f.ref && attachedRefs.has(f.ref)) {
        return { proof: "ghl_external_ref", ref: f.ref };
      }
      // (b) BYTES — only when a byte-length tie makes a duplicate possible.
      const twins = f.size ? (keptAppBySize.get(f.size) ?? []) : [];
      if (!twins.length) return null;
      const mine = await hashAttachment(f.url, cfg?.apiKey ?? null, hashBudget, f.size ?? 0);
      if (!mine) return null; // unreadable ≠ identical
      for (const t of twins) {
        const theirs = await hashOfApp(t);
        if (theirs && theirs === mine) {
          return { proof: "sha256", hash: mine, twin: t.d.filename ?? t.d.id };
        }
      }
      sameNameKept.push({
        reason: "GHL upload shares a byte length with an attached document but not its sha256 — both kept",
        file: f.name,
      });
      return null;
    };
    const pushGroup = async (heading: string, files: GhlFile[]) => {
      const fresh: GhlFile[] = [];
      for (const f of files) {
        const dup = await ghlIsDuplicate(f);
        if (dup) {
          collapsedDuplicates.push({
            dropped: repairMojibake(f.name), source: "ghl_contact_upload", ...dup,
          });
          continue;
        }
        fresh.push(f);
      }
      if (!fresh.length) return;
      docLinkLines.push(`${heading} (${fresh.length}):`);
      for (const f of fresh) {
        // A GHL-hosted file is served by GHL, so its Content-Disposition — and
        // therefore the funder-facing filename — is GHL's to set, not ours. We
        // cannot normalise this one; say so rather than imply we did.
        const shown = repairMojibake(f.name);
        docLinkLines.push(`  ${shown} — ${f.url}`);
        const attached = await tryAttach(f.url, shown, f.size);
        docs.push({ label: heading, filename: shown, delivery: attached ? "attached" : "link" });
        if (attached) unnormalizedNames.push(shown);
        attachmentLedger.push({
          outbound: shown, original: shown, type: heading, source: "ghl_contact_upload",
          ghlRef: f.ref, bytes: f.size, nameNormalized: false,
        });
      }
      docLinkHtml.push(
        `<li>${esc(heading)} (${fresh.length}):<ul style="margin:2px 0">` +
        fresh.map((f) => `<li><a href="${f.url}">${esc(repairMojibake(f.name))}</a></li>`).join("") + `</ul></li>`,
      );
    };
    if (wantsBank) await pushGroup("Bank statements", ghlBank);
    if (wantsStips) await pushGroup("Stips documents", ghlStips);

    // Signed application PDFs live in GHL Documents & Contracts (e-sign), which is
    // API scope-blocked — we cannot fetch them. If the recipe wants the signed
    // application and no app-side copy exists, say so honestly and warn the closer.
    let docsWarning: string | undefined;
    // The picker already surfaces docsWarning, so the dropped narrative rides
    // the same channel rather than inventing a second one nobody renders.
    if (narrativeIsStale && rawBizSummaryExists) {
      docsWarning = `Deal Overview omitted — ${narrativeStaleReason ?? "the narrative is out of date"}. Re-run the funder match to regenerate it.`;
    }
    // A GHL-hosted attachment keeps whatever name GHL stored for it, and GHL is
    // exactly where the mojibake lives. Importing the merchant's uploads (Step 6
    // → "Import GHL uploads") gives us a Supabase copy whose outbound name we
    // control, so name the condition instead of leaving it invisible.
    if (unnormalizedNames.length) {
      const note = `${unnormalizedNames.length} attachment${unnormalizedNames.length === 1 ? "" : "s"} ` +
        `still carr${unnormalizedNames.length === 1 ? "ies" : "y"} the merchant's own filename ` +
        `(served by GHL, so we can't rename it): ${unnormalizedNames.join(", ")}. ` +
        `Import the GHL uploads to give them clean funder-facing names.`;
      docsWarning = docsWarning ? `${docsWarning} ${note}` : note;
    }
    if (unknownTypeNames.length) {
      const note = `${unknownTypeNames.length} attachment${unknownTypeNames.length === 1 ? "" : "s"} ` +
        `ha${unknownTypeNames.length === 1 ? "s" : "ve"} no file extension — we don't know the file type ` +
        `(no stored MIME type, nothing in the original name) and won't guess one: ${unknownTypeNames.join(", ")}.`;
      docsWarning = docsWarning ? `${docsWarning} ${note}` : note;
    }
    const wantsApp = attachSlugs.some((s) => s === "application" || s === "signed_application");
    if (wantsApp && appLinkCount === 0) {
      docLinkLines.push("Signed application: attached separately / available on request");
      docLinkHtml.push(`<li>Signed application: attached separately / available on request</li>`);
      docsWarning = "signed application not auto-attached — forward it from GHL";
    }

    // Body doc section: for attachments-only mode, point to the attachments
    // instead of listing links; links + both keep the link list.
    const docLinksText = !wantLinks
      ? (attachedNames.length ? `See attached: ${attachedNames.join(", ")}` : "(documents attached)")
      : (docLinkLines.length ? docLinkLines.join("\n") : "(documents will be sent on request)");

    // --- Render the recipe (subject + body) ---
    const tokens = buildTokens(deal as Record<string, unknown>, c, closer, verifiedRev);
    tokens.doc_links = docLinksText;
    const subject = render(recipe?.subject_template || GENERIC_SUBJECT, tokens);
    let bodyText = render(recipe?.body_template || GENERIC_BODY, tokens);
    // `special_instructions` IS NOT FUNDER-FACING AND NEVER GOES ON THE WIRE.
    //
    // It used to be appended here, and to the HTML body below. It is our own
    // note to ourselves about how to submit to this funder, and across the
    // book it holds: our commission split with them (1 West — "we earn 50% of
    // 1WEST compensation"; ROK — "we earn 20% of ROK upfront revenue"), their
    // buy rates read back to them (Bizcap 1.27, Reliance 1.28), our own margin
    // mechanics (Diesel's factor-rate reduction per point), "PENDING APPROVAL
    // — do not submit" holds, and in one case a complaint that the funder did
    // not receive our files, addressed to that funder. 24 submissions across
    // 11 funders went out carrying it before this was caught.
    //
    // It still reaches the human: it rides the preview and the audit trail as
    // `internalNote`, labelled as withheld. If a funder ever genuinely needs a
    // standing line in the email body, that belongs in `body_template`, which
    // is the field whose entire purpose is to be read by them.
    const internalNote = recipe?.special_instructions?.trim() || null;
    if (notes) bodyText += `\n\nNotes: ${notes}`;
    // Honest "to follow" note for any owner-waived required stip (compliance-safe).
    const toFollowLine = waivedMissing.length
      ? `Note: ${waivedMissing.map(docLabel).join(", ")} to follow shortly under separate cover.`
      : "";
    if (toFollowLine) bodyText += `\n\n${toFollowLine}`;
    // Funder-facing deal overview (the AI's clean merchant summary) at the bottom.
    // Silence beats a confident false sentence: a narrative the analysis has
    // overtaken is dropped entirely rather than softened or hedged.
    const rawBizSummary = ((deal as Record<string, unknown>).ai_business_summary as string | null)?.trim() || "";
    const bizSummary = narrativeIsStale ? "" : rawBizSummary;
    if (bizSummary) bodyText += `\n\n— Deal Overview —\n${bizSummary}`;
    const bodyHtml =
      `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px">` +
      `<div style="white-space:pre-wrap">${esc(render(recipe?.body_template || GENERIC_BODY, tokens))}</div>` +
      (wantLinks && docLinkHtml.length ? `<ul style="margin:8px 0">${docLinkHtml.join("")}</ul>` : "") +
      (wantAttach && attachedNames.length ? `<p style="margin:8px 0;color:#334155">📎 Attached: ${attachedNames.map(esc).join(", ")}</p>` : "") +
      // No special_instructions here either — see the note above bodyText.
      (notes ? `<p style="margin:8px 0"><strong>Notes:</strong> ${esc(notes)}</p>` : "") +
      (toFollowLine ? `<p style="margin:8px 0;color:#334155">${esc(toFollowLine)}</p>` : "") +
      (bizSummary ? `<div style="margin-top:12px;padding-top:8px;border-top:1px solid #e2e8f0"><strong style="color:#334155">Deal Overview</strong><p style="margin:4px 0;color:#334155;white-space:pre-wrap">${esc(bizSummary)}</p></div>` : "") +
      `</div>`;

    const sentPayload: Record<string, unknown> = {
      method, to, cc, subject, body: bodyText,
      docLinks: docLinkLines, attachSlugs, attachment_mode: mode,
      attachedFiles: attachedNames, attachedCount: attachmentUrls.length,
      // OUR audit trail. `attachedFiles` is what the funder's gateway sees
      // (clean ASCII); `attachmentLedger` keeps the merchant's own filename for
      // every one of them, plus — when GHL had stored it mojibake'd — the exact
      // corrupt string as it still sits in customer_documents.
      attachmentLedger,
      // The number the RECIPIENT's gateway measures, not the one we budgeted.
      attachedBytesRaw: attachBytes,
      attachedBytesEncoded: Math.ceil(attachBytes * BASE64_RATIO),
      // Evidence for every document that did NOT ride, so a count that looks
      // short can always be explained without re-deriving it.
      ...(collapsedDuplicates.length ? { collapsedDuplicates } : {}),
      ...(sameNameKept.length ? { sameNameKept } : {}),
      ...(unnormalizedNames.length ? { unnormalizedAttachmentNames: unnormalizedNames } : {}),
      ...(unknownTypeNames.length ? { unknownTypeAttachments: unknownTypeNames } : {}),
      docsWarning, usedRecipe: !!recipe, renderedAt: nowIso,
      // Recorded so the audit trail shows WHAT the recipe held at send time,
      // under a key whose name says it did not travel. Never merge this into
      // `body`.
      ...(internalNote ? { internalInstructionsWithheld: internalNote } : {}),
      ...(waivedMissing.length ? { stipOverridden: waivedMissing } : {}),
    };

    return {
      lenderId, name, method, recipe, isPortalOnly, to, cc,
      subject, bodyText, bodyHtml, docs, attachmentUrls, attachedNames,
      docLinkLines, sentPayload, docsWarning, internalNote,
      // null by construction — reaching here means the gate did not fire. It
      // is carried explicitly because `Rendered` is strict and silently
      // dropping a property here is exactly how a previous change shipped a
      // guard that compiled on one path and not the other.
      directives, directiveBlock, directivesUnreadable, industryBlock: null,
    };
  }

  const portalInfoOf = (R: Rendered) => ({
    url: R.recipe?.portal_url || (lenderById.get(R.lenderId)?.submission_portal_url as string) || null,
    steps: R.recipe?.portal_steps ?? [],
    hint: R.recipe?.portal_credentials_hint ?? null,
  });

  // ---------- PREVIEW: render every selected lender, send nothing ----------
  // Powers the FunderPicker "👁 Preview emails" step. Returns exactly what the
  // real send would produce (to/cc/subject/body + per-doc attach-vs-link), so
  // the owner can eyeball and edit before committing. Runs BEFORE the deal-level
  // signed-app gate on purpose: the owner can preview and fix docs, then send.
  if (previewMode) {
    const previews: Array<Record<string, unknown>> = [];
    for (const lenderId of lenderIds) {
      const R = await renderForLender(lenderId);
      // The directive fields ride on BOTH preview shapes. A funder that is
      // short a stip AND has a dead inbox has two independent reasons not to
      // send, and the first must not hide the second.
      const directiveFields = {
        directives: R.directives,
        directiveBlock: R.directiveBlock,
        directivesUnreadable: R.directivesUnreadable,
        // Same reasoning as the directive fields, and the same shape: the
        // remedy ("confirm the NAICS code and the exact dropdown label")
        // travels with the refusal, and it rides BOTH preview shapes so a
        // funder that is short a stip AND short a classification reports both.
        industryBlock: R.industryBlock,
      };
      if (R.blocked) {
        previews.push({
          lenderId: R.lenderId, name: R.name, method: R.method,
          blocked: R.blocked, blockedLabels: R.blockedLabels, ...directiveFields,
        });
        continue;
      }
      previews.push({
        lenderId: R.lenderId, name: R.name, method: R.method,
        isPortalOnly: R.isPortalOnly,
        to: R.to, cc: R.cc, subject: R.subject, body: R.bodyText,
        // Shown beside the email, NOT in it. The preview is the truth about
        // what sends, so this has to arrive on its own key.
        internalNote: R.internalNote,
        docs: R.docs, docsWarning: R.docsWarning,
        portal: (R.isPortalOnly || R.method === "email_and_portal") ? portalInfoOf(R) : undefined,
        ...directiveFields,
      });
    }
    // Both "the check did not run" signals ride at the top level too, so a
    // caller that only reads the envelope still learns a guard was blind.
    // The submit gates ride the preview too (never blocking it — same reasoning
    // as the signed-application gate below): `enforced: false` in legacy.
    return json({ ok: true, preview: true, dealId, previews, directivesUnreadable, industryUnreadable, submitGates });
  }

  // HARD GATE (send only): the signed application must be ON FILE (app-side) so
  // it attaches to every funder email — a submission without it burns
  // credibility. The closer uploads it once via the Step 6 "Signed application"
  // slot. Placed after the preview branch so a preview is never blocked by it.
  if (!docsByType.has("application")) {
    return json({
      error: "Signed application is not on file. Download it from GHL (Documents & Contracts → Completed) and upload it in the 'Signed application' slot on Step 6 — it will then attach to every submission.",
    }, 422);
  }

  // HARD GATE (send only, gated modes only): statements and Product Fit. One
  // refusal for the whole send, every missing thing named in plain English, and
  // the structured result alongside so a caller can render each gate.
  if (submitGates.enforced && !submitGates.ok) {
    return json({ error: submitGates.refusals.join(" "), submitGates }, 422);
  }

  const results: Array<Record<string, unknown>> = [];
  // Emails GHL accepted, awaiting the async-failure re-check after the loop.
  const pendingVerify: Array<{ submissionId: string; lenderId: string; name: string; messageId: string; resultIdx: number }> = [];

  // Snapshot BEFORE the loop mutates any rows: had any funder already received
  // this deal? A resubmit overwrites the existing rows' submitted_at to "now",
  // which erased the history the merchant-notification guard relied on — Titan
  // 9/10: Robert got the "your file is with our funding partners" email twice.
  const { count: priorSendsBefore } = await db.from("deal_submissions")
    .select("id", { count: "exact", head: true })
    .eq("deal_id", dealId)
    .not("submitted_at", "is", null);

  for (const lenderId of lenderIds) {
    const lender = lenderById.get(lenderId) ?? { id: lenderId, company_name: "Funder" };
    const name = (lender.company_name as string) ?? "Funder";
    const recipe = recipeByLender.get(lenderId);
    const method = recipe?.method ?? (lender.submission_email ? "email" : (lender.submission_portal_url ? "portal" : "email"));

    // --- Idempotency: skip a lender that already has an active submission. ---
    const { data: existing } = await db.from("deal_submissions")
      .select("id, status, submitted_at, portal_confirmed_at, error")
      .eq("deal_id", dealId).eq("lender_id", lenderId).maybeSingle();
    const existingActive = existing &&
      existing.status !== "withdrawn" &&
      !existing.error &&
      (existing.submitted_at || existing.portal_confirmed_at);
    if (existingActive && !resubmit) {
      results.push({ lenderId, name, method, status: "already_submitted", submissionId: existing!.id });
      continue;
    }

    // --- Render + gather via the SHARED pipeline (same code the preview ran). ---
    const R = await renderForLender(lenderId);
    if (R.blocked) {
      results.push({
        lenderId, name, method, status: "blocked",
        blocked: R.blocked, blockedLabels: R.blockedLabels,
        // The remedy, not just the refusal — a direct caller that never
        // previewed still learns what to go and do.
        industryBlock: R.industryBlock,
      });
      continue;
    }

    // ── THE GUARD AT THE POINT OF HARM ───────────────────────────────────────
    //
    // The funder told us in writing to stop using this exact inbox and we are
    // about to use it. Refuse, and say so in the funder's own words.
    //
    // This blocks on a PROVABLE contradiction only — `to` equal to an address
    // an open directive names as retired. It is not a judgement call and the
    // email was going to a dead mailbox either way, so the block costs nothing
    // a wrong send would not have cost more. Every other open directive is a
    // warning the processor saw in the preview, not a block: stopping a real
    // deal on a detection we cannot verify is the worse failure.
    //
    // Checked server-side as well as rendered client-side on purpose. The
    // preview banner is what a human reads; this is what holds when somebody
    // calls the function directly or clicks Send without previewing.
    if (R.directiveBlock) {
      const d = R.directiveBlock;
      results.push({
        lenderId, name, method, status: "blocked_directive",
        to: R.to,
        directive: {
          id: d.id, kind: d.kind, summary: d.summary,
          newEmail: d.new_email, retiredEmail: d.retired_email,
          quote: d.evidence_quote, receivedAt: d.received_at, fromEmail: d.from_email,
        },
        // THE ROW'S OWN SUMMARY CARRIES THE SENTENCE, not a phrasing invented
        // here. This message used to open "<funder> asked us to stop using X"
        // and close with "Their words: ...", which is true of a funder's email
        // and FALSE of the other thing that now writes these rows: a permanent
        // SMTP rejection. The live test read
        //
        //   Amerifi Capital asked us to stop using submit@amerificapital.com
        //   ... Their words: "550 5.1.10 RESOLVER.ADR.RecipientNotFound..."
        //
        // attributing a mail server's bounce to the funder as something they
        // said. Each writer knows what its own evidence is and phrases
        // `summary` for it; the guard quotes rather than narrates.
        error:
          `Not sent. ${name}: ${d.summary} ` +
          `The recipe still sends to ${d.retired_email}` +
          (d.received_at ? ` (recorded ${String(d.received_at).slice(0, 10)})` : "") +
          `. Fix the funder's recipe, then mark it applied on ` +
          `/admin/funder-instructions. Evidence on file: "${d.evidence_quote.slice(0, 220)}"`,
      });
      continue;
    }

    const isPortalOnly = R.isPortalOnly;
    const to = R.to;
    const attachmentUrls = R.attachmentUrls;
    const attachedNames = R.attachedNames;
    const docsWarning = R.docsWarning;
    const sentPayload = R.sentPayload;

    // --- Per-submission owner overrides — applied AFTER the template render,
    // recorded verbatim in sent_payload. Only funders whose subject/body the
    // owner actually edited carry an override; recipes are never modified. ---
    let subject = R.subject;
    let bodyText = R.bodyText;
    let bodyHtml = R.bodyHtml;
    const ov = overrides[lenderId];
    if (ov && (typeof ov.subject === "string" || typeof ov.body === "string")) {
      if (typeof ov.subject === "string" && ov.subject.trim()) subject = ov.subject;
      if (typeof ov.body === "string" && ov.body.trim()) {
        bodyText = ov.body;
        // The owner edited the full body text (doc links already inline where the
        // template put them); wrap it verbatim and keep the attachment note.
        bodyHtml =
          `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px">` +
          `<div style="white-space:pre-wrap">${esc(bodyText)}</div>` +
          (attachedNames.length ? `<p style="margin:8px 0;color:#334155">📎 Attached: ${attachedNames.map(esc).join(", ")}</p>` : "") +
          `</div>`;
      }
      sentPayload.subject = subject;
      sentPayload.body = bodyText;
      sentPayload.override = { subject: ov.subject ?? null, body: ov.body ?? null };
    }

    // ---- PORTAL branch ----
    if (isPortalOnly) {
      const submissionId = await upsertSubmission(db, dealId, lenderId, {
        status: "pending", submission_method: "portal",
        sent_payload: sentPayload, notes: notes ?? null, error: null, submitted_at: null,
      }, existing?.id as string | undefined, caller.id);
      const portalUrl = recipe?.portal_url || (lender.submission_portal_url as string) || null;
      results.push({
        lenderId, name, method, status: "portal_pending", submissionId,
        portal: { url: portalUrl, steps: recipe?.portal_steps ?? [], hint: recipe?.portal_credentials_hint ?? null },
        warning: docsWarning,
      });
      await logActivity(db, dealId, lenderId, name, { portal: true, portalUrl, subject, to: portalUrl ?? undefined, resubmit });
      continue;
    }

    // ---- EMAIL branch (email or email_and_portal) ----
    let emailSent = false;
    let emailError: string | undefined;
    if (!to) {
      emailError = "no submission email on file (set to_email on the recipe or submission_email on the funder)";
    } else if (!cfg) {
      emailError = `GHL not configured: ${ghlError ?? "missing credentials"}`;
    } else {
      const cr = await upsertContact(cfg, { email: to, firstName: name, tags: ["funder"], source: "Funder Submission" });
      const funderContactId = cr.data?.contact?.id;
      if (!funderContactId) emailError = `GHL upsert failed: ${cr.error ?? "no contact id"}`;
      else {
        // Persist the funder's GHL contact id so ghl-webhook can resolve their
        // inbound replies back to this lender (funder-reply detection).
        if ((lender.ghl_contact_id ?? null) !== funderContactId) {
          await db.from("lenders").update({ ghl_contact_id: funderContactId }).eq("id", lenderId);
        }
        const sr = await sendEmailToContact(cfg, funderContactId, subject, bodyHtml, {
          text: bodyText,
          emailCc: Array.from(new Set([...(recipe?.cc_emails ?? []), ...ALWAYS_CC])),
          attachments: attachmentUrls.length ? attachmentUrls : undefined,
        });
        emailSent = sr.ok;
        if (!sr.ok) emailError = `GHL send failed: ${sr.error}`;
        else if (sr.data?.messageId) sentPayload.ghl_message_id = sr.data.messageId;
      }
    }

    // email_and_portal → email sent AND a portal flow is surfaced too.
    const portalOut = method === "email_and_portal"
      ? { url: recipe?.portal_url || (lender.submission_portal_url as string) || null, steps: recipe?.portal_steps ?? [], hint: recipe?.portal_credentials_hint ?? null }
      : undefined;

    const submissionId = await upsertSubmission(db, dealId, lenderId, {
      // Only ever write existing SubmissionStatus values into `status` so the UI
      // config never breaks: 'submitted' on success, 'pending' when the send failed.
      status: emailSent ? "submitted" : "pending",
      submission_method: method === "email_and_portal" ? "email_and_portal" : "email",
      sent_payload: sentPayload,
      submitted_at: emailSent ? nowIso : null,
      error: emailError ?? null,
      notes: notes ?? null,
    }, existing?.id as string | undefined, caller.id);

    await logActivity(db, dealId, lenderId, name, { to, emailSent, emailError, subject, resubmit });

    results.push({
      lenderId, name, method, submissionId,
      status: emailSent ? "sent" : "send_failed",
      to, error: emailError, portal: portalOut, warning: docsWarning,
    });
    if (emailSent && submissionId && sentPayload.ghl_message_id) {
      pendingVerify.push({
        submissionId, lenderId, name,
        messageId: sentPayload.ghl_message_id as string,
        resultIdx: results.length - 1,
      });
    }
  }

  // ── ASYNC-FAILURE VERIFICATION ────────────────────────────────────────────
  // GHL accepts the email POST and can fail the message seconds later — the
  // Titan 9/9 incident: all three funder emails failed with "Maximum file size
  // allowed is 25 MB." AFTER a 2xx accept, and every submission read
  // "submitted" while nothing delivered. So a 2xx accept is NOT delivery:
  // settle, re-read each message, and downgrade any failure to a visible
  // send_failed (status back to 'pending' + error → the board's retry chip).
  // Runs BEFORE the merchant confirmation below so "your file went to N
  // funders" can never be claimed off emails that died in the outbox.
  if (pendingVerify.length > 0 && cfg) {
    await new Promise((r) => setTimeout(r, 8000));
    for (const v of pendingVerify) {
      // sendEmailToContact's messageId is the EMAIL RECORD id — poll the email
      // endpoint (the plain /messages/{id} endpoint 400s on it). Verified live
      // 9/10: delivered sends read status delivered/clicked here.
      const mr = await ghlFetch<Record<string, unknown>>(cfg, "GET", `/conversations/messages/email/${v.messageId}`);
      if (!mr.ok || !mr.data) continue; // unreadable ≠ failed — leave as sent, don't guess
      const msg = ((mr.data as { emailMessage?: Record<string, unknown> }).emailMessage ?? mr.data) as Record<string, unknown>;
      const st = String(msg.status ?? "").toLowerCase();
      if (!["failed", "undelivered", "bounced", "error"].includes(st)) continue;
      const err = `GHL send failed after accept: ${String(msg.error ?? "unknown error")}`;
      await db.from("deal_submissions")
        .update({ status: "pending", error: err, submitted_at: null })
        .eq("id", v.submissionId);
      const res = results[v.resultIdx];
      res.status = "send_failed";
      res.error = err;
      await logActivity(db, dealId, v.lenderId, v.name, {
        to: res.to as string | undefined, emailSent: false, emailError: err,
        subject: `[delivery check] ${String((res as Record<string, unknown>).subject ?? "")}`.trim(), resubmit,
      });
    }
  }

  const anySent = results.some((r) => r.status === "sent" || r.status === "portal_pending");

  // Merchant confirmation — one email per submit action when at least one funder
  // actually received the package. Product-neutral language (never "loan").
  let merchantNotified = false;
  const newSends = results.filter((r) => r.status === "sent").length;
  // One email per DEAL, ever: skip if any funder had already received this
  // deal before this run (adding funders later shouldn't re-notify the
  // merchant). Uses the pre-loop snapshot — by this point a resubmit has
  // overwritten the old rows' submitted_at, so counting now would (and did)
  // erase the history and double-notify. A fully-FAILED first run leaves
  // submitted_at null (the async verify clears it), so the merchant is still
  // notified exactly once: on the first run where something truly delivered.
  if (cfg && ghlContactId && newSends > 0 && (priorSendsBefore ?? 0) === 0) {
    try {
      const first = (c.first_name as string | null) ?? "";
      const biz = (c.business_name as string | null) ?? "your business";
      const nSubject = "Your file is with our funding partners";
      const nBody =
        `Hi ${first || "there"},

Great news — your file for ${biz} has passed our internal review ` +
        `and has been submitted to our funding partners. They typically respond within 24–48 hours, ` +
        `and the moment offers come back we'll reach out with your options.

` +
        `No action is needed from you right now.

— Momentum Funding`;
      const nHtml = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;max-width:600px;white-space:pre-wrap">${esc(nBody)}</div>`;
      const nr = await sendEmailToContact(cfg, ghlContactId, nSubject, nHtml, { text: nBody });
      merchantNotified = nr.ok;
    } catch { /* best-effort — never fail the submit over the courtesy email */ }
  }

  return json({
    merchantNotified,
    ok: true,
    dealId,
    total: results.length,
    sentCount: results.filter((r) => r.status === "sent").length,
    blockedByDirective: results.filter((r) => r.status === "blocked_directive").length,
    via: "ghl",
    // An unreadable directive check is reported as its own warning and is NOT
    // folded into "nothing on file". The guard either ran or it did not, and a
    // send that happened without it must say so.
    directivesUnreadable,
    // Same for the industry check. It fails CLOSED (nothing was sent to a
    // funder requiring a match), but the reason it blocked is "unreadable",
    // not "unconfirmed", and the two are not the same instruction to a human.
    industryUnreadable,
    warning: directivesUnreadable
      ? `⚠ The funder-instruction check could not run (${directivesUnreadable}). These funders may have asked us to change where submissions go, and nothing verified it before sending.`
      : ghlError
      ? `GHL credentials unavailable (${ghlError}) — funders were NOT emailed; submissions are recorded.`
      : anySent ? undefined : "No funder emails were sent — check each funder's recipe / submission email.",
    results,
  });
});

/** Insert or update the deal_submissions row; returns its id. */
async function upsertSubmission(
  db: SupabaseClient,
  dealId: string,
  lenderId: string,
  fields: Record<string, unknown>,
  existingId: string | undefined,
  callerId: string,
): Promise<string | undefined> {
  if (existingId) {
    await db.from("deal_submissions").update(fields).eq("id", existingId);
    return existingId;
  }
  const { data: ins } = await db.from("deal_submissions")
    .insert({ deal_id: dealId, lender_id: lenderId, submitted_by: callerId, ...fields })
    .select("id").maybeSingle();
  return ins?.id as string | undefined;
}

/** Best-effort activity_log entry (never breaks the submit flow). */
async function logActivity(
  db: SupabaseClient,
  dealId: string,
  lenderId: string,
  name: string,
  detail: Record<string, unknown>,
) {
  try {
    const d = detail as { courtesy?: boolean; withdrawn?: boolean; portal?: boolean; resubmit?: boolean; to?: string; emailError?: string };
    // Courtesy thank-yous and withdrawals log separately; submissions log as a
    // board-parseable "funder:sent — <name>" so they render on the Step 7 card.
    const subject = d.withdrawn ? `funder:withdrawn — ${name}`
      : d.courtesy ? `funder:courtesy — ${name}`
      : `funder:sent — ${name}`;
    const verb = d.withdrawn ? "Withdrew the submission"
      : d.courtesy ? "Sent a thank-you"
      : d.emailError ? "Attempted send (failed)"
      : d.portal ? (d.resubmit ? "↻ Re-submitted via portal" : "📤 Submitted via portal")
      : (d.resubmit ? "↻ Re-sent the package" : "📤 Submitted the package");
    const content = `[re: ${name}] ${verb}${d.to ? ` to ${d.to}` : ""}.` +
      (d.emailError ? ` (${d.emailError})` : "");
    await db.from("activity_log").insert({
      entity_type: "deal", entity_id: dealId,
      interaction_type: "application_submitted", // 'system' is not an allowed type
      subject, content,
    });
  } catch { /* best-effort */ }
}
