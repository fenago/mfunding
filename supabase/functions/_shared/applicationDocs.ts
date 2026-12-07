// applicationDocs — "resend" means RE-DELIVER THE SAME DOCUMENT.
//
// THE BUG (memory duplicate-application-documents): every application send
// re-enrolled the merchant into a document workflow, which mints a NEW GHL
// document and voids nothing. Merchants ended up holding several live signing
// links and signed the wrong one (Solar Wholesale, 2026-12-04: a second 04B
// went out a day AFTER he had signed).
//
// WHAT THE GHL API ACTUALLY ALLOWS — probed live on the test contact 2026-12-07:
//   · POST /proposals/document/send  {locationId, documentId, documentName,
//     medium, sentBy} re-delivers an EXISTING document. medium "email" emails
//     it again ("<business> — [MFunding.net] MCA V2 received" landed in the
//     contact's conversation); medium "link" re-issues the link without email.
//     The per-recipient referenceId (= the signing link) came back IDENTICAL on
//     repeat sends, so the merchant's earlier email keeps working.
//   · Sending a DRAFT document re-activates it with a NEW link. So this module
//     never re-sends anything that is not currently sent/viewed — that would
//     resurrect a copy we deliberately retired.
//   · Retiring a copy (UI "Move To Draft" = PUT /proposals/document/status
//     {documentId, status:"draft"}) returns 401 "The token is not authorized for
//     this scope" to our Private Integration token. Not possible from here — see
//     migration 20261207a for the queue that handles it.
//
// So the send paths ask this module first: does the merchant already hold a
// live, unsigned copy of THIS template, minted from THIS data? If yes, re-send
// it. Mint only when the data or the lane changed, or the closer explicitly
// asked for a corrected version.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ghlFetch } from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { recordSentDocument } from "./documentIndex.ts";

/** The GHL user GHL attributes a re-send to (same fallback request-blank-application uses;
 *  there is no profile -> GHL-user mapping). */
export const DOC_SEND_USER_ID = "UW2IiJjoAK1pTDRdeLz2";

export type SendIntent = "auto" | "resend" | "corrected";

export function parseSendIntent(v: unknown): SendIntent {
  return v === "corrected" ? "corrected" : v === "resend" ? "resend" : "auto";
}

