// applicationSendVerdict — what MY DAY may tell a person to do about a deal
// sitting at "application sent", from TWO sources.
//
//   1. the DOCUMENT verdict  public.deal_application_status().send_evidence —
//                            an application document read back out of GoHighLevel.
//   2. the application LINK  public.deal_application_link_status() — our own
//                            record of the one-link application
//                            (src/lib/applicationLinkBoard.ts).
//
// WHY THE SECOND ONE. A link send has no e-sign document until the merchant
// finishes the questions, so the document verdict alone is — correctly —
// "never_sent" about an application that went out a minute ago. My Day turned
// that into a card: "no document ever reached this merchant — send it before
// chasing anything". That is an instruction to send a second application to a
// merchant who is in the middle of the first.
//
// THE RULES (the same ones the badge follows — linkBadge())
//   · A document read back ("has_evidence") stands. The link never overrides it.
//   · A link that governs the deal (linkGoverns) replaces the two negative /
//     unknown document verdicts with how far the merchant got.
//   · "never_sent" survives ONLY when the link read came back and says there is
//     no link. A link read that failed or is still out turns it into
//     "link_unreadable" — never into a send instruction, never into a chase.
//   · With no link, every document verdict passes through untouched, so a deal
//     with no link gets exactly the card it got before.
//
// Pure: no network, no React.
import { linkGoverns, type LinkBoard } from "./applicationLinkBoard";

/** The verdicts added to deal_send_evidence()'s four. */
export const LINK_VERDICTS = [
  "link_emailed",
  "link_opened",
  "link_finished",
  "link_finished_no_document",
  "link_dead",
  "link_not_emailed",
  "link_unreadable",
] as const;
export type LinkVerdict = (typeof LINK_VERDICTS)[number];

export const isLinkVerdict = (v: string | null | undefined): v is LinkVerdict =>
  !!v && (LINK_VERDICTS as readonly string[]).includes(v);

/**
 * @param doc        deal_application_status().send_evidence for the deal
 * @param board      the deal's application link, from one batched read
 * @param oldSentAt  the deal's old-flow send stamp (null for none or a phantom stamp)
 */
export function sendVerdictWithLink(doc: string, board: LinkBoard, oldSentAt: string | null): string {
  if (doc === "has_evidence") return doc;
  if (board.kind === "checking" || board.kind === "unreadable") {
    // Only the NEGATIVE is withheld. The two unknowns already say "could not verify".
    return doc === "never_sent" ? "link_unreadable" : doc;
  }
  const l = linkGoverns(board, oldSentAt);
  if (!l) return doc;
  if (l.finishedAt) return l.documentMade ? "link_finished" : "link_finished_no_document";
  if (l.dead) return "link_dead";
  if (l.openedAt) return "link_opened";
  if (l.sentAt) return "link_emailed";
  return "link_not_emailed";
}

export interface LinkQueueCard {
  badge: string;
  why: string;
  tone: "blue" | "amber";
  /** True when the merchant has something of ours in hand and the work is chasing them. */
  chase: boolean;
}

/** The My Day card for each link verdict. Every sentence names whose record it is. */
export const LINK_QUEUE_CARD: Record<LinkVerdict, LinkQueueCard> = {
  link_emailed: {
    badge: "✍️ Chase the application",
    tone: "blue",
    chase: true,
    why: "Our record: the application link was emailed and has not been opened. Nudge them to open and finish it — do not send another application.",
  },
  link_opened: {
    badge: "✍️ Chase the application",
    tone: "blue",
    chase: true,
    why: "Our record: they opened the application link and have not finished it. Nudge them to finish — there is nothing to sign until they do.",
  },
  link_finished: {
    badge: "✍️ Chase the signature",
    tone: "blue",
    chase: true,
    why: "Our record: they finished the application and the document to sign was made. Nudge them to sign — do not send another application.",
  },
  link_finished_no_document: {
    badge: "🔧 Finished — document not made",
    tone: "amber",
    chase: false,
    why: "Our record: they finished the application, but it holds no document to sign yet. Open the Application to see what is still needed — do not send another application.",
  },
  link_dead: {
    badge: "📤 Send a new application link",
    tone: "amber",
    chase: false,
    why: "Our record: the application link expired or was cancelled before they finished. Send a new one from the Application.",
  },
  link_not_emailed: {
    badge: "📤 Email the application link",
    tone: "amber",
    chase: false,
    why: "Our record: an application link exists for this deal with no email send on it (they may have started on the website). Open the Application to email it.",
  },
  link_unreadable: {
    badge: "❓ Application: could not read",
    tone: "amber",
    chase: false,
    why: "No application document was read back, and whether an application link was sent could not be read. That is not a finding that nothing was sent — open the Application before sending one or chasing a signature.",
  },
};

