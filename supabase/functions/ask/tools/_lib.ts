// Shared helpers for the read-only `ask` lookup tools.
//
// RULES EVERY TOOL IN THIS FOLDER OBEYS
//  1. SELECT only. No insert/update/delete/upsert, no GoHighLevel call, no call to
//     another edge function. The only RPCs used are read-only STABLE functions.
//  2. UNREADABLE IS NOT ZERO. A query error returns unreadable(), never 0 or [].
//  3. Every success carries a plain-English `basis`: range, filters, row count.
//  4. Lists are capped (LIST_CAP) and say so with `truncated`.
//  5. The tools work with EITHER a service-role client or the caller's own JWT
//     client. Where an RPC gates on auth.uid() (and so returns nothing under the
//     service role) the tool detects the short read and says "unreadable" for that
//     part instead of treating the empty result as an answer.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { AskContext, AskSource, AskToolResult } from "../types.ts";

// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;
export type Db = SupabaseClient;

export const LIST_CAP = 50;
export const SOURCE_CAP = 12;
/** PostgREST max-rows on this project. A page must never ask for more. */
export const PAGE = 1000;

export function ok(
  data: unknown,
  basis: string,
  opts: { sources?: AskSource[]; truncated?: boolean } = {},
): AskToolResult {
  const out: AskToolResult = { ok: true, data, basis };
  if (opts.sources?.length) out.sources = opts.sources.slice(0, SOURCE_CAP);
  if (opts.truncated) out.truncated = true;
  return out;
}

export function unreadable(reason: string): AskToolResult {
  return { ok: false, unreadable: true, reason };
}

/** Pages that are super-admin-only in the sidebar stay super-admin-only here
 *  (src/components/admin/AdminSidebar.tsx, `roles: SUPER`). */
export function superOnly(ctx: AskContext, what: string): AskToolResult | null {
  if (ctx.role === "super_admin") return null;
  return unreadable(
    `${what} is restricted to the super admin in the app, and this chat applies the same restriction. ` +
      `This is a permission limit, not an empty result.`,
  );
}

// ── input parsing ────────────────────────────────────────────────────────────
export function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}
export function strArr(v: unknown): string[] {
  if (typeof v === "string") return v.trim() ? [v.trim()] : [];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim());
}
export function bool(v: unknown): boolean {
  return v === true || v === "true";
}
export function limitOf(v: unknown, def = 25, max = LIST_CAP): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(Math.floor(n), max);
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function uuid(v: unknown): string | null {
  const s = str(v);
  return s && UUID_RE.test(s) ? s : null;
}

/** An ISO instant, or an error string. Date-only input is rejected on purpose:
 *  "2026-12-21" has no zone, and guessing one moves a day's worth of rows. */
export function isoInstant(v: unknown, name: string): { iso: string | null; error?: string } {
  const s = str(v);
  if (!s) return { iso: null };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) || !/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    return { iso: null, error: `${name} must be a full ISO timestamp with a zone offset, e.g. 2026-12-21T00:00:00-05:00 (got "${s}")` };
  }
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return { iso: null, error: `${name} is not a valid date ("${s}")` };
  return { iso: new Date(t).toISOString() };
}

export function range(input: Row, required = false): { from: string | null; to: string | null; error?: string } {
  const f = isoInstant(input.from, "from");
  const t = isoInstant(input.to, "to");
  if (f.error || t.error) return { from: null, to: null, error: f.error ?? t.error };
  if (required && (!f.iso || !t.iso)) return { from: null, to: null, error: "from and to are both required (ISO timestamps with a zone offset; from is inclusive, to is exclusive)" };
  if (f.iso && t.iso && f.iso >= t.iso) return { from: null, to: null, error: "from must be earlier than to" };
  return { from: f.iso, to: t.iso };
}

export function dateOnly(v: unknown, name: string): { d: string | null; error?: string } {
  const s = str(v);
  if (!s) return { d: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s + "T00:00:00Z"))) {
    return { d: null, error: `${name} must be a calendar date YYYY-MM-DD (got "${s}")` };
  }
  return { d: s };
}

