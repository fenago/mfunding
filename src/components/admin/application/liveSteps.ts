// The five step cards of the LIVE application.
//
// Steps 1 and 2 (Qualify, Send) depend only on the answers, so they are worked out
// here, live, as the rep types. Steps 3 to 5 also depend on things only the server
// can see — the signature, the documents on file, Product Fit — so those come from
// the server's own steps. When the server's steps are not available the cards say
// so: this screen never works out "not signed" or "no statements" for itself.
import type { DocDef, Stage, StageStatus } from "@/lib/universalApp";
import type { ServerStep } from "@/lib/applicationLinkClient";

export const SERVER_STAGES: Stage[] = ["sign", "submit", "fund"];
export const NOT_CHECKED = "Could not check this step — the signature, the documents on file and Product Fit are read from the server. Use “Check again”.";
export const NOT_SAVED_YET = "Nothing has been saved or sent yet.";
export const CHECKING = "Checking what is on file…";

/**
 * `server` — the steps from the last status read; null when there is none.
 * `why`    — "fresh": no application has been saved yet, so there is nothing for the server to know;
 *            "loading": the read is still running; null: the read is done (and `server` is its answer, or null if it failed).
 */
export function liveSteps(local: StageStatus[], server: ServerStep[] | null, why: "fresh" | "loading" | null): StageStatus[] {
  return local.map((s) => {
    if (!SERVER_STAGES.includes(s.stage)) return s;
    if (why) return { ...s, ready: false, blockers: [why === "fresh" ? NOT_SAVED_YET : CHECKING], missingDocs: [], overridden: false };
    const theirs = server?.find((x) => x.stage === s.stage);
    if (!theirs) return { ...s, ready: false, blockers: [NOT_CHECKED], missingDocs: [], overridden: false };
    const missingDocs: DocDef[] = theirs.missingDocs.map((label, i) => ({ key: `server-${s.stage}-${i}`, label, requiredAt: s.stage, source: "" }));
    return { ...s, ready: theirs.ready, blockers: theirs.blockers, missingDocs, overridden: false };
  });
}
