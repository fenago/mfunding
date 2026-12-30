// applicationStatementsSweep — what happens AFTER the statements request.
//
//   1. REMINDERS  a merchant was asked for bank statements (the request is `sent`
//                 or `found_existing`) and none are on file → reminder 1 from two
//                 days after the request, reminder 2 from five. At most two, ever.
//   2. RETRIES    a request that `failed` is tried again: three attempts in all,
//                 one hour then six hours apart, for up to a week.
//
// SWITCHES  platform_settings.application_auto_emails
//   statements_reminder  gates the reminders. FALSE until the owner retires the
//                        GoHighLevel workflow "MCA 06 - Bank Statements", which is
//                        the reminder today. Missing / not a boolean / unreadable = off.
//   statements_request   gates the retries (the same switch as the request itself).
//   Both are also off while application_send_mode is "legacy" or unreadable.
//
// PUSH, NOT POLLING — AND WHAT THIS COSTS GOHIGHLEVEL
//   (CLAUDE.md "Real-time push, not polling"; ghl-standing-consumers-ledger.)
//   "Two days have passed" is not an event GoHighLevel can push to us, so this
//   one is a clock — but a clock over OUR table, not over GoHighLevel's book.
//   Every run does a handful of database reads and stops there unless a row is
//   actually due. Nothing due = ZERO GoHighLevel calls. A due reminder costs:
//     per contact in the merchant's identity set (usually 1, capped at 5):
//       1 conversation search + up to 2 message lists + the email records of
//       outbound mail in the LAST 24 HOURS only (usually 0, capped at 8)
//     + 1–2 to settle the contact's email + 1 send
//   ≈ 5 calls typically, ~60 worst case, and a request is due at most twice in
//   its life (retries of a failed attempt aside, three at most). So the cost
//   scales with SIGNED APPLICATIONS STILL MISSING STATEMENTS this week — tens —
//   and never with the 139k-opportunity book. A run is capped at MAX_REMINDERS_PER_RUN
//   reminders and MAX_RETRIES_PER_RUN retries; the rest wait an hour. A request
//   older than eight days is never selected at all, so switching this on does
//   not reach back into history.
//
// FIND BEFORE SEND (the same rule as the request)
//   Before a reminder goes out the merchant's conversations are read for an
//   outbound email in the previous 24 hours that carries their bank link. Found →
//   recorded as `found_recent` with its own subject quoted, and ours is not sent:
//   while MCA 06 and this both exist they cannot double. Could not read → nothing
//   is sent and the row says so.
//
// ONE RECORD PER REMINDER  application_statement_reminders, keyed
//   "<request_key>#<n>". The row is CLAIMED before anything is read from
//   GoHighLevel, so two runs at once send one email.

import { getGhlConfig } from "./ghl.ts";
import type { GhlConfig } from "./ghl.ts";
import { dndRefusal } from "./merchantDnd.ts";
import { loadMerchantIdentity } from "./merchantIdentity.ts";
import {
  AUTO_EMAILS_KEY, autoEmailSwitch, buildStatementsReminderEmail, CLOSED_DEAL_STATUSES, ensureStatementsRequest, findExistingRequest,
  readSetting, REMINDER_SUBJECT, SEND_MODE_KEY, sendBankLinkMail, STATEMENT_REQUESTS, statementsModeGate,
} from "./applicationAutoEmails.ts";

// deno-lint-ignore no-explicit-any
type Db = any;
type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export const STATEMENT_REMINDERS = "application_statement_reminders";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Reminder n is due from REMINDER_AFTER_DAYS[n-1] days after the request… */
export const REMINDER_AFTER_DAYS = [2, 5] as const;
/** …and reminder 2 stops being due this many days after it. Past that, nobody is reminded. */
export const LAST_REMINDER_WINDOW_DAYS = 3;
/** Any email carrying the bank link this recently — ours or GoHighLevel's — means no reminder now. */
export const QUIET_HOURS = 24;
export const MAX_ATTEMPTS = 3;
export const MAX_REMINDERS_PER_RUN = 25;
export const MAX_RETRIES_PER_RUN = 10;
const RETRY_FOR_DAYS = 7;
/** A claim older than this was abandoned (an edge function cannot run this long). */
const STALE_CLAIM_MS = 10 * 60_000;

export type ReminderNo = 1 | 2;
export const reminderKey = (requestKey: string, n: ReminderNo) => `${requestKey}#${n}`;

