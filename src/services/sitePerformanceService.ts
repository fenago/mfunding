// Client for the `site-performance` edge function (/admin/site-performance).
//
// The types below mirror supabase/functions/site-performance/tools.ts — keep the
// two in step. Third-party keys never reach the browser; this file only carries
// what the function returns.
//
// A tool answers in exactly one of four states. Nothing here ever turns a failed
// read into a number: when the function itself cannot be reached, `fetchTool`
// returns status "error" attributed to the function, not an empty result.

import supabase from "../supabase";

export type ToolName = "ga4" | "gsc" | "bing" | "indexing" | "posthog" | "clarity" | "sentry" | "lighthouse" | "uptime" | "checks" | "tawk";
export type ToolStatus = "ok" | "ok_empty" | "not_connected" | "error";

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

export interface ToolResult<T = unknown> {
  tool: ToolName;
  status: ToolStatus;
  fetched_at: string;
  cached: boolean;
  data?: T;
  missing?: MissingSecret[];
  error?: ProviderError;
}

export interface Ga4Data {
  property_id: string;
  days: 7 | 28;
  range: { start: string; end: string };
  totals: { visitors: number; new_visitors: number; sessions: number; pageviews: number; engagement_rate: number | null };
  generate_lead: number | null;
  daily: { date: string; visitors: number; sessions: number }[];
  pages: { path: string; views: number; visitors: number }[];
  sources: { source_medium: string; sessions: number; visitors: number }[];
  events: { name: string; count: number }[];
  events_truncated: boolean;
}

export interface GscRow {
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}
export interface GscSitemap {
  path: string;
  last_submitted: string | null;
  last_downloaded: string | null;
  is_pending: boolean;
  is_index: boolean;
  errors: number;
  warnings: number;
  discovered: number | null;
}
export interface GscData {
  site: string;
  days: 7 | 28;
  range: { start: string; end: string };
  totals: { clicks: number; impressions: number; ctr: number | null; position: number | null };
  daily: { date: string; clicks: number; impressions: number }[];
  queries: Part<GscRow[]>;
  pages: Part<GscRow[]>;
  sitemaps: Part<GscSitemap[]>;
}

export interface BingRow {
  key: string;
  clicks: number;
  impressions: number;
  /** Impression-weighted mean of Bing's AvgImpressionPosition; null = no impressions. */
  position: number | null;
}
export interface BingRowSet {
  rows: BingRow[];
  /** Rows Bing returned in all (every date). */
  returned: number;
  rows_from: string | null;
  rows_to: string | null;
  newest_row: string | null;
}
export interface BingCrawlDay {
  date: string;
  crawled_pages: number;
  crawl_errors: number;
  in_index: number;
  in_links: number;
  code_2xx: number;
  code_301: number;
  code_302: number;
  code_4xx: number;
  code_5xx: number;
  blocked_by_robots: number;
  other_codes: number;
  contains_malware: number;
}
export interface BingFeed {
  url: string;
  type: string;
  status: string;
  submitted: string | null;
  last_crawled: string | null;
  url_count: number | null;
}
export interface BingData {
  site: string;
  days: 7 | 28;
  range: { start: string; end: string };
  /** Newest day Bing has reported; null = it has reported none. */
  newest_day: string | null;
  totals: { clicks: number; impressions: number; ctr: number | null };
  daily: { date: string; clicks: number; impressions: number }[];
  queries: Part<BingRowSet>;
  pages: Part<BingRowSet>;
  crawl: Part<BingCrawlDay[]>;
  feeds: Part<BingFeed[]>;
  dashboard_url: string;
}

// ── Indexed pages (mirrors supabase/functions/site-performance/indexing.ts) ───

