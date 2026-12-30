// applicationAutoEmails — the two emails the application chain sends on its own.
//
//   1. START LINK   a visitor submits the public start form → the record is made
//                   in GoHighLevel → they are emailed the link to their application.
//   2. STATEMENTS   the signed application comes back → they are emailed ONE
//                   request for bank statements, with the link that takes them.
//
// (A third, the statements REMINDER, is sent by the hourly sweep in
// applicationStatementsSweep.ts; its words and its switch live here.)
//
// KILL SWITCHES  platform_settings.application_auto_emails =
//                  {"start_link": true, "statements_request": true, "statements_reminder": false}
//   A switch that is missing, not a real boolean, or could not be read is OFF.
//   The statements request is also off while application_send_mode is "legacy"
//   (or unreadable): the old process stays exactly as it is until the owner turns
//   the new one on. The start-link email does not depend on the mode — the public
//   start form is new in every mode.
//
// ONE STATEMENTS REQUEST PER SIGNED APPLICATION
//   A row in application_statement_requests is CLAIMED before anything is sent,
//   keyed by the deal. The signature is detected by more than one thing (the
//   hourly sweep, a staff page view, a GoHighLevel webhook when one is wired) and
//   any of them may fire twice; the primary key is what makes the second one a
//   no-op.
//
// FIND BEFORE SEND
//   A GoHighLevel workflow already emails "Got your signed application — one last
//   step" with the same bank link when the card reaches Docs Collected — but only
//   when the stage actually moves, and it writes nothing to our database. So
//   before sending, the merchant's conversations (every contact in their identity
//   set) are read for an outbound email SINCE THE SIGNATURE that carries a
//   /connect-bank/ link. Found → recorded as GoHighLevel's, with its own subject
//   quoted, and nothing more is sent. Not found → ours goes out. Could not read →
//   nothing is sent and the row says so: an unreadable conversation is not an
//   empty one, and a second email is worse than a late one.
//
// WHAT IS NEVER CLAIMED
//   No approval, no speed, no rate. The only claim in either email is
//   NO_FEE_LINE. Neither email names a product, so neither can call an advance by
//   the wrong word. Delivery is never asserted from our own row: it is read back
//   from GoHighLevel's email record (applicationLink.ts readDelivery).

import {
  ensureContactEmail, getEmailRecord, getGhlConfig, ghlErrorMessage, ghlFetch, sendEmailToContact,
} from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { renderMerchantEmail } from "./merchantEmail.ts";
import { dndRefusal } from "./merchantDnd.ts";
import { loadMerchantIdentity, recordMerchantContacts } from "./merchantIdentity.ts";
import { ensureBankLink } from "./bankLink.ts";

// deno-lint-ignore no-explicit-any
type Db = any;
type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export const AUTO_EMAILS_KEY = "application_auto_emails";
export const SEND_MODE_KEY = "application_send_mode";
export const SUPPORT_PHONE = "(754) 233-3461";
/** The one claim either email makes. The same sentence the start form prints (src/lib/startApplication.ts). */
export const NO_FEE_LINE = "We charge no upfront fees for our service.";
export const STATEMENT_MONTHS = 4;
export const START_FORM_TAG = "src-start-form";
const CAMPAIGN_TAG_PREFIX = "cmp-";
const SIGNOFF = "— The Momentum Funding team";

// ── Switches ─────────────────────────────────────────────────────────────────
export type Gate = { send: boolean; why: string };
export type AutoEmailKind = "start_link" | "statements_request" | "statements_reminder";

/** One switch of application_auto_emails. Anything but a read, real `true` is OFF. */
export function autoEmailSwitch(
  row: { value?: unknown } | null | undefined, error: { message?: string } | null | undefined, kind: AutoEmailKind,
): Gate {
  if (error) return { send: false, why: `the ${AUTO_EMAILS_KEY} setting could not be read (${error.message ?? "no reason given"})` };
  if (!row) return { send: false, why: `the ${AUTO_EMAILS_KEY} setting is missing` };
  const v = row.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return { send: false, why: `the ${AUTO_EMAILS_KEY} setting is not the expected object` };
  const flag = (v as Row)[kind];
  if (flag === true) return { send: true, why: "on" };
  if (flag === false) return { send: false, why: `${kind} is switched off in ${AUTO_EMAILS_KEY}` };
  return { send: false, why: `${kind} in ${AUTO_EMAILS_KEY} is not true or false` };
}

/**
 * The statements request waits for the owner to leave "legacy". A setting that is
 * unreadable, missing or holds something else also sends nothing — but its `why`
 * says THAT, never "is legacy": the row that records the skipped request is read
 * by people deciding whether the merchant was asked.
 */
