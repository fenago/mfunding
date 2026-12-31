// Tests for the merchant's side of the application link (load / save / finish / start).
// Run: deno test --allow-read supabase/functions/_shared/applicationPage.test.ts
// Invented people only; GoHighLevel is a recording stand-in (see applicationLink.testkit.ts).

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { tokenFor, verifyToken } from "./applicationLink.ts";
import {
  BANK_STAND_IN, buildSavePatch, DEFAULT_TEMPLATES, documentDate, documentFieldsFor, documentMoney, fieldsForDocument,
  handleApplicationPage, rowForDocument, templateNameRe, templatePlan, writableFields,
  type FinishEngine,
} from "./applicationPage.ts";
import { buildFields, F, LOAN_V1_WORKFLOW_ID, MCA_V2_WORKFLOW_ID } from "./application-fields.ts";
import { DOC_SEND_USER_ID } from "./applicationDocs.ts";
import {
  customerRow, dealRow, fullApp, getCfg, IDS, linkRow, now, NOW, SECRET, seed, SENSITIVE, stubDb, stubFetch,
  type Call, type Row, type StubOptions,
} from "./applicationLink.testkit.ts";
import type { UProduct } from "./universalApp/types.ts";

const TOKEN = await tokenFor(SECRET, IDS.link);
const open = (over: Partial<Record<string, Row[]>> = {}) => seed({ application_links: [linkRow()], ...over });

type Engine = Partial<FinishEngine>;
const page = (db: ReturnType<typeof stubDb>, body: Row, engine?: Engine, secret: string | null = SECRET) =>
  handleApplicationPage({ db, secret, now, getCfg, engine }, { body, ip: "203.0.113.7" });

const GHL_OK: Parameters<typeof stubFetch>[0] = [
  [/^GET \/contacts\/ct_1$/, () => ({ body: { contact: { id: "ct_1", email: "avery@example.com" } } })],
  [/^POST \/contacts\/upsert/, () => ({ body: { contact: { id: "ct_1" } } })],
  // The shape GoHighLevel answered with on the live test send (2026-12-29): no URL, a referenceId.
  [/^POST \/proposals\/templates\/send$/, () => ({ status: 201, body: { success: true, links: [{ _id: "lnk_new", referenceId: "ref_new", documentId: "doc_new", recipientId: "ct_1", entityName: "contacts", recipientCategory: "recipient", createdAt: "2026-12-29T15:00:01.000Z" }], traceId: "t" } })],
];

/** Engine stand-ins: the slow, stateful GoHighLevel parts. Records what was asked of it. */
function engine(over: Engine = {}) {
  const log: Array<[string, unknown]> = [];
  const e: Engine = {
    requireBankLink: ((..._a: unknown[]) => { log.push(["requireBankLink", null]); return Promise.resolve({ ok: true, verified: true }); }) as unknown as FinishEngine["requireBankLink"],
    dropNaOverRealValues: ((_c: unknown, _id: unknown, fields: unknown) => { log.push(["fields", fields]); return Promise.resolve(fields); }) as unknown as FinishEngine["dropNaOverRealValues"],
    findLiveCopy: (() => { log.push(["findLiveCopy", null]); return Promise.resolve({ copy: null, reason: "none" }); }) as unknown as FinishEngine["findLiveCopy"],
    resendExistingDocument: ((_c: unknown, doc: unknown, medium: unknown) => { log.push(["resend", { doc, medium }]); return Promise.resolve({ ok: true, signingUrl: "https://link.vibereach.io/documents/v1/ref_old?locale=en-US", error: null }); }) as unknown as FinishEngine["resendExistingDocument"],
    enrollWithRetry: ((_c: unknown, _id: unknown, workflowId: unknown) => { log.push(["enroll", workflowId]); return Promise.resolve({ ok: true, status: 200 }); }) as unknown as FinishEngine["enrollWithRetry"],
    verifyDocumentSent: ((..._a: unknown[]) => { log.push(["verify", null]); return Promise.resolve({ verification: "confirmed", template: "MCA V2 Application", signingUrl: "https://link.vibereach.io/documents/v1/ref_minted?locale=en-US", documentId: "doc_minted", createdAt: NOW.toISOString() }); }) as unknown as FinishEngine["verifyDocumentSent"],
    recordMint: ((_db: unknown, m: unknown) => { log.push(["recordMint", m]); return Promise.resolve({ queuedForRetirement: 0, error: null }); }) as unknown as FinishEngine["recordMint"],
    recordResend: ((_db: unknown, id: unknown) => { log.push(["recordResend", id]); return Promise.resolve(); }) as unknown as FinishEngine["recordResend"],
    ...over,
  };
  return { e, log, did: (name: string) => log.filter(([n]) => n === name).map(([, v]) => v) };
}

const TEMPLATES = { advance: { templateId: "tpl_advance", name: "Universal Application (Advance)" }, loan: { templateId: "tpl_loan", name: "Universal Application (Loan)" } };
const withTemplates = (over: Partial<Record<string, Row[]>> = {}) => open({ platform_settings: [{ key: "application_templates", value: TEMPLATES }], ...over });
/** The old workflow engine (MCA V2 / Loan V1) — only when the setting asks for it. */
const legacy = (over: Partial<Record<string, Row[]>> = {}) => open({ platform_settings: [{ key: "application_templates", value: { mode: "legacy_workflows" } }], ...over });
const NEW_URL = "https://link.vibereach.io/documents/v1/ref_new?locale=en-US";

// ── The token gate ───────────────────────────────────────────────────────────
Deno.test("a bad token is refused before any database read or limiter call", async () => {
  const [id, sig] = TOKEN.split(".");
  for (const token of [`${id}.${sig.slice(0, -1)}`, `${IDS.deal}.${sig}`, "garbage", null, undefined]) {
    for (const action of ["load", "save", "finish"]) {
      const db = stubDb(open());
      const net = stubFetch();
      try {
        const r = await page(db, { token, action, answers: { ein: "00-7654321" }, disclosureInitialed: true });
        assertEquals(r.body.ok, false);
        assertEquals(r.body.reason, "invalid_link");
        assertEquals(r.body.state, "invalid");
        assertEquals(db.reads.length, 0);
        assertEquals(db.rpcs.length, 0);
        assertEquals(db.writes.length, 0);
        assertEquals(net.calls.length, 0);
      } finally { net.restore(); }
    }
  }
});

Deno.test("expired and revoked links are refused for load, save and finish", async () => {
  for (const [patch, reason] of [[{ expires_at: "2026-12-29T14:00:00Z" }, "expired"], [{ revoked_at: "2026-12-28T09:00:00Z" }, "revoked"]] as Array<[Row, string]>) {
    for (const action of ["load", "save", "finish"]) {
      const db = stubDb(open({ application_links: [linkRow(patch)] }));
      const net = stubFetch();
      try {
        const r = await page(db, { token: TOKEN, action, answers: { ein: "00-7654321" }, disclosureInitialed: true }, engine().e);
        assertEquals(r.body.ok, false, `${reason} ${action}`);
        assertEquals(r.body.reason, reason);
        assertEquals(r.body.view, undefined);
        assertEquals(db.writes.length, 0);
        assertEquals(net.calls.length, 0);
        assert(!db.reads.includes("mca_applications"), "read the application behind a dead link");
      } finally { net.restore(); }
    }
  }
});

Deno.test("a well-signed token for a link that does not exist is refused", async () => {
  const db = stubDb(seed());
  const r = await page(db, { token: TOKEN, action: "load" });
  assertEquals(r.body.reason, "invalid_link");
});

Deno.test("a completed link: load says so and shows nothing; save is refused", async () => {
  const db = stubDb(open({ application_links: [linkRow({ completed_at: "2026-12-28T10:00:00Z" })] }));
  const r = await page(db, { token: TOKEN, action: "load" });
  assertEquals(r.body.ok, true);
  assertEquals(r.body.state, "completed");
  assertEquals(r.body.view, null);
  assertEquals(db.writes.length, 0);
  const s = await page(db, { token: TOKEN, action: "save", answers: { ein: "00-7654321" } });
  assertEquals(s.body.reason, "completed");
  assertEquals(db.writes.length, 0);
});

// ── Rate limiting fails closed ───────────────────────────────────────────────
Deno.test("a limiter that errors, throws, or answers unreadably is a refusal for every action", async () => {
  const broken: Array<[string, NonNullable<StubOptions["rpc"]>["x"]]> = [
    ["error", () => ({ data: null, error: { message: "function intake_rate_check does not exist" } })],
    ["null", () => ({ data: null, error: null })],
    ["shape", () => ({ data: { ok: true }, error: null })],
    ["throws", () => Promise.reject(new Error("connection reset"))],
  ];
  const startBody = {
    action: "start", product: "advance", amount_requested: 50000, monthly_revenue: 40000, time_in_business_months: 24,
    business_legal_name: "Larkspur Test Plumbing LLC", owner_first_name: "Jordan", owner_last_name: "Sample",
    owner_phone: "(305) 555-0150", owner_email: "jordan@example.com", consent: true,
  };
  for (const [name, impl] of broken) {
    for (const body of [{ token: TOKEN, action: "load" }, { token: TOKEN, action: "save", answers: { ein: "00-7654321" } }, { token: TOKEN, action: "finish", disclosureInitialed: true }, startBody]) {
      const db = stubDb(open(), { rpc: { intake_rate_check: impl } });
      const net = stubFetch();
      try {
        const r = await page(db, body as Row, engine().e);
        assertEquals(r.status, 503, `${name} ${body.action}`);
        assertEquals(r.body.ok, false);
        assertEquals(r.body.reason, "unavailable");
        assertEquals(db.reads.length, 0, `${name} ${body.action} read the database past a broken limiter`);
        assertEquals(db.writes.length, 0);
        assertEquals(net.calls.length, 0);
      } finally { net.restore(); }
    }
  }
});

Deno.test("a limiter that says no is a 429 with Retry-After; each action has its own bucket keyed to the link", async () => {
  const db = stubDb(open(), { rpc: { intake_rate_check: () => ({ data: { allowed: false, reason: "ip", retry_after_seconds: 120 }, error: null }) } });
  const r = await page(db, { token: TOKEN, action: "load" });
  assertEquals(r.status, 429);
  assertEquals(r.body.reason, "rate_limited");
  assertEquals(r.headers?.["Retry-After"], "120");
  assertEquals(db.reads.length, 0);

  const ok = stubDb(open());
  await page(ok, { token: TOKEN, action: "load" });
  await page(ok, { token: TOKEN, action: "save", answers: {} });
  const fns = ok.rpcs.filter((x) => x.name === "intake_rate_check").map((x) => String(x.args.p_fn));
  assertMatch(fns[0], new RegExp(`^application-page:load:${IDS.link}:\\d+$`));
  assertMatch(fns[1], new RegExp(`^application-page:save:${IDS.link}:\\d+$`));
  assertEquals(ok.rpcs[0].args.p_ip, "203.0.113.7");
  // no caller address → the link itself is the key, never an unlimited path
  const noIp = stubDb(open());
  await handleApplicationPage({ db: noIp, secret: SECRET, now, getCfg }, { body: { token: TOKEN, action: "load" }, ip: "" });
  assertEquals(noIp.rpcs[0].args.p_ip, `link:${IDS.link}`);
});

