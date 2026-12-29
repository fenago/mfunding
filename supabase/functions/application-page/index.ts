// application-page — the merchant's side of the one application link. PUBLIC.
//
// POST { token, action: "load" | "save" | "finish", ... }   or   { action: "start", ... }
//
// verify_jwt = false: the merchant has no login. Access is the signed link token,
// checked in constant time before any database read, then a rate limit that FAILS
// CLOSED. No table this touches has an anon policy; the service role does the work
// behind the token. The logic lives in ../_shared/applicationPage.ts.
// Requires the APPLICATION_LINK_SECRET environment variable.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { corsHeaders, serviceClient } from "../_shared/ghl.ts";
import { handleApplicationPage } from "../_shared/applicationPage.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      // The answers are personal: never cached by a browser or a proxy.
      headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
    });
  if (req.method !== "POST") return json({ ok: false, reason: "bad_request", message: "Method not allowed" }, 405);
  let body: unknown;
  try { body = await req.json(); } catch { return json({ ok: false, reason: "bad_request", message: "invalid JSON" }, 400); }
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
  try {
    const r = await handleApplicationPage({ db: serviceClient(), secret: Deno.env.get("APPLICATION_LINK_SECRET") }, { body, ip });
    return json(r.body, r.status, r.headers);
  } catch (e) {
    // Never the error text: it can carry a value from the row.
    console.error("[application-page] unhandled:", e instanceof Error ? e.name : "error");
    return json({ ok: false, reason: "error", message: "Something went wrong. Please try again in a few minutes, or call us." }, 500);
  }
});
