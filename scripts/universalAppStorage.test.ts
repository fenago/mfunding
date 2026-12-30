// The live application's storage mapping, the send-mode switch, and the parsing of
// what the two application functions answer.
// Run: deno test --allow-read --unstable-sloppy-imports scripts/universalAppStorage.test.ts
//
// Every value here is made up (123 Test St, 000-style numbers). No real merchant,
// SSN or tax ID belongs in this file — the repo is public.
//
// Seen red before trusted: see the notes on the individual tests.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ALL_PRODUCTS, fieldsFor, PLACEHOLDER_DOB, STORED_PRODUCT_VALUE } from "../src/lib/universalApp/definition.ts";
import type { Answers, FieldDef, UProduct } from "../src/lib/universalApp/types.ts";
import {
  answersToRowPatch,
  NOT_EDITED_HERE,
  productFromRow,
  productPatch,
  rowToAnswers,
  SELECT_COLUMNS,
  storagePath,
  STORED_FIELDS,
  withOnFileSsn,
} from "../src/lib/universalAppStorage.ts";
import { parseApplicationSendMode, sendModeUnknown, sendModeUnreadableLine, sendModeView } from "../src/lib/applicationSendMode.ts";

const FAKE_SSN = "900-00-4321"; // 9xx area numbers are never issued

function sample(f: FieldDef): Answers[string] {
  if (f.key.endsWith("_ssn")) return FAKE_SSN;
  if (f.key === "credit_score_self_reported") return 640;
  switch (f.input) {
    case "money": return 12500;
    case "number": return 7;
    case "percent": return 50;
    case "yesno": return true;
    case "date": return "2015-03-09";
    case "select": return f.options?.[0] ?? "x";
    case "state": return "FL";
    case "email": return "owner@example.com";
    case "phone": return "5555550100";
    default: return `test ${f.key}`;
  }
}

const storedFor = (p: UProduct) => fieldsFor(p).filter((f) => storagePath(f) !== null && !NOT_EDITED_HERE.has(f.key) && f.key !== "product_requested");

/** What the row would hold after the patch, the way Postgres hands a FULL row back. */
const asRow = (patch: Record<string, unknown>) => ({ id: "row-1", ...patch });

/** The same row through the narrow read: the second owner arrives as owner2_* aliases, the list itself does not. */
function asNarrowRead(patch: Record<string, unknown>) {
  const { additional_owners, ...rest } = patch;
  const o = Array.isArray(additional_owners) ? (additional_owners[0] as Record<string, unknown>) : {};
  const aliased: Record<string, unknown> = { id: "row-1", ...rest };
  for (const f of STORED_FIELDS) {
    const p = storagePath(f)!;
    if (p.kind === "owner2" && !f.key.endsWith("_ssn")) aliased[f.key] = o[p.key] ?? null;
  }
  return aliased;
}

for (const product of ALL_PRODUCTS) {
  Deno.test(`round trip — ${product}: every stored answer survives answers → row → answers`, () => {
    const fields = storedFor(product);
    assert(fields.length > 10, "a product with almost no stored fields means the mapping is broken");
    const answers: Answers = {};
    for (const f of fields) answers[f.key] = sample(f);

    const { patch, written, rejected } = answersToRowPatch(answers, fields.map((f) => f.key));
    assertEquals(rejected, {});
    assertEquals(new Set(written), new Set(fields.map((f) => f.key)));

    const expected: Answers = Object.fromEntries(Object.entries(answers).filter(([k]) => !k.endsWith("_ssn")));
    assertEquals(rowToAnswers(asRow(patch)), expected, "full-row shape");
    assertEquals(rowToAnswers(asNarrowRead(patch)), expected, "narrow-read shape");
  });
}

