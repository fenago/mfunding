// Regression tests for the saved Product Fit on an underwriting run
// (src/lib/underwritingFit.ts → generated _shared/productFit/underwritingFit.ts).
//
// Fixtures are the REAL saved metrics (newest deal_underwriting row, trimmed to the
// keys the fit reads) of four deals the owner analysed by hand on 2026-12-07, and
// the expectations are HIS conclusions:
//   MF-2026-0468 Bruce Bigley CPA      → nothing fits (≈$800/mo once Social Security is left out) → Nurture
//   MF-2026-0497 Flints Trucking       → Working Capital / Reliant at ~$20K (app $7,739 vs $67K statements)
//   MF-2026-0510 Aneidy salon          → NO new advance; Debt Relief, payoff letters
//   MF-2026-0507 Krysbel               → nothing fits on the revenue we can stand behind
// Run: deno test supabase/functions/_shared/underwritingFit.test.ts
import { buildUnderwritingFit, type UwFitSnapshot } from "./productFit/underwritingFit.ts";

type Fx = {
  deal_number: string; amount_requested: string | null; use_of_funds: string | null; monthly_revenue: string | null;
  annual_revenue: string | null; time_in_business: number | null; credit_score_range: string | null;
  address_state: string | null; industry: string | null; other_docs: number; metrics: Record<string, unknown>;
};
const FX: Fx[] = JSON.parse(await Deno.readTextFile(new URL("./underwritingFit.fixtures.json", import.meta.url)));

