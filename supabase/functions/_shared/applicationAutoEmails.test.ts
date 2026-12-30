// deno test --allow-read supabase/functions/_shared/applicationAutoEmails.test.ts
//
// The two automatic emails of the application chain: the link email after a public
// start, and the bank-statements request after a signed application. Every person
// and business here is invented (see applicationLink.testkit.ts).

import { assert, assertEquals, assertMatch, assertNotMatch } from "jsr:@std/assert@1";
import {
  autoEmailSwitch, buildStartLinkEmail, buildStatementsEmail, campaignTag, carriesBankLink, ensureStatementsRequest,
  NO_FEE_LINE, parseHandoff, sendStartLinkEmail, START_FORM_TAG, startLinkGate, startTags, statementRequestKey, statementsModeGate,
  statementsRequestStatus, SUPPORT_PHONE,
} from "./applicationAutoEmails.ts";
import { readDelivery } from "./applicationLink.ts";
import { CFG, customerRow, dealRow, fullApp, IDS, linkRow, seed, stubDb, stubFetch, type Row } from "./applicationLink.testkit.ts";

const ON = { value: { start_link: true, statements_request: true } };

// ── The kill switches ────────────────────────────────────────────────────────
Deno.test("switch: on only when the setting was read and holds a real true", () => {
  assertEquals(autoEmailSwitch(ON, null, "start_link").send, true);
  assertEquals(autoEmailSwitch(ON, null, "statements_request").send, true);
  assertEquals(autoEmailSwitch({ value: { start_link: false, statements_request: true } }, null, "start_link").send, false);
});

Deno.test("switch: unreadable, missing or malformed is OFF — and says which", () => {
  const unreadable = autoEmailSwitch(null, { message: "connection reset" }, "start_link");
  assertEquals(unreadable.send, false);
  assertMatch(unreadable.why, /could not be read/);
  assertMatch(unreadable.why, /connection reset/);
  assertEquals(autoEmailSwitch(null, null, "start_link").send, false);
  assertMatch(autoEmailSwitch(null, null, "start_link").why, /missing/);
  for (const value of ["true", 1, null, [], { start_link: "true" }, { start_link: 1 }, { statements_request: true }]) {
    assertEquals(autoEmailSwitch({ value }, null, "start_link").send, false, JSON.stringify(value));
  }
  // a read error wins over a row that happens to be there
  assertEquals(autoEmailSwitch(ON, { message: "x" }, "start_link").send, false);
});

Deno.test("mode: the statements request is off in legacy, and off when the mode cannot be read", () => {
  assertEquals(statementsModeGate({ value: "universal" }, null).send, true);
  assertEquals(statementsModeGate({ value: "both" }, null).send, true);
  assertEquals(statementsModeGate({ value: "legacy" }, null).send, false);
  assertEquals(statementsModeGate(null, null).send, false);
  assertEquals(statementsModeGate({ value: "anything-else" }, null).send, false);
  assertEquals(statementsModeGate({ value: "universal" }, { message: "down" }).send, false);
  // …and each "no" says which kind it is: only a READ legacy is called legacy.
  assertEquals(statementsModeGate({ value: "legacy" }, null).why, "application_send_mode is legacy");
  for (const g of [statementsModeGate(null, null), statementsModeGate({ value: "anything-else" }, null), statementsModeGate({ value: "universal" }, { message: "down" })]) {
    assert(!/is legacy/.test(g.why), `an unread setting was called legacy: ${g.why}`);
  }
});

// ── Partner hand-off ─────────────────────────────────────────────────────────
Deno.test("handoff: only the two named partners; anything else is refused, absent is our own application", () => {
  assertEquals(parseHandoff(undefined), { ok: true, handoff: null });
  assertEquals(parseHandoff(null), { ok: true, handoff: null });
  assertEquals(parseHandoff(""), { ok: true, handoff: null });
  assertEquals(parseHandoff("1west"), { ok: true, handoff: "1west" });
  assertEquals(parseHandoff("giggle"), { ok: true, handoff: "giggle" });
  for (const bad of ["1West", "onewest", "https://evil.example", 1, true, {}]) assertEquals(parseHandoff(bad).ok, false, String(bad));
});

