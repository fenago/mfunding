// search-demand — what people search for, for the /admin/keywords page.
//
// POST { action, ... }
//   "overview"                      the whole page from saved readings. Asks no provider.
//   "lookup"   { phrase, language? } Bing figures + related phrases for one phrase (2 Bing calls).
//   "track"    { phrase, language?, from? }   add a phrase to the tracked list.
//   "untrack"  { id }                archive a tracked phrase (its readings are kept).
//   "refresh"                        run a full reading now (rate-limited — see refresh.ts).
//
// → 200 { ok: true, ... } or 200 { ok: false, error: ProviderError }.
//   A provider refusing us is a 200 that says so, attributed to the provider.
//   The HTTP status of THIS function describes this function only
//   (401 no/invalid session, 403 not admin, 400 bad request).
//
// SOURCES (all read-only; see providers.ts for what was confirmed in their docs):
//   Bing Webmaster API   GetKeywordStats, GetRelatedKeywords  → what people search on BING
//                        GetQueryStats                        → our own site in Bing
//   Search Console API   searchAnalytics.query by query       → our own site in Google
//   Google Ads Keyword Planner is NOT connected and nothing stands in for it.
//   Nothing here reads a Google results page, autocomplete, "People also ask"
//   or the Trends website. Google's Trends API was alpha-only (limited testers)
//   when this was written, so it is not used.
//
// AUTH — two callers:
//   • a signed-in admin or super_admin (the page): their Supabase JWT is verified
//     and profiles.role checked. Same gate as the route.
//   • the weekly schedule: ?secret=<GHL webhook secret, from get_ghl_config()>
//     plus the anon key as Bearer (verify_jwt stays at its default, so the
//     gateway needs a JWT). The house pattern for scheduled functions — see
//     funder-directive-scan. The secret path may only run "refresh".
//
// SECRETS never reach the browser, a log line or an error message. They are
// read from the vault through public.get_site_performance_config() (service
// role only), the same accessor the site-performance function uses.
//
// STORAGE: search_demand_keywords / _readings / _seen_queries / _runs. RLS is on
// with no policies and no privileges for browser roles: this function (service
// role) is the only reader and writer.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { BING_COUNTRY, cleanPhrase, KEYWORD_PLANNER, type MissingSecret, phraseKey, type ProviderError, type Secrets, type Window } from "./providers.ts";
import {
  type GoogleAdsFigures,
  grainDays,
  hot,
  ideas,
  type KeywordRow,
  keywordViews,
  type OwnFigures,
  type OwnSource,
  type RelatedReading,
  relatedViews,
  type StatReading,
  WINDOW_DAYS,
} from "./analysis.ts";
import {
  BING_CALLS_PER_DAY,
  BING_CALLS_PER_RUN,
  LOOKUP_BING_CALLS,
  lookup,
  MANUAL_GAP_MS,
  MAX_TRACKED,
  type ReadingInsert,
  refresh,
  RELATED_SEEDS_PER_RUN,
  type RunRow,
  type SourceName,
  type SourceState,
  STATS_PER_RUN,
  type Store,
} from "./refresh.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ALLOWED_ROLES = ["admin", "super_admin"];
const SECRET_NAMES = ["GOOGLE_SERVICE_ACCOUNT", "GSC_SITE_URL", "BING_WEBMASTER_API_KEY", "BING_SITE_URL"];
const DB = "MFunding database (search_demand tables)";
const MIGRATION_HINT = "If the tables are missing, the search_demand migration has not been applied.";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function serviceClient(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
}

const said = (e: { code?: string; message: string }) => `${e.code ? `${e.code}: ` : ""}${e.message}`;
const dbError = (step: string, message: string): ProviderError => ({ provider: DB, said_by: "provider", step, http_status: null, message, hint: MIGRATION_HINT });
const ourError = (step: string, message: string): ProviderError => ({ provider: "MFunding search-demand function", said_by: "us", step, http_status: null, message });

