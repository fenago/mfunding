// Tests for the application link: the token, and the staff side (send / status / revoke / saveOwner2).
// Run: deno test --allow-read supabase/functions/_shared/applicationLink.test.ts
// Invented people only; GoHighLevel is a recording stand-in (see applicationLink.testkit.ts).

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import {
  buildLinkEmail, gatesFor, answersForRow, handleApplicationLink, linkState, linkUrl, mergeOwner2, publicGapsFor, tokenFor, verifyToken,
} from "./applicationLink.ts";
import {
  CFG, customerRow, dealRow, fullApp, getCfg, HEALTHY_MAIL, IDS, linkRow, now, NOW, SECRET, seed, stubDb, stubFetch,
  type Row,
} from "./applicationLink.testkit.ts";
import { ALL_PRODUCTS } from "./universalApp/definition.ts";
import { maskBankLinkTokens, redactForLog } from "./ghl.ts";

const call = (db: ReturnType<typeof stubDb>, body: Row, as: string = IDS.admin, secret: string | null = SECRET) =>
  handleApplicationLink({ db, secret, now, getCfg }, { authHeader: `Bearer ${as}`, body });

// ── Fixture sanity: if this fails, every "refuses when…" test below proves nothing ──
Deno.test("fixture: a full application passes qualify, send and sign for every product", () => {
  for (const p of ALL_PRODUCTS) {
    const gates = gatesFor({ ...answersForRow(fullApp(p)), broker_disclosure_ack: true }, p, NOW);
    for (const stage of ["qualify", "send", "sign"]) {
      const g = gates.find((x) => x.stage === stage)!;
      assertEquals(g.missingFields.map((f) => f.key), [], `${p} ${stage}`);
    }
  }
});

// ── Token ────────────────────────────────────────────────────────────────────
Deno.test("token: a good token verifies to its link id", async () => {
  const t = await tokenFor(SECRET, IDS.link);
  assertEquals(await verifyToken(SECRET, t), IDS.link);
  assertEquals(await linkUrl(SECRET, IDS.link), `https://my.mfunding.net/application/${t}`);
});

Deno.test("token: tampered, truncated, re-pointed, wrong-secret and malformed tokens are all rejected", async () => {
  const t = await tokenFor(SECRET, IDS.link);
  const [id, sig] = t.split(".");
  const flipped = sig.slice(0, -2) + (sig.at(-2) === "A" ? "B" : "A") + sig.at(-1);
  const bad: unknown[] = [
    `${id}.${flipped}`,                       // signature tampered
    `${id}.${sig.slice(0, -1)}`,              // truncated by one character
    `${id}.${sig.slice(0, 20)}`,              // truncated hard
    `${id}.`, id, `.${sig}`,                  // a part missing
    `${IDS.deal}.${sig}`,                     // a real signature moved onto another id
    `${id}.${sig}.extra`, `${t} `, "", "not-a-token", null, undefined, 42, { token: t },
    `${id}.${sig}${"A".repeat(300)}`,
  ];
  for (const b of bad) assertEquals(await verifyToken(SECRET, b), null, `accepted: ${String(b)}`);
  assertEquals(await verifyToken("a-different-secret", t), null);
  assertEquals(await verifyToken("", t), null);
  assertEquals(await verifyToken(null, t), null);
});

Deno.test("link state: revoked beats completed beats expired", () => {
  assertEquals(linkState(null, NOW), "none");
  assertEquals(linkState(linkRow(), NOW), "open");
  assertEquals(linkState(linkRow({ expires_at: "2026-12-29T14:59:59Z" }), NOW), "expired");
  assertEquals(linkState(linkRow({ expires_at: null }), NOW), "expired");
  assertEquals(linkState(linkRow({ completed_at: "2026-12-28T01:00:00Z" }), NOW), "completed");
  assertEquals(linkState(linkRow({ completed_at: "2026-12-28T01:00:00Z", revoked_at: "2026-12-28T02:00:00Z" }), NOW), "revoked");
});

