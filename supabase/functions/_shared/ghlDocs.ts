// Shared GHL → Supabase document bridge.
//
// Merchants upload their paperwork through the GHL secure-upload form, so the
// files live on the GHL CONTACT (as FILE_UPLOAD custom-field values), not in our
// storage. Anything in the app that reads `customer_documents` (most importantly
// the AI underwriter, which needs the bank-statement PDFs) therefore saw NOTHING
// for a real merchant, even though the playbook's doc checklist (which reads GHL
// directly) showed the files as received.
//
// `ingestGhlDocuments` is the bridge: it pulls the contact's uploaded files from
// GHL, stores the bytes in the SAME private `customer-documents` bucket the portal
// upload writes to, and inserts matching `customer_documents` rows.
//
// Idempotent: every row carries `external_ref` = the GHL file's uuid, and the DB
// has a unique index on (customer_id, external_ref) — re-running never duplicates
// a document (a duplicate-key insert is counted as "skipped", not an error).
//
// Read-only against GHL. Never logs document contents — only counts, filenames
// and types.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getGhlConfig, ghlFetch, type GhlConfig } from "./ghl.ts";
import { reconcileDocumentType } from "./docClassify.ts";
import { repairMojibake } from "./filenames.ts";
import { contactOwners, loadMerchantIdentity, ownedExclusivelyBy } from "./merchantIdentity.ts";

export const DOC_BUCKET = "customer-documents";

// ── CONTENT DEDUP (2026-12-07) ───────────────────────────────────────────────
// external_ref only dedupes ONE route against itself. The same bytes reach us by
// several routes — the email record, the upload field, a second ingester — each
// with its own ref, so every emailed statement was being stored twice (Krysbel,
// MF-2026-0507: a "bank_statement/pending" copy from ghl-email-doc-sweep plus an
// "other/approved" copy from poll-funder-replies, and underwriting's "other"
// preflight then promoted the second copy back into the statement set). The
// customer-scoped sha256 is the one key every route agrees on.
//
//   customer_documents.content_sha256 — the bytes of the stored row.
//   customer_document_refs            — refs we SAW but did not store because the
//                                       bytes were already on file; consulted as
//                                       "already have it" so a duplicate is
//                                       downloaded once, not on every pass.
//
// Scope is ONE customer by design. The same bytes on two customers is the
// misfiling signal (Star Solar's statements on Krysbel AND Solar Wholesale) and
// must stay visible, not be silently collapsed onto whoever got there first.

/** Lower-case hex sha256 of a byte array. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every external ref this customer already holds: stored rows PLUS aliases
 * recorded for duplicates we declined to store. THROWS on a read error — a ref
 * set we could not read is not an empty one, and treating it as empty would
 * re-download (and, before the sha check, re-store) everything.
 */
export async function knownRefsForCustomer(db: SupabaseClient, customerId: string): Promise<Set<string>> {
  const [docs, aliases] = await Promise.all([
    db.from("customer_documents").select("external_ref").eq("customer_id", customerId).not("external_ref", "is", null),
    db.from("customer_document_refs").select("external_ref").eq("customer_id", customerId),
  ]);
  if (docs.error) throw new Error(`could not read existing documents: ${docs.error.message}`);
  if (aliases.error) throw new Error(`could not read document refs: ${aliases.error.message}`);
  return new Set([
    ...(docs.data ?? []).map((r: { external_ref: string }) => r.external_ref),
    ...(aliases.data ?? []).map((r: { external_ref: string }) => r.external_ref),
  ]);
}

/**
 * The id of a row on THIS customer that already holds exactly these bytes, or
 * null. Rows written before content_sha256 existed have no hash, so a same-size
 * legacy row is downloaded and hashed once (and the hash stored), which is what
 * lets the new dedup see the whole history without a bulk backfill.
 * Rejected rows count: re-sending a file we excluded must not resurrect it.
 */
