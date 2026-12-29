// Shared look for the application preview. Tailwind utilities only — no injected
// <style> (an unlayered page style outranks every utility whose class it reuses).
import { useEffect, useState, type ReactNode } from "react";
import type { Flag, Stage } from "@/lib/universalApp";
import { LEVEL_WORD, STAGE_TAG } from "./tokens";

export const CARD = "rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800";
export const EYEBROW = "text-[11px] font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400";
export const H2 = "text-base font-bold text-gray-900 dark:text-white";
export const MUTED = "text-xs text-gray-600 dark:text-gray-400";
export const INPUT =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-ocean-blue focus:outline-none focus:ring-1 focus:ring-ocean-blue disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-white";
export const BTN =
  "inline-flex items-center justify-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-700";
export const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-1 rounded-lg border border-ocean-blue bg-ocean-blue px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_DANGER =
  "inline-flex items-center justify-center gap-1 rounded-lg border border-red-600 bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50";


const STAGE_CLS: Record<Stage | "optional", string> = {
  qualify: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200",
  sign: "border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-200",
  send: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-900/30 dark:text-sky-200",
  submit: "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-200",
  fund: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200",
  optional: "border-gray-200 bg-gray-50 text-gray-500 dark:border-gray-700 dark:bg-gray-900/40 dark:text-gray-400",
};

/**
 * Quiet tag: where this field or document is needed. `askedAt` is for a field that is
 * asked at a step but never required (the credit score). `label` replaces the words
 * (a document is not "on" the signed application — it IS it).
 */
export function StageBadge({ stage, funderOnly, askedAt, label }: { stage: Stage | null; funderOnly?: string; askedAt?: Stage; label?: string }) {
  const shown = stage ?? askedAt ?? null;
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide ${STAGE_CLS[shown ?? "optional"]}`}
      title={stage ? STAGE_TAG[stage] : askedAt ? `${STAGE_TAG[askedAt]} — not knowing it never holds anything up` : "Optional at every step"}
    >
      {label ?? (shown ? STAGE_TAG[shown] : "Optional")}
      {stage && funderOnly ? ` (${funderOnly})` : ""}
      {!stage && askedAt ? " · optional" : ""}
    </span>
  );
}

const LEVEL_CHIP: Record<Flag["level"], string> = {
  red: "bg-red-600 text-white",
  amber: "bg-amber-500 text-white",
  info: "bg-sky-600 text-white",
};

export function LevelChip({ level }: { level: Flag["level"] }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded px-1.5 py-px text-[10px] font-bold uppercase tracking-wide ${LEVEL_CHIP[level]}`}>
      {LEVEL_WORD[level]}
    </span>
  );
}

export function ReadyChip({ ready, overridden }: { ready: boolean; overridden?: boolean }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${
        ready
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
          : "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
      }`}
    >
      {ready ? "Ready" : "Not ready"}
      {overridden ? " · override" : ""}
    </span>
  );
}

/** Bolds every dollar figure in a line of text (house style: figures are never buried in prose). */
export function Figures({ text }: { text: string }) {
  const parts = text.split(/(\$\s?\d[\d,.]*\s?(?:[KkMm]\b|million|thousand)?\+?)/g);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <strong key={i} className="font-bold text-gray-900 dark:text-white">{p}</strong> : <span key={i}>{p}</span>))}
    </>
  );
}

/**
 * Inline two-step confirm (owner rule: no browser popups). First click arms the
 * button and changes its words; the second click fires. It disarms by itself.
 */
export function TwoStepButton({
  label,
  confirmLabel,
  onConfirm,
  disabled,
  className = BTN,
  armedClassName = BTN_DANGER,
}: {
  label: ReactNode;
  confirmLabel: ReactNode;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
  armedClassName?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      disabled={disabled}
      className={armed ? armedClassName : className}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}
