// application-statements-sweep — the hourly clock behind the statements request.
//
// Reminds a merchant who was asked for bank statements and has sent none (twice at
// most), and retries a statements request that failed. All of it is in
// ../_shared/applicationStatementsSweep.ts, including what it costs GoHighLevel
// (nothing at all on a run where nothing is due).
//
// SWITCHES  platform_settings.application_auto_emails.statements_reminder (FALSE
// until the owner retires the GoHighLevel workflow "MCA 06 - Bank Statements") and
// .statements_request; both off while application_send_mode is "legacy".
//
// SCHEDULE  cron job `application-statements-sweep-hourly`, created INACTIVE by
// migration 20261229n. Turn it on with:
//   select cron.alter_job((select jobid from cron.job where jobname = 'application-statements-sweep-hourly'), active := true);
//
// Auth: cron-only. verify_jwt = false; the shared secret (?secret= / x-ghl-secret)
// gates it, exactly like ghl-doc-sweep. There is no request body: nothing a caller
// sends can choose who is emailed.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, serviceClient } from "../_shared/ghl.ts";
import { runStatementsSweep } from "../_shared/applicationStatementsSweep.ts";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const db = serviceClient();
    const url = new URL(req.url);
    const provided = url.searchParams.get("secret") ?? req.headers.get("x-ghl-secret") ?? "";
    const { data: gc } = await db.rpc("get_ghl_config");
    const expected = (gc?.webhook_secret as string | undefined) ?? Deno.env.get("GHL_WEBHOOK_SECRET") ?? "";
    if (!expected || provided !== expected) return json({ error: "forbidden" }, 403);

    const r = await runStatementsSweep({ db });
    return json({ ok: true, ...r });
  } catch (e) {
    console.error("[application-statements-sweep] unhandled:", e instanceof Error ? e.message : String(e));
    return json({ ok: false, error: "sweep failed" }, 500);
  }
});
