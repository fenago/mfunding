// ingest-ghl-documents — pull a merchant's GHL-uploaded files into our storage.
//
// Merchants upload bank statements/ID/etc. through the GHL secure-upload link, so
// the files live on the GHL contact — NOT in Supabase. Everything server-side that
// reads `customer_documents` (the AI underwriter above all) was therefore blind to
// them. This function is the bridge; `underwrite-deal` also calls the same shared
// helper inline, so "Run underwriting" self-heals without anyone thinking about it.
//
// A MERCHANT IS A SET OF CONTACTS. Every path here reads the upload fields of
// every contact in the merchant's identity set that belongs to that merchant ALONE
// (ingestGhlUploadsForCustomer). Aneidy (MF-2026-0510) is why this is push-first:
// five BofA statements sat in her upload field for days because nothing ever
// looked — the files only came across on a native contact webhook or when
// underwriting happened to run with zero statements.
//
// ── CALLERS ──────────────────────────────────────────────────────────────────
//   POST { dealId } | { customerId }                       staff button / service
//   POST { customerId, signedDocumentId, signedDocName,
//          signedAt, reason:"app_signature" }              DB trigger on
//        ghl_doc_completions (trg_ghl_doc_completions_ingest_uploads, pg_net):
//        the moment an application signature lands, pull the upload fields AND
//        the signed application PDF into the 'application' slot that
//        submit-to-funders' hard gate checks.
//   POST ?sweep=1                                          nightly SAFETY NET only
//        (cron). Narrow on purpose — see runSafetyNet().
//
// Auth: signed-in staff (closer/admin/super_admin), a service-role bearer, OR the
// cron path (?secret=<GHL webhook_secret> + the anon key as bearer to pass the
// gateway's verify_jwt). Read-only against GHL — it downloads, it never writes.
// Idempotent: external_ref (GHL file id) + customer-scoped sha256.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, serviceClient, getGhlConfig, type GhlConfig } from "../_shared/ghl.ts";
import { ingestGhlUploadsForCustomer, pullSignedApplicationPdf, type SignedPdfResult } from "../_shared/ghlDocs.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function jwtRole(token: string): string | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    return (JSON.parse(atob(b64)) as { role?: string }).role ?? null;
  } catch {
    return null;
  }
}

const CLOSED_STATUSES = ["nurture", "declined", "dead", "funded", "renewal_eligible", "restructure_executed", "servicing"];

// ── SAFETY NET (ghl-standing-consumers-ledger) ───────────────────────────────
// Push is the primary path (signature trigger + ghl-event-hook type=contact +
// ghl-webhook's contact handler). This nightly pass only catches what a push
// missed, and its cost tracks the WORK LEFT, not the book:
//   * only OPEN deals in application_sent / docs_collected,
//   * only merchants with ZERO non-rejected bank statements (drains itself the
//     moment statements land),
//   * a merchant checked in the last SAFETY_RECHECK_HOURS is skipped,
//   * capped at SAFETY_MAX per run.
// Measured 2026-12-07: 11 qualifying deals → ~12-25 GHL calls/night.
const SAFETY_STATUSES = ["application_sent", "docs_collected"];
const SAFETY_MAX = 40;
const SAFETY_RECHECK_HOURS = 20;

// FIRE AND FORGET. Awaiting underwrite-deal here held this request open for the
// whole underwriting run (2026-12-07: Aneidy's ingest finished in ~12s, then sat
// until the 150s gateway idle timeout) — and the nightly safety net would have
// serialised one full underwriting per merchant. underwrite-deal runs in its own
// worker; waitUntil only keeps this one alive long enough for the request to leave.
function triggerUnderwriting(dealId: string): void {
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return;
    const p = fetch(`${url}/functions/v1/underwrite-deal`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ dealId, mode: "auto" }),
    }).then((r) => { r.body?.cancel().catch(() => {}); }).catch(() => {});
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(p);
  } catch { /* best-effort — underwriting must never break the ingest */ }
}

/** The merchant's newest open deal (the one collecting docs), else newest any. */
async function dealForCustomer(db: SupabaseClient, customerId: string): Promise<{ id: string; status: string } | null> {
  const { data, error } = await db.from("deals").select("id, status, updated_at")
    .eq("customer_id", customerId).order("updated_at", { ascending: false }).limit(10);
  if (error) throw new Error(`deal lookup failed: ${error.message}`);
  const rows = (data ?? []) as Array<{ id: string; status: string }>;
  return rows.find((r) => !CLOSED_STATUSES.includes(r.status)) ?? rows[0] ?? null;
}

