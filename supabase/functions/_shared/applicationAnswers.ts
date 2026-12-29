// applicationAnswers — one posted answer → the value we store, or why we do not.
//
// Shared by the merchant's page (application-page `save`) and the staff
// second-owner save (application-link `saveOwner2`) so both hold a typed answer to
// the same standard. Pure: no database, no network.
import { ssnStatus } from "./universalApp/definition.ts";
import type { FieldDef } from "./universalApp/types.ts";

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const isEmail = (e: unknown): e is string => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const digits = (v: unknown) => str(v).replace(/\D/g, "");

const MASK_CHARS = /[•*]/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type Normalised = { ok: true; value: string | number | boolean } | { ok: false; skip: "blank" | "masked" | "kept" } | { ok: false; why: string };

/** One posted answer → the value to store, or why it is not stored. `current` is what is on file now. */
export function normaliseAnswer(field: FieldDef, raw: unknown, current: unknown, now: Date): Normalised {
  if (raw === null || raw === undefined) return { ok: false, skip: "blank" };
  if (typeof raw === "string" && raw.trim() === "") return { ok: false, skip: "blank" };
  if (typeof raw === "object") return { ok: false, why: "not a value" };
  // A masked value is what WE showed the merchant ("•••-••-1234"). Posted back, it
  // is not an answer and must never overwrite the real one on file.
  if (typeof raw === "string" && MASK_CHARS.test(raw)) return { ok: false, skip: "masked" };
  const text = String(raw).trim();
  if (text.length > 200) return { ok: false, why: "too long" };

  if (field.key === "owner_ssn" || field.key === "owner2_ssn") {
    if (/x/i.test(text)) return { ok: false, skip: "masked" };
    const d = text.replace(/[\s\-.]/g, "");
    if (!/^\d+$/.test(d) || (d.length !== 9 && d.length !== 4) || /^0+$/.test(d)) return { ok: false, why: "enter all nine digits, or the last four" };
    // The last four never replace a full number already on file.
    if (d.length === 4 && ssnStatus(current) === "full") return { ok: false, skip: "kept" };
    return { ok: true, value: text }; // stored as given
  }
  if (field.key === "ein") {
    if (/x/i.test(text)) return { ok: false, skip: "masked" };
    const d = text.replace(/[\s\-.]/g, "");
    if (!/^\d{9}$/.test(d) || /^0+$/.test(d)) return { ok: false, why: "a tax ID has nine digits" };
    return { ok: true, value: text };
  }
  switch (field.input) {
    case "date": {
      const m = text.match(ISO_DATE);
      const t = m ? Date.parse(`${text}T00:00:00Z`) : NaN;
      if (!m || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== text) return { ok: false, why: "use the form YYYY-MM-DD" };
      if (t > now.getTime() || Number(m[1]) < 1900) return { ok: false, why: "that date is not possible" };
      return { ok: true, value: text };
    }
    case "select":
      return field.options?.includes(text) ? { ok: true, value: text } : { ok: false, why: "not one of the choices" };
    case "state":
      return /^[A-Za-z]{2}$/.test(text) ? { ok: true, value: text.toUpperCase() } : { ok: false, why: "use the two-letter state" };
    case "phone": {
      const d = digits(text).replace(/^1(?=\d{10}$)/, "");
      return d.length === 10 ? { ok: true, value: text } : { ok: false, why: "a phone number has ten digits" };
    }
    case "email":
      return isEmail(text) ? { ok: true, value: text } : { ok: false, why: "not an email address" };
    case "percent": {
      const n = Number(text.replace(/[%\s]/g, ""));
      return Number.isFinite(n) && n > 0 && n <= 100 ? { ok: true, value: n } : { ok: false, why: "a percentage between 1 and 100" };
    }
    case "number":
    case "money": {
      const n = Number(text.replace(/[$,\s]/g, ""));
      return Number.isFinite(n) && n >= 0 && n < 1e12 ? { ok: true, value: n } : { ok: false, why: "not a number" };
    }
    case "yesno": {
      if (typeof raw === "boolean") return { ok: true, value: raw };
      const s = text.toLowerCase();
      return s === "yes" || s === "true" ? { ok: true, value: true } : s === "no" || s === "false" ? { ok: true, value: false } : { ok: false, why: "yes or no" };
    }
    default:
      if (/_zip$/.test(field.key) && !/^\d{5}(-\d{4})?$/.test(text)) return { ok: false, why: "a ZIP code has five digits" };
      return { ok: true, value: text };
  }
}
