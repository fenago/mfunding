// Universal application — where each answer is kept on the saved application
// (mca_applications), in both directions. Pure: no database, no React.
//
// The map is each field's own `storage` pointer from the rules library:
//   "mca_applications.ein"                         → row.ein
//   "mca_applications.additional_owners[0].first"  → row.additional_owners[0].first
//   "mca_applications.equipment.cost"              → row.equipment.cost
// Four answers the rules library still lists as "not stored" have columns of their
// own since 20261229a (EXTRA_COLUMNS). If the library later points at them itself,
// its pointer wins and nothing here changes.
//
// THREE THINGS THIS FILE NEVER DOES
//   · read a Social Security number — SELECT_COLUMNS leaves the owner's out and
//     picks the second owner's other details one by one; rowToAnswers drops both
//     even when handed a full row.
//   · write a stand-in — XXXX bank numbers and the 1980-10-01 date of birth are
//     skipped on the way in and on the way out.
//   · write a blank over a stored SSN — an SSN is only ever written when a usable
//     one was typed.
import { FIELDS, isPlaceholder, SSN_KEYS, ssnStatus, STORED_PRODUCT_VALUE, ALL_PRODUCTS } from "./universalApp/definition";
import type { Answers, FieldDef, UProduct } from "./universalApp/types";

type Row = Record<string, unknown>;
type Value = Answers[string];

/** Answers with a column of their own that the rules library does not point at yet. */
export const EXTRA_COLUMNS: Record<string, string> = {
  funding_timeline: "funding_timeline",
  time_in_business_months: "time_in_business_months",
  bitty_industry: "bitty_industry",
  business_checking_account: "business_checking_account",
};

/** Stored as a list of creditors, not one answer — this form does not edit it. */
export const NOT_EDITED_HERE = new Set(["debt_schedule"]);
/** The product has its own picker and its own two columns (productPatch). */
const PRODUCT_KEY = "product_requested";
/** Whole-number columns. */
const INTEGER_KEYS = new Set(["existing_positions", "number_of_employees", "time_in_business_months", "credit_score_self_reported"]);

export type StoragePath =
  | { kind: "column"; column: string }
  | { kind: "object"; column: string; key: string }
  | { kind: "owner2"; key: string };

/** Where this field is kept. null = it is not kept on the application row. */
export function storagePath(f: Pick<FieldDef, "key" | "storage">): StoragePath | null {
  const raw = f.storage ?? (EXTRA_COLUMNS[f.key] ? `mca_applications.${EXTRA_COLUMNS[f.key]}` : null);
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot < 0 || raw.slice(0, dot) !== "mca_applications") return null;
  const path = raw.slice(dot + 1);
  const owner2 = path.match(/^additional_owners\[0\]\.(\w+)$/);
  if (owner2) return { kind: "owner2", key: owner2[1] };
  const object = path.match(/^(\w+)\.(\w+)$/);
  if (object) return { kind: "object", column: object[1], key: object[2] };
  return /^\w+$/.test(path) ? { kind: "column", column: path } : null;
}

const isSsn = (key: string) => SSN_KEYS.includes(key);
const editable = (f: FieldDef) => f.key !== PRODUCT_KEY && !NOT_EDITED_HERE.has(f.key) && storagePath(f) !== null;

/** Every field this form reads and writes, across all five products. */
export const STORED_FIELDS: FieldDef[] = FIELDS.filter(editable);

/**
 * The columns the staff form reads. No `*`, no `owner_ssn`, and the second owner's
 * details are picked out one by one so the second owner's SSN stays on the server.
 */
export const SELECT_COLUMNS: string = (() => {
  const cols = new Set<string>(["id", "status", "product_requested", "product_confirmed_at", "sent_to_merchant_at", "merchant_completed_at"]);
  for (const f of STORED_FIELDS) {
    if (isSsn(f.key)) continue;
    const p = storagePath(f)!;
    if (p.kind === "column") cols.add(p.column);
    else if (p.kind === "object") cols.add(p.column);
    else cols.add(`${f.key}:additional_owners->0->>${p.key}`);
  }
  return [...cols].join(", ");
})();

const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

