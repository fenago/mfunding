// Universal application — the edge copy and the browser copy must AGREE.
//
// src/lib/universalApp/ is the source; supabase/functions/_shared/universalApp/ is
// generated from it by scripts/sync-edge-universal-app.mjs, whose --check compares
// the TEXT. This test compares the BEHAVIOUR, which --check cannot: the two copies
// resolve bittyIndustries / oneWestCatalog from different files (src/components/…
// vs the Product Fit edge copy), so identical text could still give different
// answers if those drifted.
//
// It imports both copies side by side and demands they agree on every field's key,
// requiredAt, products and storage, on the step order, and on the output of
// stageStatus / merchantGapsFor / the SSN rule (and flags, documents and the
// signable document) for invented applications across every product and funder.
//
// Seen red before it was trusted: with the edge copy's EIN moved from "sign" to
// "submit", and separately with its ssnStatus accepting 8 digits. Invented data only.
//
// Run: deno test --allow-read --unstable-sloppy-imports scripts/universalAppParity.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import * as srcDef from "../src/lib/universalApp/definition";
import * as srcLib from "../src/lib/universalApp/index";
import * as edgeDef from "../supabase/functions/_shared/universalApp/definition.ts";
import * as edgeLib from "../supabase/functions/_shared/universalApp/index.ts";
import type { Answers, DocsOnFile, FunderId, UProduct } from "../src/lib/universalApp/types";

const NOW = new Date("2026-12-29T12:00:00Z");
const PRODUCTS: UProduct[] = ["advance", "term_loan", "line_of_credit", "equipment", "sba"];
const FUNDERS: FunderId[] = ["one_west", "bitty"];
const STEPS = ["qualify", "send", "sign", "submit", "fund"];

// ── Invented applications ────────────────────────────────────────────────────
const QUALIFIED: Answers = { amount_requested: 45000, monthly_revenue: 38500, time_in_business_months: 40, credit_score_self_reported: "640" };
const SENDABLE: Answers = {
  ...QUALIFIED, business_legal_name: "Harbor Kiln Ceramics LLC",
  owner_first_name: "Marisol", owner_last_name: "Okonkwo-Reyes", owner_phone: "(555) 010-7714", owner_email: "marisol@harborkiln.example",
};
const SIGNABLE: Answers = {
  ...SENDABLE, use_of_funds: "Inventory or materials", business_type: "LLC", ein: "00-4417729", business_start_date: "2019-03-14",
  industry: "Pottery studio", business_phone: "(555) 010-2231", business_email: "office@harborkiln.example",
  business_address: "18 Saltmarsh Row", business_city: "Port Elowen", business_state: "OH", business_zip: "43000",
  owner_title: "Managing Member", owner_ownership_pct: 100, owner_dob: "1984-06-02", owner_ssn: "900-55-0142",
  owner_home_address: "4 Lantern Close", owner_home_city: "Port Elowen", owner_home_state: "OH", owner_home_zip: "43001",
  broker_disclosure_ack: true,
};
const FIXTURES: Array<{ name: string; answers: Answers; docs: DocsOnFile; opts: { productFitRun: boolean; productFitSaysNoFit?: boolean; override?: { by: string; reason: string } | null } }> = [
  { name: "blank", answers: {}, docs: {}, opts: { productFitRun: false } },
  { name: "qualified only", answers: QUALIFIED, docs: {}, opts: { productFitRun: false } },
  { name: "sendable", answers: SENDABLE, docs: {}, opts: { productFitRun: false } },
  { name: "signable, last-four SSN, placeholders", answers: { ...SIGNABLE, owner_ssn: "0142", owner_dob: "1980-10-01", bank_routing_number: "XXXX", bank_account_number: "XXXX" }, docs: { statements: 2 }, opts: { productFitRun: true } },
  { name: "signed, statements short", answers: SIGNABLE, docs: { signed_application: true, statements: 3 }, opts: { productFitRun: true } },
  {
    name: "ready to submit, Bitty extras, equipment and SBA add-ons",
    answers: { ...SIGNABLE, business_checking_account: true, bitty_industry: "Restaurants", equipment_description: "Gas kiln", equipment_cost: 61000, real_estate_owned: "none", funding_timeline: "Within days" },
    docs: { signed_application: true, statements: 4, equipment_invoice: true, business_tax_return_latest: true, business_tax_returns_2yr: true, ytd_pnl: true, balance_sheet: true, debt_schedule: true },
    opts: { productFitRun: true },
  },
  {
    name: "not a fit, overridden, fully fundable",
    answers: { ...SIGNABLE, bank_name: "Tidewater Example Bank", bank_routing_number: "999999992", bank_account_number: "000771234508", business_checking_account: false, industry: "Cannabis" },
    docs: { signed_application: true, statements: 6, voided_check: true, photo_id: true, proof_of_ownership: true },
    opts: { productFitRun: true, productFitSaysNoFit: true, override: { by: "Invented Reviewer", reason: "Funder agreed by phone to look at it" } },
  },
  {
    name: "weak file: low score band, tiny revenue, young business, override missing a reason",
    answers: { ...SENDABLE, credit_score_self_reported: "480-520", monthly_revenue: "$4,000", time_in_business_months: 3, amount_requested: "900000", use_of_funds: "Cover ongoing losses" },
    docs: { statements: 1 },
    opts: { productFitRun: true, productFitSaysNoFit: true, override: { by: "Invented Reviewer", reason: " " } },
  },
];