export function statementsModeGate(row: { value?: unknown } | null | undefined, error: { message?: string } | null | undefined): Gate {
  if (error) return { send: false, why: `the ${SEND_MODE_KEY} setting could not be read (${error.message ?? "no reason given"})` };
  if (!row) return { send: false, why: `the ${SEND_MODE_KEY} setting is missing` };
  if (row.value === "both" || row.value === "universal") return { send: true, why: String(row.value) };
  if (row.value === "legacy") return { send: false, why: `${SEND_MODE_KEY} is legacy` };
  return { send: false, why: `the ${SEND_MODE_KEY} setting holds a value that is not legacy, both or universal` };
}

export async function readSetting(db: Db, key: string): Promise<{ row: { value?: unknown } | null; error: { message?: string } | null }> {
  try {
    const { data, error } = await db.from("platform_settings").select("value").eq("key", key).maybeSingle();
    return { row: (data as { value?: unknown } | null) ?? null, error: error ?? null };
  } catch (e) {
    return { row: null, error: { message: e instanceof Error ? e.message : String(e) } };
  }
}

// ── Partner hand-off ─────────────────────────────────────────────────────────
export type Handoff = "1west" | "giggle";
export const HANDOFFS: readonly Handoff[] = ["1west", "giggle"];

/** Absent = our own application. Anything that is not exactly one of the two partners is refused. */
export function parseHandoff(v: unknown): { ok: true; handoff: Handoff | null } | { ok: false } {
  if (v === undefined || v === null || v === "") return { ok: true, handoff: null };
  return typeof v === "string" && (HANDOFFS as readonly string[]).includes(v) ? { ok: true, handoff: v as Handoff } : { ok: false };
}

/** A partner hand-off continues on the partner's site: the record is made, no link email goes out. */
export function startLinkGate(sw: Gate, handoff: Handoff | null): Gate {
  if (handoff) return { send: false, why: `partner hand-off (${handoff}) — the visitor continues on the partner's site, so no application link is emailed` };
  return sw;
}

// ── Tags ─────────────────────────────────────────────────────────────────────
/**
 * The campaign as a GoHighLevel tag. ALWAYS under the cmp- prefix: the campaign
 * comes from a query string a visitor controls, and a bare value could be made to
 * equal a tag some workflow is triggered by. No tag in the location starts with
 * cmp- (read 2026-12-29), so nothing can be triggered by one.
 */
export function campaignTag(campaign: string | null | undefined): string | null {
  const head = String(campaign ?? "").split("|")[0].trim();
  if (!head || /^utm\s/i.test(head)) return null;
  const slug = head.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60 - CAMPAIGN_TAG_PREFIX.length).replace(/-+$/, "");
  return slug ? CAMPAIGN_TAG_PREFIX + slug : null;
}

export function startTags(campaign: string | null | undefined): string[] {
  const c = campaignTag(campaign);
  return c ? [START_FORM_TAG, c] : [START_FORM_TAG];
}

// ── The emails ───────────────────────────────────────────────────────────────
export type Mail = { subject: string; text: string; html: string };
const greet = (firstName: string | null | undefined) => { const f = (firstName ?? "").trim(); return f ? `Hi ${f},` : "Hi,"; };
const CONTACT_LINE = `Questions? Reply to this email or call us at ${SUPPORT_PHONE}.`;

export function buildStartLinkEmail(opts: { firstName?: string | null; businessName?: string | null; url: string }): Mail {
  const business = (opts.businessName ?? "").trim();
  const greeting = greet(opts.firstName);
  const before = [
    `Thank you for starting a funding application${business ? ` for ${business}` : ""} with Momentum Funding.`,
    "Here is your personal link. It opens your application where you left off — answer the questions that are still open, then review it and sign.",
  ];
  const after = [
    "This link is personal to you — please do not forward it. It stays open for 14 days.",
    CONTACT_LINE,
  ];
  return {
    subject: "Your funding application — your link to finish and sign",
    text: [greeting, ...before, opts.url, ...after, NO_FEE_LINE, SIGNOFF].join("\n\n"),
    html: renderMerchantEmail({ greeting, paragraphs: [...before, ...after], ctaLabel: "Open your application", ctaUrl: opts.url, footerNote: NO_FEE_LINE }),
  };
}

/** The ways to get statements to us — the same list, word for word, in the request and in the reminder. */
function statementWays(plaid: boolean): string[] {
  return [
    ...(plaid ? ["Connect your bank. Sign in to your bank through Plaid on the secure page below, and the statements come to us from the bank."] : []),
    `Upload the statements. The ${plaid ? "same " : ""}secure page${plaid ? "" : " below"} takes PDF statements — no account or password needed.`,
    "Reply to this email with the PDF statements attached.",
  ].map((w, i) => `${i + 1}. ${w}`);
}

