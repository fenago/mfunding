// site-performance / tools — one reader per site tool.
//
// Every reader answers in exactly one of FOUR states, and the page renders each
// differently. This is the whole point of the file:
//
//   not_connected  a secret this tool needs is not set. `missing` names each one
//                  and where the owner gets it.
//   error          we asked and could not read. `error` carries the HTTP status
//                  and the message, and says WHO said it: `said_by: "provider"`
//                  is the provider's own words, verbatim; `said_by: "us"` is our
//                  own pre-flight or a network failure. Never mixed.
//   ok_empty       connected, read fine, and the provider says there is nothing.
//   ok             connected, with data.
//
// A tool that could not be read NEVER yields a number. There is no default, no
// sample and no fallback value anywhere in this file: a figure exists only if a
// provider returned it in this call (or a cached copy of such a call).
//
// A tool is made of parts (e.g. Search Console = performance + sitemaps). The
// primary part decides the tool's state. Secondary parts fail on their own as a
// `Part` with its own error, so one refused sub-query cannot blank the others
// and cannot be read as a zero.
//
// No Deno.serve here — index.ts owns the HTTP surface, so this module can be
// imported and exercised directly.

export const SITE = "https://mfunding.net";

export type ToolName = "ga4" | "gsc" | "bing" | "indexing" | "posthog" | "clarity" | "sentry" | "lighthouse" | "uptime" | "checks" | "tawk";
export const TOOL_NAMES: ToolName[] = ["ga4", "gsc", "bing", "indexing", "posthog", "clarity", "sentry", "lighthouse", "uptime", "checks", "tawk"];

export type ToolStatus = "ok" | "ok_empty" | "not_connected" | "error";

export interface ProviderError {
  /** Who we were talking to (Google Analytics, Sentry, …) or the MFunding secret store. */
  provider: string;
  /** "provider" = `message` is the provider's own text, verbatim. "us" = our words. */
  said_by: "provider" | "us";
  /** Which call failed. */
  step: string;
  http_status: number | null;
  message: string;
  /** Always OUR words — a suggestion, never presented as the provider's. */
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

/** Where secrets come from. `unreadable` is set when the vault itself could not
 *  be read — then a secret that is absent is UNKNOWN, not "not set". */
export interface Secrets {
  get(name: string): string | undefined;
  unreadable: ProviderError | null;
  /** Every secret value we hold, for scrubbing them out of error text. */
  values(): string[];
}

// ── Which secret comes from where (shown on the page when it is missing) ──────
export const SECRET_HELP: Record<string, string> = {
  GOOGLE_SERVICE_ACCOUNT:
    "Google Cloud console → IAM & Admin → Service accounts → Keys → Add key → JSON (the whole file, \"type\": \"service_account\"). Give the account no project role; add its email as Viewer in GA4 and as a Restricted user in Search Console. Not an OAuth client JSON.",
  GA4_PROPERTY_ID:
    "Google Analytics → Admin → Property details → Property ID (digits only). Not the G- measurement id.",
  GSC_SITE_URL:
    "Search Console property, exactly as Google names it. Optional — defaults to sc-domain:mfunding.net.",
  POSTHOG_API_KEY:
    "PostHog → Settings → Personal API keys → new key (starts phx_), scopes: Query Read, Project Read, Session recording Read. Not the phc_ project token.",
  POSTHOG_PROJECT_ID: "PostHog → Settings → Project → Project ID (a number).",
  POSTHOG_HOST: "Optional — defaults to https://us.posthog.com (EU: https://eu.posthog.com).",
  SENTRY_AUTH_TOKEN:
    "Sentry → Settings → Auth Tokens → new organization token (starts sntry), scopes org:read, project:read, event:read. Not the DSN.",
  SENTRY_ORG: "Sentry organization slug — the word before .sentry.io.",
  SENTRY_PROJECT: "Sentry project slug (or its numeric id) — Settings → Projects.",
  PAGESPEED_API_KEY:
    "Google Cloud console → APIs & Services → Credentials → Create API key (starts AIza), restricted to the PageSpeed Insights API. Optional — without it Google's shared, heavily rate-limited quota is used.",
  UPTIMEROBOT_API_KEY:
    "UptimeRobot → Integrations & API → API → Read-only API key (starts ur). Not the main key, not a monitor key.",
  BING_WEBMASTER_API_KEY:
    "Bing Webmaster Tools → Settings (gear, top right) → API access → API Key → Generate API Key (32 letters and digits). One key per Microsoft account; it reads every site that account has verified.",
  BING_SITE_URL: "The site exactly as Bing Webmaster Tools lists it. Optional — defaults to https://mfunding.net/.",
  CLARITY_API_TOKEN:
    "Microsoft Clarity → the project → Settings → Data Export → Generate new API token (project admins only). A long token in three dot-separated parts. Not the short project id.",
  CLARITY_PROJECT_ID: "Optional — the short project id from the Clarity address bar. Only used to link straight to the dashboard.",
};

// ── Small helpers ─────────────────────────────────────────────────────────────

export class ProviderFailure extends Error {
  constructor(public detail: ProviderError) {
    super(detail.message);
  }
}

const nowIso = () => new Date().toISOString();

function done<T>(tool: ToolName, status: "ok" | "ok_empty", data: T): ToolResult<T> {
  return { tool, status, fetched_at: nowIso(), cached: false, data };
}

export function failed(tool: ToolName, error: ProviderError): ToolResult<never> {
  return { tool, status: "error", fetched_at: nowIso(), cached: false, error };
}

export function ours(provider: string, step: string, message: string, hint?: string): ProviderError {
  return { provider, said_by: "us", step, http_status: null, message, ...(hint ? { hint } : {}) };
}

/** Resolve the secrets a tool needs. Returns the values, or the finished
 *  not_connected / error result. An unreadable vault is an ERROR, never
 *  "not connected": we do not know whether the secret is set. */
export function need(
  tool: ToolName,
  s: Secrets,
  names: string[],
): { ok: true; v: Record<string, string> } | { ok: false; result: ToolResult<never> } {
  const v: Record<string, string> = {};
  const missing: string[] = [];
  for (const n of names) {
    const x = s.get(n);
    if (x) v[n] = x;
    else missing.push(n);
  }
  if (!missing.length) return { ok: true, v };
  if (s.unreadable) {
    return {
      ok: false,
      result: failed(tool, {
        ...s.unreadable,
        hint: `Could not check whether ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} set, so this is not reported as "not connected". ${s.unreadable.hint ?? ""}`.trim(),
      }),
    };
  }
  return {
    ok: false,
    result: {
      tool,
      status: "not_connected",
      fetched_at: nowIso(),
      cached: false,
      missing: missing.map((name) => ({ name, where: SECRET_HELP[name] ?? "" })),
    },
  };
}

function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  return out;
}

/** Pull the provider's own message out of an error body, without rewording it. */
function providerMessage(text: string, max = 800): string {
  const raw = text.trim();
  try {
    const j = JSON.parse(raw);
    const m =
      (typeof j?.error === "object" && j.error && typeof j.error.message === "string" && j.error.message) ||
      (typeof j?.error_description === "string" && j.error_description) ||
      (typeof j?.detail === "string" && j.detail) ||
      (typeof j?.error === "string" && j.error) ||
      (typeof j?.message === "string" && j.message) ||
      "";
    if (m) return m.slice(0, max);
  } catch {
    /* not JSON — the raw body is the message */
  }
  return raw.slice(0, max) || "(empty response body)";
}

interface CallOpts {
  provider: string;
  step: string;
  secrets: Secrets;
  timeoutMs?: number;
  init?: RequestInit;
}

/** One provider call. Resolves with parsed JSON on 2xx; throws ProviderFailure
 *  otherwise, attributed correctly. */
// deno-lint-ignore no-explicit-any
export async function call(url: string, o: CallOpts): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...o.init, signal: AbortSignal.timeout(o.timeoutMs ?? 20000) });
  } catch (e) {
    const name = e instanceof Error ? e.name : "Error";
    const msg = e instanceof Error ? e.message : String(e);
    throw new ProviderFailure(
      ours(o.provider, o.step, scrub(`No response from ${o.provider} (${name}: ${msg}).`, o.secrets.values())),
    );
  }
  const text = await res.text();
  if (!res.ok && !text.trim()) {
    // Nothing was said, so there is nothing to quote: these are our words.
    throw new ProviderFailure({ ...ours(o.provider, o.step, `${o.provider} refused with HTTP ${res.status} and an empty body — it gave no reason.`), http_status: res.status });
  }
  if (!res.ok) {
    throw new ProviderFailure({
      provider: o.provider,
      said_by: "provider",
      step: o.step,
      http_status: res.status,
      // Scrub the WHOLE message, then shorten it: cutting first could leave part of a secret that no longer matches.
      message: scrub(providerMessage(text, Infinity), o.secrets.values()).slice(0, 800),
    });
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new ProviderFailure(
      ours(o.provider, o.step, `${o.provider} answered HTTP ${res.status} but the body was not JSON, so nothing was read.`),
    );
  }
}

