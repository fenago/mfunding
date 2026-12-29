// Payoff sizing (uwFit/v3, owner 2026-12-29). Trigger: a file with six open advances taking
// $17K/mo, asking $100K to pay them off. v2 subtracted those payments from the room for the very
// loan that would end them and answered "No product fits today" / grade D.
// Fixtures are INVENTED numbers in the shape of a saved run. This repo is public: never paste a real file here.
// Run: deno test --allow-read supabase/functions/_shared/payoffFit.test.ts
import { buildUnderwritingFit } from "./productFit/underwritingFit.ts";
import { evaluateProductFit, payoffDealAmount, payoffOf } from "./productFit/productFit.ts";
import { advanceBalanceFromNotes, creditFromNotes, readStatedFacts } from "./productFit/statedFacts.ts";
import { checkUwFitInvariants } from "./uwFitInvariants.ts";
import { scoreLead, type ScoreInputs } from "./leadScore.ts";

// deno-lint-ignore no-explicit-any
const FX: any[] = JSON.parse(await Deno.readTextFile(new URL("./payoffFit.fixtures.json", import.meta.url)));
const num = (v: unknown) => (v === null || v === "" ? null : Number(v));
// deno-lint-ignore no-explicit-any
const fit = (label: string, o: { metrics?: any; notes?: string | null; stated?: any } = {}): any => {
  const r = FX.find((x) => x.label === label)!;
  return buildUnderwritingFit({
    metrics: { ...r.metrics, ...(o.metrics ?? {}) }, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state: r.address_state, industry: r.industry, ...(o.stated ?? {}) },
    statedFacts: readStatedFacts({ notes: o.notes === undefined ? r.notes : o.notes }), otherDocs: { count: 0, names: [] }, now: new Date("2026-12-29T12:00:00Z"),
  });
};
function ok(c: unknown, msg: string): void { if (!c) throw new Error(msg); }
const J = (x: unknown) => JSON.stringify(x);

