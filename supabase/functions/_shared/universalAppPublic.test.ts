// universalAppPublic tests — what a public (no-login) merchant page may be sent.
//
// The rule under test: serialise publicApplicationView(row) and NONE of the row's
// SSNs, EIN, dates of birth, licence number, routing number or account number is
// in the text — not as typed, not as bare digits, not as any nine-digit run.
// Only { status, masked }.
//
// Seen red before it was trusted: against a view that copied the row through
// (every "leaked" assertion failed), and against one without the no-echo rule
// (the "typed into another box" test failed). All people, businesses and numbers
// here are invented — SSNs in the never-issued 900 area, EINs on the unassigned
// 00 prefix, routing numbers that fail the checksum.
//
// Run: deno test --allow-read supabase/functions/_shared/universalAppPublic.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  accountView, applicationAnswers, dobView, einView, licenceView, maskSsn, publicApplicationView,
  routingView, SENSITIVE_FIELD_KEYS, type SensitiveView, ssnStatus, ssnView,
} from "./universalAppPublic.ts";
import { FIELDS, PLACEHOLDER_DOB } from "./universalApp/definition.ts";

const SECRET = {
  owner_ssn: "900-55-0142",
  owner2_ssn: "900 62 1189",
  ein: "00-4417729",
  owner_dob: "1984-06-02",
  owner2_dob: "1981-02-17",
  owner_dl_number: "ZQ4418820",
  bank_routing_number: "999999992",
  bank_account_number: "000771234508",
};
const ROW = {
  id: "7d0f6f0e-0000-4000-8000-00000000a001",
  deal_id: "7d0f6f0e-0000-4000-8000-00000000a002",
  created_by: "7d0f6f0e-0000-4000-8000-00000000a003",
  internal_notes: "closer's private note — never for the merchant page",
  product_requested: "equipment_financing",
  product_confirmed_at: "2026-12-29T15:04:05Z",
  business_legal_name: "Harbor Kiln Ceramics LLC",
  business_type: "LLC",
  ein: SECRET.ein,
  business_start_date: "2019-03-14",
  business_phone: "(555) 010-2231",
  business_state: "OH",
  owner_first_name: "Marisol",
  owner_last_name: "Okonkwo-Reyes",
  owner_phone: "(555) 010-7714",
  owner_email: "marisol@harborkiln.example",
  owner_ownership_pct: 60,
  owner_dob: SECRET.owner_dob,
  owner_ssn: SECRET.owner_ssn,
  owner_dl_number: SECRET.owner_dl_number,
  owner_dl_state: "OH",
  amount_requested: 45000,
  monthly_revenue: 38500,
  has_bankruptcy: false,
  bank_name: "Tidewater Example Bank",
  bank_account_type: "Checking",
  bank_routing_number: SECRET.bank_routing_number,
  bank_account_number: SECRET.bank_account_number,
  additional_owners: [{
    first: "Ottoline", last: "Reyes", title: "Partner", ownership_pct: 40,
    dob: SECRET.owner2_dob, ssn: SECRET.owner2_ssn, email: "otto@harborkiln.example", cell: "555-010-4413",
  }],
  equipment: { description: "Gas kiln, 40 cubic feet", vendor: "Example Kiln Supply", cost: 61000, new_or_used: "new", private_party_sale: false },
  debt_schedule: [{ creditor: "Example Equipment Finance", type: "Equipment loan", balance: 8400, payment: 310, frequency: "monthly", account_ref: "internal-only" }],
};

/** Every form the secret could survive in: as typed, bare digits, and each nine-digit window of those digits. */
function leakForms(v: string): string[] {
  const digits = v.replace(/\D/g, "");
  const windows: string[] = [];
  for (let i = 0; i + 9 <= digits.length; i++) windows.push(digits.slice(i, i + 9));
  return [...new Set([v, digits, ...windows].filter((x) => x.length >= 7))];
}
function assertNothingLeaks(json: string, where: string) {
  const squashed = json.replace(/[\s\-./]/g, "");
  for (const [name, v] of Object.entries(SECRET)) {
    for (const form of leakForms(v)) {
      assert(!json.includes(form), `${name} leaked into ${where} as “${form}”`);
      assert(!squashed.includes(form.replace(/[\s\-./]/g, "")), `${name} leaked into ${where} (ignoring separators) as “${form}”`);
    }
  }
}

