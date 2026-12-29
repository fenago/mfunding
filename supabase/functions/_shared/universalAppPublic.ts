// Universal application — what a PUBLIC merchant page may see of an application.
//
// The merchant's page is reached by a link, with no login. Whatever an edge
// function hands that page is, in effect, handed to anyone holding the link. So
// the page gets the ordinary answers (so the merchant is not asked twice) and, for
// the handful of values that are damaging if they leak, ONLY whether we hold them
// and a mask:
//
//   owner SSN · second owner SSN · EIN · dates of birth · driver's-licence number ·
//   bank routing number · bank account number
//
// Two rules make that hold:
//   1. ALLOWLIST. `answers` is built from the universal application's own field
//      list (./universalApp/definition.ts FIELDS) — a column that is not a known
//      field never leaves, so a new internal column cannot leak by being forgotten.
//   2. NO ECHO. A sensitive value typed into some OTHER box (an SSN pasted into a
//      free-text line) is caught: any answer that contains one is withheld whole
//      and named in `withheld`.
//
// ssnStatus / maskSsn are the SAME functions the browser uses: they are imported
// from the generated copy of src/lib/universalApp (scripts/sync-edge-universal-app.mjs),
// not re-written here. This file is hand-written and deliberately lives BESIDE the
// generated folder, not in it.
import { FIELDS, isPlaceholder, maskSsn, ssnStatus } from "./universalApp/definition.ts";
import type { Answers } from "./universalApp/types.ts";

export { maskSsn, ssnStatus };

export type SensitiveStatus = "full" | "last4" | "missing";
/** All a public page ever learns about a sensitive value. `masked` is null when nothing usable is on file. */
export type SensitiveView = { status: SensitiveStatus; masked: string | null };

/** The universal-application field keys a public page never receives the value of. */
export const SENSITIVE_FIELD_KEYS = [
  "owner_ssn", "owner2_ssn", "ein",
  "owner_dob", "owner2_dob",
  "owner_dl_number",
  "bank_routing_number", "bank_account_number",
] as const;
export type SensitiveFieldKey = typeof SENSITIVE_FIELD_KEYS[number];
const SENSITIVE = new Set<string>(SENSITIVE_FIELD_KEYS);

type Row = Record<string, unknown>;
type Primitive = string | number | boolean | null;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
/** Digits of a value that holds only digits, separators and mask characters; null when it holds anything else. */
function digitsOnly(v: unknown): string | null {
  const rest = str(v).replace(/[\s\-.]/g, "").replace(/[x*•]/gi, "");
  return /^\d*$/.test(rest) ? rest : null;
}
const MISSING: SensitiveView = { status: "missing", masked: null };

/** SSN — the browser's own rule: nine digits is full, exactly four is the last four. Shown only as •••-••-1234. */
export function ssnView(value: unknown): SensitiveView {
  const status = ssnStatus(typeof value === "number" ? String(value) : value);
  return status === "missing" ? MISSING : { status, masked: maskSsn(typeof value === "number" ? String(value) : value) };
}

/** EIN — nine digits is full, exactly four is the last four; anything else (blank, all zeros, wrong count) is missing. */
export function einView(value: unknown): SensitiveView {
  const d = digitsOnly(value);
  if (d === null || /^0*$/.test(d)) return MISSING;
  if (d.length === 9) return { status: "full", masked: `••-•••${d.slice(-4)}` };
  if (d.length === 4) return { status: "last4", masked: `••-•••${d}` };
  return MISSING;
}

/** A date of birth is on file or it is not. No part of it is ever shown; the quick-application stand-in is not an answer. */
export function dobView(value: unknown): SensitiveView {
  const v = str(value);
  if (v === "" || isPlaceholder("owner_dob", v) || Number.isNaN(Date.parse(v))) return MISSING;
  return { status: "full", masked: "••/••/••••" };
}

/** A driver's-licence number is on file or it is not. No part of it is ever shown. */
export function licenceView(value: unknown): SensitiveView {
  const v = str(value);
  if (v.replace(/[^A-Za-z0-9]/g, "").length < 4 || /^(n\/?a|none|x+)$/i.test(v)) return MISSING;
  return { status: "full", masked: "••••••••" };
}

/** Routing number — nine digits is full, exactly four is the last four. The XXXX stand-in is missing. */
export function routingView(value: unknown): SensitiveView {
  const v = str(value);
  if (isPlaceholder("bank_routing_number", v)) return MISSING;
  const d = digitsOnly(v);
  if (d === null || /^0*$/.test(d)) return MISSING;
  if (d.length === 9) return { status: "full", masked: `•••••${d.slice(-4)}` };
  if (d.length === 4) return { status: "last4", masked: `•••••${d}` };
  return MISSING;
}

/** Account number — five or more digits is full, exactly four is the last four. The XXXX stand-in is missing. */
export function accountView(value: unknown): SensitiveView {
  const v = str(value);
  if (isPlaceholder("bank_account_number", v)) return MISSING;
  const d = digitsOnly(v);
  if (d === null || /^0*$/.test(d)) return MISSING;
  if (d.length >= 5) return { status: "full", masked: `••••${d.slice(-4)}` };
  if (d.length === 4) return { status: "last4", masked: `••••${d}` };
  return MISSING;
}

