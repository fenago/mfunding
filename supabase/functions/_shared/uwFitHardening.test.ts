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
function fit(r: Fx, over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): any {
  return buildUnderwritingFit({
    ...extra,
    metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state: r.address_state, industry: r.industry, ...over },
    otherDocs: { count: r.other_docs, names: [] }, now: new Date("2026-12-27T12:00:00Z"),
  });
}
// Texas needs a broker filing for advances (Tex. Fin. Code ch. 398) and the company
// holds none (owner, 2026-12-28). The tests that are about ceilings, fall-through and
// wording on the Texas fixtures run WITH the filing held, so they keep testing what
// they were written for; the registration tests at the bottom run without it.
const TXI = { state: "TX", registrations: { TX: { advance: { registered_on: "2026-12-01" } } }, today: "2026-12-27" };
const TX_REG = { brokerRegistrations: { TX: { advance: { registered_on: "2026-12-01" } } } };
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
  const s = fit(r, {}, TX_REG);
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
  const s = fit({ ...r, metrics: m }, {}, TX_REG);
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "micro" && /Bitty/.test(rec.funder ?? ""), `expected Micro / Bitty Advance, got ${J(rec)}`);
  ok(rec.amount === 9_000 && rec.ceiling.advance === 9788.44, `daily fallback: amount ${rec.amount}, ceiling ${J(rec.ceiling)}`);
  const confirm: string[] = rec.confirm ?? [];
  ok(confirm.some((c) => /12\+ months trading/i.test(c)) && confirm.some((c) => /credit 500\+/i.test(c)), `confirm TIB + credit: ${J(confirm)}`);
  ok(confirm.some((c) => /Confirm Bitty Advance funds TX/.test(c)), `Bitty's state coverage is not on file — a confirm item, never a fail: ${J(confirm)}`);
  ok(s.to_check.some((t: string) => /Bitty Advance funds TX/.test(t)), `state confirm also on to_check: ${J(s.to_check)}`);
  ok(checkUwFitInvariants(s, m, TXI).length === 0, "invariants");
});

Deno.test("3G fixture: shows its work — engine v2, gates passed (with cite) and gates unverified", () => {
  const s = fit(fx("6c067702-03be-4175-9197-903645d99185"), {}, TX_REG);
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
  const s = fit(r, {}, TX_REG);
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "wc" && /Reliant/.test(rec.funder), `rec ${J(rec)}`);
  ok(rec.amount === 10_000, `amount ${rec.amount}`);
  ok(/^Counter: the \$100K ask/.test(rec.detail), `counter wording: "${rec.detail}"`);
  ok(rec.confirm.length === 1 && /NSF/.test(rec.confirm[0]), `one open item (Reliant's NSF tolerance): ${J(rec.confirm)}`);
  ok(rec.alternatives.some((a: any) => a.line_id === "micro"), `the next workable line is named: ${J(rec.alternatives)}`);
  ok(checkUwFitInvariants(s, r.metrics, TXI).length === 0, "invariants");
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
  const s1 = fit({ ...r, metrics: withOut([reliant]) }, {}, TX_REG);
  ok(s1.recommendation.kind === "line" && s1.recommendation.funder !== "Reliant Funding", `Reliant out → ${J(s1.recommendation)}`);
  ok(checkUwFitInvariants(s1, withOut([reliant]), TXI).length === 0, "invariants (Reliant out)");
  const s2 = fit({ ...r, metrics: withOut([reliant, bitty]) }, {}, TX_REG);
  ok(s2.recommendation.kind === "line" && !["Reliant Funding", "Bitty Advance"].includes(s2.recommendation.funder), `Reliant + Bitty out → ${J(s2.recommendation)}`);
  ok(checkUwFitInvariants(s2, withOut([reliant, bitty]), TXI).length === 0, "invariants (both out)");
  // A "deprioritized" entry is recorded by the matcher as NOT an exclusion — it must not knock a funder out.
  const m3 = { ...r.metrics, profile: { ...r.metrics.profile, excluded_note: [{ ...reliant, deprioritized: true }] } };
  ok(fit({ ...r, metrics: m3 }, {}, TX_REG).recommendation.funder === "Reliant Funding", "deprioritized ≠ excluded");
});

