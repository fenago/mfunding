// The short public start form: six answers, one tick, one button. The visitor is in the
// system the moment it is accepted; going on to the full application is their choice.
//
// WORDS. `product` is fixed by the page and never asked. For an advance — and by
// default — nothing here uses a lending word; only the loan products do (the
// heading, from START_WORDS). No claim is made here that the site does not already
// make. Checked by scripts/universalAppUi.test.mjs.
//
// IN AN IFRAME (the /start page inside a GoHighLevel landing page): the finish
// button opens the application in the top window, and the host page is told an
// application started — with no personal detail in the message.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import TcpaConsent from "@/components/ui/TcpaConsent";
import { recordConsent } from "@/lib/consent";
import { isStartPath, trackLead } from "@/lib/measure";
import { startApplication, START_EXISTING, type StartResult } from "@/lib/applicationLinkClient";
import {
  checkStart, composeCampaign, EMPTY_START, formatMoneyTyped, formatPhoneTyped, startBody, START_FIELD_HINT, NO_FEE_LINE, partnerAfterLine, partnerLine, START_NEXT, START_NEXT_CAMPAIGN, START_NEXT_WORDS, START_WORDS,
  type StartAnswers, type StartField, type StartNext, type StartProduct,
} from "@/lib/startApplication";
import { attributionSearch } from "@/lib/utmCapture";
import { SUPPORT_PHONE, SUPPORT_TEL } from "./MerchantApplicationView";

/** What the host page of an iframe hears. Nothing about the person. */
export const STARTED_MESSAGE = { type: "mfunding:application-started" } as const;
export const FINISH_LABEL = "Finish my application now";
/** Partner mode (`next`): said under the button, and after a submit that went through. */
export const NEXT_HEADLINE = "Thanks — taking you to the application now…";
export const NEXT_LABEL = "Continue to the application";
const NEXT_AFTER_MS = 1500;
const NETWORK = "That didn't go through — nothing was lost. Your answers are still here.";

/** `network` is ours: the call never got an answer. Everything else is the server's. */
export type StartOutcome = StartResult | { kind: "network" };

type Props = {
  /** Fixed by the page, never asked. */
  product?: StartProduct;
  /** A campaign tag; the page's utm values are added after it. */
  campaign?: string | null;
  heading?: string;
  /** "h1" where the form IS the page (/apply); "h2" inside a page that has its own. */
  headingTag?: "h1" | "h2";
  subheading?: string;
  /**
   * Partner mode: after a submit that went through, send the visitor on to this
   * named destination (START_NEXT) instead of offering our own application. The
   * visitor is not choosing a product here, so the words are neutral whatever
   * `product` says, and `start` is sent "advance" because it will not accept none.
   */
  next?: StartNext | null;
  /** The call itself — a prop so the form can be drawn and tested without a network. */
  start?: typeof startApplication;
  /** For tests and static renders: draw the form as it looks after this answer. */
  initialOutcome?: StartOutcome;
};

function tellHost() {
  try {
    if (typeof window !== "undefined" && window.parent && window.parent !== window) window.parent.postMessage(STARTED_MESSAGE, "*");
  } catch {
    /* a host page that cannot be reached is not the visitor's problem */
  }
}

