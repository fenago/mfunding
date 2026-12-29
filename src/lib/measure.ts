// Consent-aware measurement: Google Analytics 4, PostHog, Microsoft Clarity and
// Sentry, loaded from their CDNs at runtime (no npm dependency, nothing added to
// the bundle).
//
// A strict no-op until public ids are supplied at build time:
//   VITE_GA4_ID        G-XXXXXXXXXX                     GA4 measurement id
//   VITE_POSTHOG_KEY   phc_...                          PostHog PROJECT token (public)
//   VITE_POSTHOG_HOST  https://us.i.posthog.com         optional; EU = https://eu.i.posthog.com
//   VITE_SENTRY_DSN    https://<key>@o<n>.ingest.us.sentry.io/<n>   public DSN
// All four are PUBLIC values that ship to the browser. Never put a secret here
// (a PostHog personal key `phx_...`, a Sentry auth token) — those are rejected below.
// Microsoft Clarity is switched on by CLARITY_PROJECT_ID further down (a public
// id, set in this file); empty = Clarity is off and nothing of it loads.
//
// Rules this file enforces (financial-services site; apply/portal/admin show
// merchant PII and bank data):
//   • GA4 + PostHog wait for an explicit "yes" (ConsentBanner), never load under
//     Global Privacy Control, never count signed-in staff, and never run on
//     NO_ANALYTICS_PATHS. If they were already loaded on a public page and the
//     visitor then navigates to an excluded page (SPA, no reload), they are PAUSED.
//   • PostHog: session replay ON (owner decision 2026-12-29) with every input
//     masked; it only exists after "yes" and is stopped on excluded paths.
//     Autocapture limited to clicks on links/buttons (never forms or inputs),
//     no identify() — visitors stay anonymous.
//   • Clarity (heatmaps + session recordings): same gates as PostHog — only after
//     "yes", never for staff / GPC / NO_ANALYTICS_PATHS — and then ALLOW-LISTED:
//     it runs only on the public information pages in CLARITY_ALLOWED_* (default
//     deny; see the note there about Microsoft's terms), and even there not on an
//     address carrying a token or a non-campaign query string, because Clarity
//     sends the address as it is. Leaving an allowed page stops it. It is told
//     analytics storage is granted and ad storage denied.
//   • Sentry runs everywhere, including /admin and /portal, without consent:
//     errors + performance tracing + ON-ERROR replay (all text masked, media
//     blocked, inputs masked). SESSION-sampled replay is public pages only and
//     only after "yes". IP addresses are kept (owner decision).
//   • GA4 page views after the first are sent by Google's own Enhanced Measurement
//     history listener (owner keeps Google's defaults) — we send none by hand.
//   • Event properties are scrubbed: only short strings / numbers / booleans, with
//     anything shaped like an email or a long digit run masked. Never pass names,
//     emails, phone numbers, SSNs or free text to track().
//
// Adapted from the site-ops-team `measure.js` reference (same behaviour and event
// names: page views, phone_click, email_click, data-track) and rewritten for this
// TypeScript/Vite SPA rather than pasted in.
import { IS_PORTAL_HOST } from "../config";

// ─────────────────────────────────────────────────────────────────────────────
// THE ONE LIST: GA4 and PostHog never run on these paths (prefix match).
//   /admin, /portal   staff + signed-in merchant screens (PII, bank data)
//   /auth             sign-in / magic-link pages (tokens in the URL)
//   /connect-bank     Plaid bank connection (capability token in the path)
//   /send-app         setter "Send Application" page (contact id + token in the URL)
//   /protected        signed-in test page
// The whole my.mfunding.net portal host is excluded too (IS_PORTAL_HOST).
// Sentry is NOT governed by this list.
// ─────────────────────────────────────────────────────────────────────────────
export const NO_ANALYTICS_PATHS: readonly string[] = [
  "/admin",
  "/portal",
  "/auth",
  "/connect-bank",
  "/send-app",
  "/protected",
];

// ─────────────────────────────────────────────────────────────────────────────
// OWNER-TUNABLE SWITCHES (decided 2026-12-29). Change here, nowhere else.
// ─────────────────────────────────────────────────────────────────────────────
/** GA4 Google signals + ad personalisation (remarketing audiences, demographics).
 *  true = on (owner asked for remarketing 2026-12-29). Only ever sent after consent
 *  "yes"; the banner says so. Also needs Google signals ON in the GA4 property. */
export const GA_ADS_SIGNALS = true;
/** PostHog session replay. Only ever runs after consent "yes", never on NO_ANALYTICS_PATHS. */
export const POSTHOG_SESSION_REPLAY = true;
/** Microsoft Clarity project id (public — it is in the page source of any site
 *  that uses Clarity). Clarity → Settings → Overview → "Project ID", about 10
 *  lowercase letters and digits. EMPTY STRING = Clarity is off: no script, no
 *  cookie, no mention in the consent banner or the privacy page. */
export const CLARITY_PROJECT_ID: string = "100v74y5zk6";
/** Clarity "ad storage" consent (Microsoft advertising cookies / MUID sync).
 *  false = denied. The banner only speaks of Google for ads, so this stays off. */