Deno.test("'nothing fits' is the last resort and still names the closest path and what would open it", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  // Same file with the run supporting only $1,500 — under every funder's minimum except Gig, which the merchant fails on balance.
  const m = { ...r.metrics, avg_daily_balance: 900, max_affordable_advance: 1_500, scenarios: [{ key: "as_is", max_affordable_advance: 1_500 }], affordability: { ...r.metrics.affordability, max_advance_daily: 1_500, max_advance_weekly: 1_500 } };
  const s = fit({ ...r, metrics: m }, {}, TX_REG);
  ok(s.recommendation.kind === "none", `rec ${J(s.recommendation)}`);
  ok(/^Closest path: /.test(s.recommendation.detail) && /what would open it/.test(s.recommendation.detail), `detail "${s.recommendation.detail}"`);
  ok(s.recommendation.closest?.line && s.recommendation.closest.opens.length > 0, `closest: ${J(s.recommendation.closest)}`);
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

// ── Broker registration: per state, per PRODUCT (owner, 2026-12-28) ──────────
// The company holds no state broker registration anywhere today. lines.ts
// BROKER_FILING says which state × product class needs one (primary statute text,
// read 2026-12-28, not yet confirmed by counsel).

Deno.test("registration: 3G (TX, weekly ceiling) is no longer offered an advance — the answer names the blocked path, its amount and the statute", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const s = fit(r);
  const rec = s.recommendation;
  for (const id of ["wc", "micro", "bridge", "gig"]) ok(s.rows.find((x: any) => x.id === id).verdict === "no", `${id} must not be recommendable in TX: ${J(s.rows.find((x: any) => x.id === id))}`);
  ok(rec.kind === "none", `nothing else is workable on this file (term fails on revenue, GoKapital's term loan is not offered in TX): ${J(rec)}`);
  ok(rec.closest?.line_id === "wc" && rec.closest.funder === "Reliant Funding", `closest path is the one registration opens: ${J(rec.closest)}`);
  ok(rec.if_registered?.amount === 10_000, `…with its amount: ${J(rec.if_registered)}`);
  ok(/We are not registered to broker advances in Texas yet \(Tex\. Fin\. Code ch\. 398\) — register, then this path opens\./.test(rec.detail), `plain-words reason in the detail: "${rec.detail}"`);
  ok(/no referral carve-out/.test(rec.detail), "a referral does not clear it — said");
  const wc = rec.ruled_out.find((o: any) => o.line_id === "wc");
  ok(/^We are not registered to broker advances in Texas yet/.test(wc.reason), `ruled-out reason, said once for the line: ${J(wc)}`);
  ok(checkUwFitInvariants(s, r.metrics, { state: "TX" }).length === 0, `invariants: ${J(checkUwFitInvariants(s, r.metrics, { state: "TX" }))}`);
});

Deno.test("registration: with TX advances registered in the setting, 3G returns to Working Capital / Reliant at about $10K — and a future-dated filing does not count", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const s = fit(r, {}, TX_REG);
  ok(s.recommendation.line_id === "wc" && s.recommendation.funder === "Reliant Funding" && s.recommendation.amount === 10_000, `rec ${J(s.recommendation)}`);
  ok(s.recommendation.passed.some((g: any) => /Registered to broker advances in TX/.test(g.label) && /Tex\. Fin\. Code ch\. 398/.test(g.cite ?? "")), `the gate is on the passed list with its statute: ${J(s.recommendation.passed)}`);
  ok(checkUwFitInvariants(s, r.metrics, { state: "TX", registrations: TX_REG.brokerRegistrations, today: "2026-12-27" }).length === 0, "invariants");
  // The coordinator's example row is dated 2027-01-05; on 2026-12-27 that filing is not in effect.
  const later = fit(r, {}, { brokerRegistrations: { TX: { advance: { registered_on: "2027-01-05" } } } });
  ok(later.recommendation.kind === "none", `a filing dated in the future is not a registration yet: ${J(later.recommendation)}`);
});