Deno.test("no secret: every action refuses with nothing read or written", async () => {
  for (const action of ["load", "save", "finish", "start"]) {
    const db = stubDb(open());
    const r = await page(db, { token: TOKEN, action }, undefined, null);
    assertEquals(r.status, 503);
    assertEquals(r.body.reason, "not_configured");
    assertEquals(db.reads.length + db.writes.length + db.rpcs.length, 0);
  }
});

// ── load ─────────────────────────────────────────────────────────────────────
Deno.test("load: the response carries no sensitive digits", async () => {
  const app = fullApp("advance", {
    owner_dl_number: SENSITIVE.licence,
    additional_owners: [{ first: "Robin", last: "Sample", ssn: "900-66-4321", dob: "1975-11-30" }],
  }, { withBank: true });
  const db = stubDb(open({ mca_applications: [app] }));
  const r = await page(db, { token: TOKEN, action: "load" });
  assertEquals(r.body.ok, true);
  const json = JSON.stringify(r.body);
  const digitsOnly = json.replace(/[^0-9]/g, "");
  const forbidden = [
    SENSITIVE.ssn, SENSITIVE.ssnDigits, "900-55", SENSITIVE.ein, SENSITIVE.einDigits, SENSITIVE.dob, "1980", "04/09",
    SENSITIVE.routing, SENSITIVE.account, SENSITIVE.licence, "900-66-4321", "900664321", "1975-11-30",
  ];
  for (const f of forbidden) assert(!json.includes(f), `load leaked ${f}`);
  for (const d of [SENSITIVE.ssnDigits, SENSITIVE.einDigits, SENSITIVE.account, "900664321"]) {
    assert(!digitsOnly.includes(d), `load leaked the digits ${d} across formatting`);
  }
  // …and it still tells the page what is on file
  const view = r.body.view as { sensitive: Record<string, { status: string; masked: string }> };
  assertEquals(view.sensitive.owner_ssn.status, "full");
  assert(!("needsFullSsn" in r.body), "the page is still told to chase the SSN");
  assertEquals(r.body.paper, "advance");
  assertEquals(r.body.product, "advance");
  assertEquals(r.body.businessName, "Juniper Test Bakery LLC");
  assertEquals(r.body.gaps, []);
});

Deno.test("load: writes only the open stamp, calls GoHighLevel never, and creates no document", async () => {
  const db = stubDb(open({ mca_applications: [fullApp("advance", { ein: null, owner_ssn: "1234" })] }));
  const net = stubFetch();
  try {
    const r = await page(db, { token: TOKEN, action: "load" });
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 1);
    assertEquals(db.writes[0].table, "application_links");
    assertEquals(Object.keys(db.writes[0].values).sort(), ["first_opened_at", "open_count"]);
    assertEquals(db.tables.application_links[0].first_opened_at, NOW.toISOString());
    assertEquals(db.tables.application_links[0].open_count, 1);
    assertEquals(db.tables.application_links[0].completed_at, null);
    assertEquals(db.tables.application_links[0].document_id, null);
    // the gaps are the page's questions
    assertEquals((r.body.gaps as Row[]).map((g) => g.key), ["ein"]);
    const gap = (r.body.gaps as Row[])[0];
    assertEquals(typeof gap.label, "string");
    assertEquals(typeof gap.input, "string");

    await page(db, { token: TOKEN, action: "load" });
    assertEquals(db.tables.application_links[0].open_count, 2);
    assertEquals(db.tables.application_links[0].first_opened_at, NOW.toISOString());
    assertEquals(net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("load: an unconfirmed product opens nothing", async () => {
  const db = stubDb(open({ mca_applications: [fullApp("advance", { product_confirmed_at: null })] }));
  const r = await page(db, { token: TOKEN, action: "load" });
  assertEquals(r.body.ok, false);
  assertEquals(r.body.reason, "lane_required");
  assertEquals(r.body.state, undefined);
  assertEquals(r.body.view, undefined);
  assertEquals(db.writes.length, 0);
});

// ── save ─────────────────────────────────────────────────────────────────────
Deno.test("save: only the merchant's own lines are written; everything else is ignored", async () => {
  const db = stubDb(open({ mca_applications: [fullApp("advance", { ein: null, industry: null })] }));
  const r = await page(db, {
    token: TOKEN, action: "save", answers: {
      ein: "00-7654321", industry: "Bakery", business_legal_name: "Juniper Test Bakery Inc",
      // not the merchant's to change
      product_requested: "term_loan", amount_requested: 900000, monthly_revenue: 999999, time_in_business_months: 240,
      owner_email: "attacker@example.net", owner_phone: "(305) 555-0199", product_confirmed_at: null,
      // not fields at all
      id: "x", deal_id: "x", status: "signed", merchant_completed_at: "2020-01-01", bank_account_number: "123456789",
      __proto__: { polluted: true },
    },
  });
  assertEquals(r.body.ok, true);
  assertEquals((r.body.saved as string[]).sort(), ["business_legal_name", "ein", "industry"]);
  assertEquals(db.writes.length, 1);
  assertEquals(Object.keys(db.writes[0].values).sort(), ["business_legal_name", "ein", "industry", "naics_code", "naics_title"]);
  assertEquals([db.writes[0].values.naics_code, db.writes[0].values.naics_title], [null, null], "a code for the old industry was kept");
  const row = db.tables.mca_applications[0];
  assertEquals(row.product_requested, "mca");
  assertEquals(row.amount_requested, 50000);
  assertEquals(row.owner_email, "avery@example.com");
  assertEquals(row.bank_account_number, undefined);
  assertEquals(row.status, "draft");
  assertEquals(r.body.gaps, []);
  assert(!JSON.stringify(r.body).includes("7654321"), "save echoed a sensitive value back");
});

Deno.test("save: a masked value never overwrites what is on file", async () => {
  const db = stubDb(open({ mca_applications: [fullApp()] }));
  const r = await page(db, {
    token: TOKEN, action: "save",
    answers: { owner_ssn: "•••-••-1234", ein: "••-•••4567", owner_dob: "••/••/1980", owner2_ssn: "***-**-4321", owner_title: "•••• ••••", industry: "****" },
  });
  assertEquals(r.body.ok, true);
  assertEquals(r.body.saved, []);
  // ignored as masks — not "rejected", which would tell the page to show an error
  assertEquals(r.body.rejected, []);
  assertEquals((r.body.ignored as string[]).length, 6);
  assertEquals(db.tables.mca_applications[0].owner_title, "Test Owner title");
  assertEquals(db.writes.length, 0);
  assertEquals(db.tables.mca_applications[0].owner_ssn, SENSITIVE.ssn);
  assertEquals(db.tables.mca_applications[0].ein, SENSITIVE.ein);
  // "xxx-xx-1234" is a mask too
  await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: "xxx-xx-1234", ein: "XX-XXX4567" } });
  assertEquals(db.tables.mca_applications[0].owner_ssn, SENSITIVE.ssn);
  assertEquals(db.tables.mca_applications[0].ein, SENSITIVE.ein);
});

Deno.test("the SSN is never the page's business: not a question, not editable, not saved — whatever is on file", async () => {
  for (const onFile of [null, "", "1234", "12345", SENSITIVE.ssn]) {
    const db = stubDb(open({ mca_applications: [fullApp("advance", { owner_ssn: onFile })] }));
    let r = await page(db, { token: TOKEN, action: "load" });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.gaps, [], `SSN ${JSON.stringify(onFile)} on file made a question`);
    assert(!(r.body.editable as string[]).some((k) => k.endsWith("_ssn")), "the page was told it may edit an SSN");
    assert(!("needsFullSsn" in r.body));

    const writes = db.writes.length;
    r = await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: "900-55-9999", owner2_ssn: "900-66-9999" } });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.saved, []);
    assertEquals((r.body.ignored as string[]).sort(), ["owner2_ssn", "owner_ssn"]);
    assertEquals(r.body.rejected, []);
    assertEquals(db.writes.length, writes, "an SSN posted to the page was written");
    assertEquals(db.tables.mca_applications[0].owner_ssn, onFile);
    assert(!("needsFullSsn" in r.body));
  }
  for (const p of ["advance", "term_loan", "line_of_credit", "equipment", "sba"] as UProduct[]) {
    assert(![...writableFields(p).keys()].some((k) => k.endsWith("_ssn")), p);
  }
});

Deno.test("save: values are validated by kind, and a blank never erases an answer", async () => {
  const db = stubDb(open({ mca_applications: [fullApp()] }));
  const r = await page(db, {
    token: TOKEN, action: "save", answers: {
      owner_dob: "09/04/1980", business_start_date: "2031-01-01", business_state: "Florida", business_zip: "3310",
      owner_ownership_pct: "140", business_email: "not-an-email", use_of_funds: "Buy a yacht", ein: "12-34",
      industry: "", owner_title: "   ", business_city: null,
    },
  });
  assertEquals((r.body.rejected as Row[]).map((x) => x.key).sort(),
    ["business_email", "business_start_date", "business_state", "business_zip", "ein", "owner_dob", "owner_ownership_pct", "use_of_funds"]);
  assertEquals(r.body.saved, []);
  assertEquals(db.writes.length, 0);
  assert(String(db.tables.mca_applications[0].industry).length > 0);
});

Deno.test("save: the second owner lands in additional_owners[0] without disturbing what is there", () => {
  const row = fullApp("advance", { additional_owners: [{ first: "Robin", ssn: "900-66-4321" }] });
  const out = buildSavePatch(row, "advance", { owner2_last_name: "Sample", owner2_ssn: "•••-••-4321" }, NOW);
  assertEquals(out.saved, ["owner2_last_name"]);
  assertEquals(out.patch.additional_owners, [{ first: "Robin", ssn: "900-66-4321", last: "Sample" }]);
  assertEquals(row.additional_owners, [{ first: "Robin", ssn: "900-66-4321" }], "the input row was mutated");
  assertEquals(buildSavePatch(row, "advance", "nope", NOW).saved, []);
  assertEquals(buildSavePatch(row, "advance", [["ein", "00-7654321"]], NOW).saved, []);
});

// ── finish ───────────────────────────────────────────────────────────────────
Deno.test("finish: refuses without the initialled disclosure", async () => {
  for (const v of [undefined, false, "true", 1]) {
    const db = stubDb(withTemplates());
    const net = stubFetch(GHL_OK);
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: v }, engine().e);
      assertEquals(r.body.ok, false);
      assertEquals(r.body.reason, "disclosure_required");
      assertEquals(net.calls.length, 0);
      assertEquals(db.writes.length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("finish: refuses with the gap list when a Sign-step line is missing — the page's word is not taken", async () => {
  const db = stubDb(withTemplates({ mca_applications: [fullApp("advance", { ein: null, owner_home_city: null })] }));
  const net = stubFetch(GHL_OK);
  const en = engine();
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true, answers: { ein: "00-7654321" }, gaps: [] }, en.e);
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "incomplete");
    assertEquals((r.body.gaps as Row[]).map((g) => g.key).sort(), ["ein", "owner_home_city"]);
    assertEquals(net.calls.length, 0);
    assertEquals(en.log.length, 0);
    assertEquals(db.writes.length, 0);
    assertEquals(db.tables.application_links[0].completed_at, null);
  } finally { net.restore(); }
});

