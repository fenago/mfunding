import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BoltIcon, ArrowPathIcon, ChevronDownIcon, PhoneIcon, MagnifyingGlassIcon, XMarkIcon, StarIcon as StarOutline } from "@heroicons/react/24/outline";
import { StarIcon as StarSolid } from "@heroicons/react/24/solid";
import { BEFORE_SEND_STATUSES, EARLY_LINK_CARD, EARLY_LINK_UNREADABLE_NOTE, isLinkVerdict, LINK_QUEUE_CARD } from "../../lib/applicationSendVerdict";
import { getOpenDealsForQueue, updateDealStatus, fetchHandoffStates, fetchQueueApplicationEvidence, fetchDialOrigins, originKeyToLeadSource, setHandoffDropFlag, STIPS_PENDING_STATUSES, type QueueDeal, type HandoffState } from "../../services/dealService";
import { useUserProfile } from "../../context/UserProfileContext";
import { useDealPins } from "../../hooks/useDealPins";
import useIsProcessor from "../../hooks/useIsProcessor";
import { DEAL_STATUS_CONFIG } from "../../types/deals";
import type { LostReason } from "../../types/deals";
import ParkReasonPicker from "../shared/ParkReasonPicker";
import supabase from "../../supabase";
import { dateKeyET, timeET } from "../../utils/time";
import { sourceMeta, SOURCE_TONE_CLASS, type SourceTone } from "../../lib/sourceLabel";
import { handoffState, spokeAttribution } from "../../lib/realtimeLeads";
import LeadGradeChip from "./LeadGradeChip";
import MerchantLinks from "./MerchantLinksMenu";
import RequestBankStatements from "./RequestBankStatements";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Urgency {
  rank: number;
  badge: string;
  why: string;
  /** ISO timestamp that drives the card's age + the intra-rank sort. */
  since: string;
  tone: string;
  /** When set, the card corner shows a LIVE speed-to-lead countdown to this ISO
   * timestamp ("⏱ 4:32 left"), flipping to "SLA MISSED — call anyway" past it. */
  countdownDue?: string;
  /** The merchant's OWN stated best time to reach them ("4:00PM CST").
   *
   * On a real-time lead this directly contradicts the 5-minute clock, and the
   * contradiction is real, not a bug: the vendor promises speed-to-lead, but the
   * merchant told us when they can actually talk. Cold-calling someone at 9am who
   * said "reach me at 4pm" burns the lead to satisfy a stopwatch.
   *
   * So the 5-minute window is for an EMAIL, and the phone call goes at THIS time.
   * The card has to show both or the closer can only obey one of them. */
  callWindow?: string;
  /** Force the lane instead of deriving it from rank. Needed where rank and lane
   *  genuinely disagree: a SNOOZED callback is low-urgency (so, a low rank) but it is
   *  emphatically not "new work" — nobody should make first contact with it, it's a
   *  promise already made. Deriving lane from rank alone can't express that. */
  lane?: Lane;
  /** 7+ call attempts, never a conversation — the card offers one-click "move to
   *  long-term nurture" so the board stops carrying leads that never pick up. */
  nurtureFlag?: boolean;
}

/**
 * The merchant's answer to "What is the best time to reach you?", straight from the
 * vendor's email (the intake parks the raw answers in deals.lead_qual). Free text and
 * inconsistent by nature — "4:00PM CST", "10am PST" — so it is displayed, never
 * parsed into a timestamp. A human reads it and dials accordingly.
 */
function bestTimeToCall(deal: QueueDeal): string | undefined {
  const q = (deal as unknown as { lead_qual?: Record<string, unknown> | null }).lead_qual;
  const raw = q && typeof q === "object" ? q["best_time"] : null;
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s || /^(n\/?a|none|any|anytime)$/i.test(s)) return undefined;
  return s;
}

/**
 * The two lanes of My Day. `followup` = a deal already in motion that needs
 * chasing (stips, replies, offers, silent funders). `new` = first-touch work
 * (real-time leads on the clock, warm/new leads never contacted).
 */
type Lane = "followup" | "new";

// mm:ss countdown from a millisecond delta.
function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const WARM = new Set(["warm", "warmer"]);
const HOT = new Set(["hot", "hottest"]);

// Stages where the stips are still OUTSTANDING — shared with the Calendar page
// (dealService.STIPS_PENDING_STATUSES) so the two surfaces can never disagree.
const STIPS_PENDING = STIPS_PENDING_STATUSES;

// Whole days between the merchant's promised date (a YYYY-MM-DD `date` column,
// so it carries no timezone) and today. Positive = the promise is PAST due.
function daysPastPromise(promised: string, now: number): number | null {
  const [y, m, d] = promised.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const due = new Date(y, m - 1, d).setHours(0, 0, 0, 0);
  const today = new Date(now).setHours(0, 0, 0, 0);
  return Math.round((today - due) / DAY);
}