/**
 * The statements request. `plaid` false leaves the bank connection out entirely
 * rather than offering something the page cannot do.
 */
export function buildStatementsEmail(opts: { firstName?: string | null; businessName?: string | null; bankUrl: string; plaid: boolean }): Mail {
  const business = (opts.businessName ?? "").trim();
  const greeting = greet(opts.firstName);
  const ways = statementWays(opts.plaid);
  const before = [
    `Thank you — we have your signed application${business ? ` for ${business}` : ""}.`,
    `The next step is your business bank statements: the ${STATEMENT_MONTHS} most recent months, for every business account. ` +
      `There are ${ways.length === 3 ? "three" : "two"} ways to get them to us — use whichever is easiest:`,
    ...ways,
  ];
  const after = ["This link is personal to your business — please do not forward it.", CONTACT_LINE];
  return {
    subject: "Next step: your business bank statements",
    text: [greeting, ...before, opts.bankUrl, ...after, NO_FEE_LINE, SIGNOFF].join("\n\n"),
    html: renderMerchantEmail({ greeting, paragraphs: [...before, ...after], ctaLabel: "Send your bank statements", ctaUrl: opts.bankUrl, footerNote: NO_FEE_LINE }),
  };
}

export const REMINDER_SUBJECT = "Reminder: your business bank statements";

/**
 * The statements reminder (the same text for the first and the second). It says
 * what WE have — "we have not received" — and never what the merchant did: they
 * may have sent statements by a road we have not filed yet, so it asks them to
 * tell us rather than telling them they have not. No deadline, no consequence.
 */
export function buildStatementsReminderEmail(opts: { firstName?: string | null; businessName?: string | null; bankUrl: string; plaid: boolean }): Mail {
  const business = (opts.businessName ?? "").trim();
  const greeting = greet(opts.firstName);
  const ways = statementWays(opts.plaid);
  const before = [
    `A reminder about your application${business ? ` for ${business}` : ""}: we have not received your business bank statements yet.`,
    `We need the ${STATEMENT_MONTHS} most recent months, for every business account. ` +
      `There are ${ways.length === 3 ? "three" : "two"} ways to get them to us — use whichever is easiest:`,
    ...ways,
  ];
  const after = [
    "If you have already sent them, thank you — reply to this email to let us know and we will look for them.",
    "This link is personal to your business — please do not forward it.",
    CONTACT_LINE,
  ];
  return {
    subject: REMINDER_SUBJECT,
    text: [greeting, ...before, opts.bankUrl, ...after, NO_FEE_LINE, SIGNOFF].join("\n\n"),
    html: renderMerchantEmail({ greeting, paragraphs: [...before, ...after], ctaLabel: "Send your bank statements", ctaUrl: opts.bankUrl, footerNote: NO_FEE_LINE }),
  };
}

/** Does this email body carry a merchant bank link? That is what makes an email a statements request, whoever sent it. */
export function carriesBankLink(body: unknown): boolean {
  return typeof body === "string" && /my\.mfunding\.net\/connect-bank\/[A-Za-z0-9_-]{16,}/.test(body);
}

/** emsg:<email record id> when GoHighLevel returned one, else msg:<conversation message id>, else null. */
export function messageMarker(sendData: unknown): string | null {
  const d = (sendData ?? {}) as Row;
  if (typeof d.emailMessageId === "string" && d.emailMessageId) return `emsg:${d.emailMessageId}`;
  if (typeof d.messageId === "string" && d.messageId) return `msg:${d.messageId}`;
  return null;
}

// ── 1. The start-link email ──────────────────────────────────────────────────
export interface StartLinkInput {
  customerId: string; dealId: string; linkId: string; url: string;
  contactId: string | null; email: string; firstName: string | null; lastName: string | null;
  businessName: string | null; phone: string | null; handoff: Handoff | null;
}
export type StartLinkOutcome = { emailed: boolean; why: string; contactId?: string | null };

/**
 * Email the application link after a public start. Never throws: the visitor is
 * already holding the link on screen, so a failure here is recorded on the deal's
 * timeline and reported to the caller as emailed:false — never as an error page.
 */
