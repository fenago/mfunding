import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import ConsentBanner from "@/components/ConsentBanner";
import { MEASURE_CONFIGURED } from "@/lib/measure";
import StartApplicationForm from "@/components/application/StartApplicationForm";
import { nextFromQuery, productFromQuery } from "@/lib/startApplication";
import { OS_CSS, useOSFonts } from "@/components/landing/os/OSKit";
import SEO from "@/components/seo/SEO";

/**
 * StartPage — the public route /start: ONLY the short start form, for embedding.
 * No site header or footer and a see-through background, so a GoHighLevel landing
 * page can put it in an iframe:
 *
 *   <iframe src="https://mfunding.net/start?product=advance&campaign=SYN-RT-2026-001">
 *
 * `product` (one of the five, else an advance) and `campaign` come from the query
 * string. `next=1west` or `next=giggle` makes it a partner page: after the six
 * answers the visitor is sent on to that partner's application (a fixed address
 * in START_NEXT — the query string can name it, never supply it).
 *
 * The host page hears two messages, neither with anything about the person:
 *   { type: "mfunding:application-started" }        fire the conversion event
 *   { type: "mfunding:start-height", height }       size the iframe to the form
 *
 * Nothing floats over the form: the chat widget is never loaded on /start
 * (index.html), and the cookie card is under the form when the page is opened
 * directly and absent — with nothing measured — when it is framed.
 *
 * Framing is allowed for this path only — see netlify/edge-functions/start-frame.ts.
 */
export default function StartPage() {
  useOSFonts();
  const { pathname, search } = useLocation();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The site's body has a solid colour; inside an iframe the host page should show through.
    const was = document.body.style.background;
    document.body.style.background = "transparent";
    return () => {
      document.body.style.background = was;
    };
  }, []);

  useEffect(() => {
    // Reached from another page of the site without a reload, the chat bubble may
    // already be there: hide it while the form is on screen. (A fresh load of /start
    // never loads it — index.html.)
    type Chat = { hideWidget?: () => void; showWidget?: () => void };
    const w = window as unknown as { __mfNoChat?: boolean; Tawk_API?: Chat };
    const chat = (fn: "hideWidget" | "showWidget") => {
      try {
        w.Tawk_API?.[fn]?.();
      } catch {
        /* the widget is not there to hide */
      }
    };
    w.__mfNoChat = true;
    chat("hideWidget");
    return () => {
      w.__mfNoChat = false;
      chat("showWidget");
    };
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el || window.parent === window || typeof ResizeObserver === "undefined") return;
    const tell = () => window.parent.postMessage({ type: "mfunding:start-height", height: Math.ceil(el.getBoundingClientRect().height) }, "*");
    const ro = new ResizeObserver(tell);
    ro.observe(el);
    tell();
    return () => ro.disconnect();
  }, []);

  return (
    <div className="os-root" style={{ background: "transparent" }}>
      <style>{OS_CSS}</style>
      <SEO
        title="Start a Business Funding Request"
        description="Answer six short questions to start a business funding request with Momentum Funding. No upfront fees for our service."
        keywords="start business funding request, business funding application"
      />
      <div ref={box} style={{ padding: "12px" }}>
        <StartApplicationForm product={productFromQuery(search)} campaign={new URLSearchParams(search).get("campaign")} next={nextFromQuery(search)} />
        {/* Opened directly: the consent card sits here, under the form, never over the button.
            In an iframe it is not shown at all and nothing is measured (shouldPrompt, measure.ts). */}
        {MEASURE_CONFIGURED && <ConsentBanner pathname={pathname} inFlow />}
      </div>
    </div>
  );
}