export default function StartApplicationForm({ product: asked = "advance", campaign = null, heading, subheading, next = null, start = startApplication, initialOutcome, headingTag: H = "h2" }: Props) {
  const product: StartProduct = next ? "advance" : asked;
  const onward = next ? START_NEXT[next] : null;
  const words = next ? START_NEXT_WORDS[next] : null;
  const [a, setA] = useState<StartAnswers>(EMPTY_START);
  const [trap, setTrap] = useState("");
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<StartOutcome | null>(initialOutcome ?? null);
  const [bad, setBad] = useState<Set<string>>(() => new Set(initialOutcome?.kind === "invalid" ? initialOutcome.fields : []));
  const consentRecorded = useRef(false);

  const set = <K extends keyof StartAnswers>(k: K, v: StartAnswers[K], field: StartField) => {
    setA((s) => ({ ...s, [k]: v }));
    if (bad.has(field)) setBad((b) => { const n = new Set(b); n.delete(field); return n; });
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending) return;
    const local = checkStart(a);
    if (local.length) {
      setBad(new Set(local));
      setOutcome({ kind: "invalid", fields: local, message: "Please check the highlighted answers and try again." });
      return;
    }
    setSending(true);
    setOutcome(null);
    // The tags in this address, else the ones the visitor arrived with earlier (src/lib/utmCapture.ts).
    const search = attributionSearch(typeof window === "undefined" ? "" : window.location.search);
    const page = typeof window === "undefined" ? "/start" : window.location.pathname;
    try {
      // Durable proof of the consent tick, the same record the old apply form writes. Once per form.
      if (!consentRecorded.current && trap === "") {
        consentRecorded.current = true;
        await recordConsent({ name: `${a.first} ${a.last}`.trim(), email: a.email.trim(), phone: a.phone, source: "start-application", page });
      }
      const r = await start(startBody(a, product, composeCampaign(campaign, search, next ? START_NEXT_CAMPAIGN[next] : undefined), trap, next));
      setOutcome(r);
      if (r.kind === "invalid") setBad(new Set(r.fields));
      if (r.kind === "link") tellHost();
      // A new application was accepted (not "existing", not the hidden-box trap). Fixed labels only.
      if (r.kind === "link" && trap === "") trackLead(isStartPath(page) ? "start" : "apply", "start_application");
    } catch {
      setOutcome({ kind: "network" });
    } finally {
      setSending(false);
    }
  }

  // Partner mode: once the answers are in (a new application, or one we already
  // hold — a known visitor is sent on too), move the TOP window, not the iframe.
  // If the browser blocks the move, the link on screen does the same thing.
  const leaving = !!onward && (outcome?.kind === "link" || outcome?.kind === "existing");
  useEffect(() => {
    if (!leaving || !onward) return;
    const t = setTimeout(() => {
      try {
        (window.top ?? window).location.href = onward;
      } catch {
        /* blocked: the Continue link is on screen */
      }
    }, NEXT_AFTER_MS);
    return () => clearTimeout(t);
  }, [leaving, onward]);

  const call = <a href={SUPPORT_TEL} className="sa-call">{SUPPORT_PHONE}</a>;

  if (leaving && onward) {
    return (
      <div className="sa-root" data-start-state="next">
        <style>{SA_CSS}</style>
        <div className="sa-card sa-done" role="status">
          <H className="sa-h">{NEXT_HEADLINE}</H>
          <p className="sa-sub">{next ? partnerAfterLine(next) : null}</p>
          <a href={onward} target="_top" rel="noopener" className="sa-btn">{NEXT_LABEL}</a>
        </div>
      </div>
    );
  }

  if (outcome?.kind === "link") {
    return (
      <div className="sa-root" data-start-state="link">
        <style>{SA_CSS}</style>
        <div className="sa-card sa-done" role="status">
          <H className="sa-h">Got it — we&rsquo;ll be in touch.</H>
          <p className="sa-sub">We have your request and will contact you at the number and email you gave us. <strong>{NO_FEE_LINE}</strong></p>
          {/* Never automatic: the record exists; going on is the visitor's choice. _top leaves an iframe. */}
          <a href={outcome.url} target="_top" rel="noopener" className="sa-btn">{FINISH_LABEL}</a>
          <p className="sa-fine">Optional — you can also do it later from the link we send, or with us on the phone: {call}</p>
        </div>
      </div>
    );
  }
  if (outcome?.kind === "existing") {
    return (
      <div className="sa-root" data-start-state="existing">
        <style>{SA_CSS}</style>
        <div className="sa-card sa-done" role="status">
          <H className="sa-h">We already have your application.</H>
          <p className="sa-sub">{START_EXISTING}</p>
          <a href={SUPPORT_TEL} className="sa-btn">Call {SUPPORT_PHONE}</a>
        </div>
      </div>
    );
  }

  const hint = (f: StartField) => (bad.has(f) ? <span className="sa-bad"> — {START_FIELD_HINT[f]}</span> : null);
  const cls = (...f: StartField[]) => `sa-input${f.some((x) => bad.has(x)) ? " sa-input-bad" : ""}`;
  const q = (id: string, label: string, fields: StartField[], box: ReactNode) => (
    <div className="sa-q" data-question={id}>
      <label className="sa-label" htmlFor={`sa-${id}`}>{label}{fields.map((f) => <span key={f}>{hint(f)}</span>)}</label>
      {box}
    </div>
  );
  const unknownField = outcome?.kind === "invalid" && outcome.fields.some((f) => !(f in START_FIELD_HINT));

  return (
    <div className="sa-root" data-start-state={outcome?.kind ?? "form"}>
      <style>{SA_CSS}</style>
      <form className="sa-card" onSubmit={submit} noValidate>
        {/* Our product name. A caller's own heading replaces both lines; the 1 West page has no name. */}
        {!heading && (words ? words.name : START_WORDS[product].name) && (
          <p className="sa-name" data-product-name="1">{words ? words.name : START_WORDS[product].name}</p>
        )}
        <H className="sa-h">{heading ?? words?.heading ?? START_WORDS[product].heading}</H>
        <p className="sa-sub">{subheading ?? <>A few quick answers and we&rsquo;ll take it from there. <strong>{NO_FEE_LINE}</strong></>}</p>

        {q("name", "Your name", ["owner_first_name", "owner_last_name"],
          <div className="sa-two">
            <input id="sa-name" className={cls("owner_first_name")} value={a.first} onChange={(e) => set("first", e.target.value, "owner_first_name")} placeholder="First" aria-label="First name" autoComplete="given-name" maxLength={120} />
            <input className={cls("owner_last_name")} value={a.last} onChange={(e) => set("last", e.target.value, "owner_last_name")} placeholder="Last" aria-label="Last name" autoComplete="family-name" maxLength={120} />
          </div>)}
        {q("business", words?.business ?? "Business name", ["business_legal_name"],
          <input id="sa-business" className={cls("business_legal_name")} value={a.business} onChange={(e) => set("business", e.target.value, "business_legal_name")} autoComplete="organization" maxLength={120} />)}
        {q("mobile", "Mobile number", ["owner_phone"],
          <input id="sa-mobile" className={cls("owner_phone")} type="tel" inputMode="tel" value={a.phone} onChange={(e) => set("phone", formatPhoneTyped(e.target.value), "owner_phone")} placeholder="(555) 555-5555" autoComplete="tel-national" />)}
        {q("email", "Email", ["owner_email"],
          <input id="sa-email" className={cls("owner_email")} type="email" inputMode="email" value={a.email} onChange={(e) => set("email", e.target.value, "owner_email")} autoComplete="email" maxLength={200} />)}
        {q("amount", "How much do you need?", ["amount_requested"],
          <div className="sa-money"><span aria-hidden>$</span>
            <input id="sa-amount" className={cls("amount_requested")} inputMode="numeric" value={a.amount} onChange={(e) => set("amount", formatMoneyTyped(e.target.value), "amount_requested")} placeholder={next === "giggle" ? "5,000" : "50,000"} autoComplete="off" />
          </div>)}
        {q("revenue", words?.revenue ?? "Monthly revenue", ["monthly_revenue"],
          <div className="sa-money"><span aria-hidden>$</span>
            <input id="sa-revenue" className={cls("monthly_revenue")} inputMode="numeric" value={a.revenue} onChange={(e) => set("revenue", formatMoneyTyped(e.target.value), "monthly_revenue")} placeholder="40,000" autoComplete="off" />
          </div>)}

        {/* Not for people: off screen, out of the tab order, hidden from screen readers. */}
        <div className="sa-trap" aria-hidden="true">
          <label>Company website<input tabIndex={-1} autoComplete="off" name="company_url" value={trap} onChange={(e) => setTrap(e.target.value)} /></label>
        </div>

        <div className={`sa-consent${bad.has("consent") ? " sa-consent-bad" : ""}`}>
          <TcpaConsent newTab checked={a.consent} onChange={(v) => set("consent", v, "consent")} />
        </div>

        <div className="sa-note" aria-live="polite">
          {outcome?.kind === "invalid" && <p className="sa-alert">{outcome.message}{bad.has("consent") ? ` ${START_FIELD_HINT.consent[0].toUpperCase()}${START_FIELD_HINT.consent.slice(1)}.` : ""}{unknownField ? <> If it keeps happening, call us: {call}</> : null}</p>}
          {outcome?.kind === "refused" && <p className="sa-alert">{outcome.message} <span className="sa-alert-call">{call}</span></p>}
          {outcome?.kind === "network" && <p className="sa-alert">{NETWORK}</p>}
        </div>

        <button type="submit" className="sa-btn" disabled={sending}>
          {sending ? "Sending…" : outcome?.kind === "network" ? "Try again" : "Send my request"}
        </button>
        {next && <p className="sa-fine sa-partner">{partnerLine(next)}</p>}
      </form>
    </div>
  );
}