async function part<T>(provider: string, step: string, run: () => Promise<T>): Promise<Part<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    if (e instanceof ProviderFailure) return { ok: false, error: e.detail };
    return { ok: false, error: ours(provider, step, e instanceof Error ? e.message : String(e)) };
  }
}

export function toError(provider: string, step: string, e: unknown): ProviderError {
  if (e instanceof ProviderFailure) return e.detail;
  return ours(provider, step, e instanceof Error ? e.message : String(e));
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const num = (x: unknown): number => {
  const n = Number(x);
  if (!Number.isFinite(n)) throw new Error(`expected a number, got ${JSON.stringify(x)}`);
  return n;
};
const pickDays = (p: Record<string, unknown>): 7 | 28 => (Number(p.days) === 7 ? 7 : 28);

// ── Google service-account token (RS256 JWT signed with WebCrypto) ────────────

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const tokenCache = new Map<string, { token: string; until: number }>();

const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlJson = (x: unknown) => b64url(new TextEncoder().encode(JSON.stringify(x)));

export async function googleToken(raw: string, scope: string, secrets: Secrets): Promise<string> {
  const provider = "Google sign-in (service account)";
  let key: { type?: string; client_email?: string; private_key?: string };
  try {
    key = JSON.parse(raw);
  } catch {
    // Deliberately no parser message: it can quote the key back.
    throw new ProviderFailure(ours(provider, "read GOOGLE_SERVICE_ACCOUNT", "GOOGLE_SERVICE_ACCOUNT is not valid JSON. Paste the whole downloaded key file."));
  }
  if (key.type !== "service_account" || !key.client_email || !key.private_key) {
    throw new ProviderFailure(
      ours(provider, "read GOOGLE_SERVICE_ACCOUNT", `GOOGLE_SERVICE_ACCOUNT is JSON but not a service-account key ("type" is ${JSON.stringify(key.type ?? null)}). An OAuth client JSON is the wrong file.`),
    );
  }
  const cacheKey = `${key.client_email}|${scope}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.token;

  let signed: string;
  try {
    const pem = key.private_key.replace(/\\n/g, "\n");
    const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
    const cryptoKey = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson({ iss: key.client_email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
    const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, new TextEncoder().encode(body)));
    signed = `${body}.${b64url(sig)}`;
  } catch {
    throw new ProviderFailure(ours(provider, "sign the request", "The private_key inside GOOGLE_SERVICE_ACCOUNT could not be used to sign (not a PKCS#8 RSA key?)."));
  }
  const out = await call(TOKEN_URL, {
    provider,
    step: "exchange the signed request for an access token",
    secrets,
    timeoutMs: 10000,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signed }),
    },
  });
  if (typeof out.access_token !== "string") {
    throw new ProviderFailure(ours(provider, "exchange the signed request for an access token", "Google answered 200 without an access_token."));
  }
  tokenCache.set(cacheKey, { token: out.access_token, until: Date.now() + (Number(out.expires_in ?? 3600) - 120) * 1000 });
  return out.access_token;
}

// ── GA4 ───────────────────────────────────────────────────────────────────────

export interface Ga4Data {
  property_id: string;
  days: 7 | 28;
  range: { start: string; end: string };
  totals: { visitors: number; new_visitors: number; sessions: number; pageviews: number; engagement_rate: number | null };
  /** generate_lead count; null = not determinable from the events read (see events_truncated). */
  generate_lead: number | null;
  daily: { date: string; visitors: number; sessions: number }[];
  pages: { path: string; views: number; visitors: number }[];
  sources: { source_medium: string; sessions: number; visitors: number }[];
  events: { name: string; count: number }[];
  events_truncated: boolean;
}

interface GaReport {
  rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
}

async function ga4(s: Secrets, p: Record<string, unknown>): Promise<ToolResult<Ga4Data>> {
  const provider = "Google Analytics (GA4 Data API)";
  const n = need("ga4", s, ["GOOGLE_SERVICE_ACCOUNT", "GA4_PROPERTY_ID"]);
  if (!n.ok) return n.result;
  const property = n.v.GA4_PROPERTY_ID.replace(/^properties\//, "");
  if (!/^\d+$/.test(property)) {
    return failed(
      "ga4",
      ours(provider, "read GA4_PROPERTY_ID", /^G-/i.test(property)
        ? "GA4_PROPERTY_ID holds a G- measurement id. This needs the numeric Property ID (GA4 → Admin → Property details)."
        : "GA4_PROPERTY_ID is not a number. It should be the numeric Property ID (GA4 → Admin → Property details)."),
    );
  }
  const days = pickDays(p);
  try {
    const token = await googleToken(n.v.GOOGLE_SERVICE_ACCOUNT, "https://www.googleapis.com/auth/analytics.readonly", s);
    // Explicit dates (GA4 reads them in the property's own time zone), so the
    // window we ask for and the days we label are the same list. "Today" is
    // taken in New York time, where the business and the GA4 property live.
    const todayNy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    const dayList = Array.from({ length: days }, (_, i) => ymd(new Date(Date.parse(`${todayNy}T12:00:00Z`) - (days - 1 - i) * 864e5)));
    const dateRanges = [{ startDate: dayList[0], endDate: dayList[days - 1] }];
    const top = (dimension: string, metrics: string[], limit: number) => ({
      dateRanges,
      dimensions: [{ name: dimension }],
      metrics: metrics.map((name) => ({ name })),
      orderBys: [{ metric: { metricName: metrics[0] }, desc: true }],
      limit,
    });
    const EVENT_LIMIT = 50;
    const out = await call(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:batchRunReports`, {
      provider,
      step: "batchRunReports",
      secrets: s,
      init: {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [
            { dateRanges, metrics: ["activeUsers", "newUsers", "sessions", "screenPageViews", "engagementRate"].map((name) => ({ name })) },
            { dateRanges, dimensions: [{ name: "date" }], metrics: [{ name: "activeUsers" }, { name: "sessions" }], limit: 60 },
            top("pagePath", ["screenPageViews", "activeUsers"], 15),
            top("sessionSourceMedium", ["sessions", "activeUsers"], 15),
            top("eventName", ["eventCount"], EVENT_LIMIT),
          ],
        }),
      },
    });
    const reports = out.reports as GaReport[] | undefined;
    if (!Array.isArray(reports) || reports.length !== 5) {
      return failed("ga4", ours(provider, "batchRunReports", `Google answered 200 but with ${Array.isArray(reports) ? reports.length : "no"} reports where 5 were asked for, so nothing was read.`));
    }
    const rows = (i: number) => reports[i].rows ?? [];
    const dim = (r: NonNullable<GaReport["rows"]>[number], i = 0) => r.dimensionValues?.[i]?.value ?? "";
    const met = (r: NonNullable<GaReport["rows"]>[number], i = 0) => num(r.metricValues?.[i]?.value);

    // GA4 returns NO row for a totals report over an empty range — that is a
    // genuine zero from a call that succeeded, not a read failure.
    const t = rows(0)[0];
    const totals = t
      ? { visitors: met(t, 0), new_visitors: met(t, 1), sessions: met(t, 2), pageviews: met(t, 3), engagement_rate: met(t, 4) }
      : { visitors: 0, new_visitors: 0, sessions: 0, pageviews: 0, engagement_rate: null };

    const byDay = new Map(rows(1).map((r) => [dim(r), { visitors: met(r, 0), sessions: met(r, 1) }]));
    const daily = dayList.map((d) => {
      const x = byDay.get(d.replace(/-/g, ""));
      return { date: d, visitors: x?.visitors ?? 0, sessions: x?.sessions ?? 0 };
    });
    const events = rows(4).map((r) => ({ name: dim(r), count: met(r) }));
    const events_truncated = events.length >= EVENT_LIMIT;
    const lead = events.find((e) => e.name === "generate_lead");
    const data: Ga4Data = {
      property_id: property,
      days,
      range: { start: daily[0].date, end: daily[daily.length - 1].date },
      totals,
      generate_lead: lead ? lead.count : events_truncated ? null : 0,
      daily,
      pages: rows(2).map((r) => ({ path: dim(r), views: met(r, 0), visitors: met(r, 1) })),
      sources: rows(3).map((r) => ({ source_medium: dim(r), sessions: met(r, 0), visitors: met(r, 1) })),
      events,
      events_truncated,
    };
    const empty = totals.sessions === 0 && totals.pageviews === 0 && events.length === 0;
    return done("ga4", empty ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("ga4", toError(provider, "batchRunReports", e));
  }
}