Deno.test("logs: the token is masked wherever a failed GoHighLevel call would log the email", async () => {
  const url = await linkUrl(SECRET, IDS.link);
  const m = buildLinkEmail({ firstName: "Avery", url, gapCount: 0 });
  const logged = JSON.stringify(redactForLog({ type: "Email", html: m.html, message: m.text }));
  const sig = url.split(".").at(-1)!;
  assert(!logged.includes(sig), "the signature reached the log");
  assert(!logged.includes(IDS.link), "the link id reached the log");
  assert(logged.includes("/application/[redacted-token]"));
  assertEquals(maskBankLinkTokens("see /application/status and /application/"), "see /application/status and /application/");
});

// ── The email ────────────────────────────────────────────────────────────────
Deno.test("email: the link email never says loan, lend or borrow, for any gap count", () => {
  for (const gapCount of [0, 1, 7]) {
    const m = buildLinkEmail({ firstName: "Avery", businessName: "Juniper Test Bakery LLC", url: "https://my.mfunding.net/application/x.y", gapCount });
    for (const part of [m.subject, m.text, m.html]) {
      assert(!/\bloan|lend|borrow|\bdebt\b|interest rate/i.test(part), `lending word in: ${part.slice(0, 80)}`);
    }
    assert(m.text.includes("https://my.mfunding.net/application/x.y"));
    assert(m.html.includes("https://my.mfunding.net/application/x.y"));
  }
  assertMatch(buildLinkEmail({ url: "u", gapCount: 1 }).text, /is 1 short question left/);
  assertMatch(buildLinkEmail({ url: "u", gapCount: 0 }).text, /review it and sign/);
});

// ── send ─────────────────────────────────────────────────────────────────────
Deno.test("send: emails the link, records it, and moves the deal to Application Sent", async () => {
  const db = stubDb(seed());
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.status, 200);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.sentTo, "avery@example.com");
    assertEquals(r.body.delivery, "unconfirmed");
    assertEquals(r.body.warnings, undefined);

    const link = db.tables.application_links[0];
    assertEquals(db.tables.application_links.length, 1);
    assertEquals(r.body.url, await linkUrl(SECRET, String(link.id)));
    assertEquals(link.sent_to_email, "avery@example.com");
    assertEquals(link.sent_at, NOW.toISOString());
    assertEquals(link.ghl_message_id, "msg:msg_1");
    assertEquals(link.expires_at, "2027-01-12T15:00:00.000Z"); // 14 days

    const sends = net.calls.filter((c) => c.method === "POST" && c.path === "/conversations/messages");
    assertEquals(sends.length, 1);
    assertEquals(sends[0].body?.type, "Email");
    assertEquals(sends[0].body?.contactId, "ct_1");
    assert(String(sends[0].body?.html).includes(String(r.body.url)));
    assert(!/\bloan/i.test(JSON.stringify(sends[0].body)), "the advance email says loan");
    // Email only: nothing was sent as SMS, and no document was created.
    assert(!net.calls.some((c) => c.body?.type === "SMS" || c.path.startsWith("/proposals")));

    const deal = db.tables.deals[0];
    assertEquals(deal.status, "application_sent");
    assertEquals(deal.application_sent_at, NOW.toISOString());
    assertEquals(deal.application_sent_by, IDS.admin);
    assertEquals(r.body.stageMoved, true);
    assertEquals(db.tables.mca_applications[0].sent_by, IDS.admin);

    const log = db.tables.activity_log[0];
    assertEquals(log.entity_type, "deal");
    assertEquals(log.interaction_type, "email");
    assertMatch(String(log.subject), /^merchant:email — /);
  } finally { net.restore(); }
});

