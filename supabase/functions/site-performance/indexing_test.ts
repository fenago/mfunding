// deno test --allow-net=none supabase/functions/site-performance/indexing_test.ts
//
// No real key and no network: every provider answer here is a mock, shaped like
// the samples on Google's and Microsoft's documentation pages. What these prove is
// the PARSING, the REDACTION and the could-not-be-read paths — not that the live
// APIs answer this way.

import { assert, assertEquals } from "jsr:@std/assert@1";
import { bingPacing, DAILY_REFRESHES, type IndexingCacheRow, type IndexingData, indexingGuarded, type IndexingStore, readBing, readGoogle } from "./indexing.ts";
import type { ProviderError, Secrets, ToolResult } from "./tools.ts";

const BING_KEY = "0123456789abcdef0123456789abcdef";
// The real pauses (1.5 s before every Bing call, 8 s after a throttle) are not waited out here.
const REAL_PACING = { ...bingPacing };
// The per-reading page caps are lifted here so the ordering tests see every page; the cap has its own test below.
const fastPacing = () => Object.assign(bingPacing, REAL_PACING, { pauseMs: 0, backoffMs: 0, urlInfoPerRun: 999, trafficPerRun: 999 });
fastPacing();
const U = (p: string) => `https://mfunding.net${p}`;

