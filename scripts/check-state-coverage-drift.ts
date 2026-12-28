// READ-ONLY drift check: Product Fit's state gate reads the STATE_COVERAGE table in
// lines.ts (a COPY — the engine is pure and also runs in the browser and offline, so
// it cannot query the database). The system of record for per-program state rules
// is lender_programs.excluded_states:
//     []     = funds every state (sourced)      NULL = not on file → "confirm"
//     [..]   = states that program does not fund
// This script SELECTs those rows and compares them, state by state, with what the
// engine's copy would decide. Run it after editing either side; the deploy script
// runs it as a gate before deploying underwrite-deal (scripts/deploy-edge-function.sh).
//
//   exit 0 = compared, no drift      exit 1 = DRIFT (a deploy must refuse)
//   exit 2 = could NOT compare (no token, network, unreadable answer) — that is
//            "unchecked", never "no drift"; the deploy script warns loudly on it.
//
//   SUPABASE_ACCESS_TOKEN=… deno run -A scripts/check-state-coverage-drift.ts
//
// States we hold back OURSELVES (rule.ours — e.g. California on Lendini until our
// DFPI licence is confirmed) are not funder rules and are not compared.
import { LINES, STATE_COVERAGE, type StateCoverageRow } from "../supabase/functions/_shared/productFit/lines.ts";

const REF = "ehibjeonqpqskhcvizow";
const TOKEN = Deno.env.get("SUPABASE_ACCESS_TOKEN");
const unreadable = (why: string): never => {
  console.error(`UNCHECKED — state coverage could not be compared: ${why}`);
  Deno.exit(2);
};
if (!TOKEN) unreadable("SUPABASE_ACCESS_TOKEN is not set");

const US = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");

// Every funder slot Product Fit scores → the lender_programs.product_type it stands for.
// `product` is the engine's product name where the slot's rule is per product.
type Slot = StateCoverageRow["slot"];
const MAP: { line: string; slot: Slot; product?: string; dbProduct: string }[] = [
  { line: "micro", slot: "primary", dbProduct: "mca" },
  { line: "micro", slot: "secondary", dbProduct: "mca" },
  { line: "wc", slot: "primary", dbProduct: "mca" },
  { line: "wc", slot: "secondary", dbProduct: "mca" },
  { line: "wc", slot: "last", dbProduct: "mca" },
  { line: "bridge", slot: "primary", dbProduct: "mca" },
  { line: "bridge", slot: "secondary", dbProduct: "mca" },
  { line: "bridge", slot: "last", dbProduct: "mca" },
  { line: "term", slot: "primary", product: "Term loan", dbProduct: "term_loan" },
  { line: "term", slot: "primary", product: "Line of credit", dbProduct: "line_of_credit" },
  { line: "term", slot: "primary", product: "Equipment financing", dbProduct: "equipment_financing" },
  { line: "term", slot: "secondary", product: "Term loan", dbProduct: "term_loan" },
  { line: "term", slot: "secondary", product: "Line of credit", dbProduct: "line_of_credit" },
  { line: "term", slot: "secondary", product: "Equipment financing", dbProduct: "equipment_financing" },
  { line: "term", slot: "secondary2", product: "Term loan", dbProduct: "term_loan" },
  { line: "term", slot: "secondary2", product: "Line of credit", dbProduct: "line_of_credit" },
  { line: "asset", slot: "primary", dbProduct: "asset_backed" },
  { line: "gig", slot: "primary", dbProduct: "mca" },
  // Debt Relief is not compared: VCF's only program row is `mca`; the bank-refinance
  // "All 50" in lines.ts comes from VCF's two web pages and has no program row to check.
];

const slotOf = (lineId: string, slot: Slot) => {
  const l = LINES.find((x) => x.id === lineId);
  return slot === "primary" ? l?.primary : slot === "secondary" ? l?.secondary : slot === "secondary2" ? l?.secondary2 : l?.lastResort;
};
/** What the engine's copy says for one state: "excluded" | "ok" | "unknown" (no row). Same row lookup as gateStateCoverage. */
function engineRule(line: string, slot: Slot, product?: string) {
  return (
    STATE_COVERAGE.find((c) => c.line === line && c.slot === slot && !!c.product && c.product === product) ??
    STATE_COVERAGE.find((c) => c.line === line && c.slot === slot && !c.product) ??
    null
  );
}

// An unreadable answer is NOT "no drift".
let db: { lender_id: string; product_type: string; excluded_states: string[] | null }[] = [];
try {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": "curl/8" },
    body: JSON.stringify({ query: "select lender_id, product_type, excluded_states from lender_programs" }),
    signal: AbortSignal.timeout(20_000),
  });
  db = await r.json();
  if (!r.ok || !Array.isArray(db)) unreadable(`could not read lender_programs (${r.status}): ${JSON.stringify(db).slice(0, 200)}`);
} catch (e) {
  unreadable(`request failed: ${(e as Error).message}`);
}
if (db.length === 0) unreadable("lender_programs returned 0 rows — refusing to call that 'no drift'");

let bad = 0, checked = 0;
for (const m of MAP) {
  const f = slotOf(m.line, m.slot);
  if (!f) { console.error(`✗ ${m.line}.${m.slot}: slot not found in lines.ts`); bad++; continue; }
  const name = `${f.shortName ?? f.name} [${m.line}.${m.slot}${m.product ? ` · ${m.product}` : ""}] ↔ lender_programs.${m.dbProduct}`;
  const rows = db.filter((p) => p.lender_id === f.lenderId && p.product_type === m.dbProduct);
  if (rows.length !== 1) { console.error(`✗ ${name}: expected 1 program row, found ${rows.length}`); bad++; continue; }
  const dbEx: string[] | null = rows[0].excluded_states === null ? null : (rows[0].excluded_states as string[]).map((s) => String(s).toUpperCase());
  const rule = engineRule(m.line, m.slot, m.product);
  checked++;
  if (dbEx === null || rule === null) {
    if (dbEx === null && rule === null) { console.log(`✓ ${name}: not on file on both sides (confirm)`); continue; }
    console.error(`✗ ${name}: ${dbEx === null ? "DB is NULL (not on file) but lines.ts has a rule" : `DB has ${JSON.stringify(dbEx)} but lines.ts has NO row (engine says "confirm")`}`);
    bad++;
    continue;
  }
  const engEx = US.filter((s) => (rule.rule.kind === "all" ? false : rule.rule.kind === "excludes" ? rule.rule.states.includes(s) : !rule.rule.states.includes(s)));
  const dbUs = US.filter((s) => dbEx.includes(s));
  const onlyDb = dbUs.filter((s) => !engEx.includes(s));
  const onlyEng = engEx.filter((s) => !dbUs.includes(s));
  if (onlyDb.length || onlyEng.length) {
    console.error(`✗ ${name}: ${onlyDb.length ? `DB excludes ${onlyDb.join(",")} but lines.ts does not. ` : ""}${onlyEng.length ? `lines.ts excludes ${onlyEng.join(",")} but DB does not.` : ""}`);
    bad++;
  } else console.log(`✓ ${name}: ${engEx.length ? `excludes ${engEx.length} state(s)` : "all states"}`);
}
console.log(`\n${checked} slot/program pairs compared · ${bad} drifted`);
if (bad) {
  console.error("lines.ts STATE_COVERAGE and lender_programs.excluded_states disagree. Fix the wrong side (the DB is the system of record), then: node scripts/sync-edge-product-fit.mjs");
  Deno.exit(1);
}