Deno.test("second owner lands in additional_owners[0] and keeps what was already there", () => {
  const keys = ["owner2_first_name", "owner2_last_name", "owner2_ownership_pct"].filter((k) => STORED_FIELDS.some((f) => f.key === k));
  assert(keys.length >= 2, "the second owner has stored fields");
  const answers: Answers = { owner2_first_name: "Pat", owner2_last_name: "Example", owner2_ownership_pct: 40 };
  const existing = [{ ssn: FAKE_SSN, title: "CFO" }, { first: "Third" }];
  const r = answersToRowPatch(answers, keys, { additional_owners: existing });
  assert(r.touchesOwners);
  const list = r.patch.additional_owners as Record<string, unknown>[];
  assertEquals(list.length, 2, "a third owner already stored is not dropped");
  assertEquals(list[0].ssn, FAKE_SSN, "a stored value this patch did not touch is kept");
  assertEquals(list[0].title, "CFO");
  assertEquals(rowToAnswers(asRow(r.patch)).owner2_first_name, "Pat");
  // A patch that touches no second-owner field must not send the list at all.
  const other = answersToRowPatch({ business_legal_name: "Test Co LLC" }, ["business_legal_name"]);
  assertEquals(other.touchesOwners, false);
  assert(!("additional_owners" in other.patch));
});

Deno.test("equipment answers merge into the equipment object instead of replacing it", () => {
  const eq = fieldsFor("equipment").filter((f) => { const p = storagePath(f); return p?.kind === "object" && p.column === "equipment"; });
  assert(eq.length >= 2, "equipment has object-stored fields");
  const [a, b] = eq;
  const first = answersToRowPatch({ [a.key]: sample(a) }, [a.key]);
  const second = answersToRowPatch({ [b.key]: sample(b) }, [b.key], { equipment: first.patch.equipment });
  const back = rowToAnswers(asRow(second.patch));
  assertEquals(back[a.key], sample(a), "the first answer is still there after the second save");
  assertEquals(back[b.key], sample(b));
});

Deno.test("an SSN is written but never read back — from either row shape, or asked for by the read", () => {
  const r = answersToRowPatch({ owner_ssn: FAKE_SSN, owner2_ssn: FAKE_SSN }, ["owner_ssn", "owner2_ssn"]);
  assertEquals(r.patch.owner_ssn, FAKE_SSN);
  const back = rowToAnswers(asRow(r.patch));
  assert(!("owner_ssn" in back) && !("owner2_ssn" in back));
  assert(!JSON.stringify(back).includes("4321"));
  // The read itself: no `*`, no SSN column, and the owners list is never selected whole.
  const cols = SELECT_COLUMNS.split(",").map((c) => c.trim());
  assert(!cols.includes("*"));
  assert(!cols.some((c) => /ssn/i.test(c)), `SSN in the read: ${cols.filter((c) => /ssn/i.test(c))}`);
  assert(!cols.includes("additional_owners"));
});

Deno.test("a blank SSN box never erases the stored number; an unusable one is refused with the reason", () => {
  assertEquals(answersToRowPatch({ owner_ssn: "" }, ["owner_ssn"]).patch, {});
  assertEquals(answersToRowPatch({}, ["owner_ssn"]).patch, {});
  const bad = answersToRowPatch({ owner_ssn: "12" }, ["owner_ssn"]);
  assertEquals(bad.patch, {});
  assert("owner_ssn" in bad.rejected);
});

Deno.test("stand-ins are neither written nor read: XXXX bank numbers, the 1980-10-01 date, an all-zero SSN", () => {
  const answers: Answers = { bank_routing_number: "XXXX", bank_account_number: "xxxx-xxxx", owner_dob: PLACEHOLDER_DOB, owner_ssn: "000-00-0000" };
  const r = answersToRowPatch(answers, Object.keys(answers));
  assertEquals(r.patch, {});
  const back = rowToAnswers({ id: "r", bank_routing_number: "XXXX", bank_account_number: "XXXX", owner_dob: PLACEHOLDER_DOB, business_legal_name: "Test Co LLC" });
  assertEquals(back, { business_legal_name: "Test Co LLC" });
});

Deno.test("clearing an answer writes null; a credit score outside 300–850 is refused, not clamped", () => {
  assertEquals(answersToRowPatch({}, ["business_dba"]).patch, { business_dba: null });
  const bad = answersToRowPatch({ credit_score_self_reported: 7 }, ["credit_score_self_reported"]);
  assertEquals(bad.patch, {});
  assert("credit_score_self_reported" in bad.rejected);
});

