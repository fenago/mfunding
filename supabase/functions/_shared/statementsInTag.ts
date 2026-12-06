// statementsInTag — ONE place that puts `portal-statements-in` on a merchant.
//
// WHY. "MCA 06 - Bank Statements (Seq A)" checks this contact tag (If/Else)
// before its "we still need your bank statements" nudge. Three lanes write it:
//   • portal / link uploads        → _shared/merchantDocArrived.ts (own call, unchanged)
//   • a deal MOVING to bank_statements with statements on file → deal-stage-sync
//   • ANY bank_statement row landing on customer_documents (email sweep,
//     poll-funder-replies merchant phase, staff upload, a reclassification to
//     bank_statement) → trigger trg_customer_documents_statements_in → pg_net →
//     deal-stage-sync {action:"statements_in"}  (migration 20261206j)
// The last two share THIS helper and its ledger (merchant_statements_in_tag), so
// a contact already tagged by one lane costs zero GHL calls on the other.
//
// IDENTITY. A merchant is a SET of GHL contacts (merchantIdentity) — every one
// of them is tagged, because MCA 06 may be running on any of them.
//
// SAFETY.
//   • hold=true on the ledger row → never tag (MF-2026-0507 Krysbel: statements
//     known mis-filed by sender, awaiting human review).
//   • A document that came in by EMAIL is filed by SENDER match (memory
//     email-doc-ingest-files-by-sender). When the merchant's contacts/emails
//     resolve to MORE THAN ONE customer, the filing is ambiguous → not tagged,
//     receipt says so. A single-customer sender who emails ANOTHER business's
//     statements is NOT detectable here (classification stores no holder name).
//   • Ledger or identity unreadable → not tagged, ok=false. Never "probably fine".
//
// COST. ≤1 GHL call per merchant contact not already in the ledger; 0 on repeat.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { addContactTags, getGhlConfig, type GhlConfig } from "./ghl.ts";
import { loadMerchantIdentity } from "./merchantIdentity.ts";

export const STATEMENTS_IN_TAG = "portal-statements-in";

/** description prefixes written by the two email ingesters. */
const EMAIL_PROVENANCE = [
  "Auto-scraped from the merchant's emailed attachment.", // _shared/ghlEmailDocs.ts
  "Auto-filed from the merchant's email reply",           // poll-funder-replies runMerchantPhase
];

export function isEmailProvenance(description: string | null | undefined): boolean {
  const d = String(description ?? "");
  return EMAIL_PROVENANCE.some((p) => d.startsWith(p));
}

export interface StatementsInResult {
  /** false = something we needed was unreadable or a GHL write failed. */
  ok: boolean;
  tagged: boolean;
  reason: string;
  /** true when we deliberately did not tag and a human should look. */
  needs_review?: boolean;
  provenance?: "email" | "other";
  contacts?: Record<string, number | "already-tagged">;
  [k: string]: unknown;
}

