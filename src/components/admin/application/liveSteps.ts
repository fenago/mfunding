// The five step cards of the LIVE application.
//
// Steps 1 and 2 (Qualify, Send) depend only on the answers, so they are worked out
// here, live, as the rep types. Step 3 (Sign) is never worked out from the answers:
// the signature is read back from our record of signed documents (the same read as
// every "Signed" badge), and the server lists what the merchant still has to answer. Steps 4 and 5 (Submit, Fund) are not checked by this screen at all —
// they depend on the documents on file and Product Fit, which are worked on the
// deal — so the cards say so. This screen never works out "not signed" or "no
// statements" for itself.
import type { Stage, StageStatus } from "@/lib/universalApp";
import type { ServerStep } from "@/lib/applicationLinkClient";

export const NOT_CHECKED = "Could not check this step — the signature is read from the server. Use “Check again”.";
export const SIGNATURE_UNREAD = "Could not read whether the merchant has signed. Use “Check again”.";
const SERVER_UNSIGNED = "The merchant has not signed yet.";
export const NOT_SAVED_YET = "Nothing has been saved or sent yet.";
export const CHECKING = "Checking what is on file…";
export const AFTER_SIGNING = "Not checked on this screen — statements, documents and Product Fit are worked on the deal once the merchant has signed.";

const LATER: Stage[] = ["submit", "fund"];

/**
 * `server` — the steps from the last status read; null when there is none.
 * `why`    — "fresh": no application has been saved yet, so there is nothing for the server to know;
 *            "loading": the read is still running; null: the read is done (and `server` is its answer, or null if it failed).
 * `signature` — what the signature read says. "signed" settles the step: a signed application is
 *            signed whatever is typed here later. The server's step list cannot see a signature, so
 *            its "not signed" is only repeated when this read agrees.
 * `labelFor` — a field's label, for the keys the server lists as missing.
 */
export function liveSteps(local: StageStatus[], server: ServerStep[] | null, why: "fresh" | "loading" | null, labelFor: (key: string) => string = (k) => k, signature: "signed" | "unsigned" | "unknown" | "loading" = "unknown"): StageStatus[] {
  return local.map((s) => {
    const blank = { ...s, ready: false, missingFields: [], missingDocs: [], overridden: false };
    if (LATER.includes(s.stage)) return { ...blank, blockers: [AFTER_SIGNING] };
    if (s.stage !== "sign") return s;
    if (signature === "signed") return { ...blank, ready: true, blockers: [] };
    if (why) return { ...blank, blockers: [why === "fresh" ? NOT_SAVED_YET : CHECKING] };
    if (signature === "loading") return { ...blank, blockers: [CHECKING] };
    const theirs = server?.find((x) => x.stage === "sign");
    if (!theirs) return { ...blank, blockers: [NOT_CHECKED] };
    // The server may name a missing line by key or by label. The SSN is typed by the owner on the document itself.
    const missing = theirs.missing.filter((k) => !/(_ssn$|\bSSN\b|social security)/i.test(k));
    const blockers = theirs.blockers.map((b) => (b === SERVER_UNSIGNED && signature === "unknown" ? SIGNATURE_UNREAD : b));
    if (missing.length > 0) blockers.push(`The merchant still has to answer: ${missing.map(labelFor).join(", ")}.`);
    return { ...blank, ready: theirs.ready, blockers };
  });
}
