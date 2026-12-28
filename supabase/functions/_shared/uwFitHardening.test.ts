// Hardening tests for the saved Product Fit (uwFit/v2).
//
// The trigger: deal_underwriting 6c067702-03be-4175-9197-903645d99185 (TX, $30,000 ask).
// uwFit/v1 saved "Term & LOC — GoKapital at about $30K" on a run whose own numbers
// said: unaffordable at the ask, structured max $9.8K–$10.3K, broad ceiling $18.2K,
// worst month $2.6K against a $23K average, 2 NSFs — and GoKapital's term loan is
// not offered in Texas (their 2022 Product Summary lists 30 states).
//
// Fixtures are REAL saved runs (metrics trimmed to the keys the fit reads, statement
// filenames replaced, no business name) keyed by deal_underwriting.id.
//
// Run: deno test --allow-read supabase/functions/_shared/uwFitHardening.test.ts
// These tests were run against the unmodified v1 engine first and FAILED there
// (GoKapital / $30K / TX) — see the commit message for the recorded output.
import { buildUnderwritingFit } from "./productFit/underwritingFit.ts";
import { checkUwFitInvariants, runCeilings } from "./uwFitInvariants.ts";

type Fx = {
  id: string; label: string; amount_requested: string | null; use_of_funds: string | null; monthly_revenue: string | null;
  annual_revenue: string | null; time_in_business: number | null; credit_score_range: string | null;
  address_state: string | null; industry: string | null; other_docs: number; metrics: Record<string, any>;
};
const read = async (f: string): Promise<any[]> => JSON.parse(await Deno.readTextFile(new URL(f, import.meta.url)));
const FX: Fx[] = await read("./uwFitHardening.fixtures.json");
// The four deals the owner analysed by hand on 2026-12-07 — invariants must hold on them too.
const OLD: Fx[] = (await read("./underwritingFit.fixtures.json")).map((x: any) => ({ ...x, id: x.deal_number, label: x.deal_number }));

const num = (v: string | number | null) => (v === null || v === "" ? null : Number(v));
// deno-lint-ignore no-explicit-any
function fit(r: Fx, over: Record<string, unknown> = {}): any {
  return buildUnderwritingFit({
    metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state: r.address_state, industry: r.industry, ...over },
    otherDocs: { count: r.other_docs, names: [] }, now: new Date("2026-12-27T12:00:00Z"),
  });
}
const fx = (label: string) => {
  const r = FX.find((x) => x.label === label || x.id === label);
  if (!r) throw new Error(`fixture ${label} missing`);
  return r;
};
function ok(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
const J = (x: unknown) => JSON.stringify(x);

Deno.test("3G fixture (6c067702): not GoKapital, not $30K, no Texas violation", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const s = fit(r);
  const rec = s.recommendation;
  ok(s.status === "ok", `status ${s.status}`);
  ok(rec.funder !== "GoKapital", `GoKapital's term loan is not offered in TX — rec ${J(rec)}`);
  ok(rec.amount !== 30_000, `the run supports ~$10K, not the $30K ask — rec ${J(rec)}`);
  const ceil = runCeilings(r.metrics);
  ok(rec.amount === null || rec.amount <= ceil.advance! + 1 || (rec.line_id === "term" && rec.amount <= ceil.credit! + 1), `amount ${rec.amount} over the run's ceiling ${J(ceil)}`);
  const v = checkUwFitInvariants(s, r.metrics, { state: r.address_state });
  ok(v.length === 0, `invariants: ${J(v)}`);
  const term = s.rows.find((x: any) => x.id === "term");
  ok(term.verdict === "no" || term.funder !== "GoKapital", `term row still offers GoKapital in TX: ${J(term)}`);
});

// OWNER RULING 2026-12-28: the advance ceiling is the run's WEEKLY figure ($10,278 here),
// not the daily one ($9,788). That clears Reliant's $10K minimum, so Working Capital opens.
Deno.test("3G fixture: still says YES — Working Capital at the weekly ceiling, worded as a counter with confirm items", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const s = fit(r);
  const rec = s.recommendation;
  ok(rec.kind === "line", `a workable line exists — "none" is wrong here: ${J(rec)}`);
  ok(rec.line_id === "wc" && /Reliant/.test(rec.funder ?? ""), `expected Working Capital / Reliant, got ${J(rec)}`);
  ok(rec.amount === 10_000 && rec.amount <= r.metrics.affordability.max_advance_weekly, `amount ${rec.amount} should be $10K, under the weekly $10,278`);
  ok(/^Best path: /.test(rec.headline), `an unverified pick must read "Best path: …", got "${rec.headline}"`);
  ok(/\$30K/.test(rec.detail) && /counter/i.test(rec.detail), `detail must word it as a counter to the $30K ask: "${rec.detail}"`);
  const confirm: string[] = rec.confirm ?? [];
  ok(confirm.some((c) => /6\+ months trading/i.test(c)), `confirm TIB: ${J(confirm)}`);
  ok(confirm.some((c) => /NSF/.test(c)), `confirm Reliant's NSF tolerance: ${J(confirm)}`);
  ok(rec.alternatives[0]?.line_id === "micro" && rec.alternatives[0]?.funder === "Bitty Advance", `Micro / Bitty is the named fallback: ${J(rec.alternatives)}`);
  ok(!/\bloan\b/i.test(rec.headline + " " + rec.detail), "an advance line must never be called a loan");
});

