// ─────────────── The application — one form, one link ───────────────
//
// The live version of /admin/application-preview. Same five steps, same form,
// same flags and product sheet — and every rule on screen still comes from
// "@/lib/universalApp". What is different from the preview:
//
//   · it is one deal's real application: it loads the deal, the customer and the
//     saved application, and saves each answer as the rep leaves the box;
//   · "Send application" really sends — one link, by the application-link function;
//   · nothing is simulated: the signature, the documents on file and Product Fit
//     are read from the server (steps 3–5) or said to be unchecked.
//
// SSN. Nobody types a Social Security number here. The owner enters it on the
// document itself when they sign, so this screen shows a one-line note in place
// of the box, never reads the stored number, and never writes one.
//
// NO POPUPS. Send, Resend, Revoke and "Close without saving" are inline two-step
// buttons.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import {
  FUNDER_LABELS,
  PRODUCT_LABELS,
  STATEMENT_MONTHS_REQUIRED,
  alternativesFor,
  evaluateFlags,
  fieldsFor,
  fundersFor,
  merchantGapsFor,
  sheetFor,
  signableDocumentFor,
  stageStatus,
  type Answers,
  type FieldDef,
  type Flag,
  type FunderId,
  type SheetView,
  type Stage,
  type StageStatus,
  type UProduct,
} from "@/lib/universalApp";
import { staffReview } from "@/lib/applicationRoutes";
import { useBrokerRegistrations } from "@/hooks/useBrokerRegistrations";
import { applyAppAutofill } from "@/lib/appAutofill";
import { seedApplicationFields, tenureMonths } from "@/lib/applicationSeed";
import { dealFieldOf } from "@/lib/maskedDeal";
import { copyFailureMessage, copyText } from "@/lib/merchantLinks";
import { readLinkStatus, revokeApplicationLink, saveSecondOwner, sendApplicationLink, type LinkStatus, type StatusRead } from "@/lib/applicationLinkClient";
import { NOT_EDITED_HERE, answersToRowPatch, productFromRow, productPatch, rowToAnswers } from "@/lib/universalAppStorage";
import { getDealById } from "@/services/dealService";
import type { DealWithCustomer } from "@/types/deals";
import { FlagsPanel } from "../applicationPreview/FlagsPanel";
import { FieldControl, StaffForm } from "../applicationPreview/PreviewForm";
import { SheetPanel } from "../applicationPreview/SheetPanel";
import { StageTracker } from "../applicationPreview/StageTracker";
import { STAGE_ORDER, fieldDomId, sortFlags } from "../applicationPreview/tokens";
import { BTN, BTN_PRIMARY, CARD, H2, MUTED, TwoStepButton } from "../applicationPreview/ui";
import { mirrorToRecord, readApplication, saveApplication } from "./applicationStore";
import { liveSteps } from "./liveSteps";
import { statementsRequestLine } from "./statementsRequest";
import useApplicationSignatures from "@/hooks/useApplicationSignatures";

const PRODUCTS = Object.keys(PRODUCT_LABELS) as UProduct[];
const PRODUCT_KEY = "product_requested";
const HIDDEN_FIELDS = new Set<string>([...NOT_EDITED_HERE, "broker_disclosure_ack"]);
const SSN = (key: string) => key.endsWith("_ssn");
const OWNER2 = (key: string) => key.startsWith("owner2_");
export const SSN_NOTE = "The owner enters their SSN on the document when they sign";

type Value = Answers[string];
export type OldOption = { label: string; onOpen: () => void };

export type UniversalApplicationProps = {
  dealId: string;
  onClose: () => void;
  /** After the first save of a visit, and again on close if more was saved. */
  onSaved?: () => void;
  /** On close, when an application was sent during this visit. */
  onSent?: () => void;
  /** The old ways to send, kept reachable while both run side by side. Empty → the section is not drawn. */
  oldOptions?: OldOption[];
};

type Loaded = { deal: DealWithCustomer; fresh: boolean; notes: string[] };
type Phase = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; loaded: Loaded };
type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; at: number } | { kind: "error"; message: string };

const when = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const CHIP = "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold";
const CHIP_GOOD = `${CHIP} bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200`;
const CHIP_WAIT = `${CHIP} bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200`;
const CHIP_UNKNOWN = `${CHIP} bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200`;
const CHIP_BAD = `${CHIP} bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200`;