export const CLARITY_AD_STORAGE = false;
// ─────────────────────────────────────────────────────────────────────────────
// CLARITY ALLOW-LIST — default DENY. Read before adding a line.
// The owner accepted Microsoft's Additional Terms for Clarity (2026-12-29), which
// WARRANT, with indemnification, that Clarity never processes sensitive data:
// GLBA nonpublic personal information, credit-report information, taxpayer
// identity, CCPA sensitive personal information. So Clarity may load ONLY on the
// public information pages listed here. Every other address — /start, /apply,
// /application, /optin, the calculators and assessments, /auth, /portal, /admin,
// bank connection, signing, uploads, the my.mfunding.net host, and ANY ROUTE ADDED
// LATER — is off until someone adds it here on purpose. Add a page only if nothing
// a visitor enters or sees on it is about their own finances or identity.
//   exact    = that address only          prefix = that address and everything under it
// ─────────────────────────────────────────────────────────────────────────────
export const CLARITY_ALLOWED_EXACT: readonly string[] = ["/", "/about", "/contact", "/privacy", "/terms"];
export const CLARITY_ALLOWED_PREFIX: readonly string[] = ["/business-loans", "/real-estate", "/resources"];
/** Sentry performance tracing: share of page loads / navigations traced. */
export const SENTRY_TRACES_SAMPLE_RATE = 0.2;
/** Sentry replay: share of consenting PUBLIC-page visits recorded from the start. */
export const SENTRY_REPLAY_SESSION_RATE = 0.1;
/** Sentry replay: share of error sessions whose buffered replay is sent (all pages). */
export const SENTRY_REPLAY_ON_ERROR_RATE = 1.0;

type Primitive = string | number | boolean;
export type TrackProps = Record<string, Primitive | null | undefined>;
export type ConsentChoice = "yes" | "no" | null;

interface PostHogLike {
  capture: (event: string, props?: Record<string, unknown>) => void;
  // The pre-load stub is an array that array.js replays once it arrives.
  [key: string]: unknown;
}

interface SentryEventLike {
  user?: unknown;
  message?: string;
  transaction?: string;
  request?: { url?: string; headers?: Record<string, string> };
  exception?: { values?: { value?: string }[] };
  spans?: { description?: string; data?: Record<string, unknown> }[];
  contexts?: { trace?: { data?: Record<string, unknown> } };
  tags?: Record<string, string>;
}

interface SentryReplayLike {
  start: () => void;
  startBuffering: () => void;
  stop: () => Promise<void> | void;
}

// rrweb / Sentry replay recording event, as far as we touch it.
interface ReplayRecordingEventLike {
  type?: number;
  data?: { href?: string; tag?: string; payload?: { category?: string; description?: string } };
}

interface SentryLike {
  init: (options: Record<string, unknown>) => void;
  setUser?: (user: Record<string, unknown> | null) => void;
  forceLoad?: () => void;
  replayIntegration?: (options: Record<string, unknown>) => SentryReplayLike;
  browserTracingIntegration?: () => unknown;
}

interface SentryBreadcrumbLike {
  category?: string;
  data?: Record<string, unknown>;
}

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    posthog?: PostHogLike;
    // The pre-load stub queues calls in `q`; the live library sets `v` (its version).
    clarity?: ((...args: unknown[]) => void) & { q?: unknown[]; v?: string };
    Sentry?: SentryLike;
    sentryOnLoad?: () => void;
    privacyChoices?: () => void;
  }
  interface Navigator {
    globalPrivacyControl?: boolean;
  }
}

// ── Config (public ids only; shape-checked so a pasted secret is refused) ─────
function readEnv(name: string, value: unknown, shape: RegExp, hint: string): string | undefined {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return undefined;
  if (shape.test(raw)) return raw;
  console.warn(`[measure] ${name} ignored: expected ${hint}.`);
  return undefined;
}

const GA4_ID = readEnv("VITE_GA4_ID", import.meta.env.VITE_GA4_ID, /^G-[A-Z0-9]{4,}$/, "a GA4 measurement id like G-XXXXXXXXXX");
const POSTHOG_KEY = readEnv("VITE_POSTHOG_KEY", import.meta.env.VITE_POSTHOG_KEY, /^phc_[A-Za-z0-9]{10,}$/, "a PostHog project token starting phc_ (never a phx_ personal key)");
const POSTHOG_HOST = (
  readEnv("VITE_POSTHOG_HOST", import.meta.env.VITE_POSTHOG_HOST, /^https:\/\/[a-z0-9.-]+\/?$/i, "an https origin like https://us.i.posthog.com") ??
  "https://us.i.posthog.com"
).replace(/\/+$/, "");
const SENTRY_DSN = readEnv("VITE_SENTRY_DSN", import.meta.env.VITE_SENTRY_DSN, /^https:\/\/[a-f0-9]{32}@[a-z0-9.-]+\/\d+$/i, "a public Sentry DSN like https://<32-hex-key>@o0.ingest.us.sentry.io/0");

const CLARITY_ID = readEnv("CLARITY_PROJECT_ID", CLARITY_PROJECT_ID, /^[a-z0-9]{6,20}$/, "a Clarity project id (about 10 lowercase letters and digits)");

/** True when GA4, PostHog or Clarity is configured — i.e. there is something to ask consent for. */
export const ANALYTICS_CONFIGURED = Boolean(GA4_ID || POSTHOG_KEY || CLARITY_ID);
/** True when any of the tools is configured. False = this module does nothing at all. */
export const MEASURE_CONFIGURED = Boolean(ANALYTICS_CONFIGURED || SENTRY_DSN);
/** Names for the consent banner copy: everything the visitor's "yes" switches on.
 *  Sentry is listed because "yes" also allows its session-sampled replay. */