export function rangeText(from: string | null, to: string | null, field: string): string {
  if (from && to) return `${field} from ${from} (inclusive) to ${to} (exclusive)`;
  if (from) return `${field} on or after ${from}`;
  if (to) return `${field} before ${to}`;
  return `no date filter (all time)`;
}

/** PostgREST parses or=(…) and ilike patterns structurally; strip what would
 *  rewrite the filter. Mirrors sanitizeSearch in SetterPerformancePage.tsx. */
export function sanitizeLike(q: string): string {
  return q.replace(/[,()"\\%*]/g, " ").replace(/\s+/g, " ").trim();
}

// ── output hygiene ───────────────────────────────────────────────────────────
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const EIN_RE = /\b\d{2}-\d{7}\b/g;
/** Bare runs of 8+ digits: account numbers, routing numbers, unformatted SSN/EIN. */
const LONG_DIGITS_RE = /\b\d{8,17}\b/g;

/** Mask identifiers that must never reach the model, in any free text we return. */
export function redact(v: unknown, max = 600): string | null {
  if (typeof v !== "string" || !v) return null;
  const s = v.replace(SSN_RE, "[number withheld]").replace(EIN_RE, "[number withheld]").replace(LONG_DIGITS_RE, "[number withheld]");
  return s.length > max ? s.slice(0, max) + "… [clipped]" : s;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
/** US phone shapes: (305) 555-0142 · 305-555-0142 · 305.555.0142 · +1 305 555 0142. */
const PHONE_RE = /(?:\+?1[\s.-]?)?(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g;

/**
 * redact() for free text written ABOUT A MERCHANT (reply summaries, close notes,
 * the AI business summary, file names). No tool selects a merchant's phone or
 * email column, but a person can type either into a note; this masks them there
 * too. Not used on funder text: a funder's submission address is the answer to a
 * real question.
 */
export function redactMerchant(v: unknown, max = 600): string | null {
  if (typeof v !== "string" || !v) return null;
  return redact(v.replace(EMAIL_RE, "[email withheld]").replace(PHONE_RE, "[phone withheld]"), max);
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export function sum(rows: Row[], key: string): number {
  let t = 0;
  for (const r of rows) t += Number(r[key]) || 0;
  return Math.round(t * 100) / 100;
}
export function pct(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}
export function countBy(rows: Row[], key: string | ((r: Row) => string)): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const k = typeof key === "function" ? key(r) : (r[key] ?? "(none)");
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}
export function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
export const uniq = <T>(xs: (T | null | undefined)[]): T[] => [...new Set(xs.filter((x): x is T => x !== null && x !== undefined))];

// ── reads ────────────────────────────────────────────────────────────────────
/**
 * Read EVERY row a filtered query matches, in explicit pages, checked against the
 * server's own exact count. `build` must return a fresh query that already has
 * `.select(cols, { count: "exact" })`, its filters and a DETERMINISTIC order
 * (ties broken by a unique column), because offset paging over a non-total order
 * can repeat one row and drop another across a page seam.
 *
 * One failed page fails the whole read: a quietly shorter list would be a wrong
 * number presented as a right one. Same approach as the paged pull in
 * src/pages/admin/SetterPerformancePage.tsx (AGG_ROW_CAP / AGG_PAGE_SIZE).
 */
export async function fetchAll(
  // deno-lint-ignore no-explicit-any
  build: () => any,
  cap = 5000,
): Promise<{ rows: Row[]; total: number; truncated: boolean; error?: undefined } | { error: string }> {
  const first = await build().range(0, PAGE - 1);
  if (first.error) return { error: first.error.message };
  const total: number = first.count ?? (first.data?.length ?? 0);
  const rows: Row[] = [...(first.data ?? [])];
  const wanted = Math.min(total, cap);
  if (wanted > PAGE) {
    const pages = Math.ceil(wanted / PAGE);
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => build().range((i + 1) * PAGE, Math.min((i + 2) * PAGE, wanted) - 1)),
    );
    for (const p of rest) {
      if (p.error) return { error: p.error.message };
      rows.push(...(p.data ?? []));
    }
  }
  return { rows, total, truncated: total > cap };
}

/** id → display name from the `staff_directory` view (id, name). A failed lookup
 *  is reported, never papered over with a guess. */
export async function staffNames(db: Db, ids: string[]): Promise<{ names: Map<string, string>; error: string | null }> {
  const names = new Map<string, string>();
  const want = uniq(ids);
  if (want.length === 0) return { names, error: null };
  for (const part of chunk(want, 200)) {
    const { data, error } = await db.from("staff_directory").select("id,name").in("id", part);
    if (error) return { names, error: error.message };
    for (const r of (data ?? []) as Row[]) names.set(r.id, r.name);
  }
  return { names, error: null };
}

export function nameOf(names: Map<string, string>, id: string | null | undefined, lookupError: string | null): string | null {
  if (!id) return null;
  return names.get(id) ?? (lookupError ? "(name lookup failed)" : "(not in staff directory)");
}

/** Staff whose directory name contains `q`. */
export async function findStaff(db: Db, q: string): Promise<{ ids: string[]; matches: Row[]; error?: string }> {
  const { data, error } = await db.from("staff_directory").select("id,name").ilike("name", `%${sanitizeLike(q)}%`).limit(20);
  if (error) return { ids: [], matches: [], error: error.message };
  const matches = (data ?? []) as Row[];
  return { ids: matches.map((m) => m.id), matches };
}

export function businessOf(c: Row | null | undefined): string {
  if (!c) return "(no customer record)";
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ").trim();
  return c.business_name || person || "(unnamed)";
}

/**
 * Resolve a deal reference to deal ids. Accepts a deal id, a deal number
 * (MF-2026-0442, partial allowed) or a business / owner name.
 * Mirrors the search in src/pages/admin/ProductFitPage.tsx (deal_number ilike +
 * customers.business_name ilike → deals by customer_id).
 */
export async function resolveDealIds(
  db: Db,
  ref: { deal_id?: unknown; deal_number?: unknown; business_name?: unknown },
): Promise<{ ids: string[]; how: string; error?: string }> {
  const id = uuid(ref.deal_id);
  if (id) return { ids: [id], how: `deal id ${id}` };
  const numRef = str(ref.deal_number);
  if (numRef) {
    const like = sanitizeLike(numRef);
    const { data, error } = await db.from("deals").select("id").ilike("deal_number", `%${like}%`).order("created_at", { ascending: false }).limit(20);
    if (error) return { ids: [], how: "", error: error.message };
    return { ids: ((data ?? []) as Row[]).map((r) => r.id), how: `deal number containing "${like}"` };
  }
  const name = str(ref.business_name);
  if (name) {
    const like = sanitizeLike(name);
    const { data: custs, error } = await db
      .from("customers")
      .select("id")
      .or(`business_name.ilike.%${like}%,first_name.ilike.%${like}%,last_name.ilike.%${like}%`)
      .limit(40);
    if (error) return { ids: [], how: "", error: error.message };
    const custIds = ((custs ?? []) as Row[]).map((r) => r.id);
    if (custIds.length === 0) return { ids: [], how: `business or owner name containing "${like}"` };
    const { data: deals, error: dErr } = await db.from("deals").select("id").in("customer_id", custIds).order("created_at", { ascending: false }).limit(40);
    if (dErr) return { ids: [], how: "", error: dErr.message };
    return { ids: ((deals ?? []) as Row[]).map((r) => r.id), how: `business or owner name containing "${like}"` };
  }
  return { ids: [], how: "", error: "give one of deal_id, deal_number or business_name" };
}

export const dealHref = (id: string) => `/admin/deals/${id}`;
export const lenderHref = (id: string) => `/admin/lenders/${id}`;
export const dealSource = (d: Row): AskSource => ({ label: `${d.deal_number ?? "Deal"}${d.business ? ` · ${d.business}` : ""}`, href: dealHref(d.id) });
