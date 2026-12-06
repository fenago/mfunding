import type { Verdict } from "@/lib/productFit";

/** Verdict chip label + colour, shared by the result card and the collapsed header. */
export const VERDICT_CHIP: Record<Verdict, { label: string; cls: string }> = {
  fits: { label: "fits ✓", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  fits_if: { label: "fits if…", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  no: { label: "doesn't fit ✗", cls: "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-300" },
  stop: { label: "STOP", cls: "bg-red-600 text-white dark:bg-red-700" },
};
