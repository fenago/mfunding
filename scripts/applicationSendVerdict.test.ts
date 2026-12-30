// What a board and My Day may say about an application that went out as a LINK,
// when the link is read through public.deal_application_link_status().
//
//   deno test --allow-read --unstable-sloppy-imports scripts/applicationSendVerdict.test.ts
//
// The rules under test:
//   · a deal the read did not ANSWER for is "unreadable" — never "no link";
//   · "never sent" survives only next to a link read that says there is no link;
//   · a deal with no link gets exactly the verdict it got before.
// Fixtures are invented; no merchant data.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { linkBadge, linkBoardsFromStatusRows, type LinkBoard } from "../src/lib/applicationLinkBoard.ts";
import {
  BEFORE_SEND_STATUSES, EARLY_LINK_CARD, EARLY_LINK_UNREADABLE_NOTE, isLinkVerdict, LINK_QUEUE_CARD, LINK_VERDICTS,
  linkVerdictBeforeSend, sendVerdictWithLink,
} from "../src/lib/applicationSendVerdict.ts";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const NO_LINK = { has_link: false, emailed: false, sent_to_email: null, sent_at: null, expires_at: null, revoked_at: null, first_opened_at: null, open_count: null, completed_at: null, document_id: null, created_at: null };
const link = (deal_id: string, over: Record<string, unknown> = {}) => ({
  deal_id, has_link: true, emailed: true, sent_to_email: "owner@example.com", sent_at: "2026-12-29T23:42:45Z",
  expires_at: "2027-01-12T23:42:45Z", revoked_at: null, first_opened_at: null, open_count: 0, completed_at: null,
  document_id: null, created_at: "2026-12-29T23:42:46Z", ...over,
});
const boards = (rows: unknown, ids: string[]) => linkBoardsFromStatusRows(rows, ids, NOW);
const one = (over: Record<string, unknown> = {}): LinkBoard => boards([link("d", over)], ["d"])!.get("d")!;
const NONE: LinkBoard = { kind: "none" };
const UNSIGNED = { kind: "unsigned", disclosureSignedAt: null } as const;

// ── The read ─────────────────────────────────────────────────────────────────
Deno.test("a deal answered with has_link=false is 'none'; a deal with link rows is a link", () => {
  const m = boards([{ deal_id: "a", ...NO_LINK }, link("b")], ["a", "b"])!;
  assertEquals(m.get("a"), { kind: "none" });
  assertEquals(m.get("b")!.kind, "link");
});

Deno.test("a deal the read did NOT answer for is 'unreadable' — never 'none'", () => {
  // The reader may not see deal "hidden": the function returns no row for it.
  const m = boards([{ deal_id: "a", ...NO_LINK }], ["a", "hidden"])!;
  assertEquals(m.get("a")!.kind, "none");
  assertEquals(m.get("hidden")!.kind, "unreadable");
  // An empty answer answers for nobody.
  assertEquals(boards([], ["a"])!.get("a")!.kind, "unreadable");
});

Deno.test("an answer that is not a list of rows, or a row without has_link, makes the whole read unreadable", () => {
  assertEquals(boards(null, ["a"]), null);
  assertEquals(boards({ message: "boom" }, ["a"]), null);
  // A direct application_links row (no has_link) must not be mistaken for an answer.
  assertEquals(boards([{ deal_id: "a", sent_at: null }], ["a"]), null);
});

Deno.test("the address can be withheld while the email send still counts", () => {
  const masked = one({ sent_to_email: null, emailed: true });
  assert(masked.kind === "link");
  assertEquals(masked.sentAt, "2026-12-29T23:42:45Z");
  assertEquals(masked.sentTo, null);
  const notEmailed = one({ sent_to_email: null, emailed: false, sent_at: null });
  assert(notEmailed.kind === "link");
  assertEquals(notEmailed.sentAt, null);
});

