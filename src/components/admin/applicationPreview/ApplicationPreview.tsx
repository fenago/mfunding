// ─────────────── Universal application — PREVIEW ───────────────
//
// One application for every product: pick the product once, then the form, the
// funder's product sheet, the live flags and the five-step tracker
// (Qualify → Send → Sign → Submit → Fund) all follow from it.
//
// ONE link. Staff never choose a blank / partial / pre-filled template: there is a
// single "Send application" and the merchant's page asks only what is missing.
//
// PREVIEW ONLY — this component sends nothing and saves nothing to a deal. It has
// no database, edge-function or GoHighLevel access of its own; the single optional
// read ("load a copy of a real deal") is handed in by the page as `onLoadDeal`.
//
// EVERY rule, figure, field and document on screen comes from "@/lib/universalApp".
// Nothing about a funder is written in this folder.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FUNDER_LABELS,
  PRODUCT_LABELS,
  STATEMENT_MONTHS_REQUIRED,
  alternativesFor,
  docsFor,
  evaluateFlags,
  fieldsFor,
  fundersFor,
  merchantGapLine,
  sheetFor,
  signableDocumentFor,
  stageStatus,
  type Alternative,
  type Answers,
  type DocDef,
  type FieldDef,
  type Flag,
  type FunderId,
  type SheetView,
  type Stage,
  type StageStatus,
  type UProduct,
} from "@/lib/universalApp";
import { staffReview, type StaffReview } from "@/lib/applicationRoutes";
import { useBrokerRegistrations } from "@/hooks/useBrokerRegistrations";
import { REQUIRED_APPLICATION_FIELDS } from "@/lib/applicationCompleteness";
import { DocsChecklist, ProductFitStep } from "./DocsAndFit";
import { FlagsPanel } from "./FlagsPanel";
import { MerchantView } from "./MerchantView";
import { StaffForm } from "./PreviewForm";
import { SheetPanel } from "./SheetPanel";
import { StageTracker } from "./StageTracker";
import type { LoadDealResult } from "./loadDealCopy";
import { EMPTY_STATE, clearStored, fitHasRun, fitSaysNoFit, readStored, writeStored, type PreviewState } from "./previewState";
import { STAGE_ORDER, STAGE_WORD, fieldDomId, sortFlags } from "./tokens";
import { BTN, BTN_PRIMARY, CARD, EYEBROW, H2, INPUT, MUTED, TwoStepButton } from "./ui";

const PRODUCTS = Object.keys(PRODUCT_LABELS) as UProduct[];

/** Run one library call; a throw becomes a visible message instead of a blank page. */
function attempt<T>(what: string, errors: string[], fallback: T, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    errors.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    return fallback;
  }
}

export type ApplicationPreviewProps = {
  /** Fixture state (tests / static render). When given, nothing is read from or written to localStorage. */
  initialState?: PreviewState;
  /** Pre-fills "who" on the admin override. */
  userName?: string;
  /** The optional read-only "load a copy of a real deal". Omitted → the control is not shown. */
  onLoadDeal?: (dealNumber: string, fields: FieldDef[]) => Promise<LoadDealResult>;
};

