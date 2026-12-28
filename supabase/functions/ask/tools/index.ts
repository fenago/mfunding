// DEVELOPMENT STUB — exists only so ask/index.ts typechecks in the model-side
// worktree. The real tools/index.ts (owned by the backend agent) REPLACES this
// file at merge. Both tools refuse to answer, so a stub that reaches production
// by accident says "unreadable" instead of inventing data.
import type { AskTool } from "../types.ts";

const stub = (name: string, statusLabel: string): AskTool => ({
  name,
  description: `STUB (${name}) — not a real lookup.`,
  input_schema: { type: "object", properties: {}, additionalProperties: false },
  statusLabel,
  run: () =>
    Promise.resolve({ ok: false, unreadable: true, reason: "stub tool — the real lookups are not installed" }),
});

export const TOOLS: AskTool[] = [
  stub("stub_setter_performance", "Looking up setter performance"),
  stub("stub_submissions", "Looking up submissions"),
];
