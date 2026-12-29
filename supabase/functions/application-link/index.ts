// application-link — staff side of the one application link.
//
// POST { action: "send" | "status" | "revoke", dealId } · { action: "saveOwner2", dealId, answers }
//   send    email the merchant their application link (creates or reuses the deal's
//           open link), move the deal to Application Sent, stamp who sent it.
//   status  the link's state, the step gates, and whether GoHighLevel says the
//           email was delivered (read back — our own timestamp is not proof).
//   revoke  kill the deal's open link.
//
// Auth: verify_jwt = true at the gateway + an in-code role check (closer / admin /
// super_admin / employee); a closer who is not a processor only on their own deals.
// The logic lives in ../_shared/applicationLink.ts so it can be tested without
// starting a server. Requires the APPLICATION_LINK_SECRET environment variable.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, serviceClient } from "../_shared/ghl.ts";
import { handleApplicationLink } from "../_shared/applicationLink.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", ...headers } });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
  let body: unknown;
  try { body = await req.json(); } catch { return json({ ok: false, error: "invalid JSON" }, 400); }
  try {
    const r = await handleApplicationLink(
      { db: serviceClient(), secret: Deno.env.get("APPLICATION_LINK_SECRET") },
      { authHeader: req.headers.get("Authorization"), body },
    );
    return json(r.body, r.status, r.headers);
  } catch (e) {
    console.error("[application-link] unhandled:", e instanceof Error ? e.message : String(e));
    return json({ ok: false, reason: "error", error: "Something went wrong. Nothing further was done — check the deal before retrying." }, 500);
  }
});