// ── Search Console ────────────────────────────────────────────────────────────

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
  /** URLs Google reports as submitted in this sitemap, summed over content types. null = Google gave no contents. */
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

async function gsc(s: Secrets, p: Record<string, unknown>): Promise<ToolResult<GscData>> {
  const provider = "Google Search Console API";
  const n = need("gsc", s, ["GOOGLE_SERVICE_ACCOUNT"]);
  if (!n.ok) return n.result;
  const site = s.get("GSC_SITE_URL") ?? "sc-domain:mfunding.net";
  const days = pickDays(p);
  // Search Console runs about two days behind, so the window ends two days ago.
  const end = new Date(Date.now() - 2 * 864e5);
  const start = new Date(end.getTime() - (days - 1) * 864e5);
  const base = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}`;
  try {
    const token = await googleToken(n.v.GOOGLE_SERVICE_ACCOUNT, "https://www.googleapis.com/auth/webmasters.readonly", s);
    const auth = { Authorization: `Bearer ${token}` };
    interface Row { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }
    const ask = async (dimensions: string[], rowLimit: number): Promise<Row[]> => {
      const out = await call(`${base}/searchAnalytics/query`, {
        provider,
        step: `searchAnalytics.query by ${dimensions.join(", ")}`,
        secrets: s,
        init: {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ startDate: ymd(start), endDate: ymd(end), dimensions, rowLimit }),
        },
      });
      return (out.rows ?? []) as Row[];
    };
    const toRow = (r: Row): GscRow => ({ key: r.keys?.[0] ?? "", clicks: num(r.clicks), impressions: num(r.impressions), ctr: num(r.ctr), position: num(r.position) });

    // Primary part: the daily series. If this is refused the tool is in error.
    let dailyRows: Row[];
    try {
      dailyRows = await ask(["date"], days + 5);
    } catch (first) {
      // A service account that was made an owner still gets 403 until it adds the
      // property to its OWN Search Console list (sites.add, as itself). That is the
      // only write this reader makes, it runs only after a 403, and if it does not
      // help the ORIGINAL refusal is what gets reported.
      if (!(first instanceof ProviderFailure) || first.detail.http_status !== 403) throw first;
      try {
        const writeToken = await googleToken(n.v.GOOGLE_SERVICE_ACCOUNT, "https://www.googleapis.com/auth/webmasters", s);
        await call(base, { provider, step: "sites.add (register the property for the service account)", secrets: s, init: { method: "PUT", headers: { Authorization: `Bearer ${writeToken}` } } });
        dailyRows = await ask(["date"], days + 5);
      } catch {
        throw first;
      }
    }
    const [queries, pages, sitemaps] = await Promise.all([
      part(provider, "searchAnalytics.query by query", async () => (await ask(["query"], 25)).map(toRow)),
      part(provider, "searchAnalytics.query by page", async () => (await ask(["page"], 25)).map(toRow)),
      part(provider, "sitemaps.list", async () => {
        const out = await call(`${base}/sitemaps`, { provider, step: "sitemaps.list", secrets: s, init: { headers: auth } });
        interface Sm { path?: string; lastSubmitted?: string; lastDownloaded?: string; isPending?: boolean; isSitemapsIndex?: boolean; errors?: string | number; warnings?: string | number; contents?: { submitted?: string | number }[] }
        return ((out.sitemap ?? []) as Sm[]).map((m): GscSitemap => ({
          path: m.path ?? "",
          last_submitted: m.lastSubmitted ?? null,
          last_downloaded: m.lastDownloaded ?? null,
          is_pending: !!m.isPending,
          is_index: !!m.isSitemapsIndex,
          errors: num(m.errors ?? 0),
          warnings: num(m.warnings ?? 0),
          discovered: Array.isArray(m.contents) && m.contents.length ? m.contents.reduce((a, c) => a + num(c.submitted ?? 0), 0) : null,
        }));
      }),
    ]);
    const byDay = new Map(dailyRows.map((r) => [r.keys?.[0] ?? "", r]));
    const clicks = dailyRows.reduce((a, r) => a + num(r.clicks), 0);
    const impressions = dailyRows.reduce((a, r) => a + num(r.impressions), 0);
    const data: GscData = {
      site,
      days,
      range: { start: ymd(start), end: ymd(end) },
      totals: {
        clicks,
        impressions,
        ctr: impressions ? clicks / impressions : null,
        position: impressions ? dailyRows.reduce((a, r) => a + num(r.position) * num(r.impressions), 0) / impressions : null,
      },
      daily: Array.from({ length: days }, (_, i) => {
        const d = ymd(new Date(start.getTime() + i * 864e5));
        const x = byDay.get(d);
        return { date: d, clicks: x ? num(x.clicks) : 0, impressions: x ? num(x.impressions) : 0 };
      }),
      queries,
      pages,
      sitemaps,
    };
    return done("gsc", dailyRows.length === 0 ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("gsc", toError(provider, "searchAnalytics.query", e));
  }
}

// ── PostHog ───────────────────────────────────────────────────────────────────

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

async function posthog(s: Secrets, p: Record<string, unknown>): Promise<ToolResult<PosthogData>> {
  const provider = "PostHog API";
  const n = need("posthog", s, ["POSTHOG_API_KEY", "POSTHOG_PROJECT_ID"]);
  if (!n.ok) return n.result;
  const key = n.v.POSTHOG_API_KEY;
  if (/^phc_/.test(key)) {
    return failed("posthog", ours(provider, "read POSTHOG_API_KEY", "POSTHOG_API_KEY starts with phc_ — that is the public project token the website uses. Reading reports needs a personal API key (starts phx_)."));
  }
  const project = n.v.POSTHOG_PROJECT_ID;
  if (!/^\d+$/.test(project)) {
    return failed("posthog", ours(provider, "read POSTHOG_PROJECT_ID", "POSTHOG_PROJECT_ID is not a number. It is the Project ID shown in PostHog → Settings → Project."));
  }
  // The private API lives on the app host; the ingestion host (us.i.posthog.com) does not serve it.
  const host = (s.get("POSTHOG_HOST") ?? "https://us.posthog.com").replace(/\/+$/, "").replace(/^(https:\/\/(?:us|eu))\.i\.posthog\.com$/, "$1.posthog.com");
  const days = pickDays(p);
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const since = `timestamp >= now() - interval ${days} day`;
  const hogql = async (name: string, query: string): Promise<unknown[][]> => {
    const out = await call(`${host}/api/projects/${project}/query/`, {
      provider,
      step: `query: ${name}`,
      secrets: s,
      timeoutMs: 30000,
      init: { method: "POST", headers, body: JSON.stringify({ name: `site-performance ${name}`, query: { kind: "HogQLQuery", query } }) },
    });
    if (!Array.isArray(out.results)) {
      throw new ProviderFailure(ours(provider, `query: ${name}`, "PostHog answered 200 without a results array, so nothing was read."));
    }
    return out.results as unknown[][];
  };
  try {
    const totalRows = await hogql("totals", `select count() as pageviews, count(distinct person_id) as visitors from events where event = '$pageview' and ${since}`);
    if (!totalRows[0]) return failed("posthog", ours(provider, "query: totals", "PostHog answered 200 with no row for an aggregate query, so nothing was read."));
    const totals = { pageviews: num(totalRows[0][0]), visitors: num(totalRows[0][1]) };
    const [daily, pages, replays] = await Promise.all([
      part(provider, "query: daily", async () => {
        const rows = await hogql("daily", `select toString(toDate(timestamp)) as day, count() as pageviews, count(distinct person_id) as visitors from events where event = '$pageview' and ${since} group by day order by day limit 100`);
        const byDay = new Map(rows.map((r) => [String(r[0]), { pageviews: num(r[1]), visitors: num(r[2]) }]));
        return Array.from({ length: days }, (_, i) => {
          const d = ymd(new Date(Date.now() - (days - 1 - i) * 864e5));
          return { date: d, pageviews: byDay.get(d)?.pageviews ?? 0, visitors: byDay.get(d)?.visitors ?? 0 };
        });
      }),
      part(provider, "query: top pages", async () =>
        (await hogql("top pages", `select properties.$pathname as page, count() as pageviews, count(distinct person_id) as visitors from events where event = '$pageview' and ${since} group by page order by pageviews desc limit 15`)).map((r) => ({
          path: String(r[0] ?? ""),
          pageviews: num(r[1]),
          visitors: num(r[2]),
        }))),
      part(provider, "session_recordings.list", async () => {
        const out = await call(`${host}/api/projects/${project}/session_recordings/?limit=10`, { provider, step: "session_recordings.list", secrets: s, init: { headers } });
        if (!Array.isArray(out.results)) throw new ProviderFailure(ours(provider, "session_recordings.list", "PostHog answered 200 without a results array, so nothing was read."));
        // Deliberately drops the person/email fields PostHog returns — this page lists replays, it does not copy visitor identity.
        interface Rec { id?: string; start_time?: string; recording_duration?: number; start_url?: string; click_count?: number }
        return (out.results as Rec[]).filter((r) => typeof r.id === "string").map((r) => ({
          id: r.id as string,
          start_time: r.start_time ?? null,
          duration_seconds: typeof r.recording_duration === "number" ? r.recording_duration : null,
          start_url: r.start_url ?? null,
          clicks: typeof r.click_count === "number" ? r.click_count : null,
          url: `${host}/project/${project}/replay/${r.id}`,
        }));
      }),
    ]);
    const data: PosthogData = { host, project_id: project, days, totals, daily, pages, replays, replays_url: `${host}/project/${project}/replay/home` };
    const noReplays = replays.ok && replays.value.length === 0;
    return done("posthog", totals.pageviews === 0 && noReplays ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("posthog", toError(provider, "query", e));
  }
}

// ── Sentry ────────────────────────────────────────────────────────────────────

export interface SentryData {
  org: string;
  project: string;
  issues: { id: string; title: string; culprit: string; count: number; users: number; first_seen: string | null; last_seen: string | null; level: string | null; url: string }[];
  issues_truncated: boolean;
  events_24h: Part<number>;
  events_7d: Part<number>;
  issues_url: string;
}

const hideEmails = (t: string) => t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]");

async function sentry(s: Secrets): Promise<ToolResult<SentryData>> {
  const provider = "Sentry API";
  const n = need("sentry", s, ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"]);
  if (!n.ok) return n.result;
  const token = n.v.SENTRY_AUTH_TOKEN;
  if (/^https?:\/\//i.test(token)) {
    return failed("sentry", ours(provider, "read SENTRY_AUTH_TOKEN", "SENTRY_AUTH_TOKEN holds a web address — that is the public DSN the website uses. Reading issues needs an auth token (starts sntry)."));
  }
  const org = n.v.SENTRY_ORG;
  const project = n.v.SENTRY_PROJECT;
  if (!/^[\w.-]+$/.test(org) || !/^[\w.-]+$/.test(project)) {
    return failed("sentry", ours(provider, "read SENTRY_ORG / SENTRY_PROJECT", "SENTRY_ORG and SENTRY_PROJECT must be slugs (letters, digits, dashes), not URLs."));
  }
  const base = "https://sentry.io/api/0";
  const headers = { Authorization: `Bearer ${token}` };
  try {
    // The organization endpoints filter by NUMERIC project id; resolve a slug once.
    let projectId = project;
    if (!/^\d+$/.test(project)) {
      const info = await call(`${base}/projects/${org}/${project}/`, { provider, step: "look up the project", secrets: s, init: { headers } });
      if (!info?.id) return failed("sentry", ours(provider, "look up the project", "Sentry answered 200 without a project id, so nothing was read."));
      projectId = String(info.id);
    }
    const LIMIT = 25;
    const issuesOut = await call(`${base}/organizations/${org}/issues/?${new URLSearchParams({ project: projectId, query: "is:unresolved", sort: "freq", statsPeriod: "14d", limit: String(LIMIT) })}`, {
      provider,
      step: "list unresolved issues",
      secrets: s,
      init: { headers },
    });
    if (!Array.isArray(issuesOut)) return failed("sentry", ours(provider, "list unresolved issues", "Sentry answered 200 with something that is not a list of issues, so nothing was read."));
    interface Issue { id: string; title?: string; culprit?: string; count?: string | number; userCount?: number; firstSeen?: string; lastSeen?: string; level?: string; permalink?: string }
    const events = (period: string, interval: string) =>
      part(provider, `stats_v2 (${period})`, async () => {
        const out = await call(`${base}/organizations/${org}/stats_v2/?${new URLSearchParams({ project: projectId, statsPeriod: period, interval, field: "sum(quantity)", category: "error", outcome: "accepted", groupBy: "outcome" })}`, {
          provider,
          step: `stats_v2 (${period})`,
          secrets: s,
          init: { headers },
        });
        if (!Array.isArray(out.groups)) throw new ProviderFailure(ours(provider, `stats_v2 (${period})`, "Sentry answered 200 without a groups array, so nothing was read."));
        return (out.groups as { totals?: Record<string, number> }[]).reduce((a, g) => a + num(g.totals?.["sum(quantity)"] ?? 0), 0);
      });
    const [events_24h, events_7d] = await Promise.all([events("24h", "1h"), events("7d", "1d")]);
    const issues = (issuesOut as Issue[]).map((x) => ({
      id: String(x.id),
      title: hideEmails(x.title ?? ""),
      culprit: hideEmails(x.culprit ?? ""),
      count: num(x.count ?? 0),
      users: num(x.userCount ?? 0),
      first_seen: x.firstSeen ?? null,
      last_seen: x.lastSeen ?? null,
      level: x.level ?? null,
      url: x.permalink ?? `https://${org}.sentry.io/issues/${x.id}/`,
    }));
    const data: SentryData = { org, project, issues, issues_truncated: issues.length >= LIMIT, events_24h, events_7d, issues_url: `https://${org}.sentry.io/issues/?project=${projectId}&query=is%3Aunresolved` };
    const noEvents = events_7d.ok && events_7d.value === 0;
    return done("sentry", issues.length === 0 && noEvents ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("sentry", toError(provider, "list unresolved issues", e));
  }
}