export async function tagStatementsInForCustomer(
  db: SupabaseClient,
  args: {
    customerId: string;
    /** Deal-level pointer, folded into identity resolution. */
    contactId?: string | null;
    /** The document that caused this (trigger lane). Drives the provenance check. */
    documentId?: string | null;
    source: "doc_insert" | "stage_move";
    cfg?: GhlConfig;
  },
): Promise<StatementsInResult> {
  const { customerId } = args;

  // 1. Ledger: hold + who we already tagged. Unreadable → refuse (a hold we
  //    could not read is not a hold we can ignore).
  const { data: led, error: ledErr } = await db.from("merchant_statements_in_tag")
    .select("hold, hold_reason, tagged_contact_ids").eq("customer_id", customerId).maybeSingle();
  if (ledErr) return { ok: false, tagged: false, reason: `ledger UNREADABLE (${ledErr.message}) — not tagged` };
  if (led?.hold) {
    return { ok: true, tagged: false, needs_review: true, reason: `HOLD — ${led.hold_reason ?? "no reason recorded"}` };
  }
  const already = new Set<string>((led?.tagged_contact_ids as string[] | null) ?? []);

  // 2. The triggering document, if any: still a bank statement, still this customer?
  let provenance: "email" | "other" = "other";
  if (args.documentId) {
    const { data: doc, error: docErr } = await db.from("customer_documents")
      .select("customer_id, document_type, description").eq("id", args.documentId).maybeSingle();
    if (docErr) return { ok: false, tagged: false, reason: `document UNREADABLE (${docErr.message}) — not tagged` };
    if (!doc) return { ok: true, tagged: false, reason: "document no longer exists — not tagged" };
    if (doc.customer_id !== customerId) {
      return { ok: true, tagged: false, reason: "document re-filed to another customer since the trigger — not tagged" };
    }
    if (doc.document_type !== "bank_statement") {
      return { ok: true, tagged: false, reason: `document is now ${doc.document_type} — not tagged` };
    }
    if (isEmailProvenance(doc.description as string | null)) provenance = "email";
  }

  // 3. Identity — every contact of the merchant.
  const ident = await loadMerchantIdentity(db, { customerId, contactId: args.contactId ?? null });
  if (!ident.readable || ident.contactIds.length === 0) {
    return {
      ok: false, tagged: false, provenance,
      reason: `merchant identity unreadable (${ident.unreadableReason ?? "no GHL contacts"}) — not tagged`,
    };
  }

  // 4. Email-filed statements: refuse when the identity is shared with another
  //    customer — the sender match that filed it could have picked either.
  if (provenance === "email") {
    const { data: owners, error: oErr } = await db.rpc("customer_ids_for_ghl", {
      p_contact_ids: ident.contactIds, p_emails: ident.emails,
    });
    if (oErr) {
      return { ok: false, tagged: false, provenance, reason: `sender attribution UNREADABLE (${oErr.message}) — not tagged` };
    }
    const distinct = [...new Set(((owners ?? []) as Array<{ customer_id: string }>).map((r) => r.customer_id))];
    if (distinct.length > 1) {
      return {
        ok: true, tagged: false, needs_review: true, provenance,
        reason: `emailed statement, but this merchant's contacts/emails map to ${distinct.length} customers — ` +
          "filing by sender is ambiguous, not tagged",
        customers: distinct,
      };
    }
  }

  // 5. Tag every contact not already in the ledger.
  const todo = ident.contactIds.filter((c) => !already.has(c));
  const contacts: Record<string, number | "already-tagged"> = {};
  for (const c of ident.contactIds) if (already.has(c)) contacts[c] = "already-tagged";
  if (todo.length === 0) {
    return { ok: true, tagged: false, provenance, contacts, reason: "every merchant contact already tagged (ledger) — 0 GHL calls" };
  }

  const cfg = args.cfg ?? await getGhlConfig(db);
  const done: string[] = [];
  let failed = 0;
  let capHit = false;
  for (const c of todo) {
    const r = await addContactTags(cfg, c, [STATEMENTS_IN_TAG]);
    contacts[c] = r.status;
    if (r.ok) done.push(c);
    else {
      failed++;
      // Daily cap: stop, don't burn the next contact's retries too.
      if (r.status === 429 && r.rate?.dailyRemaining === 0) { capHit = true; break; }
    }
  }

  // 6. Ledger write — checked. A tag that landed but was not recorded only costs
  //    a repeat call next time; say so rather than swallow it.
  const nowIso = new Date().toISOString();
  const result = {
    source: args.source, document_id: args.documentId ?? null, provenance, contacts, at: nowIso,
  };
  const { error: upErr } = await db.from("merchant_statements_in_tag").upsert({
    customer_id: customerId,
    tagged_contact_ids: [...already, ...done],
    ...(done.length ? { last_tagged_at: nowIso } : {}),
    last_result: result,
    updated_at: nowIso,
  }, { onConflict: "customer_id" });

  return {
    ok: failed === 0 && !upErr,
    tagged: done.length > 0,
    provenance,
    contacts,
    reason: failed
      ? `${failed} of ${todo.length} contact tag writes FAILED${capHit ? " (GHL daily cap — aborted)" : ""}`
      : `tagged ${done.length} contact(s)`,
    ...(upErr ? { ledger_error: `ledger write FAILED: ${upErr.message}` } : {}),
  };
}
