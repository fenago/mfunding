// site-performance / indexing — "which of my pages are indexed in Google and Bing?"
//
// One row per URL in the LIVE sitemap (https://mfunding.net/sitemap.xml), so a new
// page appears here without a code change. For each URL we ask each search engine
// and keep exactly what it said.
//
// ── GOOGLE ────────────────────────────────────────────────────────────────────
// Search Console URL Inspection API
//   POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect
//   body { inspectionUrl, siteUrl, languageCode }   scope: webmasters.readonly
//   → inspectionResult.indexStatusResult { verdict, coverageState, robotsTxtState,
//     indexingState, lastCrawlTime, pageFetchState, googleCanonical, userCanonical,
//     crawledAs } and inspectionResult.inspectionResultLink
//   (developers.google.com/webmaster-tools/v1/urlInspection.index/inspect and
//    …/urlInspection.index/UrlInspectionResult — read 2026-12-29.)
// Google's documented verdicts: PASS = "Valid", NEUTRAL = "Excluded", FAIL =
// "Error"/"Invalid", PARTIAL = reserved, VERDICT_UNSPECIFIED = unknown. It reports
// the version IN ITS INDEX — it is not a live test of the page.
// Quota (developers.google.com/webmaster-tools/limits): 2,000 inspections per
// property per DAY and 600 per MINUTE (per project: 10,000,000 / 15,000).
//
// ── BING ──────────────────────────────────────────────────────────────────────
// IWebmasterApi.GetUrlInfo(siteUrl, url) — "Get index details for single page" —
// answers { AnchorCount, DiscoveryDate, DocumentSize, HttpStatus, IsPage,
// LastCrawledDate, TotalChildUrlCount, Url }. Microsoft documents NO description
// for any of those fields and there is NO "is indexed" flag among them.
// IWebmasterApi.GetUrlTrafficInfo(siteUrl, url) — "Get index traffic details for
// single page" — answers { Clicks, Impressions, IsPage, Url }.
// (learn.microsoft.com/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi
//  .geturlinfo / .geturltrafficinfo / …urlinfo — read 2026-12-29.)
// So Bing's API CANNOT answer "indexed: yes/no" for a page. What we show for Bing
// is therefore Bing's own fields under Bing's own names, plus OUR reading of them
// (labelled as ours on the page): impressions > 0 = it has appeared in Bing search;
// a LastCrawledDate = Bing has fetched it; only a DiscoveryDate = Bing knows the
// address; neither = Bing holds no record. The only index figure Bing states is
// site-wide: GetCrawlStats → InIndex.
// Microsoft publishes no call limit for these read methods; ApiErrorCode has
// ThrottleUser / ThrottleHost. LIVE, 2026-12-29: three calls at a time drew
// {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"} after ~16 calls. So Bing is
// asked ONE call at a time with a pause before each (bingPacing), a throttle
// answer is waited out and asked once more, and a second one ends the run.
// Order: GetCrawlStats, then GetUrlInfo for every page, then GetUrlTrafficInfo for
// as many pages as time allows — oldest search-data answer first, so the rest are
// reached by the next reading.
// LIVE, same day: GetUrlTrafficInfo answered {"ErrorCode":2,"Message":"ERROR!!!
// UnknownError"} for /about and /business-loans while answering Impressions 0 for
// the home page. Microsoft documents no meaning for UnknownError, so it is NOT read
// as "no search data": it is asked once more and, if repeated, shown as not read
// with Bing's words quoted.
//
// ── THE CALL BUDGET ───────────────────────────────────────────────────────────
// A reading is kept in public.site_performance_cache (tool = 'indexing') and reused
// for CACHE_TTL_MS.indexing. "Check now" may refresh earlier, but never within
// MIN_GAP_MS of the last reading and never more than DAILY_REFRESHES times in 24
// hours; each refresh inspects at most MAX_URLS_PER_REFRESH pages per engine,
// stalest first. Worst case 6 × 60 = 360 Google inspections a day, 18% of 2,000.
// The count is written BEFORE the calls are made, and if the table cannot be read
// nobody is asked — an unknown count is not a count of zero.
//
// No Deno.serve here: index.ts owns HTTP and hands this module a store.

import {
  BING_API,
  bingDate,
  CACHE_TTL_MS,
  call,
  failed,
  googleToken,
  type MissingSecret,
  need,
  noBingKey,
  ours,
  type Part,
  type ProviderError,
  ProviderFailure,
  type Secrets,
  SITE,
  toError,
  type ToolResult,
} from "./tools.ts";

export const SITEMAP_URL = `${SITE}/sitemap.xml`;

export const GOOGLE_DAILY_LIMIT = 2000;
export const GOOGLE_PER_MINUTE_LIMIT = 600;
/** Refreshes that actually call the search engines, in any 24 hours. */
export const DAILY_REFRESHES = 6;
/** Pages inspected per engine in one refresh. More than this: stalest first. */
export const MAX_URLS_PER_REFRESH = 60;
/** "Check now" never asks again sooner than this after the last reading. */
export const MIN_GAP_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** Stop starting new inspections after this long, so the function answers before the gateway gives up. */
const DEADLINE_MS = 80_000;
const CONCURRENCY = 3;
/** After this many failed calls that are not about one URL, stop asking that engine. */
const MAX_ENGINE_FAILURES = 4;