function fit(deal: string): UwFitSnapshot {
  const r = FX.find((x) => x.deal_number === deal);
  if (!r) throw new Error(`fixture ${deal} missing`);
  const num = (v: string | null) => (v === null ? null : Number(v));
  return buildUnderwritingFit({
    metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: r.time_in_business, creditScore: r.credit_score_range, state: r.address_state, industry: r.industry },
    otherDocs: { count: r.other_docs, names: [] }, now: new Date("2026-12-07T12:00:00Z"),
  });
}
function ok(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
const row = (s: UwFitSnapshot, id: string) => s.rows.find((r) => r.id === id)!;

Deno.test("Bigley (0468): no product fits, judged on conservative revenue, unread doc flagged", () => {
  const s = fit("MF-2026-0468");
  ok(s.status === "ok", `status ${s.status}`);
  ok(s.basis.source === "conservative" && Math.round(s.basis.revenue_used!) === 818, `basis ${JSON.stringify(s.basis)}`);
  ok(s.rows.length === 7, "seven lines");
  ok(s.rows.every((r) => r.verdict === "no"), `expected every line no: ${s.rows.map((r) => `${r.id}=${r.verdict}`).join(",")}`);
  ok(s.recommendation.kind === "none" && /Nurture/.test(s.recommendation.detail), `rec ${JSON.stringify(s.recommendation)}`);
  ok(s.to_check.some((t) => /other document/.test(t)), "the unread 'other' file must be on the to-check list");
});

// $21K since the owner's ruling of 2026-12-28 (advance ceiling = the run's WEEKLY figure; it was $20K on the daily one).
Deno.test("Flints (0497): Working Capital / Reliant at ~$21K; credit only-if; app mismatch on the list", () => {
  const s = fit("MF-2026-0497");
  ok(s.recommendation.kind === "line" && s.recommendation.line_id === "wc", `rec ${JSON.stringify(s.recommendation)}`);
  ok(/Reliant/.test(s.recommendation.funder ?? ""), `funder ${s.recommendation.funder}`);
  ok(s.recommendation.amount === 21_000, `amount ${s.recommendation.amount}`);
  ok(row(s, "wc").verdict !== "no", "wc must be viable");
  ok(row(s, "term").verdict === "maybe" && /only if/.test(row(s, "term").note), `term ${JSON.stringify(row(s, "term"))}`);
  ok(s.to_check.some((t) => /Application says \$7\.7K\/mo/.test(t) && /2 accounts/.test(t)), "app-vs-statement + inter-account check");
});

Deno.test("Aneidy (0510): no new advance — Debt Relief, payoff letters", () => {
  const s = fit("MF-2026-0510");
  ok(s.recommendation.kind === "relief" && /No new advance/.test(s.recommendation.headline), `rec ${JSON.stringify(s.recommendation)}`);
  for (const id of ["wc", "micro", "bridge"]) ok(row(s, id).verdict === "no", `${id} must be no`);
  ok(row(s, "relief").verdict === "maybe", `relief ${JSON.stringify(row(s, "relief"))}`);
  ok(s.to_check.some((t) => /payoff letters/i.test(t)), "payoff letters on the list");
});

Deno.test("Krysbel (0507): nothing fits on the revenue we can stand behind", () => {
  const s = fit("MF-2026-0507");
  ok(s.recommendation.kind === "line_if", `rec ${JSON.stringify(s.recommendation)}`);
  ok(row(s, "wc").verdict === "no", "wc no on conservative revenue");
  ok(!s.rows.some((r) => r.verdict === "fits"), "nothing may be a plain fit");
});

Deno.test("product language: no advance line is ever called a loan", () => {
  for (const d of FX.map((x) => x.deal_number)) {
    const s = fit(d);
    const adv = s.rows.filter((r) => ["wc", "micro", "bridge", "gig"].includes(r.id));
    for (const r of adv) ok(!/\bloan\b/i.test(`${r.needs} ${r.merchant} ${r.note}`), `${d} ${r.id} says loan`);
    if (s.recommendation.line_id && ["wc", "micro", "bridge", "gig"].includes(s.recommendation.line_id))
      ok(!/\bloan\b/i.test(s.recommendation.headline + s.recommendation.detail), `${d} rec says loan`);
  }
});

Deno.test("Asset-Backed never leads when a sized line fits (it can't be sized from statements)", () => {
  // Krysbel's live v7 shape: $10.8K/mo counted, TX, $100K ask, Micro sized at ~$4.5K.
  const base = FX.find((x) => x.deal_number === "MF-2026-0507")!;
  const metrics = { ...base.metrics, true_avg_monthly_revenue: 10_797, conservative_avg_monthly_revenue: 10_797, avg_daily_balance: 5_150, max_affordable_advance: 4_600, scenarios: [{ key: "as_is", max_affordable_advance: 4_600 }] };
  // Texas needs a broker filing for advances (Tex. Fin. Code ch. 398). This test is about
  // Asset-Backed vs a SIZED line, so it runs with that filing held; the next test covers the file without it.
  const brokerRegistrations = { TX: { advance: { registered_on: "2026-12-01" } } };
  const s = buildUnderwritingFit({ metrics, ask: 100_000, stated: { state: "TX" }, brokerRegistrations, now: new Date("2026-12-07T12:00:00Z") });
  ok(s.recommendation.line_id !== "asset", `rec ${JSON.stringify(s.recommendation)}`);
  if (s.rows.find((r) => r.id === "asset")!.verdict !== "no") ok(/Asset-Backed/.test(s.recommendation.detail), "asset named as the route to the full ask");
});

Deno.test("the same Texas file WITHOUT the advance filing: no advance is recommended, and the blocked path is named with its amount", () => {
  const base = FX.find((x) => x.deal_number === "MF-2026-0507")!;
  const metrics = { ...base.metrics, true_avg_monthly_revenue: 10_797, conservative_avg_monthly_revenue: 10_797, avg_daily_balance: 5_150, max_affordable_advance: 4_600, scenarios: [{ key: "as_is", max_affordable_advance: 4_600 }] };
  const s = buildUnderwritingFit({ metrics, ask: 100_000, stated: { state: "TX" }, now: new Date("2026-12-07T12:00:00Z") });
  for (const id of ["wc", "micro", "bridge", "gig"]) ok(row(s, id).verdict === "no", `${id} must be no without the Texas filing: ${JSON.stringify(row(s, id))}`);
  const blocked = s.recommendation.if_registered;
  ok(blocked?.line_id === "micro" && /Tex\. Fin\. Code ch\. 398/.test(blocked.reason), `blocked path: ${JSON.stringify(blocked)}`);
});
