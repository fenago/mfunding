// applicationLinkBoard — what the boards may say about an application that went
// out as ONE LINK (the application every send has used since the cutover).
//
// WHY THIS EXISTS. The boards (the deal header badge, the processor's
// application chase, the setter lists) decide "sent / complete / signed" from
// three old-flow facts: deals.application_sent_at, the old application's own
// completeness rule, and e-sign documents read back from GoHighLevel. A link
// send has NONE of them until the merchant finishes:
//   · a merchant who starts on the website gets a link with no stage stamp;
//   · the document to sign is only made when the merchant presses Finish;
//   · the old completeness rule asks for fields the new application never asks.
// So MF-2026-0586 — link emailed, opened, finished, document out for signature —
// read "Application not sent", "no send on record", "69% done". Staff reading
// that re-send, or chase the wrong thing.
//
// WHERE EACH FACT COMES FROM (and how it is worded)
//   · emailed / opened / finished / document made — OUR record, the
//     application_links row our own server stamps. "Opened" and "finished" are
//     things the merchant did on our page, so they are evidence the link
//     reached them. "Emailed" alone is only proof we tried: delivery is read
//     back from GoHighLevel on the Application screen, not here, and this file
//     never says "delivered".
//   · signed — never from the link. Read from GoHighLevel's signed documents,
//     exactly as before (SignatureState).
//
// UNREADABLE IS NEVER "NO LINK". A failed or unfinished read of the links is its
// own state, and it stops the boards printing "not sent" / "never sent" — it
// does not get rendered as an empty answer.
//
// THE OLD FLOW IS LEFT ALONE. linkGoverns() hands a deal to this file only when
// it has a link that is not older than its last old-flow send. A deal with only
// old-flow documents has no link, gets `null` back everywhere, and renders
// exactly as it did.
//
// Pure: no network, no React.

import type { SignatureState } from "./applicationSignature";

/** The columns the boards read off application_links. Nothing secret: no token,
 *  no signing link. */
export interface LinkRecord {
  deal_id: string | null;
  sent_to_email: string | null;
  sent_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  first_opened_at: string | null;
  open_count: number | null;
  completed_at: string | null;
  document_id: string | null;
  created_at: string | null;
  /**
   * Does our record hold an email send for this link? Only set by
   * deal_application_link_status(), which withholds the ADDRESS from a reader
   * who cannot read the application itself — so the address can be null while
   * the send is real. Absent (a direct table read) = judge it from the address.
   */
  emailed?: boolean | null;
}

export const LINK_COLUMNS =
  "deal_id, sent_to_email, sent_at, expires_at, revoked_at, first_opened_at, open_count, completed_at, document_id, created_at";

export interface LinkFacts {
  kind: "link";
  /** Our record of emailing the link. null = no email on record (e.g. the merchant started on the website and none was stamped). */
  sentAt: string | null;
  sentTo: string | null;
  openedAt: string | null;
  openCount: number;
  /** The merchant pressed Finish on the application page. */
  finishedAt: string | null;
  /** Our record holds the id GoHighLevel gave back when the document to sign was made. */
  documentMade: boolean;
  /** The link can no longer be used and the merchant never finished. */
  dead: "cancelled" | "expired" | null;
  deadAt: string | null;
  createdAt: string | null;
}

export type LinkBoard =
  /** The read has not come back yet. NOT "no link". */
  | { kind: "checking" }
  /** The read failed. NOT "no link". */
  | { kind: "unreadable"; why: string }
  /** Read back: this deal has no application link. */
  | { kind: "none" }
  | LinkFacts;

const ms = (iso: string | null | undefined): number => {
  if (!iso) return NaN;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : NaN;
};

/** Fold every link a deal has into the one that matters: a finished one first,
 *  then the newest one still usable, then the newest of any kind. */
export function linkBoardFromRecords(rows: LinkRecord[], now: number = Date.now()): LinkBoard {
  if (rows.length === 0) return { kind: "none" };
  const newest = (a: LinkRecord, b: LinkRecord) => (ms(b.created_at) || 0) - (ms(a.created_at) || 0);
  const isDead = (r: LinkRecord) => !!r.revoked_at || (Number.isFinite(ms(r.expires_at)) && ms(r.expires_at) <= now);
  const finished = rows.filter((r) => !!r.completed_at).sort((a, b) => (ms(b.completed_at) || 0) - (ms(a.completed_at) || 0));
  const live = rows.filter((r) => !isDead(r)).sort(newest);
  const pick = finished[0] ?? live[0] ?? [...rows].sort(newest)[0];
  const dead: LinkFacts["dead"] = pick.completed_at ? null : pick.revoked_at ? "cancelled" : isDead(pick) ? "expired" : null;
  return {
    kind: "link",
    sentAt: pick.sent_at && (pick.emailed ?? !!pick.sent_to_email) ? pick.sent_at : null,
    sentTo: pick.sent_to_email,
    openedAt: pick.first_opened_at,
    openCount: Number(pick.open_count) || 0,
    finishedAt: pick.completed_at,
    documentMade: !!pick.document_id,
    dead,
    deadAt: dead === "cancelled" ? pick.revoked_at : dead === "expired" ? pick.expires_at : null,
    createdAt: pick.created_at,
  };
}