Deno.test("3G fixture with NO weekly figure: falls back to the daily figure (never zero) — Micro / Bitty at ~$9K, state coverage a confirm item", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const { max_advance_weekly: _w, ...aff } = r.metrics.affordability;
  const m = { ...r.metrics, affordability: aff };
  const s = fit({ ...r, metrics: m });
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "micro" && /Bitty/.test(rec.funder ?? ""), `expected Micro / Bitty Advance, got ${J(rec)}`);
  ok(rec.amount === 9_000 && rec.ceiling.advance === 9788.44, `daily fallback: amount ${rec.amount}, ceiling ${J(rec.ceiling)}`);
  const confirm: string[] = rec.confirm ?? [];
  ok(confirm.some((c) => /12\+ months trading/i.test(c)) && confirm.some((c) => /credit 500\+/i.test(c)), `confirm TIB + credit: ${J(confirm)}`);
  ok(confirm.some((c) => /Confirm Bitty Advance funds TX/.test(c)), `Bitty's state coverage is not on file — a confirm item, never a fail: ${J(confirm)}`);
  ok(s.to_check.some((t: string) => /Bitty Advance funds TX/.test(t)), `state confirm also on to_check: ${J(s.to_check)}`);
  ok(checkUwFitInvariants(s, m, { state: "TX" }).length === 0, "invariants");
});

Deno.test("3G fixture: shows its work — engine v2, gates passed (with cite) and gates unverified", () => {
  const s = fit(fx("6c067702-03be-4175-9197-903645d99185"));
  ok(s.engine === "uwFit/v2", `engine ${s.engine}`);
  const rec = s.recommendation;
  ok(Array.isArray(rec.passed) && rec.passed.length >= 2, `passed gates: ${J(rec.passed)}`);
  ok(rec.passed.every((g: any) => g.label && g.detail), "every passed gate carries what was compared");
  ok(rec.passed.some((g: any) => g.cite && /Reliant/.test(g.cite)), `passed gates cite the funder's box row: ${J(rec.passed)}`);
  ok(rec.passed.some((g: any) => /Funds every state/.test(g.label) && /TX/.test(g.detail)), `the state gate is among the passed ones: ${J(rec.passed)}`);
  ok(Array.isArray(rec.unverified) && rec.unverified.length >= 2, `unverified gates: ${J(rec.unverified)}`);
  ok(rec.ceiling && rec.ceiling.advance === 10278.28 && rec.ceiling.credit <= 18_171, `ceilings: ${J(rec.ceiling)}`);
  // Why the others are out is carried, and the state failures name the state.
  const out: any[] = rec.ruled_out ?? [];
  ok(out.some((o) => o.line_id === "term" && !o.workable), `term must be listed as ruled out: ${J(out)}`);
  ok(out.some((o) => o.line_id === "bridge" && /TX/.test(o.reason)), `bridge ruled out on TX: ${J(out)}`);
});

Deno.test("state gate: known → pass/fail; coverage not on file → a confirm item, never a fail", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  // Same file moved to Ohio (on GoKapital's list, not excluded by True Advance / Lendini) with TIB + credit known.
  const m = { ...r.metrics, profile: { merchant_state: "OH", excluded_note: [] } };
  const s = fit({ ...r, address_state: "OH", metrics: m }, { monthsInBusiness: 40, creditScore: "700+" });
  const v = checkUwFitInvariants(s, m, { state: "OH" });
  ok(v.length === 0, `invariants: ${J(v)}`);
  ok(s.recommendation.kind === "line", `rec ${J(s.recommendation)}`);
  const micro = s.rows.find((x: any) => x.id === "micro");
  ok(micro.verdict !== "no", `micro stays workable in OH: ${J(micro)}`);
  // Bitty's state coverage is unrecorded, so even with everything else known it is "confirm", not "fits" and not "no".
  if (s.recommendation.funder === "Bitty Advance") ok((s.recommendation.confirm ?? []).some((c: string) => /Confirm Bitty Advance funds OH/.test(c)), `confirm: ${J(s.recommendation.confirm)}`);
});