Deno.test("start link: a partner hand-off sends no link email, whatever the switch says", () => {
  const on = { send: true, why: "on" };
  assertEquals(startLinkGate(on, null).send, true);
  for (const h of ["1west", "giggle"] as const) {
    const g = startLinkGate(on, h);
    assertEquals(g.send, false);
    assertMatch(g.why, /partner/);
  }
  assertEquals(startLinkGate({ send: false, why: "the switch is off" }, null), { send: false, why: "the switch is off" });
});

Deno.test("start link: Do Not Contact is not emailed; an UNREADABLE flag is not emailed either, and the deal says why", async () => {
  const START_IN = {
    customerId: IDS.customer, dealId: IDS.deal, linkId: IDS.link, url: "https://my.mfunding.net/application/x.y",
    contactId: "ct_1", email: "avery@example.com", firstName: "Avery", lastName: "Example", businessName: "Juniper Test Bakery LLC", phone: null, handoff: null,
  };
  const settings = [{ key: "application_auto_emails", value: { start_link: true, statements_request: true } }];
  const mail: Parameters<typeof stubFetch>[0] = [
    [/^GET \/contacts\/ct_1$/, () => ({ body: { contact: { id: "ct_1", email: "avery@example.com" } } })],
    [/^POST \/conversations\/messages$/, () => ({ body: { messageId: "m1" } })],
  ];
  const go = (db: ReturnType<typeof stubDb>) => sendStartLinkEmail({ db, cfg: CFG, now: new Date("2026-12-29T15:00:00Z") }, START_IN);
  { // the control: with nothing in the way, it sends — so the refusals below are refusals
    const db = stubDb(seed({ platform_settings: settings, application_links: [linkRow({ sent_at: null, sent_to_email: null })] }));
    const net = stubFetch(mail);
    try {
      assertEquals((await go(db)).emailed, true);
      assertEquals(net.calls.filter((c) => c.path === "/conversations/messages").length, 1);
      assertEquals(db.tables.application_links[0].ghl_message_id, "msg:m1");
    } finally { net.restore(); }
  }
  {
    const db = stubDb(seed({ platform_settings: settings, customers: [customerRow({ do_not_contact: true })] }));
    const net = stubFetch(mail);
    try {
      const r = await go(db);
      assertEquals(r.emailed, false);
      assertMatch(r.why, /Do Not Contact/);
      assertEquals(net.calls.length, 0);
    } finally { net.restore(); }
  }
  {
    const db = stubDb(seed({ platform_settings: settings }), { fail: { "customers:select": "timeout" } });
    const net = stubFetch(mail);
    try {
      const r = await go(db);
      assertEquals(r.emailed, false);
      assertEquals(net.calls.length, 0);
      const note = db.tables.activity_log.find((a) => a.subject === "Application link email NOT sent")!;
      assertEquals([note.entity_type, note.interaction_type], ["deal", "note"]);
      assertMatch(String(note.content), /Do Not Contact/);
    } finally { net.restore(); }
  }
  { // the setting unreadable: nothing is sent
    const db = stubDb(seed({ platform_settings: settings }), { fail: { "platform_settings:select": "connection reset" } });
    const net = stubFetch(mail);
    try {
      const r = await go(db);
      assertEquals(r.emailed, false);
      assertMatch(r.why, /could not be read/);
      assertEquals(net.calls.length, 0);
    } finally { net.restore(); }
  }
});

// ── Tags ─────────────────────────────────────────────────────────────────────
Deno.test("tags: provenance always; the campaign under a prefix no existing tag carries", () => {
  assertEquals(START_FORM_TAG, "src-start-form");
  assertEquals(startTags(null), ["src-start-form"]);
  assertEquals(startTags("SYN-RT-2026-001 | utm google/cpc/ad-7"), ["src-start-form", "cmp-syn-rt-2026-001"]);
  assertEquals(campaignTag("lp-1west-partner"), "cmp-lp-1west-partner");
  assertEquals(campaignTag("  Spring Test!! 2027  "), "cmp-spring-test-2027");
  assertEquals(campaignTag(" | utm google/cpc"), null);
  assertEquals(campaignTag("???"), null);
  // A visitor controls the query string. Whatever they send, the tag starts with
  // cmp- — so it can never BE a tag some workflow is triggered by (lm-ucc, app-prefilled, send-app …).
  for (const hostile of ["lm-ucc", "app-prefilled", "send-app", "portal-statements-in", "wavv-do-not-contact"]) {
    assert(campaignTag(hostile)!.startsWith("cmp-"));
  }
  assert(campaignTag("x".repeat(300))!.length <= 60);
});