// ── Bing Webmaster Tools ──────────────────────────────────────────────────────
//
// Microsoft's JSON protocol: GET https://ssl.bing.com/webmaster/api.svc/json/<Method>?siteUrl=…&apikey=…
// A good answer is { "d": [ … ] }; dates arrive as "/Date(1316156400000-0700)/";
// a refusal is HTTP 400 with { "ErrorCode": n, "Message": "…" }.
// (learn.microsoft.com/bingwebmaster/getting-started and the IWebmasterApi method pages.)
//
// THE KEY TRAVELS IN THE QUERY STRING. So the URL is never put in a step name,
// and every failure message is scrubbed twice: by `call()` (known secret values)
// and by `noBingKey()` below (anything that follows "apikey=").

export interface BingRow {
  key: string;
  clicks: number;
  impressions: number;
  /** Impression-weighted mean of Bing's AvgImpressionPosition; null = no impressions to weight by. */
  position: number | null;
}
export interface BingRowSet {
  /** Summed per query / page over the rows Bing dated inside the window. */
  rows: BingRow[];
  /** How many rows Bing returned in all (every date). */
  returned: number;
  /** Oldest / newest date among the rows that were summed. null = none fell in the window. */
  rows_from: string | null;
  rows_to: string | null;
  /** Newest date among ALL rows Bing returned. null = Bing returned no rows. */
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
  /** The window ends on the newest day Bing has reported (or yesterday, UTC, when it has reported none). */
  range: { start: string; end: string };
  newest_day: string | null;
  totals: { clicks: number; impressions: number; ctr: number | null };
  daily: { date: string; clicks: number; impressions: number }[];
  queries: Part<BingRowSet>;
  pages: Part<BingRowSet>;
  crawl: Part<BingCrawlDay[]>;
  feeds: Part<BingFeed[]>;
  dashboard_url: string;
}

export const BING_API = "https://ssl.bing.com/webmaster/api.svc/json";