export default function UniversalApplication({ dealId, onClose, onSaved, onSent, oldOptions = [] }: UniversalApplicationProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [product, setProduct] = useState<UProduct | null>(null);
  const [productHint, setProductHint] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [funderPick, setFunderPick] = useState<FunderId>("one_west");
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [mirrorWarning, setMirrorWarning] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusRead | "loading" | null>(null);
  const [statusAt, setStatusAt] = useState<number | null>(null);
  const [sending, setSending] = useState<"send" | "revoke" | null>(null);
  const [sendNote, setSendNote] = useState<{ tone: "good" | "bad"; text: string; missing?: string[]; warnings?: string[] } | null>(null);
  const [sentUrl, setSentUrl] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [closeBlocked, setCloseBlocked] = useState(false);

  // The save path reads these through refs so a save started from a blur always
  // sees the newest typing, and two saves never run at once.
  const answersRef = useRef<Answers>({});
  const productRef = useRef<UProduct | null>(null);
  const dirty = useRef<Set<string>>(new Set());
  // Known but not typed here (the seeded answers of a fresh application; an ask the
  // deal corrected). They ride along with the first real save — opening and closing
  // this screen on its own writes nothing.
  const pending = useRef<Set<string>>(new Set());
  const productDirty = useRef(false);
  const appId = useRef<string | null>(null);
  const jsonBase = useRef<{ equipment?: unknown; purchase_details?: unknown }>({});
  const record = useRef<{ ask: number | null; askKnown: boolean; use: string; revenue: number | null }>({ ask: null, askKnown: false, use: "", revenue: null });
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedOnce = useRef(false);
  const savedSinceNotify = useRef(false);
  const sentThisVisit = useRef(false);
  const dealRef = useRef<DealWithCustomer | null>(null);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  useEffect(() => {
    productRef.current = product;
  }, [product]);

  const refreshStatus = useCallback(async () => {
    setStatus("loading");
    const r = await readLinkStatus(dealId);
    setStatus(r);
    setStatusAt(Date.now());
    if (r.kind === "ok" && r.status.url) setSentUrl(r.status.url);
  }, [dealId]);

  // ── Load: the deal, its customer, the saved application ──
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const found = await getDealById(dealId);
        if (!alive) return;
        if (!found) {
          setPhase({ kind: "error", message: "This deal could not be opened. It may belong to someone else, or the read failed — close and try again." });
          return;
        }
        const deal = found.deal;
        dealRef.current = deal;
        const cust = deal.customer;
        const app = await readApplication(dealId);
        if (!alive) return;
        if (app.kind === "unreadable") {
          setPhase({ kind: "error", message: `The saved application could not be read (${app.why}). Nothing can be typed here until it can — saving over a failed read could create a second application.` });
          return;
        }
        const notes: string[] = [];
        const askField = dealFieldOf<number>(deal, "amount_requested");
        const dealAsk = askField.kind === "value" && askField.value != null ? Number(askField.value) : null;
        record.current = {
          ask: dealAsk,
          askKnown: askField.kind === "value",
          use: (deal.use_of_funds ?? "").trim(),
          revenue: cust?.monthly_revenue != null ? Number(cust.monthly_revenue) : null,
        };

        let next: Answers;
        if (app.row) {
          appId.current = String(app.row.id);
          jsonBase.current = { equipment: app.row.equipment, purchase_details: app.row.purchase_details };
          next = rowToAnswers(app.row);
          const p = productFromRow(app.row);
          if (p.confirmed && p.product) {
            setProduct(p.product);
            productRef.current = p.product;
          } else if (p.confirmed && !p.product) {
            setProductHint(`This application was saved as “${(p.storedValue ?? "").replace(/_/g, " ")}”, which this form does not cover. Picking a product here changes it.`);
          } else if (p.product && p.product !== "advance") {
            setProductHint(`Saved as ${PRODUCT_LABELS[p.product]}, but nobody has confirmed it. Pick the product to confirm.`);
          }
          // The ask follows the deal, not the saved copy: the deal can only differ because it was corrected afterwards.
          if (dealAsk !== null && Number(next.amount_requested) !== dealAsk) {
            notes.push(`Amount requested now shows $${dealAsk.toLocaleString("en-US")} from the deal — the saved application said ${next.amount_requested == null ? "nothing" : `$${Number(next.amount_requested).toLocaleString("en-US")}`}.`);
            next.amount_requested = dealAsk;
            pending.current.add("amount_requested");
          }
        } else {
          // Fresh — show what we already know (same seeding as today's application).
          const lead = dealFieldOf<Record<string, unknown>>(deal, "lead_qual");
          if (lead.kind === "withheld") notes.push("What the lead vendor told us is hidden for this deal, so some boxes that would be filled in are blank. Blank here does not mean the merchant never said.");
          const q = lead.kind === "value" ? (lead.value ?? {}) : {};
          const seed = seedApplicationFields({ cust, dealAsk: dealAsk === null ? "" : String(dealAsk), dealUseOfFunds: deal.use_of_funds, q });
          const months = tenureMonths(seed.tenure);
          // "7 years" is the merchant's own answer to "how long" — kept as months.
          // It is NOT turned into a start date: an estimated date would land on the
          // signed application as fact, and the merchant would never be asked.
          const filled = applyAppAutofill({
            ...seed.fields,
            business_start_date: "",
            business_type: "", business_dba: "",
            owner_home_address: "", owner_home_city: "", owner_home_state: "", owner_home_zip: "",
            bank_routing_number: "", bank_account_number: "",
          });
          // rowToAnswers types each value and drops the XXXX bank stand-ins the autofill adds.
          next = rowToAnswers({ ...filled, time_in_business_months: months });
          for (const k of Object.keys(next)) pending.current.add(k);
          const line = (deal as unknown as Record<string, unknown>).recommended_line;
          if (line === "term") setProductHint("Product Fit suggested the term line for this merchant. Pick the product to confirm.");
        }
        answersRef.current = next;
        setAnswers(next);
        setPhase({ kind: "ready", loaded: { deal, fresh: !app.row, notes } });
        if (app.row) void refreshStatus();
      } catch (e) {
        if (alive) setPhase({ kind: "error", message: e instanceof Error ? e.message : "This application could not be opened." });
      }
    })();
    return () => {
      alive = false;
    };
  }, [dealId, refreshStatus]);

  // ── Save ──
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (inFlight.current) {
      await inFlight.current;
      if (dirty.current.size === 0 && !productDirty.current) return true;
    }
    const deal = dealRef.current;
    if (!deal) return false;
    if (dirty.current.size === 0 && !productDirty.current) return true;

    const run = (async (): Promise<boolean> => {
      // An SSN is never written from this screen.
      const all = [...new Set([...dirty.current, ...pending.current])].filter((k) => !SSN(k));
      // The second owner is saved by the server (it merges the stored list there, so
      // that list — which holds that person's SSN — never comes to this browser).
      const ownerKeys = all.filter(OWNER2);
      const keys = all.filter((k) => !OWNER2(k));
      const creating = appId.current === null;
      const snapshot = { ...answersRef.current };
      const withProduct = productDirty.current ? productRef.current : null;
      const first = answersToRowPatch(snapshot, keys, jsonBase.current);
      const hasWork = first.written.length > 0 || withProduct !== null || ownerKeys.length > 0;
      setFieldErrors((prev) => {
        const next = { ...prev };
        for (const k of all) delete next[k];
        return { ...next, ...first.rejected };
      });
      // An answer that cannot be saved stays in its box, with the reason under it,
      // and stays unsaved — so closing or sending stops on it.
      if (!hasWork) return Object.keys(first.rejected).length === 0;

      setSave({ kind: "saving" });
      try {
        const built = first;
        const id = await saveApplication({
          applicationId: appId.current,
          dealId,
          customerId: deal.customer_id ?? null,
          patch: { ...built.patch, ...(withProduct ? productPatch(withProduct) : {}) },
        });
        appId.current = id;
        for (const col of ["equipment", "purchase_details"] as const) if (col in built.patch) jsonBase.current[col] = built.patch[col];
        // Only what was written — and has not been retyped since — stops being unsaved.
        for (const k of built.written) {
          pending.current.delete(k);
          if (answersRef.current[k] === snapshot[k]) dirty.current.delete(k);
        }
        if (withProduct && productRef.current === withProduct) productDirty.current = false;

        let ownerRejected = 0;
        if (ownerKeys.length > 0) {
          const blank = (v: Value) => v === undefined || v === null || v === "";
          const posted = Object.fromEntries(ownerKeys.map((k) => [k, blank(snapshot[k]) ? null : (snapshot[k] as string | number | boolean)]));
          const o = await saveSecondOwner(dealId, posted);
          ownerRejected = o.rejected.length;
          if (ownerRejected > 0) setFieldErrors((prev) => ({ ...prev, ...Object.fromEntries(o.rejected.map((r) => [r.key, r.why])) }));
          const refused = new Set(o.rejected.map((r) => r.key));
          for (const k of ownerKeys) {
            if (refused.has(k)) continue; // stays unsaved, with the reason under the box
            pending.current.delete(k);
            if (answersRef.current[k] === snapshot[k]) dirty.current.delete(k);
          }
        }

        // The ask, the use of funds and the revenue also live on the deal / customer.
        const dealPatch: Record<string, unknown> = {};
        const custPatch: Record<string, unknown> = {};
        const rec = record.current;
        const ask = typeof snapshot.amount_requested === "number" ? snapshot.amount_requested : null;
        if (built.written.includes("amount_requested") && ask !== null && rec.askKnown && ask !== rec.ask) dealPatch.amount_requested = ask;
        const use = typeof snapshot.use_of_funds === "string" ? snapshot.use_of_funds.trim() : "";
        if (built.written.includes("use_of_funds") && use !== "" && use !== rec.use) dealPatch.use_of_funds = use;
        const rev = typeof snapshot.monthly_revenue === "number" ? snapshot.monthly_revenue : null;
        if (built.written.includes("monthly_revenue") && rev !== null && rev !== rec.revenue) custPatch.monthly_revenue = rev;
        const warn = await mirrorToRecord({ dealId, customerId: deal.customer_id ?? null, deal: dealPatch, customer: custPatch });
        setMirrorWarning(warn);
        if (!warn) {
          if ("amount_requested" in dealPatch) rec.ask = ask;
          if ("use_of_funds" in dealPatch) rec.use = use;
          if ("monthly_revenue" in custPatch) rec.revenue = rev;
        }

        setSave({ kind: "saved", at: Date.now() });
        setPhase((p) => (p.kind === "ready" && p.loaded.fresh ? { kind: "ready", loaded: { ...p.loaded, fresh: false } } : p));
        if (!savedOnce.current) {
          savedOnce.current = true;
          onSaved?.();
        } else savedSinceNotify.current = true;
        // A brand-new application: ask the server once what it now sees.
        if (creating) void refreshStatus();
        return Object.keys(built.rejected).length === 0 && ownerRejected === 0;
      } catch (e) {
        // Nothing typed is lost: the answers stay on screen and stay marked unsaved.
        setSave({ kind: "error", message: e instanceof Error ? e.message : "The save did not go through." });
        return false;
      }
    })();
    inFlight.current = run;
    try {
      return await run;
    } finally {
      inFlight.current = null;
    }
  }, [dealId, onSaved, refreshStatus]);

  const scheduleSave = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 2000);
  }, [flush]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const pickProduct = useCallback(
    (p: UProduct) => {
      productRef.current = p;
      productDirty.current = true;
      setProduct(p);
      setProductHint(null);
      scheduleSave();
    },
    [scheduleSave],
  );

  const setAnswer = useCallback(
    (key: string, v: Value) => {
      if (key === PRODUCT_KEY) {
        const picked = PRODUCTS.find((p) => PRODUCT_LABELS[p] === v);
        if (picked) pickProduct(picked);
        return;
      }
      setAnswers((a) => {
        const next = { ...a };
        if (v === undefined || v === null || v === "") delete next[key];
        else next[key] = v;
        answersRef.current = next;
        return next;
      });
      dirty.current.add(key);
      setSave((s) => (s.kind === "saved" ? { kind: "idle" } : s));
      scheduleSave();
    },
    [pickProduct, scheduleSave],
  );

  const signatureIds = useMemo(() => [dealId], [dealId]);
  const signatures = useApplicationSignatures(signatureIds);
  const sig = signatures.signatureFor(dealId);
  const signed = signatures.loading ? "loading" : sig.kind;
  const linkStatus: LinkStatus | null = status && status !== "loading" && status.kind === "ok" ? status.status : null;
  const fresh = phase.kind === "ready" && phase.loaded.fresh;

  const regs = useBrokerRegistrations();
  // ── Everything below is worked out from the rules library on every change ──
  const d = useMemo(() => {
    if (!product) return null;
    const ruleAnswers: Answers = { ...answers, [PRODUCT_KEY]: PRODUCT_LABELS[product] };
    const fields = fieldsFor(product).filter((f) => !HIDDEN_FIELDS.has(f.key));
    const funders = fundersFor(product);
    const funder = funders.includes(funderPick) ? funderPick : (funders[0] ?? funderPick);
    const sheet: SheetView | null = sheetFor(funder, product);
    // The SSN is the owner's to enter at signing — a flag about it here would ask the rep for something they cannot give.
    const review = staffReview(evaluateFlags(ruleAnswers, product).filter((f) => !(f.fieldKey && SSN(f.fieldKey))), alternativesFor(ruleAnswers, product), ruleAnswers, product, regs);
    const flags = sortFlags(review.flags, funder);
    const { alternatives, accountRoute } = review;
    const local = stageStatus(ruleAnswers, {}, product, funder, { productFitRun: false });
    const hide = (s: StageStatus): StageStatus => ({ ...s, missingFields: s.missingFields.filter((f) => !HIDDEN_FIELDS.has(f.key) && !SSN(f.key)) });
    const labels = new Map(fields.map((f) => [f.key, f.label]));
    const statuses = liveSteps(local.map(hide), linkStatus?.steps ?? null, fresh ? "fresh" : status === "loading" || status === null ? "loading" : null, (k) => labels.get(k) ?? k, signed);
    // What the merchant will be asked on their page: the open sign-step lines, less the SSN (typed on the document).
    const asks = merchantGapsFor(ruleAnswers, product).filter((f) => !SSN(f.key)).length;
    const funderStage = new Map<string, Stage>();
    const blank = stageStatus({}, {}, product, funder, { productFitRun: false });
    for (const st of STAGE_ORDER) {
      for (const f of blank.find((b) => b.stage === st)?.missingFields ?? []) if (f.requiredAt === null && !funderStage.has(f.key)) funderStage.set(f.key, st);
    }
    return {
      ruleAnswers, fields, funders, funder, sheet, flags, alternatives, accountRoute, statuses, funderStage,
      gapLine: asks === 0 ? "Nothing left to ask — the merchant reviews and signs" : `The merchant will be asked ${asks} question${asks === 1 ? "" : "s"}, then sign`,
      signable: signableDocumentFor(product),
      canSend: local[0].ready && local[1].ready,
      sendBlocker: [...local[0].blockers, ...local[1].blockers][0] ?? null,
    };
  }, [product, answers, funderPick, linkStatus, fresh, status, regs, signed]);

  const flagsByField = useMemo(() => {
    const m = new Map<string, Flag[]>();
    for (const f of d?.flags ?? []) if (f.fieldKey) m.set(f.fieldKey, [...(m.get(f.fieldKey) ?? []), f]);
    return m;
  }, [d]);
  const fieldLabels = useMemo(() => new Map((d?.fields ?? []).map((f) => [f.key, f.label])), [d]);

  const focusField = useCallback((key: string) => {
    const el = document.getElementById(fieldDomId(key));
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    (el as HTMLElement).focus({ preventScroll: true });
  }, []);

  // ── Boxes this screen draws itself: the SSN it never holds, a select holding a saved value that is not a choice, a save error ──
  const renderControl = useCallback(
    (f: FieldDef, value: Value, onChange: (v: Value) => void): ReactNode | undefined => {
      const err = fieldErrors[f.key];
      const errLine = err ? <p className="mt-1 text-xs font-semibold text-red-700 dark:text-red-300">Not saved — {err}</p> : null;
      if (SSN(f.key)) {
        return (
          <p id={fieldDomId(f.key)} tabIndex={-1} className="rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-700 dark:border-gray-600 dark:text-gray-300">
            {SSN_NOTE}.
          </p>
        );
      }
      const text = value === undefined || value === null ? "" : String(value);
      const stray = f.input === "select" && text !== "" && !(f.options ?? []).includes(text);
      if (!stray && !err) return undefined;
      return (
        <>
          <FieldControl f={stray ? { ...f, options: [...(f.options ?? []), text] } : f} value={value} hint={typeof answersRef.current.industry === "string" ? answersRef.current.industry : undefined} onChange={onChange} />
          {stray && <p className={`mt-1 ${MUTED}`}>“{text}” is what was saved. It is not one of the choices — pick one to replace it.</p>}
          {errLine}
        </>
      );
    },
    [fieldErrors],
  );

  // ── Send · Resend · Revoke ──
  const deal = phase.kind === "ready" ? phase.loaded.deal : null;
  const dnd = deal?.customer?.do_not_contact === true;
  const sendTo = typeof answers.owner_email === "string" ? answers.owner_email.trim() : "";

  const doSend = async () => {
    setSendNote(null);
    setSending("send");
    try {
      // Everything typed goes in first: the link is built from what is saved.
      if (!(await flush())) {
        setSendNote({ tone: "bad", text: "Not sent — the last answers did not save. Fix what is marked above, then send." });
        return;
      }
      const r = await sendApplicationLink(dealId);
      if (!r.ok) {
        setSendNote({ tone: "bad", text: r.message, missing: r.missing });
        return;
      }
      sentThisVisit.current = true;
      if (r.url) setSentUrl(r.url);
      setSendNote({
        tone: "good",
        text: `Sent${r.sentTo ? ` to ${r.sentTo}` : ""}${r.reusedLink ? " — the same link as before" : ""}. Delivery is not confirmed yet; use “Check again” in a minute.`,
        warnings: r.warnings,
      });
      await refreshStatus();
    } catch (e) {
      setSendNote({ tone: "bad", text: `We cannot tell whether it went: ${e instanceof Error ? e.message : String(e)} Use “Check again” before sending a second time.` });
    } finally {
      setSending(null);
    }
  };

  const doRevoke = async () => {
    setSendNote(null);
    setSending("revoke");
    try {
      await revokeApplicationLink(dealId);
      setSentUrl(null);
      setSendNote({ tone: "good", text: "The link was turned off. The merchant can no longer open it." });
      await refreshStatus();
    } catch (e) {
      setSendNote({ tone: "bad", text: e instanceof Error ? e.message : "The link was not turned off." });
    } finally {
      setSending(null);
    }
  };

  const copyLink = async () => {
    if (!sentUrl) return;
    const r = await copyText(sentUrl);
    setCopyNote(r.ok ? "Link copied" : copyFailureMessage(r.reason));
    setTimeout(() => setCopyNote(null), 4000);
  };

  const finishClose = useCallback(() => {
    if (savedSinceNotify.current) onSaved?.();
    if (sentThisVisit.current) onSent?.();
    onClose();
  }, [onClose, onSaved, onSent]);

  const requestClose = useCallback(async () => {
    if (phase.kind !== "ready") {
      onClose();
      return;
    }
    const ok = await flush();
    if (ok) finishClose();
    else setCloseBlocked(true);
  }, [phase.kind, flush, finishClose, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose]);

  const link = linkStatus?.link ?? null;
  const out = link?.state === "open";
  const sendSlot = d && (
    <div className="mt-2 space-y-2">
      <p className="text-sm font-bold text-gray-900 dark:text-white">{d.gapLine}.</p>
      {status === "loading" && <p className={MUTED}>Checking whether a link is out…</p>}
      {status && status !== "loading" && status.kind === "unreadable" && (
        <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
          Could not check whether a link is already out ({status.why}). That is not the same as “nothing sent”.
        </p>
      )}
      {link && link.state !== "none" && (
        <div className="flex flex-wrap gap-1">
          {link.state === "open" && <span className={CHIP_GOOD}>Sent ✓{when(link.sentAt) ? ` ${when(link.sentAt)}` : ""}</span>}
          {link.state === "completed" && <span className={CHIP_GOOD}>Finished by the merchant ✓{when(link.completedAt) ? ` ${when(link.completedAt)}` : ""}</span>}
          {link.state === "expired" && <span className={CHIP_BAD}>Link expired</span>}
          {link.state === "revoked" && <span className={CHIP_BAD}>Link turned off</span>}
          {link.sentTo && <span className={CHIP_UNKNOWN}>to {link.sentTo}</span>}
          {(link.state === "open" || link.state === "completed") &&
            (link.firstOpenedAt || (link.openCount ?? 0) > 0 ? (
              <span className={CHIP_GOOD}>Opened ✓{link.openCount ? ` ×${link.openCount}` : ""}</span>
            ) : (
              <span className={CHIP_WAIT}>Not opened yet</span>
            ))}
          {link.state === "open" && linkStatus?.delivery === "confirmed" && <span className={CHIP_GOOD}>Email delivered ✓</span>}
          {link.state === "open" && linkStatus?.delivery === "unconfirmed" && <span className={CHIP_WAIT}>Delivery not confirmed yet</span>}
          {link.state === "open" && linkStatus?.delivery === "failed" && <span className={CHIP_BAD}>Email bounced or rejected ✗</span>}
          {link.state === "open" && linkStatus?.delivery === "unreadable" && <span className={CHIP_UNKNOWN}>Delivery: could not check</span>}
          {link.state === "open" && when(link.expiresAt) && <span className={CHIP_UNKNOWN}>expires {when(link.expiresAt)}</span>}
        </div>
      )}
      {link?.state === "open" && linkStatus?.delivery === "failed" && (
        <p className="rounded border border-red-300 bg-red-50 px-2 py-1 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
          <strong>The merchant has probably not received it.</strong>{" "}
          {linkStatus.deliveryDetail ? <>GoHighLevel says: “{linkStatus.deliveryDetail}”</> : "GoHighLevel reported the failure without a reason."} Fix the email address, then resend — or copy the link and text it.
        </p>
      )}
      {linkStatus?.note && <p className={MUTED}>{linkStatus.note}</p>}
      {sendNote && (
        <div className={`rounded border px-2 py-1 text-xs font-semibold ${sendNote.tone === "good" ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-100" : "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100"}`}>
          <p>{sendNote.text}</p>
          {sendNote.warnings?.map((w) => (
            <p key={w} className="mt-1 font-normal">{w}</p>
          ))}
          {sendNote.missing && sendNote.missing.length > 0 && (
            <ul className="mt-1 list-disc pl-4 font-normal">
              {sendNote.missing.map((m) => (
                <li key={m}>{fieldLabels.get(m) ?? m}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {link?.state !== "completed" && (
        <TwoStepButton
          key={out ? "resend" : "send"}
          label={sending === "send" ? "Sending…" : out ? "Resend application" : "Send application"}
          confirmLabel={`Tap again to ${out ? "resend" : "send"}${sendTo ? ` to ${sendTo}` : ""} →`}
          onConfirm={() => void doSend()}
          disabled={!d.canSend || dnd || sending !== null}
          className={`w-full ${out ? BTN : BTN_PRIMARY}`}
          armedClassName={`w-full ${BTN_PRIMARY} ring-2 ring-amber-400`}
        />
      )}
      {dnd ? (
        <p className="text-xs font-semibold text-red-700 dark:text-red-300">This merchant is marked Do Not Contact — nothing can be sent.</p>
      ) : !d.canSend ? (
        <p className="text-xs font-semibold text-red-700 dark:text-red-300">Cannot send yet: {d.sendBlocker ?? "the Qualify and Send steps are not ready."}</p>
      ) : (
        !out && <p className={MUTED}>One link, by email. Blank, partly filled and fully filled are the same link.</p>
      )}
      {(sentUrl || out) && (
        <div className="flex flex-wrap items-center gap-2">
          {sentUrl && (
            <button type="button" className={BTN} onClick={() => void copyLink()}>
              Copy link
            </button>
          )}
          {out && (
            <TwoStepButton label={sending === "revoke" ? "Turning off…" : "Revoke link"} confirmLabel="Tap again — the merchant's link stops working" onConfirm={() => void doRevoke()} disabled={sending !== null} />
          )}
          {copyNote && <span className={MUTED}>{copyNote}</span>}
        </div>
      )}
    </div>
  );

  // "Not requested yet" is only said once the signature has been READ BACK as signed.
  // Unknown or unreadable is not signed, so nothing is said on a guess.
  const stLine = statementsRequestLine(linkStatus?.statementsRequest ?? null, signed === "signed", when);
  const ST_TONE = { good: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-100", wait: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100", bad: "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100", unknown: "border-gray-300 bg-gray-100 text-gray-800 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100" } as const;
  const signSlot = d && (
    <div className="mt-2 space-y-2">
      <p className="text-xs text-gray-800 dark:text-gray-200">
        The merchant signs <strong>the {d.signable === "advance" ? "advance" : "loan"} application</strong>. It carries the tax ID, the owner's details and the broker disclosure. {SSN_NOTE}.
      </p>
      {sig.kind === "signed" && (
        <p className={`rounded border px-2 py-1 text-xs font-semibold ${ST_TONE.good}`}>✓ Signed{sig.signedAt ? ` ${when(sig.signedAt)}` : ""}</p>
      )}
      {stLine && (
        <p className={`rounded border px-2 py-1 text-xs font-semibold ${ST_TONE[stLine.tone]}`}>
          {stLine.tone === "bad" ? "✗ " : stLine.tone === "good" ? "✓ " : ""}
          {stLine.text}
          {stLine.quote && (
            <span className="mt-0.5 block font-normal">
              {stLine.quoteSource}: “{stLine.quote}”
            </span>
          )}
        </p>
      )}
    </div>
  );

  const title = deal?.customer?.business_name?.trim() || (typeof answers.business_legal_name === "string" ? answers.business_legal_name : "") || "Application";

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" role="dialog" aria-modal="true" aria-label="Application">
      <div className="flex h-full w-full max-w-[1500px] flex-col bg-gray-50 text-gray-900 shadow-2xl dark:bg-gray-900 dark:text-gray-100">
        {/* Header — stays put */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-800">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold text-gray-900 dark:text-white">Application — {title}</h1>
            <p className={MUTED}>One application, one link. Qualify on the call → Send → the merchant Signs → Submit → Fund.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {save.kind === "saving" && <span className={CHIP_UNKNOWN}>Saving…</span>}
            {save.kind === "saved" && <span className={CHIP_GOOD}>Saved ✓</span>}
            {save.kind === "idle" && phase.kind === "ready" && !fresh && <span className={CHIP_UNKNOWN}>Saves as you go</span>}
            {save.kind === "idle" && fresh && <span className={CHIP_WAIT}>Not saved yet</span>}
            {save.kind === "error" && (
              <>
                <span className={CHIP_BAD}>Not saved</span>
                <button type="button" className={BTN} onClick={() => void flush()}>
                  Try again
                </button>
              </>
            )}
            <button type="button" className={BTN} onClick={() => void requestClose()} title="Close (Esc)">
              <XMarkIcon className="h-4 w-4" /> Close
            </button>
          </div>
        </div>

        {save.kind === "error" && (
          <div className="border-b border-red-300 bg-red-50 px-4 py-2 text-sm text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
            <strong>The last answers did not save</strong> — {save.message} Everything you typed is still here.
            {closeBlocked && (
              <span className="ml-2 inline-flex items-center gap-2">
                <TwoStepButton label="Close without saving" confirmLabel="Tap again — the unsaved answers are lost" onConfirm={finishClose} />
              </span>
            )}
          </div>
        )}
        {closeBlocked && save.kind !== "error" && (
          <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
            <strong>Some answers are marked “Not saved”</strong> — fix them above, or{" "}
            <TwoStepButton label="Close anyway" confirmLabel="Tap again — those answers are lost" onConfirm={finishClose} />
          </div>
        )}
        {mirrorWarning && (
          <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">{mirrorWarning}</div>
        )}

        {/* Body — a save runs whenever a box is left */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4" onBlur={() => void flush()}>
          {phase.kind === "loading" && <p className="py-16 text-center text-sm text-gray-600 dark:text-gray-400">Opening the application…</p>}
          {phase.kind === "error" && (
            <div role="alert" className="mx-auto mt-8 max-w-2xl rounded-xl border border-red-300 bg-red-50 p-4 text-sm font-semibold text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
              {phase.message}
            </div>
          )}

          {phase.kind === "ready" && (
            <>
              {phase.loaded.notes.map((n, i) => (
                <p key={i} className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-700 dark:bg-sky-900/30 dark:text-sky-100">
                  {n}
                </p>
              ))}

              <section className={CARD}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className={H2}>{product ? "Product" : "Start here — pick the product"}</h2>
                  {product && d && (
                    <p className="text-sm text-gray-800 dark:text-gray-200">
                      Merchant will sign: <strong>the {d.signable === "advance" ? "advance" : "loan"} application</strong>
                    </p>
                  )}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
                  {PRODUCTS.map((p) => {
                    const on = p === product;
                    return (
                      <button
                        key={p}
                        type="button"
                        aria-pressed={on}
                        onClick={() => pickProduct(p)}
                        className={`rounded-xl border-2 px-3 py-3 text-left text-sm font-bold transition ${
                          on ? "border-ocean-blue bg-ocean-blue text-white" : "border-gray-200 bg-white text-gray-900 hover:border-ocean-blue dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                        }`}
                      >
                        {PRODUCT_LABELS[p]}
                        <span className={`mt-0.5 block text-[11px] font-semibold ${on ? "text-white/90" : "text-gray-500 dark:text-gray-400"}`}>{on ? "selected ✓" : "pick"}</span>
                      </button>
                    );
                  })}
                </div>
                {productHint && <p className="mt-2 text-xs font-semibold text-amber-800 dark:text-amber-200">{productHint}</p>}
                {product && <p className={`mt-2 ${MUTED}`}>Changing the product keeps every answer and re-checks everything.</p>}
              </section>

              {!product || !d ? (
                <div className="rounded-xl border border-dashed border-gray-300 px-4 py-10 text-center text-sm text-gray-600 dark:border-gray-600 dark:text-gray-400">
                  The form, the product sheet, the flags and the five steps appear once a product is picked. What we already know about this merchant is filled in.
                </div>
              ) : (
                <>
                  <StageTracker statuses={d.statuses} months={null} monthsRequired={STATEMENT_MONTHS_REQUIRED} gapLine={d.gapLine} onFocusField={focusField} sendSlot={sendSlot} signSlot={signSlot} />
                  {!fresh && (
                    <p className={`-mt-2 flex flex-wrap items-center gap-2 ${MUTED}`}>
                      Steps 3 to 5 are read from the server
                      {statusAt ? ` · last checked ${new Date(statusAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : ""}
                      <button type="button" className="font-semibold text-ocean-blue underline disabled:opacity-50" disabled={status === "loading"} onClick={() => { void refreshStatus(); signatures.reload(); }}>
                        {status === "loading" ? "Checking…" : "Check again"}
                      </button>
                    </p>
                  )}

                  <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                    <div className="space-y-4 xl:col-span-7">
                      <StaffForm
                        fields={d.fields}
                        answers={{ ...answers, [PRODUCT_KEY]: PRODUCT_LABELS[product] }}
                        flagsByField={flagsByField}
                        funderLabels={FUNDER_LABELS}
                        funderStage={d.funderStage}
                        funderLabel={FUNDER_LABELS[d.funder] ?? d.funder}
                        onChange={setAnswer}
                        renderControl={renderControl}
                      />
                    </div>
                    <div className="xl:col-span-5">
                      <div className="space-y-4 xl:sticky xl:top-0">
                        <FlagsPanel
                          flags={d.flags}
                          alternatives={d.alternatives}
                          accountRoute={d.accountRoute}
                          fieldLabels={fieldLabels}
                          funderLabels={FUNDER_LABELS}
                          productLabels={PRODUCT_LABELS}
                          onFocusField={focusField}
                          onSwitch={(a) => {
                            pickProduct(a.product);
                            setFunderPick(a.funder);
                          }}
                        />
                        <SheetPanel funders={d.funders} funder={d.funder} sheet={d.sheet} productLabel={PRODUCT_LABELS[product]} funderLabels={FUNDER_LABELS} onFunder={setFunderPick} />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {oldOptions.length > 0 && (
                <details className={CARD}>
                  <summary className="cursor-pointer text-xs font-semibold text-gray-600 dark:text-gray-400">Old send options</summary>
                  <p className={`mt-2 ${MUTED}`}>The earlier application screens, still available while both run side by side.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {oldOptions.map((o) => (
                      <button
                        key={o.label}
                        type="button"
                        className={BTN}
                        onClick={async () => {
                          // Save first, so the old screen opens on what was just typed.
                          if (await flush()) o.onOpen();
                          else setCloseBlocked(true);
                        }}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
