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
  // Every requirement of the funder passes. The one thing left is not about the merchant: 1 West's Dec 2026
  // guide no longer lists a term loan, so which product it goes in as is a question for 1 West — the path stays.
  ok(rec.unverified.length === 0 && rec.passed.length >= 4, `unverified ${J(rec.unverified)} passed ${rec.passed.length}`);
  ok(rec.funder === "1 West" && J(rec.confirm) === J(["1 West's Dec 2026 guide lists no term loan; confirm with Mike Bernier which product this goes in as"]), `confirm ${J(rec.confirm)}`);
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

// ── 1 West is always the backup (owner, 2026-12-28) ─────────────────────────
// Facts: productFit/oneWestCatalog.ts — 1 West's eight partner product sheets.

const backupOf = (s: any) => s.recommendation.one_west_backup;
// A clean file: $60K/mo, every month over $10K, 5 months of statements, no stops.
const CLEAN = (() => {
  const r = fx("fl-200k-ask-term");
  return r;
})();

Deno.test("backup: every answer carries a non-empty 1 West backup — every fixture, every gated state, with and without room", () => {
  let n = 0;
  const kinds = new Set<string>();
  for (const r of [...FX, ...OLD]) {
    for (const st of [r.address_state, "TX", "CA", "ND", "VT", "MO", null]) {
      const m: Record<string, any> = { ...r.metrics, profile: { ...(r.metrics.profile ?? {}), merchant_state: st } };
      for (const zero of [false, true]) {
        const mm = zero ? { ...m, max_affordable_advance: 0, scenarios: [{ key: "as_is", max_affordable_advance: 0 }], affordability: { ...(m.affordability ?? {}), max_advance_daily: 0, max_advance_weekly: 0 } } : m;
        const s = fit({ ...r, address_state: st, metrics: mm });
        if (s.status !== "ok") continue;
        n++;
        const b = backupOf(s);
        ok(b && b.kind && b.headline && b.why && b.how_to_send?.text, `${r.label} in ${st}${zero ? " ($0)" : ""}: no backup block — ${J(b)}`);
        kinds.add(b.kind);
        ok(b.product_id !== "home_equity", "home equity is never the backup");
        ok(b.not_cleared.some((x: any) => x.product_id === "home_equity" && /Not cleared to offer/.test(x.reason)), "home equity shows as not cleared to offer");
        if (b.kind === "product") ok(b.documents.length >= 3 && b.minimums.every((c: any) => c.status !== "fail") && b.readiness.length === 1, `${r.label} in ${st}: product backup incomplete — ${J(b)}`);
        const bad = checkUwFitInvariants(s, mm, { state: st }).filter((v) => v.rule === "no_one_west_backup" || v.rule === "backup_violation");
        ok(bad.length === 0, `${r.label} in ${st}: ${J(bad)}`);
      }
    }
  }
  ok(n >= 50 && kinds.has("product") && kinds.has("lead"), `expected a real spread, got ${n} answers of kinds ${[...kinds]}`);
});

Deno.test("backup: an advance recommendation is backed by 1 West's working-capital product, with its four documents and the contested FICO shown both ways", () => {
  // California: our term line is closed by the loan filing, so an advance leads — the plainest advance pick on a clean file.
  const ca = { ...CLEAN, address_state: "CA", metrics: { ...CLEAN.metrics, profile: { ...CLEAN.metrics.profile, merchant_state: "CA" } } };
  const pick = fit(ca, { monthsInBusiness: 48 });
  const b = backupOf(pick);
  ok(pick.recommendation.line_id === "wc" && !/1 West/.test(pick.recommendation.funder), `the test needs a non-1 West advance pick: ${J(pick.recommendation.headline)}`);
  ok(b.kind === "product" && b.product_id === "working_capital" && b.role === "backup" && b.our_words === "advance", `backup ${J([b.kind, b.product_id, b.role, b.why])}`);
  ok(J(b.documents.map((d: any) => d.doc)) === J(["Signed business application", "Last 4 months of business bank statements", "Voided business check", "Government-issued photo ID"]), `docs ${J(b.documents)}`);
  ok(b.documents.find((d: any) => /bank statements/.test(d.doc)).status === "on_file", "the statements this run read are on file");
  ok(b.documents.filter((d: any) => d.status === "needed").length === 3, "the engine was told of no other documents — the rest are listed as needed");
  const fico = b.minimums.find((c: any) => /FICO/.test(c.label));
  ok(fico.status === "confirm" && /500\+/.test(fico.detail) && /550\+/.test(fico.detail), `FICO unknown → confirm, with both of 1 West's figures: ${J(fico)}`);
  const c = b.contested.find((x: any) => x.field === "Minimum FICO");
  ok(J(c.values.map((v: any) => v.value).sort()) === J(["500", "550"]), `contested FICO carries both: ${J(c)}`);
  ok(/Sizing rule of thumb/.test(b.one_west_says.weighs.title) && /125% of monthly revenue/.test(b.one_west_says.weighs.text), "what 1 West says about sizing, quoted");
  ok(b.how_to_send.route === "Package" && /Notes for 1West/.test(b.how_to_send.text) && /partnersubs@1west\.com/.test(b.how_to_send.one_west_says), `how to send: ${J(b.how_to_send)}`);
  ok(b.readiness[0].status === "pass" && /No statements, no submission/.test(b.readiness[0].detail), `the statement rule is a readiness item: ${J(b.readiness)}`);
  ok(!/\bloan\b/i.test(b.why + b.headline + b.how_to_send.text), "an advance is never called a loan in our own words");
});