Deno.test("finish: refuses when the product was never confirmed — no paper is assumed", async () => {
  for (const patch of [{ product_confirmed_at: null }, { product_confirmed_at: "" }, { product_requested: "something_new" }]) {
    const db = stubDb(withTemplates({ mca_applications: [fullApp("advance", patch)] }));
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, false);
      assertEquals(r.body.reason, "lane_required");
      assertEquals(net.calls.length, 0);
      assertEquals(en.log.length, 0);
      assertEquals(db.writes.length, 0);
    } finally { net.restore(); }
  }
});

const PAPER: Array<[UProduct, "advance" | "loan"]> = [
  ["advance", "advance"], ["term_loan", "loan"], ["line_of_credit", "loan"], ["equipment", "loan"], ["sba", "loan"],
];

Deno.test("finish (default — no setting at all): MCA V3 for an advance, Loan V2 for every loan product, sent directly", async () => {
  for (const [product, paper] of PAPER) {
    const db = stubDb(open({ mca_applications: [fullApp(product)] }));
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true, `${product}: ${JSON.stringify(r.body)}`);
      assertEquals(r.body.paper, paper, product);
      assertEquals(r.body.signingUrl, NEW_URL, "the signing link is built from the referenceId");
      assertEquals(r.body.emailed, true, "GoHighLevel emails the document on a direct send");
      assertEquals(r.body.delivery, "minted");
      assertEquals(r.body.verification, "confirmed");
      const sent = net.calls.filter((c) => c.path === "/proposals/templates/send");
      assertEquals(sent.length, 1, product);
      assertEquals(sent[0].body, {
        locationId: "loc_test", contactId: "ct_1", userId: DOC_SEND_USER_ID,
        templateId: paper === "loan" ? "6b340b890481b21aa7d16289" : "6b340b7c0481b21aa7d15f57",
      }, product);
      assertEquals(en.did("enroll").length, 0, "the workflow engine ran on the default path");
      assertEquals(en.did("verify").length, 0);
      assertEquals(net.calls.filter((c) => /\/workflow\//.test(c.path) || /\/tags$/.test(c.path) && c.method === "DELETE").length, 0, "the default path touched the document workflows");
      const mint = en.did("recordMint")[0] as Row;
      assertEquals(mint.templateName, paper === "loan" ? "Loan V2" : "MCA V3");
      assertEquals(mint.lane, paper);
      assertEquals(mint.via, "application-page");
      assertEquals(mint.documentId, "doc_new");
      assertEquals(db.tables.application_links[0].document_id, "doc_new");
      // the fields are on the contact BEFORE the document is made from them
      const order = net.calls.map((c) => `${c.method} ${c.path}`);
      assert(order.indexOf("PUT /contacts/ct_1") < order.indexOf("POST /proposals/templates/send"), "the document was made before the fields were pushed");
      assertMatch(String(db.tables.activity_log[0].content), paper === "loan" ? /"Loan V2"/ : /"MCA V3"/);
    } finally { net.restore(); }
  }
  assertEquals(DEFAULT_TEMPLATES, { advance: { templateId: "6b340b7c0481b21aa7d15f57", name: "MCA V3" }, loan: { templateId: "6b340b890481b21aa7d16289", name: "Loan V2" } });
});

Deno.test("finish (setting names templates): the setting wins, per paper; a paper it leaves out keeps its default", async () => {
  for (const [product, paper] of PAPER) {
    const db = stubDb(withTemplates({ mca_applications: [fullApp(product)] }));
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true, `${product}: ${JSON.stringify(r.body)}`);
      const sent = net.calls.filter((c) => c.path === "/proposals/templates/send");
      assertEquals(sent.length, 1, product);
      assertEquals(sent[0].body?.templateId, paper === "loan" ? "tpl_loan" : "tpl_advance", product);
      assertEquals(en.did("enroll").length, 0);
      assertEquals((en.did("recordMint")[0] as Row).templateName, TEMPLATES[paper].name);
    } finally { net.restore(); }
  }
  // only the loan paper is named → an advance still gets MCA V3
  const db = stubDb(open({ platform_settings: [{ key: "application_templates", value: { loan: TEMPLATES.loan } }] }));
  const net = stubFetch(GHL_OK);
  try {
    await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, engine().e);
    assertEquals(net.calls.find((c) => c.path === "/proposals/templates/send")?.body?.templateId, "6b340b7c0481b21aa7d15f57");
  } finally { net.restore(); }
});

Deno.test("finish (setting says legacy_workflows): the old engine — Loan V1 for every loan product, MCA V2 for an advance", async () => {
  for (const [product, paper] of PAPER) {
    const db = stubDb(legacy({ mca_applications: [fullApp(product)] }));
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true, `${product}: ${JSON.stringify(r.body)}`);
      assertEquals(r.body.paper, paper);
      assertEquals(r.body.emailed, true);
      assertEquals(en.did("enroll"), [paper === "loan" ? LOAN_V1_WORKFLOW_ID : MCA_V2_WORKFLOW_ID], product);
      assert(!net.calls.some((c) => c.path === "/proposals/templates/send"));
      // exactly one document path: every document workflow was stopped first
      assertEquals(net.calls.filter((c) => c.method === "DELETE" && /\/workflow\//.test(c.path)).length, 5);
      assertEquals(db.tables.application_links[0].document_id, "doc_minted");
      assertEquals(en.did("requireBankLink").length, 1);
    } finally { net.restore(); }
  }
});

Deno.test("templatePlan: absent → the defaults; legacy only when asked; anything it cannot understand is unreadable", () => {
  for (const v of [null, undefined, "", "  ", {}, { mode: "direct" }, { advance: TEMPLATES.advance }]) {
    assertEquals(templatePlan(v, "loan"), { mode: "direct", template: { templateId: "6b340b890481b21aa7d16289", name: "Loan V2" }, source: "default" }, JSON.stringify(v));
  }
  assertEquals(templatePlan({ mode: "legacy_workflows" }, "advance"), { mode: "legacy_workflows" });
  assertEquals(templatePlan('{"mode":"legacy_workflows"}', "loan"), { mode: "legacy_workflows" });
  assertEquals(templatePlan(TEMPLATES, "loan"), { mode: "direct", template: TEMPLATES.loan, source: "setting" });
  assertEquals(templatePlan(JSON.stringify(TEMPLATES), "advance"), { mode: "direct", template: TEMPLATES.advance, source: "setting" });
  assertEquals(templatePlan({ loan: { templateId: "x", userId: "u_9" } }, "loan"), { mode: "direct", template: { templateId: "x", userId: "u_9" }, source: "setting" });
  // the default id re-stated without a name still gets its name (reuse looks copies up by it)
  assertEquals(templatePlan({ advance: { templateId: "6b340b7c0481b21aa7d15f57" } }, "advance"), { mode: "direct", template: { templateId: "6b340b7c0481b21aa7d15f57", name: "MCA V3" }, source: "setting" });
  for (const v of ["{not json", [], 5, true, { mode: "workflows" }, { mode: "legacy" }, { loan: {} }, { loan: { templateId: "  " } }, { loan: "tpl_loan" }, { loan: [] }]) {
    assertEquals(templatePlan(v, "loan").mode, "unreadable", JSON.stringify(v));
  }
});

Deno.test("templateNameRe: finds this template's copies and nobody else's", () => {
  const re = templateNameRe("MCA V3");
  for (const yes of ["MCA V3", "MCA V3 - Avery Example", "  mca  v3 Application", "MCA V3_copy"]) assert(re.test(yes), yes);
  for (const no of ["MCA V2 Application", "MCA V30", "MCA V3b", "Loan V2", "Old MCA V3"]) assert(!re.test(no), no);
  assert(templateNameRe("A+B (new)").test("a+b (new) - x"), "a name with regex characters is taken literally");
});

Deno.test("finish: a template setting that cannot be read, or cannot be understood, is a refusal — never a silent choice of document", async () => {
  const cases: Array<[string, ReturnType<typeof stubDb>]> = [
    ["read error", stubDb(open(), { fail: { "platform_settings:select": "permission denied" } })],
    ["not JSON", stubDb(open({ platform_settings: [{ key: "application_templates", value: "{not json" }] }))],
    ["unknown mode", stubDb(open({ platform_settings: [{ key: "application_templates", value: { mode: "workflows" } }] }))],
    ["entry without an id", stubDb(open({ platform_settings: [{ key: "application_templates", value: { advance: { name: "MCA V3" } } }] }))],
  ];
  for (const [name, db] of cases) {
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.status, 503, name);
      assertEquals(en.log.length, 0, name);
      assertEquals(net.calls.length, 0, name);
      assertEquals(db.tables.application_links[0].completed_at, null, name);
    } finally { net.restore(); }
  }
});

Deno.test("finish: reuses a live unsigned copy made from the same answers instead of minting another", async () => {
  for (const mode of ["default", "setting", "legacy"] as const) {
    const app = fullApp();
    const { hash } = await documentFieldsFor(app, "advance");
    const db = stubDb((mode === "default" ? open : mode === "setting" ? withTemplates : legacy)({ mca_applications: [app] }));
    const net = stubFetch(GHL_OK);
    const asked: RegExp[] = [];
    const en = engine({
      findLiveCopy: ((_c: unknown, _d: unknown, o: { templateRe: RegExp }) => {
        asked.push(o.templateRe);
        return Promise.resolve({
          copy: { documentId: "doc_old", name: "the copy - Avery Example", status: "sent", createdAt: null, contactId: "ct_1", signingUrl: null, fieldsHash: hash },
          reason: "found",
        });
      }) as unknown as FinishEngine["findLiveCopy"],
    });
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true, mode);
      assertEquals(r.body.delivery, "resent_existing", mode);
      assertEquals(r.body.signingUrl, "https://link.vibereach.io/documents/v1/ref_old?locale=en-US", mode);
      assertEquals(r.body.emailed, true, mode);
      assertEquals(en.did("resend").length, 1, mode);
      assertEquals((en.did("resend")[0] as { doc: Row; medium: string }).doc.documentId, "doc_old");
      assertEquals((en.did("resend")[0] as { doc: Row; medium: string }).medium, "email");
      assertEquals(en.did("enroll").length, 0, "minted a second document");
      assertEquals(en.did("recordMint").length, 0);
      assert(!net.calls.some((c) => c.path === "/proposals/templates/send"), "minted a second document");
      assertEquals(db.tables.application_links[0].document_id, "doc_old");
      // it looked for a copy of THIS template, not of another one
      const name = mode === "default" ? "MCA V3 - x" : mode === "setting" ? "Universal Application (Advance) - x" : "MCA V2 Application";
      assertEquals(asked.length, 1);
      assert(asked[0].test(name), `${mode}: looked for ${asked[0]}`);
      assert(!asked[0].test(mode === "legacy" ? "MCA V3 - x" : "MCA V2 Application"), `${mode}: would reuse another template's copy`);
    } finally { net.restore(); }
  }
});