/** indexed / not_indexed / unknown are Google's answers. unreadable = asked and could not be read. not_checked = not asked yet. */
export type GoogleVerdict = "indexed" | "not_indexed" | "unknown" | "unreadable" | "not_checked";
export interface GoogleUrl {
  verdict: GoogleVerdict;
  /** When Google last ANSWERED for this URL. null = never. */
  checked_at: string | null;
  // Google's own values, verbatim. null = Google did not send the field.
  google_verdict: string | null;
  coverage_state: string | null;
  last_crawl_time: string | null;
  google_canonical: string | null;
  user_canonical: string | null;
  robots_txt_state: string | null;
  indexing_state: string | null;
  page_fetch_state: string | null;
  crawled_as: string | null;
  inspection_link: string | null;
  /** Ours: Google's canonical is a different address from the page that was inspected. */
  canonical_differs: boolean;
  /** The newest attempt failed; the fields above are then the last good answer, if any. */
  error?: ProviderError;
  error_at?: string;
}
/** OUR reading of Bing's fields — Bing's API has no per-page "indexed" flag. */
export type BingVerdict = "in_search" | "crawled" | "discovered" | "no_record" | "unreadable" | "not_checked";
export interface BingUrl {
  verdict: BingVerdict;
  checked_at: string | null;
  // Bing's own GetUrlInfo fields.
  discovery_date: string | null;
  last_crawled_date: string | null;
  http_status: number | null;
  document_size: number | null;
  anchor_count: number | null;
  is_page: boolean | null;
  /** Bing's GetUrlTrafficInfo. null = not asked yet. */
  traffic: Part<{ clicks: number; impressions: number }> | null;
  /** When Bing was last asked for `traffic` (asked after the crawl records, as time allows). */
  traffic_at?: string | null;
  error?: ProviderError;
  error_at?: string;
}
export interface IndexingRow {
  url: string;
  path: string;
  google: GoogleUrl;
  bing: BingUrl;
}
export type EngineState = { status: "ok" } | { status: "not_connected"; missing: MissingSecret[] } | { status: "error"; error: ProviderError };
export interface IndexingBudget {
  refreshes_last_24h: number;
  our_daily_refreshes: number;
  max_urls_per_refresh: number;
  google_daily_limit: number;
  google_per_minute_limit: number;
  reuse_hours: number;
  min_gap_minutes: number;
  /** When "Check now" will next really ask the search engines. null = now. */
  next_check_at: string | null;
  stale: boolean;
}
export interface IndexingData {
  site: string;
  sitemap_url: string;
  /** An error here means the rows are the LAST page list that was read. */
  sitemap: Part<{ urls: number; read_at: string }>;
  gsc_site: string;
  bing_site: string;
  google: EngineState;
  bing: EngineState;
  /** Bing's own site-wide count (GetCrawlStats → InIndex). null = Bing was not asked; value null = Bing sent no crawl days. */
  bing_site_index: Part<{ date: string; in_index: number } | null> | null;
  rows: IndexingRow[];
  totals: { pages: number; google: Record<GoogleVerdict, number>; bing: Record<BingVerdict, number> };
  calls: { google: number; bing: number; google_deferred: number; bing_deferred: number; bing_traffic_deferred?: number };
  budget: IndexingBudget | null;
  links: { search_console: string; bing_webmaster: string };
}

export type ClarityCell = string | number | boolean | null;
export interface ClarityMetric {
  /** Clarity's own metricName. */
  name: string;
  /** Clarity's own rows and field names. */
  rows: Record<string, ClarityCell>[];
  truncated: boolean;
}
export interface ClarityQuota {
  calls_last_24h: number;
  our_daily_budget: number;
  provider_daily_limit: number;
  reuse_hours: number;
  next_fresh_at: string | null;
  stale: boolean;
}
export interface ClarityData {
  days: number;
  traffic: null | { sessions: number | null; bot_sessions: number | null; users: number | null; pages_per_session: number | null };
  metrics: ClarityMetric[];
  dashboard_url: string;
  quota: ClarityQuota | null;
}

export interface PosthogData {
  host: string;
  project_id: string;
  days: 7 | 28;
  totals: { pageviews: number; visitors: number };
  daily: Part<{ date: string; pageviews: number; visitors: number }[]>;
  pages: Part<{ path: string; pageviews: number; visitors: number }[]>;
  replays: Part<{ id: string; start_time: string | null; duration_seconds: number | null; start_url: string | null; clicks: number | null; url: string }[]>;
  replays_url: string;
}

export interface SentryData {
  org: string;
  project: string;
  issues: { id: string; title: string; culprit: string; count: number; users: number; first_seen: string | null; last_seen: string | null; level: string | null; url: string }[];
  issues_truncated: boolean;
  events_24h: Part<number>;
  events_7d: Part<number>;
  issues_url: string;
}

