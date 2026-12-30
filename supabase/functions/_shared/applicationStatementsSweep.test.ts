// deno test --allow-read supabase/functions/_shared/applicationStatementsSweep.test.ts
//
// The hourly statements sweep: up to two reminders after a statements request, and
// the retry of a request that failed. Every person and business here is invented
// (see applicationLink.testkit.ts).

import { assert, assertEquals, assertMatch, assertNotMatch } from "jsr:@std/assert@1";
import { buildStatementsEmail, buildStatementsReminderEmail, NO_FEE_LINE, SUPPORT_PHONE } from "./applicationAutoEmails.ts";
import { reminderDue, reminderKey, retryDue, runStatementsSweep, sendStatementsReminder } from "./applicationStatementsSweep.ts";
import { CFG, customerRow, dealRow, IDS, seed, stubDb, stubFetch, type Row } from "./applicationLink.testkit.ts";

const NOW = new Date("2026-12-29T15:00:00.000Z");
const ago = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString();
const BANK_TOKEN = "abcdefabcdefabcdefabcdefabcdefabcdef";
const BANK_URL = `https://my.mfunding.net/connect-bank/${BANK_TOKEN}`;
const KEY = `deal:${IDS.deal}`;

const request = (over: Row = {}): Row => ({
  request_key: KEY, customer_id: IDS.customer, deal_id: IDS.deal, document_id: "doc_signed", doc_name: "MCA V3",
  signed_at: ago(3, 1), state: "sent", source: "edge", sent_to_email: "avery@example.com", ghl_contact_id: "ct_1",
  ghl_message_id: "emsg:e_req", sent_at: ago(3), detail: "Sent.", via: "test", attempts: 1, created_at: ago(3), updated_at: ago(3),
  ...over,
});
const SWITCHES = { start_link: true, statements_request: true, statements_reminder: true };
const book = (over: Partial<Record<string, Row[]>> = {}, switches: unknown = SWITCHES, mode: unknown = "universal") => seed({
  platform_settings: [
    { key: "application_auto_emails", value: switches },
    { key: "application_send_mode", value: mode },
    { key: "plaid", value: { environment: "production" } },
  ],
  application_links: [], application_doc_sends: [], mca_applications: [],
  deals: [dealRow({ status: "docs_collected" })],
  customers: [customerRow()],
  customer_documents: [],
  merchant_bank_link_tokens: [{ token: BANK_TOKEN, customer_id: IDS.customer, deal_id: IDS.deal, expires_at: "2099-01-01T00:00:00Z" }],
  application_statement_requests: [request()],
  application_statement_reminders: [],
  ...over,
});
const IDENTITY = {
  merchant_ghl_identity: () => ({
    data: { customer_id: IDS.customer, business_name: "Juniper Test Bakery LLC", primary_contact_id: "ct_1", contact_ids: ["ct_1"], emails: ["avery@example.com"], phones: [], contacts_synced_at: null },
    error: null,
  }),
};
const UNIQUE = { application_statement_requests: "request_key", application_statement_reminders: "reminder_key" };
const mkDb = (tables = book(), extra: Row = {}) => stubDb(tables, { rpc: IDENTITY, unique: UNIQUE, ...extra });
const sweep = (db: ReturnType<typeof stubDb>, at: Date = NOW) => runStatementsSweep({ db, getCfg: () => Promise.resolve(CFG), now: () => at });

/** GoHighLevel where the only email carrying the bank link is the request itself, three days ago. */
const QUIET: NonNullable<Parameters<typeof stubFetch>[0]> = [
  [/^GET \/conversations\/search/, () => ({ body: { conversations: [{ id: "conv_1" }] } })],
  [/^GET \/conversations\/conv_1\/messages/, () => ({ body: { messages: { messages: [
    { id: "m_req", direction: "outbound", messageType: "TYPE_EMAIL", dateAdded: ago(3), meta: { email: { messageIds: ["e_req"] } } },
  ] } } })],
  [/^GET \/contacts\/ct_1$/, () => ({ body: { contact: { id: "ct_1", email: "avery@example.com" } } })],
  [/^POST \/conversations\/messages$/, () => ({ body: { messageId: "msg_rem", conversationId: "conv_1", emailMessageId: "e_rem" } })],
];
const sends = (net: ReturnType<typeof stubFetch>) => net.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages");
const reminders = (db: ReturnType<typeof stubDb>) => db.tables.application_statement_reminders;

