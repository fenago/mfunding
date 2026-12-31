// applicationPage — the merchant's side of the one application link. Public: the
// caller has no login, only a link (or, for `start`, nothing at all).
//
//   load    what the page may show, and the questions still open. Sends nothing.
//   save    the merchant's answers to those questions.
//   finish  hand off to signing: push the fields to GoHighLevel, send the document.
//   checkSigned  after finish: "has it been signed yet?" — at most ONE GoHighLevel
//           read a minute per link, recorded through the sweep's own recorder.
//
// WHERE THE MERCHANT IS (`stage`, on load and checkSigned)
//   answering               the link is open
//   awaiting_signature      the document was made and we hold NO signed record
//   signed_need_statements  ghl_doc_completions has the signature; no statement on file
//   statements_received     …and a bank statement (not rejected) is on file
//   Every one is a read. Handing the merchant a signing link is not a signature,
//   and a read that fails yields NO stage rather than a guess.
//   start   no token — a new merchant starting from the website. Makes the
//           GoHighLevel record (contact through the merchant's contact set, a New
//           Lead opportunity, provenance + campaign tags) and emails them the link
//           once (applicationAutoEmails.ts). A partner hand-off makes the record
//           and emails nothing.
//
// THE ORDER OF EVERY TOKEN ACTION
//   1. verify the signature (constant time, no database)   → a bad token learns nothing
//   2. rate limit; a limiter that ERRORS is a refusal       → fail closed
//   3. read the link; refuse revoked / expired / completed
//
// WHAT NEVER LEAVES
//   SSN, EIN, dates of birth, the licence number and bank digits are returned only
//   as { status, masked } (universalAppPublic.ts). Nothing here returns a row.
//
// THE SSN (owner ruling 2026-12-29)
//   The owner types it into the document when signing. This page never asks for
//   it, never accepts it, and `finish` never pushes one to GoHighLevel.
//
// See applicationLink.ts for the token, the HTTP status convention, and why this
// is in _shared.

import {
  addContactTags, createOpportunity, ensureContactEmail, getGhlConfig, ghlFetch, lastEmailFailure, listPipelines,
  updateContactCustomFields, upsertContact,
} from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { loadMerchantIdentity, recordMerchantContacts } from "./merchantIdentity.ts";
import { parseHandoff, sendStartLinkEmail, startTags } from "./applicationAutoEmails.ts";
import { crawlCompletedDocs, flattenCompletions, recordCompletions } from "./ghlDocCompletions.ts";
import { bankLinkUrl, pickReusableToken, type LiveTokenRow } from "./bankLink.ts";
import { dndRefusal } from "./merchantDnd.ts";
import { parseStartCampaign, resolveCampaignId } from "./campaignAttribution.ts";
import { ensureBankLink, requireBankLinkOnContact } from "./bankLink.ts";
import {
  buildFields, dropNaOverRealValues, enrollWithRetry, F, laneForProduct, LANE_TEMPLATE, ALL_DOC_WORKFLOW_IDS,
  PARTIAL_TAG, PREFILL_TAG, REQUIRED_FOR_PREFILL, verifyDocumentSent, type DocLane,
} from "./application-fields.ts";
import { DOC_SEND_USER_ID, fieldsHash, findLiveCopy, recordMint, recordResend, resendExistingDocument } from "./applicationDocs.ts";
import { publicApplicationView } from "./universalAppPublic.ts";
import { normaliseAnswer } from "./applicationAnswers.ts";
import {
  ALL_PRODUCTS, BUSINESS_ACCOUNT_KEY, DISCLOSURE_ACK_KEY, fieldsFor, isAnswered, PRODUCT_LABELS, SSN_KEYS, STORED_PRODUCT_VALUE,
} from "./universalApp/definition.ts";
import type { FieldDef, UProduct } from "./universalApp/types.ts";
import {
  answersForRow, BEFORE_APPLICATION_SENT, gatesFor, LINK_TTL_DAYS, linkState, linkUrl, NOT_CONFIGURED_MESSAGE, publicGap, publicGapsFor,
  refuse, reply, uproductOf, verifyToken,
  type Db, type Reply, type Row,
} from "./applicationLink.ts";

/** Printed on the document where the bank details are not on file. Never written to OUR record. */
export const BANK_STAND_IN = "Provided before funding";
const MCA_PIPELINE_ID = "bG9ZEh4eP9x60E1CyaMx";

/** The collaborators `finish` hands off to. Injected so a test can stand in for GoHighLevel's slow, stateful parts. */
export interface FinishEngine {
  requireBankLink: typeof requireBankLinkOnContact;
  findLiveCopy: typeof findLiveCopy;
  resendExistingDocument: typeof resendExistingDocument;
  verifyDocumentSent: typeof verifyDocumentSent;
  recordMint: typeof recordMint;
  recordResend: typeof recordResend;
  dropNaOverRealValues: typeof dropNaOverRealValues;
  enrollWithRetry: typeof enrollWithRetry;
}
const REAL_ENGINE: FinishEngine = {
  requireBankLink: requireBankLinkOnContact, findLiveCopy, resendExistingDocument, verifyDocumentSent,
  recordMint, recordResend, dropNaOverRealValues, enrollWithRetry,
};

/** How checkSigned reads and records a signature — the sweep's own two functions. Injected so a test can stand in for GoHighLevel. */
export interface SignatureReader {
  crawl: (cfg: GhlConfig, opts: { maxPages: number }) => Promise<Pick<Awaited<ReturnType<typeof crawlCompletedDocs>>, "docs" | "error">>;
  record: (db: Db, completions: ReturnType<typeof flattenCompletions>, opts: { via: string }) => Promise<{ error: string | null }>;
}
const REAL_SIGNATURES: SignatureReader = { crawl: crawlCompletedDocs, record: recordCompletions };

export interface PageDeps {
  db: Db;
  secret: string | null | undefined;
  now?: () => Date;
  getCfg?: (db: Db) => Promise<GhlConfig>;
  engine?: Partial<FinishEngine>;
  signatures?: SignatureReader;
  ensureLink?: typeof ensureBankLink;
}

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const isEmail = (e: unknown): e is string => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const digits = (v: unknown) => str(v).replace(/\D/g, "");

// ── Rate limiting ────────────────────────────────────────────────────────────
// intake_rate_check has fixed windows (5 per IP per 10 minutes) built for a form
// that is submitted once. A page that loads, saves a few times and finishes would
// trip that on an honest merchant, so each action gets its own bucket: the bucket
// name carries the link and a time slice, and the limiter's "5 per key" then means
// "5 per slice". Net effect, per link AND per address:
//   load    5 a minute        save   5 every 20 seconds        finish 5 per 10 minutes
// The key is the caller's IP when we have one, else the link itself, so there is
// never an unlimited path.
const SLICE_SECONDS: Record<string, number> = { load: 60, save: 20, finish: 0, checkSigned: 60 };
type TokenAction = "load" | "save" | "finish" | "checkSigned";

type RateVerdict = { ok: true } | { ok: false; reply: Reply };

async function rateCheck(db: Db, fn: string, key: { ip: string; email?: string; phone?: string }): Promise<RateVerdict> {
  let data: unknown, error: { message: string } | null;
  try {
    ({ data, error } = await db.rpc("intake_rate_check", { p_fn: fn, p_ip: key.ip, p_email: key.email ?? null, p_phone: key.phone ?? null }));
  } catch (e) {
    error = { message: e instanceof Error ? e.message : String(e) };
  }
  // FAIL CLOSED. An erroring limiter, or one that answers with nothing we can
  // read, is not permission.
  if (error || !data || typeof (data as { allowed?: unknown }).allowed !== "boolean") {
    console.error("[application-page] rate limiter unavailable — refusing", error?.message ?? "unreadable answer");
    return { ok: false, reply: refuse("unavailable", "We can't open this right now. Please try again in a few minutes, or call us.", {}, 503) };
  }
  if ((data as { allowed: boolean }).allowed === false) {
    const retry = Number((data as { retry_after_seconds?: number }).retry_after_seconds ?? 600);
    return {
      ok: false,
      reply: reply({ ok: false, reason: "rate_limited", message: "Too many attempts. Please wait a few minutes and try again, or call us.", rate_limited: true },
        429, { "Retry-After": String(retry) }),
    };
  }
  return { ok: true };
}

