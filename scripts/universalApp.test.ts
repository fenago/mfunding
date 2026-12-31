// Universal application (PREVIEW) — the rules library in src/lib/universalApp.
// Run: deno test --allow-read --unstable-sloppy-imports scripts/universalApp.test.ts
//
// Seen to fail before it was trusted: the whole file went red against the
// throwing stubs, and the FICO test went red again against a deliberately
// broken rule (contested band treated as a decline). See the commit message.
// The five-step re-cut (qualify / send / sign / submit / fund), the SSN rule, the
// merchant gap count and the signed-document wording scan were likewise written
// first and seen red against throwing stubs and the old three-stage tags.
// The SSN rule change of 2026-12-29 (the owner types it on the document: not
// required, no flag, never a question, never printed) and the four storage
// pointers were written here first and seen red against the old library — seven
// tests — before definition.ts / flags.ts / document.ts were touched.
import {
  alternativesFor,
  buildSignableDocument,
  docsFor,
  documentText,
  ENTERED_AT_SIGNING,
  evaluateFlags,
  fieldsFor,
  fundersFor,
  FUNDER_LABELS,
  isAnswered,
  maskSsn,
  merchantGapLine,
  merchantGapsFor,
  PREVIEW_BANNER,
  PRODUCT_LABELS,
  sheetFor,
  signableDocumentFor,
  ssnStatus,
  stageStatus,
  STATEMENT_MONTHS_REQUIRED,
  TO_BE_COMPLETED,
  type Answers,
  type DocsOnFile,
  type FunderId,
  type Stage,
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

// Every business, person and number in this file is invented. The SSN starts 000,
// a block that is never issued.
const FAKE_SSN = "000-00-1234";
/** A file with every Qualify + Send + Sign + Submit answer (no bank numbers). */
const SUBMIT_ANSWERS: Answers = {
  business_checking_account: true,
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
  owner_ssn: FAKE_SSN,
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
/** What the rep asks on the call. No credit score: unknown credit never blocks. */
const QUALIFY_ANSWERS: Answers = { amount_requested: 40000, monthly_revenue: 60000, time_in_business_months: 70, business_checking_account: true };
/** Qualified, plus the five answers that deliver the link. */
const SEND_ANSWERS: Answers = {
  ...QUALIFY_ANSWERS,
  business_legal_name: "Harbor Street Bakery LLC",
  owner_first_name: "Dana",
  owner_last_name: "Reyes",
  owner_phone: "5615550101",
  owner_email: "dana@example.com",
};
const NO_FIT_RUN = { productFitRun: false };
const SUBMIT_DOCS: DocsOnFile = { signed_application: true, statements: 4 };
const FIT_OK = { productFitRun: true };

const stage = (rows: StageStatus[], s: Stage) => rows.find((r) => r.stage === s)!;
const at = (a: Answers, d: DocsOnFile, s: Stage, f: FunderId = "one_west", p: UProduct = "advance") => stage(stageStatus(a, d, p, f, NO_FIT_RUN), s);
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

Deno.test("stageStatus always returns qualify, send, sign, submit, fund in that order", () => {
  for (const p of PRODUCTS) {
    for (const f of fundersFor(p)) {
      eq(stageStatus({}, {}, p, f, NO_FIT_RUN).map((r) => r.stage).join(","), "qualify,send,sign,submit,fund", `${p}/${f}`);
    }
  }
});

Deno.test("qualify needs the amount, monthly revenue and time in business — a credit score never blocks it", () => {
  eq(at(QUALIFY_ANSWERS, {}, "qualify").ready, true, "qualified with no credit score");
  eq(at({}, {}, "qualify").missingFields.map((f) => f.key).sort().join(","), "amount_requested,business_checking_account,monthly_revenue,time_in_business_months", "the three numbers and the kind of account");
  eq(at({ ...QUALIFY_ANSWERS, monthly_revenue: undefined }, {}, "qualify").ready, false, "no revenue");
  eq(at({ ...QUALIFY_ANSWERS, amount_requested: "" }, {}, "qualify").ready, false, "no amount");
  eq(at({ ...QUALIFY_ANSWERS, business_checking_account: undefined }, {}, "qualify").ready, false, "business or personal was never asked");
  eq(at({ ...QUALIFY_ANSWERS, business_checking_account: false }, {}, "qualify").ready, true, "a personal account is an answer, not a wall");
  for (const p of PRODUCTS) ok(fieldsFor(p).some((f) => f.key === "business_checking_account" && f.requiredAt === "qualify" && f.choices?.no === "Personal"), `${p}: business or personal is asked`);
  ok(merchantGapsFor({ ...SUBMIT_ANSWERS, business_checking_account: undefined }, "advance").some((f) => f.key === "business_checking_account"), "never asked on a call: the merchant's page asks it");
  ok(!at({}, {}, "qualify").missingFields.some((f) => f.key === "credit_score_self_reported"), "the credit score is never listed as missing");
  const score = fieldsFor("advance").find((f) => f.key === "credit_score_self_reported")!;
  eq(score.requiredAt, null, "credit score is not required anywhere");
  eq(score.askedAt, "qualify", "but it is asked at qualify");
  // A bad score still raises its flag — it just does not close the step.
  const low = { ...QUALIFY_ANSWERS, credit_score_self_reported: 480 };
  eq(at(low, {}, "qualify").ready, true, "a 480 score does not close qualify");
  eq(level(low, "advance", "one_west", "credit_score_self_reported"), "red", "and is still a red flag");
});

Deno.test("time in business is satisfied by months OR by a real start date — not by a date in the future", () => {
  const noTime = { amount_requested: 40000, monthly_revenue: 60000, business_checking_account: true };
  eq(at(noTime, {}, "qualify").ready, false, "neither");
  eq(at({ ...noTime, time_in_business_months: 18 }, {}, "qualify").ready, true, "months typed");
  eq(at({ ...noTime, business_start_date: "2019-03-01" }, {}, "qualify").ready, true, "a real start date");
  eq(at({ ...noTime, business_start_date: "2999-01-01" }, {}, "qualify").ready, false, "a start date in the future");
  eq(at({ ...noTime, business_start_date: "not a date" }, {}, "qualify").ready, false, "a start date that is not a date");
});

Deno.test("send needs the five delivery answers, and is not ready until qualify is", () => {
  const send = fieldsFor("advance").filter((f) => f.requiredAt === "send").map((f) => f.key).sort().join(",");
  eq(send, "business_legal_name,owner_email,owner_first_name,owner_last_name,owner_phone", "the send set");
  eq(at(SEND_ANSWERS, {}, "send").ready, true, "qualified + the five answers");
  eq(at(SEND_ANSWERS, {}, "send").blockers.length, 0, "nothing blocking");
  eq(at({ ...SEND_ANSWERS, owner_email: "" }, {}, "send").ready, false, "send without an email");

  const unqualified = { ...SEND_ANSWERS, monthly_revenue: undefined };
  const s = at(unqualified, {}, "send");
  eq(s.missingFields.length, 0, "all five delivery answers are there");
  eq(s.ready, false, "but the merchant is not qualified, so nothing goes out");
  ok(s.blockers.some((b) => /qualif/i.test(b)), `the blocker says why: ${s.blockers.join(" | ")}`);
});

Deno.test("the signed application carries the tax ID, the owner details and the broker disclosure — not the SSN, which the owner types when signing", () => {
  const want = [
    "broker_disclosure_ack", "business_address", "business_city", "business_email", "business_phone", "business_start_date",
    "business_state", "business_type", "business_zip", "ein", "industry", "owner_dob", "owner_home_address", "owner_home_city",
    "owner_home_state", "owner_home_zip", "owner_ownership_pct", "owner_title", "use_of_funds",
  ].join(",");
  for (const p of PRODUCTS) {
    eq(fieldsFor(p).filter((f) => f.requiredAt === "sign").map((f) => f.key).sort().join(","), want, `${p}: the sign set`);
  }
  eq(docsFor("advance", "one_west").find((d) => d.key === "signed_application")?.requiredAt, "sign", "the signature belongs to the sign step");
});

Deno.test("sign is ready when every line is filled and the merchant has signed; the disclosure is initialled at signing", () => {
  const unsigned = at(SUBMIT_ANSWERS, {}, "sign");
  eq(unsigned.ready, false, "not signed yet");
  eq(unsigned.missingDocs.map((d) => d.key).join(","), "signed_application", "the signature is what is missing");
  eq(unsigned.missingFields.map((f) => f.key).join(","), "broker_disclosure_ack", "and the disclosure has not been initialled");

  eq(at({ ...SUBMIT_ANSWERS, broker_disclosure_ack: true }, {}, "sign").missingFields.length, 0, "initialled");
  const signed = at(SUBMIT_ANSWERS, { signed_application: true }, "sign");
  eq(signed.ready, true, "signed");
  eq(signed.missingFields.length, 0, "a signed application carries the initialled disclosure");

  const noEin = at({ ...SUBMIT_ANSWERS, ein: "" }, { signed_application: true }, "sign");
  eq(noEin.ready, false, "a signature does not stand in for the tax ID");
  eq(noEin.missingFields.map((f) => f.key).join(","), "ein", "the tax ID is listed");

  const notSent = at({ ...SUBMIT_ANSWERS, owner_email: "" }, { signed_application: true }, "sign");
  eq(notSent.ready, false, "sign is not ready when the application could not have been sent");
});

Deno.test("SSN: what is on file is still read the same way, but no step waits for it — the owner types it on the document", () => {
  for (const v of ["000-00-1234", "000001234", "000 00 1234", "000.00.1234"]) eq(ssnStatus(v), "full", `full: ${v}`);
  for (const v of ["1234", " 1234 ", "XXX-XX-1234", "***-**-1234", "•••-••-1234"]) eq(ssnStatus(v), "last4", `last four: ${v}`);
  for (const v of ["", "   ", null, undefined, "123", "12345", "00012345", "0000012345", "XXXX", "XXX-XX-XXXX", "000-00-0000", "0000", "on file", "ask later 1234", 1234]) {
    eq(ssnStatus(v), "missing", `missing: ${JSON.stringify(v)}`);
  }
  eq(isAnswered("owner_ssn", "1234"), true, "last four counts as answered");
  eq(isAnswered("owner_ssn", "12345"), false, "five digits does not");
  eq(isAnswered("owner_ssn", "000-00-0000"), false, "an all-zero stand-in does not");

  const signed = { signed_application: true };
  for (const [ssn, what] of [["", "blank"], [undefined, "never asked"], ["12345", "unusable"], ["1234", "last four"], [FAKE_SSN, "the full number"]] as Array<[string | undefined, string]>) {
    const s = at({ ...SUBMIT_ANSWERS, owner_ssn: ssn }, signed, "sign");
    eq(s.ready, true, `${what}: sign is ready`);
    eq(s.missingFields.length, 0, `${what}: nothing is missing`);
    for (const stage of ["qualify", "send", "submit", "fund"] as Stage[]) {
      ok(!at({ ...SUBMIT_ANSWERS, owner_ssn: ssn }, signed, stage).missingFields.some((f) => f.key.endsWith("_ssn")), `${what}: ${stage} never lists an SSN`);
    }
  }
});

Deno.test("no SSN state raises a flag — there is no 'full SSN still needed' caution any more", () => {
  for (const p of PRODUCTS) {
    for (const v of ["", "1234", "12345", FAKE_SSN]) {
      for (const key of ["owner_ssn", "owner2_ssn"]) {
        const flags = evaluateFlags({ [key]: v }, p).filter((f) => f.fieldKey === key || /ssn|social security/i.test(f.message));
        eq(flags.length, 0, `${p}: ${key}=${JSON.stringify(v)} raises nothing`);
      }
    }
    ok(!evaluateFlags({ ...SUBMIT_ANSWERS, owner_ssn: "1234" }, p).some((f) => f.funder === null), `${p}: no rule of our own is left`);
  }
});

Deno.test("an SSN is only ever shown masked", () => {
  eq(maskSsn(FAKE_SSN), "•••-••-1234", "full number");
  eq(maskSsn("000001234"), "•••-••-1234", "no dashes");
  eq(maskSsn("1234"), "•••-••-1234", "last four");
  eq(maskSsn("12345"), null, "not an SSN");
  eq(maskSsn(""), null, "blank");
  eq(maskSsn(undefined), null, "undefined");
});

Deno.test("one link: the merchant is asked only what is missing from the signed application", () => {
  const blank = merchantGapsFor(SEND_ANSWERS, "advance").map((f) => f.key);
  eq(blank.length, 18, "everything on the signed application except the initial and the SSN");
  ok(!blank.includes("owner_ssn"), "the SSN is typed by the owner on the document, never asked as a question");
  ok(!blank.includes("broker_disclosure_ack"), "the disclosure is initialled on the document, not asked as a question");
  for (const k of ["amount_requested", "monthly_revenue", "owner_email", "bank_routing_number", "bank_account_number", "bitty_industry", "credit_score_self_reported"]) {
    ok(!blank.includes(k), `${k} is never a merchant gap`);
  }
  eq(merchantGapLine(SEND_ANSWERS, "advance"), "The merchant will be asked 18 questions, then sign", "the count");

  eq(merchantGapsFor(SUBMIT_ANSWERS, "advance").length, 0, "fully filled");
  eq(merchantGapLine(SUBMIT_ANSWERS, "advance"), "Nothing left to ask — the merchant reviews and signs", "nothing to ask");

  const one = { ...SUBMIT_ANSWERS, ein: undefined };
  eq(merchantGapsFor(one, "advance").map((f) => f.key).join(","), "ein", "one gap");
  eq(merchantGapLine(one, "advance"), "The merchant will be asked 1 question, then sign", "singular");

  for (const v of ["", undefined, "1234", "12345"]) eq(merchantGapsFor({ ...SUBMIT_ANSWERS, owner_ssn: v }, "advance").length, 0, `SSN ${JSON.stringify(v)} is never a gap`);
  eq(merchantGapsFor({ ...SUBMIT_ANSWERS, owner_dob: "1980-10-01" }, "advance").map((f) => f.key).join(","), "owner_dob", "a placeholder birth date is still asked");
  for (const p of PRODUCTS) eq(merchantGapsFor(SEND_ANSWERS, p).length, 18, `${p}: same link, same questions`);
});

Deno.test("bank details never block qualify, send, sign or submit", () => {
  const rows = stageStatus(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "one_west", FIT_OK);
  for (const s of ["qualify", "send", "sign", "submit"] as Stage[]) {
    eq(stage(rows, s).ready, true, `${s} ready with no bank details`);
    ok(!stage(rows, s).missingFields.some((f) => f.group === "bank"), `${s} lists no bank field`);
  }
  eq(stage(rows, "fund").ready, false, "fund is what waits for them");
  for (const k of ["bank_name", "bank_routing_number", "bank_account_number"]) {
    eq(fieldsFor("advance").find((f) => f.key === k)?.requiredAt, "fund", `${k} is a fund field`);
  }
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
  for (const zero of [0, "0"]) for (const f of ["one_west", "bitty"] as const) {
    eq(level({ time_in_business_months: zero }, "advance", f, "business_start_date"), "red", `${f}: zero months`);
    // A start date on file must not hide what was typed (Test Bakery, 2026-12-31).
    const both = { time_in_business_months: zero, business_start_date: "2020-01-15" };
    eq(level(both, "advance", f, "time_in_business_months"), "amber", `${f}: zero months against an old start date`);
    ok(evaluateFlags(both, "advance").some((x) => x.funder === f && /says 0, but the business start date/.test(x.message) && /6\+ months/.test(x.message)), `${f}: says both answers and the minimum`);
  }
  eq(level({ time_in_business_months: 70, business_start_date: "2020-01-15" }, "advance", "bitty", "time_in_business_months"), "", "a mismatch that clears every floor is not flagged");
  eq(level({ time_in_business_months: 8, business_start_date: "2020-01-15" }, "advance", "bitty", "time_in_business_months"), "amber", "Bitty 8 months against an old start date");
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
  for (const st of ["qualify", "send", "sign"] as Stage[]) {
    eq(at(SUBMIT_ANSWERS, SUBMIT_DOCS, st, "bitty").ready, true, `the two Bitty answers do not hold up ${st}`);
  }
  const s = submit(SUBMIT_ANSWERS, SUBMIT_DOCS, "advance", "bitty", FIT_OK);
  eq(s.ready, false, "Bitty extras missing");
  eq(s.missingFields.map((f) => f.key).sort().join(","), "bitty_industry", "the industry value; the account was asked at qualify");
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
    eq(fieldsFor(p).find((f) => f.key === "owner_ssn")?.requiredAt, null, `${p}: the SSN is kept as a field but no step requires it`);
    ok(!fieldsFor(p).some((f) => f.key.endsWith("_ssn") && (f.requiredAt !== null || f.merchantFacing)), `${p}: no SSN is required or asked of the merchant`);
    eq(fieldsFor(p).find((f) => f.key === "ein")?.requiredAt, "sign", `${p}: tax ID is on the signed application`);
    eq(fieldsFor(p).find((f) => f.key === "broker_disclosure_ack")?.requiredAt, "sign", `${p}: disclosure is acknowledged at signing`);
    eq(fieldsFor(p).find((f) => f.key === "owner2_ssn")?.requiredAt, null, `${p}: a second owner stays optional`);
  }
  const qualify = fieldsFor("advance").filter((f) => f.requiredAt === "qualify").map((f) => f.key).sort().join(",");
  eq(qualify, "amount_requested,business_checking_account,monthly_revenue,product_requested,time_in_business_months", "the qualify set");
  eq(fieldsFor("equipment").filter((f) => f.requiredAt === "submit").map((f) => f.key).sort().join(","), "equipment_cost,equipment_description", "equipment add-ons stay at submit");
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

Deno.test("the four answers with columns of their own (migration 20261229a) point at them", () => {
  for (const k of ["funding_timeline", "time_in_business_months", "bitty_industry", "business_checking_account"]) {
    eq(fieldsFor("advance").find((f) => f.key === k)?.storage, `mca_applications.${k}`, `${k} is stored in its own column`);
  }
  eq(fieldsFor("advance").find((f) => f.key === "broker_disclosure_ack")?.storage, null, "the disclosure initial lives on the signed document, not in a column");
});

// ── the document the merchant signs ──────────────────────────────────────────

/** Answer sets the wording scan runs over: blank, part-filled, fully filled, last-four SSN, two owners. */
const DOC_CASES: Answers[] = [
  {},
  SEND_ANSWERS,
  SUBMIT_ANSWERS,
  { ...SUBMIT_ANSWERS, owner_ssn: "1234" },
  { ...SUBMIT_ANSWERS, owner2_first_name: "Lee", owner2_last_name: "Okafor", owner2_ssn: "000-00-5678", owner2_ownership_pct: 40 },
];

Deno.test("the advance document never says loan; the loan document never calls the product an advance", () => {
  const loanWords = /\b(loans?|lend\w*|borrow\w*|interest rate|apr)\b/i;
  const advanceWords = /\b(advances?|receivables?|factor rate|retrieval rate|merchant cash|purchase price|purchased amount)\b/i;
  for (const a of DOC_CASES) {
    const adv = documentText(buildSignableDocument(a, "advance"));
    const hit = adv.match(loanWords);
    ok(!hit, `advance document says "${hit?.[0]}": …${adv.slice(Math.max(0, (hit?.index ?? 0) - 60), (hit?.index ?? 0) + 40)}…`);
    ok(/purchase of (your )?future receivables/i.test(adv), "advance document says what the product is");
    for (const p of LOANS) {
      const loan = documentText(buildSignableDocument(a, p));
      const bad = loan.match(advanceWords);
      ok(!bad, `${p} document says "${bad?.[0]}": …${loan.slice(Math.max(0, (bad?.index ?? 0) - 60), (bad?.index ?? 0) + 40)}…`);
      ok(/\blender\b/i.test(loan) && /\bloan\b/i.test(loan), `${p} document uses lending words`);
    }
  }
});

Deno.test("the document follows signableDocumentFor and carries all six sections, in order", () => {
  for (const p of PRODUCTS) {
    const doc = buildSignableDocument(SUBMIT_ANSWERS, p);
    eq(doc.kind, signableDocumentFor(p), `${p}: kind`);
    eq(doc.sections.map((s) => s.id).join(","), "request,business,owner,disclosure,authorizations,signature", `${p}: sections`);
    eq(doc.banner, PREVIEW_BANNER, `${p}: banner`);
    ok(documentText(doc).startsWith(PREVIEW_BANNER), `${p}: the text opens with the banner`);
    ok(documentText(doc).includes(PRODUCT_LABELS[p]), `${p}: names the product asked for`);
  }
  eq(PREVIEW_BANNER, "PREVIEW — not a real document", "the banner wording");
});

Deno.test("the document visibly carries the tax ID, the owner details and the disclosure with an initial line", () => {
  const doc = buildSignableDocument(SUBMIT_ANSWERS, "advance");
  const text = documentText(doc);
  for (const v of ["12-3456789", "Harbor Street Bakery LLC", "Dana Reyes", "1 Harbor St", "2 Palm Ave", "$40,000", "100%", "Payroll, rent or other running costs"]) {
    ok(text.includes(v), `the document shows ${v}`);
  }
  const disclosure = doc.sections.find((s) => s.id === "disclosure")!;
  ok(/compensation/i.test(disclosure.title), "the disclosure section is titled as the broker compensation disclosure");
  ok(/initial/i.test(disclosure.initialLine ?? ""), "it has its own initial line");
  ok(/draft/i.test(disclosure.draftNote ?? "") && /attorney/i.test(disclosure.draftNote ?? ""), "labelled draft wording awaiting attorney review");
  ok(disclosure.paragraphs.some((x) => /no upfront fees/i.test(x)), "no upfront fees");
  ok(disclosure.paragraphs.some((x) => /paid to us by the funder/i.test(x)), "who pays us");
  ok(doc.sections.find((s) => s.id === "signature")!.lines.some((l) => /signature/i.test(l.label)), "a signature line");
  ok(doc.sections.find((s) => s.id === "signature")!.lines.some((l) => /date/i.test(l.label)), "a date line");
  // No state-specific legal text is invented.
  ok(!/\b(New York|California|Virginia|Utah|Florida law|Connecticut|Georgia|Kansas|Texas|Missouri)\b/.test(disclosure.paragraphs.join(" ")), "no state named in the disclosure");
});

Deno.test("the document never prints an SSN at all — the line says the owner enters it when signing", () => {
  eq(ENTERED_AT_SIGNING, "entered by the owner when signing", "the label");
  for (const p of PRODUCTS) {
    const two = { ...SUBMIT_ANSWERS, owner2_first_name: "Lee", owner2_last_name: "Okafor", owner2_ssn: "000-00-5678" };
    for (const answers of [two, { ...two, owner_ssn: "1234" }, { ...two, owner_ssn: "" }]) {
      const doc = buildSignableDocument(answers, p);
      const text = documentText(doc);
      ok(!/•••-••|[•*X]{2}-?\d{4}|000-?00-?\d{4}|\d{3}-\d{2}-\d{4}|\d{9}/.test(text), `${p}: no SSN anywhere, masked or not`);
      ok(!/000-00-|•••/.test(JSON.stringify(doc)), `${p}: nor in the document data`);
      const lines = doc.sections.flatMap((s) => s.lines);
      for (const key of ["owner_ssn", "owner2_ssn"]) {
        const l = lines.find((x) => x.key === key)!;
        eq(l.value, null, `${p}: ${key} carries no value`);
        eq(l.pending, ENTERED_AT_SIGNING, `${p}: ${key} says who enters it`);
      }
      ok(text.includes(`(${ENTERED_AT_SIGNING})`), `${p}: the text says so`);
    }
    ok(!buildSignableDocument(SUBMIT_ANSWERS, p).sections.flatMap((s) => s.lines).some((l) => l.key === "owner2_ssn"), `${p}: no second-owner line without a second owner`);
  }
});

Deno.test("an unanswered line is shown empty and labelled 'to be completed by merchant'", () => {
  eq(TO_BE_COMPLETED, "to be completed by merchant", "the label");
  const doc = buildSignableDocument(SEND_ANSWERS, "advance");
  const lines = doc.sections.flatMap((s) => s.lines);
  const line = (key: string) => lines.find((l) => l.key === key)!;
  for (const k of ["ein", "owner_dob", "business_address", "use_of_funds"]) {
    eq(line(k).value, null, `${k} is empty`);
    eq(line(k).pending, TO_BE_COMPLETED, `${k} is the merchant's to complete`);
  }
  eq(line("business_legal_name").value, "Harbor Street Bakery LLC", "what we already have is filled in");
  eq(line("amount_requested").value, "$40,000", "the amount is filled in");
  // Every gap the merchant is asked is an empty line on the document, and the other way round.
  const empty = lines.filter((l) => l.value === null && l.pending === TO_BE_COMPLETED).map((l) => l.key).sort().join(",");
  eq(empty, merchantGapsFor(SEND_ANSWERS, "advance").map((f) => f.key).sort().join(","), "document gaps = questions asked");
  eq(buildSignableDocument({ ...SUBMIT_ANSWERS, owner_dob: "1980-10-01" }, "advance").sections.flatMap((s) => s.lines).find((l) => l.key === "owner_dob")!.value, null, "a placeholder birth date is not printed");
  ok(documentText(doc).includes(TO_BE_COMPLETED), "the text says so");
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
