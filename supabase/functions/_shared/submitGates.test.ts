// Tests for the submit-to-funder gates (owner rulings, 2026-12-29).
// Run: deno test --allow-read supabase/functions/_shared/submitGates.test.ts
// Stub rows only — no merchant, no funder, nobody real.

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import {
  evaluateSubmitGates, readFit, readStatementMonths, STATEMENT_MONTHS_REQUIRED, PRODUCT_TYPE_FOR_REQUEST, programProductTypeFor,
  type OverrideRow, type SubmitGateInput, type UwAttemptRow, type UwRunRow,
} from "./submitGates.ts";
import { STATEMENT_MONTHS_REQUIRED as LIBRARY_MONTHS } from "./universalApp/sheets.ts";
import { STORED_PRODUCT_VALUE } from "./universalApp/definition.ts";

const T0 = "2026-12-20T10:00:00Z"; // the run
const T1 = "2026-12-21T10:00:00Z"; // after the run
const TB = "2026-12-19T10:00:00Z"; // before the run

const fit = (kind: string, status = "ok") => ({ engine: "uwFit/v3", status, status_reason: status === "ok" ? null : "numbers look broken", recommendation: { kind, headline: "x" }, rows: [] });
const run = (months: unknown, productFit: unknown = fit("line"), extra: Partial<UwRunRow> = {}): UwRunRow => ({
  version: 3, created_at: T0, metrics: months === undefined ? {} : { months_covered: months }, per_statement: [], product_fit: productFit, ...extra,
});
const confirmRow = (months: number, o: Partial<OverrideRow> = {}): OverrideRow => ({
  kind: "statement_months_confirmed", lender_id: null, by_name: "Ada Admin", reason: "Counted Jan–Apr statements in the file", confirmed_months: months, created_at: T1, ...o,
});
const noFitRow = (o: Partial<OverrideRow> = {}): OverrideRow => ({
  kind: "product_fit_not_a_fit", lender_id: null, by_name: "Ada Admin", reason: "Funder agreed to look at it by phone", confirmed_months: null, created_at: T1, ...o,
});
const input = (o: Partial<SubmitGateInput> & { r?: UwRunRow | null; a?: UwAttemptRow | null; ov?: OverrideRow[] } = {}): SubmitGateInput => ({
  mode: o.mode ?? "universal",
  run: o.run ?? { ok: true, value: o.r === undefined ? run(5) : o.r },
  attempt: o.attempt ?? { ok: true, value: o.a ?? null },
  overrides: o.overrides ?? { ok: true, value: o.ov ?? [] },
  lenderIds: o.lenderIds, lenderNames: o.lenderNames,
});
const gate = (i: SubmitGateInput, key: string) => evaluateSubmitGates(i).gates.find((g) => g.key === key)!;

// ── Fixture sanity: if this fails, every "refuses when…" below proves nothing ──
Deno.test("fixture: 5 readable months and a fit passes every gate", () => {
  const r = evaluateSubmitGates(input());
  assertEquals(r.enforced, true);
  assertEquals(r.refusals, []);
  assertEquals(r.ok, true);
  assertEquals(r.gates.map((g) => g.key), ["statements", "product_fit"]);
});

Deno.test("the required count is the rules library's, not a second number", () => {
  assertEquals(STATEMENT_MONTHS_REQUIRED, LIBRARY_MONTHS);
});

// ── Ruling 1: no statements, no submission ───────────────────────────────────
Deno.test("refuses under 4 months, in plain English, and offers no hand confirmation", () => {
  const r = evaluateSubmitGates(input({ r: run(3) }));
  assertEquals(r.ok, false);
  const g = r.gates.find((x) => x.key === "statements")!;
  assertEquals(g.ok, false);
  assertEquals(g.adminAction, null);
  assertMatch(g.message, /read 3 months/);
  assertMatch(g.message, /4 are needed/);
  assertMatch(g.message, /cannot be overridden/);
});

Deno.test("a hand confirmation NEVER overrules a readable count below 4", () => {
  const r = evaluateSubmitGates(input({ r: run(3), ov: [confirmRow(6)] }));
  assertEquals(r.ok, false);
  assertEquals(r.months?.kind, "short");
  assertEquals(gate(input({ r: run(3), ov: [confirmRow(6)] }), "statements").adminAction, null);
});

Deno.test("exactly 4 months passes", () => {
  assertEquals(evaluateSubmitGates(input({ r: run(4) })).ok, true);
});