const GOOGLE = "Google Search Console URL Inspection API";
const BING = "Bing Webmaster API";
const CACHE = "MFunding database (site_performance_cache)";

// ── Shapes ────────────────────────────────────────────────────────────────────

/** indexed / not_indexed / unknown are Google's answers. unreadable = we asked and
 *  could not read. not_checked = this page has not been asked about yet. */
export type GoogleVerdict = "indexed" | "not_indexed" | "unknown" | "unreadable" | "not_checked";

export interface GoogleUrl {
  verdict: GoogleVerdict;
  /** When Google last ANSWERED for this URL (kept across refreshes). null = never. */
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
  /** OURS: Google's canonical is a different address from the page that was inspected. */
  canonical_differs: boolean;
  /** Set when the newest attempt failed. The fields above then hold the last good answer, if there was one. */
  error?: ProviderError;
  error_at?: string;
}

/** OUR reading of Bing's fields — Bing's API has no per-page "indexed" flag.
 *  in_search = Bing reports impressions for the page. crawled = it has a
 *  LastCrawledDate. discovered = only a DiscoveryDate. no_record = neither. */
export type BingVerdict = "in_search" | "crawled" | "discovered" | "no_record" | "unreadable" | "not_checked";

export interface BingUrl {
  verdict: BingVerdict;
  checked_at: string | null;
  // Bing's own GetUrlInfo fields. null = not sent, or .NET's "no date".
  discovery_date: string | null;
  last_crawled_date: string | null;
  http_status: number | null;
  document_size: number | null;
  anchor_count: number | null;
  is_page: boolean | null;
  /** Bing's GetUrlTrafficInfo. null = not asked yet. A failed read is an error here, never zero. */
  traffic: Part<{ clicks: number; impressions: number }> | null;
  /** When Bing was last asked for `traffic` (it is asked after the crawl records, as time allows). */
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

export type EngineState =
  | { status: "ok" }
  | { status: "not_connected"; missing: MissingSecret[] }
  | { status: "error"; error: ProviderError };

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
  /** The reuse window has passed but today's refreshes are used up, so this is an older reading. */
  stale: boolean;
}

export interface IndexingData {
  site: string;
  sitemap_url: string;
  /** The page list. An error here means the list below is the LAST one we read. */
  sitemap: Part<{ urls: number; read_at: string }>;
  gsc_site: string;
  bing_site: string;
  google: EngineState;
  bing: EngineState;
  /** Bing's own site-wide index count (GetCrawlStats → InIndex, newest day). null = Bing was not asked. value null = Bing sent no crawl days. */
  bing_site_index: Part<{ date: string; in_index: number } | null> | null;
  rows: IndexingRow[];
  totals: {
    pages: number;
    google: Record<GoogleVerdict, number>;
    bing: Record<BingVerdict, number>;
  };
  /** Calls made in the refresh that produced this reading. */
  /** *_deferred = pages not reached this time (they keep their earlier answer and go first next time). */
  calls: { google: number; bing: number; google_deferred: number; bing_deferred: number; bing_traffic_deferred?: number };
  budget: IndexingBudget | null;
  links: { search_console: string; bing_webmaster: string };
}

// ── The page list ─────────────────────────────────────────────────────────────

