// The merchant's side of the one application — the page behind the link we send.
//
// Four steps, one at a time, built for a phone:
//   1. the questions we still need answered (only those — never the whole form)
//   2. a review of everything on the application, sensitive numbers masked
//   3. the broker compensation disclosure
//   4. straight to the document to sign, in this same tab — no waiting for an email
//      (the same link is emailed too; the page says so only when the server says it went)
//
// Coming back to the link later: if the document is waiting, the page is one
// button — "Sign my application". If it is signed, it says so, and the bank
// statements step mounts under it (STATEMENTS MOUNT POINT, below).
//
// The server decides everything that matters: which questions are still open,
// what is on file, what may be corrected, whether the application can be finished.
//
// SSN. This page never asks for a Social Security number: the owner types it on
// the document itself when they sign. An SSN question from the server is not
// drawn, and a stored number is never received or shown.
//
// WORDS. An advance is a purchase of future receivables — when the server says the
// paper is "advance", nothing on this page uses a lending word. Every sentence that
// differs by paper is in WORDS below; the rest is neutral. (Checked by
// scripts/universalAppUi.test.mjs, which draws every step and searches the text.)
//
// The server calls arrive as the `api` prop, so the page can be drawn without a network.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSignableDocument, fieldsFor, PRODUCT_LABELS, type FieldDef, type UProduct } from "@/lib/universalApp";
import {
  confirmSigned, DEAD_LINK_STATES, forgetToken, httpsUrl, mergeSignFacts, rememberToken, signState, type ApplicationPageApi, type Gap, type PageLoad, type Primitive,
} from "@/lib/applicationLinkClient";
import { momentumName } from "@/lib/startApplication";
import { statementsAsk } from "./statementsStepWords";
import type { OnFile } from "@/lib/universalAppStorage";

export const SUPPORT_PHONE = "(754) 233-3461";
export const SUPPORT_TEL = "tel:+17542333461";

type Paper = PageLoad["paper"];
const WORDS: Record<"advance" | "loan" | "neutral", { thing: string; title: string }> = {
  advance: { thing: "funding application", title: "Your funding application" },
  loan: { thing: "loan application", title: "Your loan application" },
  neutral: { thing: "application", title: "Your application" },
};
const wordsFor = (paper: Paper) => WORDS[paper ?? "neutral"];
const LENDING_WORD = /\b(loans?|lend(er|ers|ing)?|borrow(er|ers|ing)?)\b/i;