export async function sendStartLinkEmail(
  deps: { db: Db; cfg: GhlConfig; now: Date }, input: StartLinkInput,
): Promise<StartLinkOutcome> {
  const { db, cfg } = deps;
  const failed = async (why: string): Promise<StartLinkOutcome> => {
    const { error } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: input.dealId, interaction_type: "note",
      subject: "Application link email NOT sent",
      content: `The merchant started an application on the website, but the email carrying their link did not go out: ${why} ` +
        `They saw the link on screen. Send it from the deal if they need it again.`,
    });
    if (error) console.error("[application-auto-emails] start-link failure note not written:", error.message);
    return { emailed: false, why };
  };
  try {
    const sw = await readSetting(db, AUTO_EMAILS_KEY);
    const gate = startLinkGate(autoEmailSwitch(sw.row, sw.error, "start_link"), input.handoff);
    if (!gate.send) return { emailed: false, why: gate.why };

    const dnd = await dndRefusal(db, input.customerId);
    if (dnd) return dnd.code === "do_not_contact" ? { emailed: false, why: dnd.message } : await failed(dnd.message);

    const pre = await ensureContactEmail(cfg, input.contactId, input.email, {
      firstName: input.firstName ?? undefined, lastName: input.lastName ?? undefined,
      companyName: input.businessName ?? undefined, phone: input.phone ?? undefined,
      source: "MCA Web", // NO tags here: /contacts/upsert replaces the whole tag array
    });
    if (!pre.contactId) return await failed(`GoHighLevel has no contact that can receive ${input.email}. GoHighLevel said: “${pre.error ?? "no reason given"}”.`);
    if (pre.contactId !== input.contactId) {
      const { error } = await recordMerchantContacts(db, input.customerId, [input.contactId, pre.contactId]);
      if (error) console.warn("[application-auto-emails] alias record failed:", error);
    }

    const mail = buildStartLinkEmail({ firstName: input.firstName, businessName: input.businessName, url: input.url });
    const sr = await sendEmailToContact(cfg, pre.contactId, mail.subject, mail.html, { text: mail.text });
    if (!sr.ok) return await failed(`GoHighLevel refused the send (HTTP ${sr.status}). GoHighLevel said: “${ghlErrorMessage(sr.error)}”.`);

    // The email is out. What follows records it and cannot un-send it.
    const marker = messageMarker(sr.data);
    {
      const { error } = await db.from("application_links")
        .update({ sent_at: deps.now.toISOString(), sent_to_email: input.email, ghl_message_id: marker }).eq("id", input.linkId);
      if (error) console.error("[application-auto-emails] start-link send not recorded on the link:", error.message);
    }
    {
      const { error } = await db.from("activity_log").insert({
        entity_type: "deal", entity_id: input.dealId, interaction_type: "email",
        subject: `merchant:email — ${mail.subject}`,
        content: `Sent automatically after the merchant started an application on the website: their application link, to ${input.email}.` +
          (marker ? ` [${marker}]` : " GoHighLevel returned no message id, so delivery cannot be read back."),
      });
      if (error) console.warn("[application-auto-emails] start-link activity log failed:", error.message);
    }
    return { emailed: true, why: "sent", contactId: pre.contactId };
  } catch (e) {
    return await failed(`an unexpected error (${e instanceof Error ? e.message : String(e)}).`).catch(() => ({ emailed: false, why: "an unexpected error" }));
  }
}

// ── 2. The statements request ────────────────────────────────────────────────
export const STATEMENT_REQUESTS = "application_statement_requests";
export type StatementsState = "off" | "claimed" | "sent" | "found_existing" | "skipped" | "failed";
export interface StatementsOutcome {
  state: StatementsState; detail: string;
  /** The request already existed — this call changed nothing and sent nothing. */
  already?: boolean;
  requestKey?: string; dealId?: string | null; marker?: string | null; sentTo?: string | null;
}
export interface StatementsInput {
  customerId: string; documentId: string; docName?: string | null; signedAt?: string | null;
  /** The contact the signed document was sent to, when the caller knows it. */
  contactId?: string | null; recipientEmail?: string | null;
  /** Which detector called (sweep, page view, webhook) — recorded, not acted on. */
  via?: string | null;
  /**
   * Wait this long AFTER the claim and BEFORE looking for an email that already
   * went out. The signature also moves the card, and GoHighLevel's own workflow
   * emails when that happens — it needs time to exist before we look for it.
   * Not waited at all when the request is off or already handled.
   */
  graceMs?: number;
}
export interface StatementsDeps { db: Db; getCfg?: (db: Db) => Promise<GhlConfig>; now?: () => Date; sleep?: (ms: number) => Promise<void> }

/** One request per deal; a merchant with no resolvable deal gets one per merchant. */
export const statementRequestKey = (dealId: string | null | undefined, customerId: string) =>
  dealId ? `deal:${dealId}` : `customer:${customerId}`;

/** Deal statuses at which nobody should be asked for statements any more. */
export const CLOSED_DEAL_STATUSES = ["nurture", "declined", "dead", "funded", "renewal_eligible", "restructure_executed", "servicing"];
/** A claim older than this was abandoned (an edge function cannot run this long). */
const STALE_CLAIM_MS = 10 * 60_000;
const MAX_CONTACTS = 5;
const MAX_RECORDS_PER_CONTACT = 8;

