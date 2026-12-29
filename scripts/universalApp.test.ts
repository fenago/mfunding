// Universal application (PREVIEW) — the rules library in src/lib/universalApp.
// Run: deno test --allow-read --unstable-sloppy-imports scripts/universalApp.test.ts
//
// Seen to fail before it was trusted: the whole file went red against the
// throwing stubs, and the FICO test went red again against a deliberately
// broken rule (contested band treated as a decline). See the commit message.
import {
  alternativesFor,
  docsFor,
  evaluateFlags,
  fieldsFor,
  fundersFor,
  FUNDER_LABELS,
  isAnswered,
  PRODUCT_LABELS,
  sheetFor,
  signableDocumentFor,
  stageStatus,
  STATEMENT_MONTHS_REQUIRED,
  type Answers,
  type DocsOnFile,
  type FunderId,
  type StageStatus,
  type UProduct,
} from "../src/lib/universalApp/index.ts";

function eq<T>(actual: T, expected: T, msg: string) {
  if (actual !== expected) throw new Error(`${msg}: expected ${String(expected)}, got ${String(actual)}`);
}
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

const PRODUCTS: UProduct[] = ["advance", "term_loan", "line_of_credit", "equipment", "sba"];
const LOANS: UProduct[] = ["term_loan", "line_of_credit", "equipment", "sba"];

/** A file with every Send + Submit field answered (no bank numbers). */
const SUBMIT_ANSWERS: Answers = {
  business_legal_name: "Harbor Street Bakery LLC",
  business_type: "LLC",
  ein: "12-3456789",
  business_start_date: "2019-03-01",
  industry: "Restaurant - Limited-service",
  business_phone: "5615550100",
  business_email: "office@example.com",
  business_address: "1 Harbor St",
  business_city: "Miami",
  business_state: "FL",
  business_zip: "33101",
  owner_first_name: "Dana",
  owner_last_name: "Reyes",
  owner_title: "Owner",
  owner_ownership_pct: 100,
  owner_dob: "1975-06-15",
  owner_email: "dana@example.com",
  owner_phone: "5615550101",
  owner_home_address: "2 Palm Ave",
  owner_home_city: "Miami",
  owner_home_state: "FL",
  owner_home_zip: "33102",
  amount_requested: 40000,
  use_of_funds: "Payroll, rent or other running costs",
  monthly_revenue: 60000,
};
const SEND_ANSWERS: Answers = {
  business_legal_name: "Harbor Street Bakery LLC",
  owner_first_name: "Dana",
  owner_last_name: "Reyes",
  owner_phone: "5615550101",
  owner_email: "dana@example.com",
  amount_requested: 40000,
};
const SUBMIT_DOCS: DocsOnFile = { signed_application: true, statements: 4 };
const FIT_OK = { productFitRun: true };

const stage = (rows: StageStatus[], s: "send" | "submit" | "fund") => rows.find((r) => r.stage === s)!;
const submit = (a: Answers, d: DocsOnFile, p: UProduct, f: FunderId, o: Parameters<typeof stageStatus>[4]) =>
  stage(stageStatus(a, d, p, f, o), "submit");
const level = (a: Answers, p: UProduct, f: FunderId, field: string) =>
  evaluateFlags(a, p).filter((x) => x.funder === f && x.fieldKey === field && x.level !== "info").map((x) => x.level).join(",");

// ── placeholders ─────────────────────────────────────────────────────────────

Deno.test("placeholders are not answers: QuickApp DOB, XXXX bank numbers, blanks", () => {
  eq(isAnswered("owner_dob", "1980-10-01"), false, "QuickApp placeholder DOB");
  eq(isAnswered("owner_dob", "1975-06-15"), true, "a real DOB");
  eq(isAnswered("bank_routing_number", "XXXX"), false, "XXXX routing");
  eq(isAnswered("bank_account_number", "xxxxxxxxx"), false, "all-x account");
  eq(isAnswered("bank_account_number", "XXXX-XXXX"), false, "all-X with a dash");
  eq(isAnswered("bank_account_number", "XXXX1234"), true, "masked-but-real account");
  eq(isAnswered("business_legal_name", ""), false, "empty string");
  eq(isAnswered("business_legal_name", "   "), false, "whitespace");
  eq(isAnswered("business_legal_name", null), false, "null");
  eq(isAnswered("business_legal_name", undefined), false, "undefined");
  eq(isAnswered("monthly_revenue", 0), true, "zero revenue is an answer (pre-revenue)");
  eq(isAnswered("business_checking_account", false), true, "a 'no' is an answer");
});