// ── When ─────────────────────────────────────────────────────────────────────
Deno.test("when: reminder 1 from two days after the request, reminder 2 from five, nothing after eight — and never from a bad date", () => {
  const due = (days: number, hours = 0) => reminderDue(ago(days, hours), NOW);
  assertEquals([due(0), due(1, 23), due(2), due(4, 23), due(5), due(7, 23), due(8), due(30)], [null, null, 1, 1, 2, 2, null, null]);
  assertEquals([reminderDue(null, NOW), reminderDue("not a date", NOW), reminderDue("", NOW)], [null, null, null]);
  // a request stamped in the future is not due
  assertEquals(reminderDue(new Date(NOW.getTime() + 86_400_000).toISOString(), NOW), null);
});

Deno.test("when: a failed request is tried again after an hour, then after six, and never a fourth time", () => {
  const failed = (attempts: number, hoursAgo: number) => retryDue({ attempts, updated_at: ago(0, hoursAgo) }, NOW);
  assertEquals([failed(1, 0.5), failed(1, 1), failed(2, 5), failed(2, 6), failed(3, 100), failed(4, 100)], [false, true, false, true, false, false]);
  assertEquals(retryDue({ attempts: 1, updated_at: "not a date" }, NOW), false);
});

// ── The words ────────────────────────────────────────────────────────────────
Deno.test("reminder email: the subject, four months for every account, the same three ways, the link, the phone, one fee line — no product word, promise or deadline", () => {
  const m = buildStatementsReminderEmail({ firstName: "Avery", businessName: "Juniper Test Bakery LLC", bankUrl: BANK_URL, plaid: true });
  assertEquals(m.subject, "Reminder: your business bank statements");
  for (const body of [m.text, m.html]) {
    assert(body.includes(BANK_URL));
    assert(body.includes(SUPPORT_PHONE));
    assert(body.includes(NO_FEE_LINE));
    assertMatch(body, /the 4 most recent months, for every business account/);
  }
  assertEquals((m.text.match(/We charge no upfront fees/g) ?? []).length, 1);
  // the same three ways, word for word, as the request
  const request = buildStatementsEmail({ firstName: "Avery", businessName: "Juniper Test Bakery LLC", bankUrl: BANK_URL, plaid: true });
  const ways = (t: string) => t.split("\n\n").filter((p) => /^[123]\. /.test(p));
  assertEquals(ways(m.text), ways(request.text));
  assertEquals(ways(m.text).length, 3);
  const words = m.subject + " " + m.text.replace(BANK_URL, "");
  assertNotMatch(words, /\b(loans?|lend\w*|borrow\w*|advance|pre-?approv\w*|approv\w*|guarantee\w*|rates?|credit)\b/i);
  assertNotMatch(words, /\b(expir\w*|deadline|urgent\w*|last chance|final|today|hurry|closing your file|within \d+|24|48|fast|quick\w*|instant\w*)\b/i);
  // it does not tell a merchant who has sent them that they have not
  assertMatch(m.text, /already sent/i);
  // without Plaid the bank connection is not offered
  const noPlaid = buildStatementsReminderEmail({ firstName: null, businessName: null, bankUrl: BANK_URL, plaid: false });
  assertNotMatch(noPlaid.text, /Plaid|Connect your bank/);
  assertEquals(ways(noPlaid.text).length, 2);
  assert(noPlaid.text.startsWith("Hi,"));
});