export const CONSENT_TOOL_NAMES: readonly string[] = [
  ...(GA4_ID ? ["Google Analytics"] : []),
  ...(POSTHOG_KEY ? ["PostHog"] : []),
  ...(CLARITY_ID ? ["Microsoft Clarity"] : []),
  ...(SENTRY_DSN && SENTRY_REPLAY_SESSION_RATE > 0 ? ["Sentry"] : []),
];
/** True when a "yes" can start a screen recording (drives the banner wording). */
export const CONSENT_COVERS_RECORDING =
  Boolean(POSTHOG_KEY && POSTHOG_SESSION_REPLAY) || Boolean(CLARITY_ID) || Boolean(SENTRY_DSN && SENTRY_REPLAY_SESSION_RATE > 0);

// ── Storage helpers (private mode / blocked storage must never throw) ─────────
const CONSENT_KEY = "mf-measure-consent";
const STAFF_KEY = "mf-measure-staff";

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage blocked — choice lasts for this page only */ }
}

// ── State ────────────────────────────────────────────────────────────────────
let started = false;          // GA4 / PostHog scripts injected (Clarity: see syncClarity)
let paused = false;           // loaded, but currently not allowed to send
let sentryStarted = false;
let lastPage = "";            // last path+search a page view was sent for
let memoryChoice: ConsentChoice = null; // fallback when localStorage is unavailable
let promptForced = false;     // "Privacy choices" reopened by the visitor
let queue: [string, Record<string, Primitive>][] = [];
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

/** Re-render hook for the consent banner. Returns an unsubscribe function. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// ── Who / where is never measured ────────────────────────────────────────────
export function gpcOn(): boolean {
  return typeof navigator !== "undefined" && navigator.globalPrivacyControl === true;
}

function isStaffBrowser(): boolean {
  return lsGet(STAFF_KEY) === "1";
}

export function isExcludedPath(pathname: string): boolean {
  if (IS_PORTAL_HOST) return true;
  return NO_ANALYTICS_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

// ── /start: the embeddable start form ────────────────────────────────────────
// Inside another site's iframe the form is all there is room for: no consent
// banner is shown there, and with nobody asked, the answer is "not given" — GA4,
// PostHog and session replay stay off (essential-only). Opened directly, /start
// is an ordinary public page, except that the banner is drawn below the form
// instead of floating over it (see StartPage).
export function isStartPath(pathname: string): boolean {
  return pathname === "/start" || pathname === "/start/";
}
/** Is this page inside a frame? A parent we may not look at is still a parent. */
export function isFramed(win?: { self: unknown; top: unknown }): boolean {
  try {
    const w = win ?? (typeof window === "undefined" ? null : window);
    return !!w && w.self !== w.top;
  } catch {
    return true;
  }
}
export function isFramedStart(pathname: string, win?: { self: unknown; top: unknown }): boolean {
  return isStartPath(pathname) && isFramed(win);
}

export function getConsent(): ConsentChoice {
  const v = lsGet(CONSENT_KEY);
  if (v === "yes" || v === "no") return v;
  return memoryChoice;
}

function analyticsAllowed(pathname: string): boolean {
  return (
    ANALYTICS_CONFIGURED &&
    getConsent() === "yes" &&
    !gpcOn() &&
    !isStaffBrowser() &&
    !isExcludedPath(pathname) &&
    !isFramedStart(pathname)
  );
}

/** Should the consent banner be on screen for this path right now? */
export function shouldPrompt(pathname: string): boolean {
  if (!ANALYTICS_CONFIGURED) return false;
  if (isFramedStart(pathname)) return false; // never inside the embedded form, whatever else is true
  if (promptForced) return true;
  return getConsent() === null && !gpcOn() && !isStaffBrowser() && !isExcludedPath(pathname);
}

// ── Scrubbing ────────────────────────────────────────────────────────────────
const KEEP_PARAMS = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid|ref)$/;

/** Origin + path + campaign tags only. Drops the hash (Supabase puts tokens there)
 *  and every other query parameter; long opaque path segments become "[token]". */
export function cleanUrl(input: string): string {
  try {
    const u = new URL(input, window.location.href);
    const keep = new URLSearchParams();
    u.searchParams.forEach((v, k) => { if (KEEP_PARAMS.test(k)) keep.set(k, v.slice(0, 120)); });
    const path = u.pathname
      .split("/")
      .map((seg) => (seg.length > 24 && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) ? "[token]" : seg))
      .join("/");
    const q = keep.toString();
    return u.origin + path + (q ? "?" + q : "");
  } catch {
    return "";
  }
}

/** Mask anything shaped like an email or a long run of digits (phone, SSN, account). */
function tidy(text: unknown, max: number): string {
  return String(text ?? "")
    .replace(/\S+@\S+/g, "[email]")
    .replace(/\d[\d\s().-]{6,}/g, "[number]")
    .trim()
    .slice(0, max);
}

function scrubProps(props?: TrackProps): Record<string, Primitive> {
  const out: Record<string, Primitive> = {};
  if (!props) return out;
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = tidy(v, 80);
  }
  return out;
}

// ── Lazy start: first interaction, or 6s after load (same as the Tawk loader) ─
let ready = false;
let armed = false;
const waiting: (() => void)[] = [];