Deno.test("a placeholder DOB keeps Submit closed; placeholder bank numbers keep Fund closed", () => {
  const s = submit({ ...SUBMIT_ANSWERS, owner_dob: "1980-10-01" }, SUBMIT_DOCS, "advance", "one_west", FIT_OK);
  eq(s.ready, false, "submit with placeholder DOB");
  ok(s.missingFields.some((f) => f.key === "owner_dob"), "owner_dob listed as missing");

  const bank = { bank_name: "Chase", bank_routing_number: "XXXX", bank_account_number: "XXXX" };
  const docs = { ...SUBMIT_DOCS, voided_check: true, photo_id: true, proof_of_ownership: true };
  const f = stage(stageStatus({ ...SUBMIT_ANSWERS, ...bank }, docs, "advance", "one_west", FIT_OK), "fund");
  eq(f.ready, false, "fund with XXXX bank numbers");
  eq(f.missingFields.map((x) => x.key).sort().join(","), "bank_account_number,bank_routing_number", "the two placeholders are missing");
});

// ── stages ───────────────────────────────────────────────────────────────────

Deno.test("stageStatus always returns send, submit, fund in that order", () => {
  for (const p of PRODUCTS) {
    for (const f of fundersFor(p)) {
      eq(stageStatus({}, {}, p, f, { productFitRun: false }).map((r) => r.stage).join(","), "send,submit,fund", `${p}/${f}`);
    }
  }
});

Deno.test("send needs only the six send answers — never bank numbers", () => {
  const rows = stageStatus(SEND_ANSWERS, {}, "advance", "one_west", { productFitRun: false });
  eq(stage(rows, "send").ready, true, "send ready on the short list");
  eq(stage(rows, "send").missingFields.length, 0, "nothing missing at send");
  const sendKeys = fieldsFor("advance").filter((f) => f.requiredAt === "send").map((f) => f.key);
  for (const k of ["bank_name", "bank_routing_number", "bank_account_number"]) {
    ok(!sendKeys.includes(k), `${k} must not be a send field`);
    eq(fieldsFor("advance").find((f) => f.key === k)?.requiredAt, "fund", `${k} is a fund field`);
  }
  const noEmail = { ...SEND_ANSWERS, owner_email: "" };
  eq(stage(stageStatus(noEmail, {}, "advance", "one_west", { productFitRun: false }), "send").ready, false, "send without an email");
});

Deno.test("submit is open with fields + signed application + 4 statements + Product Fit — and no bank numbers", () => {
  const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", FIT_OK);
  eq(s.blockers.join(" | "), "", "no blockers");
  eq(s.ready, true, "submit ready");
  eq(s.overridden, false, "not overridden");
  ok(!s.missingFields.some((f) => f.key.startsWith("bank_")), "bank numbers never block submit");
});

Deno.test("submit is blocked with 3 months of statements", () => {
  const s = submit(SUBMIT_ANSWERS, { ...SUBMIT_DOCS, statements: 3 }, "advance", "one_west", FIT_OK);
  eq(s.ready, false, "3 months");
  ok(s.blockers.some((b) => /No statements, no submission/.test(b)), `statement blocker named: ${s.blockers.join(" | ")}`);
  eq(STATEMENT_MONTHS_REQUIRED, 4, "the count we require");
});

Deno.test("submit is blocked with no signed application", () => {
  const s = submit(SUBMIT_ANSWERS, { statements: 4 }, "advance", "one_west", FIT_OK);
  eq(s.ready, false, "unsigned");
  ok(s.missingDocs.some((d) => d.key === "signed_application"), "signed application listed");
});

Deno.test("submit is blocked until Product Fit has run", () => {
  const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", { productFitRun: false });
  eq(s.ready, false, "no Product Fit result");
  ok(s.blockers.some((b) => /No Product Fit result, no submission/.test(b)), `fit blocker named: ${s.blockers.join(" | ")}`);
});

