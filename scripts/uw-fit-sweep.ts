// READ-ONLY sweep: recompute the Product Fit for EVERY stored underwriting run from
// its saved metrics, check the invariants (supabase/functions/_shared/uwFitInvariants.ts)
// on both the stored snapshot and the recomputed one, and report which stored
// recommendations would CHANGE. Writes nothing to the database — SELECT only.
//
//   SUPABASE_ACCESS_TOKEN=… deno run -A scripts/uw-fit-sweep.ts [--cache=<file>] [--all]
//
// --cache=<file>  read rows from <file> if it exists, else fetch and write it there
//                 (keeps repeat runs off the database).
// --all           print every changed recommendation, not a sample.
// To WRITE recomputed snapshots use scripts/backfill-uw-product-fit.ts --force.
import { buildUnderwritingFit } from "../supabase/functions/_shared/productFit/underwritingFit.ts";
import { readStatedFacts } from "../supabase/functions/_shared/productFit/statedFacts.ts";
import { normalizeUseOfFunds } from "../supabase/functions/_shared/productFit/productFit.ts";
import { checkUwFitInvariants } from "../supabase/functions/_shared/uwFitInvariants.ts";

const REF = "ehibjeonqpqskhcvizow";
const cacheArg = Deno.args.find((a) => a.startsWith("--cache="))?.slice(8) ?? null;
const showAll = Deno.args.includes("--all");