Deno.test("invariants hold on every fixture: amount ≤ ceiling, funder not excluded by the run, no known state violation", () => {
  for (const r of [...FX, ...OLD]) {
    const s = fit(r);
    if (s.status !== "ok") continue;
    const v = checkUwFitInvariants(s, r.metrics, { state: r.address_state });
    ok(v.length === 0, `${r.label}: ${J(v)} — rec ${J(s.recommendation)}`);
  }
});

// ── The engine still SAYS YES ────────────────────────────────────────────────
// The owner's standing instruction: a recommendation must be right, AND "we're a
// business, we're trying to make these deals work". These pin the yes side: a
// workable file gets a path, an unknown is a confirm item and never a block.

Deno.test("YES — counter: a $100K ask the run supports at ~$10K gets Working Capital at $10K, not a refusal", () => {
  const r = fx("tx-100k-ask-counter-wc");
  const s = fit(r);
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "wc" && /Reliant/.test(rec.funder), `rec ${J(rec)}`);
  ok(rec.amount === 10_000, `amount ${rec.amount}`);
  ok(/^Counter: the \$100K ask/.test(rec.detail), `counter wording: "${rec.detail}"`);
  ok(rec.confirm.length === 1 && /NSF/.test(rec.confirm[0]), `one open item (Reliant's NSF tolerance): ${J(rec.confirm)}`);
  ok(rec.alternatives.some((a: any) => a.line_id === "micro"), `the next workable line is named: ${J(rec.alternatives)}`);
  ok(checkUwFitInvariants(s, r.metrics, { state: r.address_state }).length === 0, "invariants");
});

Deno.test("YES — a clean file inside what the run supports gets its FULL ask, said plainly", () => {
  // Real run (fl-200k-ask-term), with the facts a closer would have after the call:
  // 4 years trading, 700+ credit, and an ask inside the run's ceiling.
  const r = fx("fl-200k-ask-term");
  const s = fit({ ...r, amount_requested: "60000" }, { monthsInBusiness: 48, creditScore: "700+" });
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.amount === 60_000, `full ask expected: ${J(rec)}`);
  ok(!/^Best path/.test(rec.headline) && !/Counter/.test(rec.detail), `nothing to confirm and nothing to counter: "${rec.headline}" / "${rec.detail}"`);
  ok(/Every recorded requirement passes/.test(rec.detail), `detail "${rec.detail}"`);
  ok(rec.confirm.length === 0 && rec.passed.length >= 4, `confirm ${J(rec.confirm)} passed ${rec.passed.length}`);
  ok(s.rows.find((x: any) => x.id === rec.line_id).verdict === "fits", "row says Fits");
});

Deno.test("YES — unknown TIB and credit do not block: the run as saved is a best path with both as confirm items, countered to what it supports", () => {
  const r = fx("fl-200k-ask-term");
  ok(r.time_in_business === null && r.credit_score_range === null, "fixture must have TIB and credit unknown");
  const s = fit(r);
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "term" && rec.funder === "1 West" && rec.amount === 85_000, `rec ${J(rec)}`);
  ok(/^Best path: Term & LOC — 1 West at about \$85K — confirm /.test(rec.headline), `headline "${rec.headline}"`);
  ok(rec.amount <= runCeilings(r.metrics).credit!, `credit is capped at the run's broad ceiling: ${rec.amount}`);
  ok(rec.confirm.some((c: string) => /months trading/.test(c)) && rec.confirm.some((c: string) => /Credit 550\+/.test(c)), `confirm ${J(rec.confirm)}`);
  ok(/^Counter: the \$200K ask/.test(rec.detail) && /loan/.test(rec.detail), `a credit product uses lending words: "${rec.detail}"`);
  ok(rec.alternatives.some((a: any) => a.line_id === "wc" && a.amount === 48_000), `advance fallback at the weekly structured figure: ${J(rec.alternatives)}`);
  ok(checkUwFitInvariants(s, r.metrics, { state: r.address_state }).length === 0, "invariants");
});