Deno.test("a no-fit result blocks submit; an override with a name and a reason opens it; an empty reason does not", () => {
  const noFit = { productFitRun: true, productFitSaysNoFit: true };
  const blocked = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", noFit);
  eq(blocked.ready, false, "no-fit, no override");
  eq(blocked.overridden, false, "not overridden");

  const opened = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", { ...noFit, override: { by: "Owner", reason: "1 West asked for the file on a call" } });
  eq(opened.ready, true, "override with a reason");
  eq(opened.overridden, true, "marked overridden");

  for (const override of [{ by: "Owner", reason: "" }, { by: "Owner", reason: "   " }, { by: "", reason: "because" }, null]) {
    const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", { ...noFit, override });
    eq(s.ready, false, `override ${JSON.stringify(override)} must not open submit`);
    eq(s.overridden, false, `override ${JSON.stringify(override)} must not count`);
  }
});

Deno.test("the statements and Product Fit gates ignore an override", () => {
  const override = { by: "Owner", reason: "push it through" };
  const s3 = submit(SUBMIT_ANSWERS, { ...SUBMIT_DOCS, statements: 3 }, "advance", "one_west", { productFitRun: true, productFitSaysNoFit: true, override });
  eq(s3.ready, false, "3 statements + override");
  const s0 = submit(SUBMIT_ANSWERS, { signed_application: true }, "advance", "one_west", { productFitRun: true, override });
  eq(s0.ready, false, "no statements + override");
  const nf = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", { productFitRun: false, override });
  eq(nf.ready, false, "Product Fit not run + override");
  eq(nf.overridden, false, "nothing was overridden");
});

Deno.test("equipment needs the invoice and the latest tax return before submit", () => {
  const a = { ...SUBMIT_ANSWERS, equipment_description: "2022 Kenworth T680", equipment_cost: 90000 };
  const bare = submit(a, SUBMIT_DOCS, "equipment", "one_west", FIT_OK);
  eq(bare.ready, false, "no add-on docs");
  eq(bare.missingDocs.map((d) => d.key).sort().join(","), "business_tax_return_latest,equipment_invoice", "both add-ons listed");
  const full = submit(a, { ...SUBMIT_DOCS, equipment_invoice: true, business_tax_return_latest: true }, "equipment", "one_west", FIT_OK);
  eq(full.missingDocs.length, 0, "add-ons on file");
});

Deno.test("SBA needs 2 years of returns, YTD P&L, balance sheet and debt schedule before submit", () => {
  const bare = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "sba", "one_west", FIT_OK);
  eq(bare.ready, false, "no add-on docs");
  eq(bare.missingDocs.map((d) => d.key).sort().join(","), "balance_sheet,business_tax_returns_2yr,debt_schedule,ytd_pnl", "all four listed");
  const three = submit(SUBMIT_ANSWERS, { ...SUBMIT_DOCS, business_tax_returns_2yr: true, ytd_pnl: true, balance_sheet: true }, "sba", "one_west", FIT_OK);
  eq(three.missingDocs.map((d) => d.key).join(","), "debt_schedule", "one still missing");
});

Deno.test("a line of credit submits on 4 months; the 6-month preference is a note, not a blocker", () => {
  const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "line_of_credit", "one_west", FIT_OK);
  eq(s.missingDocs.length, 0, "4 months is enough");
  eq(s.blockers.length, 0, "no blocker");
  const st = docsFor("line_of_credit", "one_west").find((d) => d.key === "statements")!;
  ok(/6/.test(st.note ?? ""), "the statements doc carries the 6-month note");
});

