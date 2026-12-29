// ghl.ts log redaction — an application's most sensitive answers must never be
// written to a log line.
//
// ghlFetch logs the REQUEST BODY of every terminal failure ("[ghl] REQUEST FAILED")
// so a failed GoHighLevel call can be reconstructed. The application send pushes
// `{ customFields: [{ id, value }] }` — the key the SSN sits under is literally
// "value", so key-name redaction can never match it. Before this test the redactor
// knew only the two bank-LINK field ids, and a failed custom-field PUT wrote the
// owner's SSN, date of birth, EIN, driver's-licence number, routing number and
// account number into the function logs verbatim.
//
// These tests drive the REAL ghlFetch against a stubbed fetch and read the REAL
// console.error line, rather than calling the redactor directly — a redactor that
// is correct but not wired into the log line protects nobody.
//
// Seen red before the fix: every "leaked into the log" assertion below failed
// against the two-id redactor (see the commit message). All values are invented.
//
// Run: deno test --allow-read supabase/functions/_shared/ghlLogRedaction.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { ghlFetch, redactForLog, SENSITIVE_APPLICATION_FIELD_IDS, updateContactCustomFields, type GhlConfig } from "./ghl.ts";
import { buildFields, F } from "./application-fields.ts";

const cfg = { apiKey: "test-key-not-real", locationId: "loc-test" } as GhlConfig;

// Invented. SSNs in the never-issued 900 area, EIN on the unassigned 00 prefix.
const SECRET = {
  owner_ssn: "900-55-0142",
  owner_dob: "1984-06-02",
  ein: "00-4417729",
  owner_dl_number: "ZQ4418820",
  bank_routing_number: "999999992",
  bank_account_number: "000771234508",
  owner2_dob: "1981-02-17",
};
const APP = {
  product_requested: "mca",
  business_legal_name: "Harbor Kiln Ceramics LLC",
  ein: SECRET.ein,
  owner_first_name: "Marisol",
  owner_last_name: "Okonkwo-Reyes",
  owner_ssn: SECRET.owner_ssn,
  owner_dob: SECRET.owner_dob,
  owner_dl_number: SECRET.owner_dl_number,
  bank_name: "Tidewater Example Bank",
  bank_routing_number: SECRET.bank_routing_number,
  bank_account_number: SECRET.bank_account_number,
  additional_owners: [{ first: "Ottoline", last: "Reyes", dob: SECRET.owner2_dob }],
};

/** Every form a secret could take in a log line: as typed, and digits only. */
function forms(v: string): string[] {
  const digits = v.replace(/\D/g, "");
  return [...new Set([v, digits].filter((x) => x.length >= 4))];
}
function assertNoSecrets(line: string, where: string) {
  for (const [name, v] of Object.entries(SECRET)) {
    for (const form of forms(v)) assert(!line.includes(form), `${name} (${form}) leaked into ${where}`);
  }
  // Belt and braces: no nine-digit run from any of them survives in any formatting.
  const squashed = line.replace(/[\s\-.]/g, "");
  for (const v of [SECRET.owner_ssn, SECRET.ein, SECRET.bank_routing_number]) {
    assert(!squashed.includes(v.replace(/\D/g, "")), `a nine-digit run of ${v} survives in ${where}`);
  }
}

/** Run `fn` with fetch answering `status`/`responseBody`, and return every console line it wrote. */
async function captureFailure(status: number, responseBody: unknown, fn: () => Promise<unknown>): Promise<string> {
  const realFetch = globalThis.fetch;
  const realError = console.error, realWarn = console.warn, realLog = console.log;
  const lines: string[] = [];
  const sink = (...args: unknown[]) => { lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
  globalThis.fetch = () =>
    Promise.resolve(new Response(typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody), { status }));
  console.error = sink; console.warn = sink; console.log = sink;
  try { await fn(); } finally {
    globalThis.fetch = realFetch;
    console.error = realError; console.warn = realWarn; console.log = realLog;
  }
  return lines.join("\n");
}