const UA = "Mozilla/5.0 (compatible; SitePerformanceCheck/1.0)";
const SITEMAP_PROVIDER = SITE.replace(/^https?:\/\//, "");

async function fetchXml(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/xml,text/xml,*/*" }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new ProviderFailure(ours(SITEMAP_PROVIDER, "read the sitemap", `No response from ${url} (${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}). The page list was not read.`));
  }
  const text = await res.text();
  if (!res.ok) {
    const said = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
    throw new ProviderFailure(
      said
        ? { provider: SITEMAP_PROVIDER, said_by: "provider", step: "read the sitemap", http_status: res.status, message: said }
        : { ...ours(SITEMAP_PROVIDER, "read the sitemap", `${url} answered HTTP ${res.status} with an empty body. The page list was not read.`), http_status: res.status },
    );
  }
  return text;
}

const locs = (xml: string): string[] =>
  [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));

/** Every page URL in the live sitemap (one level of sitemap index followed). Throws ProviderFailure. */
export async function readSitemap(url = SITEMAP_URL): Promise<string[]> {
  const xml = await fetchXml(url);
  let found: string[];
  if (/<sitemapindex[\s>]/i.test(xml)) {
    found = [];
    for (const child of locs(xml).slice(0, 10)) found.push(...locs(await fetchXml(child)));
  } else if (/<urlset[\s>]/i.test(xml)) {
    found = locs(xml);
  } else {
    // An HTML shell answered with 200 is not a sitemap; it must not read as "no pages".
    throw new ProviderFailure(ours(SITEMAP_PROVIDER, "read the sitemap", `${url} answered HTTP 200 but the body is not a sitemap (no <urlset> or <sitemapindex>). The page list was not read.`));
  }
  const origin = new URL(SITE).origin;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of found) {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      continue;
    }
    if (parsed.origin !== origin || seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    out.push(parsed.href);
  }
  return out;
}

// ── Small helpers ─────────────────────────────────────────────────────────────

const str = (x: unknown): string | null => (typeof x === "string" && x ? x : null);
const numOrNull = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const sameAddress = (a: string, b: string): boolean => {
  const norm = (u: string) => {
    try {
      const p = new URL(u);
      return `${p.protocol}//${p.host.toLowerCase()}${p.pathname.replace(/\/+$/, "") || "/"}${p.search}`;
    } catch {
      return u.trim();
    }
  };
  return norm(a) === norm(b);
};

const blankGoogle = (): GoogleUrl => ({
  verdict: "not_checked",
  checked_at: null,
  google_verdict: null,
  coverage_state: null,
  last_crawl_time: null,
  google_canonical: null,
  user_canonical: null,
  robots_txt_state: null,
  indexing_state: null,
  page_fetch_state: null,
  crawled_as: null,
  inspection_link: null,
  canonical_differs: false,
});
const blankBing = (): BingUrl => ({
  verdict: "not_checked",
  checked_at: null,
  discovery_date: null,
  last_crawled_date: null,
  http_status: null,
  document_size: null,
  anchor_count: null,
  is_page: null,
  traffic: null,
});

async function pool<T>(items: T[], n: number, stop: () => boolean, fn: (x: T) => Promise<void>): Promise<number> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length && !stop()) await fn(items[i++]);
    }),
  );
  return i; // how many were started
}

/** Never-checked first, then the oldest answer first. */
const stalest = <K extends "google" | "bing">(rows: IndexingRow[], k: K): IndexingRow[] =>
  [...rows].sort((a, b) => (a[k].checked_at ? Date.parse(a[k].checked_at!) : 0) - (b[k].checked_at ? Date.parse(b[k].checked_at!) : 0));

function engineOf(tool: "indexing", s: Secrets, names: string[]): { state: EngineState; v: Record<string, string> } {
  const n = need(tool, s, names);
  if (n.ok) return { state: { status: "ok" }, v: n.v };
  if (n.result.status === "not_connected") return { state: { status: "not_connected", missing: n.result.missing ?? [] }, v: {} };
  return { state: { status: "error", error: n.result.error! }, v: {} };
}

export const gscSiteOf = (s: Secrets) => s.get("GSC_SITE_URL") ?? "sc-domain:mfunding.net";
export const bingSiteOf = (s: Secrets) => s.get("BING_SITE_URL") ?? `${SITE}/`;

// ── Google ────────────────────────────────────────────────────────────────────

/** Turn one URL Inspection answer into a row. Exported for the parsing tests. */
// deno-lint-ignore no-explicit-any
export function readGoogle(url: string, out: any, at: string): GoogleUrl {
  const r = out?.inspectionResult;
  const x = r?.indexStatusResult;
  if (!x || typeof x !== "object") {
    return { ...blankGoogle(), verdict: "unreadable", error: ours(GOOGLE, "index:inspect", "Google answered 200 without an indexStatusResult, so there is no index status to show for this page."), error_at: at };
  }
  const gv = str(x.verdict);
  const coverage = str(x.coverageState);
  const googleCanonical = str(x.googleCanonical);
  const userCanonical = str(x.userCanonical);
  const fields = {
    checked_at: at,
    google_verdict: gv,
    coverage_state: coverage,
    last_crawl_time: str(x.lastCrawlTime),
    google_canonical: googleCanonical,
    user_canonical: userCanonical,
    robots_txt_state: str(x.robotsTxtState),
    indexing_state: str(x.indexingState),
    page_fetch_state: str(x.pageFetchState),
    crawled_as: str(x.crawledAs),
    inspection_link: str(r.inspectionResultLink),
    // Against the PAGE, not against userCanonical: userCanonical is what Google saw at its last crawl and can be stale.
    canonical_differs: !!googleCanonical && !sameAddress(googleCanonical, url),
  };
  let verdict: GoogleVerdict;
  if (gv === "PASS") verdict = "indexed";
  // Google's own words for a page it has never seen. A real answer — not a failure.
  else if (coverage && /unknown to google/i.test(coverage)) verdict = "unknown";
  else if (gv === "NEUTRAL" || gv === "FAIL") verdict = "not_indexed";
  else {
    // VERDICT_UNSPECIFIED ("Unknown verdict"), PARTIAL ("reserved, no longer in use") or nothing: Google gave no verdict we can stand on.
    return { ...blankGoogle(), ...fields, verdict: "unreadable", error: ours(GOOGLE, "index:inspect", `Google answered, but its verdict was ${gv ? `"${gv}"` : "missing"}, which is not a yes or a no. Nothing is concluded for this page.`), error_at: at };
  }
  return { ...fields, verdict };
}