// ── BEFORE "application sent": a deal that already holds a link ───────────────
//
// A merchant who starts on the website gets an application link while their deal
// is still a NEW LEAD, and nobody on staff pressed Send. My Day used to ask about
// links only for deals at "application sent", so that deal drew "New lead — make
// first contact" (or, once qualified, "Send the application") about a merchant
// who had the application open in another tab — or had already finished it.
//
// There is no document verdict to combine here: deal_send_evidence() is only
// asked about deals at "application sent". So this reads the LINK alone.
//
//   · no link, read back        → undefined: the ordinary card, untouched
//   · the read failed / is out  → "link_unreadable": the ordinary card PLUS a
//                                 sentence saying we could not tell. Never
//                                 "no link", never a send instruction on a guess.
//   · a link                    → how far the merchant got
export const BEFORE_SEND_STATUSES: readonly string[] = ["new", "contacted", "qualifying"];

export function linkVerdictBeforeSend(board: LinkBoard | null | undefined): LinkVerdict | undefined {
  if (!board || board.kind === "checking" || board.kind === "unreadable") return "link_unreadable";
  if (board.kind === "none") return undefined;
  if (board.finishedAt) return board.documentMade ? "link_finished" : "link_finished_no_document";
  if (board.dead) return "link_dead";
  if (board.openedAt) return "link_opened";
  if (board.sentAt) return "link_emailed";
  return "link_not_emailed";
}

/**
 * The My Day card for a deal that has NOT reached "application sent" but already
 * holds a link. These are phone calls: at this stage nobody has necessarily
 * spoken to the merchant, so the instruction is to call, and what to call about.
 */
export const EARLY_LINK_CARD: Record<Exclude<LinkVerdict, "link_unreadable">, LinkQueueCard> = {
  link_finished: {
    badge: "✍️ Application finished — get it signed",
    tone: "blue",
    chase: true,
    why: "Our record: they finished the application and the document to sign was made. Call and get it signed — do not send another application.",
  },
  link_finished_no_document: {
    badge: "🔧 Application finished — document not made",
    tone: "amber",
    chase: false,
    why: "Our record: they finished the application, but it holds no document to sign yet. Open the Application to see what is still needed — do not send another application.",
  },
  link_opened: {
    badge: "📝 Application started — call to help finish",
    tone: "blue",
    chase: true,
    why: "Our record: they opened the application and have not finished it. Call and help them finish — there is nothing to sign until they do, and nothing new to send.",
  },
  link_emailed: {
    badge: "📨 Application link emailed — not opened",
    tone: "blue",
    chase: true,
    why: "Our record: the application link was emailed and has not been opened. Call, and point them to that email — do not send another application.",
  },
  link_not_emailed: {
    badge: "📝 Application started — link not emailed",
    tone: "amber",
    chase: false,
    why: "Our record: an application link exists for this deal with no email send on it (they may have started on the website). Call them, and email the link from the Application.",
  },
  link_dead: {
    badge: "📤 Application link expired — send a new one",
    tone: "amber",
    chase: false,
    why: "Our record: their application link expired or was cancelled before they finished. Call them, and send a new link from the Application.",
  },
};

/** Appended to the ordinary card when the link read did not come back. */
export const EARLY_LINK_UNREADABLE_NOTE =
  "We could not read whether this merchant already holds an application link — open the Application before sending one.";
