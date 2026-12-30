// deno test --allow-read supabase/functions/search-demand/search_demand_test.ts
// (--allow-read is for the two seed tests, which compare the migration with the growth/ files; no network permission is given.)
//
// Every provider answer here is MOCKED (globalThis.fetch is replaced). No real
// key is used and no real provider is called. The answers are shaped like the
// JSON samples in Microsoft's and Google's references; whether the live APIs
// answer exactly like this is what these tests cannot show.

import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1";
import {
  BING,
  bingClient,
  bingKeywordStats,
  cleanPhrase,
  noBingKey,
  parseBingSiteQueries,
  parseGscQueries,
  parseKeywords,
  parseKeywordStats,
  phraseKey,
  type ProviderError,
  ProviderFailure,
  type Secrets,
} from "./providers.ts";
import { debtReliefWorded, demandFor, googleAdsCell, type GoogleAdsFigures, googleAdsSentence, grainDays, hot, ideas, type KeywordRow, keywordViews, loanWordedAdvance, type OwnSource, rangeFloor, relatedViews } from "./analysis.ts";
import { BING_CALLS_PER_DAY, BING_CALLS_PER_RUN, BREAKER, CONCURRENCY, lookup, type ReadingInsert, refresh, relatedWindows, type RunRow, type Store } from "./refresh.ts";

const KEY = "0123456789abcdef0123456789abcdef";
const NOW = Date.parse("2026-12-29T12:00:00Z");

function secrets(values: Record<string, string>, unreadable: Secrets["unreadable"] = null): Secrets {
  return { get: (n) => values[n], unreadable, values: () => Object.entries(values).filter(([n]) => /KEY|TOKEN/.test(n)).map(([, v]) => v) };
}

const bingDateOf = (day: string) => `/Date(${Date.parse(`${day}T00:00:00Z`)}+0000)/`;
const stat = (day: string, impressions: unknown, broad: unknown = 0) => ({ __type: "KeywordStats:#Microsoft.Bing.Webmaster.Api", Query: "x", Date: bingDateOf(day), Impressions: impressions, BroadImpressions: broad });

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;
/** Replace fetch for one test; returns the URLs asked for. */
function mockFetch(handler: Handler): { urls: string[]; restore: () => void } {
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    urls.push(u.href);
    return Promise.resolve(handler(u, init));
  }) as typeof fetch;
  return { urls, restore: () => (globalThis.fetch = real) };
}
const ok = (d: unknown) => new Response(JSON.stringify({ d }), { status: 200 });

function keyword(phrase: string, extra: Partial<KeywordRow> = {}): KeywordRow {
  return {
    id: `id-${phraseKey(phrase)}`, phrase, phrase_key: phraseKey(phrase), language: "en", source: "map", status: "tracked", cluster: null, other_queries: [], intent: null, page_type: null,
    target_url: null, page_state: "unknown", demand_evidence: null, difficulty: null, difficulty_evidence: null, click_risk: null, plan_month: null, map_score: null, map_note: null,
    needs_ruling: false, ruling_option_a: null, ruling_option_b: null, bing_status: null, bing_error: null, bing_read_at: null, bing_ok_at: null, related_read_at: null, created_at: "2026-12-29T00:00:00Z", ...extra,
  };
}

interface Mem extends Store {
  runs: RunRow[];
  keywords: KeywordRow[];
  readings: ReadingInsert[];
  seen: string[];
  fail: Partial<Record<"recentRuns" | "startRun" | "saveReadings" | "trackedKeywords", string>>;
}
function memStore(keywords: KeywordRow[], runs: RunRow[] = []): Mem {
  const m: Mem = {
    runs, keywords, readings: [], seen: [], fail: {},
    recentRuns: (since) => Promise.resolve(m.fail.recentRuns ? { rows: null, error: m.fail.recentRuns } : { rows: m.runs.filter((r) => r.started_at >= since), error: null }),
    startRun: (run) => {
      if (m.fail.startRun) return Promise.resolve({ id: null, error: m.fail.startRun });
      const id = `run-${m.runs.length + 1}`;
      m.runs.push({ id, kind: run.kind, started_at: run.started_at, finished_at: null, bing_calls: run.bing_calls, google_calls: 0, sources: null });
      return Promise.resolve({ id, error: null });
    },
    finishRun: (id, patch) => {
      Object.assign(m.runs.find((r) => r.id === id)!, patch);
      return Promise.resolve(null);
    },
    trackedKeywords: () => Promise.resolve(m.fail.trackedKeywords ? { rows: null, error: m.fail.trackedKeywords } : { rows: m.keywords, error: null }),
    saveReadings: (rows) => {
      if (m.fail.saveReadings) return Promise.resolve(m.fail.saveReadings);
      m.readings.push(...rows);
      return Promise.resolve(null);
    },
    markKeyword: (id, patch) => {
      Object.assign(m.keywords.find((k) => k.id === id)!, patch);
      return Promise.resolve(null);
    },
    noteSeen: (_p, rows) => {
      m.seen.push(...rows.map((r) => r.phrase_key));
      return Promise.resolve(null);
    },
    statsAnchor: () => Promise.resolve({ anchor: m.readings.filter((r) => r.provider === "bing_keyword_stats").map((r) => r.period_start).sort().at(-1) ?? null, error: null }),
  };
  return m;
}