function whenReady(fn: () => void): void {
  if (ready) { fn(); return; }
  waiting.push(fn);
  if (armed) return;
  armed = true;
  const fire = () => {
    if (ready) return;
    ready = true;
    waiting.splice(0).forEach((f) => f());
  };
  (["pointermove", "pointerdown", "keydown", "scroll", "touchstart"] as const).forEach((e) =>
    window.addEventListener(e, fire, { once: true, passive: true }),
  );
  const later = () => window.setTimeout(fire, 6000);
  if (document.readyState === "complete") later();
  else window.addEventListener("load", later, { once: true });
}

function injectScript(src: string): void {
  const s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.src = src;
  document.head.appendChild(s);
}

// ── Microsoft Clarity ────────────────────────────────────────────────────────
//
// How it is driven (checked against Microsoft's docs and the open-source client,
// github.com/microsoft/clarity, 2026-12-29):
//   • The tag at https://www.clarity.ms/tag/<id> expects window.clarity to be a
//     queueing stub, loads the library from scripts.clarity.ms and starts it.
//     Calls queued before it arrives run right after its own "start".
//   • clarity("consentv2", {...}) is Microsoft's current consent call; it is sent
//     only after the visitor's "yes" (nothing of Clarity exists before that).
//   • clarity("stop") ends recording and leaves a queueing stub behind;
//     clarity("start") begins again with the same project. They are sent once per
//     change — a second "stop" would sit in the stub's queue and undo the next start.
//   • After a long idle spell Clarity suspends itself and restarts on the next
//     mouse move. That restart is its own, not ours, so while Clarity is meant to
//     be off a 2-second watch stops it again if it comes back (`v` marks it live).
//   • What is typed into a field is masked by Clarity in every masking mode and
//     never leaves the browser. Page text follows the project's masking mode
//     (Clarity → Settings → Masking; "Balanced" by default, "Strict" masks all text).
let clarityInjected = false;
let clarityRunning = false;
let clarityWatch: number | undefined;

/** Is Clarity allowed at this address? Allow-list first (default deny). Then, as
 *  Clarity reports the address bar as it is, only where there is nothing to scrub: no token-like path segment, no query string beyond campaign tags, and
 *  no "#key=value" fragment (Supabase puts sign-in tokens there). */
export function clarityUrlOk(u: { pathname: string; search: string; hash: string }): boolean {
  if (IS_PORTAL_HOST) return false;
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
  const listed = CLARITY_ALLOWED_EXACT.includes(path) || CLARITY_ALLOWED_PREFIX.some((p) => path === p || path.startsWith(p + "/"));
  if (!listed) return false;
  if (u.hash.includes("=")) return false;
  // The same two tests cleanUrl() applies: what it would rewrite, Clarity may not see.
  if (u.pathname.split("/").some((seg) => seg.length > 24 && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg))) return false;
  let clean = true;
  new URLSearchParams(u.search).forEach((_, k) => { if (!KEEP_PARAMS.test(k)) clean = false; });
  return clean;
}

function clarityConsent(): void {
  window.clarity?.("consentv2", { ad_Storage: CLARITY_AD_STORAGE ? "granted" : "denied", analytics_Storage: "granted" });
}

/** Bring Clarity in line with `want`. Idempotent; sends "start" / "stop" only on a change. */
function syncClarity(want: boolean): void {
  if (!CLARITY_ID) return;
  if (!clarityInjected) {
    // First start only ever happens inside the consented, lazy start of GA4 / PostHog.
    if (!want || !started) return;
    clarityInjected = true;
    clarityRunning = true;
    const stub: NonNullable<Window["clarity"]> = function () {
      // The tag reads the queue as argument lists.
      // eslint-disable-next-line prefer-rest-params
      (stub.q = stub.q || []).push(arguments);
    };
    window.clarity = window.clarity || stub;
    clarityConsent();
    const s = document.createElement("script");
    s.async = true;
    s.src = `https://www.clarity.ms/tag/${CLARITY_ID}`;
    document.head.appendChild(s);
    return;
  }
  if (want === clarityRunning) return;
  clarityRunning = want;
  window.clearInterval(clarityWatch);
  if (want) {
    window.clarity?.("start");
    clarityConsent(); // same answer again: a restarted instance must not fall back to cookieless
  } else {
    window.clarity?.("stop");
    clarityWatch = window.setInterval(() => {
      if (!clarityRunning && window.clarity?.v) window.clarity("stop");
    }, 2000);
  }
}

// ── GA4 + PostHog ────────────────────────────────────────────────────────────
function setGaDisabled(disabled: boolean): void {
  if (GA4_ID) (window as unknown as Record<string, unknown>)[`ga-disable-${GA4_ID}`] = disabled;
}