// Ranking rules — the order here IS the priority (0 = most urgent). A deal that
// matches none of these never enters the queue.
// Exported for tests: the precedence rules here (especially the email-clock-vs-
// callback guard below) are behavior we need to be able to prove without a browser.
export function classify(deal: QueueDeal, now: number): Urgency | null {
  // ⚠ `?? []` ON A FAILED READ IS AN ACCUSATION. If the submissions embed didn't
  // come back, an empty array makes `anyResponded` false, which becomes "Submitted
  // 48h+ ago, still silent" — aimed at a FUNDER, a business relationship rather
  // than a merchant. So keep "we couldn't read it" (undefined) distinct from "we
  // read it and there are none" (an array), and let only the latter accuse anyone.
  const subsReadable = Array.isArray(deal.submissions);
  const subs = deal.submissions ?? [];
  const responded = subs.filter((s) => s.response_at);
  const anyResponded = responded.length > 0;

  // ── A DEAL THAT HAS NOT REACHED "APPLICATION SENT" BUT ALREADY HOLDS A LINK ──
  // A merchant who starts on the website has an application link while the deal
  // is still a new lead. Every early-stage card below has to know, or it tells
  // staff to "make first contact" with — or "send the application" to — someone
  // who is partway through it (src/lib/applicationSendVerdict.ts owns the words).
  //   earlyCard  a link exists: this is what the call is about
  //   earlyNote  a sentence to add to a card that keeps its own headline:
  //              the link's state, or — when the read FAILED — that we could
  //              not tell. A failed read is never "no link".
  const earlyVerdict = BEFORE_SEND_STATUSES.includes(deal.status) && isLinkVerdict(deal.early_link) ? deal.early_link : null;
  const earlyCard = earlyVerdict && earlyVerdict !== "link_unreadable" ? EARLY_LINK_CARD[earlyVerdict] : null;
  const earlyNote = earlyCard ? ` ${earlyCard.why}` : earlyVerdict === "link_unreadable" ? ` ${EARLY_LINK_UNREADABLE_NOTE}` : "";

  // 0 — a HOT Synergy lead. Top of the board.
  //
  // The two products are NOT the same job, and telling a closer the wrong one wastes
  // the lead:
  //
  //   LIVE TRANSFER — the vendor is warm-handing the merchant to you ON THE PHONE.
  //                   They are already on the line. There is nothing to "call back"
  //                   and no clock; the call IS the event. Pick up.
  //   REAL-TIME     — email only. Nobody is on the phone. You have 5 minutes to call
  //                   them, and the countdown is real.
  //
  // We can finally tell them apart: Synergy sends real-time leads from a distinctly
  // named account ("… (Real Time)" / "(RT)"), which the intake reads off the From
  // name, the subject, or the body's "Select the Company or Agent" field. So a live
  // transfer now arrives with first_call_due_at = NULL, on purpose — which is exactly
  // why this branch must NOT require a due date to fire.
  const isLiveTransfer = deal.lead_source === "live_transfer";
  const isRealtime = deal.lead_source === "realtime_appt";

  // ── A SCHEDULED CALLBACK OUTRANKS EVERYTHING, but only once it's DUE. ──
  //
  // "Call me at 4pm" is the most common real-time outcome, and the app used to have no
  // answer for it: the lead sat in the queue screaming CALL NOW all day, which teaches
  // a team to ignore red badges — the exact opposite of what a speed-to-lead queue is
  // for. Now it goes quiet until the merchant's time, then comes back at the very top.
  const cbMs = deal.callback_at ? Date.parse(deal.callback_at) - now : null;

  // ── THE PRECEDENCE TRAP: a future callback must NOT swallow the 5-minute email
  // clock on a brand-new lead. ──
  //
  // The intake now auto-schedules callback_at from the merchant's stated best time
  // ("4:00PM CST" → today 5:00 PM ET) the moment a real-time lead is created. If the
  // snooze branch below ran first — as it used to — that brand-new lead would go
  // QUIET until 4pm and the rank-0 EMAIL-NOW card (the 5-minute speed-to-lead window
  // we literally pay Synergy for) would never show. Silent, plausible, and it kills
  // speed-to-lead on exactly the leads that carry a stated call time, i.e. all of them.
  //
  // So: while the lead is untouched (status new, no attempt logged) and its email
  // clock exists, the first-touch branches fire FIRST and the card states the whole
  // plan (email now · call at their time — it's on the calendar). The moment an
  // attempt is logged, first_attempt_at is set, this guard drops away, and the
  // normal callback snooze/resurface takes over. A callback that is already DUE
  // (cbMs <= 0) is never bypassed — "call them now" and "email now" agree.
  // Covers BOTH untouched first-touch cases, because they both lost to the snooze:
  //  · real-time: the 5-minute EMAIL clock must show even with a 4pm callback booked;
  //  · live transfer: the merchant is being warm-handed RIGHT NOW — a future callback
  //    auto-booked from their "best time" field must not hide "THEY'RE ON THE LINE".
  //    This exact miss happened on MF-2026-0031 (Allman Homes): transferred at
  //    10:21 AM, best_time said "10am", the scheduler booked tomorrow 10am, and the
  //    board sat quiet while the phone rang.
  const emailClockFirst =
    deal.status === "new" && !deal.first_attempt_at &&
    (!!deal.first_call_due_at || deal.lead_source === "live_transfer") &&
    cbMs !== null && cbMs > 0;

  if (cbMs !== null && !emailClockFirst) {
    // ── CALLBACK HONESTY: who scheduled this? ──
    // 'closer_promised' — a human told the merchant "I'll call you at 2". A real
    //   commitment: red when due, and it NEVER expires on its own.
    // 'merchant_stated' — a machine booked the vendor form's "best time to reach
    //   you". A WINDOW, not a promise: amber while the window is open, quietly
    //   downgraded once it's clearly missed, auto-expired at end of its ET day
    //   (callback-calendar-sync). Calling it "you promised" would be a lie, and
    //   lying red badges are how closers learn to ignore red badges.
    const merchantStated = deal.callback_source === "merchant_stated";
    // "📅 on calendar": the GHL appointment reflects THIS exact instant. A stale
    // tick after a reschedule would be a lie, so it compares values, not existence
    // (callback_synced_at stores the synced instant — see the migration comment).
    const onCalendar = !!deal.callback_ghl_event_id && !!deal.callback_synced_at &&
      Date.parse(deal.callback_synced_at) === Date.parse(deal.callback_at!);
    if (cbMs > 0) {
      // SNOOZED. Deliberately calm and deliberately still visible — scheduled work
      // should never vanish from the board entirely. The copy tells the truth about
      // provenance: an auto-booked window is not a promise anyone made.
      return {
        rank: 6.8,
        badge: `🕐 ${merchantStated ? "Their window" : "Callback"} at ${timeET(deal.callback_at!)}${onCalendar ? " · 📅 on calendar" : ""}`,
        why: merchantStated
          ? `Their stated best time — auto-scheduled from the lead${bestTimeToCall(deal) ? ` (they said "${bestTimeToCall(deal)}")` : ""}. It'll surface when the window opens — nothing to do until then.`
          : `You promised to call at ${timeET(deal.callback_at!)}. It'll jump to the top of My Day when it's due — nothing to do until then.`,
        since: deal.created_at,
        tone: "amber",
        lane: "followup",
      };
    }
    if (merchantStated) {
      const overdueMs = -cbMs;
      if (overdueMs < 3 * HOUR) {
        // Window OPEN: a good time to dial, not a broken promise. Above routine
        // follow-ups, below anything red.
        const stated = bestTimeToCall(deal);
        return {
          rank: 2.5,
          badge: "🕐 Their stated window is open",
          why: `Their stated window is open${stated ? ` (they said "${stated}")` : ` (${timeET(deal.callback_at!)})`} — good time to try them.`,
          since: deal.callback_at!,
          tone: "amber",
          callWindow: stated,
          lane: "followup",
        };
      }
      // Window MISSED (3h+). Quiet — end-of-day the sweep clears it with a note.
      return {
        rank: 6.5,
        badge: "🕐 Stated window missed",
        why: `Their window was ${timeET(deal.callback_at!)} — missed. Try them anyway or reschedule.`,
        since: deal.callback_at!,
        tone: "amber",
        callWindow: bestTimeToCall(deal),
        lane: "followup",
      };
    }
    return {
      rank: 0,
      badge: "☎️ CALLBACK DUE — CALL THEM NOW",
      why: `You promised to call at ${timeET(deal.callback_at!)} — that time has come. This is the call they agreed to take.`,
      since: deal.callback_at!,
      tone: "red",
      callWindow: bestTimeToCall(deal),
    };
  }

  // ── TRIED, NOBODY ANSWERED. ──
  //
  // We responded IN TIME — a merchant not picking up does not make us slow — so this
  // must NOT keep shouting "SLA MISSED". It says what's true: you tried N times, try
  // again. Speed-to-lead is already banked in first_attempt_at.
  // ── THE 7-CALL CAP: flagged for closure. ──
  // Seven dials without one confirmed conversation is the board telling the
  // truth: this merchant is not picking up. The card stops asking for an 8th
  // call and offers the off-ramp instead — one click to long-term nurture
  // (Sequence C keeps working them by email at zero closer cost) so My Day
  // stays a list of winnable work, not a graveyard.
  if (deal.status === "new" && !deal.contacted_at && (deal.contact_attempts ?? 0) >= 7) {
    return {
      rank: 8.5,
      badge: `🏁 Tried ${deal.contact_attempts}× — flag for nurture`,
      why: `${deal.contact_attempts} call attempts and never a confirmed conversation. Move them to long-term nurture — the email sequence keeps the door open and your board stays workable.`,
      since: deal.last_attempt_at ?? deal.first_attempt_at ?? deal.created_at,
      tone: "gray",
      lane: "followup",
      nurtureFlag: true,
    };
  }

  if (deal.status === "new" && deal.first_attempt_at && !deal.contacted_at) {
    const tries = deal.contact_attempts ?? 1;
    return {
      rank: 3.2,
      badge: `📵 Tried ${tries}× · no confirmed conversation`,
      // The attempt may be a GHL dial the system couldn't grade (no duration recorded),
      // so never assert "nobody picked up" as fact — the owner's PRB call was answered
      // and this card called it a no-answer. State what is KNOWN and how to correct it.
      why: `You reached out${deal.first_call_due_at && Date.parse(deal.first_attempt_at) <= Date.parse(deal.first_call_due_at) ? " inside the SLA" : ""} — no confirmed conversation logged. If you spoke to them, tap Reached (or Call back and say so). Otherwise try again.${earlyNote}`,
      since: deal.last_attempt_at ?? deal.first_attempt_at,
      tone: "amber",
      callWindow: bestTimeToCall(deal),
      // FOLLOW-UP, not "new": first touch means NEVER touched. A lead dialed three
      // times is a chase — the owner found a 3-attempt, 58-minutes-worked lead still
      // parked under "NEW WORK · FIRST TOUCH", which makes the lane label a lie.
      lane: "followup",
    };
  }

  // ── REACHED, BUT THE STAGE NEVER MOVED. ──
  // A confirmed conversation happened (contacted_at is set — Reached button or a
  // ≥30s GHL call) but the deal still says "new" because nobody advanced it. The
  // branches below assume UNTOUCHED and would scream "FIRST TOUCH / THEY'RE ON THE
  // LINE / EMAIL OVERDUE" at a merchant we spoke to yesterday — the owner found
  // three of these parked in New Work at once. Say what's true instead: you
  // reached them, the pipeline is lying, move the stage.
  if (deal.status === "new" && deal.contacted_at) {
    return {
      rank: 3.1,
      badge: "✅ Reached — stage never moved",
      why: `You spoke to them ${ago(deal.contacted_at, now)} but the deal is still parked in "new". Open it and advance the stage (or park it) so the board tells the truth.${earlyNote}`,
      since: deal.last_attempt_at ?? deal.contacted_at,
      tone: "amber",
      callWindow: bestTimeToCall(deal),
      lane: "followup",
    };
  }

  if (deal.status === "new" && !deal.first_attempt_at && HOT.has(deal.temperature ?? "") && (deal.first_call_due_at || isLiveTransfer)) {
    if (isLiveTransfer) {
      return {
        rank: 0,
        badge: "🔴 LIVE TRANSFER — THEY'RE ON THE LINE",
        why: `The vendor is transferring this merchant to you right now. Take the call — there is no callback window, this is the conversation.${earlyNote}`,
        since: deal.created_at,
        tone: "red",
        // No countdown, deliberately. Nothing is expiring; they are on the phone.
        // Their stated time still shows: if the handoff drops or they don't pick up,
        // that's when to try them back.
        callWindow: bestTimeToCall(deal),
      };
    }
    // REAL-TIME. Two instructions, and they are NOT the same instruction:
    //
    //   1. EMAIL them inside 5 minutes. Speed-to-lead is what we're paying Synergy
    //      for, and an email can go out at any hour without ambushing anyone.
    //   2. CALL them at the time THEY gave us. Every one of these leads answers
    //      "best time to reach you" — 4:00PM CST, 10am PST. Dialing a merchant at
    //      9am who asked for 4pm burns the lead to satisfy a stopwatch.
    //
    // The clock is therefore an EMAIL clock, and it says so. Previously it read
    // "CALL NOW", which put the closer in direct conflict with the merchant's own
    // stated availability and gave them no way to satisfy both.
    const dueMs = deal.first_call_due_at ? Date.parse(deal.first_call_due_at) - now : 0;
    const bestTime = bestTimeToCall(deal);
    // The whole plan on one card (see emailClockFirst above): when the intake has
    // already booked their stated time as a callback, say so — EMAIL NOW, then the
    // call is at a known ET instant, and it's on (or heading to) the closer's
    // GHL calendar. Only claim "on your calendar" when the sync has actually
    // confirmed THIS instant; freshly-set callbacks ride the 5-min sweeper.
    const plannedCall = emailClockFirst
      ? (() => {
          const onCal = !!deal.callback_ghl_event_id && !!deal.callback_synced_at &&
            Date.parse(deal.callback_synced_at) === Date.parse(deal.callback_at!);
          return `then call at ${timeET(deal.callback_at!)} — ${onCal ? "on your calendar" : "calendar sync pending"}`;
        })()
      : null;
    return {
      rank: 0,
      badge: dueMs > 0 ? `⏱ REAL-TIME · EMAIL NOW · ${countdown(dueMs)}` : "⏱ REAL-TIME · EMAIL OVERDUE",
      why: dueMs > 0
        ? `Nobody is on the phone. EMAIL NOW inside the 5-minute window, ${plannedCall ?? (bestTime ? `then call at ${bestTime} — the time they asked for` : "then call them")}.${earlyNote}`
        : `Past the 5-minute email window — send it now, ${plannedCall ?? (bestTime ? `and call at ${bestTime} (their stated time)` : "then call them")}.${earlyNote}`,
      since: deal.created_at,
      tone: "red",
      countdownDue: isRealtime ? deal.first_call_due_at ?? undefined : undefined,
      callWindow: bestTime,
    };
  }

  // 1 — a funder replied, but the deal is still parked in Submitted.
  if (deal.status === "submitted_to_funder" && anyResponded) {
    const since = responded.map((s) => s.response_at as string).sort()[0];
    return { rank: 1, badge: "💬 Funder replied", why: "A funder responded — pull the offer in.", since, tone: "emerald" };
  }
  // 2 — the merchant wrote back within the last 3 days: read + act.
  if (deal.merchant_reply_at && now - Date.parse(deal.merchant_reply_at) < 3 * DAY) {
    return { rank: 2, badge: "💬 Merchant replied", why: deal.merchant_reply_summary || "The merchant wrote back — read + act.", since: deal.merchant_reply_at, tone: "emerald" };
  }
  // 3 — offer received, sitting >24h without being presented.
  if (deal.status === "offer_received" && deal.offer_received_at && now - Date.parse(deal.offer_received_at) > DAY) {
    return { rank: 3, badge: "📄 Present offers", why: "Offer in hand 24h+ — get it in front of them.", since: deal.offer_received_at, tone: "amber" };
  }
  // 3.5 / 4.5 / 6.9 — the merchant COMMITTED to a date for their bank statements
  // (captured in the playbook's docs step) and the stips still aren't in. A broken
  // promise is the loudest chase signal we have, so it outranks a generic "docs
  // stale" card; a promise that's due today (or still ahead) rides softer.
  if (deal.stips_promised_by && STIPS_PENDING.has(deal.status)) {
    const late = daysPastPromise(deal.stips_promised_by, now);
    if (late !== null) {
      const since = new Date(deal.stips_promised_by.slice(0, 10) + "T12:00:00").toISOString();
      if (late > 0) {
        return {
          rank: 3.5,
          badge: `📎 Promised statements ${late} day${late === 1 ? "" : "s"} ago`,
          why: "They committed to a date and it passed — call and hold them to it.",
          since,
          tone: "red",
        };
      }
      if (late === 0) {
        return { rank: 4.5, badge: "📎 Statements promised TODAY", why: "They said today — check in before the day gets away.", since, tone: "amber" };
      }
      return {
        rank: 6.9,
        badge: `📎 Statements due in ${-late} day${late === -1 ? "" : "s"}`,
        why: "They committed to a date — nothing to chase yet, just keep it warm.",
        since: deal.updated_at ?? deal.created_at ?? since,
        tone: "blue",
      };
    }
  }

  // 3 — a docs stage stalled 3+ days.
  const staleCol: Record<string, keyof QueueDeal> = {
    application_sent: "application_sent_at",
    docs_collected: "docs_collected_at",
    bank_statements: "bank_statements_at",
  };
  // ⚠ These are stage timestamps, and `deals_stamp_stage_timestamps` can back-fill
  // them from a single status write — so a card DRAGGED in GHL starts this 3-day
  // chase clock on work that may never have happened. Where we have evidence that
  // nothing was actually sent, the clock is measuring the wrong thing entirely and
  // the case below issues the real instruction ("send the application") instead of
  // chasing stips for a document the merchant never received.
  //
  // An application that went out as a LINK has no stips to chase until the
  // merchant finishes it, so its 3-day card says what is actually stuck (the
  // link verdict's own sentence) — and where the link verdict is not a chase at
  // all (a dead link, a link never emailed, a link read that failed) the clock
  // is skipped the same way it is for never_sent.
  const linkCard = deal.status === "application_sent" && isLinkVerdict(deal.send_evidence) ? LINK_QUEUE_CARD[deal.send_evidence] : null;
  const skipStaleClock = deal.status === "application_sent" && (deal.send_evidence === "never_sent" || (linkCard !== null && !linkCard.chase));
  if (deal.status in staleCol && !skipStaleClock) {
    const ts = deal[staleCol[deal.status]] as string | null;
    if (ts && now - Date.parse(ts) > 3 * DAY) {
      if (linkCard) {
        return { rank: 4, badge: "⏰ Application stale", why: `No movement in 3+ days. ${linkCard.why}`, since: ts, tone: "red" };
      }
      return { rank: 4, badge: "⏰ Docs stale", why: "No movement in 3+ days — chase the stips.", since: ts, tone: "red" };
    }
  }
  // 4 — submitted 48h+ ago and no funder has responded yet.
  if (deal.status === "submitted_to_funder" && deal.submitted_at && subsReadable && !anyResponded && now - Date.parse(deal.submitted_at) > 2 * DAY) {
    return { rank: 5, badge: "📤 Nudge funders", why: "Submitted 48h+ ago, still silent — nudge them.", since: deal.submitted_at, tone: "blue" };
  }
  // 5 — a new lead. It surfaces IMMEDIATELY: a just-created lead is the very
  // definition of "needs first contact", so it must never be invisible while it
  // ages (that hid brand-new leads from the closer AND admins for up to an hour).
  // Temperature only sets the badge/urgency. (Hot leads are caught by rank 0.)
  if (deal.status === "new" && deal.created_at) {
    // THEY ALREADY HOLD AN APPLICATION LINK (started on the website). This is not
    // "a new lead": it is a merchant partway through — or finished with — the
    // application, and the call is about THAT. Rank 5.5: with the warm leads,
    // still first-touch work (nobody has spoken to them), so it stays in New Work.
    if (earlyCard) {
      return { rank: 5.5, badge: earlyCard.badge, why: earlyCard.why, since: deal.created_at, tone: earlyCard.tone };
    }
    const warm = WARM.has(deal.temperature ?? "");
    return warm
      ? { rank: 5.5, badge: "🌤️ Warm lead — call now", why: `Purchased/qualified lead — these decay fast, call now.${earlyNote}`, since: deal.created_at, tone: "amber" }
      : { rank: 6, badge: "🆕 New lead — make first contact", why: `Newly created lead — make first contact.${earlyNote}`, since: deal.created_at, tone: "gray" };
  }
  // 6 — CATCH-ALL: any OTHER open deal (terminal statuses are already filtered
  // out upstream in getOpenDealsForQueue) is still being actively worked, so it
  // must NEVER silently drop off My Day mid-funnel — that's the bug where a lead
  // moved to "contacted" (or qualifying, docs, etc.) disappeared from the queue.
  // Give each stage a nudge; anything unmapped still shows as low-priority
  // "in progress" so nothing open is ever invisible.
  // These cards exist to say "this stage has stalled", and the intra-rank tiebreak
  // (oldest `since` floats up) is what surfaces neglect. So prefer a GENUINE work
  // stamp — the newest dial/reach/conversation — over updated_at, which any
  // background job or unrelated field edit bumps. updated_at stays as the fallback
  // for a deal nobody has dialed yet (there it's the stage move that landed it
  // here), then created_at.
  const worked = [deal.last_attempt_at, deal.contacted_at, deal.spoke_at]
    .filter((v): v is string => !!v)
    .map((v) => Date.parse(v))
    .filter((n) => !Number.isNaN(n));
  const since = worked.length
    ? new Date(Math.max(...worked)).toISOString()
    : (deal.updated_at ?? deal.created_at);
  switch (deal.status) {
    case "contacted":
      // A link they already hold is the next conversation — qualifying still
      // happens on that call, but "you have an application open" is the opener.
      if (earlyCard) return { rank: 7, badge: earlyCard.badge, why: earlyCard.why, since, tone: earlyCard.tone };
      return { rank: 7, badge: "☎️ Qualify this lead", why: `You've made contact — run the 3 qualifiers and move them forward.${earlyNote}`, since, tone: "blue" };
    case "qualifying":
      // "Send the application" to a merchant who already has one is a SECOND
      // application. With a link on record the card follows the link; when the
      // link read failed, the headline stops short of "send" and says why.
      if (earlyCard) return { rank: 7, badge: earlyCard.badge, why: earlyCard.why, since, tone: earlyCard.tone };
      if (earlyVerdict === "link_unreadable") {
        return { rank: 7, badge: "📋 Application is next — check first", why: `Qualified — the application is the next step. ${EARLY_LINK_UNREADABLE_NOTE}`, since, tone: "amber" };
      }
      return { rank: 7, badge: "📋 Send the application", why: "Qualified — get the app + upload link out while they're warm.", since, tone: "blue" };
    // ── THE INSTRUCTION HAS TO MATCH WHAT ACTUALLY HAPPENED ──────────────────
    // This case is where a false claim stops being a screen and becomes a phone
    // call. It used to read `status === "application_sent"` and NOTHING else — no
    // document evidence, no phantom check — so MF-2026-0363 (Joyce Derian) would
    // have put "chase her for the signature" on a setter's day for an application
    // she was never sent. The stamp came from a card being dragged in GHL 27
    // seconds after a draft was opened; no document was ever created.
    //
    // `send_evidence` is the ONE definition (deal_send_evidence(), shared with the
    // eight badge surfaces) — never a local rule. undefined = nobody asked.
    case "application_sent": {
      // The application went out as a LINK (or the link record could not be
      // read). No e-sign document exists until the merchant finishes, so the
      // document verdict alone would say "never sent" and issue a re-send.
      // src/lib/applicationSendVerdict.ts owns these sentences.
      if (linkCard) {
        return { rank: 7, badge: linkCard.badge, why: linkCard.why, tone: linkCard.tone, since };
      }
      switch (deal.send_evidence) {
        // Nothing was sent. The work isn't chasing a signature, it's SENDING the
        // application — a different action, so it gets a different card rather
        // than a softened version of the wrong one.
        case "never_sent":
          return {
            rank: 7, badge: "📤 Send the application", tone: "amber", since,
            why: "The stage says application sent, but no document ever reached this merchant — send it before chasing anything.",
          };
        // We asked and could not establish it. Do NOT silently pick either task:
        // telling someone to chase is as wrong as telling them to re-send.
        case "unknown_stale":
        case "unknown_unreadable":
          return {
            rank: 7, badge: "✍️ Chase the signed app", tone: "blue", since,
            why: "Application sent — nudge them to sign. (We could not verify the document itself; check before telling them it was sent.)",
          };
        default:
          return { rank: 7, badge: "✍️ Chase the signed app", why: "Application sent — nudge them to sign so you can package it.", since, tone: "blue" };
      }
    }
    case "docs_collected":
    case "bank_statements":
      return { rank: 7, badge: "📎 Collect the stips", why: "Docs started — get the rest (bank statements/ID) and submit.", since, tone: "blue" };
    case "offer_presented":
      return { rank: 7, badge: "🤝 Close the offer", why: "Offer's in front of them — close it.", since, tone: "amber" };
    case "offer_accepted":
      return { rank: 7, badge: "📝 Push to funding", why: "Accepted — drive it to funded.", since, tone: "amber" };
    default:
      return { rank: 8, badge: "🔧 In progress", why: "Open deal — keep it moving.", since, tone: "gray" };
  }
}