// ── Parsing ──────────────────────────────────────────────────────────────────

Deno.test("GetKeywordStats rows are read by Bing's own date, oldest first", () => {
  const rows = parseKeywordStats([stat("2026-12-13", 40, 900), stat("2026-11-29", 10, 300), stat("2026-12-06", 25, 500)]);
  assertEquals(rows, [
    { date: "2026-11-29", impressions: 10, broad_impressions: 300 },
    { date: "2026-12-06", impressions: 25, broad_impressions: 500 },
    { date: "2026-12-13", impressions: 40, broad_impressions: 900 },
  ]);
});

Deno.test("a KeywordStats row that is not a number fails the read — it is never read as 0", () => {
  assertThrows(() => parseKeywordStats([stat("2026-12-13", null)]), Error, "expected a number");
  assertThrows(() => parseKeywordStats([stat("2026-12-13", "many")]), Error, "expected a number");
  assertThrows(() => parseKeywordStats([{ Query: "x", Impressions: 5, BroadImpressions: 5 }]), Error, "/Date(ms)/");
  assertThrows(() => parseKeywordStats([stat("2026-12-13", 5), stat("2026-12-13", 6)]), Error, "two different rows");
});

Deno.test("related keywords: most-searched first; a row without a phrase fails the read", () => {
  const rows = parseKeywords([
    { Query: "small one", Impressions: 3, BroadImpressions: 30 },
    { Query: " big one ", Impressions: 300, BroadImpressions: 900 },
  ]);
  assertEquals(rows.map((r) => r.phrase), ["big one", "small one"]);
  assertThrows(() => parseKeywords([{ Impressions: 3, BroadImpressions: 30 }]), Error, "without a Query");
});

Deno.test("our own Bing queries are summed over the newest 28 days Bing reported", () => {
  const q = (day: string, query: string, clicks: number, impressions: number, pos: number) => ({ Date: bingDateOf(day), Query: query, Clicks: clicks, Impressions: impressions, AvgImpressionPosition: pos, AvgClickPosition: pos });
  const got = parseBingSiteQueries([q("2026-12-20", "Factor Rate", 1, 10, 4), q("2026-12-13", "factor rate", 0, 30, 8), q("2026-10-01", "factor rate", 9, 999, 1)], 28);
  assertEquals(got.window, { start: "2026-11-23", end: "2026-12-20" });
  assertEquals(got.rows, [{ phrase: "Factor Rate", clicks: 1, impressions: 40, position: 7 }]);
  assertEquals(parseBingSiteQueries([], 28), { rows: [], window: null });
});

Deno.test("Search Console: no 'rows' means nothing to report; a bad row fails the read", () => {
  assertEquals(parseGscQueries({ responseAggregationType: "byProperty" }), []);
  assertEquals(parseGscQueries({ rows: [{ keys: ["factor rate"], clicks: 1, impressions: 12, ctr: 0.08, position: 9.5 }] }), [{ phrase: "factor rate", clicks: 1, impressions: 12, position: 9.5 }]);
  assertThrows(() => parseGscQueries({ rows: [{ keys: ["x"], clicks: 1, impressions: null, position: 2 }] }), Error, "expected a number");
  assertThrows(() => parseGscQueries({ rows: "none" }), Error, "not a list");
});

Deno.test("phrases are cleaned and refused in plain words", () => {
  assertEquals(cleanPhrase("  Factor   Rate  "), { ok: true, phrase: "Factor Rate" });
  assertEquals(phraseKey("  Préstamo   PARA negocio "), "préstamo para negocio");
  assert(!cleanPhrase("a").ok);
  assert(!cleanPhrase("x\ny").ok);
  assert(!cleanPhrase("https://example.com/x").ok);
  assert(!cleanPhrase(42).ok);
});

// ── Redaction ────────────────────────────────────────────────────────────────

Deno.test("the Bing key never appears in an error, even when Bing echoes the request", async () => {
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  const f = mockFetch((u) => new Response(JSON.stringify({ ErrorCode: 3, Message: `ERROR!!! InvalidApiKey for ${u.href}` }), { status: 400 }));
  try {
    const e = await assertRejects(() => bingKeywordStats(bingClient(KEY, s, { used: 0, max: 5 }), "factor rate", "en"), ProviderFailure);
    assertEquals(e.detail.said_by, "provider");
    assertEquals(e.detail.http_status, 400);
    assert(e.detail.message.startsWith("ERROR!!! InvalidApiKey"), e.detail.message);
    assert(!JSON.stringify(e.detail).includes(KEY), "key leaked into the error");
    assert(f.urls[0].includes(`apikey=${KEY}`), "the key should travel only in the request itself");
  } finally {
    f.restore();
  }
});

Deno.test("a network failure that quotes the URL is scrubbed, and is OUR words", async () => {
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  const real = globalThis.fetch;
  globalThis.fetch = ((input: string) => Promise.reject(new TypeError(`error sending request for url (${input})`))) as unknown as typeof fetch;
  try {
    const e = await assertRejects(() => bingKeywordStats(bingClient(KEY, s, { used: 0, max: 5 }), "factor rate", "en"), ProviderFailure);
    assertEquals(e.detail.said_by, "us");
    assert(!e.detail.message.includes(KEY), e.detail.message);
    assert(e.detail.message.includes("[redacted]"));
  } finally {
    globalThis.fetch = real;
  }
  assertEquals(noBingKey("GET /x?q=a&apikey=SOMETHINGELSE&z=1 failed", KEY), "GET /x?q=a&apikey=[redacted]&z=1 failed");
});