Deno.test("several links on one deal fold to one answer (a finished one wins)", () => {
  const m = boards([
    link("d", { created_at: "2026-12-29T10:00:00Z", completed_at: "2026-12-29T11:00:00Z", document_id: "doc-test-1" }),
    link("d", { created_at: "2026-12-29T12:00:00Z" }),
  ], ["d"])!;
  const b = m.get("d")!;
  assert(b.kind === "link");
  assertEquals(b.finishedAt, "2026-12-29T11:00:00Z");
});

// ── The badge, fed by that read ──────────────────────────────────────────────
Deno.test("badge: an unanswered deal stops 'NEVER SENT' being printed; an answered 'none' leaves it alone", () => {
  const m = boards([{ deal_id: "a", ...NO_LINK }], ["a", "hidden"])!;
  const hidden = linkBadge(m.get("hidden"), UNSIGNED, null, "none");
  assertEquals(hidden?.label, "Application: could not read");
  // null = "nothing to say; render exactly as before" — the old NEVER SENT stands.
  assertEquals(linkBadge(m.get("a"), UNSIGNED, null, "none"), null);
});

// ── My Day ───────────────────────────────────────────────────────────────────
Deno.test("no link: every document verdict passes through untouched", () => {
  for (const v of ["has_evidence", "never_sent", "unknown_stale", "unknown_unreadable"]) {
    assertEquals(sendVerdictWithLink(v, NONE, null), v);
    assertEquals(sendVerdictWithLink(v, NONE, "2026-12-01T00:00:00Z"), v);
  }
});

Deno.test("a link read that failed or is still out withholds ONLY 'never_sent'", () => {
  for (const b of [{ kind: "unreadable", why: "HTTP 503" }, { kind: "checking" }] as LinkBoard[]) {
    assertEquals(sendVerdictWithLink("never_sent", b, null), "link_unreadable");
    assertEquals(sendVerdictWithLink("has_evidence", b, null), "has_evidence");
    assertEquals(sendVerdictWithLink("unknown_stale", b, null), "unknown_stale");
    assertEquals(sendVerdictWithLink("unknown_unreadable", b, null), "unknown_unreadable");
  }
});

Deno.test("a link says how far the merchant got — and a document read back still wins", () => {
  const OPENED = { first_opened_at: "2026-12-29T23:43:19Z", open_count: 1 };
  const FINISHED = { ...OPENED, completed_at: "2026-12-29T23:43:34Z" };
  assertEquals(sendVerdictWithLink("never_sent", one(), null), "link_emailed");
  assertEquals(sendVerdictWithLink("never_sent", one(OPENED), null), "link_opened");
  assertEquals(sendVerdictWithLink("never_sent", one(FINISHED), null), "link_finished_no_document");
  assertEquals(sendVerdictWithLink("unknown_stale", one({ ...FINISHED, document_id: "doc-test-1" }), null), "link_finished");
  assertEquals(sendVerdictWithLink("never_sent", one({ revoked_at: "2026-12-30T01:00:00Z" }), null), "link_dead");
  assertEquals(sendVerdictWithLink("never_sent", one({ expires_at: "2026-12-30T00:00:00Z" }), null), "link_dead");
  assertEquals(sendVerdictWithLink("never_sent", one({ emailed: false, sent_at: null, sent_to_email: null }), null), "link_not_emailed");
  assertEquals(sendVerdictWithLink("has_evidence", one(OPENED), null), "has_evidence");
});

Deno.test("a link OLDER than the deal's last old-style send does not govern it", () => {
  // Link from Dec 29; an old-style send stamped Jan 5 is newer, so the document verdict stands.
  assertEquals(sendVerdictWithLink("never_sent", one(), "2027-01-05T00:00:00Z"), "never_sent");
  // A staff link send stamps the deal with the same moment — the link governs.
  assertEquals(sendVerdictWithLink("never_sent", one(), "2026-12-29T23:42:45Z"), "link_emailed");
});