function startAnalytics(): void {
  if (started) return;
  started = true;

  if (GA4_ID) {
    setGaDisabled(false);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      // gtag.js requires the real `arguments` object, not an array.
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag("js", new Date());
    // send_page_view is left at its default (true): this config call counts the
    // FIRST page exactly once. Every later SPA navigation is counted by GA4's own
    // Enhanced Measurement ("page changes based on browser history events", on by
    // default) — we send no page_view by hand, so nothing is counted twice.
    // page_location is kept current (and scrubbed) by beforeNavigate() below.
    window.gtag("config", GA4_ID, {
      page_location: cleanUrl(window.location.href),
      allow_google_signals: GA_ADS_SIGNALS,
      allow_ad_personalization_signals: GA_ADS_SIGNALS,
    });
    const s = document.createElement("script");
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${GA4_ID}`;
    document.head.appendChild(s);
  }

  if (POSTHOG_KEY) {
    // PostHog's documented loader contract, written out: an array stub with `_i`
    // (pending init calls) and `__SV`; array.js replays `_i` and any queued
    // [method, ...args] entries once it loads.
    const stub = [] as unknown as PostHogLike & unknown[] & { _i: unknown[]; people: unknown[]; __SV: number };
    stub._i = [];
    stub.people = [];
    stub.__SV = 1;
    for (const method of ["capture", "startSessionRecording", "stopSessionRecording"]) {
      stub[method] = (...args: unknown[]) => { stub.push([method, ...args]); };
    }
    window.posthog = stub;
    stub._i.push([
      POSTHOG_KEY,
      {
        api_host: POSTHOG_HOST,
        person_profiles: "identified_only", // we never call identify(): visitors stay anonymous
        capture_pageview: false,            // $pageview is sent by hand on every route change (no double count)
        capture_pageleave: false,
        // Clicks on links and buttons only. Never form/input/select/textarea, so no
        // field value or "change" event can be captured.
        autocapture: { dom_event_allowlist: ["click"], element_allowlist: ["a", "button"] },
        // Session replay: on (POSTHOG_SESSION_REPLAY), every input masked — nothing a
        // visitor types (SSN, bank, password, anything) is ever in a recording.
        // It also needs "Record user sessions" switched on in the PostHog project.
        disable_session_recording: !POSTHOG_SESSION_REPLAY,
        session_recording: { maskAllInputs: true, maskInputOptions: { password: true } },
        before_send: (event: { properties?: Record<string, unknown> } | null) => {
          if (!event || paused) return null;
          const p = event.properties ?? {};
          for (const k of ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer", "$session_entry_url", "$session_entry_referrer", "$prev_pageview_url"]) {
            const v = p[k];
            if (typeof v === "string" && /^https?:/.test(v)) p[k] = cleanUrl(v);
          }
          return event;
        },
      },
      undefined,
    ]);
    injectScript(POSTHOG_HOST.replace(".i.posthog.com", "-assets.i.posthog.com") + "/static/array.js");
  }

  syncClarity(clarityUrlOk(window.location));

  const pending = queue;
  queue = [];
  pending.forEach(([name, props]) => send(name, props));
}

function send(name: string, props: Record<string, Primitive>): void {
  if (!started || paused) return;
  window.gtag?.("event", name, props);
  if (POSTHOG_KEY) window.posthog?.capture(name, props);
}

/** Call a PostHog method on the real instance or the pre-load stub (which queues it). */
function posthogCall(method: string): void {
  const ph = window.posthog;
  const fn = ph?.[method];
  if (typeof fn === "function") (fn as () => void).call(ph);
}

/** PostHog only. GA4 counts its own page views (see startAnalytics). */
function sendPageView(): void {
  if (!started || paused || !POSTHOG_KEY) return;
  const key = window.location.pathname + window.location.search;
  if (key === lastPage) return; // StrictMode double-effect / start + effect in the same tick
  lastPage = key;
  window.posthog?.capture("$pageview", { $current_url: cleanUrl(window.location.href) });
}

function setPaused(next: boolean): void {
  if (!started || paused === next) return;
  paused = next;
  setGaDisabled(next);
  if (POSTHOG_KEY && POSTHOG_SESSION_REPLAY) posthogCall(next ? "stopSessionRecording" : "startSessionRecording");
  if (next) { lastPage = ""; queue = []; }
}

/** Bring GA4 / PostHog pause state and the Sentry replay mode in line with `pathname`.
 *  Synchronous, idempotent. Returns whether GA4 + PostHog may send from that path. */
function applyState(pathname: string, url: { pathname: string; search: string; hash: string } = window.location): boolean {
  const ok = analyticsAllowed(pathname);
  if (started) setPaused(!ok);
  syncClarity(ok && !paused && clarityUrlOk(url));
  syncSentryReplay(pathname);
  return ok;
}

// A SPA navigation is a history call, not a page load. GA4's Enhanced Measurement
// hooks the same calls and sends its page_view from inside them, so pausing in a
// React effect would be too late: a move from a public page INTO /admin would
// already have been reported. This runs BEFORE the URL changes (and before gtag's
// own hook fires, since gtag calls the previous pushState first and reports after):
// it flips ga-disable / replay for the DESTINATION and hands GA4 a scrubbed URL.
function beforeNavigate(target: unknown): void {
  try {
    const next = new URL(String(target ?? ""), window.location.href);
    if (next.origin !== window.location.origin) return;
    const ok = applyState(next.pathname, next);
    if (ok && started && GA4_ID) window.gtag?.("set", { page_location: cleanUrl(next.href) });
  } catch { /* never let measurement break navigation */ }
}

if (typeof window !== "undefined" && typeof history !== "undefined" && MEASURE_CONFIGURED) {
  (["pushState", "replaceState"] as const).forEach((k) => {
    const original = history[k];
    history[k] = function (this: History, ...args: Parameters<History["pushState"]>) {
      beforeNavigate(args[2]);
      return original.apply(this, args);
    };
  });
  // Back/forward: the URL has already changed; registered before gtag.js exists, so it runs first.
  window.addEventListener("popstate", () => beforeNavigate(window.location.href), true);
}

// ── Sentry (errors + tracing + replay) ───────────────────────────────────────
//
// What decides what (read this before changing anything):
//   • WHICH features exist is decided in Sentry, not here. The Loader Script
//     serves a bundle built from Project Settings → SDK Setup → Loader Script;
//     "Tracing" and "Session Replay" are OFF there by default and must be switched
//     ON, or the bundle has no tracing/replay code and the rates below do nothing
//     (we detect that and carry on with errors only).
//   • HOW MUCH is decided here, by the three SENTRY_* constants at the top.
//   • Replay has two modes. BUFFER: record into memory, send only if an error
//     happens (then keep recording that session). SESSION: record and send from
//     the start. Sentry is initialised with session sampling at 0, so it always
//     begins in BUFFER mode; we roll the SENTRY_REPLAY_SESSION_RATE dice ourselves
//     once per page load and switch to SESSION mode only while the visitor has
//     said yes AND is on a public page AND is not staff / GPC. Walking into
//     /admin or /portal drops it back to BUFFER before that screen renders.
//   • Privacy is Sentry Replay's default and is set explicitly: all text masked,
//     all media blocked, all inputs masked — on every page, both modes.
let sentryReplay: SentryReplayLike | null = null;
let sentryReplayMode: "buffer" | "session" = "buffer";
let sentryReplayBusy = false;
let sentryReplaySampled: boolean | null = null;

/** One roll per browser tab session, remembered in sessionStorage so a reload does
 *  not re-roll. Only ever called (and stored) after the visitor has said yes. */
function sessionReplaySampled(): boolean {
  if (sentryReplaySampled !== null) return sentryReplaySampled;
  const KEY = "mf-measure-replay";
  let stored: string | null = null;
  try { stored = sessionStorage.getItem(KEY); } catch { /* storage blocked */ }
  sentryReplaySampled = stored === "1" || stored === "0" ? stored === "1" : Math.random() < SENTRY_REPLAY_SESSION_RATE;
  try { sessionStorage.setItem(KEY, sentryReplaySampled ? "1" : "0"); } catch { /* this page load only */ }
  return sentryReplaySampled;
}

function wantsSessionReplay(pathname: string): boolean {
  return (
    getConsent() === "yes" &&
    !gpcOn() &&
    !isStaffBrowser() &&
    !isExcludedPath(pathname) &&
    !isFramedStart(pathname) &&
    sessionReplaySampled()
  );
}

function syncSentryReplay(pathname: string): void {
  const replay = sentryReplay;
  if (!replay || sentryReplayBusy) return;
  const want = wantsSessionReplay(pathname) ? "session" : "buffer";
  if (want === sentryReplayMode) return;
  sentryReplayMode = want;
  sentryReplayBusy = true;
  // stop() flushes what is owed and ends the current replay; then begin again in the new mode.
  Promise.resolve()
    .then(() => replay.stop())
    .then(() => { if (want === "session") replay.start(); else replay.startBuffering(); })
    .catch(() => { /* replay is best-effort; errors and tracing are unaffected */ })
    .then(() => {
      sentryReplayBusy = false;
      syncSentryReplay(window.location.pathname); // state may have moved while we were switching
    });
}

/** Sentry keeps the visitor's IP address (owner decision). "{{auto}}" asks Sentry to
 *  take it from the connection; set explicitly because newer SDKs only do that by
 *  themselves when sendDefaultPii is on, and we keep that off. Nothing else about
 *  the user is ever attached. */
const SENTRY_USER = { ip_address: "{{auto}}" } as const;

function startSentry(): void {
  if (sentryStarted || !SENTRY_DSN) return;
  sentryStarted = true;
  const key = SENTRY_DSN.slice("https://".length, SENTRY_DSN.indexOf("@"));
  const host = window.location.hostname;

  window.sentryOnLoad = () => {
    const S = window.Sentry;
    if (!S) return;
    const integrations: unknown[] = [];
    if (typeof S.browserTracingIntegration === "function" && SENTRY_TRACES_SAMPLE_RATE > 0) {
      integrations.push(S.browserTracingIntegration());
    }
    if (typeof S.replayIntegration === "function" && (SENTRY_REPLAY_SESSION_RATE > 0 || SENTRY_REPLAY_ON_ERROR_RATE > 0)) {
      sentryReplay = S.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
        // Replays also log console output, request URLs and page URLs. Console can
        // carry merchant rows from staff screens; URLs can carry tokens and filters.
        beforeAddRecordingEvent: (ev: ReplayRecordingEventLike) => {
          const d = ev.data;
          if (ev.type === 4 && d?.href) d.href = cleanUrl(d.href);
          if (d?.tag === "breadcrumb" && d.payload?.category === "console") return null;
          if (d?.tag === "performanceSpan" && d.payload?.description && /^https?:/.test(d.payload.description)) {
            d.payload.description = cleanUrl(d.payload.description);
          }
          return ev;
        },
      });
      integrations.push(sentryReplay);
    }

    S.init({
      dsn: SENTRY_DSN,
      release: typeof __BUILD_ID__ !== "undefined" ? __BUILD_ID__ : undefined,
      environment: /^(localhost|127\.)|deploy-preview|--/.test(host) ? "preview" : "production",
      sendDefaultPii: false,
      integrations,
      tracesSampleRate: SENTRY_TRACES_SAMPLE_RATE,
      tracePropagationTargets: [window.location.origin], // never add trace headers to Supabase / third parties
      replaysSessionSampleRate: 0, // always start in BUFFER mode — see the note above; we switch by hand
      replaysOnErrorSampleRate: SENTRY_REPLAY_ON_ERROR_RATE,
      maxBreadcrumbs: 20,
      allowUrls: [window.location.origin], // third-party scripts and extensions aren't ours to fix
      ignoreErrors: [/ResizeObserver loop/, /^Script error/, /Load failed|Failed to fetch|NetworkError/],
      beforeBreadcrumb: (b: SentryBreadcrumbLike) => {
        // console.* and ui.* crumbs can carry merchant data (logged rows, aria-labels,
        // typed text) from staff screens — drop them entirely.
        if (b.category === "console" || b.category?.startsWith("ui.")) return null;
        if (b.data) {
          for (const k of ["url", "from", "to"]) {
            const v = b.data[k];
            if (typeof v === "string") b.data[k] = cleanUrl(v);
          }
        }
        return b;
      },
      beforeSend: (e: SentryEventLike) => {
        e.user = { ...SENTRY_USER };
        e.request = { url: cleanUrl(e.request?.url || window.location.href) };
        e.exception?.values?.forEach((x) => { if (x.value) x.value = tidy(x.value, 300); });
        if (e.message) e.message = tidy(e.message, 300);
        e.tags = { ...e.tags, side: "browser", area: isExcludedPath(window.location.pathname) ? "private" : "public" };
        return e;
      },
      // Performance traces: same URL hygiene. Query strings on our own Supabase calls
      // can hold filters such as an email address; path tokens become "[token]".
      // Sentry SDK 11 streams spans by default and then IGNORES beforeSendTransaction
      // (seen live 2026-12-29: the scrubber below never ran). "static" keeps whole
      // transactions so it does. If Sentry removes static mode, port this to beforeSendSpan.
      traceLifecycle: "static",
      beforeSendTransaction: (e: SentryEventLike) => {
        e.user = { ...SENTRY_USER };
        if (e.request) e.request = { url: cleanUrl(e.request.url || window.location.href) };
        if (e.transaction?.startsWith("/")) e.transaction = cleanUrl(e.transaction).slice(window.location.origin.length);
        // The same keys live in two places: each child span's data AND the page-load
        // span's own data (contexts.trace.data) — the second carried the full page
        // address, query string included, until 2026-12-29.
        const scrubData = (d?: Record<string, unknown>) => {
          if (!d) return;
          for (const k of ["http.query", "http.fragment", "url.query", "url.fragment"]) delete d[k];
          for (const k of ["url", "http.url", "url.full"]) {
            const v = d[k];
            if (typeof v === "string") d[k] = cleanUrl(v);
          }
        };
        scrubData(e.contexts?.trace?.data);
        e.spans?.forEach((span) => {
          if (span.description) span.description = span.description.replace(/https?:\/\/\S+/g, (u) => cleanUrl(u));
          scrubData(span.data);
        });
        return e;
      },
    });
    S.setUser?.({ ...SENTRY_USER });
    syncSentryReplay(window.location.pathname);
  };

  const s = document.createElement("script");
  s.async = true;
  s.crossOrigin = "anonymous";
  s.src = `https://js.sentry-cdn.com/${key}.min.js`;
  // With tracing or replay enabled in the project the loader fetches the SDK at once
  // anyway; forceLoad() makes that true regardless, so traces/replay never wait for
  // a first error.
  s.onload = () => { window.Sentry?.forceLoad?.(); };
  document.head.appendChild(s);
}

// ── Public API ───────────────────────────────────────────────────────────────

/** Call on every route change (and when consent / staff status changes). */
export function onRoute(pathname: string): void {
  if (!MEASURE_CONFIGURED || typeof window === "undefined") return;
  if (SENTRY_DSN) whenReady(startSentry);
  if (!ANALYTICS_CONFIGURED) { syncSentryReplay(pathname); return; }

  const ok = applyState(pathname);
  if (!ok) return;
  if (started) { sendPageView(); return; }
  whenReady(() => {
    // Re-check at fire time: the visitor may have moved or changed their mind.
    if (!analyticsAllowed(window.location.pathname)) return;
    startAnalytics();
    sendPageView();
  });
}

/** Record the visitor's answer from the consent banner. */
export function setConsent(yes: boolean): void {
  memoryChoice = yes ? "yes" : "no";
  lsSet(CONSENT_KEY, memoryChoice);
  promptForced = false;
  if (!yes) {
    queue = [];
    setPaused(true);
    setGaDisabled(true);
    syncClarity(false);
    // Remove anything GA4 / PostHog / Clarity already stored in this browser.
    try {
      const bare = window.location.hostname.replace(/^www\./, "");
      document.cookie.split(";").forEach((c) => {
        const name = c.split("=")[0].trim();
        if (!/^(_ga|ph_|_clck|_clsk)/.test(name)) return;
        ["", `; domain=.${bare}`, `; domain=${window.location.hostname}`].forEach((dom) => {
          document.cookie = `${name}=; path=/; max-age=0${dom}`;
        });
      });
      Object.keys(localStorage).filter((k) => k.startsWith("ph_")).forEach((k) => localStorage.removeItem(k));
    } catch { /* nothing stored, or storage blocked */ }
  }
  onRoute(window.location.pathname);
  notify();
}

/** Reopen the banner so a visitor can change their answer (wire to a footer "Privacy choices" link). */
export function openPrivacyChoices(): void {
  if (!ANALYTICS_CONFIGURED) return;
  promptForced = true;
  notify();
}

/** Close a reopened banner without changing the stored answer. */
export function closePrivacyChoices(): void {
  promptForced = false;
  notify();
}

/** Signed-in staff are never counted — sticky for this browser, like the reference's measure-staff flag. */
export function markStaff(): void {
  if (!ANALYTICS_CONFIGURED || isStaffBrowser()) return;
  lsSet(STAFF_KEY, "1");
  onRoute(window.location.pathname);
  notify();
}

/**
 * Count something that happened. Sent to GA4 and PostHog (not Clarity) only when the visitor
 * has said yes and the current page is measurable; otherwise dropped.
 * NEVER pass names, emails, phone numbers, SSNs or free text — use fixed labels
 * (e.g. { form: "apply" }). Strings are masked and cut to 80 chars regardless.
 */
export function track(name: string, props?: TrackProps): void {
  if (!ANALYTICS_CONFIGURED || typeof window === "undefined") return;
  if (!analyticsAllowed(window.location.pathname)) return;
  const clean = scrubProps(props);
  if (started) { send(name, clean); return; }
  if (queue.length < 40) queue.push([name, clean]); // consented, waiting for the lazy start
}

// ── Leads and softer signals ─────────────────────────────────────────────────
// One vocabulary for the whole site (growth/tracking.md lists every path):
//   generate_lead   a visitor's details were ACCEPTED by our server (a real
//                   success answer — never a click, a page view or a failed send).
//                   GA4's recommended event; `lead_source` is its own parameter.
//   tool_complete   a calculator or assessment showed the visitor a result.
//   recruit_apply   someone applied to work with us (not a customer lead).
// Parameters are fixed labels from the lists below and nothing else: no name,
// email, phone, business, amount or free text ever travels with these events.
// All three go through track(), so every rule above still decides whether
// anything is sent (consent "yes", not GPC, not staff, not an excluded path, not
// the framed /start form).
export type LeadSource = "apply" | "start" | "contact" | "optin" | "calculator" | "assessment" | "partners" | "chat";
export type LeadFormId =
  | "apply_long"            // /apply, the long form
  | "start_application"     // the short start form (/apply in its short mode, and /start)
  | "contact"               // /contact
  | "optin"                 // /optin
  | "calc_advance_cost"     // /calculators/advance-cost
  | "calc_funding_amount"   // /calculators/how-much-can-i-get
  | "assess_funding_readiness"
  | "assess_funding_matcher"
  | "assess_funding_affordability"
  | "assess_business_health"
  | "assess_cash_flow_gap"
  | "partner_signup"        // /partners
  | "chat_prechat"          // Tawk.to pre-chat form
  | "chat_offline";         // Tawk.to offline ("leave a message") form
export type ToolName =
  | "advance_cost_calculator"
  | "funding_amount_calculator"
  | "funding_readiness_score"
  | "funding_matcher"
  | "funding_affordability"
  | "business_health_scorecard"
  | "cash_flow_gap_analyzer";

// Once per page load for each key: a re-render, a double submit, a "start over"
// on an assessment or a second message from the same visitor is not a second lead.
const sentOnce = new Set<string>();
function trackOnce(key: string, name: string, props: TrackProps): void {
  if (sentOnce.has(key)) return;
  sentOnce.add(key);
  track(name, props);
}

/** A lead form was accepted. Call ONLY after the server's success answer. */
export function trackLead(source: LeadSource, formId: LeadFormId): void {
  trackOnce(`lead:${formId}`, "generate_lead", { lead_source: source, form_id: formId });
}

/** A calculator or assessment showed its result. Not a lead on its own. */
export function trackToolComplete(tool: ToolName): void {
  trackOnce(`tool:${tool}`, "tool_complete", { tool_name: tool });
}

/** A closer/recruiting application was saved. Kept apart from customer leads. */
export function trackRecruitApply(formId: "closer_earnings"): void {
  trackOnce(`recruit:${formId}`, "recruit_apply", { form_id: formId });
}

// ── Tawk.to chat forms ───────────────────────────────────────────────────────
// index.html loads the widget and already reports chat_open / chat_start (that a
// chat happened — not a lead: nobody has given us a way to reach them yet). The
// two callbacks below are the moments a visitor DOES hand over contact details
// in the chat: the pre-chat form and the offline "leave a message" form (Tawk
// JavaScript API, developer.tawk.to/jsapi, read 2026-12-29). Tawk passes the
// form's contents to the callback; they are deliberately not read.
// Neither callback is set anywhere else — if index.html ever sets them, remove
// these, or the later assignment silently replaces the earlier one.
function hookChatForms(): void {
  const w = window as unknown as { Tawk_API?: Record<string, unknown> };
  const api = (w.Tawk_API = w.Tawk_API || {});
  if (!api.onPrechatSubmit) api.onPrechatSubmit = () => { trackLead("chat", "chat_prechat"); };
  if (!api.onOfflineSubmit) api.onOfflineSubmit = () => { trackLead("chat", "chat_offline"); };
}

// ── Passive click events (same names as the reference) ───────────────────────
if (typeof window !== "undefined" && ANALYTICS_CONFIGURED) {
  window.privacyChoices = openPrivacyChoices;
  hookChatForms();
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest?.("[data-track],a[href]");
      if (!el) return;
      const name = el.getAttribute("data-track");
      if (name) { track(name, { what: el.getAttribute("data-what") }); return; }
      const href = el.getAttribute("href") || "";
      if (/^tel:/i.test(href)) track("phone_click");
      else if (/^mailto:/i.test(href)) track("email_click");
    },
    true,
  );
}