function tokenRate(db: Db, action: TokenAction, linkId: string, ip: string, now: Date): Promise<RateVerdict> {
  const slice = SLICE_SECONDS[action];
  const bucket = slice > 0 ? `:${Math.floor(now.getTime() / (slice * 1000))}` : "";
  return rateCheck(db, `application-page:${action}:${linkId}${bucket}`, { ip: ip || `link:${linkId}` });
}

// ── What a merchant may change ───────────────────────────────────────────────
// DECISION (documented for the page):
//   · every Sign-step line of the application (those are the questions the page asks);
//   · the business legal name and the owner's first and last name — a merchant must
//     be able to correct the spelling of the names they are about to sign under;
//   · the optional second owner and the DBA, which only the merchant knows.
// NOT changeable here: the product, the amount, the revenue, months in business,
// the owner's email and phone (the email is where the document to sign goes — a
// link holder must not be able to redirect it), bank details (collected at funding),
// and either owner's SSN (typed on the document at signing, never here).
const CORRECTABLE = new Set(["business_legal_name", "owner_first_name", "owner_last_name", "business_dba"]);

export function writableFields(product: UProduct): Map<string, FieldDef> {
  const out = new Map<string, FieldDef>();
  for (const f of fieldsFor(product)) {
    if (!f.storage || SSN_KEYS.includes(f.key)) continue;
    const signLine = f.requiredAt === "sign" && f.key !== DISCLOSURE_ACK_KEY;
    if (signLine || f.key === BUSINESS_ACCOUNT_KEY || CORRECTABLE.has(f.key) || f.key.startsWith("owner2_")) out.set(f.key, f);
  }
  return out;
}

export { normaliseAnswer };

/** Read / write a value by a field's `storage` path (`mca_applications.col` or `mca_applications.additional_owners[0].k`). */
function storagePath(storage: string): { column: string; index: number | null; key: string | null } | null {
  const m = storage.match(/^mca_applications\.(\w+)(?:\[(\d+)\])?(?:\.(\w+))?$/);
  if (!m) return null;
  return { column: m[1], index: m[2] === undefined ? null : Number(m[2]), key: m[3] ?? null };
}
function readStored(row: Row, storage: string): unknown {
  const p = storagePath(storage);
  if (!p) return undefined;
  let cur: unknown = row[p.column];
  if (p.index !== null) cur = Array.isArray(cur) ? cur[p.index] : undefined;
  if (p.key !== null) cur = cur && typeof cur === "object" ? (cur as Row)[p.key] : undefined;
  return cur;
}

export type SaveOutcome = { patch: Row; saved: string[]; ignored: string[]; rejected: Array<{ key: string; why: string }> };

/** The column patch for a posted set of answers. Unknown keys are ignored; nothing is ever blanked. */
export function buildSavePatch(row: Row, product: UProduct, posted: unknown, now: Date): SaveOutcome {
  const out: SaveOutcome = { patch: {}, saved: [], ignored: [], rejected: [] };
  if (!posted || typeof posted !== "object" || Array.isArray(posted)) return out;
  const writable = writableFields(product);
  for (const [key, raw] of Object.entries(posted as Row)) {
    const field = writable.get(key);
    if (!field || !field.storage) { out.ignored.push(key); continue; }
    const path = storagePath(field.storage);
    if (!path) { out.ignored.push(key); continue; }
    const n = normaliseAnswer(field, raw, readStored(row, field.storage), now);
    if (!n.ok) {
      if ("why" in n) out.rejected.push({ key, why: n.why }); else out.ignored.push(key);
      continue;
    }
    if (path.index === null && path.key === null) {
      out.patch[path.column] = n.value;
    } else if (path.index !== null && path.key !== null) {
      // A list column (the second owner): copy what is there, change one key.
      const base = out.patch[path.column] ?? row[path.column];
      const list = Array.isArray(base) ? base.map((x) => (x && typeof x === "object" ? { ...(x as Row) } : x)) : [];
      while (list.length <= path.index) list.push({});
      const entry = list[path.index] && typeof list[path.index] === "object" ? list[path.index] as Row : {};
      entry[path.key] = n.value;
      list[path.index] = entry;
      out.patch[path.column] = list;
    } else {
      out.ignored.push(key); // an object column we do not let the page write
      continue;
    }
    out.saved.push(key);
  }
  // A code picked for the old industry says nothing about the new one.
  if ("industry" in out.patch && out.patch.industry !== row.industry && row.naics_code) {
    out.patch.naics_code = null;
    out.patch.naics_title = null;
  }
  return out;
}

// ── The document copy of the row ─────────────────────────────────────────────
/**
 * The row as the DOCUMENT gets it. One stand-in, applied to this copy only — our
 * own record is not touched (no XXXX written, no home address copied from the
 * business): bank name / routing / account not on file → "Provided before
 * funding", so the templates print a true line instead of a raw {{tag}}.
 */
export function rowForDocument(row: Row): Row {
  const r: Row = { ...row };
  for (const k of ["bank_name", "bank_routing_number", "bank_account_number"]) {
    if (!isAnswered(k, r[k])) r[k] = BANK_STAND_IN;
  }
  return r;
}

// How the printed lines are written. The shared builder (buildFields) is NOT
// changed — the legacy send and its golden depend on its exact output — so the
// universal application re-writes these values after it, on its own copy.
//
// MONEY. `templateHasDollar` is read off the template text (MCA V2/V3 and Loan
// V1/V2 share pages 1–2 word for word): "Amount Requested: ${{…}}" and "Average
// Monthly Revenue: ${{…}}" print their own "$", so those two get "25,000" and the
// page reads $25,000. Pushing "$25,000" there printed "$$25,000" once already (see
// `money` in application-fields.ts). The "(USD)" lines have no symbol of their
// own and get "$25,000".
const MONEY_LINES: Array<{ id: string; column: string; templateHasDollar: boolean }> = [
  { id: F.amount_requested_doc, column: "amount_requested", templateHasDollar: true },
  { id: F.avg_monthly_revenue_doc, column: "monthly_revenue", templateHasDollar: true },
  { id: F.avg_monthly_deposits_doc, column: "average_monthly_deposits", templateHasDollar: false },
  { id: F.annual_gross_revenue_doc, column: "annual_gross_revenue", templateHasDollar: false },
  { id: F.net_income_annual_doc, column: "net_income_annual", templateHasDollar: false },
];
// TEXT fields that print a date. The typed DATE twin (business_established_date) is left as GoHighLevel wants it.
const DATE_LINES: string[] = [F.date_established_text, F.owner_dob, F.additional_owner_dob];