Deno.test("registration: a Florida file is unchanged — no gate, no mention", () => {
  const r = fx("fl-200k-ask-term");
  const s = fit(r);
  const rec = s.recommendation;
  ok(rec.line_id === "term" && rec.funder === "1 West" && rec.amount === 85_000, `rec ${J(rec)}`);
  ok(rec.alternatives.some((a: any) => a.line_id === "wc" && a.amount === 48_000), `alternatives ${J(rec.alternatives)}`);
  ok(!/regist|licen[cs]e question/i.test(JSON.stringify(s)), "Florida has no row in BROKER_FILING — the snapshot must not mention registration at all");
});

Deno.test("registration: a California file that used to get Term & LOC is ruled out with the reason, and falls through to an advance", () => {
  const r = fx("fl-200k-ask-term");
  const m = { ...r.metrics, profile: { ...r.metrics.profile, merchant_state: "CA" } };
  const s = fit({ ...r, address_state: "CA", metrics: m });
  const rec = s.recommendation;
  ok(s.rows.find((x: any) => x.id === "term").verdict === "no" && s.rows.find((x: any) => x.id === "asset").verdict === "no", "term and asset-backed are loan products — both out in CA");
  const term = rec.ruled_out.find((o: any) => o.line_id === "term");
  ok(/We are not registered to broker term loans and lines of credit in California yet \(Cal\. Fin\. Code § 22100\)/.test(term.reason), `reason: ${J(term)}`);
  ok(/Possible route \(not a pass\)/.test(term.reason), "the contact-details-only route is a NOTE on the gate, not a pass");
  ok(rec.kind === "line" && rec.line_id === "wc", `California does not gate advances — Working Capital leads: ${J(rec)}`);
  ok(rec.if_registered?.line_id === "term" && rec.if_registered.amount === 85_000, `what the missing filing costs is named: ${J(rec.if_registered)}`);
  ok(checkUwFitInvariants(s, m, { state: "CA" }).length === 0, "invariants");
});

Deno.test("registration: thresholds are tested against the recommended amount — CT above $250K is not gated, at or under it is", async () => {
  const { evaluateProductFit } = await import("./productFit/productFit.ts");
  const base = { monthlyRevenue: 400_000, revenueSource: "stated" as const, monthsInBusiness: 60, creditScore: "700+", avgDailyBalance: 80_000, today: "2026-12-27" };
  const reg = (state: string, ask: number, lineId: string, extra: Record<string, unknown> = {}) =>
    evaluateProductFit({ ...base, ...extra, state, ask }).ranked.find((l) => l.id === lineId)!.funders[0].gates.find((g) => g.kind === "registration");
  ok(reg("CT", 300_000, "wc")?.status === "pass" && /only at \$250K or less/.test(reg("CT", 300_000, "wc")!.detail), `CT $300K: ${J(reg("CT", 300_000, "wc"))}`);
  ok(reg("CT", 250_000, "wc")?.status === "fail", `CT $250K exactly is inside "$250,000 or less": ${J(reg("CT", 250_000, "wc"))}`);
  ok(reg("CT", 200_000, "wc")?.status === "fail" && /Conn\. Gen\. Stat/.test(reg("CT", 200_000, "wc")!.detail), `CT $200K: ${J(reg("CT", 200_000, "wc"))}`);
  // Per PRODUCT: Connecticut's rule is for advances; a term loan there has no row.
  ok(reg("CT", 200_000, "term") === undefined, "CT term loan: no filing listed → no gate");
  // Texas: advances gated, a term loan / line of credit is not.
  ok(reg("TX", 50_000, "wc")?.status === "fail" && reg("TX", 50_000, "term") === undefined, "TX: advance gated, loan not");
  // Vermont loans: under $1,000,000 only (strictly under).
  ok(reg("VT", 200_000, "term")?.status === "fail", `VT $200K loan: ${J(reg("VT", 200_000, "term"))}`);
  // Registered in the setting → pass.
  ok(reg("CT", 200_000, "wc", { brokerRegistrations: { CT: { advance: { registered_on: "2026-06-01" } } } })?.status === "pass", "registered → pass");
  // The setting could not be read → a confirm item, not a block.
  const unread = reg("TX", 50_000, "wc", { brokerRegistrationsUnread: true });
  ok(unread?.status === "unknown" && /Confirm we are registered/.test(unread.ask ?? ""), `unread: ${J(unread)}`);
});