async function loadSecrets(db: SupabaseClient): Promise<Secrets> {
  let vault: Record<string, unknown> = {};
  let unreadable: Secrets["unreadable"] = null;
  const { data, error } = await db.rpc("get_site_performance_config");
  if (error) {
    unreadable = { provider: "MFunding secret store (Supabase vault)", said_by: "provider", step: "rpc get_site_performance_config", http_status: null, message: said(error) };
  } else if (data && typeof data === "object") {
    vault = data as Record<string, unknown>;
  } else {
    unreadable = { provider: "MFunding secret store (Supabase vault)", said_by: "us", step: "rpc get_site_performance_config", http_status: null, message: "get_site_performance_config() returned no object, so the vault was not read." };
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

// ── The database behind refresh.ts ───────────────────────────────────────────

const KEYWORD_COLUMNS =
  "id, phrase, phrase_key, language, source, status, cluster, other_queries, intent, page_type, target_url, page_state, demand_evidence, difficulty, difficulty_evidence, click_risk, plan_month, map_score, map_note, needs_ruling, ruling_option_a, ruling_option_b, bing_status, bing_error, bing_read_at, bing_ok_at, related_read_at, created_at";
const RUN_COLUMNS = "id, kind, started_at, finished_at, bing_calls, google_calls, sources";
const PAGE = 1000;

/** PostgREST returns at most 1,000 rows a request; read every page, or report the failure. */
async function selectAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>, cap = 30000): Promise<{ rows: T[] | null; error: string | null; capped: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < cap; from += PAGE) {
    const r = await page(from, from + PAGE - 1);
    if (r.error) return { rows: null, error: said(r.error), capped: false };
    const got = (r.data ?? []) as T[];
    rows.push(...got);
    if (got.length < PAGE) return { rows, error: null, capped: false };
  }
  return { rows, error: null, capped: true };
}

function makeStore(db: SupabaseClient): Store {
  return {
    async recentRuns(sinceIso) {
      const r = await db.from("search_demand_runs").select(RUN_COLUMNS).gte("started_at", sinceIso).order("started_at", { ascending: false }).limit(1000);
      return r.error ? { rows: null, error: said(r.error) } : { rows: (r.data ?? []) as RunRow[], error: null };
    },
    async startRun(run) {
      const r = await db.from("search_demand_runs").insert(run).select("id").single();
      return r.error ? { id: null, error: said(r.error) } : { id: (r.data as { id: string }).id, error: null };
    },
    async finishRun(id, patch) {
      const r = await db.from("search_demand_runs").update(patch).eq("id", id);
      return r.error ? said(r.error) : null;
    },
    async trackedKeywords() {
      const r = await db.from("search_demand_keywords").select(KEYWORD_COLUMNS).eq("status", "tracked").limit(MAX_TRACKED * 2);
      return r.error ? { rows: null, error: said(r.error) } : { rows: (r.data ?? []) as unknown as KeywordRow[], error: null };
    },
    async saveReadings(rows: ReadingInsert[]) {
      for (let i = 0; i < rows.length; i += 500) {
        const r = await db.from("search_demand_readings").upsert(rows.slice(i, i + 500), { onConflict: "provider,phrase_key,scope,period_start,period_end" });
        if (r.error) return said(r.error);
      }
      return null;
    },
    async markKeyword(id, patch) {
      const r = await db.from("search_demand_keywords").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
      return r.error ? said(r.error) : null;
    },
    async noteSeen(provider, rows, runId, at) {
      const unique = [...new Map(rows.map((r) => [r.phrase_key, r])).values()];
      for (let i = 0; i < unique.length; i += 500) {
        const r = await db
          .from("search_demand_seen_queries")
          .upsert(unique.slice(i, i + 500).map((x) => ({ provider, phrase_key: x.phrase_key, phrase: x.phrase, first_seen_run: runId, first_seen_at: at })), { onConflict: "provider,phrase_key", ignoreDuplicates: true });
        if (r.error) return said(r.error);
      }
      return null;
    },
    async statsAnchor() {
      const r = await db.from("search_demand_readings").select("period_start").eq("provider", "bing_keyword_stats").order("period_start", { ascending: false }).limit(1);
      return r.error ? { anchor: null, error: said(r.error) } : { anchor: ((r.data ?? [])[0] as { period_start?: string } | undefined)?.period_start ?? null, error: null };
    },
  };
}

// ── Overview: the page, from saved readings only ─────────────────────────────

interface SourceSummary {
  /** The most recent attempt. null = never attempted. */
  latest: SourceState | null;
  latest_run_kind: RunRow["kind"] | null;
  /** When this source was last read successfully. */
  last_ok_at: string | null;
}

const isGood = (s: SourceState | undefined) => !!s && (s.status === "ok" || s.status === "ok_empty" || s.status === "partial");