const VIEW: Record<SensitiveFieldKey, (v: unknown) => SensitiveView> = {
  owner_ssn: ssnView, owner2_ssn: ssnView, ein: einView,
  owner_dob: dobView, owner2_dob: dobView,
  owner_dl_number: licenceView,
  bank_routing_number: routingView, bank_account_number: accountView,
};

// ── Reading a row by the field list ──────────────────────────────────────────
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** `mca_applications.ein` → row.ein · `mca_applications.additional_owners[0].ssn` → row.additional_owners[0].ssn. */
function readStorage(row: Row, storage: string): unknown {
  const path = storage.replace(/^mca_applications\./, "");
  let cur: unknown = row;
  for (const part of path.split(".")) {
    const m = part.match(/^(\w+)(?:\[(\d+)\])?$/);
    if (!m || !isObj(cur)) return undefined;
    cur = cur[m[1]];
    if (m[2] !== undefined) cur = Array.isArray(cur) ? cur[Number(m[2])] : undefined;
  }
  return cur;
}

const DEBT_KEYS = ["creditor", "type", "balance", "payment", "frequency"] as const;
const primitive = (v: unknown): Primitive | undefined =>
  v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) ? v : undefined;

/**
 * SERVER-ONLY. Every answer an `mca_applications` row holds, keyed the way the
 * rules library keys them (owner2_first_name, equipment_cost, …), sensitive values
 * INCLUDED. This is what stageStatus / merchantGapsFor are run on inside an edge
 * function. Never return it from one — return publicApplicationView(row).
 */
export function applicationAnswers(row: Row): Answers {
  const out: Answers = {};
  for (const field of FIELDS) {
    if (!field.storage) continue;
    const v = primitive(readStorage(row, field.storage));
    if (v !== undefined) out[field.key] = v;
  }
  return out;
}

export type PublicDebt = Partial<Record<typeof DEBT_KEYS[number], Primitive>>;
export type PublicApplicationView = {
  /** Non-sensitive answers, as stored, keyed by universal-application field key. Sensitive keys are never present. */
  answers: Record<string, Primitive>;
  /** The business debt schedule, rebuilt from its five known columns only. */
  debt_schedule: PublicDebt[];
  /** One entry per sensitive field — status and mask, never the value. */
  sensitive: Record<SensitiveFieldKey, SensitiveView>;
  /** Keys of answers held back because their text contained a sensitive value. */
  withheld: string[];
};

/**
 * What a public merchant page may be sent for this `mca_applications` row.
 * Serialise the result and none of the row's SSNs, EIN, dates of birth, licence
 * number, routing number or account number is in it — only { status, masked }.
 */
export function publicApplicationView(row: Row | null | undefined): PublicApplicationView {
  const r: Row = isObj(row) ? row : {};
  const sensitive = {} as Record<SensitiveFieldKey, SensitiveView>;
  const secrets: string[] = [];
  for (const key of SENSITIVE_FIELD_KEYS) {
    const field = FIELDS.find((f) => f.key === key);
    const raw = field?.storage ? readStorage(r, field.storage) : undefined;
    sensitive[key] = VIEW[key](raw);
    // What must not turn up anywhere else: the value as typed, and its digits.
    // A stand-in the app typed itself (the quick-application date of birth, XXXX)
    // is not anyone's secret, and must not get a real answer withheld for matching it.
    const typed = str(raw);
    if (isPlaceholder(key, typed)) continue;
    for (const form of [typed, typed.replace(/\D/g, "")]) if (form.length >= 7) secrets.push(form);
  }
  const echoes = (text: string) => {
    const squashed = text.replace(/[\s\-./]/g, "");
    return secrets.some((s) => text.includes(s) || squashed.includes(s));
  };

  const answers: Record<string, Primitive> = {};
  const withheld: string[] = [];
  for (const field of FIELDS) {
    if (!field.storage || SENSITIVE.has(field.key) || field.key === "debt_schedule") continue;
    const v = primitive(readStorage(r, field.storage));
    if (v === undefined) continue;
    if ((typeof v === "string" || typeof v === "number") && echoes(String(v))) {
      withheld.push(field.key);
      continue;
    }
    answers[field.key] = v;
  }

  const debt_schedule: PublicDebt[] = [];
  if (Array.isArray(r.debt_schedule)) {
    for (const entry of r.debt_schedule) {
      if (!isObj(entry)) continue;
      const line: PublicDebt = {};
      for (const k of DEBT_KEYS) {
        const v = primitive(entry[k]);
        if (v === undefined) continue;
        if ((typeof v === "string" || typeof v === "number") && echoes(String(v))) {
          if (!withheld.includes("debt_schedule")) withheld.push("debt_schedule");
          continue;
        }
        line[k] = v;
      }
      debt_schedule.push(line);
    }
  }
  return { answers, debt_schedule, sensitive, withheld };
}
