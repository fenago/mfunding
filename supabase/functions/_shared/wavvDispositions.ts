// wavvDispositions — WHAT each WAVV disposition does to the board.
//
// The pure half of wavv-disposition-sync: the tag → action MAPPING, the list of
// values we deliberately ignore, the label → tag convention and the forward-only
// stage rule. It lives here, away from the function's Deno.serve, so it can be
// imported by a test (wavvDispositions.test.ts) without starting a server.
// wavv-disposition-sync/index.ts is the only runtime consumer.
//
// The setters' own copy of this list is SETTER_DISPOSITIONS in
// src/data/setterCallScripts.tsx (Setter Guide + Dialing Machine). The test
// fails when the two disagree — change both together.

export const STAGE_NEW_LEAD = "d60d563a-9904-423f-9a8e-0d0df0b12976"; // never a target
export const STAGE_CONTACTED = "bc68ac6f-d45d-4d56-b1c8-c10a7ec4fdf7";
export const STAGE_QUALIFYING = "27960f79-0b08-48ac-8fee-f4a9bf7748e3";
export const STAGE_APPLICATION_SENT = "2071ceb6-b0cf-4700-b57b-f8a3ef4b15bf";
export const STAGE_DOCS_COLLECTED = "c49fa9f8-a155-4d14-a597-2b23fd937b32";

export type Action =
  | { kind: "stage"; stageId: string }
  | { kind: "lost" }
  | { kind: "dnc" };

// Tag names verified against the live WAVV Manager → Call Dispositions config
// (owner screenshot 2026-08-17): Interested→wavv-interested, Callback→
// wavv-callback, Appointment Set→wavv-appointment-set, plus the negative set.
//
// OWNER RULING 8/17 ("go with option A"): WAVV natively sets negative-outcome
// opportunities to LOST at disposition time (verified: lastStatusChangeAt ==
// call time). Not-interested cards therefore leave the open board and live
// under the Lost filter — we do NOT resurrect them to Contacted. The lost
// actions below are idempotent BACKSTOPS for calls WAVV misses; the sweep's
// real jobs are the DNC hard-suppression and the POSITIVE forward moves
// (WAVV does not advance stages — we do).
// OWNER RULING 8/22 (outcome-ladder dispositions): the two application outcomes
// "Full App + Statements" (tag wavv-full-app-statements) → Docs Collected and
// "Full Application" (tag wavv-full-application) → Application Sent were added
// at the TOP of the ladder. wavv-interested stays mapped as a legacy drain.
//
// ⚠️ CORRECTION, measured against the live mirror on 2026-08-28: this note used
// to say "None" and "Interested" were REPURPOSED into those two outcomes. They
// were not — WAVV ADDED the new values and kept the old ones. All four are
// still being written: over the 14 days to 8/28 the mirror holds 466 "None",
// 5 "Interested", 2 "Full App + Statements" and 1 "Full Application". So:
//   • wavv-interested is NOT dead and its mapping must stay;
//   • "None" is not a retired value, it is 466 ANSWERED calls with no outcome
//     recorded — including 7-minute talks that produced a signed application.
//     It correctly has NO action here (we cannot guess what happened on a call
//     nobody dispositioned), and it must NEVER be given one. Those calls are
//     surfaced for a human on Setter Performance → Disposition Review, which
//     pairs each one with what the pipeline says actually happened.
export const MAPPING: Array<{ tag: string; action: Action }> = [
  { tag: "wavv-not-interested", action: { kind: "lost" } },
  { tag: "wavv-bad-number", action: { kind: "lost" } },
  { tag: "wavv-do-not-contact", action: { kind: "dnc" } },
  { tag: "wavv-full-app-statements", action: { kind: "stage", stageId: STAGE_DOCS_COLLECTED } },
  { tag: "wavv-full-application", action: { kind: "stage", stageId: STAGE_APPLICATION_SENT } },
  { tag: "wavv-interested", action: { kind: "stage", stageId: STAGE_QUALIFYING } }, // legacy pre-rename tag
  { tag: "wavv-appointment-set", action: { kind: "stage", stageId: STAGE_QUALIFYING } },
  { tag: "wavv-callback", action: { kind: "stage", stageId: STAGE_CONTACTED } },
  // ── THE 9/25 ROWS (added 2026-12-30). ───────────────────────────────────────
  // On 2026-09-25 three new values started arriving from WAVV and the old ones
  // they replace went quiet. Mirror counts, 9/25 → 12/22 (wavv_calls):
  //   "Application Sent"  29 calls / 29 contacts, all answered, median 324s
  //                       (replaces "Full Application": 2 since 9/25, last 10/6)
  //   "Follow Up"         75 calls / 56 contacts, all answered, median 63s
  //                       (replaces "Callback": 18 since 9/25, last 12/9)
  //   "Wrong Number"     537 calls / 523 contacts, all answered, median 18s
  //                       (replaces "Bad Number": 6 since 9/25)
  // Each takes the action of the row it replaced: an application that went out →
  // Application Sent; reached, call again → Contacted; not this merchant's phone
  // → Lost, exactly like wavv-bad-number. NOT do-not-contact: a wrong number is a
  // dead record, not an opt-out, and DND kills every open deal the customer has.
  //
  // ⚠️ MAPPED IS NOT THE SAME AS FIRING. These three tag names are the label →
  // tag CONVENTION (dispositionToTag), not something observed. Checked live on
  // 2026-12-30: the location has no such tags (14 wavv-* tags exist, none of
  // these), zero contacts carry them, and 15 recently-dispositioned contacts
  // (5 per value) held no wavv-* tag from the call. So WAVV is writing NO tag for
  // these rows today, no "Contact Tag added" workflow can fire, and these entries
  // are dormant until the tag is set on each row in WAVV → Call Dispositions
  // (Agency dashboard). The nightly sweep searches every tag here, so once WAVV
  // writes them the move happens the same night even with no workflow; the
  // real-time path additionally needs one "Contact Tag added" workflow per tag.
  { tag: "wavv-application-sent", action: { kind: "stage", stageId: STAGE_APPLICATION_SENT } },
  { tag: "wavv-follow-up", action: { kind: "stage", stageId: STAGE_CONTACTED } },
  { tag: "wavv-wrong-number", action: { kind: "lost" } },
];