async function askGoogle(s: Secrets, key: string, site: string, rows: IndexingRow[], deadline: number): Promise<{ state: EngineState; calls: number; deferred: number }> {
  let token: string;
  try {
    token = await googleToken(key, "https://www.googleapis.com/auth/webmasters.readonly", s);
  } catch (e) {
    return { state: { status: "error", error: toError(GOOGLE, "sign in to Google", e) }, calls: 0, deferred: rows.length };
  }
  const queue = stalest(rows, "google").slice(0, MAX_URLS_PER_REFRESH);
  let calls = 0;
  let failures = 0;
  let abort: ProviderError | null = null;
  const started = await pool(queue, CONCURRENCY, () => !!abort || Date.now() > deadline, async (row) => {
    calls++;
    const at = new Date().toISOString();
    try {
      const out = await call("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
        provider: GOOGLE,
        step: "index:inspect",
        secrets: s,
        timeoutMs: 25000,
        init: { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ inspectionUrl: row.url, siteUrl: site, languageCode: "en-US" }) },
      });
      row.google = readGoogle(row.url, out, at);
    } catch (e) {
      const error = toError(GOOGLE, "index:inspect", e);
      // Keep the last good answer's fields (with their date); the verdict becomes "could not be read".
      row.google = { ...row.google, verdict: "unreadable", error, error_at: at };
      failures++;
      // Not signed in, not allowed, or out of quota: every further call would get the same answer.
      if (error.http_status === 401 || error.http_status === 403 || error.http_status === 429 || failures >= MAX_ENGINE_FAILURES) {
        abort = { ...error, hint: `Google was not asked about the remaining pages after this — ${failures >= MAX_ENGINE_FAILURES ? `${failures} calls had failed` : "the same refusal would repeat"} — so no more of the daily quota was spent. Pages that were not asked keep their earlier answer and its date. ${error.hint ?? ""}`.trim() };
      }
    }
  });
  return { state: abort ? { status: "error", error: abort } : { status: "ok" }, calls, deferred: rows.length - started };
}

// ── Bing ──────────────────────────────────────────────────────────────────────

/** .NET's "no date" (year 0001) and a missing value are both "no date". */
function bingWhen(x: unknown): string | null {
  if (x === null || x === undefined || x === "") return null;
  const d = bingDate(x);
  return d.ms <= 0 ? null : d.iso;
}

/** Turn GetUrlInfo (+ GetUrlTrafficInfo) into a row. Exported for the parsing tests. */
export function readBing(info: unknown, traffic: BingUrl["traffic"], at: string): BingUrl {
  // `{"d": null}` — Bing answered and holds nothing for this address.
  const x = (info && typeof info === "object" ? info : {}) as Record<string, unknown>;
  const discovery = bingWhen(x.DiscoveryDate);
  const crawled = bingWhen(x.LastCrawledDate);
  const impressions = traffic && traffic.ok ? traffic.value.impressions : 0;
  return {
    verdict: impressions > 0 ? "in_search" : crawled ? "crawled" : discovery ? "discovered" : "no_record",
    traffic_at: traffic ? at : null,
    checked_at: at,
    discovery_date: discovery,
    last_crawled_date: crawled,
    http_status: numOrNull(x.HttpStatus),
    document_size: numOrNull(x.DocumentSize),
    anchor_count: numOrNull(x.AnchorCount),
    is_page: typeof x.IsPage === "boolean" ? x.IsPage : null,
    traffic,
  };
}

/** Bing's ApiErrorCode, when its refusal carries one. */
const bingCode = (e: ProviderError): number | null => {
  const m = e.message.match(/"ErrorCode"\s*:\s*(\d+)/);
  return m ? Number(m[1]) : null;
};
// InvalidApiKey 3, ThrottleUser 4, ThrottleHost 5, UserBlocked 6, UserNotFound 10, NotAuthorized 14.
const BING_STOP_CODES = [3, 4, 5, 6, 10, 14];
// InvalidUrl 7, InvalidParameter 8, NotFound 11 — about this one address, not about our access.
const BING_URL_CODES = [7, 8, 11];

/** Bing's pacing. Mutable so the tests do not have to wait; nothing else changes it. */
export const bingPacing = {
  /** Pause before every Bing call. Bing answered ThrottleHost after ~16 calls made three at a time (live, 2026-12-29). */
  pauseMs: 4000,
  /** Pages asked per reading. LIVE, 2026-12-29: even one call every 1.5 s drew ThrottleHost after about six
   *  GetUrlInfo calls, two hours after the previous Bing use. So each reading asks a few pages and the rest wait
   *  their turn (stalest first); reaching this cap is the plan, not an error. */
  urlInfoPerRun: 6,
  trafficPerRun: 3,
  /** Wait this long after a throttle answer, then ask the same thing once more. */
  backoffMs: 8000,
  /** After a throttle, pauses grow to at most this. */
  maxPauseMs: 6000,
  /** Stop starting Bing calls this long after the reading began. */
  deadlineMs: 95_000,
};
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

