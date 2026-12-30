// deno test --allow-read supabase/functions/_shared/applicationCutover.test.ts
//
// The cutover: once application_send_mode leaves "legacy", nothing may enrol a
// merchant into the old application workflows. The staff sender refuses, the
// setter's one-press sends the application link instead, and the portal hands the
// merchant their own link. Invented people only.

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { readApplicationSendMode } from "./applicationSendMode.ts";
import {
  OLD_SENDER_RETIRED_MESSAGE, oldSenderRefusal, peekForContact, portalApplicationLink, sendApplicationForContact,
} from "./applicationCutover.ts";
import { sendPrefillApplication } from "./application-fields.ts";
import { verifyToken } from "./applicationLink.ts";
import { CFG, customerRow, dealRow, fullApp, HEALTHY_MAIL, IDS, linkRow, NOW, SECRET, seed, stubDb, stubFetch, type Row } from "./applicationLink.testkit.ts";

const mode = (value: unknown) => [{ key: "application_send_mode", value }];
const book = (m: unknown, over: Partial<Record<string, Row[]>> = {}) => seed({
  platform_settings: m === undefined ? [] : mode(m),
  customers: [customerRow({ user_id: "user-portal-1" })], deals: [dealRow()], mca_applications: [fullApp()], application_links: [],
  ...over,
});
const HITS = { customer_ids_for_ghl: () => ({ data: [{ key: "ct_1", kind: "contact", customer_id: IDS.customer, business_name: "Juniper Test Bakery LLC" }], error: null }) };
const deps = (db: ReturnType<typeof stubDb>, secret: string | null = SECRET) => ({ db, secret, now: () => NOW, getCfg: () => Promise.resolve(CFG) });
const OLD_WORKFLOWS = /076bee21|afc21762|cdc8dbfa|d95c0cd1|1958a48a/;
const enrolments = (net: ReturnType<typeof stubFetch>) => net.calls.filter((c) => c.method === "POST" && /\/workflow\//.test(c.path));
const SENDS: typeof HEALTHY_MAIL = [[/^POST \/conversations\/messages$/, () => ({ body: { messageId: "msg_1", conversationId: "conv_1", emailMessageId: "emsg_1" } })], ...HEALTHY_MAIL];
const mails = (net: ReturnType<typeof stubFetch>) => net.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages");

// ── The mode, read on the server ─────────────────────────────────────────────
Deno.test("mode: read as written; missing, malformed or unreadable is legacy", async () => {
  assertEquals(await readApplicationSendMode(stubDb(book("universal"))), "universal");
  assertEquals(await readApplicationSendMode(stubDb(book("both"))), "both");
  assertEquals(await readApplicationSendMode(stubDb(book("legacy"))), "legacy");
  for (const v of [undefined, null, "", "UNIVERSAL", true, { mode: "universal" }]) assertEquals(await readApplicationSendMode(stubDb(book(v))), "legacy", JSON.stringify(v));
  assertEquals(await readApplicationSendMode(stubDb(book("universal"), { fail: { "platform_settings:select": "timeout" } })), "legacy");
});

// ── 1. The staff sender (push-application-to-ghl) ────────────────────────────
Deno.test("staff sender: refused in universal with words the screen can show; untouched in legacy, both, and when the mode cannot be read", async () => {
  assertEquals(await oldSenderRefusal(stubDb(book("universal"))), { ok: false, error: OLD_SENDER_RETIRED_MESSAGE, reason: "old_sender_retired" });
  assertEquals(OLD_SENDER_RETIRED_MESSAGE, "Applications now go out from the Application button. Reload this page.");
  assertEquals(await oldSenderRefusal(stubDb(book("legacy"))), null);
  assertEquals(await oldSenderRefusal(stubDb(book("both"))), null);
  assertEquals(await oldSenderRefusal(stubDb(book(undefined))), null);
  assertEquals(await oldSenderRefusal(stubDb(book("universal"), { fail: { "platform_settings:select": "timeout" } })), null);
});

Deno.test("staff sender: the function asks before it loads the deal, writes anything or enrols — and a field-only save is not refused", async () => {
  const src = await Deno.readTextFile(new URL("../push-application-to-ghl/index.ts", import.meta.url));
  const gate = src.indexOf("await oldSenderRefusal(db)");
  assert(gate > 0, "push-application-to-ghl does not ask oldSenderRefusal");
  assertMatch(src.slice(gate - 200, gate), /if \(!fieldsOnly\)/);
  for (const later of ["enrollWithRetry(cfg", "getGhlConfig(db)", ".from(\"mca_applications\").update(", "/workflow/"]) {
    const at = src.indexOf(later);
    assert(at > gate, `"${later}" comes before the gate`);
  }
  // sent as a readable 200 { error } — every caller throws on data.error
  assertMatch(src.slice(gate, gate + 200), /return json\(retired\)/);
});

// ── 2. The setter's one press ────────────────────────────────────────────────
Deno.test("setter press, universal: the merchant's application link is emailed — no old workflow — and the answer is read back", async () => {
  for (const m of ["universal", "both"]) {
    const db = stubDb(book(m), { rpc: HITS });
    const net = stubFetch([
      [/^GET \/conversations\/messages\/email\/emsg_1$/, () => ({ body: { emailMessage: { id: "emsg_1", status: "delivered" } } })],
      ...SENDS,
    ]);
    try {
      const r = await sendApplicationForContact(deps(db), CFG, "ct_1");
      assertEquals([r.ok, r.flow], [true, "application_link"], JSON.stringify(r));
      assertEquals(enrolments(net).length, 0, `${m}: enrolled into a workflow`);
      assert(!net.calls.some((c) => OLD_WORKFLOWS.test(c.path)), `${m}: touched an old workflow`);
      assertEquals(mails(net).length, 1);
      const link = db.tables.application_links[0];
      assert(String(mails(net)[0].body!.html).includes("https://my.mfunding.net/application/"));
      // read back: the address and delivery come from the stored row and GoHighLevel's record
      assertEquals(r.sent_to, link.sent_to_email);
      assertEquals(r.delivery, "confirmed");
      assertMatch(String(r.message), /application link/i);
      assertMatch(String(r.message), new RegExp(String(link.sent_to_email)));
      assertMatch(String(r.message), /GoHighLevel email record status: delivered/);
      assertEquals(db.tables.deals[0].status, "application_sent");
    } finally { net.restore(); }
  }
});

Deno.test("setter press, universal: GoHighLevel has no delivery verdict yet → said as accepted, not as delivered", async () => {
  const db = stubDb(book("universal"), { rpc: HITS });
  const net = stubFetch([
    [/^GET \/conversations\/messages\/email\/emsg_1$/, () => ({ body: { emailMessage: { id: "emsg_1", status: "pending" } } })],
    ...SENDS,
  ]);
  try {
    const r = await sendApplicationForContact(deps(db), CFG, "ct_1");
    assertEquals([r.ok, r.delivery], [true, "unconfirmed"]);
    assertMatch(String(r.message), /accepted/i);
    assert(!/\bdelivered to\b/i.test(String(r.message)));
  } finally { net.restore(); }
});

Deno.test("setter press, universal: refused plainly, with nothing sent, when the contact cannot be tied to one deal with an application", async () => {
  const cases: Array<[string, Record<string, Row[]>, Row, RegExp]> = [
    ["no merchant", book("universal"), { rpc: { customer_ids_for_ghl: () => ({ data: [], error: null }) } }, /no merchant record/i],
    ["two merchants", book("universal"), { rpc: { customer_ids_for_ghl: () => ({ data: [
      { key: "ct_1", kind: "contact", customer_id: IDS.customer }, { key: "ct_1", kind: "contact", customer_id: "another-customer" }] , error: null }) } }, /more than one merchant/i],
    ["lookup unreadable", book("universal"), { rpc: { customer_ids_for_ghl: () => ({ data: null, error: { message: "rpc down" } }) } }, /could not (look up|read)/i],
    ["no deal", book("universal", { deals: [] }), { rpc: HITS }, /no open deal/i],
    ["deal closed", book("universal", { deals: [dealRow({ status: "declined" })] }), { rpc: HITS }, /no open deal/i],
    ["deals unreadable", book("universal"), { rpc: HITS, fail: { "deals:select": "timeout" } }, /could not read/i],
    ["no application", book("universal", { mca_applications: [] }), { rpc: HITS }, /no application has been started/i],
    ["do not contact", book("universal", { customers: [customerRow({ do_not_contact: true })] }), { rpc: HITS }, /do not contact/i],
  ];
  for (const [name, tables, extra, want] of cases) {
    const db = stubDb(tables, extra);
    const net = stubFetch(HEALTHY_MAIL);
    try {
      const r = await sendApplicationForContact(deps(db), CFG, "ct_1");
      assertEquals(r.ok, false, name);
      assertMatch(String(r.error), want, name);
      assertMatch(String(r.error), /nothing was sent|no application was sent|not sent/i, name);
      assertEquals(mails(net).length + enrolments(net).length, 0, `${name}: something went out`);
    } finally { net.restore(); }
  }
  // answers still missing: the list is passed through for the page to print
  const db = stubDb(book("universal", { mca_applications: [fullApp("advance", { owner_email: null })] }), { rpc: HITS });
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await sendApplicationForContact(deps(db), CFG, "ct_1");
    assertEquals(r.ok, false);
    assert((r.missing_fields ?? []).length > 0, "the missing answers were not listed");
    assertEquals(mails(net).length, 0);
  } finally { net.restore(); }
  // no link secret configured: refused, nothing sent
  const net2 = stubFetch(HEALTHY_MAIL);
  try {
    const r = await sendApplicationForContact(deps(stubDb(book("universal"), { rpc: HITS }), null), CFG, "ct_1");
    assertEquals([r.ok, mails(net2).length], [false, 0]);
  } finally { net2.restore(); }
});

