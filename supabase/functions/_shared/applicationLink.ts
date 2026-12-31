// applicationLink — the ONE application link: its token, its state, and the staff
// side of it (send / status / revoke / saveOwner2). The merchant side is ./applicationPage.ts.
//
// WHY THIS LIVES IN _shared AND NOT IN THE FUNCTION FOLDER
// Both edge functions call Deno.serve at module scope, so importing them from a
// test starts a server. Everything here takes its database, clock, secret and
// collaborators as arguments, so a stub can drive it and every refusal can be made
// to go red on demand (applicationLink.test.ts, applicationPage.test.ts).
//
// THE LINK
//   https://my.mfunding.net/application/<link id>.<sig>
//   sig = base64url( HMAC-SHA256( APPLICATION_LINK_SECRET, link id ) )
// The id alone is not a credential: a row id leaks through logs, screenshots and
// staff screens. The signature is what proves the holder was handed the link. The
// secret is read from the environment by the function entry points and passed in;
// it is never logged, never returned, and a missing secret refuses everything.
//
// HTTP STATUS CONVENTION (both functions)
//   A refusal the caller is meant to READ comes back as HTTP 200 with
//   { ok:false, reason, message } — supabase-js turns any non-2xx into a generic
//   "Edge Function returned a non-2xx status code" and the reason is lost.
//   Non-200 is reserved for: 400 malformed request, 401/403 staff auth,
//   429 rate limited, 503 the function cannot run safely (no secret, limiter down).
//
// Compliance: an advance is a purchase of future receivables, never a "loan". The
// email this module writes is product-neutral ("funding", "application") for every
// product, so it cannot put lending words on an advance.

import {
  addContactTags, ensureContactEmail, getEmailRecord, getGhlConfig, ghlErrorMessage, ghlFetch,
  sendEmailToContact, sendMarker,
} from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { renderMerchantEmail } from "./merchantEmail.ts";
import { recordMerchantContacts } from "./merchantIdentity.ts";
import { dndRefusal } from "./merchantDnd.ts";
import { statementsRequestStatus } from "./applicationAutoEmails.ts";
import { PORTAL_BASE } from "./bankLink.ts";
import { laneForProduct, type DocLane } from "./application-fields.ts";
import { applicationAnswers, publicApplicationView } from "./universalAppPublic.ts";
import { FIELDS, merchantGapLine, merchantGapsFor, STORED_PRODUCT_VALUE } from "./universalApp/definition.ts";
import { normaliseAnswer } from "./applicationAnswers.ts";
import { fundersFor } from "./universalApp/sheets.ts";
import { stageStatus } from "./universalApp/stages.ts";
import type { Answers, FieldDef, StageStatus, UProduct } from "./universalApp/types.ts";

// The Supabase client, loosely typed: the real one and the test stub both satisfy it.
// deno-lint-ignore no-explicit-any
export type Db = any;
export type Row = Record<string, unknown>;
export type Reply = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

export const LINK_TTL_DAYS = 14;
export const LINK_PATH = "/application/";
export const NOT_CONFIGURED_MESSAGE =
  "APPLICATION_LINK_SECRET is not set for this function, so application links cannot be made or checked. Nothing was sent.";

export const reply = (body: Record<string, unknown>, status = 200, headers?: Record<string, string>): Reply =>
  ({ status, body, ...(headers ? { headers } : {}) });
export const refuse = (reason: string, message: string, extra: Record<string, unknown> = {}, status = 200): Reply =>
  reply({ ok: false, reason, message, error: message, ...extra }, status);

// ── Token ────────────────────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIG_BYTES = 32; // HMAC-SHA256

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

/** The `<link id>.<sig>` token for a link row. */
export async function tokenFor(secret: string, linkId: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(linkId.toLowerCase()));
  return `${linkId.toLowerCase()}.${b64url(new Uint8Array(sig))}`;
}

export async function linkUrl(secret: string, linkId: string): Promise<string> {
  return `${PORTAL_BASE}${LINK_PATH}${await tokenFor(secret, linkId)}`;
}

