// The checks behind scripts/applicationBoards.test.mjs.
//
// Every value here is made up. No real merchant, email or document id — the repo is public.
import { renderToStaticMarkup } from "react-dom/server";
import ApplicationSignatureBadge from "@/components/admin/ApplicationSignatureBadge";
import { chaseInstruction, chaseVerdict } from "@/lib/applicationChase";
import type { ApplicationQueueRow } from "@/lib/applicationQueueRow";
import { REQUIRED_APPLICATION_FIELDS } from "@/lib/applicationCompleteness";
import type { SignatureState } from "@/lib/applicationSignature";
import { linkBadge, linkBoardFromRecords, linkBoardsByDeal, linkGoverns, type LinkBoard, type LinkRecord } from "@/lib/applicationLinkBoard";
import { classify } from "@/components/admin/MyDayQueue";
import type { QueueDeal } from "@/services/dealService";

interface Check { name: string; run: () => void | Promise<void> }
const expect = (ok: unknown, msg: string) => { if (!ok) throw new Error(msg); };

const NOW = Date.parse("2026-12-30T12:00:00Z");
const rec = (over: Partial<LinkRecord> = {}): LinkRecord => ({
  deal_id: "deal-1",
  sent_to_email: "owner@example.com",
  sent_at: "2026-12-29T23:42:45Z",
  expires_at: "2027-01-12T23:42:45Z",
  revoked_at: null,
  first_opened_at: null,
  open_count: 0,
  completed_at: null,
  document_id: null,
  created_at: "2026-12-29T23:42:46Z",
  ...over,
});
const board = (over: Partial<LinkRecord> = {}): LinkBoard => linkBoardFromRecords([rec(over)], NOW);
const OPENED = { first_opened_at: "2026-12-29T23:43:19Z", open_count: 1 };
const FINISHED = { ...OPENED, completed_at: "2026-12-29T23:43:34Z" };
const OUT_FOR_SIGNATURE = { ...FINISHED, document_id: "doc-test-1" };

const UNSIGNED: SignatureState = { kind: "unsigned", disclosureSignedAt: null };
const UNKNOWN: SignatureState = { kind: "unknown", message: "not read yet" };
const SIGNED: SignatureState = { kind: "signed", signedAt: "2026-12-30T01:00:00Z", docName: "MCA V3" };

type BadgeProps = Parameters<typeof ApplicationSignatureBadge>[0];
const badge = (p: BadgeProps) => renderToStaticMarkup(<ApplicationSignatureBadge {...p} />);
const NOT_SENT = /not sent|NEVER SENT|no send on record/i;

/** A queue row the way the processor's queue returns one for a merchant who
 *  started on the website: an application row, no stage stamp, and an old-rule
 *  completeness that finds fields missing. */
const row = (over: Partial<ApplicationQueueRow> = {}): ApplicationQueueRow => ({
  deal_id: "deal-1",
  deal_number: "MF-TEST-0001",
  merchant_name: "Test Bakery LLC",
  deal_status: "new",
  deal_type: "mca",
  customer_id: "cust-1",
  ghl_contact_id: "contact-1",
  do_not_contact: false,
  assigned_closer_id: null,
  assigned_closer_name: null,
  app_sent_at: null,
  app_sent_by: null,
  app_sent_by_name: null,
  app_sent_attribution: null,
  app_sent_attribution_basis: null,
  born_at_application_sent: false,
  app_signed_at: null,
  app_signed_state: "not_signed",
  app_signed_checked_at: "2026-12-30T00:00:00Z",
  disclosure_signed_at: null,
  disclosure_state: "not_signed",
  statements_count: 0,
  statements_last_at: null,
  qa_decision: null,
  qa_decided_at: null,
  qa_decision_reason: null,
  days_since_app_sent: null,
  first_call_due_at: null,
  attempts_since_sent: 0,
  last_attempt_at: null,
  last_conversation_at: null,
  app_row_exists: true,
  app_fields: {
    application: { id: "app-1", legal_business_name: "Test Bakery LLC" },
    deal: { id: "deal-1", deal_type: "mca", status: "new", amount_requested: 20000, use_of_funds: null, lead_qual: {} },
    customer: {
      id: "cust-1", business_name: "Test Bakery LLC", first_name: "Pat", last_name: "Example", email: "owner@example.com",
      phone: "5555550100", industry: null, monthly_revenue: null, address_street: null, address_city: null, address_state: null, address_zip: null,
    },
  },
  ...over,
});