Deno.test("Bing 200 answers: null list is empty; an error object is Bing's words; anything else is ours", async () => {
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  let body = '{"d":null}';
  const f = mockFetch(() => new Response(body, { status: 200 }));
  try {
    assertEquals(await bingKeywordStats(bingClient(KEY, s, { used: 0, max: 9 }), "x y", "en"), []);
    body = '{"ErrorCode":2,"Message":"ERROR!!! NotAuthorized"}';
    const a = await assertRejects(() => bingKeywordStats(bingClient(KEY, s, { used: 0, max: 9 }), "x y", "en"), ProviderFailure);
    assertEquals([a.detail.said_by, a.detail.message], ["provider", "ERROR!!! NotAuthorized"]);
    body = '{"unexpected":true}';
    const b = await assertRejects(() => bingKeywordStats(bingClient(KEY, s, { used: 0, max: 9 }), "x y", "en"), ProviderFailure);
    assertEquals(b.detail.said_by, "us");
    body = "<html>gateway</html>";
    const c = await assertRejects(() => bingKeywordStats(bingClient(KEY, s, { used: 0, max: 9 }), "x y", "en"), ProviderFailure);
    assertEquals(c.detail.said_by, "us");
  } finally {
    f.restore();
  }
});

Deno.test("the call budget is counted before the call and refuses the next one", async () => {
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  const f = mockFetch(() => ok([]));
  try {
    const budget = { used: 0, max: 1 };
    const bing = bingClient(KEY, s, budget);
    await bingKeywordStats(bing, "one", "en");
    const e = await assertRejects(() => bingKeywordStats(bing, "two", "en"), ProviderFailure);
    assertEquals(e.detail.said_by, "us");
    assert(e.detail.step.endsWith("(not sent)"));
    assertEquals(f.urls.length, 1);
  } finally {
    f.restore();
  }
});

// ── The reading: could-not-be-read is never a zero ───────────────────────────

