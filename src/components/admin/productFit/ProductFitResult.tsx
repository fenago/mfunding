import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { money, type FitResult, type LineFit, type Gate, type Range } from "@/lib/productFit";
import { VERDICT_CHIP } from "./verdictChip";

/**
 * ProductFitResult — renders one Product Fit engine result. Shared by the
 * setter pre-qualifier and the admin deep analysis, so both say the same thing
 * the same way. Scannable first: headline + chips, then the reality check, then
 * the defense; the per-gate table and the other lines fold away (closed by
 * default — reference, not the action).
 *
 * Nothing here shows commission or what WE earn — only what the MERCHANT pays and
 * whether they qualify — so it is safe on the setter screen behind the money wall.
 */

/** `**bold**` → <b>. The engine marks every dollar figure and verdict word. */
export function Bold({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? (
          <b key={i} className="font-bold text-gray-900 dark:text-white">
            {p.slice(2, -2)}
          </b>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

const GATE_CHIP: Record<Gate["status"], string> = {
  pass: "text-emerald-700 dark:text-emerald-300",
  fail: "text-red-700 dark:text-red-300",
  unknown: "text-amber-700 dark:text-amber-300",
};
const GATE_ICON: Record<Gate["status"], string> = { pass: "✓", fail: "✗", unknown: "?" };

const TONE: Record<FitResult["reality"]["tone"], string> = {
  green: "border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20",
  yellow: "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20",
  red: "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20",
  unknown: "border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/60",
};

const rangeText = (r: Range | null) =>
  !r ? "—" : Math.round(r.low) === Math.round(r.high) ? money(r.low) : `${money(r.low)}–${money(r.high)}`;

function Chip({ children, cls }: { children: React.ReactNode; cls: string }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${cls}`}>{children}</span>;
}

function GateTable({ line }: { line: LineFit }) {
  return (
    <div className="space-y-2">
      {line.funders.map((f) => (
        <div key={f.name + f.role} className="rounded-lg border border-gray-200 dark:border-gray-700 p-2">
          <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-bold text-gray-900 dark:text-white">{f.name}</span>
            <span className="text-gray-400 dark:text-gray-500">· {f.role}</span>
            <Chip cls={VERDICT_CHIP[f.verdict].cls}>{VERDICT_CHIP[f.verdict].label}</Chip>
            {f.reach && <span className="text-gray-500 dark:text-gray-400">reach <b>{rangeText(f.reach)}</b></span>}
          </div>
          <ul className="space-y-0.5">
            {f.gates.map((g, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className={`w-4 shrink-0 font-bold ${GATE_CHIP[g.status]}`}>{GATE_ICON[g.status]}</span>
                <span className="font-medium text-gray-800 dark:text-gray-200">{g.label}</span>
                <span className="text-gray-500 dark:text-gray-400">{g.detail}</span>
                {g.status === "unknown" && g.ask && (
                  <span className="rounded bg-amber-100 px-1 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    ask: {g.ask}
                  </span>
                )}
                {g.cite && (
                  <span
                    className="cursor-help text-[10px] text-gray-400 underline decoration-dotted dark:text-gray-500"
                    title={`${g.cite.funder} · ${g.cite.key}: ${g.cite.text}`}
                  >
                    source
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function LineRow({ line, defaultOpen = false }: { line: LineFit; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700/40"
      >
        {open ? <ChevronDownIcon className="h-4 w-4 text-gray-400" /> : <ChevronRightIcon className="h-4 w-4 text-gray-400" />}
        <span className="text-xs font-bold text-gray-400 dark:text-gray-500">#{line.rank}</span>
        <span className="font-semibold text-gray-900 dark:text-white">{line.tab}</span>
        <span className="text-xs text-gray-500 dark:text-gray-400">{line.product}</span>
        <Chip cls={VERDICT_CHIP[line.verdict].cls}>{VERDICT_CHIP[line.verdict].label}</Chip>
        {line.reach && line.verdict !== "no" && line.verdict !== "stop" && (
          <span className="text-xs text-gray-600 dark:text-gray-300">
            reach <b>{rangeText(line.reach)}</b>
          </span>
        )}
        {(line.verdict === "no" || line.verdict === "stop") && line.reasons[0] && (
          <span className="truncate text-xs text-gray-500 dark:text-gray-400">— {line.reasons[0]}</span>
        )}
      </button>
      {open && (
        <div className="border-t border-gray-200 px-3 py-2 dark:border-gray-700">
          <GateTable line={line} />
        </div>
      )}
    </div>
  );
}

export default function ProductFitResult({ result, compact = false }: { result: FitResult; compact?: boolean }) {
  const [othersOpen, setOthersOpen] = useState(false);
  const { best, runnerUp, hardStops, reality } = result;
  const others = result.ranked.filter((l) => l !== best);

  return (
    <div className="space-y-3">
      {/* Hard stops — loud, above everything. */}
      {hardStops.map((s) => (
        <div key={s.title} className="flex gap-2 rounded-lg border-2 border-red-500 bg-red-50 px-3 py-2 dark:border-red-700 dark:bg-red-900/30">
          <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
          <div className="text-sm text-red-800 dark:text-red-200">
            <div className="font-bold underline">{s.title}</div>
            <div className="mt-0.5 text-xs">{s.body}</div>
          </div>
        </div>
      ))}

      {/* Headline: the best line + funder order. */}
      <div className="rounded-lg border border-ocean-blue/30 bg-ocean-blue/5 px-3 py-2 dark:bg-ocean-blue/10">
        {best ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">Best fit</span>
              <span className="text-base font-bold text-gray-900 dark:text-white">{best.tab}</span>
              <span className="text-sm text-gray-600 dark:text-gray-300">· {best.product}</span>
              <Chip cls={VERDICT_CHIP[best.verdict].cls}>{VERDICT_CHIP[best.verdict].label}</Chip>
              <Chip cls={result.source === "verified" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" : "bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200"}>
                {result.source === "verified" ? "verified ✓" : "stated · unverified"}
              </Chip>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-700 dark:text-gray-300">
              <span>
                Funder order: <b className="text-gray-900 dark:text-white">{best.funderOrder.join(" → ") || "—"}</b>
              </span>
              <span>
                Reach ⭐ <b className="text-gray-900 dark:text-white">{rangeText(best.reach)}</b>
                {best.id === "asset" ? (
                  <span className="text-gray-400"> (set by the asset and the lender — not estimated)</span>
                ) : (
                  best.vocab === "credit" && <span className="text-gray-400"> (capacity, our estimate)</span>
                )}
              </span>
              {best.payment && (
                <span title={best.payment.basis}>
                  Est. payment <b className="text-gray-900 dark:text-white">{money(best.payment.low)}–{money(best.payment.high)}/mo</b>
                </span>
              )}
              {runnerUp && (
                <span>
                  Fallback: <b className="text-gray-900 dark:text-white">{runnerUp.tab}</b>
                  {runnerUp.reach && <> ({rangeText(runnerUp.reach)})</>}
                </span>
              )}
            </div>
          </>
        ) : result.catchAll ? (
          <>
            <div className="text-sm font-bold text-red-700 dark:text-red-300">No Momentum line fits today.</div>
            {/* Owner's rule 2026-12-06 — the catch-all. */}
            <div className="mt-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
              <div className="font-bold">{result.catchAll.title}</div>
              {!compact && <div className="mt-0.5 text-xs">{result.catchAll.body}</div>}
              {result.catchAll.caution && <div className="mt-1 text-xs font-semibold">{result.catchAll.caution}</div>}
            </div>
          </>
        ) : (
          <div className="text-sm font-bold text-red-700 dark:text-red-300">No line fits today — do not submit.</div>
        )}
      </div>

      {/* Reality check: the ask against revenue. */}
      <div className={`rounded-lg border px-3 py-2 text-sm text-gray-700 dark:text-gray-200 ${TONE[reality.tone]}`}>
        <span className="mr-1 text-[10px] font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">Ask check</span>
        <Bold text={reality.verdict} />
      </div>

      {/* What to say. */}
      <div className="rounded-lg bg-gray-50 px-3 py-2 text-sm italic text-gray-700 dark:bg-gray-800/60 dark:text-gray-200">
        <span className="mr-1 not-italic text-[10px] font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">Say</span>
        {result.sayToMerchant}
      </div>

      {result.askTheMerchant.length > 0 && (
        <div className="text-xs">
          <div className="mb-1 font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">Ask the merchant</div>
          <ul className="flex flex-wrap gap-1.5">
            {result.askTheMerchant.map((q) => (
              <li key={q} className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
                {q}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Why #1 beats #2. */}
      <div className="text-sm leading-relaxed text-gray-700 dark:text-gray-300">
        <Bold text={result.defense} />
      </div>

      {best && !compact && <LineRow line={best} />}

      <div>
        <button
          type="button"
          onClick={() => setOthersOpen((o) => !o)}
          className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-ocean-blue dark:text-gray-400"
        >
          {othersOpen ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
          {best ? `Every line, ranked (${result.ranked.length})` : `Why each line fails (${result.ranked.length})`}
        </button>
        {othersOpen && (
          <div className="mt-2 space-y-1.5">
            {(compact && best ? [best, ...others] : others).map((l) => (
              <LineRow key={l.id} line={l} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