// ── The switch ───────────────────────────────────────────────────────────────
Deno.test("switch: the reminder is off when false, missing, malformed or unreadable — and then GoHighLevel is not called and nothing is written", async () => {
  for (const [name, tables, extra] of [
    ["false", book({}, { ...SWITCHES, statements_reminder: false }), {}],
    ["missing key", book({}, { start_link: true, statements_request: true }), {}],
    ["not a boolean", book({}, { ...SWITCHES, statements_reminder: "true" }), {}],
    ["no setting row", book({ platform_settings: [{ key: "application_send_mode", value: "universal" }] }), {}],
    ["unreadable", book(), { fail: { "platform_settings:select": "timeout" } }],
    ["legacy mode", book({}, SWITCHES, "legacy"), {}],
  ] as Array<[string, Record<string, Row[]>, Row]>) {
    const db = mkDb(tables, extra);
    const net = stubFetch(QUIET);
    try {
      const r = await sweep(db);
      assertEquals(r.reminders.on, false, name);
      if (name === "legacy mode") assertEquals(r.retries.on, false, "legacy mode: retries were on");
      assertEquals(net.calls.length, 0, `${name}: GoHighLevel was called`);
      assertEquals(db.writes.length, 0, `${name}: something was written`);
    } finally { net.restore(); }
  }
});

Deno.test("nothing due: no GoHighLevel call and no write, whatever is in the table", async () => {
  const db = mkDb(book({ application_statement_requests: [
    request({ request_key: "deal:a", sent_at: ago(1) }),                       // too soon
    request({ request_key: "deal:b", sent_at: ago(9) }),                       // too late
    request({ request_key: "deal:c", state: "skipped" }),                      // never asked
    request({ request_key: "deal:d", state: "claimed" }),                      // not asked yet
    request({ request_key: "deal:e", state: "failed", attempts: 3, updated_at: ago(2) }), // out of tries
    request({ request_key: "deal:f", state: "failed", attempts: 1, updated_at: ago(0, 0.2), created_at: ago(0, 0.2) }), // too soon to retry
  ] }));
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals([r.reminders.on, r.reminders.due, r.retries.due], [true, 0, 0]);
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

// ── Reminders ────────────────────────────────────────────────────────────────
Deno.test("reminder 1: sent once, to where the request went, recorded with GoHighLevel's id — and the next hour sends nothing", async () => {
  const db = mkDb();
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals(r.reminders.results.map((x) => [x.requestKey, x.reminderNo, x.state]), [[KEY, 1, "sent"]], JSON.stringify(r));
    assertEquals(sends(net).length, 1);
    const sent = sends(net)[0].body!;
    assertEquals([sent.contactId, sent.subject], ["ct_1", "Reminder: your business bank statements"]);
    assert(String(sent.html).includes(BANK_URL));
    const row = reminders(db)[0];
    assertEquals([row.reminder_key, row.request_key, row.reminder_no, row.state, row.sent_to_email, row.ghl_contact_id, row.ghl_message_id, row.sent_at],
      [reminderKey(KEY, 1), KEY, 1, "sent", "avery@example.com", "ct_1", "emsg:e_rem", NOW.toISOString()]);
    const note = db.tables.activity_log.find((a) => a.subject === "merchant:email — Reminder: your business bank statements");
    assert(note, "the reminder is not on the deal's timeline");
    assertEquals([note!.interaction_type, note!.entity_type, note!.entity_id], ["email", "deal", IDS.deal]);

    const again = await sweep(db, new Date(NOW.getTime() + 3_600_000));
    assertEquals(again.reminders.due, 0);
    assertEquals(sends(net).length, 1);
    assertEquals(reminders(db).length, 1);
  } finally { net.restore(); }
});

Deno.test("reminder 2 at five days; at most two, ever; and not within a day of our own reminder 1", async () => {
  const db = mkDb(book({ application_statement_requests: [request({ sent_at: ago(5, 1) })], application_statement_reminders: [
    { reminder_key: reminderKey(KEY, 1), request_key: KEY, reminder_no: 1, state: "sent", sent_at: ago(3), attempts: 1, created_at: ago(3), updated_at: ago(3) },
  ] }));
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals(r.reminders.results.map((x) => [x.reminderNo, x.state]), [[2, "sent"]]);
    assertEquals(sends(net).length, 1);
    // every later hour, through the end of the window and past it: nothing
    for (const hours of [1, 24, 48, 72, 24 * 30]) await sweep(db, new Date(NOW.getTime() + hours * 3_600_000));
    assertEquals(sends(net).length, 1);
    assertEquals(reminders(db).length, 2);
  } finally { net.restore(); }

  // reminder 1 went late (4.5 days in): reminder 2 waits a day from it, with no GoHighLevel call
  const late = mkDb(book({ application_statement_requests: [request({ sent_at: ago(5, 1) })], application_statement_reminders: [
    { reminder_key: reminderKey(KEY, 1), request_key: KEY, reminder_no: 1, state: "sent", sent_at: ago(0, 12), attempts: 1, created_at: ago(0, 12), updated_at: ago(0, 12) },
  ] }));
  const net2 = stubFetch(QUIET);
  try {
    const r = await sweep(late);
    assertEquals(r.reminders.due, 0);
    assertEquals(net2.calls.length, 0);
    assertEquals(late.writes.length, 0);
  } finally { net2.restore(); }
});

