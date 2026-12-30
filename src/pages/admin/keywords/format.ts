// Plain formatting helpers for /admin/keywords (kept out of parts.tsx so that file exports only components).

import type { Window } from "../../../services/searchDemandService";

export const fmtInt = (n: number) => Math.round(n).toLocaleString();
export const fmtDay = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};
export const fmtWhen = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};
export const fmtWindow = (w: Window | null | undefined) => (w ? `${fmtDay(w.start)} – ${fmtDay(w.end)}` : "dates not given");
export const usd = (n: number) => `$${n.toFixed(2)}`;

/** What the searcher wants, in plain words, from the keyword map's intent label. */
export function intentPlain(intent: string | null): string {
  const i = (intent ?? "").toLowerCase();
  if (!i) return "Not classified";
  if (i.includes("local")) return "Looking for funding in their city";
  if (i.includes("buy")) return "Ready to get funding";
  if (i.includes("calculate")) return i.includes("learn") ? "Wants an explanation and a number" : "Wants to work out a number";
  if (i.includes("self-assess")) return "Checking where their business stands";
  if (i.includes("qualify")) return "Checking whether they qualify";
  if (i.includes("problem")) return "Has a problem to solve";
  if (i.includes("solve")) return "Looking for a way through a cash gap";
  if (i.includes("compare")) return "Comparing options";
  if (i.includes("research")) return "Looking for data to cite";
  if (i.includes("learn")) return "Wants something explained";
  return intent ?? "Not classified";
}