/** Stable fingerprint of what gets merged into the document. Order-independent. */
export async function fieldsHash(
  fields: Array<{ id: string; value: unknown }>,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const norm = [...fields]
    .map((f) => [f.id, f.value === null || f.value === undefined ? "" : String(f.value).trim()])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const text = JSON.stringify({ f: norm, x: Object.keys(extra).sort().map((k) => [k, extra[k] ?? null]) });
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface LiveCopy {
  documentId: string;
  name: string;
  status: string;
  createdAt: string | null;
  contactId: string | null;
  signingUrl: string | null;
  /** Stored fingerprint when WE minted it; null = minted before tracking began. */
  fieldsHash: string | null;
}

type GhlListDoc = {
  _id?: string;
  name?: string;
  status?: string;
  deleted?: boolean;
  createdAt?: string;
  recipients?: Array<{ id?: string; email?: string; entityName?: string; hasCompleted?: boolean }>;
  links?: Array<{ recipientId?: string; referenceId?: string; deleted?: boolean }>;
};

const signingUrl = (referenceId?: string | null) =>
  referenceId ? `https://link.vibereach.io/documents/v1/${referenceId}?locale=en-US` : null;

/**
 * The merchant's current live, unsigned copy of a template, or null.
 *
 * GHL is asked directly (ONE targeted read: query = the recipient's name, the
 * only targeted filter /proposals/document has), because the index lags: a copy
 * minted seconds ago is not in it yet, and GHL's workflow can take ~45s to create
 * it (measured 2026-12-07 — the send's own 15s verify window missed it). Every
 * GHL document is attributed to the merchant by the WHOLE contact set or the
 * recipient email (merchant_ghl_identity), never by one pointer.
 * `copy:null` with a reason means "could not prove a live copy" — the caller mints.
 */
export async function findLiveCopy(
  cfg: GhlConfig,
  db: SupabaseClient,
  opts: { customerId: string; templateRe: RegExp; recipientName: string | null },
): Promise<{ copy: LiveCopy | null; reason: string }> {
  const q = (opts.recipientName ?? "").trim();
  if (!q) return { copy: null, reason: "no recipient name to look the copy up with" };

  const { data: ident, error: idErr } = await db.rpc("merchant_ghl_identity", { p_customer_id: opts.customerId });
  if (idErr || !ident) return { copy: null, reason: `merchant identity unreadable: ${idErr?.message ?? "none"}` };
  const contactIds = new Set<string>(((ident as { contact_ids?: string[] }).contact_ids ?? []));
  const emails = new Set<string>(((ident as { emails?: string[] }).emails ?? []).map((e) => e.toLowerCase()));

  // limit caps at 21; walk with skip (bounded — a name matching >63 documents is
  // reported, never silently read short).
  const docs: GhlListDoc[] = [];
  for (let page = 0; page < 3; page++) {
    const res = await ghlFetch<{ documents?: GhlListDoc[]; total?: number }>(
      cfg, "GET", `/proposals/document?locationId=${cfg.locationId}&limit=21&skip=${page * 21}&query=${encodeURIComponent(q)}`,
    );
    if (!res.ok) return { copy: null, reason: `GHL document read failed (${res.status})` };
    const got = res.data?.documents ?? [];
    docs.push(...got);
    const total = res.data?.total ?? docs.length;
    if (got.length < 21 || docs.length >= total) break;
    if (page === 2) return { copy: null, reason: `more than ${docs.length} GHL documents match "${q}" — could not read them all` };
  }

  const mine = docs.filter((d) => {
    if (!d._id || d.deleted || !opts.templateRe.test(d.name ?? "")) return false;
    return (d.recipients ?? []).some((r) => (r.entityName ?? "contacts") === "contacts" &&
      ((r.id && contactIds.has(r.id)) || emails.has((r.email ?? "").trim().toLowerCase())));
  });
  if (mine.length === 0) return { copy: null, reason: "no copy of this template found for the merchant in GHL" };

  // Never hand out a copy queued for (or already through) retirement.
  const { data: retiring } = await db.from("application_doc_retirements")
    .select("document_id").in("document_id", mine.map((d) => d._id as string)).in("status", ["pending", "retired"]);
  const blocked = new Set(((retiring ?? []) as Array<{ document_id: string }>).map((r) => r.document_id));

  // A just-minted copy can still read "draft" (measured: draft for ~35s before it
  // flips to sent). A draft counts as live only when it is under 15 minutes old —
  // a deliberately retired copy is also "draft" and must never be resurrected.
  const freshMs = Date.now() - 15 * 60_000;
  const isLive = (d: GhlListDoc) =>
    d.status === "sent" || d.status === "viewed" ||
    (d.status === "draft" && Date.parse(d.createdAt ?? "") >= freshMs);
  const live = mine
    .filter((d) => !blocked.has(d._id as string) && isLive(d))
    .filter((d) => !(d.recipients ?? []).some((r) => r.hasCompleted))
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  if (live.length === 0) {
    const st = [...new Set(mine.map((d) => d.status))].join("/");
    return { copy: null, reason: `no live unsigned copy (the merchant's copies are ${st || "unknown"})` };
  }
  const pick = live[0];
  const rcpt = (pick.recipients ?? []).find((r) => (r.entityName ?? "contacts") === "contacts" &&
    ((r.id && contactIds.has(r.id)) || emails.has((r.email ?? "").trim().toLowerCase())));
  const link = (pick.links ?? []).find((l) => !l.deleted && (!rcpt?.id || l.recipientId === rcpt.id));

  const { data: sent } = await db.from("application_doc_sends")
    .select("fields_hash").eq("document_id", pick._id as string).maybeSingle();
  return {
    copy: {
      documentId: pick._id as string,
      name: pick.name ?? "application",
      status: pick.status ?? "sent",
      createdAt: pick.createdAt ?? null,
      contactId: rcpt?.id ?? null,
      signingUrl: signingUrl(link?.referenceId),
      fieldsHash: (sent as { fields_hash?: string | null } | null)?.fields_hash ?? null,
    },
    reason: "live copy confirmed in GHL",
  };
}

/** Re-deliver an existing document. medium "email" re-emails the same link. */
export async function resendExistingDocument(
  cfg: GhlConfig,
  doc: { documentId: string; name: string },
  medium: "email" | "link",
): Promise<{ ok: boolean; signingUrl: string | null; error: string | null }> {
  const res = await ghlFetch<{ success?: boolean; links?: Array<{ referenceId?: string; recipientCategory?: string; entityName?: string }> }>(
    cfg, "POST", "/proposals/document/send",
    { locationId: cfg.locationId, documentId: doc.documentId, documentName: doc.name, medium, sentBy: DOC_SEND_USER_ID },
  );
  if (!res.ok || res.data?.success === false) {
    return { ok: false, signingUrl: null, error: res.error ?? `GHL refused the re-send (${res.status})` };
  }
  const link = (res.data?.links ?? []).find((l) => (l.recipientCategory ?? "recipient") === "recipient" && (l.entityName ?? "contacts") === "contacts");
  return { ok: true, signingUrl: signingUrl(link?.referenceId), error: null };
}

/** Bookkeeping after a re-send. */
export async function recordResend(db: SupabaseClient, documentId: string): Promise<void> {
  const { data } = await db.from("application_doc_sends").select("resend_count").eq("document_id", documentId).maybeSingle();
  if (data) {
    const { error } = await db.from("application_doc_sends")
      .update({ last_resent_at: new Date().toISOString(), resend_count: ((data as { resend_count?: number }).resend_count ?? 0) + 1 })
      .eq("document_id", documentId);
    if (error) console.warn("[applicationDocs] resend bookkeeping failed:", error.message);
  }
}

/**
 * Bookkeeping after a MINT. Writing the document into the index is what fires
 * trg_ghl_document_recipients_retire, which queues every older unsigned copy of
 * this merchant's application for retirement — the send itself never has to.
 */
export async function recordMint(
  db: SupabaseClient,
  m: {
    documentId: string; customerId: string | null; dealId: string | null; contactId: string;
    templateName: string; mode: string; lane: string | null; fieldsHash: string | null;
    mintedBy: string | null; via: string; recipientEmail: string | null; createdAt: string | null;
  },
): Promise<{ queuedForRetirement: number | null; error: string | null }> {
  const { error: sErr } = await db.from("application_doc_sends").upsert({
    document_id: m.documentId, customer_id: m.customerId, deal_id: m.dealId, contact_id: m.contactId,
    template_name: m.templateName, send_mode: m.mode, doc_lane: m.lane, fields_hash: m.fieldsHash,
    minted_by: m.mintedBy, minted_via: m.via, minted_at: m.createdAt ?? new Date().toISOString(),
  }, { onConflict: "document_id" });
  if (sErr) return { queuedForRetirement: null, error: `send record failed: ${sErr.message}` };
  const idx = await recordSentDocument(db, {
    documentId: m.documentId, contactId: m.contactId, docName: m.templateName,
    docStatus: "sent", recipientEmail: m.recipientEmail, docCreatedAt: m.createdAt,
  });
  if (!idx.ok) return { queuedForRetirement: null, error: `index write failed: ${idx.error}` };
  if (!m.customerId) return { queuedForRetirement: null, error: null };
  // The index trigger already enqueues on a fresh INSERT; this covers the case
  // where a crawl indexed the new copy first (the upsert is then an UPDATE).
  const { error: qErr } = await db.rpc("enqueue_application_doc_retirements", { p_customer_id: m.customerId, p_source: `mint:${m.via}` });
  if (qErr) return { queuedForRetirement: null, error: `retirement enqueue failed: ${qErr.message}` };
  const { count, error } = await db.from("application_doc_retirements")
    .select("document_id", { count: "exact", head: true })
    .eq("customer_id", m.customerId).eq("status", "pending");
  return { queuedForRetirement: error ? null : (count ?? 0), error: null };
}

export function fmtShortDate(iso: string | null): string {
  if (!iso) return "earlier";
  const d = new Date(iso);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })
    : "earlier";
}