function fromStored(f: FieldDef, raw: unknown): Value {
  if (raw === null || raw === undefined || typeof raw === "object") return undefined;
  if (f.input === "number" || f.input === "money" || f.input === "percent") {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
    const cleaned = String(raw).replace(/[^0-9.-]/g, "");
    if (cleaned === "" || cleaned === "-" || cleaned === ".") return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  if (f.input === "yesno") {
    if (typeof raw === "boolean") return raw;
    const s = String(raw).trim().toLowerCase();
    if (["yes", "true", "y"].includes(s)) return true;
    if (["no", "false", "n"].includes(s)) return false;
    return undefined;
  }
  const s = String(raw).trim();
  if (s === "") return undefined;
  return f.input === "date" ? s.slice(0, 10) : s;
}

/**
 * The answers a saved row holds. Works on the narrow read (SELECT_COLUMNS, where
 * the second owner arrives as owner2_* columns) and on a full row alike.
 * SSNs and stand-ins are never returned.
 */
export function rowToAnswers(row: Row | null | undefined): Answers {
  const out: Answers = {};
  if (!isObj(row)) return out;
  for (const f of STORED_FIELDS) {
    if (isSsn(f.key)) continue;
    const p = storagePath(f)!;
    let raw: unknown;
    if (p.kind === "column") raw = row[p.column];
    else if (p.kind === "object") raw = isObj(row[p.column]) ? (row[p.column] as Row)[p.key] : undefined;
    else {
      const owners = row.additional_owners;
      raw = f.key in row ? row[f.key] : Array.isArray(owners) && isObj(owners[0]) ? owners[0][p.key] : undefined;
    }
    const v = fromStored(f, raw);
    if (v === undefined || isPlaceholder(f.key, v)) continue;
    out[f.key] = v;
  }
  return out;
}

const PRODUCT_BY_STORED = new Map<string, UProduct>(ALL_PRODUCTS.map((p) => [STORED_PRODUCT_VALUE[p], p]));

/**
 * The product on a saved row. `confirmed` is false when nobody has chosen one:
 * product_requested defaults to "mca", so on its own it proves nothing.
 * `product` is null for a stored value this application does not cover.
 */
export function productFromRow(row: Row | null | undefined): { product: UProduct | null; confirmed: boolean; storedValue: string | null } {
  const storedValue = isObj(row) && typeof row.product_requested === "string" ? row.product_requested : null;
  const confirmed = isObj(row) && typeof row.product_confirmed_at === "string" && row.product_confirmed_at !== "";
  return { product: storedValue ? (PRODUCT_BY_STORED.get(storedValue) ?? null) : null, confirmed, storedValue };
}

/** Picking a product writes the stored value AND stamps when it was chosen. */
export function productPatch(product: UProduct, now: Date = new Date()): Row {
  return { product_requested: STORED_PRODUCT_VALUE[product], product_confirmed_at: now.toISOString() };
}

type Stored = { ok: true; value: unknown } | { ok: false; why: string } | { ok: "skip" };

function toStored(f: FieldDef, v: Value): Stored {
  const blank = v === undefined || v === null || (typeof v === "string" && v.trim() === "");
  if (isSsn(f.key)) {
    if (blank) return { ok: "skip" }; // a blank box never erases a stored number
    return ssnStatus(v) === "missing" ? { ok: false, why: "Not a usable number — nine digits, or at least the last four." } : { ok: true, value: String(v).trim() };
  }
  if (blank) return { ok: true, value: null };
  if (isPlaceholder(f.key, v)) return { ok: "skip" };
  if (f.input === "number" || f.input === "money" || f.input === "percent") {
    const n = typeof v === "number" ? v : Number(String(v).replace(/[$,%\s]/g, ""));
    if (!Number.isFinite(n)) return { ok: false, why: "Not a number." };
    if (f.key === "credit_score_self_reported" && (n < 300 || n > 850)) return { ok: false, why: "A credit score is between 300 and 850." };
    if (f.input === "percent" && (n < 0 || n > 100)) return { ok: false, why: "A percentage is between 0 and 100." };
    return { ok: true, value: INTEGER_KEYS.has(f.key) ? Math.round(n) : n };
  }
  if (f.input === "yesno") {
    if (typeof v === "boolean") return { ok: true, value: v };
    const s = String(v).trim().toLowerCase();
    return s === "yes" || s === "true" ? { ok: true, value: true } : s === "no" || s === "false" ? { ok: true, value: false } : { ok: false, why: "Pick yes or no." };
  }
  const s = String(v).trim();
  if (f.input === "date") return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { ok: true, value: s } : { ok: false, why: "Not a full date." };
  return { ok: true, value: f.input === "state" ? s.toUpperCase() : s };
}

export type RowPatch = {
  /** Column → value, ready for one UPDATE / INSERT. Empty when nothing is writable. */
  patch: Row;
  /** Keys in this patch (so the caller can mark exactly those as saved). */
  written: string[];
  /** Answers that were NOT written, and why — shown under the field. */
  rejected: Record<string, string>;
  /** True when a second-owner answer is in the patch: the caller must hand in the stored owners list to merge into. */
  touchesOwners: boolean;
};

/**
 * Turn the changed answers into one row patch.
 *   base.equipment / base.purchase_details — what the row holds now (merged into, never replaced blind)
 *   base.additional_owners — the stored owners list; only read when `touchesOwners`
 */
export function answersToRowPatch(answers: Answers, keys: Iterable<string>, base: { equipment?: unknown; purchase_details?: unknown; additional_owners?: unknown } = {}): RowPatch {
  const patch: Row = {};
  const written: string[] = [];
  const rejected: Record<string, string> = {};
  const objects = new Map<string, Row>();
  let owner: Row | null = null;
  const byKey = new Map(STORED_FIELDS.map((f) => [f.key, f]));

  for (const key of new Set(keys)) {
    const f = byKey.get(key);
    if (!f) continue;
    const s = toStored(f, answers[key]);
    if (s.ok === "skip") continue;
    if (s.ok === false) {
      rejected[key] = s.why;
      continue;
    }
    const p = storagePath(f)!;
    if (p.kind === "column") patch[p.column] = s.value;
    else if (p.kind === "object") {
      if (!objects.has(p.column)) objects.set(p.column, { ...(isObj(base[p.column as "equipment"]) ? (base[p.column as "equipment"] as Row) : {}) });
      objects.get(p.column)![p.key] = s.value;
    } else {
      owner = owner ?? {};
      owner[p.key] = s.value;
    }
    written.push(key);
  }

  for (const [column, obj] of objects) patch[column] = Object.values(obj).every((v) => v === null || v === undefined || v === "") ? null : obj;
  if (owner) {
    const list = Array.isArray(base.additional_owners) ? [...(base.additional_owners as unknown[])] : [];
    list[0] = { ...(isObj(list[0]) ? list[0] : {}), ...owner };
    patch.additional_owners = list;
  }
  return { patch, written, rejected, touchesOwners: owner !== null };
}

// ── What is on file for a value the browser never holds ──────────────────────
export type OnFile = { status: "full" | "last4" | "missing"; masked: string | null };

/** The server's word on an SSN, or null when it did not say (unknown — not "missing"). */
export function readOnFile(v: unknown): OnFile | null {
  if (!isObj(v)) return null;
  const status = v.status;
  if (status !== "full" && status !== "last4" && status !== "missing") return null;
  return { status, masked: typeof v.masked === "string" ? v.masked : null };
}

/**
 * Answers for the RULES ONLY (flags, steps, the question count): where the server
 * says an SSN is on file and nothing new was typed, a stand-in with the same
 * status and the same last four takes its place. It is never saved and never shown.
 */
export function withOnFileSsn(answers: Answers, onFile: Partial<Record<string, OnFile | null>>): Answers {
  const out = { ...answers };
  for (const key of SSN_KEYS) {
    if (ssnStatus(out[key]) !== "missing") continue; // a freshly typed number wins
    const f = onFile[key];
    if (!f || f.status === "missing") continue;
    const last4 = (f.masked ?? "").replace(/\D/g, "").slice(-4).padStart(4, "1");
    out[key] = f.status === "full" ? `99999${last4}` : last4;
  }
  return out;
}
