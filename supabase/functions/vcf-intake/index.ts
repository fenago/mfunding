// vcf-intake — RETIRED (410 Gone) on 2026-12-06.
//
// This was the PUBLIC intake for the VCF (debt relief / consolidation) funnel:
// verify_jwt = false, no secret, no captcha, no rate limit, and it created a
// customer + a VCF deal + a GHL contact + a VCF "New Lead (Distressed)"
// opportunity (which fires the "VCF 01" workflow) for anyone who POSTed a name,
// email and phone.
//
// The public pages that called it were unrouted ON PURPOSE (src/router/index.tsx:
// debt relief is an A2P 10DLC prohibited category), but the API stayed open —
// so anything on the internet could still mint VCF leads and trigger GHL
// outreach under this brand. The funnel was retired deliberately, so the
// endpoint is too: it refuses every request and writes nothing.
//
// The one routed page that still posted here (BusinessHealthScorecardPage, for
// high-debt-load results) now sends those leads through mca-intake instead.
// The VCF pipeline itself (deal_type 'vcf', its stages, the VCF GHL pipeline,
// the admin surfaces) is untouched. If VCF intake ever returns it belongs on its
// own domain/brand — rebuild it there with a captcha + rate limit, don't revert
// this file. The previous implementation is in git history (commit 5000a05).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders } from "../_shared/ghl.ts";

Deno.serve((req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  return new Response(
    JSON.stringify({ error: "gone", detail: "This intake endpoint has been retired and no longer accepts submissions." }),
    { status: 410, headers: { ...corsHeaders, "Content-Type": "application/json" } },
  );
});
