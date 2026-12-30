// First-party campaign attribution for the public lead forms.
//
// A visitor lands from an ad or a social post on /?utm_campaign=…, reads a page or
// two, and submits a calculator three clicks later — by then the address bar has
// no utm_* left. This keeps the tags the visitor ARRIVED with, so every lead form
// can send them to the intake (mca-intake / the `start` action), which resolves
// deals.campaign_id from them (supabase/functions/_shared/campaignAttribution.ts).
//
//   • FIRST touch: the first tagged arrival; never overwritten until it expires.
//   • LAST touch:  the most recent tagged arrival; replaced WHOLE by each new one
//                  (fields are never mixed across two visits).
//   • Each touch expires 30 days after it was recorded.
//   • A page load with no tags changes nothing (direct/internal navigation does
//     not erase the campaign that brought the visitor).
//
// Consent: this is first-party storage in the visitor's own browser, sent only
// with a form the visitor chooses to submit. The cookie-consent card (ConsentBanner
// / measure.ts) governs the third-party tools — GA4, PostHog, Clarity, Sentry
// replay — and itself keeps its own choice in localStorage ungated, so this follows
// the same line and is not gated on it. Nothing here is sent anywhere on its own.
//
// Storage failures (private mode, blocked storage) never throw: the form then
// sends whatever is in the current address, or nothing.

const KEY = "mf-attribution";
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The query parameters recorded. `campaign` is our own campaign code (SYN-RT-2026-001), accepted by both intakes. */
export const ATTRIBUTION_PARAMS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
  "gclid", "fbclid", "campaign",
] as const;
export type AttributionParam = (typeof ATTRIBUTION_PARAMS)[number];
export type Touch = Partial<Record<AttributionParam, string>> & { at: number; landing?: string };
type Stored = { first?: Touch; last?: Touch };

const clean = (v: string | null): string => (v ?? "").replace(/[<>|]/g, "").trim().slice(0, 200);

/** The attribution params present in a query string, or null when there are none. */
export function touchFromSearch(search: string, now = Date.now(), landing?: string): Touch | null {
  const q = new URLSearchParams(search);
  const t: Touch = { at: now };
  let any = false;
  for (const k of ATTRIBUTION_PARAMS) {
    const v = clean(q.get(k));
    if (v) { t[k] = v; any = true; }
  }
  if (!any) return null;
  if (landing) t.landing = landing.slice(0, 200);
  return t;
}

const fresh = (t: Touch | undefined, now: number): Touch | undefined =>
  t && typeof t.at === "number" && now - t.at >= 0 && now - t.at < TTL_MS ? t : undefined;

function read(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const v = JSON.parse(raw) as Stored;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function write(v: Stored): void {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage blocked — this page's address still counts */ }
}

/** Record the tags in this page's address (if any). Call on every public route change. */
export function captureAttribution(search: string, pathname?: string, now = Date.now()): void {
  if (typeof window === "undefined") return;
  const touch = touchFromSearch(search, now, pathname);
  if (!touch) return;
  const prev = read();
  write({ first: fresh(prev.first, now) ?? touch, last: touch });
}

/** The current, unexpired first and last touches. */
export function getAttribution(now = Date.now()): { first?: Touch; last?: Touch } {
  if (typeof window === "undefined") return {};
  const s = read();
  return { first: fresh(s.first, now), last: fresh(s.last, now) };
}

/**
 * The touch a lead form should send: the tags in the CURRENT address win (an
 * embedded /start whose src carries ?campaign=… is that campaign), then the last
 * stored touch, then the first.
 */
export function leadTouch(search?: string, now = Date.now()): Touch | null {
  const here = touchFromSearch(search ?? (typeof window === "undefined" ? "" : window.location.search), now);
  if (here) return here;
  const { first, last } = getAttribution(now);
  return last ?? first ?? null;
}

/**
 * The fields mca-intake accepts (utm_campaign, utm_source, campaign) plus the rest
 * of the utm set for the record. Empty object when the visitor has no tags, so
 * spreading it into a body changes nothing.
 */
export function attributionFields(search?: string): Record<string, string> {
  const t = leadTouch(search);
  if (!t) return {};
  const out: Record<string, string> = {};
  for (const k of ATTRIBUTION_PARAMS) if (t[k]) out[k] = t[k]!;
  return out;
}

/** The touch as a query string, for helpers that read one (composeCampaign). "" when none. */
export function attributionSearch(search?: string): string {
  const t = leadTouch(search);
  if (!t) return "";
  const q = new URLSearchParams();
  for (const k of ATTRIBUTION_PARAMS) if (t[k]) q.set(k, t[k]!);
  return `?${q.toString()}`;
}

/**
 * A short human note for lead_source_detail: " · utm google/cpc/spring-promo".
 * Empty when there are no utm tags. Kept short — lead_source_detail is a
 * free-text summary the closer reads.
 */
export function attributionNote(search?: string): string {
  const t = leadTouch(search);
  if (!t) return "";
  const parts = [t.utm_source, t.utm_medium, t.utm_campaign].map((v) => v || "-");
  if (!t.utm_source && !t.utm_medium && !t.utm_campaign) return t.campaign ? ` · campaign ${t.campaign}` : "";
  return ` · utm ${parts.join("/")}`.slice(0, 160);
}

/** Append the attribution note to an existing lead_source_detail (null stays null when there are no tags). */
export function withAttributionNote(detail: string | null | undefined): string | null {
  const note = attributionNote();
  if (!note) return detail || null;
  return detail ? `${detail}${note}` : note.replace(/^ · /, "");
}