// ── Wording ──────────────────────────────────────────────────────────────────
const PROMISES = /\b(loans?|lend(er|ing)?s?|borrow\w*|approv\w*|pre-?approv\w*|guarantee\w*|rates?|fast\w*|quick\w*|same[- ]day|24|48|hours?|instant\w*|credit)\b/i;

Deno.test("start-link email: the link, how to reach us, one fee line — and no lending word or promise", () => {
  const url = "https://my.mfunding.net/application/44444444-4444-4444-8444-444444444444.sig";
  const m = buildStartLinkEmail({ firstName: "Jordan", businessName: "Larkspur Test Plumbing LLC", url });
  for (const body of [m.text, m.html]) {
    assert(body.includes(url), "the link is missing");
    assert(body.includes(SUPPORT_PHONE));
    assert(body.includes(NO_FEE_LINE));
  }
  assertEquals(SUPPORT_PHONE, "(754) 233-3461");
  assertEquals(NO_FEE_LINE, "We charge no upfront fees for our service.");
  assertMatch(m.text, /sign/i);
  assertMatch(m.text, /reply/i);
  assertNotMatch(m.subject, PROMISES);
  assertNotMatch(m.text.replace(url, ""), PROMISES);
  assertNotMatch(m.html.replaceAll(url, "").replace(/<[^>]+>/g, " "), PROMISES);
  assert(m.text.startsWith("Hi Jordan,"));
  // no name on file → still a greeting, never "Hi ,"
  assert(buildStartLinkEmail({ firstName: " ", businessName: null, url }).text.startsWith("Hi,"));
});

Deno.test("statements email: four months, three ways, the bank link — and no lending word or promise", () => {
  const bankUrl = "https://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdefabcdefabcdef";
  const m = buildStatementsEmail({ firstName: "Avery", businessName: "Juniper Test Bakery LLC", bankUrl, plaid: true });
  for (const body of [m.text, m.html]) {
    assert(body.includes(bankUrl));
    assert(body.includes(SUPPORT_PHONE));
    assert(body.includes(NO_FEE_LINE));
    assertMatch(body, /4 most recent months/);
  }
  assertMatch(m.text, /Connect your bank/);
  assertMatch(m.text, /Upload/);
  assertMatch(m.text, /Reply to this email/);
  assertMatch(m.text, /three ways/);
  assertNotMatch(m.subject, PROMISES);
  assertNotMatch(m.text.replaceAll(bankUrl, ""), PROMISES);
  assert(carriesBankLink(m.html) && carriesBankLink(m.text), "our own email must be recognisable as a statements request");
});

Deno.test("statements email: without Plaid the bank connection is not offered at all", () => {
  const bankUrl = "https://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdefabcdefabcdef";
  const m = buildStatementsEmail({ firstName: "Avery", businessName: null, bankUrl, plaid: false });
  assertNotMatch(m.text, /Connect your bank|Plaid/i);
  assertNotMatch(m.html, /Connect your bank|Plaid/i);
  assertMatch(m.text, /two ways/);
  assertMatch(m.text, /Upload/);
  assertMatch(m.text, /Reply to this email/);
});

Deno.test("recognising a statements request: the merchant bank link, and only that", () => {
  assert(carriesBankLink('… <a href="https://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdefabcdef">here</a>'));
  assert(carriesBankLink("connect your bank securely here: https://my.mfunding.net/connect-bank/abcdefabcdefabcdefabcdefabcdef — or upload"));
  assert(!carriesBankLink("https://my.mfunding.net/application/44444444-4444-4444-8444-444444444444.sig"));
  assert(!carriesBankLink("https://link.vibereach.io/documents/v1/abc"));
  assert(!carriesBankLink(""));
  assert(!carriesBankLink(null));
});

