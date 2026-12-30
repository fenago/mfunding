// applicationCutover — what the OLD application senders do once the team has left
// "legacy" (platform_settings.application_send_mode).
//
// The old senders enrol a merchant into one of five GoHighLevel workflows (MCA 04,
// 04B, 04C, MCA V2 PREFILL, LOAN V1 PREFILL). When those workflows are switched to
// draft, an enrolment still "succeeds" and nothing goes out — a phantom send. So
// outside legacy none of them may enrol:
//
//   push-application-to-ghl      (staff: blank / partial / pre-filled)
//       universal → refused, in words the screen shows. A stale browser tab is the
//       only expected caller; the screen's own buttons are already the new ones.
//       ("both" keeps the old buttons on screen by design, so it is not refused.)
//   send-app-link, ghl-send-application   (the setter's one press)
//       both / universal → the merchant is emailed their ONE application link,
//       through the very function the staff screen's Send uses
//       (handleApplicationLink "send"), and the answer is read back.
//   request-blank-application    (the merchant portal)
//       both / universal → the merchant is handed their own application link to
//       open. No email, no old template.
//
// A readable "legacy" changes nothing: every old path runs exactly as it did.
//
// A MODE THAT CANNOT BE READ IS NOT LEGACY (2026-12-30, after the owner's
// cutover). Every door here then refuses and says the SETTING could not be read:
// falling back to the old path would enrol the merchant into a workflow that is
// being switched off — "sent" on screen, nothing in the inbox.

import type { GhlConfig } from "./ghl.ts";
import { peekContact, sendPrefillApplication, type SendPrefillResult } from "./application-fields.ts";
import { handleApplicationLink, LINK_TTL_DAYS, linkUrl, readDelivery, type Delivery } from "./applicationLink.ts";
import { CLOSED_DEAL_STATUSES, SUPPORT_PHONE } from "./applicationAutoEmails.ts";
import { modeUnreadableMessage, readApplicationSendMode } from "./applicationSendMode.ts";

// deno-lint-ignore no-explicit-any
type Db = any;
type Row = Record<string, unknown>;
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

// ── 1. The staff sender ──────────────────────────────────────────────────────
export const OLD_SENDER_RETIRED_MESSAGE = "Applications now go out from the Application button. Reload this page.";

/**
 * null = carry on as before (a READ "legacy" or "both"). Otherwise the body to
 * return (HTTP 200: every caller shows `error`). A setting that could not be read
 * is refused too, and says so — it is never taken for "legacy".
 */
export async function oldSenderRefusal(db: Db): Promise<{ ok: false; error: string; reason: "old_sender_retired" | "mode_unreadable" } | null> {
  const read = await readApplicationSendMode(db);
  if (!read.ok) return { ok: false, error: modeUnreadableMessage(read.why), reason: "mode_unreadable" };
  return read.mode === "universal" ? { ok: false, error: OLD_SENDER_RETIRED_MESSAGE, reason: "old_sender_retired" } : null;
}

// ── 2. The setter's one press ────────────────────────────────────────────────
export interface CutoverDeps {
  db: Db;
  /** APPLICATION_LINK_SECRET. Missing = no link can be made, so the new path refuses. */
  secret: string | null | undefined;
  now?: () => Date;
  getCfg?: (db: Db) => Promise<GhlConfig>;
}

type Resolved =
  | { ok: true; customerId: string; dealId: string; business: string | null; ownerEmail: string | null }
  | { ok: false; why: string };

/**
 * The one deal this GoHighLevel contact's application belongs to. A contact is
 * resolved through the merchant's whole contact set (customer_ids_for_ghl), never
 * one pointer. Anything ambiguous or unreadable is a refusal — a link is never
 * sent on a guess about whose it is.
 */