async function serviceAccount(): Promise<{ json: string; privateKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let bin = "";
  for (const x of der) bin += String.fromCharCode(x);
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----\n`;
  return { json: JSON.stringify({ type: "service_account", client_email: `t${crypto.randomUUID()}@example.iam.gserviceaccount.com`, private_key: privateKey, private_key_id: "kid-1234567890" }), privateKey };
}

function secretsOf(values: Record<string, string>, unreadable: ProviderError | null = null): Secrets {
  return {
    get: (n) => values[n],
    unreadable,
    values: () => {
      const out: string[] = [];
      if (values.BING_WEBMASTER_API_KEY) out.push(values.BING_WEBMASTER_API_KEY);
      if (values.GOOGLE_SERVICE_ACCOUNT) out.push(JSON.parse(values.GOOGLE_SERVICE_ACCOUNT).private_key);
      return out;
    },
  };
}

function memoryStore(initial: IndexingCacheRow | null = null, readError: string | null = null) {
  let row = initial;
  const store: IndexingStore = {
    read: () => Promise.resolve(readError ? { row: null, error: readError } : { row, error: null }),
    claim: (r) => {
      row = { ...r };
      return Promise.resolve(null);
    },
    save: (result) => {
      row = { ...(row as IndexingCacheRow), result, fetched_at: result.fetched_at };
      return Promise.resolve(null);
    },
  };
  return { store, row: () => row };
}

const SITEMAP = (paths: string[]) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${U(p)}</loc></url>`).join("")}</urlset>`;
const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Mock = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;
/** Replace fetch; returns the list of URLs asked and a restore function. */
function mockFetch(handler: Mock) {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    asked.push(url.href);
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
  return { asked, restore: () => (globalThis.fetch = real), count: (needle: string) => asked.filter((u) => u.includes(needle)).length };
}

const googleAnswer = (x: Record<string, unknown>) => jsonRes({ inspectionResult: { inspectionResultLink: "https://search.google.com/search-console/inspect?x=1", indexStatusResult: x } });
const BING_INFO = { __type: "UrlInfo:#Microsoft.Bing.Webmaster.Api", AnchorCount: 50, DiscoveryDate: "/Date(1315349995266-0700)/", DocumentSize: 0, HttpStatus: 200, IsPage: true, LastCrawledDate: "/Date(1316213995266-0700)/", TotalChildUrlCount: 100, Url: "x" };
const NET_NO_DATE = "/Date(-62135568000000)/";

/** The usual world: 3 pages; Google says indexed / unknown / (500); Bing knows page 1 only. */
function usualWorld(over: Partial<{ google: Mock; bing: Mock; sitemap: Mock }> = {}): Mock {
  return (url, init) => {
    if (url.href === U("/sitemap.xml")) return over.sitemap ? over.sitemap(url, init) : new Response(SITEMAP(["/", "/apply", "/about"]), { status: 200 });
    if (url.host === "oauth2.googleapis.com") return jsonRes({ access_token: "ya29.test-token", expires_in: 3600 });
    if (url.host === "searchconsole.googleapis.com") {
      if (over.google) return over.google(url, init);
      const page = JSON.parse(String(init?.body)).inspectionUrl as string;
      if (page === U("/")) return googleAnswer({ verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-28T10:00:00Z", googleCanonical: U("/"), userCanonical: U("/"), robotsTxtState: "ALLOWED", indexingState: "INDEXING_ALLOWED", pageFetchState: "SUCCESSFUL", crawledAs: "MOBILE" });
      if (page === U("/apply")) return googleAnswer({ verdict: "NEUTRAL", coverageState: "URL is unknown to Google", robotsTxtState: "ROBOTS_TXT_STATE_UNSPECIFIED", indexingState: "INDEXING_STATE_UNSPECIFIED", pageFetchState: "PAGE_FETCH_STATE_UNSPECIFIED" });
      return jsonRes({ error: { code: 500, message: "Internal error encountered.", status: "INTERNAL" } }, 500);
    }
    if (url.host === "ssl.bing.com") {
      if (over.bing) return over.bing(url, init);
      const page = url.searchParams.get("url");
      if (url.pathname.endsWith("/GetUrlInfo")) return jsonRes({ d: page === U("/") ? BING_INFO : { ...BING_INFO, DiscoveryDate: NET_NO_DATE, LastCrawledDate: NET_NO_DATE, HttpStatus: 0, AnchorCount: 0 } });
      if (url.pathname.endsWith("/GetUrlTrafficInfo")) return jsonRes({ d: { Clicks: 0, Impressions: page === U("/") ? 12 : 0, IsPage: true, Url: page } });
      if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [{ Date: "/Date(1798502400000)/", InIndex: 4 }, { Date: "/Date(1798416000000)/", InIndex: 2 }] });
    }
    return new Response("unexpected call", { status: 599 });
  };
}

const dataOf = (r: ToolResult): IndexingData => r.data as IndexingData;
const rowOf = (r: ToolResult, path: string) => dataOf(r).rows.find((x) => x.path === path)!;

// ── Parsing ───────────────────────────────────────────────────────────────────

Deno.test("Google: PASS is indexed, and Google's coverageState is kept word for word", () => {
  const g = readGoogle(U("/"), { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-28T10:00:00Z", googleCanonical: U("/") } } }, "2026-12-29T00:00:00Z");
  assertEquals(g.verdict, "indexed");
  assertEquals(g.coverage_state, "Submitted and indexed");
  assertEquals(g.last_crawl_time, "2026-12-28T10:00:00Z");
  assertEquals(g.canonical_differs, false);
});

Deno.test("Google: 'URL is unknown to Google' is its own answer, not 'not indexed' and not a failure", () => {
  const g = readGoogle(U("/apply"), { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "URL is unknown to Google" } } }, "t");
  assertEquals(g.verdict, "unknown");
  assertEquals(g.error, undefined);
});

Deno.test("Google: NEUTRAL with another reason is not indexed; a different canonical is flagged", () => {
  const g = readGoogle(U("/about"), { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "Duplicate, Google chose different canonical than user", googleCanonical: U("/"), userCanonical: U("/about") } } }, "t");
  assertEquals(g.verdict, "not_indexed");
  assertEquals(g.canonical_differs, true);
  assertEquals(g.google_canonical, U("/"));
});

Deno.test("Google: a trailing slash alone is not a different canonical", () => {
  const g = readGoogle(U("/about"), { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", googleCanonical: U("/about/") } } }, "t");
  assertEquals(g.canonical_differs, false);
});

Deno.test("Google: a stale userCanonical (what Google saw at its last crawl) does not make Google's canonical 'different'", () => {
  // Live, 2026-12-29: /business-loans/sba-loans — Google's canonical is the page itself; userCanonical is still the old shell's home-page value.
  const page = U("/business-loans/sba-loans");
  const g = readGoogle(page, { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", googleCanonical: page, userCanonical: U("/") } } }, "t");
  assertEquals(g.canonical_differs, false);
  assertEquals(g.user_canonical, U("/"));
});

Deno.test("Google: no verdict, or no indexStatusResult, is could-not-be-read — never 'not indexed'", () => {
  for (const out of [{ inspectionResult: { indexStatusResult: { verdict: "VERDICT_UNSPECIFIED" } } }, { inspectionResult: {} }, {}, { inspectionResult: { indexStatusResult: { verdict: "PARTIAL" } } }]) {
    const g = readGoogle(U("/"), out, "t");
    assertEquals(g.verdict, "unreadable");
    assertEquals(g.error?.said_by, "us");
  }
});

Deno.test("Bing: Microsoft's documented GetUrlInfo sample reads as crawled, dates converted", () => {
  const b = readBing(BING_INFO, { ok: true, value: { clicks: 0, impressions: 0 } }, "t");
  assertEquals(b.verdict, "crawled");
  assertEquals(b.discovery_date, new Date(1315349995266).toISOString());
  assertEquals(b.last_crawled_date, new Date(1316213995266).toISOString());
  assertEquals(b.http_status, 200);
});

Deno.test("Bing: .NET's empty date and a null record are 'no record', impressions make it 'in search'", () => {
  assertEquals(readBing({ DiscoveryDate: NET_NO_DATE, LastCrawledDate: NET_NO_DATE, HttpStatus: 0 }, null, "t").verdict, "no_record");
  assertEquals(readBing(null, null, "t").verdict, "no_record");
  assertEquals(readBing({ DiscoveryDate: "/Date(1315349995266-0700)/", LastCrawledDate: NET_NO_DATE }, null, "t").verdict, "discovered");
  assertEquals(readBing(BING_INFO, { ok: true, value: { clicks: 1, impressions: 9 } }, "t").verdict, "in_search");
});

Deno.test("Bing: a traffic read that failed stays an error on the row — it is not zero impressions", () => {
  const err: ProviderError = { provider: "Bing Webmaster API", said_by: "provider", step: "GetUrlTrafficInfo", http_status: 400, message: "x" };
  const b = readBing(BING_INFO, { ok: false, error: err }, "t");
  assertEquals(b.verdict, "crawled");
  assert(b.traffic && !b.traffic.ok);
});

// ── End to end, mocked ────────────────────────────────────────────────────────

Deno.test("a full reading: totals, attribution, and a failed inspection is 'could not be read'", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const net = mockFetch(usualWorld());
  try {
    const { store } = memoryStore();
    const r = await indexingGuarded(store, s, false);
    assertEquals(r.status, "ok");
    const d = dataOf(r);
    assertEquals(d.totals.pages, 3);
    assertEquals(d.totals.google, { indexed: 1, not_indexed: 0, unknown: 1, unreadable: 1, not_checked: 0 });
    assertEquals(d.totals.bing, { in_search: 1, crawled: 0, discovered: 0, no_record: 2, unreadable: 0, not_checked: 0 });
    const about = rowOf(r, "/about").google;
    assertEquals(about.verdict, "unreadable");
    assertEquals(about.error?.said_by, "provider");
    assertEquals(about.error?.http_status, 500);
    assertEquals(about.error?.message, "Internal error encountered.");
    assertEquals(d.bing_site_index, { ok: true, value: { date: "2026-12-29", in_index: 4 } });
    assertEquals(d.budget?.refreshes_last_24h, 1);
    assertEquals(net.count("index:inspect"), 3);
    assertEquals(new URL(net.asked.find((u) => u.includes("GetUrlInfo"))!).searchParams.get("siteUrl"), "https://mfunding.net/");
  } finally {
    net.restore();
  }
});

Deno.test("the Bing key and the Google private key never appear anywhere in a response", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  // Bing echoes the request (key included) in its refusal, both as the raw key and as apikey=….
  const net = mockFetch(
    usualWorld({
      bing: (url) => jsonRes({ ErrorCode: 8, Message: `ERROR!!! Bad request ${url.pathname}?apikey=${url.searchParams.get("apikey")} key ${BING_KEY} apikey=SOMEOTHERKEY99` }, 400),
      google: () => jsonRes({ error: { code: 400, message: `Bad token ${sa.privateKey}` } }, 400),
    }),
  );
  try {
    const r = await indexingGuarded(memoryStore().store, s, false);
    const text = JSON.stringify(r);
    assert(!text.includes(BING_KEY), "Bing key leaked");
    assert(!text.includes("SOMEOTHERKEY99"), "an apikey= value leaked");
    assert(!text.includes(sa.privateKey.slice(40, 120).replace(/\n/g, "\\n")), "private key leaked");
    assert(text.includes("[redacted]"));
    const b = rowOf(r, "/").bing;
    assertEquals(b.verdict, "unreadable");
    assertEquals(b.error?.said_by, "provider");
    assertEquals(dataOf(r).totals.bing.unreadable, 3);
    assertEquals(dataOf(r).totals.bing.no_record, 0);
  } finally {
    net.restore();
  }
});

Deno.test("a second look reuses the saved reading: nobody is asked again, and 'Check now' waits out the gap", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const { store } = memoryStore();
  // /about answers properly this time, so the reading has no trouble that would shorten its reuse.
  const calm = usualWorld({ google: () => googleAnswer({ verdict: "PASS", coverageState: "Submitted and indexed" }) });
  let net = mockFetch(calm);
  await indexingGuarded(store, s, false);
  net.restore();
  net = mockFetch(calm);
  try {
    const again = await indexingGuarded(store, s, false);
    assertEquals(again.cached, true);
    const forced = await indexingGuarded(store, s, true);
    assertEquals(forced.cached, true);
    assert(dataOf(forced).budget?.next_check_at, "says when Check now will really ask");
    assertEquals(net.asked.length, 0);
  } finally {
    net.restore();
  }
});

Deno.test("the daily refresh budget holds: at the cap, Google and Bing are not asked", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const seed = memoryStore();
  let net = mockFetch(usualWorld());
  const first = (await indexingGuarded(seed.store, s, false)) as ToolResult<IndexingData>;
  net.restore();
  const old = new Date(Date.now() - 13 * 3600_000).toISOString();
  const spent = Array.from({ length: DAILY_REFRESHES }, (_, i) => new Date(Date.now() - (i + 1) * 3600_000).toISOString());
  const { store } = memoryStore({ ...(seed.row() as IndexingCacheRow), result: { ...first, fetched_at: old }, fetched_at: old, attempts: spent });
  net = mockFetch(usualWorld());
  try {
    const r = await indexingGuarded(store, s, true);
    assertEquals(net.asked.length, 0);
    assertEquals(r.cached, true);
    assertEquals(dataOf(r).budget?.stale, true);
    // …and with no saved reading at all, the cap is an error in our words, not an empty table.
    const bare = await indexingGuarded(memoryStore({ ...(seed.row() as IndexingCacheRow), result: null, fetched_at: null, attempts: spent }).store, s, true);
    assertEquals(bare.status, "error");
    assertEquals(bare.error?.said_by, "us");
    assertEquals(net.asked.length, 0);
  } finally {
    net.restore();
  }
});

Deno.test("if the refresh count cannot be read, nobody is asked", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const net = mockFetch(usualWorld());
  try {
    const r = await indexingGuarded(memoryStore(null, '42P01: relation "site_performance_cache" does not exist').store, s, false);
    assertEquals(r.status, "error");
    assertEquals(r.data, undefined);
    assertEquals(net.asked.length, 0);
  } finally {
    net.restore();
  }
});

Deno.test("Google refusing access stops the run early, and no page becomes 'not indexed'", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const many = Array.from({ length: 20 }, (_, i) => `/p${i}`);
  const net = mockFetch(
    usualWorld({
      sitemap: () => new Response(SITEMAP(many), { status: 200 }),
      google: () => jsonRes({ error: { code: 403, message: "You do not own this site, or the inspected URL is not part of this property.", status: "PERMISSION_DENIED" } }, 403),
    }),
  );
  try {
    const r = await indexingGuarded(memoryStore().store, s, false);
    const d = dataOf(r);
    assertEquals(d.google.status, "error");
    assert(d.google.status === "error" && d.google.error.message.startsWith("You do not own this site"));
    assert(net.count("index:inspect") <= 3, `asked Google ${net.count("index:inspect")} times after a 403`);
    assertEquals(d.totals.google.not_indexed, 0);
    assertEquals(d.totals.google.indexed, 0);
    assertEquals(d.totals.google.unreadable + d.totals.google.not_checked, 20);
  } finally {
    net.restore();
  }
});

Deno.test("an HTML shell where the sitemap should be is 'could not be read', not an empty site", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const net = mockFetch(usualWorld({ sitemap: () => new Response("<!doctype html><html><body><div id=root></div></body></html>", { status: 200 }) }));
  try {
    const r = await indexingGuarded(memoryStore().store, s, false);
    assertEquals(r.status, "error");
    assertEquals(r.data, undefined);
    assertEquals(net.count("googleapis"), 0);
    assertEquals(net.count("bing.com"), 0);
  } finally {
    net.restore();
  }
});

Deno.test("an unreadable vault is an error, never 'not connected'; a truly missing key is 'not connected'", async () => {
  const vault: ProviderError = { provider: "MFunding secret store (Supabase vault)", said_by: "provider", step: "rpc get_site_performance_config", http_status: null, message: "permission denied" };
  const net = mockFetch(usualWorld());
  try {
    assertEquals((await indexingGuarded(memoryStore().store, secretsOf({}, vault), false)).status, "error");
    const nc = await indexingGuarded(memoryStore().store, secretsOf({}), false);
    assertEquals(nc.status, "not_connected");
    assertEquals(nc.missing?.map((m) => m.name), ["GOOGLE_SERVICE_ACCOUNT", "BING_WEBMASTER_API_KEY"]);
    assertEquals(net.asked.length, 0);
  } finally {
    net.restore();
  }
});

Deno.test("with only Google connected, Bing rows are 'not checked' and Bing is named as not connected", async () => {
  const sa = await serviceAccount();
  const net = mockFetch(usualWorld());
  try {
    const r = await indexingGuarded(memoryStore().store, secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json }), false);
    const d = dataOf(r);
    assertEquals(d.bing.status, "not_connected");
    assertEquals(d.totals.bing.not_checked, 3);
    assertEquals(d.totals.google.indexed, 1);
    assertEquals(net.count("bing.com"), 0);
  } finally {
    net.restore();
  }
});

Deno.test("a page that could not be read this time keeps its last answer and that answer's date", async () => {
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const seed = memoryStore();
  let net = mockFetch(usualWorld());
  const first = (await indexingGuarded(seed.store, s, false)) as ToolResult<IndexingData>;
  net.restore();
  const firstAt = rowOf(first, "/").google.checked_at;
  const old = new Date(Date.now() - 13 * 3600_000).toISOString();
  const { store } = memoryStore({ ...(seed.row() as IndexingCacheRow), result: { ...first, fetched_at: old }, fetched_at: old, attempts: [] });
  net = mockFetch(usualWorld({ google: () => jsonRes({ error: { code: 503, message: "The service is currently unavailable." } }, 503) }));
  try {
    const r = await indexingGuarded(store, s, false);
    const home = rowOf(r, "/").google;
    assertEquals(home.verdict, "unreadable");
    assertEquals(home.coverage_state, "Submitted and indexed");
    assertEquals(home.checked_at, firstAt);
    assertEquals(dataOf(r).totals.google.indexed, 0);
  } finally {
    net.restore();
  }
});

// ── Bing pacing (after the live ThrottleHost of 2026-12-29) ───────────────────

const bingRefusal = (code: number, name: string) => jsonRes({ ErrorCode: code, Message: `ERROR!!! ${name}` }, 400);
const manyPages = (n: number) => Array.from({ length: n }, (_, i) => `/p${i}`);
const methodOf = (u: string) => new URL(u).pathname.split("/").pop()!;

Deno.test("the shipped pacing is one-at-a-time with a real pause", () => {
  assert(REAL_PACING.pauseMs >= 1000, "pause before each Bing call");
  assert(REAL_PACING.backoffMs >= 5000, "wait after a throttle answer");
  assert(REAL_PACING.deadlineMs <= 100_000, "leaves room under the 150 s gateway limit");
});

Deno.test("Bing is asked one call at a time: crawl records for every page first, search data second", async () => {
  fastPacing();
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  let inFlight = 0;
  let most = 0;
  const net = mockFetch(
    usualWorld({
      sitemap: () => new Response(SITEMAP(manyPages(8)), { status: 200 }),
      google: () => googleAnswer({ verdict: "PASS", coverageState: "Submitted and indexed" }),
      bing: async (url) => {
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 3));
        inFlight--;
        if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [] });
        return jsonRes({ d: url.pathname.endsWith("/GetUrlInfo") ? BING_INFO : { Clicks: 0, Impressions: 0, IsPage: true } });
      },
    }),
  );
  try {
    const r = await indexingGuarded(memoryStore().store, s, false);
    assertEquals(most, 1);
    const order = net.asked.filter((u) => u.includes("bing.com")).map(methodOf);
    assertEquals(order, ["GetCrawlStats", ...Array(8).fill("GetUrlInfo"), ...Array(8).fill("GetUrlTrafficInfo")]);
    assertEquals(dataOf(r).totals.bing.crawled, 8);
    assertEquals(dataOf(r).calls.bing_traffic_deferred, 0);
  } finally {
    net.restore();
  }
});

Deno.test("one ThrottleHost is waited out and asked again; the page is still read and the run goes on", async () => {
  fastPacing();
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  let infoCalls = 0;
  const net = mockFetch(
    usualWorld({
      bing: (url) => {
        if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [] });
        if (url.pathname.endsWith("/GetUrlInfo")) return ++infoCalls === 2 ? bingRefusal(5, "ThrottleHost") : jsonRes({ d: BING_INFO });
        return jsonRes({ d: { Clicks: 0, Impressions: 0, IsPage: true } });
      },
    }),
  );
  try {
    const d = dataOf(await indexingGuarded(memoryStore().store, s, false));
    assertEquals(d.bing.status, "ok");
    assertEquals(d.totals.bing.crawled, 3);
    assertEquals(net.count("GetUrlInfo"), 4);
  } finally {
    net.restore();
  }
});

Deno.test("ThrottleHost twice running ends the Bing run: Bing's words are quoted, and unreached pages are 'not checked', not 'no record'", async () => {
  fastPacing();
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  let infoCalls = 0;
  const net = mockFetch(
    usualWorld({
      sitemap: () => new Response(SITEMAP(manyPages(10)), { status: 200 }),
      google: () => googleAnswer({ verdict: "PASS", coverageState: "Submitted and indexed" }),
      bing: (url) => {
        if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [] });
        if (url.pathname.endsWith("/GetUrlInfo")) return ++infoCalls > 3 ? bingRefusal(5, "ThrottleHost") : jsonRes({ d: BING_INFO });
        return jsonRes({ d: { Clicks: 0, Impressions: 0, IsPage: true } });
      },
    }),
  );
  try {
    const d = dataOf(await indexingGuarded(memoryStore().store, s, false));
    assert(d.bing.status === "error");
    assertEquals(d.bing.error.said_by, "provider");
    assertEquals(d.bing.error.message, '{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}');
    assertEquals(net.count("GetUrlInfo"), 5); // 3 answered, the 4th asked twice, then nothing more
    assertEquals(net.count("GetUrlTrafficInfo"), 0);
    assertEquals(d.totals.bing, { in_search: 0, crawled: 3, discovered: 0, no_record: 0, unreadable: 1, not_checked: 6 });
    assertEquals(d.totals.google.indexed, 10); // Google is untouched by Bing's refusal
  } finally {
    net.restore();
  }
});

Deno.test("GetUrlTrafficInfo UnknownError is asked once more, then shown as NOT READ with Bing's words — never as zero impressions", async () => {
  fastPacing();
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const net = mockFetch(
    usualWorld({
      bing: (url) => {
        if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [] });
        if (url.pathname.endsWith("/GetUrlInfo")) return jsonRes({ d: BING_INFO });
        return url.searchParams.get("url") === U("/") ? jsonRes({ d: { Clicks: 0, Impressions: 0, IsPage: true } }) : bingRefusal(2, "UnknownError");
      },
    }),
  );
  try {
    const r = await indexingGuarded(memoryStore().store, s, false);
    const d = dataOf(r);
    assertEquals(d.bing.status, "ok");
    const about = rowOf(r, "/about").bing;
    assertEquals(about.verdict, "crawled"); // the crawl record stands
    assert(about.traffic && !about.traffic.ok);
    assertEquals(about.traffic.error.said_by, "provider");
    assertEquals(about.traffic.error.message, '{"ErrorCode":2,"Message":"ERROR!!! UnknownError"}');
    assert(about.traffic.error.hint?.includes("not read"));
    assertEquals(rowOf(r, "/").bing.traffic, { ok: true, value: { clicks: 0, impressions: 0 } });
    assertEquals(net.count("GetUrlTrafficInfo"), 5); // 1 + 2×2
  } finally {
    net.restore();
  }
});

Deno.test("search data that did not fit in the time is carried over and asked first in the next reading", async () => {
  fastPacing();
  const sa = await serviceAccount();
  const s = secretsOf({ GOOGLE_SERVICE_ACCOUNT: sa.json, BING_WEBMASTER_API_KEY: BING_KEY });
  const seed = memoryStore();
  const world = (cutAfter: number) => {
    let traffic = 0;
    return usualWorld({
      sitemap: () => new Response(SITEMAP(manyPages(6)), { status: 200 }),
      google: () => googleAnswer({ verdict: "PASS", coverageState: "Submitted and indexed" }),
      bing: (url) => {
        if (url.pathname.endsWith("/GetCrawlStats")) return jsonRes({ d: [] });
        if (url.pathname.endsWith("/GetUrlInfo")) return jsonRes({ d: BING_INFO });
        if (++traffic === cutAfter) bingPacing.deadlineMs = -1; // time runs out after this answer
        return jsonRes({ d: { Clicks: 0, Impressions: 3, IsPage: true } });
      },
    });
  };
  let net = mockFetch(world(2));
  const first = (await indexingGuarded(seed.store, s, false)) as ToolResult<IndexingData>;
  net.restore();
  try {
    assertEquals(dataOf(first).calls.bing_traffic_deferred, 4);
    assertEquals(dataOf(first).totals.bing, { in_search: 2, crawled: 4, discovered: 0, no_record: 0, unreadable: 0, not_checked: 0 });
    const unread = dataOf(first).rows.filter((x) => x.bing.traffic === null).map((x) => x.url);
    assertEquals(unread.length, 4);
    // A reading that left pages unreached is not kept for 12 hours: 20 minutes later it is taken again.
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    const { store } = memoryStore({ ...(seed.row() as IndexingCacheRow), result: { ...first, fetched_at: old }, fetched_at: old });
    fastPacing();
    net = mockFetch(world(99));
    const second = await indexingGuarded(store, s, false);
    const asked = net.asked.filter((u) => u.includes("GetUrlTrafficInfo")).map((u) => new URL(u).searchParams.get("url"));
    assertEquals(asked.slice(0, 4).sort(), [...unread].sort());
    assertEquals(dataOf(second).totals.bing.in_search, 6);
    assertEquals(dataOf(second).calls.bing_traffic_deferred, 0);
  } finally {
    net.restore();
    fastPacing();
  }
});