/**
 * The link id a token proves, or null. The comparison is crypto.subtle.verify —
 * constant time by construction — and it runs BEFORE any database read, so a
 * guessed or tampered token costs nothing and learns nothing.
 */
export async function verifyToken(secret: string | null | undefined, token: unknown): Promise<string | null> {
  if (!secret || typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [id, sigText] = parts;
  if (!UUID_RE.test(id)) return null;
  const sig = fromB64url(sigText);
  if (!sig || sig.length !== SIG_BYTES) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sig, new TextEncoder().encode(id.toLowerCase()));
  return ok ? id.toLowerCase() : null;
}

// ── Link state ───────────────────────────────────────────────────────────────
export type LinkState = "none" | "open" | "completed" | "expired" | "revoked";

/** Revoked beats completed beats expired: a link staff pulled is pulled, whatever else happened to it. */
export function linkState(link: Row | null | undefined, now: Date): LinkState {
  if (!link) return "none";
  if (link.revoked_at) return "revoked";
  if (link.completed_at) return "completed";
  const exp = Date.parse(String(link.expires_at ?? ""));
  if (!Number.isFinite(exp) || exp <= now.getTime()) return "expired";
  return "open";
}

// ── Reading an application the way the rules library reads it ────────────────
const UPRODUCT_BY_STORED: Record<string, UProduct> = Object.fromEntries(
  (Object.entries(STORED_PRODUCT_VALUE) as Array<[UProduct, string]>).map(([u, stored]) => [stored, u]),
);

/** Our product id for a stored product_requested value. null = a product the universal application does not cover. */
export function uproductOf(row: Row | null | undefined): UProduct | null {
  const stored = typeof row?.product_requested === "string" ? row.product_requested.trim() : "";
  return UPRODUCT_BY_STORED[stored] ?? null;
}

/** SERVER-ONLY. Every answer on the row, sensitive values included. Never return it from a function. */
export function answersForRow(row: Row): Answers {
  return applicationAnswers(row);
}

/** What the merchant's page is told about a question it must ask. */
export type PublicGap = { key: string; label: string; input: string; options?: string[]; choices?: { yes: string; no: string }; help?: string };

// FieldDef.help is written for staff ("same choices as today's application", "the
// quick-application placeholder") and must not reach a merchant. These are the
// few lines a merchant actually needs.
const MERCHANT_HELP: Record<string, string> = {
  ein: "Your nine-digit federal tax ID.",
  owner_ownership_pct: "The share of the business you own, as a percentage.",
  business_start_date: "The date the business started operating.",
};

export function publicGap(f: FieldDef): PublicGap {
  return {
    key: f.key, label: f.label, input: f.input,
    ...(f.options ? { options: f.options } : {}),
    ...(f.choices ? { choices: f.choices } : {}),
    ...(MERCHANT_HELP[f.key] ? { help: MERCHANT_HELP[f.key] } : {}),
  };
}
export function publicGapsFor(answers: Answers, product: UProduct): PublicGap[] {
  return merchantGapsFor(answers, product).map(publicGap);
}

/** The step gates for an application, run with what THIS function can see (answers only). */
export function gatesFor(answers: Answers, product: UProduct, now: Date): StageStatus[] {
  // docs = {} and productFitRun = false: only qualify / send / sign are meaningful
  // from here. Callers must not report submit or fund from this read.
  return stageStatus(answers, {}, product, fundersFor(product)[0] ?? "one_west", { productFitRun: false, now });
}

// ── The email that carries the link ──────────────────────────────────────────
// Product-neutral on purpose, for every product: "funding" and "application" are
// true of an advance and of a loan, so no lane can end up with the other's words.
// The footer sentence is the one already in use on the portal invite
// (merchantPortal.ts buildPortalEmail).
export const LINK_EMAIL_FOOTER =
  "You never pay us — our funding partners compensate us. Checking your options does not impact your credit; only a formal submission can.";