Deno.test("a failed custom-field PUT of a full application logs none of the sensitive values", async () => {
  const fields = buildFields(APP, "advance");
  // The payload really does carry them — otherwise this test proves nothing.
  const sent = JSON.stringify(fields);
  for (const v of Object.values(SECRET)) assert(sent.includes(v), `fixture is not carrying ${v}`);

  const log = await captureFailure(400, { message: "Bad Request", statusCode: 400 }, () =>
    updateContactCustomFields(cfg, "contact-test-1", fields));

  assert(log.includes("[ghl] REQUEST FAILED"), "the failure was not logged at all");
  assert(log.includes("PUT /contacts/contact-test-1"), "the log line lost its endpoint");
  assertNoSecrets(log, "the failed-request log line");
  // Still useful: an ordinary field next to them is readable, and the redaction is visible.
  assert(log.includes("Harbor Kiln Ceramics LLC"), "the redactor blanked an ordinary field — the log line is now useless");
  assert(log.includes("[redacted]"), "nothing was redacted");
  assert(log.includes(F.ssn), "the field id should stay, so the log says WHICH field was sent");
});

Deno.test("a response that echoes a sensitive value back does not put it in the log either", async () => {
  const fields = buildFields(APP, "advance");
  const echo = {
    message: [`customFields.8.value "${SECRET.owner_ssn}" is invalid`, `routing ${SECRET.bank_routing_number} rejected`],
    detail: { got: SECRET.bank_account_number, digits: SECRET.owner_ssn.replace(/\D/g, "") },
  };
  const asObject = await captureFailure(422, echo, () => updateContactCustomFields(cfg, "contact-test-2", fields));
  assertNoSecrets(asObject, "the logged response (JSON)");
  assert(asObject.includes("is invalid"), "the response message was dropped rather than scrubbed");

  const asText = await captureFailure(400, `value ${SECRET.ein} / ${SECRET.owner_dl_number} / ${SECRET.owner_dob} not accepted`, () =>
    updateContactCustomFields(cfg, "contact-test-3", fields));
  assertNoSecrets(asText, "the logged response (text)");
  assert(asText.includes("not accepted"), "the response text was dropped rather than scrubbed");
});

Deno.test("an application row sent whole is redacted by key name in the log line", async () => {
  const log = await captureFailure(400, "nope", () => ghlFetch(cfg, "POST", "/contacts/upsert", { email: "marisol@harborkiln.example", application: APP }));
  assertNoSecrets(log, "a row logged by key name");
  assert(log.includes("marisol@harborkiln.example"));
});

Deno.test("redactForLog redacts an application row by KEY NAME (owner_ssn, owner2_ssn, ein, dob, licence, bank numbers)", () => {
  const row = { ...APP, owner2_ssn: "900-62-1189", date_of_birth: SECRET.owner_dob, additional_owners: [{ first: "Ottoline", ssn: "900-62-1189", dob: SECRET.owner2_dob }] };
  const logged = JSON.stringify(redactForLog(row));
  assertNoSecrets(logged, "redactForLog(row)");
  assert(!logged.includes("900-62-1189") && !logged.includes("900621189"), "the second owner's SSN leaked");
  assert(logged.includes("Ottoline") && logged.includes("Tidewater Example Bank"), "non-sensitive answers must stay readable");
});

Deno.test("the redacted field ids ARE the ids the application pushes (lockstep with the F map)", () => {
  // ghl.ts cannot import application-fields.ts (that file imports ghl.ts), so the ids
  // are written out there. This is what stops the two lists drifting apart.
  assertEquals(SENSITIVE_APPLICATION_FIELD_IDS, {
    ssn: F.ssn,
    owner_dob: F.owner_dob,
    ein: F.ein,
    dl_number: F.dl_number,
    bank_routing: F.bank_routing,
    bank_account: F.bank_account,
    additional_owner_dob: F.additional_owner_dob,
  });
  // And a new sensitive-looking key added to F without a redaction entry fails here.
  const looksSensitive = /(^|_)(ssn|dob|ein|dl_number|tax_id)$|routing|^bank_account$|account_number/;
  const covered = new Set<string>(Object.values(SENSITIVE_APPLICATION_FIELD_IDS));
  for (const [key, id] of Object.entries(F)) {
    if (looksSensitive.test(key)) assert(covered.has(id), `F.${key} looks sensitive but its field id is not redacted from logs`);
  }
});

Deno.test("each sensitive field id is redacted on its own, whatever the value's type", () => {
  for (const [name, id] of Object.entries(SENSITIVE_APPLICATION_FIELD_IDS)) {
    for (const value of ["900550142", 900550142]) {
      const logged = JSON.stringify(redactForLog({ customFields: [{ id, value }] }));
      assert(!logged.includes("900550142"), `${name}: value ${typeof value} leaked`);
    }
  }
});