Deno.test("a request GoHighLevel's own workflow made (found_existing) is reminded too", async () => {
  const db = mkDb(book({ application_statement_requests: [request({ state: "found_existing", source: "ghl_existing", sent_to_email: null })] }));
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals(r.reminders.results.map((x) => x.state), ["sent"]);
    // no address on the request: the merchant record's
    assertEquals(reminders(db)[0].sent_to_email, String(customerRow().email).toLowerCase());
  } finally { net.restore(); }
});

Deno.test("find before send: an email with the bank link in the last 24 hours (the old workflow's reminder) → ours is not sent, and theirs is quoted", async () => {
  const db = mkDb();
  const net = stubFetch([
    [/^GET \/conversations\/conv_1\/messages/, () => ({ body: { messages: { messages: [
      { id: "m_req", direction: "outbound", messageType: "TYPE_EMAIL", dateAdded: ago(3), meta: { email: { messageIds: ["e_req"] } } },
      { id: "m_wf", direction: "outbound", messageType: "TYPE_EMAIL", source: "workflow", dateAdded: ago(0, 5), meta: { email: { messageIds: ["e_wf"] } } },
    ] } } })],
    [/^GET \/conversations\/messages\/email\/e_wf$/, () => ({ body: { emailMessage: { id: "e_wf", subject: "Still need your bank statements", status: "delivered", body: `<p>Upload here: ${BANK_URL}</p>` } } })],
    ...QUIET,
  ]);
  try {
    const r = await sweep(db);
    assertEquals(r.reminders.results.map((x) => x.state), ["found_recent"]);
    assertEquals(sends(net).length, 0);
    const row = reminders(db)[0];
    assertEquals([row.state, row.ghl_message_id, row.sent_at ?? null], ["found_recent", "emsg:e_wf", null]);
    assertMatch(String(row.detail), /Still need your bank statements/);
    // the request's own email, three days old, was not even opened: only the last 24 hours are read
    assert(!net.calls.some((c) => c.path.endsWith("/e_req")));
    // settled: the next hour does not look again
    await sweep(db, new Date(NOW.getTime() + 3_600_000));
    assertEquals(sends(net).length, 0);
    assertEquals(reminders(db).length, 1);
  } finally { net.restore(); }
});

