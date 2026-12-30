// search-demand / providers — every outside reader the Keywords page uses.
//
// THE RULE (same as site-performance/tools.ts): a figure exists only if a
// provider returned it. A refused, failed or unparseable read is a
// ProviderFailure that says WHO said what (`said_by: "provider"` = their words,
// verbatim; `said_by: "us"` = ours). It is never turned into a zero, a default
// or a sample.
//
// COPIED, not imported: ProviderFailure, ours, toError, scrub, providerMessage,
// call, googleToken, bingDate and noBingKey are copies of the helpers of the
// same name in ../site-performance/tools.ts (another change was open on that
// file when this was written, and an edge function is deployed from its own
// folder). `call` differs in one way: a 200 that carries a provider error
// object is quoted as the provider's words.
//
// ── What was confirmed in Microsoft's reference, and what was NOT ────────────
// Read 2026-12-29 at
//   learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.getkeywordstats
//   …iwebmasterapi.getkeyword        …iwebmasterapi.getrelatedkeywords
//   …interfaces.keyword              …interfaces.keywordstats
//   …iwebmasterapi.getquerystats     learn.microsoft.com/en-us/bingwebmaster/getting-access
//
// CONFIRMED (their signatures, their one-line summaries):
//   GetKeywordStats(q, country, language) → List<KeywordStats>   "Get keyword historical statistics"
//   GetKeyword(q, country, language, startDate, endDate) → Keyword  "Get keyword impressions for selected period"
//   GetRelatedKeywords(q, country, language, startDate, endDate) → List<Keyword>  (same summary line)
//   Keyword      = { Query, Impressions (long), BroadImpressions (long) }
//   KeywordStats = { Query, Date (DateTime), Impressions (long), BroadImpressions (long) }
//   GetQueryStats(siteUrl) → List<QueryStats{ Query, Date, Clicks, Impressions, AvgImpressionPosition, AvgClickPosition }>
//   All three keyword methods are WebGet operations (HTTP GET); the JSON form is
//   /webmaster/api.svc/json/<Method>?…&apikey=…, answered as {"d": …}.
//   One API key per user, good for every site that user has verified.
//
// NOT STATED ANYWHERE ON THOSE PAGES — so each is a labelled assumption here:
//   • what "Impressions" and "BroadImpressions" mean. The properties have no
//     description. Bing's help page for its Keyword Research tool described
//     "organic (=unpaid) keyword volume data from Bing", "date ranges (going back
//     up to 6 months)" and a "Strict" switch for the exact phrase only; that page
//     now returns 404, and nothing ties its wording to these two fields. The
//     Keywords page therefore shows both figures under Bing's own field names.
//   • the length of the period each KeywordStats row covers. We store the Date
//     Bing sends and measure the spacing between rows; we do not assume a week.
//   • the accepted values of `country` and `language`, and the text format of
//     `startDate` / `endDate` in a GET. BING_COUNTRY, BING_LANGUAGE and bingDay()
//     below are our choices and are UNTESTED against the live API.
//   • any call limit for these methods. None is published, so index.ts sets its
//     own (see the budget constants there).
//   • whether an empty answer means "no searches" or "too few to report".
//     An empty answer is reported as "Bing returned no figures", never as 0.
//   The GetRelatedKeywords page's own request sample is for a different method
//   (GetSiteRoles) — Microsoft publishes no sample for it.
//
// No Deno.serve here: index.ts owns the HTTP surface, so this module can be
// imported and exercised directly (see search_demand_test.ts).

export interface ProviderError {
  /** Who we were talking to, or the MFunding secret store / database. */
  provider: string;
  /** "provider" = `message` is the provider's own text, verbatim. "us" = our words. */
  said_by: "provider" | "us";
  step: string;
  http_status: number | null;
  message: string;
  /** Always OUR words — never presented as the provider's. */
  hint?: string;
}

export interface MissingSecret {
  name: string;
  where: string;
}

export type Part<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

/** Where secrets come from. `unreadable` is set when the vault itself could not
 *  be read — then an absent secret is UNKNOWN, not "not set". */
export interface Secrets {
  get(name: string): string | undefined;
  unreadable: ProviderError | null;
  /** Every secret value we hold, for scrubbing them out of error text. */
  values(): string[];
}

