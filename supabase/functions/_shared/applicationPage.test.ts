// Tests for the merchant's side of the application link (load / save / finish / start).
// Run: deno test --allow-read supabase/functions/_shared/applicationPage.test.ts
// Invented people only; GoHighLevel is a recording stand-in (see applicationLink.testkit.ts).

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { tokenFor, verifyToken } from "./applicationLink.ts";
import {
  BANK_STAND_IN, buildSavePatch, configuredTemplate, documentFieldsFor, handleApplicationPage, rowForDocument,
  type FinishEngine,
} from "./applicationPage.ts";
import { F, LOAN_V1_WORKFLOW_ID, MCA_V2_WORKFLOW_ID } from "./application-fields.ts";
import {
  customerRow, fullApp, getCfg, IDS, linkRow, now, NOW, SECRET, seed, SENSITIVE, stubDb, stubFetch,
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
  [/^POST \/proposals\/templates\/send$/, () => ({ body: { links: [{ documentId: "doc_new", referenceId: "ref_new" }] } })],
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
  assertEquals(r.body.needsFullSsn, false);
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
    // the gaps are the page's questions; last-four on file still asks for the full number
    assertEquals((r.body.gaps as Row[]).map((g) => g.key), ["ein"]);
    assertEquals(r.body.needsFullSsn, true);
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
  assertEquals(Object.keys(db.writes[0].values).sort(), ["business_legal_name", "ein", "industry"]);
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

Deno.test("save: the last four of the SSN are accepted and stored as given; nine digits too; anything else is rejected", async () => {
  let db = stubDb(open({ mca_applications: [fullApp("advance", { owner_ssn: null })] }));
  let r = await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: "1234" } });
  assertEquals(r.body.saved, ["owner_ssn"]);
  assertEquals(db.tables.mca_applications[0].owner_ssn, "1234");
  assertEquals(r.body.needsFullSsn, true);
  assertEquals(r.body.gaps, []); // last four are enough to sign

  r = await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: "900-55-1234" } });
  assertEquals(db.tables.mca_applications[0].owner_ssn, "900-55-1234");
  assertEquals(r.body.needsFullSsn, false);

  // the last four never replace a full number
  r = await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: "9999" } });
  assertEquals(r.body.saved, []);
  assertEquals(db.tables.mca_applications[0].owner_ssn, "900-55-1234");

  db = stubDb(open({ mca_applications: [fullApp("advance", { owner_ssn: null })] }));
  for (const bad of ["12345", "123", "12345678", "1234567890", "abcd", "0000", "000000000"]) {
    r = await page(db, { token: TOKEN, action: "save", answers: { owner_ssn: bad } });
    assertEquals((r.body.rejected as Row[]).map((x) => x.key), ["owner_ssn"], bad);
  }
  assertEquals(db.writes.length, 0);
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

Deno.test("finish (configured template): every loan product gets the loan template, an advance gets the advance template", async () => {
  for (const [product, paper] of PAPER) {
    const db = stubDb(withTemplates({ mca_applications: [fullApp(product)] }));
    const net = stubFetch(GHL_OK);
    const en = engine();
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true, `${product}: ${JSON.stringify(r.body)}`);
      assertEquals(r.body.paper, paper, product);
      assertEquals(r.body.signingUrl, "https://link.vibereach.io/documents/v1/ref_new?locale=en-US");
      assertEquals(r.body.emailed, false);
      const sent = net.calls.filter((c) => c.path === "/proposals/templates/send");
      assertEquals(sent.length, 1, product);
      assertEquals(sent[0].body?.templateId, paper === "loan" ? "tpl_loan" : "tpl_advance", product);
      assertEquals(sent[0].body?.contactId, "ct_1");
      assertEquals(en.did("enroll").length, 0, "the workflow engine ran although a template is configured");
      assertEquals((en.did("recordMint")[0] as Row).lane, paper);
      assertEquals((en.did("recordMint")[0] as Row).via, "application-page");
      assertEquals(db.tables.application_links[0].document_id, "doc_new");
    } finally { net.restore(); }
  }
});

Deno.test("finish (no template configured): the proven engine — Loan V1 for every loan product, MCA V2 for an advance", async () => {
  for (const [product, paper] of PAPER) {
    const db = stubDb(open({ mca_applications: [fullApp(product)] }));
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

Deno.test("finish: an unreadable template setting is a refusal, not a silent fall back to another document", async () => {
  const db = stubDb(open(), { fail: { "platform_settings:select": "permission denied" } });
  const net = stubFetch(GHL_OK);
  const en = engine();
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.status, 503);
    assertEquals(en.log.length, 0);
    assertEquals(net.calls.length, 0);
    assertEquals(db.tables.application_links[0].completed_at, null);
  } finally { net.restore(); }
});

Deno.test("finish: reuses a live unsigned copy made from the same answers instead of minting another", async () => {
  for (const configured of [false, true]) {
    const app = fullApp();
    const { hash } = await documentFieldsFor(app, "advance");
    const db = stubDb(configured ? withTemplates({ mca_applications: [app] }) : open({ mca_applications: [app] }));
    const net = stubFetch(GHL_OK);
    const en = engine({
      findLiveCopy: (() => Promise.resolve({
        copy: { documentId: "doc_old", name: "MCA V2 Application - Avery Example", status: "sent", createdAt: null, contactId: "ct_1", signingUrl: null, fieldsHash: hash },
        reason: "found",
      })) as unknown as FinishEngine["findLiveCopy"],
    });
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true);
      assertEquals(r.body.delivery, "resent_existing");
      assertEquals(r.body.signingUrl, "https://link.vibereach.io/documents/v1/ref_old?locale=en-US");
      assertEquals(en.did("resend").length, 1);
      assertEquals((en.did("resend")[0] as { doc: Row }).doc.documentId, "doc_old");
      assertEquals(en.did("enroll").length, 0, "minted a second document");
      assertEquals(en.did("recordMint").length, 0);
      assert(!net.calls.some((c) => c.path === "/proposals/templates/send"), "minted a second document");
      assertEquals(db.tables.application_links[0].document_id, "doc_old");
    } finally { net.restore(); }
  }
});