const amountOf = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = str(v).replace(/[$,\s]/g, "");
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};
/** 25000 → "$25,000" · 1234.5 → "$1,234.50" · -5000 → "-$5,000". Cents only when there are some. */
export function documentMoney(n: number, withDollar = true): string {
  const abs = Math.abs(n);
  const cents = Math.round(abs * 100) % 100 !== 0;
  const body = cents
    ? abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : Math.round(abs).toLocaleString("en-US");
  return `${n < 0 ? "-" : ""}${withDollar ? "$" : ""}${body}`;
}
/** "1980-04-09" (or a timestamp starting that way) → "04/09/1980". Anything else is left as it is. */
export function documentDate(v: unknown): string {
  const m = str(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : str(v);
}

type DocField = { id: string; value: string | number };

/**
 * The GoHighLevel field set the universal application pushes before a document
 * is made: the shared builder's output with —
 *   · NO Social Security number (not the value, not an "N/A"): the owner types it
 *     into the document, and no template merges it;
 *   · money written as $25,000 and dates as MM/DD/YYYY on the lines that print;
 *   · the account holder line standing in with the other bank lines when the bank
 *     details are not on file.
 */
export function fieldsForDocument(row: Row, lane: DocLane): DocField[] {
  const out: DocField[] = buildFields(rowForDocument(row), lane).filter((f) => f.id !== F.ssn).map((f) => ({ ...f }));
  const line = (id: string) => out.find((f) => f.id === id);
  for (const m of MONEY_LINES) {
    const hit = line(m.id);
    const n = amountOf(row[m.column]);
    if (hit && n !== null) hit.value = documentMoney(n, !m.templateHasDollar);
  }
  for (const id of DATE_LINES) {
    const hit = line(id);
    if (hit && typeof hit.value === "string") hit.value = documentDate(hit.value);
  }
  if (!isAnswered("bank_name", row.bank_name)) {
    const holder = line(F.bank_holder);
    if (holder) holder.value = BANK_STAND_IN; else out.push({ id: F.bank_holder, value: BANK_STAND_IN });
  }
  return out;
}

/** The exact GoHighLevel field set for this application on this paper, and its fingerprint. */
export async function documentFieldsFor(row: Row, lane: DocLane): Promise<{ fields: DocField[]; hash: string }> {
  const fields = fieldsForDocument(row, lane);
  return { fields, hash: await fieldsHash(fields as Array<{ id: string; value: unknown }>, { mode: "prefill", lane }) };
}

// ── Which document ───────────────────────────────────────────────────────────
// The default is a DIRECT send of the current templates (proven on a live test
// send 2026-12-29: POST /proposals/templates/send → 201 with links[], and
// GoHighLevel emails the merchant the document itself). The setting
// platform_settings.application_templates may:
//   · be absent, or {}                         → these defaults
//   · name a template per paper                → { "advance": { "templateId": "…", "name": "…" }, "loan": { … } }
//                                                (a paper it leaves out keeps its default)
//   · ask for the old workflow engine          → { "mode": "legacy_workflows" }  (MCA V2 / Loan V1)
// Anything else is UNREADABLE and refuses: a setting we cannot understand must
// not quietly choose a document.
export type TemplateChoice = { templateId: string; name?: string; userId?: string };
export const DEFAULT_TEMPLATES: Record<DocLane, { templateId: string; name: string }> = {
  advance: { templateId: "6b340b7c0481b21aa7d15f57", name: "MCA V3" },
  loan: { templateId: "6b340b890481b21aa7d16289", name: "Loan V2" },
};
export type TemplatePlan =
  | { mode: "direct"; template: TemplateChoice; source: "default" | "setting" }
  | { mode: "legacy_workflows" }
  | { mode: "unreadable"; why: string };

export function templatePlan(value: unknown, lane: DocLane): TemplatePlan {
  const fallback: TemplatePlan = { mode: "direct", template: { ...DEFAULT_TEMPLATES[lane] }, source: "default" };
  if (value === null || value === undefined) return fallback;
  let v: unknown = value;
  if (typeof v === "string") {
    if (v.trim() === "") return fallback;
    try { v = JSON.parse(v); } catch { return { mode: "unreadable", why: "the setting is not valid JSON" }; }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { mode: "unreadable", why: "the setting is not an object" };
  const o = v as Row;
  const mode = o.mode === undefined || o.mode === null ? "direct" : str(o.mode);
  if (mode === "legacy_workflows") return { mode: "legacy_workflows" };
  if (mode !== "direct") return { mode: "unreadable", why: `unknown mode “${mode}”` };
  const entry = o[lane];
  if (entry === undefined || entry === null) return fallback;
  if (typeof entry !== "object" || Array.isArray(entry)) return { mode: "unreadable", why: `the ${lane} entry is not an object` };
  const id = str((entry as Row).templateId);
  if (!id) return { mode: "unreadable", why: `the ${lane} entry has no templateId` };
  const name = str((entry as Row).name) || (id === DEFAULT_TEMPLATES[lane].templateId ? DEFAULT_TEMPLATES[lane].name : "");
  const userId = str((entry as Row).userId);
  return { mode: "direct", template: { templateId: id, ...(name ? { name } : {}), ...(userId ? { userId } : {}) }, source: "setting" };
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A document made from template "MCA V3" is named "MCA V3 …" — and "MCA V30" or "MCA V2" is not it. */
export const templateNameRe = (name: string) => new RegExp(`^\\s*${name.trim().split(/\s+/).map(escapeRe).join("\\s*")}(?![A-Za-z0-9])`, "i");
const signingUrl = (referenceId: unknown) => (typeof referenceId === "string" && referenceId ? `https://link.vibereach.io/documents/v1/${referenceId}?locale=en-US` : null);

// ── Where the merchant is, after finish ──────────────────────────────────────
export type PageStage = "answering" | "awaiting_signature" | "signed_need_statements" | "statements_received";
export interface Progress {
  /** null = could not be worked out from what we can read. Never a guess. */
  stage: PageStage | null;
  /** Only while unsigned, and only when we know it is unsigned. */
  signingUrl: string | null;
  signedAt: string | null;
  /** The merchant's existing bank-statements link. Only once signed. Never minted here. */
  statementsUrl: string | null;
}
const UNKNOWN: Progress = { stage: null, signingUrl: null, signedAt: null, statementsUrl: null };

/**
 * Database reads only — no GoHighLevel, no writes (email clients pre-fetch links,
 * so `load` must be free). "Signed" is the row the signature sweep writes after
 * reading GoHighLevel; nothing this module stamps when it hands over a signing
 * link counts.
 */
async function progressFor(db: Db, link: Row, now: Date): Promise<Progress> {
  const documentId = str(link.document_id);
  if (!documentId) return UNKNOWN;
  const { data: signed, error: sErr } = await db.from("ghl_doc_completions")
    .select("signed_at, completed_seen_at").eq("document_id", documentId).limit(1);
  if (sErr) {
    console.warn("[application-page] signature record unreadable:", sErr.message);
    return UNKNOWN;
  }
  const rec = ((signed ?? []) as Row[])[0];
  if (!rec) return { stage: "awaiting_signature", signingUrl: str(link.signing_url) || null, signedAt: null, statementsUrl: null };

  const signedAt = str(rec.signed_at) || str(rec.completed_seen_at) || null;
  let statementsUrl: string | null = null;
  {
    const { data, error } = await db.from("merchant_bank_link_tokens").select("token, deal_id, expires_at")
      .eq("customer_id", link.customer_id).gt("expires_at", now.toISOString()).order("expires_at", { ascending: false }).limit(20);
    if (error) console.warn("[application-page] bank link unreadable:", error.message);
    else {
      const rows = (data ?? []) as LiveTokenRow[];
      const pick = pickReusableToken(rows, (link.deal_id as string | null) ?? null, now.getTime()).match ?? rows[0] ?? null;
      statementsUrl = pick ? bankLinkUrl(pick.token) : null;
    }
  }
  const { data: stmts, error: dErr } = await db.from("customer_documents").select("id")
    .eq("customer_id", link.customer_id).eq("document_type", "bank_statement").neq("status", "rejected").limit(1);
  if (dErr) {
    console.warn("[application-page] statements on file unreadable:", dErr.message);
    return { stage: null, signingUrl: null, signedAt, statementsUrl };
  }
  return { stage: ((stmts ?? []) as Row[]).length ? "statements_received" : "signed_need_statements", signingUrl: null, signedAt, statementsUrl };
}

const CHECK_SIGNED_EVERY_MS = 60_000;

/**
 * "Has it been signed yet?" — asked by the page when the visitor comes back to
 * the tab, because the sweep that normally finds a signature runs hourly.
 *
 * GoHighLevel cannot be asked about one document by id (ghlDocCompletions.ts), so
 * this reads the newest page of COMPLETED documents — one call — and looks for
 * this link's document in it. Found → recorded through recordCompletions, the
 * same function the sweep and the webhook use, so it is one row whoever sees it
 * first and the things that follow a signature happen once.
 *
 * Not found is not "unsigned" (the page is the newest 21), and unreadable is not
 * "unsigned" either: both simply leave the stage as our record has it.
 * At most one GoHighLevel read a minute per link — the page may ask as often as
 * it likes, and a signed link never asks GoHighLevel again.
 */
async function checkSigned(deps: PageDeps, link: Row, state: string, now: Date): Promise<Reply> {
  const { db } = deps;
  if (state !== "completed") return reply({ ok: true, state, stage: "answering", signingUrl: null, signedAt: null, statementsUrl: null, checked: false });
  const before = await progressFor(db, link, now);
  const answer = (p: Progress, extra: Row) => reply({ ok: true, state, ...p, ...extra });
  if (before.stage !== "awaiting_signature") return answer(before, { checked: false });

  const last = Date.parse(str(link.signed_checked_at));
  const wait = Number.isFinite(last) ? CHECK_SIGNED_EVERY_MS - (now.getTime() - last) : 0;
  if (wait > 0) return answer(before, { checked: false, retryAfterSeconds: Math.ceil(wait / 1000) });
  // Take the minute: compare-and-swap on the stamp, so two tabs asking at once make one read.
  {
    let q = db.from("application_links").update({ signed_checked_at: now.toISOString() }).eq("id", link.id);
    q = link.signed_checked_at ? q.eq("signed_checked_at", link.signed_checked_at) : q.is("signed_checked_at", null);
    const { data: won, error } = await q.select("id");
    if (error || !((won ?? []) as Row[]).length) return answer(before, { checked: false, retryAfterSeconds: Math.ceil(CHECK_SIGNED_EVERY_MS / 1000) });
  }

  try {
    const sig = deps.signatures ?? REAL_SIGNATURES;
    const cfg = await (deps.getCfg ?? getGhlConfig)(db);
    const crawl = await sig.crawl(cfg, { maxPages: 1 });
    if (crawl.error) {
      console.warn("[application-page] checkSigned: GoHighLevel unreadable:", crawl.error);
      return answer(before, { checked: false });
    }
    const documentId = str(link.document_id);
    const mine = flattenCompletions(crawl.docs.filter((d) => (d._id ?? d.documentId) === documentId));
    if (!mine.length) return answer(before, { checked: true });
    const rec = await sig.record(db, mine, { via: "application-page:checkSigned" });
    if (rec.error) console.error("[application-page] checkSigned: signature not recorded:", rec.error);
    // The answer is what our record now says — not what we just hoped we wrote.
    return answer(await progressFor(db, link, now), { checked: true });
  } catch (e) {
    console.error("[application-page] checkSigned failed:", e instanceof Error ? e.message : String(e));
    return answer(before, { checked: false });
  }
}

// ── The handler ──────────────────────────────────────────────────────────────
export async function handleApplicationPage(deps: PageDeps, req: { body: unknown; ip: string }): Promise<Reply> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Row;
  const action = str(body.action);
  if (!["load", "save", "finish", "start", "checkSigned", "statementsLink"].includes(action)) return reply({ ok: false, reason: "bad_request", message: "Unknown action." }, 400);

  // Without the secret no link can be checked or made. Refuse everything.
  if (!deps.secret) {
    console.error("[application-page] APPLICATION_LINK_SECRET is not set — refusing");
    return refuse("not_configured", action === "start" ? "We can't start an application online right now. Please call us." : "This link can't be opened right now. Please call us.",
      { detail: NOT_CONFIGURED_MESSAGE }, 503);
  }

  if (action === "start") return await start(deps, body, req.ip, now);
  if (action === "statementsLink") return await statementsLink(deps, body, req.ip, now);

  // 1. signature
  const linkId = await verifyToken(deps.secret, body.token);
  if (!linkId) return refuse("invalid_link", "This link is not valid. Please use the link from your email, or call us.", { state: "invalid" });
  // 2. rate limit (fail closed)
  const rate = await tokenRate(db, action as TokenAction, linkId, req.ip, now);
  if (!rate.ok) return rate.reply;
  // 3. the link
  const { data: link, error: lErr } = await db.from("application_links").select("*").eq("id", linkId).maybeSingle();
  if (lErr) return refuse("unavailable", "We can't open this right now. Please try again in a few minutes.", {}, 503);
  if (!link) return refuse("invalid_link", "This link is not valid. Please use the link from your email, or call us.", { state: "invalid" });
  const state = linkState(link as Row, now);
  if (state === "revoked") return refuse("revoked", "This link is no longer active. Please ask us for a new one.", { state });
  if (state === "expired") return refuse("expired", "This link has expired. Please ask us for a new one.", { state });

  const { data: app, error: aErr } = await db.from("mca_applications").select("*").eq("id", link.application_id).maybeSingle();
  if (aErr) return refuse("unavailable", "We can't open this right now. Please try again in a few minutes.", {}, 503);
  if (!app) return refuse("invalid_link", "This link is not valid. Please use the link from your email, or call us.", { state: "invalid" });
  const row = app as Row;
  const product = uproductOf(row);
  const lane = laneForProduct(row.product_requested, row.product_confirmed_at);
  // No paper is ever assumed: an unconfirmed product stops here for every action.
  if (!lane.ok || !product) {
    // No `state` on this one: the link is open, but there is nothing the page may show.
    return refuse("lane_required", "Your application isn't ready to open yet. Please call us and we'll sort it out.");
  }
  const head = {
    state, businessName: str(row.business_legal_name) || null,
    product, productLabel: PRODUCT_LABELS[product], paper: lane.lane,
  };

  if (action === "checkSigned") return await checkSigned(deps, link as Row, state, now);

  if (state === "completed") {
    if (action === "load") {
      // Sign → statements, in the browser: where they are, from what we can read.
      const progress = await progressFor(db, link as Row, now);
      return reply({ ok: true, ...head, view: null, gaps: [], completedAt: link.completed_at, ...progress });
    }
    return refuse("completed", "This application has already been completed. Check your email for the document to sign, or call us.", { state });
  }

  // ── load ── stamps the open, and does nothing else: email clients pre-fetch links.
  if (action === "load") {
    const { error } = await db.from("application_links")
      .update({ first_opened_at: link.first_opened_at ?? now.toISOString(), open_count: Number(link.open_count ?? 0) + 1 })
      .eq("id", linkId);
    if (error) console.warn("[application-page] open stamp failed:", error.message);
    const answers = answersForRow(row);
    return reply({
      ok: true, ...head, stage: "answering" as PageStage,
      view: publicApplicationView(row),
      gaps: publicGapsFor(answers, product),
      // What `save` will accept, so the page does not offer an edit that is ignored.
      editable: [...writableFields(product).keys()],
    });
  }

  // ── save ──
  if (action === "save") {
    const outcome = buildSavePatch(row, product, body.answers, now);
    let current = row;
    if (Object.keys(outcome.patch).length) {
      const { data: updated, error } = await db.from("mca_applications").update(outcome.patch).eq("id", row.id).select("*").maybeSingle();
      if (error || !updated) return refuse("write_failed", "We couldn't save that just now. Please try again.", {}, 500);
      current = updated as Row;
    }
    return reply({
      ok: true, gaps: publicGapsFor(answersForRow(current), product),
      saved: outcome.saved, ignored: outcome.ignored, rejected: outcome.rejected,
    });
  }

  // ── finish ──
  return await finish(deps, { link: link as Row, row, product, lane: lane.lane, disclosureInitialed: body.disclosureInitialed === true, now });
}

async function finish(
  deps: PageDeps,
  a: { link: Row; row: Row; product: UProduct; lane: DocLane; disclosureInitialed: boolean; now: Date },
): Promise<Reply> {
  const { db } = deps;
  const { link, row, product, lane, now } = a;
  const engine: FinishEngine = { ...REAL_ENGINE, ...(deps.engine ?? {}) };
  const linkId = String(link.id);
  const call = "Please call us and we'll finish it with you.";

  if (!a.disclosureInitialed) {
    return refuse("disclosure_required", "Please initial the broker compensation disclosure before you continue.");
  }

  // The signature cannot stand in for a missing line: re-check every line here,
  // on the server, from the stored row — never from what the page says it has.
  const answers = { ...answersForRow(row), [DISCLOSURE_ACK_KEY]: true };
  const gates = gatesFor(answers, product, now);
  const before = gates.filter((g) => g.stage === "qualify" || g.stage === "send").flatMap((g) => g.missingFields);
  // The account question belongs to the call, but this page can ask it — so it is theirs to answer, not a dead end.
  const signMissing = [...before.filter((f) => f.key === BUSINESS_ACCOUNT_KEY), ...gates.find((g) => g.stage === "sign")!.missingFields];
  const earlier = before.filter((f) => f.key !== BUSINESS_ACCOUNT_KEY);
  if (signMissing.length || earlier.length) {
    return refuse("incomplete",
      signMissing.length ? "A few answers are still needed before you can sign." : `Part of your application has to be completed by us first. ${call}`,
      { gaps: signMissing.map(publicGap), staffMissing: earlier.map((f) => f.label) });
  }

  const { data: deal } = link.deal_id
    ? await db.from("deals").select("id, customer_id, ghl_contact_id, deal_type").eq("id", link.deal_id).maybeSingle()
    : { data: null };
  const customerId = (deal?.customer_id as string | null) ?? (link.customer_id as string | null) ?? (row.customer_id as string | null) ?? null;
  // Do Not Contact (and "could not read the flag") stops the hand-off: it emails a document.
  const dnd = await dndRefusal(db, customerId);
  if (dnd) {
    console.warn("[application-page] finish refused:", dnd.code);
    return refuse("unavailable", `We can't complete this online. ${call}`);
  }
  const { data: customer } = await db.from("customers")
    .select("id, first_name, last_name, business_name, email, phone, ghl_contact_id").eq("id", customerId).maybeSingle();
  if (!customer) return refuse("unavailable", `We can't complete this online. ${call}`);

  // The document goes where the link went; failing that, the owner's own address.
  const email = [link.sent_to_email, row.owner_email, row.business_email, customer.email].map(str).find(isEmail) ?? "";
  if (!email) return refuse("unavailable", `We don't have an email address to send your document to. ${call}`);

  // Which document (see templatePlan). A setting we could not read, or cannot
  // understand, is not an absent setting — refuse rather than quietly pick a document.
  const { data: setting, error: sErr } = await db.from("platform_settings").select("value").eq("key", "application_templates").maybeSingle();
  const plan: TemplatePlan = sErr ? { mode: "unreadable", why: sErr.message } : templatePlan(setting?.value, lane);
  if (plan.mode === "unreadable") {
    console.error("[application-page] platform_settings.application_templates is unreadable — refusing:", plan.why);
    return refuse("unavailable", "We can't prepare your document right now. Please try again in a few minutes.", {}, 503);
  }

  const { fields, hash } = await documentFieldsFor(row, lane);
  // Raw-tag guard: every line the current templates print must have something behind it.
  const docRow = rowForDocument(row);
  const blank = REQUIRED_FOR_PREFILL.filter(([col]) => str(docRow[col]) === "").map(([, label]) => label);
  if (blank.length) return refuse("incomplete", `Part of your application has to be completed by us first. ${call}`, { gaps: [], staffMissing: blank });

  // ONE finish at a time: claim the link. A second click (or a second tab) finds it
  // claimed and stops, so it cannot mint a second document. Released on any failure.
  const { data: claimed, error: cErr } = await db.from("application_links")
    .update({ completed_at: now.toISOString() }).eq("id", linkId).is("completed_at", null).is("revoked_at", null).select("id");
  if (cErr) return refuse("unavailable", "We can't prepare your document right now. Please try again in a few minutes.", {}, 503);
  if (!((claimed ?? []) as Row[]).length) {
    return refuse("completed", "This application has already been completed. Check your email for the document to sign, or call us.", { state: "completed" });
  }
  const release = async (r: Reply): Promise<Reply> => {
    const { error } = await db.from("application_links").update({ completed_at: null }).eq("id", linkId);
    if (error) console.error("[application-page] could not release the link after a failed finish:", error.message);
    return r;
  };
  const later = "We couldn't prepare your document just now. Please try again in a few minutes.";

  let cfg: GhlConfig;
  try { cfg = await (deps.getCfg ?? getGhlConfig)(db); } catch (e) {
    console.error("[application-page] GoHighLevel not configured:", e instanceof Error ? e.message : String(e));
    return await release(refuse("unavailable", later));
  }
  const linkedId = (deal?.ghl_contact_id as string | null) ?? (customer.ghl_contact_id as string | null) ?? null;
  const pre = await ensureContactEmail(cfg, linkedId, email, {
    firstName: (customer.first_name as string | null) ?? undefined,
    lastName: (customer.last_name as string | null) ?? undefined,
    companyName: (customer.business_name as string | null) ?? undefined,
    phone: (customer.phone as string | null) ?? undefined,
    source: "Application Link",
  });
  if (!pre.contactId) return await release(refuse("unavailable", later));
  const contactId = pre.contactId;
  await addContactTags(cfg, contactId, ["merchant"]);
  const { error: aliasErr } = await recordMerchantContacts(db, customer.id as string, [linkedId, contactId]);
  if (aliasErr) console.warn("[application-page] alias record failed:", aliasErr);
  if ((customer.ghl_contact_id ?? null) !== contactId) {
    const { error } = await db.from("customers").update({ ghl_contact_id: contactId }).eq("id", customer.id);
    if (error) console.error("[application-page] customer ghl_contact_id update failed:", error.message);
  }
  if (deal && (deal.ghl_contact_id ?? null) !== contactId) {
    const { error } = await db.from("deals").update({ ghl_contact_id: contactId }).eq("id", deal.id);
    if (error) console.error("[application-page] deal ghl_contact_id update failed:", error.message);
  }

  // The full field set onto the contact — the document merges from it.
  const toWrite = await engine.dropNaOverRealValues(cfg, contactId, fields);
  const upd = await updateContactCustomFields(cfg, contactId, toWrite);
  if (!upd.ok) return await release(refuse("unavailable", later));

  // The documents print the merchant's bank-statement link; it must be on the contact first.
  const bankLink = await engine.requireBankLink(cfg, db, { contactId, customerId: customer.id as string, dealId: (deal?.id as string | null) ?? null });
  if (!bankLink.ok) {
    console.error("[application-page] bank link not confirmed:", bankLink.error);
    return await release(refuse("unavailable", later));
  }

  const recipientName = [customer.first_name, customer.last_name].filter(Boolean).join(" ").trim() || null;
  let documentId: string | null = null;
  let signUrl: string | null = null;
  let emailed = false;
  let how: "resent_existing" | "minted" = "minted";
  let verification: string = "confirmed";
  let templateName: string;

  if (plan.mode === "direct") {
    // ── A (the default): the template, sent directly. GoHighLevel makes the document
    //    from the contact's fields as they are NOW (frozen at this moment) and emails
    //    it to the merchant itself; the response carries what the signing link is built from. ──
    const template = plan.template;
    templateName = template.name ?? `template ${template.templateId}`;
    let reusedCopy = false;
    // Reuse only a copy we KNOW was made from these exact answers (same fingerprint).
    if (template.name) {
      const found = await engine.findLiveCopy(cfg, db, { customerId: customer.id as string, templateRe: templateNameRe(template.name), recipientName });
      if (found.copy && found.copy.fieldsHash === hash) {
        const rs = await engine.resendExistingDocument(cfg, { documentId: found.copy.documentId, name: found.copy.name }, "email");
        if (rs.ok) {
          await engine.recordResend(db, found.copy.documentId);
          documentId = found.copy.documentId; signUrl = rs.signingUrl ?? found.copy.signingUrl; how = "resent_existing"; emailed = true; reusedCopy = true;
        }
      }
    }
    if (!reusedCopy) {
      const sent = await ghlFetch<{ success?: boolean; links?: Row[] }>(cfg, "POST", "/proposals/templates/send", {
        locationId: cfg.locationId, templateId: template.templateId, contactId, userId: template.userId ?? DOC_SEND_USER_ID,
      });
      if (!sent.ok || sent.data?.success === false) return await release(refuse("unavailable", later));
      const links = (sent.data?.links ?? []).filter((x) => x && typeof x === "object");
      // The merchant's own link: the recipient contact's. (One link came back on the live test; this is for the day two do.)
      const l = links.find((x) => str(x.recipientCategory || "recipient") === "recipient" && str(x.entityName || "contacts") === "contacts") ?? links[0] ?? {};
      documentId = str(l.documentId) || null;
      signUrl = signingUrl(l.referenceId);
      emailed = true; // a direct template send emails the document itself (observed 2026-12-29)
      if (documentId) {
        const rm = await engine.recordMint(db, {
          documentId, customerId: customer.id as string, dealId: (deal?.id as string | null) ?? null, contactId,
          templateName, mode: "prefill", lane, fieldsHash: hash, mintedBy: null, via: "application-page", recipientEmail: email,
          createdAt: str(l.createdAt) || null,
        });
        if (rm.error) console.warn("[application-page] mint bookkeeping failed:", rm.error);
      } else {
        // Accepted, but the answer named no document: say so rather than pretend we read it back.
        verification = "unconfirmed";
        console.warn("[application-page] template send returned no document id — this copy is not indexed");
      }
    }
  } else {
    // ── B (only when the setting says { "mode": "legacy_workflows" }): the workflow
    //    engine for MCA V2 / Loan V1 — reuse a live copy, else enrol + read back. ──
    const target = LANE_TEMPLATE[lane];
    templateName = target.name;
    const found = await engine.findLiveCopy(cfg, db, { customerId: customer.id as string, templateRe: target.re, recipientName });
    let reusedCopy = false;
    // Reuse only a copy we KNOW was made from these exact answers. A copy with no
    // fingerprint predates what the merchant just filled in.
    if (found.copy && found.copy.fieldsHash === hash) {
      const rs = await engine.resendExistingDocument(cfg, { documentId: found.copy.documentId, name: found.copy.name }, "email");
      if (rs.ok) {
        await engine.recordResend(db, found.copy.documentId);
        documentId = found.copy.documentId; signUrl = rs.signingUrl ?? found.copy.signingUrl; how = "resent_existing"; emailed = true; reusedCopy = true;
      }
    }
    if (!reusedCopy) {
      // This path delivers by EMAIL. Minting a document for a mailbox GoHighLevel has
      // already seen bounce would leave the merchant waiting for nothing.
      const bounce = await lastEmailFailure(cfg, contactId, email);
      if (bounce.bounced) return await release(refuse("email_undeliverable", `We couldn't email your document to the address we have. ${call}`));
      const since = Date.now() - 5_000;
      await addContactTags(cfg, contactId, [PREFILL_TAG]);
      await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/tags`, { tags: [PARTIAL_TAG] });
      // Exactly one document path active: stop every one, this one included, so the enrolment re-fires.
      for (const wid of ALL_DOC_WORKFLOW_IDS) await ghlFetch(cfg, "DELETE", `/contacts/${contactId}/workflow/${wid}`, {});
      const wf = await engine.enrollWithRetry(cfg, contactId, target.workflowId);
      if (!wf.ok) return await release(refuse("unavailable", later));
      const v = await engine.verifyDocumentSent(cfg, contactId, email, "prefill", since, recipientName, target.re);
      if (v.verification === "wrong_template") {
        const { error } = !deal?.id ? { error: { message: "no deal on the link to log against" } } : await db.from("activity_log").insert({
          entity_type: "deal", entity_id: deal.id, interaction_type: "note", subject: "application:wrong-template-sent",
          content: `WRONG DOCUMENT SENT from the merchant's application page. GoHighLevel was asked for "${target.name}" for ${email}, ` +
            `but the document it created is "${v.template ?? "an unrecognised document"}". The application was NOT marked complete. ` +
            `Call the merchant and tell them not to sign it; the GoHighLevel workflow must be repaired first.`,
        });
        if (error) console.error("[application-page] wrong-template note failed:", error.message);
        return await release(refuse("wrong_document", `Something went wrong preparing your document. Please don't sign anything we just emailed. ${call}`));
      }
      verification = v.verification;
      documentId = v.documentId ?? null;
      signUrl = v.signingUrl;
      emailed = true; // the enrolment was accepted, and that workflow emails the document
      if (v.verification === "confirmed" && documentId) {
        const rm = await engine.recordMint(db, {
          documentId, customerId: customer.id as string, dealId: (deal?.id as string | null) ?? null, contactId,
          templateName: v.template ?? target.name, mode: "prefill", lane, fieldsHash: hash, mintedBy: null, via: "application-page",
          recipientEmail: email, createdAt: v.createdAt ?? null,
        });
        if (rm.error) console.warn("[application-page] mint bookkeeping failed:", rm.error);
      }
    }
  }

  if (!signUrl) {
    // The document was sent but we hold no link to show. Do not release the claim
    // (that would mint another); the page tells the merchant to check their email.
    console.warn("[application-page] no signing link to hand the page for document:", documentId);
  }

  // Stamp what happened. The link is already claimed; these record the rest.
  const stamp = now.toISOString();
  {
    const { error } = await db.from("application_links").update({ completed_at: stamp, document_id: documentId }).eq("id", linkId);
    if (error) console.error("[application-page] link completion stamp failed:", error.message);
  }
  if (signUrl) {
    // Kept so the page can offer "Sign my application" again when they come back.
    // On its own so a failure here cannot cost the completion stamp above.
    const { error } = await db.from("application_links").update({ signing_url: signUrl }).eq("id", linkId);
    if (error) console.error("[application-page] signing link not kept:", error.message);
  }
  {
    const { error } = await db.from("mca_applications").update({ merchant_completed_at: stamp }).eq("id", row.id);
    if (error) console.error("[application-page] merchant_completed_at stamp failed:", error.message);
  }
  // ── STAGE. The application is now out for signature, so the deal belongs at
  // Application Sent. Before 2026-12-30 nothing moved it here: a merchant who
  // started on the website and finished everything sat at New Lead with a
  // document waiting to be signed (MF-2026-0586), and every board that reads the
  // stage drew a brand-new lead. The staff Send already moves the deal when the
  // link is emailed (applicationLink.ts); this is the same move for the path
  // where nobody on staff pressed Send.
  //   · Forward only, and only from the rungs BEFORE Application Sent. Both
  //     writes carry the rung in their WHERE, so a deal a person moved, parked or
  //     closed while GoHighLevel was preparing the document is left where it is.
  //   · application_sent_at is written only when empty: an earlier send's stamp
  //     is somebody else's record and stays. No sender is named — the merchant
  //     did this, not a member of staff.
  //   · The deals.status trigger keeps the GoHighLevel opportunity in step
  //     (deal-stage-sync). A stage move sends the merchant no document and no
  //     email: no GoHighLevel workflow is triggered by Application Sent.
  //   · A debt-relief (vcf) deal runs a different ladder and is never touched.
  let stageNote = "";
  if (deal?.id && str(deal.deal_type) !== "vcf") {
    const before = [...BEFORE_APPLICATION_SENT];
    const s1 = await db.from("deals").update({ application_sent_at: stamp })
      .eq("id", deal.id).in("status", before).is("application_sent_at", null).select("id");
    if (s1.error) console.error("[application-page] application_sent_at stamp failed:", s1.error.message);
    const s2 = await db.from("deals").update({ status: "application_sent" })
      .eq("id", deal.id).in("status", before).select("id");
    if (s2.error) {
      console.error("[application-page] stage move to application_sent failed:", s2.error.message);
      stageNote = ` The deal could NOT be moved to Application Sent (${s2.error.message}) — move it by hand.`;
    } else if (((s2.data ?? []) as Row[]).length) {
      stageNote = " The deal was moved to Application Sent.";
    }
  }
  if (deal?.id) {
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: deal.id, interaction_type: "note", subject: "application:completed-by-merchant",
      content: `The merchant completed the application through their link and initialled the broker disclosure. ` +
        `${how === "resent_existing" ? "Their existing" : "A"} ${lane === "loan" ? "loan" : "advance"} application document ("${templateName}") ` +
        `${how === "resent_existing" ? "was re-delivered (no new document)" : "was sent for signature"}` +
        `${verification === "unconfirmed" ? " — NOT YET CONFIRMED in GoHighLevel within 15s; check Documents & Contracts" : ""}.` +
        `${stageNote}${documentId ? ` [document ${documentId}]` : ""}`,
    });
    if (error) console.warn("[application-page] activity log failed:", error.message);
  }

  return reply({ ok: true, signingUrl: signUrl, emailed, paper: lane, delivery: how, verification });
}

