// The document checklist's rows and the "is this the application?" name test.
// Run: deno test --no-check --allow-read --unstable-sloppy-imports scripts/submitDocs.test.ts
// (--no-check: utils/signing type-imports the portal service, which needs Vite's
//  import.meta.env types Deno does not have. `npx tsc --noEmit` checks the types.)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { looksLikeApplication } from "../src/lib/applicationDocName.ts";
import { checklistRowsFor, FUND_STEP_NOTE, LEGACY_DOC_ROWS, SLUG_FOR_DOC, uProductFor } from "../src/lib/documentChecklistRows.ts";
import { ALL_PRODUCTS, STORED_PRODUCT_VALUE } from "../src/lib/universalApp/definition.ts";
import { docsFor, fundersFor } from "../src/lib/universalApp/index.ts";

Deno.test("the versioned templates read as the application — the old word test missed all four", () => {
  for (const n of ["MCA V2", "Loan V1", "MCA V3", "Loan V2"]) {
    assert(!/application/i.test(n), `fixture: "${n}" must be a name the old test missed`);
    assert(looksLikeApplication(n), n);
  }
});

Deno.test("nothing the old word test caught is lost, except a disclosure", () => {
  for (const n of ["Funding Application", "Business Application 2026", "application.pdf"]) assert(looksLikeApplication(n), n);
  for (const n of ["Broker Disclosure", "MCA Application Disclosure", "", null, undefined, "Bank Statement Jan"]) assert(!looksLikeApplication(n), String(n));
});

Deno.test("every stored product value maps back to its product; anything else is null", () => {
  for (const p of ALL_PRODUCTS) assertEquals(uProductFor(STORED_PRODUCT_VALUE[p]), p);
  for (const v of [null, undefined, "", "crypto"]) assertEquals(uProductFor(v as string | null), null);
});

Deno.test("statements and the signed application are Submit rows; ID, voided check and ownership are Fund rows", () => {
  for (const p of ALL_PRODUCTS) {
    const rows = checklistRowsFor(p);
    const g = (slug: string) => rows.find((r) => r.slug === slug)?.group;
    assertEquals(g("application"), "submit", p);
    assertEquals(g("bank_statement"), "submit", p);
    assertEquals(g("id"), "fund", p);
    assertEquals(g("voided_check"), "fund", p);
    assertEquals(g("business_license"), "fund", p);
    for (const r of rows.filter((x) => x.group === "fund")) assert(r.note?.includes(FUND_STEP_NOTE), `${p} ${r.slug}`);
    for (const r of rows.filter((x) => x.group === "submit")) assert(!r.note?.includes(FUND_STEP_NOTE), `${p} ${r.slug}`);
  }
});

Deno.test("every document the rules library asks for has a row, under a slug, once", () => {
  for (const p of ALL_PRODUCTS) {
    const rows = checklistRowsFor(p);
    const slugs = rows.map((r) => r.slug);
    assertEquals(new Set(slugs).size, slugs.length, `${p}: duplicate row`);
    for (const f of fundersFor(p)) for (const d of docsFor(p, f)) assert(slugs.includes(SLUG_FOR_DOC[d.key] ?? d.key), `${p} ${d.key}`);
  }
});

Deno.test("no legacy row disappears — an old tick stays visible", () => {
  for (const p of ALL_PRODUCTS) {
    const slugs = checklistRowsFor(p).map((r) => r.slug);
    for (const l of LEGACY_DOC_ROWS) assert(slugs.includes(l.slug), `${p} lost ${l.slug}`);
  }
});

Deno.test("a document only one funder asks for says which", () => {
  // Advance: 1 West asks for photo ID, Bitty verifies identity itself.
  const id = checklistRowsFor("advance").find((r) => r.slug === "id")!;
  assert(id.note?.includes("1 West only"), id.note);
});

Deno.test("an advance row never says 'loan'", () => {
  for (const r of checklistRowsFor("advance")) assert(!/\bloans?\b/i.test(`${r.label} ${r.note ?? ""}`), r.label);
});

Deno.test("equipment and SBA carry their add-on documents as Submit rows", () => {
  const eq = checklistRowsFor("equipment");
  assertEquals(eq.find((r) => r.slug === "equipment_invoice")?.group, "submit");
  assertEquals(eq.find((r) => r.slug === "tax_return")?.group, "submit");
  const sba = checklistRowsFor("sba");
  for (const s of ["tax_return", "ytd_pnl", "balance_sheet", "debt_schedule"]) assertEquals(sba.find((r) => r.slug === s)?.group, "submit", s);
});