/** Which reminder is due for a request made at `sentAt`? null = none (too soon, too late, or no readable date). */
export function reminderDue(sentAt: unknown, now: Date): ReminderNo | null {
  const at = Date.parse(str(sentAt));
  if (!Number.isFinite(at)) return null;
  const age = now.getTime() - at;
  if (age < REMINDER_AFTER_DAYS[0] * DAY) return null;
  if (age < REMINDER_AFTER_DAYS[1] * DAY) return 1;
  if (age < (REMINDER_AFTER_DAYS[1] + LAST_REMINDER_WINDOW_DAYS) * DAY) return 2;
  return null;
}

/** May a failed request be tried again now? Attempt 2 an hour after the first, attempt 3 six hours after the second. */
export function retryDue(row: { attempts?: unknown; updated_at?: unknown }, now: Date): boolean {
  const attempts = Number(row.attempts ?? 1);
  if (!(attempts >= 1) || attempts >= MAX_ATTEMPTS) return false;
  const at = Date.parse(str(row.updated_at));
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at >= (attempts === 1 ? 1 : 6) * HOUR;
}

export type ReminderState = "claimed" | "sent" | "found_recent" | "skipped" | "failed";
export interface ReminderResult { requestKey: string; reminderNo: ReminderNo; state: ReminderState | "busy"; detail: string }
export interface SweepDeps { db: Db; getCfg?: (db: Db) => Promise<GhlConfig>; now?: () => Date }
export interface SweepResult {
  retries: { on: boolean; why: string; due: number; results: Array<{ requestKey: string; state: string; detail: string }> };
  reminders: { on: boolean; why: string; candidates: number; due: number; results: ReminderResult[] };
}

/**
 * Send (or decline to send) one reminder. Safe to call twice: the claim is the
 * lock. Never throws.
 */
