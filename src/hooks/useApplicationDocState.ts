// useApplicationDocState — "does this merchant already hold a live application
// link, and is anything old still signable?" for the send buttons.
//
// Reads public.application_doc_state(p_deal_id) (migration 20261207a). It is a
// SECURITY DEFINER read gated to the closer who owns the deal / a processor /
// admin, and it can THROW ('not your deal', 'staff only') or answer
// { readable:false }. Both are UNREADABLE, never "nothing sent": the buttons
// fall back to today's plain "Send application" wording and claim nothing.
//
// What the server does with a send (push-application-to-ghl, 2026-12-07):
//   · no send_intent  → if a live unsigned copy of the SAME template minted from
//                       the SAME data exists, it RE-SENDS that document (same
//                       link, GHL re-emails it). Otherwise it mints a new copy and
//                       queues the older ones for retirement.
//   · send_intent: "corrected" → always mints a new copy (replaces the old one).
// The label here is a prediction; the result text is built from the response's
// `delivery`, which is what actually happened.
import { useCallback, useEffect, useState } from "react";
import supabase from "../supabase";

export type AppSendKind = "prefill" | "partial" | "blank";

export interface ApplicationDocCurrent {
  document_id: string;
  template: string | null;
  status: string | null;
  first_sent_at: string | null;
  last_resent_at: string | null;
  resend_count: number;
  data_tracked: boolean;
}

export interface PendingRetire {
  document_id: string;
  doc_name: string | null;
  sent_at: string | null;
  reason: "superseded" | "signed_copy_exists" | "merchant_closed";
}

export type ApplicationDocState =
  | { kind: "loading" }
  | { kind: "unreadable"; why: string }
  | {
      kind: "ok";
      signed: boolean;
      liveUnsigned: number;
      current: ApplicationDocCurrent | null;
      pendingRetire: PendingRetire[];
      indexSeenAt: string | null;
    };

/** Shape of the new push-application-to-ghl response fields we read. */
export interface AppSendResponse {
  delivery?: "resent_existing" | "minted";
  document_id?: string | null;
  first_sent_at?: string | null;
  data_tracked?: boolean;
  mint_reason?: string;
  queued_for_retirement?: number | null;
  verification?: string;
}

export function useApplicationDocState(dealId: string | null | undefined, enabled = true) {
  const [state, setState] = useState<ApplicationDocState>({ kind: "loading" });
  const [nonce, setNonce] = useState(0);
  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!dealId || !enabled) return;
    let cancelled = false;
    supabase
      .rpc("application_doc_state", { p_deal_id: dealId })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) { setState({ kind: "unreadable", why: error.message }); return; }
        const d = (data ?? {}) as {
          readable?: boolean;
          reason?: string;
          signed?: boolean;
          live_unsigned?: number;
          current?: ApplicationDocCurrent | null;
          pending_retire?: PendingRetire[];
          index_seen_at?: string | null;
        };
        if (d.readable !== true) {
          setState({ kind: "unreadable", why: d.reason ?? "application state not readable" });
          return;
        }
        setState({
          kind: "ok",
          signed: !!d.signed,
          liveUnsigned: Number(d.live_unsigned) || 0,
          current: d.current ?? null,
          pendingRetire: Array.isArray(d.pending_retire) ? d.pending_retire : [],
          indexSeenAt: d.index_seen_at ?? null,
        });
      }, (e: unknown) => {
        if (!cancelled) setState({ kind: "unreadable", why: e instanceof Error ? e.message : String(e) });
      });
    return () => { cancelled = true; };
  }, [dealId, enabled, nonce]);

  return { state, refetch };
}

/** "Dec 4" in America/New_York. Empty string for a missing/invalid date. */
export function fmtSentDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
}

// Which template each send kind mints — mirrors the server's expectedRe in
// push-application-to-ghl (DOC_SELF_FILL / DOC_PARTIAL / LANE_TEMPLATE). This is
// PRESENTATION ONLY: it decides whether a button may PREDICT "same link". The
// server makes the real call, and the result text reports what it did.
const KIND_TEMPLATE: Record<AppSendKind, RegExp[]> = {
  blank: [/MCA[\s_-]*Merchant[\s_-]*Funding[\s_-]*Application/i],
  partial: [/04C\s*MCA\s*PARTIAL/i],
  prefill: [/^\s*MCA\s*V2\b/i, /^\s*Loan\s*V1\b/i],
};

/** The live copy a send of `kind` would re-deliver, or null (→ plain "Send"). */
export function resendableCopy(state: ApplicationDocState, kind: AppSendKind): ApplicationDocCurrent | null {
  if (state.kind !== "ok" || !state.current) return null;
  const t = state.current.template ?? "";
  return KIND_TEMPLATE[kind].some((re) => re.test(t)) ? state.current : null;
}

/** "Resend application (same link, first sent Dec 4)" */
export function resendLabel(copy: ApplicationDocCurrent): string {
  const day = fmtSentDay(copy.first_sent_at);
  return `Resend application (same link${day ? `, first sent ${day}` : ""})`;
}

export const CORRECTED_LABEL = "Send corrected version (replaces the old one)";

/**
 * What actually happened, from the response. Returns null when the response
 * carries no `delivery` (an older backend) so the caller keeps its own wording.
 */
export function deliveryResultText(data: unknown): string | null {
  const d = (data ?? {}) as AppSendResponse;
  if (d.delivery === "resent_existing") {
    const day = fmtSentDay(d.first_sent_at);
    return `✓ Re-sent the same application${day ? ` (first sent ${day})` : ""} — no new link created`;
  }
  if (d.delivery === "minted") {
    const n = Number(d.queued_for_retirement) || 0;
    const retire = n > 0 ? ` — ${n} older link${n === 1 ? "" : "s"} queued to retire` : "";
    // No check mark on a mint GHL has not confirmed yet — "sent" is all we know.
    return d.verification === "confirmed"
      ? `✓ New application sent${retire}`
      : `New application sent — awaiting GHL confirmation${retire}`;
  }
  return null;
}

/** "2 old application links still signable in VibeReach — retire in GHL" */
export function pendingRetireText(n: number): string {
  return `${n} old application link${n === 1 ? "" : "s"} still signable in VibeReach — retire in GHL`;
}

export const RETIRE_REASON_LABEL: Record<PendingRetire["reason"], string> = {
  superseded: "a newer copy was sent",
  signed_copy_exists: "merchant signed another copy",
  merchant_closed: "merchant closed / do-not-contact",
};