/** Group a batch of link rows by deal. Deals asked about and absent get "none" —
 *  but ONLY from a read that succeeded; the caller decides that. */
export function linkBoardsByDeal(rows: LinkRecord[], dealIds: string[], now: number = Date.now()): Map<string, LinkBoard> {
  const grouped = new Map<string, LinkRecord[]>();
  for (const r of rows) {
    if (!r.deal_id) continue;
    const list = grouped.get(r.deal_id);
    if (list) list.push(r);
    else grouped.set(r.deal_id, [r]);
  }
  const out = new Map<string, LinkBoard>();
  for (const id of dealIds) out.set(id, linkBoardFromRecords(grouped.get(id) ?? [], now));
  return out;
}

/**
 * Rows of public.deal_application_link_status(uuid[]) → one answer per deal.
 *
 * That function returns AT LEAST ONE ROW for every deal it answered for
 * (has_link = false when the deal has no link, otherwise one row per link). So:
 *   · a deal with a has_link=false row  → "none"  — read, and there is no link
 *   · a deal with link rows             → folded like any other set of links
 *   · a deal asked about with NO row    → "unreadable" — it was not answered for
 *     (the reader may not see that deal). Never "none".
 * Returns null when the answer is not a list of rows at all — the whole read is
 * then unreadable, and the caller says so for every deal.
 */
export function linkBoardsFromStatusRows(data: unknown, dealIds: string[], now: number = Date.now()): Map<string, LinkBoard> | null {
  if (!Array.isArray(data)) return null;
  const answered = new Set<string>();
  const links: LinkRecord[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Partial<LinkRecord> & { has_link?: unknown };
    if (typeof r.deal_id !== "string" || typeof r.has_link !== "boolean") return null;
    answered.add(r.deal_id);
    if (r.has_link) links.push(r as LinkRecord);
  }
  const folded = linkBoardsByDeal(links, dealIds, now);
  const out = new Map<string, LinkBoard>();
  for (const id of dealIds) {
    out.set(
      id,
      answered.has(id)
        ? (folded.get(id) as LinkBoard)
        : { kind: "unreadable", why: "the application-link read did not answer for this deal" },
    );
  }
  return out;
}

/**
 * Does the link — rather than the old-flow send record — describe this deal's
 * application right now? Yes when there is a link and no old-flow send that is
 * NEWER than it. (A staff link send stamps the deal with the same moment, so
 * equal counts as the link.)
 */
export function linkGoverns(board: LinkBoard | null | undefined, oldSentAt: string | true | null | undefined): LinkFacts | null {
  if (!board || board.kind !== "link") return null;
  if (typeof oldSentAt !== "string") return board;
  const old = ms(oldSentAt);
  const ref = Math.max(ms(board.finishedAt) || 0, ms(board.sentAt) || 0, ms(board.createdAt) || 0);
  if (!Number.isFinite(old) || ref === 0) return board;
  return ref >= old - 60_000 ? board : null;
}