/** The deal a signed document belongs to: the link that minted it, else the send record, else the merchant's only live deal. */
async function dealForSignature(db: Db, customerId: string, documentId: string): Promise<{ dealId: string | null; error: string | null }> {
  for (const table of ["application_links", "application_doc_sends"]) {
    const { data, error } = await db.from(table).select("deal_id").eq("document_id", documentId).limit(1);
    if (error) return { dealId: null, error: `${table}: ${error.message}` };
    const id = ((data ?? []) as Row[])[0]?.deal_id;
    if (typeof id === "string" && id) return { dealId: id, error: null };
  }
  const { data, error } = await db.from("deals").select("id, status").eq("customer_id", customerId).limit(50);
  if (error) return { dealId: null, error: `deals: ${error.message}` };
  const live = ((data ?? []) as Row[]).filter((d) => !CLOSED_DEAL_STATUSES.includes(String(d.status)));
  return { dealId: live.length === 1 ? String(live[0].id) : null, error: null };
}

export type Found =
  | { kind: "found"; recordId: string | null; messageId: string; subject: string; status: string; contactId: string }
  | { kind: "none"; contactsRead: number }
  | { kind: "unreadable"; why: string };

/**
 * Has an email carrying this merchant's bank link gone out since `sinceMs` (the
 * signature, for the request; 24 hours ago, for a reminder)?
 * Reads every contact in the identity set. Any read that fails makes the whole
 * answer "unreadable" — never "none".
 */
export async function findExistingRequest(cfg: GhlConfig, contactIds: string[], sinceMs: number): Promise<Found> {
  let contactsRead = 0;
  for (const contactId of contactIds.slice(0, MAX_CONTACTS)) {
    const conv = await ghlFetch<{ conversations?: Array<{ id: string }> }>(
      cfg, "GET", `/conversations/search?locationId=${cfg.locationId}&contactId=${contactId}`,
    );
    if (!conv.ok) return { kind: "unreadable", why: `could not read the conversation list for GoHighLevel contact ${contactId} (HTTP ${conv.status})` };
    contactsRead++;
    for (const c of (conv.data?.conversations ?? []).slice(0, 2)) {
      const msgs = await ghlFetch<{ messages?: { messages?: Row[] } | Row[] }>(cfg, "GET", `/conversations/${c.id}/messages?limit=50`);
      if (!msgs.ok) return { kind: "unreadable", why: `could not read the messages of GoHighLevel conversation ${c.id} (HTTP ${msgs.status})` };
      const raw = msgs.data?.messages;
      const list = (Array.isArray(raw) ? raw : (raw?.messages ?? [])) as Row[];
      const recent = list.filter((m) => {
        const at = Date.parse(String(m.dateAdded ?? ""));
        return Number.isFinite(at) && at >= sinceMs && String(m.direction ?? "outbound") !== "inbound";
      });
      let looked = 0;
      for (const m of recent) {
        const ids = ((m.meta as { email?: { messageIds?: string[] } } | undefined)?.email?.messageIds ?? []).filter(Boolean);
        if (!ids.length) {
          // No email record attached (yet): the conversation message's own text is all there is to judge.
          if (carriesBankLink(m.body)) return { kind: "found", recordId: null, messageId: String(m.id), subject: "", status: "", contactId };
          continue;
        }
        for (const id of ids) {
          if (looked++ >= MAX_RECORDS_PER_CONTACT) break;
          const rec = await getEmailRecord(cfg, id);
          const em = rec.data?.emailMessage as (Row & { id?: string }) | undefined;
          if (!rec.ok || !em) return { kind: "unreadable", why: `could not read GoHighLevel email record ${id} (HTTP ${rec.status})` };
          if (String(em.direction ?? "outbound") === "inbound") continue;
          if (carriesBankLink(em.body)) {
            return { kind: "found", recordId: id, messageId: String(m.id), subject: str(em.subject), status: str(em.status), contactId };
          }
        }
      }
    }
  }
  return { kind: "none", contactsRead };
}

export type BankMailResult =
  | { ok: true; sendTo: string; marker: string | null; contactId: string; plaid: boolean; subject: string }
  | { ok: false; why: string };

/**
 * Build and send one email that carries the merchant's bank link — the request or
 * a reminder; `build` is the only difference. Every check that decides WHETHER to
 * send (switches, Do Not Contact, find-before-send) belongs to the caller and has
 * already passed. `why` never ends with "Nothing was sent": the caller says that.
 */
