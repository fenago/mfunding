// What the Revenue Playbook may say about a ONE-LINK (universal) application send.
//
// A universal send emails the merchant a link and moves the deal to Application
// Sent. The GoHighLevel document is only made when the merchant finishes the
// questions and goes to sign — so between the send and that moment there is NO
// e-sign document on the merchant, and a screen that judges "sent" from documents
// alone would say "no document was ever sent" about an application that went out.
//
// This file turns the `application-link` `status` answer (src/lib/applicationLinkClient.ts
// readLinkStatus) into evidence the Playbook can show NEXT TO the document read.
// It is deliberately not folded into public.deal_send_evidence — see the foot of
// supabase/migrations/20261229a_universal_application_storage.sql: `has_evidence`
// there means "an application document was read back out of GoHighLevel" and other
// functions advance deals on it. The read-back for a link send is GoHighLevel's own
// email record for the message that carried the link (20261229c), reported by
// `status` as `delivery`. Our own sent_at stamp is shown as OUR record, never as
// proof of delivery.
//
// THREE RULES
//   · unreadable / still checking is never "no link" — only a status answer that
//     was read and says there is no link may be used to say nothing was sent.
//   · every line names whose record it is (ours, or GoHighLevel's).
//   · the server's delivery sentence is shown as written; it is never wrapped in
//     quotation marks as though the whole sentence were GoHighLevel's.
//
// Pure: no network, no React, NO imports — so it runs under the plain test
// runner (scripts/applicationLinkEvidence.test.ts). The three types below mirror
// src/lib/applicationLinkClient.ts; that file's StatusRead is passed in as is, and
// tsc fails the build if the two ever drift apart.
export type LinkState = "none" | "open" | "completed" | "expired" | "revoked";
export type Delivery = "none" | "confirmed" | "unconfirmed" | "failed" | "unreadable";
/** The part of applicationLinkClient's StatusRead this file reads. */
export type StatusRead =
  | { kind: "unreadable"; why: string }
  | {
      kind: "ok";
      status: {
        link: { state: LinkState; sentAt: string | null; sentTo: string | null; firstOpenedAt: string | null; openCount: number | null; completedAt: string | null };
        delivery: Delivery;
        deliveryDetail: string | null;
      };
    };

export type LinkEvidence =
  /** The status read has not come back yet. */
  | { kind: "checking" }
  /** The status read failed or was not understood. NOT "no link". */
  | { kind: "unreadable"; why: string }
  /** Read back: this deal has no application link at all. */
  | { kind: "none" }
  | {
      kind: "link";
      state: LinkState;
      /** False = the link exists but our record holds no email send for it (e.g. the merchant started on the website). */
      emailed: boolean;
      sentAt: string | null;
      sentTo: string | null;
      delivery: Delivery;
      deliveryDetail: string | null;
      firstOpenedAt: string | null;
      /** null = the server did not say — not zero. */
      openCount: number | null;
      /** When the merchant finished the questions — the moment the document to sign is made. */
      completedAt: string | null;
    };

/** `null` = the read is still in flight. */
export function linkEvidenceFrom(read: StatusRead | null): LinkEvidence {
  if (!read) return { kind: "checking" };
  if (read.kind === "unreadable") return { kind: "unreadable", why: read.why };
  const { link, delivery, deliveryDetail } = read.status;
  if (link.state === "none") return { kind: "none" };
  return {
    kind: "link",
    state: link.state,
    emailed: !!link.sentAt,
    sentAt: link.sentAt,
    sentTo: link.sentTo,
    delivery,
    deliveryDetail,
    firstOpenedAt: link.firstOpenedAt,
    openCount: link.openCount,
    completedAt: link.completedAt,
  };
}

/**
 * May the screen say "nothing was sent" as far as application LINKS go?
 * Only when a status answer was read and it says this deal has no link.
 * (The caller still needs its own complete document read to say it outright.)
 */
export const linkReadProvesNoLink = (e: LinkEvidence): boolean => e.kind === "none";

/** True when the merchant holds (or held) an application link — emailed by us or started by them. */
export const hasLinkEvidence = (e: LinkEvidence): e is Extract<LinkEvidence, { kind: "link" }> => e.kind === "link";

export type ReceiptTone = "good" | "wait" | "bad";
export type LinkReceipt = { tone: ReceiptTone; headline: string; lines: string[] };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The receipt for a link. `when` formats a timestamp for the reader.
 * Says nothing about the signature — that comes from GoHighLevel's completed
 * documents (ghl_doc_completions), which the caller reads separately.
 */
export function linkReceipt(e: Extract<LinkEvidence, { kind: "link" }>, when: (iso: string) => string): LinkReceipt {
  const lines: string[] = [];
  let tone: ReceiptTone = "wait";

  const headline = e.emailed
    ? `Application link emailed${e.sentAt ? ` ${when(e.sentAt)}` : ""}${e.sentTo ? ` to ${e.sentTo}` : ""} (our send record).`
    : "This merchant has an application link with no email send on our record (for example, an application they started on the website).";

  // `deliveryDetail` is the SERVER's sentence (it names GoHighLevel's status and
  // quotes GoHighLevel's reason itself), so it is appended as written — never
  // wrapped in quotation marks as if the whole sentence were GoHighLevel's.
  const detail = e.deliveryDetail ? ` ${e.deliveryDetail}` : "";
  if (e.emailed) {
    if (e.delivery === "confirmed") {
      tone = "good";
      lines.push(`Delivery: delivered — read back from GoHighLevel's email record.${detail}`);
    } else if (e.delivery === "failed") {
      tone = "bad";
      lines.push(`Delivery FAILED — read back from GoHighLevel's email record.${detail || " No reason was given."}`);
    } else if (e.delivery === "unconfirmed") {
      lines.push(`Delivery: not confirmed yet.${detail}`);
    } else {
      // "unreadable", or no delivery word for an emailed link.
      lines.push(`Delivery: could not be read back from GoHighLevel. That is not a finding that it failed.${detail}`);
    }
  }

  if (e.firstOpenedAt) {
    lines.push(`Opened: first opened ${when(e.firstOpenedAt)}${e.openCount && e.openCount > 0 ? ` (${plural(e.openCount, "open")} recorded)` : ""}.`);
  } else {
    lines.push("Opened: no open recorded yet.");
  }

  if (e.completedAt) {
    lines.push(`Questions finished ${when(e.completedAt)} — the document to sign was made then.`);
  } else {
    lines.push("Questions not finished yet. The document to sign is made when the merchant finishes them, so no e-sign document existing yet is expected.");
  }

  if (e.state === "revoked") {
    if (tone !== "bad") tone = "wait";
    lines.push("This link was revoked by staff and no longer opens.");
  } else if (e.state === "expired") {
    if (tone !== "bad") tone = "wait";
    lines.push("This link has expired and no longer opens — resend it from Application.");
  }

  return { tone, headline, lines };
}
