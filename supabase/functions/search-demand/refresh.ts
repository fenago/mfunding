// search-demand / refresh — the scheduled reading and the one-phrase look-up.
//
// Everything that spends a provider call lives here, behind a `Store` (the
// database, as an interface) so it can be run against mocked provider answers
// and an in-memory store — see search_demand_test.ts.
//
// ── Call limits ──────────────────────────────────────────────────────────────
// Microsoft publishes NO call limit for GetKeywordStats / GetRelatedKeywords /
// GetQueryStats on the reference pages read for this build (see providers.ts).
// "No published limit" is not "unlimited", so the limits below are OURS and are
// deliberately small:
//
//   one scheduled or manual reading   ≤ BING_CALLS_PER_RUN Bing calls
//       = STATS_PER_RUN  × 1  GetKeywordStats     (one per tracked phrase)
//       + RELATED_SEEDS_PER_RUN × 2  GetRelatedKeywords (two periods each)
//       + 1  GetQueryStats                          (our own site)
//     and 1 Search Console request (plus 1 sign-in exchange).
//   one look-up                       = LOOKUP_BING_CALLS Bing calls
//   everything together               ≤ BING_CALLS_PER_DAY in any 24 hours
//   a manual reading                  not within MANUAL_GAP_MS of the last reading
//
// The count is kept in search_demand_runs. A run RESERVES its full allowance
// before the first call and writes the real count when it ends, so a crash can
// only over-count. If the count cannot be read, or the reservation cannot be
// written, NOTHING is asked of Bing: an unknown count is not a count of zero.
//
// A reading also stops itself after TIME_BUDGET_MS, and after BREAKER refusals
// in a row (one bad key should cost a handful of calls, not a hundred). Phrases
// it did not get to are reported as "not asked this time" and go first next
// time (oldest reading first) — never as zero searches.

import {
  BING,
  bingClient,
  bingKeyProblem,
  bingKeywordStats,
  bingRelatedKeywords,
  bingSiteQueries,
  type CallBudget,
  GSC,
  gscQueries,
  type KeywordStatRow,
  type MissingSecret,
  ours,
  type OwnQueryRow,
  type Part,
  phraseKey,
  type ProviderError,
  ProviderFailure,
  type RelatedRow,
  SECRET_HELP,
  type Secrets,
  toError,
  type Window,
} from "./providers.ts";
import { type Demand, demandFor, type KeywordRow } from "./analysis.ts";

export const MAX_TRACKED = 150;
export const STATS_PER_RUN = 120;
export const RELATED_SEEDS_PER_RUN = 12;
export const BING_CALLS_PER_RUN = STATS_PER_RUN + RELATED_SEEDS_PER_RUN * 2 + 1;
export const LOOKUP_BING_CALLS = 2;
export const BING_CALLS_PER_DAY = 400;
export const MANUAL_GAP_MS = 6 * 60 * 60_000;
export const TIME_BUDGET_MS = 100_000;
export const CONCURRENCY = 4;
export const BREAKER = 5;
/** Related phrases kept per seed and period (the most-searched ones). */
export const RELATED_KEEP = 40;
export const OWN_QUERY_DAYS = 28;

const DAY = 864e5;
const US = "MFunding search-demand function";
const DB = "MFunding database (search_demand tables)";
const VAULT_HINT = "If the tables are missing, the search_demand migration has not been applied.";

export type Provider = "bing_keyword_stats" | "bing_related" | "bing_site_queries" | "gsc_queries" | "google_ads_keyword_planner";

export interface ReadingInsert {
  provider: Provider;
  phrase: string;
  phrase_key: string;
  /** '' except for related phrases, where it is the phrase_key Bing was asked about. */
  scope: string;
  period_start: string;
  /** For bing_keyword_stats this equals period_start: Bing dates each row and does not say how long a period it covers. */
  period_end: string;
  impressions: number | null;
  broad_impressions: number | null;
  clicks: number | null;
  position: number | null;
  run_id: string;
  fetched_at: string;
}

export type SourceName = "bing_keywords" | "bing_related" | "bing_site" | "gsc";
export type SourceStatus = "ok" | "ok_empty" | "partial" | "error" | "not_connected" | "not_attempted";