export const noBingKey = (text: string, key: string): string => text.split(key).join("[redacted]").replace(/apikey=[^&\s"')]+/gi, "apikey=[redacted]");

/** "/Date(1316156400000-0700)/" → the calendar day in the offset Bing sent, plus the instant. */
export function bingDate(x: unknown): { day: string; iso: string; ms: number } {
  const m = typeof x === "string" ? x.match(/^\/Date\((-?\d+)([+-]\d{4})?\)\/$/) : null;
  if (!m) throw new Error(`expected a /Date(ms)/ value, got ${JSON.stringify(x)}`);
  const ms = Number(m[1]);
  const off = m[2] ? (m[2][0] === "-" ? -1 : 1) * (Number(m[2].slice(1, 3)) * 60 + Number(m[2].slice(3))) : 0;
  return { day: ymd(new Date(ms + off * 60_000)), iso: new Date(ms).toISOString(), ms };
}

async function bing(s: Secrets, p: Record<string, unknown>): Promise<ToolResult<BingData>> {
  const provider = "Bing Webmaster API";
  const n = need("bing", s, ["BING_WEBMASTER_API_KEY"]);
  if (!n.ok) return n.result;
  const key = n.v.BING_WEBMASTER_API_KEY;
  if (/\s/.test(key) || /^https?:/i.test(key)) {
    return failed("bing", ours(provider, "read BING_WEBMASTER_API_KEY", "BING_WEBMASTER_API_KEY holds a web address or contains spaces. It should be the API key alone (Bing Webmaster Tools → Settings → API access). Nothing was sent to Bing."));
  }
  const site = s.get("BING_SITE_URL") ?? `${SITE}/`;
  const days = pickDays(p);

  const ask = async (method: string): Promise<Record<string, unknown>[]> => {
    // deno-lint-ignore no-explicit-any
    let out: any;
    try {
      out = await call(`${BING_API}/${method}?${new URLSearchParams({ siteUrl: site, apikey: key })}`, { provider, step: method, secrets: s, timeoutMs: 30000 });
    } catch (e) {
      if (e instanceof ProviderFailure) e.detail.message = noBingKey(e.detail.message, key);
      throw e;
    }
    if (!Array.isArray(out?.d)) throw new ProviderFailure(ours(provider, method, 'Bing answered 200 without a "d" list, so nothing was read.'));
    return out.d as Record<string, unknown>[];
  };

  try {
    // Primary part: the daily clicks / impressions series. If this is refused the tool is in error.
    const traffic = (await ask("GetRankAndTrafficStats")).map((r) => ({ day: bingDate(r.Date).day, clicks: num(r.Clicks), impressions: num(r.Impressions) }));
    const newest_day = traffic.length ? traffic.map((r) => r.day).sort().at(-1)! : null;
    const end = newest_day ?? ymd(new Date(Date.now() - 864e5));
    const endMs = Date.parse(`${end}T00:00:00Z`);
    const start = ymd(new Date(endMs - (days - 1) * 864e5));
    const inWindow = (day: string) => day >= start && day <= end;

    const rowSet = (method: string) =>
      part(provider, method, async (): Promise<BingRowSet> => {
        // GetPageStats answers in the same QueryStats shape; the page URL is in "Query".
        const all = (await ask(method)).map((r) => ({
          day: bingDate(r.Date).day,
          key: String(r.Query ?? ""),
          clicks: num(r.Clicks),
          impressions: num(r.Impressions),
          position: num(r.AvgImpressionPosition),
        }));
        const used = all.filter((r) => inWindow(r.day));
        const by = new Map<string, { clicks: number; impressions: number; weighted: number }>();
        for (const r of used) {
          const x = by.get(r.key) ?? { clicks: 0, impressions: 0, weighted: 0 };
          x.clicks += r.clicks;
          x.impressions += r.impressions;
          x.weighted += r.position * r.impressions;
          by.set(r.key, x);
        }
        const dates = used.map((r) => r.day).sort();
        return {
          rows: [...by.entries()]
            .map(([k, x]): BingRow => ({ key: k, clicks: x.clicks, impressions: x.impressions, position: x.impressions ? x.weighted / x.impressions : null }))
            .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
            .slice(0, 25),
          returned: all.length,
          rows_from: dates[0] ?? null,
          rows_to: dates.at(-1) ?? null,
          newest_row: all.length ? all.map((r) => r.day).sort().at(-1)! : null,
        };
      });

    const [queries, pages, crawl, feeds] = await Promise.all([
      rowSet("GetQueryStats"),
      rowSet("GetPageStats"),
      part(provider, "GetCrawlStats", async () =>
        (await ask("GetCrawlStats"))
          .map((r): BingCrawlDay => ({
            date: bingDate(r.Date).day,
            crawled_pages: num(r.CrawledPages),
            crawl_errors: num(r.CrawlErrors),
            in_index: num(r.InIndex),
            in_links: num(r.InLinks),
            code_2xx: num(r.Code2xx),
            code_301: num(r.Code301),
            code_302: num(r.Code302),
            code_4xx: num(r.Code4xx),
            code_5xx: num(r.Code5xx),
            blocked_by_robots: num(r.BlockedByRobotsTxt),
            other_codes: num(r.AllOtherCodes),
            contains_malware: num(r.ContainsMalware),
          }))
          .sort((a, b) => (a.date < b.date ? 1 : -1))
          // Bing sends up to six months; the newest `days` rows are what the tab shows.
          .slice(0, days)),
      part(provider, "GetFeeds", async () => {
        // .NET's "no date" (year 0001) is not a date — report it as absent.
        const when = (x: unknown): string | null => {
          if (x === null || x === undefined) return null;
          const d = bingDate(x);
          return d.ms < 0 ? null : d.iso;
        };
        return (await ask("GetFeeds")).map((r): BingFeed => ({
          url: String(r.Url ?? ""),
          type: String(r.Type ?? ""),
          status: String(r.Status ?? ""),
          submitted: when(r.Submitted),
          last_crawled: when(r.LastCrawled),
          url_count: typeof r.UrlCount === "number" ? r.UrlCount : null,
        }));
      }),
    ]);

    const byDay = new Map<string, { clicks: number; impressions: number }>();
    for (const r of traffic) {
      const x = byDay.get(r.day) ?? { clicks: 0, impressions: 0 };
      x.clicks += r.clicks;
      x.impressions += r.impressions;
      byDay.set(r.day, x);
    }
    const daily = Array.from({ length: days }, (_, i) => {
      const d = ymd(new Date(endMs - (days - 1 - i) * 864e5));
      return { date: d, clicks: byDay.get(d)?.clicks ?? 0, impressions: byDay.get(d)?.impressions ?? 0 };
    });
    const clicks = daily.reduce((a, r) => a + r.clicks, 0);
    const impressions = daily.reduce((a, r) => a + r.impressions, 0);
    const data: BingData = {
      site,
      days,
      range: { start, end },
      newest_day,
      totals: { clicks, impressions, ctr: impressions ? clicks / impressions : null },
      daily,
      queries,
      pages,
      crawl,
      feeds,
      dashboard_url: `https://www.bing.com/webmasters/home?siteUrl=${encodeURIComponent(site)}`,
    };
    return done("bing", traffic.length === 0 ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("bing", toError(provider, "GetRankAndTrafficStats", e));
  }
}

// ── Microsoft Clarity (Data Export API) ───────────────────────────────────────
//
// GET https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1|2|3
// with "Authorization: Bearer <token>". Microsoft's stated limits
// (learn.microsoft.com/clarity/setup-and-installation/clarity-data-export-api):
//   • 10 requests per project per DAY          • only the last 1–3 days
//   • at most 3 dimensions                     • 1,000 rows, no paging
// So this reader makes exactly ONE call, always for the full 3 days, with no
// dimension (project-wide figures). index.ts keeps the answer in the database
// for CACHE_TTL_MS.clarity and counts every call, so neither a cold start nor
// "Refresh" can spend the day's allowance — see clarityGuarded() there.
//
// Microsoft documents the response as a list of { metricName, information: [rows] }
// and shows one metric ("Traffic") in full. Only Traffic is read into named
// fields. Every other metric is passed through as Clarity sent it — its own
// field names, nothing renamed, nothing computed.

export const CLARITY_DAYS = 3;
export const CLARITY_PROVIDER_DAILY_LIMIT = 10;

export type ClarityCell = string | number | boolean | null;
export interface ClarityMetric {
  /** Clarity's own metricName. */
  name: string;
  /** Clarity's own rows and field names. */
  rows: Record<string, ClarityCell>[];
  /** true = more rows came back than are kept here (first 50). */
  truncated: boolean;
}
export interface ClarityQuota {
  /** Calls this page made to Clarity in the last 24 hours (with the current token). */
  calls_last_24h: number;
  /** This page stops itself here, below Microsoft's limit. */
  our_daily_budget: number;
  provider_daily_limit: number;
  /** A good reading is reused for this long. */
  reuse_hours: number;
  /** When a fresh reading may next be taken. null = now. */
  next_fresh_at: string | null;
  /** true = the reuse time has passed but the day's budget is spent, so this older reading is shown. */
  stale: boolean;
}
export interface ClarityData {
  days: number;
  /** From Clarity's "Traffic" metric. null = Clarity sent no single Traffic row; see `metrics`. */
  traffic: null | { sessions: number | null; bot_sessions: number | null; users: number | null; pages_per_session: number | null };
  metrics: ClarityMetric[];
  dashboard_url: string;
  /** Filled in by index.ts, which owns the call budget. */
  quota: ClarityQuota | null;
}

const CLARITY_ROW_LIMIT = 50;

async function clarity(s: Secrets): Promise<ToolResult<ClarityData>> {
  const provider = "Microsoft Clarity Data Export API";
  const n = need("clarity", s, ["CLARITY_API_TOKEN"]);
  if (!n.ok) return n.result;
  const token = n.v.CLARITY_API_TOKEN;
  // Microsoft says the token is a JWT (three dot-separated parts). The short
  // project id pasted here by mistake would only burn one of the day's 10 calls.
  if (/\s/.test(token) || !token.includes(".")) {
    return failed("clarity", ours(provider, "read CLARITY_API_TOKEN", "CLARITY_API_TOKEN is not a Data Export token (those are long, in three dot-separated parts). The short project id is the wrong value. Nothing was sent to Clarity."));
  }
  const projectId = s.get("CLARITY_PROJECT_ID");
  const step = `project-live-insights (last ${CLARITY_DAYS} days)`;
  try {
    const out = await call(`https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=${CLARITY_DAYS}`, {
      provider,
      step,
      secrets: s,
      timeoutMs: 30000,
      init: { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } },
    });
    if (!Array.isArray(out)) return failed("clarity", ours(provider, step, "Clarity answered 200 with something that is not a list of metrics, so nothing was read."));
    const cell = (v: unknown): ClarityCell | undefined =>
      v === null || typeof v === "number" || typeof v === "boolean" ? v : typeof v === "string" ? hideEmails(v).slice(0, 300) : undefined;
    const metrics: ClarityMetric[] = [];
    for (const m of out as { metricName?: unknown; information?: unknown }[]) {
      if (typeof m?.metricName !== "string") continue;
      const info = Array.isArray(m.information) ? (m.information as unknown[]) : [];
      const rows = info.slice(0, CLARITY_ROW_LIMIT).map((r) => {
        const o: Record<string, ClarityCell> = {};
        if (r && typeof r === "object") {
          for (const [k, v] of Object.entries(r as Record<string, unknown>)) {
            const c = cell(v);
            if (c !== undefined) o[k] = c;
          }
        }
        return o;
      });
      metrics.push({ name: m.metricName, rows, truncated: info.length > CLARITY_ROW_LIMIT });
    }
    if (out.length > 0 && metrics.length === 0) {
      return failed("clarity", ours(provider, step, `Clarity answered 200 with ${out.length} items, none of which has a metricName, so nothing was read.`));
    }
    // A figure Clarity did not send (or sent as something that is not a number) is null, never 0.
    const figure = (v: ClarityCell | undefined): number | null => {
      if (typeof v === "number") return Number.isFinite(v) ? v : null;
      if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
      return null;
    };
    const t = metrics.find((m) => m.name === "Traffic");
    const row = t && t.rows.length === 1 ? t.rows[0] : null;
    const traffic = row
      ? {
          sessions: figure(row.totalSessionCount),
          bot_sessions: figure(row.totalBotSessionCount),
          // "distantUserCount" is Clarity's own spelling.
          users: figure(row.distantUserCount),
          pages_per_session: figure(row.PagesPerSessionPercentage),
        }
      : null;
    const data: ClarityData = {
      days: CLARITY_DAYS,
      traffic,
      metrics: traffic ? metrics.filter((m) => m.name !== "Traffic") : metrics,
      dashboard_url: projectId && /^[a-z0-9]+$/i.test(projectId) ? `https://clarity.microsoft.com/projects/view/${projectId}/dashboard` : "https://clarity.microsoft.com/",
      quota: null,
    };
    const noRows = metrics.every((m) => m.rows.length === 0);
    return done("clarity", noRows || traffic?.sessions === 0 ? "ok_empty" : "ok", data);
  } catch (e) {
    const err = toError(provider, step, e);
    // Clarity's refusals usually carry no text. Microsoft's documentation gives these meanings.
    const documented: Record<number, string> = {
      400: "invalid request parameters",
      401: "missing, invalid, or expired token",
      403: "token not authorized for operation",
      429: `exceeded daily limit (${CLARITY_PROVIDER_DAILY_LIMIT} requests per project per day)`,
    };
    if (err.http_status !== null && documented[err.http_status]) {
      err.hint = `Microsoft's documentation lists HTTP ${err.http_status} from this API as: ${documented[err.http_status]}.`;
    }
    return failed("clarity", err);
  }
}

// ── Lighthouse / PageSpeed Insights ───────────────────────────────────────────

export const LIGHTHOUSE_PAGES: Record<string, string> = { home: "/", apply: "/apply" };

export interface FieldMetric {
  percentile: number;
  category: string;
}
export interface LighthouseData {
  page: string;
  url: string;
  strategy: "mobile" | "desktop";
  used_api_key: boolean;
  analysed_at: string | null;
  lighthouse_version: string | null;
  /** LAB — one simulated load in Google's data centre. 0-100, null = Lighthouse gave no score. */
  lab: {
    scores: { performance: number | null; accessibility: number | null; best_practices: number | null; seo: number | null };
    lcp_ms: number | null;
    cls: number | null;
    tbt_ms: number | null;
    fcp_ms: number | null;
    speed_index_ms: number | null;
  };
  /** FIELD — real Chrome users over the last 28 days (CrUX). null = Google returned no real-user data. */
  field: null | {
    scope: "this page" | "whole site (origin)";
    overall: string | null;
    lcp_ms: FieldMetric | null;
    inp_ms: FieldMetric | null;
    cls: FieldMetric | null;
  };
}

async function lighthouse(s: Secrets, p: Record<string, unknown>): Promise<ToolResult<LighthouseData>> {
  const provider = "Google PageSpeed Insights API";
  const page = String(p.page ?? "home");
  const path = LIGHTHOUSE_PAGES[page];
  if (!path) return failed("lighthouse", ours(provider, "pick the page", `Unknown page "${page}". This runs only on: ${Object.keys(LIGHTHOUSE_PAGES).join(", ")}.`));
  const strategy = p.strategy === "desktop" ? "desktop" : "mobile";
  const key = s.get("PAGESPEED_API_KEY");
  // The key is optional (Google serves keyless requests from a shared quota), so a
  // missing key is not "not connected". But if the vault could not be read we do
  // not know whether a key exists — say so on a refusal instead of guessing.
  const url = `${SITE}${path}`;
  const q = new URLSearchParams({ url, strategy });
  for (const c of ["performance", "accessibility", "best-practices", "seo"]) q.append("category", c);
  if (key) q.set("key", key);
  try {
    // One URL + one strategy per call: a run takes 20-40 s and the gateway cuts off at 150 s.
    const out = await call(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { provider, step: `runPagespeed ${path} (${strategy})`, secrets: s, timeoutMs: 120000 });
    const l = out.lighthouseResult;
    if (!l?.categories) return failed("lighthouse", ours(provider, `runPagespeed ${path} (${strategy})`, "Google answered 200 without a lighthouseResult, so no score was read."));
    if (l.runtimeError?.message) {
      return failed("lighthouse", { provider: "Lighthouse (via PageSpeed Insights)", said_by: "provider", step: `runPagespeed ${path} (${strategy})`, http_status: 200, message: String(l.runtimeError.message).slice(0, 800) });
    }
    const score = (id: string): number | null => (typeof l.categories[id]?.score === "number" ? Math.round(l.categories[id].score * 100) : null);
    const audit = (id: string): number | null => (typeof l.audits?.[id]?.numericValue === "number" ? l.audits[id].numericValue : null);
    const pageField = out.loadingExperience?.metrics ? out.loadingExperience : null;
    const usePage = pageField && !out.loadingExperience.origin_fallback;
    const f = usePage ? pageField : out.originLoadingExperience?.metrics ? out.originLoadingExperience : pageField;
    const fm = (id: string, scale = 1): FieldMetric | null =>
      typeof f?.metrics?.[id]?.percentile === "number" ? { percentile: f.metrics[id].percentile * scale, category: String(f.metrics[id].category ?? "") } : null;
    const data: LighthouseData = {
      page,
      url,
      strategy,
      used_api_key: !!key,
      analysed_at: out.analysisUTCTimestamp ?? l.fetchTime ?? null,
      lighthouse_version: l.lighthouseVersion ?? null,
      lab: {
        scores: { performance: score("performance"), accessibility: score("accessibility"), best_practices: score("best-practices"), seo: score("seo") },
        lcp_ms: audit("largest-contentful-paint"),
        cls: audit("cumulative-layout-shift"),
        tbt_ms: audit("total-blocking-time"),
        fcp_ms: audit("first-contentful-paint"),
        speed_index_ms: audit("speed-index"),
      },
      field: f
        ? {
            scope: usePage ? "this page" : "whole site (origin)",
            overall: f.overall_category ?? null,
            lcp_ms: fm("LARGEST_CONTENTFUL_PAINT_MS"),
            inp_ms: fm("INTERACTION_TO_NEXT_PAINT"),
            // CrUX reports CLS ×100 (5 means 0.05).
            cls: fm("CUMULATIVE_LAYOUT_SHIFT_SCORE", 0.01),
          }
        : null,
    };
    return done("lighthouse", "ok", data);
  } catch (e) {
    const err = toError(provider, `runPagespeed ${path} (${strategy})`, e);
    if (!key) {
      err.hint = s.unreadable
        ? "This ran without an API key, and the secret store could not be read, so it is unknown whether PAGESPEED_API_KEY is set."
        : `This ran without an API key (PAGESPEED_API_KEY is not set), on Google's shared quota. ${SECRET_HELP.PAGESPEED_API_KEY}`;
    }
    return failed("lighthouse", err);
  }
}

// ── UptimeRobot ───────────────────────────────────────────────────────────────

export interface UptimeData {
  monitors: {
    id: string;
    name: string;
    url: string | null;
    /** up | down | paused | not_checked_yet | unknown(<code>) */
    state: string;
    uptime_1d: number | null;
    uptime_7d: number | null;
    uptime_30d: number | null;
    avg_response_ms: number | null;
    /** null = UptimeRobot did not report a certificate expiry for this monitor. */
    ssl_expires: string | null;
  }[];
  dashboard_url: string;
}

const UR_STATE: Record<number, string> = { 0: "paused", 1: "not_checked_yet", 2: "up", 8: "down", 9: "down" };

async function uptime(s: Secrets): Promise<ToolResult<UptimeData>> {
  const provider = "UptimeRobot API";
  const n = need("uptime", s, ["UPTIMEROBOT_API_KEY"]);
  if (!n.ok) return n.result;
  const key = n.v.UPTIMEROBOT_API_KEY;
  if (/^u\d/.test(key)) {
    return failed("uptime", ours(provider, "read UPTIMEROBOT_API_KEY", "UPTIMEROBOT_API_KEY looks like the MAIN API key (u + digits), which can change and delete monitors. This page only reads: use the Read-only API key (starts ur). Nothing was sent to UptimeRobot."));
  }
  try {
    const out = await call("https://api.uptimerobot.com/v2/getMonitors", {
      provider,
      step: "getMonitors",
      secrets: s,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
        body: new URLSearchParams({ api_key: key, format: "json", custom_uptime_ratios: "1-7-30", response_times: "1", response_times_limit: "24", ssl: "1", logs: "0" }),
      },
    });
    // UptimeRobot reports failures inside an HTTP 200.
    if (out.stat !== "ok") {
      const msg = out?.error?.message ?? out?.error?.type ?? JSON.stringify(out).slice(0, 400);
      return failed("uptime", { provider, said_by: "provider", step: "getMonitors", http_status: 200, message: scrub(String(msg), s.values()) });
    }
    if (!Array.isArray(out.monitors)) return failed("uptime", ours(provider, "getMonitors", "UptimeRobot answered ok without a monitors list, so nothing was read."));
    interface M { id: number; friendly_name?: string; url?: string; status: number; custom_uptime_ratio?: string; average_response_time?: string | number; ssl?: { expires?: number } }
    const ratio = (m: M, i: number): number | null => {
      const x = m.custom_uptime_ratio?.split("-")[i];
      return x !== undefined && x !== "" && Number.isFinite(Number(x)) ? Number(x) : null;
    };
    const data: UptimeData = {
      // The owner's UptimeRobot account also watches unrelated sites; this page is
      // about mfunding.net only (owner, 2026-12-29). Host match, subdomains included.
      monitors: (out.monitors as M[]).filter((m) => {
        try {
          const h = new URL(/^https?:/i.test(m.url ?? "") ? m.url! : `https://${m.url ?? ""}`).hostname.toLowerCase();
          return h === "mfunding.net" || h.endsWith(".mfunding.net");
        } catch {
          return false;
        }
      }).map((m) => ({
        id: String(m.id),
        name: m.friendly_name ?? "",
        url: m.url ?? null,
        state: UR_STATE[m.status] ?? `unknown(${m.status})`,
        uptime_1d: ratio(m, 0),
        uptime_7d: ratio(m, 1),
        uptime_30d: ratio(m, 2),
        avg_response_ms: m.average_response_time !== undefined && Number.isFinite(Number(m.average_response_time)) ? Math.round(Number(m.average_response_time)) : null,
        ssl_expires: typeof m.ssl?.expires === "number" && m.ssl.expires > 0 ? new Date(m.ssl.expires * 1000).toISOString() : null,
      })),
      dashboard_url: "https://dashboard.uptimerobot.com/monitors",
    };
    return done("uptime", data.monitors.length === 0 ? "ok_empty" : "ok", data);
  } catch (e) {
    return failed("uptime", toError(provider, "getMonitors", e));
  }
}

// ── Site checks (no account needed) ───────────────────────────────────────────

const UA = "Mozilla/5.0 (compatible; SitePerformanceCheck/1.0)";

interface Got {
  status: number; // 0 = no answer
  finalUrl: string;
  headers: Headers;
  text: string;
  ms: number;
  error?: string;
}

async function get(url: string, redirect: "follow" | "manual" = "follow"): Promise<Got> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { redirect, headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*" }, signal: AbortSignal.timeout(15000) });
    const text = redirect === "manual" ? (await r.body?.cancel(), "") : await r.text();
    return { status: r.status, finalUrl: r.url || url, headers: r.headers, text, ms: Date.now() - t0 };
  } catch (e) {
    return { status: 0, finalUrl: url, headers: new Headers(), text: "", ms: Date.now() - t0, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

const first = (re: RegExp, s: string): string | undefined => (s.match(re) || [])[1];
const metaContent = (html: string, key: string): string | undefined => {
  const tag = (html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, "i")) || [])[0];
  return tag ? first(/content=["']([^"']*)["']/i, tag) ?? "" : undefined;
};

/** pass / warn / fail are verdicts on something we READ. unreadable = we could
 *  not read it, so there is no verdict. */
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

const noAnswer = (what: string, g: Got) => `${what} did not answer (${g.error ?? "no response"}), so this was not checked.`;

async function checks(site = SITE): Promise<ToolResult<ChecksData>> {
  const provider = site.replace(/^https?:\/\//, "");
  const home = await get(`${site}/`);
  if (home.status === 0) return failed("checks", ours(provider, "load the home page", `No response from ${site}/ (${home.error ?? "no response"}). Nothing was checked.`));
  if (home.status >= 400) {
    return failed("checks", { provider, said_by: "provider", step: "load the home page", http_status: home.status, message: home.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) || "(empty body)" });
  }
  const origin = new URL(home.finalUrl).origin;
  const host = new URL(home.finalUrl).host;
  const html = home.text;
  const [http, nf, robots] = await Promise.all([
    get(`http://${host}/`, "manual"),
    get(`${origin}/this-page-should-not-exist-${Date.now().toString(36)}`),
    get(`${origin}/robots.txt`),
  ]);
  const out: SiteCheck[] = [];

  // HTTPS redirect
  const loc = http.headers.get("location") ?? "";
  out.push(
    http.status === 0
      ? { id: "https", label: "http:// redirects to https://", status: "unreadable", detail: noAnswer(`http://${host}/`, http) }
      : http.status >= 300 && http.status < 400 && loc.startsWith("https://")
        ? { id: "https", label: "http:// redirects to https://", status: "pass", detail: `http://${host}/ answers ${http.status} → ${loc}`, evidence: { status: http.status, location: loc } }
        : { id: "https", label: "http:// redirects to https://", status: "fail", detail: `http://${host}/ answered ${http.status}${loc ? ` → ${loc}` : ""} without moving to https://.`, evidence: { status: http.status, location: loc || null } },
  );

  // Security headers
  const H = (k: string) => home.headers.get(k);
  const csp = H("content-security-policy");
  const cspRo = H("content-security-policy-report-only");
  const sec: Record<string, boolean> = {
    "strict-transport-security": !!H("strict-transport-security"),
    "x-content-type-options": /nosniff/i.test(H("x-content-type-options") ?? ""),
    "referrer-policy": !!H("referrer-policy"),
    "frame protection": !!H("x-frame-options") || /frame-ancestors/i.test(csp ?? ""),
    "content-security-policy": !!(csp || cspRo),
    "permissions-policy": !!H("permissions-policy"),
  };
  const missing = Object.entries(sec).filter(([, v]) => !v).map(([k]) => k);
  out.push({
    id: "headers",
    label: "Security headers present",
    status: missing.length === 0 ? "pass" : missing.length <= 2 ? "warn" : "fail",
    detail: `${missing.length ? `Missing: ${missing.join(", ")}.` : "All six are set."}${!csp && cspRo ? " Content-Security-Policy is report-only (it reports, it does not block)." : ""}`,
    evidence: sec,
  });

  // Made-up URL → 404
  out.push(
    nf.status === 0
      ? { id: "notfound", label: "A made-up URL returns 404", status: "unreadable", detail: noAnswer("The made-up URL", nf) }
      : nf.status === 404 || nf.status === 410
        ? { id: "notfound", label: "A made-up URL returns 404", status: "pass", detail: `Answered ${nf.status}.`, evidence: { status: nf.status } }
        : { id: "notfound", label: "A made-up URL returns 404", status: "fail", detail: `A made-up page answered ${nf.status}. Search engines treat that as a "soft 404".`, evidence: { status: nf.status } },
  );

  // robots.txt
  let sitemapUrl = `${origin}/sitemap.xml`;
  if (robots.status === 0) {
    out.push({ id: "robots", label: "robots.txt", status: "unreadable", detail: noAnswer("robots.txt", robots) });
  } else {
    const isText = robots.status >= 200 && robots.status < 300 && !/<html/i.test(robots.text);
    const blockAll = isText && /user-agent:\s*\*[\s\S]*?\n\s*disallow:\s*\/\s*(\n|$)/i.test(robots.text);
    const named = isText ? [...robots.text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]) : [];
    if (named[0]) sitemapUrl = named[0];
    out.push({
      id: "robots",
      label: "robots.txt",
      status: !isText || blockAll ? "fail" : named.length ? "pass" : "warn",
      detail: !isText
        ? `No robots.txt (answered ${robots.status}${/<html/i.test(robots.text) ? ", with an HTML page" : ""}).`
        : blockAll
          ? "robots.txt blocks every crawler from the whole site."
          : named.length
            ? `Allows crawling and names the sitemap: ${named.join(", ")}`
            : "Allows crawling but does not name the sitemap.",
      evidence: { status: robots.status, sitemaps: named },
    });
  }

  // sitemap.xml
  const sm = await get(sitemapUrl);
  if (sm.status === 0) {
    out.push({ id: "sitemap", label: "sitemap.xml", status: "unreadable", detail: noAnswer(sitemapUrl, sm) });
  } else {
    const isXml = sm.status >= 200 && sm.status < 300 && !/<html/i.test(sm.text);
    const locs = isXml ? (sm.text.match(/<loc>/gi) ?? []).length : 0;
    const isIndex = /<sitemapindex/i.test(sm.text);
    out.push({
      id: "sitemap",
      label: "sitemap.xml",
      status: isXml && locs ? "pass" : "fail",
      detail: isXml && locs ? `${sitemapUrl} lists ${locs} ${isIndex ? "child sitemaps (it is an index)" : "URLs"}.` : `No usable sitemap at ${sitemapUrl} (answered ${sm.status}${isXml ? ", 0 URLs" : ""}).`,
      evidence: { url: sitemapUrl, status: sm.status, urls: locs, is_index: isIndex },
    });
  }

  // Title / description / canonical on the home page
  const title = first(/<title[^>]*>([^<]*)<\/title>/i, html)?.trim();
  const description = metaContent(html, "description");
  const canonical = first(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i, html) ?? first(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i, html);
  const noindex = /noindex/i.test((metaContent(html, "robots") ?? "") + (H("x-robots-tag") ?? ""));
  const metaMissing = [!title && "title", !description && "description", !canonical && "canonical"].filter(Boolean) as string[];
  out.push({
    id: "meta",
    label: "Home page title, description, canonical",
    status: noindex ? "fail" : metaMissing.length === 0 ? "pass" : metaMissing.length === 1 ? "warn" : "fail",
    detail: noindex ? "The home page says noindex: search engines are told not to list it." : metaMissing.length ? `Missing: ${metaMissing.join(", ")}.` : `Title is ${title!.length} characters, description ${description!.length}.`,
    evidence: { title: title ?? null, description: description ?? null, canonical: canonical ?? null },
  });

  return done("checks", "ok", { site: origin, home_status: home.status, home_ms: home.ms, checks: out });
}

