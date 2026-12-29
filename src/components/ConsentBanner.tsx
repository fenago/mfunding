import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CONSENT_COVERS_RECORDING,
  CONSENT_TOOL_NAMES,
  closePrivacyChoices,
  getConsent,
  gpcOn,
  setConsent,
  shouldPrompt,
  subscribe,
  GA_ADS_SIGNALS,
} from "../lib/measure";

// Cookie-consent card for GA4 + PostHog + Microsoft Clarity (and Sentry's
// session-sampled replay). The tools are named from CONSENT_TOOL_NAMES, so
// Clarity appears in the sentence exactly when CLARITY_PROJECT_ID is set.
// Renders nothing unless one of them is configured AND this visitor still owes
// an answer (or reopened their choices). The wording must stay TRUE to what a
// "yes" switches on in src/lib/measure.ts — session replay is on, so it says so.
//
// Inline UI only — no alert/confirm/prompt (owner rule). Yes and No are the same
// size, weight and colour on purpose: Decline gets equal prominence.
//
// Placement: bottom-LEFT, because the Tawk.to bubble owns bottom-right. On narrow
// screens the card is nearly full width, so it sits above the bubble instead.
// Position/colours are inline styles so no page-level <style> that reuses a
// Tailwind class name can move or recolour it (see unlayered-css-beats-tailwind).

const BUTTON =
  "min-h-11 flex-1 cursor-pointer rounded-lg px-4 py-2 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-white";
const BUTTON_STYLE = { background: "#0BA968", color: "#06231A" } as const;

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * `inFlow` — for a page that is nothing but a form (/start): the card takes its
 * place in the page, under the form, instead of floating over the tick and the
 * button. Same words, same two buttons.
 */
export default function ConsentBanner({ pathname, inFlow = false }: { pathname: string; inFlow?: boolean }) {
  const [, bump] = useState(0);
  useEffect(() => subscribe(() => bump((n) => n + 1)), []);

  // Build-time prerender (no browser): a visitor's answer cannot be known there,
  // so the banner is never written into static HTML. It appears in the browser,
  // where the visitor's own stored choice decides.
  if (typeof window === "undefined") return null;
  if (!shouldPrompt(pathname)) return null;

  const gpc = gpcOn();
  const answered = getConsent() !== null;

  return (
    <section
      aria-label="Privacy choices"
      data-consent-banner={inFlow ? "in-flow" : "floating"}
      className={`${inFlow ? "" : "bottom-[5.5rem] sm:bottom-4 "}w-[calc(100vw-2rem)] max-w-[26rem] rounded-2xl p-5 text-sm leading-relaxed shadow-2xl`}
      style={{
        ...(inFlow ? { position: "static", margin: "16px auto 0" } : { position: "fixed", left: "1rem", zIndex: 70 }),
        background: "#06231A",
        color: "#FFFFFF",
        border: "1px solid rgba(255,255,255,0.22)",
      }}
    >
      {gpc ? (
        <>
          <p style={{ margin: 0 }}>
            Your browser sends a Global Privacy Control signal, so visit measurement stays off on this site.
          </p>
          <div className="mt-4 flex gap-3">
            <button type="button" className={BUTTON} style={BUTTON_STYLE} onClick={closePrivacyChoices}>
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            {CONSENT_COVERS_RECORDING ? "May we measure and record your visit?" : "May we count your visit?"} We use{" "}
            {joinNames(CONSENT_TOOL_NAMES)} to see how this site is used so we can improve it.{" "}
            {CONSENT_COVERS_RECORDING &&
              "Some visits are recorded as a replay of the screen; anything you type is hidden and never recorded. "}
            {GA_ADS_SIGNALS && "Google may also use your visit to show you our ads on other sites. "}
            Saying no changes nothing about what you can do here.{" "}
            <Link to="/privacy" style={{ color: "#FFFFFF", textDecoration: "underline" }}>
              Privacy policy
            </Link>
          </p>
          <div className="mt-4 flex gap-3">
            <button type="button" className={BUTTON} style={BUTTON_STYLE} onClick={() => setConsent(true)}>
              Yes, that&rsquo;s fine
            </button>
            <button type="button" className={BUTTON} style={BUTTON_STYLE} onClick={() => setConsent(false)}>
              No thanks
            </button>
          </div>
          {answered && (
            <p className="mt-3 text-xs" style={{ marginBottom: 0, opacity: 0.8 }}>
              Your current answer: {getConsent() === "yes" ? "yes" : "no"}.
            </p>
          )}
        </>
      )}
    </section>
  );
}