/** "Dec 29" in New York time. */
export function linkDay(iso: string | null | undefined): string {
  const t = ms(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
}

/** "Dec 29, 6:43 PM ET" */
export function linkWhen(iso: string | null | undefined): string {
  const t = ms(iso);
  if (!Number.isFinite(t)) return "";
  return (
    new Date(t).toLocaleString("en-US", {
      month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
    }) + " ET"
  );
}

export type LinkBadgeTone = "red" | "amber" | "sky" | "gray";

export interface LinkBadge {
  tone: LinkBadgeTone;
  label: string;
  /** The evidence, and whose record each piece is. */
  title: string;
  /** Only "still reading" — lists that stay quiet about rows with no application may skip it. */
  pending?: boolean;
}

const OURS = "Our record";

function sentLine(l: LinkFacts): string {
  if (!l.sentAt) return `${OURS} holds no email for this link — the merchant may have started on the website.`;
  return `${OURS}: application link emailed${l.sentTo ? ` to ${l.sentTo}` : ""} ${linkWhen(l.sentAt)}. Delivery is checked on the Application screen, not here.`;
}

function openedLine(l: LinkFacts): string {
  if (!l.openedAt) return `${OURS} shows the link has not been opened.`;
  return `${OURS}: the link was opened ${l.openCount > 1 ? `${l.openCount} times, first ` : ""}${linkWhen(l.openedAt)}.`;
}

/**
 * What the application badge says for a deal whose application is a link.
 * `null` = this file has nothing to say; render the badge exactly as before.
 *
 *  · a SIGNED application is never re-described here — signed is signed.
 *  · an unreadable link read only steps in where the old rendering would have
 *    said "not sent" / "never sent"; a positive old-flow answer stands.
 */
export function linkBadge(
  board: LinkBoard | null | undefined,
  signature: SignatureState,
  oldSentAt: string | true | null | undefined,
  /** "confirmed" = an application document was read back out of GoHighLevel. */
  sendEvidence?: "confirmed" | "none" | "unknown",
): LinkBadge | null {
  if (!board || signature.kind === "signed") return null;

  if (board.kind === "checking" || board.kind === "unreadable") {
    // Only the two NEGATIVE old-flow answers are withheld.
    const oldSaysNothingSent = signature.kind === "unsigned" && (sendEvidence === "none" || !oldSentAt);
    if (!oldSaysNothingSent) return null;
    if (board.kind === "checking") {
      return { tone: "gray", pending: true, label: "Checking application…", title: "Reading whether an application link was sent to this merchant." };
    }
    return {
      tone: "amber",
      label: "Application: could not read",
      title:
        `Whether an application link was sent to this merchant could not be read (${board.why}). ` +
        `This is NOT a claim that nothing was sent. Open the Application before sending one or chasing a signature.`,
    };
  }

  const l = linkGoverns(board, oldSentAt);
  if (!l) return null;

  if (l.finishedAt) {
    const fin = `${OURS}: the merchant finished the application ${linkWhen(l.finishedAt)}.`;
    if (!l.documentMade) {
      return {
        tone: "amber",
        label: `Finished ${linkDay(l.finishedAt)} · document not made`,
        title: `${fin} ${OURS} holds no document to sign for it yet. Open the Application — it shows what is still needed before the document can go out. Do not send another application.`,
      };
    }
    const doc =
      sendEvidence === "confirmed"
        ? "An application document for this merchant was read back from GoHighLevel."
        : `${OURS} holds the document GoHighLevel made for signing; it has not been read back in GoHighLevel's document list here yet.`;
    if (signature.kind === "unknown") {
      return {
        tone: "amber",
        label: `Finished ${linkDay(l.finishedAt)} · signature not checked`,
        title: `${fin} ${doc} Whether it is signed could not be read (${signature.message}) — that is unknown, not unsigned. Do not send another application.`,
      };
    }
    return {
      tone: "red",
      label: `Finished ${linkDay(l.finishedAt)} · UNSIGNED`,
      title: `${fin} ${doc} GoHighLevel's signed documents for this merchant show no signed application. Chase the signature — do not send another application.`,
    };
  }

  if (l.dead) {
    const word = l.dead === "cancelled" ? "cancelled" : "expired";
    return {
      tone: "gray",
      label: `Application link ${word}${l.deadAt ? ` ${linkDay(l.deadAt)}` : ""} · not finished`,
      title: `${sentLine(l)} ${openedLine(l)} ${OURS}: the link ${l.dead === "cancelled" ? "was cancelled" : "expired"}${l.deadAt ? ` ${linkWhen(l.deadAt)}` : ""} before the merchant finished. A new link has to be sent from the Application.`,
    };
  }

  if (l.openedAt) {
    return {
      tone: "sky",
      label: `Application opened ${linkDay(l.openedAt)} · not finished`,
      title: `${sentLine(l)} ${openedLine(l)} The merchant has not finished it, so there is nothing to sign yet. Chase them to finish — do not send another application.`,
    };
  }

  if (l.sentAt) {
    return {
      tone: "sky",
      label: `Application emailed ${linkDay(l.sentAt)} · not opened`,
      title: `${sentLine(l)} ${openedLine(l)} There is nothing to sign until the merchant finishes it.`,
    };
  }

  return {
    tone: "gray",
    label: "Application link made · not emailed",
    title: `${sentLine(l)} ${openedLine(l)} Open the Application to email it.`,
  };
}