Deno.test("setter press, legacy or unreadable mode: the old 04B path runs exactly as before; outside legacy the old sender itself refuses", async () => {
  // The old path's first act is to fetch the contact; the new path's is our own lookup.
  for (const [name, tables, extra] of [
    ["legacy", book("legacy"), {}],
    ["no setting", book(undefined), {}],
    ["unreadable", book("universal"), { fail: { "platform_settings:select": "timeout" } }],
  ] as Array<[string, Record<string, Row[]>, Row]>) {
    const db = stubDb(tables, { rpc: HITS, ...extra });
    const net = stubFetch([[/^GET \/contacts\/ct_1$/, () => ({ status: 404, body: { message: "gone" } })]]);
    try {
      const r = await sendApplicationForContact(deps(db), CFG, "ct_1");
      assertEquals(r.flow ?? null, null, name);
      assertEquals(r.expected_template, "04B MCA PREFILL", name);
      assertMatch(String(r.error), /Could not fetch GHL contact/, name);
      assertEquals(db.tables.application_links.length, 0, name);
    } finally { net.restore(); }
  }
  for (const m of ["universal", "both"]) {
    const net = stubFetch([]);
    try {
      const r = await sendPrefillApplication(CFG, stubDb(book(m)) as never, "ct_1");
      assertEquals([r.ok, r.status], [false, 409], m);
      assertMatch(String(r.error), /NOT sent/, m);
      assertEquals(net.calls.length, 0, `${m}: the old sender called GoHighLevel`);
    } finally { net.restore(); }
  }
});