Deno.test("no underwriting run: unreadable — never '0 months' — and a hand confirmation is offered", () => {
  const r = evaluateSubmitGates(input({ r: null }));
  assertEquals(r.months?.kind, "unreadable");
  const g = r.gates.find((x) => x.key === "statements")!;
  assertEquals(g.ok, false);
  assertEquals(g.adminAction, "confirm_months");
  assert(!/\b0 (of|months?)\b/i.test(g.message), g.message);
  assertMatch(g.message, /not been read by underwriting/);
});

Deno.test("a run that read nothing (months_covered 0) is 'could not read', not zero", () => {
  const s = readStatementMonths({ ok: true, value: run(0) }, { ok: true, value: null });
  assertEquals(s.kind, "unreadable");
  const g = gate(input({ r: run(0) }), "statements");
  assertEquals(g.adminAction, "confirm_months");
  assert(!/\b0 months\b/i.test(g.message), g.message);
});

Deno.test("null / absent / non-numeric count is unreadable", () => {
  for (const m of [null, undefined, "4", NaN, -1, 2.5]) {
    assertEquals(readStatementMonths({ ok: true, value: run(m) }, { ok: true, value: null }).kind, "unreadable", String(m));
  }
  assertEquals(readStatementMonths({ ok: true, value: run(5, fit("line"), { metrics: null }) }, { ok: true, value: null }).kind, "unreadable");
});

Deno.test("the underwriting read itself failing is unreadable and says it could not look", () => {
  const g = gate(input({ run: { ok: false, why: "connection timeout" } }), "statements");
  assertEquals(g.ok, false);
  assertEquals(g.adminAction, "confirm_months");
  assertMatch(g.message, /could not read/i);
  assertMatch(g.message, /connection timeout/);
});

Deno.test("3 months read but a statement file could not be opened: the true count is unknown", () => {
  const perStatement = [{ month: "Jan" }, { month: "Feb" }, { month: "Mar" }, { _error: "could not parse" }];
  const s = readStatementMonths({ ok: true, value: run(3, fit("line"), { per_statement: perStatement }) }, { ok: true, value: null });
  assertEquals(s.kind, "unreadable");
  const byCounts = readStatementMonths({ ok: true, value: run(3, fit("line"), { metrics: { months_covered: 3, documents_submitted: 5, documents_analyzed: 3 } }) }, { ok: true, value: null });
  assertEquals(byCounts.kind, "unreadable");
  // …but enough months read is enough, whatever else failed to open.
  assertEquals(readStatementMonths({ ok: true, value: run(4, fit("line"), { per_statement: [...perStatement, { month: "Apr" }] }) }, { ok: true, value: null }).kind, "enough");
});

Deno.test("3 months on the last good run, then a newer attempt that failed: unknown, not short", () => {
  const failed: UwAttemptRow = { started_at: T1, finished_at: T1, outcome: "error", detail: "extraction error: provider 400", underwriting_id: null };
  const s = readStatementMonths({ ok: true, value: run(3) }, { ok: true, value: failed });
  assertEquals(s.kind, "unreadable");
  // An older failed attempt does not unsettle a newer good run.
  assertEquals(readStatementMonths({ ok: true, value: run(3) }, { ok: true, value: { ...failed, started_at: TB } }).kind, "short");
});

Deno.test("no run and a failed attempt: says the attempt failed and quotes its own record", () => {
  const a: UwAttemptRow = { started_at: T1, finished_at: T1, outcome: "error", detail: "extraction error: provider 400", underwriting_id: null };
  const g = gate(input({ r: null, a }), "statements");
  assertEquals(g.adminAction, "confirm_months");
  assertMatch(g.message, /did not finish|failed/i);
  assertMatch(g.message, /extraction error: provider 400/);
});

Deno.test("unreadable + hand confirmation of 4: accepted, and names who confirmed", () => {
  const r = evaluateSubmitGates(input({ r: null, ov: [confirmRow(4)], run: { ok: true, value: run(0) } }));
  const g = r.gates.find((x) => x.key === "statements")!;
  assertEquals(g.ok, true);
  assertMatch(g.message, /Ada Admin/);
  assertMatch(g.message, /confirmed/);
  assertEquals(r.months?.kind, "enough");
});

Deno.test("unreadable + hand confirmation of 3: refused like a read 3", () => {
  const g = gate(input({ r: run(0), ov: [confirmRow(3)] }), "statements");
  assertEquals(g.ok, false);
  assertMatch(g.message, /Ada Admin/);
  assertMatch(g.message, /cannot be overridden/);
});