Deno.test("Bitty's fund stage has no photo ID; 1 West's has one, with the sheet-lists-it-up-front note", () => {
  const bitty = docsFor("advance", "bitty");
  ok(!bitty.some((d) => d.key === "photo_id"), "Bitty: no photo ID");
  const west = docsFor("advance", "one_west");
  const id = west.find((d) => d.key === "photo_id");
  eq(id?.requiredAt, "fund", "1 West photo ID is a fund-stage doc");
  ok(/up front|docs to submit/i.test(id?.note ?? ""), "note says 1 West's sheet lists it up front");
  ok(/up front|docs to submit/i.test(west.find((d) => d.key === "voided_check")?.note ?? ""), "same note on the voided check");

  const bank = { bank_name: "Chase", bank_routing_number: "021000021", bank_account_number: "123456789" };
  const a = { ...SUBMIT_ANSWERS, ...bank, business_checking_account: true, bitty_industry: "Restaurant - Limited-service" };
  const f = stage(stageStatus(a, { ...SUBMIT_DOCS, voided_check: true, proof_of_ownership: true }, "advance", "bitty", FIT_OK), "fund");
  eq(f.missingDocs.map((d) => d.key).join(","), "", "Bitty fund docs complete without a photo ID");
  eq(f.ready, true, "Bitty fund ready");
});

// ── signable document ────────────────────────────────────────────────────────

Deno.test("advance signs the advance document; the four loan products sign the loan document", () => {
  eq(signableDocumentFor("advance"), "advance", "advance");
  for (const p of LOANS) eq(signableDocumentFor(p), "loan", p);
});

// ── funders and sheets ───────────────────────────────────────────────────────

Deno.test("every in-scope product has at least one funder, and a sheet for each", () => {
  for (const p of PRODUCTS) {
    const funders = fundersFor(p);
    ok(funders.length >= 1, `${p} has a funder`);
    for (const f of funders) ok(sheetFor(f, p) !== null, `${p}/${f} has a sheet`);
    ok(PRODUCT_LABELS[p], `${p} has a label`);
  }
  eq(fundersFor("advance").join(","), "one_west,bitty", "advance funders");
  eq(sheetFor("bitty", "sba"), null, "Bitty does not offer SBA");
  eq(sheetFor("bitty", "term_loan"), null, "Bitty is advance only here");
  ok(FUNDER_LABELS.one_west && FUNDER_LABELS.bitty, "funder labels");
});

Deno.test("1 West has no term-loan product sheet: nothing borrowed, silence shown as 'not stated'", () => {
  const s = sheetFor("one_west", "term_loan")!;
  ok(/no product sheet for term loans/i.test(s.summary), "says so in the summary");
  eq(s.minimumsText.startsWith("not stated"), true, "minimums not stated");
  eq(s.collateral, "not stated", "collateral not stated");
  eq(s.sendUsFor.length, 0, "no borrowed 'send us this deal for'");
  eq(s.notAFitFor.length, 0, "no borrowed 'not a fit for'");
  // The one row we do hold is transcribed from lines.ts — fail loudly if it drifts.
  const lines = Deno.readTextFileSync(new URL("../src/components/admin/products/lines.ts", import.meta.url));
  ok(lines.includes('range: "$25K – $1M · 3–7 days · 2–7 years · 8–19% APR"'), "lines.ts still prints the Partner Guide term-loan row we quote");
  ok(s.amountText.includes("$25K – $1M"), "amount is the Partner Guide row");
});

Deno.test("the 1 West working capital sheet keeps both contested FICO figures, with sources", () => {
  const s = sheetFor("one_west", "advance")!;
  const fico = s.contested.find((c) => c.field === "Minimum FICO")!;
  eq(fico.values.map((v) => v.value).join(","), "500,550", "both figures");
  ok(fico.values.every((v) => v.source.length > 0), "each has a source");
  ok(s.sizing?.text.includes("125%"), "sizing rule of thumb carried");
});

Deno.test("Bitty is shown as differences from 1 West, with the contested maximum kept both ways", () => {
  const s = sheetFor("bitty", "advance")!;
  ok((s.deltasFromBase ?? []).length >= 5, "deltas listed");
  const max = s.contested.find((c) => /maximum/i.test(c.field))!;
  eq(max.values.map((v) => v.value).sort().join(","), "$100,000,$250,000", "both maximums");
  ok(s.deltasFromBase!.some((d) => /photo ID/i.test(d)), "no-photo-ID delta");
  ok(s.deltasFromBase!.some((d) => /business checking/i.test(d)), "business-checking delta");
});

// ── red flags ────────────────────────────────────────────────────────────────