export async function dealForContact(db: Db, contactId: string): Promise<Resolved> {
  const { data: hits, error } = await db.rpc("customer_ids_for_ghl", { p_contact_ids: [contactId], p_emails: [] });
  if (error) return { ok: false, why: `We could not look up which merchant this contact is (${error.message}).` };
  const customerIds = [...new Set(((hits ?? []) as Row[]).filter((h) => h.kind === "contact").map((h) => str(h.customer_id)).filter(Boolean))];
  if (!customerIds.length) {
    return { ok: false, why: "There is no merchant record in the app for this contact yet. Open the merchant in the Playbook first, start their application there, then send it." };
  }
  if (customerIds.length > 1) {
    return { ok: false, why: "This contact is tied to more than one merchant in the app, so we cannot tell whose application to send. Send it from the merchant's deal page." };
  }
  const customerId = customerIds[0];
  const { data: deals, error: dErr } = await db.from("deals").select("id, status").eq("customer_id", customerId).limit(50);
  if (dErr) return { ok: false, why: `We could not read this merchant's deals (${dErr.message}).` };
  const open = ((deals ?? []) as Row[]).filter((d) => !CLOSED_DEAL_STATUSES.includes(str(d.status)));
  if (!open.length) return { ok: false, why: "This merchant has no open deal in the app. Open the merchant in the Playbook and start one, then send the application from there." };
  const { data: apps, error: aErr } = await db.from("mca_applications")
    .select("id, deal_id, owner_email, business_legal_name").in("deal_id", open.map((d) => d.id));
  if (aErr) return { ok: false, why: `We could not read this merchant's application (${aErr.message}).` };
  const rows = (apps ?? []) as Row[];
  if (!rows.length) {
    return { ok: false, why: "No application has been started for this merchant. Open their deal, press Application, choose the product and fill in the qualifying answers — then send it from there or press this again." };
  }
  if (rows.length > 1) return { ok: false, why: "This merchant has more than one open deal with an application, so we cannot tell which to send. Send it from the deal page." };
  return { ok: true, customerId, dealId: str(rows[0].deal_id), business: str(rows[0].business_legal_name) || null, ownerEmail: str(rows[0].owner_email) || null };
}

export type SetterResult = Omit<Partial<SendPrefillResult>, "delivery"> & {
  ok: boolean;
  status: number;
  /** Set when the new path answered. Absent = the old 04B path ran, or the mode could not be read (see `reason`). */
  flow?: "application_link";
  /** "mode_unreadable" = the setting could not be read, so NO path ran and nothing was sent. */
  reason?: "mode_unreadable";
  /** What was sent and what GoHighLevel says about it — read back, not assumed. */
  message?: string;
  /** New path: what GoHighLevel's email record says. Old path: resent_existing | minted. */
  delivery?: Delivery | "resent_existing" | "minted";
};

const NOT_SENT = "Nothing was sent.";

/**
 * The setter's press. A READ "legacy" → the old 04B send, untouched. "both" /
 * "universal" → the application link, by the staff screen's own send. A setting
 * that could not be read → nothing is sent, and the answer says why.
 */