Deno.test("TX file: a payoff that replaces the advances is offered, as POSSIBLE — never a clean fit", () => {
  const s = fit("PAYOFF-TX"), rec = s.recommendation;
  ok(rec.kind === "line" && rec.line_id === "term" && rec.funder === "1 West", J([rec.kind, rec.headline]));
  ok(/^Possible: payoff required/.test(rec.headline), rec.headline);
  ok(rec.amount === 100_000 && rec.payoff.balance === 77_000 && rec.payoff.cash_left === 23_000, `the full ask, clearing the higher, stated balance: ${J(rec)}`);
  ok(rec.confirm.some((c: string) => /payoff letter/i.test(c)) && rec.confirm.some((c: string) => /pay them off/.test(c)), J(rec.confirm));
  ok(rec.confirm.some((c: string) => /650\+ .*not verified/.test(c)), "stated credit is marked unverified");
  ok(s.rows.find((r: { id: string }) => r.id === "term").verdict === "maybe", "row is a maybe");
  ok(!["wc", "micro", "bridge", "gig"].some((id) => s.rows.find((r: { id: string }) => r.id === id).verdict !== "no"), "no new advance opens");
  ok(checkUwFitInvariants(s, FX[0].metrics, { state: "TX" }).length === 0, J(checkUwFitInvariants(s, FX[0].metrics, { state: "TX" })));
});
Deno.test("TX file without the merchant's figure: our own estimate is what gets cleared", () => {
  const rec = fit("PAYOFF-TX", { notes: null }).recommendation;
  ok(rec.payoff?.balance === FX[0].metrics.est_outstanding_mid && rec.payoff.stated === null, J(rec.payoff));
});
Deno.test("deal size: the ask when it is carried, the top when it is not, never less than the balance", () => {
  const p = { balance: 76_500, supports: 118_476, estimate: null, stated: null, statedIn: null, monthlyNow: null, positions: 6 };
  for (const [ask, want] of [[100_000, 100_000], [150_000, 118_000], [20_000, 77_000], [null, 77_000]] as [number | null, number][])
    ok(payoffDealAmount(p, ask) === want, `${ask} → ${payoffDealAmount(p, ask)}`);
  ok(payoffDealAmount({ ...p, supports: 76_700 }, 100_000) === 76_700, "tight file stays under its cap and still clears");
});
Deno.test("no payoff when the balance is more than the file carries, positions are zero, or settlement runs", () => {
  for (const metrics of [{ est_outstanding_mid: 400_000 }, { est_open_positions: 0 }, { collection_activity: { types: ["debt_settlement"], detected: true } }]) {
    const rec = fit("PAYOFF-TX", { metrics, notes: null }).recommendation;
    ok(!rec.payoff, `${J(metrics)} → ${rec.headline}`);
  }
});
Deno.test("other recurring debt still counts against a payoff; a stated-only file is never sized", () => {
  const base = { ask: 50_000, monthlyRevenue: 50_000, revenueSource: "verified" as const, existingPositions: 3, owedOnAdvances: 40_000, debtServicePct: 34 };
  ok(payoffOf(base) !== null, "base works");
  ok(payoffOf({ ...base, otherObligationsMonthly: 14_500 }) === null, "a car note is not paid off by this");
  ok(payoffOf({ ...base, revenueSource: "stated" }) === null, "stated revenue");
});
Deno.test("California file: the payoff does not walk through our registration gate", () => {
  const s = fit("PAYOFF-CA");
  ok(!s.recommendation.payoff && s.rows.find((r: { id: string }) => r.id === "term").verdict === "no", s.recommendation.headline);
});
Deno.test("a stated score never passes or fails a floor", () => {
  const gate = (creditScore: string, creditStatedIn: string | null) =>
    evaluateProductFit({ monthlyRevenue: 60_000, revenueSource: "stated", ask: 50_000, monthsInBusiness: 60, state: "FL", creditScore, creditStatedIn })
      .ranked.find((l) => l.id === "term")!.funders[0].gates.find((g) => /^Credit /.test(g.label))!.status;
  ok(gate("480", "the call notes") === "unknown" && gate("720", "the call notes") === "unknown", "stated → confirm");
  ok(gate("480", null) === "fail" && gate("720", null) === "pass", "on file → judged");
});
Deno.test("notes reader takes only what is named", () => {
  const T: [string, string | null][] = [
    ["His credit is above 650 and is interested", "650+"], ["FICO 640", "640"], ["credit score is 700+", "700+"], ["credit under 600", "Under 600"],
    ["wants a line of credit of 500", null], ["credit card balance 700", null], ["Rerun at 75,000", null], ["credit is not above 650", null], ["", null],
  ];
  for (const [t, want] of T) ok(creditFromNotes(t) === want, `${t} → ${creditFromNotes(t)}`);
  const B: [string, number | null][] = [
    ["his balance on all positions is roughly 77k", 77_000], ["owes $45,000 total across 3 MCAs", 45_000], ["balance with CFG is 12k", null],
    ["he wants to not just get $100,000. He wants to pay off the existing MCAs", null], ["bank balance of 5k across all positions", null],
  ];
  for (const [t, want] of B) ok(advanceBalanceFromNotes(t) === want, `${t} → ${advanceBalanceFromNotes(t)}`);
});
Deno.test("score: a workable payoff lifts the forced D but never past C; without one it is still D", () => {
  const i = (payoffAmount?: number): ScoreInputs => ({
    status: "bank_statements", isRenewal: false, amountRequested: 100_000, monthlyRevenue: 57_000, tibMonths: 60, fico: 720, openPositions: 0, positionsBalance: null,
    needMoneyNow: true, useOfFunds: "expansion", difficultyApproved: "No", temperature: "hot", emailStatus: "verified", hasPhone: true, bestTime: "am", programs: [], hasOffer: false, declinedFunderCount: 0,
    underwriting: { trueMonthlyRevenue: 120_000, riskRating: "medium", affordabilityRating: "unaffordable", maxAffordableAdvance: 0, criticalFlagCount: 0, ...(payoffAmount ? { payoffAmount } : {}) },
  });
  const a = scoreLead(i()), b = scoreLead(i(77_000));
  ok(a.grade === "D" && a.fundableAmount === 0, J(a.grade));
  ok(b.score >= 65 && b.grade === "C" && b.fundableAmount === 77_000, J([b.score, b.grade, b.fundableAmount]));
});