Deno.test("FICO on 1 West working capital: 480 red, 520 amber (contested), 560 nothing", () => {
  eq(level({ credit_score_self_reported: 480 }, "advance", "one_west", "credit_score_self_reported"), "red", "480");
  eq(level({ credit_score_self_reported: 520 }, "advance", "one_west", "credit_score_self_reported"), "amber", "520");
  eq(level({ credit_score_self_reported: 560 }, "advance", "one_west", "credit_score_self_reported"), "", "560");
  const amber = evaluateFlags({ credit_score_self_reported: 520 }, "advance").find((f) => f.funder === "one_west" && f.level === "amber")!;
  ok(/confirm with 1 West/i.test(amber.message), "amber says confirm with 1 West");
  ok(/500/.test(amber.basis) && /550/.test(amber.basis), "basis names both figures");
});

Deno.test("revenue $7,000: red on 1 West with a Bitty path; nothing red on Bitty", () => {
  const flags = evaluateFlags({ monthly_revenue: 7000 }, "advance");
  const west = flags.find((f) => f.funder === "one_west" && f.fieldKey === "monthly_revenue")!;
  eq(west.level, "red", "1 West red");
  ok(/Bitty/.test(west.path ?? ""), `path names Bitty: ${west.path}`);
  ok(/10K|10,000/.test(west.basis) && /1 West/.test(west.basis), "basis attributed to 1 West");
  ok(!flags.some((f) => f.funder === "bitty" && f.level === "red"), "no red on Bitty");
  const alt = alternativesFor({ monthly_revenue: 7000 }, "advance");
  ok(alt.some((a) => a.funder === "bitty" && a.product === "advance"), "Bitty offered as the alternative");
});

Deno.test("revenue $3,000 is red at both advance funders and nothing is offered instead", () => {
  const flags = evaluateFlags({ monthly_revenue: 3000 }, "advance");
  eq(flags.filter((f) => f.level === "red" && f.fieldKey === "monthly_revenue").map((f) => f.funder).sort().join(","), "bitty,one_west", "both red");
  eq(alternativesFor({ monthly_revenue: 3000 }, "advance").length, 0, "nothing fits on what was typed");
});

Deno.test("unknown is not a pass and not a fail: no answers, no red, no amber, no alternatives", () => {
  for (const p of PRODUCTS) {
    const flags = evaluateFlags({}, p);
    eq(flags.filter((f) => f.level !== "info").length, 0, `${p}: only info with no answers`);
    eq(alternativesFor({}, p).length, 0, `${p}: nothing 'passes' on no answers`);
  }
  ok(evaluateFlags({}, "advance").some((f) => f.level === "info" && f.fieldKey === "credit_score_self_reported"), "asks for the credit score");
});

Deno.test("time in business below the minimum is red; Bitty's 6-11 month gap is amber", () => {
  eq(level({ time_in_business_months: 4 }, "advance", "one_west", "business_start_date"), "red", "1 West 4 months");
  eq(level({ time_in_business_months: 4 }, "advance", "bitty", "business_start_date"), "red", "Bitty 4 months");
  eq(level({ time_in_business_months: 8 }, "advance", "bitty", "business_start_date"), "amber", "Bitty 8 months");
  eq(level({ time_in_business_months: 8 }, "advance", "one_west", "business_start_date"), "", "1 West 8 months");
  eq(level({ time_in_business_months: 20 }, "equipment", "one_west", "business_start_date"), "red", "equipment under 2 years");
  eq(level({ time_in_business_months: 30 }, "sba", "one_west", "business_start_date"), "red", "SBA under 3 years");
});

