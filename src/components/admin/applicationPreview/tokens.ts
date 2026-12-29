// Plain (non-component) constants and helpers for the application preview — kept
// out of the component files so fast refresh stays clean.
import type { Flag, FunderId, Stage } from "@/lib/universalApp";

export const STAGE_ORDER: Stage[] = ["qualify", "send", "sign", "submit", "fund"];

export const STAGE_WORD: Record<Stage, string> = { qualify: "Qualify", send: "Send", sign: "Sign", submit: "Submit", fund: "Fund" };

/** The tag printed beside a field or document: where it is needed, in plain words. */
export const STAGE_TAG: Record<Stage, string> = {
  qualify: "Ask on the call",
  send: "Needed to send",
  sign: "On the signed application",
  submit: "Needed to submit",
  fund: "Needed to fund",
};

export const LEVEL_CLS: Record<Flag["level"], string> = {
  red: "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100",
  amber: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100",
  info: "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-700 dark:bg-sky-900/30 dark:text-sky-100",
};

export const LEVEL_WORD: Record<Flag["level"], string> = { red: "Red flag", amber: "Caution", info: "Note" };

export const fieldDomId = (key: string) => `uapp-field-${key}`;

const ORDER: Record<Flag["level"], number> = { red: 0, amber: 1, info: 2 };

/** Red first, then caution, then notes; within a level the funder being viewed comes first. */
export function sortFlags(flags: Flag[], funder: FunderId): Flag[] {
  return [...flags].sort(
    (a, b) => ORDER[a.level] - ORDER[b.level] || Number(b.funder === funder) - Number(a.funder === funder) || a.id.localeCompare(b.id),
  );
}
