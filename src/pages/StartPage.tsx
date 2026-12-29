import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import StartApplicationForm from "@/components/application/StartApplicationForm";
import { nextFromQuery, productFromQuery } from "@/lib/startApplication";
import { OS_CSS, useOSFonts } from "@/components/landing/os/OSKit";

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
 * Framing is allowed for this path only — see netlify/edge-functions/start-frame.ts.
 */
export default function StartPage() {
  useOSFonts();
  const { search } = useLocation();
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
      <div ref={box} style={{ padding: "12px" }}>
        <StartApplicationForm product={productFromQuery(search)} campaign={new URLSearchParams(search).get("campaign")} next={nextFromQuery(search)} />
      </div>
    </div>
  );
}