Deno.test("idempotency key: one per deal; without a deal, one per merchant", () => {
  assertEquals(statementRequestKey(IDS.deal, IDS.customer), `deal:${IDS.deal}`);
  assertEquals(statementRequestKey(null, IDS.customer), `customer:${IDS.customer}`);
  // two different documents signed on the same deal are ONE request
  assertEquals(statementRequestKey(IDS.deal, IDS.customer), statementRequestKey(IDS.deal, IDS.customer));
});

// ── ensureStatementsRequest ──────────────────────────────────────────────────
const BANK_TOKEN = "abcdefabcdefabcdefabcdefabcdefabcdef";
const SIGNED_AT = "2026-12-29T14:00:00.000Z";
const book = (over: Partial<Record<string, Row[]>> = {}, mode: unknown = "universal") => seed({
  platform_settings: [
    { key: "application_auto_emails", value: { start_link: true, statements_request: true } },
    { key: "application_send_mode", value: mode },
    { key: "plaid", value: { environment: "production" } },
  ],
  application_links: [linkRow({ document_id: "doc_signed", completed_at: "2026-12-29T13:00:00Z" })],
  mca_applications: [fullApp()],
  deals: [dealRow({ status: "docs_collected" })],
  customers: [customerRow()],
  customer_documents: [],
  merchant_bank_link_tokens: [{ token: BANK_TOKEN, customer_id: IDS.customer, deal_id: IDS.deal, expires_at: "2099-01-01T00:00:00Z" }],
  application_statement_requests: [],
  ...over,
});
const IDENTITY = {
  merchant_ghl_identity: () => ({
    data: { customer_id: IDS.customer, business_name: "Juniper Test Bakery LLC", primary_contact_id: "ct_1", contact_ids: ["ct_1"], emails: ["avery@example.com"], phones: [], contacts_synced_at: null },
    error: null,
  }),
};
const UNIQUE = { application_statement_requests: "request_key" };
const INPUT = { customerId: IDS.customer, documentId: "doc_signed", docName: "MCA V3", signedAt: SIGNED_AT, contactId: "ct_1", recipientEmail: "avery@example.com", via: "test" };
const run = (db: ReturnType<typeof stubDb>, input: Partial<typeof INPUT> = {}) =>
  ensureStatementsRequest({ db, getCfg: () => Promise.resolve(CFG), now: () => new Date("2026-12-29T14:05:00Z") }, { ...INPUT, ...input });

/** GoHighLevel with a quiet conversation: nothing carrying a bank link since the signature. */
const QUIET: Parameters<typeof stubFetch>[0] = [
  [/^GET \/conversations\/search/, () => ({ body: { conversations: [{ id: "conv_1" }] } })],
  [/^GET \/conversations\/conv_1\/messages/, () => ({ body: { messages: { messages: [
    { id: "m_old", direction: "outbound", messageType: "TYPE_EMAIL", dateAdded: "2026-12-28T10:00:00.000Z", meta: { email: { messageIds: ["e_old"] } } },
    { id: "m_signed", direction: "outbound", messageType: "TYPE_EMAIL", dateAdded: "2026-12-29T14:00:30.000Z", meta: { email: { messageIds: ["e_signed"] } } },
  ] } } })],
  [/^GET \/conversations\/messages\/email\/e_signed$/, () => ({ body: { emailMessage: { id: "e_signed", subject: "MCA V3 signed", body: "<p>Your document was signed.</p>", status: "delivered" } } })],
  [/^GET \/contacts\/ct_1$/, () => ({ body: { contact: { id: "ct_1", email: "avery@example.com" } } })],
  [/^POST \/conversations\/messages$/, () => ({ body: { messageId: "msg_stmt", conversationId: "conv_1", emailMessageId: "e_ours" } })],
];
const sends = (net: ReturnType<typeof stubFetch>) => net.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages");