Deno.test("every link verdict has a card; none of them tells anyone to send a second application to a merchant who has one", () => {
  for (const v of LINK_VERDICTS) {
    assert(isLinkVerdict(v));
    const card = LINK_QUEUE_CARD[v];
    assert(card.badge && card.why, v);
    assert(/^Our record:|could not be read/.test(card.why), `${v}: the sentence must name whose record it is`);
  }
  for (const v of ["link_emailed", "link_opened", "link_finished"] as const) {
    assertEquals(LINK_QUEUE_CARD[v].chase, true);
    assert(/do not send another application|nothing to sign until/i.test(LINK_QUEUE_CARD[v].why), v);
  }
  assert(/not a finding that nothing was sent/.test(LINK_QUEUE_CARD.link_unreadable.why));
  for (const v of ["has_evidence", "never_sent", "unknown_stale", "unknown_unreadable", null, undefined, ""]) {
    assertEquals(isLinkVerdict(v), false);
  }
});

// ── Before "application sent": the link alone ────────────────────────────────
Deno.test("before send: no link read back is undefined; a read that failed, is still out, or never answered is 'link_unreadable' — never 'no link'", () => {
  assertEquals(linkVerdictBeforeSend(NONE), undefined);
  assertEquals(linkVerdictBeforeSend({ kind: "checking" }), "link_unreadable");
  assertEquals(linkVerdictBeforeSend({ kind: "unreadable", why: "permission denied" }), "link_unreadable");
  assertEquals(linkVerdictBeforeSend(undefined), "link_unreadable");
  assertEquals(linkVerdictBeforeSend(null), "link_unreadable");
  // a deal the status read did not answer for
  assertEquals(linkVerdictBeforeSend(boards([], ["d"])!.get("d")), "link_unreadable");
});

Deno.test("before send: a link says how far the merchant got, furthest step first", () => {
  assertEquals(linkVerdictBeforeSend(one()), "link_emailed");
  assertEquals(linkVerdictBeforeSend(one({ first_opened_at: "2026-12-30T01:00:00Z", open_count: 2 })), "link_opened");
  assertEquals(linkVerdictBeforeSend(one({ completed_at: "2026-12-30T02:00:00Z", document_id: "doc_1" })), "link_finished");
  assertEquals(linkVerdictBeforeSend(one({ completed_at: "2026-12-30T02:00:00Z" })), "link_finished_no_document");
  // started on the website: a link with no email on record
  assertEquals(linkVerdictBeforeSend(one({ emailed: false, sent_at: null, sent_to_email: null })), "link_not_emailed");
  assertEquals(linkVerdictBeforeSend(one({ emailed: false, sent_at: null, sent_to_email: null, first_opened_at: "2026-12-30T01:00:00Z" })), "link_opened");
  assertEquals(linkVerdictBeforeSend(one({ revoked_at: "2026-12-30T01:00:00Z" })), "link_dead");
  assertEquals(linkVerdictBeforeSend(one({ expires_at: "2026-12-30T00:00:00Z", first_opened_at: "2026-12-29T23:50:00Z" })), "link_dead");
  // finished wins over a later expiry
  assertEquals(linkVerdictBeforeSend(one({ completed_at: "2026-12-29T23:55:00Z", document_id: "doc_1", expires_at: "2026-12-30T00:00:00Z" })), "link_finished");
});

Deno.test("before send: every link state has a card that names our record; only a dead or un-emailed link says to send; unreadable has no card, only a note", () => {
  for (const v of LINK_VERDICTS) {
    if (v === "link_unreadable") continue;
    const card = EARLY_LINK_CARD[v];
    assert(card.badge && /^Our record:/.test(card.why), v);
    assert(!/first contact|Send the application\b/.test(card.badge), v);
    const saysSend = /send a new link|email the link/i.test(card.why);
    assertEquals(saysSend, v === "link_dead" || v === "link_not_emailed", v);
  }
  assert(!("link_unreadable" in EARLY_LINK_CARD));
  assert(/could not read whether this merchant already holds an application link/.test(EARLY_LINK_UNREADABLE_NOTE));
  assertEquals([...BEFORE_SEND_STATUSES], ["new", "contacted", "qualifying"]);
});