// ── Tawk.to — no public read API, so this only reports what the page shows ────

export interface TawkData {
  /** true = the Tawk loader was found in the home page HTML we fetched. */
  installed: boolean;
  property_id: string | null;
  widget_id: string | null;
  checked_url: string;
  inbox_url: string;
}

async function tawk(site = SITE): Promise<ToolResult<TawkData>> {
  const provider = site.replace(/^https?:\/\//, "");
  const home = await get(`${site}/`);
  if (home.status === 0) return failed("tawk", ours(provider, "load the home page", `No response from ${site}/ (${home.error ?? "no response"}), so the page could not be checked for the chat widget.`));
  if (home.status >= 400) return failed("tawk", { provider, said_by: "provider", step: "load the home page", http_status: home.status, message: home.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) || "(empty body)" });
  const m = home.text.match(/embed\.tawk\.to\/([a-f0-9]{24})\/([a-z0-9]+)/i);
  return done("tawk", m ? "ok" : "ok_empty", {
    installed: !!m,
    property_id: m?.[1] ?? null,
    widget_id: m?.[2] ?? null,
    checked_url: home.finalUrl,
    inbox_url: "https://dashboard.tawk.to/",
  });
}

// ── Dispatch ──────────────────────────────────────────────────────────────────

export function runTool(tool: ToolName, secrets: Secrets, params: Record<string, unknown>): Promise<ToolResult> {
  switch (tool) {
    case "ga4":
      return ga4(secrets, params);
    case "gsc":
      return gsc(secrets, params);
    case "bing":
      return bing(secrets, params);
    case "indexing":
      // Read through indexing.ts → indexingGuarded() (index.ts routes it there): its
      // reading and its call count live in the database, so it never comes this way.
      return Promise.resolve(failed("indexing", ours("site-performance function", "run indexing", "The indexed-pages reading is taken through its own guarded path, not runTool(). Nothing was asked of Google or Bing.")));
    case "posthog":
      return posthog(secrets, params);
    case "clarity":
      return clarity(secrets);
    case "sentry":
      return sentry(secrets);
    case "lighthouse":
      return lighthouse(secrets, params);
    case "uptime":
      return uptime(secrets);
    case "checks":
      return checks();
    case "tawk":
      return tawk();
  }
}

