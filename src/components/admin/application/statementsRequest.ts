// The automatic bank-statements request, as one line for the staff application screen.
//
// After the signed application comes back, the system asks the merchant for bank
// statements (or finds that GoHighLevel's own email already did, or that statements
// are already on file). `application-link` `status` reports what happened; this
// turns it into the one line shown under the Sign step.
//
// Three rules this file exists to keep:
//   · "delivered" is said ONLY when GoHighLevel's email record was read back as
//     delivered. Sent is not delivered; our own row is not proof.
//   · Could-not-read is never drawn as "not requested". Neither is a state this
//     screen does not recognise.
//   · Detail text comes from the server's record and the delivery check. It is
//     shown as a quote with its source named — never reworded into our own claim.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export type StatementsRequest = {
  /** none | unreadable | claimed | sent | found_existing | skipped | failed — kept as sent, so a new state is not mistaken for an old one. */
  state: string;
  at: string | null;
  source: string | null;
  sentTo: string | null;
  /** confirmed | unconfirmed | failed | unreadable | null */
  delivery: string | null;
  deliveryDetail: string | null;
  detail: string | null;
};

/** Absent or not an object with a state → null (an older server: show nothing). */
export function parseStatementsRequest(v: unknown): StatementsRequest | null {
  if (!isObj(v) || !str(v.state)) return null;
  return { state: str(v.state)!, at: str(v.at), source: str(v.source), sentTo: str(v.sentTo), delivery: str(v.delivery), deliveryDetail: str(v.deliveryDetail), detail: str(v.detail) };
}

export type StatementsLine = {
  tone: "good" | "wait" | "bad" | "unknown";
  text: string;
  /** The record's own words, shown in quotes after `quoteSource`. */
  quote: string | null;
  quoteSource: string | null;
};

export const STATEMENTS_UNREADABLE = "Could not read whether statements were requested";

function deliveryPart(r: StatementsRequest): Pick<StatementsLine, "tone" | "quote" | "quoteSource"> & { words: string } {
  if (r.delivery === "confirmed") return { tone: "good", words: "delivered", quote: null, quoteSource: null };
  if (r.delivery === "unconfirmed") return { tone: "wait", words: "delivery not confirmed", quote: null, quoteSource: null };
  if (r.delivery === "failed") return { tone: "bad", words: "delivery failed", quote: r.deliveryDetail, quoteSource: "The delivery check says" };
  // "unreadable", missing, or a word this screen does not know: we did not confirm anything.
  return { tone: "unknown", words: "could not check delivery", quote: r.delivery === "unreadable" ? r.deliveryDetail : null, quoteSource: "The delivery check says" };
}

/**
 * `signed` — true ONLY when the signature was read back as signed. Unknown is false:
 *            "not requested yet" is a nudge, and it is not given on a guess.
 * `fmt`    — how a timestamp is shown (null when it cannot be).
 */
export function statementsRequestLine(r: StatementsRequest | null, signed: boolean, fmt: (iso: string | null) => string | null): StatementsLine | null {
  if (!r) return null;
  const when = fmt(r.at);
  const none = { quote: null, quoteSource: null };
  switch (r.state) {
    case "none":
      return signed ? { tone: "wait", text: "Bank statements: not requested yet", ...none } : null;
    case "sent": {
      const d = deliveryPart(r);
      const sent = [r.sentTo ? `sent to ${r.sentTo}` : null, when].filter(Boolean).join(" ");
      return { tone: d.tone, text: `Bank statements requested${sent ? ` — ${sent}` : ""} · ${d.words}`, quote: d.quote, quoteSource: d.quote ? d.quoteSource : null };
    }
    case "found_existing": {
      const d = deliveryPart(r);
      return { tone: d.tone, text: `Bank statements requested by the GoHighLevel email${when ? ` ${when}` : ""} · ${d.words}`, quote: d.quote, quoteSource: d.quote ? d.quoteSource : null };
    }
    case "skipped":
      return { tone: "good", text: "Statements already on file — no request sent", ...none };
    case "failed":
      return { tone: "bad", text: "Statements request NOT sent", quote: r.detail, quoteSource: r.detail ? "Our record says" : null };
    case "claimed":
      // The send has been started but not recorded as out. Not a send, and not a failure.
      return { tone: "wait", text: `Bank statements request is being sent${when ? ` (started ${when})` : ""} — check again in a minute`, ...none };
    default:
      // "unreadable", or a state this screen does not know.
      return { tone: "unknown", text: STATEMENTS_UNREADABLE, quote: r.state === "unreadable" ? r.detail : null, quoteSource: r.state === "unreadable" && r.detail ? "The read said" : null };
  }
}