Deno.test("the serialised public view contains none of the sensitive values, in any form", () => {
  // The row really carries them — otherwise the assertions below prove nothing.
  const rowJson = JSON.stringify(ROW);
  for (const v of Object.values(SECRET)) assert(rowJson.includes(v), `fixture is not carrying ${v}`);

  const view = publicApplicationView(ROW);
  assertNothingLeaks(JSON.stringify(view), "the public view");
  for (const key of SENSITIVE_FIELD_KEYS) {
    assert(!(key in view.answers), `${key} is present in answers`);
    assertEquals(Object.keys(view.sensitive[key]).sort(), ["masked", "status"], `${key} carries more than status + masked`);
  }
});

Deno.test("sensitive fields come back as status + mask only", () => {
  const { sensitive } = publicApplicationView(ROW);
  assertEquals(sensitive.owner_ssn, { status: "full", masked: "•••-••-0142" });
  assertEquals(sensitive.owner2_ssn, { status: "full", masked: "•••-••-1189" });
  assertEquals(sensitive.ein, { status: "full", masked: "••-•••7729" });
  assertEquals(sensitive.owner_dob, { status: "full", masked: "••/••/••••" });
  assertEquals(sensitive.owner2_dob, { status: "full", masked: "••/••/••••" });
  assertEquals(sensitive.owner_dl_number, { status: "full", masked: "••••••••" });
  assertEquals(sensitive.bank_routing_number, { status: "full", masked: "•••••9992" });
  assertEquals(sensitive.bank_account_number, { status: "full", masked: "••••4508" });
});

Deno.test("known non-sensitive answers pass through as stored, keyed the way the rules library keys them", () => {
  const { answers, debt_schedule, withheld } = publicApplicationView(ROW);
  assertEquals(answers.business_legal_name, "Harbor Kiln Ceramics LLC");
  assertEquals(answers.product_requested, "equipment_financing");
  assertEquals(answers.owner_email, "marisol@harborkiln.example");
  assertEquals(answers.amount_requested, 45000);
  assertEquals(answers.has_bankruptcy, false, "false is an answer and must not be dropped");
  assertEquals(answers.owner_dl_state, "OH");
  assertEquals(answers.bank_name, "Tidewater Example Bank");
  assertEquals(answers.owner2_first_name, "Ottoline");
  assertEquals(answers.owner2_phone, "555-010-4413");
  assertEquals(answers.equipment_cost, 61000);
  assertEquals(answers.equipment_private_party_sale, false);
  assertEquals(debt_schedule, [{ creditor: "Example Equipment Finance", type: "Equipment loan", balance: 8400, payment: 310, frequency: "monthly" }]);
  assertEquals(withheld, []);
});

Deno.test("it is an allowlist: a column that is not an application field never leaves", () => {
  const json = JSON.stringify(publicApplicationView(ROW));
  for (const internal of ["internal_notes", "private note", "created_by", "00000000a003", "deal_id", "account_ref", "internal-only", "product_confirmed_at"]) {
    assert(!json.includes(internal), `“${internal}” reached the public view`);
  }
  const known = new Set(FIELDS.map((f) => f.key));
  for (const key of Object.keys(publicApplicationView(ROW).answers)) assert(known.has(key), `${key} is not an application field`);
});

Deno.test("a sensitive value typed into another box is withheld, not echoed", () => {
  const row = {
    ...ROW,
    use_of_funds: `Kiln. My social is ${SECRET.owner_ssn} if you need it`,
    bankruptcy_details: `acct ${SECRET.bank_account_number}`,
    business_website: "900550142.example",          // the SSN's bare digits
    tax_lien_details: "EIN 00 4417729 on the notice", // the EIN with different separators
    debt_schedule: [{ creditor: `Routing ${SECRET.bank_routing_number}`, type: "Line of credit", balance: 100 }],
  };
  const view = publicApplicationView(row);
  assertNothingLeaks(JSON.stringify(view), "the public view");
  assertEquals(view.withheld.sort(), ["bankruptcy_details", "business_website", "debt_schedule", "tax_lien_details", "use_of_funds"]);
  assertEquals(view.debt_schedule, [{ type: "Line of credit", balance: 100 }]);
  assertEquals(view.answers.business_legal_name, "Harbor Kiln Ceramics LLC", "unrelated answers are still there");
});