Deno.test("statements request: nothing has gone out → ours is sent ONCE, to the signer, recorded with GoHighLevel's id", async () => {
  const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE });
  const net = stubFetch(QUIET);
  try {
    const r = await run(db);
    assertEquals(r.state, "sent", JSON.stringify(r));
    assertEquals(sends(net).length, 1);
    const sent = sends(net)[0].body!;
    assertEquals(sent.contactId, "ct_1");
    assert(String(sent.html).includes(`https://my.mfunding.net/connect-bank/${BANK_TOKEN}`));
    const row = db.tables.application_statement_requests[0];
    assertEquals(row.request_key, `deal:${IDS.deal}`);
    assertEquals(row.state, "sent");
    assertEquals(row.source, "edge");
    assertEquals(row.ghl_message_id, "emsg:e_ours");
    assertEquals(row.sent_to_email, "avery@example.com");
    const note = db.tables.activity_log.find((a) => String(a.subject).startsWith("merchant:email — "));
    assert(note, "the send is not on the deal's timeline");
    assertEquals(note!.interaction_type, "email");
    assertEquals(note!.entity_type, "deal");

    // The webhook fires again, and the sweep sees the same signature: nothing more goes out.
    const again = await run(db, { via: "sweep" });
    assertEquals(again.state, "sent");
    assertEquals(again.already, true);
    assertEquals(sends(net).length, 1);
    // …and a corrected copy signed later on the SAME deal is the same request.
    const second = await run(db, { documentId: "doc_signed_again" });
    assertEquals(second.already, true);
    assertEquals(sends(net).length, 1);
    assertEquals(db.tables.application_statement_requests.length, 1);
  } finally { net.restore(); }
});

Deno.test("statements request: the grace wait happens after the claim and before the look — and not at all when off or already handled", async () => {
  const slept: Array<{ ms: number; claimed: boolean; ghlCalls: number }> = [];
  const mk = (db: ReturnType<typeof stubDb>, net: ReturnType<typeof stubFetch>) => (input: Partial<typeof INPUT> & { graceMs?: number } = {}) =>
    ensureStatementsRequest({
      db, getCfg: () => Promise.resolve(CFG), now: () => new Date("2026-12-29T14:05:00Z"),
      sleep: (ms) => { slept.push({ ms, claimed: db.tables.application_statement_requests[0]?.state === "claimed", ghlCalls: net.calls.length }); return Promise.resolve(); },
    }, { ...INPUT, graceMs: 45_000, ...input });
  {
    const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try {
      assertEquals((await mk(db, net)()).state, "sent");
      assertEquals(slept, [{ ms: 45_000, claimed: true, ghlCalls: 0 }]);
      assertEquals((await mk(db, net)()).already, true);
      assertEquals(slept.length, 1, "an already-handled request waited");
    } finally { net.restore(); }
  }
  {
    const db = stubDb(book({}, "legacy"), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try {
      assertEquals((await mk(db, net)()).state, "off");
      assertEquals(slept.length, 1, "legacy mode waited");
    } finally { net.restore(); }
  }
});

Deno.test("statements request: GoHighLevel's own workflow already asked → recorded as theirs, nothing sent", async () => {
  const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE });
  const net = stubFetch([
    [/^GET \/conversations\/conv_1\/messages/, () => ({ body: { messages: { messages: [
      { id: "m_wf", direction: "outbound", messageType: "TYPE_EMAIL", source: "workflow", dateAdded: "2026-12-29T14:00:40.000Z", meta: { email: { messageIds: ["e_wf"] } } },
    ] } } })],
    [/^GET \/conversations\/messages\/email\/e_wf$/, () => ({ body: { emailMessage: {
      id: "e_wf", subject: "Got your signed application — one last step", status: "delivered", to: ["avery@example.com"],
      body: `<p>Fastest way: connect your bank securely here: https://my.mfunding.net/connect-bank/${BANK_TOKEN} — or upload them at the same link</p>`,
    } } })],
    ...QUIET!,
  ]);
  try {
    const r = await run(db);
    assertEquals(r.state, "found_existing", JSON.stringify(r));
    assertEquals(sends(net).length, 0);
    const row = db.tables.application_statement_requests[0];
    assertEquals(row.state, "found_existing");
    assertEquals(row.source, "ghl_existing");
    assertEquals(row.ghl_message_id, "emsg:e_wf");
    // Attributed: the subject is quoted as GoHighLevel's, not narrated as ours.
    assertMatch(String(row.detail), /Got your signed application — one last step/);
  } finally { net.restore(); }
});

