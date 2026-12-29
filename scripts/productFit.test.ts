// Product Fit engine — sanity cases from real deals.
// Run: deno test --unstable-sloppy-imports --import-map scripts/productFit.importmap.json scripts/productFit.test.ts
import { evaluateProductFit, readUnderwriting, inputFromMetrics, parseCredit, normalizeUseOfFunds } from "../src/lib/productFit.ts";

function eq<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) throw new Error(`${msg}: expected ${String(expected)}, got ${String(actual)}`);
}
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

Deno.test("Solar Wholesale (verified $212K/mo, $176K ADB, clean, ask $100–200K) → Term (1 West first), fallback Working Capital", () => {
  for (const ask of [100_000, 200_000]) {
    const r = evaluateProductFit({
      monthlyRevenue: 211_645, revenueSource: "verified", ask, avgDailyBalance: 175_870,
      negDaysLast3: 0, nsfLast3: 0, existingPositions: 0, owedOnAdvances: 0, debtServicePct: 0,
      maxAffordableAdvance: 166_292, useOfFunds: "working_capital", state: "FL", worstMonthRevenue: 150_000,
    });
    eq(r.best?.id, "term", `best line at ask ${ask}`);
    eq(r.best?.product, "Term loan", "product");
    eq(r.best?.funderOrder[0], "1 West", "first funder");
    eq(r.runnerUp?.id, "wc", "fallback");
    ok(r.runnerUp?.funderOrder.includes("Green Note Capital"), "Green Note on the fallback line");
    eq(r.hardStops.length, 0, "no hard stops");
  }
});

Deno.test("Krysbel ($158K/mo, buying goods repeatedly, ask $100K) → Line of credit", () => {
  const r = evaluateProductFit({
    monthlyRevenue: 158_189, revenueSource: "verified", ask: 100_000, avgDailyBalance: 107_632,
    negDaysLast3: 0, nsfLast3: 0, existingPositions: 0, owedOnAdvances: 0, debtServicePct: 0,
    useOfFunds: normalizeUseOfFunds("Purchase goods, commodiies, shippings"), state: "FL",
  });
  eq(r.best?.id, "term", "best line");
  eq(r.best?.product, "Line of credit", "product");
});

Deno.test("Flints Trucking (~$68–78K/mo, $150K, expansion) → Term; equipment → Equipment financing; advance fallback", () => {
  const base = { monthlyRevenue: 67_790, revenueSource: "verified" as const, ask: 150_000, negDaysLast3: 0, nsfLast3: 0, existingPositions: 1, owedOnAdvances: 665, debtServicePct: 1.08, maxAffordableAdvance: 49_414, state: "OH" };
  const r = evaluateProductFit({ ...base, useOfFunds: "expansion" });
  eq(r.best?.id, "term", "best line");
  eq(r.best?.product, "Term loan", "product");
  ok(r.runnerUp && ["wc", "micro", "bridge"].includes(r.runnerUp.id), "advance fallback");
  ok((r.runnerUp?.reach?.high ?? 0) < 150_000, "fallback covers only part of the ask");
  eq(r.reality.tone, "red", "ask is 2.2× revenue");
  const e = evaluateProductFit({ ...base, useOfFunds: "equipment" });
  eq(e.best?.product, "Equipment financing", "equipment");
});

Deno.test("Nexlevel (debt settlement, 13 NSF) → hard stop, no advance", () => {
  const r = evaluateProductFit({
    monthlyRevenue: 13_478, revenueSource: "verified", ask: 10_000, negDaysLast3: 6, nsfLast3: 9,
    existingPositions: 1, owedOnAdvances: 7_700, debtServicePct: 21.8, maxAffordableAdvance: 0,
    inDebtSettlement: true, worstMonthRevenue: 9_628, state: "FL",
  });
  ok(r.hardStops.some((s) => /debt-settlement/.test(s.title)), "settlement stop present");
  for (const id of ["micro", "wc", "bridge", "gig"]) eq(r.ranked.find((l) => l.id === id)?.verdict, "stop", `${id} stopped`);
  eq(r.best, null, "nothing recommended");
});

Deno.test("Stated $10K/mo asking $100K → reality check redirect", () => {
  const r = evaluateProductFit({ monthlyRevenue: 10_000, revenueSource: "stated", ask: 100_000 });
  eq(r.reality.tone, "red", "tone");
  ok(/too big for an advance/.test(r.reality.verdict), "verdict text");
  ok((r.reality.advanceReach?.high ?? 0) <= 10_000, "advance tops out ≤ $10K");
  ok((r.reality.creditNeed?.revenueNeeded ?? 0) > 10_000, "term needs more than they make");
  eq(r.ranked.find((l) => l.id === "term")?.verdict, "no", "term fails on revenue");
  ok(r.best && r.best.vocab === "advance" && r.best.coversAsk === "partial", "best is a partial advance");
});

Deno.test("broken underwriting (MF-2026-0363 shape) is flagged, never recommended", () => {
  const u = readUnderwriting({ true_avg_monthly_revenue: 1_636, avg_daily_balance: 475_655 });
  eq(u.state, "broken", "state");
  eq(readUnderwriting(null).state, "none", "none");
  eq(readUnderwriting({ foo: 1 }).state, "unreadable", "unreadable");
});

Deno.test("metrics adapter reads settlement + last-3 sums", () => {
  const m = inputFromMetrics({
    true_avg_monthly_revenue: 13_478, collection_activity: { types: ["debt_settlement"], detected: true, note: "RAM" },
    per_month: [{ negative_days: 4, nsf_count: 4, true_deposits: 9628 }, { negative_days: 4, nsf_count: 4, true_deposits: 10401 }, { negative_days: 2, nsf_count: 3, true_deposits: 16942 }, { negative_days: 0, nsf_count: 2, true_deposits: 16941 }],
  });
  eq(m.inDebtSettlement, true, "settlement");
  eq(m.nsfLast3, 9, "nsf last 3");
  eq(m.negDaysLast3, 6, "neg days last 3");
  eq(m.worstMonthRevenue, 9628, "worst month");
});

Deno.test("credit parsing and no-loan vocabulary on advance lines", () => {
  eq(parseCredit("650-699")?.low, 650, "range low");
  eq(parseCredit("700+")?.high, 850, "plus");
  eq(parseCredit("Under 500")?.high, 499, "under");
  const r = evaluateProductFit({ monthlyRevenue: 30_000, revenueSource: "stated", ask: 20_000, monthsInBusiness: 24, creditScore: "660-699" });
  for (const l of r.ranked.filter((x) => x.vocab === "advance")) ok(!/\bloan\b/i.test(l.product), `${l.id} product says loan`);
  if (r.best?.vocab === "advance") ok(!/\bloan\b/i.test(r.sayToMerchant), "advance script says loan");
});

Deno.test("Stated $120K/mo asking $200K, credit unknown → Term (covers the ask), credit becomes a question — NOT a half-amount advance", () => {
  const r = evaluateProductFit({ monthlyRevenue: 120_000, revenueSource: "stated", ask: 200_000, monthsInBusiness: 36, state: "FL" });
  eq(r.best?.id, "term", "best line");
  ok(r.askTheMerchant.length > 0, "credit should become a question");
});