// ── LANE CLASSIFICATION ─────────────────────────────────────────────────────
// The single place that decides which lane an item lands in. It reads ONLY the
// rank produced by classify() above, so the lanes can never drift from the
// ranking: add a rank there, add it here, done. Anything unmapped falls into
// "followup" (an open deal we're already working is the safe default — a new
// lead is always rank 0 / 5.5 / 6 and explicitly listed).
//
//   rank 0   🔴 CALL NOW / LIVE TRANSFER / REAL-TIME  → new       (first touch, on the clock)
//   rank 0   ☎️ Callback DUE — they asked for now     → new       (a promise coming due)
//   rank 1   💬 Funder replied                        → followup
//   rank 2   💬 Merchant replied                      → followup
//   rank 3   📄 Present offers                        → followup
//   rank 3.2 📵 No answer — tried N×                  → new       (SLA banked; try again)
//   rank 3.5 📎 Promised statements N days ago        → followup  (broken commitment — loudest chase)
//   rank 4   ⏰ Docs stale                            → followup  (chase the stips)
//   rank 4.5 📎 Statements promised TODAY             → followup
//   rank 5   📤 Nudge funders                         → followup
//   rank 5.5 🌤️ Warm lead — call now                 → new       (never contacted)
//   rank 6   🆕 New lead — make first contact         → new       (never contacted)
//   rank 6.8 🕐 Callback SNOOZED until their time     → followup  (lane forced: not new work)
//   rank 6.9 📎 Statements due in N days              → followup  (scheduled, soft)
//   rank 7   ☎️/📋/✍️/📎/🤝/📝 active-stage nudges     → followup  (incl. "Collect the stips")
//   rank 8   🔧 In progress                           → followup
const NEW_WORK_RANKS = new Set([0, 5.5, 6]);