export default function ApplicationPreview({ initialState, userName = "", onLoadDeal }: ApplicationPreviewProps) {
  const [state, setState] = useState<PreviewState>(() => initialState ?? readStored() ?? EMPTY_STATE);
  const [dealNumber, setDealNumber] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Which screen the merchant's page opens on, and a counter so re-opening it re-counts the questions.
  const [merchantOpen, setMerchantOpen] = useState<{ screen: 0 | 1 | 2; n: number }>({ screen: 0, n: 0 });

  useEffect(() => {
    if (initialState) return;
    writeStored(state);
  }, [state, initialState]);

  const patch = useCallback((p: Partial<PreviewState>) => setState((s) => ({ ...s, ...p })), []);
  const { product, answers, docs } = state;

  const regs = useBrokerRegistrations();
  // ── Everything below is derived from the rules library on every change. ──
  const d = useMemo(() => {
    const errors: string[] = [];
    if (!product) {
      return {
        errors,
        fields: [] as FieldDef[],
        funders: [] as FunderId[],
        funder: state.funder,
        sheet: null as SheetView | null,
        docDefs: [] as DocDef[],
        flags: [] as Flag[],
        alternatives: [] as Alternative[],
        accountRoute: null as StaffReview["accountRoute"],
        statuses: [] as StageStatus[],
        signable: null as "advance" | "loan" | null,
        funderStage: new Map<string, Stage>(),
        gapLine: "",
      };
    }
    const fields = attempt("fieldsFor", errors, [] as FieldDef[], () => fieldsFor(product));
    const funders = attempt("fundersFor", errors, [] as FunderId[], () => fundersFor(product));
    const funder = funders.includes(state.funder) ? state.funder : (funders[0] ?? state.funder);
    const sheet = attempt("sheetFor", errors, null as SheetView | null, () => sheetFor(funder, product));
    const docDefs = attempt("docsFor", errors, [] as DocDef[], () => docsFor(product, funder));
    const flags = sortFlags(attempt("evaluateFlags", errors, [] as Flag[], () => evaluateFlags(answers, product)), funder);
    const review = attempt("staffReview", errors, { flags, alternatives: [], accountRoute: null } as StaffReview, () =>
      staffReview(evaluateFlags(answers, product), alternativesFor(answers, product), answers, product, regs));
    const statuses = attempt("stageStatus", errors, [] as StageStatus[], () =>
      stageStatus(answers, docs, product, funder, {
        productFitRun: fitHasRun(state.fit),
        productFitSaysNoFit: fitSaysNoFit(state.fit),
        override: state.override,
      }),
    );
    // What THIS funder needs beyond the definition's own stage tags: ask stageStatus
    // about a blank file — every field it lists as missing is required at that stage.
    const funderStage = new Map<string, Stage>();
    const blank = attempt("stageStatus (blank file)", errors, [] as StageStatus[], () => stageStatus({}, {}, product, funder, { productFitRun: false }));
    for (const st of STAGE_ORDER) {
      for (const f of blank.find((b) => b.stage === st)?.missingFields ?? []) {
        if (f.requiredAt === null && !funderStage.has(f.key)) funderStage.set(f.key, st);
      }
    }
    const signable = attempt("signableDocumentFor", errors, null as "advance" | "loan" | null, () => signableDocumentFor(product));
    const gapLine = attempt("merchantGapLine", errors, "", () => merchantGapLine(answers, product));
    return { errors, fields, funders, funder, sheet, docDefs, flags: sortFlags(review.flags, funder), alternatives: review.alternatives, accountRoute: review.accountRoute, statuses, signable, funderStage, gapLine };
  }, [product, answers, docs, state.funder, state.fit, state.override, regs]);

  const flagsByField = useMemo(() => {
    const m = new Map<string, Flag[]>();
    for (const f of d.flags) {
      if (!f.fieldKey) continue;
      m.set(f.fieldKey, [...(m.get(f.fieldKey) ?? []), f]);
    }
    return m;
  }, [d.flags]);
  const fieldLabels = useMemo(() => new Map(d.fields.map((f) => [f.key, f.label])), [d.fields]);

  // "What changes from today": fields the CURRENT application requires before it
  // can be sent (REQUIRED_APPLICATION_FIELDS) that this definition asks for at Fund.
  const movedToFund = useMemo(() => {
    const todayRequired = new Set(REQUIRED_APPLICATION_FIELDS.map((r) => r.key));
    return d.fields.filter((f) => {
      if (f.requiredAt !== "fund") return false;
      const col = f.storage ? f.storage.slice(f.storage.indexOf(".") + 1) : f.key;
      return todayRequired.has(col) || todayRequired.has(f.key);
    });
  }, [d.fields]);

  const months = Math.max(0, Math.min(12, Number(docs.statements) || 0));

  // The definition carries its own "what kind of funding" question (the select whose
  // choices are exactly the product labels). It and the picker are one answer: the
  // picker fills it, and changing it — e.g. in the merchant view — moves the picker.
  const productFieldKey = useMemo(() => {
    const labels = PRODUCTS.map((p) => PRODUCT_LABELS[p]);
    const hit = d.fields.find((f) => f.options && f.options.length === labels.length && labels.every((l) => f.options?.includes(l)));
    return hit?.key ?? null;
  }, [d.fields]);
  useEffect(() => {
    if (!product || !productFieldKey) return;
    const want = PRODUCT_LABELS[product];
    setState((s) => (s.answers[productFieldKey] === want ? s : { ...s, answers: { ...s.answers, [productFieldKey]: want } }));
  }, [product, productFieldKey]);

  const setAnswer = useCallback(
    (key: string, v: Answers[string]) => {
      if (key === productFieldKey) {
        // Same answer as the picker: a real choice moves the product; blank is ignored.
        const picked = PRODUCTS.find((p) => PRODUCT_LABELS[p] === v);
        if (picked) setState((s) => ({ ...s, product: picked }));
        return;
      }
      setState((s) => {
        const next = { ...s.answers };
        if (v === undefined || v === null || v === "") delete next[key];
        else next[key] = v;
        return { ...s, answers: next };
      });
    },
    [productFieldKey],
  );

  const openMerchant = useCallback((screen: 0 | 1 | 2) => {
    setMerchantOpen((m) => ({ screen, n: m.n + 1 }));
    setState((s) => ({ ...s, merchantView: true }));
    window.scrollTo({ top: 0 });
  }, []);

  const focusField = useCallback((key: string) => {
    setState((s) => (s.merchantView ? { ...s, merchantView: false } : s));
    // Wait for the staff form to be on screen if the merchant view was showing.
    setTimeout(() => {
      const el = document.getElementById(fieldDomId(key));
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      (el as HTMLElement).focus({ preventScroll: true });
    }, 60);
  }, []);

  const reset = () => {
    clearStored();
    setState(EMPTY_STATE);
    setDealNumber("");
    setLoadError(null);
  };

  const loadDeal = async () => {
    if (!onLoadDeal) return;
    setLoading(true);
    setLoadError(null);
    try {
      // Map against every product's fields so switching product later keeps the copy.
      const all = new Map<string, FieldDef>();
      for (const p of PRODUCTS) for (const f of fieldsFor(p)) if (!all.has(f.key)) all.set(f.key, f);
      const r = await onLoadDeal(dealNumber, [...all.values()]);
      if (!r.ok) {
        setLoadError(r.message);
        return;
      }
      setState((s) => ({ ...s, answers: r.answers, docs: {}, statementsVia: null, fit: r.fit, override: null, loaded: r.meta }));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "The read failed.");
    } finally {
      setLoading(false);
    }
  };

  const productLabel = product ? PRODUCT_LABELS[product] : "";

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4 px-4 py-4 text-gray-900 dark:text-gray-100">
      {/* Persistent banner — stays on screen while scrolling. */}
      <div className="sticky top-0 z-20 -mx-4 border-y border-amber-300 bg-amber-100 px-4 py-2 text-center text-sm font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-900 dark:text-amber-100">
        Preview — nothing here is sent or saved to a deal.
      </div>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Application preview</h1>
          <p className={MUTED}>
            One application for every product, sent as one link. Five steps: <strong>Qualify</strong> on the call, <strong>Send</strong>, the merchant <strong>Signs</strong>, <strong>Submit</strong> to the funder, <strong>Fund</strong>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {product && (
            <button
              type="button"
              className={state.merchantView ? BTN_PRIMARY : BTN}
              aria-pressed={state.merchantView}
              onClick={() => (state.merchantView ? patch({ merchantView: false }) : openMerchant(0))}
            >
              {state.merchantView ? "Back to staff view" : "Show merchant view"}
            </button>
          )}
          <TwoStepButton label="Reset the preview" confirmLabel="Click again to clear everything" onConfirm={reset} />
        </div>
      </header>

      {d.errors.length > 0 && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
          <p className="font-bold">Part of the rules could not be worked out — what is missing below is unknown, not clean.</p>
          <ul className="mt-1 list-disc pl-5 text-xs">
            {d.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 1 — product picker. Nothing else is enabled until one is picked. */}
      <section className={CARD}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className={H2}>{product ? "Product" : "Start here — pick the product"}</h2>
          {product && d.signable && (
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
                onClick={() => patch({ product: p })}
                className={`rounded-xl border-2 px-3 py-4 text-left text-sm font-bold transition ${
                  on
                    ? "border-ocean-blue bg-ocean-blue text-white"
                    : "border-gray-200 bg-white text-gray-900 hover:border-ocean-blue dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                }`}
              >
                {PRODUCT_LABELS[p]}
                <span className={`mt-0.5 block text-[11px] font-semibold ${on ? "text-white/90" : "text-gray-500 dark:text-gray-400"}`}>{on ? "selected ✓" : "pick"}</span>
              </button>
            );
          })}
        </div>
        {product && <p className={`mt-2 ${MUTED}`}>Changing the product keeps every answer and re-checks everything.</p>}
      </section>

      {!product ? (
        <div className="rounded-xl border border-dashed border-gray-300 px-4 py-10 text-center text-sm text-gray-600 dark:border-gray-600 dark:text-gray-400">
          The form, the product sheet, the flags and the five steps appear once a product is picked.
        </div>
      ) : (
        <>
          {/* Optional read-only copy of a real deal. */}
          {onLoadDeal && !state.merchantView && (
            <section className={CARD}>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[200px] flex-1">
                  <label htmlFor="uapp-deal-number" className={EYEBROW}>
                    Load a copy of a real deal (optional · read-only)
                  </label>
                  <input
                    id="uapp-deal-number"
                    className={`mt-1 ${INPUT}`}
                    placeholder="Deal number, e.g. MF-2026-0138"
                    value={dealNumber}
                    onChange={(e) => setDealNumber(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && dealNumber.trim() && !loading) void loadDeal();
                    }}
                  />
                </div>
                <button type="button" className={BTN_PRIMARY} disabled={loading || !dealNumber.trim()} onClick={() => void loadDeal()}>
                  {loading ? "Reading…" : "Copy this deal into the preview (replaces the answers)"}
                </button>
              </div>
              <p className={`mt-1 ${MUTED}`}>Reads the deal, its saved application and its stored Product Fit. The deal itself is never changed.</p>
              {loadError && (
                <p className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-semibold text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">{loadError}</p>
              )}
              {state.loaded && (
                <div className="mt-2 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-700 dark:bg-sky-900/30 dark:text-sky-100">
                  <p className="font-bold">
                    Working on a COPY of {state.loaded.dealNumber}
                    {state.loaded.businessName ? ` — ${state.loaded.businessName}` : ""} · {state.loaded.fieldsCopied} fields copied
                  </p>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {state.loaded.notes.map((n, i) => (
                      <li key={i} className={n.tone === "warn" ? "font-bold text-red-800 dark:text-red-200" : ""}>
                        {n.tone === "warn" ? "⚠ " : "• "}
                        {n.text}
                      </li>
                    ))}
                    <li>• A copied deal stays in this tab only — it is not kept in the browser after a reload.</li>
                  </ul>
                </div>
              )}
            </section>
          )}

          {state.merchantView ? (
            <MerchantView
              key={`${product}-${merchantOpen.n}`}
              product={product}
              productLabel={productLabel}
              fields={d.fields}
              answers={answers}
              signed={docs.signed_application === true}
              startAt={merchantOpen.screen}
              onChange={setAnswer}
              onSigned={(on) => patch({ docs: { ...docs, signed_application: on } })}
            />
          ) : (
            <>
              <StageTracker
                statuses={d.statuses}
                months={months}
                monthsRequired={STATEMENT_MONTHS_REQUIRED}
                gapLine={d.gapLine}
                onFocusField={focusField}
                onOpenMerchant={openMerchant}
              />

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                {/* (a) the form, then documents and Product Fit */}
                <div className="space-y-4 xl:col-span-7">
                  <StaffForm
                    fields={d.fields}
                    answers={answers}
                    flagsByField={flagsByField}
                    funderLabels={FUNDER_LABELS}
                    funderStage={d.funderStage}
                    funderLabel={FUNDER_LABELS[d.funder] ?? d.funder}
                    onChange={setAnswer}
                  />
                  <DocsChecklist
                    docDefs={d.docDefs}
                    docs={docs}
                    monthsRequired={STATEMENT_MONTHS_REQUIRED}
                    statementsVia={state.statementsVia}
                    funderLabel={FUNDER_LABELS[d.funder] ?? d.funder}
                    onToggle={(key, on) => patch({ docs: { ...docs, [key]: on } })}
                    onMonths={(n, via) => patch({ docs: { ...docs, statements: Math.max(0, Math.min(12, n)) }, statementsVia: n > 0 ? via : null })}
                  />
                  <ProductFitStep
                    fit={state.fit}
                    months={months}
                    monthsRequired={STATEMENT_MONTHS_REQUIRED}
                    override={state.override}
                    defaultWho={userName}
                    loadedDealNumber={state.loaded?.dealNumber ?? null}
                    onFit={(f) => patch({ fit: f, override: null })}
                    onOverride={(o) => patch({ override: o })}
                  />
                  <details className={CARD}>
                    <summary className="cursor-pointer text-sm font-bold text-gray-900 dark:text-white">What changes from today</summary>
                    {movedToFund.length === 0 ? (
                      <p className={`mt-2 ${MUTED}`}>For this product nothing that is required today moves to the Fund step.</p>
                    ) : (
                      <>
                        <p className="mt-2 text-sm text-gray-800 dark:text-gray-200">
                          Today these <strong>{movedToFund.length} fields</strong> must be filled before the application can be sent. Here they are not asked until{" "}
                          <strong>{STAGE_WORD.fund}</strong> — they no longer hold up Qualify, Send, Sign or Submit:
                        </p>
                        <ul className="mt-1 space-y-0.5">
                          {movedToFund.map((f) => (
                            <li key={f.key} className="text-sm text-gray-900 dark:text-gray-100">
                              •{" "}
                              <button type="button" className="font-semibold underline" onClick={() => focusField(f.key)}>
                                {f.label}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </details>
                </div>

                {/* (c) flags and (b) the product sheet, beside the form */}
                <div className="xl:col-span-5">
                  <div className="space-y-4 xl:sticky xl:top-12 xl:max-h-[calc(100vh-4rem)] xl:overflow-y-auto xl:pr-1">
                    <FlagsPanel
                      flags={d.flags}
                      alternatives={d.alternatives}
                      accountRoute={d.accountRoute}
                      fieldLabels={fieldLabels}
                      funderLabels={FUNDER_LABELS}
                      productLabels={PRODUCT_LABELS}
                      onFocusField={focusField}
                      onSwitch={(a) => patch({ product: a.product, funder: a.funder })}
                    />
                    <SheetPanel
                      funders={d.funders}
                      funder={d.funder}
                      sheet={d.sheet}
                      productLabel={productLabel}
                      funderLabels={FUNDER_LABELS}
                      onFunder={(f) => patch({ funder: f })}
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