export function buildLinkEmail(opts: { firstName?: string | null; businessName?: string | null; url: string; gapCount: number }): {
  subject: string; text: string; html: string;
} {
  const first = (opts.firstName ?? "").trim();
  const business = (opts.businessName ?? "").trim();
  const greeting = first ? `Hi ${first},` : "Hi,";
  const n = opts.gapCount;
  const left = n === 0
    ? "Everything we talked about is already filled in — all that is left is to review it and sign."
    : `What we talked about is already filled in. There ${n === 1 ? "is 1 short question" : `are ${n} short questions`} left, then you review it and sign.`;
  const paragraphs = [
    `Here is your secure link to finish your funding application${business ? ` for ${business}` : ""}.`,
    left,
    "This link is personal to you — please do not forward it. It stays open for 14 days.",
  ];
  const subject = "Your funding application is ready to finish";
  return {
    subject,
    text: `${greeting}\n\n${paragraphs[0]}\n\n${opts.url}\n\n${paragraphs[1]}\n\n${paragraphs[2]}\n\n${LINK_EMAIL_FOOTER}\n\n— The Momentum Funding team`,
    html: renderMerchantEmail({ greeting, paragraphs, ctaLabel: "Open your application", ctaUrl: opts.url, footerNote: LINK_EMAIL_FOOTER }),
  };
}

// ── Staff handler: send / status / revoke ────────────────────────────────────
export interface LinkDeps {
  db: Db;
  /** APPLICATION_LINK_SECRET. Missing = every action refuses. */
  secret: string | null | undefined;
  now?: () => Date;
  getCfg?: (db: Db) => Promise<GhlConfig>;
  /**
   * A trusted server-side caller acting with no staff login — the setter's
   * one-press link (applicationCutover.ts), which has already checked its own
   * link token. Skips the staff check; the send is recorded with no staff id.
   * NEVER set from anything a request carries: application-link/index.ts does not
   * set it, so the HTTP function always requires a signed-in staff member.
   */
  system?: { label: string };
}

export const STAFF_ROLES = ["closer", "admin", "super_admin", "employee"];
const isEmail = (e: unknown): e is string => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

// A deal that has not reached Application Sent yet. Anything at or past it is left
// where it is: this function never moves a deal backward (20260926b backstop).
// Exported for ./applicationPage.ts: the merchant finishing the application is the
// other event that puts a deal at Application Sent, and it must use the same rungs.
export const BEFORE_APPLICATION_SENT = new Set(["new", "contacted", "qualifying"]);

type StaffCaller = { id: string | null; role: string };