function laneOf(u: Urgency): Lane {
  return u.lane ?? (NEW_WORK_RANKS.has(u.rank) ? "new" : "followup");
}

const toneChip: Record<string, string> = {
  emerald: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300",
  red: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300",
  gray: "bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300",
};

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * Does this deal match what the user typed?
 *
 * Searches EVERYTHING a human might half-remember about a merchant, because that is the
 * actual use case: "I'm looking for someone named Nguyen or something like that". They
 * won't recall whether Nguyen was the contact or the business, and they certainly won't
 * recall the deal number — so every field is fair game: contact name, business name, deal
 * number, phone, email.
 *
 * Punctuation- and space-insensitive, so "KL Breen" finds "K.L. Breen Builders Inc" and
 * "5618560232" finds "+1 (561) 856-0232". Multi-word queries must match ALL words but in
 * ANY field ("nguyen auto" finds Nguyen at Auto Repair), which is what makes a half-
 * remembered search actually land.
 */
function matchesQuery(d: QueueDeal, q: string): boolean {
  if (!q.trim()) return true;
  const c = d.customer;
  const hay = [
    c?.first_name, c?.last_name, c?.business_name, c?.email, c?.phone,
    d.deal_number, d.status, d.lead_source,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    // Strip punctuation so "K.L." matches "kl" and "(561) 856-0232" matches "5618560232".
    .replace(/[^a-z0-9@]+/g, " ");
  const flat = hay.replace(/\s+/g, "");

  return q
    .toLowerCase()
    .replace(/[^a-z0-9@\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word) || flat.includes(word.replace(/\s+/g, "")));
}

/** One exclusive chip group: exactly one option active; the "all" option renders
 *  as the quiet default. Generic over the union type so each filter keeps its own. */
function FilterChips<T extends string>({
  value, onPick, options,
}: { value: T; onPick: (v: T) => void; options: [T, string][] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onPick(v)}
          className={`px-2 py-0.5 rounded-full border font-medium transition-colors ${
            value === v
              ? "bg-mint-green/20 border-mint-green text-emerald-700 dark:text-emerald-300"
              : "border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:border-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
          }`}
        >
          {label}
        </button>
      ))}
    </span>
  );
}

function nameOf(d: QueueDeal): string {
  return (
    d.customer?.business_name ||
    [d.customer?.first_name, d.customer?.last_name].filter(Boolean).join(" ") ||
    d.deal_number ||
    "Lead"
  );
}

// Compact deal size for the card ("$25K ask"). Omitted entirely when there's no
// requested amount on the row.
function amountOf(d: QueueDeal): string | null {
  const a = d.amount_requested;
  if (!a || a <= 0) return null;
  return a >= 1000 ? `$${Math.round(a / 1000)}K ask` : `$${a} ask`;
}

// How long an item may sit at its `since` timestamp before it's "overdue". Keyed
// off the classification rank so we don't re-derive the situation: funder/merchant
// replies go stale fast (4h), a new/warm lead must be worked within the hour, and
// the active-stage nudges (rank 7) get a full business day. Ranks with their own
// clock (rank 0's countdown) or that are already time-gated in classify() (offers,
// stale docs, silent funders) return null — no separate overdue flag.
function slaMs(rank: number): number | null {
  if (rank === 1 || rank === 2) return 4 * HOUR;
  if (rank === 5.5 || rank === 6) return HOUR;
  if (rank === 7) return DAY;
  return null;
}

// Color-code each card by HOW the lead arrived, so the queue reads at a glance.
// The label and the tone both come from the SHARED map (src/lib/sourceLabel.ts) —
// this file used to carry its own partial copy with no key for ucc_list, ghl_other
// or ph_setter, so 72 of the ~199 open deals rendered as a meaningless "Other" and
// the closer could not tell a cold UCC record from a merchant who filled in a form.
// Everything below is derived from the shared tone, so it can never drift again.
const EDGE_BY_TONE: Record<SourceTone, string> = {
  transfer: "border-l-red-500",
  ucc: "border-l-violet-500",
  aged: "border-l-amber-500",
  web: "border-l-blue-500",
  email: "border-l-purple-500",
  setter: "border-l-teal-500",
  renewal: "border-l-emerald-500",
  referral: "border-l-indigo-500",
  ghl: "border-l-gray-400",
  neutral: "border-l-gray-300 dark:border-l-gray-600",
};

// What the source MEANS for the next action — the part a label alone can't carry.
// Lives on the chip's tooltip so the chip itself stays one scannable word.
const TONE_HINT: Record<SourceTone, string> = {
  transfer: "A Synergy transfer — the merchant was (or is) live on the phone. Speed is the whole product.",
  ucc: "Purchased UCC-filing data. COLD — this merchant never contacted us and does not know who we are.",
  aged: "A purchased lead that once raised its hand. Warm at best; lead with why you're calling now.",
  web: "They came to us — an inbound website/apply-form lead. The warmest kind.",
  email: "Cold outbound. Expect no recognition.",
  setter: "Sourced by a PH setter — check their notes before you dial.",
  renewal: "An existing funded merchant coming back for more capital.",
  referral: "Sent by a partner. Name the referrer in the first sentence.",
  ghl: "Created by the GHL webhook — the real origin has not been pinned down yet.",
  neutral: "The lead source on this deal is not one we have a description for — shown exactly as it is stored.",
};

// Was the warm handoff actually taken? The rule lives in src/lib/realtimeLeads.ts
// so this queue and the Hot Leads panel in Setter Operations grade a live transfer
// the same way — see that file for why each capture signal counts.