Deno.test("registration: merchant state unknown → a confirm item, never a block", () => {
  const r = fx("6c067702-03be-4175-9197-903645d99185");
  const m = { ...r.metrics, profile: { ...r.metrics.profile, merchant_state: null, excluded_note: [] } };
  const s = fit({ ...r, address_state: null, metrics: m });
  const rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "wc", `still a best path: ${J(rec)}`);
  ok(rec.confirm.some((c: string) => /^Which state is the business in\?/.test(c) && /TX/.test(c)), `state is a confirm item that says why it matters: ${J(rec.confirm)}`);
});

Deno.test("registration: an 'unclear' cell never blocks — it is a confirm-with-counsel item", async () => {
  const { evaluateProductFit } = await import("./productFit/productFit.ts");
  const nd = evaluateProductFit({ monthlyRevenue: 60_000, revenueSource: "stated", ask: 30_000, monthsInBusiness: 60, creditScore: "700+", avgDailyBalance: 20_000, state: "ND", today: "2026-12-27" });
  const wc = nd.ranked.find((l) => l.id === "wc")!;
  const g = wc.funders[0].gates.find((x) => x.kind === "registration")!;
  ok(g.status === "unknown" && g.ask === "Confirm with counsel that brokering advances in North Dakota needs no licence", `ND advance: ${J(g)}`);
  ok(wc.verdict !== "no" && wc.verdict !== "stop", `the line stays recommendable: ${wc.verdict}`);
  ok(!nd.askTheMerchant.some((q) => /counsel/.test(q)), "a counsel question is not put to the merchant");
  // North Dakota LOANS are a known filing → that one blocks.
  ok(nd.ranked.find((l) => l.id === "term")!.funders.every((f) => f.gates.some((x) => x.kind === "registration" && x.status === "fail")), "ND loan: filing needed");
});

// ── A no-fit answer always names the closest path (owner's rule) ─────────────

Deno.test("no-fit: a debt-settlement file says what opens it, which line, and whether 1 West credit is open (MF-2026-0468 shape)", () => {
  const r = OLD.find((x) => x.id === "MF-2026-0468")!;
  const s = fit(r);
  const rec = s.recommendation;
  ok(rec.kind === "none", `rec ${J(rec)}`);
  ok(rec.closest && rec.closest.line && rec.closest.funder && rec.closest.opens.length > 0, `closest path must not be empty: ${J(rec.closest)}`);
  ok(/Once the programme is completed or paid off, the closest advance line is /.test(rec.detail), `what opens it, then which line: "${rec.detail}"`);
  ok(/credit line through 1 West/.test(rec.detail), `1 West credit is addressed either way: "${rec.detail}"`);
  ok(/\$818 < \$10K/.test(rec.detail), "…and why it is not open here is the revenue, in figures");
});

Deno.test("no-fit: no 'No product fits' answer leaves the closest path empty — every fixture, every state we gate", () => {
  let none = 0;
  for (const r of [...FX, ...OLD]) {
    for (const st of [r.address_state, "TX", "CA", "ND", "VT", "MO", null]) {
      const m: Record<string, any> = { ...r.metrics, profile: { ...(r.metrics.profile ?? {}), merchant_state: st } };
      for (const zero of [false, true]) {
        const mm = zero ? { ...m, max_affordable_advance: 0, scenarios: [{ key: "as_is", max_affordable_advance: 0 }], affordability: { ...(m.affordability ?? {}), max_advance_daily: 0, max_advance_weekly: 0 } } : m;
        const s = fit({ ...r, address_state: st, metrics: mm });
        if (s.status !== "ok" || s.recommendation.kind !== "none") continue;
        none++;
        const c = s.recommendation.closest;
        ok(c && c.line && c.funder && Array.isArray(c.opens) && c.opens.length > 0 && c.opens.every((o: string) => o.trim().length > 0), `${r.label} in ${st}${zero ? " ($0)" : ""}: empty closest path — "${s.recommendation.detail}"`);
        ok(s.recommendation.detail.includes(c.line), `${r.label} in ${st}: the detail does not name ${c.line}: "${s.recommendation.detail}"`);
        ok(!checkUwFitInvariants(s, mm, { state: st }).some((v) => v.rule === "no_closest_path"), "invariant agrees");
      }
    }
  }
  ok(none >= 10, `expected a real spread of no-fit answers, got ${none}`);
});