export interface FieldMetric {
  percentile: number;
  category: string;
}
export type LighthousePage = "home" | "apply";
export type LighthouseStrategy = "mobile" | "desktop";
export interface LighthouseData {
  page: string;
  url: string;
  strategy: LighthouseStrategy;
  used_api_key: boolean;
  analysed_at: string | null;
  lighthouse_version: string | null;
  lab: {
    scores: { performance: number | null; accessibility: number | null; best_practices: number | null; seo: number | null };
    lcp_ms: number | null;
    cls: number | null;
    tbt_ms: number | null;
    fcp_ms: number | null;
    speed_index_ms: number | null;
  };
  field: null | {
    scope: "this page" | "whole site (origin)";
    overall: string | null;
    lcp_ms: FieldMetric | null;
    inp_ms: FieldMetric | null;
    cls: FieldMetric | null;
  };
}

export interface UptimeData {
  monitors: {
    id: string;
    name: string;
    url: string | null;
    state: string;
    uptime_1d: number | null;
    uptime_7d: number | null;
    uptime_30d: number | null;
    avg_response_ms: number | null;
    ssl_expires: string | null;
  }[];
  dashboard_url: string;
}

export type CheckStatus = "pass" | "warn" | "fail" | "unreadable";
export interface SiteCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  evidence?: Record<string, unknown>;
}
export interface ChecksData {
  site: string;
  home_status: number;
  home_ms: number;
  checks: SiteCheck[];
}

export interface TawkData {
  installed: boolean;
  property_id: string | null;
  widget_id: string | null;
  checked_url: string;
  inbox_url: string;
}

export interface ToolDataMap {
  ga4: Ga4Data;
  gsc: GscData;
  bing: BingData;
  indexing: IndexingData;
  posthog: PosthogData;
  clarity: ClarityData;
  sentry: SentryData;
  lighthouse: LighthouseData;
  uptime: UptimeData;
  checks: ChecksData;
  tawk: TawkData;
}

export interface ToolParams {
  days?: 7 | 28;
  page?: LighthousePage;
  strategy?: LighthouseStrategy;
  force?: boolean;
}

const STATUSES: ToolStatus[] = ["ok", "ok_empty", "not_connected", "error"];

function functionError<K extends ToolName>(tool: K, http_status: number | null, message: string, hint?: string): ToolResult<ToolDataMap[K]> {
  return {
    tool,
    status: "error",
    fetched_at: new Date().toISOString(),
    cached: false,
    error: { provider: "MFunding site-performance function", said_by: "us", step: "call the edge function", http_status, message, ...(hint ? { hint } : {}) },
  };
}

/** Ask the edge function for one tool. Never throws: a transport failure comes
 *  back as status "error", so no caller can mistake it for an empty result. */
export async function fetchTool<K extends ToolName>(tool: K, params: ToolParams = {}): Promise<ToolResult<ToolDataMap[K]>> {
  let data: unknown;
  try {
    const res = await supabase.functions.invoke("site-performance", { body: { tool, ...params } });
    if (res.error) {
      // FunctionsHttpError carries the Response; read the function's own { error }.
      const ctx = (res.error as unknown as { context?: Response }).context;
      const status = ctx && typeof ctx.status === "number" ? ctx.status : null;
      let said = "";
      try {
        const body = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
        if (body && typeof body.error === "string") said = body.error;
        else if (body && typeof body.message === "string") said = body.message;
      } catch {
        /* no JSON body */
      }
      return functionError(
        tool,
        status,
        said ? `The function answered: ${said}` : `The function could not be reached (${res.error.message}).`,
        status === 404 ? "HTTP 404 from the functions gateway usually means site-performance has not been deployed yet." : undefined,
      );
    }
    data = res.data;
  } catch (e) {
    return functionError(tool, null, `The function could not be reached (${e instanceof Error ? e.message : String(e)}).`);
  }
  const r = data as Partial<ToolResult<ToolDataMap[K]>> | null;
  if (!r || typeof r !== "object" || !STATUSES.includes(r.status as ToolStatus)) {
    return functionError(tool, null, "The function answered with something that is not a tool result, so nothing was read.");
  }
  // A result that claims data but carries none is unreadable, not empty.
  if ((r.status === "ok" || r.status === "ok_empty") && (r.data === undefined || r.data === null)) {
    return functionError(tool, null, `The function answered "${r.status}" without any data, so nothing was read.`);
  }
  return r as ToolResult<ToolDataMap[K]>;
}
