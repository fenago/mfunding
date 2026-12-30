// site-performance — one read-only window onto every site tool, for the
// /admin/site-performance page (GA4, Search Console, PostHog, Sentry,
// PageSpeed/Lighthouse, UptimeRobot, Tawk.to presence, live site checks, Bing
// Webmaster Tools, Microsoft Clarity).
//
// POST { tool, ...params, force? }
//   tool    "ga4" | "gsc" | "bing" | "indexing" | "posthog" | "clarity" | "sentry" | "lighthouse" | "uptime" | "checks" | "tawk"
//   days    7 | 28                      (ga4, gsc, bing, posthog; default 28)
//   page    "home" | "apply"            (lighthouse; default home)
//   strategy "mobile" | "desktop"       (lighthouse; default mobile)
//   force   true = skip the cache (IGNORED for clarity, CAPPED for indexing — see below)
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
//
// CLARITY IS THE EXCEPTION, and the one place this function writes: Microsoft
// allows 10 Data Export calls per project per DAY, and a memory cache that a cold
// start empties cannot protect that. Its reading and the time of every call are
// kept in public.site_performance_cache (migration 20261229i). A good reading is
// reused for CACHE_TTL_MS.clarity; `force` cannot shorten that; this function
// stops itself at CLARITY_DAILY_BUDGET calls in any 24 hours; and if that table
// cannot be read, Clarity is NOT asked — an unknown count is not a count of zero.

//
// INDEXING ("which pages are indexed in Google and Bing") is kept the same way:
// one URL Inspection call per sitemap page per reading, against Google's 2,000 a
// day per property. Its reading lives in the same table (tool = 'indexing'), is
// reused for CACHE_TTL_MS.indexing, and `force` ("Check now") is honoured at most
// 6 times in 24 hours and never within 15 minutes of the last reading. See indexing.ts.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  CACHE_TTL_MS,
  cacheKey,
  CLARITY_PROVIDER_DAILY_LIMIT,
  type ClarityData,
  type ClarityQuota,
  type ProviderError,
  runTool,
  type Secrets,
  TOOL_NAMES,
  type ToolName,
  type ToolResult,
} from "./tools.ts";
import { type IndexingCacheRow, type IndexingData, indexingGuarded, type IndexingStore } from "./indexing.ts";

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
  "BING_WEBMASTER_API_KEY",
  "BING_SITE_URL",
  "CLARITY_API_TOKEN",
  "CLARITY_PROJECT_ID",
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

// ── Clarity: a call budget that survives cold starts ──────────────────────────

/** Of Microsoft's 10 a day. The other two are left for the owner's own use of the token. */
const CLARITY_DAILY_BUDGET = 8;
/** After a refusal, the same refusal is shown for this long instead of asking again. */
const CLARITY_ERROR_HOLD_MS = 10 * 60_000;
const CLARITY_CACHE = "MFunding database (site_performance_cache)";
const DAY_MS = 24 * 60 * 60_000;

interface ClarityCacheRow {
  token_fp: string | null;
  result: ToolResult<ClarityData> | null;
  fetched_at: string | null;
  attempts: string[] | null;
  last_error: ProviderError | null;
  last_error_at: string | null;
}