export async function sendBankLinkMail(db: Db, cfg: GhlConfig, o: {
  customerId: string; dealId: string | null; contactId: string | null; recipientEmail?: string | null;
  build: (x: { firstName?: string | null; businessName?: string | null; bankUrl: string; plaid: boolean }) => Mail;
}): Promise<BankMailResult> {
  const { data: customer, error: cErr } = await db.from("customers")
    .select("id, first_name, last_name, business_name, email, phone, ghl_contact_id").eq("id", o.customerId).maybeSingle();
  if (cErr || !customer) return { ok: false, why: `Could not read the merchant record (${cErr?.message ?? "not found"}).` };
  const sendTo = (str(o.recipientEmail) || str(customer.email)).toLowerCase();
  if (!isEmail(sendTo)) return { ok: false, why: "There is no usable email address for this merchant." };

  const bank = await ensureBankLink(db, { customerId: o.customerId, dealId: o.dealId });
  if (!bank.ok || !bank.url) return { ok: false, why: bank.error ?? "The bank link could not be prepared." };

  const plaidSetting = await readSetting(db, "plaid");
  const pv = (plaidSetting.row?.value ?? null) as Row | null;
  const plaid = !plaidSetting.error && !!pv && pv.environment === "production" && pv.statements_enabled !== false;

  const linkedId = o.contactId ?? (customer.ghl_contact_id as string | null) ?? null;
  const pre = await ensureContactEmail(cfg, linkedId, sendTo, {
    firstName: (customer.first_name as string | null) ?? undefined, lastName: (customer.last_name as string | null) ?? undefined,
    companyName: (customer.business_name as string | null) ?? undefined, phone: (customer.phone as string | null) ?? undefined,
    source: "Application", // NO tags here: /contacts/upsert replaces the whole tag array
  });
  if (!pre.contactId) return { ok: false, why: `GoHighLevel has no contact that can receive ${sendTo}. GoHighLevel said: “${pre.error ?? "no reason given"}”.` };
  if (pre.contactId !== linkedId) {
    const { error } = await recordMerchantContacts(db, o.customerId, [linkedId, pre.contactId]);
    if (error) console.warn("[application-auto-emails] alias record failed:", error);
  }

  const mail = o.build({ firstName: customer.first_name as string | null, businessName: customer.business_name as string | null, bankUrl: bank.url, plaid });
  const sr = await sendEmailToContact(cfg, pre.contactId, mail.subject, mail.html, { text: mail.text });
  if (!sr.ok) return { ok: false, why: `GoHighLevel refused the send (HTTP ${sr.status}) to ${sendTo}. GoHighLevel said: “${ghlErrorMessage(sr.error)}”.` };
  return { ok: true, sendTo, marker: messageMarker(sr.data), contactId: pre.contactId, plaid, subject: mail.subject };
}

/**
 * After a signed application: make sure the merchant has been asked for bank
 * statements exactly once. Safe to call from every detector, any number of times.
 * Never throws.
 */