Deno.test("picking a product writes the stored value AND the confirmation stamp; the default alone confirms nothing", () => {
  const now = new Date("2026-12-29T15:00:00Z");
  for (const p of ALL_PRODUCTS) {
    const patch = productPatch(p, now);
    assertEquals(patch.product_requested, STORED_PRODUCT_VALUE[p]);
    assertEquals(patch.product_confirmed_at, now.toISOString());
    assertEquals(productFromRow(patch), { product: p, confirmed: true, storedValue: STORED_PRODUCT_VALUE[p] });
  }
  // product_requested defaults to "mca" on every row.
  assertEquals(productFromRow({ product_requested: "mca", product_confirmed_at: null }).confirmed, false);
  assertEquals(productFromRow({ product_requested: "asset_backed", product_confirmed_at: now.toISOString() }).product, null);
});

Deno.test("what is on file for an SSN feeds the rules without the number: last four stays last four", () => {
  const full = withOnFileSsn({}, { owner_ssn: { status: "full", masked: "•••-••-4321" } });
  assertEquals(String(full.owner_ssn).replace(/\D/g, "").length, 9);
  assert(String(full.owner_ssn).endsWith("4321"));
  const last4 = withOnFileSsn({}, { owner_ssn: { status: "last4", masked: "•••-••-4321" } });
  assertEquals(String(last4.owner_ssn).replace(/\D/g, ""), "4321");
  // Typing wins over what is on file; unknown adds nothing.
  assertEquals(withOnFileSsn({ owner_ssn: FAKE_SSN }, { owner_ssn: { status: "last4", masked: "•••-••-1111" } }).owner_ssn, FAKE_SSN);
  assert(!("owner_ssn" in withOnFileSsn({}, {})));
});

// Seen red 2026-12-30: with the old parser (unreadable/absent → mode "legacy") every
// assertion below on `mode: null` / "unreadable" failed; and with sendModeView made to
// return "legacy" for a failed read, the "never a mode" loop failed.
Deno.test("send mode: only a READ legacy / both / universal is a mode — unreadable and absent are never legacy", () => {
  assertEquals(parseApplicationSendMode({ value: "both" }, null), { mode: "both", status: "ok" });
  assertEquals(parseApplicationSendMode({ value: "universal" }, null).mode, "universal");
  assertEquals(parseApplicationSendMode({ value: "legacy" }, null).mode, "legacy");
  const absent = parseApplicationSendMode(null, null);
  assertEquals([absent.mode, absent.status], [null, "absent"]);
  for (const bad of [{ value: "BOTH" }, { value: { mode: "both" } }, { value: true }, {}]) {
    const r = parseApplicationSendMode(bad, null);
    assertEquals([r.mode, r.status], [null, "unreadable"]);
  }
  // A failed read is unreadable even if a row somehow came with it — and carries the reason.
  const failed = parseApplicationSendMode({ value: "universal" }, { message: "timeout" });
  assertEquals([failed.mode, failed.status, failed.status !== "ok" && failed.why], [null, "unreadable", "timeout"]);
});

Deno.test("send mode: what a screen branches on is never a mode unless one was read", () => {
  assertEquals(sendModeView(null), "checking");
  assertEquals(sendModeView(undefined), "checking");
  assertEquals(sendModeView(parseApplicationSendMode({ value: "legacy" }, null)), "legacy");
  assertEquals(sendModeView(parseApplicationSendMode({ value: "universal" }, null)), "universal");
  for (const r of [parseApplicationSendMode(null, null), parseApplicationSendMode({ value: "x" }, null), parseApplicationSendMode({ value: "legacy" }, { message: "boom" })]) {
    assertEquals(sendModeView(r), "unreadable");
    assert(sendModeUnknown(sendModeView(r)));
  }
  assert(sendModeUnknown("checking") && !sendModeUnknown("legacy") && !sendModeUnknown("both") && !sendModeUnknown("universal"));
  // The printed line gives the reason, says nothing was sent, and never names a mode.
  const line = sendModeUnreadableLine("timeout");
  assert(line.includes("(timeout)") && line.includes("nothing was sent") && line.includes("Reload"));
  assert(!/legacy|universal|\bboth\b/i.test(sendModeUnreadableLine()) && !sendModeUnreadableLine("  ").includes("()"));
});