export async function sendApplicationForContact(deps: CutoverDeps, cfg: GhlConfig, contactId: string): Promise<SetterResult> {
  const { db } = deps;
  const modeRead = await readApplicationSendMode(db);
  if (!modeRead.ok) return { ok: false, status: 200, contactId, reason: "mode_unreadable", error: modeUnreadableMessage(modeRead.why) };
  if (modeRead.mode === "legacy") return await sendPrefillApplication(cfg, db, contactId);

  const refuse = (error: string, extra: Partial<SetterResult> = {}): SetterResult =>
    ({ ok: false, status: 200, flow: "application_link", contactId, error, ...extra });
  if (!deps.secret) return refuse(`Application links are not configured on the server (the link secret is missing). ${NOT_SENT} Tell an admin.`);
  const who = await dealForContact(db, contactId);
  if (!who.ok) return refuse(`${who.why} ${NOT_SENT}`);

  const r = await handleApplicationLink(
    { db, secret: deps.secret, now: deps.now, getCfg: deps.getCfg ?? (() => Promise.resolve(cfg)), system: { label: "setter one-press" } },
    { authHeader: null, body: { action: "send", dealId: who.dealId } },
  );
  const body = r.body as Row;
  if (body.ok !== true) {
    const said = str(body.message) || str(body.error) || "The application link could not be sent.";
    return refuse(/not sent|nothing was sent|no application was sent/i.test(said) ? said : `${said} ${NOT_SENT}`, {
      business: who.business, missing_fields: Array.isArray(body.missing) ? (body.missing as string[]) : [],
    });
  }

  // The email went out. Now say what is ON RECORD, not what we meant to do: the
  // address from the link row we stored, delivery from GoHighLevel's email record.
  const { data: rows, error } = await db.from("application_links").select("sent_at, sent_to_email, ghl_message_id")
    .eq("deal_id", who.dealId).order("created_at", { ascending: false }).limit(1);
  const link = ((rows ?? []) as Row[])[0];
  if (error || !link?.sent_at) {
    return {
      ok: true, status: 200, flow: "application_link", contactId, business: who.business, sent_to: str(body.sentTo) || null, delivery: "unreadable",
      message: `GoHighLevel accepted the email carrying the merchant's application link to ${str(body.sentTo)}, but we could not read our own record of it back` +
        `${error ? ` (${error.message})` : ""}. Check the deal's timeline before telling the merchant.`,
    };
  }
  const sentTo = str(link.sent_to_email);
  const read = await readDelivery(cfg, link.ghl_message_id);
  const lead = read.delivery === "confirmed" ? `The merchant's application link was emailed to ${sentTo}.`
    : read.delivery === "failed" ? `The merchant's application link was sent to ${sentTo}, but GoHighLevel reports it did NOT deliver.`
    : `GoHighLevel accepted the email carrying the merchant's application link to ${sentTo}; it has not confirmed delivery yet.`;
  return {
    ok: true, status: 200, flow: "application_link", contactId, business: who.business, sent_to: sentTo, delivery: read.delivery,
    message: `${lead} ${read.detail}`,
  };
}

/** GET on the setter link: never sends. Outside legacy it shows where the LINK will go, or why it cannot. */
export async function peekForContact(deps: CutoverDeps, cfg: GhlConfig, contactId: string): Promise<{ ok: boolean; business: string | null; email: string | null; flow?: "application_link"; reason?: "mode_unreadable"; error?: string }> {
  const read = await readApplicationSendMode(deps.db);
  if (!read.ok) return { ok: false, business: null, email: null, reason: "mode_unreadable", error: modeUnreadableMessage(read.why) };
  if (read.mode === "legacy") {
    const p = await peekContact(cfg, contactId);
    return { ok: p.ok, business: p.business, email: p.email, error: p.ok ? undefined : `Couldn't load the contact (${p.error}).` };
  }
  const who = await dealForContact(deps.db, contactId);
  if (!who.ok) return { ok: false, business: null, email: null, flow: "application_link", error: `${who.why} ${NOT_SENT}` };
  return { ok: true, business: who.business, email: who.ownerEmail, flow: "application_link" };
}

// ── 3. The portal ────────────────────────────────────────────────────────────
export interface PortalLink {
  /** false = legacy: not ours, the old function carries on. */
  handled: boolean;
  ok?: boolean;
  url?: string | null;
  kind?: "application_link";
  message?: string;
  /** For staff reading the network tab; never shown to the merchant. */
  reason?: string;
}

const CALL_US = `please call us at ${SUPPORT_PHONE}`;

/**
 * The signed-in merchant's own application link. handled:false = a READ "legacy"
 * (the old function carries on). Makes a link only when the deal has none; never
 * emails. A setting that could not be read is handled HERE, with a plain "try
 * again" — the merchant is never handed the old blank template on a guess.
 */
