// applicationPage — the merchant's side of the one application link. Public: the
// caller has no login, only a link (or, for `start`, nothing at all).
//
//   load    what the page may show, and the questions still open. Sends nothing.
//   save    the merchant's answers to those questions.
//   finish  hand off to signing: push the fields to GoHighLevel, send the document.
//   start   no token — a new merchant starting from the website.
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
// See applicationLink.ts for the token, the HTTP status convention, and why this
// is in _shared.

import {
  addContactTags, createOpportunity, ensureContactEmail, getGhlConfig, ghlFetch, lastEmailFailure, listPipelines,
  updateContactCustomFields, upsertContact,
} from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { recordMerchantContacts } from "./merchantIdentity.ts";
import { dndRefusal } from "./merchantDnd.ts";
import { requireBankLinkOnContact } from "./bankLink.ts";
import {
  buildFields, dropNaOverRealValues, enrollWithRetry, laneForProduct, LANE_TEMPLATE, ALL_DOC_WORKFLOW_IDS,
  PARTIAL_TAG, PREFILL_TAG, REQUIRED_FOR_PREFILL, verifyDocumentSent, type DocLane,
} from "./application-fields.ts";
import { DOC_SEND_USER_ID, fieldsHash, findLiveCopy, recordMint, recordResend, resendExistingDocument } from "./applicationDocs.ts";
import { publicApplicationView } from "./universalAppPublic.ts";
import {
  ALL_PRODUCTS, DISCLOSURE_ACK_KEY, fieldsFor, isAnswered, PRODUCT_LABELS, ssnStatus, STORED_PRODUCT_VALUE,
} from "./universalApp/definition.ts";
import type { FieldDef, UProduct } from "./universalApp/types.ts";
import {
  answersForRow, gatesFor, LINK_TTL_DAYS, linkState, linkUrl, NOT_CONFIGURED_MESSAGE, publicGap, publicGapsFor,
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

export interface PageDeps {
  db: Db;
  secret: string | null | undefined;
  now?: () => Date;
  getCfg?: (db: Db) => Promise<GhlConfig>;
  engine?: Partial<FinishEngine>;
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
const SLICE_SECONDS: Record<string, number> = { load: 60, save: 20, finish: 0 };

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

function tokenRate(db: Db, action: "load" | "save" | "finish", linkId: string, ip: string, now: Date): Promise<RateVerdict> {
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
// link holder must not be able to redirect it), bank details (collected at funding).
const CORRECTABLE = new Set(["business_legal_name", "owner_first_name", "owner_last_name", "business_dba"]);

export function writableFields(product: UProduct): Map<string, FieldDef> {
  const out = new Map<string, FieldDef>();
  for (const f of fieldsFor(product)) {
    if (!f.storage) continue;
    const signLine = f.requiredAt === "sign" && f.key !== DISCLOSURE_ACK_KEY;
    if (signLine || CORRECTABLE.has(f.key) || f.key.startsWith("owner2_")) out.set(f.key, f);
  }
  return out;
}

const MASK_CHARS = /[•*]/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type Normalised = { ok: true; value: string | number | boolean } | { ok: false; skip: "blank" | "masked" | "kept" } | { ok: false; why: string };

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
  return out;
}

// ── The document copy of the row ─────────────────────────────────────────────
/**
 * The row as the DOCUMENT gets it. Two stand-ins, applied to this copy only — our
 * own record is not touched (no XXXX written, no home address copied from the
 * business):
 *   · bank name / routing / account not on file → "Provided before funding", so the
 *     current templates print a true line instead of a raw {{tag}};
 *   · an SSN held as the last four → "XXX-XX-1234", so four bare digits are not
 *     printed as if they were the number.
 */
export function rowForDocument(row: Row): Row {
  const r: Row = { ...row };
  for (const k of ["bank_name", "bank_routing_number", "bank_account_number"]) {
    if (!isAnswered(k, r[k])) r[k] = BANK_STAND_IN;
  }
  if (ssnStatus(r.owner_ssn) === "last4") r.owner_ssn = `XXX-XX-${digits(r.owner_ssn).slice(-4)}`;
  return r;
}

/** The exact GoHighLevel field set for this application on this paper, and its fingerprint. */
export async function documentFieldsFor(row: Row, lane: DocLane): Promise<{ fields: Array<{ id: string; value: string | number }>; hash: string }> {
  const fields = buildFields(rowForDocument(row), lane);
  return { fields, hash: await fieldsHash(fields as Array<{ id: string; value: unknown }>, { mode: "prefill", lane }) };
}

type TemplateChoice = { templateId: string; name?: string; userId?: string };
/** platform_settings.application_templates → the template for this paper, or null when none is configured. */
export function configuredTemplate(value: unknown, lane: DocLane): TemplateChoice | null {
  const v = typeof value === "string" ? (() => { try { return JSON.parse(value); } catch { return null; } })() : value;
  const entry = v && typeof v === "object" ? (v as Row)[lane] : null;
  if (!entry || typeof entry !== "object") return null;
  const id = str((entry as Row).templateId);
  if (!id) return null;
  return { templateId: id, ...(str((entry as Row).name) ? { name: str((entry as Row).name) } : {}), ...(str((entry as Row).userId) ? { userId: str((entry as Row).userId) } : {}) };
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const signingUrl = (referenceId: unknown) => (typeof referenceId === "string" && referenceId ? `https://link.vibereach.io/documents/v1/${referenceId}?locale=en-US` : null);

// ── The handler ──────────────────────────────────────────────────────────────
export async function handleApplicationPage(deps: PageDeps, req: { body: unknown; ip: string }): Promise<Reply> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Row;
  const action = str(body.action);
  if (!["load", "save", "finish", "start"].includes(action)) return reply({ ok: false, reason: "bad_request", message: "Unknown action." }, 400);

  // Without the secret no link can be checked or made. Refuse everything.
  if (!deps.secret) {
    console.error("[application-page] APPLICATION_LINK_SECRET is not set — refusing");
    return refuse("not_configured", action === "start" ? "We can't start an application online right now. Please call us." : "This link can't be opened right now. Please call us.",
      { detail: NOT_CONFIGURED_MESSAGE }, 503);
  }

  if (action === "start") return await start(deps, body, req.ip, now);

  // 1. signature
  const linkId = await verifyToken(deps.secret, body.token);
  if (!linkId) return refuse("invalid_link", "This link is not valid. Please use the link from your email, or call us.", { state: "invalid" });
  // 2. rate limit (fail closed)
  const rate = await tokenRate(db, action as "load" | "save" | "finish", linkId, req.ip, now);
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

  if (state === "completed") {
    if (action === "load") return reply({ ok: true, ...head, view: null, gaps: [], needsFullSsn: false, completedAt: link.completed_at });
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
      ok: true, ...head,
      view: publicApplicationView(row),
      gaps: publicGapsFor(answers, product),
      needsFullSsn: ssnStatus(row.owner_ssn) !== "full",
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
      needsFullSsn: ssnStatus(current.owner_ssn) !== "full",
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
  const signMissing = gates.find((g) => g.stage === "sign")!.missingFields;
  const earlier = gates.filter((g) => g.stage === "qualify" || g.stage === "send").flatMap((g) => g.missingFields);
  if (signMissing.length || earlier.length) {
    return refuse("incomplete",
      signMissing.length ? "A few answers are still needed before you can sign." : `Part of your application has to be completed by us first. ${call}`,
      { gaps: signMissing.map(publicGap), staffMissing: earlier.map((f) => f.label) });
  }

  const { data: deal } = link.deal_id
    ? await db.from("deals").select("id, customer_id, ghl_contact_id").eq("id", link.deal_id).maybeSingle()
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

  // Which template: the configured one when there is one. An unreadable setting is
  // not an absent setting — refuse rather than quietly fall back to another document.
  const { data: setting, error: sErr } = await db.from("platform_settings").select("value").eq("key", "application_templates").maybeSingle();
  if (sErr) return refuse("unavailable", "We can't prepare your document right now. Please try again in a few minutes.", {}, 503);
  const template = configuredTemplate(setting?.value, lane);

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

  if (template) {
    // ── A: the configured template, sent directly (the request-blank-application pattern). ──
    templateName = template.name ?? `template ${template.templateId}`;
    let reusedCopy = false;
    if (template.name) {
      const found = await engine.findLiveCopy(cfg, db, { customerId: customer.id as string, templateRe: new RegExp(`^\\s*${escapeRe(template.name)}`, "i"), recipientName });
      if (found.copy && found.copy.fieldsHash === hash) {
        const rs = await engine.resendExistingDocument(cfg, { documentId: found.copy.documentId, name: found.copy.name }, "link");
        if (rs.ok) {
          await engine.recordResend(db, found.copy.documentId);
          documentId = found.copy.documentId; signUrl = rs.signingUrl ?? found.copy.signingUrl; how = "resent_existing"; reusedCopy = true;
        }
      }
    }
    if (!reusedCopy) {
      const sent = await ghlFetch<{ links?: Row[] }>(cfg, "POST", "/proposals/templates/send", {
        locationId: cfg.locationId, templateId: template.templateId, contactId, userId: template.userId ?? DOC_SEND_USER_ID,
      });
      if (!sent.ok) return await release(refuse("unavailable", later));
      const l = (sent.data?.links ?? [])[0] ?? {};
      documentId = str(l.documentId) || str(l._id) || null;
      signUrl = signingUrl(l.referenceId);
      if (documentId) {
        const rm = await engine.recordMint(db, {
          documentId, customerId: customer.id as string, dealId: (deal?.id as string | null) ?? null, contactId,
          templateName, mode: "prefill", lane, fieldsHash: hash, mintedBy: null, via: "application-page", recipientEmail: email, createdAt: null,
        });
        if (rm.error) console.warn("[application-page] mint bookkeeping failed:", rm.error);
      } else {
        console.warn("[application-page] template send returned no document id — this copy is not indexed");
      }
    }
    // A direct template send hands back the signing link. Whether GoHighLevel ALSO
    // emails the document is not something this path has confirmed, so it does not say so.
    emailed = false;
  } else {
    // ── B: the proven pre-filled engine (MCA V2 / Loan V1): reuse a live copy, else enrol + read back. ──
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

  if (!signUrl && !emailed) {
    // A document exists but we can neither show it nor say it was emailed. Do not
    // release the link (that would mint another); say what is true.
    console.error("[application-page] document created with no signing link and no email:", documentId);
  }

  // Stamp what happened. The link is already claimed; these record the rest.
  const stamp = now.toISOString();
  {
    const { error } = await db.from("application_links").update({ completed_at: stamp, document_id: documentId }).eq("id", linkId);
    if (error) console.error("[application-page] link completion stamp failed:", error.message);
  }
  {
    const { error } = await db.from("mca_applications").update({ merchant_completed_at: stamp }).eq("id", row.id);
    if (error) console.error("[application-page] merchant_completed_at stamp failed:", error.message);
  }
  if (deal?.id) {
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: deal.id, interaction_type: "note", subject: "application:completed-by-merchant",
      content: `The merchant completed the application through their link and initialled the broker disclosure. ` +
        `${how === "resent_existing" ? "Their existing" : "A"} ${lane === "loan" ? "loan" : "advance"} application document ("${templateName}") ` +
        `${how === "resent_existing" ? "was re-delivered (no new document)" : "was sent for signature"}` +
        `${verification === "unconfirmed" ? " — NOT YET CONFIRMED in GoHighLevel within 15s; check Documents & Contracts" : ""}.` +
        `${documentId ? ` [document ${documentId}]` : ""}`,
    });
    if (error) console.warn("[application-page] activity log failed:", error.message);
  }

  return reply({ ok: true, signingUrl: signUrl, emailed, paper: lane, delivery: how, verification });
}

// ── start: a new merchant, from the website ──────────────────────────────────
const DEAL_TYPE: Record<UProduct, string> = {
  advance: "mca", term_loan: "term_loan", line_of_credit: "line_of_credit", equipment: "equipment_financing", sba: "sba",
};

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
  const months = numberIn(body.time_in_business_months, 0, 2_400, true);
  if (months === null) invalid.push("time_in_business_months");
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
    const { data: d, error } = await db.from("deals").insert({
      customer_id: customerId, deal_type: DEAL_TYPE[product!], status: "new",
      // Where mca-intake records them: lead_source, with the campaign in lead_source_detail.
      lead_source: "mca_web", lead_source_detail: campaign,
      amount_requested: amount, products_interested: [stored],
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
  }).select("id").single();
  if (linkErr || !link) return refuse("unavailable", "We couldn't start your application just now. Please try again in a few minutes.", {}, 503);

  // GoHighLevel contact + New Lead opportunity — mca-intake's step, best-effort the
  // same way: a failure is logged and the deal keeps ghl_contact_id NULL for the
  // reconcile job. The merchant still goes straight into the application.
  if (!dealGhlContactId) {
    try {
      const cfg = await (deps.getCfg ?? getGhlConfig)(db);
      const cr = await upsertContact(cfg, { firstName: first, lastName: last, email, phone: str(body.owner_phone), companyName: business, source: "MCA Web" });
      const contactId = cr.data?.contact?.id;
      if (!contactId) {
        console.error("[application-page] start: GoHighLevel contact not created", cr.error);
      } else {
        const c1 = await db.from("customers").update({ ghl_contact_id: contactId }).eq("id", customerId);
        if (c1.error) console.error("[application-page] start: customer contact id not saved:", c1.error.message);
        const d1 = await db.from("deals").update({ ghl_contact_id: contactId }).eq("id", dealId);
        if (d1.error) console.error("[application-page] start: deal contact id not saved:", d1.error.message);
        if (!openDeal) {
          const pl = await listPipelines(cfg);
          const mca = pl.data?.pipelines?.find((p) => p.id === MCA_PIPELINE_ID);
          const stage = mca?.stages.find((s) => s.name.toLowerCase() === "new lead") ?? mca?.stages[0];
          if (mca && stage) {
            const opp = await createOpportunity(cfg, { pipelineId: mca.id, pipelineStageId: stage.id, contactId, name: business! });
            const oppId = opp.data?.opportunity?.id;
            if (oppId) {
              const o1 = await db.from("deals").update({ ghl_opportunity_id: oppId }).eq("id", dealId);
              if (o1.error) console.error("[application-page] start: opportunity id not saved:", o1.error.message);
            }
          }
        }
      }
    } catch (e) {
      console.error("[application-page] start: GoHighLevel sync failed", e instanceof Error ? e.message : String(e));
    }
  }

  return reply({ ok: true, url: await linkUrl(deps.secret!, String(link.id)) });
}
