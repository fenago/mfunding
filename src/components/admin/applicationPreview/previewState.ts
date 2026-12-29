// ─────────────── Application preview — local state only ───────────────
//
// PREVIEW ONLY. Everything the page knows lives in React state and, for typed
// test data, in this browser's localStorage so the owner can leave and come back.
// Nothing in this folder writes to the database, calls an edge function or
// touches GoHighLevel.
//
// A COPY OF A REAL DEAL IS NEVER PERSISTED. Once "Load a copy of a real deal" has
// run, the state can hold an EIN, a date of birth and bank numbers; writing that
// to localStorage would leave it in plain text on the machine. So a loaded copy
// stays in the tab's memory and is gone on reload (the page says so).
//
// AN SSN IS NEVER PERSISTED EITHER, even a typed test one: it lives in the tab's
// memory and is dropped from what is written to localStorage.
import type { Answers, DocsOnFile, FunderId, Override, UProduct } from "@/lib/universalApp";
import type { UwFitSnapshot } from "@/lib/underwritingFit";

export type FitState =
  | null
  | { source: "simulated"; outcome: "fits" | "none" }
  | { source: "real"; snapshot: UwFitSnapshot; at: string | null };

export type LoadNote = { tone: "ok" | "warn"; text: string };

export type LoadedMeta = {
  dealNumber: string;
  businessName: string | null;
  fieldsCopied: number;
  notes: LoadNote[];
};

export type PreviewState = {
  product: UProduct | null;
  funder: FunderId;
  answers: Answers;
  docs: DocsOnFile;
  /** How the simulated statements arrived — a label only, shown next to the stepper. */
  statementsVia: string | null;
  fit: FitState;
  override: Override;
  merchantView: boolean;
  loaded: LoadedMeta | null;
};

export const EMPTY_STATE: PreviewState = {
  product: null,
  funder: "one_west",
  answers: {},
  docs: {},
  statementsVia: null,
  fit: null,
  override: null,
  merchantView: false,
  loaded: null,
};

const STORAGE_KEY = "mf.applicationPreview.v1";

const hasStorage = () => typeof window !== "undefined" && typeof window.localStorage !== "undefined";

export function readStored(): PreviewState | null {
  if (!hasStorage()) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PreviewState> | null;
    if (!p || typeof p !== "object") return null;
    return {
      ...EMPTY_STATE,
      ...p,
      answers: p.answers && typeof p.answers === "object" ? p.answers : {},
      docs: p.docs && typeof p.docs === "object" ? p.docs : {},
      // A real result is never stored; anything else that claims to be one is dropped.
      fit: p.fit && p.fit.source === "simulated" ? p.fit : null,
      loaded: null,
    };
  } catch {
    return null;
  }
}

/** Typed into the preview but never written to the browser's storage. */
const NEVER_STORED = ["owner_ssn", "owner2_ssn"];

export function writeStored(s: PreviewState): void {
  if (!hasStorage()) return;
  try {
    if (s.loaded) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const answers = { ...s.answers };
    for (const k of NEVER_STORED) delete answers[k];
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...s, answers }));
  } catch {
    /* storage full or blocked — the preview still works for this visit */
  }
}

export function clearStored(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** The real stored result says "nothing fits" only when it was worked out AND picked no line. */
export function fitSaysNoFit(fit: FitState): boolean {
  if (!fit) return false;
  if (fit.source === "simulated") return fit.outcome === "none";
  return fit.snapshot.status === "ok" && fit.snapshot.recommendation?.kind === "none";
}

/** A stored result that could not be worked out ("broken"/"unreadable") is not a run. */
export function fitHasRun(fit: FitState): boolean {
  if (!fit) return false;
  if (fit.source === "simulated") return true;
  return fit.snapshot.status === "ok";
}
