// partner-signup — PUBLIC intake for the referral partner program.
// Inserts a referral_partner (status 'inactive' = pending review) via service role,
// so no anon RLS on referral_partners is needed. Deployed with verify_jwt = false.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, serviceClient } from "../_shared/ghl.ts";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

// Keep in lockstep with PARTNER_TYPES in src/services/referralService.ts.
// partner_type is a plain text column (no enum / CHECK), so new values need no migration.
const VALID_TYPES = [
  "merchant_services", "trucking", "insurance_agent", "distributor_vendor", "equipment_vendor", "isobroker",
  "cpa", "bookkeeper", "business_broker", "franchise_consultant", "banker", "real_estate_agent",
  "attorney", "other",
];

// Program path the partner signed up for. referral_partners has no path column, so the
// path is recorded as a "[path: …]" prefix on notes (readable on /admin/referrals).
const VALID_PATHS = ["working_capital", "lending", "both"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "invalid JSON" }, 400); }

  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim();
  if (!name || !email) return json({ error: "name and email are required" }, 400);

  const partner_type = VALID_TYPES.includes(String(body.partner_type)) ? String(body.partner_type) : "other";
  const path = VALID_PATHS.includes(String(body.path)) ? String(body.path) : "unspecified";
  const userNotes = String(body.notes ?? "").trim().slice(0, 4000);
  const notes = `[path: ${path}]${userNotes ? ` ${userNotes}` : ""}`;

  const db = serviceClient();
  const { error } = await db.from("referral_partners").insert({
    name,
    email,
    company: (body.company as string) || null,
    phone: (body.phone as string) || null,
    partner_type,
    status: "inactive", // pending review
    notes,
  });
  if (error) return json({ error: `could not submit: ${error.message}` }, 500);

  return json({ ok: true });
});