Deno.test("setter peek never sends: outside legacy it names the address the link will go to, or says why it cannot", async () => {
  const db = stubDb(book("universal"), { rpc: HITS });
  const net = stubFetch([]);
  try {
    const p = await peekForContact(deps(db), CFG, "ct_1");
    assertEquals([p.ok, p.flow, p.email, p.business], [true, "application_link", fullApp().owner_email, fullApp().business_legal_name]);
    assertEquals([net.calls.length, db.writes.length], [0, 0]);
    const none = await peekForContact(deps(stubDb(book("universal", { mca_applications: [] }), { rpc: HITS })), CFG, "ct_1");
    assertEquals(none.ok, false);
    assertMatch(String(none.error), /no application has been started/i);
  } finally { net.restore(); }
});

// ── 3. The portal ────────────────────────────────────────────────────────────
Deno.test("portal, universal: the merchant gets their own application link — made once, reused after, no email, no old template", async () => {
  const db = stubDb(book("universal"));
  const net = stubFetch([]);
  try {
    const r = await portalApplicationLink(deps(db), "user-portal-1");
    assertEquals([r.handled, r.ok], [true, true], JSON.stringify(r));
    assertMatch(String(r.url), /^https:\/\/my\.mfunding\.net\/application\//);
    const link = db.tables.application_links[0];
    assertEquals(await verifyToken(SECRET, String(r.url).split("/application/")[1]), link.id);
    assertEquals([link.deal_id, link.customer_id, link.sent_at ?? null], [IDS.deal, IDS.customer, null]);
    const again = await portalApplicationLink(deps(db), "user-portal-1");
    assertEquals(again.url, r.url);
    assertEquals(db.tables.application_links.length, 1);
    assertEquals(net.calls.length, 0, "the portal path called GoHighLevel");
  } finally { net.restore(); }

  // a finished application: the same link (its page shows sign / statements), not a second one
  const done = stubDb(book("universal", { application_links: [linkRow({ completed_at: "2026-12-28T10:00:00Z" })] }));
  const r2 = await portalApplicationLink(deps(done), "user-portal-1");
  assertEquals([r2.ok, done.tables.application_links.length], [true, 1]);
  assertEquals(await verifyToken(SECRET, String(r2.url).split("/application/")[1]), IDS.link);
});

Deno.test("portal, universal: someone else's account, no application, an unreadable record or no secret → a plain message, never the old template", async () => {
  for (const [name, tables, extra, user, secret, want] of [
    ["not their merchant", book("universal"), {}, "someone-else", SECRET, /couldn't find your account/],
    ["no application", book("universal", { mca_applications: [] }), {}, "user-portal-1", SECRET, /hasn't been started/],
    ["customers unreadable", book("universal"), { fail: { "customers:select": "timeout" } }, "user-portal-1", SECRET, /couldn't check your account just now/],
    ["no secret", book("universal"), {}, "user-portal-1", null, /couldn't open your application/],
  ] as Array<[string, Record<string, Row[]>, Row, string, string | null, RegExp]>) {
    const db = stubDb(tables, extra);
    const r = await portalApplicationLink(deps(db, secret), user);
    assertEquals([r.handled, r.ok, r.url ?? null], [true, false, null], name);
    assertMatch(String(r.message), want, name);
    assertEquals(db.tables.application_links.length, 0, name);
  }
});

Deno.test("portal, legacy or unreadable mode: not handled here — the old function carries on as before", async () => {
  for (const [tables, extra] of [[book("legacy"), {}], [book(undefined), {}], [book("universal"), { fail: { "platform_settings:select": "timeout" } }]] as Array<[Record<string, Row[]>, Row]>) {
    const db = stubDb(tables, extra);
    const r = await portalApplicationLink(deps(db), "user-portal-1");
    assertEquals(r.handled, false);
    assertEquals(db.writes.length, 0);
  }
  const src = await Deno.readTextFile(new URL("../request-blank-application/index.ts", import.meta.url));
  const gate = src.indexOf("await portalApplicationLink(");
  assert(gate > 0 && gate < src.indexOf("/proposals/templates/send"), "the old template can be sent before the mode is asked");
  assertMatch(src.slice(gate, gate + 200), /if \(cut\.handled\) \{\s+const \{ handled: _handled, \.\.\.out \} = cut;\s+return json\(out\);/);
});

// ── The no-login door is narrow ──────────────────────────────────────────────
Deno.test("no-login caller: may only send; and neither HTTP door that takes a staff login ever opens it", async () => {
  const { handleApplicationLink } = await import("./applicationLink.ts");
  for (const action of ["status", "revoke", "saveOwner2"]) {
    const db = stubDb(book("universal", { application_links: [linkRow()] }));
    const r = await handleApplicationLink({ ...deps(db), system: { label: "test" } }, { authHeader: null, body: { action, dealId: IDS.deal } });
    assertEquals([r.status, (r.body as Row).ok], [403, false], action);
    assertEquals(db.writes.length, 0, action);
  }
  // without it, no login is still refused
  const r = await handleApplicationLink(deps(stubDb(book("universal"))), { authHeader: null, body: { action: "send", dealId: IDS.deal } });
  assertEquals((r.body as Row).ok, false);
  for (const fn of ["application-link", "application-page"]) {
    const src = await Deno.readTextFile(new URL(`../${fn}/index.ts`, import.meta.url));
    assert(!/\bsystem\s*:/.test(src), `${fn} sets the no-login caller`);
  }
});
