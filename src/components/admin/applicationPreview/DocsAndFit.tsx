// Documents checklist, the statements stepper, the Product Fit step and the admin
// override. All of it is SIMULATED in the preview: ticking a box, pressing a
// collection button or "running" Product Fit only changes this page's local state.
// The one real thing that can appear is a stored Product Fit result copied from a
// loaded deal — shown read-only through the existing ProductFitSummary.
import { useState } from "react";
import type { DocDef, DocsOnFile, Override } from "@/lib/universalApp";
import ProductFitSummary from "@/components/shared/ProductFitSummary";
import type { FitState } from "./previewState";
import { fitHasRun, fitSaysNoFit } from "./previewState";
import { BTN, BTN_PRIMARY, CARD, EYEBROW, H2, INPUT, MUTED, StageBadge, TwoStepButton } from "./ui";

const SIM = (
  <span className="rounded bg-gray-200 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-gray-700 dark:bg-gray-700 dark:text-gray-200">
    simulated in preview
  </span>
);

export function DocsChecklist({
  docDefs,
  docs,
  monthsRequired,
  statementsVia,
  funderLabel,
  onToggle,
  onMonths,
}: {
  docDefs: DocDef[];
  docs: DocsOnFile;
  monthsRequired: number;
  statementsVia: string | null;
  funderLabel: string;
  onToggle: (key: string, on: boolean) => void;
  onMonths: (n: number, via: string | null) => void;
}) {
  const months = Math.max(0, Math.min(12, Number(docs.statements) || 0));
  const stmtDef = docDefs.find((d) => d.key === "statements");
  const others = docDefs.filter((d) => d.key !== "statements");
  const enough = months >= monthsRequired;

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={EYEBROW}>Documents · {funderLabel}</p>
          <h2 className={H2}>Documents on file</h2>
        </div>
        {SIM}
      </div>

      {/* Statements — the one document counted in months. */}
      <div className={`mt-3 rounded-lg border px-3 py-2 ${enough ? "border-emerald-300 bg-emerald-50 dark:border-emerald-700 dark:bg-emerald-900/20" : "border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-bold text-gray-900 dark:text-white">
              {stmtDef?.label ?? "Business bank statements"} <StageBadge stage={stmtDef?.requiredAt ?? "submit"} />
            </p>
            <p className="text-xs text-gray-800 dark:text-gray-200">
              <strong>{months} months</strong> on file{statementsVia ? ` — via ${statementsVia}` : ""} · <strong>{monthsRequired}</strong> required ·{" "}
              <strong>{enough ? "enough to run Product Fit" : `no submission under ${monthsRequired} months`}</strong>
            </p>
            {stmtDef?.note && <p className={MUTED}>{stmtDef.note}</p>}
          </div>
          <div className="inline-flex items-center overflow-hidden rounded-lg border border-gray-300 dark:border-gray-600" role="group" aria-label="Months of statements on file">
            <button type="button" className="bg-white px-3 py-1.5 text-sm font-bold text-gray-800 hover:bg-gray-50 disabled:opacity-40 dark:bg-gray-900 dark:text-gray-100" disabled={months <= 0} onClick={() => onMonths(months - 1, statementsVia)} aria-label="One month fewer">
              −
            </button>
            <span className="min-w-[3.5rem] bg-white px-2 py-1.5 text-center text-sm font-bold text-gray-900 dark:bg-gray-900 dark:text-white">{months} mo</span>
            <button type="button" className="bg-white px-3 py-1.5 text-sm font-bold text-gray-800 hover:bg-gray-50 disabled:opacity-40 dark:bg-gray-900 dark:text-gray-100" disabled={months >= 12} onClick={() => onMonths(months + 1, statementsVia)} aria-label="One month more">
              +
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">Three ways to collect:</span>
          <button type="button" className={BTN} onClick={() => onMonths(Math.max(months, monthsRequired), "Plaid connect")}>
            Plaid connect (sets {monthsRequired} months)
          </button>
          <button type="button" className={BTN} onClick={() => onMonths(Math.max(months, monthsRequired), "merchant portal upload")}>
            Merchant portal upload (sets {monthsRequired} months)
          </button>
          <button type="button" className={BTN} disabled={months >= 12} onClick={() => onMonths(months + 1, "email")}>
            Email (adds 1 month)
          </button>
          {SIM}
        </div>
      </div>

      {others.length === 0 ? (
        <p className={`mt-3 ${MUTED}`}>The definition lists no other document for this product and funder.</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-700">
          {others.map((d) => {
            const on = docs[d.key] === true;
            return (
              <li key={d.key} className="flex items-start gap-3 py-2">
                <input
                  id={`uapp-doc-${d.key}`}
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-ocean-blue focus:ring-ocean-blue dark:border-gray-600 dark:bg-gray-900"
                  checked={on}
                  onChange={(e) => onToggle(d.key, e.target.checked)}
                />
                <label htmlFor={`uapp-doc-${d.key}`} className="min-w-0 flex-1 cursor-pointer">
                  <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{d.label}</span>{" "}
                  <StageBadge stage={d.requiredAt} label={d.requiredAt === "sign" ? "Signed at step 3" : undefined} />
                  {d.note && <span className={`block ${MUTED}`}>{d.note}</span>}
                  <span className={`block ${MUTED}`}>Source: {d.source}</span>
                </label>
                <span className={`whitespace-nowrap text-[11px] font-bold ${on ? "text-emerald-700 dark:text-emerald-300" : "text-gray-500 dark:text-gray-400"}`}>
                  {on ? "on file ✓" : "not on file"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ProductFitStep({
  fit,
  months,
  monthsRequired,
  override,
  defaultWho,
  loadedDealNumber,
  onFit,
  onOverride,
}: {
  fit: FitState;
  months: number;
  monthsRequired: number;
  override: Override;
  defaultWho: string;
  loadedDealNumber: string | null;
  onFit: (f: FitState) => void;
  onOverride: (o: Override) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [who, setWho] = useState(defaultWho);
  const [reason, setReason] = useState("");
  const enough = months >= monthsRequired;
  const ran = fitHasRun(fit);
  const noFit = fitSaysNoFit(fit);
  const canOverride = who.trim().length > 0 && reason.trim().length > 0;

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={EYEBROW}>Step 4 · before Submit</p>
          <h2 className={H2}>Product Fit</h2>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
            !ran
              ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
              : noFit
                ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
                : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
          }`}
        >
          {!ran ? "not run — Submit blocked" : noFit ? "ran · nothing fits" : "ran · fits"}
        </span>
      </div>

      {fit?.source === "real" ? (
        <div className="mt-3">
          <p className="mb-2 text-xs font-semibold text-gray-700 dark:text-gray-300">
            Real stored result copied from deal <strong>{loadedDealNumber ?? "—"}</strong>
            {fit.at ? ` · run ${new Date(fit.at).toLocaleDateString()}` : ""} · read-only, nothing is re-run
          </p>
          <div className="rounded-xl border border-gray-200 dark:border-gray-700">
            <ProductFitSummary fit={fit.snapshot} />
          </div>
          <button type="button" className={`mt-2 ${BTN}`} onClick={() => onFit(null)}>
            Drop the copied result from this preview
          </button>
        </div>
      ) : fit?.source === "simulated" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="text-sm text-gray-900 dark:text-gray-100">
            Simulated outcome: <strong>{fit.outcome === "fits" ? "Fits" : "Nothing fits"}</strong>
          </p>
          {SIM}
          <button type="button" className={BTN} onClick={() => onFit(null)}>
            Clear the simulated result
          </button>
        </div>
      ) : !enough ? (
        <p className="mt-3 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-sm text-gray-700 dark:border-gray-600 dark:text-gray-300">
          Product Fit unlocks at <strong>{monthsRequired} months</strong> of statements — <strong>{months}</strong> on file. Hard block, no override.
        </p>
      ) : !choosing ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={BTN_PRIMARY} onClick={() => setChoosing(true)}>
            Run Product Fit (simulated)
          </button>
          {SIM}
        </div>
      ) : (
        <div className="mt-3">
          <p className="text-sm text-gray-800 dark:text-gray-200">Pick the outcome to simulate — the real run reads the statements; this preview does not.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={BTN_PRIMARY} onClick={() => { setChoosing(false); onFit({ source: "simulated", outcome: "fits" }); }}>
              Simulate: Fits
            </button>
            <button type="button" className={BTN} onClick={() => { setChoosing(false); onFit({ source: "simulated", outcome: "none" }); }}>
              Simulate: Nothing fits
            </button>
            <button type="button" className="text-xs font-semibold text-gray-600 underline dark:text-gray-400" onClick={() => setChoosing(false)}>
              cancel
            </button>
            {SIM}
          </div>
        </div>
      )}

      {/* Admin override — only for a "nothing fits" answer. */}
      {noFit && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 dark:border-amber-700 dark:bg-amber-900/20">
          <p className="text-sm font-bold text-gray-900 dark:text-white">Admin override of "nothing fits"</p>
          <p className={MUTED}>
            Overrides the Product Fit answer only. <strong>Statements and an unrun Product Fit are hard blocks</strong> — an override does not lift them.
          </p>
          {override ? (
            <div className="mt-2 flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 flex-1 text-sm text-gray-900 dark:text-gray-100">
                <strong>Overridden by {override.by}</strong>
                <span className="block text-xs">Reason: {override.reason}</span>
              </p>
              <TwoStepButton label="Remove the override" confirmLabel="Click again to remove" onConfirm={() => onOverride(null)} />
            </div>
          ) : (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,180px)_1fr_auto] sm:items-end">
              <div>
                <label htmlFor="uapp-override-who" className="mb-1 block text-xs font-semibold text-gray-700 dark:text-gray-300">
                  Who
                </label>
                <input id="uapp-override-who" className={INPUT} value={who} onChange={(e) => setWho(e.target.value)} placeholder="Admin name" />
              </div>
              <div>
                <label htmlFor="uapp-override-reason" className="mb-1 block text-xs font-semibold text-gray-700 dark:text-gray-300">
                  Reason (required)
                </label>
                <input id="uapp-override-reason" className={INPUT} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this file should go anyway" />
              </div>
              <TwoStepButton
                label="Override (asks once more)"
                confirmLabel="Click again to override"
                disabled={!canOverride}
                className={BTN_PRIMARY}
                onConfirm={() => {
                  onOverride({ by: who.trim(), reason: reason.trim() });
                  setReason("");
                }}
              />
            </div>
          )}
          <p className={`mt-2 ${MUTED}`}>Preview only — the override is not recorded anywhere.</p>
        </div>
      )}
    </section>
  );
}