async function sql(query: string): Promise<any[]> {
  const TOKEN = Deno.env.get("SUPABASE_ACCESS_TOKEN");
  if (!TOKEN) throw new Error("SUPABASE_ACCESS_TOKEN is not set");
  if (!/^\s*select\b/i.test(query)) throw new Error("uw-fit-sweep is read-only: SELECT statements only");
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "curl/8" },
    body: JSON.stringify({ query }),
  });
  const body = await r.json();
  if (!r.ok || !Array.isArray(body)) throw new Error(`SQL failed (${r.status}): ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

// The keys the fit reads — the backfill's list plus what the hardening uses
// (months_covered, and the run's own state + funder exclusions under profile).
export const FIT_METRIC_KEYS = [
  "true_avg_monthly_revenue", "conservative_avg_monthly_revenue", "avg_daily_balance", "per_month", "negative_days", "nsf_total",
  "worst_month_revenue", "est_open_positions", "est_outstanding_low", "est_outstanding_mid", "est_outstanding_high", "debt_service_pct",
  "max_affordable_advance", "scenarios", "affordability", "conservative_max_affordable_advance", "collection_activity",
  "latest_statement_month", "latest_month_is_partial", "questionable_revenue_by_payer", "document_ledger", "active_positions",
  "months_covered", "other_obligations_monthly",
];
const QUERY = `
  select u.id, u.version, u.created_at, d.deal_number, d.amount_requested, d.use_of_funds, d.lead_qual, d.underwriting_context,
         c.monthly_revenue, c.annual_revenue, c.time_in_business, c.credit_score_range, c.industry, c.address_state,
         (select count(*) from customer_documents cd where cd.customer_id = d.customer_id and cd.document_type = 'other' and cd.status is distinct from 'rejected') as other_docs,
         (select jsonb_object_agg(k, u.metrics->k) from unnest(array[${FIT_METRIC_KEYS.map((k) => `'${k}'`).join(",")}]) k)
           || jsonb_build_object('profile', jsonb_build_object('merchant_state', u.metrics->'profile'->'merchant_state', 'excluded_note', u.metrics->'profile'->'excluded_note')) as metrics,
         u.product_fit
  from deal_underwriting u
  join deals d on d.id = u.deal_id
  join customers c on c.id = d.customer_id
  where u.metrics is not null
  order by d.deal_number, u.version, u.created_at`;

let rows: any[];
let noFit = 0;
const backups: Record<string, number> = {};
let cached = false;
if (cacheArg) {
  try {
    rows = JSON.parse(await Deno.readTextFile(cacheArg));
    cached = true;
  } catch {
    rows = await sql(QUERY);
    await Deno.writeTextFile(cacheArg, JSON.stringify(rows));
  }
} else rows = await sql(QUERY);

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const productOf = (use: string | null) => {
  const u = normalizeUseOfFunds(use);
  return u === "equipment" ? "Equipment financing" : u === "inventory" ? "Line of credit" : "Term loan";
};
const key = (r: any) => (r ? `${r.kind}|${r.line_id ?? "-"}|${r.funder ?? "-"}|${r.amount ?? "-"}` : "(none)");
const brief = (f: any) => (f?.recommendation ? `${f.recommendation.headline}${f.status && f.status !== "ok" ? ` [${f.status}]` : ""}` : "(no snapshot)");

let computed = 0, threw = 0, newViol = 0, withStored = 0, storedViol = 0, changed = 0;
const changes: string[] = [];
const viols: string[] = [];
const byRule: Record<string, number> = {};
for (const r of rows) {
  const state = r.metrics?.profile?.merchant_state ?? r.address_state ?? null;
  let fit: any;
  try {
    fit = buildUnderwritingFit({
      metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
      stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state, industry: r.industry },
      statedFacts: readStatedFacts({ leadQual: r.lead_qual, notes: r.underwriting_context }),
      otherDocs: { count: Number(r.other_docs), names: [] },
    });
  } catch (e) {
    threw++;
    viols.push(`${r.deal_number} v${r.version} ${r.id}: ENGINE THREW ${String(e instanceof Error ? e.message : e)}`);
    continue;
  }
  computed++;
  if (fit.status === "ok") {
    if (fit.recommendation.kind === "none") noFit++;
    const b = fit.recommendation.one_west_backup;
    const k = !b ? "MISSING" : b.kind === "product" ? `product: ${b.product}` : b.kind === "lead" ? "1 West as a Lead" : "none (hard stop)";
    backups[k] = (backups[k] ?? 0) + 1;
  }
  const opts = { state, product: productOf(r.use_of_funds) };
  const nv = fit.status === "ok" ? checkUwFitInvariants(fit, r.metrics, opts) : [];
  if (nv.length) {
    newViol++;
    viols.push(`${r.deal_number} v${r.version} ${r.id} NEW: ${nv.map((v) => v.detail).join(" · ")}`);
  }
  if (r.product_fit) {
    withStored++;
    const sv = r.product_fit.status === "ok" ? checkUwFitInvariants(r.product_fit, r.metrics, opts) : [];
    if (sv.length) {
      storedViol++;
      for (const v of sv) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
    }
    if (key(r.product_fit.recommendation) !== key(fit.recommendation)) {
      changed++;
      changes.push(
        `${r.deal_number} v${r.version} (${state ?? "state?"}, ask ${r.amount_requested ?? "?"})\n    before: ${brief(r.product_fit)}${sv.length ? `   ✗ ${sv.map((v) => v.rule).join(", ")}` : ""}\n    after:  ${brief(fit)}`,
      );
    }
  }
}
console.log(`${rows.length} stored runs with metrics${cached ? " (from cache)" : ""} · recomputed ${computed} · engine threw ${threw}`);
console.log(`recomputed snapshots violating an invariant: ${newViol}`);
console.log(`recomputed answers that are "No product fits": ${noFit} · 1 West backup on every recomputed answer: ${JSON.stringify(backups)}`);
console.log(`runs with a STORED product_fit: ${withStored} · stored snapshots violating an invariant: ${storedViol} ${JSON.stringify(byRule)}`);
console.log(`stored recommendations that would CHANGE (kind / line / funder / amount): ${changed}`);
if (viols.length) console.log("\nviolations:\n  " + viols.join("\n  "));
if (changes.length) console.log(`\nbefore → after${showAll ? "" : " (first 12; --all for every one)"}:\n  ` + (showAll ? changes : changes.slice(0, 12)).join("\n  "));
if (newViol || threw) Deno.exit(1);