export async function portalApplicationLink(deps: CutoverDeps, userId: string): Promise<PortalLink> {
  const { db } = deps;
  const no = (message: string, reason: string): PortalLink => ({ handled: true, ok: false, url: null, message, reason });
  const read = await readApplicationSendMode(db);
  if (!read.ok) return no(`We couldn't open your application just now. Please try again in a minute, or ${CALL_US}.`, `mode unreadable: ${read.why}`);
  if (read.mode === "legacy") return { handled: false };
  const now = (deps.now ?? (() => new Date()))();

  if (!deps.secret) return no(`We couldn't open your application just now — ${CALL_US}.`, "link secret not configured");
  const { data: custs, error: cErr } = await db.from("customers").select("id").eq("user_id", userId).limit(5);
  if (cErr) return no(`We couldn't check your account just now, so nothing was changed. Please try again in a minute, or ${CALL_US}.`, `customers unreadable: ${cErr.message}`);
  const customerIds = ((custs ?? []) as Row[]).map((c) => str(c.id)).filter(Boolean);
  if (!customerIds.length) return no(`We couldn't find your account details — ${CALL_US}.`, "no customer for this user");

  const { data: deals, error: dErr } = await db.from("deals").select("id, status, customer_id").in("customer_id", customerIds).limit(50);
  if (dErr) return no(`We couldn't check your application just now. Please try again in a minute, or ${CALL_US}.`, `deals unreadable: ${dErr.message}`);
  const open = ((deals ?? []) as Row[]).filter((d) => !CLOSED_DEAL_STATUSES.includes(str(d.status)));
  const { data: apps, error: aErr } = open.length
    ? await db.from("mca_applications").select("id, deal_id, customer_id, updated_at").in("deal_id", open.map((d) => d.id)).order("updated_at", { ascending: false }).limit(1)
    : { data: [], error: null };
  if (aErr) return no(`We couldn't check your application just now. Please try again in a minute, or ${CALL_US}.`, `applications unreadable: ${aErr.message}`);
  const app = ((apps ?? []) as Row[])[0];
  if (!app) return no(`Your application hasn't been started yet — ${CALL_US} and we'll set it up with you.`, "no application on an open deal");
  const dealId = str(app.deal_id);
  const customerId = str(open.find((d) => d.id === app.deal_id)?.customer_id) || customerIds[0];

  // The deal's newest live link — finished or not. A finished one is still theirs:
  // its page shows the signing and statements steps.
  const { data: links, error: lErr } = await db.from("application_links").select("*")
    .eq("deal_id", dealId).is("revoked_at", null).order("created_at", { ascending: false }).limit(1);
  if (lErr) return no(`We couldn't open your application just now. Please try again in a minute, or ${CALL_US}.`, `links unreadable: ${lErr.message}`);
  let link = ((links ?? []) as Row[])[0] ?? null;
  const expiresAt = new Date(now.getTime() + LINK_TTL_DAYS * 86_400_000).toISOString();
  if (link && !link.completed_at) {
    const { error } = await db.from("application_links").update({ expires_at: expiresAt }).eq("id", link.id);
    if (error) return no(`We couldn't open your application just now. Please try again in a minute, or ${CALL_US}.`, `link refresh failed: ${error.message}`);
  } else if (!link) {
    const { data: made, error } = await db.from("application_links")
      .insert({ application_id: app.id, deal_id: dealId, customer_id: customerId, created_by: null, expires_at: expiresAt }).select("*").single();
    if (error || !made) return no(`We couldn't open your application just now. Please try again in a minute, or ${CALL_US}.`, `link not created: ${error?.message ?? "no row"}`);
    link = made as Row;
    const { error: nErr } = await db.from("activity_log").insert({
      entity_type: "deal", entity_id: dealId, interaction_type: "note", subject: "Application link opened from the portal",
      content: "The merchant asked for their application from the portal and was given their application link. No email was sent.",
    });
    if (nErr) console.warn("[application-cutover] portal note not written:", nErr.message);
  }
  return { handled: true, ok: true, url: await linkUrl(deps.secret, str(link.id)), kind: "application_link" };
}