const bingVerdictOf = (b: BingUrl): BingVerdict =>
  b.traffic && b.traffic.ok && b.traffic.value.impressions > 0 ? "in_search" : b.last_crawled_date ? "crawled" : b.discovery_date ? "discovered" : "no_record";

/** Thrown to end the Bing run: a refusal that would only repeat. */
class BingStop extends Error {
  constructor(public detail: ProviderError) {
    super(detail.message);
  }
}

async function askBing(s: Secrets, key: string, site: string, rows: IndexingRow[], started: number): Promise<{ state: EngineState; calls: number; deferred: number; traffic_deferred: number; site_index: IndexingData["bing_site_index"] }> {
  if (/\s/.test(key) || /^https?:/i.test(key)) {
    return {
      state: { status: "error", error: ours(BING, "read BING_WEBMASTER_API_KEY", "BING_WEBMASTER_API_KEY holds a web address or contains spaces. It should be the API key alone (Bing Webmaster Tools → Settings → API access). Nothing was sent to Bing.") },
      calls: 0,
      deferred: rows.length,
      traffic_deferred: 0,
      site_index: null,
    };
  }
  const outOfTime = () => Date.now() > started + bingPacing.deadlineMs;
  let calls = 0;
  let pause = bingPacing.pauseMs;
  let first = true;

  // The key travels in the query string, so the URL never goes into a step name and every failure is scrubbed twice.
  // deno-lint-ignore no-explicit-any
  const once = async (method: string, extra: Record<string, string>): Promise<any> => {
    // ONE call at a time, with a pause before each: Bing throttles per host, and publishes no number.
    if (!first) await sleep(pause);
    first = false;
    calls++;
    try {
      const out = await call(`${BING_API}/${method}?${new URLSearchParams({ siteUrl: site, ...extra, apikey: key })}`, { provider: BING, step: method, secrets: s, timeoutMs: 15000 });
      if (!out || typeof out !== "object" || !("d" in out)) throw new ProviderFailure(ours(BING, method, 'Bing answered 200 without a "d" value, so nothing was read.'));
      return out.d;
    } catch (e) {
      if (e instanceof ProviderFailure) {
        e.detail.message = noBingKey(e.detail.message, key);
        throw e;
      }
      throw new ProviderFailure(ours(BING, method, noBingKey(e instanceof Error ? e.message : String(e), key)));
    }
  };
  /** One question to Bing. A throttle answer is waited out and asked once more; a second one ends the run.
   *  UnknownError / InternalError are asked once more too — Microsoft documents no meaning for them. */
  // deno-lint-ignore no-explicit-any
  const ask = async (method: string, extra: Record<string, string> = {}): Promise<any> => {
    try {
      return await once(method, extra);
    } catch (e) {
      const error = toError(BING, method, e);
      const code = bingCode(error);
      const throttled = error.http_status === 429 || code === 4 || code === 5;
      const vague = code === 1 || code === 2;
      if ((!throttled && !vague) || outOfTime()) {
        if (throttled || error.http_status === 401 || error.http_status === 403 || (code !== null && BING_STOP_CODES.includes(code))) throw new BingStop(error);
        throw e;
      }
      if (throttled) {
        await sleep(bingPacing.backoffMs);
        pause = Math.min(Math.max(pause * 2, bingPacing.pauseMs), bingPacing.maxPauseMs);
      }
      try {
        return await once(method, extra);
      } catch (again) {
        const second = toError(BING, method, again);
        const c2 = bingCode(second);
        if (second.http_status === 429 || c2 === 4 || c2 === 5) {
          throw new BingStop({ ...second, hint: `Bing gave a throttle answer, was left alone for ${Math.round(bingPacing.backoffMs / 1000)} seconds, and gave it again.` });
        }
        if (c2 === 1 || c2 === 2) {
          second.hint = "Bing gave this same answer twice in a row for this page while answering for other pages. Microsoft's documentation gives no meaning for it, so it is shown as not read — not as \"no data\".";
          throw new ProviderFailure(second);
        }
        throw again;
      }
    }
  };

  let abort: ProviderError | null = null;
  const stop = (e: unknown, what: string): boolean => {
    if (!(e instanceof BingStop)) return false;
    abort = { ...e.detail, hint: `${e.detail.hint ?? ""} Bing was not asked anything more in this reading (it stopped during ${what}). Pages that were not reached keep their earlier answer and its date, and are asked first next time.`.trim() };
    return true;
  };

  // Bing's own site-wide count first — one call, and the only "in index" number its API states.
  let site_index: IndexingData["bing_site_index"] = null;
  try {
    const d = await ask("GetCrawlStats");
    if (!Array.isArray(d)) throw new ProviderFailure(ours(BING, "GetCrawlStats", 'Bing answered 200 without a "d" list, so its index count was not read.'));
    const days = (d as Record<string, unknown>[]).map((r) => ({ date: bingDate(r.Date).day, in_index: r.InIndex })).sort((a, b) => (a.date < b.date ? 1 : -1));
    const newest = days[0];
    if (newest && (typeof newest.in_index !== "number" || !Number.isFinite(newest.in_index))) throw new Error(`expected a number for InIndex, got ${JSON.stringify(newest.in_index)}`);
    site_index = { ok: true, value: newest ? { date: newest.date, in_index: newest.in_index as number } : null };
  } catch (e) {
    stop(e, "GetCrawlStats");
    site_index = { ok: false, error: e instanceof BingStop ? e.detail : toError(BING, "GetCrawlStats", e) };
  }

  // Pass 1 — the crawl record (GetUrlInfo) for every page, stalest first.
  const queue = stalest(rows, "bing").slice(0, MAX_URLS_PER_REFRESH);
  let reached = 0;
  let failures = 0;
  for (const row of queue) {
    if (abort || outOfTime() || reached >= bingPacing.urlInfoPerRun) break;
    reached++;
    const at = new Date().toISOString();
    try {
      const info = await ask("GetUrlInfo", { url: row.url });
      // The search-data half keeps its own (older) answer and date until pass 2 reaches this page.
      const fresh = readBing(info, row.bing.traffic, at);
      row.bing = { ...fresh, traffic_at: row.bing.traffic_at ?? null };
    } catch (e) {
      const error = e instanceof BingStop ? e.detail : e instanceof ProviderFailure ? e.detail : ours(BING, "GetUrlInfo", `Bing answered, but a field was not in the shape its documentation shows (${e instanceof Error ? e.message : String(e)}). Nothing is concluded for this page.`);
      row.bing = { ...row.bing, verdict: "unreadable", error, error_at: at };
      if (stop(e, "GetUrlInfo")) break;
      const code = bingCode(error);
      if (code === null || !BING_URL_CODES.includes(code)) failures++;
      if (failures >= MAX_ENGINE_FAILURES) {
        abort = { ...error, hint: `${failures} GetUrlInfo calls had failed, so Bing was not asked about the remaining pages in this reading. Pages that were not asked keep their earlier answer and its date. ${error.hint ?? ""}`.trim() };
      }
    }
  }

  // Pass 2 — search data (GetUrlTrafficInfo), oldest search-data answer first, for as long as time allows.
  // A refused read here does not blank the crawl record, and is never a zero.
  const wanting = rows
    .filter((r) => r.bing.checked_at && r.bing.verdict !== "unreadable")
    .sort((a, b) => (a.bing.traffic_at ? Date.parse(a.bing.traffic_at) : 0) - (b.bing.traffic_at ? Date.parse(b.bing.traffic_at) : 0));
  let trafficReached = 0;
  for (const row of wanting) {
    if (abort || outOfTime() || trafficReached >= bingPacing.trafficPerRun) break;
    trafficReached++;
    const at = new Date().toISOString();
    let traffic: BingUrl["traffic"];
    try {
      const t = await ask("GetUrlTrafficInfo", { url: row.url });
      if (!t || typeof t !== "object" || typeof t.Impressions !== "number" || typeof t.Clicks !== "number") {
        traffic = { ok: false, error: ours(BING, "GetUrlTrafficInfo", "Bing answered without Clicks and Impressions numbers for this page, so no search figure is shown.") };
      } else traffic = { ok: true, value: { clicks: t.Clicks, impressions: t.Impressions } };
    } catch (e) {
      if (stop(e, "GetUrlTrafficInfo")) {
        trafficReached--;
        break;
      }
      traffic = { ok: false, error: toError(BING, "GetUrlTrafficInfo", e) };
    }
    row.bing = { ...row.bing, traffic, traffic_at: at };
    row.bing.verdict = bingVerdictOf(row.bing);
  }

  return { state: abort ? { status: "error", error: abort } : { status: "ok" }, calls, deferred: rows.length - reached, traffic_deferred: wanting.length - trafficReached, site_index };
}