async function authStaff(db: Db, authHeader: string | null, dealId: string): Promise<{ ok: true; caller: StaffCaller } | { ok: false; reply: Reply }> {
  const token = (authHeader ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return { ok: false, reply: reply({ ok: false, error: "Missing authorization" }, 401) };
  const { data: userData, error: userErr } = await db.auth.getUser(token);
  const user = userData?.user;
  if (userErr || !user) return { ok: false, reply: reply({ ok: false, error: "Invalid session" }, 401) };
  const { data: profile } = await db.from("profiles").select("role").eq("id", user.id).single();
  const role = profile?.role as string | undefined;
  if (!role || !STAFF_ROLES.includes(role)) return { ok: false, reply: reply({ ok: false, error: "Forbidden — staff only" }, 403) };
  if (role === "closer") {
    // Same rule as push-application-to-ghl: a processor works the whole board; any
    // other closer only their own deals.
    const { data: proc } = await db.rpc("is_processor", { uid: user.id });
    if (!proc) {
      const { data: owns } = await db.rpc("closer_owns_deal", { uid: user.id, d_id: dealId });
      if (!owns) return { ok: false, reply: reply({ ok: false, error: "Forbidden — this deal isn't assigned to you" }, 403) };
    }
  }
  return { ok: true, caller: { id: user.id as string, role } };
}

/** The deal's newest link that is neither revoked nor completed (an expired one counts: Send revives it). */
async function openLinkForDeal(db: Db, dealId: string): Promise<{ link: Row | null; error: string | null }> {
  const { data, error } = await db.from("application_links").select("*")
    .eq("deal_id", dealId).is("revoked_at", null).is("completed_at", null)
    .order("created_at", { ascending: false }).limit(1);
  if (error) return { link: null, error: error.message };
  return { link: ((data ?? []) as Row[])[0] ?? null, error: null };
}

export type Delivery = "confirmed" | "unconfirmed" | "unreadable" | "failed";
const DELIVERED = new Set(["delivered", "opened", "clicked"]);
const UNDELIVERED = new Set(["failed", "bounced", "rejected", "undelivered"]);

/**
 * Read the link email back from GoHighLevel. Our own sent_at is a stamp we wrote;
 * this is the system of record answering.
 *   confirmed   — GoHighLevel's email record says delivered / opened / clicked
 *   failed      — GoHighLevel's email record says it did not deliver (its words are in `detail`)
 *   unconfirmed — accepted but no delivery verdict yet, or we never stored a message id
 *   unreadable  — we could not read the record. This is NOT "not delivered".
 */
export async function readDelivery(cfg: GhlConfig, stored: unknown): Promise<{ delivery: Delivery; detail: string }> {
  const marker = str(stored);
  if (!marker) return { delivery: "unconfirmed", detail: "No GoHighLevel message id was stored for this send, so there is nothing to read back." };
  let recordId = "";
  if (marker.startsWith("emsg:")) recordId = marker.slice(5);
  else {
    const messageId = marker.startsWith("msg:") ? marker.slice(4) : marker;
    const m = await ghlFetch<Record<string, unknown>>(cfg, "GET", `/conversations/messages/${messageId}`);
    if (!m.ok) return { delivery: "unreadable", detail: `Could not read the message from GoHighLevel (HTTP ${m.status}).` };
    const msg = ((m.data as { message?: Row } | null)?.message ?? m.data ?? {}) as Row;
    const ids = (msg.meta as { email?: { messageIds?: string[] } } | undefined)?.email?.messageIds ?? [];
    if (!ids.length) return { delivery: "unconfirmed", detail: "GoHighLevel holds the message but has not attached an email record to it yet." };
    recordId = String(ids[ids.length - 1]);
  }
  const rec = await getEmailRecord(cfg, recordId);
  const em = rec.data?.emailMessage;
  if (!rec.ok || !em) return { delivery: "unreadable", detail: `Could not read the email record from GoHighLevel (HTTP ${rec.status}).` };
  const status = str(em.status).toLowerCase();
  if (DELIVERED.has(status)) return { delivery: "confirmed", detail: `GoHighLevel email record status: ${status}.` };
  if (UNDELIVERED.has(status)) {
    return { delivery: "failed", detail: `GoHighLevel email record status: ${status}${em.error ? ` — GoHighLevel's reason: “${em.error}”` : ""}.` };
  }
  return { delivery: "unconfirmed", detail: `GoHighLevel email record status: ${status || "none yet"}.` };
}

const stepSummary = (st: StageStatus) => ({
  stage: st.stage, ready: st.ready, missing: st.missingFields.map((f) => f.label), blockers: st.blockers,
});

// ── saveOwner2: the staff form's second owner ────────────────────────────────
// The second owner lives in mca_applications.additional_owners[0], next to that
// person's SSN. A browser that merges the list has to READ the list, SSN included.
// So the merge happens here: the browser posts only what was typed, and gets back
// what was done and { status, masked } — never a stored value.
//
//   a typed value        validated like every other answer, then written
//   null                 clears that one line (how a mistake is corrected)
//   "" / a masked value  ignored — never an instruction to erase
//   a key that is not a second-owner field → ignored
// A third owner already in the list, and every line not named, are left as they are.
const OWNER2_FIELDS: Map<string, { field: FieldDef; storedAs: string }> = new Map(
  FIELDS.flatMap((f) => {
    const m = (f.storage ?? "").match(/^mca_applications\.additional_owners\[0\]\.(\w+)$/);
    return m ? [[f.key, { field: f, storedAs: m[1] }] as [string, { field: FieldDef; storedAs: string }]] : [];
  }),
);
const isBlankValue = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

export type Owner2Outcome = { owners: unknown[] | null; changed: boolean; saved: string[]; cleared: string[]; ignored: string[]; rejected: Array<{ key: string; why: string }> };

/** The merged additional_owners list for a posted set of second-owner answers. Pure. */
export function mergeOwner2(stored: unknown, posted: unknown, now: Date): Owner2Outcome {
  const out: Owner2Outcome = { owners: null, changed: false, saved: [], cleared: [], ignored: [], rejected: [] };
  const list: unknown[] = Array.isArray(stored) ? stored.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? { ...(x as Row) } : x)) : [];
  out.owners = Array.isArray(stored) ? list : null;
  if (!posted || typeof posted !== "object" || Array.isArray(posted)) return out;
  const first: Row = list[0] && typeof list[0] === "object" && !Array.isArray(list[0]) ? list[0] as Row : {};
  for (const [key, raw] of Object.entries(posted as Row)) {
    const def = OWNER2_FIELDS.get(key);
    if (!def) { out.ignored.push(key); continue; }
    if (raw === null) {
      if (def.storedAs in first) { delete first[def.storedAs]; out.cleared.push(key); out.changed = true; } else out.ignored.push(key);
      continue;
    }
    const n = normaliseAnswer(def.field, raw, first[def.storedAs], now);
    if (!n.ok) {
      if ("why" in n) out.rejected.push({ key, why: n.why }); else out.ignored.push(key);
      continue;
    }
    if (first[def.storedAs] !== n.value) out.changed = true;
    first[def.storedAs] = n.value;
    out.saved.push(key);
  }
  if (!out.changed) return out;
  list[0] = first;
  // An emptied second owner with nobody after them is no second owner at all.
  const empty = Object.values(first).every(isBlankValue);
  out.owners = empty && list.length <= 1 ? null : list;
  return out;
}