Deno.test("amount outside the range is amber with the range; over ~125% of revenue is amber with the ceiling", () => {
  const big = evaluateFlags({ amount_requested: 2_000_000 }, "advance").find((f) => f.funder === "one_west" && f.fieldKey === "amount_requested")!;
  eq(big.level, "amber", "over the maximum");
  ok(/\$5K to \$1M/.test(big.message + big.basis), "range quoted");
  const small = evaluateFlags({ amount_requested: 20_000 }, "sba").find((f) => f.fieldKey === "amount_requested")!;
  eq(small.level, "amber", "under the SBA minimum");

  const sized = evaluateFlags({ amount_requested: 80_000, monthly_revenue: 40_000 }, "advance").find((f) => f.id.includes("sizing"))!;
  eq(sized.level, "amber", "sizing amber");
  ok(/\$50,000/.test(sized.message), `ceiling figure shown: ${sized.message}`);
  ok(/125%/.test(sized.basis), "rule of thumb quoted");
  ok(!evaluateFlags({ amount_requested: 50_000, monthly_revenue: 40_000 }, "advance").some((f) => f.id.includes("sizing")), "at 125% exactly: no flag");

  const bitty = evaluateFlags({ amount_requested: 150_000 }, "advance").find((f) => f.funder === "bitty" && f.fieldKey === "amount_requested")!;
  eq(bitty.level, "amber", "between Bitty's two maximums");
  ok(/100,000/.test(bitty.basis) && /250,000/.test(bitty.basis), "both Bitty maximums in the basis");
});

Deno.test("'not a fit for' items become amber with the product the sheet itself suggests", () => {
  const pre = evaluateFlags({ monthly_revenue: 0 }, "advance").find((f) => f.funder === "one_west" && f.id.includes("pre-revenue"))!;
  eq(pre.level, "amber", "pre-revenue");
  ok(/SBA or Equipment/.test(pre.basis), "sheet's own suggestion quoted");

  const days = evaluateFlags({ funding_timeline: "Within days" }, "sba").find((f) => f.id.includes("cash-in-days"))!;
  eq(days.level, "amber", "SBA needs cash in days");
  ok(/Working Capital/.test(days.basis), "try Working Capital");

  const one = evaluateFlags({ use_of_funds: "One large purchase" }, "line_of_credit").find((f) => f.fieldKey === "use_of_funds")!;
  eq(one.level, "amber", "one large purchase on a line");
  ok(/Equipment/.test(one.basis), "try Equipment");

  const owned = evaluateFlags({ use_of_funds: "Cash against equipment already owned" }, "equipment").find((f) => f.fieldKey === "use_of_funds")!;
  eq(owned.level, "amber", "cash against owned equipment");
});

Deno.test("Bitty: no business checking account is red; a prohibited industry is red; an unlisted one is amber", () => {
  eq(level({ business_checking_account: false }, "advance", "bitty", "business_checking_account"), "red", "no business checking");
  eq(level({ business_checking_account: true }, "advance", "bitty", "business_checking_account"), "", "has business checking");
  eq(level({ business_checking_account: false }, "advance", "one_west", "business_checking_account"), "", "not a 1 West rule");
  eq(level({ bitty_industry: "Cannabis" }, "advance", "bitty", "bitty_industry"), "red", "prohibited");
  eq(level({ bitty_industry: "Dentist" }, "advance", "bitty", "bitty_industry"), "", "preferred");
  eq(level({ industry: "cannabis" }, "advance", "bitty", "bitty_industry"), "red", "free-text industry that is on the prohibited list");
  eq(level({ industry: "Underwater basket weaving" }, "advance", "bitty", "bitty_industry"), "amber", "free text that matches nothing");
});

Deno.test("Bitty cannot be submitted without business checking confirmed and the industry value chosen", () => {
  const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "bitty", FIT_OK);
  eq(s.ready, false, "Bitty extras missing");
  eq(s.missingFields.map((f) => f.key).sort().join(","), "bitty_industry,business_checking_account", "the two Bitty fields");
  const done = submit({ ...SUBMIT_ANSWERS, business_checking_account: true, bitty_industry: "Restaurant - Limited-service" }, SUBMIT_DOCS, "advance", "bitty", FIT_OK);
  eq(done.ready, true, "Bitty submit ready");
});

// ── definition ───────────────────────────────────────────────────────────────

