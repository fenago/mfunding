// Client for the `search-demand` edge function (/admin/keywords).
//
// The types mirror supabase/functions/search-demand/{providers,analysis,refresh,index}.ts
// — keep them in step. No provider key reaches the browser; this file only
// carries what the function returns.
//
// Nothing here turns a failed read into a number or an empty list: when the
// function cannot be reached or answers with something unexpected, `ask`
// returns { ok: false, error } attributed to the function.

import supabase from "../supabase";

export interface ProviderError {
  provider: string;
  /** "provider" = `message` is the provider's own text, verbatim. "us" = our words. */
  said_by: "provider" | "us";
  step: string;
  http_status: number | null;
  message: string;
  /** Always our words. */
  hint?: string;
}
export interface MissingSecret {
  name: string;
  where: string;
}
export type Part<T> = { ok: true; value: T } | { ok: false; error: ProviderError };
export interface Window {
  start: string;
  end: string;
}

export interface Demand {
  anchor: string;
  recent_after: string;
  prior_after: string;
  /** null = Bing gave no row in the period. Not a zero. */
  recent: number | null;
  broad_recent: number | null;
  recent_rows: number;
  prior: number | null;
  prior_rows: number;
  change: number | null;
  change_ratio: number | null;
  no_trend_reason: string | null;
  newest_for_phrase: string | null;
  grain_days: number | null;
}

export type BingCell =
  | { state: "ok"; at: string; demand: Demand }
  | { state: "empty"; at: string }
  | { state: "unreadable"; at: string | null; error: ProviderError; last_good: { at: string; demand: Demand } | null }
  | { state: "never_read" };

export interface OwnFigures {
  impressions: number;
  clicks: number;
  position: number | null;
}
export type OwnCell =
  | ({ state: "ok"; at: string; window: Window | null } & OwnFigures)
  | { state: "no_row"; at: string; window: Window | null }
  | { state: "unreadable"; at: string; error: ProviderError }
  | { state: "not_connected" }
  | { state: "never_read" };

export interface GoogleAdsFigures {
  /** Google's own range text, e.g. "1K-10K". A range, not a count. */
  volume_range: string;
  competition: string | null;
  bid_low: number | null;
  bid_high: number | null;
  period: Window;
  looked_up: string;
  label: string;
}
export type GoogleAdsCell = ({ state: "ok" } & GoogleAdsFigures) | { state: "no_row" } | { state: "none_loaded" };

export interface Flags {
  needs_ruling: boolean;
  loan_worded_advance: boolean;
  debt_relief: boolean;
}

export type KeywordSource = "map" | "ruling" | "head_term" | "google_planner" | "owner" | "related";

export interface KeywordView {
  id: string;
  phrase: string;
  language: "en" | "es";
  source: KeywordSource;
  cluster: string | null;
  other_queries: string[];
  intent: string | null;
  page_type: string | null;
  target_url: string | null;
  page_state: "exists" | "missing" | "unknown";
  demand_evidence: string | null;
  difficulty: string | null;
  difficulty_evidence: string | null;
  click_risk: string | null;
  plan_month: string | null;
  map_score: number | null;
  map_note: string | null;
  ruling_option_a: string | null;
  ruling_option_b: string | null;
  flags: Flags;
  bing: BingCell;
  google: OwnCell;
  bing_site: OwnCell;
  google_ads: GoogleAdsCell;
}

export interface RelatedView {
  phrase: string;
  related_to: string[];
  recent: number | null;
  broad_recent: number | null;
  prior: number | null;
  tracked: boolean;
  flags: Flags;
}

export interface HotItem {
  phrase: string;
  kind: "tracked" | "related";
  recent: number;
  prior: number;
  change: number;
  change_ratio: number | null;
  basis: string;
  related_to: string[];
  tracked: boolean;
  flags: Flags;
}

export interface Idea {
  phrase: string;
  why: string;
  evidence: string[];
  bing_recent: number | null;
  google_ads: GoogleAdsFigures | null;
  map_score: number | null;
  origin: "tracked" | "related";
  tracked: boolean;
  flags: Flags;
}

export type SourceName = "bing_keywords" | "bing_related" | "bing_site" | "gsc";
export type SourceStatus = "ok" | "ok_empty" | "partial" | "error" | "not_connected" | "not_attempted";
export interface SourceState {
  status: SourceStatus;
  at: string;
  calls: number;
  read: number;
  empty: number;
  failed: number;
  not_attempted: number;
  error?: ProviderError;
  missing?: MissingSecret[];
  window?: Window;
  windows?: { recent: Window; prior: Window };
  truncated?: boolean;
  stopped?: string;
}
export interface SourceSummary {
  latest: SourceState | null;
  latest_run_kind: "weekly" | "manual" | "lookup" | null;
  last_ok_at: string | null;
}

export type NewQueries =
  | { state: "ok"; at: string; since: string; window: Window | null; rows: ({ phrase: string; tracked: boolean } & OwnFigures)[] }
  | { state: "first_reading"; at: string }
  | { state: "unreadable"; at: string; error: ProviderError }
  | { state: "not_connected" }
  | { state: "never_read" };

export type OwnSummary =
  | { state: "ok"; at: string; window: Window | null; rows: number; truncated: boolean }
  | { state: "unreadable"; at: string; error: ProviderError }
  | { state: "not_connected"; missing: MissingSecret[] }
  | { state: "never_read" };