export const SECRET_HELP: Record<string, string> = {
  BING_WEBMASTER_API_KEY:
    "Bing Webmaster Tools → Settings (gear, top right) → API access → API Key → Generate API Key. One key per Microsoft account; it reads every site that account has verified.",
  GOOGLE_SERVICE_ACCOUNT:
    "Google Cloud console → IAM & Admin → Service accounts → Keys → Add key → JSON (the whole file). Add its email as a user on the Search Console property.",
};

export class ProviderFailure extends Error {
  constructor(public detail: ProviderError) {
    super(detail.message);
  }
}

export function ours(provider: string, step: string, message: string, hint?: string): ProviderError {
  return { provider, said_by: "us", step, http_status: null, message, ...(hint ? { hint } : {}) };
}

export function toError(provider: string, step: string, e: unknown): ProviderError {
  if (e instanceof ProviderFailure) return e.detail;
  return ours(provider, step, e instanceof Error ? e.message : String(e));
}

export function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  return out;
}

/** Pull the provider's own message out of an error body, without rewording it. */
export function providerMessage(text: string, max = 800): string {
  const raw = text.trim();
  try {
    const j = JSON.parse(raw);
    const m =
      (typeof j?.error === "object" && j.error && typeof j.error.message === "string" && j.error.message) ||
      (typeof j?.error_description === "string" && j.error_description) ||
      (typeof j?.detail === "string" && j.detail) ||
      (typeof j?.error === "string" && j.error) ||
      (typeof j?.message === "string" && j.message) ||
      (typeof j?.Message === "string" && j.Message) ||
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
    throw new ProviderFailure(ours(o.provider, o.step, scrub(`No response from ${o.provider} (${name}: ${msg}).`, o.secrets.values())));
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
    throw new ProviderFailure(ours(o.provider, o.step, `${o.provider} answered HTTP ${res.status} but the body was not JSON, so nothing was read.`));
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Strict: a provider field that is not a finite number is a failed read, not a 0. */
export const num = (x: unknown): number => {
  if (x === null || x === undefined || x === "" || typeof x === "boolean") throw new Error(`expected a number, got ${JSON.stringify(x)}`);
  const n = Number(x);
  if (!Number.isFinite(n)) throw new Error(`expected a number, got ${JSON.stringify(x)}`);
  return n;
};

// ── Phrases ──────────────────────────────────────────────────────────────────

/** The join key for a phrase across every source: trimmed, single-spaced, lower case. Accents are kept. */
export function phraseKey(phrase: string): string {
  return phrase.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** A phrase a person may look up or track. Returns the cleaned phrase, or why it was refused (our words). */
export function cleanPhrase(raw: unknown): { ok: true; phrase: string } | { ok: false; why: string } {
  if (typeof raw !== "string") return { ok: false, why: "No phrase was given." };
  // deno-lint-ignore no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, why: "The phrase contains a line break or control character." };
  const phrase = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (phrase.length < 2) return { ok: false, why: "Type at least two characters." };
  if (phrase.length > 100) return { ok: false, why: "The phrase is longer than 100 characters." };
  if (/^https?:\/\//i.test(phrase)) return { ok: false, why: "That is a web address, not a search phrase." };
  return { ok: true, phrase };
}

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

// ── Bing Webmaster API ───────────────────────────────────────────────────────
//
// THE KEY TRAVELS IN THE QUERY STRING. So the URL is never put in a step name
// or a message, and every failure is scrubbed twice: by `call()` (known secret
// values) and by `noBingKey()` (anything that follows "apikey=").

export const BING = "Bing Webmaster API";
export const BING_API = "https://ssl.bing.com/webmaster/api.svc/json";
/** OUR CHOICE — Microsoft's reference types `country` as a string and lists no values. Untested. */
export const BING_COUNTRY = "us";
/** OUR CHOICE — same: `language` is a string with no listed values. Untested. */
export const BING_LANGUAGE: Record<"en" | "es", string> = { en: "en-US", es: "es-US" };

export const noBingKey = (text: string, key: string): string => text.split(key).join("[redacted]").replace(/apikey=[^&\s"')]+/gi, "apikey=[redacted]");

/** "/Date(1316156400000-0700)/" → the calendar day in the offset Bing sent, plus the instant. */
export function bingDate(x: unknown): { day: string; iso: string; ms: number } {
  const m = typeof x === "string" ? x.match(/^\/Date\((-?\d+)([+-]\d{4})?\)\/$/) : null;
  if (!m) throw new Error(`expected a /Date(ms)/ value, got ${JSON.stringify(x)}`);
  const ms = Number(m[1]);
  const off = m[2] ? (m[2][0] === "-" ? -1 : 1) * (Number(m[2].slice(1, 3)) * 60 + Number(m[2].slice(3))) : 0;
  return { day: ymd(new Date(ms + off * 60_000)), iso: new Date(ms).toISOString(), ms };
}

/** OUR CHOICE of text for a DateTime in the query string (a plain calendar day). Untested. */
export const bingDay = (d: Date): string => ymd(d);

/** Counts every Bing call BEFORE it is made, and refuses to make one past `max`. */
export interface CallBudget {
  used: number;
  max: number;
  /** Calls made per method, for the run's record. */
  by?: Record<string, number>;
}

export interface BingClient {
  /** A method whose answer is a list. `null` in "d" is an empty list; anything else that is not a list is a failed read. */
  list(method: string, params: Record<string, string>): Promise<Record<string, unknown>[]>;
}

export function bingKeyProblem(key: string): string | null {
  return /\s/.test(key) || /^https?:/i.test(key)
    ? "BING_WEBMASTER_API_KEY holds a web address or contains spaces. It should be the API key alone (Bing Webmaster Tools → Settings → API access). Nothing was sent to Bing."
    : null;
}

export function bingClient(key: string, secrets: Secrets, budget: CallBudget): BingClient {
  return {
    async list(method, params) {
      if (budget.used >= budget.max) {
        throw new ProviderFailure(
          ours("MFunding search-demand function", `${method} (not sent)`, `Bing was not asked: this run had already made ${budget.used} Bing calls and stops at ${budget.max}.`),
        );
      }
      budget.used += 1;
      if (budget.by) budget.by[method] = (budget.by[method] ?? 0) + 1;
      // deno-lint-ignore no-explicit-any
      let out: any;
      try {
        out = await call(`${BING_API}/${method}?${new URLSearchParams({ ...params, apikey: key })}`, { provider: BING, step: method, secrets, timeoutMs: 15000 });
      } catch (e) {
        if (e instanceof ProviderFailure) e.detail.message = noBingKey(e.detail.message, key);
        throw e;
      }
      if (out && typeof out === "object" && "d" in out) {
        if (out.d === null) return [];
        if (Array.isArray(out.d)) return out.d as Record<string, unknown>[];
      }
      // A 200 that carries Bing's own error object: those are Bing's words.
      if (out && typeof out === "object" && typeof out.Message === "string" && out.Message.trim()) {
        throw new ProviderFailure({ provider: BING, said_by: "provider", step: method, http_status: 200, message: noBingKey(scrub(out.Message, secrets.values()), key).slice(0, 800) });
      }
      throw new ProviderFailure(ours(BING, method, 'Bing answered 200 without a "d" list, so nothing was read.'));
    },
  };
}

export interface KeywordStatRow {
  /** The calendar day Bing put on the row. Bing does not say how long a period it stands for. */
  date: string;
  impressions: number;
  broad_impressions: number;
}

/** GetKeywordStats rows → one row per date, oldest first. A malformed row fails the whole read. */
export function parseKeywordStats(rows: Record<string, unknown>[]): KeywordStatRow[] {
  const by = new Map<string, KeywordStatRow>();
  for (const r of rows) {
    const date = bingDate(r.Date).day;
    const row = { date, impressions: num(r.Impressions), broad_impressions: num(r.BroadImpressions) };
    const seen = by.get(date);
    if (seen && (seen.impressions !== row.impressions || seen.broad_impressions !== row.broad_impressions)) {
      throw new Error(`Bing returned two different rows for ${date}`);
    }
    by.set(date, row);
  }
  return [...by.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface RelatedRow {
  phrase: string;
  impressions: number;
  broad_impressions: number;
}

/** GetRelatedKeywords rows → phrases, most impressions first. A row with no phrase fails the read. */
export function parseKeywords(rows: Record<string, unknown>[]): RelatedRow[] {
  return rows
    .map((r): RelatedRow => {
      const phrase = typeof r.Query === "string" ? r.Query.trim() : "";
      if (!phrase) throw new Error(`Bing returned a keyword row without a Query: ${JSON.stringify(r).slice(0, 120)}`);
      return { phrase, impressions: num(r.Impressions), broad_impressions: num(r.BroadImpressions) };
    })
    .sort((a, b) => b.impressions - a.impressions || b.broad_impressions - a.broad_impressions);
}

export async function bingKeywordStats(bing: BingClient, phrase: string, language: "en" | "es"): Promise<KeywordStatRow[]> {
  const rows = await bing.list("GetKeywordStats", { q: phrase, country: BING_COUNTRY, language: BING_LANGUAGE[language] });
  try {
    return parseKeywordStats(rows);
  } catch (e) {
    throw new ProviderFailure(ours(BING, "GetKeywordStats (reading the answer)", `Bing answered, but a row could not be read (${e instanceof Error ? e.message : String(e)}). Nothing from this answer is used.`));
  }
}

export interface Window {
  start: string;
  end: string;
}

export async function bingRelatedKeywords(bing: BingClient, phrase: string, language: "en" | "es", w: Window): Promise<RelatedRow[]> {
  const rows = await bing.list("GetRelatedKeywords", { q: phrase, country: BING_COUNTRY, language: BING_LANGUAGE[language], startDate: w.start, endDate: w.end });
  try {
    return parseKeywords(rows);
  } catch (e) {
    throw new ProviderFailure(ours(BING, "GetRelatedKeywords (reading the answer)", `Bing answered, but a row could not be read (${e instanceof Error ? e.message : String(e)}). Nothing from this answer is used.`));
  }
}

export interface OwnQueryRow {
  phrase: string;
  clicks: number;
  impressions: number;
  /** Average position; null when there were no impressions to weight by. */
  position: number | null;
}
export interface OwnQueries {
  rows: OwnQueryRow[];
  window: Window | null;
}

/** GetQueryStats (our own site in Bing) → totals per query over the newest `days` days Bing reported. */
export function parseBingSiteQueries(raw: Record<string, unknown>[], days: number): OwnQueries {
  const all = raw.map((r) => ({
    day: bingDate(r.Date).day,
    phrase: String(r.Query ?? "").trim(),
    clicks: num(r.Clicks),
    impressions: num(r.Impressions),
    position: num(r.AvgImpressionPosition),
  }));
  if (!all.length) return { rows: [], window: null };
  const end = all.map((r) => r.day).sort().at(-1)!;
  const start = ymd(new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 864e5));
  const by = new Map<string, { phrase: string; clicks: number; impressions: number; weighted: number }>();
  for (const r of all) {
    if (!r.phrase || r.day < start || r.day > end) continue;
    const k = phraseKey(r.phrase);
    const x = by.get(k) ?? { phrase: r.phrase, clicks: 0, impressions: 0, weighted: 0 };
    x.clicks += r.clicks;
    x.impressions += r.impressions;
    x.weighted += r.position * r.impressions;
    by.set(k, x);
  }
  return {
    rows: [...by.values()].map((x) => ({ phrase: x.phrase, clicks: x.clicks, impressions: x.impressions, position: x.impressions ? x.weighted / x.impressions : null })),
    window: { start, end },
  };
}

export async function bingSiteQueries(bing: BingClient, site: string, days = 28): Promise<OwnQueries> {
  const rows = await bing.list("GetQueryStats", { siteUrl: site });
  try {
    return parseBingSiteQueries(rows, days);
  } catch (e) {
    throw new ProviderFailure(ours(BING, "GetQueryStats (reading the answer)", `Bing answered, but a row could not be read (${e instanceof Error ? e.message : String(e)}). Nothing from this answer is used.`));
  }
}

// ── Google Search Console (our own queries) ──────────────────────────────────

export const GSC = "Google Search Console API";
/** Search Analytics returns at most this many rows per request here; more would need paging, which this reader does not do. */
export const GSC_ROW_LIMIT = 1000;

export function parseGscQueries(out: unknown): OwnQueryRow[] {
  const rows = (out as { rows?: unknown })?.rows;
  if (rows === undefined) return []; // Google omits "rows" when there is nothing to report.
  if (!Array.isArray(rows)) throw new Error('"rows" is not a list');
  return rows.map((r: { keys?: unknown[]; clicks?: unknown; impressions?: unknown; position?: unknown }) => {
    const phrase = typeof r.keys?.[0] === "string" ? (r.keys[0] as string) : "";
    if (!phrase) throw new Error("a row has no query");
    return { phrase, clicks: num(r.clicks), impressions: num(r.impressions), position: num(r.position) };
  });
}

/** Our own queries in Google for the 28 days ending two days ago (Search Console runs about two days behind). */
export async function gscQueries(serviceAccount: string, site: string, secrets: Secrets, days = 28, now = Date.now()): Promise<OwnQueries & { truncated: boolean }> {
  const end = new Date(now - 2 * 864e5);
  const start = new Date(end.getTime() - (days - 1) * 864e5);
  const window = { start: ymd(start), end: ymd(end) };
  const token = await googleToken(serviceAccount, "https://www.googleapis.com/auth/webmasters.readonly", secrets);
  const out = await call(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
    provider: GSC,
    step: "searchAnalytics.query by query",
    secrets,
    init: {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ startDate: window.start, endDate: window.end, dimensions: ["query"], rowLimit: GSC_ROW_LIMIT }),
    },
  });
  try {
    const rows = parseGscQueries(out);
    return { rows, window, truncated: rows.length >= GSC_ROW_LIMIT };
  } catch (e) {
    throw new ProviderFailure(ours(GSC, "searchAnalytics.query (reading the answer)", `Google answered, but the rows could not be read (${e instanceof Error ? e.message : String(e)}). Nothing from this answer is used.`));
  }
}

// ── Google Ads Keyword Planner — NO LIVE CONNECTION, on purpose ──────────────
//
// Real Google search volumes and bid ranges come from the Google Ads API
// (KeywordPlanIdeaService: GenerateKeywordIdeas / GenerateKeywordHistoricalMetrics).
// Nothing here calls it and nothing imitates it. What the page shows from
// Google are figures a person looked up in Keyword Planner and that were saved
// as a dated snapshot (search_demand_readings, provider =
// 'google_ads_keyword_planner', seeded by the migration). When the API is
// connected, add a reader beside the Bing ones that writes the same rows.
//
// Requirements as Google's docs stated them on 2026-12-29:
//   developers.google.com/google-ads/api/docs/api-policy/access-levels
//   developers.google.com/google-ads/api/docs/keyword-planning/overview
//   developers.google.com/google-ads/api/docs/best-practices/quotas
//   developers.google.com/google-ads/api/docs/oauth/service-accounts
export const KEYWORD_PLANNER = {
  connected: false as const,
  name: "Google Ads Keyword Planner",
  adds: [
    "Google's figures for ANY phrase, on demand and on the weekly schedule, instead of only the phrases someone looked up by hand.",
    "Google's own keyword suggestions from a seed phrase or from our site.",
    "Figures that stay current without anyone opening Keyword Planner.",
  ],
  have: [
    "A Google Ads account exists. With no ad spend, Google gives search volumes as ranges (such as 1K-10K), not exact counts.",
    "Figures for some phrases were looked up by hand in Keyword Planner and saved here with their date. They change only when someone looks them up again.",
  ],
  needs: [
    "A Google Cloud project with the Google Ads API switched on. Google's docs say developer tokens were retired on 2026-09-09 and access is now granted per Cloud project.",
    "That project raised to the Basic access level. Google's docs say the Explorer level cannot call the keyword planning service, and that Basic needs brand verification of the project first. (Before September 2026 this step was 'a developer token with Basic access'.)",
    "A sign-in the function can use without a person: OAuth client credentials with a refresh token, or a service account added as a user on the Google Ads account.",
    "The Google Ads customer ID, stored in the vault beside the other keys.",
  ],
  limits: "Google's docs limit keyword planning requests to 1 per second per Google Ads account, and Basic access to 15,000 operations a day.",
  docs: [
    "https://developers.google.com/google-ads/api/docs/api-policy/access-levels",
    "https://developers.google.com/google-ads/api/docs/keyword-planning/overview",
    "https://developers.google.com/google-ads/api/docs/best-practices/quotas",
  ],
};