Deno.test("fall-through: when the run itself rules the pick out, the next workable line leads — not 'none'", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const reliant = { lender_id: "9e82cb23-5bb0-4a19-980b-28bb67431151", company_name: "Reliant Funding", reason: "test: ruled out by the run" };
  const bitty = { lender_id: "46bcc237-2837-4316-8afc-6939542411e6", company_name: "Bitty Advance", reason: "test: ruled out by the run" };
  const withOut = (xs: unknown[]) => ({ ...r.metrics, profile: { ...r.metrics.profile, excluded_note: [...r.metrics.profile.excluded_note, ...xs] } });
  const s1 = fit({ ...r, metrics: withOut([reliant]) });
  ok(s1.recommendation.kind === "line" && s1.recommendation.funder !== "Reliant Funding", `Reliant out → ${J(s1.recommendation)}`);
  ok(checkUwFitInvariants(s1, withOut([reliant]), { state: "TX" }).length === 0, "invariants (Reliant out)");
  const s2 = fit({ ...r, metrics: withOut([reliant, bitty]) });
  ok(s2.recommendation.kind === "line" && !["Reliant Funding", "Bitty Advance"].includes(s2.recommendation.funder), `Reliant + Bitty out → ${J(s2.recommendation)}`);
  ok(checkUwFitInvariants(s2, withOut([reliant, bitty]), { state: "TX" }).length === 0, "invariants (both out)");
  // A "deprioritized" entry is recorded by the matcher as NOT an exclusion — it must not knock a funder out.
  const m3 = { ...r.metrics, profile: { ...r.metrics.profile, excluded_note: [{ ...reliant, deprioritized: true }] } };
  ok(fit({ ...r, metrics: m3 }).recommendation.funder === "Reliant Funding", "deprioritized ≠ excluded");
});

Deno.test("'nothing fits' is the last resort and still names the closest path and what would open it", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  // Same file with the run supporting only $1,500 — under every funder's minimum except Gig, which the merchant fails on balance.
  const m = { ...r.metrics, avg_daily_balance: 900, max_affordable_advance: 1_500, scenarios: [{ key: "as_is", max_affordable_advance: 1_500 }], affordability: { ...r.metrics.affordability, max_advance_daily: 1_500, max_advance_weekly: 1_500 } };
  const s = fit({ ...r, metrics: m });
  ok(s.recommendation.kind === "none", `rec ${J(s.recommendation)}`);
  ok(/^Closest path: /.test(s.recommendation.detail) && /what it still needs/.test(s.recommendation.detail), `detail "${s.recommendation.detail}"`);
  ok(s.recommendation.ruled_out.length === 7, "every line carries its reason");
});

Deno.test("state rules are per PRODUCT: GoKapital's 30-state term list does not gate its line of credit", async () => {
  const { evaluateProductFit } = await import("./productFit/productFit.ts");
  const base = { monthlyRevenue: 60_000, revenueSource: "stated" as const, ask: 50_000, monthsInBusiness: 60, creditScore: "700+", avgDailyBalance: 20_000 };
  const gk = (state: string, useOfFunds: "expansion" | "inventory") =>
    evaluateProductFit({ ...base, state, useOfFunds }).ranked.find((l) => l.id === "term")!.funders.find((f) => f.name === "GoKapital")!;
  const st = (f: ReturnType<typeof gk>) => f.gates.find((g) => g.kind === "state")!;
  ok(st(gk("TX", "expansion")).status === "fail", `term loan in TX must fail: ${J(st(gk("TX", "expansion")))}`);
  ok(/2022/.test(st(gk("TX", "expansion")).detail) && /not re-verified/.test(st(gk("TX", "expansion")).detail), "the fail names its source and that it was not re-verified");
  ok(st(gk("CA", "expansion")).status === "pass", "term loan in CA (on the list) passes");
  ok(st(gk("TX", "inventory")).status === "pass", `line of credit in TX is NOT gated by the term-loan list: ${J(st(gk("TX", "inventory")))}`);
  ok(st(gk("ND", "inventory")).status === "fail", "line of credit in ND fails (VT/ND/SD)");
  // Coverage not on file (UCS) → unknown with a confirm ask; never a fail, never a pass.
  const ucs = evaluateProductFit({ ...base, state: "TX", useOfFunds: "expansion" }).ranked.find((l) => l.id === "term")!.funders.find((f) => f.name === "United Capital Source")!;
  const g = ucs.gates.find((x) => x.kind === "state")!;
  ok(g.status === "unknown" && g.ask === "Confirm United Capital Source funds TX", `UCS ${J(g)}`);
  // Utah: Lendini excludes it (lender_programs, 2026-12-27); California is held back by US, and says so.
  const len = (state: string) => evaluateProductFit({ ...base, ask: 20_000, state }).ranked.find((l) => l.id === "bridge")!.funders[0].gates.find((x) => x.kind === "state")!;
  ok(len("UT").status === "fail" && len("CA").status === "fail" && /held back by us/.test(len("CA").detail) && len("FL").status === "pass", `Lendini UT ${J(len("UT"))} CA ${J(len("CA"))}`);
});