export async function findDocBySha(
  db: SupabaseClient,
  customerId: string,
  sha: string,
  size: number,
): Promise<string | null> {
  const { data: hit, error } = await db.from("customer_documents")
    .select("id").eq("customer_id", customerId).eq("content_sha256", sha).limit(1);
  if (error) throw new Error(`sha lookup failed: ${error.message}`);
  if (hit?.length) return hit[0].id as string;

  const { data: legacy, error: lErr } = await db.from("customer_documents")
    .select("id, storage_path").eq("customer_id", customerId)
    .is("content_sha256", null).eq("file_size", size).limit(10);
  if (lErr) throw new Error(`legacy size lookup failed: ${lErr.message}`);
  for (const row of (legacy ?? []) as Array<{ id: string; storage_path: string }>) {
    const dl = await db.storage.from(DOC_BUCKET).download(row.storage_path);
    if (dl.error || !dl.data) continue; // unreadable is not "different" — but we can't prove "same" either
    const h = await sha256Hex(new Uint8Array(await dl.data.arrayBuffer()));
    const { error: upErr } = await db.from("customer_documents").update({ content_sha256: h }).eq("id", row.id);
    if (upErr) console.warn(`[ghlDocs] sha backfill failed for ${row.id}: ${upErr.message}`);
    if (h === sha) return row.id;
  }
  return null;
}

/** Remember a ref whose bytes were already on file as another row. */
export async function recordRefAlias(
  db: SupabaseClient,
  customerId: string,
  externalRef: string,
  documentId: string,
  source: string,
): Promise<void> {
  const { error } = await db.from("customer_document_refs").upsert({
    customer_id: customerId, external_ref: externalRef, document_id: documentId, source,
  }, { onConflict: "customer_id,external_ref", ignoreDuplicates: true });
  if (error) console.warn(`[ghlDocs] ref alias insert failed: ${error.message}`);
}