Deno.test("field definition: product sections only on their product; a second owner on every product", () => {
  for (const p of PRODUCTS) {
    const keys = fieldsFor(p).map((f) => f.key);
    eq(new Set(keys).size, keys.length, `${p}: no duplicate keys`);
    ok(keys.includes("owner2_first_name"), `${p}: second owner capturable`);
    eq(keys.includes("equipment_description"), p === "equipment", `${p}: equipment section`);
    eq(keys.includes("owner_us_citizen"), p === "sba", `${p}: SBA section`);
    eq(fieldsFor(p).find((f) => f.key === "owner_ssn")?.requiredAt, null, `${p}: SSN stays optional`);
    eq(fieldsFor(p).find((f) => f.key === "broker_disclosure_ack")?.requiredAt, "submit", `${p}: disclosure at submit`);
  }
  const send = fieldsFor("advance").filter((f) => f.requiredAt === "send").map((f) => f.key).sort().join(",");
  eq(send, "amount_requested,business_legal_name,owner_email,owner_first_name,owner_last_name,owner_phone,product_requested", "the send set");
  ok(fieldsFor("advance").filter((f) => f.requiredAt === "send").every((f) => f.merchantFacing), "send fields are merchant-facing");
});

Deno.test("the existing 28 required fields all exist here under the same keys", () => {
  const src = Deno.readTextFileSync(new URL("../src/lib/applicationCompleteness.ts", import.meta.url));
  const block = src.slice(src.indexOf("export const REQUIRED_APPLICATION_FIELDS"), src.indexOf("export interface CompletenessResult"));
  const existing = [...block.matchAll(/key: "([a-z_]+)"/g)].map((m) => m[1]);
  eq(existing.length, 28, "read the 28 from applicationCompleteness.ts");
  const mine = new Map(fieldsFor("advance").map((f) => [f.key, f]));
  for (const k of existing) {
    ok(mine.has(k), `${k} is in the universal definition`);
    eq(mine.get(k)!.storage, `mca_applications.${k}`, `${k} maps to its column`);
    ok(mine.get(k)!.requiredAt !== null, `${k} stays required at some stage`);
  }
});

// ── language ─────────────────────────────────────────────────────────────────

Deno.test("nothing our own code says about an advance calls it a loan", () => {
  const cases: Answers[] = [
    {},
    { credit_score_self_reported: 480, monthly_revenue: 3000, time_in_business_months: 2, amount_requested: 5_000_000 },
    { credit_score_self_reported: 520, monthly_revenue: 7000, time_in_business_months: 8, amount_requested: 150_000 },
    { monthly_revenue: 0, use_of_funds: "Cover ongoing losses", business_checking_account: false, bitty_industry: "Cannabis" },
    { monthly_revenue: 40_000, amount_requested: 80_000, industry: "Underwater basket weaving" },
  ];
  const loan = /\bloans?\b/i;
  for (const a of cases) {
    for (const f of evaluateFlags(a, "advance")) {
      ok(!loan.test(f.message), `flag message says loan: ${f.message}`);
      ok(!loan.test(f.path ?? ""), `flag path says loan: ${f.path}`);
    }
  }
  for (const f of fundersFor("advance")) {
    for (const row of stageStatus({}, {}, "advance", f, { productFitRun: true, productFitSaysNoFit: true })) {
      for (const b of row.blockers) ok(!loan.test(b), `blocker says loan: ${b}`);
    }
    for (const d of docsFor("advance", f)) ok(!loan.test(`${d.label} ${d.note ?? ""}`), `doc says loan: ${d.label}`);
    for (const d of sheetFor(f, "advance")!.deltasFromBase ?? []) ok(!loan.test(d), `delta says loan: ${d}`);
  }
  for (const f of fieldsFor("advance")) ok(!loan.test(`${f.label} ${f.help ?? ""}`), `field says loan: ${f.key}`);
  ok(!loan.test(PRODUCT_LABELS.advance), "the advance label");
});

Deno.test("no flag, blocker, doc or sheet text mentions agreement or onboarding state", () => {
  const paper = /counter-?sign|unsigned agreement|iso agreement|onboard|not yet approved|awaiting approval/i;
  for (const p of PRODUCTS) {
    for (const f of fundersFor(p)) {
      const s = sheetFor(f, p)!;
      ok(!paper.test(JSON.stringify(s)), `${p}/${f} sheet`);
      ok(!paper.test(JSON.stringify(docsFor(p, f))), `${p}/${f} docs`);
    }
    ok(!paper.test(JSON.stringify(evaluateFlags({ credit_score_self_reported: 400, monthly_revenue: 1 }, p))), `${p} flags`);
  }
});