Deno.test("send: refuses a Do Not Contact merchant — no email, no link, no stage move", async () => {
  const db = stubDb(seed({ customers: [customerRow({ do_not_contact: true, do_not_contact_reason: "asked us to stop" })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "do_not_contact");
    assertEquals(r.body.do_not_contact, true);
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 0);
    assertEquals(db.tables.deals[0].status, "qualifying");
  } finally { net.restore(); }
});

Deno.test("send: a Do Not Contact flag that cannot be read is a refusal, not a pass", async () => {
  const db = stubDb(seed({ customers: [] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "dnd_unreadable");
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

Deno.test("send: refuses when Qualify or Send is not ready, naming what is missing", async () => {
  const db = stubDb(seed({ mca_applications: [fullApp("advance", { monthly_revenue: null, owner_email: null })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "not_ready");
    const missing = r.body.missing as string[];
    assertEquals(missing.length, 2);
    assert(missing.some((m) => /revenue/i.test(m)), `missing: ${missing}`);
    assert(missing.some((m) => /email/i.test(m)), `missing: ${missing}`);
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

Deno.test("send: a Sign-step gap does NOT block sending — those are the merchant's questions", async () => {
  const db = stubDb(seed({ mca_applications: [fullApp("advance", { ein: null, owner_ssn: null })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    // the tax ID is the merchant's question; the SSN is not a question at all (typed on the document)
    assertEquals(r.body.gapCount, 1);
    assert(typeof r.body.gapLine === "string" && (r.body.gapLine as string).length > 0);
  } finally { net.restore(); }
});

Deno.test("send: refuses an unconfirmed product (never assumes an advance) and a product it does not cover", async () => {
  for (const patch of [{ product_confirmed_at: null }, { product_requested: "asset_backed" }]) {
    const db = stubDb(seed({ mca_applications: [fullApp("advance", patch)] }));
    const net = stubFetch(HEALTHY_MAIL);
    try {
      const r = await call(db, { action: "send", dealId: IDS.deal });
      assertEquals(r.body.ok, false);
      assertEquals(r.body.reason, "lane_required");
      assertEquals(net.calls.length, 0);
      assertEquals(db.writes.length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("send: reuses the deal's open link and refreshes its life", async () => {
  const db = stubDb(seed({ application_links: [linkRow({ expires_at: "2026-12-30T00:00:00Z", open_count: 3 })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.reusedLink, true);
    assertEquals(db.tables.application_links.length, 1);
    assertEquals(r.body.url, await linkUrl(SECRET, IDS.link));
    assertEquals(db.tables.application_links[0].expires_at, "2027-01-12T15:00:00.000Z");
    assertEquals(db.tables.application_links[0].open_count, 3);
  } finally { net.restore(); }
});

Deno.test("send: a revoked or completed link is not reused — a new one is made", async () => {
  const db = stubDb(seed({ application_links: [linkRow({ revoked_at: "2026-12-28T05:00:00Z" })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.reusedLink, false);
    assertEquals(db.tables.application_links.length, 2);
    assert(r.body.url !== await linkUrl(SECRET, IDS.link));
  } finally { net.restore(); }
});

Deno.test("send: a closer is limited to their own deal; processors and other staff are not", async () => {
  const net = stubFetch(HEALTHY_MAIL);
  try {
    // not theirs
    let db = stubDb(seed());
    let r = await call(db, { action: "send", dealId: IDS.deal }, IDS.closer);
    assertEquals(r.status, 403);
    assertEquals(db.writes.length, 0);
    assertEquals(net.calls.length, 0);
    assert(!db.reads.includes("mca_applications"), "read the application before refusing");
    // status and revoke are held to the same rule
    assertEquals((await call(db, { action: "status", dealId: IDS.deal }, IDS.closer)).status, 403);
    assertEquals((await call(db, { action: "revoke", dealId: IDS.deal }, IDS.closer)).status, 403);

    // theirs
    db = stubDb(seed(), { rpc: { closer_owns_deal: (a) => ({ data: a.uid === IDS.closer && a.d_id === IDS.deal, error: null }) } });
    r = await call(db, { action: "send", dealId: IDS.deal }, IDS.closer);
    assertEquals(r.body.ok, true);
    assertEquals(db.tables.deals[0].application_sent_by, IDS.closer);

    // a processor
    db = stubDb(seed(), { rpc: { is_processor: () => ({ data: true, error: null }) } });
    assertEquals((await call(db, { action: "send", dealId: IDS.deal }, IDS.closer)).body.ok, true);

    // an employee is admitted; a merchant login and no login are not
    db = stubDb(seed());
    assertEquals((await call(db, { action: "send", dealId: IDS.deal }, IDS.employee)).body.ok, true);
    db = stubDb(seed());
    assertEquals((await call(db, { action: "send", dealId: IDS.deal }, IDS.merchantUser)).status, 403);
    assertEquals((await call(db, { action: "send", dealId: IDS.deal }, "nobody")).status, 401);
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

Deno.test("send: never moves a deal backward, and keeps the first sent stamp", async () => {
  const db = stubDb(seed({ deals: [dealRow({ status: "submitted", application_sent_at: "2026-12-10T00:00:00Z", application_sent_by: IDS.closer })] }));
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.stageMoved, false);
    assertEquals(db.tables.deals[0].status, "submitted");
    assertEquals(db.tables.deals[0].application_sent_at, "2026-12-10T00:00:00Z");
    assertEquals(db.tables.deals[0].application_sent_by, IDS.closer);
  } finally { net.restore(); }
});

Deno.test("send: when GoHighLevel refuses the email, nothing is stamped as sent", async () => {
  const db = stubDb(seed());
  const net = stubFetch([
    HEALTHY_MAIL[0], HEALTHY_MAIL[1],
    [/^POST \/conversations\/messages$/, () => ({ status: 400, body: { message: "Contact's email is invalid" } })],
  ]);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, false);
    assertEquals(r.body.reason, "email_failed");
    assertMatch(String(r.body.message), /Contact's email is invalid/);
    assertEquals(db.tables.application_links[0].sent_at ?? null, null);
    assertEquals(db.tables.deals[0].status, "qualifying");
    assertEquals(db.tables.deals[0].application_sent_at, null);
    assertEquals(db.tables.activity_log.length, 0);
  } finally { net.restore(); }
});

Deno.test("send: a failed bookkeeping write after the email went out is a warning, not 'not sent'", async () => {
  const db = stubDb(seed(), { fail: { "deals:update": "simulated outage" } });
  const net = stubFetch(HEALTHY_MAIL);
  try {
    const r = await call(db, { action: "send", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    assertEquals(r.body.stageMoved, false);
    assert((r.body.warnings as string[]).some((w) => /not moved to Application Sent: simulated outage/.test(w)));
  } finally { net.restore(); }
});

Deno.test("no secret: every action refuses and nothing is written or sent", async () => {
  for (const action of ["send", "status", "revoke"]) {
    const db = stubDb(seed({ application_links: [linkRow()] }));
    const net = stubFetch(HEALTHY_MAIL);
    try {
      for (const secret of [null, ""]) {
        const r = await call(db, { action, dealId: IDS.deal }, IDS.admin, secret);
        assertEquals(r.status, 503);
        assertEquals(r.body.reason, "not_configured");
        assertMatch(String(r.body.message), /APPLICATION_LINK_SECRET/);
      }
      assertEquals(db.writes.length, 0);
      assertEquals(net.calls.length, 0);
    } finally { net.restore(); }
  }
});

Deno.test("bad requests: unknown action and a missing deal id are 400", async () => {
  const db = stubDb(seed());
  assertEquals((await call(db, { action: "delete", dealId: IDS.deal })).status, 400);
  assertEquals((await call(db, { action: "send" })).status, 400);
  assertEquals((await call(db, { action: "send", dealId: "not-a-uuid" })).status, 400);
});

Deno.test("the SSN is never one of the merchant's questions, and the four column answers are read from the row", () => {
  for (const p of ALL_PRODUCTS) {
    for (const ssn of [null, "", "1234", "12345"]) {
      const gaps = publicGapsFor(answersForRow(fullApp(p, { owner_ssn: ssn, ein: null })), p);
      assertEquals(gaps.map((g) => g.key), ["ein"], `${p} / ${JSON.stringify(ssn)}`);
      assert(!JSON.stringify(gaps).toLowerCase().includes("ssn"));
    }
  }
  const a = answersForRow({ ...fullApp("advance"), funding_timeline: "This week", time_in_business_months: 14, bitty_industry: "Bakeries", business_checking_account: true });
  assertEquals([a.funding_timeline, a.time_in_business_months, a.bitty_industry, a.business_checking_account], ["This week", 14, "Bakeries", true]);
});

// ── saveOwner2 ───────────────────────────────────────────────────────────────
const STORED_OWNER2 = { first: "Robin", last: "Sample", title: "CFO", ssn: "900-66-4321", dob: "1975-11-30", ownership_pct: 40 };
const THIRD = { first: "Third", last: "Person", ssn: "900-77-1111" };

Deno.test("saveOwner2: merges on the server, keeps what it was not told about, and never returns a stored value", async () => {
  const db = stubDb(seed({ mca_applications: [fullApp("advance", { additional_owners: [STORED_OWNER2, THIRD] })] }));
  const net = stubFetch();
  try {
    const r = await call(db, {
      action: "saveOwner2", dealId: IDS.deal,
      answers: { owner2_title: "Chief Financial Officer", owner2_email: "robin@example.com", owner2_phone: "(305) 555-0142", owner2_ownership_pct: "45%", owner2_home_state: "fl" },
    });
    assertEquals(r.status, 200);
    assertEquals(r.body.ok, true);
    assertEquals((r.body.saved as string[]).sort(), ["owner2_email", "owner2_home_state", "owner2_ownership_pct", "owner2_phone", "owner2_title"]);
    assertEquals([r.body.cleared, r.body.ignored, r.body.rejected], [[], [], []]);
    assertEquals(db.writes.length, 1);
    assertEquals(db.writes[0].table, "mca_applications");
    assertEquals(Object.keys(db.writes[0].values), ["additional_owners"], "saveOwner2 wrote another column");
    assertEquals(db.tables.mca_applications[0].additional_owners, [
      { ...STORED_OWNER2, title: "Chief Financial Officer", email: "robin@example.com", cell: "(305) 555-0142", ownership_pct: 45, home_state: "FL" },
      THIRD,
    ]);
    // the answer: what is on file, as status + mask only
    assertEquals(r.body.sensitive, { owner2_ssn: { status: "full", masked: "•••-••-4321" }, owner2_dob: { status: "full", masked: "••/••/••••" } });
    const json = JSON.stringify(r.body);
    for (const secret of ["900-66", "900664321", "1975", "11-30", "900-77", "Robin", "robin@example.com"]) assert(!json.includes(secret), `saveOwner2 returned ${secret}`);
    assert(!json.replace(/\D/g, "").includes("900664321"));
    assert(!("additional_owners" in r.body) && !("application" in r.body));
    assertEquals(net.calls.length, 0, "saveOwner2 called GoHighLevel");
  } finally { net.restore(); }
});

Deno.test("saveOwner2: null clears one line; a blank or a masked value erases nothing; a non-owner2 key is ignored", async () => {
  const db = stubDb(seed({ mca_applications: [fullApp("advance", { additional_owners: [STORED_OWNER2] })] }));
  let r = await call(db, {
    action: "saveOwner2", dealId: IDS.deal,
    answers: { owner2_title: null, owner2_first_name: "", owner2_last_name: "   ", owner2_ssn: "•••-••-4321", owner2_dob: "••/••/••••", owner2_email: null,
      owner_ssn: "900-55-0000", ein: "00-7654321", business_legal_name: "Hijack LLC", additional_owners: [], id: "x" },
  });
  assertEquals(r.body.ok, true);
  assertEquals(r.body.cleared, ["owner2_title"]);
  assertEquals(r.body.saved, []);
  assertEquals((r.body.ignored as string[]).sort(), ["additional_owners", "business_legal_name", "ein", "id", "owner2_dob", "owner2_email", "owner2_first_name", "owner2_last_name", "owner2_ssn", "owner_ssn"]);
  const { title: _t, ...rest } = STORED_OWNER2;
  assertEquals(db.tables.mca_applications[0].additional_owners, [rest]);
  assertEquals(db.tables.mca_applications[0].business_legal_name, "Juniper Test Bakery LLC");
  assertEquals(db.tables.mca_applications[0].owner_ssn, "900-55-1234");

  // nothing to change → nothing written
  const writes = db.writes.length;
  r = await call(db, { action: "saveOwner2", dealId: IDS.deal, answers: { owner2_first_name: "Robin", owner2_ssn: "" } });
  assertEquals(r.body.ok, true);
  assertEquals(db.writes.length, writes);

  // clearing every line of the only extra owner leaves no second owner at all
  r = await call(db, { action: "saveOwner2", dealId: IDS.deal, answers: { owner2_first_name: null, owner2_last_name: null, owner2_ssn: null, owner2_dob: null, owner2_ownership_pct: null } });
  assertEquals((r.body.cleared as string[]).length, 5);
  assertEquals(db.tables.mca_applications[0].additional_owners, null);
  assertEquals(r.body.sensitive, { owner2_ssn: { status: "missing", masked: null }, owner2_dob: { status: "missing", masked: null } });
});

Deno.test("saveOwner2: values are held to the same standard as every other answer; a bad one is named and not written", async () => {
  const db = stubDb(seed({ mca_applications: [fullApp("advance", { additional_owners: [STORED_OWNER2] })] }));
  const r = await call(db, {
    action: "saveOwner2", dealId: IDS.deal,
    answers: { owner2_email: "not-an-email", owner2_dob: "11/30/1975", owner2_ownership_pct: 140, owner2_home_zip: "abc", owner2_phone: "555", owner2_ssn: "12345", owner2_home_city: "Miami" },
  });
  assertEquals(r.body.ok, true);
  assertEquals(r.body.saved, ["owner2_home_city"]);
  assertEquals((r.body.rejected as Row[]).map((x) => x.key).sort(), ["owner2_dob", "owner2_email", "owner2_home_zip", "owner2_ownership_pct", "owner2_phone", "owner2_ssn"]);
  for (const posted of ["not-an-email", "11/30", "140", "abc", "555", "12345"]) assert(!JSON.stringify(r.body).includes(posted), `a rejection echoed “${posted}”`);
  assertEquals(db.tables.mca_applications[0].additional_owners, [{ ...STORED_OWNER2, home_city: "Miami" }]);

  // the last four never replace a full number on file; a full number may be recorded
  const m = mergeOwner2([STORED_OWNER2], { owner2_ssn: "4321" }, NOW);
  assertEquals([m.changed, m.ignored], [false, ["owner2_ssn"]]);
  const m2 = mergeOwner2(null, { owner2_first_name: "Robin", owner2_ssn: "900-66-4321" }, NOW);
  assertEquals(m2.owners, [{ first: "Robin", ssn: "900-66-4321" }]);
  // the stored list is never mutated
  const before = JSON.stringify([STORED_OWNER2, THIRD]);
  mergeOwner2([STORED_OWNER2, THIRD], { owner2_title: null, owner2_first_name: "Robyn" }, NOW);
  assertEquals(JSON.stringify([STORED_OWNER2, THIRD]), before);
});

Deno.test("saveOwner2: same door as the rest — staff only, a closer only on their own deal; and it needs no link secret", async () => {
  const body = { action: "saveOwner2", dealId: IDS.deal, answers: { owner2_first_name: "Robin" } };
  let db = stubDb(seed());
  assertEquals((await call(db, body, IDS.closer)).status, 403);
  assertEquals((await call(db, body, IDS.merchantUser)).status, 403);
  assertEquals((await call(db, body, "nobody")).status, 401);
  assertEquals(db.writes.length, 0);
  assert(!db.reads.includes("mca_applications"), "read the application before refusing");

  db = stubDb(seed(), { rpc: { closer_owns_deal: (a) => ({ data: a.uid === IDS.closer && a.d_id === IDS.deal, error: null }) } });
  assertEquals((await call(db, body, IDS.closer)).body.ok, true);
  assertEquals(db.tables.mca_applications[0].additional_owners, [{ first: "Robin" }]);

  // no secret set: the link actions refuse, this one still saves
  db = stubDb(seed());
  assertEquals((await call(db, body, IDS.admin, null)).body.ok, true);

  // malformed
  db = stubDb(seed());
  for (const answers of [undefined, null, "x", [], 5]) assertEquals((await call(db, { action: "saveOwner2", dealId: IDS.deal, answers })).status, 400, JSON.stringify(answers));
  assertEquals(db.writes.length, 0);

  // no application, and a write that fails
  db = stubDb(seed({ mca_applications: [] }));
  let r = await call(db, body);
  assertEquals([r.body.ok, r.body.reason], [false, "not_ready"]);
  db = stubDb(seed(), { fail: { "mca_applications:update": "permission denied" } });
  r = await call(db, body);
  assertEquals([r.status, r.body.ok, r.body.reason], [500, false, "write_failed"]);
  assertMatch(String(r.body.message), /Nothing was changed/);
});

// ── status ───────────────────────────────────────────────────────────────────
Deno.test("status: no link yet", async () => {
  const db = stubDb(seed());
  const net = stubFetch();
  try {
    const r = await call(db, { action: "status", dealId: IDS.deal });
    assertEquals(r.body.ok, true);
    assertEquals((r.body.link as Row).state, "none");
    assertEquals(r.body.url, null);
    assertEquals(r.body.delivery, null);
    assertEquals(r.body.gapCount, 0);
    assertEquals((r.body.steps as Row[]).map((s) => s.stage), ["qualify", "send", "sign"]);
    assertEquals(net.calls.length, 0);
    assertEquals(db.writes.length, 0);
  } finally { net.restore(); }
});

Deno.test("status: delivery is read back from GoHighLevel — confirmed, failed, unconfirmed, and unreadable stay distinct", async () => {
  const cases: Array<[string, { status?: number; body?: unknown }, string]> = [
    ["delivered", { body: { emailMessage: { id: "em_1", status: "delivered" } } }, "confirmed"],
    ["opened", { body: { emailMessage: { id: "em_1", status: "opened" } } }, "confirmed"],
    ["bounced", { body: { emailMessage: { id: "em_1", status: "failed", error: "550 mailbox unavailable" } } }, "failed"],
    ["pending", { body: { emailMessage: { id: "em_1", status: "pending" } } }, "unconfirmed"],
    ["GoHighLevel down", { status: 404, body: { message: "nope" } }, "unreadable"],
    ["empty answer", { body: {} }, "unreadable"],
  ];
  for (const [name, answer, want] of cases) {
    const db = stubDb(seed({ application_links: [linkRow({ ghl_message_id: "msg:msg_1", first_opened_at: "2026-12-28T03:00:00Z", open_count: 2 })] }));
    const net = stubFetch([
      [/^GET \/conversations\/messages\/msg_1$/, () => ({ body: { message: { id: "msg_1", meta: { email: { messageIds: ["em_0", "em_1"] } } } } })],
      [/^GET \/conversations\/messages\/email\/em_1$/, () => answer],
    ]);
    try {
      const r = await call(db, { action: "status", dealId: IDS.deal });
      assertEquals(r.body.delivery, want, name);
      assertEquals((r.body.link as Row).state, "open");
      assertEquals((r.body.link as Row).openCount, 2);
      assertEquals(r.body.url, await linkUrl(SECRET, IDS.link));
      // staff see what is on file, never the value
      assertEquals((r.body.sensitive as Record<string, Row>).owner_ssn.status, "full");
      assert(!JSON.stringify(r.body).includes("900-55-1234") && !JSON.stringify(r.body).replace(/\D/g, "").includes("900551234"), "status leaked the SSN");
      if (want === "failed") assertMatch(String(r.body.deliveryDetail), /GoHighLevel's reason: “550 mailbox unavailable”/);
      assertEquals(db.writes.length, 0, "status wrote something");
      assert(net.calls.every((c) => c.method === "GET"), "status made a non-GET GoHighLevel call");
    } finally { net.restore(); }
  }
});

Deno.test("status: a send with no stored message id is 'unconfirmed', and the message itself unreadable is 'unreadable'", async () => {
  let db = stubDb(seed({ application_links: [linkRow({ ghl_message_id: null })] }));
  let net = stubFetch();
  try {
    assertEquals((await call(db, { action: "status", dealId: IDS.deal })).body.delivery, "unconfirmed");
    assertEquals(net.calls.length, 0);
  } finally { net.restore(); }
  db = stubDb(seed({ application_links: [linkRow({ ghl_message_id: "msg:msg_1" })] }));
  net = stubFetch([[/^GET \/conversations\/messages\/msg_1$/, () => ({ status: 404 })]]);
  try {
    assertEquals((await call(db, { action: "status", dealId: IDS.deal })).body.delivery, "unreadable");
  } finally { net.restore(); }
  // GoHighLevel not configured at all → unreadable, never "not delivered"
  db = stubDb(seed({ application_links: [linkRow({ ghl_message_id: "emsg:em_1" })] }));
  const r = await handleApplicationLink(
    { db, secret: SECRET, now, getCfg: () => Promise.reject(new Error("vault unavailable")) },
    { authHeader: `Bearer ${IDS.admin}`, body: { action: "status", dealId: IDS.deal } },
  );
  assertEquals(r.body.delivery, "unreadable");
  void CFG;
});

Deno.test("status: the statements request — when, who sent it, and delivery read back from GoHighLevel (never from our row)", async () => {
  const request = (patch: Row = {}) => ({
    request_key: `deal:${IDS.deal}`, deal_id: IDS.deal, customer_id: IDS.customer, state: "sent", source: "edge",
    sent_at: "2026-12-29T14:05:00Z", sent_to_email: "avery@example.com", ghl_message_id: "emsg:e_stmt", detail: "Sent to avery@example.com.", created_at: "2026-12-29T14:05:00Z", ...patch,
  });
  const record = (status: string) => stubFetch([[/^GET \/conversations\/messages\/email\/e_stmt$/, () => ({ body: { emailMessage: { id: "e_stmt", status } } })]]);
  for (const [status, delivery] of [["delivered", "confirmed"], ["bounced", "failed"], ["accepted", "unconfirmed"]] as const) {
    const db = stubDb(seed({ application_statement_requests: [request()] }));
    const net = record(status);
    try {
      const r = await call(db, { dealId: IDS.deal, action: "status" });
      const sr = r.body.statementsRequest as Row;
      assertEquals([sr.state, sr.at, sr.source, sr.sentTo, sr.delivery], ["sent", "2026-12-29T14:05:00Z", "edge", "avery@example.com", delivery], status);
    } finally { net.restore(); }
  }
  { // GoHighLevel's own workflow sent it: said so, and its record is the one read back
    const db = stubDb(seed({ application_statement_requests: [request({ state: "found_existing", source: "ghl_existing", sent_to_email: null })] }));
    const net = record("opened");
    try {
      const sr = (await call(db, { dealId: IDS.deal, action: "status" })).body.statementsRequest as Row;
      assertEquals([sr.state, sr.source, sr.delivery], ["found_existing", "ghl_existing", "confirmed"]);
    } finally { net.restore(); }
  }
  { // failed: no delivery is claimed, and the reason is passed through
    const db = stubDb(seed({ application_statement_requests: [request({ state: "failed", source: null, ghl_message_id: null, sent_at: null, detail: "GoHighLevel said: “Contact's email is invalid”." })] }));
    const net = stubFetch();
    try {
      const sr = (await call(db, { dealId: IDS.deal, action: "status" })).body.statementsRequest as Row;
      assertEquals([sr.state, sr.delivery], ["failed", null]);
      assertMatch(String(sr.detail), /Contact's email is invalid/);
      assertEquals(net.calls.length, 0);
    } finally { net.restore(); }
  }
  { // nothing recorded is "none", and a table that cannot be read is "unreadable" — the rest of status still answers
    const none = await call(stubDb(seed()), { dealId: IDS.deal, action: "status" });
    assertEquals((none.body.statementsRequest as Row).state, "none");
    const broken = await call(stubDb(seed(), { fail: { "application_statement_requests:select": "timeout" } }), { dealId: IDS.deal, action: "status" });
    assertEquals(broken.body.ok, true);
    assertEquals((broken.body.statementsRequest as Row).state, "unreadable");
  }
});

Deno.test("status: an expired, completed or revoked link reports its state and hands out no URL", async () => {
  for (const [patch, state] of [
    [{ expires_at: "2026-12-01T00:00:00Z" }, "expired"],
    [{ completed_at: "2026-12-28T06:00:00Z" }, "completed"],
    [{ revoked_at: "2026-12-28T06:00:00Z" }, "revoked"],
  ] as Array<[Row, string]>) {
    const db = stubDb(seed({ application_links: [linkRow({ sent_at: null, ...patch })] }));
    const r = await call(db, { action: "status", dealId: IDS.deal });
    assertEquals((r.body.link as Row).state, state);
    assertEquals(r.body.url, null);
  }
});

// ── revoke ───────────────────────────────────────────────────────────────────
Deno.test("revoke: stamps the open link and leaves a completed one alone", async () => {
  const done = linkRow({ id: "55555555-5555-4555-8555-555555555555", completed_at: "2026-12-20T00:00:00Z" });
  const db = stubDb(seed({ application_links: [linkRow(), done] }));
  const r = await call(db, { action: "revoke", dealId: IDS.deal });
  assertEquals(r.body, { ok: true, revoked: 1 });
  assertEquals(db.tables.application_links[0].revoked_at, NOW.toISOString());
  assertEquals(db.tables.application_links[1].revoked_at, null);
  assertEquals((await call(db, { action: "revoke", dealId: IDS.deal })).body, { ok: true, revoked: 0 });
});