export interface SourceState {
  status: SourceStatus;
  at: string;
  /** Provider calls made for this source in this run. */
  calls: number;
  /** Phrases (or rows, for our own queries) read with figures. */
  read: number;
  /** Phrases the provider answered with nothing for. Not zeros. */
  empty: number;
  /** Phrases whose read was refused or failed. */
  failed: number;
  /** Phrases not asked this run (out of time, out of calls, or stopped after repeated refusals). */
  not_attempted: number;
  /** The refusal that explains `error` / `partial` (the first one). */
  error?: ProviderError;
  missing?: MissingSecret[];
  window?: Window;
  windows?: { recent: Window; prior: Window };
  truncated?: boolean;
  /** Why the run stopped early, in our words. */
  stopped?: string;
}

export interface RunRow {
  id: string;
  kind: "weekly" | "manual" | "lookup";
  started_at: string;
  finished_at: string | null;
  bing_calls: number;
  google_calls: number;
  sources: Partial<Record<SourceName, SourceState>> | null;
}

export interface KeywordPatch {
  bing_status?: "ok" | "ok_empty" | "error";
  bing_error?: ProviderError | null;
  bing_read_at?: string;
  bing_ok_at?: string;
  related_read_at?: string;
}

/** The database, as the reading needs it. Every method reports failure in words instead of throwing. */
export interface Store {
  recentRuns(sinceIso: string): Promise<{ rows: RunRow[] | null; error: string | null }>;
  startRun(run: { kind: RunRow["kind"]; started_at: string; triggered_by: string | null; bing_calls: number }): Promise<{ id: string | null; error: string | null }>;
  finishRun(id: string, patch: { finished_at: string; bing_calls: number; google_calls: number; sources: Partial<Record<SourceName, SourceState>> }): Promise<string | null>;
  trackedKeywords(): Promise<{ rows: KeywordRow[] | null; error: string | null }>;
  saveReadings(rows: ReadingInsert[]): Promise<string | null>;
  markKeyword(id: string, patch: KeywordPatch): Promise<string | null>;
  /** Remember each query the first time it is seen (later sightings change nothing). */
  noteSeen(provider: Provider, rows: { phrase: string; phrase_key: string }[], runId: string, at: string): Promise<string | null>;
  /** Newest date among saved GetKeywordStats rows. */
  statsAnchor(): Promise<{ anchor: string | null; error: string | null }>;
}

const dbError = (step: string, message: string, hint?: string): ProviderError => ({ provider: DB, said_by: "provider", step, http_status: null, message, hint: [hint, VAULT_HINT].filter(Boolean).join(" ") });

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The two periods related phrases are read for: 28 days ending three days ago, and the 28 days before. */
export function relatedWindows(nowMs: number): { recent: Window; prior: Window } {
  return {
    recent: { start: ymd(nowMs - 30 * DAY), end: ymd(nowMs - 3 * DAY) },
    prior: { start: ymd(nowMs - 58 * DAY), end: ymd(nowMs - 31 * DAY) },
  };
}