// Compile-time guard against the one unforgivable mistake.
for (const m of MAPPING) {
  if (m.action.kind === "stage" && m.action.stageId === STAGE_NEW_LEAD) {
    throw new Error("MAPPING must never target New Lead — that stage fires MCA 01");
  }
}

// ── DELIBERATELY UNMAPPED, WHICH IS NOT THE SAME AS NOT YET MAPPED ──────────
//
// In the code above, a disposition we CHOSE not to act on and one that WAVV
// added last Tuesday look identical: both are simply absent from MAPPING. That
// is the same shape as every other defect this codebase keeps relearning —
// absence standing in for two different facts — except here the absent thing is
// a DECISION rather than a read.
//
// So every value we knowingly ignore is listed here WITH ITS REASON. The weekly
// drift check (action:"drift") alerts on anything in neither list. Adding a
// value here is therefore a visible decision in a diff, not a silent mute —
// which matters, because the cheapest way to fix a noisy detector is to disable
// it, and this list is the thing that stops that being necessary.
//
// ⚠️ Do NOT add a value here to quiet an alert you have not understood.
// "Partial Application" (12 calls, median 294s) sat unmapped for weeks and
// belongs in MAPPING, not in this list. The test is whether acting on it would
// be WRONG, not whether acting on it is inconvenient.
export const IGNORED_DISPOSITIONS: Array<{ value: string; why: string }> = [
  { value: "None", why: "Answered calls nobody dispositioned. We cannot guess what happened, and guessing is how a 7-minute call that produced a signed application gets filed as nothing. Surfaced for a human on Setter Performance → Disposition Review instead." },
  { value: "(unset)", why: "Same as None, but WAVV never wrote a disposition at all (null in the mirror)." },
  { value: "No Answer", why: "Nobody picked up. Lead stays in New Lead for redial — see the header note." },
  { value: "Voice Message", why: "Voicemail drop. Not contact: 7% carry the human flag and 6.8k of 27k are under 30 seconds." },
  { value: "Call Blocked", why: "Never connected — 0% human, every call under 30 seconds." },
  { value: "Agent Canceled", why: "The setter hung up before connection. Nothing happened to the merchant." },
  { value: "System Callback", why: "WAVV's own automated callback, not a setter outcome. Distinct from 'Callback': 1,179 of 2,325 are under 30 seconds where 'Callback' has none. Verified 2026-09-30 to be a separate WAVV value, not a normalization of Callback (disposition_original is null on every row)." },
  { value: "Disconnected", why: "Line dropped. No outcome to record." },
];