export async function ensureStatementsRequest(deps: StatementsDeps, input: StatementsInput): Promise<StatementsOutcome> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();

  // ── Gates. Off = nothing read from GoHighLevel, nothing written. ──
  const mode = await readSetting(db, SEND_MODE_KEY);
  const modeGate = statementsModeGate(mode.row, mode.error);
  if (!modeGate.send) return { state: "off", detail: modeGate.why };
  const sw = await readSetting(db, AUTO_EMAILS_KEY);
  const swGate = autoEmailSwitch(sw.row, sw.error, "statements_request");
  if (!swGate.send) return { state: "off", detail: swGate.why };

  const resolved = await dealForSignature(db, input.customerId, input.documentId);
  if (resolved.error) {
    console.error("[application-auto-emails] statements request: deal not resolved:", resolved.error);
    return { state: "failed", detail: `Could not work out which deal the signed document belongs to (${resolved.error}). Nothing was sent.` };
  }
  const dealId = resolved.dealId;
  const requestKey = statementRequestKey(dealId, input.customerId);
  const base = { requestKey, dealId };

  // ── Claim before anything else. The primary key is the idempotency. ──
  let attempts = 1;
  {
    const { error } = await db.from(STATEMENT_REQUESTS).insert({
      request_key: requestKey, customer_id: input.customerId, deal_id: dealId,
      document_id: input.documentId, doc_name: input.docName ?? null, signed_at: input.signedAt ?? null,
      state: "claimed", via: input.via ?? null, ghl_contact_id: input.contactId ?? null, attempts: 1, updated_at: nowIso,
    });
    if (error) {
      if ((error as { code?: string }).code !== "23505") {
        console.error("[application-auto-emails] statements request: claim failed:", error.message);
        return { ...base, state: "failed", detail: `Could not record the statements request (${error.message}). Nothing was sent.` };
      }
      const { data: prior, error: readErr } = await db.from(STATEMENT_REQUESTS).select("*").eq("request_key", requestKey).maybeSingle();
      if (readErr || !prior) {
        return { ...base, state: "failed", detail: `A statements request already exists for this deal but could not be read (${readErr?.message ?? "no row"}). Nothing was sent.` };
      }
      const p = prior as Row;
      const priorState = String(p.state) as StatementsState;
      const stale = priorState === "claimed" && now.getTime() - Date.parse(String(p.updated_at ?? p.created_at ?? "")) > STALE_CLAIM_MS;
      if (priorState !== "failed" && !stale) {
        return { ...base, state: priorState, already: true, detail: str(p.detail) || "Already handled.", marker: (p.ghl_message_id as string | null) ?? null, sentTo: (p.sent_to_email as string | null) ?? null };
      }
      // A failed request may be tried again; so may a claim nobody finished. The
      // find-before-send below is what keeps a retry from doubling an email that
      // did go out. Compare-and-swap, so two retries cannot both proceed.
      attempts = Number(p.attempts ?? 1) + 1;
      const { data: won, error: casErr } = await db.from(STATEMENT_REQUESTS)
        .update({ state: "claimed", attempts, updated_at: nowIso, via: input.via ?? null, detail: null })
        .eq("request_key", requestKey).eq("state", priorState).eq("updated_at", p.updated_at).select("request_key");
      if (casErr || !((won ?? []) as Row[]).length) {
        return { ...base, state: "claimed", already: true, detail: casErr ? `Could not re-open the earlier request (${casErr.message}). Nothing was sent.` : "Another run is handling this request." };
      }
    }
  }

  const noteOn = dealId ? { entity_type: "deal", entity_id: dealId } : { entity_type: "customer", entity_id: input.customerId };
  const settle = async (state: Exclude<StatementsState, "off" | "claimed">, detail: string, patch: Row = {}): Promise<StatementsOutcome> => {
    const { error } = await db.from(STATEMENT_REQUESTS)
      .update({ state, detail, updated_at: nowIso, ...patch }).eq("request_key", requestKey);
    if (error) console.error(`[application-auto-emails] statements request ${requestKey}: could not record "${state}":`, error.message);
    if (state === "failed") {
      const { error: nErr } = await db.from("activity_log").insert({
        ...noteOn, interaction_type: "note", subject: "Bank statements request NOT sent",
        content: `The application was signed, but the automatic bank-statements request did not go out: ${detail} Ask for the statements from the deal.`,
      });
      if (nErr) console.error("[application-auto-emails] failure note not written:", nErr.message);
    }
    return { ...base, state, detail, marker: (patch.ghl_message_id as string | null) ?? null, sentTo: (patch.sent_to_email as string | null) ?? null };
  };

  try {
    if (input.graceMs && input.graceMs > 0) await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(input.graceMs);

    // ── Already have statements? Then "we still need them" would be wrong. ──
    {
      const { data, error } = await db.from("customer_documents").select("id")
        .eq("customer_id", input.customerId).eq("document_type", "bank_statement").neq("status", "rejected").limit(1);
      if (error) return await settle("failed", `Could not check whether bank statements are already on file (${error.message}). Nothing was sent.`);
      if (((data ?? []) as Row[]).length) return await settle("skipped", "Bank statements are already on file for this merchant, so no request was sent.");
    }

    // ── Do Not Contact. Unreadable is a refusal too (merchantDnd.ts). ──
    const dnd = await dndRefusal(db, input.customerId);
    if (dnd) return await settle(dnd.code === "do_not_contact" ? "skipped" : "failed", dnd.message);

    // ── Has one already gone out since the signature? ──
    const identity = await loadMerchantIdentity(db, { customerId: input.customerId });
    if (!identity.readable) return await settle("failed", `Could not read this merchant's GoHighLevel contacts (${identity.unreadableReason ?? "unknown reason"}). Nothing was sent.`);
    const cfg = await (deps.getCfg ?? getGhlConfig)(db);
    const contactIds = [...new Set([input.contactId, identity.primaryContactId, ...identity.contactIds].filter((v): v is string => !!v))];
    const signedMs = Date.parse(String(input.signedAt ?? ""));
    const sinceMs = Number.isFinite(signedMs) ? signedMs - 60_000 : now.getTime() - 48 * 3_600_000;
    const found = await findExistingRequest(cfg, contactIds, sinceMs);
    if (found.kind === "unreadable") {
      return await settle("failed", `Could not tell whether a statements request has already gone out — ${found.why}. Nothing was sent, so the merchant is not emailed twice.`);
    }
    if (found.kind === "found") {
      const marker = found.recordId ? `emsg:${found.recordId}` : `msg:${found.messageId}`;
      const detail = `An email carrying this merchant's bank link had already gone out after the signature, so no second one was sent. ` +
        `GoHighLevel's record of it: ${found.recordId ? `email ${found.recordId}` : `message ${found.messageId}`}` +
        `${found.subject ? `, subject “${found.subject}”` : ""}${found.status ? `, status ${found.status}` : ""}.`;
      const out = await settle("found_existing", detail, { source: "ghl_existing", ghl_message_id: marker, ghl_contact_id: found.contactId, sent_at: nowIso });
      const { error } = await db.from("activity_log").insert({
        ...noteOn, interaction_type: "note", subject: "Bank statements already requested after the signature — not sent again", content: `${detail} [${marker}]`,
      });
      if (error) console.warn("[application-auto-emails] found-existing note failed:", error.message);
      return out;
    }

    // ── Ours. ──
    const mailed = await sendBankLinkMail(db, cfg, {
      customerId: input.customerId, dealId, contactId: input.contactId ?? identity.primaryContactId ?? null,
      recipientEmail: input.recipientEmail, build: buildStatementsEmail,
    });
    if (!mailed.ok) return await settle("failed", `${mailed.why} Nothing was sent.`);
    const { sendTo, marker, plaid } = mailed;
    const mail = { subject: mailed.subject };
    const pre = { contactId: mailed.contactId };

    // The email is out. What follows records it and cannot un-send it.
    const detail = `Sent to ${sendTo}: ${STATEMENT_MONTHS} months of business bank statements, by ${plaid ? "bank connection, " : ""}upload or reply.` +
      (marker ? "" : " GoHighLevel returned no message id, so delivery cannot be read back.");
    const out = await settle("sent", detail, { source: "edge", ghl_message_id: marker, ghl_contact_id: pre.contactId, sent_to_email: sendTo, sent_at: nowIso });
    const { error } = await db.from("activity_log").insert({
      ...noteOn, interaction_type: "email", subject: `merchant:email — ${mail.subject}`,
      content: `Sent automatically after the signed application came back (${str(input.docName) || input.documentId}). ${detail}` + (marker ? ` [${marker}]` : ""),
    });
    if (error) console.warn("[application-auto-emails] statements activity log failed:", error.message);
    return out;
  } catch (e) {
    return await settle("failed", `An unexpected error (${e instanceof Error ? e.message : String(e)}). Check the merchant's conversation before asking again.`)
      .catch(() => ({ ...base, state: "failed" as const, detail: "An unexpected error." }));
  }
}