function need(s: Secrets, names: string[], at: string): { ok: true; v: Record<string, string> } | { ok: false; state: SourceState } {
  const v: Record<string, string> = {};
  const missing: string[] = [];
  for (const n of names) {
    const x = s.get(n);
    if (x) v[n] = x;
    else missing.push(n);
  }
  if (!missing.length) return { ok: true, v };
  const base = { at, calls: 0, read: 0, empty: 0, failed: 0, not_attempted: 0 };
  if (s.unreadable) {
    // We do not know whether the secret is set — that is an error, never "not connected".
    return { ok: false, state: { ...base, status: "error", error: { ...s.unreadable, hint: `Could not check whether ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} set, so this is not reported as "not connected". ${s.unreadable.hint ?? ""}`.trim() } } };
  }
  return { ok: false, state: { ...base, status: "not_connected", missing: missing.map((name) => ({ name, where: SECRET_HELP[name] ?? "" })) } };
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

const oldestFirst = (pick: (k: KeywordRow) => string | null) => (a: KeywordRow, b: KeywordRow) => {
  const x = pick(a), y = pick(b);
  if (x === y) return (b.map_score ?? -1) - (a.map_score ?? -1) || a.phrase_key.localeCompare(b.phrase_key);
  if (x === null) return -1;
  if (y === null) return 1;
  return x < y ? -1 : 1;
};

const isNotSent = (e: ProviderError) => e.said_by === "us" && e.step.endsWith("(not sent)");

export interface RunSummary {
  ok: boolean;
  /** Set when the reading was refused before it started (our words, or the database's). Nothing was asked of any provider. */
  refused?: ProviderError;
  run_id: string | null;
  kind: RunRow["kind"];
  started_at: string;
  finished_at: string | null;
  bing_calls: number;
  google_calls: number;
  sources: Partial<Record<SourceName, SourceState>>;
  /** Set when the run finished but its own record could not be saved. */
  record_error?: ProviderError;
}

export interface RunOpts {
  kind: "weekly" | "manual";
  triggeredBy: string | null;
  now?: () => number;
  site?: string;
  gscSite?: string;
}

/** Guard a spend of `calls` Bing calls against the rolling day and reserve it. Returns the run id, or the refusal. */
async function reserve(store: Store, kind: RunRow["kind"], calls: number, triggeredBy: string | null, nowMs: number): Promise<{ id: string; used: number } | { refused: ProviderError }> {
  const recent = await store.recentRuns(new Date(nowMs - DAY).toISOString());
  if (recent.error || !recent.rows) {
    return { refused: dbError("read how many Bing calls were made in the last 24 hours", recent.error ?? "no rows returned", "Bing was NOT asked, because without this count we cannot tell how many calls have been used.") };
  }
  const used = recent.rows.reduce((t, r) => t + (Number(r.bing_calls) || 0), 0);
  if (kind === "manual") {
    const last = recent.rows.filter((r) => r.kind !== "lookup").map((r) => Date.parse(r.started_at)).sort((a, b) => b - a)[0];
    if (last && nowMs - last < MANUAL_GAP_MS) {
      return { refused: ours(US, "check when the last reading ran", `No provider was asked. The last full reading started ${new Date(last).toISOString()}; a manual reading is allowed ${MANUAL_GAP_MS / 3_600_000} hours after it, from ${new Date(last + MANUAL_GAP_MS).toISOString()}. The figures change slowly, and every reading spends up to ${BING_CALLS_PER_RUN} Bing calls.`) };
    }
  }
  if (used + calls > BING_CALLS_PER_DAY) {
    return { refused: ours(US, "check the Bing call budget", `Bing was not asked. This page has used or reserved ${used} Bing calls in the last 24 hours, this would add up to ${calls}, and it stops at ${BING_CALLS_PER_DAY} (our own limit — Microsoft publishes none for these methods).`) };
  }
  const run = await store.startRun({ kind, started_at: new Date(nowMs).toISOString(), triggered_by: triggeredBy, bing_calls: calls });
  if (run.error || !run.id) return { refused: dbError("record the reading before making any call", run.error ?? "no id returned", "Bing was NOT asked, because the calls could not be counted first.") };
  return { id: run.id, used };
}

export async function refresh(store: Store, secrets: Secrets, o: RunOpts): Promise<RunSummary> {
  const now = o.now ?? Date.now;
  const t0 = now();
  const startedAt = new Date(t0).toISOString();
  const summary: RunSummary = { ok: false, run_id: null, kind: o.kind, started_at: startedAt, finished_at: null, bing_calls: 0, google_calls: 0, sources: {} };

  const reserved = await reserve(store, o.kind, BING_CALLS_PER_RUN, o.triggeredBy, t0);
  if ("refused" in reserved) return { ...summary, refused: reserved.refused };
  const runId = reserved.id;
  summary.run_id = runId;

  const blank = (status: SourceStatus, extra: Partial<SourceState> = {}): SourceState => ({ status, at: new Date(now()).toISOString(), calls: 0, read: 0, empty: 0, failed: 0, not_attempted: 0, ...extra });
  const budget: CallBudget = { used: 0, max: BING_CALLS_PER_RUN, by: {} };
  const deadline = t0 + TIME_BUDGET_MS;
  const sources: Partial<Record<SourceName, SourceState>> = {};

  const kws = await store.trackedKeywords();
  if (kws.error || !kws.rows) {
    const error = dbError("read the tracked keywords", kws.error ?? "no rows returned", "No provider was asked.");
    for (const s of ["bing_keywords", "bing_related", "bing_site", "gsc"] as const) sources[s] = blank("error", { error });
  } else {
    const tracked = kws.rows.filter((k) => k.status === "tracked");

    // ── Search Console: independent of Bing, so it runs alongside ──
    const gscTask = (async (): Promise<SourceState> => {
      const n = need(secrets, ["GOOGLE_SERVICE_ACCOUNT"], startedAt);
      if (!n.ok) return n.state;
      try {
        summary.google_calls += 2; // sign-in exchange + one query (the exchange may be skipped when a token is cached)
        const got = await gscQueries(n.v.GOOGLE_SERVICE_ACCOUNT, o.gscSite ?? secrets.get("GSC_SITE_URL") ?? "sc-domain:mfunding.net", secrets, OWN_QUERY_DAYS, now());
        const at = new Date(now()).toISOString();
        const saved = await saveOwn(store, "gsc_queries", got.rows, got.window!, runId, at);
        if (saved) return blank("error", { calls: 1, window: got.window!, error: saved });
        return blank(got.rows.length ? "ok" : "ok_empty", { calls: 1, read: got.rows.length, window: got.window!, truncated: got.truncated });
      } catch (e) {
        return blank("error", { calls: 1, error: toError(GSC, "searchAnalytics.query by query", e) });
      }
    })();

    // ── Bing ──
    const n = need(secrets, ["BING_WEBMASTER_API_KEY"], startedAt);
    const keyProblem = n.ok ? bingKeyProblem(n.v.BING_WEBMASTER_API_KEY) : null;
    if (!n.ok) {
      sources.bing_keywords = n.state;
      sources.bing_related = { ...n.state };
      sources.bing_site = { ...n.state };
    } else if (keyProblem) {
      const error = ours(BING, "read BING_WEBMASTER_API_KEY", keyProblem);
      for (const s of ["bing_keywords", "bing_related", "bing_site"] as const) sources[s] = blank("error", { error });
    } else {
      const bing = bingClient(n.v.BING_WEBMASTER_API_KEY, secrets, budget);
      let streak = 0;
      let tripped: ProviderError | null = null;
      const stopReason = (): string | null =>
        tripped
          ? `Stopped after ${BREAKER} refusals in a row, so the rest were not asked.`
          : now() > deadline
            ? `Stopped after ${TIME_BUDGET_MS / 1000} seconds, so the rest were not asked this time. They go first next time.`
            : null;
      const fail = (e: ProviderError) => {
        streak += 1;
        if (streak >= BREAKER && !tripped) tripped = e;
      };

      // A. One GetKeywordStats per tracked phrase, the longest-unread first.
      const kw = blank("ok");
      const statOrder = [...tracked].sort(oldestFirst((k) => k.bing_read_at)).slice(0, STATS_PER_RUN);
      kw.not_attempted = tracked.length - statOrder.length;
      await pool(statOrder, CONCURRENCY, async (k) => {
        if (stopReason()) {
          kw.not_attempted += 1;
          kw.stopped ??= stopReason()!;
          return;
        }
        const at = new Date(now()).toISOString();
        try {
          const rows = await bingKeywordStats(bing, k.phrase, k.language);
          if (rows.length) {
            const err = await store.saveReadings(rows.map((r) => statReading(k.phrase, r, runId, at)));
            if (err) throw new ProviderFailure(dbError("save Bing's figures", err, "Bing was read, but its answer could not be saved, so it is not shown."));
          }
          streak = 0;
          if (rows.length) kw.read += 1;
          else kw.empty += 1;
          await store.markKeyword(k.id, { bing_status: rows.length ? "ok" : "ok_empty", bing_error: null, bing_read_at: at, bing_ok_at: at });
        } catch (e) {
          const error = toError(BING, "GetKeywordStats", e);
          if (isNotSent(error)) {
            kw.not_attempted += 1;
            kw.stopped ??= error.message;
            return;
          }
          kw.failed += 1;
          kw.error ??= error;
          if (error.provider === BING) fail(error);
          await store.markKeyword(k.id, { bing_status: "error", bing_error: error, bing_read_at: at });
        }
      });
      kw.calls = budget.by!.GetKeywordStats ?? 0;
      kw.status = finalStatus(kw);
      sources.bing_keywords = kw;

      // B. Related phrases for a rotating handful of seeds, two periods each.
      const windows = relatedWindows(t0);
      const rel = blank("ok", { windows });
      const seeds = [...tracked].sort(oldestFirst((k) => k.related_read_at)).slice(0, RELATED_SEEDS_PER_RUN);
      await pool(seeds, 2, async (k) => {
        if (stopReason()) {
          rel.not_attempted += 1;
          rel.stopped ??= stopReason()!;
          return;
        }
        const at = new Date(now()).toISOString();
        try {
          const recent = await bingRelatedKeywords(bing, k.phrase, k.language, windows.recent);
          const prior = await bingRelatedKeywords(bing, k.phrase, k.language, windows.prior);
          // Saved only when BOTH periods were read: one period alone would make every phrase look newly listed.
          const rows = [
            ...recent.slice(0, RELATED_KEEP).map((r) => relatedReading(r, k.phrase_key, windows.recent, runId, at)),
            ...prior.slice(0, RELATED_KEEP).map((r) => relatedReading(r, k.phrase_key, windows.prior, runId, at)),
          ];
          if (rows.length) {
            const err = await store.saveReadings(rows);
            if (err) throw new ProviderFailure(dbError("save Bing's related phrases", err, "Bing was read, but its answer could not be saved, so it is not shown."));
          }
          streak = 0;
          if (recent.length) rel.read += 1;
          else rel.empty += 1;
          await store.markKeyword(k.id, { related_read_at: at });
        } catch (e) {
          const error = toError(BING, "GetRelatedKeywords", e);
          if (isNotSent(error)) {
            rel.not_attempted += 1;
            rel.stopped ??= error.message;
            return;
          }
          rel.failed += 1;
          rel.error ??= error;
          if (error.provider === BING) fail(error);
        }
      });
      rel.calls = budget.by!.GetRelatedKeywords ?? 0;
      rel.status = finalStatus(rel);
      sources.bing_related = rel;

      // C. Our own site's queries in Bing — one call.
      if (stopReason()) {
        sources.bing_site = blank("not_attempted", { not_attempted: 1, stopped: stopReason()! });
      } else {
        try {
          const got = await bingSiteQueries(bing, o.site ?? secrets.get("BING_SITE_URL") ?? "https://mfunding.net/", OWN_QUERY_DAYS);
          const at = new Date(now()).toISOString();
          const saved = got.window ? await saveOwn(store, "bing_site_queries", got.rows, got.window, runId, at) : null;
          sources.bing_site = saved
            ? blank("error", { calls: 1, error: saved })
            : blank(got.rows.length ? "ok" : "ok_empty", { calls: 1, read: got.rows.length, ...(got.window ? { window: got.window } : {}) });
        } catch (e) {
          const error = toError(BING, "GetQueryStats", e);
          sources.bing_site = isNotSent(error) ? blank("not_attempted", { not_attempted: 1, stopped: error.message }) : blank("error", { calls: 1, error });
        }
      }
    }
    sources.gsc = await gscTask;
  }

  summary.sources = sources;
  summary.bing_calls = budget.used;
  summary.finished_at = new Date(now()).toISOString();
  summary.ok = true;
  const recorded = await store.finishRun(runId, { finished_at: summary.finished_at, bing_calls: budget.used, google_calls: summary.google_calls, sources });
  if (recorded) summary.record_error = dbError("save the record of this reading", recorded, `The reading ran, but its record still shows the full reserved ${BING_CALLS_PER_RUN} Bing calls.`);
  return summary;
}

function finalStatus(s: SourceState): SourceStatus {
  const good = s.read + s.empty;
  if (s.failed === 0 && s.not_attempted === 0) return s.read ? "ok" : "ok_empty";
  if (good === 0 && s.failed > 0) return "error";
  if (good === 0) return "not_attempted";
  return "partial";
}

function statReading(phrase: string, r: KeywordStatRow, runId: string, at: string): ReadingInsert {
  return { provider: "bing_keyword_stats", phrase, phrase_key: phraseKey(phrase), scope: "", period_start: r.date, period_end: r.date, impressions: r.impressions, broad_impressions: r.broad_impressions, clicks: null, position: null, run_id: runId, fetched_at: at };
}

function relatedReading(r: RelatedRow, scope: string, w: Window, runId: string, at: string): ReadingInsert {
  return { provider: "bing_related", phrase: r.phrase, phrase_key: phraseKey(r.phrase), scope, period_start: w.start, period_end: w.end, impressions: r.impressions, broad_impressions: r.broad_impressions, clicks: null, position: null, run_id: runId, fetched_at: at };
}

async function saveOwn(store: Store, provider: "gsc_queries" | "bing_site_queries", rows: OwnQueryRow[], w: Window, runId: string, at: string): Promise<ProviderError | null> {
  if (!rows.length) return null;
  const readings = rows.map((r): ReadingInsert => ({ provider, phrase: r.phrase, phrase_key: phraseKey(r.phrase), scope: "", period_start: w.start, period_end: w.end, impressions: r.impressions, broad_impressions: null, clicks: r.clicks, position: r.position, run_id: runId, fetched_at: at }));
  const err = await store.saveReadings(readings);
  if (err) return dbError(`save our own queries (${provider})`, err, "The provider was read, but its answer could not be saved, so it is not shown.");
  // Not being able to note first sightings only affects the "newly seen" list; say so rather than fail the read.
  const seen = await store.noteSeen(provider, readings.map((r) => ({ phrase: r.phrase, phrase_key: r.phrase_key })), runId, at);
  if (seen) return dbError(`note which queries are new (${provider})`, seen, "The figures were saved; only the 'newly seen' list is affected.");
  return null;
}

// ── Look up one phrase ───────────────────────────────────────────────────────

export interface LookupResult {
  phrase: string;
  language: "en" | "es";
  /** Set when nothing was asked (budget, or the count could not be read). */
  refused?: ProviderError;
  read_at: string;
  stats: Part<{ rows: KeywordStatRow[]; demand: Demand | null }> | null;
  related: Part<{ window: Window; rows: RelatedRow[] }> | null;
  missing?: MissingSecret[];
  bing_calls: number;
}

export async function lookup(store: Store, secrets: Secrets, phrase: string, language: "en" | "es", triggeredBy: string | null, nowFn: () => number = Date.now): Promise<LookupResult> {
  const t0 = nowFn();
  const at = new Date(t0).toISOString();
  const out: LookupResult = { phrase, language, read_at: at, stats: null, related: null, bing_calls: 0 };
  const n = need(secrets, ["BING_WEBMASTER_API_KEY"], at);
  if (!n.ok) return n.state.status === "not_connected" ? { ...out, missing: n.state.missing } : { ...out, refused: n.state.error };
  const keyProblem = bingKeyProblem(n.v.BING_WEBMASTER_API_KEY);
  if (keyProblem) return { ...out, refused: ours(BING, "read BING_WEBMASTER_API_KEY", keyProblem) };

  const reserved = await reserve(store, "lookup", LOOKUP_BING_CALLS, triggeredBy, t0);
  if ("refused" in reserved) return { ...out, refused: reserved.refused };
  const budget: CallBudget = { used: 0, max: LOOKUP_BING_CALLS };
  const bing = bingClient(n.v.BING_WEBMASTER_API_KEY, secrets, budget);
  const window = relatedWindows(t0).recent;
  const key = phraseKey(phrase);

  const [stats, related] = await Promise.all([
    (async (): Promise<LookupResult["stats"]> => {
      try {
        const rows = await bingKeywordStats(bing, phrase, language);
        if (rows.length) await store.saveReadings(rows.map((r) => statReading(phrase, r, reserved.id, at)));
        const own = rows.at(-1)?.date ?? null;
        const saved = await store.statsAnchor();
        const anchor = own && saved.anchor && saved.anchor > own ? saved.anchor : own;
        return { ok: true, value: { rows, demand: anchor ? demandFor(rows, anchor) : null } };
      } catch (e) {
        return { ok: false, error: toError(BING, "GetKeywordStats", e) };
      }
    })(),
    (async (): Promise<LookupResult["related"]> => {
      try {
        const rows = (await bingRelatedKeywords(bing, phrase, language, window)).filter((r) => phraseKey(r.phrase) !== key);
        return { ok: true, value: { window, rows: rows.slice(0, RELATED_KEEP) } };
      } catch (e) {
        return { ok: false, error: toError(BING, "GetRelatedKeywords", e) };
      }
    })(),
  ]);
  await store.finishRun(reserved.id, { finished_at: new Date(nowFn()).toISOString(), bing_calls: budget.used, google_calls: 0, sources: {} });
  return { ...out, stats, related, bing_calls: budget.used };
}