// Rows whose LABEL was renamed in WAVV while the tag stayed. The convention below
// cannot guess these, so they are stated. "Interested" became "Partial
// Application" on 2026-09-02 and kept wavv-interested (owner ruling: still →
// Qualifying). Without this the weekly drift check files "Partial Application"
// as unmapped although its tag has been mapped all along.
const RENAMED_LABEL_TAGS: Record<string, string> = {
  "Partial Application": "wavv-interested",
};

/**
 * WAVV's disposition label → the GHL tag their integration writes.
 *
 * ⚠️ THIS IS A CONVENTION, NOT A CONTRACT. It is inferred from the eight tags in
 * MAPPING matching their labels under this transform ("Full App + Statements" →
 * wavv-full-app-statements, "Do Not Contact" → wavv-do-not-contact). WAVV could
 * name a new tag anything. The drift report prints the derived tag next to the
 * raw label precisely so a human can see when the guess stops holding, rather
 * than the detector quietly matching nothing and reporting a clean week.
 */
export function dispositionToTag(label: string): string {
  const known = RENAMED_LABEL_TAGS[label];
  if (known) return known;
  return `wavv-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

export type DispositionStatus = "mapped" | "ignored" | "UNMAPPED";

/**
 * Where a WAVV disposition LABEL stands: acted on, knowingly ignored, or neither.
 * The one definition the weekly drift check uses. "mapped" means the tag this
 * label would produce BY CONVENTION is in MAPPING — it does not prove WAVV writes
 * that tag (see the warning on dispositionToTag and on the 9/25 rows above).
 */
export function classifyDisposition(label: string): { tag: string; status: DispositionStatus } {
  const tag = dispositionToTag(label);
  if (IGNORED_DISPOSITIONS.some((i) => i.value === label)) return { tag, status: "ignored" };
  return { tag, status: MAPPING.some((m) => m.tag === tag) ? "mapped" : "UNMAPPED" };
}

// ── STAGE ORDER, SO A DISPOSITION CANNOT DEMOTE A DEAL. ─────────────────────
// Every stage this function can target, in pipeline order. Mirrors
// public.deals_stage_rank() and the MCA pipeline's stage list.
//
// The move test below was pure equality — skip if the card is ALREADY at the
// target — which is idempotent but not monotone. A `wavv-callback` on a
// merchant who has already been sent an application maps to Contacted and, with
// only an equality check, drags the card two rungs down. The app then mirrors
// that card move back into deals.status through ghl-webhook, so one voicemail
// disposition can undo a real application send.
//
// A disposition reports what happened on ONE phone call. It is not a verdict on
// everything the deal has already achieved, so it may raise the card and never
// lower it. Unmapped stages (anything past Docs Collected, where dispositions
// have no business) return undefined and are left strictly alone.
export const STAGE_RANK: Record<string, number> = {
  [STAGE_NEW_LEAD]: 0,
  [STAGE_CONTACTED]: 1,
  [STAGE_QUALIFYING]: 2,
  [STAGE_APPLICATION_SENT]: 3,
  [STAGE_DOCS_COLLECTED]: 4,
};

/**
 * Would moving this opportunity to `targetStageId` walk it BACKWARD?
 *
 * True only when both stages are known rungs and the target is strictly behind.
 * An unknown current stage (the card sits somewhere deeper in the pipeline than
 * dispositions ever touch) counts as backward too — a disposition must never
 * pull a submitted or funded deal back to Contacted.
 */
export function wouldRetreat(currentStageId: string, targetStageId: string): boolean {
  const target = STAGE_RANK[targetStageId];
  if (target === undefined) return false; // not a ranked target; nothing to compare
  const current = STAGE_RANK[currentStageId];
  if (current === undefined) return true; // deeper than anything we map — leave it
  return target < current;
}