// ── One reading ───────────────────────────────────────────────────────────────

const pathOf = (url: string): string => {
  try {
    const p = new URL(url);
    return `${p.pathname}${p.search}` || "/";
  } catch {
    return url;
  }
};

export function totalsOf(rows: IndexingRow[]): IndexingData["totals"] {
  const google: Record<GoogleVerdict, number> = { indexed: 0, not_indexed: 0, unknown: 0, unreadable: 0, not_checked: 0 };
  const bing: Record<BingVerdict, number> = { in_search: 0, crawled: 0, discovered: 0, no_record: 0, unreadable: 0, not_checked: 0 };
  for (const r of rows) {
    google[r.google.verdict]++;
    bing[r.bing.verdict]++;
  }
  return { pages: rows.length, google, bing };
}

/** Ask both engines about `urls`, carrying forward what `previous` already holds. Never throws. */
export async function inspectAll(s: Secrets, urls: string[], previous: IndexingRow[], sitemapReadAt: string): Promise<ToolResult<IndexingData>> {
  const before = new Map(previous.map((r) => [r.url, r]));
  const rows: IndexingRow[] = urls.map((url) => {
    const old = before.get(url);
    return { url, path: pathOf(url), google: old ? { ...old.google } : blankGoogle(), bing: old ? { ...old.bing } : blankBing() };
  });
  const gscSite = gscSiteOf(s);
  const bingSite = bingSiteOf(s);
  const g = engineOf("indexing", s, ["GOOGLE_SERVICE_ACCOUNT"]);
  const b = engineOf("indexing", s, ["BING_WEBMASTER_API_KEY"]);
  const deadline = Date.now() + DEADLINE_MS;
  const idle = { calls: 0, deferred: rows.length };
  const [google, bing] = await Promise.all([
    g.state.status === "ok" ? askGoogle(s, g.v.GOOGLE_SERVICE_ACCOUNT, gscSite, rows, deadline) : Promise.resolve({ state: g.state, ...idle }),
    b.state.status === "ok" ? askBing(s, b.v.BING_WEBMASTER_API_KEY, bingSite, rows, Date.now()) : Promise.resolve({ state: b.state, ...idle, traffic_deferred: 0, site_index: null as IndexingData["bing_site_index"] }),
  ]);
  const data: IndexingData = {
    site: SITE,
    sitemap_url: SITEMAP_URL,
    sitemap: { ok: true, value: { urls: urls.length, read_at: sitemapReadAt } },
    gsc_site: gscSite,
    bing_site: bingSite,
    google: google.state,
    bing: bing.state,
    bing_site_index: bing.site_index,
    rows,
    totals: totalsOf(rows),
    calls: { google: google.calls, bing: bing.calls, google_deferred: google.deferred, bing_deferred: bing.deferred, bing_traffic_deferred: bing.traffic_deferred },
    budget: null,
    links: {
      search_console: `https://search.google.com/search-console/index?resource_id=${encodeURIComponent(gscSite)}`,
      bing_webmaster: `https://www.bing.com/webmasters/home?siteUrl=${encodeURIComponent(bingSite)}`,
    },
  };
  return { tool: "indexing", status: rows.length ? "ok" : "ok_empty", fetched_at: new Date().toISOString(), cached: false, data };
}