export const checks: Check[] = [
  {
    name: "link: the finished link wins, then the newest usable one; no rows is 'none'",
    run: () => {
      expect(linkBoardFromRecords([], NOW).kind === "none", "no rows → none");
      const b = linkBoardFromRecords([rec({ created_at: "2026-12-30T10:00:00Z", sent_at: "2026-12-30T10:00:00Z" }), rec(OUT_FOR_SIGNATURE)], NOW);
      expect(b.kind === "link" && b.finishedAt === "2026-12-29T23:43:34Z" && b.documentMade, `finished wins: ${JSON.stringify(b)}`);
      const dead = linkBoardFromRecords([rec({ revoked_at: "2026-12-30T01:00:00Z" })], NOW);
      expect(dead.kind === "link" && dead.dead === "cancelled", "a cancelled link is cancelled");
      const exp = linkBoardFromRecords([rec({ expires_at: "2026-12-30T01:00:00Z" })], NOW);
      expect(exp.kind === "link" && exp.dead === "expired", "an expired link is expired");
      const noEmail = board({ sent_to_email: null });
      expect(noEmail.kind === "link" && noEmail.sentAt === null, "a stamp with no address is not an email on record");
      const by = linkBoardsByDeal([rec()], ["deal-1", "deal-2"], NOW);
      expect(by.get("deal-1")?.kind === "link" && by.get("deal-2")?.kind === "none", "grouped by deal; an asked-about deal with no rows is none");
    },
  },
  {
    name: "badge: finished and out for signature is never 'Application not sent'",
    run: () => {
      // The cutover defect: no stage stamp, no document read back yet, signature read says unsigned.
      const before = badge({ signature: UNSIGNED, sentAt: null, sendEvidence: "unknown" });
      expect(/Application not sent/.test(before), "without the link the badge still says what it always said");
      const h = badge({ signature: UNSIGNED, sentAt: null, sendEvidence: "unknown", link: board(OUT_FOR_SIGNATURE) });
      expect(!NOT_SENT.test(h), `must not say not sent: ${h}`);
      expect(/Finished Dec 29 · UNSIGNED/.test(h), `says finished and unsigned: ${h}`);
      expect(/Our record: the merchant finished/.test(h) && /GoHighLevel&#x27;s signed documents/.test(h), "names whose record each fact is");
      const never = badge({ signature: UNSIGNED, sentAt: null, sendEvidence: "none", link: board(OUT_FOR_SIGNATURE) });
      expect(!NOT_SENT.test(never), "a document crawl that predates the document cannot print NEVER SENT over a finished link");
      const unk = badge({ signature: UNKNOWN, sentAt: null, sendEvidence: "unknown", link: board(OUT_FOR_SIGNATURE) });
      expect(/signature not checked/.test(unk) && !/UNSIGNED/.test(unk), `an unread signature is not UNSIGNED: ${unk}`);
    },
  },
  {
    name: "badge: each step of the link in its own words; 'delivered' is never claimed",
    run: () => {
      const b = (over: Partial<LinkRecord>, sig: SignatureState = UNSIGNED) => linkBadge(board(over), sig, null, "unknown");
      expect(b({})?.label === "Application emailed Dec 29 · not opened", `emailed: ${b({})?.label}`);
      expect(b(OPENED)?.label === "Application opened Dec 29 · not finished", `opened: ${b(OPENED)?.label}`);
      expect(b(FINISHED)?.label === "Finished Dec 29 · document not made", `finished, no document: ${b(FINISHED)?.label}`);
      expect(b({ sent_at: null, sent_to_email: null })?.label === "Application link made · not emailed", "made, not emailed");
      expect(/cancelled/.test(b({ revoked_at: "2026-12-30T01:00:00Z" })?.label ?? ""), "cancelled");
      expect(/emailed Dec 29/.test(b({}, UNKNOWN)?.label ?? ""), "an unfinished link has nothing to sign, so an unread signature does not hide it");
      for (const over of [{}, OPENED, FINISHED, OUT_FOR_SIGNATURE]) {
        const x = b(over);
        expect(x && !/\bdelivered\b/i.test(x.label) && !/was delivered|delivered to/i.test(x.title), "our own stamp is never worded as delivered");
      }
    },
  },
  {
    name: "badge: a link read that failed is 'could not read', never 'not sent'",
    run: () => {
      const bad: LinkBoard = { kind: "unreadable", why: "permission denied" };
      for (const p of [
        { signature: UNSIGNED, sentAt: null, sendEvidence: "unknown" as const },
        { signature: UNSIGNED, sentAt: null },
        { signature: UNSIGNED, sentAt: "2026-12-01T10:00:00Z", sendEvidence: "none" as const },
      ]) {
        const h = badge({ ...p, link: bad });
        expect(!NOT_SENT.test(h) && /could not read/.test(h) && /permission denied/.test(h), `unreadable: ${h}`);
      }
      const wait = badge({ signature: UNSIGNED, sentAt: null, link: { kind: "checking" } });
      expect(!NOT_SENT.test(wait) && /Checking application/.test(wait), `still reading: ${wait}`);
      expect(badge({ signature: UNSIGNED, sentAt: null, link: { kind: "checking" }, hideWhenNothingSent: true }) === "", "quiet lists stay quiet while reading");
      // A positive old-flow answer stands on its own evidence.
      const sent = { signature: UNSIGNED, sentAt: "2026-12-01T10:00:00Z", sendEvidence: "confirmed" as const };
      expect(badge({ ...sent, link: bad }) === badge(sent), "an unreadable link does not disturb a send the old record proves");
    },
  },
  {
    name: "badge: old-flow deals render exactly as before",
    run: () => {
      const sigs = [UNSIGNED, UNKNOWN, SIGNED, { kind: "unsigned", disclosureSignedAt: "2026-12-02T10:00:00Z" } as SignatureState];
      const sents: (string | true | null)[] = [null, true, "2026-12-29T23:50:00Z"];
      const evs = [undefined, "confirmed", "none", "unknown"] as const;
      // No link at all, and a link OLDER than the last old-style send: both leave the badge alone.
      const olderLink = board({ sent_at: "2026-12-20T10:00:00Z", created_at: "2026-12-20T10:00:00Z", ...{} });
      let n = 0;
      for (const signature of sigs) for (const sentAt of sents) for (const sendEvidence of evs) for (const hide of [false, true]) {
        const p = { signature, sentAt, sendEvidence, hideWhenNothingSent: hide, showSent: true };
        const base = badge(p);
        expect(badge({ ...p, link: { kind: "none" } }) === base, `no link changes nothing (${JSON.stringify(p)})`);
        if (typeof sentAt === "string") expect(badge({ ...p, link: olderLink }) === base, `an older link changes nothing (${JSON.stringify(p)})`);
        n++;
      }
      expect(n === 96, `covered ${n} combinations`);
      // Signed is signed — a link never re-describes it.
      expect(badge({ signature: SIGNED, sentAt: null, link: board(OUT_FOR_SIGNATURE) }) === badge({ signature: SIGNED, sentAt: null }), "signed stays Signed");
      expect(linkGoverns(board(), "2026-12-29T23:42:45Z") !== null, "a staff send stamps the deal with the link's own moment — the link governs");
    },
  },
  {
    name: "chase: finished and out for signature lands in 'Complete but UNSIGNED'",
    run: () => {
      const old = chaseVerdict(row(), UNSIGNED);
      expect(old.bucket === "partial" && /Not sent yet/.test(chaseInstruction(old)), `without the link, the old verdict: ${chaseInstruction(old)}`);
      const v = chaseVerdict(row(), UNSIGNED, board(OUT_FOR_SIGNATURE));
      expect(v.bucket === "unsigned" && v.realSend && !v.neverSent && v.missingCount === 0, `bucket ${v.bucket}, realSend ${v.realSend}, missing ${v.missingCount}`);
      const say = chaseInstruction(v);
      expect(/finished the application Dec 29/.test(say) && /\(our record\)/.test(say) && /GoHighLevel's signed documents show no signature/.test(say), say);
      expect(!NOT_SENT.test(say) && !/% done/.test(say) && !/send it/i.test(say), `no old-flow wording: ${say}`);
      const unk = chaseInstruction(chaseVerdict(row({ app_signed_state: "unchecked" }), UNKNOWN, board(OUT_FOR_SIGNATURE)));
      expect(/Check signature/.test(unk) && !/show no signature/.test(unk), `unread signature is not an accusation: ${unk}`);
    },
  },
  {
    name: "chase: an unfinished link is chased to finish — never 'not sent', never the old percent",
    run: () => {
      const say = (over: Partial<LinkRecord>, r = row()) => {
        const v = chaseVerdict(r, UNSIGNED, board(over));
        expect(v.bucket === "partial", `an unfinished link has nothing to sign (${v.bucket})`);
        return chaseInstruction(v);
      };
      const emailed = say({});
      expect(/Application link emailed Dec 29 to owner@example.com \(our record\)/.test(emailed) && /has not opened it/.test(emailed), emailed);
      const opened = say(OPENED);
      expect(/opened it/.test(opened) && /do not send another application/.test(opened), opened);
      const noDoc = say(FINISHED);
      expect(/finished the application/.test(noDoc) && /no document to sign has been made/.test(noDoc), noDoc);
      for (const s of [emailed, opened, noDoc]) expect(!NOT_SENT.test(s) && !/% done/.test(s), `no old-flow wording: ${s}`);
      // Even when the old rule calls the row complete, an unfinished link is not a signature to chase.
      const application: Record<string, unknown> = { id: "app-1" };
      for (const f of REQUIRED_APPLICATION_FIELDS) application[f.key] = "x";
      const fullRow = row({ app_fields: { ...row().app_fields, application } });
      expect(chaseVerdict(fullRow, UNSIGNED, { kind: "none" }).missingCount === 0, "the made-up row is complete by the old rule");
      const full = chaseVerdict(fullRow, UNSIGNED, board(OPENED));
      expect(full.bucket === "partial", `nothing to sign until the merchant finishes (${full.bucket})`);
    },
  },
  {
    name: "chase: a link read that failed is 'could not read'; a signed merchant is never told to send",
    run: () => {
      const v = chaseVerdict(row(), UNSIGNED, { kind: "unreadable", why: "permission denied" });
      const say = chaseInstruction(v);
      expect(v.linkUnread === "permission denied" && /Could not read whether an application link was sent/.test(say) && /permission denied/.test(say), say);
      expect(!/No application has been sent|Not sent yet|Nothing was ever sent/.test(say), `not an empty answer: ${say}`);
      const stamped = chaseVerdict(row({ app_sent_at: "2026-12-01T10:00:00Z", days_since_app_sent: 29 }), UNSIGNED, { kind: "unreadable", why: "x" });
      expect(stamped.linkUnread === null, "a send the old record shows is not withheld");
      for (const b of [board(), board(OPENED), board(FINISHED), board({ revoked_at: "2026-12-30T01:00:00Z" }), board(OUT_FOR_SIGNATURE)]) {
        const s = chaseInstruction(chaseVerdict(row({ app_signed_state: "signed", app_signed_at: "2026-12-30T01:00:00Z" }), SIGNED, b));
        expect(!/send a new link|email it to the merchant|Send it/.test(s), `signed is never re-sent: ${s}`);
      }
    },
  },
  {
    name: "chase: old-flow deals get exactly the old verdict",
    run: () => {
      const rows = [
        row(),
        row({ app_sent_at: "2026-12-29T23:50:00Z", days_since_app_sent: 0 }),
        row({ app_sent_at: "2026-12-29T23:50:00Z", born_at_application_sent: true }),
        row({ app_row_exists: false, app_fields: { ...row().app_fields, application: null } }),
        row({ statements_count: 3 }),
      ];
      const olderLink = board({ sent_at: "2026-12-20T10:00:00Z", created_at: "2026-12-20T10:00:00Z" });
      for (const r of rows) for (const sig of [UNSIGNED, UNKNOWN, SIGNED]) {
        const base = chaseVerdict(r, sig);
        const none = chaseVerdict(r, sig, { kind: "none" });
        expect(JSON.stringify(none) === JSON.stringify(base) && chaseInstruction(none) === chaseInstruction(base), "no link → the old verdict, word for word");
        if (r.app_sent_at && !r.born_at_application_sent) {
          const older = chaseVerdict(r, sig, olderLink);
          expect(JSON.stringify(older) === JSON.stringify(base), "a link older than the last old-style send changes nothing");
        }
      }
    },
  },
  // ── My Day: the card is an INSTRUCTION, so it has to match what was sent ──
  {
    name: "my day: a link send is never turned into 'send the application'",
    run: () => {
      const NOW_MS = Date.parse("2026-12-30T12:00:00Z");
      const deal = (over: Record<string, unknown>) =>
        ({ id: "deal-1", status: "application_sent", created_at: "2026-12-29T20:00:00Z", updated_at: "2026-12-29T23:42:45Z",
           application_sent_at: "2026-12-29T23:42:45Z", submissions: [], ...over }) as unknown as QueueDeal;
      const card = (over: Record<string, unknown>) => classify(deal(over), NOW_MS);

      // No link: the two old cards, word for word.
      expect(card({ send_evidence: "never_sent" })?.badge === "📤 Send the application", "never_sent with no link keeps the send card");
      expect(card({ send_evidence: "has_evidence" })?.badge === "✍️ Chase the signed app", "a document read back keeps the chase card");
      expect(card({})?.badge === "✍️ Chase the signed app", "nobody asked → the legacy card, unchanged");

      // A link out: chase THAT, do not re-send.
      for (const v of ["link_emailed", "link_opened", "link_finished"]) {
        const c = card({ send_evidence: v });
        expect(c && !/Send the application/.test(c.badge) && /^Our record:/.test(c.why), `${v}: a chase card that names our record, got ${c?.badge}`);
      }
      // The link record could not be read: neither instruction.
      const unread = card({ send_evidence: "link_unreadable" });
      expect(unread?.badge === "❓ Application: could not read", `link_unreadable must say could not read, got ${unread?.badge}`);
      expect(!/send it before chasing|nudge them to sign/i.test(unread?.why ?? ""), "could-not-read must not issue the send or the chase instruction");

      // Three days on: a link that is out is stale on ITS step, not on stips …
      const old = { application_sent_at: "2026-12-26T00:00:00Z" };
      const staleLink = card({ ...old, send_evidence: "link_opened" });
      expect(staleLink?.badge === "⏰ Application stale" && !/stips/.test(staleLink.why), `a stale link card must not say chase the stips, got ${staleLink?.badge}: ${staleLink?.why}`);
      // … an unreadable or dead link starts no chase clock at all …
      expect(card({ ...old, send_evidence: "link_unreadable" })?.badge === "❓ Application: could not read", "an unread link starts no stale clock");
      expect(card({ ...old, send_evidence: "link_dead" })?.badge === "📤 Send a new application link", "a dead link starts no stale clock");
      // … and the old flow is untouched.
      expect(card({ ...old, send_evidence: "has_evidence" })?.badge === "⏰ Docs stale", "old flow: stale docs card unchanged");
      expect(card({ ...old, send_evidence: "never_sent" })?.badge === "📤 Send the application", "old flow: never_sent still skips the stale clock");
    },
  },
  {
    name: "my day: a deal BEFORE application sent that already holds a link gets the link's card — never 'first contact', never 'send the application'",
    run: () => {
      const NOW_MS = Date.parse("2026-12-30T12:00:00Z");
      const deal = (over: Record<string, unknown>) =>
        ({ id: "deal-1", status: "new", created_at: "2026-12-30T11:00:00Z", updated_at: "2026-12-30T11:00:00Z", submissions: [], ...over }) as unknown as QueueDeal;
      const card = (over: Record<string, unknown>) => classify(deal(over), NOW_MS);

      // No link (the read came back and said so, or nobody asked): every old card, word for word.
      expect(card({})?.badge === "🆕 New lead — make first contact" && card({})?.why === "Newly created lead — make first contact.", "new, no link: unchanged");
      expect(card({ temperature: "warm" })?.badge === "🌤️ Warm lead — call now", "warm, no link: unchanged");
      expect(card({ status: "contacted" })?.badge === "☎️ Qualify this lead" && card({ status: "contacted" })?.why === "You've made contact — run the 3 qualifiers and move them forward.", "contacted, no link: unchanged");
      expect(card({ status: "qualifying" })?.badge === "📋 Send the application", "qualifying, no link: unchanged");

      // A NEW deal with a link: the link's card, in New Work, and a phone call.
      const started = card({ early_link: "link_opened" });
      expect(started?.badge === "📝 Application started — call to help finish", `opened: ${started?.badge}`);
      expect(started?.rank === 5.5 && started.lane === undefined, `a link-bearing new deal stays first-touch work (rank ${started?.rank})`);
      expect(/^Our record:/.test(started?.why ?? "") && /Call and help them finish/.test(started?.why ?? ""), started?.why ?? "");
      const finished = card({ early_link: "link_finished" });
      expect(finished?.badge === "✍️ Application finished — get it signed" && /Call and get it signed/.test(finished.why), `finished: ${finished?.badge}`);
      expect(card({ early_link: "link_emailed" })?.badge === "📨 Application link emailed — not opened", "emailed, not opened");
      expect(card({ early_link: "link_not_emailed" })?.badge === "📝 Application started — link not emailed", "started on the website, no email on record");
      expect(card({ early_link: "link_dead" })?.badge === "📤 Application link expired — send a new one", "dead link");
      expect(card({ early_link: "link_finished_no_document" })?.badge === "🔧 Application finished — document not made", "finished, no document");

      // Later early stages: the same — and never "send the application" on top of a link.
      for (const status of ["new", "contacted", "qualifying"]) {
        for (const v of ["link_emailed", "link_opened", "link_finished", "link_finished_no_document", "link_not_emailed"]) {
          const c = card({ status, early_link: v });
          expect(!!c && !/Send the application|make first contact|Qualify this lead/.test(c.badge), `${status}/${v}: got ${c?.badge}`);
          expect(/^Our record:/.test(c?.why ?? ""), `${status}/${v}: the sentence names whose record it is`);
        }
      }

      // The link read FAILED. Not "no link": the card keeps its headline and says we could not tell …
      const unread = card({ early_link: "link_unreadable" });
      expect(unread?.badge === "🆕 New lead — make first contact", `unreadable keeps the ordinary headline, got ${unread?.badge}`);
      expect(/could not read whether this merchant already holds an application link/.test(unread?.why ?? ""), `unreadable must say so: ${unread?.why}`);
      expect(/could not read whether/.test(card({ status: "contacted", early_link: "link_unreadable" })?.why ?? ""), "contacted + unreadable says so");
      // … and at qualifying — where the ordinary card IS "send the application" — it stops short of that instruction.
      const q = card({ status: "qualifying", early_link: "link_unreadable" });
      expect(q?.badge === "📋 Application is next — check first" && !/Send the application/.test(q.badge), `qualifying + unreadable: ${q?.badge}`);
      expect(/could not read whether/.test(q?.why ?? "") && !/get the app \+ upload link out/.test(q?.why ?? ""), q?.why ?? "");

      // A new deal that has already been dialled or reached keeps ITS card, with the link's sentence added.
      const tried = card({ first_attempt_at: "2026-12-30T11:05:00Z", contact_attempts: 2, early_link: "link_opened" });
      expect(/^📵 Tried 2×/.test(tried?.badge ?? "") && /they opened the application and have not finished it/.test(tried?.why ?? ""), `tried: ${tried?.badge} / ${tried?.why}`);
      const reached = card({ contacted_at: "2026-12-30T11:10:00Z", early_link: "link_finished" });
      expect(reached?.badge === "✅ Reached — stage never moved" && /Call and get it signed/.test(reached.why), `reached: ${reached?.why}`);
      const triedUnread = card({ first_attempt_at: "2026-12-30T11:05:00Z", contact_attempts: 1, early_link: "link_unreadable" });
      expect(/could not read whether/.test(triedUnread?.why ?? ""), "tried + unreadable says so");

      // early_link is ignored at and after application sent — send_evidence owns that stage.
      const sent = card({ status: "application_sent", application_sent_at: "2026-12-29T23:42:45Z", early_link: "link_opened" });
      expect(sent?.badge === "✍️ Chase the signed app", `application_sent ignores early_link, got ${sent?.badge}`);
      expect(card({ status: "docs_collected", early_link: "link_opened" })?.badge === "📎 Collect the stips", "docs stage ignores early_link");
    },
  },
];