Deno.test("backup: a FICO between 1 West's two figures is a confirm item, never a decline; under both is a known fail", () => {
  const mid = backupOf(fit({ ...CLEAN, amount_requested: "40000" }, { monthsInBusiness: 48, creditScore: "520" }));
  const fico = mid.minimums.find((c: any) => /FICO/.test(c.label));
  ok(mid.product_id === "working_capital" && fico.status === "confirm" && /between 1 West's two figures/.test(fico.detail), `520: ${J([mid.product_id, fico])}`);
  const low = backupOf(fit({ ...CLEAN, amount_requested: "40000" }, { monthsInBusiness: 48, creditScore: "480" }));
  ok(low.product_id !== "working_capital" && /under 500/.test(low.passed_over.find((o: any) => o.product_id === "working_capital").reason), `480: ${J([low.kind, low.product_id, low.passed_over[0]])}`);
});

Deno.test("backup: a B2B file at 2+ years gets Accounts Receivable Financing with its five documents and what the underwriter weighs", () => {
  const s = fit(CLEAN, { monthsInBusiness: 30 }, { need: { b2bInvoices: true } });
  const b = backupOf(s);
  ok(b.kind === "product" && b.product_id === "receivables", `backup ${J([b.kind, b.product_id, b.passed_over])}`);
  ok(J(b.documents.map((d: any) => d.doc)) === J(["A/R aging report", "Business debt schedule", "2 years of business tax returns", "Interim YTD P&L and balance sheet", "Last 4 months of business bank statements"]), `docs ${J(b.documents)}`);
  ok(/Client creditworthiness matters most/.test(b.one_west_says.weighs.text), "what underwriters weigh, quoted");
  ok(b.how_to_send.one_west_says === "Send the deal and docs to your partner contact.", `channel as the sheet prints it: ${J(b.how_to_send)}`);
  // B2B not known → receivables is not picked, and the block says to ask.
  const unknown = backupOf(fit(CLEAN, { monthsInBusiness: 30 }));
  ok(unknown.product_id !== "receivables" && /ask if it invoices other businesses/.test(unknown.passed_over.find((o: any) => o.product_id === "receivables").reason), `unknown B2B: ${J(unknown.passed_over)}`);
  // B2B but under 2 years → a KNOWN fact matches 1 West's "not a fit for" line: hard stop on that product.
  const young = backupOf(fit(CLEAN, { monthsInBusiness: 14 }, { need: { b2bInvoices: true } }));
  ok(young.product_id !== "receivables" && /2\+ years in business: 14 months < 24/.test(young.passed_over.find((o: any) => o.product_id === "receivables").reason), `under 2 years: ${J(young.passed_over)}`);
});

Deno.test("backup: a file under 6 months in business gets '1 West as a Lead', said plainly", () => {
  const s = fit(CLEAN, { monthsInBusiness: 4 });
  const b = backupOf(s);
  ok(b.kind === "lead" && b.how_to_send.route === "Lead" && /1 West as a Lead/.test(b.why), `backup ${J([b.kind, b.headline, b.why])}`);
  ok(b.passed_over.some((o: any) => o.product_id === "working_capital" && /4 months < 6/.test(o.reason)) && b.passed_over.some((o: any) => o.product_id === "line_of_credit" && /4 months < 6/.test(o.reason)), `why each product is out: ${J(b.passed_over)}`);
});

Deno.test("backup: a Texas file's backup is not an advance while we are unregistered — it falls to the next 1 West product Texas allows, else a Lead; California gates the line of credit instead", () => {
  const tx = { ...CLEAN, address_state: "TX", amount_requested: "40000", metrics: { ...CLEAN.metrics, profile: { ...CLEAN.metrics.profile, merchant_state: "TX" } } };
  const b = backupOf(fit(tx, { monthsInBusiness: 48 }));
  ok(b.our_words !== "advance" && b.product_id !== "working_capital", `unregistered TX backup must not be an advance: ${J([b.kind, b.product_id])}`);
  ok(/Tex\. Fin\. Code ch\. 398/.test(b.passed_over.find((o: any) => o.product_id === "working_capital").reason), `the reason is the filing: ${J(b.passed_over)}`);
  // On this file the recommendation is already 1 West's line of credit (Texas does not gate loans), so nothing is left but a Lead — with the referral caution.
  ok(b.kind === "lead" && /a referral does not clear a filing we do not hold/.test(b.why), `falls through to a Lead with the caution: ${J([b.kind, b.why])}`);
  // A B2B Texas file: receivables is not an advance and has no Texas filing row — it becomes the backup.
  const ar = backupOf(fit(tx, { monthsInBusiness: 48 }, { need: { b2bInvoices: true } }));
  ok(ar.kind === "product" && ar.product_id === "receivables" && ar.our_words === "credit", `B2B Texas: ${J([ar.kind, ar.product_id])}`);
  const reg = backupOf(fit(tx, { monthsInBusiness: 48 }, TX_REG));
  ok(reg.passed_over.every((o: any) => !(o.product_id === "working_capital" && /not registered/.test(o.reason))), `with the filing held the gate is gone: ${J(reg.passed_over)}`);
  // California gates 1 West's loan products, not its advance.
  const ca = { ...CLEAN, address_state: "CA", metrics: { ...CLEAN.metrics, profile: { ...CLEAN.metrics.profile, merchant_state: "CA" } } };
  const cb = backupOf(fit(ca, { monthsInBusiness: 48 }));
  ok(cb.product_id !== "line_of_credit", `CA: a 1 West line of credit is gated: ${J([cb.kind, cb.product_id])}`);
  const loc = [...cb.passed_over, ...(cb.product_id ? [] : [])].find((o: any) => o.product_id === "line_of_credit");
  ok(!loc || /Cal\. Fin\. Code § 22100|recommendation already goes to 1 West/.test(loc.reason), `CA line of credit reason: ${J(loc)}`);
});

Deno.test("backup: when the recommendation is itself 1 West, the backup is the NEXT 1 West product (or a Lead) and says which", () => {
  const s = fit(CLEAN, { monthsInBusiness: 48 });
  ok(s.recommendation.funder === "1 West" && s.recommendation.line_id === "term", `needs the 1 West term pick: ${J(s.recommendation.headline)}`);
  const b = backupOf(s);
  ok(b.role === "next_1_west_product" && b.product_id !== "line_of_credit", `role/product ${J([b.role, b.product_id])}`);
  ok(/^If this falls through/.test(b.headline), `headline says which: "${b.headline}"`);
  ok(b.passed_over.some((o: any) => o.product_id === "line_of_credit" && /recommendation already goes to 1 West/.test(o.reason)), `the picked product is named as taken: ${J(b.passed_over)}`);
});

Deno.test("backup: home equity is in the catalog as facts and is never a recommendation or a backup", async () => {
  const { ONE_WEST_CATALOG } = await import("./productFit/oneWestCatalog.ts");
  const he = ONE_WEST_CATALOG.find((p) => p.id === "home_equity")!;
  ok(he.offer === "not_cleared" && he.minFico === 620 && he.docs.length === 5, "facts recorded");
  ok(ONE_WEST_CATALOG.length === 7 && ONE_WEST_CATALOG.filter((p) => p.offer === "cleared").length === 6, "seven products, six offerable");
  // Even a merchant who asks for exactly that never gets it.
  const s = fit({ ...CLEAN, use_of_funds: "home equity line of credit against my house" }, { monthsInBusiness: 48 });
  ok(backupOf(s).product_id !== "home_equity" && !/home equity/i.test(s.recommendation.headline + backupOf(s).headline), "never offered");
});

// ── Asset-Backed after 1 West's Nov 2026 sheets (receivables from $10K; B2B is the gate) ──

Deno.test("asset-backed: the floor is $10K for receivables, 2+ years, and a file not known to be B2B gets a confirm item — never the recommendation by default", async () => {
  const { evaluateProductFit, ASSET_MIN } = await import("./productFit/productFit.ts");
  ok(ASSET_MIN === 10_000, "floor from 1 West's Accounts Receivable Financing sheet");
  // Nothing else can work here (New York is not gated; revenue is fine; every advance funder is ruled out by a $0 ceiling).
  const base = { monthlyRevenue: 60_000, revenueSource: "verified" as const, ask: 40_000, monthsInBusiness: 36, creditScore: "600", state: "FL", maxAffordableAdvance: 0, creditCeiling: 0, worstMonthRevenue: 40_000, avgDailyBalance: 9_000, today: "2026-12-27" };
  const unknown = evaluateProductFit(base);
  const a = unknown.ranked.find((l) => l.id === "asset")!;
  const gate = a.funders[0].gates.find((g) => g.label === "B2B with unpaid invoices")!;
  ok(a.verdict === "fits_if" && gate.status === "unknown" && /invoice other businesses/.test(gate.ask ?? ""), `B2B unknown → confirm: ${J([a.verdict, gate])}`);
  ok(a.funders[0].gates.some((g) => /^Size \$10K/.test(g.label) && g.status === "pass"), `a $40K ask is inside the new range: ${J(a.funders[0].gates.map((g) => g.label))}`);
  ok(unknown.best === null && unknown.catchAll !== null, `…but it is not the recommendation by default: best=${unknown.best?.id}`);
  const yes = evaluateProductFit({ ...base, b2bInvoices: true });
  ok(yes.best?.id === "asset" && yes.best.product === "Receivables financing", `known B2B → it leads: ${yes.best?.id}`);
  const young = evaluateProductFit({ ...base, b2bInvoices: true, monthsInBusiness: 14 });
  ok(young.ranked.find((l) => l.id === "asset")!.verdict === "no", "under 2 years is a known fail (1 West: not a fit for 'Under 2 years in business')");
  const no = evaluateProductFit({ ...base, b2bInvoices: false });
  ok(no.ranked.find((l) => l.id === "asset")!.verdict === "no", "not B2B → out");
  // Commercial property is the other route: $100K floor.
  const prop = evaluateProductFit({ ...base, ask: 400_000, commercialProperty: true });
  ok(prop.best?.id === "asset" && prop.best.product === "Commercial real estate loan", `property route: ${prop.best?.id} ${prop.best?.product}`);
  ok(evaluateProductFit({ ...base, ask: 40_000, commercialProperty: true }).ranked.find((l) => l.id === "asset")!.verdict === "no", "property under $100K is out");
});

Deno.test("asset-backed on a saved run: B2B not known → the question is on the to-check list and the line is not the pick; known B2B at 2+ years → it can lead", () => {
  const r = fx("tx-100k-ask-counter-wc");
  const s = fit(r, { monthsInBusiness: 36 });
  ok(s.recommendation.line_id !== "asset", `not the recommendation by default: ${J(s.recommendation.headline)}`);
  ok(s.rows.find((x: any) => x.id === "asset").verdict === "maybe", "the row stays in the table as a maybe");
  ok(s.to_check.some((t: string) => /invoices other businesses \(B2B\)/.test(t)), `the B2B question is asked: ${J(s.to_check)}`);
  const b2b = fit(r, { monthsInBusiness: 36 }, { need: { b2bInvoices: true } });
  ok(b2b.recommendation.line_id === "asset" && b2b.recommendation.product === "Receivables financing", `known B2B → it leads: ${J(b2b.recommendation.headline)}`);
  const bk = b2b.recommendation.one_west_backup;
  ok(bk.role === "next_1_west_product" && bk.product_id !== "receivables", `and its backup is a DIFFERENT 1 West product or a Lead: ${J([bk.kind, bk.product_id])}`);
});

Deno.test("contested FICO in the engine's own 1 West working-capital slot: 520 is a question for 1 West, 480 fails both figures", async () => {
  const { evaluateProductFit } = await import("./productFit/productFit.ts");
  const slot = (score: string) => evaluateProductFit({ monthlyRevenue: 40_000, revenueSource: "stated", ask: 20_000, monthsInBusiness: 24, creditScore: score, state: "FL", today: "2026-12-27" })
    .ranked.find((l) => l.id === "wc")!.funders.find((f) => /1 West/.test(f.name))!.gates.find((g) => /^Credit/.test(g.label))!;
  ok(slot("520").status === "unknown" && /500\+/.test(slot("520").detail) && /550\+/.test(slot("520").detail), `520: ${J(slot("520"))}`);
  ok(slot("480").status === "fail", `480: ${J(slot("480"))}`);
  ok(slot("600").status === "pass", `600: ${J(slot("600"))}`);
});