async function saveOwner2(db: Db, app: Row, posted: unknown, now: Date): Promise<Reply> {
  if (!posted || typeof posted !== "object" || Array.isArray(posted)) return reply({ ok: false, error: "answers must be an object of second-owner fields" }, 400);
  const m = mergeOwner2(app.additional_owners, posted, now);
  let current = app;
  if (m.changed) {
    const { data, error } = await db.from("mca_applications").update({ additional_owners: m.owners }).eq("id", app.id).select("*").maybeSingle();
    if (error || !data) return refuse("write_failed", `Could not save the second owner: ${error?.message ?? "the application was not found"}. Nothing was changed.`, {}, 500);
    current = data as Row;
  }
  const view = publicApplicationView(current);
  return reply({
    ok: true, saved: m.saved, cleared: m.cleared, ignored: m.ignored, rejected: m.rejected,
    // What is on file now for the second owner's two sensitive lines — never the values.
    sensitive: { owner2_ssn: view.sensitive.owner2_ssn, owner2_dob: view.sensitive.owner2_dob },
  });
}

export async function handleApplicationLink(
  deps: LinkDeps,
  req: { authHeader: string | null; body: unknown },
): Promise<Reply> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Row;
  const action = str(body.action);
  const dealId = str(body.dealId);
  if (!["send", "status", "revoke", "saveOwner2"].includes(action)) return reply({ ok: false, error: "action must be send, status, revoke or saveOwner2" }, 400);
  if (!UUID_RE.test(dealId)) return reply({ ok: false, error: "dealId is required" }, 400);

  let caller: StaffCaller;
  if (deps.system) {
    if (action !== "send") return reply({ ok: false, error: "Only send may be run without a staff login" }, 403);
    caller = { id: null, role: "system" };
  } else {
    const auth = await authStaff(db, req.authHeader, dealId);
    if (!auth.ok) return auth.reply;
    caller = auth.caller;
  }

  // Fail closed BEFORE touching anything: without the secret no link can be made or checked.
  // (saveOwner2 makes and checks no link, so it does not need it.)
  if (!deps.secret && action !== "saveOwner2") return refuse("not_configured", NOT_CONFIGURED_MESSAGE, {}, 503);
  const secret = deps.secret ?? "";

  const { data: deal, error: dErr } = await db.from("deals")
    .select("id, customer_id, ghl_contact_id, status, deal_type, application_sent_at").eq("id", dealId).maybeSingle();
  if (dErr || !deal) return reply({ ok: false, error: `deal not found: ${dErr?.message ?? dealId}` }, 404);

  // ── revoke ──
  if (action === "revoke") {
    const { data, error } = await db.from("application_links")
      .update({ revoked_at: now.toISOString() }).eq("deal_id", dealId).is("revoked_at", null).is("completed_at", null).select("id");
    if (error) return refuse("write_failed", `Could not revoke the link: ${error.message}`, {}, 500);
    return reply({ ok: true, revoked: ((data ?? []) as Row[]).length });
  }

  const { data: app, error: aErr } = await db.from("mca_applications").select("*").eq("deal_id", dealId).maybeSingle();
  if (aErr) return refuse("unreadable", `Could not read this deal's application: ${aErr.message}`, {}, 500);
  const product = uproductOf(app);
  const answers = app ? answersForRow(app as Row) : {};
  const gates = app && product ? gatesFor(answers, product, now) : null;
  const gapCount = app && product ? merchantGapsFor(answers, product).length : null;

  // ── saveOwner2 ──
  if (action === "saveOwner2") {
    if (!app) return refuse("not_ready", "No application has been started for this deal.", { missing: ["Application not started"] });
    return await saveOwner2(db, app as Row, body.answers, now);
  }

  // ── status ──
  if (action === "status") {
    const { data: rows, error: lErr } = await db.from("application_links").select("*")
      .eq("deal_id", dealId).order("created_at", { ascending: false }).limit(1);
    if (lErr) return refuse("unreadable", `Could not read this deal's application link: ${lErr.message}`, {}, 500);
    const link = ((rows ?? []) as Row[])[0] ?? null;
    const state = linkState(link, now);
    let delivery: Delivery | null = null;
    let deliveryDetail: string | null = null;
    if (link?.sent_at) {
      try {
        const cfg = await (deps.getCfg ?? getGhlConfig)(db);
        ({ delivery, detail: deliveryDetail } = await readDelivery(cfg, link.ghl_message_id));
      } catch (e) {
        delivery = "unreadable";
        deliveryDetail = `Could not reach GoHighLevel to read the email back (${e instanceof Error ? e.message : String(e)}).`;
      }
    }
    // After the signature: was the merchant asked for bank statements, by whom,
    // and did GoHighLevel deliver it. Its own read — a failure here is reported
    // in its own line and does not take the rest of this answer down.
    const statementsRequest = await statementsRequestStatus(db, deps.getCfg ?? getGhlConfig, dealId, readDelivery);
    return reply({
      ok: true,
      link: {
        state,
        sentAt: link?.sent_at ?? null, sentTo: link?.sent_to_email ?? null,
        firstOpenedAt: link?.first_opened_at ?? null, openCount: link?.open_count ?? 0,
        completedAt: link?.completed_at ?? null, expiresAt: link?.expires_at ?? null,
      },
      url: link && state === "open" ? await linkUrl(secret, String(link.id)) : null,
      gapCount,
      // qualify / send / sign only — see gatesFor.
      steps: gates ? gates.filter((g) => ["qualify", "send", "sign"].includes(g.stage)).map(stepSummary) : [],
      delivery, deliveryDetail,
      statementsRequest,
      // What is on file for each sensitive line — { status, masked } only, never the value.
      sensitive: app ? publicApplicationView(app as Row).sensitive : {},
      ...(app ? {} : { note: "No application has been started for this deal." }),
    });
  }

  // ── send ──
  if (!app) return refuse("not_ready", "No application has been started for this deal.", { missing: ["Application not started"] });
  const lane = laneForProduct((app as Row).product_requested, (app as Row).product_confirmed_at);
  if (!lane.ok) return refuse("lane_required", `${lane.detail} Choose the product on the application first. Nothing was sent.`);
  if (!product || !gates) {
    return refuse("lane_required", `The application's product (“${str((app as Row).product_requested)}”) is not one the one-link application covers yet. Nothing was sent.`);
  }
  const notReady = gates.filter((g) => g.stage === "qualify" || g.stage === "send").flatMap((g) => g.missingFields);
  if (notReady.length) {
    return refuse("not_ready", `Still needed before the application can be sent: ${notReady.map((f) => f.label).join(", ")}. Nothing was sent.`, {
      missing: notReady.map((f) => f.label),
    });
  }

  // Do Not Contact — refused, and "could not read the flag" is refused too (merchantDnd.ts).
  const dnd = await dndRefusal(db, deal.customer_id as string | null);
  if (dnd) return reply({ ...dnd, reason: dnd.code, do_not_contact: dnd.code === "do_not_contact" });

  const { data: customer } = await db.from("customers")
    .select("id, first_name, last_name, business_name, email, phone, ghl_contact_id").eq("id", deal.customer_id).maybeSingle();
  if (!customer) return refuse("not_ready", "This deal has no merchant on file. Nothing was sent.", { missing: ["Merchant record"] });

  // The owner's email is a Send-step answer, so the gate above already proved it is there.
  const sendTo = str((app as Row).owner_email);
  if (!isEmail(sendTo)) return refuse("not_ready", "The owner's email address is not a usable address. Nothing was sent.", { missing: ["Owner email"] });

  // The link row: reuse the deal's open one (refreshing its life), else make one.
  const expiresAt = new Date(now.getTime() + LINK_TTL_DAYS * 86_400_000).toISOString();
  const open = await openLinkForDeal(db, dealId);
  if (open.error) return refuse("unreadable", `Could not read this deal's application link: ${open.error}. Nothing was sent.`, {}, 500);
  let link = open.link;
  const reused = !!link;
  if (link) {
    const { error } = await db.from("application_links").update({ expires_at: expiresAt }).eq("id", link.id);
    if (error) return refuse("write_failed", `Could not refresh the application link: ${error.message}. Nothing was sent.`, {}, 500);
  } else {
    const { data: made, error } = await db.from("application_links").insert({
      application_id: (app as Row).id, deal_id: dealId, customer_id: customer.id, created_by: caller.id, expires_at: expiresAt,
    }).select("*").single();
    if (error || !made) return refuse("write_failed", `Could not create the application link: ${error?.message ?? "no row returned"}. Nothing was sent.`, {}, 500);
    link = made as Row;
  }
  const url = await linkUrl(secret, String(link!.id));

  // The mail path is the one send-merchant-email uses: confirm the GoHighLevel
  // contact carries this address (healing by upsert when it does not), then send
  // through the contact's Conversations thread.
  let cfg: GhlConfig;
  try { cfg = await (deps.getCfg ?? getGhlConfig)(db); } catch (e) {
    return refuse("ghl_unavailable", `GoHighLevel is not configured: ${e instanceof Error ? e.message : String(e)}. Nothing was sent.`);
  }
  const linkedId = (deal.ghl_contact_id as string | null) ?? (customer.ghl_contact_id as string | null) ?? null;
  const pre = await ensureContactEmail(cfg, linkedId, sendTo, {
    firstName: (customer.first_name as string | null) ?? undefined,
    lastName: (customer.last_name as string | null) ?? undefined,
    companyName: (customer.business_name as string | null) ?? undefined,
    phone: (customer.phone as string | null) ?? undefined,
    source: "Application Link", // NO tags here: /contacts/upsert replaces the whole tag array
  });
  if (!pre.contactId) {
    return refuse("email_failed", `The link was NOT sent. GoHighLevel has no contact that can receive ${sendTo}. GoHighLevel said: ${pre.error}`, { attempted_email: sendTo });
  }
  const contactId = pre.contactId;
  await addContactTags(cfg, contactId, ["merchant"]); // additive, best-effort
  const { error: aliasErr } = await recordMerchantContacts(db, customer.id as string, [linkedId, contactId]);
  if (aliasErr) console.warn("[application-link] alias record failed:", aliasErr);
  if ((customer.ghl_contact_id ?? null) !== contactId) {
    const { error } = await db.from("customers").update({ ghl_contact_id: contactId }).eq("id", customer.id);
    if (error) console.error("[application-link] customer ghl_contact_id update failed:", error.message);
  }
  if ((deal.ghl_contact_id ?? null) !== contactId) {
    const { error } = await db.from("deals").update({ ghl_contact_id: contactId }).eq("id", dealId);
    if (error) console.error("[application-link] deal ghl_contact_id update failed:", error.message);
  }

  const mail = buildLinkEmail({
    firstName: str((app as Row).owner_first_name) || (customer.first_name as string | null),
    businessName: str((app as Row).business_legal_name) || (customer.business_name as string | null),
    url, gapCount: gapCount ?? 0,
  });
  const sr = await sendEmailToContact(cfg, contactId, mail.subject, mail.html, { text: mail.text });
  if (!sr.ok) {
    return refuse("email_failed",
      `The link was NOT sent (GoHighLevel ${sr.status}). Address: ${sendTo}. GoHighLevel said: “${ghlErrorMessage(sr.error)}”. Do not tell the merchant it went out.`,
      { attempted_email: sendTo, ghl_status: sr.status });
  }

  // ── The email is out. Everything below records it; none of it can un-send it,
  //    so a failed write is reported in `warnings`, never as "not sent". ──
  const warnings: string[] = [];
  const sentAt = now.toISOString();
  {
    const { error } = await db.from("application_links").update({ sent_at: sentAt, sent_to_email: sendTo }).eq("id", link!.id);
    if (error) warnings.push(`The link email went out, but recording it failed: ${error.message}`);
  }
  // Stored on its own: the column comes from migration 20261229c, and a send must
  // not be reported as failed because that migration has not been applied yet.
  const d = (sr.data ?? {}) as Row;
  const marker = typeof d.emailMessageId === "string" && d.emailMessageId ? `emsg:${d.emailMessageId}`
    : typeof d.messageId === "string" && d.messageId ? `msg:${d.messageId}` : null;
  if (marker) {
    const { error } = await db.from("application_links").update({ ghl_message_id: marker }).eq("id", link!.id);
    if (error) warnings.push(`GoHighLevel's message id could not be stored (${error.message}), so delivery cannot be read back for this send.`);
  } else {
    warnings.push("GoHighLevel returned no message id for this send, so delivery cannot be read back.");
  }
  {
    const { error } = await db.from("mca_applications").update({ sent_to_merchant_at: sentAt, sent_by: caller.id }).eq("id", (app as Row).id);
    if (error) warnings.push(`The application's sent stamp was not written: ${error.message}`);
  }

  // Stage + stamp, server-side. application_sent_by is set explicitly because a
  // service-role write has no auth.uid() for zz_deals_application_sender_trg to
  // capture. The deals.status trigger keeps the GoHighLevel opportunity in step
  // (deal-stage-sync); stage moves send no document (that trigger was deleted).
  let stageMoved = false;
  {
    const patch: Row = {};
    if (BEFORE_APPLICATION_SENT.has(str(deal.status))) patch.status = "application_sent";
    if (!deal.application_sent_at) { patch.application_sent_at = sentAt; patch.application_sent_by = caller.id; }
    if (Object.keys(patch).length) {
      const { error } = await db.from("deals").update(patch).eq("id", dealId);
      if (error) warnings.push(`The deal was not moved to Application Sent: ${error.message}`);
      else stageMoved = patch.status === "application_sent";
    }
  }
  {
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: dealId, interaction_type: "email",
      subject: `merchant:email — ${mail.subject}`,
      content: `Sent the application link to ${sendTo}${reused ? " (same link as before, life refreshed)" : ""}${deps.system ? ` — ${deps.system.label}` : ""}.` + sendMarker(sr.data),
      logged_by: caller.id,
    });
    if (error) console.warn("[application-link] activity log failed:", error.message);
  }

  return reply({
    ok: true, url, sentTo: sendTo, gapCount: gapCount ?? 0, gapLine: merchantGapLine(answers, product),
    reusedLink: reused, stageMoved, lane: lane.lane as DocLane, expiresAt,
    // We know GoHighLevel ACCEPTED the email. Whether it was delivered is read back by `status`.
    delivery: "unconfirmed" as Delivery,
    ...(warnings.length ? { warnings } : {}),
  });
}