Deno.test("finish: a live copy made from DIFFERENT answers (or with no fingerprint) is not reused", async () => {
  for (const mode of ["default", "legacy"] as const) {
    for (const fieldsHash of ["some-other-hash", null]) {
      const db = stubDb((mode === "default" ? open : legacy)());
      const net = stubFetch(GHL_OK);
      const en = engine({
        findLiveCopy: (() => Promise.resolve({
          copy: { documentId: "doc_old", name: "MCA V3", status: "sent", createdAt: null, contactId: "ct_1", signingUrl: null, fieldsHash },
          reason: "found",
        })) as unknown as FinishEngine["findLiveCopy"],
      });
      try {
        const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
        assertEquals(r.body.ok, true);
        assertEquals(r.body.delivery, "minted");
        assertEquals(en.did("resend").length, 0);
        assertEquals(en.did("enroll").length, mode === "legacy" ? 1 : 0);
        assertEquals(net.calls.filter((c) => c.path === "/proposals/templates/send").length, mode === "legacy" ? 0 : 1);
      } finally { net.restore(); }
    }
  }
});

Deno.test("finish: stamps completion, logs it, pushes the fields — and bank stand-ins go on the document only", async () => {
  const db = stubDb(open());
  const net = stubFetch(GHL_OK);
  const en = engine();
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.verification, "confirmed");
    const link = db.tables.application_links[0];
    assertEquals(link.completed_at, NOW.toISOString());
    assertEquals(link.document_id, "doc_new");
    // kept, so the page can offer "Sign my application" again when they come back
    assertEquals(link.signing_url, r.body.signingUrl);
    assert(String(link.signing_url).startsWith("https://link.vibereach.io/documents/v1/"));
    const app = db.tables.mca_applications[0];
    assertEquals(app.merchant_completed_at, NOW.toISOString());

    // our record: no stand-in, no XXXX, nothing copied into it
    assertEquals(app.bank_name ?? null, null);
    assertEquals(app.bank_routing_number ?? null, null);
    assertEquals(app.bank_account_number ?? null, null);
    assert(!JSON.stringify(app).includes(BANK_STAND_IN));
    assert(!/XXXX/.test(JSON.stringify(app)));

    // the document: the stand-in, on all three bank lines
    const fields = en.did("fields")[0] as Array<{ id: string; value: unknown }>;
    const valueOf = (id: string) => fields.find((f) => f.id === id)?.value;
    assertEquals(valueOf(F.bank_name), BANK_STAND_IN);
    assertEquals(valueOf(F.bank_routing), BANK_STAND_IN);
    assertEquals(valueOf(F.bank_account), BANK_STAND_IN);
    assertEquals(valueOf(F.bank_holder), BANK_STAND_IN, "the account holder line names a person while the account is 'provided before funding'");
    // what was pushed is exactly what the engine was handed — and no SSN is in it
    const put = net.calls.find((c) => c.method === "PUT" && c.path === "/contacts/ct_1")!;
    assertEquals((put.body?.customFields as Row[]).length, fields.length);
    assert(!JSON.stringify(put.body).includes(F.ssn), "the SSN field was pushed to GoHighLevel");
    assert(!JSON.stringify(net.calls).includes(SENSITIVE.ssn) && !JSON.stringify(net.calls).replace(/\D/g, "").includes(SENSITIVE.ssnDigits), "the SSN went to GoHighLevel");
    assertEquals(net.calls.filter((c) => c.method === "PUT" && c.path === "/contacts/ct_1").length, 1);

    const log = db.tables.activity_log[0];
    assertEquals(log.entity_type, "deal");
    assertEquals(log.interaction_type, "note");
    assertEquals(log.subject, "application:completed-by-merchant");
    // the application is out for signature → the deal is at Application Sent (see the stage tests below)
    assertEquals(db.tables.deals[0].status, "application_sent");
    assertMatch(String(log.content), /The deal was moved to Application Sent\./);
    // the response carries nothing sensitive
    assert(!JSON.stringify(r.body).includes(SENSITIVE.ssnDigits) && !JSON.stringify(r.body).includes(SENSITIVE.ssn));
  } finally { net.restore(); }
});

Deno.test("document copy: real bank details are kept, missing ones stand in, the row is not mutated", () => {
  const withBank = fullApp("advance", {}, { withBank: true });
  assertEquals(rowForDocument(withBank).bank_account_number, SENSITIVE.account);
  const fields = fieldsForDocument(withBank, "advance");
  assertEquals(fields.find((f) => f.id === F.bank_account)?.value, SENSITIVE.account);
  assertEquals(fields.find((f) => f.id === F.bank_holder)?.value, "Avery Example", "a real account keeps its real holder");
  const noBank = fullApp("advance", { bank_name: "XXXX" });
  const doc = rowForDocument(noBank);
  assertEquals(doc.bank_routing_number, BANK_STAND_IN);
  assertEquals(doc.owner_ssn, SENSITIVE.ssn, "the document copy has no business rewriting the SSN");
  assertEquals(noBank.bank_routing_number ?? null, null);
  // no home-address-from-business-address copy
  const noHome = fullApp("advance", { owner_home_address: null });
  assertEquals(rowForDocument(noHome).owner_home_address, null);
});

Deno.test("the SSN never goes to GoHighLevel from this path — not the number, not the last four, not an N/A — for any state on file", () => {
  for (const lane of ["advance", "loan"] as const) {
    for (const ssn of [SENSITIVE.ssn, SENSITIVE.ssnDigits, "1234", "", null]) {
      const row = fullApp(lane === "loan" ? "term_loan" : "advance", { owner_ssn: ssn, additional_owners: [{ first: "Robin", last: "Sample", ssn: "900-66-4321" }] });
      const fields = fieldsForDocument(row, lane);
      assert(!fields.some((f) => f.id === F.ssn), `${lane}: the SSN field is in the set (${JSON.stringify(ssn)})`);
      const json = JSON.stringify(fields);
      assert(!json.includes("900-55") && !json.replace(/\D/g, "").includes(SENSITIVE.ssnDigits) && !json.includes("900-66") && !json.includes("XXX-XX"), `${lane}: an SSN is in the set`);
      // the shared builder still does what it always did (the legacy send and its golden are untouched)
      assert(buildFields(row, lane).some((f) => f.id === F.ssn), "the shared builder changed");
    }
  }
});

Deno.test("document lines: money reads $25,000 once, cents only when there are some; dates are MM/DD/YYYY; typed fields are left alone", () => {
  assertEquals(documentMoney(25000), "$25,000");
  assertEquals(documentMoney(25000, false), "25,000");
  assertEquals(documentMoney(1234.5), "$1,234.50");
  assertEquals(documentMoney(1234.005), "$1,234.01");
  assertEquals(documentMoney(999999.999), "$1,000,000");
  assertEquals(documentMoney(0), "$0");
  assertEquals(documentMoney(-5000), "-$5,000");
  assertEquals(documentDate("1980-04-09"), "04/09/1980");
  assertEquals(documentDate("2019-03-01T00:00:00+00:00"), "03/01/2019");
  for (const same of ["N/A", "", "March 2019", "04/09/1980", "19800409"]) assertEquals(documentDate(same), same);

  const row = fullApp("term_loan", {
    amount_requested: "25000.00", monthly_revenue: 41250.5, average_monthly_deposits: 38000, annual_gross_revenue: "495000",
    net_income_annual: -12000, business_start_date: "2019-03-01", owner_dob: "1980-04-09",
    additional_owners: [{ first: "Robin", last: "Sample", dob: "1975-11-30" }],
  });
  const fields = fieldsForDocument(row, "loan");
  const v = (id: string) => fields.find((f) => f.id === id)?.value;
  // the template prints its own "$" before these two tags — so the tag carries the number only, and the page reads $25,000
  assertEquals(v(F.amount_requested_doc), "25,000");
  assertEquals(v(F.avg_monthly_revenue_doc), "41,250.50");
  // these lines are labelled "(USD)" with no symbol of their own
  assertEquals(v(F.avg_monthly_deposits_doc), "$38,000");
  assertEquals(v(F.annual_gross_revenue_doc), "$495,000");
  assertEquals(v(F.net_income_annual_doc), "-$12,000", "a net loss must not print as income");
  assertEquals(v(F.date_established_text), "03/01/2019");
  assertEquals(v(F.owner_dob), "04/09/1980");
  assertEquals(v(F.additional_owner_dob), "11/30/1975");
  // typed twins are GoHighLevel's own formats and are not touched
  assertEquals(v(F.business_established_date), "2019-03-01");
  assertEquals(v(F.funding_amount_requested), 25000);
  assertEquals(v(F.avg_monthly_revenue_num), 41250.5);
  // nothing answered stays "N/A", never "$NaN" or "$0"
  const bare = fieldsForDocument(fullApp("term_loan", { average_monthly_deposits: null, annual_gross_revenue: null, net_income_annual: null }), "loan");
  for (const id of [F.avg_monthly_deposits_doc, F.annual_gross_revenue_doc, F.net_income_annual_doc]) assertEquals(bare.find((f) => f.id === id)?.value, "N/A");
  // the shared builder's own output is unchanged
  assertEquals(buildFields(row, "loan").find((f) => f.id === F.amount_requested_doc)?.value, "25000.00");
});

Deno.test("a saved second owner prints on the document — every line of the block, none of them N/A", async () => {
  const owner2 = {
    first: "Robin", last: "Sample", title: "Chief Financial Officer", ownership_pct: 40, dob: "1975-11-30", ssn: "900-66-4321",
    email: "robin@example.com", cell: "(305) 555-0142", home_address: "22 Sample Street", home_city: "Miami", home_state: "FL", home_zip: "33101",
  };
  for (const [product, lane] of [["advance", "advance"], ["term_loan", "loan"]] as Array<[UProduct, "advance" | "loan"]>) {
    const fields = fieldsForDocument(fullApp(product, { additional_owners: [owner2] }), lane);
    const v = (id: string) => fields.find((f) => f.id === id)?.value;
    assertEquals(v(F.additional_owner_name), "Robin Sample");
    assertEquals(v(F.additional_owner_title), "Chief Financial Officer");
    assertEquals(v(F.additional_owner_ownership_pct_doc), "40%");
    assertEquals(v(F.additional_owner_dob), "11/30/1975");
    assertEquals(v(F.additional_owner_cell_phone), "(305) 555-0142");
    assertEquals(v(F.additional_owner_email), "robin@example.com");
    assertEquals(v(F.additional_owner_home_address), "22 Sample Street, Miami, FL 33101");
    // and with nobody saved, the block says N/A rather than printing raw {{tags}}
    const none = fieldsForDocument(fullApp(product), lane);
    assertEquals(none.find((f) => f.id === F.additional_owner_name)?.value, "N/A");
  }
  // what the merchant saves through the page lands where the document reads it
  const db = stubDb(open());
  await page(db, { token: TOKEN, action: "save", answers: { owner2_first_name: "Robin", owner2_last_name: "Sample", owner2_ownership_pct: "40", owner2_dob: "1975-11-30", owner2_phone: "(305) 555-0142" } });
  const after = fieldsForDocument(db.tables.mca_applications[0], "advance");
  assertEquals(after.find((f) => f.id === F.additional_owner_name)?.value, "Robin Sample");
  assertEquals(after.find((f) => f.id === F.additional_owner_ownership_pct_doc)?.value, "40%");
  assertEquals(after.find((f) => f.id === F.additional_owner_cell_phone)?.value, "(305) 555-0142");
  // the fingerprint follows the printed lines, so a changed second owner is a new document, not a reuse
  assert((await documentFieldsFor(db.tables.mca_applications[0], "advance")).hash !== (await documentFieldsFor(fullApp(), "advance")).hash);
});