Deno.test("stand-ins are 'missing', and never get a real answer withheld", () => {
  const row = {
    business_legal_name: "Pemberton & Vale Upholstery",
    business_start_date: PLACEHOLDER_DOB, // coincidentally equal to the stand-in date of birth
    owner_dob: PLACEHOLDER_DOB,
    owner_ssn: "000-00-0000",
    ein: "",
    bank_routing_number: "XXXX",
    bank_account_number: "xxxx-xxxx",
    owner_dl_number: "N/A",
    additional_owners: [],
  };
  const view = publicApplicationView(row);
  for (const key of SENSITIVE_FIELD_KEYS) assertEquals(view.sensitive[key], { status: "missing", masked: null }, key);
  assertEquals(view.answers.business_start_date, PLACEHOLDER_DOB);
  assertEquals(view.withheld, []);
});

Deno.test("last four digits are reported as last4, shown masked", () => {
  const view = publicApplicationView({ owner_ssn: "0142", ein: "7729", bank_routing_number: "9992", bank_account_number: "4508", additional_owners: [{ ssn: "xxx-xx-1189" }] });
  assertEquals(view.sensitive.owner_ssn, { status: "last4", masked: "•••-••-0142" });
  assertEquals(view.sensitive.owner2_ssn, { status: "last4", masked: "•••-••-1189" });
  assertEquals(view.sensitive.ein, { status: "last4", masked: "••-•••7729" });
  assertEquals(view.sensitive.bank_routing_number, { status: "last4", masked: "•••••9992" });
  assertEquals(view.sensitive.bank_account_number, { status: "last4", masked: "••••4508" });
});

Deno.test("the single-value helpers: the table", () => {
  const M: SensitiveView = { status: "missing", masked: null };
  // SSN — also when the column holds a NUMBER rather than text.
  assertEquals(ssnView(900550142), { status: "full", masked: "•••-••-0142" });
  assertEquals(ssnView("90055014"), M);
  assertEquals(ssnView("my ssn"), M);
  assertEquals(ssnView(null), M);
  // EIN
  assertEquals(einView("004417729"), { status: "full", masked: "••-•••7729" });
  assertEquals(einView(4417729), M); // seven digits: the wrong count is not an answer
  assertEquals(einView("00-0000000"), M);
  assertEquals(einView("applied for"), M);
  // Date of birth
  assertEquals(dobView("06/02/1984"), { status: "full", masked: "••/••/••••" });
  assertEquals(dobView("soon"), M);
  assertEquals(dobView(undefined), M);
  // Licence
  assertEquals(licenceView("B-771 200 45"), { status: "full", masked: "••••••••" });
  assertEquals(licenceView("AB1"), M);
  assertEquals(licenceView("none"), M);
  // Routing / account
  assertEquals(routingView("99999999"), M);
  assertEquals(routingView("ask the bank"), M);
  assertEquals(accountView("44000"), { status: "full", masked: "••••4000" });
  assertEquals(accountView("123"), M);
  assertEquals(accountView("0000000"), M);
  for (const fn of [ssnView, einView, dobView, licenceView, routingView, accountView]) {
    for (const junk of [null, undefined, "", "   ", {}, [], true, NaN]) assertEquals(fn(junk), M);
  }
});

Deno.test("ssnStatus / maskSsn are the browser's own functions, re-exported", () => {
  assertEquals(ssnStatus("900-55-0142"), "full");
  assertEquals(ssnStatus("0142"), "last4");
  assertEquals(ssnStatus("000000000"), "missing");
  assertEquals(maskSsn("900550142"), "•••-••-0142");
  assertEquals(maskSsn("12345"), null);
});

Deno.test("a missing or junk row gives an empty view, not a throw", () => {
  for (const row of [null, undefined, {}, [] as unknown as Record<string, unknown>]) {
    const view = publicApplicationView(row);
    assertEquals(view.answers, {});
    assertEquals(view.debt_schedule, []);
    assertEquals(view.withheld, []);
    for (const key of SENSITIVE_FIELD_KEYS) assertEquals(view.sensitive[key].status, "missing");
  }
});

Deno.test("applicationAnswers (server-only) DOES carry the sensitive values — so it must never be returned", () => {
  const answers = applicationAnswers(ROW);
  assertEquals(answers.owner_ssn, SECRET.owner_ssn);
  assertEquals(answers.owner2_ssn, SECRET.owner2_ssn);
  assertEquals(answers.bank_account_number, SECRET.bank_account_number);
  assertEquals(answers.equipment_description, "Gas kiln, 40 cubic feet");
  assert(!("internal_notes" in answers));
});