Deno.test("a confirmation with no name, no reason or no count does not count", () => {
  for (const bad of [confirmRow(5, { by_name: " " }), confirmRow(5, { reason: "" }), confirmRow(5, { confirmed_months: null }), confirmRow(5, { kind: "product_fit_not_a_fit" })]) {
    assertEquals(gate(input({ r: run(0), ov: [bad] }), "statements").ok, false);
  }
});

Deno.test("the newest confirmation wins", () => {
  const g = gate(input({ r: run(0), ov: [confirmRow(6, { created_at: TB }), confirmRow(2, { created_at: T1, by_name: "Bo Boss" })] }), "statements");
  assertEquals(g.ok, false);
  assertMatch(g.message, /Bo Boss/);
});

Deno.test("unreadable count and the confirmations could not be read: says so, does not say nobody confirmed", () => {
  const g = gate(input({ r: run(0), overrides: { ok: false, why: "permission denied" } }), "statements");
  assertEquals(g.ok, false);
  assertMatch(g.message, /could not read/i);
  assertMatch(g.message, /permission denied/);
});

// ── Ruling 2: no Product Fit result, no submission ───────────────────────────
Deno.test("refuses with no full Product Fit — no run, null, broken, unreadable, unrecognised", () => {
  const cases: [string, UwRunRow | null][] = [
    ["no run", null],
    ["null", run(5, null)],
    ["not an object", run(5, "fits")],
    ["broken", run(5, fit("none", "broken"))],
    ["unreadable", run(5, fit("none", "unreadable"))],
    ["unknown status", run(5, fit("line", "pending"))],
    ["unknown kind", run(5, fit("wibble"))],
    ["no recommendation", run(5, { status: "ok" })],
  ];
  for (const [label, r] of cases) {
    assertEquals(readFit({ ok: true, value: r }).kind, "no_result", label);
    const g = gate(input({ r }), "product_fit");
    assertEquals(g.ok, false, label);
    assertEquals(g.adminAction, null, label);
    assertMatch(g.message, /No Product Fit result, no submission/, label);
    assertMatch(g.message, /cannot be overridden/, label);
  }
});

Deno.test("a broken Product Fit is NOT 'nothing fits' — an override row does not clear it", () => {
  const r = evaluateSubmitGates(input({ r: run(5, fit("none", "broken")), ov: [noFitRow()] }));
  assertEquals(r.ok, false);
  assertEquals(r.fit?.kind, "no_result");
});

Deno.test("line, line_if and relief are fits", () => {
  for (const k of ["line", "line_if", "relief"]) assertEquals(readFit({ ok: true, value: run(5, fit(k)) }).kind, "fit", k);
});

// ── Ruling 3: nothing fits → a named admin with a reason ─────────────────────
Deno.test("refuses 'nothing fits' without an override, and offers the override", () => {
  const r = evaluateSubmitGates(input({ r: run(5, fit("none")) }));
  assertEquals(r.ok, false);
  assertEquals(r.fit?.kind, "nothing_fits");
  const g = r.gates.find((x) => x.key === "product_fit")!;
  assertEquals(g.adminAction, "override_no_fit");
  assertMatch(g.message, /nothing fits|No product fits/i);
  assertMatch(g.message, /named admin/);
});

Deno.test("accepts 'nothing fits' with an override that has a name and a reason", () => {
  const r = evaluateSubmitGates(input({ r: run(5, fit("none")), ov: [noFitRow()] }));
  assertEquals(r.ok, true);
  const g = r.gates.find((x) => x.key === "product_fit")!;
  assertMatch(g.message, /Ada Admin/);
  assertMatch(g.message, /Funder agreed to look at it by phone/);
});

Deno.test("an override missing its name or its reason is refused", () => {
  for (const bad of [noFitRow({ by_name: "" }), noFitRow({ reason: "   " }), noFitRow({ by_name: null })]) {
    assertEquals(evaluateSubmitGates(input({ r: run(5, fit("none")), ov: [bad] })).ok, false);
  }
});

Deno.test("an override written before this run was for an earlier result", () => {
  const g = gate(input({ r: run(5, fit("none")), ov: [noFitRow({ created_at: TB })] }), "product_fit");
  assertEquals(g.ok, false);
  assertEquals(g.adminAction, "override_no_fit");
  assertMatch(g.message, /earlier/);
});