// ── The guarded entry point: reuse, count, then ask ───────────────────────────

export interface IndexingCacheRow {
  token_fp: string | null;
  result: ToolResult<IndexingData> | null;
  fetched_at: string | null;
  attempts: string[] | null;
}

/** The database, as this module needs it. A string return is the store's own error text. */
export interface IndexingStore {
  read(): Promise<{ row: IndexingCacheRow | null; error: string | null }>;
  /** Record the refresh BEFORE it is made. */
  claim(row: { token_fp: string; attempts: string[]; result: ToolResult<IndexingData> | null; fetched_at: string | null }): Promise<string | null>;
  save(result: ToolResult<IndexingData>): Promise<string | null>;
}

async function fingerprint(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest.slice(0, 8), (x) => x.toString(16).padStart(2, "0")).join("");
}

export async function indexingGuarded(store: IndexingStore, s: Secrets, force: boolean): Promise<ToolResult> {
  const g = engineOf("indexing", s, ["GOOGLE_SERVICE_ACCOUNT"]);
  const b = engineOf("indexing", s, ["BING_WEBMASTER_API_KEY"]);
  if (g.state.status !== "ok" && b.state.status !== "ok") {
    // Vault unreadable: we do not know whether the keys are set — an error, never "not connected".
    const err = g.state.status === "error" ? g.state.error : b.state.status === "error" ? b.state.error : null;
    if (err) return failed("indexing", err);
    const missing = [...(g.state.status === "not_connected" ? g.state.missing : []), ...(b.state.status === "not_connected" ? b.state.missing : [])];
    return { tool: "indexing", status: "not_connected", fetched_at: new Date().toISOString(), cached: false, missing };
  }

  const read = await store.read();
  if (read.error) {
    return failed("indexing", {
      provider: CACHE,
      said_by: "provider",
      step: "read the saved indexed-pages reading and refresh count",
      http_status: null,
      message: read.error,
      hint: `Google and Bing were NOT asked. Google allows ${GOOGLE_DAILY_LIMIT.toLocaleString()} URL inspections per property per day, and without this table we cannot tell how many refreshes have been made. If the table is missing, migration 20261229i_site_performance_bing_clarity.sql has not been applied.`,
    });
  }
  // A reading taken for a different property is not this property's reading.
  const fp = await fingerprint(`${SITE}|${gscSiteOf(s)}|${bingSiteOf(s)}`);
  const mine = read.row && read.row.token_fp === fp ? read.row : null;
  const now = Date.now();
  const attempts = (mine?.attempts ?? []).filter((t) => now - Date.parse(t) < DAY_MS);
  const good = mine?.result && (mine.result.status === "ok" || mine.result.status === "ok_empty") && mine.result.data && mine.fetched_at ? mine.result : null;
  const goodAt = good ? Date.parse(mine!.fetched_at!) : 0;
  const saved = good?.data as IndexingData | undefined;

  const budget = (calls: string[], stale: boolean, readAt: number): IndexingBudget => {
    const spentUntil = calls.length >= DAILY_REFRESHES ? Math.min(...calls.map((t) => Date.parse(t))) + DAY_MS : 0;
    const next = Math.max(readAt + MIN_GAP_MS, spentUntil);
    return {
      refreshes_last_24h: calls.length,
      our_daily_refreshes: DAILY_REFRESHES,
      max_urls_per_refresh: MAX_URLS_PER_REFRESH,
      google_daily_limit: GOOGLE_DAILY_LIMIT,
      google_per_minute_limit: GOOGLE_PER_MINUTE_LIMIT,
      reuse_hours: CACHE_TTL_MS.indexing / 3_600_000,
      min_gap_minutes: MIN_GAP_MS / 60_000,
      next_check_at: next > now ? new Date(next).toISOString() : null,
      stale,
    };
  };
  const serve = (r: ToolResult<IndexingData>, calls: string[], stale: boolean, cached: boolean, readAt: number, patch: Partial<IndexingData> = {}): ToolResult =>
    ({ ...r, cached, data: { ...(r.data as IndexingData), ...patch, budget: budget(calls, stale, readAt) } });

  if (good && saved) {
    const age = now - goodAt;
    // An engine that was refused, or a key that has been added since, is worth asking again sooner.
    // …and so is a reading that ran out of time or budget before reaching every page.
    const trouble =
      saved.google.status === "error" ||
      saved.bing.status === "error" ||
      (saved.google.status === "ok" && saved.calls.google_deferred > 0) ||
      (saved.bing.status === "ok" && (saved.calls.bing_deferred > 0 || (saved.calls.bing_traffic_deferred ?? 0) > 0));
    const connectedSince = (saved.google.status === "not_connected" && g.state.status === "ok") || (saved.bing.status === "not_connected" && b.state.status === "ok");
    const reuse = trouble || connectedSince ? MIN_GAP_MS : CACHE_TTL_MS.indexing;
    if (age < MIN_GAP_MS || (!force && age < reuse)) return serve(good, attempts, false, true, goodAt);
  }

  if (attempts.length >= DAILY_REFRESHES) {
    if (good) return serve(good, attempts, true, true, goodAt);
    const next = new Date(Math.min(...attempts.map((t) => Date.parse(t))) + DAY_MS).toISOString();
    return failed(
      "indexing",
      ours(
        "MFunding site-performance function",
        "check the indexed-pages refresh budget",
        `Google and Bing were not asked. This page has refreshed ${attempts.length} times in the last 24 hours and stops at ${DAILY_REFRESHES}, to stay far below Google's ${GOOGLE_DAILY_LIMIT.toLocaleString()} URL inspections per property per day. It can ask again after ${next}.`,
      ),
    );
  }

  // The page list is our own site — reading it spends nobody's quota, so it is not counted.
  let urls: string[];
  const sitemapAt = new Date().toISOString();
  try {
    urls = await readSitemap();
  } catch (e) {
    const error = toError(SITEMAP_PROVIDER, "read the sitemap", e);
    // Without a page list there is nothing to ask about. Show the last reading (if any) and say why it is old.
    if (good) return serve(good, attempts, true, true, goodAt, { sitemap: { ok: false, error: { ...error, hint: "The sitemap could not be read just now, so Google and Bing were not asked. The pages below are the last list that WAS read; a page added since then is not on it." } } });
    return failed("indexing", error);
  }
  if (urls.length === 0) {
    return {
      tool: "indexing",
      status: "error",
      fetched_at: sitemapAt,
      cached: false,
      error: ours(SITEMAP_PROVIDER, "read the sitemap", `${SITEMAP_URL} was read and lists no pages on ${SITE}, so there was nothing to ask Google or Bing about. A sitemap with no pages is far more likely a broken build than a site with no pages.`),
    };
  }

  // Count the refresh BEFORE making it, so a crash or a timeout still counts.
  const calls = [...attempts, new Date(now).toISOString()];
  const claimed = await store.claim({ token_fp: fp, attempts: calls, result: mine?.result ?? null, fetched_at: mine?.fetched_at ?? null });
  if (claimed) {
    return failed("indexing", {
      provider: CACHE,
      said_by: "provider",
      step: "record the refresh before making it",
      http_status: null,
      message: claimed,
      hint: "Google and Bing were NOT asked, because the refresh could not be counted first.",
    });
  }

  const result = await inspectAll(s, urls, saved?.rows ?? [], sitemapAt);
  // If this save fails the refresh is still counted (above); the reading is just not reused.
  await store.save(result);
  return serve(result, calls, false, false, Date.parse(result.fetched_at));
}
