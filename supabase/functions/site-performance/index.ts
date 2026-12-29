// site-performance — one read-only window onto every site tool, for the
// /admin/site-performance page (GA4, Search Console, PostHog, Sentry,
// PageSpeed/Lighthouse, UptimeRobot, Tawk.to presence, live site checks).
//
// POST { tool, ...params, force? }
//   tool    "ga4" | "gsc" | "posthog" | "sentry" | "lighthouse" | "uptime" | "checks" | "tawk"
//   days    7 | 28                      (ga4, gsc, posthog; default 28)
//   page    "home" | "apply"            (lighthouse; default home)
//   strategy "mobile" | "desktop"       (lighthouse; default mobile)
//   force   true = skip the cache
//
// → 200 ToolResult (see tools.ts): { tool, status, fetched_at, cached, data? , missing?, error? }
//   status is ONE of not_connected | error | ok_empty | ok. A provider refusing us
//   is a 200 with status "error" — the HTTP status of THIS function describes this
//   function only (401 no/invalid session, 403 not admin, 400 bad request).
//
// AUTH: the caller's Supabase JWT is verified and profiles.role must be exactly
// admin or super_admin (same gate as the page's route). Nothing here writes.
//
// SECRETS: third-party keys never reach the browser. They are read from the
// Supabase vault through public.get_site_performance_config() (SECURITY DEFINER,
// service-role only — same pattern as get_ghl_config / get_hotprospector_config),
// with the function's own environment as a fallback. If the vault cannot be read,
// a secret that is absent is UNKNOWN: the tool reports an error, never
// "not connected".
//
// CACHE: good answers are kept in this isolate's memory for a few minutes
// (tools.ts CACHE_TTL_MS) so switching tabs does not re-hit the providers.
// Failures and not-connected answers are never cached. A cold start empties it.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { CACHE_TTL_MS, cacheKey, runTool, type Secrets, TOOL_NAMES, type ToolName, type ToolResult } from "./tools.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_ROLES = ["admin", "super_admin"];

const SECRET_NAMES = [
  "GOOGLE_SERVICE_ACCOUNT",
  "GA4_PROPERTY_ID",
  "GSC_SITE_URL",
  "POSTHOG_API_KEY",
  "POSTHOG_PROJECT_ID",
  "POSTHOG_HOST",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_ORG",
  "SENTRY_PROJECT",
  "PAGESPEED_API_KEY",
  "UPTIMEROBOT_API_KEY",
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
}

async function loadSecrets(db: SupabaseClient): Promise<Secrets> {
  let vault: Record<string, unknown> = {};
  let unreadable: Secrets["unreadable"] = null;
  const { data, error } = await db.rpc("get_site_performance_config");
  if (error) {
    unreadable = {
      provider: "MFunding secret store (Supabase vault)",
      said_by: "provider",
      step: "rpc get_site_performance_config",
      http_status: null,
      message: `${error.code ? `${error.code}: ` : ""}${error.message}`,
      hint: "If the function is missing, migration 20261229f_site_performance_config.sql has not been applied.",
    };
  } else if (data && typeof data === "object") {
    vault = data as Record<string, unknown>;
  } else {
    unreadable = {
      provider: "MFunding secret store (Supabase vault)",
      said_by: "us",
      step: "rpc get_site_performance_config",
      http_status: null,
      message: "get_site_performance_config() returned no object, so the vault was not read.",
    };
  }
  const get = (name: string): string | undefined => {
    const v = vault[name];
    const fromVault = typeof v === "string" ? v.trim() : "";
    return fromVault || Deno.env.get(name)?.trim() || undefined;
  };
  return {
    get,
    unreadable,
    values: () => {
      const out: string[] = [];
      for (const n of SECRET_NAMES) {
        const v = get(n);
        if (!v) continue;
        if (n === "GOOGLE_SERVICE_ACCOUNT") {
          try {
            const k = JSON.parse(v);
            if (typeof k.private_key === "string") out.push(k.private_key);
            if (typeof k.private_key_id === "string") out.push(k.private_key_id);
          } catch { /* unparseable — nothing short enough to echo */ }
        } else if (/KEY|TOKEN/.test(n)) out.push(v);
      }
      return out;
    },
  };
}

const cache = new Map<string, { until: number; result: ToolResult }>();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  // --- Authn/Authz: caller must be a signed-in admin or super_admin ---
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Missing authorization" }, 401);

  const db = serviceClient();
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  const caller = userData?.user;
  if (userErr || !caller) return json({ error: "Invalid session" }, 401);

  const { data: profile, error: profileErr } = await db.from("profiles").select("role").eq("id", caller.id).single();
  if (profileErr || !profile || !ALLOWED_ROLES.includes(profile.role)) {
    return json({ error: "Forbidden — admin only" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const tool = String(body.tool ?? "") as ToolName;
  if (!TOOL_NAMES.includes(tool)) return json({ error: `Unknown tool. Expected one of: ${TOOL_NAMES.join(", ")}` }, 400);

  const key = cacheKey(tool, body);
  if (body.force !== true) {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return json({ ...hit.result, cached: true });
  }

  let result: ToolResult;
  try {
    const secrets = await loadSecrets(db);
    result = await runTool(tool, secrets, body);
  } catch (e) {
    // A bug in a reader must surface as an unreadable tool, never as a blank or a zero.
    result = {
      tool,
      status: "error",
      fetched_at: new Date().toISOString(),
      cached: false,
      error: { provider: "site-performance function", said_by: "us", step: `run ${tool}`, http_status: null, message: e instanceof Error ? e.message : String(e) },
    };
  }
  if (result.status === "ok" || result.status === "ok_empty") cache.set(key, { until: Date.now() + CACHE_TTL_MS[tool], result });
  else cache.delete(key);
  return json(result);
});