// ── What staff are shown ─────────────────────────────────────────────────────
export type DeliveryRead = (cfg: GhlConfig, stored: unknown) => Promise<{ delivery: string; detail: string }>;
export interface StatementsRequestStatus {
  /** none = no request is RECORDED (GoHighLevel's own workflow may still have sent one in legacy mode). */
  state: "none" | "unreadable" | Exclude<StatementsState, "off">;
  at: string | null; source: string | null; sentTo: string | null;
  /** Read back from GoHighLevel's email record. null when there is no email to read. */
  delivery: string | null; deliveryDetail: string | null; detail: string | null;
}

/** The deal's statements request, with delivery read back from GoHighLevel — never asserted from our row. */
export async function statementsRequestStatus(
  db: Db, getCfg: (db: Db) => Promise<GhlConfig>, dealId: string, read: DeliveryRead,
): Promise<StatementsRequestStatus> {
  const blank = { at: null, source: null, sentTo: null, delivery: null, deliveryDetail: null };
  const { data, error } = await db.from(STATEMENT_REQUESTS).select("*").eq("deal_id", dealId).order("created_at", { ascending: false }).limit(1);
  if (error) return { ...blank, state: "unreadable", detail: `Could not read the statements request: ${error.message}` };
  const row = ((data ?? []) as Row[])[0];
  if (!row) return { ...blank, state: "none", detail: "No automatic statements request is recorded for this deal." };
  const state = String(row.state) as StatementsRequestStatus["state"];
  const out: StatementsRequestStatus = {
    state, at: (row.sent_at as string | null) ?? (row.updated_at as string | null) ?? (row.created_at as string | null) ?? null,
    source: (row.source as string | null) ?? null, sentTo: (row.sent_to_email as string | null) ?? null,
    delivery: null, deliveryDetail: null, detail: (row.detail as string | null) ?? null,
  };
  if (state !== "sent" && state !== "found_existing") return out;
  try {
    const d = await read(await getCfg(db), row.ghl_message_id);
    return { ...out, delivery: d.delivery, deliveryDetail: d.detail };
  } catch (e) {
    return { ...out, delivery: "unreadable", deliveryDetail: `Could not reach GoHighLevel (${e instanceof Error ? e.message : String(e)}).` };
  }
}