// ── start: a new merchant, from the website ──────────────────────────────────
const DEAL_TYPE: Record<UProduct, string> = {
  advance: "mca", term_loan: "term_loan", line_of_credit: "line_of_credit", equipment: "equipment_financing", sba: "sba",
};

const SIGNED_WITHIN_MS = 2 * 60 * 60_000;

/**
 * "I just signed — where do I send my statements?" from somebody whose browser
 * holds no link of ours. GoHighLevel sends every signer to one fixed address with
 * nothing in it to say who they are, and a merchant who opened the document from
 * their email never opened our page first. So they type ONE thing, the email they
 * signed with, and go straight to connect / upload.
 *
 * What stands behind handing over the link: that email signed a document of ours
 * in the last 2 hours, by GoHighLevel's own record — read live when ours has not
 * caught up (its notice takes up to a minute or so). Nobody else gets one, "not
 * found" is the same answer for every reason, and the limiter fails closed.
 */
async function statementsLink(deps: PageDeps, body: Row, ip: string, now: Date): Promise<Reply> {
  const { db } = deps;
  const email = str(body.email).toLowerCase();
  if (!isEmail(email) || email.length > 200) return refuse("invalid", "Please enter the email address you signed with.");
  const rate = await rateCheck(db, "application-page:statementsLink", { ip, email });
  if (!rate.ok) return rate.reply;

  const down = "We couldn't check that just now. Please try again in a moment, or call us.";
  const since = new Date(now.getTime() - SIGNED_WITHIN_MS).toISOString();
  type Signed = { customer_id: string; document_id: string };
  const newest = async (): Promise<{ row: Signed | null; error: string | null }> => {
    const byEmail = await db.from("ghl_doc_completions").select("customer_id, document_id, signed_at")
      .eq("recipient_email", email).gte("signed_at", since).not("customer_id", "is", null).order("signed_at", { ascending: false }).limit(1);
    if (byEmail.error) return { row: null, error: byEmail.error.message };
    const hit = ((byEmail.data ?? []) as Row[])[0];
    if (hit) return { row: hit as Signed, error: null };
    // Some records carry no signer address: go through the merchant instead.
    const who = await db.from("customers").select("id").eq("email", email).limit(5);
    if (who.error) return { row: null, error: who.error.message };
    const ids = ((who.data ?? []) as Row[]).map((c) => c.id as string);
    if (!ids.length) return { row: null, error: null };
    const byCustomer = await db.from("ghl_doc_completions").select("customer_id, document_id, signed_at")
      .in("customer_id", ids).gte("signed_at", since).order("signed_at", { ascending: false }).limit(1);
    if (byCustomer.error) return { row: null, error: byCustomer.error.message };
    return { row: (((byCustomer.data ?? []) as Row[])[0] as Signed | undefined) ?? null, error: null };
  };

  let found = await newest();
  if (found.error) {
    console.error("[application-page] statementsLink: signatures unreadable:", found.error);
    return refuse("unavailable", down, {}, 503);
  }
  if (!found.row) {
    // Signed seconds ago: one read of GoHighLevel's newest signed documents.
    try {
      const sig = deps.signatures ?? REAL_SIGNATURES;
      const crawl = await sig.crawl(await (deps.getCfg ?? getGhlConfig)(db), { maxPages: 1 });
      if (crawl.error) {
        console.warn("[application-page] statementsLink: GoHighLevel unreadable:", crawl.error);
        return refuse("unavailable", down, {}, 503);
      }
      const mine = flattenCompletions(crawl.docs).filter((c) => c.recipientEmail === email && Date.parse(c.signedAt ?? "") >= now.getTime() - SIGNED_WITHIN_MS);
      if (mine.length) {
        const rec = await sig.record(db, mine, { via: "application-page:statementsLink" });
        if (rec.error) console.error("[application-page] statementsLink: signature not recorded:", rec.error);
        found = await newest();
      }
    } catch (e) {
      console.error("[application-page] statementsLink failed:", e instanceof Error ? e.message : String(e));
      return refuse("unavailable", down, {}, 503);
    }
  }
  if (!found.row) {
    return refuse("not_found", "We couldn't find a document signed with that email just now. Check the spelling, or open the link in the email we sent you after you signed.");
  }

  const { data: link } = await db.from("application_links").select("deal_id").eq("document_id", found.row.document_id).limit(1).maybeSingle();
  let dealId = (link?.deal_id as string | null) ?? null;
  if (!dealId) {
    // Sent by staff, so no application link names the deal: keep to the link they already hold.
    const { data: live } = await db.from("merchant_bank_link_tokens").select("deal_id, expires_at")
      .eq("customer_id", found.row.customer_id).gt("expires_at", now.toISOString()).order("expires_at", { ascending: false }).limit(1);
    dealId = (((live ?? []) as Row[])[0]?.deal_id as string | null | undefined) ?? null;
  }
  const bank = await (deps.ensureLink ?? ensureBankLink)(db, { customerId: found.row.customer_id, dealId });
  if (!bank.ok || !bank.url) {
    console.error("[application-page] statementsLink: no link:", bank.error);
    return refuse("unavailable", down, {}, 503);
  }
  return reply({ ok: true, statementsUrl: bank.url });
}