export async function sendStatementsReminder(deps: SweepDeps, request: Row, n: ReminderNo): Promise<ReminderResult> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const nowIso = now.toISOString();
  const requestKey = String(request.request_key);
  const customerId = String(request.customer_id);
  const dealId = (request.deal_id as string | null) ?? null;
  const key = reminderKey(requestKey, n);
  const out = (state: ReminderResult["state"], detail: string): ReminderResult => ({ requestKey, reminderNo: n, state, detail });

  // ── Claim. ──
  {
    const { error } = await db.from(STATEMENT_REMINDERS).insert({
      reminder_key: key, request_key: requestKey, reminder_no: n, customer_id: customerId, deal_id: dealId,
      state: "claimed", attempts: 1, updated_at: nowIso,
    });
    if (error) {
      if ((error as { code?: string }).code !== "23505") return out("busy", `Could not record the reminder (${error.message}). Nothing was sent.`);
      const { data: prior, error: readErr } = await db.from(STATEMENT_REMINDERS).select("*").eq("reminder_key", key).maybeSingle();
      if (readErr || !prior) return out("busy", `This reminder is already recorded but could not be read (${readErr?.message ?? "no row"}). Nothing was sent.`);
      const p = prior as Row;
      const state = String(p.state) as ReminderState;
      const stale = state === "claimed" && now.getTime() - Date.parse(String(p.updated_at ?? p.created_at ?? "")) > STALE_CLAIM_MS;
      const attempts = Number(p.attempts ?? 1);
      if (!(state === "failed" || stale) || attempts >= MAX_ATTEMPTS) return out(state === "claimed" ? "busy" : state, str(p.detail) || "Already handled.");
      const { data: won, error: casErr } = await db.from(STATEMENT_REMINDERS)
        .update({ state: "claimed", attempts: attempts + 1, updated_at: nowIso, detail: null })
        .eq("reminder_key", key).eq("state", state).eq("updated_at", p.updated_at).select("reminder_key");
      if (casErr || !((won ?? []) as Row[]).length) return out("busy", "Another run is handling this reminder.");
    }
  }

  const noteOn = dealId ? { entity_type: "deal", entity_id: dealId } : { entity_type: "customer", entity_id: customerId };
  const settle = async (state: Exclude<ReminderState, "claimed">, detail: string, patch: Row = {}): Promise<ReminderResult> => {
    const { error } = await db.from(STATEMENT_REMINDERS).update({ state, detail, updated_at: nowIso, ...patch }).eq("reminder_key", key);
    if (error) console.error(`[statements-sweep] ${key}: could not record "${state}":`, error.message);
    if (state === "failed") {
      const { error: nErr } = await db.from("activity_log").insert({
        ...noteOn, interaction_type: "note", subject: "Bank statements reminder NOT sent",
        content: `Bank-statements reminder ${n} of ${REMINDER_AFTER_DAYS.length} did not go out: ${detail}`,
      });
      if (nErr) console.error("[statements-sweep] failure note not written:", nErr.message);
    }
    return out(state, detail);
  };

  try {
    // ── Still needed? Statements on file means there is nothing to remind about. ──
    {
      const { data, error } = await db.from("customer_documents").select("id")
        .eq("customer_id", customerId).eq("document_type", "bank_statement").neq("status", "rejected").limit(1);
      if (error) return await settle("failed", `Could not check whether bank statements are already on file (${error.message}). Nothing was sent.`);
      if (((data ?? []) as Row[]).length) return await settle("skipped", "Bank statements are on file for this merchant, so no reminder was sent.");
    }

    // ── Still a live deal? ──
    if (dealId) {
      const { data, error } = await db.from("deals").select("id, status").eq("id", dealId).maybeSingle();
      if (error || !data) return await settle("failed", `Could not read the deal this request belongs to (${error?.message ?? "not found"}). Nothing was sent.`);
      const status = String((data as Row).status);
      if (CLOSED_DEAL_STATUSES.includes(status)) return await settle("skipped", `The deal is no longer open (its status is ${status}), so no reminder was sent.`);
    }

    // ── Do Not Contact. Unreadable is a refusal too (merchantDnd.ts). ──
    const dnd = await dndRefusal(db, customerId);
    if (dnd) return await settle(dnd.code === "do_not_contact" ? "skipped" : "failed", dnd.code === "do_not_contact" ? dnd.message : `${dnd.message} Nothing was sent.`);

    // ── Has anything carrying their bank link gone out in the last 24 hours? ──
    const identity = await loadMerchantIdentity(db, { customerId });
    if (!identity.readable) return await settle("failed", `Could not read this merchant's GoHighLevel contacts (${identity.unreadableReason ?? "unknown reason"}). Nothing was sent.`);
    const cfg = await (deps.getCfg ?? getGhlConfig)(db);
    const hint = (request.ghl_contact_id as string | null) ?? null;
    const contactIds = [...new Set([hint, identity.primaryContactId, ...identity.contactIds].filter((v): v is string => !!v))];
    const found = await findExistingRequest(cfg, contactIds, now.getTime() - QUIET_HOURS * HOUR);
    if (found.kind === "unreadable") {
      return await settle("failed", `Could not tell whether the merchant was emailed about statements in the last ${QUIET_HOURS} hours — ${found.why}. Nothing was sent, so they are not emailed twice.`);
    }
    if (found.kind === "found") {
      const marker = found.recordId ? `emsg:${found.recordId}` : `msg:${found.messageId}`;
      return await settle("found_recent",
        `An email carrying this merchant's bank link went out in the last ${QUIET_HOURS} hours, so this reminder was not sent. ` +
        `GoHighLevel's record of it: ${found.recordId ? `email ${found.recordId}` : `message ${found.messageId}`}` +
        `${found.subject ? `, subject “${found.subject}”` : ""}${found.status ? `, status ${found.status}` : ""}.`,
        { ghl_message_id: marker, ghl_contact_id: found.contactId });
    }

    // ── Ours. To where the request went, when we know it. ──
    const mailed = await sendBankLinkMail(db, cfg, {
      customerId, dealId, contactId: hint ?? identity.primaryContactId ?? null,
      recipientEmail: str(request.sent_to_email) || null, build: buildStatementsReminderEmail,
    });
    if (!mailed.ok) return await settle("failed", `${mailed.why} Nothing was sent.`);

    // The email is out. What follows records it and cannot un-send it.
    const detail = `Reminder ${n} of ${REMINDER_AFTER_DAYS.length} sent to ${mailed.sendTo}.` +
      (mailed.marker ? "" : " GoHighLevel returned no message id, so delivery cannot be read back.");
    const result = await settle("sent", detail, { ghl_message_id: mailed.marker, ghl_contact_id: mailed.contactId, sent_to_email: mailed.sendTo, sent_at: nowIso });
    const { error } = await db.from("activity_log").insert({
      ...noteOn, interaction_type: "email", subject: `merchant:email — ${REMINDER_SUBJECT}`,
      content: `Sent automatically: no bank statements were on file ${n === 1 ? REMINDER_AFTER_DAYS[0] : REMINDER_AFTER_DAYS[1]} or more days after they were requested. ${detail}` +
        (mailed.marker ? ` [${mailed.marker}]` : ""),
    });
    if (error) console.warn("[statements-sweep] reminder activity log failed:", error.message);
    return result;
  } catch (e) {
    return await settle("failed", `An unexpected error (${e instanceof Error ? e.message : String(e)}). Check the merchant's conversation before reminding them by hand.`)
      .catch(() => out("failed", "An unexpected error."));
  }
}