class Unreadable extends Error {
  constructor(public detail: ProviderError) {
    super(detail.message);
  }
}

async function ownSource(db: SupabaseClient, runs: RunRow[], name: "gsc" | "bing_site", provider: "gsc_queries" | "bing_site_queries"): Promise<{ src: OwnSource; okRun: RunRow | null; baselineAt: string | null }> {
  const attempts = runs.filter((r) => r.sources?.[name]);
  const okRuns = attempts.filter((r) => r.sources![name]!.status === "ok" || r.sources![name]!.status === "ok_empty");
  const okRun = okRuns[0] ?? null;
  if (okRun) {
    const state = okRun.sources![name]!;
    const got = await selectAll<{ phrase_key: string; impressions: number | null; clicks: number | null; position: number | null }>((from, to) =>
      db.from("search_demand_readings").select("phrase_key, impressions, clicks, position").eq("provider", provider).eq("run_id", okRun.id).order("phrase_key").range(from, to));
    if (got.error || !got.rows) throw new Unreadable(dbError(`read our saved queries (${provider})`, got.error ?? "no rows"));
    const rows = new Map<string, OwnFigures>();
    for (const r of got.rows) rows.set(r.phrase_key, { impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0), position: r.position === null ? null : Number(r.position) });
    // "New" is judged against the newest good reading at least five days older, so a second reading on the same day does not hide the week's new queries.
    const baseline = okRuns.find((r) => Date.parse(okRun.started_at) - Date.parse(r.started_at) >= 5 * 864e5);
    return { src: { state: "ok", at: state.at, window: state.window ?? null, rows, truncated: !!state.truncated }, okRun, baselineAt: baseline?.sources?.[name]?.at ?? null };
  }
  const latest = attempts[0]?.sources?.[name];
  if (!latest) return { src: { state: "never_read" }, okRun: null, baselineAt: null };
  if (latest.status === "not_connected") return { src: { state: "not_connected", missing: (latest.missing ?? []) as MissingSecret[] }, okRun: null, baselineAt: null };
  if (latest.error) return { src: { state: "unreadable", at: latest.at, error: latest.error }, okRun: null, baselineAt: null };
  return { src: { state: "never_read" }, okRun: null, baselineAt: null };
}

/** The newest saved Keyword Planner figure for each phrase. These were looked up by a person; nothing here asks Google Ads. */
async function googleAdsFigures(db: SupabaseClient): Promise<{ rows: Map<string, GoogleAdsFigures> | null; error: string | null }> {
  const got = await selectAll<{ phrase_key: string; volume_range: string | null; competition: string | null; bid_low: number | null; bid_high: number | null; period_start: string; period_end: string; fetched_at: string; source_label: string | null }>((from, to) =>
    db.from("search_demand_readings").select("phrase_key, volume_range, competition, bid_low, bid_high, period_start, period_end, fetched_at, source_label").eq("provider", "google_ads_keyword_planner").order("fetched_at", { ascending: false }).order("phrase_key").range(from, to));
  if (got.error || !got.rows) return { rows: null, error: got.error ?? "no rows" };
  const rows = new Map<string, GoogleAdsFigures>();
  for (const r of got.rows) {
    if (rows.has(r.phrase_key) || !r.volume_range) continue; // newest first
    rows.set(r.phrase_key, {
      volume_range: r.volume_range,
      competition: r.competition,
      bid_low: r.bid_low === null ? null : Number(r.bid_low),
      bid_high: r.bid_high === null ? null : Number(r.bid_high),
      period: { start: r.period_start, end: r.period_end },
      looked_up: r.fetched_at.slice(0, 10),
      label: r.source_label ?? "Google Keyword Planner — looked up by hand",
    });
  }
  return { rows, error: null };
}