Deno.test("statements request: legacy mode does nothing at all — no read of GoHighLevel, no row", async () => {
  for (const mode of ["legacy", "nonsense", null]) {
    const db = stubDb(book({}, mode), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try {
      const r = await run(db);
      assertEquals(r.state, "off", String(mode));
      assertEquals(net.calls.length, 0);
      assertEquals(db.tables.application_statement_requests.length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("statements request: the switch off, missing or unreadable sends nothing", async () => {
  const cases: Array<[Partial<Record<string, Row[]>>, Record<string, string> | undefined]> = [
    [{ platform_settings: [{ key: "application_auto_emails", value: { start_link: true, statements_request: false } }, { key: "application_send_mode", value: "universal" }] }, undefined],
    [{ platform_settings: [{ key: "application_send_mode", value: "universal" }] }, undefined],
    [{}, { "platform_settings:select": "connection reset" }],
  ];
  for (const [over, fail] of cases) {
    const db = stubDb(book(over), { rpc: IDENTITY, unique: UNIQUE, fail });
    const net = stubFetch(QUIET);
    try {
      const r = await run(db);
      assertEquals(r.state, "off", JSON.stringify(r));
      assertEquals(net.calls.length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("statements request: Do Not Contact is not emailed; an UNREADABLE flag is not emailed either", async () => {
  {
    const db = stubDb(book({ customers: [customerRow({ do_not_contact: true })] }), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try {
      const r = await run(db);
      assertEquals(r.state, "skipped", JSON.stringify(r));
      assertMatch(r.detail, /Do Not Contact/);
      assertEquals(sends(net).length, 0);
    } finally { net.restore(); }
  }
  {
    const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE, fail: { "customers:select": "timeout" } });
    const net = stubFetch(QUIET);
    try {
      const r = await run(db);
      assertEquals(r.state, "failed", JSON.stringify(r));
      assertMatch(r.detail, /Do Not Contact/);
      assertEquals(sends(net).length, 0);
      assertEquals(db.tables.application_statement_requests[0].state, "failed");
    } finally { net.restore(); }
  }
});

Deno.test("statements request: statements already on file → no 'we still need them' email", async () => {
  const db = stubDb(book({ customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "pending" }] }), { rpc: IDENTITY, unique: UNIQUE });
  const net = stubFetch(QUIET);
  try {
    const r = await run(db);
    assertEquals(r.state, "skipped");
    assertMatch(r.detail, /already on file/);
    assertEquals(net.calls.length, 0);
  } finally { net.restore(); }
});

Deno.test("statements request: a rejected statement is not 'on file'; an unreadable document list is not 'none'", async () => {
  {
    const db = stubDb(book({ customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "rejected" }] }), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try { assertEquals((await run(db)).state, "sent"); } finally { net.restore(); }
  }
  {
    const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE, fail: { "customer_documents:select": "timeout" } });
    const net = stubFetch(QUIET);
    try {
      const r = await run(db);
      assertEquals(r.state, "failed");
      assertEquals(sends(net).length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("statements request: a conversation we could not read is not an empty one — nothing is sent", async () => {
  type R = NonNullable<Parameters<typeof stubFetch>[0]>[number];
  for (const broken of [
    [/^GET \/conversations\/search/, () => ({ status: 403, body: { message: "forbidden" } })],
    [/^GET \/conversations\/conv_1\/messages/, () => ({ status: 403, body: { message: "forbidden" } })],
    [/^GET \/conversations\/messages\/email\/e_signed$/, () => ({ status: 403, body: { message: "forbidden" } })],
  ] as R[]) {
    const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch([broken, ...QUIET!]);
    try {
      const r = await run(db);
      assertEquals(r.state, "failed", `${broken[0]} → ${JSON.stringify(r)}`);
      assertMatch(r.detail, /could not/i);
      assertEquals(sends(net).length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("statements request: a refused send is 'failed' in GoHighLevel's own words, and can be tried again", async () => {
  const db = stubDb(book(), { rpc: IDENTITY, unique: UNIQUE });
  let refuse = true;
  const net = stubFetch([
    [/^POST \/conversations\/messages$/, () => refuse ? ({ status: 400, body: { message: "Contact's email is invalid" } }) : ({ body: { messageId: "msg_2" } })],
    ...QUIET!,
  ]);
  try {
    const r = await run(db);
    assertEquals(r.state, "failed");
    assertMatch(r.detail, /GoHighLevel said: “Contact's email is invalid”/);
    assertEquals(db.tables.application_statement_requests[0].state, "failed");
    refuse = false;
    const again = await run(db);
    assertEquals(again.state, "sent", JSON.stringify(again));
    assertEquals(db.tables.application_statement_requests.length, 1);
    assertEquals(db.tables.application_statement_requests[0].attempts, 2);
    assertEquals(db.tables.application_statement_requests[0].ghl_message_id, "msg:msg_2");
  } finally { net.restore(); }
});

Deno.test("statements request: Plaid is offered only when its environment is read as production", async () => {
  for (const [value, offered] of [[{ environment: "production" }, true], [{ environment: "sandbox" }, false], [null, false]] as Array<[unknown, boolean]>) {
    const settings = [
      { key: "application_auto_emails", value: { start_link: true, statements_request: true } },
      { key: "application_send_mode", value: "universal" },
      ...(value ? [{ key: "plaid", value }] : []),
    ];
    const db = stubDb(book({ platform_settings: settings }), { rpc: IDENTITY, unique: UNIQUE });
    const net = stubFetch(QUIET);
    try {
      assertEquals((await run(db)).state, "sent");
      assertEquals(/Connect your bank/.test(String(sends(net)[0].body!.html)), offered, JSON.stringify(value));
    } finally { net.restore(); }
  }
});

// ── What staff are shown ─────────────────────────────────────────────────────
Deno.test("status: delivery is read back from GoHighLevel, never from our own row", async () => {
  const requests = [{ request_key: `deal:${IDS.deal}`, deal_id: IDS.deal, customer_id: IDS.customer, state: "sent", source: "edge", sent_at: "2026-12-29T14:05:00Z", sent_to_email: "avery@example.com", ghl_message_id: "emsg:e_ours", detail: "x", created_at: "2026-12-29T14:05:00Z" }];
  for (const [status, expected] of [["delivered", "confirmed"], ["opened", "confirmed"], ["bounced", "failed"], ["accepted", "unconfirmed"]] as const) {
    const db = stubDb(book({ application_statement_requests: requests }));
    const net = stubFetch([[/^GET \/conversations\/messages\/email\/e_ours$/, () => ({ body: { emailMessage: { id: "e_ours", status } } })]]);
    try {
      const s = await statementsRequestStatus(db, () => Promise.resolve(CFG), IDS.deal, readDelivery);
      assertEquals(s.state, "sent");
      assertEquals(s.delivery, expected, status);
      assertEquals(s.at, "2026-12-29T14:05:00Z");
    } finally { net.restore(); }
  }
  // GoHighLevel down: "unreadable", which is not "failed" and not "delivered"
  const db = stubDb(book({ application_statement_requests: requests }));
  const net = stubFetch([[/^GET \/conversations\/messages\/email\/e_ours$/, () => ({ status: 403, body: {} })]]);
  try {
    assertEquals((await statementsRequestStatus(db, () => Promise.resolve(CFG), IDS.deal, readDelivery)).delivery, "unreadable");
  } finally { net.restore(); }
});

Deno.test("status: no row is 'none recorded' (not 'none sent'); a table we could not read is 'unreadable'", async () => {
  const none = await statementsRequestStatus(stubDb(book()), () => Promise.resolve(CFG), IDS.deal, readDelivery);
  assertEquals(none.state, "none");
  assertMatch(String(none.detail), /recorded/);
  const broken = await statementsRequestStatus(stubDb(book(), { fail: { "application_statement_requests:select": "timeout" } }), () => Promise.resolve(CFG), IDS.deal, readDelivery);
  assertEquals(broken.state, "unreadable");
});