async function start(deps: PageDeps, body: Row, ip: string, now: Date): Promise<Reply> {
  const { db } = deps;
  // Honeypot: a field no person sees. Filled in = a script. Answer as if it worked, create nothing.
  if (str(body.company_url) !== "") return reply({ ok: true, url: null });

  const invalid: string[] = [];
  const product = ALL_PRODUCTS.includes(body.product as UProduct) ? body.product as UProduct : null;
  if (!product) invalid.push("product");
  const numberIn = (v: unknown, min: number, max: number, whole = false): number | null => {
    if (typeof v !== "number" && typeof v !== "string") return null;
    const n = Number(String(v).replace(/[$,\s]/g, ""));
    return Number.isFinite(n) && n >= min && n <= max && (!whole || Number.isInteger(n)) ? n : null;
  };
  const amount = numberIn(body.amount_requested, 1_000, 25_000_000);
  if (amount === null) invalid.push("amount_requested");
  const revenue = numberIn(body.monthly_revenue, 0, 100_000_000);
  if (revenue === null) invalid.push("monthly_revenue");
  // Optional (owner, 2026-12-29: the public form asks six questions). Left out or
  // blank, the column stays null — never 0, which would read as "not open yet" —
  // and the staff Qualify step still asks for it. Given, it is checked as before.
  const hasMonths = body.time_in_business_months !== undefined && body.time_in_business_months !== null && str(body.time_in_business_months) !== "";
  const months = hasMonths ? numberIn(body.time_in_business_months, 0, 2_400, true) : null;
  if (hasMonths && months === null) invalid.push("time_in_business_months");
  const hasScore = body.credit_score_self_reported !== undefined && body.credit_score_self_reported !== null && str(body.credit_score_self_reported) !== "";
  const score = hasScore ? numberIn(body.credit_score_self_reported, 300, 850, true) : null;
  if (hasScore && score === null) invalid.push("credit_score_self_reported");
  const name = (v: unknown) => { const s = str(v); return s.length >= 1 && s.length <= 120 && !/[<>]/.test(s) ? s : null; };
  const business = name(body.business_legal_name); if (!business) invalid.push("business_legal_name");
  const first = name(body.owner_first_name); if (!first) invalid.push("owner_first_name");
  const last = name(body.owner_last_name); if (!last) invalid.push("owner_last_name");
  const phone10 = digits(body.owner_phone).replace(/^1(?=\d{10}$)/, "");
  if (phone10.length !== 10) invalid.push("owner_phone");
  const email = str(body.owner_email).toLowerCase();
  if (!isEmail(email) || email.length > 200) invalid.push("owner_email");
  if (body.consent !== true) invalid.push("consent");
  const campaign = str(body.campaign).slice(0, 120) || null;
  // A partner page (1 West, Giggle): the visitor continues on the partner's site.
  const ho = parseHandoff(body.handoff);
  if (!ho.ok) invalid.push("handoff");
  const handoff = ho.ok ? ho.handoff : null;
  if (invalid.length) return refuse("invalid", "Please check the highlighted answers and try again.", { invalid });

  // Hard limit, checked before any write: 5 per address / 10 min, 3 per email or phone / hour. Fail closed.
  const rate = await rateCheck(db, "application-page:start", { ip, email, phone: phone10 });
  if (!rate.ok) return rate.reply;

  const stored = STORED_PRODUCT_VALUE[product!];

  // Customer — the same dedupe mca-intake uses (by email).
  const { data: existing, error: exErr } = await db.from("customers").select("id, do_not_contact").eq("email", email).maybeSingle();
  if (exErr) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);
  let customerId: string;
  if (existing) {
    if (existing.do_not_contact === true) return reply({ ok: true, url: null, existing: true });
    customerId = existing.id as string;
  } else {
    const { data: c, error } = await db.from("customers").insert({
      first_name: first, last_name: last, email, phone: str(body.owner_phone), business_name: business, status: "lead", source: "other",
    }).select("id").single();
    if (error || !c) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);
    customerId = c.id as string;
  }

  // Deal — reuse the merchant's open deal rather than making a second one (and a second opportunity).
  const { data: openDeals, error: odErr } = await db.from("deals")
    .select("id, ghl_contact_id").eq("customer_id", customerId).neq("deal_type", "vcf")
    .not("status", "in", "(funded,declined,dead,nurture)")
    .order("created_at", { ascending: false }).limit(1);
  if (odErr) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);
  const openDeal = ((openDeals ?? []) as Row[])[0] ?? null;
  let dealId: string;
  let dealGhlContactId: string | null = null;
  if (openDeal) {
    dealId = openDeal.id as string;
    dealGhlContactId = (openDeal.ghl_contact_id as string | null) ?? null;
    // A link straight into an application that ALREADY EXISTS would show its
    // answers to anyone who knows the merchant's email address. Never hand one out.
    const { data: prior, error: pErr } = await db.from("mca_applications").select("id").eq("deal_id", dealId).maybeSingle();
    if (pErr) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);
    if (prior) {
      const { error } = await db.from("activity_log").insert({
        entity_type: "deal", entity_id: dealId, interaction_type: "note", subject: "application:restart-requested",
        content: `Someone started a new application on the website with this merchant's email (${PRODUCT_LABELS[product!]}, ` +
          `$${amount!.toLocaleString("en-US")} requested${campaign ? `, campaign ${campaign}` : ""}). An application already exists on this deal, ` +
          `so no link was handed out. Send them their application link if it is them.`,
      });
      if (error) console.warn("[application-page] restart note failed:", error.message);
      return reply({ ok: true, url: null, existing: true });
    }
  } else {
    // Campaign attribution: the form's one campaign field is "<code or utm_campaign> | utm src/med/content"
    // (composeCampaign). Its head is tried as a tag (attribution_tag / dial_tag / code, and the cmp- tag
    // startTags puts on the contact) and as a utm_campaign. Raw utm_campaign / utm_source fields win when a
    // caller sends them. Analytics only: an unresolved or failed lookup creates the deal unattributed.
    const parsed = parseStartCampaign(campaign);
    const head = parsed.campaign;
    const attr = await resolveCampaignId(db, {
      tags: head ? [head, `cmp-${head}`] : [],
      utmCampaign: str(body.utm_campaign) || head,
      utmSource: str(body.utm_source) || parsed.utmSource,
    });
    if (attr.error) console.warn("[application-page] resolve_campaign_id failed — deal created unattributed:", attr.error);
    const { data: d, error } = await db.from("deals").insert({
      customer_id: customerId, deal_type: DEAL_TYPE[product!], status: "new",
      // Where mca-intake records them: lead_source, with the campaign in lead_source_detail.
      lead_source: "mca_web", lead_source_detail: campaign,
      amount_requested: amount, products_interested: [stored],
      ...(attr.id ? { campaign_id: attr.id } : {}),
    }).select("id").single();
    if (error || !d) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);
    dealId = d.id as string;
  }

  const { data: app, error: appErr } = await db.from("mca_applications").insert({
    deal_id: dealId, customer_id: customerId,
    product_requested: stored, product_confirmed_at: now.toISOString(), // the merchant chose it
    amount_requested: amount, monthly_revenue: revenue, time_in_business_months: months,
    ...(score !== null ? { credit_score_self_reported: score } : {}),
    business_legal_name: business, owner_first_name: first, owner_last_name: last,
    owner_phone: str(body.owner_phone), owner_email: email,
  }).select("id").single();
  if (appErr || !app) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);

  const { data: link, error: linkErr } = await db.from("application_links").insert({
    application_id: app.id, deal_id: dealId, customer_id: customerId, created_by: null,
    expires_at: new Date(now.getTime() + LINK_TTL_DAYS * 86_400_000).toISOString(),
    ...(handoff ? { handoff } : {}),
  }).select("id").single();
  if (linkErr || !link) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);

  const url = await linkUrl(deps.secret!, String(link.id));

  // ── The GoHighLevel record, then the link email. ──
  // Best-effort the way mca-intake is: the visitor is already holding their link,
  // so nothing below can turn this into an error page. What does NOT happen is
  // written on the deal's timeline, not just to a log nobody reads.
  //
  // The contact is found through the merchant's CONTACT SET, never made blind: a
  // merchant we already know is addressed at the contact they are known by, and
  // if that set cannot be read no contact is created at all (a second contact for
  // one merchant is how sends and reads came to disagree — merchantIdentity.ts).
  let emailed = false;
  try {
    const cfg = await (deps.getCfg ?? getGhlConfig)(db);
    const profile = { firstName: first, lastName: last, phone: str(body.owner_phone), companyName: business, source: "MCA Web" };
    let contactId = dealGhlContactId;
    if (!contactId) {
      let known: string | null = null;
      if (existing) {
        const identity = await loadMerchantIdentity(db, { customerId });
        if (!identity.readable) throw new Error(`this merchant's GoHighLevel contacts could not be read (${identity.unreadableReason ?? "unknown reason"}), so no contact was looked up or created`);
        known = identity.primaryContactId ?? identity.contactIds[0] ?? null;
      }
      if (known) {
        const pre = await ensureContactEmail(cfg, known, email, profile);
        if (!pre.contactId) throw new Error(`GoHighLevel has no contact that can receive ${email}. GoHighLevel said: “${pre.error ?? "no reason given"}”`);
        contactId = pre.contactId;
      } else {
        // GoHighLevel matches on the email address, so this finds the contact when one exists.
        // NO tags here: /contacts/upsert replaces the whole tag array.
        const cr = await upsertContact(cfg, { ...profile, email });
        contactId = cr.data?.contact?.id ?? null;
        if (!contactId) throw new Error(`GoHighLevel did not return a contact (HTTP ${cr.status}). GoHighLevel said: “${cr.error ?? "nothing"}”`);
      }
      const rec = await recordMerchantContacts(db, customerId, [known, contactId]);
      if (rec.error) console.error("[application-page] start: contact not added to the merchant's set:", rec.error);
      // The merchant's main contact is set only when they have none — never replaced.
      const c1 = await db.from("customers").update({ ghl_contact_id: contactId }).eq("id", customerId).is("ghl_contact_id", null);
      if (c1.error) console.error("[application-page] start: customer contact id not saved:", c1.error.message);
      const d1 = await db.from("deals").update({ ghl_contact_id: contactId }).eq("id", dealId);
      if (d1.error) console.error("[application-page] start: deal contact id not saved:", d1.error.message);
      if (!openDeal) {
        const pl = await listPipelines(cfg);
        const mca = pl.data?.pipelines?.find((p) => p.id === MCA_PIPELINE_ID);
        const stage = mca?.stages.find((s) => s.name.toLowerCase() === "new lead") ?? mca?.stages[0];
        if (!mca || !stage) throw new Error(`the contact was made, but the MCA pipeline's New Lead stage could not be read (HTTP ${pl.status}), so no opportunity was created`);
        const opp = await createOpportunity(cfg, { pipelineId: mca.id, pipelineStageId: stage.id, contactId, name: business! });
        const oppId = opp.data?.opportunity?.id;
        if (!oppId) throw new Error(`the contact was made, but GoHighLevel did not create the opportunity (HTTP ${opp.status}). GoHighLevel said: “${opp.error ?? "nothing"}”`);
        const o1 = await db.from("deals").update({ ghl_opportunity_id: oppId }).eq("id", dealId);
        if (o1.error) console.error("[application-page] start: opportunity id not saved:", o1.error.message);
      }
    }
    // Where it came from. Added (never through upsert), and both tags are new to
    // the location — nothing is triggered by either (see applicationAutoEmails.ts).
    const tg = await addContactTags(cfg, contactId, startTags(campaign));
    if (!tg.ok) console.error("[application-page] start: tags not added:", tg.status, tg.error);

    const mail = await sendStartLinkEmail({ db, cfg, now }, {
      customerId, dealId, linkId: String(link.id), url, contactId, email,
      firstName: first, lastName: last, businessName: business, phone: str(body.owner_phone), handoff,
    });
    emailed = mail.emailed;
    if (!mail.emailed) console.log("[application-page] start: link email not sent:", mail.why);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error("[application-page] start: GoHighLevel step failed:", why);
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: dealId, interaction_type: "note",
      subject: "Website application started — GoHighLevel record NOT made",
      content: `The merchant started an application on the website and has their link, but the GoHighLevel step did not finish: ${why}. ` +
        `No application-link email was sent by this step.`,
    });
    if (error) console.error("[application-page] start: failure note not written:", error.message);
  }

  return reply({ ok: true, url, emailed });
}