// Reads the public site's own colours when it sits inside .os-root (the landing and
// apply pages); carries the same values itself when it does not. Every class is
// prefixed — an unlayered rule here must never share a name with a Tailwind utility.
const SA_CSS = `
.sa-root{--sa-panel:var(--panel,#FFFFFF);--sa-field:var(--ink2,#FBF8F1);--sa-hair:var(--hair,rgba(14,24,34,.14));
  --sa-tx:var(--tx,#101B26);--sa-muted:var(--muted,#586674);--sa-lede:var(--lede,#3B4A57);
  --sa-go:var(--go,#0BA968);--sa-go-text:var(--go-text,#0A7A42);--sa-on-go:var(--on-green,#06231A);--sa-red:#B42318;
  font-family:'Inter','Inter Fallback',system-ui,sans-serif;color:var(--sa-tx);text-align:left}
.dark .sa-root{--sa-panel:var(--panel,#111A2C);--sa-field:var(--ink2,#0E1524);--sa-hair:var(--hair,rgba(255,255,255,.09));
  --sa-tx:var(--tx,#E9EEF2);--sa-muted:var(--muted,#8695A6);--sa-lede:var(--lede,#C4CFDA);
  --sa-go:var(--go,#16D992);--sa-go-text:var(--go-text,#16D992);--sa-red:#FF8A80}
.sa-root *{box-sizing:border-box}
.sa-card{max-width:520px;margin:0 auto;background:var(--sa-panel);border:1px solid var(--sa-hair);border-radius:16px;padding:22px 18px}
.sa-name{font-size:12px;line-height:1.3;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--sa-lede);margin:0 0 6px}
.sa-h{font-size:24px;line-height:1.2;font-weight:700;margin:0 0 6px;color:var(--sa-tx)}
.sa-sub{font-size:15px;line-height:1.55;color:var(--sa-lede);margin:0 0 16px}
.sa-sub strong{color:var(--sa-tx);font-weight:700}
.sa-q{margin-bottom:14px}
.sa-label{display:block;font-size:14px;font-weight:600;color:var(--sa-tx);margin-bottom:6px;min-height:20px}
.sa-bad{color:var(--sa-red);font-weight:600}
.sa-input{display:block;width:100%;min-height:50px;padding:12px 14px;border-radius:10px;border:1px solid var(--sa-hair);
  background:var(--sa-field);color:var(--sa-tx);font-size:16px;font-family:inherit;outline:none;appearance:none;-webkit-appearance:none}
.sa-input:focus{border-color:var(--sa-go);box-shadow:0 0 0 3px rgba(22,217,146,.18)}
.sa-input-bad{border-color:var(--sa-red)}
.sa-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.sa-money{position:relative}
.sa-money>span{position:absolute;left:14px;top:50%;transform:translateY(-50%);font-size:16px;color:var(--sa-muted);pointer-events:none}
.sa-money .sa-input{padding-left:28px}
.sa-trap{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}
.sa-consent{margin-top:4px;border-radius:10px}
.sa-consent-bad{outline:2px solid var(--sa-red);outline-offset:2px}
.sa-note{min-height:8px;margin-top:12px}
.sa-alert{font-size:14px;line-height:1.5;font-weight:600;color:var(--sa-red);margin:0 0 10px}
.sa-alert-call{white-space:nowrap}
.sa-call{color:inherit;font-weight:700;text-decoration:underline;white-space:nowrap}
.sa-btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:54px;padding:14px 18px;border:0;border-radius:10px;
  background:var(--sa-go);color:var(--sa-on-go);font-size:16px;font-weight:700;font-family:inherit;text-align:center;text-decoration:none;cursor:pointer}
.sa-btn:disabled{opacity:.6;cursor:progress}
.sa-btn:focus-visible{outline:2px solid var(--sa-tx);outline-offset:3px}
.sa-done{text-align:center}
.sa-done .sa-sub{margin-bottom:18px}
.sa-partner{text-align:center}
.sa-fine{font-size:13px;line-height:1.5;color:var(--sa-muted);margin:12px 0 0}
`;