Deno.test("an override for one funder covers that funder only; a deal-wide one covers all", () => {
  const names = { A: "Alpha Capital", B: "Beta Funding" };
  const one = evaluateSubmitGates(input({ r: run(5, fit("none")), ov: [noFitRow({ lender_id: "A" })], lenderIds: ["A", "B"], lenderNames: names }));
  assertEquals(one.ok, false);
  assertMatch(one.refusals.join(" "), /Beta Funding/);
  assert(!/Alpha Capital/.test(one.refusals.join(" ")));
  assertEquals(evaluateSubmitGates(input({ r: run(5, fit("none")), ov: [noFitRow({ lender_id: "A" })], lenderIds: ["A"], lenderNames: names })).ok, true);
  assertEquals(evaluateSubmitGates(input({ r: run(5, fit("none")), ov: [noFitRow()], lenderIds: ["A", "B"], lenderNames: names })).ok, true);
});

Deno.test("nothing fits and the overrides could not be read: says it could not look", () => {
  const g = gate(input({ r: run(5, fit("none")), overrides: { ok: false, why: "timeout" } }), "product_fit");
  assertEquals(g.ok, false);
  assertMatch(g.message, /could not read/i);
});

// ── Legacy: nothing new ──────────────────────────────────────────────────────
Deno.test("legacy mode adds no refusal, whatever the file looks like", () => {
  for (const i of [
    input({ mode: "legacy", r: null }),
    input({ mode: "legacy", r: run(1, fit("none")) }),
    input({ mode: "legacy", run: { ok: false, why: "down" }, overrides: { ok: false, why: "down" } }),
  ]) {
    const r = evaluateSubmitGates(i);
    assertEquals(r.enforced, false);
    assertEquals(r.ok, true);
    assertEquals(r.refusals, []);
    assertEquals(r.gates, []);
  }
});

Deno.test("'both' enforces exactly like 'universal'", () => {
  assertEquals(evaluateSubmitGates(input({ mode: "both", r: run(2) })).ok, false);
});

// ── Wording ──────────────────────────────────────────────────────────────────
Deno.test("no refusal ever says 'loan' — an advance is not one", () => {
  const all = [
    input({ r: null }), input({ r: run(0) }), input({ r: run(2) }), input({ r: run(5, null) }), input({ r: run(5, fit("none")) }),
    input({ r: run(5, fit("none", "broken")) }), input({ run: { ok: false, why: "x" } }), input({ r: run(0), ov: [confirmRow(2)] }),
  ].flatMap((i) => evaluateSubmitGates(i).gates.map((g) => g.message));
  assert(all.length > 8);
  for (const m of all) assert(!/\bloans?\b/i.test(m), m);
});

Deno.test("every refusal names what is missing and both lists agree", () => {
  const r = evaluateSubmitGates(input({ r: null }));
  assertEquals(r.refusals.length, 2);
  assertEquals(r.refusals, r.gates.filter((g) => !g.ok).map((g) => g.message));
});

// ── Funder check by product ──────────────────────────────────────────────────
Deno.test("each application product maps to a real lender_programs.product_type", () => {
  // The live CHECK constraint (read 2026-12-29).
  const LIVE = ["mca", "term_loan", "line_of_credit", "sba_loan", "equipment_financing", "invoice_factoring", "real_estate_cre", "asset_backed"];
  for (const stored of Object.values(STORED_PRODUCT_VALUE)) {
    const p = programProductTypeFor(stored);
    assert(p.known, stored);
    assert(LIVE.includes(p.productType), `${stored} → ${p.productType}`);
  }
  assertEquals(PRODUCT_TYPE_FOR_REQUEST.mca, "mca");
  assertEquals(programProductTypeFor("equipment_financing").productType, "equipment_financing");
});

Deno.test("an unknown or missing product is reported as unknown, and falls back to the advance list", () => {
  for (const v of [null, undefined, "", "crypto"]) {
    const p = programProductTypeFor(v as string | null);
    assertEquals(p.known, false);
    assertEquals(p.productType, "mca");
  }
});

// ── The browser copy is the same file ────────────────────────────────────────
Deno.test("src/lib/submitGates.ts is byte-for-byte this module", async () => {
  const here = await Deno.readTextFile(new URL("./submitGates.ts", import.meta.url));
  const there = await Deno.readTextFile(new URL("../../../src/lib/submitGates.ts", import.meta.url));
  assertEquals(there, here);
});