// ── finish → stage ───────────────────────────────────────────────────────────
// The merchant finishing is what puts the application out for signature. A deal
// that started on the website is at New Lead when that happens.
const finishWithDeal = async (deal: Row, opts: StubOptions = {}) => {
  const db = stubDb(open({ deals: [dealRow(deal)] }), opts);
  const net = stubFetch(GHL_OK);
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, engine().e);
    return { r, db, deal: db.tables.deals[0], note: String(db.tables.activity_log[0]?.content ?? "") };
  } finally { net.restore(); }
};

Deno.test("finish → stage: a deal before Application Sent moves there, stamped with the moment the document went out and no sender", async () => {
  for (const status of ["new", "contacted", "qualifying"]) {
    const { r, deal, note } = await finishWithDeal({ status });
    assertEquals(r.body.ok, true, status);
    assertEquals(deal.status, "application_sent", status);
    assertEquals(deal.application_sent_at, NOW.toISOString(), status);
    assertEquals(deal.application_sent_by ?? null, null, `${status}: the merchant finished it — no member of staff is named`);
    assertMatch(note, /The deal was moved to Application Sent\./, status);
    // nothing about the stage is told to the public page
    assert(!/stage|application_sent/i.test(JSON.stringify(r.body)), status);
  }
});

Deno.test("finish → stage: an earlier send's stamp is kept; a deal at or past Application Sent is not moved, back or forward", async () => {
  const EARLIER = "2026-12-20T15:00:00.000Z";
  const kept = await finishWithDeal({ status: "qualifying", application_sent_at: EARLIER });
  assertEquals([kept.deal.status, kept.deal.application_sent_at], ["application_sent", EARLIER]);
  for (const status of ["application_sent", "docs_collected", "bank_statements", "submitted_to_funder"]) {
    const { r, deal, db, note } = await finishWithDeal({ status, application_sent_at: EARLIER });
    assertEquals(r.body.ok, true, status);
    assertEquals([deal.status, deal.application_sent_at], [status, EARLIER], status);
    assertEquals(db.writes.filter((w) => w.table === "deals" && w.matched > 0).length, 0, `${status}: the deal row was written`);
    assert(!/moved to Application Sent/.test(note), status);
  }
});

Deno.test("finish → stage: a parked, closed or debt-relief deal is never moved", async () => {
  for (const d of [{ status: "nurture" }, { status: "dead" }, { status: "declined" }, { status: "funded" }, { status: "new_distressed", deal_type: "vcf" }, { status: "new", deal_type: "vcf" }] as Row[]) {
    const { r, deal, db } = await finishWithDeal(d);
    assertEquals(r.body.ok, true, JSON.stringify(d));
    assertEquals(deal.status, d.status, JSON.stringify(d));
    assertEquals(deal.application_sent_at ?? null, null, JSON.stringify(d));
    assertEquals(db.writes.filter((w) => w.table === "deals" && w.matched > 0).length, 0, JSON.stringify(d));
  }
});

Deno.test("finish → stage: a stage write that fails does not undo the finish — the deal's timeline says to move it by hand", async () => {
  const { r, deal, db, note } = await finishWithDeal({ status: "new" }, { fail: { "deals:update": "deadlock detected" } });
  assertEquals(r.body.ok, true);
  assertEquals(db.tables.application_links[0].completed_at, NOW.toISOString());
  assertEquals(deal.status, "new");
  assertMatch(note, /could NOT be moved to Application Sent \(deadlock detected\) — move it by hand/);
  assert(!/was moved to Application Sent/.test(note));
});

Deno.test("finish: a second finish finds the link claimed and creates nothing", async () => {
  const db = stubDb(open());
  const net = stubFetch(GHL_OK);
  const en = engine();
  try {
    assertEquals((await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e)).body.ok, true);
    const before = en.log.length;
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "completed");
    assertEquals(en.log.length, before);
  } finally { net.restore(); }
});

Deno.test("finish: a failed hand-off releases the link so the merchant can try again, and stamps nothing", async () => {
  const REFUSED: Parameters<typeof stubFetch>[0] = [GHL_OK[0], GHL_OK[1], [/^POST \/proposals\/templates\/send$/, () => ({ status: 404, body: { message: "template not found" } })]];
  const NOT_SUCCESS: Parameters<typeof stubFetch>[0] = [GHL_OK[0], GHL_OK[1], [/^POST \/proposals\/templates\/send$/, () => ({ status: 200, body: { success: false } })]];
  const cases: Array<[string, typeof open, Engine, Parameters<typeof stubFetch>[0]]> = [
    ["template send refused", open, {}, REFUSED],
    ["template send answered success:false", open, {}, NOT_SUCCESS],
    ["bank link not confirmed", open, { requireBankLink: (() => Promise.resolve({ ok: false, error: "no link" })) as unknown as FinishEngine["requireBankLink"] }, GHL_OK],
    ["field push refused", open, {}, [GHL_OK[0], [/^PUT \/contacts\/ct_1$/, () => ({ status: 422, body: { message: "bad field" } })]]],
    ["enrolment refused", legacy, { enrollWithRetry: (() => Promise.resolve({ ok: false, status: 400 })) as unknown as FinishEngine["enrollWithRetry"] }, GHL_OK],
    ["wrong document created", legacy, { verifyDocumentSent: (() => Promise.resolve({ verification: "wrong_template", template: "04C MCA PARTIAL", signingUrl: null, documentId: "doc_wrong" })) as unknown as FinishEngine["verifyDocumentSent"] }, GHL_OK],
  ];
  for (const [name, book, over, routes] of cases) {
    const db = stubDb(book());
    const net = stubFetch(routes);
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, engine(over).e);
      assertEquals(r.body.ok, false, name);
      assertEquals(db.tables.application_links[0].completed_at, null, `${name}: link left claimed`);
      assertEquals(db.tables.application_links[0].document_id, null, name);
      assertEquals(db.tables.mca_applications[0].merchant_completed_at ?? null, null, name);
      if (name === "wrong document created") {
        assertEquals(r.body.reason, "wrong_document");
        assertEquals(db.tables.activity_log[0].subject, "application:wrong-template-sent");
      }
    } finally { net.restore(); }
  }
});

Deno.test("finish: an unconfirmed document is reported as unconfirmed, not as sent-and-verified", async () => {
  // legacy engine: the read-back did not find it
  let db = stubDb(legacy());
  let net = stubFetch(GHL_OK);
  let en = engine({ verifyDocumentSent: (() => Promise.resolve({ verification: "unconfirmed", template: null, signingUrl: null, documentId: null })) as unknown as FinishEngine["verifyDocumentSent"] });
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.verification, "unconfirmed");
    assertEquals(r.body.signingUrl, null);
    assertEquals(r.body.emailed, true);
    assertEquals(en.did("recordMint").length, 0);
    assertMatch(String(db.tables.activity_log[0].content), /NOT YET CONFIRMED/);
  } finally { net.restore(); }

  // direct send: accepted, but the answer names no document — no link to show, and we do not claim one
  db = stubDb(open());
  net = stubFetch([GHL_OK[0], GHL_OK[1], [/^POST \/proposals\/templates\/send$/, () => ({ status: 201, body: { success: true, links: [] } })]]);
  en = engine();
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.signingUrl, null);
    assertEquals(r.body.verification, "unconfirmed");
    assertEquals(en.did("recordMint").length, 0);
    assertEquals(db.tables.application_links[0].document_id, null);
    assertEquals(db.tables.application_links[0].completed_at, NOW.toISOString(), "the claim is kept: releasing it would mint a second document");
    assertMatch(String(db.tables.activity_log[0].content), /NOT YET CONFIRMED/);
  } finally { net.restore(); }
});

Deno.test("finish: of two links in the answer, the merchant's own (the recipient contact's) is the one handed to the page", async () => {
  const db = stubDb(open());
  const net = stubFetch([GHL_OK[0], GHL_OK[1], [/^POST \/proposals\/templates\/send$/, () => ({ status: 201, body: { success: true, links: [
    { referenceId: "ref_staff", documentId: "doc_new", entityName: "users", recipientCategory: "sender" },
    { referenceId: "ref_merchant", documentId: "doc_new", entityName: "contacts", recipientCategory: "recipient" },
  ] } })]]);
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, engine().e);
    assertEquals(r.body.signingUrl, "https://link.vibereach.io/documents/v1/ref_merchant?locale=en-US");
  } finally { net.restore(); }
});

Deno.test("finish: a Do Not Contact merchant gets no document", async () => {
  const db = stubDb(open({ customers: [customerRow({ do_not_contact: true })] }));
  const net = stubFetch(GHL_OK);
  const en = engine();
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, false);
    assertEquals(net.calls.length, 0);
    assertEquals(en.log.length, 0);
    assertEquals(db.writes.length, 0);
    assert(!/do not contact/i.test(JSON.stringify(r.body)), "told the link holder about the flag");
  } finally { net.restore(); }
});

// ── start ────────────────────────────────────────────────────────────────────
const START = {
  action: "start", product: "term_loan", amount_requested: 75000, monthly_revenue: "$42,000", time_in_business_months: 36,
  credit_score_self_reported: 690, business_legal_name: "Larkspur Test Plumbing LLC",
  owner_first_name: "Jordan", owner_last_name: "Sample", owner_phone: "(305) 555-0150", owner_email: "Jordan@Example.com",
  campaign: "spring-test", consent: true,
};
const GHL_START: Parameters<typeof stubFetch>[0] = [
  [/^POST \/contacts\/upsert/, () => ({ body: { contact: { id: "ct_new" }, new: true } })],
  [/^GET \/opportunities\/pipelines/, () => ({ body: { pipelines: [{ id: "bG9ZEh4eP9x60E1CyaMx", name: "MCA", stages: [{ id: "st_new", name: "New Lead" }] }] } })],
  [/^POST \/opportunities\/$/, () => ({ body: { opportunity: { id: "opp_new" } } })],
];
const emptyBook = () => seed({ customers: [], deals: [], mca_applications: [] });