/** One run of the sweep. Database reads only until a row is due. Never throws. */
export async function runStatementsSweep(deps: SweepDeps): Promise<SweepResult> {
  const { db } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const iso = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const result: SweepResult = {
    retries: { on: false, why: "", due: 0, results: [] },
    reminders: { on: false, why: "", candidates: 0, due: 0, results: [] },
  };

  const mode = await readSetting(db, SEND_MODE_KEY);
  const modeGate = statementsModeGate(mode.row, mode.error);
  const sw = await readSetting(db, AUTO_EMAILS_KEY);
  const retryGate = modeGate.send ? autoEmailSwitch(sw.row, sw.error, "statements_request") : modeGate;
  const remindGate = modeGate.send ? autoEmailSwitch(sw.row, sw.error, "statements_reminder") : modeGate;
  result.retries.on = retryGate.send; result.retries.why = retryGate.why;
  result.reminders.on = remindGate.send; result.reminders.why = remindGate.why;

  // ── 1. Retry requests that failed. ──
  if (retryGate.send) {
    const { data, error } = await db.from(STATEMENT_REQUESTS).select("*")
      .eq("state", "failed").lt("attempts", MAX_ATTEMPTS).gte("created_at", iso(RETRY_FOR_DAYS * DAY))
      .order("updated_at", { ascending: true }).limit(50);
    if (error) {
      result.retries.why = `the failed requests could not be read (${error.message})`;
    } else {
      const due = ((data ?? []) as Row[]).filter((r) => retryDue(r, now) && str(r.customer_id) && str(r.document_id)).slice(0, MAX_RETRIES_PER_RUN);
      result.retries.due = due.length;
      for (const r of due) {
        // ensureStatementsRequest re-opens the failed row itself (compare-and-swap),
        // counts the attempt, and looks for an email that did go out before sending.
        const o = await ensureStatementsRequest({ db, getCfg: deps.getCfg, now: deps.now }, {
          customerId: String(r.customer_id), documentId: String(r.document_id), docName: (r.doc_name as string | null) ?? null,
          signedAt: (r.signed_at as string | null) ?? null, contactId: (r.ghl_contact_id as string | null) ?? null,
          via: "statements-sweep:retry",
        });
        result.retries.results.push({ requestKey: String(r.request_key), state: o.state, detail: o.detail });
      }
    }
  }

  // ── 2. Reminders. ──
  if (remindGate.send) {
    const oldest = (REMINDER_AFTER_DAYS[1] + LAST_REMINDER_WINDOW_DAYS) * DAY;
    const { data, error } = await db.from(STATEMENT_REQUESTS).select("*")
      .in("state", ["sent", "found_existing"]).gte("sent_at", iso(oldest)).lte("sent_at", iso(REMINDER_AFTER_DAYS[0] * DAY))
      .order("sent_at", { ascending: true }).limit(200);
    if (error) {
      result.reminders.why = `the statements requests could not be read (${error.message})`;
      return result;
    }
    const requests = (data ?? []) as Row[];
    result.reminders.candidates = requests.length;
    if (!requests.length) return result;

    // Who has already been reminded? Unreadable = nobody is emailed this hour.
    const { data: done, error: doneErr } = await db.from(STATEMENT_REMINDERS).select("*")
      .in("request_key", requests.map((r) => String(r.request_key)));
    if (doneErr) {
      result.reminders.why = `the reminder record could not be read (${doneErr.message}), so nobody was reminded`;
      return result;
    }
    const byKey = new Map(((done ?? []) as Row[]).map((r) => [String(r.reminder_key), r]));

    const due: Array<{ request: Row; n: ReminderNo }> = [];
    for (const request of requests) {
      const n = reminderDue(request.sent_at, now);
      if (!n) continue;
      const requestKey = String(request.request_key);
      const mine = byKey.get(reminderKey(requestKey, n));
      if (mine) {
        const state = String(mine.state);
        const stale = state === "claimed" && now.getTime() - Date.parse(String(mine.updated_at ?? "")) > STALE_CLAIM_MS;
        if (!(state === "failed" || stale) || Number(mine.attempts ?? 1) >= MAX_ATTEMPTS) continue;
      }
      // Our own earlier reminder inside the quiet day: wait, without asking GoHighLevel.
      const earlier = n === 2 ? byKey.get(reminderKey(requestKey, 1)) : undefined;
      const earlierAt = Date.parse(str(earlier?.sent_at));
      if (Number.isFinite(earlierAt) && now.getTime() - earlierAt < QUIET_HOURS * HOUR) continue;
      due.push({ request, n });
    }
    result.reminders.due = due.length;
    for (const { request, n } of due.slice(0, MAX_REMINDERS_PER_RUN)) {
      result.reminders.results.push(await sendStatementsReminder(deps, request, n));
    }
  }
  return result;
}