const same = (a: unknown, b: unknown, what: string) => assertEquals(JSON.stringify(a), JSON.stringify(b), what);

Deno.test("the field list is identical: key, requiredAt, products, storage — in the same order", () => {
  const shape = (fields: typeof srcDef.FIELDS) => fields.map((f) => ({ key: f.key, requiredAt: f.requiredAt, products: f.products, storage: f.storage }));
  assert(srcDef.FIELDS.length > 80, "the source field list looks truncated");
  assertEquals(edgeDef.FIELDS.length, srcDef.FIELDS.length);
  const a = shape(srcDef.FIELDS), b = shape(edgeDef.FIELDS);
  for (let i = 0; i < a.length; i++) assertEquals(b[i], a[i], `field #${i} (${a[i].key})`);
  // And everything else about a field (label, input, options, help, askedAt, merchantFacing).
  same(edgeDef.FIELDS, srcDef.FIELDS, "FIELDS in full");
  for (const p of PRODUCTS) same(edgeLib.fieldsFor(p).map((f) => f.key), srcLib.fieldsFor(p).map((f) => f.key), `fieldsFor(${p})`);
  same(edgeLib.STORED_PRODUCT_VALUE, srcLib.STORED_PRODUCT_VALUE, "STORED_PRODUCT_VALUE");
  same(edgeLib.PRODUCT_LABELS, srcLib.PRODUCT_LABELS, "PRODUCT_LABELS");
  assertEquals(edgeLib.STATEMENT_MONTHS_REQUIRED, srcLib.STATEMENT_MONTHS_REQUIRED);
});

Deno.test("the step order is qualify → send → sign → submit → fund in both copies", () => {
  for (const lib of [srcLib, edgeLib]) {
    assertEquals(lib.stageStatus({}, {}, "advance", "one_west", { productFitRun: false, now: NOW }).map((s) => s.stage), STEPS);
  }
  // Every requiredAt names one of the five steps (or nothing).
  for (const f of edgeDef.FIELDS) assert(f.requiredAt === null || STEPS.includes(f.requiredAt), `${f.key}: ${f.requiredAt}`);
});

Deno.test("stageStatus agrees for every fixture × product × funder", () => {
  let compared = 0, ready = 0, blocked = 0;
  for (const fx of FIXTURES) {
    for (const product of PRODUCTS) {
      for (const funder of FUNDERS) {
        const opts = { ...fx.opts, now: NOW };
        const a = srcLib.stageStatus(fx.answers, fx.docs, product, funder, opts);
        const b = edgeLib.stageStatus(fx.answers, fx.docs, product, funder, opts);
        same(b, a, `stageStatus — ${fx.name} / ${product} / ${funder}`);
        compared++;
        for (const s of a) s.ready ? ready++ : blocked++;
      }
    }
  }
  assertEquals(compared, FIXTURES.length * PRODUCTS.length * FUNDERS.length);
  // Not vacuous: the fixtures reach both ready and blocked steps, including a ready submit and fund.
  assert(ready > 20 && blocked > 20, `fixtures do not exercise both outcomes (ready ${ready}, blocked ${blocked})`);
  const full = srcLib.stageStatus(FIXTURES[6].answers, FIXTURES[6].docs, "advance", "one_west", { ...FIXTURES[6].opts, now: NOW });
  assertEquals(full.map((s) => s.ready), [true, true, true, true, true], "the fully fundable fixture should clear all five steps");
  assertEquals(full[3].overridden, true);
});