Deno.test("finish: a live copy made from DIFFERENT answers (or with no fingerprint) is not reused", async () => {
  for (const fieldsHash of ["some-other-hash", null]) {
    const db = stubDb(open());
    const net = stubFetch(GHL_OK);
    const en = engine({
      findLiveCopy: (() => Promise.resolve({
        copy: { documentId: "doc_old", name: "MCA V2 Application", status: "sent", createdAt: null, contactId: "ct_1", signingUrl: null, fieldsHash },
        reason: "found",
      })) as unknown as FinishEngine["findLiveCopy"],
    });
    try {
      const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
      assertEquals(r.body.ok, true);
      assertEquals(r.body.delivery, "minted");
      assertEquals(en.did("resend").length, 0);
      assertEquals(en.did("enroll").length, 1);
    } finally { net.restore(); }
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
    assertEquals(link.document_id, "doc_minted");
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
    assertEquals(net.calls.filter((c) => c.method === "PUT" && c.path === "/contacts/ct_1").length, 1);

    const log = db.tables.activity_log[0];
    assertEquals(log.entity_type, "deal");
    assertEquals(log.interaction_type, "note");
    assertEquals(log.subject, "application:completed-by-merchant");
    // finishing does not move the deal's stage
    assertEquals(db.tables.deals[0].status, "qualifying");
    // the response carries nothing sensitive
    assert(!JSON.stringify(r.body).includes(SENSITIVE.ssnDigits) && !JSON.stringify(r.body).includes(SENSITIVE.ssn));
  } finally { net.restore(); }
});

Deno.test("document copy: real bank details are kept, last-four SSN is printed as last four, the row is not mutated", () => {
  const withBank = fullApp("advance", {}, { withBank: true });
  assertEquals(rowForDocument(withBank).bank_account_number, SENSITIVE.account);
  const last4 = fullApp("advance", { owner_ssn: "1234", bank_name: "XXXX" });
  const doc = rowForDocument(last4);
  assertEquals(doc.owner_ssn, "XXX-XX-1234");
  assertEquals(doc.bank_routing_number, BANK_STAND_IN);
  assertEquals(last4.owner_ssn, "1234");
  assertEquals(last4.bank_routing_number ?? null, null);
  // no home-address-from-business-address copy
  const noHome = fullApp("advance", { owner_home_address: null });
  assertEquals(rowForDocument(noHome).owner_home_address, null);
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
  const cases: Array<[string, Engine, Parameters<typeof stubFetch>[0]]> = [
    ["enrolment refused", { enrollWithRetry: (() => Promise.resolve({ ok: false, status: 400 })) as unknown as FinishEngine["enrollWithRetry"] }, GHL_OK],
    ["bank link not confirmed", { requireBankLink: (() => Promise.resolve({ ok: false, error: "no link" })) as unknown as FinishEngine["requireBankLink"] }, GHL_OK],
    ["field push refused", {}, [GHL_OK[0], [/^PUT \/contacts\/ct_1$/, () => ({ status: 422, body: { message: "bad field" } })]]],
    ["wrong document created", { verifyDocumentSent: (() => Promise.resolve({ verification: "wrong_template", template: "04C MCA PARTIAL", signingUrl: null, documentId: "doc_wrong" })) as unknown as FinishEngine["verifyDocumentSent"] }, GHL_OK],
  ];
  for (const [name, over, routes] of cases) {
    const db = stubDb(open());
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
  const db = stubDb(open());
  const net = stubFetch(GHL_OK);
  const en = engine({ verifyDocumentSent: (() => Promise.resolve({ verification: "unconfirmed", template: null, signingUrl: null, documentId: null })) as unknown as FinishEngine["verifyDocumentSent"] });
  try {
    const r = await page(db, { token: TOKEN, action: "finish", disclosureInitialed: true }, en.e);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.verification, "unconfirmed");
    assertEquals(r.body.signingUrl, null);
    assertEquals(r.body.emailed, true);
    assertEquals(en.did("recordMint").length, 0);
    assertMatch(String(db.tables.activity_log[0].content), /NOT YET CONFIRMED/);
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

Deno.test("configuredTemplate: only a real template id for the right paper counts", () => {
  assertEquals(configuredTemplate(TEMPLATES, "loan")?.templateId, "tpl_loan");
  assertEquals(configuredTemplate(JSON.stringify(TEMPLATES), "advance")?.templateId, "tpl_advance");
  for (const v of [null, undefined, "", "{not json", {}, { loan: {} }, { loan: { templateId: "  " } }, { advance: { templateId: "tpl_advance" } }, []]) {
    assertEquals(configuredTemplate(v, "loan"), null);
  }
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

Deno.test("start: creates the merchant, the deal, a confirmed application and a link — and emails nothing", async () => {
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
    // the deal already has its GoHighLevel contact: no second contact, no second opportunity
    assertEquals(net.calls.length, 0);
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

Deno.test("unknown action is a 400", async () => {
  const db = stubDb(open());
  assertEquals((await page(db, { token: TOKEN, action: "delete" })).status, 400);
  assertEquals((await page(db, null as unknown as Row)).status, 400);
});

void ({} as Call);