/** The params that change a tool's answer — the cache key. */
export function cacheKey(tool: ToolName, p: Record<string, unknown>): string {
  if (tool === "ga4" || tool === "gsc" || tool === "bing" || tool === "posthog") return `${tool}:${pickDays(p)}`;
  if (tool === "lighthouse") return `${tool}:${String(p.page ?? "home")}:${p.strategy === "desktop" ? "desktop" : "mobile"}`;
  return tool;
}

/** How long a GOOD answer may be reused, in ms. Failures are never cached. */
export const CACHE_TTL_MS: Record<ToolName, number> = {
  ga4: 5 * 60_000,
  gsc: 5 * 60_000,
  posthog: 5 * 60_000,
  sentry: 3 * 60_000,
  uptime: 2 * 60_000,
  checks: 3 * 60_000,
  tawk: 10 * 60_000,
  lighthouse: 30 * 60_000,
  // Bing refreshes traffic daily and queries/pages weekly (Microsoft's method pages).
  bing: 30 * 60_000,
  // One URL Inspection call per page per reading (Google: 2,000 a day per property).
  // Enforced in the DATABASE by indexing.ts (survives cold starts; `force` is capped).
  indexing: 12 * 60 * 60_000,
  // Microsoft allows 10 Clarity export calls per project per DAY. This one is
  // enforced in the DATABASE by index.ts (survives cold starts; `force` ignored).
  clarity: 6 * 60 * 60_000,
};