export interface KeywordPlannerInfo {
  connected: false;
  name: string;
  adds: string[];
  have: string[];
  needs: string[];
  limits: string;
  docs: string[];
  /** How many phrases have hand-looked-up Google figures saved. */
  loaded: number;
  looked_up: string[];
}

export interface Overview {
  generated_at: string;
  keywords: KeywordView[];
  related: RelatedView[];
  related_windows: { recent: Window; prior: Window } | null;
  hot: { rising: HotItem[]; newly_listed: RelatedView[] };
  new_queries: NewQueries;
  ideas: { guide: Idea[]; tool: Idea[]; ad: Idea[] };
  sources: Record<SourceName, SourceSummary>;
  own: { gsc: OwnSummary; bing_site: OwnSummary };
  bing: { country: string; anchor: string | null; grain_days: number | null; window_days: number };
  keyword_planner: KeywordPlannerInfo;
  last_run: { kind: string; started_at: string; finished_at: string | null; bing_calls: number } | null;
  budget: {
    bing_calls_last_24h: number;
    bing_calls_per_day: number;
    bing_calls_per_run: number;
    lookup_bing_calls: number;
    stats_per_run: number;
    related_seeds_per_run: number;
    manual_gap_hours: number;
    tracked: number;
    max_tracked: number;
    schedule: string;
  };
}

export interface KeywordStatRow {
  date: string;
  impressions: number;
  broad_impressions: number;
}
export interface RelatedRow {
  phrase: string;
  impressions: number;
  broad_impressions: number;
}
export interface LookupResult {
  phrase: string;
  language: "en" | "es";
  refused?: ProviderError;
  read_at: string;
  /** null = Bing was not asked for this part. */
  stats: Part<{ rows: KeywordStatRow[]; demand: Demand | null }> | null;
  related: Part<{ window: Window; rows: RelatedRow[] }> | null;
  missing?: MissingSecret[];
  bing_calls: number;
}
export interface LookupAnswer {
  result: LookupResult;
  /** null = the tracked list could not be read, so "already tracked" is unknown. */
  tracked_keys: string[] | null;
  /** Hand-looked-up Google figures for the phrase and Bing's related phrases, by phrase key. null = could not be read. */
  google_ads: Record<string, GoogleAdsFigures> | null;
  google_ads_loaded: number | null;
}

export interface RunSummary {
  ok: boolean;
  refused?: ProviderError;
  run_id: string | null;
  kind: string;
  started_at: string;
  finished_at: string | null;
  bing_calls: number;
  google_calls: number;
  sources: Partial<Record<SourceName, SourceState>>;
  record_error?: ProviderError;
}

export type Answer<T> = ({ ok: true } & T) | { ok: false; error: ProviderError };

const FN = "MFunding search-demand function";
const fnError = (http: number | null, message: string, hint?: string): { ok: false; error: ProviderError } => ({
  ok: false,
  error: { provider: FN, said_by: "us", step: "call the function", http_status: http, message, ...(hint ? { hint } : {}) },
});

/** The same key the function uses to join phrases across sources. */
export const phraseKey = (phrase: string): string => phrase.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

async function ask<T>(body: Record<string, unknown>): Promise<Answer<T>> {
  let data: unknown;
  try {
    const res = await supabase.functions.invoke("search-demand", { body });
    if (res.error) {
      // FunctionsHttpError carries the Response; read the function's own { error }.
      const ctx = (res.error as unknown as { context?: Response }).context;
      const status = ctx && typeof ctx.status === "number" ? ctx.status : null;
      let said = "";
      try {
        const b = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
        if (b && typeof b.error === "string") said = b.error;
        else if (b && typeof b.message === "string") said = b.message;
      } catch {
        /* no JSON body */
      }
      return fnError(
        status,
        said ? `The function answered: ${said}` : `The function could not be reached (${res.error.message}).`,
        status === 404 ? "HTTP 404 from the functions gateway usually means search-demand has not been deployed yet." : undefined,
      );
    }
    data = res.data;
  } catch (e) {
    return fnError(null, `The function could not be reached (${e instanceof Error ? e.message : String(e)}).`);
  }
  const r = data as { ok?: unknown; error?: unknown } | null;
  if (!r || typeof r !== "object" || typeof r.ok !== "boolean") return fnError(null, "The function answered with something unexpected, so nothing was read.");
  if (r.ok === false) {
    const e = r.error as ProviderError | undefined;
    return e && typeof e.message === "string" ? { ok: false, error: e } : fnError(null, "The function reported a failure without saying why.");
  }
  return r as Answer<T>;
}

export async function fetchOverview(): Promise<Answer<{ view: Overview }>> {
  const a = await ask<{ view: Overview }>({ action: "overview" });
  // An answer that claims success but carries no page is unreadable, not empty.
  if (a.ok && (!a.view || !Array.isArray(a.view.keywords))) return fnError(null, 'The function answered "ok" without the page data, so nothing was read.');
  return a;
}
export const lookupPhrase = (phrase: string, language: "en" | "es") => ask<LookupAnswer>({ action: "lookup", phrase, language });
export const trackPhrase = (phrase: string, language: "en" | "es", from?: string) => ask<{ id: string; already: boolean }>({ action: "track", phrase, language, ...(from ? { from } : {}) });
export const untrackPhrase = (id: string) => ask<{ id: string }>({ action: "untrack", id });
export const runRefresh = () => ask<{ summary: RunSummary }>({ action: "refresh" });