Deno.test("merchantGapsFor and the gap line agree for every fixture × product", () => {
  const counts = new Set<number>();
  for (const fx of FIXTURES) {
    for (const product of PRODUCTS) {
      const a = srcLib.merchantGapsFor(fx.answers, product).map((f) => f.key);
      same(edgeLib.merchantGapsFor(fx.answers, product).map((f) => f.key), a, `merchantGapsFor — ${fx.name} / ${product}`);
      assertEquals(edgeLib.merchantGapLine(fx.answers, product), srcLib.merchantGapLine(fx.answers, product));
      counts.add(a.length);
    }
  }
  assert(counts.has(0) && counts.size >= 3, `gap counts are not varied enough to mean anything: ${[...counts]}`);
});

Deno.test("the SSN rule agrees: ssnStatus, maskSsn, isAnswered, isPlaceholder", () => {
  const values: unknown[] = [
    "900-55-0142", "900550142", "900 55 0142", "900.55.0142", "0142", "xxx-xx-0142", "•••-••-0142", "***-**-0142",
    "000-00-0000", "0000", "", "   ", "90055014", "9005501422", "12345", "abc", "900-55-014a", "XXXX", null, undefined, 900550142, true, {},
  ];
  const seen = new Set<string>();
  for (const v of values) {
    const label = `(${JSON.stringify(v)})`;
    assertEquals(edgeLib.ssnStatus(v), srcLib.ssnStatus(v), `ssnStatus${label}`);
    assertEquals(edgeLib.maskSsn(v), srcLib.maskSsn(v), `maskSsn${label}`);
    for (const key of ["owner_ssn", "owner2_ssn", "owner_dob", "bank_routing_number", "ein"]) {
      assertEquals(edgeLib.isAnswered(key, v), srcLib.isAnswered(key, v), `isAnswered(${key})${label}`);
      assertEquals(edgeLib.isPlaceholder(key, v), srcLib.isPlaceholder(key, v), `isPlaceholder(${key})${label}`);
    }
    seen.add(srcLib.ssnStatus(v));
  }
  assertEquals([...seen].sort(), ["full", "last4", "missing"]);
  assertEquals(edgeLib.maskSsn("900-55-0142"), "•••-••-0142");
});

Deno.test("flags, alternatives, documents, sheets and the signable document agree too", () => {
  let flags = 0;
  for (const fx of FIXTURES) {
    for (const product of PRODUCTS) {
      const a = srcLib.evaluateFlags(fx.answers, product, NOW);
      same(edgeLib.evaluateFlags(fx.answers, product, NOW), a, `evaluateFlags — ${fx.name} / ${product}`);
      same(edgeLib.alternativesFor(fx.answers, product, NOW), srcLib.alternativesFor(fx.answers, product, NOW), `alternativesFor — ${fx.name} / ${product}`);
      same(edgeLib.buildSignableDocument(fx.answers, product), srcLib.buildSignableDocument(fx.answers, product), `buildSignableDocument — ${fx.name} / ${product}`);
      flags += a.length;
    }
  }
  assert(flags > 50, "the fixtures raise too few flags to compare anything");
  for (const product of PRODUCTS) {
    same(edgeLib.fundersFor(product), srcLib.fundersFor(product), `fundersFor(${product})`);
    assertEquals(edgeLib.signableDocumentFor(product), srcLib.signableDocumentFor(product));
    for (const funder of FUNDERS) {
      same(edgeLib.docsFor(product, funder), srcLib.docsFor(product, funder), `docsFor(${product}, ${funder})`);
      same(edgeLib.sheetFor(funder, product), srcLib.sheetFor(funder, product), `sheetFor(${funder}, ${product})`);
    }
  }
});

Deno.test("the advance document carries no lending wording in either copy", () => {
  for (const lib of [srcLib, edgeLib]) {
    const text = lib.documentText(lib.buildSignableDocument(SIGNABLE, "advance"));
    assert(!/\bloans?\b/i.test(text), "the advance document contains the word “loan”");
  }
});