Deno.test("no reminder when statements are on file, the merchant is Do Not Contact, or the deal is closed — each recorded, none emailed", async () => {
  for (const [name, over, want] of [
    ["statements on file", { customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "pending" }] }, /on file/],
    ["do not contact", { customers: [customerRow({ do_not_contact: true })] }, /Do Not Contact/i],
    ["deal closed", { deals: [dealRow({ status: "declined" })] }, /declined/],
  ] as Array<[string, Partial<Record<string, Row[]>>, RegExp]>) {
    const db = mkDb(book(over));
    const net = stubFetch(QUIET);
    try {
      const r = await sweep(db);
      assertEquals(r.reminders.results.map((x) => x.state), ["skipped"], name);
      assertEquals(net.calls.length, 0, `${name}: GoHighLevel was called`);
      assertMatch(String(reminders(db)[0].detail), want, name);
    } finally { net.restore(); }
  }
  // a rejected statement is not a statement on file
  const db = mkDb(book({ customer_documents: [{ id: "d1", customer_id: IDS.customer, document_type: "bank_statement", status: "rejected" }] }));
  const net = stubFetch(QUIET);
  try {
    assertEquals((await sweep(db)).reminders.results.map((x) => x.state), ["sent"]);
  } finally { net.restore(); }
});

Deno.test("unreadable anything = no send, recorded as failed with the reason", async () => {
  const cases: Array<[string, Row, NonNullable<Parameters<typeof stubFetch>[0]>, RegExp]> = [
    ["documents", { fail: { "customer_documents:select": "timeout" } }, QUIET, /bank statements are already on file/],
    ["deal", { fail: { "deals:select": "timeout" } }, QUIET, /deal/],
    ["do-not-contact flag", { fail: { "customers:select": "timeout" } }, QUIET, /./],
    ["identity", { rpc: { merchant_ghl_identity: () => ({ data: null, error: { message: "rpc down" } }) } }, QUIET, /GoHighLevel contacts/],
    ["conversation list", {}, [[/^GET \/conversations\/search/, () => ({ status: 403, body: { message: "no" } })], ...QUIET], /conversation list/],
    ["messages", {}, [[/^GET \/conversations\/conv_1\/messages/, () => ({ status: 403, body: { message: "no" } })], ...QUIET], /messages/],
  ];
  for (const [name, extra, routes, want] of cases) {
    const db = mkDb(book(), extra);
    const net = stubFetch(routes);
    try {
      const r = await sweep(db);
      assertEquals(r.reminders.results.map((x) => x.state), ["failed"], name);
      assertEquals(sends(net).length, 0, `${name}: an email went out`);
      const row = reminders(db)[0];
      assertEquals(row.state, "failed", name);
      assertMatch(String(row.detail), want, name);
      assertMatch(String(row.detail), /Nothing was sent/, name);
      assert(db.tables.activity_log.some((a) => a.subject === "Bank statements reminder NOT sent" && a.interaction_type === "note"), `${name}: no note`);
    } finally { net.restore(); }
  }
  // the reminder record itself unreadable: nobody is emailed, because we cannot tell who already was
  const db = mkDb(book(), { fail: { "application_statement_reminders:select": "timeout" } });
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals([r.reminders.due, sends(net).length, net.calls.length], [0, 0, 0]);
    assertMatch(String(r.reminders.why), /could not be read/);
  } finally { net.restore(); }
});