// ── One-tap dropped-handoff flag, straight from the card ──
// The fast path to the same ground truth the CallHistoryPanel chip writes
// (disposition `disconnected_at_handoff` on the inbound transfer call), with zero
// navigation. Two visually UNMISTAKABLE states so nobody reads the action as a claim:
//   · UNFLAGGED = a ghost/outline QUESTION, "⚡ Flag drop" (tight), asking the closer
//     to grade — never a status. De-emphasized to a muted ghost when a real inbound
//     call already ran ≥90s (a conversation happened; a 6-min call rarely dropped).
//   · FLAGGED  = a solid-red STATUS tag "⚡ Dropped at handoff", tap to undo.
// Optimistic: the tag flips instantly, the flag round-trips in the background, a
// failure silently reverts. When flagged it REPLACES the machine captured/missed chip.
function HandoffDropControl({
  deal, flagged, deEmphasize, onFlag,
}: {
  deal: QueueDeal;
  flagged: boolean;
  /** A real inbound call already ran ≥90s — demote the unflagged action. */
  deEmphasize: boolean;
  onFlag: (dealId: string, val: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [err, setErr] = useState(false);

  const toggle = async () => {
    if (busy) return;
    const next = !flagged;
    setErr(false);
    setBusy(true);
    onFlag(deal.id, next); // optimistic — the tag flips now
    try {
      await setHandoffDropFlag(deal.id, deal.ghl_contact_id ?? null, next);
      if (next) { setFlash(true); setTimeout(() => setFlash(false), 1500); }
    } catch {
      onFlag(deal.id, !next); // revert on failure
      setErr(true);
      setTimeout(() => setErr(false), 2500);
    } finally {
      setBusy(false);
    }
  };

  if (flagged) {
    return (
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); void toggle(); }}
        disabled={busy}
        title="Closer-flagged: the line dropped at the warm handoff. Tap to undo."
        className="text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
      >
        ⚡ Dropped at handoff{flash ? " ✓" : ""}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); void toggle(); }}
      disabled={busy}
      title="Did the line drop at the warm handoff? Tap to flag it — grades the inbound transfer call disconnected-at-handoff for the audit."
      className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 border border-dashed transition-colors disabled:opacity-50 ${
        err
          ? "border-red-400 text-red-600 dark:text-red-400 font-medium"
          : deEmphasize
            ? "border-gray-200 text-gray-400 hover:border-red-200 hover:text-red-500 dark:border-gray-700 dark:text-gray-500"
            : "border-red-200 text-red-500 hover:bg-red-50 dark:border-red-900/50 dark:text-red-400 dark:hover:bg-red-900/20"
      }`}
    >
      {err ? "⚡ couldn't flag — retry" : busy ? "⚡ …" : "⚡ Flag drop"}
    </button>
  );
}

// ── STAR / BOOKMARK ──────────────────────────────────────────────────────────
// One tap pins a merchant to the ⭐ Starred group at the very top of My Day, so a
// deal the closer goes back and forth with never gets buried under hundreds of
// leads. Outline star = unpinned, solid gold = pinned. Optimistic (the hook flips
// the set instantly); a write failure reverts there AND flashes red here — loud,
// never silent, never a browser popup. stopPropagation so starring never also
// opens the card.
function StarButton({
  dealId, pinned, onToggle,
}: {
  dealId: string;
  pinned: boolean;
  onToggle: (dealId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const click = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setErr(false);
    setBusy(true);
    try {
      await onToggle(dealId);
    } catch {
      setErr(true);
      setTimeout(() => setErr(false), 2500);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={click}
      disabled={busy}
      aria-pressed={pinned}
      title={err ? "Couldn't save the star — tap to retry" : pinned ? "Starred — pinned to the top. Tap to un-star." : "Star this merchant — pins them to the top of My Day"}
      className={`shrink-0 -m-1 p-1 rounded transition-colors disabled:opacity-50 ${
        err
          ? "text-red-500"
          : pinned
            ? "text-amber-500 hover:text-amber-600"
            : "text-gray-300 hover:text-amber-500 dark:text-gray-600 dark:hover:text-amber-400"
      }`}
    >
      {pinned ? <StarSolid className="w-4 h-4" /> : <StarOutline className="w-4 h-4" />}
    </button>
  );
}

// A pinned deal that has left the live queue (funded, parked, declined…) classifies
// to no urgency — but the bookmark must never silently vanish. Give it a neutral
// card that states its REAL status so the star still surfaces it, honestly.
function statusFallbackUrgency(d: QueueDeal): Urgency {
  const label = DEAL_STATUS_CONFIG[d.status as keyof typeof DEAL_STATUS_CONFIG]?.label ?? d.status;
  return {
    rank: 99,
    badge: `⭐ ${label}`,
    why: "Starred — nothing is due on this deal right now.",
    since: d.updated_at ?? d.created_at,
    tone: "gray",
    lane: "followup",
  };
}

type QueueItem = { deal: QueueDeal; u: Urgency };

/** One work card. Unchanged from the single-list version — same tones, same SLA
 * countdown, same overdue flag, same onPick. Lifted out so both lanes render it. */
function QueueCard({
  deal, u, now, onPick, onTouched, flagged, longInbound, onFlag, pinned, onTogglePin,
  showCloser, closerNames,
}: QueueItem & {
  now: number;
  onPick: (d: QueueDeal) => void;
  onTouched: () => void;
  /** Closer-flagged "dropped at handoff" + whether a real inbound call ran ≥90s. */
  flagged: boolean;
  longInbound: boolean;
  onFlag: (dealId: string, val: boolean) => void;
  /** Per-user star: is this deal bookmarked, and the optimistic toggle. */
  pinned: boolean;
  onTogglePin: (dealId: string) => Promise<void>;
  /** "All" scope — the board is showing other people's work, so every card has to
   *  say WHOSE it is. In "Mine" it's redundant (every card is yours) and omitted. */
  showCloser: boolean;
  /** profiles.id → display name, resolved from staff_directory. */
  closerNames: Record<string, string>;
}) {
  // TRACED ORIGIN WINS OVER THE COLUMN, because `ghl_other` is not an origin.
  // Owner, 9/21: "so why isn't this attributed to UCC in the Rev Playbook" —
  // J&T Wood Grinding's card said "GHL" while the deal is a UCC cold lead from
  // batch UCC-20260813. Undefined means we did not look it up, which is not the
  // same as ghl_other, so we fall back to the column and today's behaviour.
  const src = sourceMeta(deal.traced_origin || deal.lead_source);
  const amount = amountOf(deal);
  const sla = slaMs(u.rank);
  const overdue = sla !== null && now - Date.parse(u.since) > sla;
  const [busy, setBusy] = useState<string | null>(null);
  // Dial clicked → sync this deal's calls without waiting for the 5-minute sweep.
  // GHL creates the call record within seconds of the dial, so the first sync
  // (30s) stamps the ATTEMPT — which is what walks the card out of First Touch —
  // and the second (2.5min) catches the finished call's duration so a ≥30s
  // conversation stamps "reached". Each sync refreshes the queue. Fire-and-forget;
  // the sweep remains the backstop for anything these misses.
  const syncCallsSoon = () => {
    if (!deal.ghl_contact_id) return;
    [30_000, 150_000].forEach((delay) =>
      setTimeout(() => {
        supabase.functions
          .invoke("ghl-call-history", { body: { ghl_contact_id: deal.ghl_contact_id, deal_id: deal.id } })
          .then(() => onTouched())
          .catch(() => { /* sweep will catch it */ });
      }, delay),
    );
  };

  // The 7-call off-ramp: close to nurture (terminal; fires the GHL re-engagement
  // sequence) and the card leaves the board on the refetch. Two-step INLINE
  // confirm — no browser confirm() popups (owner rule).
  const [nurtureArmed, setNurtureArmed] = useState(false);
  useEffect(() => {
    if (!nurtureArmed) return;
    const t = setTimeout(() => setNurtureArmed(false), 5000);
    return () => clearTimeout(t);
  }, [nurtureArmed]);
  // Arming now reveals the reason picker rather than just waiting for a second
  // tap: the confirmation IS the reason. A park with no reason recorded is what
  // left 274 deals unexplainable.
  const moveToNurture = async (reason: LostReason) => {
    setNurtureArmed(false);
    setBusy("nurture");
    try {
      await updateDealStatus(deal.id, "nurture", reason);
      onTouched();
    } finally {
      setBusy(null);
    }
  };

  return (
    // A div, not a button: the card now carries its own action buttons, and a button
    // inside a button is invalid and swallows the inner click.
    <div
      role="button"
      tabIndex={0}
      onClick={() => onPick(deal)}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onPick(deal); }}
      title={`Load ${nameOf(deal)} into the playbook`}
      className={`group shrink-0 w-72 text-left rounded-lg border border-gray-200 dark:border-gray-700 border-l-4 ${EDGE_BY_TONE[src.tone]} bg-gray-50 dark:bg-gray-900 hover:border-ocean-blue hover:shadow-md hover:-translate-y-0.5 transition p-3 cursor-pointer`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="flex items-center gap-1.5 min-w-0">
          <StarButton dealId={deal.id} pinned={pinned} onToggle={onTogglePin} />
          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${toneChip[u.tone]} truncate`}>{u.badge}</span>
        </span>
        {u.countdownDue ? (
          (Date.parse(u.countdownDue) - now) > 0 ? (
            <span className="text-[11px] font-bold text-red-600 dark:text-red-400 shrink-0 tabular-nums">
              ⏱ {countdown(Date.parse(u.countdownDue) - now)} left
            </span>
          ) : (
            <span className="text-[11px] font-bold text-red-600 dark:text-red-400 shrink-0">SLA MISSED — send it anyway</span>
          )
        ) : overdue ? (
          <span className="text-[11px] font-bold text-red-600 dark:text-red-400 shrink-0">overdue</span>
        ) : (
          <span className="text-[11px] text-gray-400 shrink-0">{ago(u.since, now)}</span>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">{nameOf(deal)}</p>
        {amount && <span className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 shrink-0">{amount}</span>}
      </div>
      {/* WHO answers the phone. The title is the business; the closer opens with a
          person's name or the call starts cold — so the contact name gets its own
          line whenever we have one and it isn't already the title. */}
      {(() => {
        const person = [deal.customer?.first_name, deal.customer?.last_name].filter(Boolean).join(" ");
        if (!person || person === nameOf(deal)) return null;
        return (
          <p className="text-[12px] font-medium text-gray-700 dark:text-gray-200 truncate">
            👤 {person}
          </p>
        );
      })()}
      {/* DO NOT CONTACT — the one chip on this card that is a STOP, not a nudge.
          getOpenDealsForQueue already keeps these off the queue, so this is the
          backstop for every other way a card can reach the board (a star/bookmark
          on a merchant who opted out afterwards). Solid red, spelled out, no
          abbreviation to misread: the whole card above it is telling someone to
          dial, and this has to beat that. */}
      {deal.customer?.do_not_contact && (
        <p className="mt-1">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-red-600 text-white"
            title="This merchant asked not to be contacted (customers.do_not_contact). Do not call, text, or email them — work another card."
          >
            🚫 DO NOT CONTACT
          </span>
        </p>
      )}
      {/* WHOSE card is this. Only in "All" scope, where the board is everyone's
          book: an owner scanning it needs the name attached to the work, and an
          ownerless lead needs to say so out loud rather than reading as nobody's
          problem. Names come from staff_directory (profiles RLS hands a closer
          only their own row, so the profiles embed renders every teammate as
          blank/Unknown — wrong for setters especially). A id the directory can't
          name keeps its id fragment; an invented name would be worse. */}
      {showCloser && (
        <p className="mt-1">
          {deal.assigned_closer_id ? (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300"
              title="The closer this deal is assigned to"
            >
              🧑‍💼 {closerNames[deal.assigned_closer_id] ?? (
                <span className="font-mono opacity-80" title="staff_directory could not name this user id">
                  {deal.assigned_closer_id.slice(0, 8)}
                </span>
              )}
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
              title="Nobody owns this deal. It shows on everyone's board and gets worked by no one — assign it."
            >
              🧑‍💼 Unassigned
            </span>
          )}
        </p>
      )}
      {/* THE GLANCEABLE VERDICT: have we ACTUALLY had a conversation? spoke_at is the
          honest signal (a human disposition or a ≥120s call) — unlike the "reached"
          line below, which reads contacted_at (any ≥30s pickup, voicemail included).
          Emerald ✓ when we've talked; a subdued "never spoken to" once we've TRIED and
          haven't; nothing at all on an untouched lead — that's not "never spoken to",
          it's simply not worked yet. */}
      {(() => {
        const attempted = (deal.contact_attempts ?? 0) > 0 || !!deal.first_attempt_at;
        if (deal.spoke_at) {
          return (
            <p className="mt-0.5">
              <span
                className="inline-flex items-center gap-1 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                title={spokeAttribution(deal.spoke_at_source, ago(deal.spoke_at, now)).title}
              >
                🗣 {spokeAttribution(deal.spoke_at_source, ago(deal.spoke_at, now)).label}
              </span>
            </p>
          );
        }
        if (attempted) {
          return (
            <p className="mt-0.5">
              <span
                className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400"
                title="We've tried, but no confirmed conversation yet — no human disposition and no call over 2 minutes."
              >
                🔇 Never spoken to
              </span>
            </p>
          );
        }
        return null;
      })()}
      {/* The number, dialable — VIBEREACH FIRST. tel: was the primary and macOS
          hands that protocol to FaceTime, which is nobody's dialer here. Clicking the
          number now opens the contact in VibeReach, where the call button is one click
          and the call gets recorded + auto-audited like every other GHL dial. The tiny
          "device" link keeps tel: for anyone whose real softphone registers the
          protocol. stopPropagation so dialing never also opens the deal. */}
      {deal.customer?.phone && (
        <div className="flex items-center gap-1.5 mt-0.5" onClick={(e) => e.stopPropagation()}>
          {deal.ghl_contact_id ? (
            <a
              href={`https://app.vibereach.io/v2/location/t7NmVR4WCy927j4Zon4b/contacts/detail/${deal.ghl_contact_id}`}
              target="_blank"
              rel="noreferrer"
              onClick={syncCallsSoon}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-ocean-blue hover:underline"
              title="Open in VibeReach — its call button dials, records, and auto-logs"
            >
              <PhoneIcon className="w-3 h-3" />
              {deal.customer.phone}
            </a>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-600 dark:text-gray-300">
              <PhoneIcon className="w-3 h-3" />
              {deal.customer.phone}
            </span>
          )}
          <a
            href={`tel:${deal.customer.phone.replace(/[^+\d]/g, "")}`}
            onClick={syncCallsSoon}
            className="text-[10px] text-gray-400 hover:text-ocean-blue"
            title="Dial with this device's phone app instead"
          >
            ☎ device
          </a>
        </div>
      )}

      {/* The two numbers a closer sizes a call with — revenue and the ask — plus the
          MULTIPLE between them, which is the instant realism read: an advance sizes
          off monthly revenue (~70-120%), so ≤1.2× is in range, ≤1.5× is a stretch,
          and beyond that the first job of the call is resetting the expectation. */}
      {(() => {
        const rev = Number(deal.customer?.monthly_revenue ?? 0);
        const ask = Number(deal.amount_requested ?? 0);
        if (!rev && !ask) return null;
        const mult = rev > 0 && ask > 0 ? ask / rev : null;
        const tone =
          mult === null ? "text-gray-500 dark:text-gray-400"
          : mult <= 1.2 ? "text-emerald-600 dark:text-emerald-400"
          : mult <= 1.5 ? "text-amber-600 dark:text-amber-400"
          : "text-red-600 dark:text-red-400";
        return (
          <p className="mt-1 text-[11px] text-gray-600 dark:text-gray-300">
            {rev > 0 && <><b>${Math.round(rev / 1000)}K</b>/mo revenue</>}
            {rev > 0 && ask > 0 && " · "}
            {ask > 0 && <>asking <b>${Math.round(ask / 1000)}K</b></>}
            {mult !== null && (
              <span className={`ml-1 font-semibold ${tone}`}>
                ({mult.toFixed(1)}×{mult > 1.5 ? " — reset the ask" : ""})
              </span>
            )}
          </p>
        );
      })()}

      {/* "Should I call again?" needs one fact: WHEN was the last try. It was buried
          in a DB column; now it's on the card, with the attempt count for context.
          last_attempt_at includes auto-audited GHL dials, so this reflects reality
          even when nobody tapped a button. */}
      {deal.last_attempt_at && (
        <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
          📞 Last tried <b>{ago(deal.last_attempt_at, now)} ago</b>
          {(deal.contact_attempts ?? 0) > 0 && <> · {deal.contact_attempts} attempt{(deal.contact_attempts ?? 0) === 1 ? "" : "s"}</>}
          {deal.contacted_at && <> · reached {ago(deal.contacted_at, now)} ago</>}
        </p>
      )}

      {/* THE 7-CALL OFF-RAMP — one click clears a never-answers lead off the board
          into long-term nurture. Sits above the outcome buttons: at this point
          "close it" is the primary action, another dial is the exception. */}
      {u.nurtureFlag && (
        <div className="mt-2" onClick={(e) => e.stopPropagation()}>
          {nurtureArmed ? (
            <ParkReasonPicker
              label="They leave My Day. Why?"
              confirmLabel="Move to nurture"
              busy={busy === "nurture"}
              onCancel={() => setNurtureArmed(false)}
              onConfirm={(reason) => void moveToNurture(reason)}
            />
          ) : (
            <button
              type="button"
              disabled={!!busy}
              onClick={() => setNurtureArmed(true)}
              className="w-full px-2 py-1.5 rounded-md text-[11px] font-bold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-60 transition-colors"
              title="Terminal move: leaves My Day; the long-term email sequence takes over"
            >
              {busy === "nurture" ? "Moving…" : "🏁 Move to long-term nurture"}
            </button>
          )}
        </div>
      )}

      {/* The Reached / No answer / Call back button row is GONE (owner call,
          2026-07-20): every VibeReach dial is auto-audited by the call sweep, so
          "No answer" was double-entry, and a row that never left the card read as
          confusion, not affordance. Conversations and callbacks are logged from
          the playbook (open the card) and the Calendar's "+ Schedule call". */}

      <div className="flex items-center justify-between gap-2 mt-1.5">
        {/* flex-wrap, because this row outgrew one line. Without it the chips
            do not reflow onto a second row, they OVERLAP — the grade chip and
            the two copy buttons printed on top of each other on a w-72 card.
            Reported live 2026-09-30. The header row at ~889 holds two items
            and is deliberately left alone. */}
        <span className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${SOURCE_TONE_CLASS[src.tone]}`}
            title={TONE_HINT[src.tone]}
          >
            {src.label}
          </span>
          {(() => {
            const isLive = deal.lead_source === "live_transfer";
            // Human flag is the truth of record — when set it REPLACES the machine
            // captured/missed chip (and is tappable to undo).
            if (isLive && flagged) {
              return <HandoffDropControl deal={deal} flagged deEmphasize={longInbound} onFlag={onFlag} />;
            }
            const h = handoffState(deal, now);
            return (
              <>
                {h === "captured" && (
                  <span
                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
                    title="The warm handoff was taken — a closer had this merchant on the phone when the transfer came in."
                  >
                    ✅ Handoff captured
                  </span>
                )}
                {h === "missed" && (
                  <span
                    className="text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300"
                    title="Nobody took the warm handoff — this merchant was live on the phone and no conversation was captured. Call them back first."
                  >
                    ❌ Handoff MISSED{deal.contacted_at ? " · reached later" : ""}
                  </span>
                )}
                {/* The one-tap flag — the fast path, next to the transfer status. */}
                {isLive && <HandoffDropControl deal={deal} flagged={false} deEmphasize={longInbound} onFlag={onFlag} />}
              </>
            );
          })()}
          <LeadGradeChip grade={deal.lead_grade} expectedValue={deal.expected_value} reasons={deal.score_reasons} />
          {/* The two links, without opening the card. My Day is where a closer
              decides who to chase; the chase itself is usually "text them the
              link", and that shouldn't cost a page load. The control stops its
              own clicks, so it never triggers the card's Open. */}
          <MerchantLinks
            ghlContactId={deal.ghl_contact_id}
            customerId={deal.customer_id}
            merchantEmail={deal.customer?.email}
            compact
            hideUpload
          />
          {/* Statements: the Plaid-first request (text / email / link / send) in
              place of the old upload-link-only pill. Modal, so the narrow card and
              the scrolling lane can't clip it; nothing is read until clicked. */}
          <RequestBankStatements
            presentation="modal"
            buttonLabel="Bank statements"
            dealId={deal.id}
            customerId={deal.customer_id}
            merchantFirstName={deal.customer?.first_name}
            merchantEmail={deal.customer?.email}
            businessName={deal.customer?.business_name}
            doNotContact={deal.customer?.do_not_contact}
          />
        </span>
        <span className="text-[11px] font-medium text-ocean-blue opacity-0 group-hover:opacity-100 transition-opacity shrink-0">Open →</span>
      </div>
    </div>
  );
}


/** One lane: a labelled header with a count badge, then the lane's cards in rank
 * order (or its own empty state). */
function LaneSection({
  title, hint, icon, countTone, items, empty, now, onPick, onTouched, handoff, onFlag, pinnedIds, onTogglePin,
  showCloser, closerNames,
}: {
  title: string;
  hint: string;
  icon: string;
  countTone: string;
  items: QueueItem[];
  empty: string;
  now: number;
  onPick: (d: QueueDeal) => void;
  /** Refetch after a closer logs a first touch, so the card leaves the lane at once. */
  onTouched: () => void;
  /** Per-deal handoff state (flagged + long-inbound), + the optimistic setter. */
  handoff: Map<string, HandoffState>;
  onFlag: (dealId: string, val: boolean) => void;
  /** Per-user stars: which deals are pinned + the optimistic toggle. */
  pinnedIds: Set<string>;
  onTogglePin: (dealId: string) => Promise<void>;
  /** Show the owner chip on each card (All scope only) + the name lookup. */
  showCloser: boolean;
  closerNames: Record<string, string>;
}) {
  return (
    <section>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-sm">{icon}</span>
        <h3 className="text-xs font-bold uppercase tracking-wide text-gray-700 dark:text-gray-200">{title}</h3>
        <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded-full ${countTone}`}>{items.length}</span>
        <span className="hidden sm:inline text-[11px] text-gray-400">— {hint}</span>
      </div>
      {items.length === 0 ? (
        <p className="text-xs text-gray-400 dark:text-gray-500 italic pb-1">{empty}</p>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1">
          {items.map((it) => {
            const h = handoff.get(it.deal.id);
            return (
              <QueueCard
                key={it.deal.id}
                deal={it.deal}
                u={it.u}
                now={now}
                onPick={onPick}
                onTouched={onTouched}
                flagged={h?.flagged ?? false}
                longInbound={h?.longInbound ?? false}
                onFlag={onFlag}
                pinned={pinnedIds.has(it.deal.id)}
                onTogglePin={onTogglePin}
                showCloser={showCloser}
                closerNames={closerNames}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * "My Day" — the ranked work queue at the top of the Revenue Playbook, split into
 * TWO lanes: follow-up / chasing stips (deals already in motion) and new work
 * (first touch). Clicking a card loads that deal into the workspace (via onPick,
 * which also switches to the matching playbook tab). Auto-refreshes on a poll.
 */
export default function MyDayQueue({ onPick }: { onPick: (d: QueueDeal) => void }) {
  const { effectiveUserId, isAdmin, isSuperAdmin } = useUserProfile();
  // Per-user stars — pinned merchants surface in a dedicated ⭐ group at the very
  // top, immune to the age/kind/need filters below.
  const { pinnedIds, pinnedAt, pinnedDeals, dncSuppressed, togglePin, error: pinError } = useDealPins();
  // Admins/super-admins can flip Mine/All; a pure closer (no admin role) is
  // always scoped to their own book + unassigned. Default All for super_admin,
  // Mine for everyone else.
  //
  // PROCESSORS also get the All toggle (owner ruling 9/11: "the processor needs
  // to see everything from Revenue Playbook" — Kristine couldn't find SIS
  // Financial because it sits in the owner's book). The DB already granted it
  // (processor_select_all_deals RLS); this client-side clamp was the only thing
  // still hiding the rest of the board from her. Regular closers stay walled.
  const { isProcessor } = useIsProcessor();
  const canToggle = isAdmin || isProcessor;
  // DEFAULT ALL FOR PROCESSORS, not just super_admin. Granting the toggle and
  // then landing them on "Mine" is a capability nobody discovers: a processor's
  // own book is nearly empty, so the board opens looking like there is no work
  // and the whole-board access reads as "I don't have access to those merchants"
  // (owner, 9/21). The toggle still exists — they can narrow to Mine — but the
  // default now matches the job. Regular closers are unchanged and stay walled.
  const [scope, setScope] = useState<"mine" | "all">(isSuperAdmin || isProcessor ? "all" : "mine");
  // isProcessor arrives asynchronously (an RPC), so the first render can be
  // "mine" before we know. Promote once, and only upward — never stomp a scope
  // the user has since chosen for themselves.
  const promotedRef = useRef(false);
  useEffect(() => {
    if (isProcessor && !promotedRef.current) {
      promotedRef.current = true;
      setScope("all");
    }
  }, [isProcessor]);
  const [query, setQuery] = useState("");
  const [deals, setDeals] = useState<QueueDeal[]>([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  // My Day is an accordion but DEFAULT EXPANDED.
  const [collapsed, setCollapsed] = useState(false);
  // Per-deal handoff state (flagged + a real inbound call ≥90s), ground truth from
  // the call ledger via a closer-safe RPC. Optimistic taps mutate this locally; each
  // load() reconciles it against the server.
  const [handoff, setHandoff] = useState<Map<string, HandoffState>>(new Map());
  // profiles.id → display name for the owner chip on each card. Read from
  // staff_directory, NOT the profiles embed: profiles RLS gives a closer only
  // their own row, so an embed names every teammate "Unknown" — which is exactly
  // wrong on the All board, whose whole job is showing other people's work.
  const [closerNames, setCloserNames] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    getOpenDealsForQueue()
      .then((d) => {
        setDeals(d);
        // Names for whoever owns the loaded deals. Best-effort and MERGED, never
        // replaced: a failed read must not blank names we already resolved (an
        // ownerless-looking card is the bug we're fixing, not one to reintroduce).
        const closerIds = [...new Set(d.map((x) => x.assigned_closer_id).filter((v): v is string => !!v))];
        if (closerIds.length > 0) {
          void supabase
            .from("staff_directory")
            .select("id,name")
            .in("id", closerIds)
            .then(({ data }) => {
              const map: Record<string, string> = {};
              for (const p of (data ?? []) as { id: string; name: string | null }[]) {
                if (p.name) map[p.id] = p.name;
              }
              setCloserNames((prev) => ({ ...prev, ...map }));
            });
        }
        // Did a document ACTUALLY reach the merchant? Only deals sitting at
        // application_sent can produce the "chase the signature" instruction, so
        // only they are worth asking about — scoped to those ids, and two reads
        // for the lot: the document verdict and the application LINK (a link
        // send has no document until the merchant finishes, so the document
        // verdict alone would say "never sent" about an application that is out).
        //
        // MERGED ONTO THE DEALS, not held beside them, so classify() stays a pure
        // function of a deal and keeps its exported-for-tests shape.
        //
        // AND THE STAGES BEFORE IT. A merchant who starts on the website holds an
        // application link while the deal is still new / contacted / qualifying,
        // so those deals are asked about too — the LINK only (no document can
        // exist yet), in the SAME single link read as the application_sent ids.
        // A link read that fails marks every one of them "link_unreadable"; a
        // deal the read answered "no link" for is left untouched.
        const appIds = d.filter((x) => x.status === "application_sent").map((x) => x.id);
        const earlyIds = d.filter((x) => BEFORE_SEND_STATUSES.includes(x.status)).map((x) => x.id);
        if (appIds.length > 0 || earlyIds.length > 0) {
          void fetchQueueApplicationEvidence(appIds, earlyIds).then(({ send, early }) => {
            if (send.size === 0 && early.size === 0) return; // nothing to add → leave undefined
            setDeals((prev) =>
              prev.map((x) => {
                const s = send.get(x.id);
                const e = early.get(x.id);
                return s === undefined && e === undefined ? x : { ...x, ...(s !== undefined ? { send_evidence: s } : {}), ...(e !== undefined ? { early_link: e } : {}) };
              }),
            );
          });
        }
        // WHERE EACH CARD'S LEAD ACTUALLY CAME FROM. Only asked for deals whose
        // own column cannot answer (ghl_other / null) — every other deal already
        // carries a real lead_source and the column is the better authority.
        const needOrigin = d.filter(
          (x) => (!x.lead_source || x.lead_source === "ghl_other") && x.ghl_contact_id,
        );
        if (needOrigin.length > 0) {
          void fetchDialOrigins(needOrigin.map((x) => x.ghl_contact_id!)).then((m) => {
            if (m.size === 0) return; // asked and got nothing -> leave undefined
            setDeals((prev) =>
              prev.map((x) =>
                x.ghl_contact_id && m.has(x.ghl_contact_id)
                  ? { ...x, traced_origin: originKeyToLeadSource(m.get(x.ghl_contact_id)!) }
                  : x,
              ),
            );
          });
        }
        // Only live transfers can carry a handoff flag — keep the read cheap.
        const ltIds = d.filter((x) => x.lead_source === "live_transfer").map((x) => x.id);
        return fetchHandoffStates(ltIds);
      })
      .then((states) => setHandoff(states))
      .catch(() => setDeals([]))
      .finally(() => {
        setLoading(false);
        setNow(Date.now());
      });
  }, []);

  // Optimistic flip of a single card's flag, so the tag reacts instantly; the next
  // load() reconciles with the ledger. Preserves the deal's longInbound reading.
  const setFlagLocal = useCallback((dealId: string, val: boolean) => {
    setHandoff((prev) => {
      const next = new Map(prev);
      const cur = next.get(dealId);
      next.set(dealId, { flagged: val, longInbound: cur?.longInbound ?? false });
      return next;
    });
  }, []);

  useEffect(() => {
    load();
    // Near-real-time: a fast poll, a refetch when the tab regains focus, and a
    // live subscription to deal changes — so a lead created by anyone (e.g. a
    // closer) pops into the queue without a manual refresh.
    const poll = setInterval(load, 15_000);
    const onFocus = () => { if (!document.hidden) load(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const channel = supabase
      .channel("myday-deals")
      .on("postgres_changes", { event: "*", schema: "public", table: "deals" }, () => load())
      .subscribe();
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      supabase.removeChannel(channel);
    };
  }, [load]);

  // Tick `now` every second so the hot-lead speed-to-lead countdown counts down
  // live (the 60s data reload is too coarse for a ticking clock).
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);

  const mineScope = (d: QueueDeal) => !d.assigned_closer_id || d.assigned_closer_id === effectiveUserId;

  // Pre-built filters (owner ask: "too difficult to find stuff in My Day").
  // Three independent axes that AND together; each is a one-click chip row.
  const [kindFilter, setKindFilter] = useState<"all" | "live_transfer" | "realtime_appt">("all");
  // Default to "Last 48h" — the same age chip that already existed, just preselected.
  // Filters on created_at, exactly like every other chip; overrides still win.
  const [ageFilter, setAgeFilter] = useState<"all" | "today" | "24h" | "48h">("48h");
  const [needFilter, setNeedFilter] = useState<"all" | "untouched" | "missed_handoff" | "callback">("all");
  // Custom look-back: search ANY period ("2 weeks", "4 days"). When set (customN is
  // a positive number) it REPLACES the age chips above — don't double-apply.
  const [customN, setCustomN] = useState<number | "">("");
  const [customUnit, setCustomUnit] = useState<"days" | "weeks" | "months">("days");
  const customActive = typeof customN === "number" && customN > 0;
  const filtersActive = kindFilter !== "all" || ageFilter !== "all" || needFilter !== "all" || customActive;
  const clearFilters = () => { setKindFilter("all"); setAgeFilter("all"); setNeedFilter("all"); setCustomN(""); };

  const baseItems = useMemo(() => {
    const scoped = deals.filter((d) => {
      if (!canToggle) return mineScope(d);
      return scope === "all" ? true : mineScope(d);
    });
    const searching = query.trim() !== "";
    return scoped
      .filter((d) => matchesQuery(d, query))
      .map((d) => {
        const u = classify(d, now);
        // While SEARCHING, a deal the ranking rules ignore must still be findable. My Day
        // only surfaces deals that need action, so a merchant who is simply parked (nothing
        // due, nothing overdue) classifies to null and would vanish — and "I searched for
        // Nguyen and got nothing" is a far worse outcome than one extra card. So a match
        // that has no urgency of its own gets a neutral one, and says exactly that.
        if (u || !searching) return { deal: d, u };
        return {
          deal: d,
          u: {
            rank: 99,
            badge: "🔍 Match",
            why: "Found by search — nothing is due on this deal right now.",
            since: d.created_at,
            tone: "gray",
            lane: "followup" as Lane,
          } satisfies Urgency,
        };
      })
      .filter((x): x is QueueItem => x.u !== null)
      .sort((a, b) =>
        a.u.rank - b.u.rank ||
        // Quality tiebreak ONLY (plan §1): among equally urgent cards, the deal worth
        // more money goes first. Urgency ranks and lanes are untouched.
        ((b.deal.expected_value ?? -1) - (a.deal.expected_value ?? -1)) ||
        Date.parse(a.u.since) - Date.parse(b.u.since));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deals, scope, canToggle, effectiveUserId, now, query]);

  // Second pass: the chip filters. Applied AFTER search/scope/ranking so
  // "showing N of M" can tell the truth about what the chips hid.
  const items = useMemo(() => {
    if (!filtersActive) return baseItems;
    return baseItems.filter(({ deal: d }) => {
      if (kindFilter !== "all" && d.lead_source !== kindFilter) return false;
      if (customActive) {
        // Custom look-back WINS over the age chips (never both). weeks = 7d, months = 30d.
        const unitMs = customUnit === "weeks" ? 7 * 86_400_000 : customUnit === "months" ? 30 * 86_400_000 : 86_400_000;
        if (now - Date.parse(d.created_at) > (customN as number) * unitMs) return false;
      } else if (ageFilter === "today") {
        // "Today" is the EASTERN calendar day — the business clock, not the laptop's.
        if (dateKeyET(d.created_at) !== dateKeyET(new Date(now))) return false;
      } else if (ageFilter !== "all") {
        const hours = ageFilter === "24h" ? 24 : 48;
        if (now - Date.parse(d.created_at) > hours * 3600_000) return false;
      }
      if (needFilter === "untouched" && (d.first_attempt_at || d.contacted_at)) return false;
      // "Missed handoff" catches BOTH the machine-guessed miss and a closer-flagged
      // "⚡ dropped at handoff" — one filter for every handoff that went wrong, rather
      // than a second near-identical chip.
      if (needFilter === "missed_handoff" && handoffState(d, now) !== "missed" && !handoff.get(d.id)?.flagged) return false;
      if (needFilter === "callback" && !d.callback_at) return false;
      return true;
    });
  }, [baseItems, filtersActive, kindFilter, ageFilter, needFilter, customActive, customN, customUnit, now, handoff]);

  // ⭐ STARRED — the user's bookmarks, lifted to the top and OUT of their normal
  // lanes (deduped below). Built from pinnedDeals (the authoritative full rows for
  // every pin) so it survives a deal leaving the queue: a pinned-but-parked deal
  // classifies to no urgency and gets an honest status card instead of vanishing.
  // Immune to the age/kind/need chip filters (requirement: a star is always
  // visible); still respects the search box (so mid-call search narrows the board)
  // and the Mine/All scope for admins. Most-recently-pinned first.
  const starredItems = useMemo(() => {
    if (pinnedDeals.length === 0) return [];
    return pinnedDeals
      .filter((d) => {
        if (canToggle && scope === "mine" && !mineScope(d)) return false;
        if (!canToggle && !mineScope(d)) return false;
        return matchesQuery(d, query);
      })
      .map((d) => ({ deal: d, u: classify(d, now) ?? statusFallbackUrgency(d) }))
      .sort((a, b) => (pinnedAt.get(b.deal.id) ?? 0) - (pinnedAt.get(a.deal.id) ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinnedDeals, pinnedAt, scope, canToggle, effectiveUserId, now, query]);

  // Two lanes off the ONE classification. Rank ordering is preserved inside each
  // lane (items is already sorted; filter keeps that order). A pinned deal lives in
  // the Starred group ONLY — never duplicated down in its normal lane.
  const followUps = useMemo(() => items.filter((i) => laneOf(i.u) === "followup" && !pinnedIds.has(i.deal.id)), [items, pinnedIds]);
  const newWork = useMemo(() => items.filter((i) => laneOf(i.u) === "new" && !pinnedIds.has(i.deal.id)), [items, pinnedIds]);

  // FIXED ORDER, ALWAYS: New Work on top, Follow-up below. This used to swap the
  // lanes whenever a rank-0 card existed, so the whole board reshuffled every time a
  // lead arrived — the owner's verdict: "no more of that flip-flopping back-and-forth
  // shit." New things appear where new things live; an empty new lane costs one quiet
  // header line.
  const laneOrder: Lane[] = ["new", "followup"];

  // In "Mine" every card is yours, so the owner chip would be noise on all of
  // them. In "All" it is the missing fact: the board is everyone's book and the
  // cards said nothing about whose.
  const showCloser = canToggle && scope === "all";

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <button type="button" onClick={() => setCollapsed((c) => !c)} className="flex items-center gap-2 text-left">
          <ChevronDownIcon className={`w-4 h-4 text-gray-400 transition-transform ${collapsed ? "-rotate-90" : ""}`} />
          <BoltIcon className="w-5 h-5 text-amber-500" />
          <h2 className="text-base font-bold text-gray-900 dark:text-white">My Day</h2>
          {!loading && items.length > 0 && (
            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
              {items.length}
            </span>
          )}
          <span className="hidden sm:inline text-xs text-gray-400">— what needs you next, most urgent first</span>
          {!loading && items.length > 0 && (
            <span className="hidden md:inline-flex items-center gap-1.5 text-[11px]">
              <span className="font-semibold px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">
                {followUps.length} to chase
              </span>
              <span className="font-semibold px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
                {newWork.length} new
              </span>
            </span>
          )}
        </button>
        <div className="flex items-center gap-2">
          {/* Search. Sits in the header because "find me that Nguyen guy" is a thing a
              closer does mid-call, and hunting through 14 cards by eye is not a plan. */}
          <div className="relative">
            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, business, phone…"
              className="w-44 sm:w-56 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 pl-8 pr-7 py-1 text-xs text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-ocean-blue"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                title="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <XMarkIcon className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {canToggle && (
            <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden text-xs">
              {(["mine", "all"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setScope(s)}
                  className={`px-2.5 py-1 ${scope === s ? "bg-ocean-blue text-white" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"}`}
                >
                  {s === "mine" ? "Mine" : "All"}
                </button>
              ))}
            </div>
          )}
          <button
            onClick={load}
            title="Refresh the queue"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          >
            <ArrowPathIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Pre-built filter chips — one click each, they AND together. */}
      {!collapsed && !loading && baseItems.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3 text-[11px]">
          <FilterChips
            value={kindFilter}
            onPick={setKindFilter}
            options={[["all", "All kinds"], ["live_transfer", "📞 Live transfers"], ["realtime_appt", "⏱ Real-time"]]}
          />
          <span className="w-px h-4 bg-gray-200 dark:bg-gray-600 mx-0.5" />
          <FilterChips
            value={customActive ? ("all" as typeof ageFilter) : ageFilter}
            onPick={(v) => { setAgeFilter(v); setCustomN(""); }}
            options={[["all", "Any time"], ["today", "Today"], ["24h", "Last 24h"], ["48h", "Last 48h"]]}
          />
          {/* Custom look-back — search ANY window. Picking a chip above clears this;
              typing here replaces the chips (they never double-apply). */}
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 transition-colors ${
              customActive
                ? "bg-mint-green/20 border-mint-green text-emerald-700 dark:text-emerald-300"
                : "border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400"
            }`}
            title="Show deals created within any custom look-back window"
          >
            <span className="text-gray-400 dark:text-gray-500">Last</span>
            <input
              type="number"
              min={1}
              inputMode="numeric"
              value={customN}
              onChange={(e) => { const v = e.target.value; setCustomN(v === "" ? "" : Math.max(1, Math.floor(Number(v) || 0))); }}
              placeholder="#"
              className="w-9 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-1 py-0 text-[11px] text-center text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-ocean-blue"
            />
            <select
              value={customUnit}
              onChange={(e) => setCustomUnit(e.target.value as typeof customUnit)}
              className="rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 px-0.5 py-0 text-[11px] text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-ocean-blue"
            >
              <option value="days">days</option>
              <option value="weeks">weeks</option>
              <option value="months">months</option>
            </select>
            {customActive && (
              <button
                type="button"
                onClick={() => setCustomN("")}
                title="Clear custom look-back"
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <XMarkIcon className="w-3 h-3" />
              </button>
            )}
          </span>
          <span className="w-px h-4 bg-gray-200 dark:bg-gray-600 mx-0.5" />
          <FilterChips
            value={needFilter}
            onPick={setNeedFilter}
            options={[["all", "Everything"], ["untouched", "⚡ Untouched"], ["missed_handoff", "❌ Missed handoff"], ["callback", "🕐 Has callback"]]}
          />
          {filtersActive && (
            <>
              <span className="text-gray-400 ml-1">{items.length} of {baseItems.length}</span>
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-0.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                title="Clear all filters"
              >
                <XMarkIcon className="w-3 h-3" /> clear
              </button>
            </>
          )}
        </div>
      )}

      {/* A star does not override a merchant's request to be left alone — useDealPins
          withholds those rows from the starred group. Say so, quietly. Deliberately
          OUTSIDE the branch below: if the only pin a user has is a DND merchant, the
          board reads "Queue clear" and their bookmark would otherwise appear to have
          silently disappeared. Names nobody — a count and the reason. */}
      {!collapsed && dncSuppressed > 0 && (
        <p className="mb-3 text-[11px] text-gray-500 dark:text-gray-400">
          🚫 <b>{dncSuppressed} starred merchant{dncSuppressed === 1 ? "" : "s"}</b>{" "}
          {dncSuppressed === 1 ? "is" : "are"} hidden here — they asked not to be contacted. The record is
          still on <b>/admin/deals</b>; it just isn't callable work.
        </p>
      )}

      {!collapsed && (loading ? (
        <p className="text-sm text-gray-400 py-2">Loading your queue…</p>
      ) : items.length === 0 && starredItems.length === 0 && filtersActive ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 py-2">
          Nothing matches these filters ({baseItems.length} card{baseItems.length === 1 ? "" : "s"} hidden) —{" "}
          <button type="button" onClick={clearFilters} className="text-ocean-blue hover:underline">clear filters</button>.
        </p>
      ) : items.length === 0 && starredItems.length === 0 ? (
        query.trim() ? (
          <p className="text-sm text-gray-500 dark:text-gray-400 py-2">
            No open deal matches <b>“{query}”</b>
            {scope === "mine" && canToggle && <> in your book — try <b>All</b>.</>}
            {!(scope === "mine" && canToggle) && <> . They may be funded, declined, or not in the pipeline.</>}
          </p>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400 py-2">Queue clear — work the funnel below 🎉</p>
        )
      ) : (
        <div className="space-y-4">
          {/* Loud, non-popup surfacing of a failed star write (owner rule). */}
          {pinError && (
            <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
              ⚠ Couldn't save your star — {pinError} It's been reverted; try again.
            </p>
          )}
          {/* ⭐ STARRED — pinned merchants, at the very top, above all lanes. Only
              rendered when the user actually has pins (honest empty state). */}
          {starredItems.length > 0 && (
            <LaneSection
              key="starred"
              icon="⭐"
              title="Starred"
              hint="your bookmarks — always here, whatever the filters"
              countTone="bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
              items={starredItems}
              empty="No starred deals."
              now={now}
              onPick={onPick}
              onTouched={load}
              handoff={handoff}
              onFlag={setFlagLocal}
              pinnedIds={pinnedIds}
              onTogglePin={togglePin}
              showCloser={showCloser}
              closerNames={closerNames}
            />
          )}
          {laneOrder.map((lane) =>
            lane === "followup" ? (
              <LaneSection
                key="followup"
                icon="📎"
                title="Follow-up · chasing stips"
                hint="deals already in motion — chase the docs, the replies, the offers"
                countTone="bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                items={followUps}
                empty="Nothing to chase right now."
                now={now}
                onPick={onPick}
                onTouched={load}
                handoff={handoff}
                onFlag={setFlagLocal}
                pinnedIds={pinnedIds}
                onTogglePin={togglePin}
                showCloser={showCloser}
                closerNames={closerNames}
              />
            ) : (
              <LaneSection
                key="new"
                icon="🆕"
                title="New work · first touch"
                hint="brand-new + real-time leads — make first contact"
                countTone="bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"
                items={newWork}
                empty="No new leads waiting."
                now={now}
                onPick={onPick}
                onTouched={load}
                handoff={handoff}
                onFlag={setFlagLocal}
                pinnedIds={pinnedIds}
                onTogglePin={togglePin}
                showCloser={showCloser}
                closerNames={closerNames}
              />
            )
          )}
        </div>
      ))}
    </div>
  );
}