/** A short one-way fingerprint, so a replaced token starts a clean count without the token being stored. */
async function fingerprint(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

function clarityError(error: ProviderError, at = new Date().toISOString(), cached = false): ToolResult {
  return { tool: "clarity", status: "error", fetched_at: at, cached, error };
}

async function clarityGuarded(db: SupabaseClient, secrets: Secrets): Promise<ToolResult> {
  const token = secrets.get("CLARITY_API_TOKEN");
  // No token: the reader answers not_connected (or "vault unreadable") without calling anyone.
  if (!token) return runTool("clarity", secrets, {});

  const read = await db.from("site_performance_cache").select("token_fp, result, fetched_at, attempts, last_error, last_error_at").eq("tool", "clarity").maybeSingle();
  if (read.error) {
    return clarityError({
      provider: CLARITY_CACHE,
      said_by: "provider",
      step: "read the saved Clarity reading and call count",
      http_status: null,
      message: `${read.error.code ? `${read.error.code}: ` : ""}${read.error.message}`,
      hint: `Clarity was NOT asked. Microsoft allows ${CLARITY_PROVIDER_DAILY_LIMIT} export calls per project per day, and without this table we cannot tell how many have been used. If the table is missing, migration 20261229i_site_performance_bing_clarity.sql has not been applied.`,
    });
  }
  const fp = await fingerprint(token);
  const row = read.data as ClarityCacheRow | null;
  // A reading or a count made with a different token may belong to a different project.
  const mine = row && row.token_fp === fp ? row : null;
  const now = Date.now();
  const attempts = (mine?.attempts ?? []).filter((t) => now - Date.parse(t) < DAY_MS);
  const good = mine?.result && (mine.result.status === "ok" || mine.result.status === "ok_empty") && mine.result.data && mine.fetched_at ? mine.result : null;
  const goodAt = good ? Date.parse(mine!.fetched_at!) : 0;
  const fresh = !!good && now - goodAt < CACHE_TTL_MS.clarity;

  const quota = (calls: string[], stale: boolean, readAt: number): ClarityQuota => {
    const reuseUntil = readAt + CACHE_TTL_MS.clarity;
    // When the budget is spent, the next call is possible once the oldest one is 24 hours old.
    const budgetUntil = calls.length >= CLARITY_DAILY_BUDGET ? Math.min(...calls.map((t) => Date.parse(t))) + DAY_MS : 0;
    const next = Math.max(reuseUntil, budgetUntil);
    return {
      calls_last_24h: calls.length,
      our_daily_budget: CLARITY_DAILY_BUDGET,
      provider_daily_limit: CLARITY_PROVIDER_DAILY_LIMIT,
      reuse_hours: CACHE_TTL_MS.clarity / 3_600_000,
      next_fresh_at: next > now ? new Date(next).toISOString() : null,
      stale,
    };
  };
  const serve = (r: ToolResult<ClarityData>, calls: string[], stale: boolean, cached: boolean, readAt: number): ToolResult =>
    ({ ...r, cached, data: { ...(r.data as ClarityData), quota: quota(calls, stale, readAt) } });

  if (fresh) return serve(good!, attempts, false, true, goodAt);

  // A refusal a few minutes old: show it again rather than spend another call on the same answer.
  if (mine?.last_error && mine.last_error_at && now - Date.parse(mine.last_error_at) < CLARITY_ERROR_HOLD_MS) {
    const again = new Date(Date.parse(mine.last_error_at) + CLARITY_ERROR_HOLD_MS).toISOString();
    return clarityError(
      { ...mine.last_error, hint: `This is the answer from ${mine.last_error_at}, shown again. To protect the ${CLARITY_PROVIDER_DAILY_LIMIT}-a-day limit, Clarity is not asked again until ${again}. ${mine.last_error.hint ?? ""}`.trim() },
      mine.last_error_at,
      true,
    );
  }

  if (attempts.length >= CLARITY_DAILY_BUDGET) {
    if (good) return serve(good, attempts, true, true, goodAt);
    const next = new Date(Math.min(...attempts.map((t) => Date.parse(t))) + DAY_MS).toISOString();
    return clarityError({
      provider: "MFunding site-performance function",
      said_by: "us",
      step: "check the Clarity call budget",
      http_status: null,
      message: `Clarity was not asked. This page has called it ${attempts.length} times in the last 24 hours and stops at ${CLARITY_DAILY_BUDGET}, because Microsoft allows ${CLARITY_PROVIDER_DAILY_LIMIT} per project per day. It can ask again after ${next}.`,
    });
  }

  // Count the call BEFORE making it, so a crash or a timeout still counts.
  const calls = [...attempts, new Date(now).toISOString()];
  const claim = await db.from("site_performance_cache").upsert(
    {
      tool: "clarity",
      token_fp: fp,
      attempts: calls,
      result: mine?.result ?? null,
      fetched_at: mine?.fetched_at ?? null,
      last_error: mine?.last_error ?? null,
      last_error_at: mine?.last_error_at ?? null,
      updated_at: new Date(now).toISOString(),
    },
    { onConflict: "tool" },
  );
  if (claim.error) {
    return clarityError({
      provider: CLARITY_CACHE,
      said_by: "provider",
      step: "record the Clarity call before making it",
      http_status: null,
      message: `${claim.error.code ? `${claim.error.code}: ` : ""}${claim.error.message}`,
      hint: "Clarity was NOT asked, because the call could not be counted first.",
    });
  }

  let result: ToolResult;
  try {
    result = await runTool("clarity", secrets, {});
  } catch (e) {
    result = clarityError({ provider: "site-performance function", said_by: "us", step: "run clarity", http_status: null, message: e instanceof Error ? e.message : String(e) });
  }
  const isGood = (result.status === "ok" || result.status === "ok_empty") && !!result.data;
  // If this save fails the call is still counted (above); the reading is just not reused.
  await db
    .from("site_performance_cache")
    .update(
      isGood
        ? { result, fetched_at: result.fetched_at, last_error: null, last_error_at: null, updated_at: new Date().toISOString() }
        : { last_error: result.error ?? null, last_error_at: result.error ? new Date().toISOString() : null, updated_at: new Date().toISOString() },
    )
    .eq("tool", "clarity");
  return isGood ? serve(result as ToolResult<ClarityData>, calls, false, false, Date.parse(result.fetched_at)) : result;
}

// ── Indexed pages: the same table, through the store indexing.ts asks for ─────

function indexingStore(db: SupabaseClient): IndexingStore {
  const said = (e: { code?: string; message: string }) => `${e.code ? `${e.code}: ` : ""}${e.message}`;
  return {
    async read() {
      const r = await db.from("site_performance_cache").select("token_fp, result, fetched_at, attempts").eq("tool", "indexing").maybeSingle();
      return r.error ? { row: null, error: said(r.error) } : { row: (r.data as IndexingCacheRow | null) ?? null, error: null };
    },
    async claim(row) {
      const r = await db.from("site_performance_cache").upsert({ tool: "indexing", ...row, last_error: null, last_error_at: null, updated_at: new Date().toISOString() }, { onConflict: "tool" });
      return r.error ? said(r.error) : null;
    },
    async save(result: ToolResult<IndexingData>) {
      const r = await db.from("site_performance_cache").update({ result, fetched_at: result.fetched_at, updated_at: new Date().toISOString() }).eq("tool", "indexing");
      return r.error ? said(r.error) : null;
    },
  };
}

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

  if (tool === "clarity") {
    try {
      return json(await clarityGuarded(db, await loadSecrets(db)));
    } catch (e) {
      return json(clarityError({ provider: "site-performance function", said_by: "us", step: "run clarity", http_status: null, message: e instanceof Error ? e.message : String(e) }));
    }
  }

  if (tool === "indexing") {
    try {
      return json(await indexingGuarded(indexingStore(db), await loadSecrets(db), body.force === true));
    } catch (e) {
      // A bug here must surface as "could not be read" — never as a page list with nothing indexed.
      return json({
        tool,
        status: "error",
        fetched_at: new Date().toISOString(),
        cached: false,
        error: { provider: "site-performance function", said_by: "us", step: "run indexing", http_status: null, message: e instanceof Error ? e.message : String(e) },
      } satisfies ToolResult);
    }
  }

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