Deno.test("start: creates the merchant, the deal, a confirmed application and a link — and with the email switch missing, emails nothing", async () => {
  const db = stubDb(emptyBook());
  const net = stubFetch(GHL_START);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body.ok, true, JSON.stringify(r.body));
    const link = db.tables.application_links[0];
    assertEquals(await verifyToken(SECRET, String(r.body.url).split("/application/")[1]), link.id);
    assertEquals(link.sent_at ?? null, null);
    assertEquals(link.sent_to_email ?? null, null);

    const app = db.tables.mca_applications[0];
    assertEquals(app.product_requested, "term_loan");
    assertEquals(app.product_confirmed_at, NOW.toISOString());
    assertEquals(app.amount_requested, 75000);
    assertEquals(app.monthly_revenue, 42000);
    assertEquals(app.time_in_business_months, 36);
    assertEquals(app.credit_score_self_reported, 690);
    assertEquals(app.owner_email, "jordan@example.com");

    const deal = db.tables.deals[0];
    assertEquals(deal.deal_type, "term_loan");
    assertEquals(deal.status, "new");
    assertEquals(deal.lead_source, "mca_web");
    assertEquals(deal.lead_source_detail, "spring-test");
    assertEquals(deal.products_interested, ["term_loan"]);
    assertEquals(deal.ghl_opportunity_id, "opp_new");
    assertEquals(db.tables.customers[0].ghl_contact_id, "ct_new");

    assert(!net.calls.some((c) => c.path.startsWith("/conversations") || c.path.startsWith("/proposals") || /workflow/.test(c.path)),
      "start sent a message or a document");
    const rate = db.rpcs.find((x) => x.name === "intake_rate_check")!;
    assertEquals(rate.args, { p_fn: "application-page:start", p_ip: "203.0.113.7", p_email: "jordan@example.com", p_phone: "3055550150" });
  } finally { net.restore(); }
});

Deno.test("start: the stored product and deal type follow the product chosen", async () => {
  for (const [product, stored, dealType] of [["advance", "mca", "mca"], ["sba", "sba_loan", "sba"], ["equipment", "equipment_financing", "equipment_financing"], ["line_of_credit", "line_of_credit", "line_of_credit"]]) {
    const db = stubDb(emptyBook());
    const net = stubFetch(GHL_START);
    try {
      const r = await page(db, { ...START, product } as Row);
      assertEquals(r.body.ok, true);
      assertEquals(db.tables.mca_applications[0].product_requested, stored);
      assertEquals(db.tables.deals[0].deal_type, dealType);
      assertEquals(db.tables.deals[0].products_interested, [stored]);
    } finally { net.restore(); }
  }
});