Deno.test("a failed reminder is tried again the next hour, three times at most — and a refused send is in GoHighLevel's own words", async () => {
  const db = mkDb();
  const net = stubFetch([[/^POST \/conversations\/messages$/, () => ({ status: 400, body: { message: "Email is invalid" } })], ...QUIET]);
  try {
    for (let hour = 0; hour < 6; hour++) await sweep(db, new Date(NOW.getTime() + hour * 3_600_000));
    assertEquals(sends(net).length, 3, "tried more than three times");
    const row = reminders(db)[0];
    // out of tries: no longer counted as due, and refused again if asked for directly
    const after = await sweep(db, new Date(NOW.getTime() + 7 * 3_600_000));
    assertEquals(after.reminders.due, 0);
    const direct = await sendStatementsReminder({ db, getCfg: () => Promise.resolve(CFG), now: () => new Date(NOW.getTime() + 8 * 3_600_000) }, db.tables.application_statement_requests[0], 1);
    assertEquals([direct.state, sends(net).length, row.attempts], ["failed", 3, 3]);
    assertEquals([reminders(db).length, row.state, row.attempts], [1, "failed", 3]);
    assertMatch(String(row.detail), /GoHighLevel said: “Email is invalid”/);
  } finally { net.restore(); }
  // and when GoHighLevel recovers on the second hour, exactly one goes out
  const db2 = mkDb();
  let refuse = true;
  const net2 = stubFetch([[/^POST \/conversations\/messages$/, () => refuse ? ({ status: 400, body: { message: "no" } }) : ({ body: { messageId: "m", emailMessageId: "e_rem" } })], ...QUIET]);
  try {
    await sweep(db2);
    refuse = false;
    for (let hour = 1; hour < 4; hour++) await sweep(db2, new Date(NOW.getTime() + hour * 3_600_000));
    assertEquals(net2.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages").length, 2);
    assertEquals([reminders(db2)[0].state, reminders(db2)[0].attempts], ["sent", 2]);
  } finally { net2.restore(); }
});

Deno.test("two sweeps at once send one reminder: the claim is the lock", async () => {
  const db = mkDb(book({ application_statement_reminders: [
    { reminder_key: reminderKey(KEY, 1), request_key: KEY, reminder_no: 1, state: "claimed", attempts: 1, created_at: ago(0, 0.01), updated_at: ago(0, 0.01) },
  ] }));
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals([r.reminders.due, sends(net).length], [0, 0]);
  } finally { net.restore(); }
});

// ── Retrying a failed request ────────────────────────────────────────────────
const FAILED = request({ state: "failed", source: null, sent_at: null, sent_to_email: null, ghl_message_id: null, detail: "GoHighLevel refused the send.", attempts: 1, created_at: ago(0, 3), updated_at: ago(0, 3), signed_at: ago(0, 3) });

Deno.test("retry: a failed request is sent by the sweep, under the request switch — even with the reminder switched off", async () => {
  const db = mkDb(book({ application_statement_requests: [FAILED] }, { ...SWITCHES, statements_reminder: false }));
  const net = stubFetch(QUIET);
  try {
    const r = await sweep(db);
    assertEquals(r.retries.results.map((x) => [x.requestKey, x.state]), [[KEY, "sent"]], JSON.stringify(r));
    assertEquals(sends(net).length, 1);
    assertEquals(sends(net)[0].body!.subject, "Next step: your business bank statements");
    const row = db.tables.application_statement_requests[0];
    assertEquals([row.state, row.attempts, row.ghl_message_id], ["sent", 2, "emsg:e_rem"]);
    // nothing left to retry
    assertEquals((await sweep(db, new Date(NOW.getTime() + 7 * 3_600_000))).retries.due, 0);
    assertEquals(sends(net).length, 1);
  } finally { net.restore(); }
});

Deno.test("retry: three attempts in all, an hour then six hours apart — and off with the request switch", async () => {
  const db = mkDb(book({ application_statement_requests: [FAILED] }));
  const net = stubFetch([[/^POST \/conversations\/messages$/, () => ({ status: 400, body: { message: "no" } })], ...QUIET]);
  try {
    for (let hour = 0; hour < 30; hour++) await sweep(db, new Date(NOW.getTime() + hour * 3_600_000));
    assertEquals(sends(net).length, 2, "attempt 1 was the original; two retries make three");
    assertEquals([db.tables.application_statement_requests[0].state, db.tables.application_statement_requests[0].attempts], ["failed", 3]);
  } finally { net.restore(); }

  const off = mkDb(book({ application_statement_requests: [FAILED] }, { ...SWITCHES, statements_request: false }));
  const net2 = stubFetch(QUIET);
  try {
    const r = await sweep(off);
    assertEquals([r.retries.on, net2.calls.length, off.writes.length], [false, 0, 0]);
  } finally { net2.restore(); }
});

Deno.test("retry: a request that failed more than a week ago is left for a person", async () => {
  const db = mkDb(book({ application_statement_requests: [{ ...FAILED, created_at: ago(8), updated_at: ago(8) }] }));
  const net = stubFetch(QUIET);
  try {
    assertEquals([(await sweep(db)).retries.due, net.calls.length], [0, 0]);
  } finally { net.restore(); }
});
