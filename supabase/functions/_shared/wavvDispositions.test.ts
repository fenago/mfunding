// deno test --allow-read supabase/functions/_shared/wavvDispositions.test.ts
//
// What each WAVV disposition does to the board, and that the setters' own list
// (src/data/setterCallScripts.tsx — Setter Guide, Call Script, Dialing Machine)
// says the same thing the sync does.

import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  IGNORED_DISPOSITIONS, MAPPING, STAGE_APPLICATION_SENT, STAGE_CONTACTED, STAGE_DOCS_COLLECTED,
  STAGE_NEW_LEAD, STAGE_QUALIFYING, classifyDisposition, dispositionToTag, wouldRetreat,
} from "./wavvDispositions.ts";

const actionFor = (tag: string) => MAPPING.find((m) => m.tag === tag)?.action;

// ── The three rows WAVV added on 2026-09-25 ──────────────────────────────────
Deno.test("Application Sent moves the card to Application Sent", () => {
  assertEquals(dispositionToTag("Application Sent"), "wavv-application-sent");
  assertEquals(actionFor("wavv-application-sent"), { kind: "stage", stageId: STAGE_APPLICATION_SENT });
});

Deno.test("Follow Up gets exactly what Callback gets", () => {
  assertEquals(dispositionToTag("Follow Up"), "wavv-follow-up");
  assertEquals(actionFor("wavv-follow-up"), actionFor("wavv-callback"));
  assertEquals(actionFor("wavv-follow-up"), { kind: "stage", stageId: STAGE_CONTACTED });
});

Deno.test("Wrong Number gets exactly what Bad Number gets, and is never do-not-contact", () => {
  assertEquals(dispositionToTag("Wrong Number"), "wavv-wrong-number");
  assertEquals(actionFor("wavv-wrong-number"), actionFor("wavv-bad-number"));
  assertEquals(actionFor("wavv-wrong-number")?.kind, "lost");
  // Only an explicit opt-out may set DND: it kills every open deal the customer has.
  assertEquals(MAPPING.filter((m) => m.action.kind === "dnc").map((m) => m.tag), ["wavv-do-not-contact"]);
});

// ── Every value live in the mirror is a decision, not an absence ─────────────
// The 20 values in wavv_calls on 2026-12-30 (all-time; Partial Application is the
// 20th, tested just below). A new one shows up in the
// weekly drift check; this pins the ones we already know about.
const LIVE: Record<string, "mapped" | "ignored"> = {
  "Voice Message": "ignored", "No Answer": "ignored", "Call Blocked": "ignored", "System Callback": "ignored",
  "(unset)": "ignored", "Disconnected": "ignored", "None": "ignored", "Agent Canceled": "ignored",
  "Not Interested": "mapped", "Do Not Contact": "mapped", "Bad Number": "mapped", "Wrong Number": "mapped",
  "Follow Up": "mapped", "Callback": "mapped", "Application Sent": "mapped", "Full Application": "mapped",
  "Appointment Set": "mapped", "Interested": "mapped", "Full App + Statements": "mapped",
};

Deno.test("no live disposition is unmapped", () => {
  for (const [label, want] of Object.entries(LIVE)) {
    assertEquals(classifyDisposition(label).status, want, label);
  }
});

Deno.test("Partial Application keeps the tag it had as Interested", () => {
  // Renamed in WAVV on 9/2; the tag stayed wavv-interested and still → Qualifying
  // (owner ruling). The label → tag convention alone would call it unmapped.
  assertEquals(classifyDisposition("Partial Application"), { tag: "wavv-interested", status: "mapped" });
  assertEquals(actionFor("wavv-interested"), { kind: "stage", stageId: STAGE_QUALIFYING });
});

Deno.test("a value nobody has decided about is reported, not absorbed", () => {
  assertEquals(classifyDisposition("Send Me Info"), { tag: "wavv-send-me-info", status: "UNMAPPED" });
});

Deno.test("nothing is both mapped and ignored", () => {
  for (const i of IGNORED_DISPOSITIONS) {
    assert(!MAPPING.some((m) => m.tag === dispositionToTag(i.value)), `${i.value} is in both lists`);
    assert(i.why.length > 20, `${i.value} is ignored without a reason`);
  }
  assertEquals(new Set(MAPPING.map((m) => m.tag)).size, MAPPING.length, "a tag is mapped twice");
});

// ── Safety rails ─────────────────────────────────────────────────────────────
Deno.test("no disposition ever targets New Lead", () => {
  for (const m of MAPPING) {
    if (m.action.kind === "stage") assert(m.action.stageId !== STAGE_NEW_LEAD, m.tag);
  }
});

Deno.test("a disposition moves a card forward, never backward", () => {
  // Follow Up after an application went out must not drag the card to Contacted.
  assert(wouldRetreat(STAGE_APPLICATION_SENT, STAGE_CONTACTED));
  assert(wouldRetreat(STAGE_DOCS_COLLECTED, STAGE_APPLICATION_SENT));
  assert(!wouldRetreat(STAGE_NEW_LEAD, STAGE_CONTACTED));
  assert(!wouldRetreat(STAGE_QUALIFYING, STAGE_APPLICATION_SENT));
  // A card deeper than anything dispositions touch is left alone.
  assert(wouldRetreat("some-later-stage-id", STAGE_APPLICATION_SENT));
});

// ── The setters' list says what the sync does ────────────────────────────────
const GUIDE = await Deno.readTextFile(new URL("../../../src/data/setterCallScripts.tsx", import.meta.url));
const STAGE_WORDS: Record<string, string> = {
  [STAGE_CONTACTED]: "Contacted", [STAGE_QUALIFYING]: "Qualifying",
  [STAGE_APPLICATION_SENT]: "Application Sent", [STAGE_DOCS_COLLECTED]: "Docs Collected",
};
/** Each `{ label, tag, kind, move }` row of SETTER_DISPOSITIONS, read as text. */
const guideRows = [...GUIDE.matchAll(/label:\s*"([^"]+)",\s*tag:\s*"([^"]+)",\s*kind:\s*"(\w+)",\s*move:\s*"([^"]+)"/g)]
  .map((m) => ({ label: m[1], tag: m[2], kind: m[3], move: m[4] }));

Deno.test("the Setter Guide lists every mapped tag, and only mapped tags", () => {
  const guideTags = guideRows.filter((r) => r.tag.startsWith("wavv-")).map((r) => r.tag).sort();
  assertEquals(guideTags, MAPPING.map((m) => m.tag).sort());
});

Deno.test("the Setter Guide describes each move the way the sync makes it", () => {
  for (const r of guideRows.filter((g) => g.tag.startsWith("wavv-"))) {
    const a = actionFor(r.tag)!;
    if (a.kind === "stage") {
      assertEquals(r.kind, "fwd", r.label);
      assert(r.move.includes(`→ ${STAGE_WORDS[a.stageId]}`), `${r.label}: guide says "${r.move}"`);
    } else {
      assertEquals(r.kind, "lost", r.label);
      assert(r.move.includes("Lost"), `${r.label}: guide says "${r.move}"`);
      assertEquals(r.move.includes("DND"), a.kind === "dnc", `${r.label}: DND wording`);
    }
  }
});

Deno.test("the Setter Guide names every outcome that moves nothing", () => {
  const none = guideRows.find((r) => r.kind === "none");
  assert(none, "no 'nothing moves' row in the guide");
  for (const i of IGNORED_DISPOSITIONS) {
    if (i.value === "None" || i.value === "(unset)") continue; // not something a setter picks; covered in the row's note
    assert(none.label.includes(i.value), `guide does not list "${i.value}"`);
  }
});