/** MIME type from the filename (GHL's meta.mimetype is preferred when present). */
export function contentTypeFor(name: string): string {
  const n = name.toLowerCase();
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
  if (n.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

// Map the GHL upload field name + filename → our `customer_document_type` enum.
// The enum (verified in the DB) is: bank_statement | application | tax_return |
// id | business_license | voided_check | credit_authorization | personal_guarantee
// | other. Do NOT invent values — a bad value fails the insert.
//
// This is the FAST first pass only. Content classification (docClassify.ts) is the
// AUTHORITY whenever this returns "other" or disagrees — so it's fine to be a bit
// liberal here: the SIS incident was a bank statement named
// "Business_Enhanced_Checking...4340_APR_2026.pdf" that the old bare /statement/
// regex typed "other" and the underwriter never saw. The specific types are checked
// BEFORE the broad bank-statement signals so "checking-account authorization" style
// names don't get mislabeled.
export function docTypeFor(s: string): string {
  const n = s.toLowerCase();
  if (/applica/.test(n)) return "application";
  if (/void|cheque|\bcheck\b/.test(n)) return "voided_check";
  if (/tax\s*return|1120|1040|schedule\s*c|w-?2\b|1099/.test(n)) return "tax_return";
  if (/business licen|articles|incorporat|ein letter|operating agreement/.test(n)) return "business_license";
  if (/credit auth|background check|consent to pull/.test(n)) return "credit_authorization";
  if (/personal guarant|\bpg\b/.test(n)) return "personal_guarantee";
  if (/driver|licen|passport|photo id|\bid\b/.test(n)) return "id";
  // Bank-statement signals — deliberately LAST so the specific types above win. Adds
  // the checking/savings/account patterns that the SIS filenames used.
  if (/statement|\bstmt\b|e-?statement|checking|\bchk\b|savings|\bsav\b|\bacct\b|\baccount\b|bank/.test(n)) return "bank_statement";
  return "other";
}

export interface IngestedDoc {
  filename: string;
  document_type: string;
  external_ref: string;
}

export interface IngestResult {
  /** Files found on the GHL contact's upload fields. */
  found: number;
  /** New customer_documents rows created by this run. */
  synced: number;
  /** Files already on file (same external_ref) — the idempotency path. */
  skipped: number;
  /** New bank statements specifically (drives the underwriter re-run). */
  bankStatementsAdded: number;
  /** Files we found but could not download/store (transient GHL/storage errors). */
  failed: number;
  /** Files whose BYTES were already on file under another row (sha256) — not stored again. */
  duplicates: number;
  documents: IngestedDoc[];
}

/**
 * Pull every file the merchant uploaded to their GHL contact into Supabase
 * storage + `customer_documents`. Safe to call repeatedly.
 */
export async function ingestGhlDocuments(
  db: SupabaseClient,
  customerId: string,
  ghlContactId: string,
  opts: { limit?: number; cfg?: GhlConfig; fieldNames?: Record<string, string> } = {},
): Promise<IngestResult> {
  const limit = opts.limit ?? 25;
  const out: IngestResult = {
    found: 0, synced: 0, skipped: 0, bankStatementsAdded: 0, failed: 0, duplicates: 0, documents: [],
  };

  const cfg = opts.cfg ?? await getGhlConfig(db);

  const res = await ghlFetch<{ contact?: { customFields?: Array<{ id: string; value: unknown }> } }>(
    cfg, "GET", `/contacts/${ghlContactId}`,
  );
  if (!res.ok) throw new Error(`GHL contact fetch failed (${res.status}): ${res.error ?? ""}`);
  const fields = res.data?.contact?.customFields ?? [];

  // Field id → field name ("MCA Bank Statements", "MCA Stips Documents", …) so a
  // generically-named file (image.jpg) still gets typed by the field it came from.
  const fieldName: Record<string, string> = opts.fieldNames ?? await loadFieldNames(cfg);

  // GHL shape: value = { <uuid>: { meta: { originalname, mimetype, size }, url } }
  const files: Array<{ ref: string; name: string; url: string; hint: string; mime?: string }> = [];
  for (const f of fields) {
    const v = f.value;
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const hint = fieldName[f.id] ?? "";
    for (const [ref, entry] of Object.entries(v as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const meta = (e.meta ?? {}) as Record<string, unknown>;
      const url = String(e.url ?? "");
      // GHL stores the multipart filename as if its UTF-8 bytes were Latin-1 — and
      // it did so TWICE for the emoji names a merchant used on MF-2026-0385, so
      // `customer_documents.filename` has been holding "Ã°ÂÂÂNEW Ã¢ÂÂCHASE SEPT
      // 2026.pdf" ever since. THIS is the origin: the row is written here, from
      // this string, and every downstream reader (the submission payload, the doc
      // checklist, the underwriter's ledger) has only ever shown what this line
      // stored. Repair it once, here, rather than in each reader. The storage path
      // below is unaffected — it is slugged to ASCII already.
      const name = repairMojibake(String(meta.originalname ?? meta.name ?? e.name ?? `${ref}.pdf`)).trim();
      const mime = typeof meta.mimetype === "string" ? (meta.mimetype as string) : undefined;
      if (url.startsWith("http")) files.push({ ref, name, url, hint, mime });
    }
  }
  out.found = files.length;
  if (!files.length) return out;

  const have = await knownRefsForCustomer(db, customerId);

  // Newly-synced docs whose filename typed them "other" — content-classified after
  // the loop so a mis-named bank statement never lands invisible to the underwriter.
  const otherDocIds: string[] = [];

  for (const file of files.slice(0, limit)) {
    if (have.has(file.ref)) { out.skipped++; continue; }
    try {
      // The Authorization header is dropped on GHL's cross-origin redirect to its
      // storage host (expected) — the signed redirect target serves the bytes.
      const bin = await fetch(file.url, {
        headers: { Authorization: `Bearer ${cfg.apiKey}`, Version: "2021-07-28" },
      });
      if (!bin.ok) { out.failed++; console.warn(`[ghlDocs] download ${bin.status} for ${file.name}`); continue; }
      const bytes = new Uint8Array(await bin.arrayBuffer());
      if (!bytes.length) { out.failed++; continue; }

      // Same bytes already on this customer (another route, another ref)? Record
      // the alias so the next pass skips the download, and store nothing.
      const sha = await sha256Hex(bytes);
      const dupeOf = await findDocBySha(db, customerId, sha, bytes.length);
      if (dupeOf) {
        await recordRefAlias(db, customerId, file.ref, dupeOf, "ghl-upload");
        have.add(file.ref);
        out.duplicates++;
        continue;
      }

      const ct = file.mime || contentTypeFor(file.name);
      const docType = docTypeFor(`${file.hint} ${file.name}`);
      const slug = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "upload";
      // Path convention: `customer/<uuid>/…`. Both `customer/<uuid>/..` and
      // `<uuid>/..` exist in this bucket and the RLS policies resolve the owner via
      // storage_path_customer_id(), which handles BOTH — never assume foldername[1].
      const path = `customer/${customerId}/${file.ref}-${slug}`;
      const up = await db.storage.from(DOC_BUCKET).upload(path, bytes, { contentType: ct, upsert: true });
      if (up.error) { out.failed++; console.warn(`[ghlDocs] storage upload failed: ${up.error.message}`); continue; }

      const { data: insRow, error: insErr } = await db.from("customer_documents").insert({
        customer_id: customerId,
        document_type: docType,
        filename: file.name,
        storage_path: path,
        file_size: bytes.length,
        mime_type: ct,
        status: "pending",
        external_ref: file.ref,
        content_sha256: sha,
        description: "Auto-synced from the merchant's GHL upload.",
      }).select("id").maybeSingle();
      if (insErr) {
        // 23505 = the unique (customer_id, external_ref) index — another run beat us
        // to it. That IS the idempotency guarantee working, not a failure.
        if ((insErr as { code?: string }).code === "23505") { out.skipped++; continue; }
        out.failed++;
        console.warn(`[ghlDocs] customer_documents insert failed: ${insErr.message}`);
        continue;
      }
      out.synced++;
      out.documents.push({ filename: file.name, document_type: docType, external_ref: file.ref });
      if (docType === "bank_statement") out.bankStatementsAdded++;
      // Filename couldn't type it → let CONTENT decide before it becomes invisible to
      // the underwriter (the SIS failure). Only the "other" case here to keep ingest
      // cheap; disagreements on typed docs are caught on the upload/underwrite paths.
      if (docType === "other" && insRow?.id) otherDocIds.push(insRow.id as string);
    } catch (e) {
      out.failed++;
      console.warn(`[ghlDocs] ingest error for ${file.name}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // Content-classify the "other"-typed docs (best-effort — a classification
  // hiccup must never fail the ingest). A corrected bank_statement updates the
  // row before the underwriter reads it.
  // Bounded, NOT Promise.all: each reconcile downloads and base64-encodes a whole
  // PDF, so fanning out over every untyped doc made peak memory scale with the
  // merchant's document count. A 25+ document dump exceeded the edge worker's
  // ceiling, which the runtime answers with an uncatchable SIGKILL surfaced as
  // HTTP 546 — the caller gets no error message at all. 4 at a time is plenty.
  if (otherDocIds.length) {
    try {
      const outcomes: Awaited<ReturnType<typeof reconcileDocumentType>>[] = [];
      const CLASSIFY_POOL = 4;
      for (let i = 0; i < otherDocIds.length; i += CLASSIFY_POOL) {
        outcomes.push(...await Promise.all(
          otherDocIds.slice(i, i + CLASSIFY_POOL).map((id) =>
            reconcileDocumentType(db, { documentId: id, authority: "machine" })),
        ));
      }
      // Count any that content promoted to bank_statement — the DB row is already
      // corrected; this only keeps the returned tally honest for the caller's log.
      for (const oc of outcomes) if (oc.changed && oc.to === "bank_statement") out.bankStatementsAdded++;
    } catch (e) {
      console.warn(`[ghlDocs] content reclassify pass failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  return out;
}

/** Resolve the GHL contact id behind a customer (null when unlinked). */
export async function ghlContactIdForCustomer(
  db: SupabaseClient,
  customerId: string,
): Promise<string | null> {
  const { data } = await db
    .from("customers")
    .select("ghl_contact_id")
    .eq("id", customerId)
    .maybeSingle();
  return (data?.ghl_contact_id as string | null) ?? null;
}

/** Field id → field name for the location's custom fields (one GHL call). */
export async function loadFieldNames(cfg: GhlConfig): Promise<Record<string, string>> {
  const defs = await ghlFetch<{ customFields?: Array<{ id: string; name: string }> }>(
    cfg, "GET", `/locations/${cfg.locationId}/customFields`,
  );
  const out: Record<string, string> = {};
  for (const fd of (defs.data?.customFields ?? [])) out[fd.id] = fd.name;
  return out;
}

export interface CustomerIngestResult extends IngestResult {
  /** Contacts whose upload fields were read. */
  contactsRead: string[];
  /** Contacts in the merchant's set we REFUSED to read because they also belong
   *  to another customer — filing their files here could misfile them. */
  contactsSkippedShared: string[];
  /** Contacts we tried and could not read (GHL error) — a hole, not an absence. */
  contactErrors: string[];
  /** Identity could not be resolved at all. */
  unreadable: string | null;
}

/**
 * Pull upload-field files from EVERY GHL contact that belongs to this merchant —
 * and only to this merchant. A merchant is a SET of contacts
 * (merchant-is-a-set-of-ghl-contacts); Aneidy's and Rv Logistics' files sat on
 * contacts our single pointer never read.
 *
 * Exclusivity is the safety rule: a contact that customer_ids_for_ghl also maps
 * to ANOTHER customer (one owner, several businesses) is skipped and reported,
 * because there is no way to tell from an upload field which business a file is
 * for. Cost: 1 GHL call per contact + 1 for field names, no downloads for refs
 * already known.
 */
export async function ingestGhlUploadsForCustomer(
  db: SupabaseClient,
  customerId: string,
  opts: { cfg?: GhlConfig } = {},
): Promise<CustomerIngestResult> {
  const out: CustomerIngestResult = {
    found: 0, synced: 0, skipped: 0, bankStatementsAdded: 0, failed: 0, duplicates: 0, documents: [],
    contactsRead: [], contactsSkippedShared: [], contactErrors: [], unreadable: null,
  };
  const identity = await loadMerchantIdentity(db, { customerId });
  if (!identity.readable) { out.unreadable = identity.unreadableReason ?? "identity unreadable"; return out; }
  if (!identity.contactIds.length) return out;

  let ownersOf: Map<string, Set<string>>;
  try { ownersOf = await contactOwners(db, identity.contactIds); } catch (e) {
    out.unreadable = e instanceof Error ? e.message : String(e);
    return out;
  }

  const cfg = opts.cfg ?? await getGhlConfig(db);
  let fieldNames: Record<string, string> | null = null;
  for (const contactId of identity.contactIds) {
    // A contact in the set that ALSO belongs to another customer is skipped. (A
    // contact with no owner row at all is in the set only via the caller — keep it.)
    const o = ownersOf.get(contactId);
    if (o && !ownedExclusivelyBy(ownersOf, contactId, customerId)) { out.contactsSkippedShared.push(contactId); continue; }
    try {
      fieldNames ??= await loadFieldNames(cfg);
      const r = await ingestGhlDocuments(db, customerId, contactId, { cfg, fieldNames });
      out.contactsRead.push(contactId);
      out.found += r.found; out.synced += r.synced; out.skipped += r.skipped;
      out.bankStatementsAdded += r.bankStatementsAdded; out.failed += r.failed;
      out.duplicates += r.duplicates; out.documents.push(...r.documents);
    } catch (e) {
      out.contactErrors.push(`${contactId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/**
 * GHL serves a completed document's signed PDF at a public pdf-stream path keyed
 * by the document id AND its name (verified 2026-12-07: the wrong filename 404s).
 * The completion email GHL sends carries exactly this URL; we derive it rather
 * than fetch that email. Name → file: whitespace becomes "_"
 * ("04B MCA PREFILL" → 04B_MCA_PREFILL.pdf). A second, stricter candidate covers
 * names with punctuation; if neither serves a PDF we say so — never guess more.
 */
export function signedPdfCandidates(locationId: string, documentId: string, docName: string): string[] {
  const base = `https://services.leadconnectorhq.com/proposals/document/public/pdf-stream?p=location/${locationId}/documents/${documentId}/`;
  const a = docName.trim().replace(/\s+/g, "_");
  const b = docName.trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return [...new Set([a, b])].filter(Boolean).map((n) => base + encodeURIComponent(`${n}.pdf`));
}

export interface SignedPdfResult {
  /** stored | already_on_file | duplicate | not_found | error */
  outcome: string;
  documentRowId: string | null;
  detail: string | null;
}

/**
 * Store a merchant's SIGNED application PDF as a customer_documents
 * 'application' row — the slot submit-to-funders' hard gate checks. Idempotent
 * on external_ref = "ghl-signed:<documentId>" and on the bytes.
 */
export async function pullSignedApplicationPdf(
  db: SupabaseClient,
  cfg: GhlConfig,
  customerId: string,
  documentId: string,
  docName: string,
  signedAt: string | null,
): Promise<SignedPdfResult> {
  const ref = `ghl-signed:${documentId}`;
  try {
    const have = await knownRefsForCustomer(db, customerId);
    if (have.has(ref)) return { outcome: "already_on_file", documentRowId: null, detail: null };

    let bytes: Uint8Array | null = null;
    let lastStatus = 0;
    for (const url of signedPdfCandidates(cfg.locationId, documentId, docName)) {
      const r = await fetch(url, { headers: { "User-Agent": "curl/8.4.0" } });
      lastStatus = r.status;
      const ct = r.headers.get("content-type") ?? "";
      if (r.ok && /pdf/i.test(ct)) { bytes = new Uint8Array(await r.arrayBuffer()); break; }
      await r.body?.cancel();
    }
    if (!bytes || !bytes.length) {
      return { outcome: "not_found", documentRowId: null, detail: `pdf-stream returned ${lastStatus} for "${docName}"` };
    }
    const sha = await sha256Hex(bytes);
    const dupeOf = await findDocBySha(db, customerId, sha, bytes.length);
    if (dupeOf) {
      await recordRefAlias(db, customerId, ref, dupeOf, "ghl-signed-pdf");
      return { outcome: "duplicate", documentRowId: dupeOf, detail: null };
    }
    const day = (signedAt ?? new Date().toISOString()).slice(0, 10);
    const slug = docName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "application";
    const path = `customer/${customerId}/signed-${documentId}-${slug}.pdf`;
    const up = await db.storage.from(DOC_BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: true });
    if (up.error) return { outcome: "error", documentRowId: null, detail: `storage upload failed: ${up.error.message}` };
    const { data: row, error } = await db.from("customer_documents").insert({
      customer_id: customerId,
      document_type: "application",
      filename: `Signed application — ${docName} (${day}).pdf`,
      storage_path: path,
      file_size: bytes.length,
      mime_type: "application/pdf",
      status: "pending",
      external_ref: ref,
      content_sha256: sha,
      description: `Signed ${docName} pulled from GHL (document ${documentId}, signed ${signedAt ?? "date unknown"}).`,
    }).select("id").maybeSingle();
    if (error) {
      if ((error as { code?: string }).code === "23505") return { outcome: "already_on_file", documentRowId: null, detail: null };
      return { outcome: "error", documentRowId: null, detail: `insert failed: ${error.message}` };
    }
    return { outcome: "stored", documentRowId: (row?.id as string) ?? null, detail: null };
  } catch (e) {
    return { outcome: "error", documentRowId: null, detail: e instanceof Error ? e.message : String(e) };
  }
}