export type Step = "questions" | "review" | "disclose" | "done";
type Phase = { kind: "loading" } | { kind: "down"; message: string } | { kind: "ready"; page: PageLoad };
type SaveMark = { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

/** Never shown back once saved: the SSN, and anything the server itself treats as sensitive. */
const isSecret = (key: string, sensitive: Record<string, OnFile>) => key.endsWith("_ssn") || key in sensitive;
const isSsn = (key: string) => key.endsWith("_ssn");
export const SSN_LINE = "You'll enter your Social Security number on the document when you sign.";
const NOT_REVIEWED = new Set(["product_requested", "broker_disclosure_ack", "debt_schedule"]);
/** Never a question for the merchant: the product is confirmed by staff, the disclosure is its own step, the SSN goes on the document. */
const notAsked = (key: string) => key === "product_requested" || key === "broker_disclosure_ack" || isSsn(key);

/** The stages the bank-statements step is mounted for. */
const STATEMENT_STAGES = ["signed_need_statements", "statements_received"];
export const OPENING_TO_SIGN = "Opening your application to sign…";
export const OPEN_TO_SIGN_LABEL = "Open my application to sign";
export const ALSO_EMAILED = "We've also emailed you the same link.";
export const SIGN_LABEL = "Sign my application";
export const SIGNED_THANKS = "Signed — thank you";
/** Back from the document, while the server is asked whether the signature has arrived. */
export const CONFIRMING = "We're confirming your signature…";
/** Back from the document, and the server could not yet say "signed". Not an error: the next step is emailed either way. */
export const SIGNED_EMAIL_NEXT = "Signed — thank you. We'll email your next step shortly.";

/** What the browser should offer for a box, from the question's key. Never for a sensitive number. */
function assist(key: string, input: Gap["input"]): { autoComplete?: string; inputMode?: "numeric" | "decimal" | "tel" | "email" | "url"; autoCapitalize?: string } {
  const second = key.startsWith("owner2_"); // somebody else's details: the browser must not offer the visitor's own
  const k = key.replace(/^owner2_/, "owner_");
  if (input === "email") return { autoComplete: second ? "off" : "email", inputMode: "email", autoCapitalize: "none" };
  if (input === "phone") return { autoComplete: second ? "off" : "tel", inputMode: "tel" };
  if (input === "money") return { inputMode: "numeric", autoComplete: "off" };
  if (input === "number") return { inputMode: "numeric", autoComplete: "off" };
  if (input === "percent") return { inputMode: "decimal", autoComplete: "off" };
  if (input === "state") return { autoComplete: second ? "off" : "address-level1", autoCapitalize: "characters" };
  if (input === "date") return { autoComplete: k === "owner_dob" && !second ? "bday" : "off" };
  if (/_zip$/.test(k)) return { autoComplete: second ? "off" : "postal-code", inputMode: "numeric" };
  if (k === "ein" || /routing_number|account_number/.test(k)) return { autoComplete: "off", inputMode: "numeric" };
  if (k === "business_website") return { autoComplete: "url", inputMode: "url", autoCapitalize: "none" };
  if (second) return { autoComplete: "off" };
  const map: Record<string, string> = {
    owner_first_name: "given-name", owner_last_name: "family-name", owner_title: "organization-title",
    business_legal_name: "organization", business_address: "street-address", business_city: "address-level2",
    owner_home_address: "street-address", owner_home_city: "address-level2",
  };
  return map[k] ? { autoComplete: map[k] } : {};
}

const CARD = "rounded-2xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800";
const INPUT =
  "w-full rounded-xl border border-gray-300 bg-white px-3 py-3 text-base text-gray-900 focus:border-ocean-blue focus:outline-none focus:ring-2 focus:ring-ocean-blue/30 dark:border-gray-600 dark:bg-gray-900 dark:text-white";
const PRIMARY =
  "w-full rounded-xl bg-ocean-blue px-4 py-3.5 text-base font-bold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const QUIET = "text-sm font-semibold text-ocean-blue underline";
const MUTED = "text-sm text-gray-600 dark:text-gray-400";

function toValue(input: Gap["input"], raw: string): Primitive {
  const t = raw.trim();
  if (t === "") return null;
  if (input === "yesno") return t === "yes";
  if (input === "money" || input === "number" || input === "percent") {
    const n = Number(t.replace(/[$,%\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return input === "state" ? t.toUpperCase() : t;
}

function shown(def: Pick<FieldDef, "input" | "choices"> | undefined, v: Primitive): string {
  if (v === null || v === "") return "";
  if (typeof v === "boolean") return v ? (def?.choices?.yes ?? "Yes") : (def?.choices?.no ?? "No");
  if (def?.input === "money" && typeof v === "number") return `$${Math.round(v).toLocaleString("en-US")}`;
  if (def?.input === "percent") return `${v}%`;
  return String(v);
}

function AnswerBox({ gap, value, onChange, onCommit, secret }: { gap: Gap; value: string; onChange: (v: string) => void; onCommit: (v?: string) => void; secret: boolean }) {
  const id = `q-${gap.key}`;
  if (gap.input === "yesno") {
    return (
      <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby={`${id}-label`}>
        {(["yes", "no"] as const).map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={value === o}
            onClick={() => {
              onChange(o);
              onCommit(o);
            }}
            className={`rounded-xl border-2 px-3 py-3 text-base font-bold ${
              value === o ? "border-ocean-blue bg-ocean-blue text-white" : "border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            }`}
          >
            {gap.choices?.[o] ?? (o === "yes" ? "Yes" : "No")}
          </button>
        ))}
      </div>
    );
  }
  if (gap.input === "select") {
    return (
      <select
        id={id}
        className={INPUT}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          onCommit(e.target.value);
        }}
      >
        <option value="">Choose…</option>
        {(gap.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  const help = assist(gap.key, gap.input);
  return (
    <input
      id={id}
      className={INPUT}
      type={secret ? "password" : gap.input === "date" ? "date" : gap.input === "email" ? "email" : gap.input === "phone" ? "tel" : "text"}
      inputMode={secret ? "numeric" : help.inputMode}
      autoComplete={secret ? "off" : help.autoComplete}
      autoCapitalize={secret ? "none" : help.autoCapitalize}
      enterKeyHint="done"
      maxLength={gap.input === "state" ? 2 : undefined}
      placeholder={gap.input === "money" ? "$" : gap.input === "state" ? "FL" : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onCommit()}
    />
  );
}

export type MerchantApplicationViewProps = {
  token: string;
  api: ApplicationPageApi;
  /** Where to go to sign. Defaults to leaving this page for the signing link. */
  onSign?: (url: string) => void;
  /** Static renders and tests: draw this page state at this step without calling the server. */
  initial?: PageLoad;
  initialStep?: Step;
  /** Static renders and tests: draw the last step as it looks after this `finish` answer. */
  initialFinish?: { signingUrl: string | null; emailed: boolean };
  /**
   * STATEMENTS MOUNT POINT. Drawn under "Signed — thank you" when the server's
   * stage is one of STATEMENT_STAGES. ApplicationPage passes the bank-statements
   * step here; without it the signed state is the thank-you alone.
   */
  statements?: (p: { token: string; view: PageLoad }) => React.ReactNode;
  /**
   * The visitor has just come back from the document (/application/signed sent
   * them here). The page asks the server a few times whether the signature has
   * arrived, instead of showing "Sign my application" again while it catches up.
   */
  confirmSignature?: boolean;
  /** Static renders and tests: how far the asking has got. */
  initialConfirm?: Confirm;
};
type Confirm = "off" | "checking" | "unconfirmed";

export default function MerchantApplicationView({ token, api, onSign, initial, initialStep, initialFinish, statements, confirmSignature = false, initialConfirm }: MerchantApplicationViewProps) {
  const [phase, setPhase] = useState<Phase>(initial ? { kind: "ready", page: initial } : { kind: "loading" });
  const [step, setStep] = useState<Step>(initialFinish ? "done" : initialStep ?? "questions");
  // The questions asked on THIS visit stay on screen while they are answered;
  // `open` is the server's own list of what is still missing after the last save.
  const [asked, setAsked] = useState<Gap[]>(initial?.gaps ?? []);
  const [open, setOpen] = useState<Gap[]>(initial?.gaps ?? []);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<Record<string, SaveMark>>({});
  const [answers, setAnswers] = useState<Record<string, Primitive>>(initial?.view.answers ?? {});
  const [secretsSaved, setSecretsSaved] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishNote, setFinishNote] = useState<string | null>(null);
  const doneFor = (f: { signingUrl: string | null; emailed: boolean }) => (f.signingUrl ? "signing" : f.emailed ? "emailed" : "preparing") as "signing" | "emailed" | "preparing";
  const [done, setDone] = useState<"signing" | "emailed" | "preparing" | null>(initialFinish ? doneFor({ ...initialFinish, signingUrl: httpsUrl(initialFinish.signingUrl) }) : null);
  const [alsoEmailed, setAlsoEmailed] = useState(!!initialFinish && !!httpsUrl(initialFinish.signingUrl) && initialFinish.emailed);
  const [signUrl, setSignUrl] = useState<string | null>(initialFinish ? httpsUrl(initialFinish.signingUrl) : null);
  const finishingRef = useRef(false);
  const typedRef = useRef(typed);
  useEffect(() => {
    typedRef.current = typed;
  }, [typed]);

  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    try {
      const page = await api.load(token);
      // The last link opened in this browser is the one /application/signed returns to. A dead link is forgotten.
      if (DEAD_LINK_STATES.includes(page.state)) forgetToken(token);
      else rememberToken(token);
      setPhase({ kind: "ready", page });
      setAsked(page.gaps);
      setOpen(page.gaps);
      setAnswers(page.view.answers);
      setStep(page.gaps.some((g) => !notAsked(g.key)) ? "questions" : "review");
    } catch (e) {
      setPhase({ kind: "down", message: e instanceof Error ? e.message : "We couldn't reach your application just now." });
    }
  }, [api, token]);

  useEffect(() => {
    if (!initial) void load();
  }, [initial, load]);

  const page = phase.kind === "ready" ? phase.page : null;

  // Back from the document: ask the server whether it is signed, so the page moves
  // on by itself. Only while a signature is what we are waiting for, at most once
  // every 20 seconds, and an answer that cannot be read changes nothing.
  const awaitingSignature = !!page && signState(page) !== "signed" && (done === "signing" || (page.state === "completed" && signState(page) === "to_sign"));
  const lastCheck = useRef(0);

  // Straight back from the document (/application/signed): the signature can take
  // a few seconds to be readable, so ask at 0s, 5s, 15s and 30s. Only for a
  // finished application — one still being answered cannot have been signed.
  // With no way to ask, it goes straight to the "we'll email your next step" page.
  const [confirm, setConfirm] = useState<Confirm>(initialConfirm ?? (confirmSignature ? (api.checkSigned ? "checking" : "unconfirmed") : "off"));
  const shouldConfirm = confirm === "checking" && !initialConfirm && !!page && page.state === "completed" && signState(page) !== "signed";
  useEffect(() => {
    if (!shouldConfirm) return;
    const ask = api.checkSigned;
    if (!ask) return;
    let alive = true;
    void confirmSigned(
      () => {
        lastCheck.current = Date.now();
        return ask(token);
      },
      {
        alive: () => alive,
        onFacts: (facts) => setPhase((ph) => (ph.kind === "ready" ? { kind: "ready", page: mergeSignFacts(ph.page, facts) } : ph)),
      },
    ).then((signed) => {
      if (alive && !signed) setConfirm("unconfirmed");
    });
    return () => {
      alive = false;
    };
    // `shouldConfirm` turns false the moment the page says signed, which stops the asking.
  }, [shouldConfirm, api, token]);

  useEffect(() => {
    const ask = api.checkSigned;
    if (!awaitingSignature || shouldConfirm || !ask || typeof document === "undefined") return;
    let alive = true;
    const check = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastCheck.current < 20_000) return;
      lastCheck.current = Date.now();
      void ask(token).then((facts) => {
        if (!alive || !facts) return;
        setPhase((ph) => (ph.kind === "ready" ? { kind: "ready", page: mergeSignFacts(ph.page, facts) } : ph));
      });
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, [awaitingSignature, shouldConfirm, api, token]);
  const paper: Paper = page?.paper ?? null;
  const w = wordsFor(paper);
  /** Text the server sent. On advance paper a lending word is never drawn — the line is left out instead. */
  const safe = useCallback((s: string | null | undefined) => (s && !(paper === "advance" && LENDING_WORD.test(s)) ? s : null), [paper]);
  const sensitive = useMemo(() => page?.view.sensitive ?? {}, [page]);
  const product = page?.product && page.product in PRODUCT_LABELS ? (page.product as UProduct) : null;
  const defs = useMemo(() => (product ? fieldsFor(product) : []), [product]);

  useEffect(() => {
    if (typeof document !== "undefined") document.title = `${w.title} — Momentum Funding`;
  }, [w.title]);

  const editable = useMemo(() => new Set(page?.editable ?? []), [page]);
  // A choice the server offers is dropped on advance paper if it uses a lending word.
  const questions = useMemo(
    () => asked.filter((g) => !notAsked(g.key)).map((g) => (g.options ? { ...g, options: g.options.filter((o) => safe(o) !== null) } : g)),
    [asked, safe],
  );
  const blocking = open.filter((g) => !notAsked(g.key));

  const commit = useCallback(
    async (gap: Gap, override?: string) => {
      const raw = override ?? typedRef.current[gap.key] ?? "";
      const value = toValue(gap.input, raw);
      if (value === null) return; // nothing typed — nothing to save, and nothing to clear
      setMarks((m) => ({ ...m, [gap.key]: { kind: "saving" } }));
      const r = await api.save(token, { [gap.key]: value });
      if (!r.ok) {
        // The answer stays in the box.
        setMarks((m) => ({ ...m, [gap.key]: { kind: "error", message: r.message } }));
        return;
      }
      setOpen(r.gaps);
      // An answer can open a follow-up question: it is added to the page, never left blocking out of sight.
      setAsked((prev) => {
        const have = new Set(prev.map((g) => g.key));
        const more = r.gaps.filter((g) => !have.has(g.key));
        return more.length ? [...prev, ...more] : prev;
      });
      // The server looked at the answer and did not take it: say why, under the box, and keep what was typed.
      const refused = r.rejected.find((x) => x.key === gap.key);
      if (refused) {
        setMarks((m) => ({ ...m, [gap.key]: { kind: "error", message: refused.why } }));
        return;
      }
      if (!r.saved.includes(gap.key)) {
        setMarks((m) => ({ ...m, [gap.key]: { kind: "error", message: `this can't be changed here — call us at ${SUPPORT_PHONE}` } }));
        return;
      }
      if (isSecret(gap.key, sensitive)) {
        // Saved, then gone from the screen.
        setSecretsSaved((s) => ({ ...s, [gap.key]: "saved" }));
        setTyped((t) => ({ ...t, [gap.key]: "" }));
        setMarks((m) => ({ ...m, [gap.key]: { kind: "saved" } }));
      } else {
        setAnswers((a) => ({ ...a, [gap.key]: value }));
        setMarks((m) => ({ ...m, [gap.key]: { kind: "saved" } }));
      }
    },
    [api, token, sensitive],
  );

  const finish = async () => {
    if (finishingRef.current) return; // one finish at a time — a second tap does nothing
    finishingRef.current = true;
    setFinishing(true);
    setFinishNote(null);
    const ours = `We need to finish something on our side before you can sign. We'll be in touch — or call us at ${SUPPORT_PHONE}.`;
    try {
      const r = await api.finish(token);
      if (r.ok) {
        const url = httpsUrl(r.signingUrl);
        setDone(doneFor({ signingUrl: url, emailed: r.emailed }));
        setAlsoEmailed(!!url && r.emailed);
        setSignUrl(url);
        setStep("done");
        // Same tab, straight away: no waiting for the email. The link on screen is the way through if the move is blocked.
        if (url) (onSign ?? ((u: string) => window.location.assign(u)))(url);
        return;
      }
      const askable = r.gaps.filter((g) => !notAsked(g.key));
      if (r.staffMissing.length > 0) {
        setFinishNote(ours);
      } else if (askable.length > 0) {
        setAsked(askable);
        setOpen(askable);
        setStep("questions");
        setFinishNote(safe(r.message) ?? "A few answers are still needed before you can sign.");
      } else if (r.reason === "incomplete") {
        // Something is missing that this page does not ask for.
        setFinishNote(ours);
      } else {
        setFinishNote(safe(r.message) ?? `We couldn't finish your ${w.thing} just now. Please try again, or call us at ${SUPPORT_PHONE}.`);
      }
    } catch (e) {
      const said = e instanceof Error ? safe(e.message) : null;
      setFinishNote(said ?? `We couldn't finish your ${w.thing} just now. Please try again, or call us at ${SUPPORT_PHONE}.`);
    } finally {
      finishingRef.current = false;
      setFinishing(false);
    }
  };

  const shell = (body: React.ReactNode) => (
    <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-900 dark:text-gray-100">
      <header className="border-b border-gray-200 bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-800">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
          <span className="text-base font-extrabold text-ocean-blue">Momentum Funding</span>
          <a href={SUPPORT_TEL} className="text-sm font-semibold text-gray-700 dark:text-gray-200">
            {SUPPORT_PHONE}
          </a>
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4 py-5">{body}</main>
      <footer className="mx-auto max-w-xl px-4 pb-8 text-center text-xs text-gray-500 dark:text-gray-400">
        <p className="font-semibold">No upfront fees, ever.</p>
        <p className="mt-1">
          Questions? Call us at{" "}
          <a href={SUPPORT_TEL} className="font-semibold underline">
            {SUPPORT_PHONE}
          </a>
          .
        </p>
      </footer>
    </div>
  );

  const problem = (headline: string, detail: string, retry = false) =>
    shell(
      <section className={CARD} role="alert">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{headline}</h1>
        <p className={`mt-2 ${MUTED}`}>{detail}</p>
        <a href={SUPPORT_TEL} className={`mt-4 block text-center ${PRIMARY}`}>
          Call {SUPPORT_PHONE}
        </a>
        {retry && (
          <button type="button" className={`mt-3 block w-full text-center ${QUIET}`} onClick={() => void load()}>
            Try again
          </button>
        )}
      </section>,
    );

  if (phase.kind === "loading") return shell(<p className={`py-16 text-center ${MUTED}`}>Opening your application…</p>);
  if (phase.kind === "down") return problem("We couldn't open this just now", `${phase.message} Your answers so far are safe. Try again in a moment, or call us and we will help you finish.`, true);
  if (!page) return null;
  if (page.state === "expired") return problem("This link has expired", "For your security these links only work for a limited time. Call us and we will send you a new one right away.");
  if (page.state === "revoked") return problem("This link is no longer active", "A newer link may have been sent to you — check your email for the most recent one, or call us.");
  if (page.state === "invalid") return problem("We can't find this link", "Check that you opened the whole link from our email. If it still doesn't work, call us and we will send a new one.");
  if (page.state === "unavailable") return problem("We can't open this online right now", safe(page.message) ?? "Please call us and we will help you finish.", true);
  // Coming back. The server says which of these it is; if it says neither, the page claims neither.
  const signing = signState(page);
  if (signing === "signed") {
    const showStatements = !!statements && !!page.stage && STATEMENT_STAGES.includes(page.stage);
    return shell(
      <>
        <section className={CARD} data-app-state="signed">
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">{SIGNED_THANKS} ✓</h1>
          <p className={`mt-2 ${MUTED}`}>Your signed {w.thing} is in{page.businessName ? ` for ${page.businessName}` : ""}.{showStatements ? "" : " We will be in touch about what comes next."}</p>
        </section>
        {/* STATEMENTS MOUNT POINT — keyed on the server's stage (STATEMENT_STAGES). */}
        {showStatements && statements({ token, view: page })}
      </>,
    );
  }
  // Just back from the document and the server has not said "signed" yet.
  if (page.state === "completed" && confirm === "checking") {
    return shell(
      <section className={CARD} data-app-state="confirming" role="status">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{CONFIRMING}</h1>
        <p className={`mt-2 ${MUTED}`}>Please keep this page open.</p>
      </section>,
    );
  }
  if (page.state === "completed" && confirm === "unconfirmed") {
    return shell(
      <section className={CARD} data-app-state="signed-unconfirmed">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">{SIGNED_EMAIL_NEXT}</h1>
        <p className={`mt-2 text-base text-gray-800 dark:text-gray-200`}>{statementsAsk(false)}</p>
        {/* The way through for someone who landed here without signing. */}
        {page.signingUrl && (
          <p className={`mt-3 ${MUTED}`}>
            Haven't signed yet?{" "}
            <a href={page.signingUrl} className={QUIET}>
              {OPEN_TO_SIGN_LABEL}
            </a>
          </p>
        )}
      </section>,
    );
  }
  if (page.state === "completed" && signing === "to_sign" && page.signingUrl) {
    return shell(
      <section className={CARD} data-app-state="to-sign">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">Your {w.thing} is ready to sign</h1>
        <p className={`mt-2 ${MUTED}`}>Your answers are in. The last step is your signature — it opens right here in your browser.</p>
        <a href={page.signingUrl} className={`mt-4 block text-center ${PRIMARY}`}>
          {SIGN_LABEL}
        </a>
        <p className={`mt-3 ${MUTED}`}>{SSN_LINE}</p>
      </section>,
    );
  }
  if (page.state === "completed") {
    return shell(
      <section className={CARD} data-app-state="finished">
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">You've already finished this ✓</h1>
        <p className={`mt-2 ${MUTED}`}>Your answers are in. If you haven't signed yet, the document to sign is in your email.</p>
      </section>,
    );
  }

  const stepNo = step === "questions" ? 1 : step === "review" ? 2 : 3;
  const productName = safe(momentumName(page.product)) ?? safe(page.productLabel);
  const left = questions.filter((g) => blocking.some((b) => b.key === g.key)).length;
  const stillNeeded = blocking.map((g) => safe(g.label) ?? "one more detail").join(", ");
  const head = (
    <div>
      <p className="text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">{step === "done" ? "Last step" : `Step ${stepNo} of 3`}</p>
      <h1 className="mt-0.5 text-2xl font-extrabold text-gray-900 dark:text-white">{w.title}</h1>
      {/* Our product name; the server's own label only for a product we have no name for. */}
      {(page.businessName || productName) && <p className={MUTED} data-product-line="1">{[page.businessName, productName].filter(Boolean).join(" · ")}</p>}
    </div>
  );

  // ── 1. Only what is still missing ──
  if (step === "questions") {
    return shell(
      <>
        {head}
        {finishNote && <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">{finishNote}</p>}
        <p className="text-base text-gray-800 dark:text-gray-200">
          {questions.length === 0 ? (
            "Nothing more is needed from you here."
          ) : (
            <>
              <strong data-progress="1">{left === 0 ? `All ${questions.length} answered` : `${left} of ${questions.length} left`}.</strong> We filled in what we already know. Each answer saves as you go — you can stop and come back.
            </>
          )}
        </p>
        {questions.map((g) => {
          const secret = isSecret(g.key, sensitive);
          const mark = marks[g.key];
          return (
            <section key={g.key} className={CARD}>
              <label id={`q-${g.key}-label`} htmlFor={`q-${g.key}`} className="block text-base font-bold text-gray-900 dark:text-white">
                {safe(g.label) ?? "One more detail"}
              </label>
              {safe(g.help) && <p className={`mt-1 ${MUTED}`}>{safe(g.help)}</p>}
              <div className="mt-2">
                <AnswerBox gap={g} secret={secret} value={typed[g.key] ?? ""} onChange={(v) => setTyped((t) => ({ ...t, [g.key]: v }))} onCommit={(v) => void commit(g, v)} />
              </div>
              <p className="mt-1.5 min-h-[1.25rem] text-sm" aria-live="polite">
                {mark?.kind === "saving" && <span className="text-gray-500 dark:text-gray-400">Saving…</span>}
                {mark?.kind === "saved" && <span className="font-semibold text-emerald-700 dark:text-emerald-300">Saved ✓</span>}
                {mark?.kind === "error" && <span className="font-semibold text-red-700 dark:text-red-300">Not saved — {mark.message}</span>}
              </p>
            </section>
          );
        })}
        <p className={MUTED}>{SSN_LINE}</p>
        <button type="button" className={PRIMARY} disabled={blocking.length > 0} onClick={() => setStep("review")}>
          Continue to review
        </button>
        <p className={`min-h-[1.25rem] text-center ${MUTED}`} aria-live="polite">{blocking.length > 0 && <>Still to answer: <strong>{stillNeeded}</strong></>}</p>
      </>,
    );
  }

  // ── 2. Review ──
  if (step === "review") {
    const lines = defs.filter((f) => !NOT_REVIEWED.has(f.key) && !isSsn(f.key));
    const sensitiveLine = (f: FieldDef): string | null => {
      if (secretsSaved[f.key]) return secretsSaved[f.key] === "saved" ? "Saved — hidden for your security" : secretsSaved[f.key];
      const s = sensitive[f.key];
      if (!s || s.status === "missing") return null;
      return s.masked ?? "On file — hidden for your security";
    };
    const rows = lines
      .map((f) => {
        const secret = isSecret(f.key, sensitive);
        const value = secret ? sensitiveLine(f) : shown(f, answers[f.key] ?? null) || null;
        return { f, secret, value };
      })
      .filter((r) => r.value !== null || (!r.secret && editable.has(r.f.key) && r.f.requiredAt === "sign"));
    return shell(
      <>
        {head}
        <p className="text-base text-gray-800 dark:text-gray-200">
          <strong>Check this over.</strong> This is what goes on the document you sign. Sensitive numbers are hidden.
        </p>
        <section className={CARD}>
          {rows.length === 0 && <p className={MUTED}>Your answers are saved. You will see them on the document you sign.</p>}
          <dl className="divide-y divide-gray-100 dark:divide-gray-700">
            {rows.map(({ f, secret, value }) => {
              const can = !secret && editable.has(f.key);
              const gap: Gap = { key: f.key, label: f.label, input: f.input, ...(f.options ? { options: f.options } : {}) };
              const mark = marks[f.key];
              return (
                <div key={f.key} className="py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-sm text-gray-600 dark:text-gray-400">{safe(f.label) ?? "Detail"}</dt>
                    {can && editing !== f.key && (
                      <button
                        type="button"
                        className={QUIET}
                        onClick={() => {
                          setTyped((t) => ({ ...t, [f.key]: typeof answers[f.key] === "boolean" ? (answers[f.key] ? "yes" : "no") : String(answers[f.key] ?? "") }));
                          setEditing(f.key);
                        }}
                      >
                        {value ? "Change" : "Add"}
                      </button>
                    )}
                  </div>
                  {editing === f.key ? (
                    <div className="mt-1.5 space-y-2">
                      <AnswerBox gap={gap} secret={false} value={typed[f.key] ?? ""} onChange={(v) => setTyped((t) => ({ ...t, [f.key]: v }))} onCommit={(v) => void commit(gap, v)} />
                      <button type="button" className={QUIET} onClick={() => setEditing(null)}>
                        Done
                      </button>
                    </div>
                  ) : (
                    <dd className="text-base font-semibold text-gray-900 dark:text-white">{value ?? <span className="font-normal text-gray-500 dark:text-gray-400">Not filled in yet</span>}</dd>
                  )}
                  {mark?.kind === "saved" && <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">Saved ✓</p>}
                  {mark?.kind === "error" && <p className="text-sm font-semibold text-red-700 dark:text-red-300">Not saved — {mark.message}</p>}
                </div>
              );
            })}
          </dl>
        </section>
        <p className={MUTED}>{SSN_LINE}</p>
        <p className={MUTED}>Something else look wrong? Call us at {SUPPORT_PHONE} and we will fix it before you sign.</p>
        <button type="button" className={PRIMARY} onClick={() => setStep("disclose")}>
          Looks right — continue
        </button>
        {questions.length > 0 && (
          <button type="button" className={`block w-full text-center ${QUIET}`} onClick={() => setStep("questions")}>
            Back to the questions
          </button>
        )}
      </>,
    );
  }

  // ── 3. Broker compensation disclosure ──
  if (step === "disclose") {
    // While the disclosure wording is still a draft awaiting attorney review, the
    // page does not print it: it points to the document, where the reviewed text
    // is what gets initialed. Once the wording is final (no draft note) it shows here.
    const section = product ? buildSignableDocument({}, product).sections.find((s) => s.id === "disclosure") : undefined;
    const showWording = !!section && !section.draftNote;
    return shell(
      <>
        {head}
        <section className={CARD}>
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">Broker compensation disclosure</h2>
          {showWording ? (
            <div className="mt-2 space-y-2 text-sm text-gray-800 dark:text-gray-200">
              {section.paragraphs.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-base text-gray-800 dark:text-gray-200">You will review and initial the broker compensation disclosure in the document you sign.</p>
          )}
          <label className="mt-4 flex items-start gap-3 rounded-xl border-2 border-gray-300 p-3 dark:border-gray-600">
            <input type="checkbox" className="mt-0.5 h-6 w-6 shrink-0" checked={read} onChange={(e) => setRead(e.target.checked)} />
            <span className="text-base font-bold text-gray-900 dark:text-white">I have read this</span>
          </label>
        </section>
        {finishNote && <p className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm font-semibold text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">{finishNote}</p>}
        <button type="button" className={PRIMARY} disabled={!read || finishing || blocking.length > 0} onClick={() => void finish()}>
          {finishing ? "Preparing your document…" : "Continue to sign"}
        </button>
        {/* Why the button is off, in words, right under it. */}
        <p className={`min-h-[1.25rem] text-center ${MUTED}`} aria-live="polite" data-sign-reason="1">
          {finishing ? null : blocking.length > 0 ? (
            <>
              Before you can sign, still needed: <strong>{stillNeeded}</strong>.{" "}
              <button type="button" className={QUIET} onClick={() => setStep("questions")}>
                Answer now
              </button>
            </>
          ) : !read ? (
            "Tick “I have read this” to continue."
          ) : null}
        </p>
        {finishing && (
          <p className={`text-center ${MUTED}`} aria-live="polite">
            This can take about 15 seconds. Please keep this page open.
          </p>
        )}
        <button type="button" className={`block w-full text-center ${QUIET}`} onClick={() => setStep("review")}>
          Back to review
        </button>
      </>,
    );
  }

  // ── 4. Off to sign ──
  return shell(
    <>
      {head}
      <section className={CARD}>
        {done === "signing" && signUrl ? (
          <div data-app-state="opening" role="status">
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">{OPENING_TO_SIGN}</h2>
            <a href={signUrl} className={`mt-4 block text-center ${PRIMARY}`}>
              {OPEN_TO_SIGN_LABEL}
            </a>
            {/* Said only when the server says the email went. */}
            <p className={`mt-3 ${MUTED}`}>{alsoEmailed ? ALSO_EMAILED : `If the document doesn't open, use the button above or call us at ${SUPPORT_PHONE}.`}</p>
          </div>
        ) : done === "emailed" ? (
          <>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">We've emailed you the document to sign</h2>
            <p className={`mt-2 ${MUTED}`}>Open the email from Momentum Funding and sign there.</p>
          </>
        ) : (
          <>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">Your application is complete</h2>
            <p className={`mt-2 ${MUTED}`}>We're preparing your document and will send it to you shortly.</p>
          </>
        )}
      </section>
    </>,
  );
}
