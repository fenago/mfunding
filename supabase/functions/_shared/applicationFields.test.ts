// application-fields tests — the builder that prints on a signed document, and the
// rule that picks WHICH document.
//
//  1. buildFields GOLDEN. buildFields was moved verbatim out of
//     push-application-to-ghl/index.ts so the legacy send path and the universal
//     application build the GoHighLevel payload with one function. The golden was
//     captured from the PRE-MOVE code (scripts/capture-buildfields-golden.ts at
//     3705022) for ten invented rows, and this test demands the moved function's
//     output be byte-identical. Anyone who "tidies" buildFields changes what a
//     merchant signs, and this goes red.
//  2. laneForProduct. The lane comes from a CONFIRMED product. Unconfirmed or
//     unknown is a refusal — never a default to advance.
//
// Seen red before it was trusted: the golden test against a buildFields with one
// orNA() line dropped, and the lane table against an implementation that fell
// back to "advance". Fixtures are invented (the repo is public).
//
// Run: deno test --allow-read supabase/functions/_shared/applicationFields.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { buildFields, F, laneForProduct, LOAN_PRODUCTS, resolveDocLane } from "./application-fields.ts";

type Case = { name: string; lane: "advance" | "loan" | null; app: Record<string, unknown> };
const here = (f: string) => new URL(f, import.meta.url);
const fixtures: { cases: Case[] } = JSON.parse(Deno.readTextFileSync(here("./applicationFields.fixtures.json")));
const golden: { cases: Record<string, unknown> } = JSON.parse(Deno.readTextFileSync(here("./applicationFields.golden.json")));

Deno.test("buildFields: every fixture has a golden and every golden a fixture", () => {
  assertEquals(fixtures.cases.map((c) => c.name).sort(), Object.keys(golden.cases).sort());
  assert(fixtures.cases.length >= 8, "the golden covers too few rows to mean anything");
});

for (const c of fixtures.cases) {
  Deno.test(`buildFields golden: ${c.name} is byte-identical to the pre-move output`, () => {
    const now = JSON.stringify(buildFields(c.app, c.lane ?? undefined));
    const then = JSON.stringify(golden.cases[c.name]);
    assertEquals(now, then);
  });
}

Deno.test("buildFields golden is not vacuous: it carries real values, N/A proofing and both lanes", () => {
  const value = (name: string, id: string) =>
    (golden.cases[name] as Array<{ id: string; value: unknown }>).find((f) => f.id === id)?.value;
  assertEquals(value("advance_full", F.business_name), "Harbor Kiln Ceramics LLC");
  assertEquals(value("advance_full", F.product_requested_doc), "Merchant cash advance");
  assertEquals(value("loan_term_with_debts", F.product_requested_doc), "Term loan");
  assertEquals(value("blanks_no_lane", F.dba), "N/A");
  assertEquals(value("blanks_no_lane", F.active_mca_positions), 0);
  assertEquals(value("blanks_no_lane", F.product_requested_doc), undefined, "no lane → no credit block");
  assertEquals(value("advance_second_owner", F.additional_owner_name), "Ottoline Vantongeren");
  // The advance document never carries the word "loan" in what we push for it.
  for (const name of ["advance_full", "advance_second_owner", "blanks_advance_lane"]) {
    const text = JSON.stringify(golden.cases[name]);
    assert(!/loan/i.test(text), `${name}: an advance payload contains the word "loan"`);
  }
});

// ── laneForProduct ───────────────────────────────────────────────────────────
const CONFIRMED = "2026-12-29T15:04:05Z";

Deno.test("laneForProduct: the table", () => {
  const table: Array<[unknown, unknown, "advance" | "loan" | "lane_required"]> = [
    // a confirmed product
    ["mca", CONFIRMED, "advance"],
    ["term_loan", CONFIRMED, "loan"],
    ["line_of_credit", CONFIRMED, "loan"],
    ["equipment_financing", CONFIRMED, "loan"],
    ["sba_loan", CONFIRMED, "loan"],
    ["asset_backed", CONFIRMED, "loan"],
    [" mca ", CONFIRMED, "advance"],
    ["mca", new Date(CONFIRMED), "advance"],
    // NOT confirmed — refused whatever the product says ('mca' is the column default)
    ["mca", null, "lane_required"],
    ["mca", undefined, "lane_required"],
    ["mca", "", "lane_required"],
    ["mca", "   ", "lane_required"],
    ["mca", "not a date", "lane_required"],
    ["mca", new Date("nope"), "lane_required"],
    ["mca", true, "lane_required"],
    ["mca", 0, "lane_required"],
    ["term_loan", null, "lane_required"],
    ["sba_loan", undefined, "lane_required"],
    // confirmed, but a value we have no document for
    [null, CONFIRMED, "lane_required"],
    [undefined, CONFIRMED, "lane_required"],
    ["", CONFIRMED, "lane_required"],
    ["vcf", CONFIRMED, "lane_required"],
    ["MCA", CONFIRMED, "lane_required"],
    ["equipment", CONFIRMED, "lane_required"], // the client's product id, not the stored value
    ["sba", CONFIRMED, "lane_required"],
    ["advance", CONFIRMED, "lane_required"],
    ["loan", CONFIRMED, "lane_required"],
    [42, CONFIRMED, "lane_required"],
    [["mca"], CONFIRMED, "lane_required"],
  ];
  for (const [product, confirmedAt, want] of table) {
    const got = laneForProduct(product, confirmedAt);
    const label = `laneForProduct(${JSON.stringify(product)}, ${JSON.stringify(confirmedAt)})`;
    if (want === "lane_required") {
      assertEquals(got.ok, false, label);
      if (!got.ok) {
        assertEquals(got.reason, "lane_required", label);
        assert(got.detail.length > 0, `${label}: a refusal must say why`);
        assert(!("lane" in got), `${label}: a refusal must not carry a lane`);
      }
    } else {
      assertEquals(got, { ok: true, lane: want }, label);
    }
  }
});

Deno.test("laneForProduct: every stored loan product is a loan, and nothing unconfirmed ever comes back as advance", () => {
  for (const p of LOAN_PRODUCTS) assertEquals(laneForProduct(p, CONFIRMED), { ok: true, lane: "loan" });
  for (const p of ["mca", ...LOAN_PRODUCTS, "", null, "zzz"]) {
    assertEquals(laneForProduct(p, null).ok, false, `unconfirmed ${String(p)} was given a lane`);
  }
});

Deno.test("resolveDocLane (the legacy path) is untouched: it still defaults an unconfirmed 'mca' to advance", () => {
  // This is exactly the behaviour laneForProduct refuses. Pinned so nobody 'fixes'
  // the legacy function while the old send path still depends on it.
  assertEquals(resolveDocLane(undefined, "mca", []).lane, "advance");
  assertEquals(resolveDocLane(undefined, null, []).lane, "advance");
  assertEquals(resolveDocLane(undefined, "term_loan", []).lane, "loan");
  assertEquals(resolveDocLane(undefined, "mca", ["term_loan"]).lane, null);
  assertEquals(resolveDocLane("loan", "mca", []).lane, "loan");
});