Deno.test("start: a filled honeypot looks like success and creates nothing", async () => {
  const db = stubDb(emptyBook());
  const net = stubFetch(GHL_START);
  try {
    const r = await page(db, { ...START, company_url: "http://spam.example" } as Row);
    assertEquals(r.body, { ok: true, url: null });
    assertEquals(db.writes.length + db.reads.length + db.rpcs.length + net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("start: months in business is optional — left out or blank it stays null (never 0); given, it is still checked", async () => {
  for (const blank of [undefined, null, "", "   "]) {
    const db = stubDb(emptyBook());
    const net = stubFetch(GHL_START);
    try {
      const body: Row = { ...START, time_in_business_months: blank };
      if (blank === undefined) delete body.time_in_business_months;
      const r = await page(db, body);
      assertEquals(r.body.ok, true, `${JSON.stringify(blank)}: ${JSON.stringify(r.body)}`);
      assertEquals(typeof r.body.url, "string");
      assertEquals(db.tables.mca_applications.length, 1);
      assertEquals(db.tables.mca_applications[0].time_in_business_months ?? null, null, "a blank became a number");
    } finally { net.restore(); }
  }
  for (const bad of [3.5, -1, "soon", 5000, true, {}]) {
    const db = stubDb(emptyBook());
    const net = stubFetch(GHL_START);
    try {
      const r = await page(db, { ...START, time_in_business_months: bad } as Row);
      assertEquals([r.body.ok, r.body.reason, r.body.invalid], [false, "invalid", ["time_in_business_months"]], JSON.stringify(bad));
      assertEquals(db.writes.length, 0);
    } finally { net.restore(); }
  }
  const db = stubDb(emptyBook());
  const net = stubFetch(GHL_START);
  try {
    await page(db, { ...START, time_in_business_months: "0" });
    assertEquals(db.tables.mca_applications[0].time_in_business_months, 0, "a real zero is an answer and is kept");
  } finally { net.restore(); }
});

Deno.test("start: strict validation — each bad field is named and nothing is created", async () => {
  const bad: Array<[Row, string]> = [
    [{ product: "mca" }, "product"], [{ product: "asset_backed" }, "product"],
    [{ amount_requested: 0 }, "amount_requested"], [{ amount_requested: "lots" }, "amount_requested"],
    [{ monthly_revenue: -5 }, "monthly_revenue"], [{ time_in_business_months: 3.5 }, "time_in_business_months"],
    [{ credit_score_self_reported: 900 }, "credit_score_self_reported"],
    [{ business_legal_name: "" }, "business_legal_name"], [{ business_legal_name: "<script>" }, "business_legal_name"],
    [{ owner_first_name: " " }, "owner_first_name"], [{ owner_last_name: undefined }, "owner_last_name"],
    [{ owner_phone: "555-0150" }, "owner_phone"], [{ owner_email: "jordan@" }, "owner_email"],
    [{ consent: false }, "consent"], [{ consent: "true" }, "consent"], [{ consent: undefined }, "consent"],
  ];
  for (const [patch, field] of bad) {
    const db = stubDb(emptyBook());
    const net = stubFetch(GHL_START);
    try {
      const r = await page(db, { ...START, ...patch } as Row);
      assertEquals(r.body.ok, false, field);
      assertEquals(r.body.reason, "invalid");
      assertEquals(r.body.invalid, [field]);
      assertEquals(db.writes.length + db.rpcs.length + net.calls.length, 0, `${field}: something happened`);
    } finally { net.restore(); }
  }
});

Deno.test("start: never hands out a link into an application that already exists", async () => {
  const db = stubDb(seed({ customers: [customerRow({ email: "jordan@example.com" })] }));
  const net = stubFetch(GHL_START);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body, { ok: true, url: null, existing: true });
    assertEquals(db.tables.application_links.length, 0);
    assertEquals(db.tables.mca_applications.length, 1);
    assertEquals(db.tables.deals.length, 1);
    assertEquals(db.tables.activity_log[0].subject, "application:restart-requested");
    assertEquals(db.tables.activity_log[0].interaction_type, "note");
    assertEquals(net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("start: a Do Not Contact merchant gets nothing, and is not told why", async () => {
  const db = stubDb(seed({ customers: [customerRow({ email: "jordan@example.com", do_not_contact: true })], deals: [], mca_applications: [] }));
  const net = stubFetch(GHL_START);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body, { ok: true, url: null, existing: true });
    assertEquals(db.writes.length, 0);
    assertEquals(net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("start: an existing merchant with an open deal and no application reuses that deal", async () => {
  const db = stubDb(seed({ customers: [customerRow({ email: "jordan@example.com" })], mca_applications: [] }));
  const net = stubFetch(GHL_START);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body.ok, true);
    assert(typeof r.body.url === "string");
    assertEquals(db.tables.deals.length, 1);
    assertEquals(db.tables.customers.length, 1);
    assertEquals(db.tables.mca_applications[0].deal_id, IDS.deal);
    // the deal already has its GoHighLevel contact: no second contact, no second opportunity —
    // the one call is the provenance tag on the contact they already are
    assertEquals(net.calls.map((c) => `${c.method} ${c.path}`), ["POST /contacts/ct_1/tags"]);
    assertEquals(net.calls[0].body, { tags: ["src-start-form", "cmp-spring-test"] });
    assertEquals(r.body.emailed, false);
  } finally { net.restore(); }
});

Deno.test("start: a GoHighLevel failure does not stop the merchant — the application still opens", async () => {
  const db = stubDb(emptyBook());
  const net = stubFetch([[/^POST \/contacts\/upsert/, () => ({ status: 400, body: { message: "nope" } })]]);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body.ok, true);
    assert(typeof r.body.url === "string");
    assertEquals(db.tables.deals[0].ghl_contact_id ?? null, null);
  } finally { net.restore(); }
});

// ── After finish: where the merchant is (read, never assumed) ────────────────
const SIGN_URL = "https://link.vibereach.io/documents/v1/ref_kept?locale=en-US";
const BANK_TOKEN = "abcdefabcdefabcdefabcdefabcdefabcdef";
const finished = (over: Partial<Record<string, Row[]>> = {}, linkPatch: Row = {}) => open({
  application_links: [linkRow({ completed_at: "2026-12-29T13:00:00Z", document_id: "doc_app", signing_url: SIGN_URL, signed_checked_at: null, ...linkPatch })],
  ghl_doc_completions: [], customer_documents: [],
  merchant_bank_link_tokens: [{ token: BANK_TOKEN, customer_id: IDS.customer, deal_id: IDS.deal, expires_at: "2099-01-01T00:00:00Z" }],
  ...over,
});
const SIGNED_ROW = { document_id: "doc_app", customer_id: IDS.customer, doc_name: "MCA V3", signed_at: "2026-12-29T14:00:00.000Z", completed_seen_at: "2026-12-29T14:20:00.000Z" };
const progress = (b: Row) => [b.stage ?? null, b.signingUrl ?? null, b.signedAt ?? null, b.statementsUrl ?? null];

Deno.test("load after finish: handing them the document is NOT a signature — no signed record means awaiting_signature, with the kept signing link", async () => {
  const db = stubDb(finished());
  const net = stubFetch();
  try {
    const r = await page(db, { token: TOKEN, action: "load" });
    assertEquals([r.body.ok, r.body.state], [true, "completed"]);
    assertEquals(progress(r.body), ["awaiting_signature", SIGN_URL, null, null]);
    assertEquals(r.body.view, null);
    assertEquals(net.calls.length, 0, "load called GoHighLevel");
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

Deno.test("load after finish: signed is our signed-document record; statements received is a statement on file", async () => {
  const bankUrl = `https://my.mfunding.net/connect-bank/${BANK_TOKEN}`;
  {
    const r = await page(stubDb(finished({ ghl_doc_completions: [SIGNED_ROW] })), { token: TOKEN, action: "load" });
    assertEquals(progress(r.body), ["signed_need_statements", null, "2026-12-29T14:00:00.000Z", bankUrl]);
  }
  { // signed_at missing on the record: when we saw it is the time we have
    const r = await page(stubDb(finished({ ghl_doc_completions: [{ ...SIGNED_ROW, signed_at: null }] })), { token: TOKEN, action: "load" });
    assertEquals([r.body.stage, r.body.signedAt], ["signed_need_statements", "2026-12-29T14:20:00.000Z"]);
  }
  {
    const r = await page(stubDb(finished({ ghl_doc_completions: [SIGNED_ROW], customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "pending" }] })), { token: TOKEN, action: "load" });
    assertEquals(progress(r.body), ["statements_received", null, "2026-12-29T14:00:00.000Z", bankUrl]);
  }
  { // a rejected statement is not a statement on file; another merchant's is not theirs
    const r = await page(stubDb(finished({ ghl_doc_completions: [SIGNED_ROW], customer_documents: [
      { id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "rejected" },
      { id: "d2", customer_id: "someone-else", document_type: "bank_statement", status: "pending" },
      { id: "d3", customer_id: IDS.customer, document_type: "photo_id", status: "pending" },
    ] })), { token: TOKEN, action: "load" });
    assertEquals(r.body.stage, "signed_need_statements");
  }
  { // statements on file but NOT signed: still awaiting the signature
    const r = await page(stubDb(finished({ customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "pending" }] })), { token: TOKEN, action: "load" });
    assertEquals(r.body.stage, "awaiting_signature");
  }
  { // no bank link on file: the stage is still said, and no link is invented (load mints nothing)
    const db = stubDb(finished({ ghl_doc_completions: [SIGNED_ROW], merchant_bank_link_tokens: [] }));
    const r = await page(db, { token: TOKEN, action: "load" });
    assertEquals(progress(r.body), ["signed_need_statements", null, "2026-12-29T14:00:00.000Z", null]);
    assertEquals(db.writes.length, 0);
  }
});

Deno.test("load after finish: what cannot be read is not guessed — no stage, no signing link", async () => {
  { // the signature record unreadable: neither 'sign' nor 'signed'
    const r = await page(stubDb(finished({ ghl_doc_completions: [SIGNED_ROW] }), { fail: { "ghl_doc_completions:select": "timeout" } }), { token: TOKEN, action: "load" });
    assertEquals([r.body.ok, r.body.state], [true, "completed"]);
    assertEquals(progress(r.body), [null, null, null, null]);
  }
  { // signed, but the document list unreadable: signed is said, the statements stage is not
    const r = await page(stubDb(finished({ ghl_doc_completions: [SIGNED_ROW] }), { fail: { "customer_documents:select": "timeout" } }), { token: TOKEN, action: "load" });
    assertEquals([r.body.stage ?? null, r.body.signedAt], [null, "2026-12-29T14:00:00.000Z"]);
  }
  { // finished with no document on record: nothing to sign that we can point at
    const r = await page(stubDb(finished({}, { document_id: null, signing_url: null })), { token: TOKEN, action: "load" });
    assertEquals(progress(r.body), [null, null, null, null]);
  }
  { // an open link is still being answered
    const r = await page(stubDb(open()), { token: TOKEN, action: "load" });
    assertEquals([r.body.stage, r.body.signingUrl ?? null, r.body.signedAt ?? null], ["answering", null, null]);
  }
});

// checkSigned — the page asks when the visitor comes back to the tab.
function signatures(docs: Row[] | { error: string }) {
  const seen = { crawls: 0, recorded: [] as Row[][] };
  return {
    seen,
    reader: (db: ReturnType<typeof stubDb>) => ({
      crawl: (_cfg: unknown, opts: { maxPages: number }) => {
        seen.crawls++;
        assertEquals(opts.maxPages, 1, "checkSigned read more than one page of GoHighLevel");
        return Promise.resolve(Array.isArray(docs)
          ? { docs, reportedTotal: docs.length, ghlCalls: 1, complete: false, error: null, dailyRemaining: 1000 }
          : { docs: [], reportedTotal: null, ghlCalls: 1, complete: false, error: docs.error, dailyRemaining: null });
      },
      // Stands in for recordCompletions: the same table the sweep writes.
      record: (_db: unknown, completions: Row[], opts: { via: string }) => {
        seen.recorded.push(completions);
        assertEquals(opts.via, "application-page:checkSigned");
        for (const c of completions) db.tables.ghl_doc_completions.push({ document_id: c.documentId, customer_id: IDS.customer, doc_name: c.docName, signed_at: c.signedAt, completed_seen_at: NOW.toISOString() });
        return Promise.resolve({ recorded: completions.length, error: null });
      },
    }),
  };
}
const GHL_DOC = (id: string, hasCompleted: boolean) => ({ _id: id, name: "MCA V3 - Juniper Test Bakery LLC", status: hasCompleted ? "completed" : "viewed", recipients: [{ id: "ct_1", entityName: "contacts", email: "avery@example.com", hasCompleted, signedDate: hasCompleted ? "2026-12-29T14:58:00.000Z" : undefined }] });
// deno-lint-ignore no-explicit-any
const check = (db: ReturnType<typeof stubDb>, sig: ReturnType<typeof signatures>, at: Date = NOW) => handleApplicationPage({ db, secret: SECRET, now: () => at, getCfg, signatures: sig.reader(db) as any }, { body: { token: TOKEN, action: "checkSigned" }, ip: "203.0.113.7" });

Deno.test("checkSigned: one GoHighLevel read finds the signature, records THIS document through the sweep's own recorder, and the stage moves", async () => {
  const db = stubDb(finished());
  const sig = signatures([GHL_DOC("doc_other", true), GHL_DOC("doc_app", true)]);
  const r = await check(db, sig);
  assertEquals([r.body.ok, r.body.checked], [true, true], JSON.stringify(r.body));
  assertEquals(sig.seen.crawls, 1);
  assertEquals(sig.seen.recorded.length, 1);
  assertEquals(sig.seen.recorded[0].map((c) => [c.documentId, c.contactId, c.signedAt]), [["doc_app", "ct_1", "2026-12-29T14:58:00.000Z"]]);
  assertEquals([r.body.stage, r.body.signedAt, r.body.signingUrl ?? null], ["signed_need_statements", "2026-12-29T14:58:00.000Z", null]);
  assertEquals(db.tables.application_links[0].signed_checked_at, NOW.toISOString());

  // already signed on our record: the next check costs GoHighLevel nothing
  const again = await check(db, sig, new Date(NOW.getTime() + 5 * 60_000));
  assertEquals([again.body.stage, again.body.checked], ["signed_need_statements", false]);
  assertEquals(sig.seen.crawls, 1);
});

Deno.test("checkSigned: not signed yet stays awaiting_signature, and GoHighLevel is asked at most once a minute per link", async () => {
  const db = stubDb(finished());
  const sig = signatures([GHL_DOC("doc_other", true)]); // theirs is not among the completed
  const first = await check(db, sig);
  assertEquals([first.body.stage, first.body.checked, first.body.signingUrl], ["awaiting_signature", true, SIGN_URL]);
  assertEquals(sig.seen.recorded.length, 0);
  for (const seconds of [1, 30, 59]) {
    const r = await check(db, sig, new Date(NOW.getTime() + seconds * 1000));
    assertEquals([r.body.ok, r.body.stage, r.body.checked], [true, "awaiting_signature", false], `${seconds}s`);
    assert(Number(r.body.retryAfterSeconds) > 0 && Number(r.body.retryAfterSeconds) <= 60);
  }
  assertEquals(sig.seen.crawls, 1, "GoHighLevel was read again inside the minute");
  await check(db, sig, new Date(NOW.getTime() + 61_000));
  assertEquals(sig.seen.crawls, 2);
});

Deno.test("checkSigned: an unreadable GoHighLevel is not 'unsigned' news and records nothing; an unsigned recipient is not a signature", async () => {
  {
    const db = stubDb(finished());
    const sig = signatures({ error: "documents page 0 failed (500)" });
    const r = await check(db, sig);
    assertEquals([r.body.ok, r.body.checked, r.body.stage], [true, false, "awaiting_signature"]);
    assertEquals(sig.seen.recorded.length, 0);
  }
  {
    const db = stubDb(finished());
    const sig = signatures([GHL_DOC("doc_app", false)]);
    const r = await check(db, sig);
    assertEquals([r.body.stage, r.body.signedAt ?? null], ["awaiting_signature", null]);
    assertEquals(sig.seen.recorded.length, 0);
  }
});

Deno.test("checkSigned: nothing to check means no GoHighLevel read — an open link, a link with no document, a bad token", async () => {
  for (const [name, tables] of [
    ["open link", open()],
    ["no document", finished({}, { document_id: null, signing_url: null })],
  ] as Array<[string, Record<string, Row[]>]>) {
    const db = stubDb(tables);
    const sig = signatures([GHL_DOC("doc_app", true)]);
    const r = await check(db, sig);
    assertEquals([r.body.ok, r.body.checked], [true, false], name);
    assertEquals(sig.seen.crawls, 0, name);
  }
  const db = stubDb(finished());
  const sig = signatures([GHL_DOC("doc_app", true)]);
  const r = await handleApplicationPage({ db, secret: SECRET, now, getCfg, signatures: sig.reader(db) as never }, { body: { token: "nope", action: "checkSigned" }, ip: "203.0.113.7" });
  assertEquals(r.body.reason, "invalid_link");
  assertEquals(sig.seen.crawls + db.reads.length, 0);
});

// ── statementsLink: signed from the email, so the browser holds no link ──────
const BANK = "b".repeat(64);
const SIGNER = "avery@example.com";
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const signedRow = (over: Row = {}): Row => ({ document_id: "doc_app", customer_id: IDS.customer, recipient_email: SIGNER, doc_name: "MCA V3", signed_at: ago(1), ...over });
const bankRow = (): Row => ({ token: BANK, customer_id: IDS.customer, deal_id: IDS.deal, expires_at: new Date(NOW.getTime() + 60 * 86_400_000).toISOString() });
const wantLink = (db: ReturnType<typeof stubDb>, sig: ReturnType<typeof signatures>, email = SIGNER) => {
  const minted: Row[] = [];
  // deno-lint-ignore no-explicit-any
  const ensureLink: any = (_db: unknown, o: Row) => { minted.push(o); return Promise.resolve({ ok: true, url: `https://my.mfunding.net/connect-bank/${BANK}` }); };
  // deno-lint-ignore no-explicit-any
  return handleApplicationPage({ db, secret: SECRET, now, getCfg, ensureLink, signatures: sig.reader(db) as any }, { body: { action: "statementsLink", email }, ip: "203.0.113.7" }).then((r) => ({ ...r, minted }));
};

Deno.test("statementsLink: the email that just signed gets its own bank page, for the deal that was signed", async () => {
  const db = stubDb({ ...finished(), ghl_doc_completions: [signedRow()], merchant_bank_link_tokens: [bankRow()] });
  const sig = signatures([]);
  const r = await wantLink(db, sig, "  AVERY@example.com ");
  assertEquals([r.body.ok, r.body.statementsUrl], [true, `https://my.mfunding.net/connect-bank/${BANK}`], JSON.stringify(r.body));
  assertEquals(r.minted, [{ customerId: IDS.customer, dealId: IDS.deal }]);
  assertEquals(sig.seen.crawls, 0);
  assert(db.rpcs.some((c) => c.name === "intake_rate_check" && c.args.p_email === SIGNER), "not limited per email");
});

Deno.test("statementsLink: nobody who has not just signed gets a link, and every reason reads the same", async () => {
  const says = new Set<unknown>();
  for (const [name, rows, email] of [
    ["never signed", [], SIGNER],
    ["signed hours ago", [signedRow({ signed_at: ago(180) })], SIGNER],
    ["somebody else signed", [signedRow()], "stranger@example.com"],
  ] as Array<[string, Row[], string]>) {
    const db = stubDb({ ...finished(), ghl_doc_completions: rows, merchant_bank_link_tokens: [bankRow()] });
    const r = await wantLink(db, signatures([]), email);
    assertEquals([r.body.ok, r.body.reason, r.minted.length], [false, "not_found", 0], name);
    assert(!JSON.stringify(r.body).includes(BANK), name);
    says.add(r.body.message);
  }
  assertEquals(says.size, 1);
});

Deno.test("statementsLink: signed seconds ago is read from GoHighLevel once; unreadable and over-the-limit are not 'not found'", async () => {
  {
    const db = stubDb({ ...finished(), ghl_doc_completions: [], merchant_bank_link_tokens: [bankRow()], customers: [{ id: IDS.customer, email: SIGNER }] });
    const doc = GHL_DOC("doc_app", true);
    doc.recipients[0].signedDate = ago(1);
    const sig = signatures([doc]);
    // deno-lint-ignore no-explicit-any
    const reader: any = { ...sig.reader(db), record: (_d: unknown, c: Row[]) => { db.tables.ghl_doc_completions.push(...c.map((x) => signedRow({ document_id: x.documentId }))); return Promise.resolve({ error: null }); } };
    const r = await wantLink(db, { ...sig, reader: () => reader });
    assertEquals([r.body.ok, sig.seen.crawls], [true, 1], JSON.stringify(r.body));
  }
  {
    const r = await wantLink(stubDb({ ...finished(), ghl_doc_completions: [] }), signatures({ error: "500" }));
    assertEquals([r.status, r.body.reason], [503, "unavailable"]);
  }
  {
    const db = stubDb({ ...finished(), ghl_doc_completions: [signedRow()] }, { rpc: { intake_rate_check: () => ({ data: { allowed: false, retry_after_seconds: 60 }, error: null }) } } as never);
    const r = await wantLink(db, signatures([]));
    assertEquals([r.status, r.minted.length], [429, 0]);
  }
});

// ── start: the GoHighLevel record, its tags, and the link email ──────────────
const SWITCH_ON = [{ key: "application_auto_emails", value: { start_link: true, statements_request: true } }];
const GHL_START_MAIL: Parameters<typeof stubFetch>[0] = [
  [/^GET \/contacts\/ct_new$/, () => ({ body: { contact: { id: "ct_new", email: "jordan@example.com" } } })],
  [/^POST \/conversations\/messages$/, () => ({ body: { messageId: "msg_start", conversationId: "conv_new", emailMessageId: "e_start" } })],
  ...GHL_START!,
];
const mails = (net: ReturnType<typeof stubFetch>) => net.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages");

Deno.test("start: the record is made in GoHighLevel, tagged, and the link is emailed once — with GoHighLevel's id kept for the read-back", async () => {
  const db = stubDb(seed({ customers: [], deals: [], mca_applications: [], platform_settings: SWITCH_ON }));
  const net = stubFetch(GHL_START_MAIL);
  try {
    const r = await page(db, START as Row);
    assertEquals(r.body.ok, true, JSON.stringify(r.body));
    assertEquals(r.body.emailed, true);
    // the record: contact by email, a New Lead opportunity, both ids stored
    assertEquals(db.tables.customers[0].ghl_contact_id, "ct_new");
    assertEquals(db.tables.deals[0].ghl_contact_id, "ct_new");
    assertEquals(db.tables.deals[0].ghl_opportunity_id, "opp_new");
    const opp = net.calls.find((c) => c.method === "POST" && c.path === "/opportunities/")!;
    assertEquals([opp.body!.pipelineId, opp.body!.pipelineStageId, opp.body!.contactId], ["bG9ZEh4eP9x60E1CyaMx", "st_new", "ct_new"]);
    // tags: provenance + campaign, added (never through upsert, which replaces the whole list)
    const tags = net.calls.find((c) => c.path === "/contacts/ct_new/tags")!;
    assertEquals(tags.body, { tags: ["src-start-form", "cmp-spring-test"] });
    assert(!("tags" in (net.calls.find((c) => c.path.startsWith("/contacts/upsert"))!.body ?? {})), "tags went through upsert");
    // the email: one, to that contact, carrying the very link the page was given
    assertEquals(mails(net).length, 1);
    const mail = mails(net)[0].body!;
    assertEquals(mail.contactId, "ct_new");
    assert(String(mail.html).includes(String(r.body.url)) && String(mail.message).includes(String(r.body.url)));
    assert(!/\bloan|lend|approv|guarantee/i.test(String(mail.message).replace(String(r.body.url), "")));
    const link = db.tables.application_links[0];
    assertEquals([link.sent_at, link.sent_to_email, link.ghl_message_id], [NOW.toISOString(), "jordan@example.com", "emsg:e_start"]);
    assertEquals(link.handoff ?? null, null);
    const note = db.tables.activity_log.find((a) => String(a.subject).startsWith("merchant:email — "))!;
    assertEquals([note.entity_type, note.entity_id, note.interaction_type], ["deal", db.tables.deals[0].id, "email"]);
    assert(!net.calls.some((c) => c.path.startsWith("/proposals") || /workflow/.test(c.path)), "start sent a document or enrolled a workflow");
  } finally { net.restore(); }
});

Deno.test("start: a partner hand-off makes the record and emails NO link", async () => {
  for (const handoff of ["1west", "giggle"]) {
    const db = stubDb(seed({ customers: [], deals: [], mca_applications: [], platform_settings: SWITCH_ON }));
    const net = stubFetch(GHL_START_MAIL);
    try {
      const r = await page(db, { ...START, product: "advance", campaign: "lp-1west-partner", handoff } as Row);
      assertEquals(r.body.ok, true, JSON.stringify(r.body));
      assertEquals(r.body.emailed, false);
      assertEquals(mails(net).length, 0, `${handoff}: a link email went out`);
      assertEquals(db.tables.application_links[0].handoff, handoff);
      assertEquals(db.tables.application_links[0].sent_at ?? null, null);
      assertEquals(db.tables.deals[0].ghl_opportunity_id, "opp_new");
      assertEquals(net.calls.find((c) => c.path === "/contacts/ct_new/tags")!.body, { tags: ["src-start-form", "cmp-lp-1west-partner"] });
    } finally { net.restore(); }
  }
});

Deno.test("start: a hand-off that is not one of the two partners is refused before anything is created", async () => {
  const db = stubDb(seed({ customers: [], deals: [], mca_applications: [], platform_settings: SWITCH_ON }));
  const net = stubFetch(GHL_START_MAIL);
  try {
    const r = await page(db, { ...START, handoff: "https://elsewhere.example" } as Row);
    assertEquals([r.body.ok, r.body.reason, r.body.invalid], [false, "invalid", ["handoff"]]);
    assertEquals(db.writes.length + db.rpcs.length + net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("start: switched off, the record is still made and no email goes out; a refused send is put on the deal's timeline", async () => {
  {
    const db = stubDb(seed({ customers: [], deals: [], mca_applications: [], platform_settings: [{ key: "application_auto_emails", value: { start_link: false, statements_request: true } }] }));
    const net = stubFetch(GHL_START_MAIL);
    try {
      const r = await page(db, START as Row);
      assertEquals([r.body.ok, r.body.emailed], [true, false]);
      assertEquals(mails(net).length, 0);
      assertEquals(db.tables.deals[0].ghl_opportunity_id, "opp_new");
    } finally { net.restore(); }
  }
  {
    const db = stubDb(seed({ customers: [], deals: [], mca_applications: [], platform_settings: SWITCH_ON }));
    const net = stubFetch([[/^POST \/conversations\/messages$/, () => ({ status: 400, body: { message: "Contact's email is invalid" } })], ...GHL_START_MAIL!]);
    try {
      const r = await page(db, START as Row);
      assertEquals([r.body.ok, r.body.emailed, typeof r.body.url], [true, false, "string"]);
      assertEquals(db.tables.application_links[0].sent_at ?? null, null, "a refused send was stamped as sent");
      const note = db.tables.activity_log.find((a) => a.subject === "Application link email NOT sent")!;
      assertEquals(note.interaction_type, "note");
      assert(String(note.content).includes("GoHighLevel said: “Contact's email is invalid”"));
    } finally { net.restore(); }
  }
});

Deno.test("start: an existing merchant is found through their contact set — the address they are known by is used, and their main contact is not replaced", async () => {
  const db = stubDb(seed({
    customers: [customerRow({ email: "jordan@example.com", ghl_contact_id: "ct_main", ghl_contact_ids: ["ct_main", "ct_other"] })],
    deals: [], mca_applications: [], platform_settings: SWITCH_ON,
  }), { rpc: { merchant_ghl_identity: () => ({ data: { customer_id: IDS.customer, business_name: "Juniper Test Bakery LLC", primary_contact_id: "ct_main", contact_ids: ["ct_main", "ct_other"], emails: ["jordan@example.com"], phones: [], contacts_synced_at: null }, error: null }) } });
  const net = stubFetch([
    [/^GET \/contacts\/ct_main$/, () => ({ body: { contact: { id: "ct_main", email: "jordan@example.com" } } })],
    ...GHL_START_MAIL!,
  ]);
  try {
    const r = await page(db, START as Row);
    assertEquals([r.body.ok, r.body.emailed], [true, true], JSON.stringify(r.body));
    assert(!net.calls.some((c) => c.path.startsWith("/contacts/upsert")), "a contact was created for a merchant who already has one");
    assertEquals(db.tables.customers[0].ghl_contact_id, "ct_main");
    assertEquals(db.tables.deals[0].ghl_contact_id, "ct_main");
    assertEquals(mails(net)[0].body!.contactId, "ct_main");
  } finally { net.restore(); }
});

Deno.test("start: an existing merchant whose contacts cannot be read gets no new contact and no email — and the deal says so", async () => {
  const db = stubDb(seed({ customers: [customerRow({ email: "jordan@example.com", ghl_contact_id: null })], deals: [], mca_applications: [], platform_settings: SWITCH_ON }),
    { rpc: { merchant_ghl_identity: () => ({ data: null, error: { message: "timeout" } }) } });
  const net = stubFetch(GHL_START_MAIL);
  try {
    const r = await page(db, START as Row);
    assertEquals([r.body.ok, r.body.emailed, typeof r.body.url], [true, false, "string"]);
    assertEquals(net.calls.length, 0);
    const note = db.tables.activity_log.find((a) => a.subject === "Website application started — GoHighLevel record NOT made")!;
    assertEquals([note.entity_type, note.interaction_type], ["deal", "note"]);
    assert(String(note.content).includes("timeout"));
  } finally { net.restore(); }
});

Deno.test("unknown action is a 400", async () => {
  const db = stubDb(open());
  assertEquals((await page(db, { token: TOKEN, action: "delete" })).status, 400);
  assertEquals((await page(db, null as unknown as Row)).status, 400);
});

void ({} as Call);