async function overview(db: SupabaseClient) {
  const store = makeStore(db);
  const kw = await store.trackedKeywords();
  if (kw.error || !kw.rows) throw new Unreadable(dbError("read the tracked keywords", kw.error ?? "no rows"));
  const keywords = kw.rows;

  const runsRead = await db.from("search_demand_runs").select(RUN_COLUMNS).neq("kind", "lookup").order("started_at", { ascending: false }).limit(30);
  if (runsRead.error) throw new Unreadable(dbError("read the record of past readings", said(runsRead.error)));
  const runs = (runsRead.data ?? []) as RunRow[];

  const day = await store.recentRuns(new Date(Date.now() - 864e5).toISOString());
  if (day.error || !day.rows) throw new Unreadable(dbError("read the Bing call count", day.error ?? "no rows"));

  const anchorRead = await store.statsAnchor();
  if (anchorRead.error) throw new Unreadable(dbError("read the newest Bing date", anchorRead.error));
  const anchor = anchorRead.anchor;

  let stats: StatReading[] = [];
  if (anchor) {
    const since = new Date(Date.parse(`${anchor}T00:00:00Z`) - 2 * WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
    const got = await selectAll<StatReading>((from, to) =>
      db.from("search_demand_readings").select("phrase_key, period_start, impressions, broad_impressions").eq("provider", "bing_keyword_stats").gt("period_start", since).order("phrase_key").order("period_start").range(from, to));
    if (got.error || !got.rows) throw new Unreadable(dbError("read Bing's saved figures", got.error ?? "no rows"));
    stats = got.rows.map((r) => ({ ...r, impressions: Number(r.impressions), broad_impressions: Number(r.broad_impressions) }));
  }

  const gsc = await ownSource(db, runs, "gsc", "gsc_queries");
  const bingSite = await ownSource(db, runs, "bing_site", "bing_site_queries");
  const ads = await googleAdsFigures(db);
  if (ads.error || !ads.rows) throw new Unreadable(dbError("read the saved Google Keyword Planner figures", ads.error ?? "no rows"));
  const views = keywordViews(keywords, stats, anchor, gsc.src, bingSite.src, ads.rows);

  // Related phrases: from the most recent reading that got any.
  const relRun = runs.find((r) => (r.sources?.bing_related?.read ?? 0) > 0 && r.sources?.bing_related?.windows) ?? null;
  const windows = relRun?.sources?.bing_related?.windows ?? null;
  let related: ReturnType<typeof relatedViews> = [];
  if (relRun && windows) {
    const got = await selectAll<RelatedReading>((from, to) =>
      db.from("search_demand_readings").select("phrase, phrase_key, scope, period_start, period_end, impressions, broad_impressions").eq("provider", "bing_related").eq("run_id", relRun.id).order("phrase_key").range(from, to));
    if (got.error || !got.rows) throw new Unreadable(dbError("read Bing's saved related phrases", got.error ?? "no rows"));
    const names = new Map(keywords.map((k) => [k.phrase_key, k.phrase]));
    related = relatedViews(got.rows.map((r) => ({ ...r, impressions: Number(r.impressions), broad_impressions: Number(r.broad_impressions) })), windows.recent, windows.prior, names, new Set(keywords.map((k) => k.phrase_key)));
  }

  // Queries Google showed us for, seen for the first time in the latest reading.
  type NewQueries =
    | { state: "ok"; at: string; since: string; window: Window | null; rows: ({ phrase: string; tracked: boolean } & OwnFigures)[] }
    | { state: "first_reading"; at: string }
    | { state: "unreadable"; at: string; error: ProviderError }
    | { state: "not_connected" }
    | { state: "never_read" };
  let newQueries: NewQueries;
  if (gsc.src.state === "ok" && gsc.okRun) {
    const baselineAt = gsc.baselineAt;
    if (!baselineAt) newQueries = { state: "first_reading", at: gsc.src.at };
    else {
      const seen = await selectAll<{ phrase: string; phrase_key: string }>((from, to) =>
        db.from("search_demand_seen_queries").select("phrase, phrase_key").eq("provider", "gsc_queries").gt("first_seen_at", baselineAt).order("phrase_key").range(from, to));
      if (seen.error || !seen.rows) throw new Unreadable(dbError("read which Google queries are new", seen.error ?? "no rows"));
      const tracked = new Set(keywords.map((k) => k.phrase_key));
      const src = gsc.src;
      newQueries = {
        state: "ok",
        at: src.at,
        since: baselineAt,
        window: src.window,
        rows: seen.rows
          .map((s) => ({ phrase: s.phrase, tracked: tracked.has(s.phrase_key), ...(src.rows.get(s.phrase_key) ?? { impressions: 0, clicks: 0, position: null }), found: src.rows.has(s.phrase_key) }))
          .filter((r) => r.found)
          .map(({ found: _found, ...r }) => r)
          .sort((a, b) => b.impressions - a.impressions)
          .slice(0, 50),
      };
    }
  } else if (gsc.src.state === "unreadable") newQueries = { state: "unreadable", at: gsc.src.at, error: gsc.src.error };
  else newQueries = { state: gsc.src.state === "not_connected" ? "not_connected" : "never_read" };

  const summarize = (name: SourceName): SourceSummary => {
    const attempts = runs.filter((r) => r.sources?.[name]);
    const ok = attempts.find((r) => isGood(r.sources![name]));
    return { latest: attempts[0]?.sources?.[name] ?? null, latest_run_kind: attempts[0]?.kind ?? null, last_ok_at: ok?.sources?.[name]?.at ?? null };
  };
  const lastFull = runs[0] ?? null;
  const strip = (s: OwnSource) => (s.state === "ok" ? { state: s.state, at: s.at, window: s.window, rows: s.rows.size, truncated: s.truncated } : s);

  return {
    generated_at: new Date().toISOString(),
    keywords: views,
    related,
    related_windows: windows,
    hot: hot(views, related, windows),
    new_queries: newQueries,
    ideas: ideas(views, related, windows?.recent ?? null),
    sources: { bing_keywords: summarize("bing_keywords"), bing_related: summarize("bing_related"), bing_site: summarize("bing_site"), gsc: summarize("gsc") },
    own: { gsc: strip(gsc.src), bing_site: strip(bingSite.src) },
    bing: { country: BING_COUNTRY, anchor, grain_days: grainDays(stats.map((s) => s.period_start)), window_days: WINDOW_DAYS },
    keyword_planner: { ...KEYWORD_PLANNER, loaded: ads.rows.size, looked_up: [...new Set([...ads.rows.values()].map((g) => g.looked_up))].sort() },
    last_run: lastFull ? { kind: lastFull.kind, started_at: lastFull.started_at, finished_at: lastFull.finished_at, bing_calls: lastFull.bing_calls } : null,
    budget: {
      bing_calls_last_24h: day.rows.reduce((t, r) => t + (Number(r.bing_calls) || 0), 0),
      bing_calls_per_day: BING_CALLS_PER_DAY,
      bing_calls_per_run: BING_CALLS_PER_RUN,
      lookup_bing_calls: LOOKUP_BING_CALLS,
      stats_per_run: STATS_PER_RUN,
      related_seeds_per_run: RELATED_SEEDS_PER_RUN,
      manual_gap_hours: MANUAL_GAP_MS / 3_600_000,
      tracked: keywords.length,
      max_tracked: MAX_TRACKED,
      schedule: "Every Monday at 09:15 UTC",
    },
  };
}

// ── Track / untrack ──────────────────────────────────────────────────────────

async function track(db: SupabaseClient, body: Record<string, unknown>, userId: string) {
  const c = cleanPhrase(body.phrase);
  if (!c.ok) return { ok: false, error: ourError("check the phrase", c.why) };
  const language = body.language === "es" ? "es" : "en";
  const key = phraseKey(c.phrase);
  const existing = await db.from("search_demand_keywords").select("id, status").eq("phrase_key", key).maybeSingle();
  if (existing.error) return { ok: false, error: dbError("look for the phrase", said(existing.error)) };
  if (existing.data) {
    const row = existing.data as { id: string; status: string };
    if (row.status === "tracked") return { ok: true, id: row.id, already: true };
  }
  const count = await db.from("search_demand_keywords").select("id", { count: "exact", head: true }).eq("status", "tracked");
  if (count.error || count.count === null) return { ok: false, error: dbError("count the tracked phrases", count.error ? said(count.error) : "no count returned") };
  if (count.count >= MAX_TRACKED) {
    return { ok: false, error: ourError("check the tracked-phrase limit", `${count.count} phrases are tracked and the limit is ${MAX_TRACKED}, so that every phrase can be read within two weekly readings. Stop tracking one first.`) };
  }
  if (existing.data) {
    const id = (existing.data as { id: string }).id;
    const r = await db.from("search_demand_keywords").update({ status: "tracked", updated_at: new Date().toISOString() }).eq("id", id);
    return r.error ? { ok: false, error: dbError("track the phrase again", said(r.error)) } : { ok: true, id, already: false };
  }
  const from = typeof body.from === "string" ? cleanPhrase(body.from) : null;
  const r = await db
    .from("search_demand_keywords")
    .insert({ phrase: c.phrase, phrase_key: key, language, source: from?.ok ? "related" : "owner", map_note: from?.ok ? `Added from Bing's related phrases for "${from.phrase}".` : null, added_by: userId })
    .select("id")
    .single();
  return r.error ? { ok: false, error: dbError("save the phrase", said(r.error)) } : { ok: true, id: (r.data as { id: string }).id, already: false };
}

async function untrack(db: SupabaseClient, body: Record<string, unknown>) {
  const id = typeof body.id === "string" ? body.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: ourError("check the request", "No keyword id was given.") };
  const r = await db.from("search_demand_keywords").update({ status: "archived", updated_at: new Date().toISOString() }).eq("id", id).select("id");
  if (r.error) return { ok: false, error: dbError("stop tracking the phrase", said(r.error)) };
  if (!(r.data ?? []).length) return { ok: false, error: ourError("stop tracking the phrase", "No tracked phrase has that id.") };
  return { ok: true, id };
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const db = serviceClient();
  const url = new URL(req.url);
  const providedSecret = url.searchParams.get("secret") ?? "";
  let userId: string | null = null;
  let scheduled = false;

  if (providedSecret) {
    // The weekly schedule. A wrong or uncheckable secret is refused — it does not fall through to the user path.
    const { data: gc, error } = await db.rpc("get_ghl_config");
    const expected = (!error && (gc as { webhook_secret?: string } | null)?.webhook_secret) || Deno.env.get("GHL_WEBHOOK_SECRET") || "";
    if (!sameSecret(providedSecret, expected)) return json({ error: "Forbidden" }, 403);
    scheduled = true;
  } else {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Missing authorization" }, 401);
    const { data: userData, error: userErr } = await db.auth.getUser(token);
    const caller = userData?.user;
    if (userErr || !caller) return json({ error: "Invalid session" }, 401);
    const { data: profile, error: profileErr } = await db.from("profiles").select("role").eq("id", caller.id).single();
    if (profileErr || !profile || !ALLOWED_ROLES.includes(profile.role)) return json({ error: "Forbidden — admin only" }, 403);
    userId = caller.id;
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const action = String(body.action ?? "");
  if (scheduled && action !== "refresh") return json({ error: "The schedule may only run refresh" }, 400);

  try {
    if (action === "overview") {
      try {
        return json({ ok: true, view: await overview(db) });
      } catch (e) {
        // The saved readings could not be read: say so. Never an empty page that reads as "no searches".
        if (e instanceof Unreadable) return json({ ok: false, error: e.detail });
        throw e;
      }
    }
    if (action === "refresh") {
      const summary = await refresh(makeStore(db), await loadSecrets(db), { kind: scheduled ? "weekly" : "manual", triggeredBy: userId });
      return json({ ok: !summary.refused, summary, ...(summary.refused ? { error: summary.refused } : {}) });
    }
    if (action === "lookup") {
      const c = cleanPhrase(body.phrase);
      if (!c.ok) return json({ ok: false, error: ourError("check the phrase", c.why) });
      const result = await lookup(makeStore(db), await loadSecrets(db), c.phrase, body.language === "es" ? "es" : "en", userId);
      const tracked = await db.from("search_demand_keywords").select("phrase_key").eq("status", "tracked").limit(MAX_TRACKED * 2);
      // Google figures exist only for phrases someone looked up by hand; match on the exact phrase and on Bing's related phrases.
      const ads = await googleAdsFigures(db);
      const wanted = new Set([phraseKey(c.phrase), ...(result.related?.ok ? result.related.value.rows.map((r) => phraseKey(r.phrase)) : [])]);
      return json({
        ok: !result.refused,
        result,
        // null = the saved Google figures could not be read (not "Google has none").
        google_ads: ads.rows ? Object.fromEntries([...ads.rows].filter(([k]) => wanted.has(k))) : null,
        google_ads_loaded: ads.rows ? ads.rows.size : null,
        // null = the tracked list could not be read, so "already tracked" is unknown.
        tracked_keys: tracked.error ? null : ((tracked.data ?? []) as { phrase_key: string }[]).map((r) => r.phrase_key),
        ...(result.refused ? { error: result.refused } : {}),
      });
    }
    if (action === "track") return json(await track(db, body, userId!));
    if (action === "untrack") return json(await untrack(db, body));
    return json({ error: "Unknown action. Expected one of: overview, lookup, track, untrack, refresh" }, 400);
  } catch (e) {
    // A bug here must surface as "could not be read" — never as an empty result.
    return json({ ok: false, error: ourError(`run ${action}`, e instanceof Error ? e.message : String(e)) });
  }
});