interface RunOpts {
  reason: string;
  signed?: { documentId: string; docName: string; signedAt: string | null } | null;
  triggerUnderwrite: boolean;
  cfg?: GhlConfig;
}

/** Ingest one merchant; stamp the check; note the deal when something arrived. */
async function runForCustomer(db: SupabaseClient, customerId: string, opts: RunOpts) {
  const cfg = opts.cfg ?? await getGhlConfig(db);
  const uploads = await ingestGhlUploadsForCustomer(db, customerId, { cfg });
  let signedPdf: SignedPdfResult | null = null;
  if (opts.signed?.documentId && opts.signed.docName) {
    signedPdf = await pullSignedApplicationPdf(
      db, cfg, customerId, opts.signed.documentId, opts.signed.docName, opts.signed.signedAt,
    );
  }

  // Stamp the check only when every contact was actually READ — a pass with a
  // hole in it must not push the merchant out of tomorrow's safety net.
  if (!uploads.unreadable && uploads.contactErrors.length === 0) {
    const { error } = await db.from("customers")
      .update({ ghl_uploads_checked_at: new Date().toISOString() }).eq("id", customerId);
    if (error) console.warn(`[ingest-ghl-documents] check stamp failed for ${customerId}: ${error.message}`);
  }

  const deal = await dealForCustomer(db, customerId);
  const stored = uploads.synced + (signedPdf?.outcome === "stored" ? 1 : 0);
  if (deal && (stored > 0 || signedPdf?.outcome === "not_found" || signedPdf?.outcome === "error")) {
    const parts: string[] = [];
    if (uploads.synced) parts.push(`${uploads.synced} upload-form file(s)`);
    if (signedPdf?.outcome === "stored") parts.push("the signed application PDF");
    const subject = stored > 0
      ? `📎 Pulled ${parts.join(" + ")} from GHL (${opts.reason})`
      : `⚠ Signed application PDF could not be pulled from GHL (${opts.reason})`;
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal",
      entity_id: deal.id,
      interaction_type: "note",
      subject,
      content: JSON.stringify({
        source: "ingest-ghl-documents",
        reason: opts.reason,
        uploads_found: uploads.found,
        uploads_synced: uploads.synced,
        uploads_duplicates: uploads.duplicates,
        bank_statements_added: uploads.bankStatementsAdded,
        contacts_read: uploads.contactsRead,
        contacts_skipped_shared: uploads.contactsSkippedShared,
        contact_errors: uploads.contactErrors,
        documents: uploads.documents.map((d) => ({ filename: d.filename, type: d.document_type })),
        signed_pdf: signedPdf,
      }),
    });
    if (error) console.warn(`[ingest-ghl-documents] activity note failed: ${error.message}`);
  }

  let underwriteTriggered = false;
  if (opts.triggerUnderwrite && uploads.bankStatementsAdded > 0 && deal) {
    triggerUnderwriting(deal.id);
    underwriteTriggered = true;
  }
  return { customerId, dealId: deal?.id ?? null, ...uploads, signed_pdf: signedPdf, underwrite_triggered: underwriteTriggered };
}