Deno.test("a reading keeps read / empty / refused apart, and saves no figure for a refused phrase", async () => {
  const store = memStore([keyword("factor rate"), keyword("refused phrase"), keyword("nobody searches this")]);
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  const f = mockFetch((u) => {
    const q = u.searchParams.get("q");
    if (u.pathname.endsWith("/GetKeywordStats")) {
      if (q === "factor rate") return ok([stat("2026-12-06", 25, 500), stat("2026-12-13", 40, 900)]);
      if (q === "refused phrase") return new Response(JSON.stringify({ ErrorCode: 14, Message: "ERROR!!! ThrottleUser" }), { status: 400 });
      return ok([]);
    }
    if (u.pathname.endsWith("/GetRelatedKeywords")) {
      if (q === "refused phrase") return new Response("Service Unavailable", { status: 503 });
      const recent = u.searchParams.get("startDate") === relatedWindows(NOW).recent.start;
      return ok(q === "factor rate" ? [{ Query: "factor rate calculator", Impressions: recent ? 90 : 50, BroadImpressions: 200 }, ...(recent ? [{ Query: "factor rate vs apr", Impressions: 30, BroadImpressions: 60 }] : [])] : []);
    }
    if (u.pathname.endsWith("/GetQueryStats")) return new Response(JSON.stringify({ ErrorCode: 8, Message: "ERROR!!! NotAuthorized" }), { status: 400 });
    return new Response("unexpected", { status: 500 });
  });
  try {
    const run = await refresh(store, s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assert(run.ok && !run.refused);

    const k = run.sources.bing_keywords!;
    assertEquals([k.status, k.read, k.empty, k.failed, k.not_attempted, k.calls], ["partial", 1, 1, 1, 0, 3]);
    assertEquals([k.error!.said_by, k.error!.message, k.error!.http_status], ["provider", "ERROR!!! ThrottleUser", 400]);

    const by = Object.fromEntries(store.keywords.map((x) => [x.phrase, x]));
    assertEquals(by["factor rate"].bing_status, "ok");
    assertEquals(by["nobody searches this"].bing_status, "ok_empty");
    assertEquals(by["refused phrase"].bing_status, "error");
    assertEquals((by["refused phrase"].bing_error as ProviderError).message, "ERROR!!! ThrottleUser");
    assertEquals(by["refused phrase"].bing_ok_at, null);

    // The refused phrase and the empty phrase have NO saved figures at all — not a row of zeros.
    const statRows = store.readings.filter((r) => r.provider === "bing_keyword_stats");
    assertEquals(statRows.map((r) => [r.phrase_key, r.period_start, r.impressions]), [["factor rate", "2026-12-06", 25], ["factor rate", "2026-12-13", 40]]);

    const rel = run.sources.bing_related!;
    assertEquals([rel.status, rel.read, rel.empty, rel.failed, rel.calls], ["partial", 1, 1, 1, 5]);
    assertEquals(rel.error!.message, "Service Unavailable");
    assertEquals(store.readings.filter((r) => r.provider === "bing_related").length, 3);

    const site = run.sources.bing_site!;
    assertEquals([site.status, site.error!.said_by, site.error!.message], ["error", "provider", "ERROR!!! NotAuthorized"]);
    assertEquals(store.readings.filter((r) => r.provider === "bing_site_queries").length, 0);

    // Search Console has no key in this test: not connected, and named — not an error, not a zero.
    assertEquals([run.sources.gsc!.status, run.sources.gsc!.missing![0].name], ["not_connected", "GOOGLE_SERVICE_ACCOUNT"]);

    assertEquals(run.bing_calls, 3 + 5 + 1);
    assertEquals(store.runs[0].bing_calls, 9, "the reserved allowance is replaced by the real count");
    assert(!JSON.stringify([run, store.runs, store.keywords, store.readings]).includes(KEY), "key leaked into what is saved or returned");

    // …and the page built from that: three different cells, one figure.
    const never: OwnSource = { state: "never_read" };
    const views = keywordViews(store.keywords, statRows.map((r) => ({ phrase_key: r.phrase_key, period_start: r.period_start, impressions: r.impressions!, broad_impressions: r.broad_impressions! })), "2026-12-13", never, never);
    const cell = Object.fromEntries(views.map((v) => [v.phrase, v.bing]));
    assertEquals(cell["factor rate"].state, "ok");
    assertEquals(cell["nobody searches this"].state, "empty");
    assertEquals(cell["refused phrase"].state, "unreadable");
    assert(!("demand" in cell["refused phrase"]) && !("demand" in cell["nobody searches this"]));
  } finally {
    f.restore();
  }
});

Deno.test("if the call count cannot be read, or the run cannot be recorded, Bing is not asked", async () => {
  const s = secrets({ BING_WEBMASTER_API_KEY: KEY });
  const f = mockFetch(() => ok([]));
  try {
    const a = memStore([keyword("factor rate")]);
    a.fail.recentRuns = "42P01: relation \"search_demand_runs\" does not exist";
    const ra = await refresh(a, s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals([ra.ok, ra.refused!.said_by, ra.refused!.message], [false, "provider", "42P01: relation \"search_demand_runs\" does not exist"]);

    const b = memStore([keyword("factor rate")]);
    b.fail.startRun = "permission denied";
    const rb = await refresh(b, s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assert(rb.refused && rb.refused.hint!.includes("NOT asked"));

    const c = memStore([keyword("factor rate")], [{ id: "old", kind: "weekly", started_at: new Date(NOW - 3_600_000).toISOString(), finished_at: null, bing_calls: BING_CALLS_PER_DAY - BING_CALLS_PER_RUN + 1, google_calls: 0, sources: null }]);
    const rc = await refresh(c, s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assert(rc.refused && rc.refused.said_by === "us" && rc.refused.message.includes("Bing was not asked"));

    const d = memStore([keyword("factor rate")], [{ id: "old", kind: "weekly", started_at: new Date(NOW - 3_600_000).toISOString(), finished_at: null, bing_calls: 5, google_calls: 0, sources: null }]);
    const rd = await refresh(d, s, { kind: "manual", triggeredBy: "u1", now: () => NOW });
    assert(rd.refused && rd.refused.message.includes("No provider was asked"));

    assertEquals(f.urls.length, 0, "no provider call may have been made");
  } finally {
    f.restore();
  }
});

Deno.test("no key is 'not connected'; an unreadable vault is an error, never 'not connected'", async () => {
  const f = mockFetch(() => ok([]));
  try {
    const a = await refresh(memStore([keyword("factor rate")]), secrets({}), { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals([a.sources.bing_keywords!.status, a.sources.bing_keywords!.missing![0].name], ["not_connected", "BING_WEBMASTER_API_KEY"]);
    const vault: ProviderError = { provider: "MFunding secret store (Supabase vault)", said_by: "provider", step: "rpc get_site_performance_config", http_status: null, message: "permission denied for function" };
    const store = memStore([keyword("factor rate")]);
    const b = await refresh(store, secrets({}, vault), { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals([b.sources.bing_keywords!.status, b.sources.bing_keywords!.error!.message], ["error", "permission denied for function"]);
    assertEquals(b.sources.gsc!.status, "error");
    assertEquals(store.keywords[0].bing_status, null, "a phrase that was never asked is not marked as read");
    assertEquals(f.urls.length, 0);
  } finally {
    f.restore();
  }
});

Deno.test("repeated refusals stop the run early instead of spending the whole allowance", async () => {
  const store = memStore(Array.from({ length: 40 }, (_, i) => keyword(`phrase ${String(i).padStart(2, "0")}`)));
  const f = mockFetch(() => new Response(JSON.stringify({ ErrorCode: 3, Message: "ERROR!!! InvalidApiKey" }), { status: 400 }));
  try {
    const run = await refresh(store, secrets({ BING_WEBMASTER_API_KEY: KEY }), { kind: "weekly", triggeredBy: null, now: () => NOW });
    const k = run.sources.bing_keywords!;
    assertEquals(k.status, "error");
    assert(k.failed >= BREAKER && k.failed <= BREAKER + CONCURRENCY, `failed ${k.failed}`);
    assertEquals(k.failed + k.not_attempted, 40);
    assert(f.urls.length <= BREAKER + CONCURRENCY, `made ${f.urls.length} calls`);
    assertEquals(run.sources.bing_site!.status, "not_attempted");
    // Phrases that were not asked keep "never asked" — they are not marked failed or empty.
    assertEquals(store.keywords.filter((x) => x.bing_status === null).length, k.not_attempted);
  } finally {
    f.restore();
  }
});

Deno.test("Bing read but not saved is reported as not shown, attributed to the database", async () => {
  const store = memStore([keyword("factor rate")]);
  store.fail.saveReadings = "23514: check constraint violated";
  const f = mockFetch((u) => (u.pathname.endsWith("/GetKeywordStats") ? ok([stat("2026-12-13", 40, 900)]) : ok([])));
  try {
    const run = await refresh(store, secrets({ BING_WEBMASTER_API_KEY: KEY }), { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals(run.sources.bing_keywords!.status, "error");
    assertEquals(run.sources.bing_keywords!.error!.message, "23514: check constraint violated");
    assertEquals(store.keywords[0].bing_status, "error");
  } finally {
    f.restore();
  }
});

Deno.test("Search Console refusing is quoted as Google's words; its queries are saved when it answers", async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
  const sa = JSON.stringify({ type: "service_account", client_email: "reader@example.iam.gserviceaccount.com", private_key: pem, private_key_id: "kid-1234567890" });
  const s: Secrets = { get: (n) => (n === "GOOGLE_SERVICE_ACCOUNT" ? sa : undefined), unreadable: null, values: () => [pem, "kid-1234567890"] };
  let refuse = true;
  const f = mockFetch((u) => {
    if (u.hostname === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "ya29.test-token", expires_in: 3600 }), { status: 200 });
    if (refuse) return new Response(JSON.stringify({ error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:mfunding.net'." } }), { status: 403 });
    return new Response(JSON.stringify({ rows: [{ keys: ["Factor Rate"], clicks: 2, impressions: 31, ctr: 0.06, position: 11.2 }] }), { status: 200 });
  });
  try {
    const a = await refresh(memStore([keyword("factor rate")]), s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals([a.sources.gsc!.status, a.sources.gsc!.error!.said_by, a.sources.gsc!.error!.http_status], ["error", "provider", 403]);
    assert(a.sources.gsc!.error!.message.startsWith("User does not have sufficient permission"));
    assertEquals(a.sources.bing_keywords!.status, "not_connected");

    refuse = false;
    const store = memStore([keyword("factor rate")]);
    const b = await refresh(store, s, { kind: "weekly", triggeredBy: null, now: () => NOW });
    assertEquals([b.sources.gsc!.status, b.sources.gsc!.read], ["ok", 1]);
    assertEquals(b.sources.gsc!.window, { start: "2026-11-30", end: "2026-12-27" });
    assertEquals(store.readings.map((r) => [r.provider, r.phrase_key, r.impressions, r.clicks, r.position]), [["gsc_queries", "factor rate", 31, 2, 11.2]]);
    assertEquals(store.seen, ["factor rate"]);
  } finally {
    f.restore();
  }
});

Deno.test("look-up: one part can fail without blanking the other, and it spends two calls", async () => {
  const store = memStore([]);
  const f = mockFetch((u) => (u.pathname.endsWith("/GetKeywordStats") ? ok([stat("2026-11-15", 10), stat("2026-12-13", 40)]) : new Response(JSON.stringify({ Message: "ERROR!!! InvalidParameter" }), { status: 400 })));
  try {
    const r = await lookup(store, secrets({ BING_WEBMASTER_API_KEY: KEY }), "factor rate", "en", "u1", () => NOW);
    assert(r.stats?.ok && r.stats.value.demand);
    assertEquals([r.stats.value.demand.recent, r.stats.value.demand.prior, r.stats.value.demand.change_ratio], [40, 10, 3]);
    assert(r.related && !r.related.ok);
    assertEquals([r.related.error.said_by, r.related.error.message], ["provider", "ERROR!!! InvalidParameter"]);
    assertEquals([r.bing_calls, store.runs[0].kind, store.runs[0].bing_calls], [2, "lookup", 2]);

    const none = await lookup(memStore([]), secrets({}), "factor rate", "en", "u1", () => NOW);
    assertEquals([none.stats, none.missing![0].name], [null, "BING_WEBMASTER_API_KEY"]);
  } finally {
    f.restore();
  }
});

// ── Analysis ─────────────────────────────────────────────────────────────────

Deno.test("demand: four weeks against the four before; a missing period is null, not 0", () => {
  const rows = [
    { date: "2026-10-25", impressions: 10, broad_impressions: 0 },
    { date: "2026-11-01", impressions: 10, broad_impressions: 0 },
    { date: "2026-11-22", impressions: 30, broad_impressions: 100 },
    { date: "2026-12-13", impressions: 50, broad_impressions: 200 },
  ];
  const d = demandFor(rows, "2026-12-13");
  assertEquals([d.recent, d.broad_recent, d.recent_rows, d.prior, d.prior_rows, d.change, d.change_ratio], [80, 300, 2, 20, 2, 60, 3]);
  assertEquals(d.no_trend_reason, null);
  assertEquals(grainDays(rows.map((r) => r.date)), 21);

  const noPrior = demandFor(rows.slice(2), "2026-12-13");
  assertEquals([noPrior.recent, noPrior.prior, noPrior.change, noPrior.change_ratio], [80, null, null, null]);
  assert(noPrior.no_trend_reason!.includes("nothing to compare"));

  // Bing's newest row for this phrase is old: the recent figure is unknown, not zero.
  const stale = demandFor(rows.slice(0, 2), "2026-12-13");
  assertEquals([stale.recent, stale.newest_for_phrase], [null, "2026-11-01"]);
  assertEquals(demandFor([{ date: "2026-12-13", impressions: 5, broad_impressions: 0 }, { date: "2026-11-15", impressions: 0, broad_impressions: 0 }], "2026-12-13").change_ratio, null);
});

Deno.test("our own position: read-with-no-row, unreadable and not-connected are three different cells", () => {
  const k = [keyword("factor rate", { bing_status: "ok", bing_read_at: "t" }), keyword("advance cost")];
  const good: OwnSource = { state: "ok", at: "2026-12-28T09:15:00Z", window: { start: "2026-11-30", end: "2026-12-27" }, rows: new Map([["factor rate", { impressions: 31, clicks: 2, position: 11.2 }]]), truncated: false };
  const bad: OwnSource = { state: "unreadable", at: "2026-12-28T09:15:00Z", error: { provider: "Google Search Console API", said_by: "provider", step: "searchAnalytics.query", http_status: 403, message: "nope" } };
  const v = keywordViews(k, [{ phrase_key: "factor rate", period_start: "2026-12-13", impressions: 40, broad_impressions: 90 }], "2026-12-13", good, bad);
  assertEquals(v[0].google, { state: "ok", at: "2026-12-28T09:15:00Z", window: { start: "2026-11-30", end: "2026-12-27" }, impressions: 31, clicks: 2, position: 11.2 });
  assertEquals(v[1].google.state, "no_row");
  assertEquals(v[0].bing_site.state, "unreadable");
  assertEquals(keywordViews(k, [], null, { state: "not_connected", missing: [] }, { state: "never_read" })[1].google.state, "not_connected");
  assertEquals(v[1].bing.state, "never_read");
});

Deno.test("a failed re-read keeps the older figure as 'last good', never as current", () => {
  const err: ProviderError = { provider: BING, said_by: "provider", step: "GetKeywordStats", http_status: 400, message: "ERROR!!! ThrottleUser" };
  const k = keyword("factor rate", { bing_status: "error", bing_error: err, bing_read_at: "2026-12-28T09:15:00Z", bing_ok_at: "2026-12-21T09:15:00Z" });
  const v = keywordViews([k], [{ phrase_key: "factor rate", period_start: "2026-12-13", impressions: 40, broad_impressions: 90 }], "2026-12-13", { state: "never_read" }, { state: "never_read" })[0];
  assert(v.bing.state === "unreadable");
  assertEquals([v.bing.error.message, v.bing.last_good?.at, v.bing.last_good?.demand.recent], ["ERROR!!! ThrottleUser", "2026-12-21T09:15:00Z", 40]);
});

Deno.test("what's hot ranks real rises; a phrase missing from the earlier list is 'newly listed', not a rise", () => {
  const w = relatedWindows(NOW);
  const r = (phrase: string, win: { start: string; end: string }, impressions: number) => ({ phrase, phrase_key: phraseKey(phrase), scope: "factor rate", period_start: win.start, period_end: win.end, impressions, broad_impressions: impressions * 2 });
  const related = relatedViews(
    [r("factor rate calculator", w.recent, 90), r("factor rate calculator", w.prior, 50), r("factor rate vs apr", w.recent, 30), r("falling phrase", w.recent, 5), r("falling phrase", w.prior, 50), r("merchant cash advance loan", w.recent, 70), r("merchant cash advance loan", w.prior, 10)],
    w.recent, w.prior, new Map([["factor rate", "Factor rate"]]), new Set(["factor rate"]),
  );
  const tracked = keywordViews(
    [keyword("factor rate", { bing_status: "ok", bing_read_at: "t" })],
    [{ phrase_key: "factor rate", period_start: "2026-11-15", impressions: 100, broad_impressions: 0 }, { phrase_key: "factor rate", period_start: "2026-12-13", impressions: 400, broad_impressions: 0 }],
    "2026-12-13", { state: "never_read" }, { state: "never_read" },
  );
  const h = hot(tracked, related, w);
  assertEquals(h.rising.map((x) => [x.phrase, x.change, x.kind]), [["factor rate", 300, "tracked"], ["merchant cash advance loan", 60, "related"], ["factor rate calculator", 40, "related"]]);
  assertEquals(h.newly_listed.map((x) => x.phrase), ["factor rate vs apr"]);
  assertEquals(h.rising[1].related_to, ["Factor rate"]);
  // The searcher's own wording is flagged, not hidden and not adopted.
  assertEquals(h.rising[1].flags.loan_worded_advance, true);
  assertEquals([loanWordedAdvance("business term loan"), loanWordedAdvance("MCA loan calculator"), loanWordedAdvance("merchant cash advance cost")], [false, true, false]);
  assertEquals([debtReliefWorded("mca debt relief"), debtReliefWorded("merchant cash advance cost")], [true, false]);
});

Deno.test("ideas carry their evidence, never invent a figure, and leave debt-relief wording out", () => {
  const never: OwnSource = { state: "never_read" };
  const views = keywordViews(
    [
      keyword("how many NSFs is too many for business funding", { intent: "problem", page_type: "guide section or own page", page_state: "missing", target_url: "new /resources/nsfs-and-negative-days", demand_evidence: "WebSearch 2026-12-29: broker blogs", map_score: 23 }),
      keyword("factor rate to APR calculator", { intent: "learn + calculate", page_type: "tool + guide", page_state: "exists", target_url: "/calculators/advance-cost", bing_status: "ok", bing_read_at: "t" }),
      keyword("business funding Miami", { intent: "buy / local", page_type: "one market page with real local content" }),
    ],
    [{ phrase_key: "factor rate to apr calculator", period_start: "2026-12-13", impressions: 120, broad_impressions: 300 }],
    "2026-12-13", never, never,
  );
  const w = relatedWindows(NOW).recent;
  const rel = relatedViews(
    [
      { phrase: "what is a factor rate", phrase_key: "what is a factor rate", scope: "factor rate to apr calculator", period_start: w.start, period_end: w.end, impressions: 800, broad_impressions: 900 },
      { phrase: "mca debt settlement", phrase_key: "mca debt settlement", scope: "factor rate to apr calculator", period_start: w.start, period_end: w.end, impressions: 5000, broad_impressions: 9000 },
    ],
    w, relatedWindows(NOW).prior, new Map([["factor rate to apr calculator", "factor rate to APR calculator"]]), new Set(views.map((v) => phraseKey(v.phrase))),
  );
  const i = ideas(views, rel, w);
  assertEquals(i.guide.map((x) => [x.phrase, x.bing_recent]), [["what is a factor rate", 800], ["how many NSFs is too many for business funding", null]]);
  assertEquals(i.tool.map((x) => [x.phrase, x.bing_recent]), [["factor rate to APR calculator", 120]]);
  assertEquals(i.ad.map((x) => x.phrase), ["business funding Miami"]);
  assert(i.guide[1].evidence.some((e) => e.startsWith("No Bing search figure")), "a phrase with no figure says so");
  assert(i.guide[1].evidence.some((e) => e.includes("no page for it yet")));
  assert(i.tool[0].evidence[0].includes("120 searches in the four weeks to 2026-12-13"));
  assert(![...i.guide, ...i.tool, ...i.ad].some((x) => x.phrase.includes("debt")));
});

Deno.test("limits add up: one reading is bounded", () => {
  assertEquals(BING_CALLS_PER_RUN, 145);
  assert(BING_CALLS_PER_RUN * 2 < BING_CALLS_PER_DAY);
});

// ── Google Keyword Planner figures (looked up by hand) ───────────────────────

const G = (over: Partial<GoogleAdsFigures> = {}): GoogleAdsFigures => ({ volume_range: "1K-10K", competition: "Medium", bid_low: 50, bid_high: 280, period: { start: "2025-12-01", end: "2026-11-30" }, looked_up: "2026-12-29", label: "Google Keyword Planner — looked up by hand 2026-12-29, ranges not exact counts", ...over });

Deno.test("Google figures: a phrase that was not looked up is 'not looked up', never a zero or an empty range", () => {
  const all = new Map([["same day business funding", G()]]);
  assertEquals(googleAdsCell(all, "same day business funding").state, "ok");
  assertEquals(googleAdsCell(all, "factor rate"), { state: "no_row" });
  assertEquals(googleAdsCell(new Map(), "factor rate"), { state: "none_loaded" });
  assertEquals(googleAdsCell(null, "factor rate"), { state: "none_loaded" });
  assertEquals(["10-100", "100-1K", "1K-10K", "10K-100K", "100K-1M", "nonsense"].map(rangeFloor), [10, 100, 1000, 10000, 100000, -1]);
});

Deno.test("Google figures in words: the range stays a range, the bid is Google's and not our cost, a missing bid says so", () => {
  const withBid = googleAdsSentence(G());
  assert(withBid.includes("1K-10K searches a month"), withBid);
  assert(withBid.includes("a range, not an exact count"));
  assert(withBid.includes("$50.00 to $280.00 a click"));
  assert(withBid.includes("a high bid means advertisers pay a lot for each click"));
  assert(withBid.includes("not a forecast of what we would pay"));
  const low = googleAdsSentence(G({ bid_low: 2.25, bid_high: 9.55 }));
  assert(!low.includes("a high bid means"), low);
  const none = googleAdsSentence(G({ bid_low: null, bid_high: null, volume_range: "10-100", competition: "Low" }));
  assert(none.includes("Google gave no bid figure") && !none.includes("$"), none);
});

Deno.test("ad-test ideas use the bid range when there is one and say so when there is not", () => {
  const never: OwnSource = { state: "never_read" };
  const ads = new Map([["same day business funding", G()], ["business funding miami", G({ volume_range: "10-100", competition: "High", bid_low: null, bid_high: null })], ["freight factoring", G({ volume_range: "100-1K", bid_low: 14, bid_high: 102 })]]);
  const views = keywordViews(
    [
      keyword("business funding Miami", { intent: "buy / local" }),
      keyword("same day business funding", { source: "google_planner" }),
      keyword("freight factoring", { source: "google_planner" }),
      keyword("equipment financing for restaurants", { intent: "buy" }),
    ],
    [], null, never, never, ads,
  );
  const ad = ideas(views, [], null).ad;
  // Bigger Google range first; a phrase with no Google figure last.
  assertEquals(ad.map((x) => x.phrase), ["same day business funding", "freight factoring", "business funding Miami", "equipment financing for restaurants"]);
  assertEquals(ad[0].google_ads?.bid_high, 280);
  assert(ad[0].evidence[0].startsWith("Google Keyword Planner, looked up by hand 2026-12-29"));
  assert(ad[2].evidence[0].includes("Google gave no bid figure"));
  assertEquals(ad[3].google_ads, null);
  assert(ad[3].evidence.some((e) => e.startsWith("No Google Keyword Planner figure was looked up for this phrase")), ad[3].evidence.join(" | "));
  assert(!JSON.stringify(ad).includes('"state"'), "the cell state must not leak into the saved figures");
});

// ── The migration's seed matches the files it was generated from ─────────────

const REPO = new URL("../../../", import.meta.url);
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

Deno.test("migration seed: every Google figure in the file is seeded exactly as given, and nothing else", async () => {
  const sql = await Deno.readTextFile(new URL("supabase/migrations/20261229m_search_demand.sql", REPO));
  const [head, ...rows] = csvRows(await Deno.readTextFile(new URL("growth/google-keyword-planner-2026-12-29.csv", REPO)));
  assertEquals(head, ["keyword", "google_avg_monthly_searches_range", "competition", "top_of_page_bid_low_usd", "top_of_page_bid_high_usd"]);
  assertEquals(rows.length, 37);
  const seeded = sql.split("\n").filter((l) => l.startsWith("  ('google_ads_keyword_planner', "));
  assertEquals(seeded.length, 37);
  for (const [kw, range, comp, low, high] of rows) {
    const want = `  ('google_ads_keyword_planner', '${kw}', '${phraseKey(kw)}', '', date '2025-12-01', date '2026-11-30', '${range}', '${comp}', ${low || "null"}, ${high || "null"}, 'Google Keyword Planner — looked up by hand 2026-12-29, ranges not exact counts', timestamptz '2026-12-29 00:00:00+00')`;
    assert(seeded.some((l) => l === want + "," || l === want), `not seeded as given: ${kw}`);
    assert(new RegExp(`^ {2}\\('[^']*', '${phraseKey(kw).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}', '(en|es)', `, "m").test(sql), `not a tracked phrase: ${kw}`);
  }
});

Deno.test("migration seed: every keyword-map phrase is tracked once, loan-worded advance phrases wait for a ruling, real loan products do not", async () => {
  const sql = await Deno.readTextFile(new URL("supabase/migrations/20261229m_search_demand.sql", REPO));
  const [head, ...rows] = csvRows(await Deno.readTextFile(new URL("growth/keywords.csv", REPO)));
  const col = head.indexOf("primary_query");
  assertEquals(rows.length, 52);
  const tracked = [...sql.matchAll(/^ {2}\('((?:[^']|'')*)', '((?:[^']|'')*)', '(en|es)', '(map|ruling|head_term|google_planner)', .*, (true|false), (?:null|'(?:[^']|'')*'), (?:null|'(?:[^']|'')*')\),?$/gm)].map((m) => ({ phrase: m[1].replaceAll("''", "'"), key: m[2].replaceAll("''", "'"), source: m[4], ruling: m[5] === "true" }));
  assertEquals(tracked.length, 102);
  assertEquals(new Set(tracked.map((t) => t.key)).size, 102, "a phrase is seeded twice");
  for (const t of tracked) assertEquals(t.key, phraseKey(t.phrase));
  for (const r of rows) assert(tracked.some((t) => t.key === phraseKey(r[col]) && t.source === "map"), `map phrase missing: ${r[col]}`);
  const ruling = (p: string) => tracked.find((t) => t.key === p)?.ruling;
  for (const p of ["merchant cash advance loan", "mca loan calculator", "bad credit business loans", "small business loans", "business loan calculator", "bridge loan for business", "prestamos para negocios", "préstamo para negocio"]) assertEquals(ruling(p), true, p);
  for (const p of ["sba loan", "sba 7a loan", "dscr loan", "construction loan", "commercial mortgage", "short term business loan", "hard money bridge loan", "term loan vs line of credit", "business line of credit", "equipment financing", "how long does an sba loan take", "merchant cash advance", "business cash advance"]) assertEquals(ruling(p), false, p);
  // Every phrase our own word rule calls loan-worded-for-an-advance is waiting for a ruling — except the
  // keyword map's own question page, whose whole point is to answer "no" (it is the ruling list's Option A).
  const flagged = tracked.filter((t) => loanWordedAdvance(t.phrase));
  assertEquals(flagged.filter((t) => !t.ruling).map((t) => t.phrase), ["is a merchant cash advance a loan"]);
  assertEquals(flagged.filter((t) => t.ruling).map((t) => t.phrase).sort(), ["MCA loan calculator", "merchant cash advance loan"]);
});
