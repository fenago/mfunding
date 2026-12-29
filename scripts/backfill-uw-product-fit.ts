// One-off / repeatable backfill: write deal_underwriting.product_fit on the NEWEST
// run of every deal that lacks one, from that run's SAVED metrics — deterministic,
// no model call, no LLM cost. Uses the same generated module underwrite-deal uses.
//
//   SUPABASE_ACCESS_TOKEN=… deno run -A scripts/backfill-uw-product-fit.ts [--dry] [--force]
//
// --force rewrites rows that already have a product_fit (e.g. after a threshold
// change). Only the newest row per deal is touched: older versions stay as they were,
// unless --row=<deal_underwriting.id> names one (repeatable) — then exactly those rows.
import { buildUnderwritingFit } from "../supabase/functions/_shared/productFit/underwritingFit.ts";
import { readStatedFacts } from "../supabase/functions/_shared/productFit/statedFacts.ts";
import { parseMarketplacesLive } from "../supabase/functions/_shared/productFit/marketplaceCatalog.ts";

const REF = "ehibjeonqpqskhcvizow";
const TOKEN = Deno.env.get("SUPABASE_ACCESS_TOKEN");
if (!TOKEN) throw new Error("SUPABASE_ACCESS_TOKEN is not set");
const dry = Deno.args.includes("--dry");
const force = Deno.args.includes("--force");
const onlyRows = Deno.args.filter((a) => a.startsWith("--row=")).map((a) => a.slice(6)).filter((x) => /^[0-9a-f-]{36}$/.test(x));

async function sql(query: string): Promise<any[]> {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "curl/8" },
    body: JSON.stringify({ query }),
  });
  const body = await r.json();
  if (!r.ok || !Array.isArray(body)) throw new Error(`SQL failed (${r.status}): ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

const KEYS = [
  "true_avg_monthly_revenue", "conservative_avg_monthly_revenue", "avg_daily_balance", "per_month", "negative_days", "nsf_total",
  "worst_month_revenue", "est_open_positions", "est_outstanding_low", "est_outstanding_mid", "est_outstanding_high", "debt_service_pct",
  "max_affordable_advance", "scenarios", "affordability", "conservative_max_affordable_advance", "collection_activity",
  "latest_statement_month", "latest_month_is_partial", "questionable_revenue_by_payer", "document_ledger", "active_positions",
  // uwFit/v2+ reads these too. Without them a backfill would recompute with no credit-shape
  // read (months_covered) and no cross-check against the run's own funder exclusions (profile).
  "months_covered", "other_obligations_monthly",
];
const rows = await sql(`
  select u.id, d.deal_number, d.amount_requested, d.use_of_funds, d.lead_qual, d.underwriting_context,
         c.monthly_revenue, c.annual_revenue, c.time_in_business, c.credit_score_range, c.industry,
         coalesce(u.metrics->'profile'->>'merchant_state', c.address_state) as state,
         (select count(*) from customer_documents cd where cd.customer_id = d.customer_id and cd.document_type = 'other' and cd.status is distinct from 'rejected') as other_docs,
         (select jsonb_object_agg(k, u.metrics->k) from unnest(array[${KEYS.map((k) => `'${k}'`).join(",")}]) k)
           || jsonb_build_object('profile', jsonb_build_object('merchant_state', u.metrics->'profile'->'merchant_state', 'excluded_note', u.metrics->'profile'->'excluded_note')) as metrics,
         u.product_fit is not null as has_fit
  from deals d
  join customers c on c.id = d.customer_id
  join lateral (select * from deal_underwriting x where x.deal_id = d.id ${onlyRows.length ? `and x.id in (${onlyRows.map((r) => `'${r}'`).join(",")})` : "order by x.version desc, x.created_at desc limit 1"}) u on true
  order by d.deal_number`);

// OUR broker registrations — the same setting the edge function reads. `sql` throws
// on a failed read, so an unreadable setting stops the backfill rather than being
// taken for "registered nowhere".
const regRows = await sql(`select value from platform_settings where key = 'broker_registrations'`);
const brokerRegistrations = regRows[0]?.value && typeof regRows[0].value === "object" ? regRows[0].value : null;
console.log(`broker registrations: ${brokerRegistrations ? JSON.stringify(brokerRegistrations) : "none on file (registered nowhere)"}`);

// Which marketplaces are live — the same setting the edge function reads. A malformed
// value stops the backfill rather than being taken for "nobody is live".
const mktRows = await sql(`select value from platform_settings where key = 'marketplaces_live'`);
const mkt = parseMarketplacesLive(mktRows.length ? mktRows[0] : null);
if (mkt.status === "unreadable") throw new Error(`marketplaces_live: ${mkt.reason}`);
console.log(`marketplaces live setting: ${mkt.live ? JSON.stringify(mkt.live) : "no row (none live)"}`);

let wrote = 0, skipped = 0;
for (const r of rows) {
  if (r.has_fit && !force) { skipped++; continue; }
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const fit = buildUnderwritingFit({
    brokerRegistrations,
    marketplacesLive: mkt.live,
    metrics: r.metrics, ask: num(r.amount_requested), useOfFunds: r.use_of_funds,
    stated: { monthlyRevenue: num(r.monthly_revenue), annualRevenue: num(r.annual_revenue), monthsInBusiness: num(r.time_in_business), creditScore: r.credit_score_range, state: r.state, industry: r.industry },
    statedFacts: readStatedFacts({ leadQual: r.lead_qual, notes: r.underwriting_context }),
    otherDocs: { count: Number(r.other_docs), names: [] },
  });
  console.log(`${r.deal_number}  ${fit.status.padEnd(10)} ${fit.recommendation.headline}`);
  if (dry) continue;
  const tag = "$fit" + crypto.randomUUID().replace(/-/g, "").slice(0, 8) + "$";
  const out = await sql(`update deal_underwriting set product_fit = ${tag}${JSON.stringify(fit)}${tag}::jsonb where id = '${r.id}'${force ? "" : " and product_fit is null"} returning id`);
  if (out.length !== 1) throw new Error(`${r.deal_number}: update matched ${out.length} rows`);
  wrote++;
}
console.log(`\n${rows.length} deals with a run · wrote ${wrote} · skipped (already had one) ${skipped}${dry ? " · DRY RUN" : ""}`);