async function runSafetyNet(db: SupabaseClient) {
  const { data: deals, error } = await db.from("deals")
    .select("id, customer_id, status, customers!inner(ghl_uploads_checked_at)")
    .in("status", SAFETY_STATUSES)
    .not("customer_id", "is", null);
  if (error) throw new Error(`candidate read failed: ${error.message}`);

  const recheckBefore = Date.now() - SAFETY_RECHECK_HOURS * 3600 * 1000;
  const customerIds = [...new Set(((deals ?? []) as Array<Record<string, unknown>>)
    .filter((d) => {
      const at = (d.customers as { ghl_uploads_checked_at?: string | null } | null)?.ghl_uploads_checked_at;
      return !at || Date.parse(at) < recheckBefore;
    })
    .map((d) => d.customer_id as string))];
  if (!customerIds.length) return { candidates: 0, checked: 0, results: [] as unknown[] };

  // Drain: merchants that already have a live bank statement are done.
  const { data: haveStmts, error: sErr } = await db.from("customer_documents")
    .select("customer_id").in("customer_id", customerIds)
    .eq("document_type", "bank_statement").neq("status", "rejected");
  if (sErr) throw new Error(`statement read failed: ${sErr.message}`);
  const done = new Set((haveStmts ?? []).map((r: { customer_id: string }) => r.customer_id));
  const todo = customerIds.filter((c) => !done.has(c)).slice(0, SAFETY_MAX);

  const cfg = await getGhlConfig(db);
  const results: unknown[] = [];
  for (const customerId of todo) {
    try {
      const r = await runForCustomer(db, customerId, { reason: "nightly safety net", triggerUnderwrite: true, cfg });
      results.push({
        customer_id: customerId, found: r.found, synced: r.synced, duplicates: r.duplicates,
        bank: r.bankStatementsAdded, contact_errors: r.contactErrors.length, unreadable: r.unreadable,
      });
    } catch (e) {
      results.push({ customer_id: customerId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { candidates: customerIds.length, checked: todo.length, results };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const db = serviceClient();
  const url = new URL(req.url);

  // ── Auth: cron/trigger secret, service role, or staff session ──
  const providedSecret = url.searchParams.get("secret") ?? req.headers.get("x-ghl-secret") ?? "";
  let isCron = false;
  if (providedSecret) {
    const { data: gc } = await db.rpc("get_ghl_config");
    const expected = (gc?.webhook_secret as string | undefined) ?? Deno.env.get("GHL_WEBHOOK_SECRET") ?? "";
    if (!expected || providedSecret !== expected) return json({ error: "forbidden" }, 403);
    isCron = true;
  }
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const isServiceCall = !!token && (token === serviceKey || jwtRole(token) === "service_role");
  if (!isCron && !isServiceCall) {
    if (!token) return json({ error: "Missing authorization" }, 401);
    const { data: userData, error: userErr } = await db.auth.getUser(token);
    const caller = userData?.user;
    if (userErr || !caller) return json({ error: "Invalid session" }, 401);
    const { data: prof } = await db.from("profiles").select("role").eq("id", caller.id).single();
    const role = prof?.role as string | undefined;
    if (!role || !["closer", "admin", "super_admin"].includes(role)) {
      return json({ error: "Forbidden — staff only" }, 403);
    }
  }

  try {
    if (url.searchParams.get("sweep") === "1") {
      if (!isCron && !isServiceCall) return json({ error: "sweep is cron-only" }, 403);
      const r = await runSafetyNet(db);
      return json({ ok: true, mode: "safety_net", ...r });
    }

    let body: {
      dealId?: string; customerId?: string; reason?: string;
      signedDocumentId?: string; signedDocName?: string; signedAt?: string | null;
      triggerUnderwrite?: boolean;
    };
    try { body = await req.json(); } catch { return json({ error: "invalid JSON" }, 400); }
    if (!body.dealId && !body.customerId) return json({ error: "dealId or customerId is required" }, 400);

    let customerId = body.customerId ?? null;
    if (!customerId && body.dealId) {
      const { data: deal, error } = await db
        .from("deals").select("customer_id").eq("id", body.dealId).maybeSingle();
      if (error || !deal) return json({ error: `deal not found: ${body.dealId}` }, 404);
      customerId = deal.customer_id as string;
    }
    if (!customerId) return json({ error: "could not resolve a customer" }, 404);

    const result = await runForCustomer(db, customerId, {
      reason: body.reason ?? (isCron ? "push" : "manual import"),
      signed: body.signedDocumentId
        ? { documentId: body.signedDocumentId, docName: body.signedDocName ?? "", signedAt: body.signedAt ?? null }
        : null,
      // Push paths re-underwrite on new statements; the staff button historically
      // did not (underwrite-deal ingests inline), so it stays opt-in there.
      triggerUnderwrite: body.triggerUnderwrite ?? isCron,
    });
    if (result.unreadable) {
      return json({ error: `This merchant's GoHighLevel identity could not be read: ${result.unreadable}`, ...result }, 422);
    }
    if (!result.contactsRead.length && !result.contactsSkippedShared.length && !result.contactErrors.length) {
      return json({ error: "This merchant has no linked GoHighLevel contact, so there are no uploads to import.", ...result }, 422);
    }
    return json({ ok: true, ...result });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "unknown error" }, 500);
  }
});
